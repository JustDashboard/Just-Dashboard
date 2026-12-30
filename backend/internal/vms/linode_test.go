package vms

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// v4 omits the locks property even when the Linode is locked.
const linodeTestFields = `"id":42,"label":"db1","region":"us-east","status":"offline","image":"linode/debian13",
	"created":"2026-09-11T00:00:00","type":"g6-standard-2","ipv4":["172.105.9.17","192.168.10.5"],"ipv6":"2600:3c03::1/128",
	"specs":{"vcpus":2,"memory":4096,"disk":81920},"backups":{"enabled":true,"available":true},
	"lke_cluster_id":null,"watchdog_enabled":true,"tags":["hidden"],"root_pass":"hidden"`

const linodeTestVM = `{` + linodeTestFields + `}`
const linodeTestUnlocked = `{` + linodeTestFields + `,"locks":[]}`
const linodeTestIPs = `{"ipv4":{
	"public":[{"address":"172.105.9.17","public":true,"type":"ipv4","linode_id":42,"region":"us-east",
		"assigned_entity":{"id":42,"type":"linode","url":"/v4/linode/instances/42"},"vpc_nat_1_1":null}],
	"private":[{"address":"192.168.10.5","public":false,"type":"ipv4","linode_id":42,"region":"us-east"}],
	"shared":[],"reserved":[],"vpc":[]},
	"ipv6":{"slaac":{"address":"2600:3c03:0::1","public":true,"type":"ipv6","linode_id":42,"prefix":64,"region":"us-east"},
		"global":[],"link_local":{"address":"fe80::11","public":false}}}`

type linodeTestTransport func(*http.Request) (int, string)

func (f linodeTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	code, body := f(r)
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}

func linodeTestClient(t *testing.T, respond linodeTestTransport) cloudClient {
	t.Helper()
	transport := linodeTestTransport(func(r *http.Request) (int, string) {
		auth := "Bearer fake_linode_token"
		if r.URL.Path == "/v4/images" {
			auth = ""
		}
		betaRead := r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/v4beta/linode/instances/")
		if r.URL.Scheme != "https" || r.URL.Host != "api.linode.com" || (!strings.HasPrefix(r.URL.Path, "/v4/") && !betaRead) ||
			r.Header.Get("Authorization") != auth || strings.Contains(r.URL.String(), "fake_linode_token") {
			t.Fatalf("unexpected Linode endpoint or credentials for %s", r.URL)
		}
		return respond(r)
	})
	return cloudClient{provider: "linode", credentials: CloudCredentials{"token": "fake_linode_token"}, client: &http.Client{Transport: transport}}
}

func linodePage(page, pages, total int, items string) string {
	return fmt.Sprintf(`{"page":%d,"pages":%d,"results":%d,"data":[%s]}`, page, pages, total, items)
}

func TestLinodeInventoryAndBackupRestore(t *testing.T) {
	d := linodeDriver{}
	restores := 0
	c := linodeTestClient(t, func(r *http.Request) (int, string) {
		switch r.Method + " " + r.URL.RequestURI() {
		case "GET /v4/linode/instances?page_size=200&page=1":
			return 200, linodePage(1, 2, 2, linodeTestVM)
		case "GET /v4/linode/instances?page_size=200&page=2":
			return 200, linodePage(2, 2, 2, `{"id":43,"label":"other","status":"stopped"}`)
		case "GET /v4beta/linode/instances/42":
			return 200, linodeTestUnlocked
		case "GET /v4/linode/instances/42/ips":
			return 200, linodeTestIPs
		case "GET /v4/linode/instances/42/disks?page_size=200&page=1":
			return 200, linodePage(1, 1, 2, `{"id":12,"label":"Debian 13","size":81408,"filesystem":"ext4"},{"id":13,"label":"swap","size":512,"filesystem":"swap"}`)
		case "GET /v4/linode/instances/42/backups":
			return 200, `{"automatic":[{"id":134,"status":"successful","available":true,"created":"2026-09-18T23:50:30"},
				{"id":135,"status":"successful","available":false},{"id":136,"status":"failed","available":true}],
				"snapshot":{"current":{"id":137,"label":"first","status":"successful","available":true},"in_progress":null}}`
		case "POST /v4/linode/instances/42/backups/137/restore":
			restores++
			checkVultrLinodeBody(t, r, `{"linode_id":42,"overwrite":true}`)
			return 200, "{}"
		default:
			t.Fatalf("unexpected %s %s", r.Method, r.URL)
			return 500, ""
		}
	})
	machines, err := d.list(t.Context(), c)
	if err != nil || len(machines) != 2 || machines[0].ID != "42" || machines[0].State != "stopped" || machines[0].Project != "us-east" ||
		machines[1].State != "unknown" || len(machines[1].Actions) != 0 || slices.Contains(machines[0].Actions, "delete") || len(machines[0].Addresses) != 0 {
		t.Fatalf("inventory = %+v / %v", machines, err)
	}
	m, err := d.detail(t.Context(), c, machines[0])
	if err != nil || m.CPUs != 2 || m.MemoryMiB != 4096 || m.DiskGiB != 80 || m.OS != "debian13" || len(m.Disks) != 2 ||
		m.Disks[1].SizeGiB != 0.5 || m.Disks[0].Format != "ext4" || m.Autostart != nil || len(m.Networks) != 2 ||
		!slices.Equal(m.Addresses, []string{"172.105.9.17", "2600:3c03::1"}) || !slices.Equal(m.Networks[1].Addresses, []string{"192.168.10.5"}) {
		t.Fatalf("detail = %+v / %v", m, err)
	}
	data, _ := json.Marshal(m)
	if strings.Contains(string(data), "hidden") || len(m.Snapshots) != 2 || m.Snapshots[0].Created != "2026-09-18T23:50:30Z" ||
		m.Snapshots[1].Name != "first" || !slices.Contains(m.Actions, "restore") || slices.Contains(m.Actions, "snapshot") {
		t.Fatalf("unsafe or incomplete detail %+v", m)
	}
	for _, id := range []string{"135", "136", "00", "-1", "/", "137/../../41", "999"} {
		if err := d.change(t.Context(), c, m, Change{Action: "restore", Snapshot: id}); err == nil {
			t.Fatalf("allowed backup %q", id)
		}
	}
	restore := Change{Action: "restore", Snapshot: "137"}
	if err := d.change(t.Context(), c, m, restore); err != nil || restores != 1 {
		t.Fatalf("restore: %v (%d calls)", err, restores)
	}
	m.State = "running"
	if err := d.change(t.Context(), c, m, restore); err == nil || restores != 1 {
		t.Fatal("restored a running Linode")
	}
}

func TestLinodeSnapshotOnlyWhenSlotIsEmpty(t *testing.T) {
	for _, test := range []struct {
		slot             string
		allow, malformed bool
	}{
		{`{"current":null,"in_progress":null}`, true, false},
		{`{"current":{"id":2,"status":"failed"},"in_progress":null}`, false, false},
		{`{"current":null,"in_progress":{"id":2,"status":"running"}}`, false, false},
		{`{"current":null}`, false, true},
		{`{"current":{},"in_progress":null}`, false, true},
	} {
		posts := 0
		c := linodeTestClient(t, func(r *http.Request) (int, string) {
			if r.URL.Path != "/v4/linode/instances/42/backups" {
				t.Fatalf("unexpected backups path %s", r.URL)
			}
			if r.Method == "GET" {
				return 200, `{"automatic":[],"snapshot":` + test.slot + `}`
			}
			if r.Method != "POST" {
				t.Fatalf("unexpected method %s", r.Method)
			}
			checkVultrLinodeBody(t, r, `{"label":"checkpoint"}`)
			posts++
			return 200, `{"id":18,"label":"checkpoint","status":"pending","type":"snapshot"}`
		})
		m := Machine{ID: "42", State: "running"}
		err := linodeSnapshots(t.Context(), c, &m, true)
		if (err != nil) != test.malformed || slices.Contains(m.Actions, "snapshot") != test.allow {
			t.Fatalf("slot %s: actions=%v err=%v", test.slot, m.Actions, err)
		}
		err = (linodeDriver{}).change(t.Context(), c, m, Change{Action: "snapshot", Snapshot: "checkpoint"})
		if (err == nil) != test.allow || (posts == 1) != test.allow {
			t.Fatalf("slot %s: posts=%d err=%v", test.slot, posts, err)
		}
	}
}

func TestLinodeSnapshotSlotRecheckedAfterNetworkLookup(t *testing.T) {
	occupied, posts := false, 0
	backupsUnavailable := false
	c := linodeTestClient(t, func(r *http.Request) (int, string) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v4beta/linode/instances/42":
			return 200, linodeTestUnlocked
		case "GET /v4/linode/instances/42/disks":
			return 200, linodePage(1, 1, 0, "")
		case "GET /v4/linode/instances/42/backups":
			if backupsUnavailable {
				return http.StatusServiceUnavailable, ""
			}
			if occupied {
				return 200, `{"automatic":[],"snapshot":{"current":{"id":90,"status":"successful","available":true},"in_progress":null}}`
			}
			return 200, `{"automatic":[],"snapshot":{"current":null,"in_progress":null}}`
		case "GET /v4/linode/instances/42/ips":
			occupied = true
			return 200, linodeTestIPs
		case "POST /v4/linode/instances/42/backups":
			posts++
			return 200, `{"id":91,"type":"snapshot","status":"pending","label":"checkpoint"}`
		default:
			t.Fatalf("unexpected %s %s", r.Method, r.URL)
			return 500, ""
		}
	})
	d := linodeDriver{}
	m, err := d.detail(t.Context(), c, Machine{ID: "42", State: "stopped"})
	if err != nil || !occupied {
		t.Fatalf("detail: %v", err)
	}
	change := Change{Action: "snapshot", Snapshot: "checkpoint"}
	err = d.change(t.Context(), c, m, change)
	if err != errConflict || posts != 0 {
		t.Fatalf("replaced an existing snapshot: %v, %d posts", err, posts)
	}
	backupsUnavailable = true
	if err := d.change(t.Context(), c, m, change); err == nil || err == errConflict || posts != 0 {
		t.Fatalf("failed slot lookup: %v, %d posts", err, posts)
	}
}

func TestLinodePowerAndDelete(t *testing.T) {
	d := linodeDriver{}
	for _, test := range []struct{ status, action, request, body string }{
		{"offline", "start", "POST /v4/linode/instances/123/boot", "{}"},
		{"running", "shutdown", "POST /v4/linode/instances/123/shutdown", ""},
		{"offline", "delete", "DELETE /v4/linode/instances/123", ""},
	} {
		calls := 0
		c := linodeTestClient(t, func(r *http.Request) (int, string) {
			if test.action == "delete" && r.Method+" "+r.URL.Path == "GET /v4/linode/instances/123/disks" {
				return 200, linodePage(1, 1, 0, "")
			}
			if test.action == "delete" && r.Method+" "+r.URL.Path == "GET /v4beta/linode/instances/123" {
				return 200, `{"id":123,"status":"offline","locks":[]}`
			}
			calls++
			if r.Method+" "+r.URL.RequestURI() != test.request {
				t.Fatalf("unexpected %s %s", r.Method, r.URL)
			}
			checkVultrLinodeBody(t, r, test.body)
			return 200, "{}"
		})
		m := (linodeInstance{ID: 123, Status: test.status, Locks: []string{}}).machine()
		m.dependencyRevision += "." + linodeDiskRevision([]linodeDisk{})
		change := Change{Action: test.action}
		if err := validateChange(m, change); err != nil {
			t.Fatal(err)
		}
		if err := d.change(t.Context(), c, m, change); err != nil || calls != 1 {
			t.Fatalf("%s: %v (%d calls)", test.action, err, calls)
		}
	}
	for _, v := range []linodeInstance{{Status: "stopped"}, {Status: "offline"}, {Status: "offline", Locks: []string{"cannot_delete"}},
		{Status: "running"}, {Status: "billing_suspension"}, {Status: "provisioning"}, {Status: "offline", Cluster: 7}} {
		if slices.Contains(v.machine().Actions, "delete") {
			t.Fatalf("unsafe deletion allowed for %+v", v)
		}
	}
	c := linodeTestClient(t, func(r *http.Request) (int, string) {
		if r.Method != "GET" || r.URL.Path != "/v4/linode/instances/42" {
			t.Fatalf("unsafe request %s %s", r.Method, r.URL)
		}
		return 200, `{"id":43}`
	})
	if _, err := d.detail(t.Context(), c, Machine{ID: "42"}); err != errConflict {
		t.Fatalf("wrong identity: %v", err)
	}
	for _, id := range []string{"0", "-2", "04", "42?change", "../42", "https://example.org"} {
		if err := d.change(t.Context(), c, Machine{ID: id, State: "stopped"}, Change{Action: "delete"}); err == nil {
			t.Fatalf("allowed invalid Linode id %q", id)
		}
	}
}

func TestLinodeRejectsIncompleteResults(t *testing.T) {
	for _, pages := range [][]string{
		{`{}`}, {`{"data":[],"page":1,"pages":1}`}, {linodePage(1, 1, 2, linodeTestVM)},
		{linodePage(1, 2, 2, linodeTestVM), linodePage(1, 2, 2, linodeTestVM)},
		{linodePage(1, 2, 2, linodeTestVM), linodePage(2, 2, 2, linodeTestVM)},
		{linodePage(1, 2, 2, linodeTestVM), linodePage(2, 2, 3, linodeTestVM)},
		{linodePage(1, 26, 26, linodeTestVM)}, {linodePage(1, 2, 2, "")}, {linodePage(1, 1, 1, `{"id":0}`)},
	} {
		c := linodeTestClient(t, func(r *http.Request) (int, string) {
			if len(pages) == 0 {
				t.Fatalf("unexpected additional request %s", r.URL)
			}
			body := pages[0]
			pages = pages[1:]
			return 200, body
		})
		if result, err := (linodeDriver{}).list(t.Context(), c); err == nil || len(result) != 0 {
			t.Fatalf("unsafe result %v, %v", result, err)
		}
	}
}

func TestLinodeResizePreservesCPUClassAndDisks(t *testing.T) {
	const current = `{"id":"g6-standard-2","class":"standard","memory":4096,"disk":81920,"vcpus":2}`
	const target = `{"id":"g6-standard-4","class":"standard","memory":8192,"disk":163840,"vcpus":4}`
	const dedicated = `{"id":"g6-dedicated-4","class":"dedicated","memory":8192,"disk":163840,"vcpus":4}`
	for _, test := range []struct {
		plan, instance, afterAvailability string
		allow                             bool
	}{
		{target, linodeTestUnlocked, linodeTestUnlocked, true},
		{strings.Replace(target, "163840", "40960", 1), linodeTestUnlocked, "", false},
		{target, strings.Replace(linodeTestUnlocked, "offline", "running", 1), "", false},
		{target, strings.Replace(linodeTestUnlocked, "4096", "8192", 1), "", false},
		{target + "," + strings.Replace(target, "standard-4", "standard-new", 1), linodeTestUnlocked, "", false},
		{target, linodeTestVM, "", false},
		{target, linodeTestUnlocked, strings.Replace(linodeTestUnlocked, "offline", "running", 1), false},
		{target, linodeTestUnlocked, linodeTestVM, false},
	} {
		posts := 0
		available, rechecked := false, false
		c := linodeTestClient(t, func(r *http.Request) (int, string) {
			switch r.Method + " " + r.URL.RequestURI() {
			case "GET /v4/linode/types?page_size=200&page=1":
				items := current + "," + dedicated + "," + test.plan
				return 200, linodePage(1, 1, strings.Count(items, `"id"`), items)
			case "GET /v4beta/linode/instances/42":
				if available {
					rechecked = true
					return 200, test.afterAvailability
				}
				return 200, test.instance
			case "GET /v4/regions/us-east/availability":
				available = true
				return 200, `[{"region":"us-east","plan":"g6-standard-4","available":true}]`
			case "POST /v4/linode/instances/42/resize":
				posts++
				checkVultrLinodeBody(t, r, `{"type":"g6-standard-4","allow_auto_disk_resize":false,"migration_type":"cold"}`)
				return 200, "{}"
			default:
				t.Fatalf("unexpected %s %s", r.Method, r.URL)
				return 500, ""
			}
		})
		var v linodeInstance
		if err := json.Unmarshal([]byte(linodeTestUnlocked), &v); err != nil {
			t.Fatal(err)
		}
		change := Change{Action: "resize", CPUs: 4, MemoryMiB: 8192}
		if err := validateChange(v.machine(), change); err != nil {
			t.Fatal(err)
		}
		err := (linodeDriver{}).change(t.Context(), c, v.machine(), change)
		if (err == nil) != test.allow || posts > 1 || (posts == 1) != test.allow || rechecked != (test.afterAvailability != "") {
			t.Fatalf("resize %+v: %d posts, %v", test, posts, err)
		}
	}
}

func TestLinodeChecksLocksAndRechecksTargetAfterLookups(t *testing.T) {
	d := linodeDriver{}
	const backup = `{"automatic":[{"id":73,"status":"successful","available":true,"type":"auto"}],
		"snapshot":{"current":null,"in_progress":null}}`
	locked := strings.Replace(linodeTestUnlocked, `"locks":[]`, `"locks":["cannot_delete"]`, 1)
	restricted := []string{
		linodeTestVM,
		strings.Replace(linodeTestUnlocked, `"locks":[]`, `"locks":null`, 1),
		locked,
		strings.Replace(locked, "cannot_delete", "cannot_delete_with_subresources", 1),
		strings.Replace(locked, "cannot_delete", "unknown_lock", 1),
	}
	current := linodeTestUnlocked
	betaUnavailable := false
	var reads []string
	writes := 0
	c := linodeTestClient(t, func(r *http.Request) (int, string) {
		if r.Method != "GET" {
			writes++
			return 200, `{}`
		}
		reads = append(reads, r.URL.Path)
		switch r.URL.RequestURI() {
		case "/v4/linode/instances?page_size=200&page=1":
			return 200, linodePage(1, 1, 1, linodeTestVM)
		case "/v4beta/linode/instances/42":
			if betaUnavailable {
				return 503, `{"errors":[{"reason":"hidden"}]}`
			}
			return 200, current
		case "/v4/linode/instances/42":
			if !betaUnavailable {
				t.Fatal("unexpected v4 fallback")
			}
			return 200, linodeTestVM
		case "/v4/linode/instances/42/disks?page_size=200&page=1":
			return 200, linodePage(1, 1, 1, `{"id":1,"label":"boot","filesystem":"ext4","size":81408}`)
		case "/v4/linode/instances/42/backups":
			return 200, backup
		case "/v4/linode/instances/42/ips":
			return 200, linodeTestIPs
		default:
			t.Fatalf("unexpected request %s", r.URL)
			return 500, ""
		}
	})
	listed, err := d.list(t.Context(), c)
	if err != nil || len(listed) != 1 || !slices.Equal(listed[0].Actions, []string{"start"}) {
		t.Fatalf("v4 listing assumed deletion was safe: %+v, %v", listed, err)
	}
	betaUnavailable = true
	fallback, err := d.detail(t.Context(), c, listed[0])
	if err != nil || len(fallback.Disks) != 1 || !slices.Equal(fallback.Actions, []string{"start", "snapshot"}) ||
		strings.Contains(fallback.Note, "hidden") || !strings.Contains(fallback.Note, "locks") {
		t.Fatalf("beta unavailable: %+v, %v", fallback, err)
	}
	betaUnavailable = false
	for _, current = range restricted {
		m, err := d.detail(t.Context(), c, listed[0])
		if err != nil || !slices.Equal(m.Actions, []string{"start", "snapshot"}) || !strings.Contains(m.Note, "locks") {
			t.Fatalf("protection absent or enabled: %+v, %v", m, err)
		}
		for _, change := range []Change{{Action: "delete"}, {Action: "restore", Snapshot: "73"}, {Action: "resize", CPUs: 4, MemoryMiB: 8192}} {
			if err := d.change(t.Context(), c, m, change); err != errConflict || writes != 0 {
				t.Fatalf("allowed %s without confirmed empty locks: %v, writes=%d", change.Action, err, writes)
			}
		}
	}
	changed := append(restricted,
		strings.Replace(linodeTestUnlocked, "offline", "running", 1),
		strings.Replace(linodeTestUnlocked, "offline", "stopped", 1),
		strings.Replace(linodeTestUnlocked, "offline", "migrating", 1),
		strings.Replace(linodeTestUnlocked, `"id":42`, `"id":43`, 1),
		strings.Replace(linodeTestUnlocked, "2026-09-11", "2026-09-12", 1),
		strings.Replace(linodeTestUnlocked, "db1", "db2", 1),
		strings.Replace(linodeTestUnlocked, `"lke_cluster_id":null`, `"lke_cluster_id":7`, 1),
		strings.Replace(linodeTestUnlocked, `"enabled":true`, `"enabled":false`, 1),
	)
	for _, change := range []Change{{Action: "delete"}, {Action: "restore", Snapshot: "73"}} {
		if change.Action == "restore" {
			changed = append(changed, strings.Replace(linodeTestUnlocked, `"available":true`, `"available":false`, 1))
		}
		for _, after := range changed {
			current, reads = linodeTestUnlocked, nil
			m, err := d.detail(t.Context(), c, listed[0])
			if err != nil || validateChange(m, change) != nil || !slices.Contains(m.Actions, "resize") {
				t.Fatalf("unlocked beta response not actionable: %+v, %v", m, err)
			}
			current = after
			err = d.change(t.Context(), c, m, change)
			if err != errConflict || writes != 0 || !slices.Equal(reads, []string{
				"/v4beta/linode/instances/42", "/v4/linode/instances/42/disks", "/v4/linode/instances/42/backups",
				"/v4/linode/instances/42/ips", "/v4/linode/instances/42/disks", "/v4beta/linode/instances/42",
			}) {
				t.Fatalf("stale %s: reads=%v, writes=%d, err=%v", change.Action, reads, writes, err)
			}
		}
	}
	current = linodeTestUnlocked
	m, err := d.detail(t.Context(), c, listed[0])
	if err != nil {
		t.Fatal(err)
	}
	betaUnavailable = true
	reads = nil
	if err := d.change(t.Context(), c, m, Change{Action: "delete"}); err == nil || writes != 0 ||
		!slices.Equal(reads, []string{"/v4/linode/instances/42/disks", "/v4beta/linode/instances/42"}) {
		t.Fatalf("used a fallback on the final lock check: %v, reads=%v, writes=%d", err, reads, writes)
	}
}

func TestLinodeBackupAcknowledgements(t *testing.T) {
	const snapshot = `{"id":74,"type":"snapshot","label":"checkpoint","region":"us-east","status":"successful"}`
	var v linodeInstance
	if err := json.Unmarshal([]byte(linodeTestUnlocked), &v); err != nil {
		t.Fatal(err)
	}
	m := v.machine()
	m.dependencyRevision += "." + linodeDiskRevision([]linodeDisk{})
	m.Actions = append(m.Actions, "snapshot", "restore")
	m.Snapshots = []Snapshot{{ID: "73"}}
	for _, test := range []struct {
		change Change
		valid  string
		bad    []string
	}{
		{Change{Action: "snapshot", Snapshot: "checkpoint"}, snapshot, []string{
			strings.Replace(snapshot, "successful", "failed", 1),
			strings.Replace(snapshot, "successful", "userAborted", 1),
			strings.Replace(snapshot, "checkpoint", "foreign", 1),
			strings.Replace(snapshot, "us-east", "us-west", 1),
			strings.Replace(snapshot, "snapshot", "auto", 1),
			strings.Replace(snapshot, "74", "0", 1),
			"{}",
		}},
		{Change{Action: "restore", Snapshot: "73"}, "{}", []string{`{"status":"failed"}`, `{"linode_id":99}`}},
	} {
		for _, reply := range append(test.bad, "null", "[]", "", `{"errors":[{"reason":"hidden"}]}`, test.valid) {
			writes := 0
			c := linodeTestClient(t, func(r *http.Request) (int, string) {
				if r.Method == "GET" && r.URL.Path == "/v4/linode/instances/42/backups" {
					return 200, `{"automatic":[],"snapshot":{"current":null,"in_progress":null}}`
				}
				if r.Method == "GET" && r.URL.Path == "/v4/linode/instances/42/disks" {
					return 200, linodePage(1, 1, 0, "")
				}
				if r.Method == "GET" && r.URL.Path == "/v4beta/linode/instances/42" {
					return 200, linodeTestUnlocked
				}
				writes++
				return 200, reply
			})
			err := (linodeDriver{}).change(t.Context(), c, m, test.change)
			if writes != 1 || (err == nil) != (reply == test.valid) || (err != nil && strings.Contains(err.Error(), "hidden")) {
				t.Fatalf("%s with %s: %d writes, err=%v", test.change.Action, reply, writes, err)
			}
		}
	}
}
