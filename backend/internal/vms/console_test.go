package vms

import (
	"bytes"
	"context"
	"io"
	"os/exec"
	"slices"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// Use an ordinary local process as the client. Tests never start a provider,
// log into a VM or contact an SSH server.
func vmTestPTY(t *testing.T, program string, args ...string) (*Terminal, context.CancelFunc) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	t.Cleanup(cancel)
	cmd := exec.CommandContext(ctx, program, args...)
	term, err := attach(cmd, cancel, 24, 80)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(term.Close)
	// Disable line buffering and echo. Long input must reach the child
	// unchanged, and a child ignoring input must block the writer.
	raw, err := term.file.SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	var setErr error
	if err := raw.Control(func(fd uintptr) {
		settings, err := unix.IoctlGetTermios(int(fd), unix.TCGETS)
		if err != nil {
			setErr = err
			return
		}
		settings.Iflag, settings.Oflag, settings.Lflag = 0, 0, 0
		settings.Cc[unix.VMIN], settings.Cc[unix.VTIME] = 1, 0
		setErr = unix.IoctlSetTermios(int(fd), unix.TCSETS, settings)
	}); err != nil || setErr != nil {
		t.Fatalf("setting terminal mode: %v, %v", err, setErr)
	}
	return term, cancel
}

func checkVMSize(t *testing.T, term *Terminal, rows, cols uint16) {
	t.Helper()
	raw, err := term.file.SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	var size *unix.Winsize
	var sizeErr error
	if err := raw.Control(func(fd uintptr) {
		size, sizeErr = unix.IoctlGetWinsize(int(fd), unix.TIOCGWINSZ)
	}); err != nil || sizeErr != nil {
		t.Fatalf("reading terminal size: %v, %v", err, sizeErr)
	}
	if size.Row != rows || size.Col != cols {
		t.Fatalf("got %dx%d, want %dx%d", size.Row, size.Col, rows, cols)
	}
}

func TestVMConsoleDelayedIOAndLargePaste(t *testing.T) {
	term, _ := vmTestPTY(t, "cat")
	checkVMSize(t, term, 24, 80)
	for _, size := range [][4]uint16{{0, 0, 1, 1}, {65535, 65535, 500, 1000}, {38, 112, 38, 112}} {
		if err := term.Resize(size[0], size[1]); err != nil {
			t.Fatal(err)
		}
		checkVMSize(t, term, size[2], size[3])
	}
	// Start reading while the guest is quiet. A non-blocking fd which
	// never registered with the Go poller returns EAGAIN immediately.
	input := bytes.Repeat([]byte("hello\n\r\x00\x1b[0m"), 64<<10)
	output := make([]byte, len(input))
	read := make(chan error, 1)
	go func() {
		_, err := io.ReadFull(term, output)
		read <- err
	}()
	select {
	case err := <-read:
		t.Fatalf("read returned before input: %v", err)
	case <-time.After(25 * time.Millisecond):
	}
	if n, err := term.Write(input); n != len(input) || err != nil {
		t.Fatalf("write %d of %d: %v", n, len(input), err)
	}
	select {
	case err := <-read:
		if err != nil || !bytes.Equal(input, output) {
			t.Fatalf("paste was corrupted or truncated: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("reading paste timed out")
	}
}

func TestVMConsoleCloseInterruptsBothDirections(t *testing.T) {
	term, _ := vmTestPTY(t, "sleep", "60")
	if err := term.Resize(26, 90); err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	go func() { _, err := term.Read(make([]byte, 1)); results <- err }()
	go func() { _, err := term.Write(make([]byte, 1<<20)); results <- err }()
	select {
	case err := <-results:
		t.Fatalf("idle process unexpectedly completed I/O: %v", err)
	case <-time.After(25 * time.Millisecond):
	}
	closed := make(chan struct{}, 2)
	// The request and the session revocation handler can close concurrently.
	for range 2 {
		go func() { term.Close(); closed <- struct{}{} }()
	}
	timeout := time.After(3 * time.Second)
	for range 2 {
		select {
		case err := <-results:
			if err == nil {
				t.Fatal("blocked I/O completed without interruption")
			}
		case <-timeout:
			t.Fatal("blocked I/O survived closing the PTY")
		}
		select {
		case <-closed:
		case <-timeout:
			t.Fatal("console close hung")
		}
	}
	select {
	case <-term.done:
	default:
		t.Fatal("close returned before reaping the child")
	}
	if err := term.Resize(5, 5); err == nil {
		t.Fatal("resize accepted after close")
	}
}

func TestVMConsoleCancellationAndFailedStart(t *testing.T) {
	term, cancel := vmTestPTY(t, "sleep", "60")
	cancel()
	select {
	case <-term.done:
	case <-time.After(3 * time.Second):
		t.Fatal("provider client survived cancellation")
	}
	term.Close()
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	bad := exec.CommandContext(ctx, t.TempDir()+"/missing-client")
	if session, err := attach(bad, stop, 24, 80); session != nil || err == nil || publicError(err) != err {
		t.Fatalf("failed start should report a safe error: %v", err)
	}
}

func TestVMConsoleSSHAddressesAndArguments(t *testing.T) {
	m := Machine{Addresses: []string{
		"10.0.0.2", "10.0.0.2", "::ffff:10.0.0.2", "172.31.1.2", "192.168.0.1", "fd00::2",
		"1.1.1.1", "::ffff:1.1.1.1", "2606:4700:4700::1111",
		"192.0.2.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "::1", "fe80::1", "fd00::1%eth0",
		"0.0.0.0", "::", "224.0.0.1", "2001:db8::1", "example.com", "10.0.0.2:2022", "-F", "",
	}}
	if got := sshAddresses(m); !slices.Equal(got, []string{"10.0.0.2", "172.31.1.2", "192.168.0.1", "fd00::2"}) {
		t.Fatalf("local addresses: %q", got)
	}
	m.Cloud = true
	if got := sshAddresses(m); !slices.Equal(got, []string{"1.1.1.1", "2606:4700:4700::1111"}) {
		t.Fatalf("cloud addresses: %q", got)
	}
	s := newService(testRunner{})
	defer s.Close()
	conn := Connection{Address: "2606:4700:4700::1111", User: "vm_user-1"}
	argv, err := s.sshCommand(t.Context(), m, conn)
	want := []string{"ssh", "-tt", "-F", "/dev/null", "-e", "none",
		"-o", "StrictHostKeyChecking=ask", "-o", "UserKnownHostsFile=/dev/null",
		"-o", "GlobalKnownHostsFile=/dev/null", "-o", "UpdateHostKeys=no",
		"-o", "IdentityAgent=none", "-o", "IdentityFile=none", "-o", "IdentitiesOnly=yes", "-o", "PubkeyAuthentication=no",
		"-o", "PreferredAuthentications=keyboard-interactive,password",
		"-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no",
		"-o", "ConnectTimeout=10", "-l", conn.User, "--", conn.Address}
	if err != nil || !slices.Equal(argv, want) {
		t.Fatalf("SSH command: %q %v", argv, err)
	}
	s.host = testRunner{availableFunc: func(context.Context, string) bool { return false }}
	if _, err := s.sshCommand(t.Context(), m, conn); err != errUnavailable {
		t.Fatal("offered SSH without a client")
	}
}

type consoleFixture struct {
	standaloneDriver
	provider Provider
	machine  Machine
	argv     []string
}

func (d *consoleFixture) info() Provider { return d.provider }
func (d *consoleFixture) list(context.Context, runner) ([]Machine, error) {
	return []Machine{d.machine}, nil
}
func (d *consoleFixture) console(Machine) ([]string, error) { return d.argv, nil }

func TestVMConsoleRechecksTargetAndState(t *testing.T) {
	ctx := t.Context()
	d := &consoleFixture{
		provider: Provider{ID: "test", Tool: "client"},
		machine:  Machine{ID: "qa/web", State: "running", Console: "shell", Addresses: []string{"10.1.2.3"}},
		argv:     []string{"client", "exec", "web"},
	}
	s := newService(testRunner{}, d)
	defer s.Close()
	id := routeID(d.machine.ID)
	initial := s.Inventory(ctx, "")
	if len(initial.Machines) != 1 || initial.Machines[0].ID != id {
		t.Fatal("expected one encoded machine")
	}
	detail, err := s.Detail(ctx, "test", id)
	if err != nil || !slices.Equal(detail.SSH, d.machine.Addresses) {
		t.Fatalf("expected SSH on local VM: %+v %v", detail, err)
	}
	if got, err := s.connection(ctx, "test", id, Connection{TargetToken: detail.TargetToken}); err != nil || !slices.Equal(got, d.argv) {
		t.Fatalf("unexpected console command: %q, %v", got, err)
	}
	for _, conn := range []Connection{
		{User: "ubuntu"}, {Address: "10.1.2.3"}, {User: "user@host", Address: "10.1.2.3"},
		{User: "-F", Address: "10.1.2.3"}, {User: "root\n", Address: "10.1.2.3"},
		{User: "root", Address: "10.1.2.4"}, {User: "root", Address: "10.1.2.3:2222"},
		{User: "root", Address: "::ffff:10.1.2.3"}, {User: "root", Address: "-o ForwardAgent=yes"},
	} {
		conn.TargetToken = detail.TargetToken
		if _, err := s.connection(ctx, "test", id, conn); err != errInvalid {
			t.Errorf("accepted invalid destination %+v: %v", conn, err)
		}
	}
	ssh := Connection{TargetToken: detail.TargetToken, User: "ubuntu", Address: "10.1.2.3"}
	if _, err := s.connection(ctx, "test", id, ssh); err != nil {
		t.Fatal(err)
	}
	d.machine.Addresses = []string{"10.1.2.4"}
	if _, err := s.connection(ctx, "test", id, ssh); err != errInvalid {
		t.Fatal("reused a cached IP")
	}
	for _, invalid := range [][]string{nil, {"client"}, {"another", "tool"}} {
		d.argv = invalid
		if _, err := s.connection(ctx, "test", id, Connection{TargetToken: detail.TargetToken}); err != errUnsupported {
			t.Fatal("accepted a missing or mismatched console tool")
		}
	}
	d.provider.Observations = true
	ssh.Address = "10.1.2.4"
	if _, err := s.connection(ctx, "test", id, ssh); err != errUnsupported {
		t.Fatal("allowed SSH to observed process")
	}
	d.provider.Observations = false
	d.machine.State = "stopped"
	if _, err := s.connection(ctx, "test", id, ssh); err == nil {
		t.Fatal("allowed SSH to stopped guest")
	}
	d.machine.ID = "qa/replacement"
	if _, err := s.connection(ctx, "test", id, ssh); err != errMissing {
		t.Fatal("used a stale guest identity")
	}
}

func TestVMConsoleAdmissionAndCleanup(t *testing.T) {
	s := newService(testRunner{})
	defer s.Close()
	for range cap(s.consoles) + 1 {
		if _, err := s.Connect(t.Context(), "missing", "guest", Connection{}, 24, 80); err != errMissing {
			t.Fatal("failed request leaked a console slot")
		}
	}
	for range cap(s.consoles) {
		s.consoles <- struct{}{}
	}
	if _, err := s.connect(t.Context(), 24, 80, func(context.Context) ([]string, error) {
		t.Fatal("resolved a command despite full capacity")
		return nil, nil
	}); err == nil {
		t.Fatal("allowed too many consoles")
	}
	for len(s.consoles) > 0 {
		<-s.consoles
	}
	if _, err := s.connect(t.Context(), 24, 80, func(context.Context) ([]string, error) {
		return []string{"../invalid-client", "guest"}, nil
	}); err != errUnavailable || len(s.consoles) != 0 {
		t.Fatal("failed tool lookup leaked a console slot")
	}
}

func TestVMConsoleServiceShutdown(t *testing.T) {
	// Exercise cancellation across the real service and host-command path
	// without invoking a VM manager or opening a network connection.
	d := &consoleFixture{
		provider: Provider{ID: "fixture", Tool: "sleep"},
		machine:  Machine{ID: "connection", State: "running", Console: "shell"},
		argv:     []string{"sleep", "60"},
	}
	s := newService(testRunner{}, d)
	t.Cleanup(s.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	if _, err := s.Connect(ctx, "fixture", "connection", Connection{}, 24, 80); err != errMissing {
		t.Fatal("accepted a reserved route as a machine ID")
	}
	session, err := s.Connect(ctx, "fixture", routeID(d.machine.ID), Connection{TargetToken: targetToken("fixture", "", d.machine)}, 24, 80)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(session.Close)
	if len(s.consoles) != 1 {
		t.Fatal("no slot reserved for active client")
	}
	s.Close()
	select {
	case <-session.(*Terminal).done:
	case <-time.After(3 * time.Second):
		t.Fatal("service shutdown left the client running")
	}
	session.Close()
	if len(s.consoles) != 0 {
		t.Fatal("closed console still occupies a slot")
	}
}
