package githubrepos

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	st := NewStore(f.Store.DB, f.Sealer)
	if err := st.SaveApp(ctx, App{ID: 2, clientSecret: "fixture", privateKey: "fixture key"}); err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	got, err := NewStore(f.Store.DB, f.Sealer).LoadApp(ctx)
	if err != nil || got.clientSecret != "fixture" || got.privateKey != "fixture key" {
		t.Fatal("repository App credentials lost")
	}
}
