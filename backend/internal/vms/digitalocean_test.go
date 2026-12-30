package vms

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"
)

type digitaloceanTransport func(*http.Request) (*http.Response, error)

func (f digitaloceanTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func digitaloceanTestClient(t *testing.T, serve func(method, uri, body string) (int, string)) cloudClient {
	t.Helper()
	token := "dop_v1_" + strings.Repeat("b", 64)
	tr := digitaloceanTransport(func(r *http.Request) (*http.Response, error) {
		t.Helper()
		if r.URL.Scheme != "https" || r.URL.Host != "api.digitalocean.com" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Fatalf("unexpected DigitalOcean destination or authorization: %s", r.URL.Host)
		}
		data, err := io.ReadAll(r.Body)
		if err != nil || (len(data) > 0 && r.Header.Get("Content-Type") != "application/json") {
			t.Fatal("invalid request body")
		}
		status, response := serve(r.Method, r.URL.RequestURI(), string(data))
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(response))}, nil
	})
	return cloudClient{provider: "digitalocean", credentials: CloudCredentials{"token": token}, client: &http.Client{Transport: tr}}
}

func TestDigitalOceanDiscoveryAndDropletSnapshots(t *testing.T) {
	driver := digitaloceanDriver{}
	p := driver.info()
	if p.ID != "digitalocean" || !p.Cloud || p.Create != "cloud" || len(p.Fields) != 1 ||
		!p.Fields[0].Secret || !strings.Contains(p.Fields[0].Help, "tag:read") {
		t.Fatalf("provider %#v", p)
	}
	client := digitaloceanTestClient(t, func(method, uri, body string) (int, string) {
		if method != "GET" || body != "" {
			t.Fatal("discovery must be read-only")
		}
		switch uri {
		case "/v2/droplets?per_page=200&page=1":
			return 200, `{"droplets":[{"id":42,"name":"edge","status":"active","locked":false,"region":{"slug":"sfo3"},
				"vcpus":4,"memory":8192,"disk":80,"image":{"name":"24.04","distribution":"Ubuntu"},
				"disk_info":[{"type":"boot","size":{"amount":80,"unit":"gib"}},{"type":"scratch","ephemeral":true,"size":{"amount":100,"unit":"gib"}}],
				"vpc_uuid":"vpc-1","networks":{"v4":[{"type":"private","ip_address":"10.2.3.4"},{"type":"public","ip_address":"104.236.32.182"},
				{"type":"private","ip_address":"127.0.0.1"}],"v6":[{"type":"public","ip_address":"2604:a880:0:1010::18a:a001"}]},
				"tags":["sensitive"],"user_data":"sensitive"}],
				"links":{"pages":{"next":"https://untrusted.invalid/next"}},"meta":{"total":3}}`
		case "/v2/droplets?per_page=200&page=2":
			return 200, `{"droplets":[{"id":43,"name":"db","status":"off","disk":80,"locked":false,"tags":[]},
				{"id":44,"name":"locked","status":"off","locked":true,"tags":[]}],"links":{},"meta":{"total":3}}`
		case "/v2/droplets?type=gpus&per_page=200&page=1":
			return 200, `{"droplets":[{"id":45,"name":"train","status":"off","locked":false,"tags":[],"gpu_info":{"count":1},
				"size_slug":"gpu-h100x1-80gb","vcpus":20,"memory":245760,"disk":720,"region":{"slug":"tor1"}}],
				"links":{"pages":{"next":"https://untrusted.invalid/next"}},"meta":{"total":2}}`
		case "/v2/droplets?type=gpus&per_page=200&page=2":
			return 200, `{"droplets":[{"id":46,"name":"infer","status":"active","locked":false,"tags":["ml"],"gpu_info":{"count":8}}],"meta":{"total":2}}`
		case "/v2/droplets/43":
			return 200, `{"droplet":{"id":43,"name":"db","status":"off","disk":80,"locked":false,"tags":[]}}`
		case "/v2/droplets/43/snapshots?per_page=200&page=1":
			return 200, `{"snapshots":[{"id":71,"type":"snapshot","name":"weekly","created_at":"2026-07-02T04:05:06Z"}],"meta":{"total":1}}`
		default:
			t.Fatalf("unexpected endpoint %s", uri)
			return 500, ""
		}
	})
	if err := driver.validate(client.credentials); err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{"", "abc", "dor_v1_" + strings.Repeat("b", 64), client.credentials["token"] + "\n"} {
		if driver.validate(CloudCredentials{"token": token}) == nil {
			t.Fatal("accepted invalid token")
		}
	}
	list, err := driver.list(t.Context(), client)
	if err != nil || len(list) != 5 {
		t.Fatalf("list %#v, %v", list, err)
	}
	m := list[0]
	if m.ID != "42" || m.State != "running" || m.Project != "sfo3" || m.MemoryMiB != 8192 || m.CPUs != 4 ||
		m.OS != "Ubuntu 24.04" || m.DiskGiB != 180 || len(m.Disks) != 2 || m.Disks[1].Format != "Ephemeral" ||
		!slices.Equal(m.Addresses, []string{"104.236.32.182", "2604:a880:0:1010::18a:a001"}) ||
		len(m.Networks) != 2 || m.Networks[1].Network != "vpc-1" || !slices.Equal(m.Networks[1].Addresses, []string{"10.2.3.4"}) ||
		slices.Contains(m.Actions, "delete") || len(list[2].Actions) != 0 || list[2].Note == "" ||
		list[3].ID != "45" || !slices.Contains(list[3].Actions, "start") || slices.Contains(list[3].Actions, "resize") ||
		list[4].ID != "46" || !slices.Contains(list[4].Actions, "shutdown") {
		t.Fatalf("unexpected machines %#v", list)
	}
	if data, _ := json.Marshal(list); strings.Contains(string(data), "sensitive") {
		t.Fatal("inventory included unrelated provider fields")
	}
	m, err = driver.detail(t.Context(), client, list[1])
	if err != nil || m.State != "stopped" || m.DiskGiB != 80 || len(m.Snapshots) != 1 ||
		m.Snapshots[0] != (Snapshot{ID: "71", Name: "weekly", Created: "2026-07-02T04:05:06Z"}) ||
		!slices.Contains(m.Actions, "restore") || !slices.Contains(m.Actions, "delete-snapshot") {
		t.Fatalf("detail %#v, %v", m, err)
	}
	if err := driver.change(t.Context(), client, m, Change{Action: "restore", Snapshot: "72"}); err == nil {
		t.Fatal("accepted an image not returned by this Droplet")
	}
}

func TestDigitalOceanRejectsIncompleteCollections(t *testing.T) {
	for _, payload := range []string{
		`{}`, `{"droplets":[]}`, `{"meta":{"total":0},"droplets":null}`,
		`{"meta":{"total":1},"droplets":[]}`, `{"meta":{"total":10001},"droplets":[]}`,
		`{"meta":{"total":1},"droplets":[{"id":0,"name":"web"}]}`,
		`{"meta":{"total":2},"droplets":[{"id":1,"name":"web"},{"id":1,"name":"again"}]}`,
		`{"meta":{"total":1},"droplets":[{"id":1,"name":"web"}],"links":{"pages":{"next":"wrong"}}}`,
		`{"meta":{"total":1},"droplets":[{"id":"sensitive","name":"web"}]}`,
	} {
		c := digitaloceanTestClient(t, func(_, _, _ string) (int, string) { return 200, payload })
		list, err := (digitaloceanDriver{}).list(t.Context(), c)
		if err == nil || list != nil || strings.Contains(err.Error(), "sensitive") {
			t.Fatalf("unsafe result for %s: %#v, %v", payload, list, err)
		}
	}
	c := digitaloceanTestClient(t, func(_, uri, _ string) (int, string) {
		if uri == "/v2/droplets/1" {
			return 200, `{"droplet":{"id":1,"name":"web","status":"off","locked":false,"tags":[]}}`
		}
		return 200, `{"snapshots":[{"id":8,"type":"backup"}],"meta":{"total":1}}`
	})
	if _, err := (digitaloceanDriver{}).detail(t.Context(), c, Machine{ID: "1"}); err == nil {
		t.Fatal("backup was accepted as a snapshot")
	}
}

func TestDigitalOceanRejectsPartialOrAmbiguousGPUInventory(t *testing.T) {
	const first = `{"droplets":[{"id":2,"name":"gpu","tags":[]}],"links":{"pages":{"next":"https://untrusted.invalid/next"}},"meta":{"total":2}}`
	for _, tc := range []struct {
		name, gpuPage1, gpuPage2 string
	}{
		{"duplicate across collections", `{"droplets":[{"id":1,"name":"again","tags":[]}],"meta":{"total":1}}`, ""},
		{"missing GPU identifier", `{"droplets":[{"name":"gpu","tags":[]}],"meta":{"total":1}}`, ""},
		{"missing GPU collection", `{"meta":{"total":0}}`, ""},
		{"missing GPU page", `{"droplets":[{"id":2,"name":"gpu"}],"meta":{"total":2}}`, ""},
		{"repeated GPU page", first, `{"droplets":[{"id":2,"name":"again"}],"meta":{"total":2}}`},
		{"changed GPU total", first, `{"droplets":[{"id":3,"name":"another"}],"meta":{"total":3}}`},
		{"failed GPU page", first, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := digitaloceanTestClient(t, func(method, uri, body string) (int, string) {
				if method != "GET" || body != "" {
					t.Fatal("discovery must be read-only")
				}
				switch uri {
				case "/v2/droplets?per_page=200&page=1":
					return 200, `{"droplets":[{"id":1,"name":"web","tags":[]}],"meta":{"total":1}}`
				case "/v2/droplets?type=gpus&per_page=200&page=1":
					return 200, tc.gpuPage1
				case "/v2/droplets?type=gpus&per_page=200&page=2":
					if tc.gpuPage2 == "" {
						return 403, `{"message":"sensitive"}`
					}
					return 200, tc.gpuPage2
				default:
					t.Fatalf("unexpected request %s", uri)
					return 500, ""
				}
			})
			list, err := (digitaloceanDriver{}).list(t.Context(), c)
			if err == nil || list != nil || strings.Contains(err.Error(), "sensitive") {
				t.Fatalf("unsafe partial inventory %#v, %v", list, err)
			}
		})
	}
}

func TestDigitalOceanSSHNeedsConfirmedPublicAddresses(t *testing.T) {
	d := digitaloceanDroplet{Status: "active", Tags: []string{"web"}}
	d.Networks.V4 = []digitaloceanAddress{
		{Type: "private", IP: "8.8.8.8"}, {Type: "private", IP: "10.1.2.3"},
		{Type: "private", IP: "8.8.8.8"}, {Type: "private", IP: "1.1.1.1"},
	}
	m := d.machine()
	if len(m.Addresses) != 0 || len(m.Networks) != 1 || !slices.Equal(m.Networks[0].Addresses, []string{"8.8.8.8", "10.1.2.3", "1.1.1.1"}) {
		t.Fatalf("private Droplet %#v", m)
	}
	d.Networks.V4 = append(d.Networks.V4,
		digitaloceanAddress{Type: "public", IP: "1.1.1.1"}, // conflicting classification
		digitaloceanAddress{Type: "public", IP: "10.1.2.4"},
		digitaloceanAddress{Type: "public", IP: "2606:4700:4700::1111"},
		digitaloceanAddress{IP: "8.8.4.4"},
	)
	d.Networks.V6 = []digitaloceanAddress{
		{Type: "public", IP: "8.8.4.4"}, {Type: "public", IP: "::ffff:8.8.4.4"},
		{Type: "public", IP: "2606:4700:4700::1111%eth0"}, {Type: "public", IP: "2606:4700:4700::1001"},
	}
	m = d.machine()
	if !slices.Equal(m.Addresses, []string{"2606:4700:4700::1001"}) {
		t.Fatalf("unverified SSH destinations %v", m.Addresses)
	}
}

func TestDigitalOceanChecksWorkerTagsBeforeAccessAndChanges(t *testing.T) {
	ctx := t.Context()
	const (
		standalone = `,"tags":[]`
		worker     = `,"tags":["k8s","k8s:bd5f5959-5e1e-4205-a714-a914373942af","k8s:worker"]`
	)
	// A team can have only GPU Droplets. Keep the public IP, identity
	// and state unchanged when access changes between provider reads.
	droplet := func(tags string) string {
		return `{"id":42,"name":"train","status":"active","locked":false,"gpu_info":{"count":1},
			"networks":{"v4":[{"type":"public","ip_address":"1.1.1.1"},{"type":"private","ip_address":"8.8.8.8"}]}` + tags + "}"
	}
	listTags, detailTags := standalone, standalone
	denyTagRead := false
	c := digitaloceanTestClient(t, func(method, uri, body string) (int, string) {
		if method != "GET" || body != "" {
			t.Fatalf("restricted operation reached provider %s %s", method, uri)
		}
		switch uri {
		case "/v2/droplets?per_page=200&page=1":
			return 200, `{"droplets":[],"meta":{"total":0}}`
		case "/v2/droplets?type=gpus&per_page=200&page=1":
			return 200, `{"droplets":[` + droplet(listTags) + `],"meta":{"total":1}}`
		case "/v2/tags?per_page=1":
			if denyTagRead {
				return 403, `{"message":"sensitive"}`
			}
			return 200, `{"tags":[],"meta":{"total":0}}`
		case "/v2/droplets/42/snapshots?per_page=200&page=1":
			return 200, `{"snapshots":[],"meta":{"total":0}}`
		case "/v2/droplets/42":
			return 200, `{"droplet":` + droplet(detailTags) + "}"
		default:
			t.Fatalf("unexpected endpoint %s", uri)
			return 500, ""
		}
	})
	store := vmAccountsFixture(t)
	accounts := NewAccounts(store.Store, store.Sealer)
	rev, err := accounts.Save(ctx, 1, c.provider, c.credentials, "")
	if err != nil {
		t.Fatal(err)
	}
	sshAvailable := true
	local := newService(testRunner{availableFunc: func(context.Context, string) bool { return sshAvailable }})
	t.Cleanup(local.Close)
	cloud := newCloud(accounts, local, digitaloceanDriver{})
	cloud.client = c.client
	t.Cleanup(cloud.Close)
	view := cloud.For(1)
	id := cloudID(rev, "42")
	editable, err := view.Detail(ctx, c.provider, id)
	if err != nil || !slices.Contains(editable.Actions, "shutdown") || !slices.Contains(editable.Actions, "snapshot") ||
		!slices.Equal(editable.SSH, []string{"1.1.1.1"}) || !slices.Equal(editable.KeySSH, editable.SSH) ||
		!slices.Equal(editable.Addresses, editable.SSH) || len(editable.Networks) != 2 ||
		!slices.Equal(editable.Networks[1].Addresses, []string{"8.8.8.8"}) {
		t.Fatalf("standalone GPU Droplet %#v, %v", editable, err)
	}
	// A test failure must never start a process or open a network socket.
	// Disable host SSH and use an empty key for all connection attempts.
	sshAvailable = false
	for _, tc := range []struct {
		name, listed, current, note string
		denyTagRead                 bool
	}{
		{"worker in list", worker, standalone, "Kubernetes", false},
		{"worker in detail", standalone, worker, "Kubernetes", false},
		{"canonical capitalization", standalone, `,"tags":["K8S:Worker"]`, "Kubernetes", false},
		{"missing in list", "", standalone, "tag:read", false},
		{"missing in detail", standalone, "", "tag:read", false},
		{"null tags", standalone, `,"tags":null`, "tag:read", false},
		{"null tag", standalone, `,"tags":[null]`, "tag:read", false},
		{"scope denied with empty tags", standalone, standalone, "tag:read", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			listTags, detailTags, denyTagRead = tc.listed, tc.current, tc.denyTagRead
			m, err := view.Detail(ctx, c.provider, id)
			if err != nil || m.State != "running" || !m.noGuestAccess || !strings.Contains(m.Note, tc.note) ||
				strings.Contains(m.Note, "sensitive") || len(m.Actions)+len(m.SSH)+len(m.KeySSH) != 0 {
				t.Fatalf("restricted Droplet %#v, %v", m, err)
			}
			conn := Connection{TargetToken: editable.TargetToken, User: "root", Address: "1.1.1.1"}
			if _, err := view.Connect(ctx, c.provider, id, conn, 24, 80); err != errInvalid {
				t.Fatalf("password SSH accepted a stale destination: %v", err)
			}
			conn.Key = &LoginKey{}
			if _, err := view.Connect(ctx, c.provider, id, conn, 24, 80); err != errConflict {
				t.Fatalf("key SSH accepted a stale destination: %v", err)
			}
			change := Change{Action: "shutdown", TargetToken: editable.TargetToken}
			if err := view.Change(ctx, c.provider, id, change); err != errConflict {
				t.Fatalf("accepted a stale action: %v", err)
			}
		})
	}
}

func TestDigitalOceanChanges(t *testing.T) {
	driver := digitaloceanDriver{}
	for _, test := range []struct {
		action, snapshot, state, method, path, body string
	}{
		{"start", "", "stopped", "POST", "/droplets/1/actions", `{"type":"power_on"}`},
		{"shutdown", "", "running", "POST", "/droplets/1/actions", `{"type":"shutdown"}`},
		{"restart", "", "running", "POST", "/droplets/1/actions", `{"type":"reboot"}`},
		{"force-stop", "", "running", "POST", "/droplets/1/actions", `{"type":"power_off"}`},
		{"delete", "", "stopped", "DELETE", "/droplets/1", ""},
		{"snapshot", "before", "running", "POST", "/droplets/1/actions", `{"name":"before","type":"snapshot"}`},
		{"restore", "71", "stopped", "POST", "/droplets/1/actions", `{"image":71,"type":"restore"}`},
		{"delete-snapshot", "71", "running", "DELETE", "/snapshots/71", ""},
	} {
		t.Run(test.action, func(t *testing.T) {
			calls := 0
			c := digitaloceanTestClient(t, func(method, uri, body string) (int, string) {
				calls++
				if method != test.method || uri != "/v2"+test.path || body != test.body {
					t.Fatalf("unexpected request %s %s %s", method, uri, body)
				}
				if method == "DELETE" {
					return 204, ""
				}
				return 201, `{"action":{"id":2,"status":"in-progress"}}`
			})
			m := Machine{ID: "1", State: test.state, Actions: []string{test.action}, Snapshots: []Snapshot{{ID: "71", Name: "first"}}}
			if err := driver.change(t.Context(), c, m, Change{Action: test.action, Snapshot: test.snapshot}); err != nil || calls != 1 {
				t.Fatalf("change failed after %d calls: %v", calls, err)
			}
		})
	}
	c := digitaloceanTestClient(t, func(_, _, _ string) (int, string) {
		t.Fatal("invalid action reached provider")
		return 500, ""
	})
	m := Machine{ID: "1", State: "running", Actions: []string{"delete", "restore", "delete-snapshot", "snapshot"}, Snapshots: []Snapshot{{ID: "71"}, {ID: "../123"}}}
	for _, ch := range []Change{{Action: "delete"}, {Action: "restore", Snapshot: "71"}, {Action: "delete-snapshot", Snapshot: "../123"}, {Action: "snapshot", Snapshot: "bad/request"}, {Action: "reset"}} {
		if driver.change(t.Context(), c, m, ch) == nil {
			t.Fatalf("accepted %+v", ch)
		}
	}
	for _, id := range []string{"-1", "0", "01", "+1", "1?all", "../droplets", "9223372036854775808"} {
		m.ID = id
		if _, err := driver.detail(t.Context(), c, m); err == nil {
			t.Fatalf("accepted ID %q", id)
		}
	}
}

func TestDigitalOceanCreationRechecksSelections(t *testing.T) {
	driver := digitaloceanDriver{}
	writes := 0
	hasKey := true
	released := "2024-05-01T00:00:00Z"
	client := digitaloceanTestClient(t, func(method, uri, body string) (int, string) {
		switch method + " " + uri {
		case "GET /v2/regions?per_page=200&page=1":
			return 200, `{"regions":[{"slug":"sfo3","name":"San Francisco 3","available":true,"features":["ipv6"],"sizes":["s-1vcpu-2gb"]},
			{"slug":"nyc1","name":"New York 1","available":true},{"slug":"ams1","name":"Amsterdam 1","available":false}],"meta":{"total":3}}`
		case "GET /v2/sizes?per_page=200&page=1":
			return 200, `{"sizes":[{"slug":"s-1vcpu-2gb","disk":40,"memory":2048,"vcpus":1,"available":true,"regions":["sfo3"],"price_hourly":0.01},
			{"slug":"sold-out","available":false,"regions":["sfo3"]}],"meta":{"total":2}}`
		case "GET /v2/images?type=distribution&per_page=200&page=1":
			return 200, `{"images":[{"id":77,"type":"snapshot","public":true,"created_at":"` + released + `","name":"24.04","distribution":"Ubuntu","status":"available","regions":["sfo3"],"min_disk_size":25},
			{"id":78,"type":"base","public":true,"name":"large","regions":["sfo3"],"min_disk_size":80},
			{"id":79,"name":"private","public":false,"regions":["sfo3"]}],"meta":{"total":3}}`
		case "GET /v2/account/keys?per_page=200&page=1":
			if !hasKey {
				return 200, `{"ssh_keys":[],"meta":{"total":0}}`
			}
			return 200, `{"ssh_keys":[{"id":99,"name":"laptop","public_key":"sensitive"}],"meta":{"total":1}}`
		case "POST /v2/droplets":
			writes++
			expected := `{"image":77,"ipv6":true,"name":"web","public_networking":true,"region":"sfo3","size":"s-1vcpu-2gb","ssh_keys":[99]}`
			if writes == 2 {
				expected = `{"image":77,"ipv6":false,"name":"web","public_networking":false,"region":"sfo3","size":"s-1vcpu-2gb","ssh_keys":[99]}`
			}
			if body != expected {
				t.Fatalf("unexpected creation body %s", body)
			}
			return 202, `{"droplet":{"id":2,"status":"new"}}`
		default:
			t.Fatalf("unexpected endpoint %s %s", method, uri)
			return 500, ""
		}
	})
	fields, err := driver.choices(t.Context(), client)
	if err != nil || len(fields) != 5 || len(fields[0].Options) != 2 || len(fields[1].Options) != 1 || len(fields[2].Options) != 2 ||
		len(fields[3].Options) != 1 || fields[4].Optional || !strings.Contains(fields[1].Options[0].Label, "2 GiB RAM") || fields[2].Options[0].Value != "77" {
		t.Fatalf("choices %#v, %v", fields, err)
	}
	if data, _ := json.Marshal(fields); strings.Contains(string(data), "sensitive") {
		t.Fatal("SSH key material leaked")
	}
	opt := map[string]string{"region": "sfo3", "size": "s-1vcpu-2gb", "image": "77", "sshKey": "99", "network": "dual"}
	if err := driver.create(t.Context(), client, CreateRequest{Name: "web", Options: opt}); err != nil || writes != 1 {
		t.Fatalf("create, %v (%d writes)", err, writes)
	}
	for field, value := range map[string]string{"region": "nyc1", "size": "sold-out", "image": "78", "sshKey": "100", "network": "bogus", "user_data": "bad"} {
		edit := maps.Clone(opt)
		edit[field] = value
		if err := driver.create(t.Context(), client, CreateRequest{Name: "web", Options: edit}); err == nil || writes != 1 {
			t.Fatalf("accepted %s=%s", field, value)
		}
	}
	opt["network"] = ""
	if err := driver.create(t.Context(), client, CreateRequest{Name: "web", Options: opt}); err == nil || writes != 1 {
		t.Fatal("a blank network choice enabled public networking")
	}
	opt["network"] = "private"
	if err := driver.create(t.Context(), client, CreateRequest{Name: "web", Options: opt}); err != nil || writes != 2 {
		t.Fatalf("could not create a private Droplet: %v", err)
	}
	released = "2022-04-30T23:59:59Z"
	if err := driver.create(t.Context(), client, CreateRequest{Name: "web", Options: opt}); err == nil || writes != 2 {
		t.Fatal("allowed a private Droplet with an incompatible image")
	}
	opt["network"] = "ipv4"
	hasKey = false
	if err := driver.create(t.Context(), client, CreateRequest{Name: "web", Options: opt}); err == nil || writes != 2 {
		t.Fatal("created a Droplet after removal of its SSH key")
	}
}

func TestDigitalOceanResizeKeepsSeriesAndDisk(t *testing.T) {
	driver := digitaloceanDriver{}
	active := false
	const droplet = `{"id":42,"name":"db","status":"off","locked":false,"tags":[],"size_slug":"s-1vcpu-2gb-amd","region":{"slug":"sfo3"},"disk":50,"vcpus":1,"memory":2048}`
	source := droplet
	tags := "[]"
	const size = `{"slug":"s-2vcpu-4gb-amd","regions":["sfo3"],"available":true,"vcpus":2,"memory":4096,"disk":80}`
	sizes := []string{strings.Replace(size, "-amd", "-intel", 1), strings.Replace(size, "80", "40", 1), strings.Replace(size, "sfo3", "nyc1", 1)}
	writes := 0
	c := digitaloceanTestClient(t, func(method, uri, body string) (int, string) {
		switch method + " " + uri {
		case "GET /v2/droplets?per_page=200&page=1":
			return 200, `{"droplets":[` + droplet + `],"meta":{"total":1}}`
		case "GET /v2/droplets?type=gpus&per_page=200&page=1":
			return 200, `{"droplets":[],"meta":{"total":0}}`
		case "GET /v2/tags?per_page=1":
			return 200, `{"tags":[{"name":"other"}],"meta":{"total":1}}`
		case "GET /v2/droplets/42":
			current := strings.Replace(source, "[]", tags, 1)
			if active {
				current = strings.Replace(current, `"off"`, `"active"`, 1)
			}
			return 200, `{"droplet":` + current + `}`
		case "GET /v2/sizes?per_page=200&page=1":
			return 200, fmt.Sprintf(`{"sizes":[%s],"meta":{"total":%d}}`, strings.Join(sizes, ","), len(sizes))
		case "POST /v2/droplets/42/actions":
			writes++
			if body != `{"disk":false,"size":"s-2vcpu-4gb-amd","type":"resize"}` {
				t.Fatalf("unsafe resize request %s", body)
			}
			return 201, `{"action":{"status":"completed"}}`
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
		return driver.change(t.Context(), c, list[0], Change{Action: "resize", CPUs: 2, MemoryMiB: 4096})
	}
	if resize() == nil || writes != 0 {
		t.Fatal("matched another CPU family, smaller disk or unavailable region")
	}
	sizes = append(sizes, size)
	if err := resize(); err != nil || writes != 1 {
		t.Fatalf("resize failed: %v (%d writes)", err, writes)
	}
	active = true
	if resize() == nil || writes != 1 {
		t.Fatal("resized a running Droplet")
	}
	active = false
	for _, tags = range []string{`["k8s:worker"]`, "null"} {
		if resize() == nil || writes != 1 {
			t.Fatalf("resized a Droplet after its tags changed to %s", tags)
		}
	}
	tags = "[]"
	source = strings.Replace(droplet, "-amd", "-intel", 1)
	var other digitaloceanDroplet
	if err := json.Unmarshal([]byte(source), &other); err != nil {
		t.Fatal(err)
	}
	if targetToken("digitalocean", "rev", other.machine()) == targetToken("digitalocean", "rev", list[0]) {
		t.Error("a different processor family kept the same review")
	}
	if resize() != errConflict || writes != 1 {
		t.Fatal("changed processor family during the size lookup")
	}
	source = droplet
	sizes = append(sizes, size)
	if resize() == nil || writes != 1 {
		t.Fatal("accepted an ambiguous size")
	}
}

func TestDigitalOceanNeverReturnsProviderErrorText(t *testing.T) {
	for _, code := range []int{201, 403, 429, 500} {
		c := digitaloceanTestClient(t, func(_, _, _ string) (int, string) {
			return code, `{"action":{"status":"errored","message":"sensitive"},"message":"sensitive"}`
		})
		err := (digitaloceanDriver{}).change(t.Context(), c, Machine{ID: "1", State: "running", Actions: []string{"shutdown"}}, Change{Action: "shutdown"})
		if err == nil || strings.Contains(err.Error(), "sensitive") {
			t.Fatalf("unsafe result for %d: %v", code, err)
		}
	}
}

func TestDigitalOceanDetailRechecksMutationTarget(t *testing.T) {
	driver := digitaloceanDriver{}
	stale := Machine{ID: "23", State: "stopped", Actions: []string{"delete", "restore"}, Snapshots: []Snapshot{{ID: "7"}}}
	for _, tc := range []struct {
		current  string
		mismatch bool
	}{
		{`{"id":23,"name":"app","status":"active","locked":false,"tags":[]}`, false},
		{`{"id":23,"name":"app","status":"off","locked":true,"tags":[]}`, false},
		{`{"id":23,"name":"app","status":"off","tags":[]}`, false},
		{`{"id":23,"name":"app","status":"new","locked":false,"tags":[]}`, false},
		{`{"id":24,"name":"app","status":"off","locked":false,"tags":[]}`, true},
	} {
		snapshotsRead := false
		c := digitaloceanTestClient(t, func(method, uri, body string) (int, string) {
			if method != "GET" || body != "" {
				t.Fatal("unsafe action reached provider")
			}
			switch uri {
			case "/v2/droplets/23/snapshots?per_page=200&page=1":
				snapshotsRead = true
				return 200, `{"snapshots":[{"id":8,"name":"recent","type":"snapshot"}],"meta":{"total":1}}`
			case "/v2/droplets/23":
				if !snapshotsRead {
					t.Fatal("state check preceded snapshot pagination")
				}
				return 200, `{"droplet":` + tc.current + `}`
			default:
				t.Fatalf("unexpected endpoint %s", uri)
				return 500, ""
			}
		})
		m, err := driver.detail(t.Context(), c, stale)
		if tc.mismatch {
			if err != errConflict {
				t.Fatalf("accepted another Droplet: %v", err)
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
