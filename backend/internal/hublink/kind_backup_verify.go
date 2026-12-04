package hublink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// backup.verify (hub-link-protocol.md 7.9.4): the hub asks for the Backups
// page's restore test of one job's newest successful run, for Just Hub's
// restore tests. A long kind: the result says the test started, and the job
// ends with how it went.

// KindBackupVerify is the kind's name on the wire.
const KindBackupVerify = "backup.verify"

// BackupVerifyHost runs the restore tests backup.verify asks for, through the
// code the Backups page's own test takes (api/hub_backup_verify.go).
type BackupVerifyHost interface {
	// StartRestoreTest starts the test of job jobID's newest successful run
	// as the job of command c, and returns once it runs. It refuses with
	// not_found (no such job, or no run to test), not_supported (no
	// recovery plan) or busy (a test runs now, whoever started it).
	StartRestoreTest(ctx context.Context, c accountlink.CommandContext, jobID int64) error
	// ResumeRestoreTest settles a backup.verify job found running at start:
	// a test that ended before the restart is reported as it ended, one the
	// restart cut short fails, as the Backups page records it.
	ResumeRestoreTest(ctx context.Context, j *Job) error
}

// backupVerifyKinds is backup.verify, run by h. Nil without a host.
func backupVerifyKinds(h BackupVerifyHost) []Kind {
	if h == nil {
		return nil
	}
	return []Kind{{
		Kind: accountlink.Kind{
			Name: KindBackupVerify, Scope: accountlink.ScopeOperate, Capability: "backups.verify",
			Parse: parseVerifyArgs,
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				id := v.(int64)
				if err := h.StartRestoreTest(ctx, c, id); err != nil {
					return accountlink.Answer{}, err
				}
				return JobStarted(fmt.Sprintf("a restore test of backup job %d started", id)), nil
			},
			Target: func(v any) string { return fmt.Sprintf("job:%d", v.(int64)) },
		},
		Resume: h.ResumeRestoreTest,
	}}
}

// maxVerifyDetail is the longest detail a backup.verify job carries.
const maxVerifyDetail = 200

// VerifyDetail is the Backups page's sentence as the job's data may carry it:
// the text rule of 5.3, cut to its length. "" when nothing of it is left.
func VerifyDetail(s string) string { return fleetText(s, maxVerifyDetail) }

// parseVerifyArgs is step 12 for {"jobId": int}: exactly that key, an integer from
// 1 to 2^53 - 1.
func parseVerifyArgs(a map[string]any) (any, error) {
	n, ok := a["jobId"].(json.Number)
	if len(a) != 1 || !ok {
		return nil, errors.New("takes exactly jobId")
	}
	id, err := n.Int64()
	if err != nil || id < 1 || id > 1<<53-1 {
		return nil, errors.New("jobId must be an integer from 1 to 2^53 - 1")
	}
	return id, nil
}
