package api

import (
	"context"
	"io"
	"net"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/vms"
	"github.com/gorilla/websocket"
)

const displayTarget = "abc0123456789abc0123456789abc0123456789abcd"
const displayRoute = "vms/libvirt/guest/display"
const displayPath = displayRoute + "?targetToken=" + displayTarget

func TestVMDisplayRequiresAnEnabledSameSiteTerminalSession(t *testing.T) {
	c, s, _ := newVMClient(t)
	s.Cfg.TerminalEnable = false
	vmResponse(t, c, "GET", displayPath, "", 503)
	s.Cfg.TerminalEnable = true
	limited := &client{t: t, h: c.h, cookie: signInAs(t, s, "vm-operator", auth.RoleLimited)}
	vmResponse(t, limited, "GET", displayPath, "", 403)
	vmResponse(t, c, "GET", displayPath, "", 403, map[string]string{"Origin": "https://elsewhere.invalid"})
	vmResponse(t, c, "GET", displayPath, "", 403, map[string]string{"Origin": ""})
	srv := httptest.NewServer(c.h)
	defer srv.Close()
	for _, path := range []string{displayRoute, displayPath + "&port=5900", displayPath + "&address=localhost", displayPath + "&targetToken=" + displayTarget} {
		ws, resp, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/api/v1/"+path, map[string][]string{
			"Cookie": {c.cookie}, "Origin": {"https" + strings.TrimPrefix(srv.URL, "http")},
		})
		if ws != nil {
			ws.Close()
		}
		if resp != nil {
			resp.Body.Close()
		}
		if err == nil || resp == nil || resp.StatusCode != 400 {
			t.Fatalf("accepted invalid display selection: %s, %v", path, err)
		}
	}
}

func TestVMDisplayCarriesOnlyBinaryFramesAndClosesOnLogout(t *testing.T) {
	c, s, manager := newVMClient(t)
	s.Cfg.TerminalEnable = true
	s.hubSockets.every = 25 * time.Millisecond
	sess, _ := vmLogin(t, s, c)
	endpoint, guest := net.Pipe()
	defer guest.Close()
	defer endpoint.Close()
	ready := make(chan bool, 1)
	manager.display = func(ctx context.Context, p, id string, opts vms.Connection) (net.Conn, error) {
		ready <- p == "libvirt" && id == "guest" && opts.User == "" && opts.Address == "" && opts.Key == nil && opts.TargetToken == displayTarget && opts.Authorize(ctx)
		return endpoint, nil
	}
	srv := httptest.NewServer(c.h)
	defer srv.Close()
	ws := dialVMConsole(t, srv, c, "/api/v1/"+displayPath)
	if !expectVMEvent(t, ready) {
		t.Fatal("unverified display target")
	}
	_ = guest.SetDeadline(time.Now().Add(8 * time.Second))
	const greeting = "RFB 003.008\n"
	if _, err := guest.Write([]byte(greeting)); err != nil {
		t.Fatal(err)
	}
	readVMFrame(t, ws, websocket.BinaryMessage, greeting)
	const sample = "\x00private-guest-typed-data\xff\x00"
	sendVMFrame(t, ws, websocket.BinaryMessage, sample)
	buf := make([]byte, len(sample))
	if _, err := io.ReadFull(guest, buf); err != nil || string(buf) != sample {
		t.Fatalf("binary protocol was modified: %x %v", buf, err)
	}
	if err := s.Auth.RevokeSession(t.Context(), sess.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := guest.Read(buf); err != io.EOF {
		t.Fatalf("revoke failed to close the graphics socket: %v", err)
	}
	waitForVMAudit(t, s, "vm.display.close")
	if auditCount(t, s, "action='vm.display.open' AND success=1 AND target='libvirt/guest'") != 1 {
		t.Fatal("missing display audit")
	}
	assertVMConsolePrivacy(t, s)
}

func TestVMDisplayRejectsTextAndAbandonedHandshake(t *testing.T) {
	for _, abandon := range []bool{false, true} {
		c, s, manager := newVMClient(t)
		s.Cfg.TerminalEnable = true
		endpoint, guest := net.Pipe()
		defer endpoint.Close()
		defer guest.Close()
		entered := make(chan struct{})
		manager.display = func(ctx context.Context, _, _ string, opts vms.Connection) (net.Conn, error) {
			close(entered)
			if abandon {
				<-ctx.Done()
			}
			return endpoint, nil
		}
		srv := httptest.NewServer(c.h)
		defer srv.Close()
		ws := dialVMConsole(t, srv, c, "/api/v1/"+displayPath)
		expectVMEvent(t, entered)
		if abandon {
			ws.Close()
			waitForVMAudit(t, s, "vm.display.refused")
			if auditCount(t, s, "action='vm.display.open'") != 0 {
				t.Fatal("orphaned display opened")
			}
		} else {
			waitForVMAudit(t, s, "vm.display.open")
			sendVMFrame(t, ws, websocket.TextMessage, vmKeyMessage)
			waitForVMAudit(t, s, "vm.display.close")
		}
		_ = guest.SetReadDeadline(time.Now().Add(5 * time.Second))
		if _, err := guest.Read(make([]byte, 1)); err != io.EOF {
			t.Fatalf("expected closed connection with no input: %v", err)
		}
		assertVMConsolePrivacy(t, s)
	}
}
