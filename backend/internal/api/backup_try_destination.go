package api

import (
	"net/http"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"golang.org/x/crypto/ssh"
)

// backupTryRequest is a destination as the job form holds it, before it is
// saved. JobID names the job being edited, whose sealed keys stand in for
// keys the form leaves blank, and whose pinned host key holds for the same
// SFTP server, as they would once saved.
type backupTryRequest struct {
	JobID         int64                  `json:"jobId,omitempty"`
	TargetKind    backups.TargetKind     `json:"targetKind"`
	Target        backups.TargetConfig   `json:"target"`
	Secrets       *backups.TargetSecrets `json:"secrets,omitempty"`
	ForgetHostKey bool                   `json:"forgetHostKey,omitempty"`
}

// handleBackupTestDestination tries a destination as typed: the checks a save
// makes of it, then the same probe as a job's test (a write and its removal,
// a bucket's answer, an SFTP sign-in). Nothing is stored, no job changes, and
// a host key the server presents is answered, never pinned. A destination
// that cannot be reached is an answer (ok: false), not a failed request.
func (s *Server) handleBackupTestDestination(w http.ResponseWriter, r *http.Request) error {
	var req backupTryRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if !req.TargetKind.Valid() {
		return httpx.BadRequest("targetKind must be one of local, s3, b2, sftp, rclone")
	}
	target := req.Target
	if err := backups.ValidateTarget(req.TargetKind, &target); err != nil {
		return httpx.Refused(err)
	}
	if req.TargetKind == backups.TargetLocal {
		// files.Resolve, inside, bounds which directories may be written to.
		resolved, err := s.modules.backupStore.CheckLocalDestination(target.Path)
		if err != nil {
			return httpx.Refused(err)
		}
		target.Path = resolved
	}
	var job *backups.Job
	if req.JobID > 0 {
		found, err := s.modules.backupStore.Get(r.Context(), req.JobID)
		if err != nil {
			return mapBackupError(err)
		}
		job = found
	}
	secrets := req.Secrets
	if secrets.Empty() && job != nil && job.Peer == "" && job.TargetKind == req.TargetKind {
		saved, err := s.modules.backupStore.Secrets(r.Context(), job.ID)
		if err != nil {
			return httpx.Internal(err)
		}
		secrets = saved
	}
	if secrets == nil {
		secrets = &backups.TargetSecrets{}
	}
	if req.TargetKind == backups.TargetSFTP {
		switch {
		case req.ForgetHostKey:
			target.HostKey = ""
		case target.HostKey == "" && job != nil && job.TargetKind == backups.TargetSFTP && backups.SameSFTPServer(job.Target, target):
			// The key the job's next run would insist on.
			target.HostKey = job.Target.HostKey
		}
		target.HostKeyFingerprint = ""
		if target.HostKey != "" {
			key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(target.HostKey))
			if err != nil {
				return httpx.BadRequest("the pinned host key is not an SSH public key line")
			}
			target.HostKey = strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key)))
			target.HostKeyFingerprint = backups.FingerprintHostKey(key)
		}
	} else {
		target.HostKey, target.HostKeyFingerprint = "", ""
	}
	probe := &backups.Job{Name: "destination test", TargetKind: req.TargetKind, Target: target}
	ctx, cancel := timeoutCtx(r, 2*time.Minute)
	defer cancel()
	var err error
	if req.TargetKind == backups.TargetLocal {
		// The folders the probe makes are taken away again.
		err = backups.TryLocalTarget(ctx, target.Path)
	} else {
		// noteHostKey records a key the server presents on the probe alone.
		err = backups.TestTarget(ctx, probe, secrets, noteHostKey)
	}
	result := map[string]any{"ok": err == nil}
	// The error is the destination's answer to the operator; the audit entry
	// keeps whether it worked and never what was sent.
	detail := map[string]any{"ok": err == nil}
	if err != nil {
		result["error"] = err.Error()
	}
	if req.JobID > 0 {
		detail["jobId"] = req.JobID
	}
	if probe.Target.HostKey != "" {
		result["hostKey"], result["hostKeyFingerprint"] = probe.Target.HostKey, probe.Target.HostKeyFingerprint
		detail["hostKeyFingerprint"] = probe.Target.HostKeyFingerprint
	}
	httpx.SetAudit(r, "backup.target.test", string(req.TargetKind), detail)
	httpx.JSON(w, http.StatusOK, result)
	return nil
}
