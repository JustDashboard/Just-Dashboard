//go:build hublinktest

package api

import (
	"context"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// ExactRecoveryReady permits only the test harness's explicitly configured
// loopback Hub. A real tailnet link cannot use the experimental contract.
func (s *Server) ExactRecoveryReady(ctx context.Context) bool {
	if s == nil || s.Cfg == nil || s.modules.hubLink == nil || !s.modules.hubLink.Enabled() {
		return false
	}
	origin, err := hublink.ParseTestOrigin(s.Cfg.HubLinkTestOrigin)
	if err != nil || origin == "" {
		return false
	}
	st, linked, err := s.modules.hubLink.Linked(ctx)
	return err == nil && linked && st.URL == origin && st.Idle == nil && st.Scope.Includes(accountlink.ScopeMaintain)
}
