package api

import "github.com/Wayy01/Just-Dashboard/backend/internal/hublink"

func (s *Server) hubLogDrain() *hublink.LogDrainHost {
	if s.modules.logDrains == nil {
		return nil
	}
	return &hublink.LogDrainHost{Store: s.modules.logDrains, Spend: s.hubSpend, Reload: s.reloadLogDrains}
}
