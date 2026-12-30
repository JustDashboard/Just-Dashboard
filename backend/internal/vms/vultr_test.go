package vms

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const (
	vultrTestID          = "cb676a46-66fd-4dfb-b839-443f2e6c0b60"
	vultrTestKey         = "63d1cf7f-a155-47e7-8302-0b61f7e116ad"
	vultrTestFingerprint = "SHA256:ZkAslGjFiUHdGf/WUL8rQvkib4PTvQatUV0OUQSncCA"
	vultrStoppedVM       = `{"id":"` + vultrTestID + `","label":"test","region":"ams","status":"active","server_status":"ok",
		"date_created":"2026-09-11T00:00:00Z","plan":"vc2-1c-2gb","vcpu_count":1,"ram":2048,"disk":50,"power_status":"stopped"}`
	vultrVM = `{"id":"` + vultrTestID + `","label":"test","region":"ams","status":"active","server_status":"ok",
		"power_status":"running","vcpu_count":2,"ram":4096,"disk":80,"os":"Debian 13 x64","main_ip":"192.0.2.3",
		"v6_main_ip":"2001:0db8::4","internal_ip":"10.0.0.5","vpcs":[{"id":"vpc-1","subnet":"10.0.0.5"}],
		"default_password":"hidden","kvm":"https://untrusted.example/?token=hidden","user_data":"hidden"}`
)

type vultrTestTransport func(r *http.Request) (int, string)

func (f vultrTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	code, body := f(r)
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}

func vultrTestClient(t *testing.T, respond vultrTestTransport) cloudClient {
	t.Helper()
	transport := vultrTestTransport(func(r *http.Request) (int, string) {
		if r.URL.Scheme != "https" || r.URL.Host != "api.vultr.com" || !strings.HasPrefix(r.URL.Path, "/v2/") ||
			r.Header.Get("Authorization") != "Bearer fake_vultr_token" || strings.Contains(r.URL.String(), "fake_vultr_token") {
			t.Fatalf("unexpected Vultr endpoint or credentials for %s", r.URL)
		}
		return respond(r)
	})
	return cloudClient{provider: "vultr", credentials: CloudCredentials{"token": "fake_vultr_token"}, client: &http.Client{Transport: transport}}
}

func vultrPage(resource string, total int, next, items string) string {
	return fmt.Sprintf(`{"%s":[%s],"meta":{"total":%d,"links":{"next":%q,"prev":""}}}`, resource, items, total, next)
}

func TestVultrInventory(t *testing.T) {
	d := vultrDriver{}
	other := `{"id":"` + vultrTestKey + `","hostname":"second","status":"active","power_status":"stopped","server_status":"none","main_ip":"0.0.0.0"}`
	c := vultrTestClient(t, func(r *http.Request) (int, string) {
		switch r.Method + " " + r.URL.RequestURI() {
		case "GET /v2/instances?per_page=200":
			return 200, vultrPage("instances", 2, "ex+ample==", vultrVM)
		case "GET /v2/instances?per_page=200&cursor=ex%2Bample%3D%3D":
			return 200, vultrPage("instances", 2, "", other)
		case "GET /v2/instances/" + vultrTestID:
			return 200, `{"instance":` + vultrVM + `}`
		default:
			t.Fatalf("unexpected request %s", r.URL)
			return 500, ""
		}
	})
	got, err := d.list(t.Context(), c)
	if err != nil || len(got) != 2 || got[0].ID != vultrTestID || got[0].State != "running" || got[0].Project != "ams" ||
		got[1].Name != "second" || got[1].State != "stopped" || !slices.Contains(got[1].Actions, "delete") || len(got[1].Addresses) != 0 {
		t.Fatalf("inventory = %+v, %v", got, err)
	}
	m, err := d.detail(t.Context(), c, got[0])
	if err != nil || m.CPUs != 2 || m.MemoryMiB != 4096 || m.DiskGiB != 80 || len(m.Disks) != 1 || len(m.Networks) != 2 ||
		!slices.Equal(m.Addresses, []string{"192.0.2.3", "2001:db8::4"}) || !slices.Equal(m.Networks[1].Addresses, []string{"10.0.0.5"}) ||
		!slices.Equal(m.Actions, []string{"shutdown", "snapshot"}) {
		t.Fatalf("detail = %+v, %v", m, err)
	}
	encoded, _ := json.Marshal(append(got, m))
	if strings.Contains(string(encoded), "hidden") || strings.Contains(string(encoded), "untrusted") {
		t.Fatal("console URL, password or user data leaked into a response")
	}
	private := vultrTestMachine(t, strings.ReplaceAll(vultrVM, "10.0.0.5", "172.105.9.17"))
	if slices.Contains(private.Addresses, "172.105.9.17") || !slices.Contains(private.Networks[1].Addresses, "172.105.9.17") {
		t.Fatal("public-looking VPC address became an SSH destination")
	}
	for _, v := range []vultrInstance{
		{Status: "suspended", Power: "stopped", Server: "ok"}, {Status: "pending", Power: "running", Server: "ok"},
		{Status: "active", Power: "stopped", Server: "locked"}, {Status: "active", Power: "running", Server: "installingbooting"},
		{Status: "active", Power: "running", Server: "ok", Cluster: "managed"}, {Status: "active", Power: "running", Server: "ok", Preempted: true},
	} {
		if m := v.machine(true); len(m.Actions) != 0 {
			t.Fatalf("actions available for restricted instance: %+v", m)
		}
	}
}

func TestVultrIncompleteOrUnsafeResults(t *testing.T) {
	for _, pages := range [][]string{
		{`{}`}, {`{"instances":[],"meta":{"links":{"next":""}}}`},
		{vultrPage("instances", 2, "", vultrVM)}, {vultrPage("instances", 1, "next", vultrVM)},
		{vultrPage("instances", 2, "https://untrusted.example/", vultrVM)},
		{vultrPage("instances", 2, "next", vultrVM), vultrPage("instances", 3, "", vultrVM)},
		{vultrPage("instances", 3, "next", vultrVM), vultrPage("instances", 3, "next", vultrVM)},
		{vultrPage("instances", 2, "next", vultrVM), vultrPage("instances", 2, "", vultrVM)},
		{vultrPage("instances", 5001, "next", vultrVM)}, {vultrPage("instances", 1, "", `{"id":"../hidden"}`)},
	} {
		c := vultrTestClient(t, func(r *http.Request) (int, string) {
			if len(pages) == 0 {
				t.Fatalf("unexpected additional request %s", r.URL)
			}
			body := pages[0]
			pages = pages[1:]
			return 200, body
		})
		if result, err := (vultrDriver{}).list(t.Context(), c); err == nil || len(result) != 0 || strings.Contains(err.Error(), "hidden") {
			t.Fatalf("unsafe result %v, %v", result, err)
		}
	}
}

func checkVultrLinodeBody(t *testing.T, r *http.Request, want string) {
	t.Helper()
	body, err := io.ReadAll(r.Body)
	if err != nil {
		t.Fatal(err)
	}
	if want == "" && len(body) == 0 {
		return
	}
	var actual, expected any
	if r.Header.Get("Content-Type") != "application/json" || json.Unmarshal(body, &actual) != nil ||
		json.Unmarshal([]byte(want), &expected) != nil || !reflect.DeepEqual(actual, expected) {
		t.Fatalf("unexpected body for %s, got %s, want %s", r.URL, body, want)
	}
}

func TestVultrChanges(t *testing.T) {
	d := vultrDriver{}
	base := "/v2/instances/" + vultrTestID
	for _, test := range []struct{ state, action, request, body string }{
		{"stopped", "start", "POST " + base + "/start", ""},
		{"running", "shutdown", "POST " + base + "/halt", ""},
		{"stopped", "delete", "DELETE " + base, ""},
		{"running", "snapshot", "POST /v2/snapshots", `{"description":"checkpoint","instance_id":"` + vultrTestID + `"}`},
	} {
		calls := 0
		c := vultrTestClient(t, func(r *http.Request) (int, string) {
			if test.action == "delete" && r.Method+" "+r.URL.RequestURI() == "GET "+base {
				return 200, `{"instance":` + vultrStoppedVM + `}`
			}
			calls++
			if r.Method+" "+r.URL.RequestURI() != test.request {
				t.Fatalf("unexpected %s %s", r.Method, r.URL)
			}
			checkVultrLinodeBody(t, r, test.body)
			if test.action == "snapshot" {
				return 201, `{"snapshot":{"id":"` + vultrTestKey + `","description":"checkpoint","status":"pending"}}`
			}
			return http.StatusNoContent, ""
		})
		change := Change{Action: test.action}
		if test.action == "snapshot" {
			change.Snapshot = "checkpoint"
		}
		m := vultrTestMachine(t, strings.Replace(vultrStoppedVM, "stopped", test.state, 1))
		if err := d.change(t.Context(), c, m, change); err != nil || calls != 1 {
			t.Fatalf("%s: %v (%d calls)", test.action, err, calls)
		}
	}
	blocked := vultrTestClient(t, func(r *http.Request) (int, string) {
		t.Fatalf("unsafe request to %s", r.URL)
		return 500, ""
	})
	for _, action := range []string{"delete", "start", "restore", "restart", "force-stop", "resize", "snapshot", "delete-snapshot"} {
		if err := d.change(t.Context(), blocked, Machine{ID: vultrTestID, State: "running"}, Change{Action: action}); err == nil {
			t.Fatalf("allowed %s", action)
		}
	}
	if _, err := d.detail(t.Context(), blocked, Machine{ID: "../instances"}); err == nil {
		t.Fatal("allowed unsafe instance id")
	}
	wrong := vultrTestClient(t, func(*http.Request) (int, string) { return 200, `{"instance":{"id":"` + vultrTestKey + `"}}` })
	if _, err := d.detail(t.Context(), wrong, Machine{ID: vultrTestID}); err != errConflict {
		t.Fatalf("wrong identity: %v", err)
	}
}

func vultrTestMachine(t *testing.T, instance string) Machine {
	t.Helper()
	var v vultrInstance
	if err := json.Unmarshal([]byte(instance), &v); err != nil {
		t.Fatal(err)
	}
	return v.machine(true)
}

func TestVultrResizeRequiresUniqueUpgrade(t *testing.T) {
	const plan = `{"id":"vc2-2c-4gb","vcpu_count":2,"ram":4096,"disk":80}`
	const listed = `{"id":"vc2-2c-4gb","vcpu_count":2,"ram":4096,"disk":80,"locations":["ams"]}`
	for _, test := range []struct {
		upgrades, catalog, availability, current string
		allow                                    bool
	}{
		{plan, listed, `"vc2-2c-4gb"`, vultrStoppedVM, true},
		{"", listed, `"vc2-2c-4gb"`, vultrStoppedVM, false},
		{plan + "," + plan, listed, `"vc2-2c-4gb"`, vultrStoppedVM, false},
		{strings.Replace(plan, "80", "20", 1), listed, `"vc2-2c-4gb"`, vultrStoppedVM, false},
		{plan, strings.Replace(listed, "ams", "sea", 1), `"vc2-2c-4gb"`, vultrStoppedVM, false},
		{plan, strings.Replace(listed, "80", "81", 1), `"vc2-2c-4gb"`, vultrStoppedVM, false},
		{plan, listed, "", vultrStoppedVM, false},
		{plan, listed, `"vc2-2c-4gb"`, strings.Replace(vultrStoppedVM, "stopped", "running", 1), false},
	} {
		patches := 0
		checked := false
		c := vultrTestClient(t, func(r *http.Request) (int, string) {
			switch r.Method + " " + r.URL.RequestURI() {
			case "GET /v2/instances/" + vultrTestID + "/upgrades?type=plans":
				return 200, `{"upgrades":{"plans_available":[` + test.upgrades + `]}}`
			case "GET /v2/plans?per_page=200":
				return 200, vultrPage("plans", 1, "", test.catalog)
			case "GET /v2/regions/ams/availability":
				checked = true
				return 200, `{"available_plans":[` + test.availability + `]}`
			case "GET /v2/instances/" + vultrTestID:
				if !checked {
					t.Fatal("read instance before checking availability")
				}
				return 200, `{"instance":` + test.current + `}`
			case "PATCH /v2/instances/" + vultrTestID:
				patches++
				checkVultrLinodeBody(t, r, `{"plan":"vc2-2c-4gb"}`)
				return 202, "{}"
			default:
				t.Fatalf("unexpected resize request %s", r.URL)
				return 500, ""
			}
		})
		m := vultrTestMachine(t, vultrStoppedVM)
		err := (vultrDriver{}).change(t.Context(), c, m, Change{Action: "resize", CPUs: 2, MemoryMiB: 4096})
		if (err == nil) != test.allow || (patches == 1) != test.allow || patches > 1 {
			t.Fatalf("plans %+v: writes=%d, err=%v", test, patches, err)
		}
	}
}

func TestVultrCreateChecksCatalogAndAvailability(t *testing.T) {
	d := vultrDriver{}
	available, posts := true, 0
	dualStack, missingID := false, false
	const key = `{"id":"` + vultrTestKey + `","name":"Laptop","ssh_key":"` + linodeTestKey + ` key-material"}`
	const plan = `{"id":"vc2-2c-4gb","vcpu_count":2,"ram":4096,"disk":80,"locations":["ams"]}`
	listedKey, selectedKey, listedPlan := key, key, plan
	lastRead := ""
	c := vultrTestClient(t, func(r *http.Request) (int, string) {
		if r.Method == "GET" {
			lastRead = r.URL.Path
		}
		switch r.Method + " " + r.URL.RequestURI() {
		case "GET /v2/regions?per_page=200":
			return 200, vultrPage("regions", 2, "", `{"id":"ams","city":"Amsterdam","country":"NL","connectivity":["public_ip"]},{"id":"restricted","connectivity":["nat_gateway"]}`)
		case "GET /v2/plans?per_page=200":
			return 200, vultrPage("plans", 1, "", listedPlan)
		case "GET /v2/os?per_page=200":
			return 200, vultrPage("os", 2, "", `{"id":2284,"name":"Debian 13 x64","family":"debian","arch":"x64"},{"id":159,"name":"Custom","family":"iso","arch":"x64"}`)
		case "GET /v2/ssh-keys?per_page=200":
			return 200, vultrPage("ssh_keys", 1, "", listedKey)
		case "GET /v2/ssh-keys/" + vultrTestKey:
			return 200, `{"ssh_key":` + selectedKey + `}`
		case "GET /v2/regions/ams/availability":
			if available {
				return 200, `{"available_plans":["vc2-2c-4gb"]}`
			}
			return 200, `{"available_plans":[],"available_vpc_only_plans":["vc2-2c-4gb"]}`
		case "POST /v2/instances":
			if lastRead != "/v2/ssh-keys/"+vultrTestKey {
				t.Fatal("did not recheck the selected key after checking availability")
			}
			posts++
			checkVultrLinodeBody(t, r, `{"label":"example","hostname":"example","region":"ams","plan":"vc2-2c-4gb","os_id":2284,"sshkey_id":["`+vultrTestKey+`"],"enable_ipv6":`+fmt.Sprint(dualStack)+`}`)
			if missingID {
				return 202, `{"instance":{"default_password":"hidden"}}`
			}
			return 202, `{"instance":{"id":"` + vultrTestID + `","default_password":"hidden"}}`
		default:
			t.Fatalf("unexpected %s %s", r.Method, r.URL)
			return 500, ""
		}
	})
	fields, err := d.choices(t.Context(), c)
	if err != nil || len(fields) != 5 {
		t.Fatalf("choices: %+v %v", fields, err)
	}
	choices := make(map[string]string)
	for _, field := range fields {
		if field.Optional && field.Key == "network" && len(field.Options) == 2 {
			continue
		}
		if len(field.Options) != 1 || strings.Contains(field.Options[0].Label, "key-material") {
			t.Fatalf("unexpected options %+v", field)
		}
		choices[field.Key] = field.Options[0].Value
	}
	data, _ := json.Marshal(fields)
	if choices["sshKey"] != vultrTestKey+":"+vultrTestFingerprint || !strings.Contains(fields[3].Options[0].Label, vultrTestFingerprint) ||
		strings.Contains(string(data), linodeTestKey) || strings.Contains(string(data), "key-material") {
		t.Fatal("key selection did not carry only the key identity and fingerprint")
	}
	req := CreateRequest{Name: "example", Options: choices}
	if err := d.create(t.Context(), c, req); err != nil || posts != 1 {
		t.Fatalf("create: %v, posts=%d", err, posts)
	}
	for key, value := range map[string]string{"region": "../regions", "plan": "absent", "sshKey": vultrTestID, "image": "159", "script_id": "unsafe", "network": "tunnel"} {
		bad := req
		bad.Options = maps.Clone(choices)
		bad.Options[key] = value
		if err := d.create(t.Context(), c, bad); err == nil || posts != 1 {
			t.Fatalf("accepted %s", key)
		}
	}
	for _, invalid := range []string{
		strings.Replace(key, "HR4f", "HR4g", 1),
		strings.Replace(key, vultrTestKey, vultrTestID, 1),
		strings.Replace(key, linodeTestKey, "malformed", 1),
		`{"id":"` + vultrTestKey + `","name":"Laptop"}`,
		"null",
	} {
		listedKey, selectedKey = invalid, key
		if err := d.create(t.Context(), c, req); err == nil || posts != 1 {
			t.Fatal("created with a missing, changed or malformed listed key")
		}
		listedKey, selectedKey = key, invalid
		if err := d.create(t.Context(), c, req); err == nil || posts != 1 {
			t.Fatal("created with a missing, changed or malformed key after catalog checks")
		}
	}
	selectedKey = strings.Replace(key, "key-material", "comment-only-change", 1)
	listedPlan = strings.Replace(plan, "ams", "sea", 1)
	if err := d.create(t.Context(), c, req); err == nil || posts != 1 {
		t.Fatal("created with availability contradicting the listed plan locations")
	}
	listedPlan = plan
	available = false
	if err := d.create(t.Context(), c, req); err == nil || posts != 1 {
		t.Fatal("created a VPC-only plan")
	}
	dualStack, available = true, true
	req.Options["network"] = "dual"
	if err := d.create(t.Context(), c, req); err != nil || posts != 2 {
		t.Fatalf("dual stack: %v / %d", err, posts)
	}
	missingID = true
	if err := d.create(t.Context(), c, req); err == nil || posts != 3 || strings.Contains(err.Error(), "hidden") {
		t.Fatalf("unsafe creation acknowledgement: %v / %d", err, posts)
	}
}

func TestVultrRejectsMalformedAndAmbiguousKeys(t *testing.T) {
	for _, raw := range []string{
		"", "bad", "ssh-rsa invalid", strings.Replace(linodeTestKey, "ssh-ed25519", "ssh-rsa", 1),
		`command="anything" ` + linodeTestKey, linodeTestKey + "\n" + linodeTestKey, linodeTestKey + "\x00", strings.Repeat("x", 16385),
	} {
		if fp := (vultrKey{Public: raw}).fingerprint(); fp != "" {
			t.Fatalf("accepted invalid public key with fingerprint %s", fp)
		}
	}
	key := `{"id":"` + vultrTestKey + `","ssh_key":"` + linodeTestKey + `"}`
	c := vultrTestClient(t, func(r *http.Request) (int, string) {
		if r.Method != "GET" || r.URL.Path != "/v2/ssh-keys" {
			t.Fatalf("unexpected request %s", r.URL)
		}
		return 200, vultrPage("ssh_keys", 2, "", key+","+strings.Replace(key, "HR4f", "HR4g", 1))
	})
	if _, err := (vultrDriver{}).choices(t.Context(), c); err == nil {
		t.Fatal("offered two different keys for one UUID")
	}
}

func TestVultrRestoreOnlyScopedAutomaticBackups(t *testing.T) {
	const pendingID = "bf68a5b2-08fe-4622-88de-f1d23b7a0923"
	const query = "GET /v2/backups?per_page=200&instance_id=" + vultrTestID
	const machine = `{"instance":{"id":"` + vultrTestID + `","features":["auto_backups"],"status":"active","power_status":"stopped","server_status":"ok"}}`
	d := vultrDriver{}
	restores := 0
	c := vultrTestClient(t, func(r *http.Request) (int, string) {
		switch r.Method + " " + r.URL.RequestURI() {
		case "GET /v2/instances/" + vultrTestID:
			return 200, machine
		case query:
			return 200, vultrPage("backups", 2, "next", `{"id":"`+pendingID+`","status":"pending"}`)
		case query + "&cursor=next":
			return 200, vultrPage("backups", 2, "", `{"id":"`+vultrTestKey+`","status":"complete","description":"daily","date_created":"2026-09-15T00:00:00Z"}`)
		case "POST /v2/instances/" + vultrTestID + "/restore":
			restores++
			checkVultrLinodeBody(t, r, `{"backup_id":"`+vultrTestKey+`"}`)
			return 202, `{"status":{"restore_type":"backup_id","restore_id":"` + vultrTestKey + `","status":"inprogress"}}`
		default:
			t.Fatalf("unexpected %s %s", r.Method, r.URL)
			return 500, ""
		}
	})
	m, err := d.detail(t.Context(), c, Machine{ID: vultrTestID})
	if err != nil || len(m.Snapshots) != 1 || m.Snapshots[0].ID != vultrTestKey || !slices.Contains(m.Actions, "restore") || slices.Contains(m.Actions, "delete-snapshot") {
		t.Fatalf("backups: %+v %v", m, err)
	}
	change := Change{Action: "restore", Snapshot: vultrTestKey}
	if err := d.change(t.Context(), c, m, change); err != nil || restores != 1 {
		t.Fatalf("restore: %v / %d", err, restores)
	}
	for _, bad := range []string{pendingID, vultrTestID, "../snapshots"} {
		if err := d.change(t.Context(), c, m, Change{Action: "restore", Snapshot: bad}); err == nil || restores != 1 {
			t.Fatalf("restored unverified backup %q", bad)
		}
	}
	m.State = "running"
	if err := d.change(t.Context(), c, m, change); err == nil || restores != 1 {
		t.Fatal("restored a running instance")
	}
}

func TestVultrRechecksStoppedTargetAfterBackups(t *testing.T) {
	driver := vultrDriver{}
	instance := strings.Replace(vultrStoppedVM, `"status"`, `"features":["auto_backups"],"status"`, 1)
	for _, change := range []Change{{Action: "delete"}, {Action: "restore", Snapshot: vultrTestKey}} {
		for _, current := range []string{
			strings.Replace(instance, "stopped", "running", 1),
			strings.Replace(instance, "ok", "locked", 1),
			strings.Replace(instance, "active", "suspended", 1),
			strings.Replace(instance, vultrTestID, vultrTestKey, 1),
			strings.Replace(instance, "2026-09-11", "2026-09-12", 1),
			strings.Replace(instance, "auto_backups", "ipv6", 1),
			strings.TrimSuffix(instance, "}") + `,"vke_cluster_id":"managed"}`,
		} {
			backups, rechecked, writes := false, false, 0
			c := vultrTestClient(t, func(r *http.Request) (int, string) {
				if r.Method != "GET" {
					writes++
					return 204, ""
				}
				switch r.URL.RequestURI() {
				case "/v2/instances/" + vultrTestID:
					if backups {
						rechecked = true
						return 200, `{"instance":` + current + `}`
					}
					return 200, `{"instance":` + instance + `}`
				case "/v2/backups?per_page=200&instance_id=" + vultrTestID:
					backups = true
					return 200, vultrPage("backups", 1, "", `{"id":"`+vultrTestKey+`","status":"complete"}`)
				default:
					t.Fatalf("unexpected request %s", r.URL)
					return 500, ""
				}
			})
			m, err := driver.detail(t.Context(), c, Machine{ID: vultrTestID})
			if err != nil || validateChange(m, change) != nil {
				t.Fatalf("fixture not actionable: %+v, %v", m, err)
			}
			if err := driver.change(t.Context(), c, m, change); err != errConflict || !rechecked || writes != 0 {
				t.Fatalf("%s after instance changed: rechecked=%t, writes=%d, err=%v", change.Action, rechecked, writes, err)
			}
		}
	}
}

func TestVultrValidatesSnapshotAndRestoreAcknowledgementsOnce(t *testing.T) {
	const snapshot = `{"snapshot":{"id":"` + vultrTestKey + `","description":"checkpoint","status":"pending"}}`
	const restore = `{"status":{"restore_type":"backup_id","restore_id":"` + vultrTestKey + `","status":"inprogress"}}`
	instance := strings.Replace(vultrStoppedVM, `"status"`, `"features":["auto_backups"],"status"`, 1)
	m := vultrTestMachine(t, instance)
	m.Snapshots = []Snapshot{{ID: vultrTestKey}}
	m.Actions = append(m.Actions, "restore")
	for _, test := range []struct {
		change Change
		status int
		valid  string
		bad    []string
	}{
		{Change{Action: "snapshot", Snapshot: "checkpoint"}, 201, snapshot, []string{
			strings.Replace(snapshot, vultrTestKey, "bad-id", 1),
			strings.Replace(snapshot, "checkpoint", "other", 1),
			strings.Replace(snapshot, "pending", "deleted", 1),
			strings.Replace(snapshot, "pending", "failed", 1),
			strings.Replace(snapshot, `"description"`, `"instance_id":"`+vultrTestKey+`","description"`, 1),
		}},
		{Change{Action: "restore", Snapshot: vultrTestKey}, 202, restore, []string{
			strings.Replace(restore, "backup_id", "snapshot_id", 1),
			strings.Replace(restore, vultrTestKey, vultrTestID, 1),
			strings.Replace(restore, vultrTestKey, "", 1),
			strings.Replace(restore, "inprogress", "failed", 1),
			strings.Replace(restore, "inprogress", "", 1),
		}},
	} {
		for _, body := range append(test.bad, "", "null", "{}", `{"error":"hidden token"}`, test.valid) {
			writes := 0
			c := vultrTestClient(t, func(r *http.Request) (int, string) {
				if r.Method == "GET" && r.URL.Path == "/v2/instances/"+vultrTestID {
					return 200, `{"instance":` + instance + `}`
				}
				writes++
				return test.status, body
			})
			err := (vultrDriver{}).change(t.Context(), c, m, test.change)
			if writes != 1 || (err == nil) != (body == test.valid) || (err != nil && strings.Contains(err.Error(), "hidden")) {
				t.Fatalf("%s with %s: %v (%d writes)", test.change.Action, body, err, writes)
			}
		}
	}
}
