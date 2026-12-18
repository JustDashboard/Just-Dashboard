package cftunnel

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	manager := func() *Manager { return NewManager(Options{DB: f.Store.DB, Sealer: f.Sealer}) }
	if err := manager().save(ctx, Connection{TunnelID: "fixture"}, "test token"); err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	c, token, err := manager().load(ctx)
	if err != nil || c == nil || token != "test token" {
		t.Fatal("tunnel credential lost")
	}
}
