package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Wayy01/Just-Dashboard/backend/internal/vms"
)

type vmEcho struct {
	closed chan struct{}
	once   sync.Once
	writes chan string
	output chan string
	resize chan [2]uint16
	block  bool
}

func newVMEcho() *vmEcho {
	return &vmEcho{closed: make(chan struct{}), writes: make(chan string, 5), output: make(chan string, 5), resize: make(chan [2]uint16, 5)}
}
func (e *vmEcho) Close() { e.once.Do(func() { close(e.closed) }) }
func (e *vmEcho) Read(buf []byte) (int, error) {
	select {
	case data := <-e.output:
		return copy(buf, data), nil
	case <-e.closed:
		return 0, io.EOF
	}
}
func (e *vmEcho) Write(buf []byte) (int, error) {
	select {
	case e.writes <- string(buf):
	case <-e.closed:
		return 0, io.ErrClosedPipe
	}
	if e.block {
		<-e.closed
		return 0, io.ErrClosedPipe
	}
	select {
	case e.output <- string(buf):
		return len(buf), nil
	case <-e.closed:
		return 0, io.ErrClosedPipe
	}
}
func (e *vmEcho) Resize(rows, cols uint16) error {
	select {
	case e.resize <- [2]uint16{rows, cols}:
		return nil
	case <-e.closed:
		return io.ErrClosedPipe
	}
}

const vmConsoleURL = "/api/v1/vms/fixture/guest/console?targetToken=reviewed"
const vmKeyURL = vmConsoleURL + "&user=ubuntu&address=192.0.2.3&auth=key"
const vmKeyMessage = `{"type":"vm-login-key","key":{"privateKey":"dummy-test-key","passphrase":"ephemeral-test-word","fingerprint":"SHA256:test"}}`

func dialVMConsole(t *testing.T, srv *httptest.Server, c *client, path string) *websocket.Conn {
	t.Helper()
	host := strings.TrimPrefix(srv.URL, "http")
	ws, resp, err := websocket.DefaultDialer.Dial("ws"+host+path, http.Header{"Cookie": {c.cookie}, "Origin": {"https" + host}})
	if err != nil {
		if resp != nil {
			data, _ := io.ReadAll(resp.Body)
			res := resp.Status
			resp.Body.Close()
			t.Fatalf("open console: %s %s", res, data)
		}
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.Close() })
	_ = ws.SetReadDeadline(time.Now().Add(8 * time.Second))
	return ws
}

func sendVMFrame(t *testing.T, ws *websocket.Conn, kind int, body string) {
	t.Helper()
	if err := ws.WriteMessage(kind, []byte(body)); err != nil {
		t.Fatal(err)
	}
}
func readVMFrame(t *testing.T, ws *websocket.Conn, kind int, body string) {
	t.Helper()
	got, data, err := ws.ReadMessage()
	if err != nil || got != kind || !strings.Contains(string(data), body) {
		t.Fatalf("unexpected console response %d: %q %v", got, data, err)
	}
}
func expectVMEvent[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case got := <-ch:
		return got
	case <-time.After(5 * time.Second):
		t.Fatal("VM event timed out")
		var zero T
		return zero
	}
}

func TestVMConsoleLoginAndLifetime(t *testing.T) {
	c, s, manager := newVMClient(t)
	s.Cfg.TerminalEnable = true
	echo := newVMEcho()
	login := make(chan bool, 1)
	manager.connect = func(ctx context.Context, opts vms.Connection) (vms.Console, error) {
		login <- opts.User == "ubuntu" && opts.TargetToken == "reviewed" && opts.Key != nil && opts.Key.PrivateKey == "dummy-test-key" && opts.Key.Passphrase == "ephemeral-test-word" && opts.Authorize(ctx)
		return echo, nil
	}
	server := httptest.NewServer(c.h)
	defer server.Close()
	ws := dialVMConsole(t, server, c, vmKeyURL)
	readVMFrame(t, ws, websocket.TextMessage, "vm-login-key")
	sendVMFrame(t, ws, websocket.TextMessage, `{"type":"resize","rows":24,"cols":80}`)
	sendVMFrame(t, ws, websocket.TextMessage, vmKeyMessage)
	if !expectVMEvent(t, login) {
		t.Fatal("SSH challenge did not reach the intended session")
	}
	sendVMFrame(t, ws, websocket.TextMessage, `{"type":"resize","rows":40,"cols":120}`)
	if got := expectVMEvent(t, echo.resize); got != [2]uint16{40, 120} {
		t.Fatal("bad resize", got)
	}
	sendVMFrame(t, ws, websocket.TextMessage, `{"type":"resize","rows":0,"cols":1}`)
	readVMFrame(t, ws, websocket.TextMessage, "resize")
	sendVMFrame(t, ws, websocket.TextMessage, vmKeyMessage)
	readVMFrame(t, ws, websocket.TextMessage, "resize")
	sendVMFrame(t, ws, websocket.BinaryMessage, "private-guest-typed-data")
	if got := expectVMEvent(t, echo.writes); got != "private-guest-typed-data" {
		t.Fatal("a control frame reached the PTY")
	}
	readVMFrame(t, ws, websocket.BinaryMessage, "private-guest-typed-data")
	ws.Close()
	expectVMEvent(t, echo.closed)
	waitForVMAudit(t, s, "vm.console.close")
	if auditCount(t, s, "action='vm.console.open' AND target='fixture/guest' AND detail LIKE '%ssh-key%'") != 1 {
		t.Fatal("console did not record the open")
	}
	assertVMConsolePrivacy(t, s)
}

func waitForVMAudit(t *testing.T, s *Server, action string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if auditCount(t, s, "action=?", action) > 0 {
			return
		}
		time.Sleep(time.Millisecond * 10)
	}
	t.Fatal("missing console audit", action)
}
func assertVMConsolePrivacy(t *testing.T, s *Server) {
	t.Helper()
	for _, private := range []string{"private-guest-typed-data", "dummy-test-key", "ephemeral-test-word"} {
		if auditCount(t, s, "detail LIKE ? OR target LIKE ? OR path LIKE ?", "%"+private+"%", "%"+private+"%", "%"+private+"%") != 0 {
			t.Fatal("console contents reached audit")
		}
	}
}

func TestVMConsoleRefusesUnexpectedSecretsAndMultipassOptIn(t *testing.T) {
	c, s, manager := newVMClient(t)
	s.Cfg.TerminalEnable = true
	calls := make(chan struct{}, 4)
	manager.connect = func(ctx context.Context, opts vms.Connection) (vms.Console, error) {
		calls <- struct{}{}
		return nil, errVMLogin
	}
	srv := httptest.NewServer(c.h)
	defer srv.Close()
	for _, msg := range []struct {
		kind int
		body string
	}{
		{websocket.BinaryMessage, "private-guest-typed-data"}, {websocket.TextMessage, vmKeyMessage + "{}"}, {websocket.TextMessage, `{"type":"vm-login-key","key":{"privateKey":"dummy-test-key"}}`},
	} {
		ws := dialVMConsole(t, srv, c, vmKeyURL)
		readVMFrame(t, ws, websocket.TextMessage, "vm-login-key")
		sendVMFrame(t, ws, msg.kind, msg.body)
		readVMFrame(t, ws, websocket.TextMessage, "fingerprint")
		ws.Close()
	}
	if len(calls) != 0 || auditCount(t, s, "action='vm.console.refused' AND success=0") != 3 {
		t.Fatal("invalid challenge accepted or not audited")
	}
	assertVMConsolePrivacy(t, s)
	const native = "/api/v1/vms/multipass/worker/console?targetToken=reviewed"
	host := strings.TrimPrefix(srv.URL, "http")
	_, resp, err := websocket.DefaultDialer.Dial("ws"+host+native, http.Header{"Cookie": {c.cookie}, "Origin": {"https" + host}})
	if err == nil || resp == nil || resp.StatusCode != 403 {
		t.Fatal("implicit start without opt-in", err)
	}
	resp.Body.Close()
	_, resp, err = websocket.DefaultDialer.Dial("ws"+host+native+"&allowStart=typo", http.Header{"Cookie": {c.cookie}, "Origin": {"https" + host}})
	if err == nil || resp == nil || resp.StatusCode != http.StatusBadRequest {
		t.Fatal("malformed start consent was not rejected", err)
	}
	resp.Body.Close()
	ws := dialVMConsole(t, srv, c, native+"&allowStart=1")
	readVMFrame(t, ws, websocket.TextMessage, "fingerprint")
	if len(calls) != 1 || auditCount(t, s, "action='vm.console.refused' AND detail LIKE '%multipass-exec-allow-start%'") != 1 {
		t.Fatal("Multipass opt-in not recorded")
	}
}

func TestVMConsoleDisconnectCancelsProviderLookup(t *testing.T) {
	c, s, manager := newVMClient(t)
	s.Cfg.TerminalEnable = true
	lookup, ended := make(chan struct{}), make(chan struct{})
	manager.connect = func(ctx context.Context, opts vms.Connection) (vms.Console, error) {
		close(lookup)
		select {
		case <-ctx.Done():
			close(ended)
		case <-time.After(10 * time.Second):
		}
		return nil, errors.New("lookup cancelled")
	}
	srv := httptest.NewServer(c.h)
	defer srv.Close()
	ws := dialVMConsole(t, srv, c, vmKeyURL)
	readVMFrame(t, ws, websocket.TextMessage, "vm-login-key")
	sendVMFrame(t, ws, websocket.TextMessage, vmKeyMessage)
	expectVMEvent(t, lookup)
	ws.Close()
	expectVMEvent(t, ended)
	waitForVMAudit(t, s, "vm.console.refused")
	if auditCount(t, s, "action='vm.console.open'") != 0 {
		t.Fatal("abandoned login reached a shell")
	}
	assertVMConsolePrivacy(t, s)
}

func TestVMConsoleRevokedDuringLoginDiscardsBufferedInput(t *testing.T) {
	c, s, manager := newVMClient(t)
	s.Cfg.TerminalEnable = true
	sess, _ := vmLogin(t, s, c)
	entered, resume := make(chan struct{}), make(chan struct{})
	permitted := make(chan bool, 1)
	echo := newVMEcho()
	manager.connect = func(ctx context.Context, opts vms.Connection) (vms.Console, error) {
		close(entered)
		select {
		case <-ctx.Done():
		case <-resume:
		}
		permitted <- opts.Authorize(ctx)
		// Simulate an uninterruptible external login finishing after logout.
		return echo, nil
	}
	srv := httptest.NewServer(c.h)
	defer srv.Close()
	ws := dialVMConsole(t, srv, c, vmConsoleURL)
	expectVMEvent(t, entered)
	sendVMFrame(t, ws, websocket.BinaryMessage, "private-guest-typed-data")
	if err := s.Auth.RevokeSession(t.Context(), sess.ID); err != nil {
		t.Fatal(err)
	}
	close(resume)
	if expectVMEvent(t, permitted) {
		t.Fatal("revoked account allowed to attach")
	}
	expectVMEvent(t, echo.closed)
	waitForVMAudit(t, s, "vm.console.refused")
	if len(echo.writes) != 0 || auditCount(t, s, "action='vm.console.open'") != 0 {
		t.Fatal("revoked actor reached the PTY")
	}
	assertVMConsolePrivacy(t, s)
}

func TestVMConsoleDisconnectUnblocksPaste(t *testing.T) {
	c, s, manager := newVMClient(t)
	s.Cfg.TerminalEnable = true
	echo := newVMEcho()
	echo.block = true
	manager.connect = func(context.Context, vms.Connection) (vms.Console, error) { return echo, nil }
	srv := httptest.NewServer(c.h)
	defer srv.Close()
	ws := dialVMConsole(t, srv, c, vmConsoleURL)
	sendVMFrame(t, ws, websocket.BinaryMessage, "private-guest-typed-data")
	expectVMEvent(t, echo.writes)
	ws.Close()
	expectVMEvent(t, echo.closed)
	waitForVMAudit(t, s, "vm.console.close")
	assertVMConsolePrivacy(t, s)
}
