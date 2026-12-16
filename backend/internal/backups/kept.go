package backups

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// What the hub link's project.restore (hub-link-protocol.md 7.10.7) reads of
// the folder this server keeps for a backup partner. That folder is written
// by the partner's own account, which can put anything there: a link to a
// file of this host, a pipe, an archive that is not what its manifest says,
// a manifest that names any path. So it is read as any destination is read,
// through the local destination's reader, which opens no link and nothing
// but a regular file, reads at most what a file held when it was opened, and
// proves every archive against its manifest before it is recorded; and an
// archive is restored only into directories the caller names, never into a
// path its manifest gives.

// KeptArchives lists the archives in dest, a local directory, with what each
// manifest says once it is opened with a key this server holds. Archives this
// server wrote itself are left out, as in a catalogue.
func (r *Runner) KeptArchives(ctx context.Context, dest Destination) ([]CatalogueArchive, error) {
	if dest.Kind != TargetLocal {
		return nil, errors.New("a kept folder is a directory on this server")
	}
	dest.Foreign = true
	if err := r.store.prepareDestination(&dest); err != nil {
		return nil, err
	}
	reader, err := r.store.openDestination(ctx, dest.job(), nil, nil)
	if err != nil {
		return nil, err
	}
	defer reader.close()
	archives, _, _, err := r.readCatalogue(ctx, reader, nil)
	return archives, err
}

// RestoreSourcesInto writes the recorded sources of a run's archive into the
// directories roots names, by archive root (source-0001), keeping each
// entry's owner. Entries of a root it does not name stay in the archive. Each
// directory is resolved through the file service, so a root restriction on
// this host holds. An imported run is read only from the copy its import kept
// on this server, never from the folder it was imported from.
func (r *Runner) RestoreSourcesInto(ctx context.Context, runID int64, roots map[string]string) (*RestoreResult, error) {
	return r.restoreSourcesInto(ctx, runID, roots, nil)
}

// RestoreMovedSourcesInto requires the private copy and compares the bytes
// written to the permanent volumes before a deployment can be queued.
func (r *Runner) RestoreMovedSourcesInto(ctx context.Context, runID int64, roots map[string]string, spare MoveSpare) (*RestoreResult, error) {
	return r.restoreSourcesInto(ctx, runID, roots, &spare)
}

func (r *Runner) restoreSourcesInto(ctx context.Context, runID int64, roots map[string]string, spare *MoveSpare) (*RestoreResult, error) {
	if len(roots) == 0 {
		return nil, errors.New("name at least one source to restore")
	}
	run, err := r.store.Run(ctx, runID)
	if err != nil {
		return nil, err
	}
	if run.Imported {
		if _, ok := r.localCopy(ctx, run); !ok {
			return nil, fmt.Errorf("run %d has no copy of its archive on this server that still proves its digest", runID)
		}
	}
	plan := restorePlan{roots: map[string]string{}, owners: true, dirsOnly: true, moveRoots: spare != nil}
	var targets []string
	for root, dir := range roots {
		resolved, err := r.store.paths.Resolve(dir)
		if err != nil {
			return nil, err
		}
		if resolved == "/" {
			return nil, errors.New("refusing to restore directly over /")
		}
		info, err := os.Lstat(resolved)
		if err != nil {
			return nil, err
		}
		if !info.IsDir() {
			return nil, fmt.Errorf("%s is not a directory", resolved)
		}
		plan.roots[root] = resolved
		targets = append(targets, resolved)
	}
	// Bounded by the space the targets' filesystems have, less the reserve
	// every bounded restore leaves: an archive that expands without end
	// stops there. Its entries are bounded by the inodes they would take,
	// less a twentieth of the filesystem's own: a volume of a mail or photo
	// app holds far more files than the Backups page's bound, and what it
	// may not do is leave the host with no inode to make a file with.
	var room int64
	entries := int64(-1)
	for _, target := range targets {
		free, err := freeSpace(target)
		if err != nil {
			return nil, err
		}
		if free -= restoreReserve; room == 0 || free < room {
			room = free
		}
		n, err := entriesRoom(target, free)
		if err != nil {
			return nil, err
		}
		if entries < 0 || n < entries {
			entries = n
		}
	}
	if room <= 0 {
		return nil, fmt.Errorf("there is not room to restore into %s and leave 256 MiB free", strings.Join(targets, ", "))
	}
	if entries <= 0 {
		return nil, fmt.Errorf("there are not inodes free to restore into %s and leave a twentieth of them", strings.Join(targets, ", "))
	}
	plan.maxEntries = int(min(entries, int64(math.MaxInt32)))
	run, archive, cleanup, err := r.localArtifact(ctx, runID)
	if err != nil {
		return nil, err
	}
	defer cleanup()
	if spare != nil && !spare.matches(run, archive) {
		return nil, errors.New("the verified archive is no longer available")
	}
	res, err := extractArchiveBounded(ctx, archive, "", runID, room, plan)
	if err == nil && spare != nil {
		err = verifyMovedFiles(ctx, archive, plan.roots, res)
		if err == nil {
			err = verifyArtifact(ctx, archive.Path, run)
		}
	}
	if res != nil {
		res.Destination, res.Targets = "", targets
	}
	return res, err
}

// ErrNotAdopted is an archive whose own record names a run this server has
// already imported, where that run is not this archive of this folder with a
// copy here that proves it.
var ErrNotAdopted = errors.New("the archive names a run imported here that is not this archive of this folder")

// AdoptedRun is the run an earlier import made of archive from dest, a kept
// folder, once it is shown to be that very archive: a run of an imported job
// whose destination is dest, whose artifact is archive's key, with a copy on
// this server that still proves its digest. An archive whose record names a
// run imported from elsewhere, or one imported without a copy, is
// ErrNotAdopted, and nothing is read from it.
func (r *Runner) AdoptedRun(ctx context.Context, dest Destination, archive CatalogueArchive) (int64, error) {
	if archive.ImportedRun == 0 {
		return 0, nil
	}
	if dest.Kind != TargetLocal {
		return 0, errors.New("a kept folder is a directory on this server")
	}
	if err := r.store.prepareDestination(&dest); err != nil {
		return 0, err
	}
	run, err := r.store.Run(ctx, archive.ImportedRun)
	if err != nil {
		return 0, fmt.Errorf("%w: %v", ErrNotAdopted, err)
	}
	if !run.Imported || run.Artifact != archive.Key {
		return 0, ErrNotAdopted
	}
	job, err := r.store.Get(ctx, run.JobID)
	if err != nil || !job.Imported || job.TargetKind != TargetLocal || !sameDestination(TargetLocal, job.Target, dest.Target) {
		return 0, ErrNotAdopted
	}
	if _, ok := r.localCopy(ctx, run); !ok {
		return 0, fmt.Errorf("%w: run %d has no copy on this server that proves its digest", ErrNotAdopted, run.ID)
	}
	return run.ID, nil
}

// ErrKeptInPlace is a restore in place of a run imported from a folder this
// server keeps for a backup partner.
var ErrKeptInPlace = errors.New("this backup was adopted from the folder this server keeps for another server, which that server's account writes, so the paths its manifest names are not restored on this host; restore it into a directory instead")

// WithKeptFolders names where this server keeps its backup partners'
// folders: a run imported from one is never restored in place, since its
// manifest, which names the paths, is the partner's word.
func (r *Runner) WithKeptFolders(root string) *Runner {
	r.keptRoot = filepath.Clean(root)
	return r
}

// refuseKeptInPlace is ErrKeptInPlace for a run imported from a kept folder.
func (r *Runner) refuseKeptInPlace(ctx context.Context, run *Run) error {
	if r.keptRoot == "" || !run.Imported {
		return nil
	}
	job, err := r.store.Get(ctx, run.JobID)
	if err != nil {
		return err
	}
	if job.TargetKind != TargetLocal {
		return nil
	}
	rel, err := filepath.Rel(r.keptRoot, filepath.Clean(job.Target.Path))
	if err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return ErrKeptInPlace
	}
	return nil
}

// restoreReserve is what a bounded restore leaves free on the filesystem it
// writes to.
const restoreReserve = 256 << 20

// entriesRoom is how many entries a restore into dir may write: the inodes
// its filesystem has free less a twentieth of all it has, or, on one that
// keeps no count of inodes (btrfs), one entry for each 4 KiB of room, since
// each takes at least that much of what is left.
func entriesRoom(dir string, room int64) (int64, error) {
	free, total, err := freeInodes(dir)
	if err != nil {
		return 0, err
	}
	if total == 0 {
		return room / 4096, nil
	}
	return free - total/20, nil
}

// freeInodes is the inodes a directory's filesystem has free and has in all;
// both 0 on one that keeps no count. A variable so a test can stand in for a
// filesystem short of them.
var freeInodes = func(dir string) (free, total int64, err error) {
	var fs syscall.Statfs_t
	if err := syscall.Statfs(dir, &fs); err != nil {
		return 0, 0, err
	}
	return int64(min(fs.Ffree, 1<<62)), int64(min(fs.Files, 1<<62)), nil
}

// freeSpace is what a directory's filesystem has free for this process. A
// variable so a test can stand in for a full disk.
var freeSpace = func(dir string) (int64, error) {
	var fs syscall.Statfs_t
	if err := syscall.Statfs(dir, &fs); err != nil {
		return 0, err
	}
	return int64(min(fs.Bavail*uint64(fs.Bsize), 1<<62)), nil
}

// OriginRun is the job of the server that took the archive and when its run
// began: by the archive's own manifest once this server opened it, else by
// the manifest beside it, else by its name.
func (a CatalogueArchive) OriginRun() (jobID int64, started time.Time) {
	if a.manifest != nil && a.manifest.Origin != nil {
		return a.manifest.Origin.JobID, a.manifest.Origin.StartedAt
	}
	started = a.origin.StartedAt
	if started.IsZero() && a.StartedAt != nil {
		started = *a.StartedAt
	}
	return a.origin.JobID, started
}

// Finished says whether the archive was written whole: its manifest is
// beside it and holds it to its size and origin, whether or not this server
// holds the key that opens it yet.
func (a CatalogueArchive) Finished() bool {
	return a.Manifest == "sidecar" && (a.Openable || a.NeedsKey)
}
