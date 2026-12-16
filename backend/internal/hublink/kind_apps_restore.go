package hublink

import (
	"context"
	"fmt"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// backup.key.recipient, backup.key.seal and project.restore
// (hub-link-protocol.md 7.10.6, 7.10.7): moving an app with its data from a
// sender to a server that already keeps the sender's backups (7.9.3). The
// target answers the public half of a key it keeps and writes it into the
// folder it keeps for the sender; the source reads it from there over its own
// partner link, seals its archive key to it and writes the sealed file back
// over that link. The archive key is in no command, result or heartbeat, not
// even sealed: the hub carries a public recipient, and names none.

// The kinds' names.
const (
	KindBackupKeyRecipient = "backup.key.recipient"
	KindBackupKeySeal      = "backup.key.seal"
	KindProjectRestore     = "project.restore"
)

// The phases of a project.restore job, in order (7.10.7): the hub's words.
const (
	RestoreImporting = "importing"
	RestoreRestoring = "restoring"
	RestoreDeploying = "deploying"
)

// maxUnixSeconds is the most notBefore may say: 2^53 − 1, as every integer of
// the protocol.
const maxUnixSeconds = 1<<53 - 1

// RestoreArgs is project.restore's arguments: the sender whose backups this
// server keeps, its partner job whose archive is restored, the time before
// which no run of it is taken (the source's clock, when its app was stopped),
// the template, and the name the project takes here.
type RestoreArgs struct {
	Sender    string
	JobID     int64
	NotBefore int64
	Template  string
	Name      string
	Archive   *MoveArchive
	Drill     bool
}

// SealArgs is backup.key.seal's arguments: the keeper the key goes to.
type SealArgs struct {
	Peer string
}

// RestoreHost is the part of AppsHost these kinds run on
// (api/hub_apps_stop.go, api/hub_apps_restore.go).
type RestoreHost interface {
	// TransferRecipient is the public half of the key this server opens a
	// sealed archive key with, made once, after it wrote it into the folder
	// it keeps for sender and made the place the sealed file goes.
	TransferRecipient(ctx context.Context, c accountlink.CommandContext, sender string) (string, error)
	// SealArchiveKey reads the recipient from keeper a.Peer over this
	// server's partner link to it, encrypts this server's archive key to it
	// and writes the sealed file there, answering the recipient. It spends
	// the destructive budget.
	SealArchiveKey(ctx context.Context, c accountlink.CommandContext, a SealArgs) (string, error)
	// StartRestore refuses what 7.10.7 refuses before a job, spends the
	// destructive budget, records the job of command c and runs it, detached
	// from the command.
	StartRestore(ctx context.Context, c accountlink.CommandContext, a RestoreArgs) error
	// ResumeRestore settles a project.restore job found running at start: it
	// goes on from the phase it reached, or fails it cleanly.
	ResumeRestore(ctx context.Context, j *Job) error
}

// restoreKinds are backup.key.recipient, backup.key.seal and project.restore
// over h.
func restoreKinds(h RestoreHost) []Kind {
	return []Kind{
		{Kind: accountlink.Kind{
			Name: KindBackupKeyRecipient, Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
			Parse: parseKeyRecipient, Target: func(v any) string { return v.(string) },
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				r, err := h.TransferRecipient(ctx, c, v.(string))
				if err != nil {
					return accountlink.Answer{}, err
				}
				return accountlink.Answer{
					Output: "The key an archive key is sealed to is in the folder this server keeps for " + v.(string),
					Data:   map[string]any{"recipient": r},
				}, nil
			},
		}},
		{Kind: accountlink.Kind{
			Name: KindBackupKeySeal, Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
			Parse: parseKeySeal, Target: func(v any) string { return v.(SealArgs).Peer },
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				r, err := h.SealArchiveKey(ctx, c, v.(SealArgs))
				if err != nil {
					return accountlink.Answer{}, err
				}
				return accountlink.Answer{
					Output: "This server's archive key is with " + v.(SealArgs).Peer + ", sealed to the key that server named; only it can open it",
					Data:   map[string]any{"recipient": r},
				}, nil
			},
		}},
		{
			Kind: accountlink.Kind{
				Name: KindProjectRestore, Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
				Parse: argsWithin(maxTemplateArgs, parseProjectRestore), Target: func(v any) string { return v.(RestoreArgs).Name },
				Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
					a := v.(RestoreArgs)
					if err := h.StartRestore(ctx, c, a); err != nil {
						return accountlink.Answer{}, err
					}
					return JobStarted(fmt.Sprintf("restoring %s from the backups this server keeps for %s", a.Name, a.Sender)), nil
				},
			},
			Resume: h.ResumeRestore,
		},
	}
}

func parseKeyRecipient(a map[string]any) (any, error) {
	if err := onlyArgs(a, "sender"); err != nil {
		return nil, err
	}
	return stringArg(a, "sender", serverIDPattern)
}

func parseKeySeal(a map[string]any) (any, error) {
	if err := onlyArgs(a, "peer"); err != nil {
		return nil, err
	}
	peer, err := stringArg(a, "peer", serverIDPattern)
	if err != nil {
		return nil, err
	}
	return SealArgs{Peer: peer}, nil
}

func parseProjectRestore(a map[string]any) (any, error) {
	_, exact := a["archive"]
	if exact {
		if err := exactKeys(a, "sender", "jobId", "archive", "drill", "template", "name"); err != nil {
			return nil, err
		}
	} else if err := onlyArgs(a, "sender", "jobId", "notBefore", "template", "name"); err != nil {
		return nil, err
	}
	var r RestoreArgs
	var err error
	if r.Sender, err = stringArg(a, "sender", serverIDPattern); err != nil {
		return nil, err
	}
	if r.JobID, err = intArg(a, "jobId", 1, 1<<53-1); err != nil {
		return nil, err
	}
	if !exact {
		if r.NotBefore, err = intArg(a, "notBefore", 1, maxUnixSeconds); err != nil {
			return nil, err
		}
	}
	t, err := parseProjectImport(map[string]any{"template": a["template"], "name": a["name"]})
	if err != nil {
		return nil, err
	}
	imported := t.(projectImportArgs)
	r.Template, r.Name = imported.Template, imported.Name
	if exact {
		var ok bool
		r.Drill, ok = a["drill"].(bool)
		pin, err := parseMoveArchive(a["archive"])
		if err != nil || !ok || pin.JobID != r.JobID || pin.Sender != r.Sender || pin.Project != r.Name {
			return nil, fmt.Errorf("the pinned archive and drill mode must match this restore")
		}
		r.Archive = &pin
	}
	return r, nil
}
