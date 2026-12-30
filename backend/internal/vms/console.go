package vms

import (
	"context"
	"io"
	"net/netip"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"sync"
	"syscall"

	"github.com/Wayy01/Just-Dashboard/backend/internal/publicnet"
	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

var sshUser = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$`)

// A guest agent may report addresses controlled by the guest. Offer only
// literal private addresses locally and public addresses for cloud guests,
// never DNS, forwarding or an arbitrary port. The operator must still
// select and verify the destination.
func sshAddresses(m Machine) []string {
	if m.noGuestAccess {
		return nil
	}
	var ips []string
	for _, value := range m.Addresses {
		addr, err := netip.ParseAddr(value)
		if err != nil || addr.Zone() != "" || (!m.Cloud && !addr.Unmap().IsPrivate()) || (m.Cloud && !publicnet.IsPublic(addr)) {
			continue
		}
		ip := addr.Unmap().String()
		if !slices.Contains(ips, ip) {
			ips = append(ips, ip)
		}
	}
	return ips
}

type Connection struct {
	TargetToken string
	// Recheck the grant after provider discovery, just before attaching a
	// shell or using a login key. The lookup can outlast a session.
	Authorize func(context.Context) bool `json:"-"`
	Key       *LoginKey                  `json:"-"`
	Address   string
	User      string
}

func (conn Connection) allowed(ctx context.Context) bool {
	return ctx.Err() == nil && (conn.Authorize == nil || conn.Authorize(ctx))
}

var errSession = fail("Your dashboard session no longer permits this console.")

func (s *Service) connection(ctx context.Context, name, id string, conn Connection) ([]string, error) {
	p, err := s.provider(name)
	if err != nil {
		return nil, err
	}
	m, err := p.readFresh(ctx, s.host, id)
	if err != nil {
		return nil, err
	}
	if m.TargetToken == "" || conn.TargetToken != m.TargetToken {
		return nil, errConflict
	}
	if !conn.allowed(ctx) {
		return nil, errSession
	}
	if p.info().Observations {
		return nil, errUnsupported
	}
	if m.State != "running" {
		return nil, fail("Start the machine before connecting.")
	}
	if conn.Address != "" || conn.User != "" {
		return s.sshCommand(ctx, m, conn)
	}
	if m.Console == "" {
		return nil, errUnsupported
	}
	argv, err := p.console(m)
	if err != nil {
		return nil, publicError(err)
	}
	if len(argv) < 2 || argv[0] != p.info().Tool {
		return nil, errUnsupported
	}
	return argv, nil
}

func (s *Service) sshCommand(ctx context.Context, m Machine, conn Connection) ([]string, error) {
	if !sshUser.MatchString(conn.User) || !slices.Contains(sshAddresses(m), conn.Address) {
		return nil, errInvalid
	}
	if !s.host.available(ctx, "ssh") {
		return nil, errUnavailable
	}
	// No host identities, user config, agent, forwarding, local escape
	// commands or unattended trust. The operator checks the fingerprint
	// in the terminal each time. A password goes only to the PTY.
	return []string{"ssh", "-tt", "-F", "/dev/null", "-e", "none",
		"-o", "StrictHostKeyChecking=ask", "-o", "UserKnownHostsFile=/dev/null",
		"-o", "GlobalKnownHostsFile=/dev/null", "-o", "UpdateHostKeys=no",
		"-o", "IdentityAgent=none", "-o", "IdentityFile=none", "-o", "IdentitiesOnly=yes", "-o", "PubkeyAuthentication=no",
		"-o", "PreferredAuthentications=keyboard-interactive,password",
		"-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no",
		"-o", "ConnectTimeout=10", "-l", conn.User, "--", conn.Address}, nil
}

type Console interface {
	io.ReadWriter
	Resize(rows, cols uint16) error
	Close()
}

// Terminal is local to one connection. Unlike a host Terminal workspace it
// cannot be reattached, shared between callers or kept after disconnect.
type Terminal struct {
	file   *os.File
	cancel context.CancelFunc
	done   chan struct{}
	once   sync.Once
}

func (s *Service) Connect(ctx context.Context, name, id string, conn Connection, rows, cols uint16) (Console, error) {
	if conn.Key != nil {
		return s.connectKey(ctx, s.Detail, name, id, conn, rows, cols)
	}
	return s.connect(ctx, rows, cols, func(ctx context.Context) ([]string, error) { return s.connection(ctx, name, id, conn) })
}

func (v CloudView) Connect(ctx context.Context, name, id string, conn Connection, rows, cols uint16) (Console, error) {
	if conn.Key != nil {
		return v.local.connectKey(ctx, v.Detail, name, id, conn, rows, cols)
	}
	return v.local.connect(ctx, rows, cols, func(ctx context.Context) ([]string, error) {
		p, err := v.provider(name)
		if err != nil {
			return nil, err
		}
		_, _, m, err := v.fresh(ctx, p, id)
		if err != nil {
			return nil, err
		}
		if m.State != "running" {
			return nil, errConflict
		}
		if m.TargetToken == "" || conn.TargetToken != m.TargetToken {
			return nil, errConflict
		}
		if !conn.allowed(ctx) {
			return nil, errSession
		}
		return v.local.sshCommand(ctx, m, conn)
	})
}

func (s *Service) connect(ctx context.Context, rows, cols uint16, resolve func(context.Context) ([]string, error)) (Console, error) {
	ctx, cleanup, err := s.reserveConsole(ctx)
	if err != nil {
		return nil, err
	}
	argv, err := resolve(ctx)
	if err != nil {
		cleanup()
		return nil, err
	}
	cmd, err := hostCommand(ctx, argv[0], argv[1:]...)
	if err != nil {
		cleanup()
		return nil, err
	}
	terminal, err := attach(cmd, cleanup, rows, cols)
	if err != nil {
		cleanup()
		return nil, err
	}
	return terminal, nil
}

func terminalSize(rows, cols uint16) *pty.Winsize {
	return &pty.Winsize{Rows: min(max(rows, 1), 500), Cols: min(max(cols, 1), 1000)}
}

func attach(cmd *exec.Cmd, cleanup func(), rows, cols uint16) (*Terminal, error) {
	// StartWithSize makes a new session, so cancellation can stop the
	// provider client and its helpers together without touching the guest.
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	f, err := pty.StartWithSize(cmd, terminalSize(rows, cols))
	if err != nil {
		return nil, fail("The provider console could not start. Check the server's terminal support.")
	}
	// Register with the poller so closing the socket can interrupt both
	// reads and a blocked paste into an unresponsive guest.
	fd, err := unix.FcntlInt(f.Fd(), unix.F_DUPFD_CLOEXEC, 0)
	_ = f.Close()
	if err != nil || unix.SetNonblock(fd, true) != nil {
		if err == nil {
			_ = unix.Close(fd)
		}
		_ = cmd.Cancel()
		_ = cmd.Wait()
		return nil, errUnavailable
	}
	t := &Terminal{file: os.NewFile(uintptr(fd), "vm-console"), cancel: cleanup, done: make(chan struct{})}
	go func() {
		defer close(t.done)
		_ = cmd.Wait()
	}()
	return t, nil
}

func (t *Terminal) Read(p []byte) (int, error)  { return t.file.Read(p) }
func (t *Terminal) Write(p []byte) (int, error) { return t.file.Write(p) }
func (t *Terminal) Resize(rows, cols uint16) error {
	// Calling File.Fd here would put a pollable descriptor back into
	// blocking mode and could leave Close waiting on an idle guest.
	raw, err := t.file.SyscallConn()
	if err != nil {
		return err
	}
	size := terminalSize(rows, cols)
	var resizeErr error
	if err := raw.Control(func(fd uintptr) {
		resizeErr = unix.IoctlSetWinsize(int(fd), unix.TIOCSWINSZ, &unix.Winsize{Row: size.Rows, Col: size.Cols})
	}); err != nil {
		return err
	}
	return resizeErr
}

func (t *Terminal) Close() {
	t.once.Do(func() {
		t.cancel()
		_ = t.file.Close()
		<-t.done
	})
}

func (s *Service) reserveConsole(ctx context.Context) (context.Context, func(), error) {
	select {
	case s.consoles <- struct{}{}:
	default:
		return nil, nil, fail("All VM consoles are in use. Close one before connecting again.")
	}
	ctx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(s.lifetime, cancel)
	return ctx, func() { stop(); cancel(); <-s.consoles }, nil
}

type scopedKeyConsole struct {
	Console
	release func()
	once    sync.Once
}

func (c *scopedKeyConsole) Close() {
	c.once.Do(func() {
		c.release()
		c.Console.Close()
	})
}

func (s *Service) connectKey(ctx context.Context, detail func(context.Context, string, string) (Machine, error), name, id string, conn Connection, rows, cols uint16) (Console, error) {
	if !sshUser.MatchString(conn.User) || conn.Address == "" || conn.Key == nil {
		return nil, errInvalid
	}
	ctx, cleanup, err := s.reserveConsole(ctx)
	if err != nil {
		return nil, err
	}
	m, err := detail(ctx, name, id)
	if err != nil {
		cleanup()
		return nil, err
	}
	// A pasted key never goes to an address typed by the browser alone.
	if m.State != "running" || !slices.Contains(m.KeySSH, conn.Address) {
		cleanup()
		return nil, errConflict
	}
	if m.TargetToken == "" || conn.TargetToken != m.TargetToken {
		cleanup()
		return nil, errConflict
	}
	if !conn.allowed(ctx) {
		cleanup()
		return nil, errSession
	}
	term, err := openKeyConsole(ctx, conn.Address, conn.User, *conn.Key, rows, cols)
	if err != nil {
		cleanup()
		return nil, publicError(err)
	}
	return &scopedKeyConsole{Console: term, release: cleanup}, nil
}
