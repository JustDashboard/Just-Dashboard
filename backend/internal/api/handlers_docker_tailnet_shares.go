package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfcfg"
	"github.com/Wayy01/Just-Dashboard/backend/internal/tailnetshare"
	"github.com/go-chi/chi/v5"
)

// A container port published on 127.0.0.1, opened from another machine over
// Tailscale (internal/tailnetshare). Reading the shares is anybody's, as the
// container list is; making or removing one writes the host's proxy and its
// tailscale serve config, so it is an administrator's, as the Proxy page is.

func (s *Server) initTailnetShares() {
	if s.Cfg.AgentMode || s.modules.docker == nil || s.modules.proxy == nil {
		return
	}
	s.modules.tailnetShares = tailnetshare.New(tailnetshare.Options{
		DB:         s.Store.DB,
		Tailnet:    &shareTailnet{serve: selfcfg.NewTailnetServe()},
		Front:      s.modules.proxy,
		Containers: s.modules.docker,
		Refuse:     s.refuseTailnetShare,
		Log:        s.Log,
	})
}

// refuseTailnetShare keeps the dashboard's own stack and its tailnet gate
// off the tailnet: the dashboard is reached by its own address, and a share
// of its frontend or API would be a second door beside Caddy's.
func (s *Server) refuseTailnetShare(c dockerx.Container) error {
	if c.Labels[proxysvc.TailnetGateLabel] == "true" {
		return errors.New("the dashboard's tailnet gate is not shared")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	// A deployment that keeps visitors out at its front — a password on a
	// domain, or a tailnet address for named people only — is not shared:
	// the share's front forwards to the container itself, past that check.
	// Asked on every pass of the follower too, so a share made before the
	// rule was added comes off the tailnet once a release with it goes live.
	if c.Labels["io.just-dashboard.managed"] == "true" && s.modules.deployRuns != nil {
		if id, err := strconv.ParseInt(c.Labels["io.just-dashboard.environment-id"], 10, 64); err == nil && id > 0 {
			rule, err := s.modules.deployRuns.LiveAccessRule(ctx, id)
			if err != nil {
				return errors.New("whether this deployment keeps visitors out could not be read, so it is not shared")
			}
			if rule != "" {
				return errors.New(rule)
			}
		}
	}
	if s.modules.selfUpdate == nil || c.ComposeStack == "" {
		return nil
	}
	if loc, err := s.modules.selfUpdate.Location(ctx); err == nil && loc.Project != "" && c.ComposeStack == loc.Project {
		return errors.New("the dashboard's own containers are reached by the dashboard's address, not shared on the tailnet")
	}
	return nil
}

func (s *Server) mountTailnetShareRoutes(r chi.Router) {
	r.Method(http.MethodGet, "/tailnet-shares", s.handle(s.handleTailnetShares))
	r.Group(func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
		r.Method(http.MethodPost, "/tailnet-shares", s.handle(s.handleTailnetShareCreate))
		r.Method(http.MethodDelete, "/tailnet-shares/{id}", s.handle(s.handleTailnetShareDelete))
	})
}

type tailnetSharesView struct {
	Status tailnetshare.Status  `json:"status"`
	Shares []tailnetshare.Share `json:"shares"`
}

func (s *Server) handleTailnetShares(w http.ResponseWriter, r *http.Request) error {
	if s.modules.tailnetShares == nil {
		httpx.JSON(w, http.StatusOK, tailnetSharesView{
			Status: tailnetshare.Status{Detail: "Sharing a port on the tailnet needs Docker and the proxy, which this dashboard does not have."},
			Shares: []tailnetshare.Share{},
		})
		return nil
	}
	shares, err := s.modules.tailnetShares.List(r.Context())
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, tailnetSharesView{Status: s.modules.tailnetShares.Status(r.Context()), Shares: shares})
	return nil
}

func (s *Server) handleTailnetShareCreate(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		ContainerID string `json:"containerId"`
		HostPort    int    `json:"hostPort"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if s.modules.tailnetShares == nil {
		return httpx.Err(http.StatusServiceUnavailable, "tailnet_unavailable", "Sharing a port on the tailnet needs Docker and the proxy.")
	}
	share, err := s.modules.tailnetShares.Share(r.Context(), req.ContainerID, req.HostPort, actor(r))
	target := share.ContainerName
	if target == "" {
		target = req.ContainerID
	}
	detail := map[string]any{"containerId": req.ContainerID, "hostPort": req.HostPort}
	if share.ID != 0 {
		detail["port"], detail["url"] = share.Port, share.URL
	}
	httpx.SetAudit(r, "docker.tailnet.share", target, detail)
	if err != nil {
		return tailnetShareErr(err)
	}
	httpx.JSON(w, http.StatusOK, share)
	return nil
}

func (s *Server) handleTailnetShareDelete(w http.ResponseWriter, r *http.Request) error {
	id, err := strconv.ParseInt(httpx.URLParam(r, "id"), 10, 64)
	if err != nil || id < 1 {
		return httpx.BadRequest("a share is named by its number")
	}
	if s.modules.tailnetShares == nil {
		return httpx.Err(http.StatusNotFound, "not_found", "no such shared port")
	}
	share, err := s.modules.tailnetShares.Unshare(r.Context(), id)
	httpx.SetAudit(r, "docker.tailnet.unshare", share.ContainerName, map[string]any{"id": id, "port": share.Port})
	if err != nil {
		return tailnetShareErr(err)
	}
	httpx.NoContent(w)
	return nil
}

func tailnetShareErr(err error) error {
	var unavailable tailnetshare.UnavailableError
	var refused tailnetshare.RefusedError
	switch {
	case errors.As(err, &unavailable):
		return httpx.Err(http.StatusConflict, "tailnet_unavailable", unavailable.Error())
	case errors.As(err, &refused):
		return httpx.Err(http.StatusForbidden, "tailnet_share_refused", refused.Error())
	case errors.Is(err, tailnetshare.ErrNotLoopback):
		return httpx.Err(http.StatusUnprocessableEntity, "not_loopback", "That port is not published on 127.0.0.1 by a running container.")
	case errors.Is(err, tailnetshare.ErrNotFound):
		return httpx.Err(http.StatusNotFound, "not_found", "no such shared port")
	case errors.Is(err, tailnetshare.ErrExhausted):
		return httpx.Err(http.StatusConflict, "tailnet_ports_exhausted", err.Error())
	case errors.Is(err, selfcfg.ErrTailnetPortTaken):
		return httpx.Err(http.StatusConflict, "tailnet_port_taken", err.Error())
	}
	return httpx.Err(http.StatusBadGateway, "tailnet_share_failed", err.Error())
}

// shareTailnet adapts selfcfg's `tailscale serve` driver to a share's needs.
// Status is asked on every read of the shares, which the Docker pages poll,
// so the answer is kept for a few seconds rather than running the CLI each
// time.
type shareTailnet struct {
	serve *selfcfg.TailnetServe

	mu      sync.Mutex
	status  tailnetshare.Status
	checked time.Time
}

const shareStatusTTL = 15 * time.Second

func (t *shareTailnet) Status(ctx context.Context) tailnetshare.Status {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !t.checked.IsZero() && time.Since(t.checked) < shareStatusTTL {
		return t.status
	}
	id := selfcfg.DetectTailscale(ctx)
	t.status = tailnetshare.Status{Available: id.Usable(), Detail: id.Detail, Hostname: id.Hostname, HTTPS: id.HTTPSEnabled}
	if !t.status.Available && t.status.Detail == "" {
		t.status.Detail = "Tailscale is not signed in on this host."
	}
	t.checked = time.Now()
	return t.status
}

func (t *shareTailnet) Publish(ctx context.Context, port, upstream, previous int) (string, error) {
	return t.serve.Publish(ctx, port, upstream, previous)
}

func (t *shareTailnet) Withdraw(ctx context.Context, port int) error {
	return t.serve.Withdraw(ctx, port)
}

func (t *shareTailnet) Served(ctx context.Context) (map[int]int, error) {
	// A host without the client serves nothing; the follower then has
	// nothing to withdraw and every share reads as off the tailnet.
	if !hostexec.Available("tailscale") {
		return map[int]int{}, nil
	}
	entries, err := t.serve.Served(ctx)
	if err != nil {
		return nil, err
	}
	ports := make(map[int]int, len(entries))
	for port, entry := range entries {
		ports[port] = entry.LoopbackUpstream()
	}
	return ports, nil
}
