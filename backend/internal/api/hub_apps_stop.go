package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"time"

	"filippo.io/age"
	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backuppeers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// project.stop and project.start (hub-link-protocol.md 7.10.3), and the key
// backup.key.recipient answers (7.10.6).
//
// There is no one stop for a whole project: the page stops one environment
// at a time, as a stop run of that environment's live release. project.stop
// asks for that run for every environment that is not a preview and has
// something running, waits until each has ended, and remembers which it
// stopped, so project.start, its undo, starts those and nothing a person had
// stopped themselves. Its result's finishedAt is then a time after which
// nothing runs, which a move takes as the earliest backup it restores.

// hubStopWait is how long project.stop and project.start wait for the stops
// to end: inside the 10 minutes a command may take, with room to report.
const hubStopWait = 8 * time.Minute

// hubStoppedSetting is what project.stop remembers, by project id. It is not
// a hub.link.* key, so an unlink leaves it: a project the hub stopped can
// still be started again after the server is linked anew.
const hubStoppedSetting = "hub.apps.stopped"

// hubStopped is one project's memory: each environment project.stop asked to
// stop, with the stop run it asked for.
type hubStopped struct {
	Environments []hubStoppedEnvironment `json:"environments"`
}

type hubStoppedEnvironment struct {
	ID    int64 `json:"id"`
	RunID int64 `json:"runId"`
	At    int64 `json:"at"`
}

func (h *hubApps) stoppedMemory(ctx context.Context) (map[string]hubStopped, error) {
	raw, ok, err := h.s.Store.Setting(ctx, hubStoppedSetting)
	if err != nil {
		return nil, err
	}
	out := map[string]hubStopped{}
	if !ok {
		return out, nil
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		// Read as empty, the next write would forget every stop the hub
		// asked for, which project.start could then never undo.
		return nil, fmt.Errorf("what the hub's stops remember (%s) could not be read: %w", hubStoppedSetting, err)
	}
	return out, nil
}

func (h *hubApps) saveStopped(ctx context.Context, memory map[string]hubStopped) error {
	raw, err := json.Marshal(memory)
	if err != nil {
		return err
	}
	return h.s.Store.SetSetting(context.WithoutCancel(ctx), hubStoppedSetting, string(raw))
}

func (h *hubApps) StopProject(ctx context.Context, c accountlink.CommandContext, name string) (hublink.StopOutcome, error) {
	out, pending, err := h.askStops(ctx, c, name)
	if err != nil {
		return out, err
	}
	// The answer comes when every stop has ended, waited for without the
	// lock a restore's record also takes. Those that ended stay stopped and
	// remembered whatever the others do: project.start puts them back.
	if err := h.waitStops(ctx, name, pending); err != nil {
		return out, err
	}
	return out, nil
}

// askStops asks for the stop of every environment of the project that has
// something running, and answers the stop runs still to wait for: those it
// asked for and those an earlier ask left on their way.
func (h *hubApps) askStops(ctx context.Context, c accountlink.CommandContext, name string) (hublink.StopOutcome, []hubStoppedEnvironment, error) {
	p, err := h.project(ctx, name)
	if err != nil {
		return hublink.StopOutcome{}, nil, err
	}
	envs, err := h.environments(ctx, p.ID)
	if err != nil {
		return hublink.StopOutcome{}, nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	memory, err := h.stoppedMemory(ctx)
	if err != nil {
		return hublink.StopOutcome{}, nil, err
	}
	key := strconv.FormatInt(p.ID, 10)
	mine := memory[key]
	runs := h.s.modules.deployRuns
	// A stop the hub asked for that has not run yet is asked for already:
	// asking again queues no second stop and spends nothing.
	inFlight := map[int64]bool{}
	var pending []hubStoppedEnvironment
	for _, e := range mine.Environments {
		if run, err := runs.Run(ctx, e.RunID); err == nil && !run.State.Terminal() {
			inFlight[e.ID] = true
			pending = append(pending, e)
		}
	}
	var out hublink.StopOutcome
	var toStop []hubAppEnvironment
	legacy := 0
	for _, env := range envs {
		if env.Kind == deploy.EnvironmentPreview {
			continue
		}
		if inFlight[env.ID] {
			out.Stopped++
			continue
		}
		target, err := runs.EnvironmentExecutionTarget(ctx, p.ID, env.ID)
		if errors.Is(err, deploy.ErrEnvironmentNotFound) {
			out.Skipped++
			continue
		}
		if err != nil {
			return hublink.StopOutcome{}, nil, err
		}
		if target.BuildMethod == deploy.BuildLegacyCompose {
			legacy++
			continue
		}
		if target.LiveReleaseID == 0 {
			out.Skipped++
			continue
		}
		runtime, err := runs.RuntimeForRelease(ctx, target.LiveReleaseID)
		if err != nil {
			return hublink.StopOutcome{}, nil, err
		}
		if runtime.State == "stopped" {
			out.Skipped++
			continue
		}
		toStop = append(toStop, env)
	}
	// About one app, so invalid: not_supported would make the hub stop
	// asking this server for any stop (protocol 7.10).
	if len(toStop) == 0 && out.Stopped == 0 && legacy > 0 {
		return hublink.StopOutcome{}, nil, accountlink.RefuseWith(accountlink.ReasonInvalid,
			"%s is an older Compose deployment, which has no stop of its own; stop its stack on the Docker page", name)
	}
	if len(toStop) == 0 && out.Stopped == 0 {
		return out, nil, nil
	}
	if len(toStop) > 0 {
		if err := h.s.hubSpend(c); err != nil {
			return hublink.StopOutcome{}, nil, err
		}
	}
	var failed error
	for _, env := range toStop {
		run, err := h.s.enqueueNormalizedDeploymentAtSource(ctx, p, env.ID, deploy.OperationStop, 0,
			deploy.TriggerManual, c.Actor, fmt.Sprintf("hub-%s-%d", c.ID, env.ID), nil, "", "", 0)
		if errors.Is(err, deploy.ErrAlreadyStopped) {
			out.Skipped++
			continue
		}
		if err != nil {
			failed = fmt.Errorf("the stop of %s could not be asked for: %s", env.Name, deployRefusal(err))
			break
		}
		stopped := hubStoppedEnvironment{ID: env.ID, RunID: run.ID, At: time.Now().Unix()}
		mine.Environments = slices.DeleteFunc(mine.Environments, func(e hubStoppedEnvironment) bool { return e.ID == env.ID })
		mine.Environments = append(mine.Environments, stopped)
		pending = append(pending, stopped)
		h.record(ctx, c, "deploy.run.request", strconv.FormatInt(run.ID, 10), map[string]any{
			"deploymentId": p.ID, "environmentId": env.ID, "operation": deploy.OperationStop,
		})
		out.Stopped++
	}
	if len(mine.Environments) > 0 {
		memory[key] = mine
		if err := h.saveStopped(ctx, memory); err != nil {
			return out, nil, errors.Join(failed, err)
		}
	}
	return out, pending, failed
}

// waitStops waits until each stop run this command asked for, or found on
// its way, has ended, and says which did not end stopped.
func (h *hubApps) waitStops(ctx context.Context, name string, envs []hubStoppedEnvironment) error {
	wait, cancel := context.WithTimeout(ctx, hubStopWait)
	defer cancel()
	for _, env := range envs {
		state, err := h.restore.waitRun(wait, env.RunID)
		if err != nil {
			return fmt.Errorf("the stop of %s (run %d) has not ended after %s; it goes on, and project.start starts what it stopped once it has",
				name, env.RunID, hubStopWait)
		}
		if state != deploy.RunSucceeded {
			return fmt.Errorf("the stop of %s (run %d) ended %s; what was stopped stays stopped, and project.start starts it again", name, env.RunID, state)
		}
	}
	return nil
}

func (h *hubApps) StartProject(ctx context.Context, c accountlink.CommandContext, name string) (int, error) {
	p, err := h.project(ctx, name)
	if err != nil {
		return 0, err
	}
	key := strconv.FormatInt(p.ID, 10)
	runs := h.s.modules.deployRuns
	// A stop still on its way would leave the start nothing to start, and then
	// stop what the start was for. The hub sends the undo once and does not
	// ask again on busy, so the start waits for the stop to end, without the
	// lock a restore's record also takes.
	if memory, err := h.stoppedMemory(ctx); err == nil {
		wait, cancel := context.WithTimeout(ctx, hubStopWait)
		defer cancel()
		for _, env := range memory[key].Environments {
			if run, err := runs.Run(ctx, env.RunID); err == nil && !run.State.Terminal() {
				if _, err := h.restore.waitRun(wait, env.RunID); err != nil {
					return 0, fmt.Errorf("the stop of %s that the hub asked for has not ended after %s (run %d); start it on its page once it has",
						name, hubStopWait, run.ID)
				}
			}
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	memory, err := h.stoppedMemory(ctx)
	if err != nil {
		return 0, err
	}
	mine, ok := memory[key]
	if !ok || len(mine.Environments) == 0 {
		return 0, nil
	}
	started := 0
	var rest []hubStoppedEnvironment
	var failed error
	for i, env := range mine.Environments {
		since, err := h.ranSinceStop(ctx, env)
		if err == nil && since {
			// Someone ran it after the hub's stop: started it, stopped it
			// again, deployed it. It is theirs now, and the undo leaves it.
			continue
		}
		var target *deploy.EnvironmentExecutionTarget
		if err == nil {
			target, err = runs.EnvironmentExecutionTarget(ctx, p.ID, env.ID)
		}
		if errors.Is(err, deploy.ErrEnvironmentNotFound) {
			continue
		}
		if err == nil && target.LiveReleaseID == 0 {
			continue
		}
		var run *deploy.EngineRun
		if err == nil {
			run, err = h.s.enqueueNormalizedDeploymentAtSource(ctx, p, env.ID, deploy.OperationStart, 0,
				deploy.TriggerManual, c.Actor, fmt.Sprintf("hub-%s-%d", c.ID, env.ID), nil, "", "", 0)
		}
		// Running already: a person started it, or the stop did not take.
		// Either way there is nothing of the hub's left to undo.
		if errors.Is(err, deploy.ErrNotStopped) {
			continue
		}
		if err != nil {
			failed = fmt.Errorf("the start of environment %d could not be asked for: %s", env.ID, deployRefusal(err))
			rest = append(rest, mine.Environments[i:]...)
			break
		}
		h.record(ctx, c, "deploy.run.request", strconv.FormatInt(run.ID, 10), map[string]any{
			"deploymentId": p.ID, "environmentId": env.ID, "operation": deploy.OperationStart,
		})
		started++
	}
	if len(rest) > 0 {
		memory[key] = hubStopped{Environments: rest}
	} else {
		delete(memory, key)
	}
	if err := h.saveStopped(ctx, memory); err != nil {
		return started, errors.Join(failed, err)
	}
	return started, failed
}

// ranSinceStop reports whether anything ran on the environment after the
// stop the hub asked for: a run of any operation but a schedule's summary,
// whoever asked for it, that a worker took up or that ended well. The hub's
// stop is then no longer the last thing that happened to it. A run that was
// queued and cancelled or refused before it began changed nothing, and the
// undo still starts what the hub stopped.
func (h *hubApps) ranSinceStop(ctx context.Context, env hubStoppedEnvironment) (bool, error) {
	var n int
	err := h.s.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM deploy_runs
		WHERE environment_id = ? AND id > ? AND operation != ? AND (claimed_at != 0 OR state = ?)`,
		env.ID, env.RunID, string(deploy.OperationScheduled), string(deploy.RunSucceeded)).Scan(&n)
	return n > 0, err
}

// ----- backup.key.recipient (7.10.6) -----

// hubTransferKeySetting holds this server's key for receiving another
// server's archive key: an age X25519 identity sealed with the master key,
// beside its public half. Only the public half ever leaves.
const hubTransferKeySetting = "hub.apps.transfer-key"

type hubTransferKey struct {
	Identity  string    `json:"identity"`
	Recipient string    `json:"recipient"`
	CreatedAt time.Time `json:"createdAt,omitzero"`
}

// TransferRecipient answers the transfer key's public half, after writing it
// to sender's /archive-recipient in the folder this server keeps for it and
// making /transfer there (backuppeers.Keeper.OfferTransfer).
//
// The hub's text answers this server's own archive key. A key of its own is
// one age recipient on the wire all the same, and it is safer: the archive
// key can leave this server (Export key…, or backup.key.seal of a move away
// from it), and a sealed file waiting in /transfer must open with nothing
// that has left.
func (h *hubApps) TransferRecipient(ctx context.Context, _ accountlink.CommandContext, sender string) (string, error) {
	keeper := h.restore.keeper
	if keeper == nil {
		return "", accountlink.RefuseWith(accountlink.ReasonNotFound, "this server keeps no backups for %s", sender)
	}
	// Nothing is made for a sender this server keeps nothing for.
	if _, ok, err := keeper.Folder(ctx, sender); err != nil {
		return "", err
	} else if !ok {
		return "", accountlink.RefuseWith(accountlink.ReasonNotFound, "this server keeps no backups for %s", sender)
	}
	k, err := h.transferKey(ctx, true)
	if err != nil {
		return "", err
	}
	if err := keeper.OfferTransfer(ctx, sender, k.Recipient); err != nil {
		if errors.Is(err, backuppeers.ErrNotKept) {
			return "", accountlink.RefuseWith(accountlink.ReasonNotFound, "this server keeps no backups for %s", sender)
		}
		return "", fmt.Errorf("the folder kept for %s could not be prepared: %w", sender, err)
	}
	return k.Recipient, nil
}

// transferKey reads the key, making it first when create is set and there is
// none. Two commands at once still end with one key.
func (h *hubApps) transferKey(ctx context.Context, create bool) (*hubTransferKey, error) {
	read := func() (*hubTransferKey, bool, error) {
		raw, ok, err := h.s.Store.Setting(ctx, hubTransferKeySetting)
		if err != nil || !ok {
			return nil, false, err
		}
		var k hubTransferKey
		if err := json.Unmarshal([]byte(raw), &k); err != nil || k.Recipient == "" {
			return nil, false, errors.New("the stored key for receiving an archive key is malformed")
		}
		return &k, true, nil
	}
	k, ok, err := read()
	if err != nil || ok {
		return k, err
	}
	if !create {
		return nil, accountlink.RefuseWith(accountlink.ReasonNotFound,
			"this server has no key for receiving an archive key yet; ask it for backup.key.recipient first")
	}
	if h.s.Sealer == nil {
		return nil, accountlink.RefuseWith(accountlink.ReasonNotSupported, "this server cannot seal a key")
	}
	identity, err := age.GenerateX25519Identity()
	if err != nil {
		return nil, err
	}
	sealed, err := h.s.Sealer.Seal(identity.String())
	if err != nil {
		return nil, err
	}
	value, err := json.Marshal(hubTransferKey{Identity: sealed, Recipient: identity.Recipient().String(),
		CreatedAt: time.Now().UTC().Truncate(time.Second)})
	if err != nil {
		return nil, err
	}
	if _, err := h.s.Store.DB.ExecContext(ctx,
		`INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO NOTHING`, hubTransferKeySetting, string(value)); err != nil {
		return nil, err
	}
	k, ok, err = read()
	if err == nil && !ok {
		err = errors.New("the key for receiving an archive key was not kept")
	}
	return k, err
}

// transferIdentity opens the key: what project.restore opens a sealed
// archive key with.
func (h *hubApps) transferIdentity(ctx context.Context) (*age.X25519Identity, error) {
	k, err := h.transferKey(ctx, false)
	if err != nil {
		return nil, err
	}
	plain, err := h.s.Sealer.Open(k.Identity)
	if err != nil {
		return nil, errors.New("the key for receiving an archive key cannot be unsealed with this server's master key")
	}
	identity, err := age.ParseX25519Identity(plain)
	if err != nil || identity.Recipient().String() != k.Recipient {
		return nil, errors.New("the stored key for receiving an archive key is malformed")
	}
	return identity, nil
}
