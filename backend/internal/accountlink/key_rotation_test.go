package accountlink

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	for _, prefix := range []string{"account.link", "hub.link"} {
		id, err := ensureIdentity(ctx, kv{st: f.Store, prefix: prefix}, f.Sealer)
		if err != nil {
			t.Fatal(err)
		}
		f.Rotate(t)
		loaded, ok, err := loadIdentity(ctx, kv{st: f.Store, prefix: prefix}, f.Sealer)
		if err != nil || !ok || loaded.Fingerprint() != id.Fingerprint() {
			t.Fatal("link identity changed")
		}
	}
}
