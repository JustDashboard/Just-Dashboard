package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

const (
	hostHeartbeatKey      = "host_alerts.heartbeat"
	hostHeartbeatInterval = time.Minute
)

// The monitor owns the deadline and the notification channels. A local
// alert could never tell anyone about the loss of this whole machine.
type hostHeartbeat struct {
	store   *store.Store
	sealer  *auth.Sealer
	send    func(context.Context, string) string
	changed chan struct{}

	// Only one ping at a time. Changes can still cancel it and discard
	// its result, and reading Alerts never waits for a network response.
	sending  sync.Mutex
	mu       sync.Mutex
	cancel   context.CancelFunc
	revision uint64
	result   heartbeatResult
}

type hostHeartbeatConfig struct {
	URL     string `json:"url"`
	Enabled bool   `json:"enabled"`
}

type heartbeatResult struct {
	LastAttempt *time.Time `json:"lastAttempt,omitempty"`
	LastSuccess *time.Time `json:"lastSuccess,omitempty"`
	Error       string     `json:"error,omitempty"`
}

type hostHeartbeatView struct {
	Configured      bool `json:"configured"`
	Enabled         bool `json:"enabled"`
	IntervalSeconds int  `json:"intervalSeconds"`
	heartbeatResult
}

func (s *Server) newHostHeartbeat() *hostHeartbeat {
	return &hostHeartbeat{store: s.Store, sealer: s.Sealer, send: sendHostHeartbeat, changed: make(chan struct{}, 1)}
}

func validHeartbeatURL(raw string) bool {
	u, err := hublink.ParsePublicSiteURL(raw)
	return err == nil && u.Scheme == "https" && !strings.HasSuffix(u.Host, ":") && (u.Port() == "" || u.Port() == "443")
}

// readLocked returns only a redacted status alongside the private setting.
// A lost key must never look like a healthy monitor or prevent replacing it.
func (h *hostHeartbeat) readLocked(ctx context.Context) (hostHeartbeatConfig, hostHeartbeatView) {
	v := hostHeartbeatView{IntervalSeconds: int(hostHeartbeatInterval / time.Second)}
	sealed, _, err := h.store.Setting(ctx, hostHeartbeatKey)
	if err != nil {
		v.Error = "Could not load the heartbeat settings."
		return hostHeartbeatConfig{}, v
	}
	if sealed == "" {
		return hostHeartbeatConfig{}, v
	}
	v.Configured = true
	plain, err := h.sealer.Open(sealed)
	var cfg hostHeartbeatConfig
	if err != nil || json.Unmarshal([]byte(plain), &cfg) != nil || !validHeartbeatURL(cfg.URL) {
		v.Error = "The saved heartbeat could not be read. Replace or remove it."
		return hostHeartbeatConfig{}, v
	}
	v.Enabled = cfg.Enabled
	v.heartbeatResult = h.result
	return cfg, v
}

func (h *hostHeartbeat) view(ctx context.Context) hostHeartbeatView {
	h.mu.Lock()
	defer h.mu.Unlock()
	_, v := h.readLocked(ctx)
	return v
}

func (h *hostHeartbeat) save(ctx context.Context, next *hostHeartbeatConfig) (hostHeartbeatView, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	var sealed string
	if next != nil {
		if next.URL == "" {
			current, _ := h.readLocked(ctx)
			next.URL = current.URL
		}
		if !validHeartbeatURL(next.URL) {
			return hostHeartbeatView{}, httpx.BadRequest("Enter the monitor’s public HTTPS ping URL on port 443 without a username, password or fragment.")
		}
		data, err := json.Marshal(next)
		if err != nil {
			return hostHeartbeatView{}, httpx.Internal(err)
		}
		sealed, err = h.sealer.Seal(string(data))
		if err != nil {
			return hostHeartbeatView{}, httpx.Internal(err)
		}
	}
	if err := h.store.SetSetting(ctx, hostHeartbeatKey, sealed); err != nil {
		return hostHeartbeatView{}, httpx.Internal(err)
	}
	h.revision++
	if h.cancel != nil {
		h.cancel()
	}
	h.result = heartbeatResult{}
	if next != nil && next.Enabled {
		select {
		case h.changed <- struct{}{}:
		default:
		}
	}
	_, v := h.readLocked(ctx)
	return v, nil
}

func (h *hostHeartbeat) run(ctx context.Context) {
	h.schedule(ctx, hostHeartbeatInterval)
}

func (h *hostHeartbeat) schedule(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		h.ping(ctx, false)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-h.changed:
			ticker.Reset(interval)
		}
	}
}

// An older destination can never turn a
// new one green, even if the old monitor answered while it was being removed.
func (h *hostHeartbeat) ping(ctx context.Context, manual bool) (hostHeartbeatView, error) {
	if manual {
		if !h.sending.TryLock() {
			return hostHeartbeatView{}, httpx.Err(http.StatusConflict, "heartbeat_busy", "A heartbeat is already on its way.")
		}
	} else {
		h.sending.Lock()
	}
	defer h.sending.Unlock()
	h.mu.Lock()
	// A save racing startup or a tick is already reflected in this read.
	if !manual {
		select {
		case <-h.changed:
		default:
		}
	}
	cfg, v := h.readLocked(ctx)
	if !cfg.Enabled {
		h.mu.Unlock()
		return v, httpx.Err(http.StatusConflict, "heartbeat_disabled", "Set up and enable the heartbeat first.")
	}
	sendCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	h.cancel = cancel
	revision := h.revision
	h.mu.Unlock()

	attempt := time.Now().UTC()
	failure := h.send(sendCtx, cfg.URL)
	h.mu.Lock()
	defer h.mu.Unlock()
	h.cancel = nil
	if revision != h.revision {
		return hostHeartbeatView{}, httpx.Err(http.StatusConflict, "heartbeat_changed", "The heartbeat changed during the ping.")
	}
	h.result.LastAttempt = &attempt
	h.result.Error = failure
	if failure == "" {
		h.result.LastSuccess = &attempt
	}
	v.heartbeatResult = h.result
	return v, nil
}

func sendHostHeartbeat(ctx context.Context, raw string) string {
	tr := heartbeatTransportFor(ctx, newHubSiteCheckHost())
	defer tr.CloseIdleConnections()
	return pingHostMonitor(ctx, raw, tr)
}

// One unreachable address, for example an IPv6 route that drops packets,
// must leave time for another checked answer within the ping's deadline.
type heartbeatNetwork struct{ hublink.SiteCheckHost }

func (h heartbeatNetwork) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	attempt, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	return h.SiteCheckHost.DialContext(attempt, network, address)
}

func heartbeatTransportFor(ctx context.Context, host hublink.SiteCheckHost) *http.Transport {
	// Capture the deadline explicitly. Transport may otherwise detach
	// the dial from the request and continue after a pause or deletion.
	return &http.Transport{
		DisableKeepAlives:      true,
		TLSHandshakeTimeout:    10 * time.Second,
		DisableCompression:     true,
		MaxResponseHeaderBytes: 32 << 10,
		DialContext: func(_ context.Context, _, addr string) (net.Conn, error) {
			return hublink.DialPublicSite(ctx, heartbeatNetwork{host}, addr)
		},
	}
}

// RoundTrip follows no redirects. Even an error from net/http may contain
// the entire URL, so only fixed messages and a numeric status leave here.
func pingHostMonitor(ctx context.Context, raw string, tr http.RoundTripper) string {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil || !validHeartbeatURL(raw) {
		return "The saved heartbeat URL is invalid."
	}
	req.Header.Set("User-Agent", "Just-Dashboard-Heartbeat")
	res, err := tr.RoundTrip(req)
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return "The monitor did not answer within 10 seconds."
		}
		return "Could not reach the monitor. Check its public HTTPS address and certificate."
	}
	res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Sprintf("The monitor returned HTTP %d. Check the ping URL.", res.StatusCode)
	}
	return ""
}
