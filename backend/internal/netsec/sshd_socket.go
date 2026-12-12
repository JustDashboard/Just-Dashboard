package netsec

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// Where sshd listens is not always sshd's decision.
//
// Ubuntu has shipped socket-activated SSH since 22.10, and it is the default on
// 24.04 and later: ssh.service is disabled, ssh.socket holds the listener, and
// the port lives in the unit's ListenStream. sshd never binds anything, so the
// Port directive in sshd_config is read, resolved, reported by `sshd -T` — and
// completely ignored.
//
// That made the port control the one setting on this page that reported success
// and did nothing. `sshd -t` passes, the reload succeeds, `sshd -T` reads back
// the new value, and the machine goes on answering on 22. It is exactly the
// class of failure the rest of this file exists to prevent, so the socket unit
// is read alongside the daemon and written alongside it.

// managedSocketDropIn is where the port override goes. A drop-in rather than an
// edit of the packaged unit: it can be read, diffed and deleted as one thing,
// and a distribution upgrade replacing the unit does not silently take the
// operator's port with it.
const managedSocketDropIn = "10-just-dashboard.conf"

// socketUnits are the names the socket has worn. ssh.socket is Debian and
// Ubuntu; sshd.socket is what a hand-written unit on the RPM side is usually
// called.
var socketUnits = []string{"ssh.socket", "sshd.socket"}

var listenStreamRe = regexp.MustCompile(`^Listen=(.*?) \(Stream\)$`)

// SSHSocket describes a socket unit standing in front of sshd.
type SSHSocket struct {
	// Unit is empty when nothing of the kind is running, which is the case on
	// every host where sshd binds its own port.
	Unit string `json:"unit,omitempty"`
	// Ports are what the socket actually listens on. This is the answer to
	// "which port is SSH on" wherever it is non-empty — sshd_config's Port is
	// not.
	Ports []string `json:"ports,omitempty"`
	// Listen is the same thing unreduced: the full addresses, so a move can
	// rewrite the port and keep everything else. A socket bound to one
	// interface must not become one bound to every interface because somebody
	// changed the port.
	Listen []string `json:"listen,omitempty"`
	// DropIn is the file a port change would be written to.
	DropIn string `json:"dropIn,omitempty"`
	// Generated says the socket's addresses are generated from sshd_config
	// at every daemon-reload (Ubuntu 24.04's sshd-socket-generator): the
	// Port directive is the port again, and a drop-in of the dashboard's
	// own would only argue with the generator's.
	Generated bool `json:"generated,omitempty"`
}

// Active reports whether a socket owns the listener.
func (s SSHSocket) Active() bool { return s.Unit != "" }

// readSSHSocket asks systemd whether a socket unit is holding SSH's port.
//
// Both halves are needed. `is-active` alone would report a unit that exists but
// is not listening; the Listen properties alone would report a socket that is
// enabled for the next boot but inert now, and only one of those two is the
// reason a port change would be ignored.
var readSSHSocket = func(ctx context.Context) SSHSocket {
	if !hostexec.AvailableOnHost("systemctl") {
		return SSHSocket{}
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	for _, unit := range socketUnits {
		out, err := hostexec.CommandOnHost(ctx, "systemctl", "is-active", unit).Output()
		if err != nil || strings.TrimSpace(string(out)) != "active" {
			continue
		}
		sock := SSHSocket{Unit: unit, DropIn: socketDropInPath(unit), Generated: socketGenerated()}
		if props, err := hostexec.CommandOnHost(ctx, "systemctl", "show", unit, "-p", "Listen").Output(); err == nil {
			sock.Listen = parseListenAddresses(string(props))
			sock.Ports = portsOf(sock.Listen)
		}
		return sock
	}
	return SSHSocket{}
}

// parseListenAddresses reads the stream addresses out of
// `systemctl show <unit> -p Listen`:
//
//	Listen=0.0.0.0:22 (Stream)
//	Listen=[::]:22 (Stream)
//
// Only the stream sockets: a unit may also carry a unix socket, which has no
// port and is not what "which port is SSH on" is asking about.
func parseListenAddresses(out string) []string {
	addrs := []string{}
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		m := listenStreamRe.FindStringSubmatch(strings.TrimSpace(sc.Text()))
		if m == nil || !strings.Contains(m[1], ":") {
			continue
		}
		addrs = append(addrs, m[1])
	}
	return addrs
}

// portsOf reduces addresses to the ports they name, de-duplicated: a
// dual-stack socket names the same port twice, and "22, 22" on the page reads
// as a misconfiguration rather than as one listener.
func portsOf(addrs []string) []string {
	seen := map[string]bool{}
	ports := []string{}
	for _, addr := range addrs {
		idx := strings.LastIndex(addr, ":")
		if idx < 0 {
			continue
		}
		port := addr[idx+1:]
		if port == "" || seen[port] {
			continue
		}
		seen[port] = true
		ports = append(ports, port)
	}
	return ports
}

// rewritePort puts each listening address back with a different port, so a
// socket bound to one interface stays bound to that interface. Where nothing
// could be read, both families are named explicitly — which is what the
// packaged ssh.socket does, and what a single bare `ListenStream=<port>` does
// not: that binds the IPv6 wildcard, and under the `BindIPv6Only=ipv6-only`
// the same unit sets, IPv4 stops being listened on at all. Moving the port
// would have taken IPv4 SSH off the machine.
func rewritePort(addrs []string, ports ...string) []string {
	out := []string{}
	seen := map[string]bool{}
	hosts := []string{}
	for _, addr := range addrs {
		idx := strings.LastIndex(addr, ":")
		if idx <= 0 || seen[addr[:idx+1]] {
			continue
		}
		seen[addr[:idx+1]] = true
		hosts = append(hosts, addr[:idx+1])
	}
	if len(hosts) == 0 {
		hosts = []string{"0.0.0.0:", "[::]:"}
	}
	// Each address keeps its interface and takes every port, so a second
	// Port line becomes a second listener on the same addresses.
	for _, port := range ports {
		for _, host := range hosts {
			out = append(out, host+port)
		}
	}
	return out
}

// socketGenerators are where Ubuntu 24.04 and later install the generator
// that writes ssh.socket's ListenStream from sshd_config's Port and
// ListenAddress.
var socketGenerators = []string{
	"/usr/lib/systemd/system-generators/sshd-socket-generator",
	"/lib/systemd/system-generators/sshd-socket-generator",
}

func socketGenerated() bool {
	for _, g := range socketGenerators {
		if sshdHost.exists(g) {
			return true
		}
	}
	return false
}

func socketDropInPath(unit string) string {
	for _, base := range []string{"/etc/systemd/system", "/host/etc/systemd/system"} {
		if st, err := os.Stat(base); err == nil && st.IsDir() {
			return filepath.Join(base, unit+".d", managedSocketDropIn)
		}
	}
	return ""
}

// socketDropIn is the whole file. ListenStream is a list systemd *appends* to,
// so the empty assignment is not decoration: without it the socket listens on
// the new port and on 22, and an operator who moved SSH to quiet the logs has
// achieved nothing at all.
func socketDropIn(unit string, ports []string, addrs []string) string {
	var b strings.Builder
	fmt.Fprintf(&b, `# Written by Just Dashboard.
#
# This host runs socket-activated SSH: the port belongs to %s, not to
# sshd_config, and sshd never binds a listener of its own.
#
# The empty ListenStream clears the packaged unit's list first, because systemd
# appends — without it the socket would go on answering on the old port as
# well. Both families are then named explicitly: a bare "ListenStream=<port>"
# binds the IPv6 wildcard, and under the BindIPv6Only=ipv6-only this unit sets,
# that leaves IPv4 unlistened. BindIPv6Only is repeated here so the pair is
# legal whether or not the base unit set it — without it the two addresses
# collide and the socket fails to start.
[Socket]
BindIPv6Only=ipv6-only
ListenStream=
`, unit)
	for _, addr := range rewritePort(addrs, ports...) {
		fmt.Fprintf(&b, "ListenStream=%s\n", addr)
	}
	return b.String()
}

// applySocketPort writes the drop-in and restarts the socket.
//
// A restart rather than a reload: systemd rebinds a socket unit's addresses
// only when the unit is restarted, and `daemon-reload` on its own leaves the
// old port bound while reporting that the new configuration was read. Existing
// SSH sessions are separate processes and survive; what does not survive is the
// listener, which is the point.
//
// And the reason a failure is undone rather than reported: a socket whose
// restart fails (the new port taken, a bad address) is left listening on
// nothing, old port included. So on any failure the previous drop-in and the
// previous sshd files (restoreConfig) go back, and the socket is restarted on
// them. Only when that fails too is SSH possibly not listening, and the error
// says so.
func applySocketPort(ctx context.Context, sock SSHSocket, ports []string, out LineWriter, restoreConfig func() error) error {
	restoreDropIn := func() error { return nil }
	moved := func() error {
		if !sock.Generated {
			if sock.DropIn == "" {
				return fmt.Errorf("no writable systemd directory, so %s cannot be moved off its current port", sock.Unit)
			}
			out.Status("Writing %s", sock.DropIn)
			if err := os.MkdirAll(filepath.Dir(sock.DropIn), 0o755); err != nil {
				return err
			}
			prev, readErr := os.ReadFile(sock.DropIn)
			original, existed := string(prev), readErr == nil
			if err := replaceFile(sock.DropIn, socketDropIn(sock.Unit, ports, sock.Listen), 0o644); err != nil {
				return err
			}
			restoreDropIn = func() error { return restoreSSHFile(sock.DropIn, original, existed) }
		}
		out.Status("Reloading systemd and restarting %s", sock.Unit)
		return restartSocket(ctx, sock.Unit)
	}()
	if moved == nil {
		return nil
	}
	err := fmt.Errorf("%s did not move to the new port: %w", sock.Unit, moved)
	out.Line("stderr", err.Error())
	out.Status("Putting the previous configuration back and restarting %s", sock.Unit)
	undo := errors.Join(restoreDropIn(), restoreConfig())
	if undo == nil {
		undo = restartSocket(ctx, sock.Unit)
	}
	if undo != nil {
		out.Line("stderr", undo.Error())
		if !errors.Is(undo, ErrSSHRestore) {
			undo = fmt.Errorf("%w: %v", ErrSSHRestore, undo)
		}
		return fmt.Errorf("%w; %w. SSH may not be listening on any port", err, undo)
	}
	return fmt.Errorf("%w; the previous port and files were restored", err)
}

// restartSocket has systemd re-read its units and rebind the socket.
var restartSocket = func(ctx context.Context, unit string) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if b, err := hostexec.CommandOnHost(ctx, "systemctl", "daemon-reload").CombinedOutput(); err != nil {
		return fmt.Errorf("systemctl daemon-reload: %s", strings.TrimSpace(string(b)))
	}
	if b, err := hostexec.CommandOnHost(ctx, "systemctl", "restart", unit).CombinedOutput(); err != nil {
		return fmt.Errorf("systemctl restart %s: %s", unit, strings.TrimSpace(string(b)))
	}
	return nil
}
