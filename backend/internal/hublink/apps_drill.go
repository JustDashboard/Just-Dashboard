package hublink

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

const afterRestoreKey = "hub.apps.after-restore"
const afterInventoryKey = "hub.apps.after-inventory"

// Builds lacking either half of verified recovery never opt in.
type exactAppsHost interface {
	ExactRecoverySupported(context.Context, string) bool
	CheckExactTemplate(project, template string) error
}

// A server can be a source for one project and a keeper for another.
// Never transfer one role's acknowledgement to the other role's cache.
type appsMarkers struct{ restore, inventory string }

func (s *Service) appsMarker(ctx context.Context, serverID, key string) (string, error) {
	saved, _, err := s.st.Setting(ctx, key)
	if id, ok := strings.CutPrefix(saved, serverID+"/"); ok && moveULID.MatchString(id) {
		return id, err
	}
	return "", err
}

// The signed command binds its unique ID to the keeper's completed restore,
// project and production environment. Save only the request here. The signed
// apps heartbeat acknowledges it only after ensureReading crosses the barrier.
func (s *Service) requestInventory(ctx context.Context, c accountlink.CommandContext, _ any) (accountlink.Answer, error) {
	host, ok := s.apps.host.(exactAppsHost)
	if !ok || !host.ExactRecoverySupported(ctx, c.ServerID) || !moveULID.MatchString(c.ID) {
		return accountlink.Answer{}, accountlink.RefuseWith(accountlink.ReasonNotSupported, "verified recovery is unavailable on this link")
	}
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
		_, err = tx.ExecContext(ctx, `INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, afterInventoryKey, c.ServerID+"/"+c.ID)
		return err
	})
	if err != nil {
		return accountlink.Answer{}, err
	}
	s.engine.HeartbeatSoon()
	return accountlink.Answer{Output: "Requested a fresh source inventory after recovery"}, nil
}

// A drill is a barrier for the asynchronous inventory reader. A reading
// which began before cleanup can still be in flight when this one lands.
// Supersede its turn under the same lock the reader checks before publishing.
func (a *appsReport) publishFresh(marker appsMarkers, r *appsReading) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.turn++
	a.reading, a.again, a.kickAfter, a.kicking = false, false, false, false
	a.marker = marker
	a.store(a.now(), r, nil)
}

// A restart retains only the marker, never a saved inventory. Read the
// inventory from scratch before reporting a completed drill again.
func (a *appsReport) ensureReading(ctx context.Context, marker appsMarkers) error {
	a.mu.Lock()
	ready := a.marker == marker && a.last != nil
	a.mu.Unlock()
	if ready {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	r, err := a.read(ctx)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	a.publishFresh(marker, r)
	return nil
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
	readCtx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	r, err := s.apps.read(readCtx)
	if err != nil || readCtx.Err() != nil || r.value.More != 0 || r.value.Incomplete {
		return errors.New("a complete post-cleanup app inventory could not be collected")
	}
	for _, app := range r.value.List {
		if app.Name == project {
			return errors.New("the project is present on the keeper after the drill")
		}
	}
	s.apps.publishFresh(appsMarkers{restore: j.ID}, r)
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
