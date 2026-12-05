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
// One result must never hold back the ones after it for days. A result the
// peer refuses for what it is (a 4xx about the result, not the exchange) is
// set aside at once; one that keeps failing for any other reason holds the
// round for at most maxBlockingRounds attempts, then the results after it go
// past it while it is still tried each round until its record is pruned.
//
// A record finished before the outbox existed has no stored result and is
// never sent. A refusal before step 9 has no record at all and is sent once,
// with protocol 1's three attempts (report).
//
// reported_at says where a result stands: 0 is owed, a time is when the peer
// took it, and resultRefusedByPeer is one the peer refused for what it is,
// which is never sent again and never counts as taken. report_tries counts the
// attempts that failed for a reason that may pass.

// resultRefusedByPeer is reported_at for a result the peer refused for what
// it is (protocol 4.7: "not retried until something changes", and a stored
// result never changes). Sending it again would be refused again, and holding
// the round on it would keep every later result from the peer for as long as
// the record is kept.
const resultRefusedByPeer = -1

// maxBlockingRounds is how many failed attempts a result holds the results
// after it back for. With the heartbeat's backoff (1 s doubling) ten rounds
// are about eight and a half minutes: long enough for a peer restarting or a
// short outage to keep the order, short enough that a result a peer keeps
// failing on never holds the rest for long.
const maxBlockingRounds = 10

// refusedForItself reports whether err is the peer refusing this one result,
// so that sending it again would be refused again: any 4xx but those about
// the exchange rather than the result. 401 (the signature, the clock, the
// server id), 404 without unknown_command (no such route), 408 and 429 pass,
// and 410 ends the link; each would fail every result alike, so setting one
// aside would lose results that a later round delivers. So would a 4xx with
// no code, which is not the peer's own answer but a proxy, firewall or gateway
// in front of it, and 400 unsupported_protocol, which is about the header
// every result carries. A 413 is the body's size whoever says it.
func refusedForItself(err error) bool {
	var api *APIError
	if !errors.As(err, &api) || api.Status < 400 || api.Status > 499 {
		return false
	}
	if api.Status == http.StatusRequestEntityTooLarge {
		return true
	}
	if api.Code == "" || api.Code == "unsupported_protocol" {
		return false
	}
	switch api.Status {
	case http.StatusUnauthorized, http.StatusNotFound, http.StatusRequestTimeout, http.StatusGone, http.StatusTooManyRequests:
		return false
	}
	return true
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

// pendingResult is one result the outbox owes, and how many attempts at it
// have failed for a reason that may pass.
type pendingResult struct {
	id    string
	body  json.RawMessage
	tries int
}

// owedResults are the results of link serverID not yet accepted, oldest first.
func (s *Service) owedResults(ctx context.Context, serverID string) ([]pendingResult, error) {
	rows, err := s.st.DB.QueryContext(ctx,
		`SELECT id, result, report_tries FROM `+s.p.CommandsTable+`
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
		if err := rows.Scan(&p.id, &body, &p.tries); err != nil {
			return nil, err
		}
		p.body = json.RawMessage(body)
		out = append(out, p)
	}
	return out, rows.Err()
}

// flushResults sends every result link st owes, oldest first, one attempt
// each. A result that does not get through stops the round, so the order
// holds, until it has failed maxBlockingRounds times: from then on it is
// tried and passed over, and the ones after it still go. An error means
// something is still owed.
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
	db := context.WithoutCancel(ctx)
	var owing error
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
			if s.linkEnded(ctx, st, err) || ctx.Err() != nil {
				return err
			}
			s.log.Debug("the "+s.p.Peer+" was not told how a command ended yet", "command", p.id, "err", err)
			if _, uerr := s.st.DB.ExecContext(db,
				`UPDATE `+s.p.CommandsTable+` SET report_tries = report_tries + 1 WHERE id = ?`, p.id); uerr != nil {
				return uerr
			}
			if p.tries+1 < maxBlockingRounds {
				return err
			}
			// It has held the rest back long enough: it is tried again
			// next round, after the ones behind it have had their turn.
			owing = err
			continue
		}
		if _, err := s.st.DB.ExecContext(db,
			`UPDATE `+s.p.CommandsTable+` SET reported_at = ? WHERE id = ?`, at, p.id); err != nil {
			return err
		}
	}
	return owing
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
