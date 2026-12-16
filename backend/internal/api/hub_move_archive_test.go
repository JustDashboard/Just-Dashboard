package api

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

func TestMoveArchiveDoesNotAdvertiseUnverifiedRecovery(t *testing.T) {
	s := &Server{}
	if s.ExactRecoveryReady(t.Context()) {
		t.Fatal("receipt implementation alone advertised verified recovery")
	}
	if _, err := s.MoveReceipt(t.Context(), hublink.MoveArchive{}); err == nil {
		t.Fatal("missing pairing yielded a receipt")
	}
	if _, err := newHubAccountHost(s).RunHubProjectBackup(t.Context(), "hub:lab", 3, "sender-id", "01JBNP65KQMEA7NCZBKGXQXS33", "shop"); err == nil {
		t.Fatal("unavailable project backup fell through to a normal backup")
	}
}
