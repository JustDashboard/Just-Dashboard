package accountlink

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

var (
	backupProjectPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	// A container or stack name, as Docker and Compose accept one.
	namePattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
	versionPattern = regexp.MustCompile(`^[0-9]+(\.[0-9]+){1,2}$`)
	clockPattern   = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
	// A ULID: Crockford base32 without I, L, O and U.
	commandIDPattern = regexp.MustCompile(`^[0-9A-HJKMNP-TV-Z]{26}$`)
)

// Args are a command's arguments once they have been checked against the kind.
type Args struct {
	Container string
	Name      string
	JobID     int64
	Project   string
	Version   string
	Policy    UpdatePolicy
	Rebuild   bool

	// kind is set for a kind of the instance's own set (Options.Kinds), and
	// value is what its Parse returned.
	kind  *Kind
	value any
}

// refusal is a command this dashboard will not run, and the reason it reports.
// word, when set, is data.reason (7.3.2), which only a kind of the instance's
// own set carries.
type refusal struct{ reason, word string }

func (r refusal) Error() string { return r.reason }

func refuse(format string, a ...any) error { return refusal{reason: fmt.Sprintf(format, a...)} }

// onlyKeys insists on exactly the argument names a kind takes: no extras, none
// missing.
func onlyKeys(v map[string]any, keys ...string) error {
	if len(keys) == 0 {
		if len(v) != 0 {
			return errors.New("takes no arguments")
		}
		return nil
	}
	if len(v) != len(keys) {
		return fmt.Errorf("takes exactly %s", strings.Join(keys, ", "))
	}
	for _, k := range keys {
		if _, ok := v[k]; !ok {
			return fmt.Errorf("takes exactly %s", strings.Join(keys, ", "))
		}
	}
	return nil
}

func stringArg(v map[string]any, key string, pattern *regexp.Regexp) (string, error) {
	s, ok := v[key].(string)
	if !ok || !pattern.MatchString(s) {
		return "", fmt.Errorf("%s is not an acceptable value", key)
	}
	return s, nil
}

// parseArgs applies protocol section 5: the keys a kind takes, the shape of
// each value, and nothing else.
func parseArgs(kind string, v map[string]any) (Args, error) {
	var a Args
	var err error
	switch kind {
	case KindSnapshotNow:
		err = onlyKeys(v)
	case KindContainerStart, KindContainerStop, KindContainerReboot:
		if err = onlyKeys(v, "container"); err == nil {
			a.Container, err = stringArg(v, "container", namePattern)
		}
	case KindStackRestart:
		if err = onlyKeys(v, "name"); err == nil {
			a.Name, err = stringArg(v, "name", namePattern)
		}
	case KindBackupRun:
		if err = onlyKeys(v, "jobId"); err == nil {
			n, ok := v["jobId"].(json.Number)
			id, convErr := n.Int64()
			if !ok || convErr != nil || id < 1 || id > maxSafeInt {
				err = errors.New("jobId must be a positive integer")
			}
			a.JobID = id
		}
	case KindUpdateInstall:
		if err = onlyKeys(v, "version"); err == nil {
			a.Version, err = stringArg(v, "version", versionPattern)
		}
	case KindUpdatePolicy:
		if err = onlyKeys(v, "auto", "window"); err != nil {
			break
		}
		auto, ok := v["auto"].(string)
		window, wok := v["window"].(map[string]any)
		if !ok || !wok {
			err = errors.New("auto must be a string and window an object")
			break
		}
		if err = onlyKeys(window, "start", "end"); err != nil {
			err = fmt.Errorf("window %w", err)
			break
		}
		start, _ := window["start"].(string)
		end, _ := window["end"].(string)
		a.Policy = UpdatePolicy{Auto: auto, Window: Window{Start: start, End: end}}
		err = a.Policy.validate()
	case KindRestart:
		if err = onlyKeys(v, "rebuild"); err == nil {
			rebuild, ok := v["rebuild"].(bool)
			if !ok {
				err = errors.New("rebuild must be true or false")
			}
			a.Rebuild = rebuild
		}
	default:
		err = errors.New("the kind is not one this dashboard runs")
	}
	if err != nil {
		return Args{}, fmt.Errorf("%s: %w", kind, err)
	}
	return a, nil
}

// verify decides whether a command may run, in the order the protocol lists:
// the key it names is one this dashboard pinned, its signature verifies for this
// server, it has not expired, it has not been seen before, and its kind fits
// the scope chosen here. Only then are its arguments checked against the kind.
// A command that fails any of it is a refusal, and everything past the
// signature is recorded so the same command cannot be offered twice.
func (s *Service) verify(ctx context.Context, st State, cmd Command, now time.Time) (Args, claim, error) {
	if !commandIDPattern.MatchString(cmd.ID) {
		return Args{}, unclaimed, refuse("the command id is not a ULID")
	}
	if len(cmd.Kind) == 0 || len(cmd.Kind) > 64 {
		return Args{}, unclaimed, refuse("the command kind is missing or too long")
	}
	key, ok := st.siteKey(cmd.Kid, now)
	if !ok {
		return Args{}, unclaimed, refuse("the command is signed with key %q, which this server has not pinned", clip(cmd.Kid, 32))
	}
	pub, err := key.key()
	if err != nil {
		return Args{}, unclaimed, refuse("%v", err)
	}
	sig, err := base64.StdEncoding.DecodeString(cmd.Signature)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return Args{}, unclaimed, refuse("the command signature is not a base64 Ed25519 signature")
	}
	decoded, err := decodeArgs(cmd.Args)
	if err != nil {
		return Args{}, unclaimed, refuse("%v", err)
	}
	canonical, err := canonicalJSON(decoded)
	if err != nil {
		return Args{}, unclaimed, refuse("%v", err)
	}
	if !ed25519.Verify(pub, []byte(commandMessage(st.ServerID, cmd.ID, cmd.Kind, canonical, cmd.ExpiresAt)), sig) {
		return Args{}, unclaimed, refuse("the command signature does not verify for this server")
	}
	if cmd.ExpiresAt <= now.Unix() {
		return Args{}, unclaimed, refuse("the command expired at %s", time.Unix(cmd.ExpiresAt, 0).UTC().Format(time.RFC3339))
	}
	// The site expires a command ten minutes after issuing it. The record that
	// stops a replay is pruned after a week, so an expiry further off than an
	// hour would be a command that could be offered again once it was gone.
	if cmd.ExpiresAt > now.Add(maxCommandLifetime).Unix() {
		return Args{}, unclaimed, refuse("the command expires more than %s from now, which is longer than any command lives", maxCommandLifetime)
	}
	fresh, err := s.remember(ctx, st.ServerID, cmd, now)
	if err != nil {
		return Args{}, unclaimed, fmt.Errorf("record the command before running it: %w", err)
	}
	if !fresh {
		return Args{}, seenBefore, refuse("the command was already received")
	}
	need, known := s.requiredScope(cmd.Kind)
	if !known {
		return Args{}, claimed, refuse("the kind %q is not one this dashboard runs", clip(cmd.Kind, 64))
	}
	if !st.Scope.Includes(need) {
		return Args{}, claimed, refuse("%s needs scope %s; this server is linked at %s", cmd.Kind, need, st.Scope)
	}
	if k, own := s.extraKind(cmd.Kind); own {
		// Step 11a: the kind's capability, then step 12 by the kind itself.
		if err := s.capabilityCheck(ctx, k); err != nil {
			return Args{}, claimed, err
		}
		v, err := k.Parse(decoded)
		if err != nil {
			return Args{}, claimed, RefuseWith(ReasonInvalid, "invalid arguments: %s: %v", cmd.Kind, err)
		}
		return Args{kind: &k, value: v}, claimed, nil
	}
	// The public site's backup.run keeps its original closed argument set.
	// Only the verified Hub command may request a bound partner run.
	if _, present := decoded["project"]; present && cmd.Kind == KindBackupRun && s.p.ActorPrefix == "hub:" {
		for _, grant := range []string{"apps.transfer", "backups.partner"} {
			if err := s.capabilityCheck(ctx, Kind{Name: cmd.Kind, Capability: grant}); err != nil {
				return Args{}, claimed, err
			}
		}
		if err := onlyKeys(decoded, "jobId", "project"); err != nil {
			return Args{}, claimed, refuse("backup.run: %s", err)
		}
		project, err := stringArg(decoded, "project", backupProjectPattern)
		if err != nil {
			return Args{}, claimed, refuse("backup.run: %s", err)
		}
		a, err := parseArgsOrRefuse(cmd.Kind, map[string]any{"jobId": decoded["jobId"]})
		a.Project = project
		return a, claimed, err
	}
	args, err := parseArgsOrRefuse(cmd.Kind, decoded)
	return args, claimed, err
}

// claim says what a verification did to the replay record of a command's id,
// which decides what may be written about that id afterwards.
type claim int

const (
	// unclaimed: it failed before the record, so there is none of this
	// command's to finish. The site is still told, since it is waiting.
	unclaimed claim = iota
	// claimed: this call wrote the record and is the only one that may finish it.
	claimed
	// seenBefore: an earlier delivery of the id holds the record. Whatever
	// became of that one is what the id means; a second delivery neither
	// rewrites it nor reports under it.
	seenBefore
)

// maxCommandLifetime is the furthest ahead of now a command's expiry may be.
const maxCommandLifetime = time.Hour

func parseArgsOrRefuse(kind string, decoded map[string]any) (Args, error) {
	a, err := parseArgs(kind, decoded)
	if err != nil {
		return Args{}, refuse("invalid arguments: %v", err)
	}
	return a, nil
}

// known reports whether an id has a record, which any delivery of it may have
// made.
func (s *Service) known(ctx context.Context, id string) bool {
	var one int
	return s.st.DB.QueryRowContext(ctx, `SELECT 1 FROM `+s.p.CommandsTable+` WHERE id = ?`, id).Scan(&one) == nil
}

// remember records a command that passed its signature, for the link serverID
// whose peer alone its result goes to. False means the id was there already.
func (s *Service) remember(ctx context.Context, serverID string, cmd Command, now time.Time) (bool, error) {
	res, err := s.st.DB.ExecContext(ctx,
		`INSERT INTO `+s.p.CommandsTable+`(id, kind, received_at, status, issued_by, server_id) VALUES(?, ?, ?, 'running', ?, ?)
		 ON CONFLICT(id) DO NOTHING`, cmd.ID, cmd.Kind, now.Unix(), clip(cmd.IssuedBy, 254), serverID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	// The record only has to outlive the time a command can still be offered,
	// which its own expiry bounds; a week is far past that.
	_, _ = s.st.DB.ExecContext(ctx, `DELETE FROM `+s.p.CommandsTable+` WHERE received_at < ?`, now.Add(-7*24*time.Hour).Unix())
	return n == 1, nil
}

// finishWithResult closes a command's record and stores the result the peer
// is to be told, in the one write: the outbox sends it from there, so a
// process that ends between the two never loses it (7.3.3). False means the
// result is not stored, so the outbox will never send it.
func (s *Service) finishWithResult(ctx context.Context, id string, res CommandResult) bool {
	body, err := json.Marshal(res)
	if err != nil {
		s.log.Warn("could not encode a command's result", "command", id, "err", err)
		return false
	}
	// A row that was never written (a signature that did not verify) simply
	// matches nothing.
	if _, err := s.st.DB.ExecContext(ctx,
		`UPDATE `+s.p.CommandsTable+` SET status = ?, finished_at = ?, error = ?, result = ? WHERE id = ? AND status = 'running'`,
		res.Status, res.FinishedAt, res.Error, string(body), id); err != nil {
		s.log.Warn("could not record a command's outcome", "command", id, "err", err)
		return false
	}
	return true
}

// commandTimeout is the longest one command may hold the command loop.
const commandTimeout = 10 * time.Minute

// process runs one command start to finish: verify, execute, record, audit,
// report. Nothing it does can be reached without passing verify.
func (s *Service) process(ctx context.Context, st State, cmd Command) {
	started := s.now()
	var (
		status = resultSucceeded
		output string
		errMsg string
		data   json.RawMessage
	)
	args, owned, err := s.verify(ctx, st, cmd, started)
	verified := err == nil
	if err != nil && owned == unclaimed && s.known(ctx, cmd.ID) {
		// It failed before the record was reached, but the id is one that was
		// recorded: a copy of a command already received, whatever else is
		// wrong with it. It is the earlier delivery's id.
		owned = seenBefore
	}
	if err == nil {
		execCtx, cancel := context.WithTimeout(ctx, commandTimeout)
		if args.kind != nil {
			output, data, err = s.runKind(execCtx, st, cmd, args, started)
		} else {
			output, err = s.execute(execCtx, cmd, args, st)
		}
		cancel()
		// Whatever it changed was changed outside a request.
		hostexec.ForgetReads()
	}
	if err != nil {
		var ref refusal
		switch {
		case errors.As(err, &ref):
			status, errMsg = resultRefused, ref.reason
		case errors.Is(err, ErrVersionMoved):
			status, errMsg = resultRefused, err.Error()
		default:
			status, errMsg = resultFailed, err.Error()
		}
	}
	finished := s.now()
	errMsg = clip(errMsg, maxResultError)
	if err != nil {
		// A kind of the instance's own set says why in a word (7.3.2); one of
		// protocol 1 never carries data, and a refusal before the kind was
		// known (its signature, its scope) carries none either.
		data = nil
		if _, own := s.extraKind(cmd.Kind); own && owned == claimed {
			if word := ReasonOf(err); word != "" {
				data, _ = json.Marshal(map[string]string{"reason": word})
			}
		}
	}
	res := fitResult(CommandResult{
		Status: status, StartedAt: started.Unix(), FinishedAt: finished.Unix(), Error: errMsg,
		Output: cutText(output, maxResultOutput), Data: data,
	})
	stored := false
	if owned == claimed {
		stored = s.finishWithResult(context.WithoutCancel(ctx), cmd.ID, res)
	}
	s.auditCommand(ctx, st, cmd, res.Status, res.Error, args, verified)
	switch owned {
	case seenBefore:
		// The id belongs to a command already received; reporting a refusal
		// under it would overwrite what the site holds for the real one.
		return
	case claimed:
		if !stored {
			// The record still says running, so the outbox will not send
			// it: tell the peer now, as protocol 1 did, rather than leave it
			// waiting for the next start to report the command interrupted.
			s.report(ctx, st, cmd.ID, res)
			break
		}
		// Stored with the record, and sent from there until the peer has it.
		if err := s.flushResults(ctx, st); err != nil {
			s.kickOutbox()
		}
	default:
		// A refusal before the record has no row to keep it in, which is
		// what stops a forged command from using up a real one's id: it is
		// sent as protocol 1 sends a result.
		s.report(ctx, st, cmd.ID, res)
	}
	// The site shows what the machine looks like now, so say it again.
	s.kickHeartbeat()
}

// runKind runs a kind of the instance's own set, and renders its data inside
// the kind's limit (7.3.1).
func (s *Service) runKind(ctx context.Context, st State, cmd Command, a Args, received time.Time) (string, json.RawMessage, error) {
	k := a.kind
	out, err := k.Run(ctx, CommandContext{
		ID: cmd.ID, Kind: cmd.Kind, Actor: s.p.ActorPrefix + st.Owner, IssuedBy: clip(cmd.IssuedBy, 254),
		ServerID: st.ServerID, LinkedAt: st.LinkedAt, Scope: st.Scope, Received: received,
	}, a.value)
	if err != nil {
		return "", nil, err
	}
	limit := maxData
	if k.LargeData {
		limit = maxLargeData
	}
	data, err := EncodeData(out.Data, limit)
	if err != nil {
		// The work is done; what it found cannot be told in a result.
		return out.Output, nil, FailWith(ReasonTooLarge, "%s ran, but its answer cannot be sent: %v", cmd.Kind, err)
	}
	return out.Output, data, nil
}

// cutText cuts s to at most n bytes without splitting a character, and keeps
// what it holds: an output's lines are its own.
func cutText(s string, n int) string {
	if len(s) <= n {
		return s
	}
	s = s[:n]
	for len(s) > 0 && !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s
}

// fitResult keeps a result's body under the 60 KiB the protocol allows (7.3.1):
// output and data each fit their own limits, but escaping can grow output, so
// output gives way first, and a result that still does not fit loses its
// data and says so.
func fitResult(res CommandResult) CommandResult {
	for {
		raw, err := json.Marshal(res)
		if err != nil || len(raw) <= maxResultBody {
			return res
		}
		switch {
		case len(res.Output) > 0:
			res.Output = cutText(res.Output, len(res.Output)/2)
		case len(res.Data) > 0:
			res.Data, _ = json.Marshal(map[string]string{"reason": ReasonTooLarge})
			res.Status, res.Error = resultFailed, "the result is larger than the protocol allows"
			// Without output and with data this small, it fits now.
		default:
			return res
		}
	}
}

// report tells the site how a command ended. It tries a few times, because the
// command already ran and the site is waiting to hear.
func (s *Service) report(ctx context.Context, st State, commandID string, res CommandResult) {
	if err := s.admit(ctx, st); err != nil {
		s.log.Warn("the "+s.p.Peer+" was not told how a command ended: the link is refused now", "command", commandID, "err", err)
		return
	}
	id, _, err := loadIdentity(ctx, s.kv, s.sealer)
	if err != nil || id == nil {
		return
	}
	c := s.linkClient(st, id)
	delay := time.Second
	for attempt := 0; attempt < 3; attempt++ {
		err = c.result(ctx, st.ServerID, commandID, res)
		if err == nil || isCode(err, 404, "unknown_command") || ctx.Err() != nil {
			break
		}
		if s.linkEnded(ctx, st, err) {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
			delay *= 2
		}
	}
	if err != nil {
		s.log.Warn("the "+s.p.Peer+" was not told how a command ended", "command", commandID, "err", err)
	}
}

// auditCommand writes the command to this dashboard's own audit log, as the
// site account that holds the link, whatever happened to it.
func (s *Service) auditCommand(ctx context.Context, st State, cmd Command, status, errMsg string, args Args, verified bool) {
	if s.audit == nil {
		return
	}
	action := s.p.AuditPrefix + ".command.invalid"
	// Look up the policy by wire name, even when verification failed
	// before Parse. Never record the raw arguments of an unknown kind.
	k, _ := s.extraKind(cmd.Kind)
	known := s.HasKind(cmd.Kind)
	if k.AuditAction != "" {
		action = k.AuditAction
	} else if known {
		action = s.p.AuditPrefix + ".command." + cmd.Kind
	}
	detail := map[string]any{"command": cmd.ID, "kind": clip(cmd.Kind, 64), "status": status, "issuedBy": clip(cmd.IssuedBy, 254)}
	// Until the signature and shape are checked even the kind may be
	// wrong. A forged envelope must not turn a credential into audit text.
	if len(cmd.Args) > 0 && !k.SensitiveArgs {
		if verified {
			detail["args"] = clip(string(cmd.Args), 300)
		} else {
			detail["args"] = "[withheld]"
		}
	}
	if errMsg != "" {
		detail["error"] = errMsg
	}
	httpStatus := 200
	switch status {
	case resultRefused:
		httpStatus = 403
	case resultFailed:
		httpStatus = 500
	}
	s.audit.Record(ctx, audit.Entry{
		Username: s.p.ActorPrefix + st.Owner, Actor: s.p.ActorPrefix + st.Owner,
		Action: action, Target: s.commandTarget(cmd.Kind, args),
		Method: "LINK", Path: s.p.BasePath + "/commands",
		Status: httpStatus, Success: status == resultSucceeded,
		Detail: audit.Detail(detail),
	})
}

func (s *Service) commandTarget(kind string, a Args) string {
	if a.kind != nil {
		if a.kind.Target == nil {
			return ""
		}
		return clip(a.kind.Target(a.value), 254)
	}
	switch kind {
	case KindContainerStart, KindContainerStop, KindContainerReboot:
		return a.Container
	case KindStackRestart:
		return a.Name
	case KindBackupRun:
		if a.JobID > 0 {
			return fmt.Sprintf("job:%d", a.JobID)
		}
	case KindUpdateInstall:
		return a.Version
	case KindUpdatePolicy:
		return a.Policy.Auto
	}
	return ""
}
