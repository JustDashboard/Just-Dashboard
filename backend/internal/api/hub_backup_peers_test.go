package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backuppeers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
)

const (
	peersOwnID  = "7a0d3c1e-0000-4000-8000-000000000002"
	peersSender = "5b1f9a20-0000-4000-8000-000000000001"
	peersKey    = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"
)

// peersSSHD and peersAccounts stand in for the host's sshd and passwd.
type peersSSHD struct{}

func (peersSSHD) PeerAccessSupported() error { return nil }
func (peersSSHD) ApplyPeerAccess(context.Context, netsec.PeerListen, []netsec.PeerAccess) error {
	return nil
}
func (peersSSHD) SSHPort(context.Context) (int, error)           { return 22, nil }
func (peersSSHD) HostKeyEd25519(context.Context) (string, error) { return peersKey, nil }

type peersAccounts struct {
	mu    sync.Mutex
	users map[string]backuppeers.Account
}

func (a *peersAccounts) Lookup(name string) (backuppeers.Account, bool, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	u, ok := a.users[name]
	return u, ok, nil
}

func (a *peersAccounts) Ensure(_ context.Context, name, home, _ string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.users[name] = backuppeers.Account{UID: os.Getuid(), GID: os.Getgid(), Home: home, Shell: "/usr/sbin/nologin"}
	return nil
}

func (a *peersAccounts) Lock(context.Context, string) error { return nil }

func (a *peersAccounts) EndSessions(context.Context, string) error { return nil }

func (a *peersAccounts) Delete(_ context.Context, name string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.users, name)
	return nil
}

// withTestPeers gives s a partners' host over a temp folder and fakes, in
// place of the one over the host.
func withTestPeers(t *testing.T, s *Server) *hubPeers {
	t.Helper()
	s.peersOnce.Do(func() {})
	dir := t.TempDir()
	s.modules.peers = &hubPeers{
		s: s,
		keeper: &backuppeers.Keeper{
			Root: filepath.Join(dir, "peers"), KeysDir: filepath.Join(dir, "keys"), Settings: s.Store, SSHD: peersSSHD{},
			Accounts: &peersAccounts{users: map[string]backuppeers.Account{}},
			Address:  func(context.Context) (netip.Addr, error) { return netip.MustParseAddr("100.101.1.2"), nil },
			Chown:    func(string, int, int) error { return nil },
			// Room enough, whatever the disk the tests run on has free.
			Statfs: func(string) (backuppeers.Space, error) {
				return backuppeers.Space{Total: 100 << 30, Avail: 50 << 30}, nil
			},
		},
		keys: &backuppeers.SenderKeys{Settings: s.Store, Sealer: s.Sealer},
	}
	return s.modules.peers
}

var hubCommand = accountlink.CommandContext{ServerID: peersOwnID, Actor: "hub:hub"}

func peerAuditRows(t *testing.T, s *Server, action string) []audit.Entry {
	t.Helper()
	rows, _, err := s.Audit.List(t.Context(), audit.Filter{ActionPrefixes: []string{action}, Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	return rows
}

func reasonOf(err error) string { return accountlink.ReasonOf(err) }

func TestAKeeperMakesAPlaceAuditedAsTheHub(t *testing.T) {
	s := testServer(t)
	p := withTestPeers(t, s)
	ctx := t.Context()
	if _, err := p.PeerAccept(ctx, hubCommand, peersOwnID, peersKey); reasonOf(err) != accountlink.ReasonUnsafe {
		t.Fatalf("self = %v", err)
	}
	place, err := p.PeerAccept(ctx, hubCommand, peersSender, peersKey+" sender@box")
	if err != nil || place.User != "jdpeer-5b1f9a20" || place.Host != "100.101.1.2" || place.Path != "/backups" || place.HostKey != peersKey {
		t.Fatalf("accept = %+v %v", place, err)
	}
	again, err := p.PeerAccept(ctx, hubCommand, peersSender, peersKey)
	if err != nil || again != place {
		t.Fatalf("again = %+v %v", again, err)
	}
	rows := peerAuditRows(t, s, "system.user.create")
	if len(rows) != 1 || rows[0].Actor != "hub:hub" || rows[0].Target != "jdpeer-5b1f9a20" {
		t.Fatalf("audit = %+v", rows)
	}
	if folder, ok, err := s.KeptFolder(ctx, peersSender); err != nil || !ok || !strings.HasSuffix(folder, "/"+peersSender+"/backups") {
		t.Fatalf("kept folder = %q %v %v", folder, ok, err)
	}

	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "peers-admin", auth.RoleAdmin)}
	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "peers-reader", auth.RoleReadOnly)}
	response := reader.do(http.MethodGet, "/api/v1/backups/peers", "", nil)
	var listed struct {
		Kept []struct {
			Sender, User, Folder string
		} `json:"kept"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &listed); err != nil || response.Code != http.StatusOK ||
		len(listed.Kept) != 1 || listed.Kept[0].Sender != peersSender || listed.Kept[0].User != "jdpeer-5b1f9a20" {
		t.Fatalf("list = %d %s", response.Code, response.Body.String())
	}

	// The Users page holds the account as the dashboard's own.
	for _, edit := range []struct{ method, path, body string }{
		{http.MethodPatch, "/api/v1/system-users/jdpeer-5b1f9a20/?allowSystem=true", `{"shell":"/bin/bash"}`},
		{http.MethodPost, "/api/v1/system-users/jdpeer-5b1f9a20/keys", `{"key":"` + peersKey + `"}`},
		{http.MethodDelete, "/api/v1/system-users/jdpeer-5b1f9a20/", ""},
	} {
		response := admin.do(edit.method, edit.path, edit.body, nil)
		if response.Code != http.StatusConflict || !strings.Contains(response.Body.String(), "backup_partner_account") {
			t.Errorf("%s %s = %d %s", edit.method, edit.path, response.Code, response.Body.String())
		}
	}

	// Removing it from the page: a reader cannot, an administrator can once.
	if response := reader.do(http.MethodDelete, "/api/v1/backups/peers/"+peersSender+"?purge=true", "", nil); response.Code != http.StatusForbidden {
		t.Fatalf("reader removed: %d", response.Code)
	}
	if response := admin.do(http.MethodDelete, "/api/v1/backups/peers/"+peersSender+"?purge=true", "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("remove: %d %s", response.Code, response.Body.String())
	}
	if response := admin.do(http.MethodDelete, "/api/v1/backups/peers/"+peersSender+"?purge=true", "", nil); response.Code != http.StatusNotFound {
		t.Fatalf("remove again: %d %s", response.Code, response.Body.String())
	}
	// Both tries are in the trail under the removal's own name: the one that
	// removed it, and the one that found nothing.
	done, missed := 0, 0
	for _, row := range peerAuditRows(t, s, "backup.peer.remove") {
		switch {
		case row.Target != peersSender:
			t.Fatalf("remove audit names %q", row.Target)
		case row.Success:
			done++
		default:
			missed++
		}
	}
	if done != 1 || missed != 1 {
		t.Fatalf("remove audit: %d succeeded, %d failed", done, missed)
	}
	if _, ok, _ := s.KeptFolder(ctx, peersSender); ok {
		t.Fatal("the purged folder is still kept")
	}
}

func TestAConnectIsRefusedBeforeItDialsAnything(t *testing.T) {
	s := testServer(t)
	p := withTestPeers(t, s)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "connect-admin", auth.RoleAdmin)}
	source, _ := fileBackupJob(t, s, admin, "nightly", nil)
	ctx := t.Context()
	args := func(change func(*hublink.PeerConnectArgs)) hublink.PeerConnectArgs {
		a := hublink.PeerConnectArgs{Keeper: peersSender, JobID: source.ID, Host: "100.101.1.2", Port: 22,
			User: "jdpeer-7a0d3c1e", Path: "/backups", HostKey: peersKey}
		if change != nil {
			change(&a)
		}
		return a
	}
	// Before any offer there is no key to sign in with.
	if _, err := p.PeerConnect(ctx, hubCommand, args(nil)); reasonOf(err) != accountlink.ReasonNotFound {
		t.Fatalf("before an offer = %v", err)
	}
	key, err := p.PeerOffer(ctx, hubCommand)
	if err != nil || !strings.HasPrefix(key, "ssh-ed25519 ") {
		t.Fatalf("offer = %q %v", key, err)
	}
	if again, _ := p.PeerOffer(ctx, hubCommand); again != key {
		t.Fatal("a second offer made another key")
	}
	for name, tc := range map[string]struct {
		args hublink.PeerConnectArgs
		want string
	}{
		"self":        {args(func(a *hublink.PeerConnectArgs) { a.Keeper = peersOwnID }), accountlink.ReasonUnsafe},
		"public host": {args(func(a *hublink.PeerConnectArgs) { a.Host = "203.0.113.9" }), accountlink.ReasonInvalid},
		"no such job": {args(func(a *hublink.PeerConnectArgs) { a.JobID = 999 }), accountlink.ReasonNotFound},
	} {
		if _, err := p.PeerConnect(ctx, hubCommand, tc.args); reasonOf(err) != tc.want {
			t.Errorf("%s = %v, want %s", name, err, tc.want)
		}
	}
	// A partner job is not paired again.
	partner, err := s.modules.backupStore.Create(ctx, &backups.Job{
		Name: "nightly on keeper", Sources: source.Sources, Schedule: source.Schedule, Retention: 3,
		TargetKind: backups.TargetSFTP, Encrypt: true,
		Target: backups.TargetConfig{Host: "100.101.1.2", Port: 22, Username: "jdpeer-7a0d3c1e", Path: "/backups", HostKey: peersKey},
		Peer:   peersSender, SourceJobID: source.ID, PeerName: "keeper",
	}, &backups.TargetSecrets{Password: "unused"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.PeerConnect(ctx, hubCommand, args(func(a *hublink.PeerConnectArgs) { a.JobID = partner.ID })); reasonOf(err) != accountlink.ReasonInvalid {
		t.Fatalf("a partner job = %v", err)
	}
	if peers, err := s.SenderPeers(ctx); err != nil || len(peers) != 1 || peers[0] != peersSender {
		t.Fatalf("sender peers = %v %v", peers, err)
	}

	// While any partner job runs, nothing of the pairing is removed: the
	// first job stays although only the second is running.
	second, err := s.modules.backupStore.Create(ctx, &backups.Job{
		Name: "weekly on keeper", Sources: source.Sources, Schedule: source.Schedule, Retention: 3,
		TargetKind: backups.TargetSFTP, Encrypt: true,
		Target: backups.TargetConfig{Host: "100.101.1.2", Port: 22, Username: "jdpeer-7a0d3c1e", Path: "/backups", HostKey: peersKey},
		Peer:   peersSender, SourceJobID: source.ID, PeerName: "keeper",
	}, &backups.TargetSecrets{Password: "unused"})
	if err != nil {
		t.Fatal(err)
	}
	running, err := s.modules.backupStore.StartRun(ctx, second.ID, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := p.PeerRemove(ctx, hubCommand, peersSender, false, false); reasonOf(err) != accountlink.ReasonBusy {
		t.Fatalf("remove while a partner job runs = %v", err)
	}
	if _, err := s.modules.backupStore.Get(ctx, partner.ID); err != nil {
		t.Fatalf("a refused removal took the first partner job: %v", err)
	}
	if rows := peerAuditRows(t, s, "backup.job.delete"); len(rows) != 0 {
		t.Fatalf("a refused removal deleted a job: %+v", rows)
	}
	if err := s.modules.backupStore.FinishRun(ctx, running, backups.StatusFailed, "", 0, "stopped by the test"); err != nil {
		t.Fatal(err)
	}

	// The sender's half comes apart: its partner jobs go, audited as the hub.
	removed, err := p.PeerRemove(ctx, hubCommand, peersSender, false, false)
	if err != nil || !removed {
		t.Fatalf("remove = %v %v", removed, err)
	}
	if _, err := s.modules.backupStore.Get(ctx, partner.ID); !errors.Is(err, backups.ErrNotFound) {
		t.Fatalf("the partner job stayed: %v", err)
	}
	if _, err := s.modules.backupStore.Get(ctx, source.ID); err != nil {
		t.Fatalf("the job it copied went too: %v", err)
	}
	if _, err := s.modules.backupStore.Get(ctx, second.ID); !errors.Is(err, backups.ErrNotFound) {
		t.Fatalf("the second partner job stayed: %v", err)
	}
	if rows := peerAuditRows(t, s, "backup.job.delete"); len(rows) != 2 || rows[0].Actor != "hub:hub" {
		t.Fatalf("delete audit = %+v", rows)
	}
	if removed, err := p.PeerRemove(ctx, hubCommand, peersSender, false, false); err != nil || removed {
		t.Fatalf("again = %v %v", removed, err)
	}
}

// A group's member list can neither take a partner's account in nor drop it:
// its groups change only with its pairing. Other members still change.
func TestAGroupsMembersNeverChangeAPartnersAccount(t *testing.T) {
	h := newUsersHost(t)
	p := withTestPeers(t, h.s)
	if _, err := p.PeerAccept(t.Context(), hubCommand, peersSender, peersKey); err != nil {
		t.Fatal(err)
	}
	w := h.admin.do(http.MethodPatch, "/api/v1/system-accounts/groups/sudo", `{"members":["ion","jdpeer-5b1f9a20"]}`, nil)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "backup_partner_account") {
		t.Fatalf("add a partner: %d %s", w.Code, w.Body.String())
	}
	if h.ran("gpasswd") {
		t.Fatalf("calls = %v", h.calls)
	}
	h.editFile("group", func(c string) string {
		return strings.Replace(c, "sudo:x:27:", "sudo:x:27:jdpeer-5b1f9a20", 1)
	})
	w = h.admin.do(http.MethodPatch, "/api/v1/system-accounts/groups/sudo", `{"members":["ion"]}`, nil)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "backup_partner_account") {
		t.Fatalf("drop a partner: %d %s", w.Code, w.Body.String())
	}
	w = h.admin.do(http.MethodPatch, "/api/v1/system-accounts/groups/sudo", `{"members":["jdpeer-5b1f9a20","ion"]}`, nil)
	if w.Code != http.StatusNoContent || !h.ran("gpasswd --members jdpeer-5b1f9a20,ion sudo") {
		t.Fatalf("add another: %d %s %v", w.Code, w.Body.String(), h.calls)
	}
}
