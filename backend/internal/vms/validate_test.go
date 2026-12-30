package vms

import (
	"context"
	"strings"
	"testing"
)

func TestVMRouteIDsAreDistinctAndReservedWordsAreEncoded(t *testing.T) {
	seen := map[string]bool{}
	for _, id := range []string{"setup", "choices", "install", "connection", "a/b", ".", "..", "a b", "~YS9i", "ü", strings.Repeat("x", maxNativeID)} {
		got := presented("incus", Machine{ID: id})
		if !strings.HasPrefix(got.ID, "~") || got.ExternalID != id || seen[got.ID] || strings.ContainsAny(got.ID, "/.%\\?#") {
			t.Errorf("ambiguous route for %q: %q", id, got.ID)
		}
		seen[got.ID] = true
	}
	if got := presented("proxmox", Machine{ID: "101"}); got.ID != "101" || got.ExternalID != "" {
		t.Fatalf("unexpected native ID: %+v", got)
	}
}

func TestVMValidateCreateUsesOnlyProviderInputs(t *testing.T) {
	host := testRunner{runFunc: func(_ context.Context, tool string, args ...string) ([]byte, error) {
		if (tool != "incus" && tool != "lxc") || strings.Join(args, " ") != "--force-local query local:/1.0" {
			t.Fatalf("unexpected host command %q %q", tool, args)
		}
		return []byte(incusStandalone), nil
	}}
	s := newService(host, incusDriver{tool: "incus"}, incusDriver{tool: "lxc"}, multipassDriver{}, proxmoxDriver{}, libvirtDriver{}, standaloneDriver{})
	defer s.Close()
	for provider, source := range map[string]string{"incus": "debian/12", "lxd": "24.04", "multipass": "lts"} {
		req := CreateRequest{Name: "new-1", Source: source, CPUs: 1, MemoryMiB: 512, DiskGiB: 2}
		if err := s.ValidateCreate(t.Context(), provider, req); err != nil {
			t.Errorf("%s: %v", provider, err)
		}
		for _, change := range []func(*CreateRequest){
			func(r *CreateRequest) { r.Source = "file:///tmp/disk" },
			func(r *CreateRequest) { r.Source = "--help" },
			func(r *CreateRequest) { r.SourceToken = "one" },
			func(r *CreateRequest) { r.Name = "another/project" },
			func(r *CreateRequest) { r.Name = "bad\n" },
			func(r *CreateRequest) { r.CPUs = 129 },
			func(r *CreateRequest) { r.MemoryMiB = 511 },
			func(r *CreateRequest) { r.DiskGiB = 4097 },
			func(r *CreateRequest) { r.VMID = 100 },
			func(r *CreateRequest) { r.Revision = "account" },
			func(r *CreateRequest) { r.Options = map[string]string{"user_data": "ignored"} },
		} {
			invalid := req
			change(&invalid)
			if err := s.ValidateCreate(t.Context(), provider, invalid); err != errInvalid {
				t.Fatalf("%s accepted %+v: %v", provider, invalid, err)
			}
		}
	}
	clone := CreateRequest{Name: "new", Source: "101", SourceToken: strings.Repeat("a", 43), VMID: 100}
	if err := s.ValidateCreate(t.Context(), "proxmox", clone); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int{0, 99, 1000000000} {
		clone.VMID = id
		if err := s.ValidateCreate(t.Context(), "proxmox", clone); err != errInvalid {
			t.Fatal("accepted out-of-range VM ID")
		}
	}
	clone.VMID = 0
	clone.Source = routeID(strings.Repeat("a", maxNativeID))
	if err := s.ValidateCreate(t.Context(), "libvirt", clone); err != nil {
		t.Fatal(err)
	}
	if err := s.ValidateCreate(t.Context(), "standalone", clone); err != errUnsupported {
		t.Fatal("observations must remain read only")
	}
	clone.SourceToken = ""
	if err := s.ValidateCreate(t.Context(), "libvirt", clone); err != errInvalid {
		t.Fatal("accepted unreviewed source")
	}
	s.host = testRunner{availableFunc: func(context.Context, string) bool { return false }}
	if err := s.ValidateCreate(t.Context(), "multipass", CreateRequest{Name: "name", Source: "lts", CPUs: 2, MemoryMiB: 1024, DiskGiB: 10}); err != errUnavailable {
		t.Fatal("accepted missing launcher")
	}
}

func TestVMValidateChangeIsSpecificToActionAndRecoveryPoint(t *testing.T) {
	m := Machine{State: "stopped", Actions: []string{"delete", "undefine", "snapshot", "restore", "delete-snapshot", "resize", "start", "unexpected"}, Snapshots: []Snapshot{
		{ID: "a", Name: "old", NoRestore: true}, {ID: "b", Name: "cold", NoDelete: true}, {ID: "c", Name: "one"}, {ID: "c", Name: "two"},
	}}
	for _, c := range []Change{
		{Action: "restore", Snapshot: "b"}, {Action: "delete-snapshot", Snapshot: "a"}, {Action: "snapshot", Snapshot: "new"}, {Action: "resize", CPUs: 128, MemoryMiB: 524288}, {Action: "delete"},
	} {
		if err := validateChange(m, c); err != nil {
			t.Errorf("%+v: %v", c, err)
		}
	}
	for _, c := range []Change{
		{Action: "restart"}, {Action: "unexpected"}, {Action: "snapshot", Snapshot: "old"}, {Action: "snapshot", Snapshot: "../bad"}, {Action: "restore", Snapshot: "a"}, {Action: "restore", Snapshot: "c"}, {Action: "restore"}, {Action: "delete-snapshot", Snapshot: "missing"}, {Action: "delete-snapshot", Snapshot: "b"}, {Action: "delete", Snapshot: "a"}, {Action: "start", CPUs: 1}, {Action: "resize", CPUs: 0, MemoryMiB: 512}, {Action: "resize", CPUs: 1, MemoryMiB: 512, Snapshot: "b"},
	} {
		if err := validateChange(m, c); err == nil {
			t.Errorf("accepted %+v", c)
		}
	}
	m.State = "running"
	for _, action := range []string{"delete", "undefine"} {
		if err := validateChange(m, Change{Action: action}); err != errConflict {
			t.Errorf("accepted %s on running machine", action)
		}
	}
}

func TestTargetTokenCoversDisksAndInterfacesRegardlessOfOrder(t *testing.T) {
	m := Machine{ID: "example", Disks: []Disk{{Name: "second", SizeGiB: 32}, {Name: "first"}}, Networks: []Network{{Name: "lan", Addresses: []string{"10.0.0.3", "10.0.0.1"}}, {Name: "wan"}}}
	token := func() string { return targetToken("local", "", m) }
	initial := token()
	if initial == "" || m.Disks[0].Name != "second" || m.Networks[0].Addresses[0] != "10.0.0.3" {
		t.Fatal("token creation failed or reordered the original inventory")
	}
	m.Disks[0], m.Disks[1] = m.Disks[1], m.Disks[0]
	m.Networks[0].Addresses[0], m.Networks[0].Addresses[1] = m.Networks[0].Addresses[1], m.Networks[0].Addresses[0]
	m.Networks[0], m.Networks[1] = m.Networks[1], m.Networks[0]
	if token() != initial {
		t.Fatal("provider order invalidated a stable review")
	}
	m.Disks[1].Name = "replacement"
	if token() == initial {
		t.Fatal("changed disk did not invalidate review")
	}
	m.Disks[1].Name = "second"
	m.Networks[0].Network = "replacement"
	if token() == initial {
		t.Fatal("changed network did not invalidate review")
	}
}
