package remotedesk

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	service := func() *Service { return New(Options{DB: f.Store.DB, Seal: f.Sealer.Seal, Open: f.Sealer.Open}) }
	password := "fixture"
	c, err := service().store.create(ctx, ComputerInput{Name: "Test", OS: OSWindows, Host: "desktop.test", Password: &password})
	if err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	got, err := service().store.password(ctx, c.ID)
	if err != nil || got != password {
		t.Fatal("remote desktop credential lost")
	}
}
