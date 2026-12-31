package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	"github.com/Wayy01/Just-Dashboard/backend/internal/vms"
	"github.com/Wayy01/Just-Dashboard/backend/internal/wsx"
	"github.com/go-chi/chi/v5"
	"github.com/gorilla/websocket"
)

// Opening a shell is a GET only for the WebSocket handshake. Do not even
// start the provider client until the browser's origin and upgrade passed.
func (s *Server) handleVirtualMachineConsole(w http.ResponseWriter, r *http.Request) error {
	if !s.Cfg.TerminalEnable {
		return httpx.Err(http.StatusServiceUnavailable, "terminal_disabled", "The web terminal is disabled on this server.")
	}
	if !s.WS.SameSite(r) {
		return httpx.Err(http.StatusForbidden, "origin_not_allowed", "Open the console from the dashboard.")
	}
	params := httpx.Query(r)
	rows, cols := params.Int("rows", 24, 1, 500), params.Int("cols", 80, 1, 1000)
	allowStart := params.Bool("allowStart")
	if err := params.Err(); err != nil {
		return err
	}
	q := r.URL.Query()
	provider, id := chi.URLParam(r, "provider"), chi.URLParam(r, "id")
	opts := vms.Connection{TargetToken: q.Get("targetToken"), Address: q.Get("address"), User: q.Get("user")}
	target := provider + "/" + id
	mode := "provider"
	if opts.Address != "" || opts.User != "" {
		mode = "ssh"
	}
	if authMode := q.Get("auth"); authMode != "" {
		if authMode != "key" || opts.Address == "" || opts.User == "" {
			return httpx.BadRequest("Choose a guest address and SSH username.")
		}
		if p := httpx.MustPrincipal(r); p.HubSession || p.Assistant {
			return httpx.ErrForbidden
		}
		mode = "ssh-key"
	}
	// Multipass exec can issue start if the instance stops between
	// discovery and attachment. Require the advertised opt-in and record it.
	if mode == "provider" && provider == "multipass" {
		if !allowStart || !httpx.MustPrincipal(r).Can(auth.CapServiceControl) {
			return httpx.ErrForbidden
		}
		mode = "multipass-exec-allow-start"
	}
	service, err := s.vmService(r, provider)
	if err != nil {
		return err
	}
	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	go conn.Keepalive(ctx)
	check := s.vmSocketAccess(r, provider, id)
	go s.watchVMAccess(ctx, cancel, check)
	opts.Authorize = func(ctx context.Context) bool {
		_, ok := check(ctx)
		return ok
	}
	var session vms.Console
	if mode == "ssh-key" {
		opts.Key, err = readVMLoginKey(conn)
		if err == nil && !opts.Authorize(ctx) {
			err = errVMConsoleGrant
		}
	}
	input := &vmInput{frames: make(chan vmFrame, 64)}
	if err == nil {
		// A hijacked HTTP request no longer sees a browser disconnect. Keep
		// reading during lookup, SSH negotiation and a blocked paste.
		go input.read(ctx, cancel, conn)
		session, err = service.Connect(ctx, provider, id, opts, uint16(rows), uint16(cols))
	}
	if opts.Key != nil {
		*opts.Key = vms.LoginKey{}
		opts.Key = nil
	}
	// A delayed handshake can cross a revocation after the pre-dial
	// check. Nothing buffered on the socket may reach that guest.
	if err == nil && !opts.Authorize(ctx) {
		session.Close()
		err = errVMConsoleGrant
	}
	if err != nil {
		entry := httpx.AuditEntry(r)
		entry.Action, entry.Target, entry.Status = "vm.console.refused", target, http.StatusConflict
		entry.Detail = audit.Detail(map[string]string{"mode": mode, "code": vms.ErrorCode(err)})
		s.Audit.Record(context.WithoutCancel(ctx), entry)
		_ = conn.SendError(err.Error())
		return nil
	}
	details := map[string]string{"mode": mode}
	if !s.modules.vmCloud.Supports(provider) {
		details["address"], details["user"] = opts.Address, opts.User
	}
	s.recordAudit(r, "vm.console.open", target, details)
	defer s.recordAudit(r, "vm.console.close", target, map[string]string{"mode": mode})
	defer session.Close()
	stop := context.AfterFunc(ctx, session.Close)
	defer stop()

	go func() {
		defer safego.Recover(s.Log, "VM console output")
		defer cancel()
		buf := make([]byte, 16384)
		for {
			n, err := session.Read(buf)
			if n > 0 && conn.WriteBinary(buf[:n]) != nil {
				return
			}
			if err != nil {
				return
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return nil
		case frame := <-input.frames:
			if ctx.Err() != nil {
				return nil
			}
			if frame.kind == websocket.BinaryMessage {
				n, err := session.Write(frame.data)
				if err != nil || n != len(frame.data) {
					return nil
				}
			} else {
				var ctrl terminalControl
				if json.Unmarshal(frame.data, &ctrl) != nil || ctrl.Type != "resize" || ctrl.Rows < 1 || ctrl.Rows > 500 || ctrl.Cols < 1 || ctrl.Cols > 1000 {
					_ = conn.SendError("Expected a terminal resize message.")
				} else if err := session.Resize(ctrl.Rows, ctrl.Cols); err != nil {
					_ = conn.SendError("The guest console could not be resized.")
				}
			}
			input.queued.Add(-int64(len(frame.data)))
		}
	}
}

type vmFrame struct {
	kind int
	data []byte
}

type vmInput struct {
	binaryOnly bool
	frames     chan vmFrame
	queued     atomic.Int64
}

func (q *vmInput) read(ctx context.Context, cancel context.CancelFunc, conn *wsx.Conn) {
	defer safego.Recover(nil, "VM console input")
	defer cancel()
	for {
		kind, data, err := conn.ReadMessage()
		if err != nil || (q.binaryOnly && kind != websocket.BinaryMessage) {
			return
		}
		if q.queued.Add(int64(len(data))) <= 2<<20 {
			select {
			case q.frames <- vmFrame{kind, data}:
				continue
			case <-ctx.Done():
				return
			default:
			}
		}
		if !q.binaryOnly {
			_ = conn.SendError("The guest stopped accepting input. Reconnect and check the last command.")
		}
		return
	}
}

type vmSocketCheck func(context.Context) (time.Time, bool)

// Capture route values before the HTTP router recycles its context. An
// empty provider identifies a private cloud job, which requires admin
// access but does not require an interactive terminal or a live VM.
func (s *Server) vmSocketAccess(r *http.Request, provider, id string) vmSocketCheck {
	p := httpx.MustPrincipal(r)
	token, sessionID, owner := s.Authn.SessionToken(r), p.SessionID, p.UserID()
	cloud := provider != "" && s.modules.vmCloud.Supports(provider)
	nativeStart := provider == "multipass" && r.URL.Query().Get("address") == ""
	return func(ctx context.Context) (time.Time, bool) {
		sess, user, err := s.Auth.CheckSession(ctx, token)
		if err != nil || sess.ID != sessionID || user.ID != owner || !sess.TwoFAPassed || user.MustChangePW ||
			(provider != "" && !user.Role.Can(auth.CapTerminal)) ||
			(nativeStart && !user.Role.Can(auth.CapServiceControl)) ||
			((cloud || provider == "") && !user.Role.Can(auth.CapSystemAdmin)) {
			return time.Time{}, false
		}
		if cloud && !s.modules.vmCloud.For(owner).Current(ctx, provider, id) {
			return time.Time{}, false
		}
		return sess.ExpiresAt, ctx.Err() == nil
	}
}

func (s *Server) watchVMAccess(ctx context.Context, cancel context.CancelFunc, check vmSocketCheck) {
	defer safego.Recover(s.Log, "VM socket authorization")
	defer cancel()
	tick := time.NewTicker(s.hubSockets.interval())
	defer tick.Stop()
	for {
		expires, ok := check(ctx)
		if !ok {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Until(expires)):
			return
		case <-tick.C:
		}
	}
}

// This challenge is separate from PTY bytes. Never let keyboard input,
// reconnects or a URL carry a private key to a provider shell.
func readVMLoginKey(conn *wsx.Conn) (*vms.LoginKey, error) {
	timer := time.AfterFunc(15*time.Second, func() { _ = conn.Close() })
	defer timer.Stop()
	conn.SetReadLimit(64 << 10)
	defer conn.SetReadLimit(1 << 20)
	if err := conn.Send("vm-login-key", nil); err != nil {
		return nil, errVMLogin
	}
	for {
		kind, data, err := conn.ReadMessage()
		if err != nil || kind != websocket.TextMessage {
			return nil, errVMLogin
		}
		var ctrl terminalControl
		if json.Unmarshal(data, &ctrl) == nil && ctrl.Type == "resize" {
			continue
		}
		var message struct {
			Type string       `json:"type"`
			Key  vms.LoginKey `json:"key"`
		}
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.DisallowUnknownFields()
		if dec.Decode(&message) != nil || dec.Decode(new(any)) != io.EOF || message.Type != "vm-login-key" || message.Key.PrivateKey == "" || message.Key.Fingerprint == "" {
			clear(data)
			return nil, errVMLogin
		}
		clear(data)
		return &message.Key, nil
	}
}

var errVMLogin = errors.New("Enter a private key and the guest’s SSH host fingerprint to connect.")

var errVMConsoleGrant = errors.New("Your dashboard session no longer permits this console.")
