package vms

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

type serviceFixture struct {
	consoleFixture
	calls    atomic.Int32
	listFn   func(context.Context) ([]Machine, error)
	changeFn func(Machine, Change) error
	createFn func(CreateRequest) error
}

func (d *serviceFixture) list(ctx context.Context, host runner) ([]Machine, error) {
	d.calls.Add(1)
	if d.listFn != nil {
		return d.listFn(ctx)
	}
	return d.consoleFixture.list(ctx, host)
}

func (d *serviceFixture) change(_ context.Context, _ runner, m Machine, c Change) error {
	return d.changeFn(m, c)
}
func (d *serviceFixture) create(_ context.Context, _ runner, req CreateRequest) error {
	return d.createFn(req)
}

func TestServiceInventoryIsolatesFailuresAndRejectsAmbiguousMachines(t *testing.T) {
	for _, invalid := range [][]Machine{
		{{ID: "a"}, {ID: "a"}},
		{{ID: "a"}, {ID: ""}},
		{{ID: "a"}, {ID: "x\ny"}},
		{{ID: strings.Repeat("x", 769)}},
	} {
		if rows, err := checkedMachines(invalid); err == nil || len(rows) != 0 {
			t.Fatalf("accepted invalid list: %+v", rows)
		}
	}
	missing := &serviceFixture{consoleFixture: consoleFixture{provider: Provider{ID: "missing", Tool: "absent"}}}
	unavailable := &serviceFixture{consoleFixture: consoleFixture{provider: Provider{ID: "unavailable"}},
		listFn: func(context.Context) ([]Machine, error) {
			return []Machine{{ID: "partial"}}, errors.New("secret in provider response")
		}}
	ready := &consoleFixture{provider: Provider{ID: "ready"}, machine: Machine{ID: "a/b", Name: "b"}}
	s := newService(testRunner{availableFunc: func(_ context.Context, tool string) bool { return tool != "absent" }}, missing, unavailable, ready)
	defer s.Close()
	only := s.Inventory(t.Context(), "ready")
	if len(only.Providers) != 1 || len(only.Machines) != 1 || only.Machines[0].Provider != "ready" || unavailable.calls.Load() != 0 {
		t.Fatalf("dedicated provider read queried an unrelated manager: %+v", only)
	}
	got := s.Inventory(t.Context(), "")
	if len(got.Providers) != 3 || got.Providers[0].Status != "missing" || missing.calls.Load() != 0 ||
		got.Providers[1].Status != "unavailable" || got.Providers[1].Message != errUnavailable.Error() ||
		got.Providers[2].Status != "ready" || len(got.Machines) != 1 || got.Machines[0].Provider != "ready" ||
		got.Machines[0].ExternalID != "a/b" || got.Machines[0].Actions == nil {
		t.Fatalf("unexpected inventory: %+v", got)
	}
	if _, err := s.Detail(t.Context(), "unavailable", "partial"); err != errCommand {
		t.Fatalf("unsanitized detail failure: %v", err)
	}
	if _, err := s.Detail(t.Context(), "missing", "test"); err != errUnavailable {
		t.Fatalf("missing tool: %v", err)
	}
	if _, err := s.Detail(t.Context(), "unknown", "test"); err != errMissing {
		t.Fatalf("unknown provider: %v", err)
	}
}

func TestServiceInventoryCoalescesPollsAndCancelsQueuedReads(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	var first sync.Once
	d := &serviceFixture{consoleFixture: consoleFixture{provider: Provider{ID: "local"}}, listFn: func(ctx context.Context) ([]Machine, error) {
		first.Do(func() {
			close(started)
			select {
			case <-ctx.Done():
			case <-release:
			}
		})
		return []Machine{{ID: "test"}}, ctx.Err()
	}}
	s := newService(testRunner{}, d)
	defer s.Close()
	results := make(chan Inventory, 16)
	for range cap(results) {
		go func() { results <- s.Inventory(t.Context(), "") }()
	}
	<-started
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	failed := s.Inventory(cancelled, "")
	_, err := s.Detail(cancelled, "local", "test")
	close(release)
	if failed.Providers[0].Message != errTimeout.Error() || err != errTimeout {
		t.Fatalf("waiting on a busy provider: %+v / %v", failed, err)
	}
	for range cap(results) {
		got := <-results
		if len(got.Machines) != 1 || got.Machines[0].ID != "test" {
			t.Fatalf("lost results: %+v", got)
		}
	}
	if d.calls.Load() != 1 {
		t.Fatalf("made %d inventory requests", d.calls.Load())
	}
	if _, err := s.Detail(t.Context(), "local", "test"); err != nil || d.calls.Load() != 2 {
		t.Fatal("a detail request must bypass the inventory cache")
	}
}

func TestServiceReadOnlyWhenStableIdentityDisappears(t *testing.T) {
	for _, name := range []string{"proxmox", "incus", "lxd", "multipass", "vmware"} {
		d := &consoleFixture{provider: Provider{ID: name, Tool: "client"}, machine: Machine{
			ID: "server", identity: "one", State: "running", Addresses: []string{"10.0.1.2"}, Console: "shell", Actions: []string{"shutdown"}, CPUs: 3,
		}}
		s := newService(testRunner{}, d)
		t.Cleanup(s.Close)
		initial, err := s.Detail(t.Context(), name, "server")
		if err != nil || initial.TargetToken == "" || len(initial.KeySSH) == 0 {
			t.Fatalf("%s: %v / %+v", name, err, initial)
		}
		d.machine.identity = ""
		current, err := s.Detail(t.Context(), name, "server")
		if err != nil || current.TargetToken != "" || current.Note == "" || current.CPUs != 3 || current.Console != "" || len(current.SSH)+len(current.KeySSH)+len(current.Actions) != 0 {
			t.Fatalf("%s: expected read-only details, got %+v %v", name, current, err)
		}
		if err := s.Change(t.Context(), name, "server", Change{Action: "shutdown", TargetToken: initial.TargetToken}); err != errConflict {
			t.Fatalf("%s: stale shutdown: %v", name, err)
		}
		if _, err := s.connection(t.Context(), name, "server", Connection{TargetToken: initial.TargetToken}); err != errConflict {
			t.Fatalf("%s: stale login: %v", name, err)
		}
	}
}

func TestServiceCloneSerializesProviderAndInvalidatesInventory(t *testing.T) {
	entered, done := make(chan CreateRequest, 1), make(chan error, 1)
	release := make(chan struct{})
	initial := Machine{ID: "local/source", Name: "source", State: "stopped", identity: "first", Actions: []string{"clone", "start"}}
	d := &serviceFixture{consoleFixture: consoleFixture{provider: Provider{ID: "local", Create: "clone"}, machine: initial},
		createFn: func(req CreateRequest) error {
			if req.sourceIdentity != initial.identity {
				return errors.New("attempted to copy a different source")
			}
			entered <- req
			<-release
			return nil
		},
	}
	s := newService(testRunner{}, d)
	defer s.Close()
	id := s.Inventory(t.Context(), "").Machines[0].ID
	m, err := s.Detail(t.Context(), "local", id)
	if err != nil {
		t.Fatal(err)
	}
	req := CreateRequest{Name: "copy", Source: id, SourceToken: m.TargetToken}
	d.machine.identity = "replacement"
	if err := s.Create(t.Context(), "local", req); err != errConflict {
		t.Fatalf("a replacement was eligible for cloning: %v", err)
	}
	d.machine = initial
	if got := s.Inventory(t.Context(), ""); len(got.Machines) != 1 {
		t.Fatal(got)
	}
	go func() { done <- s.Create(t.Context(), "local", req) }()
	var got CreateRequest
	select {
	case got = <-entered:
	case err := <-done:
		t.Fatalf("clone did not start: %v", err)
	}
	competing := s.Change(t.Context(), "local", id, Change{Action: "start", TargetToken: m.TargetToken})
	d.machine.Name = "updated"
	close(release)
	if err := <-done; err != nil || competing != errBusy || got.Source != initial.ID || got.sourceIdentity != initial.identity {
		t.Fatalf("clone %+v: %v / %v", got, err, competing)
	}
	if inv := s.Inventory(t.Context(), ""); inv.Machines[0].Name != "updated" {
		t.Fatal("post-clone read used stale cache")
	}
}

func TestServiceRevalidatesSnapshotsAndAuthorizesBeforeLogin(t *testing.T) {
	changes := 0
	d := &serviceFixture{consoleFixture: consoleFixture{provider: Provider{ID: "local", Tool: "client"}, machine: Machine{
		ID: "install", Name: "one", State: "stopped", Actions: []string{"restore"},
		Snapshots: []Snapshot{{ID: "one", Name: "before", Created: "day1"}, {ID: "two", Name: "after", Created: "day2"}},
	}}, changeFn: func(m Machine, change Change) error {
		if m.ID != "install" || change.Snapshot != "one" {
			t.Fatalf("wrong target %+v / %+v", m, change)
		}
		changes++
		return nil
	}}
	s := newService(testRunner{}, d)
	defer s.Close()
	id := routeID("install")
	m, err := s.Detail(t.Context(), "local", id)
	if err != nil || m.ExternalID != "install" {
		t.Fatalf("detail: %+v / %v", m, err)
	}
	c := Change{Action: "restore", TargetToken: m.TargetToken, Snapshot: "one"}
	slices.Reverse(d.machine.Snapshots)
	if err := s.Change(t.Context(), "local", id, c); err != nil || changes != 1 {
		t.Fatalf("only the list order changed: %v", err)
	}
	d.machine.Snapshots[1].Created = "day3"
	if err := s.Change(t.Context(), "local", id, c); err != errConflict || changes != 1 {
		t.Fatalf("snapshot was replaced: %v", err)
	}
	d.machine.State = "running"
	d.machine.Console = "shell"
	m, err = s.Detail(t.Context(), "local", id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.connection(t.Context(), "local", id, Connection{TargetToken: m.TargetToken, Authorize: func(context.Context) bool { return false }}); err != errSession {
		t.Fatalf("revoked session: %v", err)
	}
}

func TestConsoleIdentityFollowsGuestAcrossResourceChanges(t *testing.T) {
	m := Machine{ID: "123", Name: "web", identity: "first", State: "running", Console: "serial", TargetToken: "review-1"}
	original := presented("proxmox", m).ConsoleIdentity
	m.Snapshots = []Snapshot{{Name: "before"}}
	m.TargetToken = "review-2"
	if original == "" || presented("proxmox", m).ConsoleIdentity != original {
		t.Fatal("a snapshot interrupted access to the same guest")
	}
	m.identity = "second"
	if presented("proxmox", m).ConsoleIdentity == original {
		t.Fatal("a different guest inherited a live console")
	}
	m.TargetToken = ""
	if presented("proxmox", m).ConsoleIdentity != "" {
		t.Fatal("an unverified machine received a console identity")
	}
}
