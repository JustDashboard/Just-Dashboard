package hublink

import (
	"context"
	"regexp"
	"slices"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// backupJobs (hub-link-protocol.md 7.8.2): what the hub needs to know of each
// backup job beyond the snapshot's backups.list[], which both links share and
// which stays as it is. Same jobs, joined by id.

// BackupJobFact is one entry of backupJobs.
type BackupJobFact struct {
	Archive *MoveArchive `json:"archive,omitempty"`
	ID      int64        `json:"id"`
	// Target is local, s3, b2, sftp or rclone.
	Target string `json:"target"`
	// Encrypted: its archives are sealed with this server's archive key.
	Encrypted bool `json:"encrypted"`
	// Recovery: it has a recovery plan, so backup.verify can test it.
	Recovery bool `json:"recovery"`
	// Peer and SourceJobID are set on a job backup.peer.connect made (7.9):
	// the keeper it writes to, and the job it copies.
	Peer        string `json:"peer,omitempty"`
	SourceJobID int64  `json:"sourceJobId,omitempty"`
	// Bytes is the size of its newest successful run, when it has one.
	Bytes *int64 `json:"bytes,omitempty"`
	// VerifiedAt and Verified are its newest finished restore test.
	VerifiedAt int64  `json:"verifiedAt,omitempty"`
	Verified   string `json:"verified,omitempty"`
}

// maxBackupJobs is the most entries backupJobs carries, as backups.list[].
const maxBackupJobs = 100

var (
	backupTargets  = []string{"local", "s3", "b2", "sftp", "rclone"}
	serverIDRule   = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z-]{7,63}$`)
	verifiedStates = []string{"passed", "failed", "couldNotRun"}
)

// backupJobsKey is the backupJobs entry of keyRegistry: operate scope, read
// from src each heartbeat (a few rows of the dashboard's own database).
func backupJobsKey(src func(context.Context) ([]BackupJobFact, error)) HeartbeatKey {
	return HeartbeatKey{
		Name: "backupJobs", Scope: accountlink.ScopeOperate, More: "backupJobsMore",
		Halve: halveBackupJobs, Bound: boundBackupJobs,
		Read: func(ctx context.Context, st accountlink.State) (any, bool, error) {
			if src == nil {
				return nil, false, nil
			}
			facts, err := src(ctx)
			if err != nil {
				return nil, false, err
			}
			out := keepBackupJobs(facts)
			for i, f := range out {
				if a := f.Archive; a != nil && (a.Sender != st.ServerID || a.JobID != f.ID || a.Keeper != f.Peer ||
					!f.Encrypted || f.Target != "sftp" || !a.Valid()) {
					out[i].Archive = nil
				}
			}
			return out, true, nil
		},
	}
}

// keepBackupJobs keeps what the rules of 7.8.2 allow: an entry that breaks one
// is left out whole, and an optional field that breaks its own is dropped.
// Never nil. The key bounds it to 100 (boundBackupJobs), so what is past
// that is counted and not silently gone.
func keepBackupJobs(in []BackupJobFact) []BackupJobFact {
	out := []BackupJobFact{}
	for _, f := range in {
		if f.ID < 1 || f.ID > 1<<53-1 || !slices.Contains(backupTargets, f.Target) {
			continue
		}
		if f.Peer != "" && !serverIDRule.MatchString(f.Peer) {
			f.Peer = ""
		}
		if f.Peer == "" || f.SourceJobID < 1 || f.SourceJobID > 1<<53-1 {
			f.Peer, f.SourceJobID = "", 0
		}
		if f.Bytes != nil && (*f.Bytes < 0 || *f.Bytes > 1<<53-1) {
			f.Bytes = nil
		}
		if f.VerifiedAt < 1 || !slices.Contains(verifiedStates, f.Verified) {
			f.VerifiedAt, f.Verified = 0, ""
		}
		out = append(out, f)
	}
	return out
}

// trimBackupJobs cuts l to keep entries. Jobs that write to no partner go
// first, from the end, and a partner's job only when nothing else is left: a
// hub that stops seeing a partner job cannot tell a cut from a pair that
// broke. What stays keeps its order.
func trimBackupJobs(l []BackupJobFact, keep int) []BackupJobFact {
	drop := len(l) - keep
	if drop <= 0 {
		return l
	}
	gone := make([]bool, len(l))
	for _, partners := range []bool{false, true} {
		for i := len(l) - 1; i >= 0 && drop > 0; i-- {
			if !gone[i] && (partners || l[i].Peer == "") {
				gone[i] = true
				drop--
			}
		}
	}
	out := make([]BackupJobFact, 0, keep)
	for i, f := range l {
		if !gone[i] {
			out = append(out, f)
		}
	}
	return out
}

// halveBackupJobs is the key's Halve: half the entries go, as trimBackupJobs
// chooses them.
func halveBackupJobs(v any) (any, int) {
	l := v.([]BackupJobFact)
	if len(l) == 0 {
		return l, 0
	}
	keep := len(l) / 2
	return trimBackupJobs(l, keep), len(l) - keep
}

// boundBackupJobs is the key's Bound: at most 100 entries, the rest counted.
func boundBackupJobs(v any) (any, int) {
	l := v.([]BackupJobFact)
	if len(l) <= maxBackupJobs {
		return l, 0
	}
	return trimBackupJobs(l, maxBackupJobs), len(l) - maxBackupJobs
}
