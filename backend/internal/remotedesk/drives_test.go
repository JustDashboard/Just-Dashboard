package remotedesk

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/docker/docker/pkg/stdcopy"
)

// driveEngine is an engine that keeps drive folders, as the dashboard's
// guacd does, in a set rather than a volume.
type driveEngine struct {
	fakeEngine
	mu      sync.Mutex
	folders map[string]bool
	removed []string
}

func (d *driveEngine) DriveFolders(context.Context) ([]string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := []string{}
	for id := range d.folders {
		out = append(out, id)
	}
	return out, nil
}

func (d *driveEngine) RemoveDriveFolder(_ context.Context, id string) error {
	if _, err := drivePath(id); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.folders, id)
	d.removed = append(d.removed, id)
	return nil
}

func (d *driveEngine) has(id string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.folders[id]
}

func newDriveService(t *testing.T, folders ...string) (*Service, *driveEngine) {
	t.Helper()
	engine := &driveEngine{fakeEngine: fakeEngine{status: EngineStatus{State: EngineRunning, Address: "127.0.0.1:4822"}}, folders: map[string]bool{}}
	for _, id := range folders {
		engine.folders[id] = true
	}
	return newTestService(t, engine), engine
}

// The folder is made from the id alone: anything that is not a computer's
// id names no folder at all, so no path in or out of guacd's home is
// reached through it.
func TestADriveFolderIsNamedByAComputersIDAlone(t *testing.T) {
	id := strings.Repeat("ab", 16)
	if p, err := drivePath(id); err != nil || p != "/home/guacd/"+id {
		t.Fatalf("drivePath(%q) = %q, %v", id, p, err)
	}
	for _, bad := range []string{"", "..", "../etc", "/", strings.ToUpper(id), id + "/x", "../" + id[:29], id[:31] + "/",
		strings.Repeat("ab", 15) + "..", id + "0", " " + id[1:]} {
		if p, err := drivePath(bad); err == nil {
			t.Errorf("drivePath(%q) = %q, not refused", bad, p)
		}
	}
}

// The engine's list of folders is read back into ids only: guacd's home
// itself, a nested path, a folder named otherwise or a line of junk is no
// computer's, and the list is cut at its bound.
func TestTheEnginesFolderListIsReadBackIntoIDsOnly(t *testing.T) {
	a, b := strings.Repeat("0a", 16), strings.Repeat("1b", 16)
	out := "/home/guacd/" + a + "\n/home/guacd\n/home/guacd/.cache\n/home/guacd/" + a + "/inner\n" +
		"/tmp/" + b + "\n/home/guacd/./" + b + "\n /home/guacd/" + b + " \n\n"
	got := driveIDs([]byte(out))
	if len(got) != 2 || got[0] != a || got[1] != b {
		t.Fatalf("ids %q", got)
	}
	var many strings.Builder
	for range maxDriveFolders + 10 {
		many.WriteString("/home/guacd/" + a + "\n")
	}
	if n := len(driveIDs([]byte(many.String()))); n != maxDriveFolders {
		t.Fatalf("read %d ids past the bound", n)
	}
	// A long line, or a great many short ones, is one pass.
	junk := strings.Repeat("/home/guacd/"+strings.Repeat("z", 1<<20), 8) + strings.Repeat("\n", 1<<21)
	started := time.Now()
	if ids := driveIDs([]byte(junk)); len(ids) != 0 {
		t.Fatalf("junk read as %d ids", len(ids))
	}
	if took := time.Since(started); took > 500*time.Millisecond {
		t.Fatalf("10 MB of junk took %s", took)
	}
}

// A home with more folders than one listing holds is read up to the last
// whole line rather than refused: refused, the sweep took none of them, ever.
func TestAListingPastItsLimitIsReadUpToItsLastWholeLine(t *testing.T) {
	var frames bytes.Buffer
	out := stdcopy.NewStdWriter(&frames, stdcopy.Stdout)
	errOut := stdcopy.NewStdWriter(&frames, stdcopy.Stderr)
	for i := range 3000 {
		fmt.Fprintf(out, "/home/guacd/%032x\n", i)
		if i%500 == 0 {
			fmt.Fprintf(errOut, "find: %s\n", strings.Repeat("e", 2000))
		}
	}
	limit := int64(maxDriveFolders * 64)
	stdout, stderr, err := readExec(&frames, limit)
	if !errors.Is(err, errPrintedTooMuch) || int64(len(stdout)) != limit || len(stderr) > 4096 {
		t.Fatalf("err %v, %d bytes out, %d bytes of errors", err, len(stdout), len(stderr))
	}
	whole := wholeLines(stdout)
	if len(whole) == 0 || whole[len(whole)-1] != '\n' {
		t.Fatalf("cut line kept: %q", whole[max(len(whole)-40, 0):])
	}
	if ids := driveIDs(whole); len(ids) != maxDriveFolders || ids[0] != fmt.Sprintf("%032x", 0) {
		t.Fatalf("%d ids from a long listing, first %q", len(ids), ids[0])
	}
	// One within the limit is read whole.
	frames.Reset()
	fmt.Fprintf(out, "/home/guacd/%032x\n", 7)
	if stdout, _, err := readExec(&frames, limit); err != nil || len(driveIDs(stdout)) != 1 {
		t.Fatalf("short listing: %v %q", err, stdout)
	}
}

// A removed computer's drive folder goes with it while the engine runs; a
// stopped engine keeps it, and the sweep at its next start takes it.
func TestRemovingAComputerTakesItsDriveFolder(t *testing.T) {
	ctx := context.Background()
	svc, engine := newDriveService(t)
	pc, _ := svc.Add(ctx, ComputerInput{Name: "office-pc", OS: "windows", Host: "192.0.2.10"})
	engine.folders[pc.ID] = true
	if err := svc.Delete(ctx, pc.ID); err != nil {
		t.Fatal(err)
	}
	if engine.has(pc.ID) {
		t.Fatal("the removed computer's drive folder stayed")
	}

	mac, _ := svc.Add(ctx, ComputerInput{Name: "studio-mac", OS: OSMac, Host: "192.0.2.11"})
	kept, _ := svc.Add(ctx, ComputerInput{Name: "kept-pc", OS: "windows", Host: "192.0.2.12"})
	engine.folders[mac.ID], engine.folders[kept.ID] = true, true
	engine.status.State = EngineStopped
	if err := svc.Delete(ctx, mac.ID); err != nil {
		t.Fatal(err)
	}
	if !engine.has(mac.ID) {
		t.Fatal("a stopped engine was asked to remove a folder")
	}
	engine.status.State = EngineRunning
	if err := svc.UpgradeEngine(ctx, func(string) {}); err != nil {
		t.Fatal(err)
	}
	if engine.has(mac.ID) || !engine.has(kept.ID) {
		t.Fatalf("the sweep at start left %v", engine.folders)
	}
}

// The sweep takes only the folders of computers that are gone, never one
// whose computer is saved or has a session open or opening.
func TestTheDriveSweepTakesOnlyRemovedComputersFolders(t *testing.T) {
	ctx := context.Background()
	gone, busy := strings.Repeat("cd", 16), strings.Repeat("ef", 16)
	svc, engine := newDriveService(t, gone, busy)
	pc, _ := svc.Add(ctx, ComputerInput{Name: "office-pc", OS: "windows", Host: "192.0.2.10"})
	engine.folders[pc.ID] = true
	svc.opening[busy] = 1
	n, err := svc.SweepDrives(ctx)
	if err != nil || n != 1 {
		t.Fatalf("swept %d: %v", n, err)
	}
	if engine.has(gone) || !engine.has(pc.ID) || !engine.has(busy) {
		t.Fatalf("after the sweep %v", engine.folders)
	}
	// An engine that keeps no folders is not swept.
	plain := newTestService(t, &fakeEngine{status: EngineStatus{State: EngineRunning}})
	if n, err := plain.SweepDrives(ctx); n != 0 || err != nil {
		t.Fatalf("swept a plain engine: %d %v", n, err)
	}
}

// A session counts against a removal from before its first read of the
// computer, so a removal in the seconds a session takes to open is refused
// rather than leaving the session open to a computer that is gone; and a
// session is not opened to a computer being removed.
func TestASessionOpeningHoldsOffARemovalAndARemovalASession(t *testing.T) {
	ctx := context.Background()
	svc, _ := newDriveService(t)
	pc, _ := svc.Add(ctx, ComputerInput{Name: "office-pc", OS: "windows", Host: "192.0.2.10"})
	dialing, release := make(chan struct{}), make(chan struct{})
	svc.dial = func(context.Context, string, string) (net.Conn, error) {
		close(dialing)
		<-release
		return nil, errors.New("connection refused")
	}
	done := make(chan error, 1)
	go func() {
		_, err := svc.Connect(ctx, pc.ID, Display{}, "alex")
		done <- err
	}()
	<-dialing
	var busy *BusyError
	if err := svc.Delete(ctx, pc.ID); !errors.As(err, &busy) {
		t.Fatalf("removed while a session was opening: %v", err)
	}
	close(release)
	if err := <-done; err == nil {
		t.Fatal("the session opened through a refused dial")
	}
	if svc.busy(pc.ID) != 0 {
		t.Fatalf("a failed session still counts: %d", svc.busy(pc.ID))
	}

	svc.mu.Lock()
	svc.removing[pc.ID] = true
	svc.mu.Unlock()
	if _, err := svc.Connect(ctx, pc.ID, Display{}, "alex"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a session opened to a computer being removed: %v", err)
	}
	svc.mu.Lock()
	delete(svc.removing, pc.ID)
	svc.mu.Unlock()
	if err := svc.Delete(ctx, pc.ID); err != nil {
		t.Fatalf("not removed once nothing was open: %v", err)
	}
}

// TestLiveDriveFoldersAreListedAndRemovedInTheEngine installs the real
// engine, makes folders in guacd's home as a session would, and lists and
// removes them through the engine. It needs Docker, so it only runs when
// asked, best against a throwaway daemon:
//
//	JD_REMOTE_DESKTOP_LIVE=1 JD_DOCKER_HOST=tcp://… go test ./internal/remotedesk -run LiveDrive -v
func TestLiveDriveFoldersAreListedAndRemovedInTheEngine(t *testing.T) {
	if os.Getenv("JD_REMOTE_DESKTOP_LIVE") != "1" {
		t.Skip("set JD_REMOTE_DESKTOP_LIVE=1 to run against Docker")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	host := os.Getenv("JD_DOCKER_HOST")
	if host == "" {
		host = "unix:///var/run/docker.sock"
	}
	engine := NewDockerEngine(host)
	defer engine.Close()
	if err := engine.Install(ctx, func(line string) { t.Log(line) }); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := engine.Remove(context.Background()); err != nil {
			t.Errorf("remove the engine: %v", err)
		}
	}()
	d := engine.(*dockerEngine)
	a, b := strings.Repeat("0a", 16), strings.Repeat("1b", 16)
	// A session's folder with a file in it, another computer's, a folder
	// that is no computer's, and a link out of the home named as an id.
	if _, err := d.execInEngine(ctx, []string{"sh", "-c",
		"mkdir -p /home/guacd/" + a + "/sub /home/guacd/" + b + " /home/guacd/.keep /tmp/outside && " +
			"echo x > /home/guacd/" + a + "/sub/file && echo y > /tmp/outside/file && " +
			"ln -s /tmp/outside /home/guacd/" + strings.Repeat("2c", 16)}, 4096); err != nil {
		t.Fatal(err)
	}
	ids, err := d.DriveFolders(ctx)
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(ids)
	if !slices.Equal(ids, []string{a, b}) {
		t.Fatalf("folders %q", ids)
	}
	if err := d.RemoveDriveFolder(ctx, a); err != nil {
		t.Fatal(err)
	}
	if err := d.RemoveDriveFolder(ctx, strings.Repeat("2c", 16)); err != nil {
		t.Fatal(err)
	}
	if err := d.RemoveDriveFolder(ctx, "../tmp"); err == nil {
		t.Fatal("a path that is not an id was removed")
	}
	left, err := d.execInEngine(ctx, []string{"sh", "-c", "ls -1A /home/guacd; cat /tmp/outside/file"}, 4096)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Fields(string(left)); !slices.Equal(got, []string{".keep", b, "y"}) {
		t.Fatalf("after removing: %q", got)
	}
}
