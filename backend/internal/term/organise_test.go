package term

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// newTmuxManager gives a manager backed by the machine's real tmux, or skips.
//
// These tests drive tmux rather than a stand-in because the whole class of bug
// they exist to catch lives in the gap between this process and that one: what
// tmux has been told, what it has got round to storing, and what it reports
// half a second later. A fake tmux would answer instantly and pass every one
// of them while the product stayed broken.
func newTmuxManager(t *testing.T) *Manager {
	t.Helper()
	m := NewManager(true, "", "")
	if !m.useTmux {
		t.Skip("tmux is not installed on this machine")
	}
	if m.accountErr != nil {
		t.Skipf("no account to open a session as: %v", m.accountErr)
	}
	return m
}

func newSession(t *testing.T, m *Manager, opts CreateOptions) *Session {
	t.Helper()
	opts.Persist = true
	sess, err := m.Create(context.Background(), opts)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	t.Cleanup(func() { m.Kill(context.Background(), sess.ID) })
	return sess
}

// A session created inside a folder is in that folder in the very next
// listing, not in the one after it.
//
// This is the bug that made the feature unusable: `tmux new-session` has only
// been handed to a PTY when Create returns, and the `set-option` that files
// the session away lands up to half a second later. The page refreshes as soon
// as the POST answers, so the new session appeared under "Other" — and then
// jumped into its folder on a later poll, at the moment some *other* session
// was created, which read as the two swapping places.
func TestSessionAnswersWithItsFolderImmediately(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "migration", Folder: "deploy", Colour: "blue"})

	meta := sess.Meta()
	if meta.Folder != "deploy" {
		t.Errorf("folder = %q immediately after Create, want %q", meta.Folder, "deploy")
	}
	if meta.Title != "migration" {
		t.Errorf("title = %q, want %q", meta.Title, "migration")
	}
	if meta.Colour != "blue" {
		t.Errorf("colour = %q, want %q", meta.Colour, "blue")
	}
}

// And the same answer comes back through Meta, which is what the listing and
// every partial update read.
func TestMetaPrefersTheLiveSessionOverTmux(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "api", Folder: "deploy"})

	meta, err := m.Meta(context.Background(), sess.TmuxName)
	if err != nil {
		t.Fatalf("Meta: %v", err)
	}
	if meta.Folder != "deploy" || meta.Title != "api" {
		t.Fatalf("Meta = %+v, want folder=deploy title=api", meta)
	}
}

// SetMeta writes through to both stores, so a rename is visible without
// waiting for tmux and survives being read back out of it.
func TestSetMetaIsVisibleImmediatelyAndPersisted(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "before"})
	ctx := context.Background()

	// tmux has to have caught up before SetMeta, which addresses the session
	// by name and would otherwise find nothing to write on.
	waitForTmuxSession(t, m, sess.TmuxName)

	want := SessionMeta{Title: "after", Folder: "infra", Favourite: true, Colour: "amber"}
	if err := m.SetMeta(ctx, sess.TmuxName, want); err != nil {
		t.Fatalf("SetMeta: %v", err)
	}
	if got := sess.Meta(); got != want {
		t.Errorf("in-memory meta = %+v, want %+v", got, want)
	}
	for _, s := range m.TmuxSessions(ctx) {
		if s.Name != sess.TmuxName {
			continue
		}
		got := SessionMeta{Title: s.Title, Folder: s.Folder, Favourite: s.Favourite, Colour: s.Colour}
		if got != want {
			t.Errorf("tmux meta = %+v, want %+v", got, want)
		}
		return
	}
	t.Fatal("the session was not in the tmux listing")
}

// A write still waiting to be retried writes the value last asked for, not the
// one it was handed. Create's retry of the title, waiting while tmux started,
// used to land after a rename made a moment later: the listing showed the new
// name, and tmux, which is what the next restart reads, kept the old one.
func TestAWaitingRetryWritesTheLatestValue(t *testing.T) {
	m := newTmuxManager(t)
	// Long enough for the change below to land between the first try and the
	// next however slow the machine.
	m.retryPause = 2 * time.Second
	sess := newSession(t, m, CreateOptions{Title: "before"})
	waitForTmuxSession(t, m, sess.TmuxName)
	waitForOptionWrites(t, m, sess.TmuxName)

	// Under another name the session refuses the first try, which then waits
	// to try again, as Create's does while tmux starts. The name must not begin
	// with the old one: tmux takes a -t it cannot match exactly as a prefix,
	// and would find the session anyway.
	hidden := "hidden-" + sess.TmuxName
	runTmux(t, "rename-session", "-t", sess.TmuxName, hidden)
	t.Cleanup(func() { _ = exec.Command("tmux", "kill-session", "-t", hidden).Run() })
	gate := gateTmux(t, "stale", true)
	m.rememberOptions(sess.TmuxName, option{titleOption, "stale"})
	if status := gate.waitLogged(t); status == "0" {
		t.Fatal("the first try found the session it was meant to miss")
	}
	runTmux(t, "rename-session", "-t", hidden, sess.TmuxName)

	err := m.SetMeta(context.Background(), sess.TmuxName, SessionMeta{Title: "after"})
	if err != nil {
		t.Fatalf("SetMeta: %v", err)
	}
	waitForOptionWrites(t, m, sess.TmuxName)
	if got := tmuxTitle(t, m, sess.TmuxName); got != "after" {
		t.Fatalf("tmux title = %q once the retry ran, want the rename's %q", got, "after")
	}
}

// A write slow to reach tmux cannot land after a newer one, because each waits
// its turn behind the one before it. Create's first write, slow to start on a
// busy host, could otherwise put the old title back over a rename.
func TestASlowWriteCannotLandAfterANewerOne(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "before"})
	waitForTmuxSession(t, m, sess.TmuxName)
	waitForOptionWrites(t, m, sess.TmuxName)

	gate := gateTmux(t, "slow", false)
	m.rememberOptions(sess.TmuxName, option{titleOption, "slow"})
	gate.waitReached(t)
	done := make(chan error, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	go func() { done <- m.SetMeta(ctx, sess.TmuxName, SessionMeta{Title: "after"}) }()
	waitForRecorded(t, m, sess.TmuxName, titleOption, "after")
	gate.open(t)
	if err := <-done; err != nil {
		t.Fatalf("SetMeta: %v", err)
	}
	waitForOptionWrites(t, m, sess.TmuxName)
	if got := tmuxTitle(t, m, sess.TmuxName); got != "after" {
		t.Fatalf("tmux title = %q, want the newer write's %q", got, "after")
	}
}

// A change is recorded at once, however long a write in flight takes, and its
// own writes give up with its request rather than waiting out a stuck tmux;
// the retry that takes them over still lands it.
func TestAChangeIsNotHeldUpByAStuckWrite(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "before"})
	waitForTmuxSession(t, m, sess.TmuxName)
	waitForOptionWrites(t, m, sess.TmuxName)

	gate := gateTmux(t, "stuck", false)
	m.rememberOptions(sess.TmuxName, option{titleOption, "stuck"})
	gate.waitReached(t)
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- m.SetMeta(ctx, sess.TmuxName, SessionMeta{Title: "after"}) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("SetMeta: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("SetMeta waited on a write stuck in tmux long past its own deadline")
	}
	if got := sess.Meta().Title; got != "after" {
		t.Errorf("listing title = %q while tmux was stuck, want %q", got, "after")
	}
	gate.open(t)
	waitForOptionWrites(t, m, sess.TmuxName)
	if got := tmuxTitle(t, m, sess.TmuxName); got != "after" {
		t.Fatalf("tmux title = %q once the stuck write ended, want %q", got, "after")
	}
}

// A change whose writes fail hands them to a retry as recorded, without
// recording them again: recorded again once they had failed, they would land
// over a newer change made while they were failing.
func TestAFailedChangeIsNotRecordedAgainOverANewerOne(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "before"})
	waitForTmuxSession(t, m, sess.TmuxName)
	waitForOptionWrites(t, m, sess.TmuxName)

	// The older change's title write is held, then refused once; the newer
	// change, recorded while it is held, goes through.
	gate := gateTmux(t, "first", false)
	gate.refuseOnce(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	first := make(chan error, 1)
	go func() { first <- m.SetMeta(ctx, sess.TmuxName, SessionMeta{Title: "first"}) }()
	gate.waitReached(t)
	second := make(chan error, 1)
	go func() { second <- m.SetMeta(ctx, sess.TmuxName, SessionMeta{Title: "second"}) }()
	waitForRecorded(t, m, sess.TmuxName, titleOption, "second")
	gate.open(t)
	for _, done := range []chan error{first, second} {
		if err := <-done; err != nil {
			t.Fatalf("SetMeta: %v", err)
		}
	}
	if status := gate.waitLogged(t); status == "0" {
		t.Fatal("the older change's title write was meant to be refused")
	}

	waitForOptionWrites(t, m, sess.TmuxName)
	if got := tmuxTitle(t, m, sess.TmuxName); got != "second" {
		t.Fatalf("tmux title = %q once the retries ran, want the newer change's %q", got, "second")
	}
	if got := sess.Meta().Title; got != "second" {
		t.Fatalf("listing title = %q, want %q", got, "second")
	}
}

// On a session this process does not hold, a change whose writes give up
// behind an older change's is still landed whole, by the one try the retry
// makes in the background. Otherwise tmux would keep the older change's
// values up to and including the write the newer change arrived during, and
// take the newer change's only after it. The test runs for the title, the
// folder and the last, the colour, with every value differing between the
// two changes: arriving during the colour write, the newer change would
// otherwise be lost whole.
func TestAChangeThatGaveUpIsLandedWhole(t *testing.T) {
	for _, during := range []string{"one", "f1", "red"} {
		t.Run("during "+during, func(t *testing.T) {
			m := newTmuxManager(t)
			name := sessionPrefix + randomID()
			runTmux(t, "new-session", "-d", "-s", name)
			t.Cleanup(func() { _ = exec.Command("tmux", "kill-session", "-t", name).Run() })

			gate := gateTmux(t, during, false)
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			first := make(chan error, 1)
			older := SessionMeta{Title: "one", Folder: "f1", Colour: "red"}
			go func() { first <- m.SetMeta(ctx, name, older) }()
			gate.waitReached(t)
			// Given up once recorded, rather than on a clock, so that a slow
			// listing in the ownership check cannot end it before it records.
			newer, giveUp := context.WithCancel(ctx)
			second := make(chan error, 1)
			want := SessionMeta{Title: "two", Folder: "f2", Favourite: true, Colour: "blue"}
			go func() { second <- m.SetMeta(newer, name, want) }()
			waitForRecorded(t, m, name, folderOption, "f2")
			giveUp()
			if err := <-second; err == nil {
				t.Fatal("a change whose writes all gave up said it was stored")
			}
			gate.open(t)
			if err := <-first; err != nil {
				t.Fatalf("SetMeta: %v", err)
			}

			waitForOptionWrites(t, m, name)
			for _, s := range m.TmuxSessions(context.Background()) {
				if s.Name != name {
					continue
				}
				got := SessionMeta{
					Title:     s.Title,
					Folder:    s.Folder,
					Favourite: s.Favourite,
					Colour:    s.Colour,
				}
				if got != want {
					t.Fatalf("tmux holds %+v, want the newer change whole: %+v", got, want)
				}
				return
			}
			t.Fatalf("%s is not in the tmux listing", name)
		})
	}
}

// waitForOptionWrites waits until no write of the session's options holds its
// record, which is when every write asked for has landed or given up.
func waitForOptionWrites(t *testing.T, m *Manager, name string) {
	t.Helper()
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); {
		m.optionsMu.Lock()
		_, busy := m.options[name]
		m.optionsMu.Unlock()
		if !busy {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("the writes of %s's options never finished", name)
}

// waitForRecorded waits until value is the one last asked for on the option.
func waitForRecorded(t *testing.T, m *Manager, name, option, value string) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); {
		m.optionsMu.Lock()
		w := m.options[name]
		m.optionsMu.Unlock()
		if w != nil {
			w.mu.Lock()
			got := w.values[option]
			w.mu.Unlock()
			if got == value {
				return
			}
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("%s's %s was never recorded as %q", name, option, value)
}

func tmuxTitle(t *testing.T, m *Manager, name string) string {
	t.Helper()
	for _, s := range m.TmuxSessions(context.Background()) {
		if s.Name == name {
			return s.Title
		}
	}
	t.Fatalf("%s is not in the tmux listing", name)
	return ""
}

func runTmux(t *testing.T, args ...string) {
	t.Helper()
	if out, err := exec.Command("tmux", args...).CombinedOutput(); err != nil {
		t.Fatalf("tmux %v: %v: %s", args, err, out)
	}
}

// tmuxGate stands in front of the real tmux for the rest of a test. A command
// naming its value marks the gate reached, waits until the gate is open, runs,
// and then logs tmux's exit status, so a test can hold a write in flight and
// see how each one ended. A gate told to refuse once fails the first such
// command instead of running it.
type tmuxGate struct{ dir string }

func gateTmux(t *testing.T, value string, open bool) tmuxGate {
	t.Helper()
	real, err := exec.LookPath("tmux")
	if err != nil {
		t.Fatalf("tmux: %v", err)
	}
	g := tmuxGate{dir: t.TempDir()}
	for _, s := range []string{real, g.dir, value} {
		if strings.Contains(s, "'") {
			t.Fatalf("%q cannot be quoted for the gate's script", s)
		}
	}
	script := "#!/bin/sh\n" +
		"gated=\n" +
		"for a in \"$@\"; do [ \"$a\" = '" + value + "' ] && gated=1; done\n" +
		"if [ -n \"$gated\" ]; then\n" +
		"  : > '" + g.path("reached") + "'\n" +
		"  end=$(($(date +%s) + 60))\n" +
		"  while [ ! -e '" + g.path("open") + "' ] && [ -d '" + g.dir + "' ] &&\n" +
		"    [ \"$(date +%s)\" -lt \"$end\" ]; do\n" +
		"    sleep 0.01\n" +
		"  done\n" +
		"  [ -e '" + g.path("open") + "' ] || exit 1\n" +
		"  if [ -e '" + g.path("refuse") + "' ] && [ ! -e '" + g.path("refused") + "' ]; then\n" +
		"    : > '" + g.path("refused") + "'\n" +
		"    echo 1 >> '" + g.path("log") + "'\n" +
		"    exit 1\n" +
		"  fi\n" +
		"fi\n" +
		"'" + real + "' \"$@\"\n" +
		"code=$?\n" +
		"if [ -n \"$gated\" ]; then echo \"$code\" >> '" + g.path("log") + "'; fi\n" +
		"exit $code\n"
	if err := os.WriteFile(g.path("tmux"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	if open {
		g.open(t)
	}
	// A test that fails with the gate shut leaves its held writes waiting on
	// it: opening it lets them end. The script also gives up once the gate's
	// folder is gone, which t.TempDir removes straight after, since a check
	// every few hundredths of a second can miss the gate opening in between;
	// and after a minute by the clock in any case, past every test's own
	// deadline, for a test binary that dies before its cleanups run. A script
	// left waiting would outlive the binary.
	t.Cleanup(func() { _ = os.WriteFile(g.path("open"), nil, 0o644) })
	t.Setenv("PATH", g.dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return g
}

func (g tmuxGate) path(name string) string { return filepath.Join(g.dir, name) }

func (g tmuxGate) open(t *testing.T) {
	t.Helper()
	if err := os.WriteFile(g.path("open"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
}

func (g tmuxGate) refuseOnce(t *testing.T) {
	t.Helper()
	if err := os.WriteFile(g.path("refuse"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
}

func (g tmuxGate) waitReached(t *testing.T) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); {
		if _, err := os.Stat(g.path("reached")); err == nil {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("no tmux command reached the gate")
}

// waitLogged waits for the first gated command to end, and returns its status.
func (g tmuxGate) waitLogged(t *testing.T) string {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); {
		if raw, err := os.ReadFile(g.path("log")); err == nil && len(raw) > 0 {
			return strings.Fields(string(raw))[0]
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("no gated tmux command ended")
	return ""
}

// An unrecognised colour is dropped rather than stored: it is written into a
// tmux format and read back out of one, and the UI has nothing to draw it as.
func TestNormaliseColourRejectsWhatItCannotDraw(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"blue", "blue"},
		{"  BLUE ", "blue"},
		{"", ""},
		{"chartreuse", ""},
		{"blue|red", ""},
		{"#ff0000", ""},
	} {
		if got := normaliseColour(tc.in); got != tc.want {
			t.Errorf("normaliseColour(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// Dragging a window along the strip lands it at the position it was dropped
// at, and takes the windows it passed with it rather than swapping with one.
func TestMoveWindowReordersTheStrip(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "reorder"})
	ctx := context.Background()
	waitForTmuxSession(t, m, sess.TmuxName)

	if err := m.RenameWindow(ctx, sess.TmuxName, firstWindow(t, m, sess.TmuxName), "one"); err != nil {
		t.Fatalf("RenameWindow: %v", err)
	}
	for _, name := range []string{"two", "three"} {
		if err := m.NewWindow(ctx, sess.TmuxName, name, ""); err != nil {
			t.Fatalf("NewWindow(%s): %v", name, err)
		}
	}
	if got := windowNames(t, m, sess.TmuxName); !sameStrings(got, []string{"one", "two", "three"}) {
		t.Fatalf("setup produced %v", got)
	}

	// The last window dragged to the front.
	last := windowsOf(t, m, sess.TmuxName)[2]
	if err := m.MoveWindow(ctx, sess.TmuxName, last.Index, 0); err != nil {
		t.Fatalf("MoveWindow: %v", err)
	}
	if got := windowNames(t, m, sess.TmuxName); !sameStrings(got, []string{"three", "one", "two"}) {
		t.Errorf("after moving to the front: %v, want [three one two]", got)
	}

	// And back to the end, which exercises the other direction.
	first := windowsOf(t, m, sess.TmuxName)[0]
	if err := m.MoveWindow(ctx, sess.TmuxName, first.Index, 2); err != nil {
		t.Fatalf("MoveWindow: %v", err)
	}
	if got := windowNames(t, m, sess.TmuxName); !sameStrings(got, []string{"one", "two", "three"}) {
		t.Errorf("after moving to the end: %v, want [one two three]", got)
	}
}

// A window dragged onto another session arrives there, and leaves the one it
// came from.
func TestMoveWindowToAnotherSession(t *testing.T) {
	m := newTmuxManager(t)
	ctx := context.Background()
	src := newSession(t, m, CreateOptions{Title: "source"})
	dst := newSession(t, m, CreateOptions{Title: "dest"})
	waitForTmuxSession(t, m, src.TmuxName)
	waitForTmuxSession(t, m, dst.TmuxName)

	if err := m.NewWindow(ctx, src.TmuxName, "build", ""); err != nil {
		t.Fatalf("NewWindow: %v", err)
	}
	moving := windowsOf(t, m, src.TmuxName)[1]
	if err := m.MoveWindowToSession(ctx, src.TmuxName, moving.Index, dst.TmuxName); err != nil {
		t.Fatalf("MoveWindowToSession: %v", err)
	}
	if got := len(windowsOf(t, m, src.TmuxName)); got != 1 {
		t.Errorf("source kept %d windows, want 1", got)
	}
	if got := windowNames(t, m, dst.TmuxName); len(got) != 2 || got[1] != "build" {
		t.Errorf("destination windows = %v, want the moved one appended", got)
	}
}

// A window this dashboard does not own is not a destination, however the name
// is spelled. The listing already restricts itself to `vpsd-` sessions; this
// is the same rule where it is enforced rather than displayed.
func TestMoveWindowRefusesASessionItDoesNotOwn(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "source"})
	waitForTmuxSession(t, m, sess.TmuxName)
	err := m.MoveWindowToSession(context.Background(), sess.TmuxName, firstWindow(t, m, sess.TmuxName), "someone-elses-session")
	if err != ErrNotFound {
		t.Fatalf("MoveWindowToSession to a foreign session = %v, want ErrNotFound", err)
	}
}

// Splitting gives a second pane; closing the last one is refused, because tmux
// would take the window with it and "close this pane" must not close the tab.
func TestPanesSplitAndRefuseToCloseTheLast(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "panes"})
	ctx := context.Background()
	waitForTmuxSession(t, m, sess.TmuxName)
	window := firstWindow(t, m, sess.TmuxName)

	panes, err := m.Panes(ctx, sess.TmuxName, window)
	if err != nil {
		t.Fatalf("Panes: %v", err)
	}
	if len(panes) != 1 {
		t.Fatalf("a new window has %d panes, want 1", len(panes))
	}
	if err := m.KillPane(ctx, sess.TmuxName, window, panes[0].Index); err == nil {
		t.Fatal("KillPane closed the window's only pane")
	}

	if err := m.SplitPane(ctx, sess.TmuxName, window, true); err != nil {
		t.Fatalf("SplitPane: %v", err)
	}
	panes, _ = m.Panes(ctx, sess.TmuxName, window)
	if len(panes) != 2 {
		t.Fatalf("after a split there are %d panes, want 2", len(panes))
	}
	if err := m.KillPane(ctx, sess.TmuxName, window, panes[1].Index); err != nil {
		t.Fatalf("KillPane: %v", err)
	}
	if panes, _ = m.Panes(ctx, sess.TmuxName, window); len(panes) != 1 {
		t.Fatalf("after killing one there are %d panes, want 1", len(panes))
	}
}

// A layout outside tmux's named set never reaches tmux: the value is an
// argument to select-layout, where a custom layout string would be accepted
// and anything else is a typo the operator should hear about.
func TestSetLayoutRejectsAnUnknownShape(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "layout"})
	waitForTmuxSession(t, m, sess.TmuxName)
	window := firstWindow(t, m, sess.TmuxName)
	if err := m.SetLayout(context.Background(), sess.TmuxName, window, "diagonal"); err == nil {
		t.Fatal("SetLayout accepted a layout tmux does not have")
	}
	if err := m.SetLayout(context.Background(), sess.TmuxName, window, "tiled"); err != nil {
		t.Fatalf("SetLayout(tiled): %v", err)
	}
}

// send-keys is the one route that types into a shell without a keyboard, so
// the key names it accepts are a closed list rather than whatever arrives.
func TestSendKeysRejectsAKeyItDoesNotKnow(t *testing.T) {
	m := newTmuxManager(t)
	sess := newSession(t, m, CreateOptions{Title: "keys"})
	waitForTmuxSession(t, m, sess.TmuxName)
	window := firstWindow(t, m, sess.TmuxName)
	if err := m.SendKeys(context.Background(), sess.TmuxName, window, "", []string{"C-c; rm -rf /"}); err == nil {
		t.Fatal("SendKeys accepted a key name outside the list")
	}
	if err := m.SendKeys(context.Background(), sess.TmuxName, window, "", []string{"C-c"}); err != nil {
		t.Fatalf("SendKeys(C-c): %v", err)
	}
}

func waitForTmuxSession(t *testing.T, m *Manager, name string) {
	t.Helper()
	var pending *Session
	for _, sess := range m.List() {
		if sess.TmuxName == name {
			pending = sess
			break
		}
	}
	// Generous, because what is being waited on is another process starting:
	// tmux may have to boot a server, and a test that fails at two seconds is
	// reporting the machine's load rather than the product's behaviour.
	for attempt := 0; attempt < 200; attempt++ {
		for _, s := range m.TmuxSessions(context.Background()) {
			if s.Name == name {
				return
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	// What tmux does say, which is the difference between "slow" and "never
	// created" and is the whole question when this fails.
	names := []string{}
	for _, s := range m.TmuxSessions(context.Background()) {
		names = append(names, s.Name)
	}
	out, err := exec.Command("tmux", "list-sessions").CombinedOutput()
	var startup []byte
	if pending != nil {
		pending.mu.Lock()
		startup = append([]byte(nil), pending.scrollback.Bytes()...)
		pending.mu.Unlock()
		if len(startup) > 2048 {
			startup = startup[len(startup)-2048:]
		}
	}
	t.Fatalf("tmux never reported session %s; manager sees %v; tmux says %q (err %v); startup %q; TMUX_TMPDIR=%s",
		name, names, string(out), err, string(startup), os.Getenv("TMUX_TMPDIR"))
}

func windowsOf(t *testing.T, m *Manager, name string) []Window {
	t.Helper()
	windows, err := m.Windows(context.Background(), name)
	if err != nil {
		t.Fatalf("Windows: %v", err)
	}
	return windows
}

func firstWindow(t *testing.T, m *Manager, name string) int {
	t.Helper()
	windows := windowsOf(t, m, name)
	if len(windows) == 0 {
		t.Fatal("the session has no windows")
	}
	return windows[0].Index
}

func windowNames(t *testing.T, m *Manager, name string) []string {
	t.Helper()
	out := []string{}
	for _, w := range windowsOf(t, m, name) {
		out = append(out, w.Name)
	}
	return out
}

func sameStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
