package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// What the hub link's kinds of protocol 2 share on this side
// (hub-link-protocol.md 7.6). Each feature's host is a file of its own,
// hub_<feature>.go, set in initHubLink with one line.

// hubSpend spends one of the destructive budget under the command's actor,
// "hub:<hub name>", as the routes behind s.destructive do for a person. A
// spent budget is the result failed with the reason budget.
func (s *Server) hubSpend(c accountlink.CommandContext) error {
	return hublink.BudgetSpent(s.allowDestructive(c.Actor))
}

// hubBackupJobs is backupJobs (7.8.2): every backup job the snapshot's
// backups.list[] reports, in its order, with what the hub needs beyond it.
// Nil without backups.
func (s *Server) hubBackupJobs() func(context.Context) ([]hublink.BackupJobFact, error) {
	store := s.modules.backupStore
	if store == nil {
		return nil
	}
	return func(ctx context.Context) ([]hublink.BackupJobFact, error) {
		jobs, err := store.List(ctx)
		if err != nil {
			return nil, err
		}
		own := s.archiveLink(ctx)
		out := make([]hublink.BackupJobFact, 0, len(jobs))
		for _, j := range jobs {
			// An imported job is another server's record, never one of this
			// server's backups (backupsInfo leaves it out the same way).
			if j.Imported {
				continue
			}
			f := hublink.BackupJobFact{
				ID: j.ID, Target: string(j.TargetKind), Encrypted: j.Encrypt, Recovery: j.Recovery != nil,
				Peer: j.Peer, SourceJobID: j.SourceJobID,
			}
			if own != "" {
				if a := store.SentArchive(ctx, j); a != nil && a.Sender == own {
					f.Archive = wireArchive(*a)
				}
			}
			if n, ok, err := newestSuccessBytes(ctx, s.Store.DB, j.ID); err != nil {
				return nil, err
			} else if ok {
				f.Bytes = &n
			}
			if err := newestRestoreTest(ctx, s.Store.DB, j.ID, &f); err != nil {
				return nil, err
			}
			out = append(out, f)
		}
		return out, nil
	}
}

// newestSuccessBytes is the size of a job's newest successful run.
func newestSuccessBytes(ctx context.Context, db *sql.DB, jobID int64) (int64, bool, error) {
	var n int64
	err := db.QueryRowContext(ctx,
		`SELECT size_bytes FROM backup_runs WHERE job_id = ? AND status = ? ORDER BY started_at DESC, id DESC LIMIT 1`,
		jobID, string(backups.StatusSuccess)).Scan(&n)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	return n, err == nil, err
}

// newestRestoreTest fills verifiedAt and verified from a job's newest restore
// test that ended: passed; couldNotRun when it ended with no verdict on the
// backup (no room, Docker stopped answering, interrupted); otherwise failed
// (one whose clean-up failed is not accepted, so it reads as failed). One
// still running is not an answer yet.
func newestRestoreTest(ctx context.Context, db *sql.DB, jobID int64, f *hublink.BackupJobFact) error {
	var state, raw string
	err := db.QueryRowContext(ctx,
		`SELECT t.state, t.record_json FROM backup_restore_tests t JOIN backup_runs r ON r.id = t.run_id
		 WHERE r.job_id = ? AND t.state IN ('passed', 'failed', 'cleanup_failed') ORDER BY t.id DESC LIMIT 1`, jobID).Scan(&state, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var rec backups.RestoreVerification
	if json.Unmarshal([]byte(raw), &rec) != nil || rec.EndedAt == nil {
		return nil
	}
	f.VerifiedAt, f.Verified = rec.EndedAt.Unix(), "failed"
	switch {
	case state == "passed":
		f.Verified = "passed"
	case rec.CouldNotRun():
		// No verdict on the backup: the hub tells it from one that failed.
		f.Verified = "couldNotRun"
	}
	return nil
}
