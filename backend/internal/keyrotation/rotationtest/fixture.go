// Package rotationtest exercises package-private readers and writers against
// a real offline rotation, without bringing up the services that use them.
package rotationtest

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

type Fixture struct {
	Store              *store.Store
	Sealer             *auth.Sealer
	data, install, key string
}

func New(t *testing.T) *Fixture {
	t.Helper()
	f := &Fixture{data: t.TempDir(), install: t.TempDir(), key: strings.Repeat("ab", 32)}
	var err error
	f.Store, err = storetest.Open(f.data)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Store.Close() })
	f.Sealer, err = auth.NewSealer(f.key)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.install, ".env"), []byte("JD_MASTER_KEY="+f.key+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *Fixture) Rotate(t *testing.T) {
	t.Helper()
	if err := f.Store.Close(); err != nil {
		t.Fatal(err)
	}
	if err := keyrotation.Run(t.Context(), f.data, f.install, f.key, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	env, err := os.ReadFile(filepath.Join(f.install, ".env"))
	if err != nil {
		t.Fatal(err)
	}
	key := strings.TrimPrefix(strings.TrimSpace(string(env)), "JD_MASTER_KEY=")
	if key == f.key {
		t.Fatal("key unchanged")
	}
	st, err := store.Open(f.data)
	if err != nil {
		t.Fatal(err)
	}
	f.Store, f.key = st, key
	f.Sealer, err = auth.SealerForStore(t.Context(), f.Store.DB, key)
	if err != nil {
		t.Fatal(err)
	}
}
