package hublink

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

const afterRestoreKey = "hub.apps.after-restore"
const afterInventoryKey = "hub.apps.after-inventory"

// Builds lacking either half of verified recovery never opt in.
type exactAppsHost interface {
	ExactRecoverySupported(context.Context, string) bool
	ExportExactProject(context.Context, accountlink.CommandContext, ExactProjectExport) (ProjectTemplate, error)
	ConfirmInventoryWriter(ctx context.Context, project, environment string) error
}

// A server can be a source for one project and a keeper for another.
// Never transfer one role's acknowledgement to the other role's cache.
type appsMarkers struct {
	restore, inventory   string
	project, environment string
}

func (s *Service) appsMarkers(ctx context.Context, serverID string) (appsMarkers, error) {
	var m appsMarkers
	saved, _, err := s.st.Setting(ctx, afterRestoreKey)
	if err != nil {
		return m, err
	}
	if id, ok := strings.CutPrefix(saved, serverID+"/"); ok && moveULID.MatchString(id) {
		m.restore = id
	}
	saved, _, err = s.st.Setting(ctx, afterInventoryKey)
	if err != nil {
		return m, err
	}
	// Project names cannot contain slashes. The environment can, so
	// leave the entire final field intact. An old ID alone cannot
	// identify the production writer to check after a restart.
	if request, ok := strings.CutPrefix(saved, serverID+"/"); ok {
		id, target, _ := strings.Cut(request, "/")
		project, env, _ := strings.Cut(target, "/")
		if moveULID.MatchString(id) && projectArgPattern.MatchString(project) && textRule(env, 1, maxEnvironmentArg) {
			m.inventory, m.project, m.environment = id, project, env
		}
	}
	return m, nil
}

// The signed command binds its unique ID to the keeper's completed restore,
// project and production environment. Keep the target to confirm the writer
// on subsequent signed readings, including the first after a restart.
func (s *Service) requestInventory(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
	host, ok := s.apps.host.(exactAppsHost)
	if !ok || !host.ExactRecoverySupported(ctx, c.ServerID) || !moveULID.MatchString(c.ID) {
		return accountlink.Answer{}, accountlink.RefuseWith(accountlink.ReasonNotSupported, "verified recovery is unavailable on this link")
	}
	args := v.(projectExportArgs)
	request := c.ServerID + "/" + c.ID + "/" + args.Project + "/" + args.Environment
	err := s.writeTx(ctx, func(tx *sql.Tx) error {
		st, linked, err := stateInTx(ctx, tx)
		if err != nil {
			return err
		}
		if !s.enabled || !linked || st.Idle != nil || st.ServerID != c.ServerID || !st.LinkedAt.Equal(c.LinkedAt) || !st.Scope.Includes(accountlink.ScopeMaintain) {
			return accountlink.RefuseWith(accountlink.ReasonUnsafe, "the hub link changed")
		}
		grants, err := s.capabilityGrants(ctx, tx)
		if err != nil {
			return err
		}
		for _, name := range []string{CapabilityAppsTransfer, capBackupsPartner} {
			if _, on := grants[name]; !on {
				return accountlink.RefuseWith(accountlink.ReasonCapabilityOff, "verified recovery was disabled")
			}
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, afterInventoryKey, request)
		return err
	})
	if err != nil {
		return accountlink.Answer{}, err
	}
	s.engine.HeartbeatSoon()
	return accountlink.Answer{Output: "Requested a fresh source inventory after recovery"}, nil
}

// readMarked crosses a new barrier on request, after restart or on a
// change. A drill always samples after cleanup. Never bless a reading
// invalidated during Apps, Blueprints or the source runtime check.
func (a *appsReport) readMarked(ctx context.Context, marker appsMarkers, force bool) (appsReading, error) {
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	for {
		a.mu.Lock()
		generation := a.generation
		at := a.now()
		r := a.last
		// The keeper signs absence. Never reuse a reading across heartbeats
		// carrying that proof, even for an unreported local change.
		cached := !force && marker.restore == "" && r != nil && a.marker == marker && !at.Before(a.at) && at.Sub(a.at) < appsEvery
		a.mu.Unlock()
		if !cached {
			var err error
			r, err = a.read(ctx)
			if err != nil {
				return appsReading{}, err
			}
		}
		out := *r
		out.value.AfterRestore = marker.restore
		if marker.inventory != "" && r.value.More == 0 && !r.value.Incomplete {
			host, ok := a.host.(exactAppsHost)
			if ok && host.ConfirmInventoryWriter(ctx, marker.project, marker.environment) == nil {
				out.value.AfterInventory = marker.inventory
			}
		}
		a.mu.Lock()
		if err := ctx.Err(); err != nil {
			a.mu.Unlock()
			return appsReading{}, err
		}
		if a.generation != generation {
			a.mu.Unlock()
			continue
		}
		if !cached {
			// Older background readings cannot replace this sample. A
			// concurrent barrier also has to sample again before publishing.
			a.turn++
			a.generation++
			a.reading, a.again, a.kickAfter, a.kicking = false, false, false, false
			a.marker = marker
			a.store(at, r, nil)
		}
		a.mu.Unlock()
		return out, nil
	}
}

// The Hub commits the first terminal restore result, even when its
// evidence is missing. Defer only a verified success. Failures and the
// inventory itself (including an unexpected keeper project) still go out.
func (v appsValue) deferDrill(j wireJob) bool {
	if j.Kind != KindProjectRestore || j.State != JobSucceeded {
		return false
	}
	var data struct{ State, Project string }
	if json.Unmarshal(j.Data, &data) != nil || data.State != "verified" {
		return false
	}
	return !v.ExactRecovery || v.More != 0 || v.Incomplete || v.AfterRestore != j.CommandID ||
		slices.ContainsFunc(v.List, func(app appEntry) bool { return app.Name == data.Project })
}

// SucceedDrill runs only after the disposable checker and app have gone.
// The id is durable in the same transaction as success, and forgotten at
// the next restore or unlink. The normal signed heartbeat reads jobs first.
func (j *Job) SucceedDrill(ctx context.Context, keeper, project string, data map[string]any) error {
	s := j.svc
	if j.Kind != KindProjectRestore || !moveULID.MatchString(j.ID) || s.apps == nil {
		return errors.New("a recovery drill needs a restore job and an inventory reader")
	}
	raw, err := accountlink.EncodeData(data, maxJobData)
	if err != nil {
		return err
	}
	deploys, err := s.On(ctx, CapabilityAppsDeploy)
	if err != nil {
		return err
	}
	marker, err := s.appsMarkers(ctx, keeper)
	if err != nil {
		return err
	}
	marker.restore = j.ID
	r, err := s.apps.readMarked(ctx, marker, true)
	inventory := r.report(true, deploys)
	if err != nil || inventory.More != 0 || inventory.Incomplete {
		return errors.New("a complete post-cleanup app inventory could not be collected")
	}
	for _, app := range inventory.List {
		if app.Name == project {
			return errors.New("the project is present on the keeper after the drill")
		}
	}
	err = s.writeTx(ctx, func(tx *sql.Tx) error {
		now := s.now()
		updated, err := tx.ExecContext(ctx, `UPDATE hub_link_jobs SET state = ?, finished_at = ?, error = '', data = ?, phase = ''
    WHERE command_id = ? AND server_id = ? AND kind = ? AND state = 'running'`,
			JobSucceeded, max(now.Unix(), j.StartedAt.Unix()), string(raw), j.ID, keeper, j.Kind)
		if err != nil {
			return err
		}
		if n, err := updated.RowsAffected(); err != nil || n != 1 {
			return errors.New("the restore job no longer belongs to this keeper")
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, afterRestoreKey, keeper+"/"+j.ID)
		return err
	})
	if err != nil {
		return err
	}
	_, _ = s.st.DB.ExecContext(ctx, `DELETE FROM hub_link_jobs WHERE state <> 'running' AND finished_at < ?`, s.now().Add(-jobKept).Unix())
	s.engine.HeartbeatSoon()
	return nil
}
