package backups

import (
	"context"
	"errors"
	"fmt"
	"os"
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
	plan := restorePlan{roots: map[string]string{}, owners: true, dirsOnly: true}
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
	_, archive, cleanup, err := r.localArtifact(ctx, runID)
	if err != nil {
		return nil, err
	}
	defer cleanup()
	res, err := extractArchiveBounded(ctx, archive, "", runID, 0, plan)
	if res != nil {
		res.Destination, res.Targets = "", targets
	}
	return res, err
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
