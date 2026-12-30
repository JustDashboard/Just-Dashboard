package api

import (
	"context"
	"net/http"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	"github.com/Wayy01/Just-Dashboard/backend/internal/vms"
	"github.com/go-chi/chi/v5"
)

// The browser speaks RFB over binary WebSocket frames. The only upstream
// is a new anonymous socket passed to the reviewed Libvirt domain. No
// destination, display number or password travels in the URL.
func (s *Server) handleVirtualMachineDisplay(w http.ResponseWriter, r *http.Request) error {
	if !s.Cfg.TerminalEnable {
		return httpx.Err(http.StatusServiceUnavailable, "terminal_disabled", "The web terminal is disabled on this server.")
	}
	if !s.WS.SameSite(r) {
		return httpx.Err(http.StatusForbidden, "origin_not_allowed", "Open the display from the dashboard.")
	}
	q := r.URL.Query()
	if len(q) != 1 || len(q["targetToken"]) != 1 || len(q.Get("targetToken")) != 43 {
		return httpx.BadRequest("Refresh the machine before opening its display.")
	}
	id := chi.URLParam(r, "id")
	target := "libvirt/" + id
	check := s.vmSocketAccess(r, "libvirt", id)
	opts := vms.Connection{TargetToken: q.Get("targetToken"), Authorize: func(ctx context.Context) bool {
		_, ok := check(ctx)
		return ok
	}}
	conn, err := s.WS.UpgradeProtocol(w, r, "binary")
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	go conn.Keepalive(ctx)
	go s.watchVMAccess(ctx, cancel, check)
	input := &vmInput{frames: make(chan vmFrame, 64), binaryOnly: true}
	go input.read(ctx, cancel, conn)

	screen, err := s.modules.vms.OpenDisplay(ctx, "libvirt", id, opts)
	if err == nil && !opts.Authorize(ctx) {
		screen.Close()
		err = errVMConsoleGrant
	}
	if err != nil {
		entry := httpx.AuditEntry(r)
		entry.Action, entry.Target, entry.Status = "vm.display.refused", target, http.StatusConflict
		entry.Detail = audit.Detail(map[string]string{"code": vms.ErrorCode(err)})
		s.Audit.Record(context.WithoutCancel(ctx), entry)
		// A text error would be interpreted as part of the VNC handshake.
		return nil
	}
	s.recordAudit(r, "vm.display.open", target, nil)
	defer s.recordAudit(r, "vm.display.close", target, nil)
	defer screen.Close()
	stop := context.AfterFunc(ctx, func() { screen.Close() })
	defer stop()
	go func() {
		defer safego.Recover(s.Log, "VM display output")
		defer cancel()
		buf := make([]byte, 32<<10)
		for {
			n, err := screen.Read(buf)
			if n > 0 && (ctx.Err() != nil || conn.WriteBinary(buf[:n]) != nil) {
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
			if ctx.Err() != nil || screen.SetWriteDeadline(time.Now().Add(10*time.Second)) != nil {
				return nil
			}
			n, err := screen.Write(frame.data)
			input.queued.Add(-int64(len(frame.data)))
			if err != nil || n != len(frame.data) {
				return nil
			}
		}
	}
}
