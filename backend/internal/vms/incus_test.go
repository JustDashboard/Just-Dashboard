package vms

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

const (
	incusStandalone = `{"environment":{"driver":"lxc | qemu","server_clustered":false,"server_name":"one"}}`
	incusClustered  = `{"config":{"token":"sensitive"},"environment":{"driver":"qemu | lxc","server_clustered":true,"server_name":"one"}}`
	incusInventory  = `[
  {"name":"ct","type":"container","project":"default","location":"one","status":"Running"},
  {"name":"other","type":"virtual-machine","project":"qa","location":"two","status":"Running"},
  {"name":"web","type":"virtual-machine","project":"qa","location":"one","status":"Running",
   "expanded_config":{"limits.cpu":"2","limits.memory":"1.5GiB","image.os":"Ubuntu","image.release":"24.04",
     "boot.autostart":"true","user.user-data":"sensitive","volatile.eth0.hwaddr":"00:16:3e:ac:43:1e",
     "volatile.uuid":"6695eb01-f6a4-8304-79aa-97f2502e193f"},
   "expanded_devices":{"root":{"type":"disk","path":"/","size":"20GiB","pool":"default"},
     "data":{"type":"disk","pool":"default","path":"/data","source":"sensitive"},
     "bind":{"type":"disk","path":"/mnt","source":"/sensitive"},
     "eth0":{"type":"nic","network":"br0"}},
   "state":{"disk":{"data":{"total":4294967296}},"network":{
     "enp5s0":{"hwaddr":"00:16:3E:AC:43:1E","addresses":[{"address":"10.2.3.4"},{"address":"10.2.3.4"},{"address":"fe80::1"},{"address":"::1"},{"address":"invalid"}]},
     "guest-only":{"hwaddr":"00:16:3e:00:00:00","addresses":[{"address":"10.2.3.5"}]}}},
   "snapshots":[{"name":"before","created_at":"2026-12-24T18:30:00Z","config":{"user.user-data":"sensitive"}}]},
  {"name":"web","type":"virtual-machine","project":"default","location":"one","status":"Stopped",
   "created_at":"2021-03-23T20:00:00-04:00","expanded_config":{},"snapshots":[{"name":"before","created_at":"2026-12-24T18:30:00Z"}]}
]`
	incusStopped = `{"name":"web","project":"qa","type":"virtual-machine","status":"Stopped","location":"one",
		"expanded_config":{"volatile.uuid":"6695eb01-f6a4-8304-79aa-97f2502e193f"},
		"expanded_devices":{"data":{"type":"disk","pool":"pool-a","size":"10GiB","source":"sensitive-live"}},
		"snapshots":[{"name":"before","created_at":"2026-07-02T15:46:40.123456789+02:00",
		 "devices":{"data":{"type":"disk","pool":"pool-a","source":"sensitive-snapshot"}}}]}`
)

func incusStoppedGuest(t *testing.T, raw string) Machine {
	t.Helper()
	var inst incusInstance
	if err := json.Unmarshal([]byte(raw), &inst); err != nil {
		t.Fatal(err)
	}
	return inst.machine()
}

func incusTargetCall(tool, out string) hvCall {
	return hvCall{[]string{tool, "--force-local", "query", "local:/1.0/instances/web?project=qa&recursion=1"}, out}
}

func incusQuery(tool, out string) hvCall {
	return hvCall{[]string{tool, "--force-local", "query", "local:/1.0"}, out}
}

func incusListCall(tool, out string) hvCall {
	return hvCall{[]string{tool, "--force-local", "query", "local:/1.0/instances?instance-type=virtual-machine&all-projects=true&recursion=2"}, out}
}

func TestIncusAndLXDIgnoreRootClientConfiguration(t *testing.T) {
	for tool, want := range map[string][]string{
		"incus": {"INCUS_ALIASES=1", "INCUS_CONF=/proc/self", "INCUS_GLOBAL_CONF=/proc/self", "INCUS_CACHE=/proc/self/incus-cache"},
		"lxc":   {"LXC_ALIASES=1", "LXD_CONF=/proc/self", "LXD_GLOBAL_CONF=/proc/self"},
		"virsh": nil,
	} {
		if got := incusClientEnv(tool); !slices.Equal(got, want) {
			t.Errorf("%s environment: %q, want %q", tool, got, want)
		}
	}
}

func TestIncusAndLXDOnlyLocalGuestsAcrossProjects(t *testing.T) {
	for _, tool := range []string{"incus", "lxc"} {
		t.Run(tool, func(t *testing.T) {
			d := incusDriver{tool: tool}
			r := hvScript(t, incusQuery(tool, incusClustered), incusListCall(tool, incusInventory))
			list, err := d.list(t.Context(), r)
			if err != nil || len(list) != 2 || list[0].ID == list[1].ID ||
				list[0].ID != "qa/web/6695eb01-f6a4-8304-79aa-97f2502e193f" || list[1].ID != "default/web/created:2021-03-24T00:00:00Z" {
				t.Fatalf("inventory: %+v %v", list, err)
			}
			m, err := d.detail(t.Context(), r, list[0])
			if err != nil || m.Name != "web" || m.State != "running" || m.Project != "qa" || m.identity != hvUUID ||
				m.CPUs != 2 || m.MemoryMiB != 1536 || m.DiskGiB != 24 || len(m.Disks) != 2 ||
				m.OS != "Ubuntu 24.04" || m.Autostart == nil || !*m.Autostart ||
				!slices.Equal(m.Addresses, []string{"10.2.3.4"}) || len(m.Networks) != 1 || m.Networks[0].Network != "br0" ||
				!slices.Equal(m.Networks[0].Addresses, m.Addresses) || len(m.Snapshots) != 1 || m.Snapshots[0].ID != "before" {
				t.Fatalf("detail: %+v %v", m, err)
			}
			hvCheckActions(t, m, []string{"shutdown", "force-stop", "restart", "pause", "snapshot", "delete-snapshot", "disable-autostart"},
				[]string{"restore", "start", "delete", "resize", "enable-autostart"})
			cmd, err := d.console(m)
			if err != nil || !slices.Equal(cmd, []string{tool, "--force-local", "--project", "qa", "exec", "--force-interactive", "local:web", "--", "/bin/sh", "-l"}) {
				t.Fatalf("console %q %v", cmd, err)
			}
			m = list[1]
			if m.State != "stopped" || m.identity != "created:2021-03-24T00:00:00Z" || m.CPUs != 1 || m.MemoryMiB != 1024 || m.Autostart != nil || m.Console != "" {
				t.Fatalf("stopped %+v", m)
			}
			hvCheckActions(t, m, []string{"start", "snapshot", "restore", "delete-snapshot", "resize", "delete", "enable-autostart", "disable-autostart"},
				[]string{"force-stop", "restart"})
		})
	}
}

func TestIncusAndLXDKeepContainerOnlyInventoryWithoutOfferingVMStarts(t *testing.T) {
	for _, tool := range []string{"incus", "lxc"} {
		d := incusDriver{tool: tool}
		for _, drivers := range []string{"lxc", "other-qemu", ""} {
			disabled := strings.Replace(incusClustered, "qemu | lxc", drivers, 1)
			host := hvScript(t,
				incusQuery(tool, disabled), incusListCall(tool, incusInventory),
				incusQuery(tool, disabled), incusListCall(tool, incusInventory),
				incusQuery(tool, disabled),
				incusQuery(tool, incusStandalone), incusQuery(tool, disabled),
			)
			s := newService(host, d)
			name := d.info().ID
			inv := s.Inventory(t.Context(), name)
			if len(inv.Providers) != 1 || len(inv.Machines) != 2 {
				t.Fatalf("%s lost inventory: %+v", tool, inv)
			}
			p := inv.Providers[0]
			if p.Status != "ready" || p.Create != "" || p.Message != incusNoQEMU {
				t.Fatalf("unexpected provider capabilities: %+v", p)
			}
			hvCheckActions(t, inv.Machines[0], []string{"shutdown"}, []string{"restart", "enable-autostart"})
			hvCheckActions(t, inv.Machines[1], []string{"snapshot"}, []string{"start", "enable-autostart"})
			m, err := s.Detail(t.Context(), name, inv.Machines[1].ID)
			if err != nil || !strings.Contains(m.Note, incusNoQEMU) || slices.Contains(m.Actions, "start") {
				t.Fatalf("detail without QEMU: %+v, %v", m, err)
			}
			source := "debian/12"
			if tool == "lxc" {
				source = "24.04"
			}
			req := CreateRequest{Name: "trial", Source: source, CPUs: 2, MemoryMiB: 2048, DiskGiB: 20}
			if err := s.ValidateCreate(t.Context(), name, req); err != fail(incusNoQEMU) {
				t.Fatalf("preflight without QEMU: %v", err)
			}
			if err := s.Create(t.Context(), name, req); err != fail(incusNoQEMU) {
				t.Fatalf("launch after losing QEMU: %v", err)
			}
			s.Close()
		}
	}
}

func TestIncusAndLXDRefuseUncertainIdentities(t *testing.T) {
	for _, tc := range []struct{ server, inventory string }{
		{`{}`, ""}, {`{"environment":{"server_clustered":true}}`, ""},
		{`{"environment":{"server_clustered":true,"server_name":"--all"}}`, ""},
		{incusStandalone, `null`}, {incusStandalone, `[{}]`},
		{incusStandalone, `[{"name":"web","type":"virtual-machine"}]`},
		{incusClustered, `[{"name":"web","project":"qa","type":"virtual-machine"}]`},
	} {
		calls := []hvCall{incusQuery("incus", tc.server)}
		if tc.inventory != "" {
			calls = append(calls, incusListCall("incus", tc.inventory))
		}
		if list, err := (incusDriver{tool: "incus"}).list(t.Context(), hvScript(t, calls...)); err == nil || len(list) > 0 {
			t.Fatalf("accepted %s / %s", tc.server, tc.inventory)
		}
	}
}

func TestIncusAndLXDRequireStableInstanceIdentity(t *testing.T) {
	for _, tc := range []struct {
		local, expanded, created, want string
	}{
		{strings.ToUpper(hvUUID), hvUUID, "", hvUUID},
		{hvUUID, "", "", hvUUID},
		{"", hvSecondUUID, "", hvSecondUUID},
		{"", "", "2026-03-21T21:35:42.834529+02:00", "created:2026-03-21T19:35:42.834529Z"},
		{"", "", "", ""},
		{"", "", "0001-01-01T00:00:00Z", ""},
		{"", "", "invalid", ""},
		{"bad", "", "2026-03-21T21:35:42Z", ""},
		{"", "00000000-0000-0000-0000-000000000000", "", ""},
		{hvUUID, hvSecondUUID, "", ""},
	} {
		inst := incusInstance{
			Name: "web", Project: "qa", Status: "Running", Created: tc.created,
			Config:         map[string]string{"volatile.uuid": tc.local},
			ExpandedConfig: map[string]string{"volatile.uuid": tc.expanded, "volatile.uuid.generation": hvSecondUUID, "volatile.base_image": "sensitive"},
		}
		m := inst.machine()
		if m.identity != tc.want {
			t.Fatalf("identity %q for %+v", m.identity, tc)
		}
		if tc.want == "" {
			if len(m.Actions) != 0 || m.Console != "" || !strings.Contains(m.Note, "read-only") {
				t.Fatalf("unverified instance still controllable: %+v", m)
			}
			d := incusDriver{tool: "incus"}
			m.Console = "shell"
			if _, err := d.console(m); err == nil {
				t.Fatal("unverified instance opened a console")
			}
			if err := d.change(t.Context(), hvScript(t), m, Change{Action: "delete"}); err != errConflict {
				t.Fatalf("change on unverified instance: %v", err)
			}
		}
	}
}

func TestIncusAndLXDRejectDuplicateLocalCLITargets(t *testing.T) {
	for _, tool := range []string{"incus", "lxc"} {
		// Same name on another member is excluded before checking local targets.
		base := strings.Replace(incusInventory, `"name":"other"`, `"name":"web"`, 1)
		for _, project := range []string{"default", "qa"} {
			raw := strings.ReplaceAll(base, `"project":"default"`, `"project":"`+project+`"`)
			r := hvScript(t, incusQuery(tool, incusClustered), incusListCall(tool, raw))
			list, err := (incusDriver{tool: tool}).list(t.Context(), r)
			if project == "qa" && (err != errConflict || len(list) != 0) {
				t.Fatalf("%s accepted ambiguous targets: %+v %v", tool, list, err)
			}
			if project == "default" && (err != nil || len(list) != 2) {
				t.Fatalf("%s rejected different local projects: %+v %v", tool, list, err)
			}
		}
	}
}

func TestIncusAndLXDRejectReusedProjectAndName(t *testing.T) {
	for _, tool := range []string{"incus", "lxc"} {
		d := incusDriver{tool: tool}
		replaced := strings.Replace(incusInventory, "2021-03-23T20:00:00-04:00", "2026-03-23T20:00:00-04:00", 1)
		r := hvScript(t, incusQuery(tool, incusClustered), incusListCall(tool, incusInventory),
			incusQuery(tool, incusClustered), incusListCall(tool, incusInventory),
			incusQuery(tool, incusClustered), incusListCall(tool, replaced),
			incusQuery(tool, incusClustered), incusListCall(tool, replaced))
		s := newService(r, d)
		t.Cleanup(s.Close)
		provider := d.info().ID
		rows := s.Inventory(t.Context(), provider).Machines
		if len(rows) != 2 || rows[1].ExternalID != "default/web" {
			t.Fatalf("unexpected inventory: %+v", rows)
		}
		id := rows[1].ID
		m, err := s.Detail(t.Context(), provider, id)
		if err != nil || m.TargetToken == "" || !slices.Contains(m.Actions, "delete") {
			t.Fatalf("initial detail: %+v, %v", m, err)
		}
		// A stale inventory row has no target token yet. It must not
		// acquire one for the replacement by following the old link.
		if _, err := s.Detail(t.Context(), provider, id); err != errMissing {
			t.Fatalf("old route resolved to the replacement for %s: %v", tool, err)
		}
		if err := s.Change(t.Context(), provider, id, Change{Action: "delete", TargetToken: m.TargetToken}); err != errMissing {
			t.Fatalf("replacement was not rejected for %s: %v", tool, err)
		}
	}
}

func TestIncusAndLXDDoNotInvokeInstallerOrRemote(t *testing.T) {
	r := hvScript(t)
	r.socketFunc = func(string) bool { return false }
	for _, tc := range []struct{ tool, source string }{{"incus", "debian/12"}, {"lxc", "24.04"}} {
		d := incusDriver{tool: tc.tool}
		if _, err := d.list(t.Context(), r); err == nil {
			t.Fatal("probe ran without local socket")
		}
		req := CreateRequest{Name: "new", Source: tc.source, CPUs: 2, MemoryMiB: 2048, DiskGiB: 20}
		if err := d.create(t.Context(), r, req); err == nil {
			t.Fatal("launch ran without local socket")
		}
		for _, name := range []string{"host:vm", "vm/snapshot", "--all", "../web", "vm\nother", "vm --force"} {
			m := Machine{Name: name, Project: "default", State: "running", Console: "shell", identity: hvUUID}
			if _, err := d.console(m); err == nil {
				t.Errorf("accepted machine %q", name)
			}
			m.Project, m.Name = name, "web"
			if _, err := d.console(m); err == nil {
				t.Errorf("accepted project %q", name)
			}
		}
	}
}

func TestIncusAndLXDProtectSpecialGuests(t *testing.T) {
	for _, tc := range []struct {
		name, status        string
		ephemeral, stateful bool
		cfg                 map[string]string
		want, denied        []string
	}{
		{"ephemeral", "Running", true, false, map[string]string{}, nil, []string{"shutdown", "restart", "force-stop", "delete"}},
		{"saved", "Stopped", false, true, map[string]string{}, []string{"resume"}, []string{"start", "delete", "resize"}},
		{"paused", "Frozen", false, false, map[string]string{}, []string{"resume"}, []string{"delete", "restart"}},
		{"protected", "Stopped", false, false, map[string]string{"security.protection.delete": "true", "security.protection.start": "1"}, nil, []string{"start", "enable-autostart", "delete", "restore"}},
		{"pinned", "Stopped", false, false, map[string]string{"limits.cpu": "0-3"}, []string{"start"}, []string{"resize"}},
		{"unknown", "Stopping", false, false, map[string]string{}, nil, []string{"start", "delete", "resize", "restart", "pause"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			inst := incusInstance{Name: "web", Project: "qa", Status: tc.status, Ephemeral: tc.ephemeral, Stateful: tc.stateful, ExpandedConfig: tc.cfg,
				Config: map[string]string{"volatile.uuid": hvUUID}}
			hvCheckActions(t, inst.machine(), tc.want, tc.denied)
		})
	}
}

func TestIncusAndLXDReportPinnedResourcesWithoutReplacingThem(t *testing.T) {
	for value, want := range map[string]int{
		"0-3": 4, "1-1": 1, "1,3,5": 3, "8,4-6,1": 5,
		"sockets=2,cores=4,threads=2": 16, "cores=3": 3,
		"sockets=2,sockets=3": 0, "cores=4096,threads=2": 0,
		"0-4294967295": 0, "4294967296": 0, "1-3,2": 0, "3-2": 0, "": 1,
	} {
		inst := incusInstance{Name: "web", Project: "qa", Status: "Stopped", ExpandedConfig: map[string]string{"limits.cpu": value, "volatile.uuid": hvUUID}}
		got := inst.machine()
		if got.CPUs != want || slices.Contains(got.Actions, "resize") != (value == "") {
			t.Errorf("limits.cpu=%q produced %d CPUs and %v", value, got.CPUs, got.Actions)
		}
	}
	for value, want := range map[string]float64{
		"2.5 GiB": 2.5 * (1 << 30), "256MiB": 256 << 20, "8GB": 8e9, "1000000": 1e6,
		"50%": 0, "1iB": 0, "-2GiB": 0, "999999999999999999TiB": 0,
	} {
		if got := instanceBytes(value); got != want {
			t.Errorf("size %q produced %g, want %g", value, got, want)
		}
	}
}

func TestIncusAndLXDLaunchFromFixedCatalogue(t *testing.T) {
	for _, tc := range []struct{ tool, source, remote, server string }{
		{"incus", "debian/12", "images:", incusClustered},
		{"incus", "ubuntu/24.04/cloud", "images:", incusStandalone},
		{"lxc", "24.04", "ubuntu:", incusClustered},
		{"lxc", "noble", "ubuntu:", incusStandalone},
	} {
		d := incusDriver{tool: tc.tool}
		req := CreateRequest{Name: "new", Source: tc.source, CPUs: 2, MemoryMiB: 2048, DiskGiB: 20}
		argv := []string{tc.tool, "--force-local", "--project", "default", "launch", tc.remote + tc.source, "local:new", "--vm", "-c", "limits.cpu=2", "-c", "limits.memory=2048MiB", "-d", "root,size=20GiB"}
		if tc.server == incusClustered {
			argv = append(argv, "--target", "one")
		}
		r := hvScript(t, incusQuery(tc.tool, tc.server), hvCall{argv, ""})
		if err := d.create(t.Context(), r, req); err != nil {
			t.Fatal(err)
		}
		for _, source := range []string{"--empty", "file:///tmp/image", "https://image", "lab:guest", "-a/12", "debian/..", "debian/1../cloud", "ubuntu/24.04/other", "a\n", "ubuntu/24.04 --target x", strings.Repeat("a", 90)} {
			req.Source = source
			if err := d.create(t.Context(), r, req); err != errInvalid {
				t.Errorf("accepted source %q: %v", req.Source, err)
			}
		}
	}
}

func TestIncusAndLXDCommands(t *testing.T) {
	for _, tc := range []struct{ action, incus, lxd string }{
		{"snapshot", "snapshot create local:web before", "snapshot local:web before"},
		{"restore", "snapshot restore local:web before", "restore local:web before"},
		{"delete-snapshot", "snapshot delete local:web before", "delete local:web/before"},
		{"start", "start local:web", ""}, {"resume", "start local:web", ""},
		{"shutdown", "stop local:web --timeout 45", ""}, {"restart", "restart local:web --timeout 45", ""},
		{"pause", "pause local:web", ""}, {"force-stop", "stop local:web --force", ""},
		{"delete", "delete local:web", ""},
		{"resize", "config set local:web limits.cpu=4 limits.memory=4096MiB", ""},
		{"enable-autostart", "config set local:web boot.autostart=true", ""},
		{"disable-autostart", "config set local:web boot.autostart=false", ""},
	} {
		for _, tool := range []string{"incus", "lxc"} {
			command := tc.incus
			if tool == "lxc" && tc.lxd != "" {
				command = tc.lxd
			}
			argv := append([]string{tool, "--force-local", "--project", "qa"}, strings.Fields(command)...)
			d := incusDriver{tool: tool}
			m := Machine{Name: "web", Project: "qa", identity: hvUUID}
			c := Change{Action: tc.action}
			switch tc.action {
			case "snapshot", "restore", "delete-snapshot":
				c.Snapshot = "before"
			case "resize":
				c.CPUs, c.MemoryMiB = 4, 4096
			}
			var calls []hvCall
			if tc.action == "delete" || tc.action == "restore" || tc.action == "delete-snapshot" {
				m = incusStoppedGuest(t, incusStopped)
				calls = append(calls, incusTargetCall(tool, incusStopped))
			}
			calls = append(calls, hvCall{argv, ""})
			if err := d.change(t.Context(), hvScript(t, calls...), m, c); err != nil {
				t.Fatalf("%s %s: %v", tool, tc.action, err)
			}
		}
	}
}

func TestIncusAndLXDOnlyChangeVerifiableSnapshots(t *testing.T) {
	const missing = `{"name":"missing"},{"name":"invalid","created_at":"yesterday"},{"name":"zero","created_at":"0001-01-01T00:00:00Z"},
		{"name":"number","created_at":1},{"name":"--unsafe","created_at":"2026-07-02T13:46:40Z"},
		{"name":"twice","created_at":"2026-07-02T13:46:40Z"},{"name":"twice","created_at":"2026-07-03T13:46:40Z"}`
	m := incusStoppedGuest(t, strings.Replace(incusStopped, `"snapshots":[`, `"snapshots":[`+missing+",", 1))
	if len(m.Snapshots) != 8 || !strings.Contains(m.Note, "read-only") || m.Snapshots[7].Created != "2026-07-02T13:46:40.123456789Z" {
		t.Fatalf("snapshot metadata: %+v", m)
	}
	hvCheckActions(t, m, []string{"restore", "delete-snapshot", "snapshot", "start"}, nil)
	for i, snap := range m.Snapshots {
		readOnly := i != 7
		if snap.NoDelete != readOnly || snap.NoRestore != readOnly {
			t.Fatalf("incorrect availability: %+v", snap)
		}
		for _, action := range []string{"restore", "delete-snapshot"} {
			if err := validateChange(m, Change{Action: action, Snapshot: snap.ID}); (err != nil) != readOnly {
				t.Fatalf("%s on %+v: %v", action, snap, err)
			}
		}
	}
	m = incusStoppedGuest(t, strings.Replace(incusStopped, `"created_at":"2026-07-02T15:46:40.123456789+02:00",`, "", 1))
	hvCheckActions(t, m, []string{"start", "snapshot", "delete"}, []string{"restore", "delete-snapshot"})
	if len(m.Snapshots) != 1 || !m.Snapshots[0].NoDelete || !m.Snapshots[0].NoRestore {
		t.Fatalf("missing creation metadata: %+v", m)
	}
}

func TestIncusAndLXDRecheckSnapshotAndDiskIdentity(t *testing.T) {
	m := incusStoppedGuest(t, incusStopped)
	for _, tool := range []string{"incus", "lxc"} {
		d := incusDriver{tool: tool}
		for _, changed := range []string{
			strings.Replace(incusStopped, "123456789", "123456790", 1),
			strings.Replace(incusStopped, "2026-07-02T15:46:40.123456789+02:00", "", 1),
			strings.Replace(incusStopped, "sensitive-live", "other-live", 1),
			strings.Replace(incusStopped, "sensitive-snapshot", "other-snapshot", 1),
			strings.Replace(incusStopped, "pool-a", "pool-b", 1),
			strings.Replace(incusStopped, "one", "two", 1),
			strings.Replace(incusStopped, "virtual-machine", "container", 1),
		} {
			for _, c := range []Change{{Action: "restore", Snapshot: "before"}, {Action: "delete-snapshot", Snapshot: "before"}, {Action: "delete"}} {
				r := hvScript(t, incusTargetCall(tool, changed))
				if err := d.change(t.Context(), r, m, c); err != errConflict {
					t.Fatalf("%s accepted stale %s: %v", tool, c.Action, err)
				}
			}
		}
	}
}
