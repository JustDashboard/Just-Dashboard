package keyrotation

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

// Run is only for the root-only --admin entry point. The key passed by
// Compose must agree with the file to be replaced, including on recovery.
func Run(ctx context.Context, dataDir, installDir, key string, dry bool, out io.Writer) error {
	return rotation{data: dataDir, install: installDir, key: key, dry: dry, out: out}.run(ctx)
}

type rotation struct {
	data, install, key string
	dry                bool
	out                io.Writer
	// Tests interrupt the handoff at each durability boundary.
	interrupt func(string) error
}

func (r rotation) step(name string) error {
	if r.interrupt != nil {
		return r.interrupt(name)
	}
	return nil
}

// The pending file never contains the previous master key. The sealed
// derivation in the store is the commit record: only the pending key can
// authenticate it after COMMIT, including on the very first rotation.
type pending struct {
	Key, Before, After, PreviousKeyHash string
	Copy, CopyHash                      string
	Inode                               uint64
}

func (r rotation) run(ctx context.Context) error {
	return offline(ctx, r.data, func(conn *sql.Conn) error {
		envPath := filepath.Join(r.install, ".env")
		env, err := readFile(envPath, false)
		if err != nil {
			return err
		}
		offset, err := keyOffset(env)
		if err != nil {
			return err
		}
		if !strings.EqualFold(string(env[offset:offset+64]), r.key) {
			return errors.New("the configured JD_MASTER_KEY does not match .env; remove environment overrides")
		}
		info, err := os.Lstat(filepath.Join(r.data, store.DatabaseFile))
		if err != nil {
			return err
		}
		inode := info.Sys().(*syscall.Stat_t).Ino
		before := auth.HashToken(string(env))
		path := filepath.Join(r.data, store.RotationPending)
		raw, err := readFile(path, true)
		resume := !os.IsNotExist(err)
		var p pending
		if resume {
			if r.dry {
				return errors.New("rotation pending; rerun rotate-master-key without --dry-run to finish it")
			}
			if err != nil || json.Unmarshal(raw, &p) != nil || !recoveryName.MatchString(p.Copy) ||
				p.Inode != inode || (before != p.Before && before != p.After) || len(p.Key) != 64 || p.Before == p.After {
				return errors.New("pending rotation does not match this store and .env; keep the files and restore the matching pair")
			}
			fmt.Fprintln(r.out, "Resuming the pending rotation.")
		} else {
			// The checkout may be on a different filesystem. Detect missing
			// anonymous-file support there before committing to the new key.
			for _, dir := range []string{r.data, r.install} {
				// A filesystem can permit O_TMPFILE but deny linkat. Exercise
				// the complete publish path with an empty file before COMMIT.
				probe := filepath.Join(dir, ".jd-rotation-probe-"+rand.Text())
				if err := r.publish(probe, nil, "probe"); err != nil {
					return fmt.Errorf("cannot stage a key in %s: %w", dir, err)
				}
				if err := os.Remove(probe); err != nil {
					return err
				}
			}
		}
		copies, err := recoveryDir(r.data, !resume)
		if err != nil {
			return err
		}
		defer copies.Close()
		if !resume {
			var key [32]byte
			if _, err := rand.Read(key[:]); err != nil {
				return err
			}
			p = pending{Key: hex.EncodeToString(key[:]), Before: before, PreviousKeyHash: auth.HashToken(strings.ToLower(r.key)), Inode: inode}
			p.Copy, err = snapshot(ctx, conn, copies)
			if err != nil {
				return err
			}
		}
		after := bytes.Clone(env)
		copy(after[offset:], p.Key)
		digest := auth.HashToken(string(after))
		if resume && (digest != p.After || (before == p.Before && auth.HashToken(strings.ToLower(r.key)) != p.PreviousKeyHash)) {
			return errors.New("pending rotation key or configuration changed")
		}
		p.After = digest
		copyPath := filepath.Join(pinnedDir(copies), p.Copy)
		displayPath := filepath.Join(copies.Name(), p.Copy)
		if r.dry {
			defer os.Remove(copyPath)
			fmt.Fprintf(r.out, "Dry run on temporary copy %q.\n", displayPath)
		} else {
			fmt.Fprintf(r.out, "Recovery copy %q requires the previous master key. Keep that key separately. Delete the copy after verifying the new installation and its first fresh backup.\n", displayPath)
		}
		copyHash, err := checkCopy(ctx, copyPath)
		if err != nil || resume && p.CopyHash != copyHash {
			return errors.New("the recovery copy is missing, changed or unreadable")
		}
		p.CopyHash = copyHash
		if err := r.step("copy"); err != nil {
			return err
		}
		if r.dry {
			db, err := sql.Open("sqlite", databaseURI(copyPath, "mode=rw&_pragma=foreign_keys(1)&_pragma=trusted_schema(0)"))
			if err != nil {
				return err
			}
			defer db.Close()
			conn, err = db.Conn(ctx)
			if err != nil {
				return err
			}
			defer conn.Close()
		}

		committed := false
		if resume {
			s, err := auth.SealerForStore(ctx, conn, p.Key)
			committed = err == nil && s.HasStoredDerivation()
			if !committed && before != p.Before {
				return errors.New("pending key cannot authenticate the committed store")
			}
		}
		if !committed {
			if err := r.change(ctx, conn, path, p, resume); err != nil {
				return err
			}
		}
		if r.dry {
			if err := cleanup(ctx, r.data, r.install, p, true, r.out); err != nil {
				return err
			}
			fmt.Fprintln(r.out, "Dry run verified. No change committed.")
			return nil
		}
		if err := r.step("commit"); err != nil {
			return err
		}
		if err := r.installEnv(envPath, env, after, p.Copy); err != nil {
			return err
		}
		if err := r.step("rename"); err != nil {
			return err
		}
		if _, err := conn.ExecContext(ctx, "VACUUM"); err != nil {
			return errors.New("VACUUM failed; check free space and rerun rotate-master-key")
		}
		var busy, frames, done int
		if err := conn.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &frames, &done); err != nil || busy != 0 || frames != 0 || done != 0 {
			return errors.New("WAL truncation failed; rerun rotate-master-key")
		}
		if err := cleanup(ctx, r.data, r.install, p, false, r.out); err != nil {
			return err
		}
		if err := r.step("cleanup"); err != nil {
			return err
		}
		// Vacuum and cleanup can take long enough for another writer to
		// replace .env. Keep the recovery key until the handoff still matches.
		if installed, err := readFile(envPath, false); err != nil || auth.HashToken(string(installed)) != p.After {
			return errors.New(".env changed during cleanup; keep the pending key and restore the matching configuration before retrying")
		}
		if err := os.Remove(path); err != nil {
			return err
		}
		if err := syncDir(r.data); err != nil {
			return err
		}
		fmt.Fprintln(r.out, "Rotation complete. Recreate the backend with scripts/manage.sh restart. Secure the new key separately and make a fresh backup. Earlier dashboard backups still require their original key.")
		return nil
	})
}

func (r rotation) change(ctx context.Context, conn *sql.Conn, path string, p pending, resume bool) error {
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	counts, err := reseal(ctx, tx, r.key, p.Key)
	if err != nil {
		return fmt.Errorf("cannot verify rotation: %w", err)
	}
	total := 0
	for _, name := range slices.Sorted(maps.Keys(counts)) {
		fmt.Fprintf(r.out, "%q  %d\n", name, counts[name])
		total += counts[name]
	}
	fmt.Fprintf(r.out, "Verified %d sealed values including the derivation key.\n", total)
	if r.dry {
		return tx.Rollback()
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	if !resume {
		if err = r.publish(path, raw, "journal-written"); err != nil {
			return err
		}
	} else if err = syncDir(r.data); err != nil {
		// A previous process may have linked the journal but died before
		// syncing its directory. COMMIT must never outrun the journal.
		return err
	}
	if disk, err := readFile(path, true); err != nil || !bytes.Equal(disk, raw) {
		return errors.New("could not verify the staged key before commit")
	}
	if env, err := readFile(filepath.Join(r.install, ".env"), false); err != nil || auth.HashToken(string(env)) != p.Before {
		return errors.New(".env changed during rotation; restore the unedited configuration before retrying")
	}
	if err := r.step("stage"); err != nil {
		return err
	}
	return tx.Commit()
}
