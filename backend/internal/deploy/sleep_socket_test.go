package deploy

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
)

// Model a socket left by a release before group-scoped access.
func listenWake(path string, previous *wakeIdentity) (*wakeListener, error) {
	return listenWakeFor(path, previous, nil, 0o666)
}

func TestWakeSocketRestrictedModesSurviveRestart(t *testing.T) {
	group := os.Getegid()
	for _, mode := range []os.FileMode{0o600, 0o660} {
		path := filepath.Join(t.TempDir(), "run", "wake.sock")
		for range 2 {
			listener, err := listenWakeFor(path, nil, &group, mode)
			if err != nil {
				t.Fatal(err)
			}
			listener.Close()
			if info, err := os.Stat(path); err != nil || info.Mode().Perm() != mode {
				t.Fatalf("want %o, got %v %v", mode, info, err)
			}
		}
	}
}

func requireNoWakeFile(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("want %s absent, got %v", path, err)
	}
}

func requireWakeListener(t *testing.T, path string) {
	t.Helper()
	conn, err := net.DialTimeout("unix", path, time.Second)
	if err != nil {
		t.Fatalf("wake at %s: %v", path, err)
	}
	conn.Close()
}

func TestWakeSocketOnDemand(t *testing.T) {
	f := newSleepFixture(t, nil)
	ctx := t.Context()
	path, legacy := f.sleepProxy.sockets[0].Path, f.sleepProxy.legacy
	for range 2 {
		f.sleeper.Tick(ctx)
		requireNoWakeFile(t, filepath.Dir(path))
		requireNoWakeFile(t, filepath.Dir(filepath.Dir(legacy)))
	}
	// A previous version left its socket behind on shutdown
	// even on an installation whose live release has never slept.
	stale, err := listenWake(legacy, nil)
	if err != nil {
		t.Fatal(err)
	}
	stale.Close()
	upgraded := NewSleeper(f.executor, f.record, nil, nil)
	upgraded.Tick(ctx)
	upgraded.Close()
	requireNoWakeFile(t, filepath.Dir(legacy))
	if f.sleepProxy.lookups != 0 {
		t.Fatal("looked up the ingress without a sleeping release")
	}

	f.sleeper.plans[f.release.Release.ID] = &SleepPlan{Enabled: true}
	f.sleeper.Tick(ctx)
	requireWakeListener(t, path)
	requireNoWakeFile(t, filepath.Dir(legacy))
	f.sleeper.plans[f.release.Release.ID] = nil
	f.sleeper.Tick(ctx)
	requireNoWakeFile(t, path)
	f.sleeper.plans[f.release.Release.ID] = &SleepPlan{Enabled: true}
	f.sleeper.Listen(ctx)
	requireWakeListener(t, path)
	f.sleeper.Close()
	requireNoWakeFile(t, path)
}

func TestWakeSurvivesDisablingSleep(t *testing.T) {
	f := newSleepFixture(t, &SleepPlan{Enabled: true, IdleMinutes: 5})
	f.clock = f.clock.Add(time.Hour)
	f.sleeper.Tick(t.Context())
	if !f.sleepProxy.switchOn() {
		t.Fatal("the application did not sleep")
	}
	f.sleeper.Close()
	f.sleeper.plans[f.release.Release.ID] = nil
	f.sleeper.Tick(t.Context())
	path := f.sleepProxy.sockets[0].Path
	requireWakeListener(t, path)
	if response := f.wake(t); response.Code != http.StatusOK {
		t.Fatalf("first request = %d %q", response.Code, response.Body.String())
	}
	f.sleeper.Tick(t.Context())
	requireNoWakeFile(t, path)
}

func TestWakeLeavesOtherFilesAndListenersAlone(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "jd-wake")
	path := filepath.Join(dir, "wake.sock")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(dir, "other")
	if err := os.WriteFile(other, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, path); err != nil {
		t.Fatal(err)
	}
	refused := func() {
		t.Helper()
		before, err := os.Lstat(path)
		if err != nil {
			t.Fatal(err)
		}
		cleanWake(path, nil, true)
		if listener, err := listenWake(path, nil); err == nil {
			listener.Close()
			t.Fatal("bound over a foreign entry")
		}
		if after, err := os.Lstat(path); err != nil || !os.SameFile(before, after) {
			t.Fatalf("foreign entry changed: %v", err)
		}
	}
	refused()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("someone else's"), 0o666); err != nil {
		t.Fatal(err)
	}
	refused()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	live, err := listenWake(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer live.Close()
	refused()
	requireWakeListener(t, path)
	live.Close()
	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}
	refused()
	if err := os.Chmod(path, 0o666); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(root, "alias")
	if err := os.Symlink(dir, alias); err != nil {
		t.Fatal(err)
	}
	path = filepath.Join(alias, "wake.sock")
	refused()
	path = filepath.Join(dir, "wake.sock")
	cleanWake(path, nil, true)
	requireNoWakeFile(t, path)
	if data, err := os.ReadFile(other); err != nil || string(data) != "keep" {
		t.Fatalf("other file = %q, %v", data, err)
	}
}

func TestWakeRetiresOnlyItsOwnSocket(t *testing.T) {
	f := newSleepFixture(t, &SleepPlan{Enabled: true})
	path := f.sleepProxy.sockets[0].Path
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	other, err := listenWake(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	f.sleeper.Close()
	requireWakeListener(t, path)
}

func TestWakeReclaimsRecordedSocket(t *testing.T) {
	f := newSleepFixture(t, &SleepPlan{Enabled: true})
	old := f.sleepProxy.sockets[0].Path
	next := filepath.Join(filepath.Dir(filepath.Dir(old)), "new", "wake.sock")
	name := deploymentRouteName(f.envID)
	proxy := &movingWakeProxy{sleepingProxy: f.sleepProxy, paths: map[string]string{name: old}}
	f.executor.proxy = proxy
	proxy.sockets[0].Path = next
	// A crash leaves the inode on disk. Change directories and restart
	// twice while the destination is unavailable, then finish the move.
	crash := func() {
		t.Helper()
		for _, listener := range f.sleeper.sockets.open {
			if err := listener.Close(); err != nil {
				t.Fatal(err)
			}
		}
		f.sleeper = NewSleeper(f.executor, f.record, nil, nil)
		t.Cleanup(f.sleeper.Close)
	}
	if err := os.WriteFile(filepath.Dir(next), []byte("occupied"), 0o600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		crash()
		f.sleeper.Listen(t.Context())
		requireWakeListener(t, old)
	}
	if err := os.Remove(filepath.Dir(next)); err != nil {
		t.Fatal(err)
	}
	f.sleeper.Listen(t.Context())
	requireNoWakeFile(t, old)
	requireWakeListener(t, next)
	if len(proxy.calls) != 1 || proxy.paths[name] != next {
		t.Fatalf("migrated %v to %q", proxy.calls, proxy.paths[name])
	}
	crash()
	f.sleeper.plans[f.release.Release.ID] = nil
	f.sleeper.Listen(t.Context())
	requireNoWakeFile(t, next)
}

// Both the route file and the socket used by the first request have to
// survive a failed move, even if the backend restarts before its next pass.
func TestSleepingRouteMovesOnRestart(t *testing.T) {
	f := newSleepFixture(t, &SleepPlan{Enabled: true, IdleMinutes: 5})
	ctx := t.Context()
	f.clock = f.clock.Add(time.Hour)
	f.sleeper.Tick(ctx)
	f.sleeper.Close()

	name := deploymentRouteName(f.envID)
	legacy, next := f.sleepProxy.legacy, f.sleepProxy.sockets[0].Path
	proxy := &movingWakeProxy{sleepingProxy: f.sleepProxy, paths: map[string]string{name: legacy}}
	f.executor.proxy = proxy
	if err := os.Remove(filepath.Dir(next)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Dir(next), []byte("occupied"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.sleeper.Tick(ctx)
	requireWakeListener(t, legacy)
	if path, err := proxy.NginxRouteWake(name); err != nil || path != legacy {
		t.Fatalf("moved without the replacement listener: %s, %v", path, err)
	}
	f.sleeper.Close()
	if err := os.Remove(filepath.Dir(next)); err != nil {
		t.Fatal(err)
	}
	f.sleeper = NewSleeper(f.executor, f.record, nil, nil).WithClock(func() time.Time { return f.clock })
	t.Cleanup(f.sleeper.Close)
	f.sleeper.Tick(ctx)
	requireWakeListener(t, next)
	requireNoWakeFile(t, filepath.Dir(legacy))
	state, err := proxy.DeploymentSleeping(ctx, name)
	if err != nil || !state.On || !state.Ready {
		t.Fatalf("lost the sleep switch: %+v, %v", state, err)
	}
	if path, err := proxy.NginxRouteWake(name); err != nil || path != next {
		t.Fatalf("new socket = %s, %v", path, err)
	}
	if response := f.wake(t); response.Code != http.StatusOK {
		t.Fatalf("first request = %d %q", response.Code, response.Body.String())
	}
}

// An interruption after the write and before the reload leaves new bytes
// on disk but the old worker in service. The saved pending route must force
// a reload on restart, without applying its successful neighbour again.
func TestWakeRetriesPartialMigration(t *testing.T) {
	f := newSleepFixture(t, &SleepPlan{Enabled: true})
	f.sleeper.Close()
	first, second := deploymentRouteName(1), deploymentRouteName(2)
	proxy := &movingWakeProxy{sleepingProxy: f.sleepProxy, paths: map[string]string{}, fail: second}
	f.executor.proxy = proxy
	routes := []SleepEnvironment{{EnvironmentID: 1}, {EnvironmentID: 2}}
	proxy.paths[first], proxy.paths[second] = proxy.legacy, proxy.legacy
	f.sleeper.sockets.ensure(t.Context(), routes, true)
	if got := strings.Join(f.audits, ","); got != "deploy.environment.migrate-wake system ok,deploy.environment.migrate-wake system failed" {
		t.Fatalf("migration audit = %s", got)
	}
	requireWakeListener(t, proxy.legacy)
	requireWakeListener(t, proxy.sockets[0].Path)
	if f.sleeper.sockets.serving() {
		t.Fatal("an incomplete migration admitted new sleepers")
	}
	f.sleeper.Close()
	restarted := NewSleeper(f.executor, f.record, nil, nil)
	t.Cleanup(restarted.Close)
	proxy.fail = ""
	restarted.sockets.ensure(t.Context(), routes, true)
	requireWakeListener(t, proxy.sockets[0].Path)
	requireNoWakeFile(t, filepath.Dir(proxy.legacy))
	restarted.sockets.ensure(t.Context(), routes, true)
	if got := strings.Join(proxy.calls, ","); got != first+","+second+","+second || !restarted.sockets.serving() {
		t.Fatalf("reloads = %s", got)
	}
}

type movingWakeProxy struct {
	*sleepingProxy
	paths map[string]string
	calls []string
	fail  string
}

func (p *movingWakeProxy) NginxRouteWake(name string) (string, error) { return p.paths[name], nil }

func (p *movingWakeProxy) MigrateNginxWake(_ context.Context, name string) error {
	p.calls = append(p.calls, name)
	p.paths[name] = p.sockets[0].Path
	if name == p.fail {
		return errors.New("reload interrupted")
	}
	return nil
}

func TestWakeReclaimsLegacySocketWhenOverrideKeepsItsPath(t *testing.T) {
	f := newSleepFixture(t, nil)
	legacy := f.sleepProxy.legacy
	old, err := listenWake(legacy, nil)
	if err != nil {
		t.Fatal(err)
	}
	old.Close()
	f.sleepProxy.sockets[0].Path = legacy
	f.sleeper.plans[f.release.Release.ID] = &SleepPlan{Enabled: true}
	f.sleeper.Listen(t.Context())
	requireWakeListener(t, legacy)
	if !f.sleeper.sockets.serving() {
		t.Fatal("could not resume listening in the original directory")
	}
}

type uncertainWakeProxy struct{ *movingWakeProxy }

func (p uncertainWakeProxy) NginxRouteWake(string) (string, error) {
	return "", errors.New("ambiguous wake location")
}

func TestWakeKeepsTheLegacyListenerWhenTheFirstReadIsAmbiguous(t *testing.T) {
	f := newSleepFixture(t, nil)
	p := &movingWakeProxy{sleepingProxy: f.sleepProxy}
	f.executor.proxy = uncertainWakeProxy{p}
	f.sleeper.plans[f.release.Release.ID] = &SleepPlan{Enabled: true}
	for range 2 {
		f.sleeper.Listen(t.Context())
		requireWakeListener(t, p.legacy)
		if f.sleeper.sockets.serving() || len(p.calls) > 0 {
			t.Fatal("an ambiguous route must block new sleep and migration")
		}
	}
}

type permissionWakeProxy struct{ *movingWakeProxy }

func (p permissionWakeProxy) WakeSocketReached(ctx context.Context, socket proxysvc.WakeSocket) bool {
	if socket.Path == p.legacy {
		return true
	}
	return proxysvc.New(filepath.Dir(p.legacy), "").WakeSocketReached(ctx, socket)
}

func TestWakeLeavesTheOldSocketWhenWorkersCannotTraverseTheNewDirectory(t *testing.T) {
	f := newSleepFixture(t, nil)
	name := deploymentRouteName(f.envID)
	p := &movingWakeProxy{sleepingProxy: f.sleepProxy, paths: map[string]string{name: f.sleepProxy.legacy}}
	f.executor.proxy = permissionWakeProxy{p}
	next := p.sockets[0].Path
	if err := os.MkdirAll(filepath.Dir(next), 0o700); err != nil {
		t.Fatal(err)
	}
	f.sleeper.plans[f.release.Release.ID] = &SleepPlan{Enabled: true}
	f.sleeper.Listen(t.Context())
	requireWakeListener(t, p.legacy)
	requireNoWakeFile(t, next)
	if f.sleeper.sockets.serving() || len(p.calls) > 0 {
		t.Fatal("moved to a directory inaccessible to nginx")
	}
	if info, err := os.Stat(filepath.Dir(next)); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatal("changed the operator's directory")
	}
}

func TestWakeFollowsNginxGroupChanges(t *testing.T) {
	f := newSleepFixture(t, &SleepPlan{Enabled: true})
	socket := &f.sleepProxy.sockets[0]
	check := func(want os.FileMode) {
		t.Helper()
		f.sleeper.Listen(t.Context())
		requireWakeListener(t, socket.Path)
		if info, err := os.Stat(socket.Path); err != nil || info.Mode().Perm() != want {
			t.Errorf("want %o, got %v %v", want, info, err)
		}
	}
	group := os.Getegid()
	socket.WorkerGID = &group
	check(0o660)
	// A crash can leave a group-only socket when the next nginx
	// configuration no longer names a worker group.
	if err := f.sleeper.sockets.open[socket.Path].Close(); err != nil {
		t.Fatal(err)
	}
	f.sleeper = NewSleeper(f.executor, f.record, nil, nil)
	t.Cleanup(f.sleeper.Close)
	socket.WorkerGID = nil
	check(0o666)
}
