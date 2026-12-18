package keyrotation

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"golang.org/x/sys/unix"
)

var (
	legacyAssignment = regexp.MustCompile(`(?m)^([ \t]*(?:export[ \t]+)?)VPSD_MASTER_KEY\b`)
	assignment       = regexp.MustCompile(`(?m)^[ \t]*(?:export[ \t]+)?JD_MASTER_KEY\b[^\n]*`)
	keyLine          = regexp.MustCompile(`^[ \t]*(?:export[ \t]+)?JD_MASTER_KEY[ \t]*=[ \t]*("[0-9A-Fa-f]{64}"|'[0-9A-Fa-f]{64}'|[0-9A-Fa-f]{64})[ \t]*(?:#[^\r\n]*)?\r?$`)
	envBackup        = regexp.MustCompile(`^(?:\.env\.jd-(?:previous|tmp)|(?:\.env\.(?:backup\.|jd-port-previous-|jd-restore-)|\.jd-(?:ports|rotation)-)[0-9]{1,10})$`)
	dbBackup         = regexp.MustCompile(`^vpsd-[a-zA-Z0-9_.-]+-[0-9]{8}T[0-9]{6}Z\.db$`)
	recoveryName     = regexp.MustCompile(`^master-key-recovery-[0-9]+\.db$`)
)

func readFile(path string, private bool) ([]byte, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !singleFile(info) || (private && info.Mode().Perm() != 0600) {
		return nil, errors.New("expected a regular file with one name and private permissions")
	}
	const limit = 1 << 20
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(data) > limit {
		return nil, errors.New("cannot safely read the configuration file")
	}
	return data, nil
}

// Never evaluate .env. Match exactly one literal assignment and splice just
// its hex bytes, keeping quotes, comments, line endings and every other byte.
func keyOffset(data []byte) (int, error) {
	lines := assignment.FindAllIndex(data, -1)
	if len(lines) == 1 {
		start, end := lines[0][0], lines[0][1]
		if loc := keyLine.FindSubmatchIndex(data[start:end]); loc != nil {
			start += loc[2]
			if data[start] == '"' || data[start] == '\'' {
				start++
			}
			return start, nil
		}
	}
	return 0, errors.New("expected exactly one literal JD_MASTER_KEY assignment in the installation .env")
}

// Publish a fully synced file without ever writing a partial key under a
// recoverable name. NOREPLACE also refuses a pre-existing symlink.
func publish(path string, data []byte) error {
	dir := filepath.Dir(path)
	f, err := os.CreateTemp(dir, ".jd-rotation-*")
	if err != nil {
		return err
	}
	published := false
	defer func() {
		if !published {
			os.Remove(f.Name())
		}
	}()
	defer f.Close()
	if _, err = f.Write(data); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = unix.Renameat2(unix.AT_FDCWD, f.Name(), unix.AT_FDCWD, path, unix.RENAME_NOREPLACE); err != nil {
		return err
	}
	published = true
	return syncDir(dir)
}

func (r rotation) installEnv(path string, before, after []byte, id string) error {
	if bytes.Equal(before, after) {
		return syncDir(filepath.Dir(path))
	}
	stage := filepath.Join(filepath.Dir(path), ".env."+id+".pending")
	if err := publish(stage, after); err != nil && !os.IsExist(err) {
		return err
	}
	// After a kill between the two renames only reuse our exact staged file.
	if staged, err := readFile(stage, true); err != nil || !bytes.Equal(after, staged) {
		return errors.New("staged .env does not match this rotation")
	}
	if current, err := readFile(path, false); err != nil || !bytes.Equal(before, current) {
		return errors.New(".env changed during rotation; restore the unedited configuration before retrying")
	}
	if err := r.step("env-staged"); err != nil {
		return err
	}
	if err := os.Rename(stage, path); err != nil {
		return err
	}
	return syncDir(filepath.Dir(path))
}

// Only retire generated copies of this key, and exact updater filenames
// containing a dashboard database. In particular, never follow a symlink,
// descend into set-aside, or prune an operator's similarly named backup.
func cleanup(ctx context.Context, data, install, previousKeyHash string, dry bool, out io.Writer) error {
	for _, dir := range []string{install, data, filepath.Join(data, "pre-update")} {
		info, err := os.Lstat(dir)
		if os.IsNotExist(err) && dir != install && dir != data {
			continue
		}
		if err != nil || !info.IsDir() {
			return errors.New("cannot safely inspect the rotation cleanup directories")
		}
		// Pin the directory for removal. Replacing pre-update with a link
		// during inspection must never redirect an unlink elsewhere.
		parent, err := os.OpenFile(dir, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
		if err != nil {
			return err
		}
		defer parent.Close()
		entries, err := parent.ReadDir(-1)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			name := entry.Name()
			path := filepath.Join(dir, name)
			isDB := dir != install && dir != data && dbBackup.MatchString(name)
			if !isDB && !(dir == install && envBackup.MatchString(name) || dir == data && name == "install.env") {
				continue
			}
			info, err := entry.Info()
			if err != nil || !singleFile(info) {
				fmt.Fprintf(out, "Skipped unsafe copy %q. Inspect it manually.\n", path)
				continue
			}
			if isDB {
				db, err := sql.Open("sqlite", databaseURI(path, "mode=ro&immutable=1"))
				if err != nil {
					return err
				}
				ok := dashboard(ctx, db)
				db.Close()
				if !ok {
					fmt.Fprintf(out, "Skipped unrecognized database %q. Inspect it manually.\n", path)
					continue
				}
			} else {
				content, err := readFile(path, false)
				if err != nil {
					return err
				}
				// The installer saves the original file before migrating VPSD_
				// names. Normalize copies only, still rejecting ambiguous assignments.
				content = legacyAssignment.ReplaceAll(content, []byte("${1}JD_MASTER_KEY"))
				offset, err := keyOffset(content)
				if err != nil || auth.HashToken(strings.ToLower(string(content[offset:offset+64]))) != previousKeyHash {
					fmt.Fprintf(out, "Skipped unmatched configuration %q. Inspect it manually.\n", path)
					continue
				}
			}
			if dry {
				fmt.Fprintf(out, "Would remove %q.\n", path)
				continue
			}
			var current unix.Stat_t
			before := info.Sys().(*syscall.Stat_t)
			if err := unix.Fstatat(int(parent.Fd()), name, &current, unix.AT_SYMLINK_NOFOLLOW); err != nil ||
				current.Dev != before.Dev || current.Ino != before.Ino || current.Nlink != 1 {
				return errors.New("a cleanup candidate changed during rotation")
			}
			if err = unix.Unlinkat(int(parent.Fd()), name, 0); err != nil {
				return err
			}
			fmt.Fprintf(out, "Removed %q.\n", path)
		}
		if !dry {
			if err = parent.Sync(); err != nil {
				return err
			}
		}
	}
	return ctx.Err()
}
