package hublink

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/logdrain"
)

const (
	KindDrainSet       = "logs.drain.set"
	KindDrainRemove    = "logs.drain.remove"
	logDrainCapability = "logs.drain"
	ingestPath         = "/api/ingest/v1/logs"
)

// LogDrainHost shares the page's store and reloads its manager after commit.
type LogDrainHost struct {
	Store  *logdrain.Store
	Spend  func(accountlink.CommandContext) error
	Reload func(context.Context)
}

type drainArgs struct{ endpoint, token string }

func parseDrainArgs(v map[string]any) (any, error) {
	endpoint, _ := v["endpoint"].(string)
	token, _ := v["token"].(string)
	pair, _ := v["streams"].([]any)
	if len(v) != 3 || endpoint == "" || len(pair) != 2 || pair[0] != logdrain.StreamOutput || pair[1] != logdrain.StreamRequests {
		return nil, errors.New("expected endpoint, token and the output and requests streams in order")
	}
	encoded, ok := strings.CutPrefix(token, "jhl_")
	if !ok || len(encoded) != 43 {
		return nil, errors.New("invalid log token")
	}
	if raw, err := base64.RawURLEncoding.Strict().DecodeString(encoded); err != nil || len(raw) != 32 {
		return nil, errors.New("invalid log token")
	}
	return drainArgs{endpoint, token}, nil
}

func (s *Service) logDrainKinds(h *LogDrainHost) []Kind {
	if h == nil {
		return nil
	}
	return []Kind{
		{Kind: accountlink.Kind{
			Name: KindDrainSet, Scope: accountlink.ScopeOperate, Capability: logDrainCapability,
			AuditAction: "hub.logdrain.set", SensitiveArgs: true, Parse: parseDrainArgs, Run: s.changeLogDrain,
		}},
		{Kind: accountlink.Kind{
			Name: KindDrainRemove, Scope: accountlink.ScopeOperate, Capability: logDrainCapability,
			AuditAction: "hub.logdrain.remove", SensitiveArgs: true, Parse: parseNoArgs, Run: s.changeLogDrain,
		}},
	}
}

// The stored origin is already canonical. Exact comparison also rules out
// credentials, alternate ports, path escapes, queries and fragments.
func ingestEndpoint(st accountlink.State, endpoint string) bool {
	return strings.HasPrefix(st.URL, "https://") && endpoint == st.URL+ingestPath
}

func (s *Service) changeLogDrain(ctx context.Context, c accountlink.CommandContext, args any) (accountlink.Answer, error) {
	var answer accountlink.Answer
	h := s.logDrain
	err := s.writeTx(ctx, func(tx *sql.Tx) error {
		// Disconnect (including the terminal), scope and switch changes
		// all serialize here. A delayed setup must never revive a drain.
		st, linked, err := stateInTx(ctx, tx)
		if err != nil {
			return err
		}
		if !s.enabled || !linked || st.Idle != nil || st.ServerID != c.ServerID || !st.LinkedAt.Equal(c.LinkedAt) || !st.Scope.Includes(accountlink.ScopeOperate) {
			return accountlink.RefuseWith(accountlink.ReasonUnsafe, "the hub link changed")
		}
		grants, err := s.capabilityGrants(ctx, tx)
		if err != nil {
			return err
		}
		if _, on := grants[logDrainCapability]; !on {
			return accountlink.RefuseWith(accountlink.ReasonCapabilityOff, "log drain setup is turned off on this server")
		}
		a, set := args.(drainArgs)
		if set && !ingestEndpoint(st, a.endpoint) {
			return accountlink.RefuseWith(accountlink.ReasonInvalid, "bad_args: expected the linked hub's HTTPS log ingest address")
		}
		if err := h.Spend(c); err != nil {
			return err
		}
		if !set {
			removed, err := logdrain.RemoveHubTx(ctx, tx, st.ServerID)
			answer.Data = map[string]any{"removed": removed}
			return err
		}
		id, err := h.Store.SetHubTx(ctx, tx, st.ServerID, a.endpoint, a.token)
		if errors.Is(err, logdrain.ErrNameTaken) {
			return accountlink.RefuseWith(accountlink.ReasonUnsafe, "a separate drain already uses the name Just Hub")
		}
		answer.Data = map[string]any{"drain": id}
		return err
	})
	if err != nil {
		if accountlink.ReasonOf(err) == "" {
			// Never pass through a database or credential error.
			err = errors.New("could not save the hub log drain change")
		}
		return accountlink.Answer{}, err
	}
	h.Reload(context.WithoutCancel(ctx))
	return answer, nil
}

// Clearing the link also runs from the CLI, which has no command hosts.
func clearLogDrainTx(ctx context.Context, tx *sql.Tx) (bool, error) {
	return logdrain.RemoveHubTx(ctx, tx, "")
}

func logDrainKey(h *LogDrainHost) HeartbeatKey {
	return HeartbeatKey{Name: "logDrain", Scope: accountlink.ScopeOperate, Capability: logDrainCapability,
		Read: func(ctx context.Context, st accountlink.State) (any, bool, error) {
			if h == nil {
				return nil, false, nil
			}
			set, at, last, err := h.Store.HubStatus(ctx, st.ServerID)
			return map[string]any{"set": set, "lastSuccessAt": at, "lastError": last}, err == nil, err
		}}
}

// SendLogs runs the same URL, idle and node gates as a heartbeat for every
// batch, even over a reused connection. A capability grants setup and
// removal only. Turning it off leaves a configured drain running.
func (s *Service) SendLogs(serverID string, req *http.Request) (int, error) {
	ctx := req.Context()
	st, linked, err := s.Linked(ctx)
	if err != nil || !s.enabled || !linked || st.ServerID != serverID || s.transport == nil ||
		req.Method != http.MethodPost || !ingestEndpoint(st, req.URL.String()) || s.admit(ctx, st) != nil {
		req.Body.Close()
		return 0, errors.New("the hub link is unavailable")
	}
	// A single round trip cannot follow a redirect. Discard the response
	// entirely except for its status, including transport diagnostics.
	resp, err := s.transport.RoundTrip(req)
	if err != nil {
		return 0, errors.New("the hub did not answer")
	}
	resp.Body.Close()
	return resp.StatusCode, nil
}
