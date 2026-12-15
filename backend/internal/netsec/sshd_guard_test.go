package netsec

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A key file that is not a regular file holds no key sshd would accept, and
// reading it must not wait on it: a FIFO in a home directory hung every read
// of who holds a key, and every save behind it.
func TestKeyFileThatIsNotAFileHoldsNoKey(t *testing.T) {
	keys, err := readAuthorizedKeys(t.TempDir(), "/home/deploy/.ssh/authorized_keys")
	if err != nil || len(keys) != 0 {
		t.Fatalf("keys=%v err=%v", keys, err)
	}
}

// A forced command or a certificate authority opens no shell with the key
// alone, so an account holding only those is no way back in.
func TestConfinedKeysAreNoWayIn(t *testing.T) {
	key, _ := edKey(t, "backup")
	accountsWith := func(keys string) []KeyedAccount {
		root := writeHost(t, map[string]string{
			"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
			"/home/deploy/.ssh/authorized_keys": keys,
		})
		h := sshHost{root: root}
		passwd, err := os.Open(h.path("/etc/passwd"))
		if err != nil {
			t.Fatal(err)
		}
		defer passwd.Close()
		accounts, _ := keyedAccountsFrom(passwd, nil, h.path)
		return accounts
	}
	off := map[string]string{"passwordauthentication": "no", "kbdinteractiveauthentication": "no"}

	confined := accountsWith(`command="rsync --server -logDtpre.iLsfxC . /backups" ` + key + "\ncert-authority " + key + "\n")
	if len(confined) != 1 || confined[0].Keys != 2 || !confined[0].Confined {
		t.Fatalf("accounts = %+v", confined)
	}
	if err := guardSSHLockout(&SSHDConfig{KeyedAccounts: confined}, off); !errors.Is(err, ErrLockout) {
		t.Fatalf("a forced-command key counted as a way in: %v", err)
	}

	open := accountsWith(`command="rsync --server" ` + key + "\n" + `from="192.0.2.0/24" ` + key + "\n")
	if len(open) != 1 || open[0].Confined {
		t.Fatalf("accounts = %+v", open)
	}
	if err := guardSSHLockout(&SSHDConfig{KeyedAccounts: open}, off); err != nil {
		t.Fatalf("a plain key beside a forced one was refused: %v", err)
	}
}

// The allow and deny lists bind passwords too: a list that admits no account
// with a login shell locks everyone out whatever authentication is on.
func TestGuardRefusesListsThatAdmitNobody(t *testing.T) {
	current := &SSHDConfig{
		Settings: []SSHSetting{{Key: "permitrootlogin", Value: "no"}},
		loginAccounts: []loginAccount{
			{User: "root", Groups: []string{"root"}},
			{User: "deploy", Groups: []string{"deploy", "sudo"}},
		},
	}
	for _, change := range []map[string]string{
		{"allowusers": "alcie"},
		{"allowgroups": "wheel"},
		{"denyusers": "deploy"},
		{"denygroups": "sudo"},
		{"allowusers": "root"},
	} {
		if err := guardSSHLockout(current, change); !errors.Is(err, ErrLockout) {
			t.Errorf("%v: allowed a list that admits nobody: %v", change, err)
		}
	}
	for _, change := range []map[string]string{
		{"allowusers": "deploy"},
		{"allowusers": "dep*"},
		{"allowgroups": "sudo"},
		{"denyusers": "someone-else"},
		{"allowusers": ""},
		{"allowusers": "root", "permitrootlogin": "prohibit-password"},
	} {
		if err := guardSSHLockout(current, change); err != nil {
			t.Errorf("%v: refused a list that admits an account: %v", change, err)
		}
	}
	// Accounts that could not be read are not guessed at.
	current.loginAccounts = nil
	if err := guardSSHLockout(current, map[string]string{"allowusers": "alcie"}); err != nil {
		t.Errorf("refused with the accounts unknown: %v", err)
	}
}

// A DenyUsers pattern with a host part refuses the account from that host
// only, so it is not a list that admits nobody, nor one that shuts out every
// account holding a key. And a host that also takes accounts from sssd, LDAP
// or NIS logs people in as accounts no local file lists, so the list guard
// does not judge it.
func TestGuardKnowsADenyFromOneHostAndAccountsFromElsewhere(t *testing.T) {
	current := &SSHDConfig{
		Settings:      []SSHSetting{{Key: "permitrootlogin", Value: "no"}},
		KeyedAccounts: []KeyedAccount{{User: "deploy", Keys: 1}},
		loginAccounts: []loginAccount{{User: "root", Groups: []string{"root"}}, {User: "deploy", Groups: []string{"deploy"}}},
	}
	for _, change := range []map[string]string{
		{"denyusers": "deploy@203.0.113.5"},
		{"denyusers": "*@198.51.100.0/24"},
		{"denyusers": "deploy@203.0.113.5", "passwordauthentication": "no", "kbdinteractiveauthentication": "no"},
	} {
		if err := guardSSHLockout(current, change); err != nil {
			t.Errorf("%v: refused a deny from one host: %v", change, err)
		}
	}
	// A host part of wildcards alone is every host.
	for _, deny := range []string{"deploy", "deploy@*", "*@*", "deploy root@**"} {
		if err := guardSSHLockout(current, map[string]string{"denyusers": deny}); !errors.Is(err, ErrLockout) {
			t.Errorf("%q, a deny from everywhere: %v", deny, err)
		}
		keysOnly := map[string]string{"denyusers": deny, "passwordauthentication": "no", "kbdinteractiveauthentication": "no"}
		if err := guardSSHLockout(current, keysOnly); !errors.Is(err, ErrLockout) {
			t.Errorf("%q with passwords off, every keyed account denied: %v", deny, err)
		}
	}

	root := writeHost(t, map[string]string{
		"/etc/passwd": "root:x:0:0:root:/root:/bin/bash\ndeploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/etc/group":  "root:x:0:\ndeploy:x:1000:\n",
	})
	h := sshHost{root: root}
	if addGroups(h, nil) == nil {
		t.Fatal("no nsswitch.conf read as accounts from elsewhere")
	}
	for conf, local := range map[string]bool{
		"passwd: files systemd\n":                     true,
		"passwd:     compat\n":                        true,
		"passwd: files [NOTFOUND=return] systemd\n":   true,
		"passwd: files [ NOTFOUND=return ] systemd\n": true,
		"group: files sss\npasswd: files\n":           false,
		"passwd: files\ngroup: files nis\n":           false,
		"# passwd: sss\npasswd: files\n":              true,
		"passwd: sss files systemd\n":                 false,
		"passwd: files ldap\n":                        false,
		"passwd: files winbind\n":                     false,
	} {
		if err := os.WriteFile(filepath.Join(root, "etc", "nsswitch.conf"), []byte(conf), 0o644); err != nil {
			t.Fatal(err)
		}
		if got := addGroups(h, nil) != nil; got != local {
			t.Errorf("%q: accounts judged %v, want %v", conf, got, local)
		}
	}
}

// A Match block's own authentication settings outlive a global change: one
// this change leaves with no method at all is refused, with its line.
func TestGuardRefusesAMatchBlockLeftWithNoWayIn(t *testing.T) {
	keyed := []KeyedAccount{{User: "deploy", Keys: 1}}
	kbdOff := []SSHSetting{{Key: "kbdinteractiveauthentication", Value: "no"}}
	block := func(settings map[string]string, own bool) []SSHMatch {
		return []SSHMatch{{Criteria: "User alice", File: "/etc/ssh/sshd_config", Line: 40, Own: own, settings: settings}}
	}
	off := map[string]string{"passwordauthentication": "no"}

	err := guardSSHLockout(&SSHDConfig{Settings: kbdOff, KeyedAccounts: keyed, MatchBlocks: block(map[string]string{"pubkeyauthentication": "no"}, false)}, off)
	if !errors.Is(err, ErrLockout) || !strings.Contains(err.Error(), "line 40") {
		t.Fatalf("a block left with no method: %v", err)
	}
	err = guardSSHLockout(&SSHDConfig{Settings: kbdOff, KeyedAccounts: keyed, MatchBlocks: block(map[string]string{"authenticationmethods": "publickey,password"}, false)}, off)
	if !errors.Is(err, ErrLockout) {
		t.Fatalf("a block whose method list the change makes impossible: %v", err)
	}
	for name, blocks := range map[string][]SSHMatch{
		"its own password":     block(map[string]string{"pubkeyauthentication": "no", "passwordauthentication": "yes"}, false),
		"the dashboard's own":  block(map[string]string{"pubkeyauthentication": "no"}, true),
		"nothing about logins": block(map[string]string{"x11forwarding": "no"}, false),
	} {
		if err := guardSSHLockout(&SSHDConfig{Settings: kbdOff, KeyedAccounts: keyed, MatchBlocks: blocks}, off); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestMatchBlocksKeepTheirOwnSettings(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": "Port 22\nMatch User alice\n  PubkeyAuthentication no\n  PubkeyAuthentication yes\n  ChallengeResponseAuthentication yes\nMatch Group sftp\n  ForceCommand internal-sftp\n",
	})
	tree, err := sshHost{root: root}.readTree("/etc/ssh/sshd_config", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(tree.Matches) != 2 {
		t.Fatalf("matches = %+v", tree.Matches)
	}
	alice := tree.Matches[0].settings
	if alice["pubkeyauthentication"] != "no" || alice["kbdinteractiveauthentication"] != "yes" || len(alice) != 2 {
		t.Errorf("alice = %v", alice)
	}
	if got := tree.Matches[1].settings; got["forcecommand"] != "internal-sftp" || len(got) != 1 {
		t.Errorf("sftp = %v", got)
	}
}

// A file Included under a Match block sets the block's values too, in the
// order sshd reads them, so the guard sees a block whose Include turns keys
// off and refuses the change that would leave it no way in.
func TestAMatchBlocksIncludeCountsForTheGuard(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":    "Port 22\nMatch User alice\n  Include /etc/ssh/alice.conf\n  PubkeyAuthentication yes\n",
		"/etc/ssh/alice.conf":     "ChallengeResponseAuthentication no\nPubkeyAuthentication no\n",
		"/etc/ssh/unrelated.conf": "PubkeyAuthentication no\n",
	})
	tree, err := sshHost{root: root}.readTree("/etc/ssh/sshd_config", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(tree.Matches) != 1 {
		t.Fatalf("matches = %+v", tree.Matches)
	}
	alice := tree.Matches[0].settings
	if alice["pubkeyauthentication"] != "no" || alice["kbdinteractiveauthentication"] != "no" {
		t.Fatalf("alice = %v", alice)
	}
	cfg := &SSHDConfig{
		Settings:      []SSHSetting{{Key: "kbdinteractiveauthentication", Value: "no"}},
		KeyedAccounts: []KeyedAccount{{User: "deploy", Keys: 1}},
		MatchBlocks:   tree.Matches,
	}
	err = guardSSHLockout(cfg, map[string]string{"passwordauthentication": "no"})
	if !errors.Is(err, ErrLockout) || !strings.Contains(err.Error(), "Match User alice") {
		t.Fatalf("a block whose Include turns keys off: %v", err)
	}
}

// A plan is a whole file built on what was there at review: applying it over a
// file changed since would silently undo that change.
func TestApplyRefusesAFileChangedSinceReview(t *testing.T) {
	root := writeHost(t, map[string]string{"/etc/ssh/sshd_config": ubuntuMain})
	stubSSHD(t, root, "")
	svc := New()
	plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	full := filepath.Join(root, plan.File)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	const edited = "PermitRootLogin no\n"
	if err := os.WriteFile(full, []byte(edited), 0o600); err != nil {
		t.Fatal(err)
	}
	res, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{})
	if !errors.Is(err, ErrSSHChanged) || res.Written {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	if b, _ := os.ReadFile(full); string(b) != edited {
		t.Fatalf("the edited file was overwritten:\n%s", b)
	}
}

// The socket drop-in a port move writes is checked against review as the
// sshd files are: an edit made since is neither written over by the move nor
// undone by a failed move's put-back.
func TestApplyRefusesASocketDropInChangedSinceReview(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		"/etc/systemd/system/ssh.socket.d/10-just-dashboard.conf": "old\n",
	})
	stubSSHD(t, root, "")
	dropIn := filepath.Join(root, "/etc/systemd/system/ssh.socket.d/10-just-dashboard.conf")
	readSSHSocket = func(context.Context) SSHSocket {
		return SSHSocket{Unit: "ssh.socket", Ports: []string{"22"}, Listen: []string{"0.0.0.0:22"}, DropIn: dropIn}
	}
	calls := 0
	stubSSHSocketSystemctl(t, func([]string) bool { calls++; return false })
	svc := New()
	plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"port": "2222"})
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.SocketPorts) == 0 {
		t.Fatal("the plan does not move the socket")
	}
	const edited = "edited since\n"
	if err := os.WriteFile(dropIn, []byte(edited), 0o644); err != nil {
		t.Fatal(err)
	}
	res, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{})
	if !errors.Is(err, ErrSSHChanged) || res.Written || !strings.Contains(err.Error(), dropIn) || calls != 0 {
		t.Fatalf("res=%+v err=%v systemctl=%d", res, err, calls)
	}
	if b, _ := os.ReadFile(dropIn); string(b) != edited {
		t.Fatalf("socket drop-in = %q", b)
	}
	// Removed since is a change too.
	if err := os.Remove(dropIn); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{}); !errors.Is(err, ErrSSHChanged) {
		t.Fatalf("removed since: %v", err)
	}
}

// A socket that will not restart on the new port listens nowhere: the files
// go back and the socket is restarted on its old port, and the apply fails.
func TestApplyPutsTheSocketBackWhenItWillNotMove(t *testing.T) {
	for _, tc := range []struct {
		name      string
		undoFails bool
	}{{"restored", false}, {"restore fails too", true}} {
		t.Run(tc.name, func(t *testing.T) {
			root := writeHost(t, map[string]string{
				"/etc/ssh/sshd_config": ubuntuMain,
				"/etc/systemd/system/ssh.socket.d/10-just-dashboard.conf": "old\n",
			})
			stubSSHD(t, root, "")
			dropIn := filepath.Join(root, "/etc/systemd/system/ssh.socket.d/10-just-dashboard.conf")
			readSSHSocket = func(context.Context) SSHSocket {
				return SSHSocket{Unit: "ssh.socket", Ports: []string{"22"}, Listen: []string{"0.0.0.0:22"}, DropIn: dropIn}
			}
			restarts := 0
			stubSSHSocketSystemctl(t, func(args []string) bool {
				if args[0] != "restart" {
					return false
				}
				restarts++
				return restarts == 1 || tc.undoFails
			})
			reloaded := false
			reloadSSHD = func(context.Context) (bool, error) { reloaded = true; return true, nil }

			svc := New()
			plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"port": "2222"})
			if err != nil {
				t.Fatal(err)
			}
			res, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{})
			if err == nil || res.SocketMoved || res.SocketError == "" || reloaded || restarts != 2 {
				t.Fatalf("res=%+v err=%v reloaded=%v restarts=%d", res, err, reloaded, restarts)
			}
			if errors.Is(err, ErrSSHRestore) != tc.undoFails {
				t.Fatalf("err = %v", err)
			}
			if b, _ := os.ReadFile(dropIn); string(b) != "old\n" {
				t.Errorf("socket drop-in = %q", b)
			}
			if _, err := os.Stat(filepath.Join(root, plan.File)); !errors.Is(err, os.ErrNotExist) {
				t.Errorf("the new sshd drop-in was left behind: %v", err)
			}
		})
	}
}
