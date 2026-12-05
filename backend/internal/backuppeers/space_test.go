package backuppeers

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const gib = uint64(1) << 30

// A folder of more entries than the walk's bound is counted up to the bound
// and said to be at least that, and a small one whole.
func TestTheWalkStopsAtItsBoundAndSaysTheFigureIsALowerBound(t *testing.T) {
	saved := walkMaxEntries
	walkMaxEntries = 50
	t.Cleanup(func() { walkMaxEntries = saved })
	e := newKeeperEnv(t)
	for _, s := range []string{senderA, senderB} {
		if _, err := e.k.Accept(t.Context(), own, s, newKey(t)); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 120; i++ {
		dir := filepath.Join(e.k.folder(senderA), fmt.Sprintf("d%d", i%7))
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("f%d", i)), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(e.k.folder(senderB), "a"), []byte("abc"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := e.k.Refresh(t.Context()); err != nil {
		t.Fatal(err)
	}
	list, err := e.k.List(t.Context())
	if err != nil || len(list) != 2 {
		t.Fatalf("list = %+v %v", list, err)
	}
	if a := list[0]; !a.Known || !a.Partial || a.Files == 0 || a.Files >= 120 || a.Bytes != a.Files {
		t.Fatalf("the big folder = %+v", a)
	}
	if b := list[1]; !b.Known || b.Partial || b.Files != 1 || b.Bytes != 3 {
		t.Fatalf("the small folder = %+v", b)
	}
}

// Under the disk floor every partner's key file holds no key and what the
// accounts have open is ended; a new sender is refused; writes resume only
// with the floor and its margin free, and the key comes back.
func TestPartnersWritesPauseUnderTheDiskFloorAndResumeAboveItsMargin(t *testing.T) {
	e := newKeeperEnv(t)
	space := Space{Total: 100 * gib, Avail: 50 * gib}
	e.k.Statfs = func(string) (Space, error) { return space, nil }
	if err := e.k.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{senderA, senderB} {
		if _, err := e.k.Accept(t.Context(), own, s, newKey(t)); err != nil {
			t.Fatal(err)
		}
	}
	keyOf := func(user string) string {
		b, err := os.ReadFile(e.k.keysFile(user))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	users := []string{"jdpeer-7a0d3c1e", "jdpeer-b0b0b0b0"}
	for _, u := range users {
		if !strings.HasPrefix(keyOf(u), `restrict,command="internal-sftp" ssh-ed25519 `) {
			t.Fatalf("%s before = %q", u, keyOf(u))
		}
	}
	// The floor of 100 GiB is 5 GiB: 2 GiB is not enough, 5% is.
	space.Avail = 5*gib - 1
	if err := e.k.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	for _, u := range users {
		if keyOf(u) != pausedKeyLine {
			t.Fatalf("%s paused = %q", u, keyOf(u))
		}
		if !strings.Contains(strings.Join(e.accounts.calls, ","), "end "+u) {
			t.Fatalf("%s's sessions were not ended: %v", u, e.accounts.calls)
		}
	}
	on, note := e.k.Paused()
	if !on || !strings.Contains(note, "under its floor of 5.0 GB") || !strings.Contains(note, "resume at 7.0 GB") {
		t.Fatalf("paused = %v %q", on, note)
	}
	if list, _ := e.k.List(t.Context()); list[0].Paused != note || list[1].Paused != note {
		t.Fatalf("the list does not say so: %+v", list)
	}
	if _, err := e.k.Accept(t.Context(), own, "c0c0c0c0-0000-4000-8000-000000000005", newKey(t)); err != ErrWritesPaused {
		t.Fatalf("a new sender while paused = %v", err)
	}
	// A pairing made again while paused keeps its file shut.
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); err != nil || keyOf(users[0]) != pausedKeyLine {
		t.Fatalf("again while paused = %v %q", err, keyOf(users[0]))
	}
	// Above the floor but under its margin: still paused.
	space.Avail = 6 * gib
	if err := e.k.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	if on, _ := e.k.Paused(); !on || keyOf(users[1]) != pausedKeyLine {
		t.Fatal("writes resumed inside the margin")
	}
	space.Avail = 7 * gib
	if err := e.k.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	if on, note := e.k.Paused(); on || note != "" {
		t.Fatalf("still paused: %q", note)
	}
	for _, u := range users {
		if !strings.HasPrefix(keyOf(u), `restrict,command="internal-sftp" ssh-ed25519 `) {
			t.Fatalf("%s resumed = %q", u, keyOf(u))
		}
	}
	// After a restart, between the floor and the margin, the files are held
	// shut until there is room: the dashboard cannot know they were open.
	space.Avail = 6 * gib
	restarted := &Keeper{Root: e.k.Root, KeysDir: e.k.KeysDir, Settings: e.k.Settings, SSHD: e.sshd, Accounts: e.accounts,
		Address: e.k.Address, Chown: e.k.Chown, Statfs: e.k.Statfs}
	if err := restarted.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	if on, _ := restarted.Paused(); !on || keyOf(users[0]) != pausedKeyLine {
		t.Fatal("a restart inside the margin opened the files")
	}
}

func TestTheDiskFloorIsTheLargerOfTwoGiBAndFivePercent(t *testing.T) {
	for _, tc := range []struct{ total, floor, resume uint64 }{
		{10 * gib, 2 * gib, 3 * gib},
		{100 * gib, 5 * gib, 7 * gib},
		{1000 * gib, 50 * gib, 70 * gib},
	} {
		if f, r := spaceFloor(tc.total), spaceResume(tc.total); f != tc.floor || r != tc.resume {
			t.Errorf("%d GiB: floor %d resume %d", tc.total/gib, f/gib, r/gib)
		}
	}
}

// A keeper that keeps nobody yet has no pause to hold, so a first sender on
// a disk already under the floor is refused by the accept itself, read on the
// nearest folder that exists, and nothing is made.
func TestANewSenderIsRefusedOnADiskAlreadyUnderTheFloor(t *testing.T) {
	e := newKeeperEnv(t)
	var asked []string
	e.k.Statfs = func(path string) (Space, error) {
		asked = append(asked, path)
		if _, err := os.Stat(path); err != nil {
			return Space{}, err
		}
		return Space{Total: 100 * gib, Avail: 5*gib - 1}, nil
	}
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); err != ErrWritesPaused {
		t.Fatalf("a first sender under the floor = %v", err)
	}
	if len(e.accounts.accounts) != 0 || len(asked) < 2 || asked[0] != e.k.Root || asked[1] != filepath.Dir(e.k.Root) {
		t.Fatalf("accounts %v, asked %v", e.accounts.accounts, asked)
	}
	if _, err := os.Stat(e.k.Root); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("the refused accept made the peers folder: %v", err)
	}
}

// A record whose key was never stored (an accept that stopped after writing
// its key file) is shut by a pause like the rest, and its sessions ended; a
// resume leaves it for the accept that stores its key.
func TestAPauseShutsAPartnerWhoseKeyWasNeverStored(t *testing.T) {
	e := newKeeperEnv(t)
	space := Space{Total: 100 * gib, Avail: 50 * gib}
	e.k.Statfs = func(string) (Space, error) { return space, nil }
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); err != nil {
		t.Fatal(err)
	}
	recs, err := e.k.load(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	recs[0].Key = ""
	if err := e.k.save(t.Context(), recs); err != nil {
		t.Fatal(err)
	}
	user := recs[0].User
	file := e.k.keysFile(user)
	if err := e.k.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	space.Avail = 1 * gib
	if err := e.k.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(file); string(b) != pausedKeyLine {
		t.Fatalf("the unstored key's file = %q", b)
	}
	if !strings.Contains(strings.Join(e.accounts.calls, ","), "end "+user) {
		t.Fatalf("its sessions were not ended: %v", e.accounts.calls)
	}
	space.Avail = 50 * gib
	if err := e.k.CheckSpace(t.Context()); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(file); string(b) != pausedKeyLine {
		t.Fatalf("a resume wrote %q for a key it never stored", b)
	}
}

// The floor's watch says when writes pause and resume, and says a check that
// keeps failing once rather than every 15 seconds, as it does the first check
// that works again.
func TestTheFloorsWatchSaysWhatItDoes(t *testing.T) {
	e := newKeeperEnv(t)
	var out bytes.Buffer
	e.k.Log = slog.New(slog.NewTextHandler(&out, nil))
	space := Space{Total: 100 * gib, Avail: 50 * gib}
	var statErr error
	e.k.Statfs = func(string) (Space, error) { return space, statErr }
	if _, err := e.k.Accept(t.Context(), own, senderA, newKey(t)); err != nil {
		t.Fatal(err)
	}
	last := e.k.checkSpaceAndSay(t.Context(), "")
	space.Avail = gib
	last = e.k.checkSpaceAndSay(t.Context(), last)
	statErr = errors.New("statfs: input/output error")
	for range 3 {
		last = e.k.checkSpaceAndSay(t.Context(), last)
	}
	statErr = nil
	space.Avail = 50 * gib
	e.k.checkSpaceAndSay(t.Context(), last)
	got := out.String()
	for msg, want := range map[string]int{
		"writes paused for the disk floor": 1,
		"could not be checked":             1,
		"input/output error":               1,
		"disk floor is checked again":      1,
		"backup partners' writes resumed":  1,
	} {
		if n := strings.Count(got, msg); n != want {
			t.Errorf("%q said %d times, want %d:\n%s", msg, n, want, got)
		}
	}
}
