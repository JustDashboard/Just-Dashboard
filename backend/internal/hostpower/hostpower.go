// Package hostpower asks the host to reboot, and says when it last came up.
//
// Nothing else in the dashboard reboots the machine; the hub link's
// host.reboot is the first to ask (hub-link-protocol.md 7.9.1), and a page
// that offers a reboot to a person should call the same Host.
//
// The dashboard's container shares the host's PID namespace, so hostexec
// reaches the host's own systemctl through PID 1's namespaces, and systemctl
// asks the host's systemd. That is the only way it asks: a host whose init is
// not systemd, or a dashboard that cannot reach the host's namespaces (a
// container without the host's PID namespace sees its own, where there is no
// systemd to ask), is not supported, rather than a reboot of something other
// than the server.
package hostpower

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// ErrNotSupported is a host that cannot be asked to reboot from here.
var ErrNotSupported = errors.New("this server cannot be rebooted from the dashboard")

// Host is the machine the dashboard runs on.
type Host struct {
	// Command builds a command that runs on the host, never through a
	// shell; hostexec.CommandOnHost.
	Command func(ctx context.Context, name string, args ...string) *exec.Cmd
	// Stat is the kernel's /proc/stat, which holds the boot time. A
	// container reads the host kernel's, since there is one kernel.
	Stat string
	// BootIDFile is the kernel's name for this boot, a new random one each
	// time it comes up: /proc/sys/kernel/random/boot_id.
	BootIDFile string
}

// New is the host as the dashboard reaches it.
func New() Host {
	return Host{Command: hostexec.CommandOnHost, Stat: "/proc/stat", BootIDFile: "/proc/sys/kernel/random/boot_id"}
}

// Supported is nil when the host can be asked to reboot: systemd is its
// service manager, and its systemctl answers.
func (h Host) Supported(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	// The same test the detached jobs make (jobs/detached.go): systemd
	// creates this directory when it runs as init, and only then.
	if h.Command(ctx, "test", "-d", "/run/systemd/system").Run() != nil {
		return fmt.Errorf("%w: systemd is not its service manager as the dashboard sees it", ErrNotSupported)
	}
	if h.Command(ctx, "systemctl", "--version").Run() != nil {
		return fmt.Errorf("%w: systemctl does not answer", ErrNotSupported)
	}
	return nil
}

// Reboot asks systemd to reboot the host now. It returns once systemd has
// the request; the machine, and this process with it, goes down after.
func (h Host) Reboot(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	out, err := h.Command(ctx, "systemctl", "reboot").CombinedOutput()
	if err != nil {
		if msg := strings.TrimSpace(string(out)); msg != "" {
			return fmt.Errorf("systemctl reboot: %s", msg)
		}
		return fmt.Errorf("systemctl reboot: %w", err)
	}
	return nil
}

// BootTime is when the host came up, to the second: btime in /proc/stat.
func (h Host) BootTime() (time.Time, error) {
	raw, err := os.ReadFile(h.Stat)
	if err != nil {
		return time.Time{}, err
	}
	return parseBootTime(raw)
}

// BootID is the kernel's name for this boot, or "" when it cannot be read. It
// tells one boot from the next whatever the clock says: the boot time is the
// wall clock less the uptime, so it moves when the clock is set, which a host
// without a battery-backed clock does on every boot.
func (h Host) BootID() string {
	raw, err := os.ReadFile(h.BootIDFile)
	if err != nil {
		return ""
	}
	id := strings.TrimSpace(string(raw))
	if len(id) != 36 || strings.Trim(id, "0123456789abcdef-") != "" {
		return ""
	}
	return id
}

func parseBootTime(raw []byte) (time.Time, error) {
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		rest, ok := strings.CutPrefix(sc.Text(), "btime ")
		if !ok {
			continue
		}
		n, err := strconv.ParseInt(strings.TrimSpace(rest), 10, 64)
		if err != nil || n < 1 {
			return time.Time{}, fmt.Errorf("the boot time %q is not a time", strings.TrimSpace(rest))
		}
		return time.Unix(n, 0).UTC(), nil
	}
	if err := sc.Err(); err != nil {
		return time.Time{}, err
	}
	return time.Time{}, errors.New("the kernel did not say when it booted")
}
