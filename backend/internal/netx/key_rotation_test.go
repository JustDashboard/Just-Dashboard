package netx

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	vpn := newVPNStore(f.Store.DB, f.Sealer.Seal, f.Sealer.Open)
	id, err := vpn.Save(ctx, VPNClient{Iface: "wg-test", Name: "fixture"}, "test client configuration")
	if err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	client, err := newVPNStore(f.Store.DB, f.Sealer.Seal, f.Sealer.Open).Get(ctx, "wg-test", id)
	if err != nil || client.Config != "test client configuration" {
		t.Fatal("VPN configuration lost")
	}
}
