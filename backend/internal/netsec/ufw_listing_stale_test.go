package netsec

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

const ufwChainsLoaded = "iptables-save ufw-user-forward ufw-user-input ufw-user-output\n"

// ufwServer is a server with a ufw of its own: its rules in a file, its chains
// loaded or not, and the tools that print both.
type ufwServer struct {
	t           *testing.T
	rules, down string
	runs, slow  string
	// port is what its one application profile opens.
	port string
}

func newUFWServer(t *testing.T, rules ...string) *ufwServer {
	t.Helper()
	root, bin := t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "etc/ufw"), 0o755); err != nil {
		t.Fatal(err)
	}
	u := &ufwServer{t: t, rules: filepath.Join(root, "etc/ufw/user.rules"),
		down: filepath.Join(bin, "down"), runs: filepath.Join(bin, "runs"), slow: filepath.Join(bin, "slow"),
		port: filepath.Join(bin, "port")}
	u.write(rules...)
	for name, script := range map[string]string{
		"ufw": `#!/bin/sh
case "$1 $2" in
"app list") printf 'Available applications:\n  Web\n' ;;
"app info") printf 'Profile: Web\nTitle: Web\nDescription: Web\n\nPorts:\n  %s\n' "$(cat '` + u.port + `')" ;;
"status "*)
	echo "$2" >> '` + u.runs + `'
	if [ -e '` + u.down + `' ]; then echo 'Status: inactive'; exit 0; fi
	printed=$(awk '{printf "[%2d] %-26s %s %-8s %s\n", NR, $1, $2, $3, $4}' '` + u.rules + `')
	while [ -e '` + u.slow + `' ]; do sleep 0.01; done
	printf 'Status: active\n\n     To                         Action      From\n     --                         ------      ----\n%s\n' "$printed" ;;
esac
`,
		"iptables-save": `#!/bin/sh
[ -e '` + u.down + `' ] || printf ':ufw-user-input - [0:0]\n:ufw-user-output - [0:0]\n:ufw-user-forward - [0:0]\n'
`,
		"ip6tables-save": "#!/bin/sh\n",
	} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	old := listings
	listings = &ufwListings{state: func(ctx context.Context, run commandRunner) string {
		files := ufwFilesState(root)
		chains, ok := ufwChains(ctx, run)
		if !ok {
			if ctx.Err() == nil {
				t.Error("the chains could not be read")
			}
			return ""
		}
		return files + chains
	}}
	hostexec.ForgetReads()
	t.Cleanup(func() { listings = old; hostexec.ForgetReads() })
	return u
}

// write is what a rule added or removed in a shell leaves: the file renamed
// into place.
func (u *ufwServer) write(rules ...string) {
	u.t.Helper()
	if err := os.WriteFile(u.rules+".new", []byte(strings.Join(rules, "\n")+"\n"), 0o600); err != nil {
		u.t.Fatal(err)
	}
	if err := os.Rename(u.rules+".new", u.rules); err != nil {
		u.t.Fatal(err)
	}
}

func (u *ufwServer) flag(path string, on bool) {
	u.t.Helper()
	if on {
		if err := os.WriteFile(path, nil, 0o600); err != nil {
			u.t.Fatal(err)
		}
	} else if err := os.Remove(path); err != nil {
		u.t.Fatal(err)
	}
}

func (u *ufwServer) ran() int {
	raw, _ := os.ReadFile(u.runs)
	return strings.Count(string(raw), "\n")
}

// page is the listing a page is given.
func (u *ufwServer) page() string {
	u.t.Helper()
	out, err := UFWStatus(hostexec.WithSharedReads(u.t.Context()), runOnHost, "numbered")
	if err != nil {
		u.t.Error(err)
	}
	return out
}

const (
	ufwSSH      = "22/tcp ALLOW IN Anywhere"
	ufwWeb      = "8080/tcp ALLOW IN Anywhere"
	ufwDatabase = "5432/tcp DENY IN Anywhere"
)

// Two pages a moment apart with a rule added in a shell between them: the
// second found the new state and was handed the first's run, which was then
// believed for five minutes.
func TestAUFWListingIsNeverOlderThanItsState(t *testing.T) {
	u := newUFWServer(t, ufwSSH)
	if strings.Contains(u.page(), "8080") {
		t.Fatal("the rule is there before it was added")
	}
	u.write(ufwSSH, ufwWeb)
	if got := u.page(); !strings.Contains(got, "8080") {
		t.Errorf("a page after the change was told:\n%s", got)
	}
	// The shared answers run out, and with them all that was only late.
	hostexec.ForgetReads()
	if got := u.page(); !strings.Contains(got, "8080") {
		t.Errorf("and every page for the next minutes is:\n%s", got)
	}
	if n := u.ran(); n != 2 {
		t.Errorf("two states took %d runs of ufw", n)
	}
}

// The Ports page compares a rule with the list read again just before it
// removes it, by the number ufw will be given.
func TestARuleRemovedElsewhereGivesItsNumberUpAtOnce(t *testing.T) {
	newUFWServer(t, ufwSSH, ufwWeb, ufwDatabase).listsNumberTwo("8080", func(u *ufwServer) { u.write(ufwSSH, ufwDatabase) }, "5432")
}

func (u *ufwServer) listsNumberTwo(before string, change func(*ufwServer), after string) {
	u.t.Helper()
	two := func() string {
		st, err := ufwBackend{}.Status(hostexec.WithSharedReads(u.t.Context()))
		if err != nil || st.Error != "" {
			u.t.Fatal(err, st.Error)
		}
		for _, r := range st.Rules {
			if r.Number == 2 {
				return r.Raw
			}
		}
		return ""
	}
	if got := two(); !strings.Contains(got, before) {
		u.t.Fatalf("number 2 is %q", got)
	}
	change(u)
	for _, when := range []string{"at once", "and later"} {
		if got := two(); !strings.Contains(got, after) {
			u.t.Errorf("%s number 2 is still %q", when, got)
		}
		hostexec.ForgetReads()
	}
}

// `ufw reload` takes the chains down and puts them back with no file touched:
// the state is the same before and after, and the listing between them is not.
func TestAUFWListingFromTheMiddleOfAReloadIsNotKept(t *testing.T) {
	u := newUFWServer(t, ufwSSH)
	reloading := func(ctx context.Context, name string, args ...string) (string, error) {
		if name == "ufw" {
			u.flag(u.down, true)
			defer u.flag(u.down, false)
		}
		return runOnHost(ctx, name, args...)
	}
	if got, err := UFWStatus(hostexec.WithSharedReads(t.Context()), reloading, "numbered"); err != nil || !strings.Contains(got, "inactive") {
		t.Fatalf("ufw is reloading and the page is told %v:\n%s", err, got)
	}
	if got := u.page(); !strings.Contains(got, "22/tcp") {
		t.Fatalf("ufw is back and the page is told:\n%s", got)
	}
}

// The other way about: the chains another page saw a moment ago, gone since.
func TestChainsSeenEarlierNameNoStateAListingIsFiledUnder(t *testing.T) {
	u := newUFWServer(t, ufwSSH)
	u.page()
	u.write(ufwSSH, ufwWeb)
	u.flag(u.down, true)
	if got := u.page(); !strings.Contains(got, "inactive") {
		t.Fatalf("ufw is down and the page is told:\n%s", got)
	}
	listings.mu.Lock()
	kept := listings.kept["numbered"]
	listings.mu.Unlock()
	if !strings.Contains(kept.out, "inactive") || strings.Contains(kept.state, "ufw-user-input") {
		t.Fatalf("filed %q under chains %q", kept.out, kept.state[strings.Index(kept.state, "iptables-save"):])
	}
}

func TestAListingAgreesWithTheChainsItIsFiledUnder(t *testing.T) {
	loaded, down := "files\n"+ufwChainsLoaded, "files\niptables-save \n"
	for _, c := range []struct {
		state, out string
		agrees     bool
	}{
		{loaded, "Status: active\n", true},
		{down, "Status: inactive\n", true},
		{loaded, "Status: inactive\n", false},
		{down, "Status: active\n", false},
		{"files\niptables-save ufw-user-input\n", "Status: inactive\n", true},
	} {
		if got := (ufwListing{state: c.state, out: c.out}).agrees(); got != c.agrees {
			t.Errorf("%q under %q: %t", c.out, c.state, got)
		}
	}
}

// Every tab that finds the same state waits for one ufw.
func TestTabsThatFindOneStateShareTheRun(t *testing.T) {
	u := newUFWServer(t, ufwSSH)
	u.flag(u.slow, true)
	var tabs sync.WaitGroup
	for range 5 {
		tabs.Go(func() {
			if got, err := UFWStatus(hostexec.WithSharedReads(t.Context()), runOnHost, "numbered"); err != nil || !strings.Contains(got, "22/tcp") {
				t.Errorf("%q, %v", got, err)
			}
		})
	}
	time.Sleep(300 * time.Millisecond)
	u.flag(u.slow, false)
	tabs.Wait()
	if n := u.ran(); n != 1 {
		t.Fatalf("five tabs started ufw %d times", n)
	}
}

// A change made here is never followed by what was kept, or being read, before
// it, whatever the state says.
func TestAFirewallChangeForgetsEveryListing(t *testing.T) {
	u := newUFWServer(t, ufwSSH)
	u.page()
	(&Service{}).firewallChanged()
	u.page()
	if n := u.ran(); n != 2 {
		t.Fatalf("after a change ufw was asked %d times in all", n)
	}
	(&Service{}).firewallChanged()
	u.flag(u.slow, true)
	// A listing outlives its caller. Release the scripts on a failure too.
	defer os.Remove(u.slow)
	ctx, cancel := context.WithTimeout(hostexec.WithSharedReads(t.Context()), 5*time.Second)
	defer cancel()
	done := make(chan error, 2)
	start := func(want int) {
		t.Helper()
		go func() {
			_, err := UFWStatus(ctx, runOnHost, "numbered")
			done <- err
		}()
		for u.ran() < want {
			select {
			case err := <-done:
				t.Fatalf("a listing finished before ufw run %d started: %v", want, err)
			case <-ctx.Done():
				t.Fatalf("timed out waiting for ufw run %d, saw %d", want, u.ran())
			case <-time.After(5 * time.Millisecond):
			}
		}
	}
	start(3)
	(&Service{}).firewallChanged()
	start(4)
	u.flag(u.slow, false)
	for range 2 {
		select {
		case err := <-done:
			if err != nil {
				t.Error(err)
			}
		case <-ctx.Done():
			t.Fatal("timed out waiting for the two ufw listings to finish")
		}
	}
	listings.mu.Lock()
	defer listings.mu.Unlock()
	if len(listings.kept) != 1 || len(listings.runs) != 0 {
		t.Fatalf("kept %d, still out %d", len(listings.kept), len(listings.runs))
	}
}

// A profile's ports are kept for a minute, and the check for a lockout reads
// them: they are never those another page was told before they changed.
func TestApplicationProfilesAreNotKeptFromAnEarlierRead(t *testing.T) {
	u := newUFWServer(t, ufwSSH)
	installed := availableOnHost
	availableOnHost = func(name string) bool { return name == "ufw" }
	t.Cleanup(func() { availableOnHost = installed })
	port := func(value string) {
		t.Helper()
		if err := os.WriteFile(u.port, []byte(value), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	page := hostexec.WithSharedReads(t.Context())
	port("80,81/tcp")
	if _, err := (ufwBackend{}).Profiles(page); err != nil {
		t.Fatal(err)
	}
	port("443,444/tcp")
	s := New()
	if got := s.ProfileMap(page)["Web"]; !slices.Equal(got, []string{"443,444/tcp"}) {
		t.Fatalf("kept %v", got)
	}
	port("8443,8444/tcp")
	if got := s.ProfileMap(page)["Web"]; !slices.Equal(got, []string{"443,444/tcp"}) {
		t.Fatalf("within the minute %v", got)
	}

	// A reading that failed says nothing and is not kept.
	s = New()
	gone, leave := context.WithCancel(page)
	leave()
	if got := s.ProfileMap(gone); len(got) != 0 {
		t.Fatalf("of a page that has gone: %v", got)
	}
	if got := s.ProfileMap(page)["Web"]; !slices.Equal(got, []string{"8443,8444/tcp"}) {
		t.Fatalf("after a failed one %v", got)
	}
}

func TestProfileMapRetriesAnIncompleteExpansion(t *testing.T) {
	for _, failure := range []string{"error", "cancel", "missing ports"} {
		t.Run(failure, func(t *testing.T) {
			h := newFakeHost(t, "ufw")
			h.ufwActive = true
			page := hostexec.WithSharedReads(t.Context())
			first, cancel := context.WithCancel(page)
			defer cancel()
			old := listings
			listings = &ufwListings{state: func(context.Context, commandRunner) string {
				t.Error("profile backend selection used a page's shared listing")
				return ""
			}}
			t.Cleanup(func() { listings = old })
			attempts := 0
			run = func(ctx context.Context, name string, args ...string) (string, error) {
				switch strings.Join(args, " ") {
				case "app list":
					return "Available applications:\n  OpenSSH\n  Web\n", nil
				case "app info Web":
					attempts++
					if attempts == 1 {
						switch failure {
						case "error":
							return "", errors.New("profile temporarily unavailable")
						case "cancel":
							cancel()
						case "missing ports":
							return "Profile: Web\n", nil
						}
					}
					return "Profile: Web\nPorts:\n  80,443/tcp\n", nil
				}
				return h.run(ctx, name, args...)
			}
			s := New()
			s.ProfileMap(first)
			if attempts != 1 || s.profiles != nil {
				t.Fatalf("after %d attempts kept %v", attempts, s.profiles)
			}
			for range 2 {
				got := s.ProfileMap(page)
				if !slices.Equal(got["Web"], []string{"80,443/tcp"}) || !slices.Equal(got["OpenSSH"], []string{"22/tcp"}) {
					t.Fatalf("complete map: %v", got)
				}
			}
			if attempts != 2 {
				t.Fatalf("wanted one retry and reuse of the complete map, got %d attempts", attempts)
			}
		})
	}
}
