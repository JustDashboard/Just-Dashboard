package backups

import (
	"archive/tar"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// A backup job may name saved database connections. Each run asks the
// Databases owner for a native dump of every one of them (pg_dump, mysqldump,
// mongodump, or the dashboard's built-in dump) and stores the files in the
// archive next to the filesystem sources. A Redis dump is always the built-in
// one: gzipped JSON Lines of each key's DUMP payload, which the dashboard
// restores and redis-server does not load — it is not an RDB file. A dump is a transaction boundary
// the engine chose; a filesystem copy of a running database is not, which is
// why the deployment gate prefers this evidence for a linked database.

// DatabaseDescription is what the owner says about a connection when a job is
// saved: enough to validate and to label the dump, never a credential.
type DatabaseDescription struct {
	SourceDigest string `json:"sourceDigest,omitempty"`
	ID           int64  `json:"id"`
	Name         string `json:"name"`
	Driver       string `json:"driver"`
	Database     string `json:"database"`
}

// DatabaseDumpResult is one captured dump inside a run's staging directory.
type DatabaseDumpResult struct {
	Description DatabaseDescription
	Path        string
	// Method names how the file was produced ("pg_dump", "built-in dump").
	Method string
}

// DatabaseDumper belongs to the Databases owner. Backups owns staging,
// archiving, evidence, retention and the restore hand-off.
type DatabaseDumper interface {
	DescribeDatabase(context.Context, int64) (DatabaseDescription, error)
	DumpDatabase(ctx context.Context, connectionID int64, directory string) (DatabaseDumpResult, error)
	RestoreDatabase(ctx context.Context, connectionID int64, database, dumpPath string) (string, error)
}

func (r *Runner) WithDatabaseDumper(dumper DatabaseDumper) *Runner {
	r.databases = dumper
	return r
}

// WithDatabaseValidator lets the store refuse a job that names a connection
// the Databases owner does not have, at save time rather than at 3 a.m.
func (s *Store) WithDatabaseValidator(describe func(context.Context, int64) (DatabaseDescription, error)) *Store {
	s.describeDatabase = describe
	return s
}

// DatabaseDump is the manifest evidence for one captured dump.
type DatabaseDump struct {
	SourceDigest string `json:"sourceDigest,omitempty"`
	ConnectionID int64  `json:"connectionId"`
	Name         string `json:"name"`
	Driver       string `json:"driver"`
	Database     string `json:"database"`
	Method       string `json:"method"`
	File         string `json:"file"`
	ArchivePath  string `json:"archivePath"`
	Digest       string `json:"digest"`
	Bytes        int64  `json:"bytes"`
}

const maxDatabaseDumps = 32

func (s *Store) validateDatabaseDumps(ctx context.Context, job *Job) error {
	return s.checkDatabaseDumps(ctx, job, nil)
}

// checkDatabaseDumps is validateDatabaseDumps with also asked of each
// connection's description, so a save's own check needs no second answer.
func (s *Store) checkDatabaseDumps(ctx context.Context, job *Job, also func(int64, DatabaseDescription) error) error {
	if len(job.DatabaseDumps) > maxDatabaseDumps {
		return fmt.Errorf("at most %d database dumps can be included in a backup", maxDatabaseDumps)
	}
	seen := map[int64]bool{}
	for _, id := range job.DatabaseDumps {
		if id <= 0 || seen[id] {
			return errors.New("database dumps must name distinct saved connections")
		}
		seen[id] = true
		if s.describeDatabase != nil {
			description, err := s.describeDatabase(ctx, id)
			if err != nil {
				return removedDumpError(job, id)
			}
			if also != nil {
				if err := also(id, description); err != nil {
					return err
				}
			}
		}
	}
	slices.Sort(job.DatabaseDumps)
	return nil
}

// archiveExtra is a staged file that enters the archive under its own root,
// beside the source-NNNN trees.
type archiveExtra struct {
	path        string
	archivePath string
}

func databaseArchiveRoot(index int) string {
	return fmt.Sprintf("database-%04d", index+1)
}

// prepareDatabaseDumps captures every configured dump into the run's staging
// directory. A failed dump fails the run: a backup that silently lacks the
// database it promised is the outcome this feature exists to prevent.
func (r *Runner) prepareDatabaseDumps(ctx context.Context, job *Job, stage string, logBuf io.Writer) ([]archiveExtra, []DatabaseDump, error) {
	if len(job.DatabaseDumps) == 0 {
		return nil, nil, nil
	}
	if r.databases == nil {
		return nil, nil, errors.New("the database dump owner is unavailable")
	}
	extras := make([]archiveExtra, 0, len(job.DatabaseDumps))
	evidence := make([]DatabaseDump, 0, len(job.DatabaseDumps))
	for index, id := range job.DatabaseDumps {
		directory := filepath.Join(stage, databaseArchiveRoot(index))
		if err := os.Mkdir(directory, 0o700); err != nil {
			return nil, nil, err
		}
		result, err := r.databases.DumpDatabase(ctx, id, directory)
		if err != nil {
			name := fmt.Sprintf("connection %d", id)
			if description, describeErr := r.databases.DescribeDatabase(ctx, id); describeErr == nil && description.Name != "" {
				name = fmt.Sprintf("%s (connection %d)", description.Name, id)
			}
			return nil, nil, fmt.Errorf("the dump of %s failed: %w", name, err)
		}
		if filepath.Dir(result.Path) != directory {
			return nil, nil, errors.New("database dump owner returned an uncontained file")
		}
		info, err := os.Lstat(result.Path)
		if err != nil || !info.Mode().IsRegular() {
			return nil, nil, errors.New("database dump is not a regular file")
		}
		digest, err := fileDigest(ctx, result.Path)
		if err != nil {
			return nil, nil, err
		}
		file := filepath.Base(result.Path)
		archivePath := filepath.ToSlash(filepath.Join(databaseArchiveRoot(index), file))
		extras = append(extras, archiveExtra{path: result.Path, archivePath: archivePath})
		evidence = append(evidence, DatabaseDump{
			ConnectionID: id, Name: result.Description.Name, Driver: result.Description.Driver,
			Database: result.Description.Database, SourceDigest: result.Description.SourceDigest, Method: result.Method, File: file,
			ArchivePath: archivePath, Digest: digest, Bytes: info.Size(),
		})
		fmt.Fprintf(logBuf, "dumped database %s (%s, %s) with %s: %d bytes\n", result.Description.Name, result.Description.Driver, result.Description.Database, result.Method, info.Size())
	}
	return extras, evidence, nil
}

// CoversDatabase reports whether this archive carries a native dump of the
// connection. Like Covers, it refuses incomplete archives.
func (m *Manifest) CoversDatabase(connectionID int64) bool {
	if m == nil || m.Version != 1 || !m.Complete || !strings.HasPrefix(m.ArtifactDigest, "sha256:") {
		return false
	}
	for _, dump := range m.DatabaseDumps {
		if dump.ConnectionID == connectionID && strings.HasPrefix(dump.Digest, "sha256:") && dump.ArchivePath != "" {
			return true
		}
	}
	return false
}

// LastDatabaseDumps is when a backup job last backed up each saved connection
// it has dumped: the start of the newest successful run whose archive holds
// that connection's native dump, by the test a restore applies. The runs are
// what count rather than the jobs' current lists, so a connection taken out of
// a job keeps the backups that still hold it, and one just added has none
// until a run has taken it. An imported run is another server's: the
// connection ids in its manifest are that server's, not this one's.
func (s *Store) LastDatabaseDumps(ctx context.Context) (map[int64]time.Time, error) {
	// Newest first, so the first run found holding a connection is its
	// answer; a run that dumped no database is not read at all.
	rows, err := s.st.DB.QueryContext(ctx,
		`SELECT started_at, manifest_json FROM backup_runs
		 WHERE status = ? AND artifact != '' AND imported = 0 AND instr(manifest_json, '"databaseDumps"') > 0
		 ORDER BY started_at DESC, id DESC`, string(StatusSuccess))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]time.Time{}
	for rows.Next() {
		var (
			started int64
			raw     string
		)
		if err := rows.Scan(&started, &raw); err != nil {
			return nil, err
		}
		var manifest Manifest
		// A manifest that cannot be read vouches for nothing in its archive.
		if json.Unmarshal([]byte(raw), &manifest) != nil {
			continue
		}
		for _, dump := range manifest.DatabaseDumps {
			if _, found := out[dump.ConnectionID]; !found && manifest.CoversDatabase(dump.ConnectionID) {
				out[dump.ConnectionID] = time.Unix(started, 0).UTC()
			}
		}
	}
	return out, rows.Err()
}

// LatestDatabaseDump is the newest successful run whose archive holds this
// connection's native dump, by the test a restore applies, with that dump's
// entry. ErrNoDatabaseDump says there is none.
func (s *Store) LatestDatabaseDump(ctx context.Context, connectionID int64) (int64, time.Time, DatabaseDump, error) {
	rows, err := s.st.DB.QueryContext(ctx,
		`SELECT id, started_at, manifest_json FROM backup_runs
		 WHERE status = ? AND artifact != '' AND imported = 0 AND instr(manifest_json, '"databaseDumps"') > 0
		 ORDER BY started_at DESC, id DESC`, string(StatusSuccess))
	if err != nil {
		return 0, time.Time{}, DatabaseDump{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			id, started int64
			raw         string
		)
		if err := rows.Scan(&id, &started, &raw); err != nil {
			return 0, time.Time{}, DatabaseDump{}, err
		}
		var manifest Manifest
		if json.Unmarshal([]byte(raw), &manifest) != nil || !manifest.CoversDatabase(connectionID) {
			continue
		}
		for _, dump := range manifest.DatabaseDumps {
			if dump.ConnectionID == connectionID {
				return id, time.Unix(started, 0).UTC(), dump, nil
			}
		}
	}
	if err := rows.Err(); err != nil {
		return 0, time.Time{}, DatabaseDump{}, err
	}
	return 0, time.Time{}, DatabaseDump{}, ErrNoDatabaseDump
}

// ErrNoDatabaseDump is a connection no successful backup holds a dump of.
var ErrNoDatabaseDump = errors.New("no successful backup holds a native dump of this database")

// VerifyDatabaseCoverage confirms the archive really holds the dump entries
// the manifest names for these connections, with the recorded sizes.
func (r *Runner) VerifyDatabaseCoverage(ctx context.Context, runID int64, connectionIDs []int64) error {
	run, archive, cleanup, err := r.localArtifact(ctx, runID)
	if err != nil {
		return err
	}
	defer cleanup()
	wanted := map[string]int64{}
	for _, id := range connectionIDs {
		if !run.Manifest.CoversDatabase(id) {
			return fmt.Errorf("backup manifest has no native dump for database connection %d", id)
		}
		for _, dump := range run.Manifest.DatabaseDumps {
			if dump.ConnectionID == id {
				wanted[dump.ArchivePath] = dump.Bytes
			}
		}
	}
	found := map[string]bool{}
	if err := walkArchive(ctx, archive, func(header *tar.Header, _ *tar.Reader) error {
		if size, ok := wanted[header.Name]; ok && header.Typeflag == tar.TypeReg && header.Size == size {
			found[header.Name] = true
		}
		return nil
	}); err != nil {
		return err
	}
	for name := range wanted {
		if !found[name] {
			return fmt.Errorf("database dump %s is missing from the archived entries", name)
		}
	}
	return nil
}

// RestoreDatabase extracts one recorded dump from a run's archive, checks it
// against the manifest digest and hands it to the Databases owner to load into
// the saved connection. `database` may name another database on the same
// server, so a restore drill never has to touch the live one.
func (r *Runner) RestoreDatabase(ctx context.Context, runID, connectionID int64, database string) (string, error) {
	if r.databases == nil {
		return "", errors.New("the database dump owner is unavailable")
	}
	if err := os.MkdirAll(r.stage, 0o700); err != nil {
		return "", err
	}
	directory, err := os.MkdirTemp(r.stage, "restore-db-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(directory)
	target, _, err := r.ExtractDatabaseDump(ctx, runID, connectionID, directory)
	if err != nil {
		return "", err
	}
	return r.databases.RestoreDatabase(ctx, connectionID, database, target)
}

// RestoreDatabaseDump loads the dump recorded at archivePath into one of this
// server's saved connections, which need not be the one it was taken from.
// It is how an imported run's dump goes back: the connection ids in that
// manifest are the other server's, so the dump is named by where it lies in
// the archive, and the connection it goes into must be of the same engine.
func (r *Runner) RestoreDatabaseDump(ctx context.Context, runID int64, archivePath string, connectionID int64, database string) (string, error) {
	if r.databases == nil {
		return "", errors.New("the database dump owner is unavailable")
	}
	target, err := r.databases.DescribeDatabase(ctx, connectionID)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(r.stage, 0o700); err != nil {
		return "", err
	}
	directory, err := os.MkdirTemp(r.stage, "restore-db-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(directory)
	run, archive, cleanup, err := r.localArtifact(ctx, runID)
	if err != nil {
		return "", err
	}
	defer cleanup()
	var selected *DatabaseDump
	if run.Manifest != nil && run.Manifest.Complete {
		for index := range run.Manifest.DatabaseDumps {
			if run.Manifest.DatabaseDumps[index].ArchivePath == archivePath {
				selected = &run.Manifest.DatabaseDumps[index]
			}
		}
	}
	if selected == nil || !strings.HasPrefix(selected.Digest, "sha256:") {
		return "", fmt.Errorf("run %d holds no native dump at %s", runID, archivePath)
	}
	if !strings.EqualFold(selected.Driver, target.Driver) {
		return "", fmt.Errorf("the dump is of a %s database and %s is %s; restore it into a connection of the same engine", selected.Driver, target.Name, target.Driver)
	}
	path, err := extractDump(ctx, archive, *selected, directory)
	if err != nil {
		return "", err
	}
	return r.databases.RestoreDatabase(ctx, connectionID, database, path)
}

// ExtractDatabaseDump writes one connection's native dump out of a run's
// archive into directory, checked against the digest the manifest recorded,
// and answers its path. The caller owns the directory.
func (r *Runner) ExtractDatabaseDump(ctx context.Context, runID, connectionID int64, directory string) (string, DatabaseDump, error) {
	run, archive, cleanup, err := r.localArtifact(ctx, runID)
	if err != nil {
		return "", DatabaseDump{}, err
	}
	defer cleanup()
	if run.Imported {
		return "", DatabaseDump{}, fmt.Errorf("run %d was imported: its connection ids are another server's; name the dump by its archive path", runID)
	}
	var selected *DatabaseDump
	for index := range run.Manifest.DatabaseDumps {
		if run.Manifest.DatabaseDumps[index].ConnectionID == connectionID {
			selected = &run.Manifest.DatabaseDumps[index]
		}
	}
	if selected == nil || !run.Manifest.CoversDatabase(connectionID) {
		return "", DatabaseDump{}, fmt.Errorf("run %d holds no native dump for database connection %d", runID, connectionID)
	}
	target, err := extractDump(ctx, archive, *selected, directory)
	if err != nil {
		return "", DatabaseDump{}, err
	}
	return target, *selected, nil
}

// extractDump writes one recorded dump out of an archive and proves it
// against the digest its manifest recorded.
func extractDump(ctx context.Context, archive ArchiveFile, selected DatabaseDump, directory string) (string, error) {
	target := filepath.Join(directory, filepath.Base(selected.File))
	extracted := false
	if err := walkArchive(ctx, archive, func(header *tar.Header, reader *tar.Reader) error {
		if header.Name != selected.ArchivePath || header.Typeflag != tar.TypeReg {
			return nil
		}
		file, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			return err
		}
		// Bounded by the size the manifest recorded: a tampered header cannot
		// make this fill the disk.
		_, copyErr := io.Copy(file, io.LimitReader(reader, selected.Bytes+1))
		closeErr := file.Close()
		if err := errors.Join(copyErr, closeErr); err != nil {
			return err
		}
		extracted = true
		return nil
	}); err != nil {
		return "", err
	}
	if !extracted {
		return "", fmt.Errorf("database dump %s is missing from the archive", selected.ArchivePath)
	}
	digest, err := fileDigest(ctx, target)
	if err != nil {
		return "", err
	}
	if digest != selected.Digest {
		return "", errors.New("extracted database dump does not match its recorded digest")
	}
	return target, nil
}

func walkArchive(ctx context.Context, archive ArchiveFile, visit func(*tar.Header, *tar.Reader) error) error {
	reader, release, err := archive.entries()
	if err != nil {
		return err
	}
	defer release()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		header, err := reader.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if err := visit(header, reader); err != nil {
			return err
		}
	}
}

// removedDumpError says what to do about a dump of a connection that has been
// forgotten. Taking it off a job that backs up nothing else would leave a job
// of nothing, which a save refuses, so that job is told so.
func removedDumpError(job *Job, id int64) error {
	if len(job.Sources) == 0 && len(job.DatabaseDumps) == 1 {
		return fmt.Errorf("this backup dumps only database connection %d, which has been removed; give it something else to back up, or delete it", id)
	}
	return fmt.Errorf("this backup dumps database connection %d, which has been removed; edit it and take the connection off", id)
}
