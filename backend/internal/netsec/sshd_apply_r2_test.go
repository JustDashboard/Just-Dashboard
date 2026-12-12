package netsec

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// r2SSHFixtureHost copies a distribution's captured configuration tree to a
// directory a test may write, with one keyed account so passwords may go off.
func r2SSHFixtureHost(t *testing.T, distro string, extra map[string]string) string {
	t.Helper()
	deploy, _ := edKey(t, "deploy")
	files := map[string]string{
		"/etc/passwd":                       "root:x:0:0:root:/root:/bin/bash\ndeploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/etc/group":                        "deploy:x:1000:\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	}
	src := filepath.Join("testdata", "sshd", distro, "root")
	err := filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		files["/"+rel] = string(b)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range extra {
		files[k] = v
	}
	return writeHost(t, files)
}

// The side-effect net must never refuse an ordinary save. Every captured
// distribution takes each of the page's common changes, on a fresh install
// and with 0.9.2's old drop-in still there, and the write lands.
func TestEveryDistributionSavesItsOrdinaryChanges(t *testing.T) {
	saves := []map[string]string{
		{"x11forwarding": "no"},
		{"permitrootlogin": "no"},
		{"passwordauthentication": "no"},
		{"kbdinteractiveauthentication": "no"},
		{"maxauthtries": "3"},
		{"allowtcpforwarding": "local"},
		{"allowusers": "deploy root"},
		{"port": "2222"},
		{"passwordauthentication": "no", "permitrootlogin": "prohibit-password", "x11forwarding": "no"},
	}
	legacy := map[string]string{
		"/etc/ssh/sshd_config.d/99-just-dashboard.conf": "PermitRootLogin prohibit-password\nX11Forwarding no\nAllowUsers deploy root\nChallengeResponseAuthentication no\n",
	}
	for _, distro := range sshDistros {
		for _, withLegacy := range []bool{false, true} {
			name := distro
			if withLegacy {
				name += "/old-drop-in"
			}
			t.Run(name, func(t *testing.T) {
				for _, change := range saves {
					extra := map[string]string{}
					if withLegacy && distro != "alma-8" {
						extra = legacy
					}
					root := r2SSHFixtureHost(t, distro, extra)
					stubSSHD(t, root, "")
					svc := New()
					plan, err := svc.PlanSSHSettings(t.Context(), change)
					if errors.Is(err, ErrSSHNotInForce) && r2SSHDecidedElsewhere(t, root, distro, change) {
						continue
					}
					if err != nil {
						t.Fatalf("%v: %v", change, err)
					}
					if _, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{}); err != nil {
						t.Fatalf("%v: apply: %v", change, err)
					}
					b, err := os.ReadFile(filepath.Join(root, plan.File))
					if err != nil {
						t.Fatal(err)
					}
					for key := range change {
						if !strings.Contains(strings.ToLower(string(b)), key+" ") {
							t.Errorf("%v: %s not written:\n%s", change, key, b)
						}
					}
				}
			})
		}
	}
}

// r2SSHDecidedElsewhere says a refused change really is decided by a line
// outside the dashboard's file in the captured tree, so the refusal is the
// right answer and not the net misfiring.
func r2SSHDecidedElsewhere(t *testing.T, root, distro string, change map[string]string) bool {
	t.Helper()
	main := "/etc/ssh/sshd_config"
	if distro == "opensuse-tumbleweed" {
		main = "/usr/etc/ssh/sshd_config"
	}
	tree, err := sshHost{root: root}.readTree(main, nil)
	if err != nil {
		t.Fatal(err)
	}
	for key := range change {
		if v, ok := tree.first(key); ok && !strings.Contains(v.File, "just-dashboard") {
			t.Logf("%s: %s decided by %s", distro, key, place(v))
			return true
		}
	}
	return false
}

// A job cancelled or timed out while the socket moves is the likeliest way
// to reach the put-back. Run on that context, the put-back never started and
// the socket was left on no port; it runs on its own clock.
func TestTheSocketPutBackRunsAfterTheJobIsCancelled(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":              ubuntuMain,
		"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	stubSSHD(t, root, "")
	dropIn := filepath.Join(root, "/etc/systemd/system/ssh.socket.d/10-just-dashboard.conf")
	readSSHSocket = func(context.Context) SSHSocket {
		return SSHSocket{Unit: "ssh.socket", Ports: []string{"22"}, Listen: []string{"0.0.0.0:22"}, DropIn: dropIn}
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	old := socketSystemctl
	t.Cleanup(func() { socketSystemctl = old })
	calls := []string{}
	restarts := 0
	socketSystemctl = func(ctx context.Context, args ...string) ([]byte, error) {
		if err := ctx.Err(); err != nil {
			calls = append(calls, "(not run) "+strings.Join(args, " "))
			return nil, err
		}
		calls = append(calls, strings.Join(args, " "))
		if args[0] == "restart" {
			restarts++
			if restarts == 1 {
				cancel() // the operator pressed Cancel while the socket restarted
				return nil, context.Canceled
			}
		}
		return nil, nil
	}
	svc := New()
	plan, err := svc.PlanSSHSettings(ctx, map[string]string{"port": "2222"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.ApplySSHPlan(ctx, plan, discardLines{})
	if !errors.Is(err, ErrSSHSocket) || strings.Contains(err.Error(), "failed too") {
		t.Fatalf("err = %v", err)
	}
	// A restart killed with nothing printed still says why the move failed.
	if !strings.Contains(err.Error(), "restart ssh.socket: stopped because the job was cancelled") {
		t.Fatalf("the move's reason is empty: %v", err)
	}
	if got := strings.Join(calls, "; "); got != "daemon-reload; restart ssh.socket; daemon-reload; restart ssh.socket" {
		t.Fatalf("systemctl calls = %s", got)
	}
	if _, err := os.Stat(dropIn); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a socket drop-in that was not there before is still there: %v", err)
	}
}

// A systemctl call cut short says why, after what it printed: killed, it
// says only "signal: killed", which names neither the cancel nor the clock.
func TestACutShortSystemctlSaysWhy(t *testing.T) {
	killed := errors.New("signal: killed")
	live := context.Background()
	cancelled, cancel := context.WithCancel(live)
	cancel()
	late, stop := context.WithDeadline(live, time.Now().Add(-time.Second))
	defer stop()
	for _, c := range []struct {
		job, own  context.Context
		out, want string
	}{
		{live, live, "Job for ssh.socket failed.", "Job for ssh.socket failed."},
		{live, live, "", "signal: killed"},
		{cancelled, cancelled, "", "stopped because the job was cancelled"},
		{cancelled, cancelled, "Job for ssh.socket canceled.", "Job for ssh.socket canceled; stopped because the job was cancelled"},
		{late, late, "", "stopped because the job ran out of time"},
		{live, late, "", "stopped after 30 seconds without finishing"},
	} {
		if got := systemctlSaid(c.job, c.own, []byte(c.out), killed); got != c.want {
			t.Errorf("%q: got %q, want %q", c.out, got, c.want)
		}
	}
}

// A socket drop-in that is there and cannot be read is not "absent": read as
// absent, a failed move's put-back would delete it.
func TestASocketDropInThatCannotBeReadRefusesThePlan(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":              ubuntuMain,
		"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	stubSSHD(t, root, "")
	dropIn := filepath.Join(root, "/etc/systemd/system/ssh.socket.d/10-just-dashboard.conf")
	if err := os.MkdirAll(dropIn, 0o755); err != nil { // a directory: there, and unreadable as a file
		t.Fatal(err)
	}
	readSSHSocket = func(context.Context) SSHSocket {
		return SSHSocket{Unit: "ssh.socket", Ports: []string{"22"}, Listen: []string{"0.0.0.0:22"}, DropIn: dropIn}
	}
	if _, err := New().PlanSSHSettings(t.Context(), map[string]string{"port": "2222"}); err == nil || !strings.Contains(err.Error(), dropIn) {
		t.Fatalf("err = %v", err)
	}
}

// A pending apply holds its journal for the write: the hold runs after the
// plan is found current and before the first byte, a hold that refuses
// leaves the files as they were and reports nothing written, and an accepted
// hold is released once the files are written, before sshd is tested.
func TestAHeldWriteRunsJustBeforeTheWrite(t *testing.T) {
	root := writeHost(t, map[string]string{"/etc/ssh/sshd_config": ubuntuMain})
	stubSSHD(t, root, "")
	dropIn := filepath.Join(root, "/etc/ssh/sshd_config.d/00-just-dashboard.conf")
	svc := New()
	plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	refused := errors.New("settled")
	plan.HoldWrite(func() (func(), error) { return nil, refused })
	res, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{})
	if !errors.Is(err, refused) || res.Written {
		t.Fatalf("refused hold: written=%v err=%v", res.Written, err)
	}
	if _, err := os.Stat(dropIn); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("a refused hold wrote: %v", err)
	}

	var steps []string
	plan.HoldWrite(func() (func(), error) {
		_, err := os.Stat(dropIn)
		steps = append(steps, "hold, file there: "+strconv.FormatBool(err == nil))
		return func() {
			_, err := os.Stat(dropIn)
			steps = append(steps, "release, file there: "+strconv.FormatBool(err == nil))
		}, nil
	})
	prevTest := sshdTest
	t.Cleanup(func() { sshdTest = prevTest })
	sshdTest = func(ctx context.Context) (bool, string) {
		steps = append(steps, "sshd -t")
		return prevTest(ctx)
	}
	if res, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{}); err != nil || !res.Written {
		t.Fatalf("held apply: %+v %v", res, err)
	}
	if got := strings.Join(steps, "; "); got != "hold, file there: false; release, file there: true; sshd -t" {
		t.Fatalf("steps = %s", got)
	}
}

// A panic between the hold and the write's end (the job runner recovers it)
// must not leave the journal locked: the watchdog would wait on it forever.
type panicOnWrite struct{ discardLines }

func (panicOnWrite) Status(format string, args ...any) {
	if strings.HasPrefix(format, "Writing") {
		panic("the disk went away")
	}
}

func TestAHeldWriteLetsGoOnAPanic(t *testing.T) {
	root := writeHost(t, map[string]string{"/etc/ssh/sshd_config": ubuntuMain})
	stubSSHD(t, root, "")
	svc := New()
	plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	released := 0
	plan.HoldWrite(func() (func(), error) { return func() { released++ }, nil })
	func() {
		defer func() { _ = recover() }()
		_, _ = svc.ApplySSHPlan(t.Context(), plan, panicOnWrite{})
	}()
	if released != 1 {
		t.Fatalf("released %d times after a panic in the write", released)
	}
	// And once, not twice, on the ordinary path.
	released = 0
	if _, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{}); err != nil || released != 1 {
		t.Fatalf("released %d times, err %v", released, err)
	}
}

// The socket moves through the guard, and a guard that refuses (the
// watchdog put everything back first) leaves the socket and the files alone:
// no systemctl, no second put-back of files that are already the old ones.
func TestTheSocketMovesOnlyThroughItsGuard(t *testing.T) {
	deploy, _ := edKey(t, "deploy")
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":              ubuntuMain,
		"/etc/passwd":                       "deploy:x:1000:1000::/home/deploy:/bin/bash\n",
		"/home/deploy/.ssh/authorized_keys": deploy + "\n",
	})
	stubSSHD(t, root, "")
	socketDropIn := filepath.Join(root, "/etc/systemd/system/ssh.socket.d/10-just-dashboard.conf")
	readSSHSocket = func(context.Context) SSHSocket {
		return SSHSocket{Unit: "ssh.socket", Ports: []string{"22"}, Listen: []string{"0.0.0.0:22"}, DropIn: socketDropIn}
	}
	old := socketSystemctl
	t.Cleanup(func() { socketSystemctl = old })
	var calls []string
	socketSystemctl = func(ctx context.Context, args ...string) ([]byte, error) {
		calls = append(calls, strings.Join(args, " "))
		return nil, nil
	}
	svc := New()
	plan, err := svc.PlanSSHSettings(t.Context(), map[string]string{"port": "2222"})
	if err != nil {
		t.Fatal(err)
	}
	restored := errors.New("the watchdog put it back first")
	plan.GuardSocketMove(func(step func() error) error { return restored })
	res, err := svc.ApplySSHPlan(t.Context(), plan, discardLines{})
	if !errors.Is(err, restored) || !res.Written || res.SocketMoved {
		t.Fatalf("refused guard: %+v %v", res, err)
	}
	if len(calls) > 0 {
		t.Fatalf("a refused guard still ran systemctl: %v", calls)
	}
	if _, err := os.Stat(socketDropIn); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("a refused guard wrote the socket drop-in: %v", err)
	}

	guarded := 0
	plan, err = svc.PlanSSHSettings(t.Context(), map[string]string{"port": "2222"})
	if err != nil {
		t.Fatal(err)
	}
	plan.GuardSocketMove(func(step func() error) error { guarded++; return step() })
	res, err = svc.ApplySSHPlan(t.Context(), plan, discardLines{})
	if err != nil || !res.SocketMoved || guarded != 1 {
		t.Fatalf("guarded move: %+v %v guarded=%d", res, err, guarded)
	}
	if got := strings.Join(calls, "; "); got != "daemon-reload; restart ssh.socket" {
		t.Fatalf("systemctl calls = %s", got)
	}
}

// sshd keeps only the first SetEnv line, and the first Subsystem line for
// each name: a losing one of either in the old drop-in moves as a comment, a
// Subsystem with a name of its own moves as it is, and the net reads them the
// way sshd does.
func TestTheFoldReadsSetEnvAndSubsystemAsSSHDDoes(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":                          ubuntuMain,
		"/etc/ssh/sshd_config.d/50-site.conf":           "SetEnv SITE=a\nSubsystem sftp /usr/lib/openssh/sftp-server\n",
		"/etc/ssh/sshd_config.d/99-just-dashboard.conf": "SetEnv OLD=b\nSubsystem sftp internal-sftp\nSubsystem backup /usr/local/bin/backup-shell\n",
	})
	stubSSHD(t, root, "")
	plan, err := New().PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"# SetEnv OLD=b  # not in force",
		"# Subsystem sftp internal-sftp  # not in force",
		"\nSubsystem backup /usr/local/bin/backup-shell\n",
	} {
		if !strings.Contains("\n"+plan.Content, want) {
			t.Errorf("content lacks %q:\n%s", want, plan.Content)
		}
	}

	tree := func(values map[string][]string) *sshTree {
		t := &sshTree{Values: map[string][]sshValue{}}
		for k, vs := range values {
			for _, v := range vs {
				t.Values[k] = append(t.Values[k], sshValue{Value: v})
			}
		}
		return t
	}
	clean := map[string]string{"x11forwarding": "no"}
	for name, c := range map[string]struct {
		before, after map[string][]string
		moved         bool
	}{
		"a later SetEnv moved first": {map[string][]string{"setenv": {"A=1", "B=2"}}, map[string][]string{"setenv": {"B=2", "A=1"}}, true},
		"one sftp moved ahead of another": {
			map[string][]string{"subsystem": {"sftp /usr/lib/openssh/sftp-server", "sftp internal-sftp"}},
			map[string][]string{"subsystem": {"sftp internal-sftp", "sftp /usr/lib/openssh/sftp-server"}}, true},
		"two names in another order": {
			map[string][]string{"subsystem": {"sftp internal-sftp", "backup /bin/b"}},
			map[string][]string{"subsystem": {"backup /bin/b", "sftp internal-sftp"}}, false},
		"AcceptEnv in another order": {map[string][]string{"acceptenv": {"LANG", "LC_*"}}, map[string][]string{"acceptenv": {"LC_*", "LANG"}}, false},
	} {
		err := sideEffects(tree(c.before), tree(c.after), clean)
		if moved := errors.Is(err, ErrSSHSideEffect); moved != c.moved {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

// Of two Match blocks that both match a connection the earlier decides. The
// fold moves an old drop-in's Match block to the front; ahead of another
// block, that changes what a connection gets, and the save is refused. With
// no block between, the move changes nothing and goes ahead.
func TestAFoldThatReordersMatchBlocksIsRefused(t *testing.T) {
	byAddress := "PermitRootLogin no\nMatch Address 198.51.100.0/24\n  PasswordAuthentication yes\n"
	byUser := "PermitRootLogin no\nMatch User deploy\n  PasswordAuthentication yes\n"
	partner := peerBlock(PeerAccess{User: "jdpeer-office", Chroot: "/srv/jd/office", Start: "/in", KeysFile: "/etc/jd/office.keys"})
	for name, c := range map[string]struct {
		legacy, file, site string
		refused            bool
	}{
		"a block between":  {byAddress, "50-site.conf", "Match User backup\n  PasswordAuthentication no\n", true},
		"no block between": {byAddress, "50-site.conf", "X11Forwarding yes\n", false},
		// Blocks that set different keywords decide nothing for each other.
		"a block between that sets other keywords": {byAddress, "50-site.conf", "Match User backup\n  X11Forwarding no\n", false},
		// The partners' drop-in sorts before the old one (`-` before `.`),
		// so the fold moves an old block ahead of a partner's block. One for
		// another account outright cannot meet it; one by address can, and
		// would hand the partner account passwords.
		"a partner's block and one for another account":  {byUser, peersDropIn, partner, false},
		"a partner's block and one by address":           {byAddress, peersDropIn, partner, true},
		"a partner's block and one for the same account": {strings.Replace(byUser, "deploy", "jdpeer-office", 1), peersDropIn, partner, true},
		// The page clips criteria at 200 characters; the account past the
		// clip is still one the block names.
		"a long User list that names the same account": {strings.Replace(byUser, "deploy", longUsers+",backup", 1), "50-site.conf", "Match User backup\n  PasswordAuthentication no\n", true},
		// sshd takes the quotes off: "backup" is backup.
		"a quoted name for the same account": {strings.Replace(byUser, "deploy", `"backup"`, 1), "50-site.conf", "Match User backup\n  PasswordAuthentication no\n", true},
		// Same criteria and keyword, other value: the earlier decides.
		"the same criteria with another value": {byAddress, "50-site.conf", "Match Address 198.51.100.0/24\n  PasswordAuthentication no\n", true},
		// Address ranges that cannot hold one client move freely; nested ones
		// cannot.
		"another network":        {byAddress, "50-site.conf", "Match Address 203.0.113.0/24\n  PasswordAuthentication no\n", false},
		"a network inside it":    {byAddress, "50-site.conf", "Match Address 198.51.100.128/25\n  PasswordAuthentication no\n", true},
		"another local port":     {"Match LocalPort 2222\n  PasswordAuthentication yes\n", "50-site.conf", "Match LocalPort 22\n  PasswordAuthentication no\n", false},
		"groups always can meet": {"Match Group admins\n  PasswordAuthentication yes\n", "50-site.conf", "Match Group staff\n  PasswordAuthentication no\n", true},
	} {
		t.Run(name, func(t *testing.T) {
			stubSSHD(t, writeHost(t, map[string]string{
				"/etc/ssh/sshd_config":                          ubuntuMain,
				"/etc/ssh/sshd_config.d/" + c.file:              c.site,
				"/etc/ssh/sshd_config.d/99-just-dashboard.conf": c.legacy,
			}), "")
			_, err := New().PlanSSHSettings(t.Context(), map[string]string{"maxauthtries": "3"})
			if refused := errors.Is(err, ErrSSHSideEffect); refused != c.refused || (refused && !strings.Contains(err.Error(), "order of the Match blocks")) {
				t.Fatalf("err = %v", err)
			}
		})
	}
}

// longUsers is a User list longer than the page's 200-character clip.
var longUsers = func() string {
	names := make([]string, 40)
	for i := range names {
		names[i] = "account" + strconv.Itoa(i)
	}
	return strings.Join(names, ",")
}()

// Only a block's one User criterion of plain names says it cannot meet
// another; the criteria are read as keyword and value pairs, so a value that
// spells "user" is not taken for the keyword.
func TestMatchUsersReadsOnlyPlainNames(t *testing.T) {
	for criteria, want := range map[string]string{
		"User deploy":                        "deploy",
		"User deploy,backup Address 1.2.3.4": "deploy,backup",
		"Address 192.0.2.0/24 User deploy":   "deploy",
		"all":                                "",
		"User dep*":                          "",
		"User !deploy":                       "",
		"User a User b":                      "",
		"Group user Address 192.0.2.1":       "",
		"Group user":                         "",
		"User=deploy":                        "",
		"User":                               "",
		"Address":                            "",
		"Invalid-User":                       "",
		`User "deploy"`:                      "",
		`User de\ploy`:                       "",
	} {
		users, ok := matchUsers(criteria)
		if got := strings.Join(users, ","); (want == "") == ok || got != want {
			t.Errorf("%q: %v %v, want %q", criteria, users, ok, want)
		}
	}
}

// Each criterion both blocks carry is read as sshd tests it (servconf.c's
// match_cfg_line, addr_match_list, match_hostname); a block that cannot hold
// for one connection in both is disjoint, and every form not read says they
// can meet.
func TestMatchBlocksThatCannotMeetOneConnection(t *testing.T) {
	ids := map[string]int{}
	read := func(criteria string) matchReading {
		return readMatch(SSHMatch{criteria: criteria, Keys: []string{"passwordauthentication"}}, ids)
	}
	eight := "198.51.100.1,198.51.100.2,198.51.100.3,198.51.100.4,198.51.100.5,198.51.100.6,198.51.100.7,198.51.100.8"
	for _, tc := range []struct {
		a, b     string
		disjoint bool
	}{
		{"Address 198.51.100.0/24", "Address 203.0.113.0/24", true},
		{"Address 198.51.100.0/24", "Address 198.51.100.128/25", false},
		{"Address 198.51.100.0/24", "Address 198.51.100.7", false},
		{"Address 198.51.100.0/24,!198.51.100.128/25", "Address 198.51.100.128/25", true},
		{"Address 198.51.100.0/24", "Address 198.51.100.0/23,!198.51.100.0/24", true},
		// Two negations that only together cover the overlap count as shared.
		{"Address 198.51.100.0/24,!198.51.100.0/25,!198.51.100.128/25", "Address 198.51.100.0/24", false},
		{"Address 2001:db8::/32", "Address 198.51.100.0/24", true},
		{"Address 2001:db8::/48", "Address 2001:db8::/32", false},
		{"Address ::ffff:198.51.100.0/120", "Address 203.0.113.0/24", false},
		{"Address 198.51.100.*", "Address 203.0.113.0/24", false},
		{"Address 198.51.100.1/24", "Address 203.0.113.0/24", false},
		{"Address " + eight + ",198.51.100.9", "Address 203.0.113.0/24", false},
		{"Address " + eight, "Address 203.0.113.0/24", true},
		{"Address !198.51.100.0/24", "Address 198.51.100.0/24", false},
		// A negation not read as a range is left out, which only widens.
		{"Address 198.51.100.0/24,!198.51.100.*", "Address 203.0.113.0/24", true},
		{"LocalAddress 192.0.2.1", "LocalAddress 192.0.2.2", true},
		{"LocalAddress 192.0.2.1", "Address 192.0.2.2", false},
		{"LocalPort 22", "LocalPort 2222", true},
		{"LocalPort 22", "LocalPort 22", false},
		{"LocalPort 22,2222", "LocalPort 443", false},
		{"LocalPort 022", "LocalPort 443", false},
		{"Host a.example.com", "Host b.example.com", true},
		{"Host A.example.com", "Host a.example.com", false},
		{"Host *.example.com", "Host a.example.com", false},
		{"Group admins", "Group staff", false},
		{"User alice Address 198.51.100.0/24", "User bob Address 198.51.100.0/24", true},
		{"User alice Address 198.51.100.0/24", "User alice Address 203.0.113.0/24", true},
		{"User alice Address 198.51.100.0/24", "User alice Address 198.51.100.0/24", false},
		{"Address 198.51.100.0/24", "User alice", false},
		{"Address 198.51.100.0/24 Address 203.0.113.0/24", "Address 192.0.2.0/24", false},
		{"Address 198.51.100.0/24 Exec /bin/true", "Address 203.0.113.0/24", false},
	} {
		if got := matchesDisjoint(read(tc.a), read(tc.b)); got != tc.disjoint {
			t.Errorf("%q and %q: disjoint=%v, want %v", tc.a, tc.b, got, tc.disjoint)
		}
		if got := matchesDisjoint(read(tc.b), read(tc.a)); got != tc.disjoint {
			t.Errorf("%q and %q (other way): disjoint=%v, want %v", tc.b, tc.a, got, tc.disjoint)
		}
	}
}

// The worst address lists: eight entries each, every pair of positive
// entries overlapping, each overlap covered only by the last negation, so
// nothing short-circuits.
func TestTheWorstAddressPairingIsQuick(t *testing.T) {
	keys := []string{"passwordauthentication"}
	blocks := func(reverse bool) *sshTree {
		tr := &sshTree{}
		for i := range matchPairLimit {
			n := i
			if reverse {
				n = matchPairLimit - 1 - i
			}
			criteria := "Address 10.0.0.0/8,10.0.0.0/8,10.0.0.0/8,10.0.0.0/8,!192.0.2." + strconv.Itoa(n%250) +
				",!198.51.100." + strconv.Itoa(n%250) + ",!203.0.113." + strconv.Itoa(n%250) + ",!10.0.0.0/8"
			tr.Matches = append(tr.Matches, SSHMatch{Criteria: criteria, criteria: criteria, Keys: keys})
		}
		return tr
	}
	start := time.Now()
	if matchesReordered(blocks(false), blocks(true)) {
		t.Fatal("blocks whose addresses cannot meet were taken to meet")
	}
	if d := time.Since(start); d > 500*time.Millisecond {
		t.Fatalf("took %v", d)
	}
}

// Many blocks in another order are compared without pairing each with each.
func TestManyReorderedMatchBlocksAreComparedQuickly(t *testing.T) {
	blocks := func(reverse bool) *sshTree {
		tr := &sshTree{}
		for i := range 20000 {
			n := i
			if reverse {
				n = 19999 - i
			}
			tr.Matches = append(tr.Matches, SSHMatch{Criteria: "User u" + strconv.Itoa(n), Keys: []string{"x11forwarding"}})
		}
		return tr
	}
	before, after := blocks(false), blocks(true)
	start := time.Now()
	if !matchesReordered(before, after) {
		t.Fatal("past the pair limit, any change of order counts")
	}
	if d := time.Since(start); d > 500*time.Millisecond {
		t.Fatalf("took %v", d)
	}
}

// The worst the pairing meets: every block at the pair limit swapped with
// every other, each setting every keyword it may keep and naming a long list
// of its own accounts, so no pair interacts and each is looked at.
func TestTheWorstPairingOfMatchBlocksIsQuick(t *testing.T) {
	keys := make([]string, 64)
	for i := range keys {
		keys[i] = "keyword" + strconv.Itoa(i)
	}
	blocks := func(reverse bool) *sshTree {
		tr := &sshTree{}
		for i := range matchPairLimit {
			n := i
			if reverse {
				n = matchPairLimit - 1 - i
			}
			users := make([]string, matchUserLimit)
			for u := range users {
				users[u] = "b" + strconv.Itoa(n) + "u" + strconv.Itoa(u)
			}
			criteria := "User " + strings.Join(users, ",")
			tr.Matches = append(tr.Matches, SSHMatch{Criteria: clipText(criteria, 200), criteria: criteria, Keys: keys})
		}
		return tr
	}
	before, after := blocks(false), blocks(true)
	start := time.Now()
	if matchesReordered(before, after) {
		t.Fatal("blocks for other accounts were taken to meet")
	}
	if d := time.Since(start); d > 500*time.Millisecond {
		t.Fatalf("took %v", d)
	}
	// A longer list is not read name by name: it matches anybody.
	if r := readMatch(SSHMatch{criteria: "User " + longUsers + ",more" + strings.Repeat(",x", matchUserLimit)}, map[string]int{}); r.usersKnown {
		t.Fatal("a list past the limit was read as names")
	}
}

// An Include inside a Match block is read under it: the keywords its files
// set are the block's, so the review can name the block.
func TestAMatchBlockCountsTheKeywordsOfWhatItIncludes(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":           ubuntuMain + "Match Address 198.51.100.0/24\n  Include /etc/ssh/lan.conf\n  X11Forwarding yes\n",
		"/etc/ssh/lan.conf":              "PasswordAuthentication yes\nInclude /etc/ssh/deeper.conf\n",
		"/etc/ssh/deeper.conf":           "MaxSessions 2\n",
		"/etc/ssh/sshd_config.d/x.other": "",
	})
	tree, err := sshHost{root: root}.readTree("/etc/ssh/sshd_config", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(tree.Matches) != 1 || strings.Join(tree.Matches[0].Keys, ",") != "passwordauthentication,x11forwarding" {
		t.Fatalf("matches = %+v", tree.Matches)
	}
	if _, ok := tree.first("passwordauthentication"); ok {
		t.Fatal("a line under a Match was read as the global value")
	}
}

// The dashboard reads key files as root, where sshd reads them as the
// account. A key file linked to a device must never be opened: opening
// /dev/watchdog arms the hardware watchdog. A FIFO stands in for the device
// here, watched with inotify, which reports every real open of it; a link to
// a regular file is still followed and read, as sshd follows it.
func TestAKeyFileLinkedToADeviceIsNeverOpened(t *testing.T) {
	dir := t.TempDir()
	fifo := filepath.Join(dir, "device")
	if err := syscall.Mkfifo(fifo, 0o644); err != nil {
		t.Skipf("no FIFOs here: %v", err)
	}
	in, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
	if err != nil {
		t.Skipf("no inotify here: %v", err)
	}
	defer unix.Close(in)
	if _, err := unix.InotifyAddWatch(in, fifo, unix.IN_OPEN); err != nil {
		t.Fatal(err)
	}
	opened := func() bool {
		buf := make([]byte, 4096)
		n, _ := unix.Read(in, buf)
		return n > 0
	}
	link := filepath.Join(dir, "authorized_keys")
	if err := os.Symlink(fifo, link); err != nil {
		t.Fatal(err)
	}
	keys, err := readAuthorizedKeys(link, "/home/mallory/.ssh/authorized_keys")
	if err != nil || len(keys) != 0 {
		t.Fatalf("keys=%v err=%v", keys, err)
	}
	if opened() {
		t.Fatal("the device behind the link was opened")
	}
	// The watch does see a real open, so its silence above means something.
	if f, err := os.OpenFile(fifo, os.O_RDONLY|syscall.O_NONBLOCK, 0); err == nil {
		f.Close()
	}
	if !opened() {
		t.Skip("inotify reports no open of a FIFO here")
	}

	line, _ := edKey(t, "deploy")
	real := filepath.Join(dir, "real_keys")
	if err := os.WriteFile(real, []byte(line+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, filepath.Join(dir, "linked")); err != nil {
		t.Fatal(err)
	}
	if keys, err := readAuthorizedKeys(filepath.Join(dir, "linked"), "/x"); err != nil || len(keys) != 1 {
		t.Fatalf("a link to a regular key file: keys=%v err=%v", keys, err)
	}
	if keys, err := readAuthorizedKeys(filepath.Join(dir, "missing"), "/x"); err != nil || keys != nil {
		t.Fatalf("a missing key file: keys=%v err=%v", keys, err)
	}
}
