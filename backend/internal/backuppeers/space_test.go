package backuppeers

import (
	"fmt"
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
		if !strings.HasPrefix(keyOf(u), "restrict ssh-ed25519 ") {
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
		if !strings.HasPrefix(keyOf(u), "restrict ssh-ed25519 ") {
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
