package dnsservice

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	service := func() *Service { return New(Options{DB: f.Store.DB, Seal: f.Sealer.Seal, Open: f.Sealer.Open}) }
	req := ConnectionRequest{Name: "fixture", Engine: PiHole, Endpoint: "https://192.0.2.3:443", Credential: Credential{Password: "fixture"}}
	c, err := service().saveConnection(ctx, req, "connected", "")
	if err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	_, got, err := service().connection(ctx, c.ID)
	if err != nil || got.Credential.Password != req.Credential.Password {
		t.Fatal("DNS credential lost")
	}
}
