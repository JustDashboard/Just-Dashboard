package vms

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"
)

type hetznerTransport func(*http.Request) (*http.Response, error)

func (f hetznerTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func hetznerTestClient(t *testing.T, serve func(method, uri, body string) (int, string)) cloudClient {
	t.Helper()
	token := strings.Repeat("T7", 32)
	tr := hetznerTransport(func(r *http.Request) (*http.Response, error) {
		t.Helper()
		if r.URL.Scheme != "https" || r.URL.Host != "api.hetzner.cloud" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Fatalf("unexpected Hetzner destination or authorization: %s", r.URL.Host)
		}
		data, err := io.ReadAll(r.Body)
		if err != nil || (len(data) > 0 && r.Header.Get("Content-Type") != "application/json") {
			t.Fatal("invalid request body")
		}
		status, response := serve(r.Method, r.URL.RequestURI(), string(data))
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(response)),
			Header: http.Header{"Link": {`<https://untrusted.invalid/>; rel="next"`}}}, nil
	})
	return cloudClient{provider: "hetzner", credentials: CloudCredentials{"token": token}, client: &http.Client{Transport: tr}}
}

const hetznerTestPage = `"meta":{"pagination":{"page":1,"per_page":50,"next_page":null,"last_page":null,"total_entries":null}}`
const hetznerTestQuery = "sort=id&per_page=50&page=1"

func TestHetznerDiscovery(t *testing.T) {
	driver := hetznerDriver{}
	p := driver.info()
	if p.ID != "hetzner" || !p.Cloud || p.Create != "cloud" || len(p.Fields) != 1 || !p.Fields[0].Secret {
		t.Fatalf("provider %#v", p)
	}
	c := hetznerTestClient(t, func(method, uri, body string) (int, string) {
		if method != "GET" || body != "" {
			t.Fatal("discovery must be read-only")
		}
		switch uri {
		case "/v1/servers?" + hetznerTestQuery:
			return 200, `{"servers":[{"id":123,"status":"running","name":"api","locked":false,"image":{"description":"Debian 13"},
				"location":{"name":"hel1"},"server_type":{"cores":3,"memory":4,"disk":80,"storage_type":"local"},"primary_disk_size":40,
				"public_net":{"ipv4":{"ip":"192.0.2.8"},"ipv6":{"ip":"2001:db8:1::/64"}},
				"private_net":[{"network":33,"ip":"10.0.0.4","alias_ips":["10.0.0.5","1.2.3.4","10.0.0.4","127.0.0.1","not-an-address"],"mac_address":"02:00:00:00:00:01"}],
				"labels":{"sensitive":"unused"}}],"meta":{"pagination":{"page":1,"per_page":1,"next_page":2,"last_page":2,"total_entries":2}}}`
		case "/v1/servers?sort=id&per_page=50&page=2":
			return 200, `{"servers":[{"id":321,"name":"updating","status":"off","locked":true,"image":null,"public_net":{"ipv4":null,"ipv6":null}}],
				"meta":{"pagination":{"page":2,"per_page":1,"next_page":null,"last_page":null,"total_entries":2}}}`
		default:
			t.Fatalf("unexpected endpoint %s", uri)
			return 500, ""
		}
	})
	if err := driver.validate(c.credentials); err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{"", "short", strings.Repeat("a", 63) + " ", strings.Repeat("a", 64) + "\r\n"} {
		if driver.validate(CloudCredentials{"token": token}) == nil {
			t.Fatal("accepted invalid token")
		}
	}
	list, err := driver.list(t.Context(), c)
	if err != nil || len(list) != 2 {
		t.Fatalf("list %#v, %v", list, err)
	}
	m := list[0]
	if m.ID != "123" || m.Project != "hel1" || m.CPUs != 3 || m.MemoryMiB != 4096 || m.DiskGiB != 40 || len(m.Disks) != 1 ||
		m.OS != "Debian 13" || m.State != "running" || len(m.Networks) != 2 ||
		!slices.Equal(m.Addresses, []string{"192.0.2.8", "2001:db8:1::1"}) ||
		!slices.Equal(m.Networks[1].Addresses, []string{"10.0.0.4", "10.0.0.5", "1.2.3.4"}) ||
		m.Networks[1].MAC != "02:00:00:00:00:01" || slices.Contains(m.Actions, "delete") || len(list[1].Actions) != 0 || list[1].Note == "" {
		t.Fatalf("unexpected inventory %#v", list)
	}
	if data, _ := json.Marshal(list); strings.Contains(string(data), "sensitive") {
		t.Fatal("inventory included raw labels")
	}
}

func TestHetznerPaginationRejectsMissingAndAmbiguousRows(t *testing.T) {
	for _, data := range []string{
		`{}`, `{"servers":[],"meta":{}}`, `{"servers":null,` + hetznerTestPage + `}`,
		`{"servers":[],"meta":{"pagination":{"page":1,"per_page":50,"last_page":null,"total_entries":null}}}`,
		`{"servers":[{"name":"missing"}],` + hetznerTestPage + `}`,
		`{"servers":[{"id":1,"name":"a"},{"id":1,"name":"b"}],` + hetznerTestPage + `}`,
		`{"servers":[{"id":1,"name":"a"}],"meta":{"pagination":{"page":1,"per_page":50,"next_page":3}}}`,
		`{"servers":[],"meta":{"pagination":{"page":1,"per_page":50,"next_page":null,"total_entries":1}}}`,
		`{"servers":[],"meta":{"pagination":{"page":1,"per_page":50,"next_page":2,"last_page":999999}}}`,
		`{"servers":[{"id":"sensitive"}],` + hetznerTestPage + `}`,
	} {
		c := hetznerTestClient(t, func(_, _, _ string) (int, string) { return 200, data })
		list, err := (hetznerDriver{}).list(t.Context(), c)
		if err == nil || list != nil || strings.Contains(err.Error(), "sensitive") {
			t.Fatalf("unsafe result for %s: %#v, %v", data, list, err)
		}
	}
}

func TestHetznerSnapshotScopeAndProtection(t *testing.T) {
	driver := hetznerDriver{}
	protected := false
	c := hetznerTestClient(t, func(method, uri, body string) (int, string) {
		if method != "GET" || body != "" {
			t.Fatal("unexpected mutation")
		}
		switch uri {
		case "/v1/servers/5":
			return 200, fmt.Sprintf(`{"server":{"id":5,"name":"web","status":"off","locked":false,"protection":{"delete":%t,"rebuild":%t}}}`, protected, protected)
		case "/v1/images?type=snapshot&status=available&" + hetznerTestQuery:
			return 200, `{"images":[
				{"id":40,"type":"snapshot","status":"available","description":"before","created_from":{"id":5,"name":"old-name"},"protection":{"delete":false}},
				{"id":41,"type":"snapshot","status":"available","description":"keep","created_from":{"id":5},"protection":{"delete":true}},
				{"id":42,"type":"snapshot","status":"available","description":"other","created_from":{"id":6,"name":"web"}},
				{"id":43,"type":"backup","status":"available","created_from":{"id":5}},
				{"id":44,"type":"snapshot","status":"creating","created_from":{"id":5}},
				{"id":45,"type":"snapshot","status":"available","created_from":null}],` + hetznerTestPage + `}`
		case "/v1/images/41":
			return 200, `{"image":{"id":41,"type":"snapshot","status":"available","created_from":{"id":5},"protection":{"delete":true}}}`
		case "/v1/images/40":
			return 200, `{"image":{"id":40,"type":"snapshot","status":"available","created_from":{"id":6},"protection":{"delete":false}}}`
		default:
			t.Fatalf("unexpected endpoint %s", uri)
			return 500, ""
		}
	})
	m, err := driver.detail(t.Context(), c, Machine{ID: "5"})
	if err != nil || len(m.Snapshots) != 2 || m.Snapshots[0].ID != "40" || m.Snapshots[1].Name != "keep" ||
		m.Snapshots[0].NoDelete || !m.Snapshots[1].NoDelete ||
		!slices.Contains(m.Actions, "restore") || !slices.Contains(m.Actions, "delete-snapshot") || !slices.Contains(m.Actions, "delete") {
		t.Fatalf("snapshot scope %#v, %v", m, err)
	}
	for _, id := range []string{"40", "41", "42"} {
		if driver.change(t.Context(), c, m, Change{Action: "delete-snapshot", Snapshot: id}) == nil {
			t.Fatalf("accepted protected or foreign snapshot %s", id)
		}
	}
	protected = true
	m, err = driver.detail(t.Context(), c, Machine{ID: "5"})
	if err != nil || slices.Contains(m.Actions, "restore") || slices.Contains(m.Actions, "delete") || m.Note == "" {
		t.Fatalf("server protection ignored %#v, %v", m, err)
	}
}

func TestHetznerChanges(t *testing.T) {
	driver := hetznerDriver{}
	for _, tc := range []struct{ action, snapshot, state, method, path, body string }{
		{"start", "", "stopped", "POST", "/servers/5/actions/poweron", ""},
		{"shutdown", "", "running", "POST", "/servers/5/actions/shutdown", ""},
		{"restart", "", "running", "POST", "/servers/5/actions/reboot", ""},
		{"force-stop", "", "running", "POST", "/servers/5/actions/poweroff", ""},
		{"delete", "", "stopped", "DELETE", "/servers/5", ""},
		{"snapshot", "before", "running", "POST", "/servers/5/actions/create_image", `{"description":"before","type":"snapshot"}`},
		{"restore", "40", "stopped", "POST", "/servers/5/actions/rebuild", `{"image":"40"}`},
		{"delete-snapshot", "40", "stopped", "DELETE", "/images/40", ""},
	} {
		t.Run(tc.action, func(t *testing.T) {
			writes := 0
			c := hetznerTestClient(t, func(method, uri, body string) (int, string) {
				if method == "GET" && uri == "/v1/images/40" {
					return 200, `{"image":{"id":40,"type":"snapshot","status":"available","created_from":{"id":5},"protection":{"delete":false}}}`
				}
				writes++
				if method != tc.method || uri != "/v1"+tc.path || body != tc.body {
					t.Fatalf("unexpected request %s %s %s", method, uri, body)
				}
				if tc.action == "delete-snapshot" {
					return 204, ""
				}
				return 201, `{"action":{"status":"running"},"root_password":"sensitive"}`
			})
			m := Machine{ID: "5", State: tc.state, Actions: []string{tc.action}, Snapshots: []Snapshot{{ID: "40", Name: "old"}}}
			if err := driver.change(t.Context(), c, m, Change{Action: tc.action, Snapshot: tc.snapshot}); err != nil || writes != 1 {
				t.Fatalf("change failed, %v (%d writes)", err, writes)
			}
		})
	}
	c := hetznerTestClient(t, func(_, _, _ string) (int, string) {
		t.Fatal("invalid action reached provider")
		return 500, ""
	})
	m := Machine{ID: "5", State: "running", Actions: []string{"delete", "restore", "snapshot"}, Snapshots: []Snapshot{{ID: "40"}, {ID: "40/extra"}}}
	for _, ch := range []Change{{Action: "delete"}, {Action: "restore", Snapshot: "40"}, {Action: "snapshot", Snapshot: "../bad"}, {Action: "reset"}} {
		if driver.change(t.Context(), c, m, ch) == nil {
			t.Fatalf("accepted %+v", ch)
		}
	}
	m.State = "stopped"
	if driver.change(t.Context(), c, m, Change{Action: "restore", Snapshot: "40/extra"}) == nil {
		t.Fatal("accepted noncanonical image ID")
	}
	for _, id := range []string{"", "-1", "0", "01", "5?action=reset", "../servers", "9223372036854775808"} {
		if _, err := driver.detail(t.Context(), c, Machine{ID: id}); err == nil {
			t.Fatalf("accepted ID %q", id)
		}
	}
}

func TestHetznerCreationRechecksLocationArchitectureAndAccess(t *testing.T) {
	driver := hetznerDriver{}
	writes := 0
	hasKey := true
	c := hetznerTestClient(t, func(method, uri, body string) (int, string) {
		switch method + " " + uri {
		case "GET /v1/locations?" + hetznerTestQuery:
			return 200, `{"locations":[{"id":1,"name":"fsn1","city":"Falkenstein","country":"DE"},{"id":2,"name":"hel1","city":"Helsinki","country":"FI"}],` + hetznerTestPage + `}`
		case "GET /v1/server_types?" + hetznerTestQuery:
			return 200, `{"server_types":[
				{"id":41,"name":"cpx42","cores":8,"memory":16,"disk":320,"architecture":"x86","locations":[{"id":1,"name":"fsn1","available":true},{"id":2,"name":"hel1","available":false}]},
				{"id":42,"name":"old","cores":4,"memory":2,"disk":40,"architecture":"arm","locations":[{"id":1,"name":"fsn1","deprecation":{},"available":true}]}],` + hetznerTestPage + `}`
		case "GET /v1/images?type=system&status=available&" + hetznerTestQuery:
			return 200, `{"images":[
				{"id":44,"description":"Debian 13","status":"available","type":"system","architecture":"x86","disk_size":10},
				{"id":45,"description":"Debian 13","status":"available","type":"system","architecture":"arm","disk_size":10},
				{"id":46,"description":"Old","status":"available","type":"system","architecture":"x86","deprecation":{}},
				{"id":47,"status":"available","type":"snapshot","architecture":"x86"},
				{"id":48,"status":"available","type":"system","architecture":"x86","description":"Large","disk_size":500}],` + hetznerTestPage + `}`
		case "GET /v1/ssh_keys?" + hetznerTestQuery:
			if !hasKey {
				return 200, `{"ssh_keys":[],` + hetznerTestPage + `}`
			}
			return 200, `{"ssh_keys":[{"id":12,"name":"admin","public_key":"sensitive"}],` + hetznerTestPage + `}`
		case "POST /v1/servers":
			writes++
			if body != `{"image":"44","location":"fsn1","name":"app","public_net":{"enable_ipv4":false,"enable_ipv6":true},"server_type":"cpx42","ssh_keys":[12]}` {
				t.Fatalf("unexpected create body %s", body)
			}
			return 201, `{"server":{"id":53},"action":{"id":11,"status":"running"},"root_password":"sensitive"}`
		default:
			t.Fatalf("unexpected request %s %s", method, uri)
			return 500, ""
		}
	})
	fields, err := driver.choices(t.Context(), c)
	if err != nil || len(fields) != 5 || len(fields[0].Options) != 2 || len(fields[1].Options) != 1 || len(fields[2].Options) != 3 || len(fields[3].Options) != 1 ||
		!strings.Contains(fields[1].Options[0].Label, "fsn1") || !strings.Contains(fields[2].Options[0].Label, "x86") {
		t.Fatalf("choices %#v, %v", fields, err)
	}
	if data, _ := json.Marshal(fields); strings.Contains(string(data), "sensitive") {
		t.Fatal("SSH key material leaked")
	}
	opt := map[string]string{"location": "fsn1", "serverType": "cpx42", "image": "44", "sshKey": "12", "network": "ipv6"}
	if err := driver.create(t.Context(), c, CreateRequest{Name: "app", Options: opt}); err != nil || writes != 1 {
		t.Fatalf("create failed, %v (%d writes)", err, writes)
	}
	for _, change := range []struct{ field, value string }{
		{"location", "hel1"}, {"serverType", "old"}, {"image", "45"}, {"image", "46"}, {"image", "47"}, {"image", "48"}, {"sshKey", "13"}, {"sshKey", "+12"}, {"network", "unknown"}, {"network", ""}, {"user_data", "bad"},
	} {
		edit := maps.Clone(opt)
		edit[change.field] = change.value
		if err := driver.create(t.Context(), c, CreateRequest{Name: "app", Options: edit}); err == nil || writes != 1 {
			t.Fatalf("accepted %s=%s", change.field, change.value)
		}
	}
	hasKey = false
	if err := driver.create(t.Context(), c, CreateRequest{Name: "app", Options: opt}); err == nil || writes != 1 {
		t.Fatal("created server after removal of its SSH key")
	}
}

func TestHetznerResizeChecksStorageFamilyAndAvailability(t *testing.T) {
	driver := hetznerDriver{}
	const server = `{"id":5,"name":"web","status":"off","location":{"name":"hel1"},"locked":false,"primary_disk_size":60,
		"server_type":{"id":1,"name":"cpx22","cores":2,"memory":4,"disk":80,"storage_type":"local","cpu_type":"shared","architecture":"x86"}}`
	const plan = `{"id":7,"name":"cpx32","cores":4,"memory":8,"disk":160,"storage_type":"local","cpu_type":"shared","architecture":"x86",
		"locations":[{"id":1,"name":"hel1","available":true}]}`
	plans := []string{
		strings.NewReplacer(`"id":7`, `"id":2`, "local", "network").Replace(plan),
		strings.NewReplacer(`"id":7`, `"id":3`, "cpx32", "cx33").Replace(plan),
		strings.NewReplacer(`"id":7`, `"id":4`, "x86", "arm").Replace(plan),
		strings.NewReplacer(`"id":7`, `"id":5`, "160", "40").Replace(plan),
		strings.NewReplacer(`"id":7`, `"id":6`, "true", "false").Replace(plan),
	}
	writes := 0
	current := server
	changeDuringLookup := false
	catalogueUnavailable := false
	c := hetznerTestClient(t, func(method, uri, body string) (int, string) {
		switch method + " " + uri {
		case "GET /v1/servers?" + hetznerTestQuery:
			return 200, `{"servers":[` + server + `],` + hetznerTestPage + `}`
		case "GET /v1/servers/5":
			return 200, `{"server":` + current + `}`
		case "GET /v1/server_types?" + hetznerTestQuery:
			if catalogueUnavailable {
				return http.StatusServiceUnavailable, ""
			}
			if changeDuringLookup {
				current = strings.Replace(server, `"off"`, `"running"`, 1)
			}
			return 200, `{"server_types":[` + strings.Join(plans, ",") + `],` + hetznerTestPage + `}`
		case "POST /v1/servers/5/actions/change_type":
			writes++
			if body != `{"server_type":"cpx32","upgrade_disk":false}` {
				t.Fatalf("unsafe resize request %s", body)
			}
			return 201, `{"action":{"status":"success"}}`
		default:
			t.Fatalf("unexpected %s %s", method, uri)
			return 500, ""
		}
	})
	list, err := driver.list(t.Context(), c)
	if err != nil || len(list) != 1 || !slices.Contains(list[0].Actions, "resize") {
		t.Fatalf("resize unavailable: %#v, %v", list, err)
	}
	resize := func() error {
		return driver.change(t.Context(), c, list[0], Change{Action: "resize", CPUs: 4, MemoryMiB: 8192})
	}
	if resize() == nil || writes != 0 {
		t.Fatal("matched an incompatible server type")
	}
	plans = append(plans, plan)
	if err := resize(); err != nil || writes != 1 {
		t.Fatalf("resize failed: %v (%d writes)", err, writes)
	}
	catalogueUnavailable = true
	if resize() == nil || writes != 1 {
		t.Fatal("reused a previous server type after the catalogue lookup failed")
	}
	catalogueUnavailable = false
	current = strings.Replace(server, "cpx22", "cx22", 1)
	var other hetznerServer
	if err := json.Unmarshal([]byte(current), &other); err != nil {
		t.Fatal(err)
	}
	if targetToken("hetzner", "rev", other.machine()) == targetToken("hetzner", "rev", list[0]) {
		t.Error("a different server type kept the same review")
	}
	if resize() != errConflict || writes != 1 {
		t.Fatal("changed server type during the size lookup")
	}
	current = server
	changeDuringLookup = true
	if resize() != errConflict || writes != 1 {
		t.Fatal("resized a server started during the size lookup")
	}
	changeDuringLookup = false
	current = strings.Replace(server, `"off"`, `"running"`, 1)
	if resize() == nil || writes != 1 {
		t.Fatal("resized a running server")
	}
	current = server
	plans = append(plans, strings.NewReplacer(`"id":7`, `"id":8`, "cpx32", "cpx31").Replace(plan))
	if resize() == nil || writes != 1 {
		t.Fatal("accepted an ambiguous server type")
	}
}

func TestHetznerNeverReturnsProviderErrorText(t *testing.T) {
	for _, code := range []int{201, 403, 429, 500} {
		c := hetznerTestClient(t, func(_, _, _ string) (int, string) {
			return code, `{"action":{"status":"error","error":{"message":"sensitive"}},"root_password":"sensitive"}`
		})
		err := (hetznerDriver{}).change(t.Context(), c, Machine{ID: "5", State: "running", Actions: []string{"restart"}}, Change{Action: "restart"})
		if err == nil || strings.Contains(err.Error(), "sensitive") {
			t.Fatalf("unsafe result for %d: %v", code, err)
		}
	}
}

func TestHetznerDetailRechecksMutationTarget(t *testing.T) {
	driver := hetznerDriver{}
	stale := Machine{ID: "23", State: "stopped", Actions: []string{"delete", "restore"}, Snapshots: []Snapshot{{ID: "7"}}}
	for _, tc := range []struct {
		current  string
		mismatch bool
	}{
		{`{"id":23,"name":"app","status":"running","locked":false,"protection":{"delete":false,"rebuild":false}}`, false},
		{`{"id":23,"name":"app","status":"off","locked":true,"protection":{"delete":false,"rebuild":false}}`, false},
		{`{"id":23,"name":"app","status":"off","protection":{"delete":false,"rebuild":false}}`, false},
		{`{"id":23,"name":"app","status":"off","locked":false}`, false},
		{`{"id":23,"name":"app","status":"stopping","locked":false}`, false},
		{`{"id":24,"name":"app","status":"off","locked":false}`, true},
	} {
		snapshotsRead := false
		c := hetznerTestClient(t, func(method, uri, body string) (int, string) {
			if method != "GET" || body != "" {
				t.Fatal("unsafe action reached provider")
			}
			switch uri {
			case "/v1/images?type=snapshot&status=available&" + hetznerTestQuery:
				snapshotsRead = true
				return 200, `{"images":[{"id":8,"type":"snapshot","status":"available","created_from":{"id":23}}],` + hetznerTestPage + `}`
			case "/v1/servers/23":
				if !snapshotsRead {
					t.Fatal("state check preceded snapshot pagination")
				}
				return 200, `{"server":` + tc.current + `}`
			default:
				t.Fatalf("unexpected endpoint %s", uri)
				return 500, ""
			}
		})
		m, err := driver.detail(t.Context(), c, stale)
		if tc.mismatch {
			if err != errConflict {
				t.Fatalf("accepted another server: %v", err)
			}
			continue
		}
		if err != nil || len(m.Snapshots) != 1 || m.Snapshots[0].ID != "8" || slices.Contains(m.Actions, "delete") || slices.Contains(m.Actions, "restore") {
			t.Fatalf("trusted stale inventory: %#v, %v", m, err)
		}
		if driver.change(t.Context(), c, m, Change{Action: "delete"}) == nil || driver.change(t.Context(), c, m, Change{Action: "restore", Snapshot: "8"}) == nil {
			t.Fatal("stale destructive action allowed")
		}
	}
}
