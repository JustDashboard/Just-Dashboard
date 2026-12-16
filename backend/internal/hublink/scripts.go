package hublink

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

const (
	KindScriptRun  = "script.run"
	MaxScripts     = 32
	ScriptDeadline = 25 * time.Minute
)

var (
	scriptID         = regexp.MustCompile(`^[a-z][a-z0-9._-]{0,63}$`)
	scriptRevision   = regexp.MustCompile(`^[0-9a-f]{64}$`)
	ErrScriptChanged = errors.New("the script or its approval changed; review it again")
	ErrScriptLink    = errors.New("script approval needs this active link at maintain scope with the switch on")
	ErrScriptFiles   = errors.New("check the script folder, file ownership, contents and limits on this server")
)

// ScriptUnit is generated locally before claiming the job. Recovery can
// address only this run's transient service, never a caller-chosen unit.
type ScriptUnit [10]byte

// ScriptHost has no entry point for a caller-supplied program, argument or
// account. Launch takes the bytes read and verified here, never a pathname.
// Policy covers the fixed interpreter, limits, isolation and environment.
type ScriptHost struct {
	Identity, Limits string
	Policy           []string
	Files            func() ([]ScriptFile, error)
	Spend            func(accountlink.CommandContext) error
	Launch           func(context.Context, ScriptUnit, string) (wait func() error, err error)
	Stop             func(ScriptUnit) bool
}

type ScriptFile struct {
	ID, Source string
	// Stamp includes the inode and change time. Even putting the original
	// bytes back after an edit requires another local decision.
	Stamp string
}

// A pin lives inside this link's capability grant. The switch and the
// approvals disappear in the very same write on disable or disconnect.
type scriptPin struct {
	Revision string `json:"revision"`
	Stamp    string `json:"stamp"`
	Approved bool   `json:"approved"`
}

type ScriptRef struct {
	ID       string `json:"id"`
	Revision string `json:"revision"`
}

// ScriptReview is for the owner's local session alone. Only a ScriptRef
// ever goes into a heartbeat.
type ScriptReview struct {
	ScriptRef
	Source   string `json:"source"`
	Saved    bool   `json:"saved"`
	Approved bool   `json:"approved"`
	stamp    string
}

type ScriptList struct {
	ServerID string         `json:"serverId"`
	Identity string         `json:"identity"`
	Limits   string         `json:"limits"`
	Scripts  []ScriptReview `json:"scripts"`
}

func ValidScriptID(id string) bool { return scriptID.MatchString(id) }

func (r ScriptRef) Valid() bool { return ValidScriptID(r.ID) && scriptRevision.MatchString(r.Revision) }

func (h *ScriptHost) ref(f ScriptFile) ScriptRef {
	// NUL cannot occur in an argv element, the ID or the script. Include
	// the local deadline as well as systemd's independent runtime bound.
	sum := sha256.Sum256([]byte("jd-script-v1\x00" + f.ID + "\x00" + ScriptDeadline.String() +
		"\x00" + strings.Join(h.Policy, "\x00") + "\x00" + f.Source))
	return ScriptRef{ID: f.ID, Revision: hex.EncodeToString(sum[:])}
}

func (s *Service) scriptGrants(ctx context.Context, q querier, serverID string) (map[string]capabilityGrant, error) {
	if !s.enabled || s.scripts == nil || serverID == "" {
		return nil, ErrScriptLink
	}
	var owner int
	if err := q.QueryRowContext(ctx, "SELECT 1 FROM users WHERE id = 1 AND disabled = 0 AND role = 'admin'").Scan(&owner); err != nil {
		return nil, ErrScriptLink
	}
	var raw string
	var st accountlink.State
	if err := q.QueryRowContext(ctx, "SELECT value FROM settings WHERE key = ?", keyLinkState).Scan(&raw); err != nil ||
		json.Unmarshal([]byte(raw), &st) != nil || st.ServerID != serverID || st.Idle != nil || st.Scope != accountlink.ScopeMaintain {
		return nil, ErrScriptLink
	}
	grants, err := s.capabilityGrants(ctx, q)
	if err != nil {
		return nil, err
	}
	if _, ok := grants[KindScriptRun]; !ok {
		return nil, ErrScriptLink
	}
	return grants, nil
}

func (s *Service) reviewScripts(grant capabilityGrant) ([]ScriptReview, error) {
	files, err := s.scripts.Files()
	if err != nil || len(files) > MaxScripts {
		return nil, ErrScriptFiles
	}
	out := make([]ScriptReview, 0, len(files))
	seen := make(map[string]bool)
	for _, f := range files {
		if !ValidScriptID(f.ID) || f.Stamp == "" || seen[f.ID] {
			return nil, ErrScriptFiles
		}
		seen[f.ID] = true
		ref := s.scripts.ref(f)
		pin := grant.Scripts[f.ID]
		saved := pin.Revision == ref.Revision && pin.Stamp == f.Stamp
		out = append(out, ScriptReview{ScriptRef: ref, Source: f.Source, Saved: saved, Approved: saved && pin.Approved, stamp: f.Stamp})
	}
	slices.SortFunc(out, func(a, b ScriptReview) int { return strings.Compare(a.ID, b.ID) })
	return out, nil
}

func (s *Service) Scripts(ctx context.Context, serverID string) (ScriptList, error) {
	grants, err := s.scriptGrants(ctx, s.st.DB, serverID)
	if err != nil {
		return ScriptList{}, err
	}
	scripts, err := s.reviewScripts(grants[KindScriptRun])
	if err != nil {
		return ScriptList{}, err
	}
	return ScriptList{ServerID: serverID, Identity: s.scripts.Identity, Limits: s.scripts.Limits, Scripts: scripts}, nil
}

// SaveScript saves a local definition first. Approval is a separate request
// for the exact revision the owner reviewed. Forgetting never needs a
// readable file, and cannot remove a newer revision by mistake.
func (s *Service) SaveScript(ctx context.Context, serverID string, ref ScriptRef, approve, forget bool) error {
	if !ref.Valid() {
		return ErrScriptChanged
	}
	err := s.writeTx(ctx, func(tx *sql.Tx) error {
		grants, err := s.scriptGrants(ctx, tx, serverID)
		if err != nil {
			return err
		}
		grant := grants[KindScriptRun]
		if forget {
			if grant.Scripts[ref.ID].Revision != ref.Revision {
				return ErrScriptChanged
			}
			delete(grant.Scripts, ref.ID)
		} else {
			items, err := s.reviewScripts(grant)
			if err != nil {
				return err
			}
			i := slices.IndexFunc(items, func(r ScriptReview) bool { return r.ScriptRef == ref })
			if i < 0 || (approve && !items[i].Saved) {
				return ErrScriptChanged
			}
			// Drop obsolete pins when saving, including files removed outside
			// the application, so the saved set is bounded too.
			current := make(map[string]scriptPin)
			for _, item := range items {
				if item.Saved {
					current[item.ID] = grant.Scripts[item.ID]
				}
			}
			current[ref.ID] = scriptPin{Revision: ref.Revision, Stamp: items[i].stamp, Approved: approve}
			grant.Scripts = current
		}
		grants[KindScriptRun] = grant
		return storeCapabilityGrants(ctx, tx, serverID, grants)
	})
	if err == nil {
		s.engine.HeartbeatSoon()
	}
	return err
}

func (s *Service) scriptsKey() HeartbeatKey {
	return HeartbeatKey{Name: "approvedScripts", Scope: accountlink.ScopeMaintain, Capability: KindScriptRun,
		Read: func(ctx context.Context, st accountlink.State) (any, bool, error) {
			list, err := s.Scripts(ctx, st.ServerID)
			if err != nil {
				return nil, false, err
			}
			refs := make([]ScriptRef, 0, len(list.Scripts))
			for _, item := range list.Scripts {
				if item.Approved {
					refs = append(refs, item.ScriptRef)
				}
			}
			return refs, true, nil
		}}
}
