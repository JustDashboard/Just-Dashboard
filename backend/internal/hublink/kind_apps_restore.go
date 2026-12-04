package hublink

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// backup.key.seal and project.restore (hub-link-protocol.md 7.10.6, 7.10.7):
// moving an app with its data from a sender to a server that already keeps
// the sender's backups (7.9.3). The source seals its archive key to the key
// the target answered for backup.key.recipient; the target opens it, adopts
// the archives from the folder it keeps for the sender, opens the project
// from the template, restores its volumes into the volumes the new project
// mounts, and deploys it. The hub carries the sealed key and never the key.

// The kinds' names.
const (
	KindBackupKeySeal  = "backup.key.seal"
	KindProjectRestore = "project.restore"
)

// The phases of a project.restore job, in order (7.10.7). A template holds
// no database connection of the Databases owner, so there is no databases
// phase: a single-container app's data is its volumes.
const (
	RestoreOpening   = "opening"
	RestoreImporting = "importing"
	RestoreDefining  = "defining"
	RestoreRestoring = "restoring"
	RestoreDeploying = "deploying"
)

// maxSealedArg is the most an armored age file of one archive key takes
// (7.10): the key is a few lines, its armor a few more.
const maxSealedArg = 8 << 10

const sealedArmorHeader = "-----BEGIN AGE ENCRYPTED FILE-----"

// An age X25519 recipient, in the Bech32 alphabet.
var recipientArgPattern = regexp.MustCompile(`^age1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$`)

// RestoreArgs is project.restore's arguments.
type RestoreArgs struct {
	Sender, Project, Template, Sealed string
}

// SealArgs is backup.key.seal's arguments.
type SealArgs struct {
	Recipient, Peer string
}

// RestoreHost is the part of AppsHost these two kinds run on
// (api/hub_apps_restore.go).
type RestoreHost interface {
	// SealArchiveKey answers this server's archive key, the file "Export
	// key…" saves, encrypted to recipient as an armored age file, after the
	// refusals of 7.10.6. It changes nothing.
	SealArchiveKey(ctx context.Context, c accountlink.CommandContext, a SealArgs) (string, error)
	// StartRestore refuses what 7.10.7 refuses before a job, spends the
	// destructive budget, records the job of command c and runs it, detached
	// from the command.
	StartRestore(ctx context.Context, c accountlink.CommandContext, a RestoreArgs) error
	// ResumeRestore settles a project.restore job found running at start: it
	// goes on from the phase it reached, or fails it cleanly.
	ResumeRestore(ctx context.Context, j *Job) error
}

// restoreKinds are backup.key.seal and project.restore over h.
func restoreKinds(h RestoreHost) []Kind {
	return []Kind{
		{Kind: accountlink.Kind{
			Name: KindBackupKeySeal, Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
			Parse: parseKeySeal, Target: func(v any) string { return v.(SealArgs).Peer },
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				sealed, err := h.SealArchiveKey(ctx, c, v.(SealArgs))
				if err != nil {
					return accountlink.Answer{}, err
				}
				return accountlink.Answer{
					Output: "This server's archive key, sealed to the key named; only the server holding that key can open it",
					Data:   map[string]any{"sealed": sealed},
				}, nil
			},
		}},
		{
			Kind: accountlink.Kind{
				Name: KindProjectRestore, Scope: accountlink.ScopeMaintain, Capability: CapabilityAppsTransfer,
				Parse: parseProjectRestore, Target: func(v any) string { return v.(RestoreArgs).Project },
				Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
					a := v.(RestoreArgs)
					if err := h.StartRestore(ctx, c, a); err != nil {
						return accountlink.Answer{}, err
					}
					return JobStarted(fmt.Sprintf("restoring %s from the backups this server keeps for %s", a.Project, a.Sender)), nil
				},
			},
			Resume: h.ResumeRestore,
		},
	}
}

func parseKeySeal(a map[string]any) (any, error) {
	if err := onlyArgs(a, "recipient", "peer"); err != nil {
		return nil, err
	}
	var s SealArgs
	var err error
	if s.Recipient, err = stringArg(a, "recipient", recipientArgPattern); err != nil {
		return nil, err
	}
	if s.Peer, err = stringArg(a, "peer", serverIDPattern); err != nil {
		return nil, err
	}
	return s, nil
}

func parseProjectRestore(a map[string]any) (any, error) {
	if err := onlyArgs(a, "sender", "project", "template", "sealed"); err != nil {
		return nil, err
	}
	var r RestoreArgs
	var err error
	if r.Sender, err = stringArg(a, "sender", serverIDPattern); err != nil {
		return nil, err
	}
	if r.Project, err = stringArg(a, "project", projectArgPattern); err != nil {
		return nil, err
	}
	t, err := parseProjectImport(map[string]any{"template": a["template"], "name": r.Project})
	if err != nil {
		return nil, err
	}
	r.Template = t.(projectImportArgs).Template
	sealed, ok := a["sealed"].(string)
	if !ok || len(sealed) > maxSealedArg || !strings.HasPrefix(strings.TrimLeft(sealed, " \t\r\n"), sealedArmorHeader) {
		return nil, fmt.Errorf("sealed must be an armored age file of at most %d bytes", maxSealedArg)
	}
	if strings.ContainsRune(sealed, 0) {
		return nil, errors.New("sealed must be an armored age file")
	}
	r.Sealed = sealed
	return r, nil
}
