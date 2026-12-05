package backuppeers

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// HostAccounts changes the host's own accounts with its own tools, given
// explicit arguments, never a shell line: the same tools the Users page runs.
type HostAccounts struct {
	// Etc is the host's /etc, which the dashboard's container mounts at /etc.
	Etc string
}

// nologinShells are tried in order; an account behind ForceCommand
// internal-sftp never runs its shell, and sshd does not check one for a
// chrooted account, so /bin/false serves where neither exists.
var nologinShells = []string{"/usr/sbin/nologin", "/sbin/nologin", "/bin/false"}

func (h HostAccounts) etc() string {
	if h.Etc == "" {
		return "/etc"
	}
	return h.Etc
}

// Lookup reads the host's passwd.
func (h HostAccounts) Lookup(name string) (Account, bool, error) {
	f, err := os.Open(filepath.Join(h.etc(), "passwd"))
	if err != nil {
		return Account{}, false, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Split(sc.Text(), ":")
		if len(fields) < 7 || fields[0] != name {
			continue
		}
		uid, err1 := strconv.Atoi(fields[2])
		gid, err2 := strconv.Atoi(fields[3])
		if err1 != nil || err2 != nil {
			return Account{}, false, fmt.Errorf("the account %s has a malformed passwd line", name)
		}
		return Account{UID: uid, GID: gid, Home: fields[5], Shell: fields[6]}, true, nil
	}
	return Account{}, false, sc.Err()
}

func nologin() string {
	for _, p := range nologinShells {
		if _, err := os.Stat(hostexec.HostPath(p)); err == nil {
			return p
		}
	}
	return "/bin/false"
}

// Ensure makes the account as a system account with its own group, no
// password ("*", which no password matches and which sshd does not read as
// locked) and no shell; or holds one this keeper made to that.
func (h HostAccounts) Ensure(ctx context.Context, name, home, comment string) error {
	shell := nologin()
	if _, found, err := h.Lookup(name); err != nil {
		return err
	} else if found {
		_, err := run(ctx, "usermod", "--home", home, "--shell", shell, "--comment", comment, "--password", "*", "--expiredate", "", name)
		return err
	}
	_, err := run(ctx, "useradd", "--system", "--user-group", "--no-create-home", "--home-dir", home,
		"--shell", shell, "--comment", comment, "--password", "*", name)
	return err
}

// Lock locks and expires the account, so nothing admits it, keys included,
// and ends every process it has.
func (h HostAccounts) Lock(ctx context.Context, name string) error {
	if _, err := run(ctx, "usermod", "--lock", "--expiredate", "1", name); err != nil {
		return err
	}
	return h.EndSessions(ctx, name)
}

// EndSessions kills what the account has running. On a host without pkill a
// session already open lasts until it ends: the key file or the expiry
// refuses only its next sign-in.
func (h HostAccounts) EndSessions(ctx context.Context, name string) error {
	if !hostexec.AvailableOnHost("pkill") && !hostexec.Available("pkill") {
		return nil
	}
	if _, err := run(ctx, "pkill", "-KILL", "-u", name); err != nil {
		// 1 is "no process matched".
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != 1 {
			return err
		}
	}
	return nil
}

// Delete removes the account and its group, leaving its home.
func (h HostAccounts) Delete(ctx context.Context, name string) error {
	_, err := run(ctx, "userdel", name)
	return err
}

// run prefers the host's own copy of a tool, as the Users page does.
func run(ctx context.Context, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := hostexec.Command(ctx, name, args...)
	if hostexec.AvailableOnHost(name) {
		cmd = hostexec.CommandOnHost(ctx, name, args...)
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return string(out), &toolError{name: name, out: strings.TrimSpace(string(out)), err: exit}
		}
		return string(out), err
	}
	return string(out), nil
}

type toolError struct {
	name, out string
	err       *exec.ExitError
}

func (e *toolError) Error() string { return e.name + ": " + e.out }
func (e *toolError) Unwrap() error { return e.err }

// TailnetIPv4 is the host's own tailnet IPv4 address, the one its hub link
// dials from, as `tailscale ip -4` gives it.
func TailnetIPv4(ctx context.Context) (netip.Addr, error) {
	if !hostexec.Available("tailscale") {
		return netip.Addr{}, ErrNoTailnet
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := hostexec.CommandOnHost(ctx, "tailscale", "ip", "-4").Output()
	if err != nil {
		return netip.Addr{}, fmt.Errorf("%w: %v", ErrNoTailnet, err)
	}
	for _, line := range strings.Fields(string(out)) {
		if a, err := netip.ParseAddr(line); err == nil && a.Is4() && netip.MustParsePrefix("100.64.0.0/10").Contains(a) {
			return a, nil
		}
	}
	return netip.Addr{}, ErrNoTailnet
}
