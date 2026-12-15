package netsec

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// SELinux on the RHEL family and Fedora refuses sshd any port that is not
// labelled ssh_port_t. Moving SSH to 2222 there passes `sshd -t`, reloads, and
// leaves sshd unable to bind the new port: "error: Bind to port 2222 on 0.0.0.0
// failed: Permission denied" in a journal nobody is reading while they wonder
// why the new port does not answer. So a port move asks SELinux first and
// labels the port before sshd moves, or refuses with the exact command when
// SELinux is enforcing and semanage is not installed.

// ErrSELinuxPort is a port SELinux would refuse sshd, with no way to label it.
var ErrSELinuxPort = errors.New("SELinux would refuse sshd the new port")

// selinux is what the port plan needs from the host, so a test can give its own.
type selinux struct {
	// mode is getenforce's word: Enforcing, Permissive or Disabled; empty
	// where SELinux is not there at all.
	mode func(ctx context.Context) string
	// ports is `semanage port -l`, or false when semanage is missing.
	ports func(ctx context.Context) (string, bool)
	// label runs `semanage port -a|-m -t ssh_port_t -p tcp <port>`.
	label func(ctx context.Context, verb, port string) (string, error)
}

var hostSELinux = selinux{
	mode: func(ctx context.Context) string {
		if !hostexec.AvailableOnHost("getenforce") {
			return ""
		}
		runCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		out, err := hostexec.CommandOnHost(runCtx, "getenforce").Output()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	},
	ports: func(ctx context.Context) (string, bool) {
		if !hostexec.AvailableOnHost("semanage") {
			return "", false
		}
		runCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		out, err := hostexec.CommandOnHost(runCtx, "semanage", "port", "-l").Output()
		if err != nil {
			return "", false
		}
		return string(out), true
	},
	label: func(ctx context.Context, verb, port string) (string, error) {
		runCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
		defer cancel()
		out, err := hostexec.CommandOnHost(runCtx, "semanage", "port", verb, "-t", "ssh_port_t", "-p", "tcp", port).CombinedOutput()
		return strings.TrimSpace(string(out)), err
	},
}

func planSELinuxPorts(ctx context.Context, ports []string) ([]string, error) {
	return hostSELinux.plan(ctx, ports)
}

func labelSELinuxPorts(ctx context.Context, ports []string) error {
	return hostSELinux.apply(ctx, ports)
}

// plan names the ports that need the label, or refuses.
func (se selinux) plan(ctx context.Context, ports []string) ([]string, error) {
	if len(ports) == 0 {
		return nil, nil
	}
	mode := se.mode(ctx)
	if mode == "" || strings.EqualFold(mode, "Disabled") {
		return nil, nil
	}
	listing, ok := se.ports(ctx)
	if !ok {
		if !strings.EqualFold(mode, "Enforcing") {
			// Permissive logs the denial and lets sshd bind: the move works,
			// and labelling can wait for whoever turns enforcing on.
			return nil, nil
		}
		cmds := []string{}
		for _, p := range ports {
			cmds = append(cmds, "semanage port -a -t ssh_port_t -p tcp "+p)
		}
		return nil, fmt.Errorf("%w: SELinux is enforcing and semanage is not installed, so port %s cannot be labelled for sshd. Install policycoreutils-python-utils and run %s, then apply again",
			ErrSELinuxPort, strings.Join(ports, ", "), strings.Join(cmds, " and "))
	}
	labelled := parseSemanagePorts(listing)["ssh_port_t"]
	need := []string{}
	for _, p := range ports {
		n, err := strconv.Atoi(p)
		if err != nil {
			continue
		}
		if !inRanges(n, labelled) {
			need = append(need, p)
		}
	}
	return need, nil
}

// apply labels each port: -a adds the label, and -m takes over a port another
// type already holds, which "already defined" says.
func (se selinux) apply(ctx context.Context, ports []string) error {
	for _, p := range ports {
		out, err := se.label(ctx, "-a", p)
		if err != nil && strings.Contains(out, "already defined") {
			out, err = se.label(ctx, "-m", p)
		}
		if err != nil {
			if out == "" {
				out = err.Error()
			}
			return fmt.Errorf("semanage port %s: %s", p, out)
		}
	}
	return nil
}

// sePorts is one entry of a semanage port line: a port or lo-hi.
type sePorts struct{ lo, hi int }

func inRanges(n int, ranges []sePorts) bool {
	for _, r := range ranges {
		if n >= r.lo && n <= r.hi {
			return true
		}
	}
	return false
}

// parseSemanagePorts reads `semanage port -l`:
//
//	SELinux Port Type              Proto    Port Number
//	ssh_port_t                     tcp      2222, 22
//	http_port_t                    tcp      80, 81, 443, 488, 8008, 8009, 8443, 9000
//
// Only tcp lines, keyed by type.
func parseSemanagePorts(out string) map[string][]sePorts {
	types := map[string][]sePorts{}
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 3 || fields[1] != "tcp" {
			continue
		}
		rest := strings.Join(fields[2:], " ")
		for _, part := range strings.Split(rest, ",") {
			part = strings.TrimSpace(part)
			lo, hi, isRange := strings.Cut(part, "-")
			a, err := strconv.Atoi(lo)
			if err != nil {
				continue
			}
			b := a
			if isRange {
				if b, err = strconv.Atoi(hi); err != nil {
					continue
				}
			}
			types[fields[0]] = append(types[fields[0]], sePorts{a, b})
		}
	}
	return types
}
