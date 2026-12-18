// Package keyrotation implements the local, offline master key change. No
// server, schema migration, network client or feature module runs here.
package keyrotation

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"syscall"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"modernc.org/sqlite"
)

func databaseURI(path, options string) string {
	u := url.URL{Scheme: "file", Path: path, RawQuery: options}
	return u.String()
}

var errOffline = errors.New("cannot prove exclusive access to vpsd.db; stop the backend and close every other database connection first")

// Locking mode must precede the very first access to a WAL database. The
// pinned connection retains the database lock across the snapshot, COMMIT,
// VACUUM and .env handoff. Never open and close the live file behind SQLite.
func offline(ctx context.Context, dir string, run func(*sql.Conn) error) error {
	path := filepath.Join(dir, store.DatabaseFile)
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		info, err := os.Lstat(path + suffix)
		if suffix != "" && os.IsNotExist(err) {
			continue
		}
		if err != nil || !singleFile(info) || info.Mode().Perm()&0077 != 0 {
			return errors.New("expected an existing private dashboard store with regular files having one name each")
		}
	}
	probe, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer probe.Close()
	db, err := sql.Open("sqlite", databaseURI(path, "mode=rw"))
	if err != nil {
		return err
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, `PRAGMA locking_mode=EXCLUSIVE;
		PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
		BEGIN EXCLUSIVE; COMMIT`); err != nil || store.CheckExclusive(probe) != nil {
		return errOffline
	}
	var mode string
	if err := conn.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode); err != nil || mode != "wal" {
		return errors.New("expected a dashboard database in WAL mode")
	}
	err = run(conn)
	// SQLite errors can include arbitrary trigger messages or cell data.
	var sqlErr *sqlite.Error
	if errors.As(err, &sqlErr) {
		return fmt.Errorf("SQLite error %d during master key rotation; keep the backend stopped and check the recovery instructions", sqlErr.Code())
	}
	return err
}

func singleFile(info os.FileInfo) bool {
	return info.Mode().IsRegular() && info.Sys().(*syscall.Stat_t).Nlink == 1
}

// Use the online backup API so that recovery keeps even implicit rowids,
// including changes that exist only in the WAL.
func snapshot(ctx context.Context, conn *sql.Conn, dir string) (string, error) {
	file, err := os.CreateTemp(dir, "master-key-recovery-*.db")
	if err != nil {
		return "", err
	}
	defer file.Close()
	path := file.Name()
	err = conn.Raw(func(raw any) error {
		backup, err := raw.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		}).NewBackup(databaseURI(path, "mode=rw"))
		if err != nil {
			return err
		}
		for more := true; more && err == nil; {
			if err = ctx.Err(); err == nil {
				more, err = backup.Step(512)
			}
		}
		return errors.Join(err, backup.Finish())
	})
	if err != nil || file.Sync() != nil || syncDir(dir) != nil {
		os.Remove(path)
		return "", errors.New("cannot make a durable recovery copy; check free space")
	}
	return path, nil
}

func checkCopy(ctx context.Context, path string) (string, error) {
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !singleFile(info) || info.Mode().Perm() != 0600 {
		return "", errors.New("recovery copy must be a private file")
	}
	db, err := sql.Open("sqlite", databaseURI(path, "mode=ro&immutable=1"))
	if err != nil {
		return "", err
	}
	defer db.Close()
	var check string
	if db.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&check) != nil || check != "ok" || !dashboard(ctx, db) {
		return "", errors.New("recovery copy did not pass integrity and schema checks")
	}
	h := sha256.New()
	if _, err = io.Copy(h, file); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func dashboard(ctx context.Context, db *sql.DB) bool {
	var count int
	return db.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_schema WHERE type='table'
		AND name IN ('settings','audit_log','users','db_connections','deploy_projects')`).Scan(&count) == nil && count == 5
}

func syncDir(dir string) error {
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}

// CheckDowngrade is used before switching back to a backend that derives
// passkey handles directly from the master key. Never migrate a live store
// just to find out whether the previous image can read it.
func CheckDowngrade(ctx context.Context, dir string) error {
	if _, err := os.Lstat(filepath.Join(dir, store.RotationPending)); !os.IsNotExist(err) {
		return errors.New("finish the pending master key rotation before rollback")
	}
	db, err := sql.Open("sqlite", databaseURI(filepath.Join(dir, store.DatabaseFile), "mode=ro"))
	if err != nil {
		return err
	}
	defer db.Close()
	var rotated bool
	if err := db.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM settings WHERE key='auth.derivation.v1')").Scan(&rotated); err != nil {
		return fmt.Errorf("cannot check master key compatibility: %w", err)
	}
	if rotated {
		return errors.New("the previous backend cannot read a rotated store; use a backend that supports master key rotation")
	}
	return nil
}
