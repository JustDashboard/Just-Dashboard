package backups

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// The checks here run when a job is saved, never when it runs. A job saved
// before one of them existed keeps running as it did; the next edit is what
// has to satisfy them. ValidatePaths and Job.Validate, which runs repeat, are
// where a check goes when a run must refuse too.

// WithStaging names the folder runs write their archives in, so a save can
// refuse a source that holds it, which every run would otherwise refuse.
func (s *Store) WithStaging(dir string) *Store {
	if dir != "" {
		s.staging = filepath.Clean(dir)
	}
	return s
}

// WithHostRoot names where the server's whole filesystem is mounted inside
// the dashboard's container (`/:/host` in docker-compose.yml). A path the
// container sees as a different file from the server's is in the container's
// own layer: an archive written there is gone when the container is
// recreated, and a source there is the image's files, not the server's.
// Without such a root, as in development, every path is taken as shared.
func (s *Store) WithHostRoot(root string) *Store {
	s.hostRoot = root
	return s
}

// destinationFolders and sourceFolders are the folders docker-compose.yml
// gives the backend at the server's own paths, as the refusals offer them.
const (
	destinationFolders = "/var/backups/just-dashboard, /srv, /opt, /home or /root"
	sourceFolders      = "/srv, /opt, /home, /root, /etc, /var/log or /var/lib/docker/volumes"
)

// errRelativePath is a path that would be read against the backend's working
// folder, which is the dashboard's own data folder.
var errRelativePath = errors.New("Use a full path, starting with /.")

func relativePath(path string) bool {
	path = strings.TrimSpace(path)
	return path != "" && !filepath.IsAbs(path)
}

// validateForSave is ValidatePaths with what only a save refuses.
func (s *Store) validateForSave(ctx context.Context, j *Job) error {
	if err := normaliseExcludes(j); err != nil {
		return err
	}
	for _, path := range append(append([]string{}, j.Sources...), j.SQLitePaths...) {
		if relativePath(path) {
			return fmt.Errorf("%s: %w", path, errRelativePath)
		}
	}
	if j.TargetKind == TargetLocal && relativePath(j.Target.Path) {
		return fmt.Errorf("%s: %w", j.Target.Path, errRelativePath)
	}
	if err := s.ValidatePaths(j); err != nil {
		return err
	}
	for _, source := range j.Sources {
		// A run skips an excluded folder whole, the source itself included,
		// and would report success for an archive with nothing from it.
		for _, pattern := range j.Excludes {
			if Excluded(source, []string{pattern}) {
				return fmt.Errorf("%s leaves out the whole of %s, so the backup would take nothing from it. Leave out less, or take the folder off.", pattern, source)
			}
		}
		if !s.sharedWithHost(source) {
			return fmt.Errorf("%s is not a folder the dashboard's container can see, so a backup of it would hold the container's files and not the server's. Use a folder under %s.", source, sourceFolders)
		}
		if s.staging != "" && within(source, s.staging) && !excludedUnder(source, s.staging, j.Excludes) {
			return fmt.Errorf("%s contains the dashboard's staging folder; leave %s out.", source, s.staging)
		}
	}
	if j.TargetKind == TargetLocal {
		dest := j.Target.Path
		if !s.sharedWithHost(dest) {
			return notSharedDestination(dest)
		}
		for _, source := range j.Sources {
			if within(source, dest) && !excludedUnder(source, dest, j.Excludes) {
				return fmt.Errorf("The destination %s is inside %s, so each backup would contain the ones before it. Choose a folder outside what is backed up, or leave it out.", dest, source)
			}
		}
	}
	if j.Schedule != "" {
		if _, ok := NextScheduled(j.Schedule, time.Now()); !ok {
			return fmt.Errorf("%s never comes round. Choose a day that exists.", j.Schedule)
		}
	}
	return s.dumpsNameADatabase(ctx, j)
}

func notSharedDestination(path string) error {
	return fmt.Errorf("%s is not shared with the dashboard's container, so backups written there would be lost when the dashboard updates. Use a folder under %s.", path, destinationFolders)
}

// CheckLocalDestination is a local destination as a save checks it, for a
// destination tried before any job is saved: a full path, inside the file
// roots (files.Resolve), on the server rather than in the container. It
// answers the resolved path.
func (s *Store) CheckLocalDestination(path string) (string, error) {
	if strings.TrimSpace(path) == "" {
		return "", errors.New("a local target needs a destination path")
	}
	if relativePath(path) {
		return "", fmt.Errorf("%s: %w", path, errRelativePath)
	}
	resolved, err := s.paths.Resolve(path)
	if err != nil {
		return "", err
	}
	if !s.sharedWithHost(resolved) {
		return "", notSharedDestination(resolved)
	}
	return resolved, nil
}

// sharedWithHost compares the nearest existing ancestor of path, as this
// process sees it, with the same path under the host root: a bind mount of
// the server's folder is the same directory both ways (one device, one
// inode); the container's own layer is not.
func (s *Store) sharedWithHost(path string) bool {
	if s.hostRoot == "" {
		return true
	}
	root := filepath.Clean(s.hostRoot)
	if info, err := os.Stat(root); err != nil || !info.IsDir() {
		return true
	}
	at := filepath.Clean(path)
	// The host's tree itself is the server's, whatever it is called here.
	if within(root, at) {
		return true
	}
	for {
		inside, err := os.Stat(at)
		if err == nil {
			onHost, err := os.Stat(filepath.Join(root, at))
			return err == nil && os.SameFile(inside, onHost)
		}
		parent := filepath.Dir(at)
		if parent == at {
			return true
		}
		at = parent
	}
}

// normaliseExcludes trims what a save can trim and refuses a pattern the
// runner cannot match the way it reads.
func normaliseExcludes(j *Job) error {
	out := make([]string, 0, len(j.Excludes))
	for _, pattern := range j.Excludes {
		pattern, matchable := normaliseExclude(pattern)
		if pattern == "" {
			continue
		}
		if !matchable {
			return fmt.Errorf("%s is not a pattern that can be matched", pattern)
		}
		if strings.Contains(pattern, "/") && !strings.HasPrefix(pattern, "/") {
			return fmt.Errorf("%s: leave out a full path, such as /srv/app/cache, or a bare name such as node_modules, which is left out wherever it appears", pattern)
		}
		out = append(out, pattern)
	}
	j.Excludes = out
	return nil
}

// normaliseExclude is one exclusion as a save keeps it, trimmed and without a
// folder's trailing slash, and whether the runner can match it at all. The
// form's normalisePattern and its exclusionProblem are held to it by the
// rows TestBackupsFormExclusionPathCasesAreGoAnswers draws.
func normaliseExclude(pattern string) (string, bool) {
	pattern = strings.TrimSpace(pattern)
	if pattern != "/" {
		pattern = strings.TrimRight(pattern, "/")
	}
	_, err := filepath.Match(pattern, "")
	return pattern, err == nil
}

// dumpsNameADatabase refuses a dump of a connection to a server rather than
// to one database: every engine but SQLite (a file) and Redis (numbered
// databases) dumps one named database, and has none to dump.
func (s *Store) dumpsNameADatabase(ctx context.Context, j *Job) error {
	if s.describeDatabase == nil {
		return nil
	}
	for _, id := range j.DatabaseDumps {
		description, err := s.describeDatabase(ctx, id)
		if err != nil {
			return err
		}
		if err := refuseDumpWithoutDatabase(description); err != nil {
			return err
		}
	}
	return nil
}

func refuseDumpWithoutDatabase(description DatabaseDescription) error {
	if DumpNeedsDatabase(description.Driver) && strings.TrimSpace(description.Database) == "" {
		return fmt.Errorf("%s does not name a database, so there is nothing to dump. Save a connection to one database and pick that.", description.Name)
	}
	return nil
}

// DumpNeedsDatabase says whether a driver's dump is of one named database,
// as dbx.Dump has it.
func DumpNeedsDatabase(driver string) bool {
	return driver != "sqlite" && driver != "redis"
}

// within says whether path is base or lies under it.
func within(base, path string) bool {
	rel, err := filepath.Rel(filepath.Clean(base), filepath.Clean(path))
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// excludedUnder says whether a run walking source passes over path: path
// itself or a folder between it and source matches an exclusion.
func excludedUnder(source, path string, patterns []string) bool {
	source, at := filepath.Clean(source), filepath.Clean(path)
	for {
		if Excluded(at, patterns) {
			return true
		}
		if at == source {
			return false
		}
		parent := filepath.Dir(at)
		if parent == at {
			return false
		}
		at = parent
	}
}

// Covers says whether a run of a job with these sources and exclusions
// archives path: one source holds it and nothing on the way down leaves it out.
func Covers(sources, excludes []string, path string) bool {
	for _, source := range sources {
		if within(source, path) && !excludedUnder(source, path, excludes) {
			return true
		}
	}
	return false
}

// SameSFTPServer says whether two SFTP destinations are the same server, the
// test by which an edit keeps a pinned host key.
func SameSFTPServer(a, b TargetConfig) bool { return sameSFTPServer(a, b) }

// TryLocalTarget is TestTarget for a local destination no job holds yet. The
// probe makes the folder to write in, as a run would; a try is not a run, so
// every folder it made is taken away again (only while empty), and a path
// typed wrong leaves nothing behind on the server. It makes the missing
// folders itself, one at a time, so what it takes away is only what it made:
// a folder another try or a run made meanwhile is left to them.
func TryLocalTarget(ctx context.Context, path string) error {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) {
		return fmt.Errorf("%s: %w", path, errRelativePath)
	}
	var missing []string
	for at := clean; ; at = filepath.Dir(at) {
		if _, err := os.Lstat(at); !errors.Is(err, os.ErrNotExist) {
			break
		}
		missing = append(missing, at)
		if filepath.Dir(at) == at {
			break
		}
	}
	// Each folder it made, with what it was then: one is taken away only if
	// the path still names that same folder (by device and inode), and only
	// by rmdir, so a file, a link or another folder put there meanwhile, or a
	// folder on the way swapped for a link elsewhere, is never removed. (An
	// empty folder made after the try's own was deleted may reuse its inode;
	// that one alone can still go.)
	type madeFolder struct {
		path string
		info os.FileInfo
	}
	var made []madeFolder
	defer func() {
		for i := len(made) - 1; i >= 0; i-- {
			if now, err := os.Lstat(made[i].path); err == nil && now.IsDir() && os.SameFile(now, made[i].info) {
				_ = syscall.Rmdir(made[i].path)
			}
		}
	}()
	for i := len(missing) - 1; i >= 0; i-- {
		err := tryLocalMkdir(missing[i], 0o700)
		switch {
		case err == nil:
			if info, err := os.Lstat(missing[i]); err == nil {
				made = append(made, madeFolder{missing[i], info})
			}
		case !errors.Is(err, os.ErrExist):
			return err
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Not TestTarget, whose MkdirAll would make again, untracked and so left
	// behind, a folder of the path taken away meanwhile: the try says the
	// folder is not there to write to instead.
	return probeLocalFolder(clean)
}

// tryLocalMkdir is os.Mkdir, a seam for a test that makes a folder at the
// same moment as the try.
var tryLocalMkdir = os.Mkdir
