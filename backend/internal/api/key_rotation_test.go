package api

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	monitor := func() *hostHeartbeat { return (&Server{Store: f.Store, Sealer: f.Sealer}).newHostHeartbeat() }
	cfg := hostHeartbeatConfig{URL: "https://example.test/ping/fixture", Enabled: true}
	if _, err := monitor().save(ctx, &cfg); err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	if got, _ := monitor().readLocked(ctx); got != cfg {
		t.Fatal("heartbeat lost")
	}
}
