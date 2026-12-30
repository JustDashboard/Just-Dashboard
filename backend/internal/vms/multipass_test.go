package vms

import (
	"slices"
	"strings"
	"testing"
)

func multipassCall(out string, args ...string) hvCall {
	return hvCall{append([]string{"multipass"}, args...), out}
}

func verifiedMultipass() multipassDriver {
	return multipassDriver{readIdentity: func(string) string { return "registered-instance" }}
}

// These shapes match Multipass 1.17's CLI responses, including the
// quoted disk size, unquoted memory size and locale-specific creation time.
const multipassInventory = `{"list":[
  {"name":"web-1","state":"Running","ipv4":["10.30.1.1","10.30.1.1","127.0.0.1","169.254.1.1","-oProxyCommand"],"release":"Ubuntu 24.04 LTS"},
  {"name":"db-1","state":"Stopped","ipv4":[],"release":"Ubuntu 24.04 LTS"},
  {"name":"ci-1","state":"Suspended","ipv4":[],"release":"Ubuntu 24.04 LTS"},
  {"name":"old","state":"Deleted","release":"Not Available"},
  {"name":"zone","state":"Unavailable","zone":{"name":"zone2","available":false}}
]}`

const multipassRunning = `{"errors":[],"info":{"web-1":{
  "state":"Running","image_hash":"sensitive","release":"Ubuntu 24.04.4 LTS","cpu_count":"2","snapshot_count":"1",
  "disks":{"sda1":{"used":"512000","total":"8589934592"}},"memory":{"used":546000,"total":2147483648},
  "ipv4":["10.30.1.1"],"mounts":{"Home":{"source_path":"/sensitive"}}}}}`

const multipassSnapshots = `{"errors":[],"info":{"db-1":{"snapshots":{
  "before":{"size":"","cpu_count":"2","created":"Thu Jul  2 13:46:40 2026 UTC","parent":"","children":[],"comment":"sensitive"}
}}}}`

const multipassStopped = `{"info":{"db-1":{"state":"Stopped","cpu_count":"2","snapshot_count":"1",
	"memory":{"total":2147483648},"disks":{"sda1":{"total":"8589934592"}}}}}`

func multipassDetailCalls(info, snapshots string) []hvCall {
	return []hvCall{
		multipassCall(info, "info", "--format", "json", "db-1"),
		multipassCall("primary", "get", "--raw", "client.primary-name"),
		multipassCall(snapshots, "info", "--format", "json", "--snapshots", "db-1"),
	}
}

func multipassStoppedGuest(t *testing.T, info, snapshots string) Machine {
	t.Helper()
	r := hvScript(t, multipassDetailCalls(info, snapshots)...)
	m, err := verifiedMultipass().detail(t.Context(), r, Machine{ID: "db-1", Name: "db-1", State: "stopped"})
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestMultipassListAndRunningShell(t *testing.T) {
	d := verifiedMultipass()
	r := hvScript(t,
		multipassCall(multipassInventory, "list", "--format", "json"),
		multipassCall(multipassRunning, "info", "--format", "json", "web-1"),
		multipassCall("primary\n", "get", "--raw", "client.primary-name"),
		multipassCall(strings.Replace(multipassSnapshots, "db-1", "web-1", 1), "info", "--format", "json", "--snapshots", "web-1"),
	)
	list, err := d.list(t.Context(), r)
	if err != nil || len(list) != 5 || list[1].State != "stopped" || list[2].State != "suspended" ||
		list[3].State != "unknown" || list[3].Note == "" || list[4].State != "unknown" ||
		!slices.Equal(list[0].Addresses, []string{"10.30.1.1"}) {
		t.Fatalf("list: %+v %v", list, err)
	}
	m, err := d.detail(t.Context(), r, list[0])
	if err != nil || m.CPUs != 2 || m.MemoryMiB != 2048 || m.DiskGiB != 8 || len(m.Disks) != 1 ||
		m.OS != "Ubuntu 24.04.4 LTS" || len(m.Snapshots) != 1 || m.Snapshots[0].Created != "2026-07-02T13:46:40Z" {
		t.Fatalf("detail: %+v %v", m, err)
	}
	hvCheckActions(t, m, []string{"shutdown", "restart", "pause", "force-stop"}, []string{"snapshot", "restore", "delete-snapshot", "start", "delete", "resize"})
	cmd, err := d.console(m)
	if err != nil || !slices.Equal(cmd, []string{"multipass", "exec", "--no-map-working-directory", "web-1", "--", "/bin/sh", "-l"}) {
		t.Fatalf("console: %q %v", cmd, err)
	}
	for _, m := range list[1:] {
		if _, err := d.console(m); err == nil {
			t.Errorf("allowed console for %s", m.Name)
		}
	}
}

func TestMultipassStoppedResourcesAndSnapshotActions(t *testing.T) {
	const info = `{"errors":[],"info":{"db-1":{"state":"Stopped","cpu_count":"","snapshot_count":"1","disks":{"sda1":{}},"memory":{}}}}`
	calls := []hvCall{
		multipassCall(info, "info", "--format", "json", "db-1"),
		multipassCall("primary\n", "get", "--raw", "client.primary-name"),
		multipassCall("2\n", "get", "--raw", "local.db-1.cpus"),
		multipassCall("2.0GiB\n", "get", "--raw", "local.db-1.memory"),
		multipassCall("8.0GiB\n", "get", "--raw", "local.db-1.disk"),
		multipassCall(multipassSnapshots, "info", "--format", "json", "--snapshots", "db-1"),
	}
	m, err := verifiedMultipass().detail(t.Context(), hvScript(t, calls...), Machine{Name: "db-1", State: "stopped"})
	if err != nil || m.CPUs != 2 || m.MemoryMiB != 2048 || m.DiskGiB != 8 || len(m.Disks) != 1 ||
		m.Console != "" || len(m.Snapshots) != 1 || m.Snapshots[0].ID != "before" {
		t.Fatalf("detail: %+v %v", m, err)
	}
	hvCheckActions(t, m, []string{"start", "delete", "resize", "snapshot", "restore", "delete-snapshot"}, []string{"pause", "force-stop", "shutdown"})
	calls[0].out = strings.Replace(info, "sda1", "sda2", 1)
	if err := verifiedMultipass().change(t.Context(), hvScript(t, calls...), m, Change{Action: "restore", Snapshot: "before"}); err != errConflict {
		t.Fatalf("same-capacity disk substitution accepted: %v", err)
	}
}

func TestMultipassDoesNotImplicitlyMountTheHostHome(t *testing.T) {
	d := verifiedMultipass()
	req := CreateRequest{Name: "custom-primary", Source: "lts", CPUs: 2, MemoryMiB: 2048, DiskGiB: 12}
	for _, primary := range []string{"custom-primary\n", "<unavailable>", "--invalid"} {
		r := hvScript(t, multipassCall(primary, "get", "--raw", "client.primary-name"))
		if err := d.create(t.Context(), r, req); err == nil {
			t.Errorf("allowed %q", primary)
		}
	}
	r := hvScript(t,
		multipassCall(`{"info":{"custom-primary":{"state":"Stopped","cpu_count":"1","memory":{"total":1073741824},"disks":{"sda1":{"total":"2147483648"}}}}}`, "info", "--format", "json", "custom-primary"),
		multipassCall("custom-primary\n", "get", "--raw", "client.primary-name"))
	m, err := d.detail(t.Context(), r, Machine{Name: "custom-primary", State: "stopped"})
	if err != nil || m.Note == "" {
		t.Fatalf("primary: %+v %v", m, err)
	}
	hvCheckActions(t, m, nil, []string{"start", "resume"})
	for _, primary := range []string{"custom-primary\n", "<unavailable>", "--invalid"} {
		r := hvScript(t,
			multipassCall(`{"info":{"custom-primary":{"state":"Running","ipv4":["10.1.2.3"]}}}`, "info", "--format", "json", "custom-primary"),
			multipassCall(primary, "get", "--raw", "client.primary-name"))
		m, err := d.detail(t.Context(), r, Machine{Name: "custom-primary", State: "running"})
		if err != nil || m.Console != "" || m.Note == "" || len(m.Addresses) != 1 {
			t.Fatalf("unsafe primary console: %+v, %v", m, err)
		}
		if _, err := d.console(m); err != errUnsupported {
			t.Fatal("exec could implicitly recreate a primary instance")
		}
	}
}

func TestMultipassUnverifiedInstancesHaveOnlyInformationalAddresses(t *testing.T) {
	d := multipassDriver{readIdentity: func(string) string { return "" }}
	r := hvScript(t,
		multipassCall(multipassInventory, "list", "--format", "json"),
		multipassCall(multipassRunning, "info", "--format", "json", "web-1"),
		multipassCall(strings.Replace(multipassSnapshots, "db-1", "web-1", 1), "info", "--format", "json", "--snapshots", "web-1"))
	s := newService(r, d)
	defer s.Close()
	m, err := s.Detail(t.Context(), "multipass", "web-1")
	if err != nil || m.identity != "" || m.TargetToken != "" || len(m.Actions) != 0 || m.Console != "" ||
		len(m.SSH) != 0 || len(m.KeySSH) != 0 || !strings.Contains(m.Note, "read-only") ||
		len(m.Addresses) != 1 || len(m.Snapshots) != 1 || m.CPUs != 2 {
		t.Fatalf("unverified guest: %+v, %v", m, err)
	}
	m.Console = "shell"
	if _, err := d.console(m); err != errUnsupported {
		t.Fatal("missing identity permitted exec")
	}
	if err := d.change(t.Context(), r, m, Change{Action: "force-stop"}); err != errConflict {
		t.Fatalf("missing identity permitted changes: %v", err)
	}
}

func TestMultipassRefusesReusedNames(t *testing.T) {
	const info = `{"info":{"db-1":{"state":"Stopped","cpu_count":"2","memory":{"total":2147483648},
		"disks":{"sda1":{"total":"8589934592"}},"image_hash":"same-image"}}}`
	calls := []hvCall{
		multipassCall(multipassInventory, "list", "--format", "json"),
		multipassCall(info, "info", "--format", "json", "db-1"),
		multipassCall("primary", "get", "--raw", "client.primary-name"),
	}
	identity := "first"
	d := multipassDriver{readIdentity: func(string) string { return identity }}
	r := hvScript(t, append(slices.Clone(calls), calls...)...)
	s := newService(r, d)
	defer s.Close()
	m, err := s.Detail(t.Context(), "multipass", "db-1")
	if err != nil || m.TargetToken == "" || !slices.Contains(m.Actions, "delete") {
		t.Fatalf("initial instance: %+v, %v", m, err)
	}
	identity = "replacement"
	if err := s.Change(t.Context(), "multipass", m.ID, Change{Action: "delete", TargetToken: m.TargetToken}); err != errConflict {
		t.Fatalf("deleted replacement: %v", err)
	}
	r = hvScript(t, multipassCall("--force  Delete permanently", "help", "delete"))
	if err := d.change(t.Context(), r, m, Change{Action: "delete"}); err != errConflict {
		t.Fatalf("guest changed during the deletion probe: %v", err)
	}
}

func TestMultipassRechecksBetweenCommands(t *testing.T) {
	calls := 0
	d := multipassDriver{readIdentity: func(string) string {
		calls++
		if calls == 1 {
			return "first"
		}
		return "replacement"
	}}
	r := hvScript(t,
		multipassCall(`{"info":{"web":{"state":"Running"}}}`, "info", "--format", "json", "web"),
		multipassCall("primary", "get", "--raw", "client.primary-name"))
	if _, err := d.detail(t.Context(), r, Machine{Name: "web", State: "running"}); err != errConflict {
		t.Fatalf("replacement during lookup: %v", err)
	}
	calls = 0
	r = hvScript(t, multipassCall("", "set", "local.web.cpus=4"))
	m := Machine{Name: "web", identity: "first", CPUs: 2, MemoryMiB: 2048}
	err := d.change(t.Context(), r, m, Change{Action: "resize", CPUs: 4, MemoryMiB: 4096})
	if err == nil || !strings.Contains(err.Error(), "accepted the CPU count") {
		t.Fatalf("replacement during resize: %v", err)
	}
}

func TestMultipassOptionalReadsDoNotAuthorizeActions(t *testing.T) {
	d := verifiedMultipass()
	report := `{"info":{"web":{"state":"Suspended","cpu_count":1,"snapshot_count":1,"memory":{"total":1073741824},"disks":{"root":{"total":2147483648}}}}}`
	for _, name := range []string{"primary", "<unavailable>"} {
		r := hvScript(t,
			multipassCall(report, "info", "--format", "json", "web"),
			multipassCall(name, "get", "--raw", "client.primary-name"),
			multipassCall("<unavailable>", "info", "--format", "json", "--snapshots", "web"))
		m, err := d.detail(t.Context(), r, Machine{Name: "web", State: "suspended"})
		if err != nil || m.Note == "" || m.CPUs != 1 || m.MemoryMiB != 1024 ||
			slices.Contains(m.Actions, "resume") != (name == "primary") {
			t.Fatalf("suspended instance: %+v %v", m, err)
		}
		hvCheckActions(t, m, nil, []string{"start", "restore", "delete-snapshot", "resize", "delete"})
	}
	r := hvScript(t, multipassCall(`{"info":{"web":{"state":"Running","ipv4":[]}}}`, "info", "--format", "json", "web"),
		multipassCall("primary", "get", "--raw", "client.primary-name"))
	m, err := d.detail(t.Context(), r, Machine{Name: "web", State: "running", Addresses: []string{"10.2.3.4"}})
	if err != nil || len(m.Addresses) != 0 {
		t.Fatal("a stale address should not authorize a connection")
	}
}

func TestMultipassRejectsAmbiguousCommandsAndChangedGuests(t *testing.T) {
	d := verifiedMultipass()
	for _, output := range []string{`null`, `{}`, `{"list":[{"name":"--all"}]}`, `{"list":[{"name":"vm.snapshot"}]}`} {
		r := hvScript(t, multipassCall(output, "list", "--format", "json"))
		if _, err := d.list(t.Context(), r); err == nil {
			t.Errorf("accepted %s", output)
		}
	}
	for _, report := range []string{`{"info":{"other":{"state":"Stopped"}}}`, `{"info":{"db-1":{"state":"Running"}}}`, `{"errors":["sensitive"]}`} {
		r := hvScript(t, multipassCall(report, "info", "--format", "json", "db-1"))
		if _, err := d.detail(t.Context(), r, Machine{Name: "db-1", State: "stopped"}); err == nil || strings.Contains(err.Error(), "sensitive") {
			t.Errorf("bad report: %v", err)
		}
	}
	r := hvScript(t)
	for _, bad := range []string{"--all", "vm.snap", "vm/child", "-n", "a;id", "", "vm\n"} {
		if _, err := d.console(Machine{Name: bad, State: "running", Console: "shell", identity: "registered-instance"}); err == nil {
			t.Errorf("allowed invalid guest %q", bad)
		}
		if err := d.change(t.Context(), r, Machine{Name: "db-1", identity: "registered-instance"}, Change{Action: "delete-snapshot", Snapshot: bad}); err == nil {
			t.Errorf("allowed invalid snapshot %q", bad)
		}
	}
}

func TestMultipassLaunchUsesOnlyUbuntuReleaseAliases(t *testing.T) {
	d := multipassDriver{}
	req := CreateRequest{Name: "sandbox", CPUs: 2, MemoryMiB: 2048, DiskGiB: 12}
	for _, source := range []string{"lts", "22.04", "24.10", "26.04"} {
		req.Source = source
		r := hvScript(t,
			multipassCall("primary", "get", "--raw", "client.primary-name"),
			multipassCall("", "launch", source, "--name", "sandbox", "--cpus", "2", "--memory", "2048M", "--disk", "12G"))
		if err := d.create(t.Context(), r, req); err != nil {
			t.Errorf("launch %s: %v", source, err)
		}
	}
	r := hvScript(t)
	for _, source := range []string{"docker", "file:///root/disk", "https://example.com", "custom:24.04", "--mount", "lts\n", "-h", "24.04 --mount /"} {
		req.Source = source
		if err := d.create(t.Context(), r, req); err != errInvalid {
			t.Errorf("allowed source %q: %v", source, err)
		}
	}
}

func TestMultipassCommandsTargetExactlyOneInstance(t *testing.T) {
	d := verifiedMultipass()
	m := multipassStoppedGuest(t, multipassStopped, multipassSnapshots)
	for _, tc := range []struct{ action, argv string }{
		{"start", "start db-1"}, {"resume", "start db-1"}, {"pause", "suspend db-1"}, {"restart", "restart db-1"},
		{"shutdown", "stop db-1"}, {"force-stop", "stop db-1 --force"},
		{"snapshot", "snapshot db-1 --name before"}, {"restore", "restore db-1.before --destructive"},
	} {
		var calls []hvCall
		if tc.action == "restore" {
			calls = multipassDetailCalls(multipassStopped, multipassSnapshots)
		}
		calls = append(calls, multipassCall("", strings.Fields(tc.argv)...))
		r := hvScript(t, calls...)
		c := Change{Action: tc.action}
		if tc.action == "snapshot" || tc.action == "restore" {
			c.Snapshot = "before"
		}
		if err := d.change(t.Context(), r, m, c); err != nil {
			t.Errorf("%s: %v", tc.action, err)
		}
	}
	for _, flag := range []string{"--purge", "--force"} {
		for _, tc := range []struct{ action, target, snap string }{{"delete", "db-1", ""}, {"delete-snapshot", "db-1.before", "before"}} {
			calls := []hvCall{multipassCall("  "+flag+"  Delete permanently", "help", "delete")}
			calls = append(calls, multipassDetailCalls(multipassStopped, multipassSnapshots)...)
			calls = append(calls, multipassCall("", "delete", tc.target, flag))
			r := hvScript(t, calls...)
			if err := d.change(t.Context(), r, m, Change{Action: tc.action, Snapshot: tc.snap}); err != nil {
				t.Errorf("%s: %v", tc.action, err)
			}
		}
	}
	r := hvScript(t, multipassCall(" --all  All instances", "help", "delete"))
	if err := d.change(t.Context(), r, m, Change{Action: "delete"}); err != errUnsupported {
		t.Fatalf("delete without supported flag: %v", err)
	}
}

func TestMultipassOnlyChangesVerifiableSnapshots(t *testing.T) {
	for _, invalid := range []string{
		`{"before":{}}`, `{"before":{"created":""}}`, `{"before":{"created":"yesterday"}}`,
		`{"before":{"created":42}}`, `{"before":{"created":"0001-01-01T00:00:00Z"}}`,
		`{"--unsafe":{"created":"2026-07-02T13:46:40Z"}}`,
	} {
		snapshots := `{"info":{"db-1":{"snapshots":` + invalid + `}}}`
		m := multipassStoppedGuest(t, multipassStopped, snapshots)
		if len(m.Snapshots) != 1 || !m.Snapshots[0].NoRestore || !m.Snapshots[0].NoDelete || !strings.Contains(m.Note, "read-only") {
			t.Fatalf("unverified snapshot: %+v", m)
		}
		hvCheckActions(t, m, []string{"start", "snapshot", "delete"}, []string{"restore", "delete-snapshot"})
	}
	const mixed = `{"info":{"db-1":{"snapshots":{"before":{"created":"2026-07-02T13:46:40.123456789Z"},"missing":{}}}}}`
	m := multipassStoppedGuest(t, strings.Replace(multipassStopped, `"snapshot_count":"1"`, `"snapshot_count":"2"`, 1), mixed)
	if len(m.Snapshots) != 2 || m.Snapshots[0].Created != "2026-07-02T13:46:40.123456789Z" {
		t.Fatalf("mixed snapshots: %+v", m)
	}
	hvCheckActions(t, m, []string{"restore", "delete-snapshot", "snapshot"}, nil)
	for _, action := range []string{"restore", "delete-snapshot"} {
		if err := validateChange(m, Change{Action: action, Snapshot: "before"}); err != nil {
			t.Fatalf("verified snapshot unavailable: %s %v", action, err)
		}
		if err := validateChange(m, Change{Action: action, Snapshot: "missing"}); err != errConflict {
			t.Fatalf("unverified snapshot allowed: %s %v", action, err)
		}
	}
}

func TestMultipassRechecksSnapshotAndDiskAfterCapabilityProbe(t *testing.T) {
	const created = "Thu Jul  2 13:46:40 2026 UTC"
	m := multipassStoppedGuest(t, multipassStopped, multipassSnapshots)
	for _, tc := range []struct{ info, snapshots string }{
		{multipassStopped, strings.Replace(multipassSnapshots, created, "2026-07-02T13:46:40.000000001Z", 1)},
		{multipassStopped, strings.Replace(multipassSnapshots, created, "unparseable", 1)},
		{multipassStopped, strings.Replace(multipassSnapshots, created, "", 1)},
		{multipassStopped, strings.Replace(multipassSnapshots, "before", "after", 1)},
		{strings.Replace(multipassStopped, `"snapshot_count":"1"`, `"snapshot_count":"2"`, 1), multipassSnapshots},
		{strings.Replace(multipassStopped, "sda1", "sda2", 1), multipassSnapshots},
	} {
		for _, c := range []Change{{Action: "restore", Snapshot: "before"}, {Action: "delete-snapshot", Snapshot: "before"}, {Action: "delete"}} {
			var calls []hvCall
			if c.Action != "restore" {
				calls = append(calls, multipassCall("--force  Delete permanently", "help", "delete"))
			}
			calls = append(calls, multipassDetailCalls(tc.info, tc.snapshots)...)
			if err := verifiedMultipass().change(t.Context(), hvScript(t, calls...), m, c); err != errConflict {
				t.Fatalf("accepted stale %s: %v", c.Action, err)
			}
		}
	}
}

func TestMultipassPartialResizeIsReported(t *testing.T) {
	d := verifiedMultipass()
	r := hvScript(t, multipassCall("", "set", "local.db-1.cpus=4"), multipassCall("<unavailable>", "set", "local.db-1.memory=4096M"))
	m := Machine{Name: "db-1", CPUs: 2, MemoryMiB: 2048, identity: "registered-instance"}
	err := d.change(t.Context(), r, m, Change{Action: "resize", CPUs: 4, MemoryMiB: 4096})
	if err == nil || !strings.Contains(publicError(err).Error(), "accepted the CPU count") {
		t.Fatalf("partial resize hidden: %v", err)
	}
	r = hvScript(t, multipassCall("<unavailable>", "set", "local.db-1.cpus=4"))
	if err := d.resize(t.Context(), r, m, Change{CPUs: 4, MemoryMiB: 4096}); err != errCommand {
		t.Fatal("the first failure must stop further changes")
	}
	r = hvScript(t, multipassCall("", "set", "local.db-1.memory=4096M"))
	if err := d.resize(t.Context(), r, m, Change{CPUs: 2, MemoryMiB: 4096}); err != nil {
		t.Fatal(err)
	}
}
