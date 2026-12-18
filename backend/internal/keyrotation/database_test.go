package keyrotation

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

func TestExclusiveProofAndSnapshot(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err = st.SetSetting(ctx, "test", "kept"); err != nil {
		t.Fatal(err)
	}
	err = offline(ctx, dir, func(*sql.Conn) error {
		t.Fatal("rotation admitted a live dashboard")
		return nil
	})
	if !errors.Is(err, errOffline) {
		t.Fatalf("expected walGuard exclusion, got %v", err)
	}
	st.Close()
	err = offline(ctx, dir, func(conn *sql.Conn) error {
		copies, err := recoveryDir(dir, true)
		if err != nil {
			return err
		}
		defer copies.Close()
		name, err := snapshot(ctx, conn, copies)
		if err != nil {
			return err
		}
		path := filepath.Join(dir, "pre-update", name)
		if _, err = checkCopy(ctx, path); err != nil {
			return err
		}
		other, err := sql.Open("sqlite", filepath.Join(dir, store.DatabaseFile))
		if err != nil {
			return err
		}
		defer other.Close()
		if _, err = other.Exec("SELECT * FROM settings"); err == nil {
			t.Fatal("another reader entered after snapshot")
		}
		if err := os.Truncate(path, 80); err != nil {
			t.Fatal(err)
		}
		if _, err := checkCopy(ctx, path); err == nil {
			t.Fatal("truncated copy accepted")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
