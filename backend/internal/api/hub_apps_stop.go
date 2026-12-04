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
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// project.stop and project.start (hub-link-protocol.md 7.10.3), and the key
// backup.key.recipient answers (7.10.6).
//
// There is no one stop for a whole project: the page stops one environment
// at a time, as a stop run of that environment's live release. project.stop
// asks for that run for every environment that is not a preview and has
// something running, and remembers which it asked for, so project.start, its
// undo, starts those and nothing a person had stopped themselves.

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
		return map[string]hubStopped{}, nil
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
	p, err := h.project(ctx, name)
	if err != nil {
		return hublink.StopOutcome{}, err
	}
	envs, err := h.environments(ctx, p.ID)
	if err != nil {
		return hublink.StopOutcome{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	memory, err := h.stoppedMemory(ctx)
	if err != nil {
		return hublink.StopOutcome{}, err
	}
	key := strconv.FormatInt(p.ID, 10)
	mine := memory[key]
	runs := h.s.modules.deployRuns
	// A stop the hub asked for that has not run yet is asked for already:
	// asking again queues no second stop and spends nothing.
	inFlight := map[int64]bool{}
	for _, e := range mine.Environments {
		if run, err := runs.Run(ctx, e.RunID); err == nil && !run.State.Terminal() {
			inFlight[e.ID] = true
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
			return hublink.StopOutcome{}, err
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
			return hublink.StopOutcome{}, err
		}
		if runtime.State == "stopped" {
			out.Skipped++
			continue
		}
		toStop = append(toStop, env)
	}
	if len(toStop) == 0 && out.Stopped == 0 && legacy > 0 {
		return hublink.StopOutcome{}, accountlink.RefuseWith(accountlink.ReasonNotSupported,
			"%s is an older Compose deployment, which has no stop of its own; stop its stack on the Docker page", name)
	}
	if len(toStop) == 0 {
		return out, nil
	}
	if err := h.s.hubSpend(c); err != nil {
		return hublink.StopOutcome{}, err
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
		mine.Environments = slices.DeleteFunc(mine.Environments, func(e hubStoppedEnvironment) bool { return e.ID == env.ID })
		mine.Environments = append(mine.Environments, hubStoppedEnvironment{ID: env.ID, RunID: run.ID, At: time.Now().Unix()})
		h.record(ctx, c, "deploy.run.request", strconv.FormatInt(run.ID, 10), map[string]any{
			"deploymentId": p.ID, "environmentId": env.ID, "operation": deploy.OperationStop,
		})
		out.Stopped++
	}
	if len(mine.Environments) > 0 {
		memory[key] = mine
		if err := h.saveStopped(ctx, memory); err != nil {
			return out, errors.Join(failed, err)
		}
	}
	if failed != nil {
		return out, failed
	}
	return out, nil
}

func (h *hubApps) StartProject(ctx context.Context, c accountlink.CommandContext, name string) (int, error) {
	p, err := h.project(ctx, name)
	if err != nil {
		return 0, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	memory, err := h.stoppedMemory(ctx)
	if err != nil {
		return 0, err
	}
	key := strconv.FormatInt(p.ID, 10)
	mine, ok := memory[key]
	if !ok || len(mine.Environments) == 0 {
		return 0, nil
	}
	runs := h.s.modules.deployRuns
	// A stop still on its way would leave the start nothing to start, and then
	// stop what the start was for: the hub asks again once it has run.
	for _, env := range mine.Environments {
		if run, err := runs.Run(ctx, env.RunID); err == nil && !run.State.Terminal() {
			return 0, accountlink.RefuseWith(accountlink.ReasonBusy,
				"the stop of %s that the hub asked for has not finished yet (run %d is %s)", name, run.ID, run.State)
		}
	}
	started := 0
	var rest []hubStoppedEnvironment
	var failed error
	for i, env := range mine.Environments {
		target, err := runs.EnvironmentExecutionTarget(ctx, p.ID, env.ID)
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

func (h *hubApps) TransferRecipient(ctx context.Context) (string, error) {
	k, err := h.transferKey(ctx, true)
	if err != nil {
		return "", err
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
