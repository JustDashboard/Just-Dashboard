//go:build !hublinktest

package api

import "context"

// ExactRecoveryReady remains off in release builds pending an end-to-end
// qualification across two disposable hosts. No link setting overrides it.
func (*Server) ExactRecoveryReady(context.Context) bool { return false }
