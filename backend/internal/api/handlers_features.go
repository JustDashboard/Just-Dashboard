package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/config"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

const featuresKey = "dashboard.features"

// A default for the next account, separate from any person's saved workspace.
// File indexing is a server job. No personal choice may turn it on or off.
type featureDefaults struct {
	Profile string `json:"profile"`
	Index   bool   `json:"index"`
}

func (s *Server) featureDefaults(ctx context.Context) (featureDefaults, error) {
	raw, stored, err := s.Store.Setting(ctx, featuresKey)
	if err != nil {
		return featureDefaults{}, err
	}
	if !stored {
		profile := s.Cfg.InstallProfile
		if profile == "" {
			profile = "full"
		}
		return featureDefaults{Profile: profile, Index: profile == "full"}, nil
	}
	var defaults featureDefaults
	if json.Unmarshal([]byte(raw), &defaults) != nil || !config.ValidProfile(defaults.Profile) {
		return featureDefaults{}, errors.New("invalid saved feature defaults")
	}
	return defaults, nil
}

func (s *Server) handleFeatures(w http.ResponseWriter, r *http.Request) error {
	defaults, err := s.featureDefaults(r.Context())
	if err != nil {
		return httpx.Internal(err)
	}
	available := s.modules.fileIndex != nil
	p := httpx.MustPrincipal(r)
	httpx.JSON(w, http.StatusOK, map[string]any{
		"canManage": p.Kind == "session" && !p.HubSession && p.Can(auth.CapSystemAdmin),
		"profile":   defaults.Profile, "index": available && defaults.Index,
		"indexAvailable": available, "installProfile": s.Cfg.InstallProfile,
	})
	return nil
}

func (s *Server) handleSetFeatures(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		Profile string `json:"profile"`
		Index   *bool  `json:"index"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if !config.ValidProfile(req.Profile) || req.Index == nil {
		return httpx.BadRequest("Choose a setup and whether to index file names.")
	}
	if *req.Index && s.modules.fileIndex == nil {
		return httpx.BadRequest("File indexing is disabled by JD_FILES_INDEX.")
	}
	defaults := featureDefaults{Profile: req.Profile, Index: *req.Index}
	encoded, err := json.Marshal(defaults)
	if err != nil {
		return httpx.Internal(err)
	}
	if err := s.Store.SetSetting(r.Context(), featuresKey, string(encoded)); err != nil {
		return httpx.Internal(err)
	}
	httpx.SetAudit(r, "dashboard.features.update", "dashboard", map[string]any{"profile": defaults.Profile, "index": defaults.Index})
	httpx.JSON(w, http.StatusOK, defaults)
	return nil
}

// On a failed settings read use a live search and leave the next automatic
// refresh to a later pass. A running build can finish and publish safely.
func (s *Server) indexEnabled(ctx context.Context) bool {
	if s.modules.fileIndex == nil {
		return false
	}
	defaults, err := s.featureDefaults(ctx)
	return err == nil && defaults.Index
}
