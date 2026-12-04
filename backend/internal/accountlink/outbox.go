package accountlink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"
)

// The result outbox (hub-link-protocol.md 7.3.3). A command's result is stored
// with its record in the write that finishes it, and sent from there, oldest
// first, until the peer answers 204 or 404 unknown_command: across a failed
// exchange, across a restart (dashboard.restart ends the process that would
// report it), for as long as the record is kept. Only the link the command
// came on is ever told: a record names its server id, and a result is sent
// only while that link is stored.
//
// A record finished before the outbox existed has no stored result and is
// never sent. A refusal before step 9 has no record at all and is sent once,
// with protocol 1's three attempts (report).
//
// reported_at says where a result stands: 0 is owed, a time is when the peer
// took it, and resultRefusedByPeer is one the peer refused for what it is,
// which is never sent again and never counts as taken.

// resultRefusedByPeer is reported_at for a result the peer answered 400
// bad_request or 413 to (protocol 4.7: "not retried until something
// changes", and a stored result never changes). Sending it again would be
// refused again, and holding the round on it would keep every later result
// from the peer for as long as the record is kept.
const resultRefusedByPeer = -1

// refusedForItself reports whether err is the peer refusing this one result's
// body, as opposed to the peer being unreachable, pacing the dashboard or
// doubting its signature, all of which pass.
func refusedForItself(err error) bool {
	var api *APIError
	if !errors.As(err, &api) {
		return false
	}
	return api.Status == http.StatusRequestEntityTooLarge ||
		(api.Status == http.StatusBadRequest && api.Code == "bad_request")
}

// outboxIdle is how long the outbox waits, with nothing owed, before it looks
// again on its own: every result it owes is announced by a kick, so this is
// only a floor under a kick that was missed.
const outboxIdle = 5 * time.Minute

// kickOutbox asks the outbox loop to send what is owed now.
func (s *Service) kickOutbox() {
	select {
	case s.outboxKick <- struct{}{}:
	default:
	}
}

// pendingResult is one result the outbox owes.
type pendingResult struct {
	id   string
	body json.RawMessage
}

// owedResults are the results of link serverID not yet accepted, oldest first.
func (s *Service) owedResults(ctx context.Context, serverID string) ([]pendingResult, error) {
	rows, err := s.st.DB.QueryContext(ctx,
		`SELECT id, result FROM `+s.p.CommandsTable+`
		 WHERE server_id = ? AND status <> 'running' AND result <> '' AND reported_at = 0
		 ORDER BY finished_at, received_at, rowid`, serverID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []pendingResult
	for rows.Next() {
		var p pendingResult
		var body string
		if err := rows.Scan(&p.id, &body); err != nil {
			return nil, err
		}
		p.body = json.RawMessage(body)
		out = append(out, p)
	}
	return out, rows.Err()
}

// flushResults sends every result link st owes, oldest first, one attempt
// each, and stops at the first that does not get through, so the order holds.
// An error means something is still owed.
func (s *Service) flushResults(ctx context.Context, st State) error {
	s.outboxMu.Lock()
	defer s.outboxMu.Unlock()
	owed, err := s.owedResults(ctx, st.ServerID)
	if err != nil || len(owed) == 0 {
		return err
	}
	if err := s.admit(ctx, st); err != nil {
		return err
	}
	id, _, err := loadIdentity(ctx, s.kv, s.sealer)
	if err != nil || id == nil {
		return fmt.Errorf("link identity: %w", firstErr(err, ErrIdentityUnreadable))
	}
	c := s.linkClient(st, id)
	for _, p := range owed {
		err := c.resultBody(ctx, st.ServerID, p.id, p.body)
		at := max(s.now().Unix(), 1)
		switch {
		case err == nil, isCode(err, http.StatusNotFound, "unknown_command"):
			// 404 unknown_command is the peer saying it has one, or will
			// never take one: either way nothing more is to be sent.
		case refusedForItself(err):
			// This result is at fault, not the exchange: it is set aside and
			// the ones after it still go.
			s.log.Warn("the "+s.p.Peer+" refused a command's result, which is not sent again", "command", p.id, "err", err)
			at = resultRefusedByPeer
		default:
			if !s.linkEnded(ctx, st, err) {
				s.log.Debug("the "+s.p.Peer+" was not told how a command ended yet", "command", p.id, "err", err)
			}
			return err
		}
		if _, err := s.st.DB.ExecContext(context.WithoutCancel(ctx),
			`UPDATE `+s.p.CommandsTable+` SET reported_at = ? WHERE id = ?`, at, p.id); err != nil {
			return err
		}
	}
	return nil
}

// ResultSent reports whether the peer has accepted the result of commandID: a
// long kind that must not act before its result is in (host.reboot, 7.9)
// asks it.
func (s *Service) ResultSent(ctx context.Context, commandID string) bool {
	var at int64
	err := s.st.DB.QueryRowContext(ctx, `SELECT reported_at FROM `+s.p.CommandsTable+` WHERE id = ?`, commandID).Scan(&at)
	return err == nil && at > 0
}

// outboxLoop sends what the outbox owes whenever a result is stored, and
// after a failure backs off as the heartbeat does.
func (s *Service) outboxLoop(ctx context.Context, st State) {
	bo := backoff{min: s.backoffMin, max: s.backoffMax}
	for ctx.Err() == nil {
		cur, ok := s.currentLink(ctx, st)
		if !ok {
			return
		}
		wait := outboxIdle
		if err := s.flushResults(ctx, cur); err != nil {
			// A removal at the peer has cleared the link already, which the
			// next round finds.
			wait = bo.next()
		} else {
			bo.reset()
		}
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
		case <-t.C:
		case <-s.outboxKick:
		}
		t.Stop()
	}
}
