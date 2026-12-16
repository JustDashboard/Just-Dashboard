package api

import (
	"net/http"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

func (s *Server) handleHostHeartbeatSave(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		URL     *string `json:"url"`
		Enabled *bool   `json:"enabled"`
	}
	if err := httpx.DecodeJSONWithin(r, &in, 16<<10); err != nil {
		return err
	}
	if in.Enabled == nil {
		return httpx.BadRequest("Choose whether to enable the heartbeat.")
	}
	cfg := hostHeartbeatConfig{Enabled: *in.Enabled}
	if in.URL != nil {
		cfg.URL = strings.TrimSpace(*in.URL)
		if cfg.URL == "" {
			return httpx.BadRequest("Enter the monitor’s HTTPS ping URL.")
		}
	}
	httpx.SetAudit(r, "host.alerts.heartbeat.save", "", map[string]bool{"enabled": cfg.Enabled, "replace": in.URL != nil})
	v, err := s.modules.hostHeartbeat.save(r.Context(), &cfg)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, v)
	return nil
}

func (s *Server) handleHostHeartbeatDelete(w http.ResponseWriter, r *http.Request) error {
	httpx.SetAudit(r, "host.alerts.heartbeat.delete", "", nil)
	v, err := s.modules.hostHeartbeat.save(r.Context(), nil)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, v)
	return nil
}

func (s *Server) handleHostHeartbeatTest(w http.ResponseWriter, r *http.Request) error {
	httpx.SetAudit(r, "host.alerts.heartbeat.test", "", nil)
	v, err := s.modules.hostHeartbeat.ping(r.Context(), true)
	if err != nil {
		return err
	}
	if v.Error != "" {
		httpx.AuditFailed(r)
	}
	httpx.JSON(w, http.StatusOK, v)
	return nil
}
