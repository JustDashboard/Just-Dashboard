package logdrain

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
)

// SetHubTx runs in the transaction that checked the link and its grant.
// The unique name serializes creation with manual writes. A conflict can
// replace only the same link's row, preserving its id and delivery history.
func (s *Store) SetHubTx(ctx context.Context, tx *sql.Tx, serverID, endpoint, token string) (int64, error) {
	if serverID == "" {
		return 0, ErrInvalid
	}
	w := Write{Name: "Just Hub", Kind: KindHTTP, Endpoint: endpoint, Enabled: true,
		Streams: []string{StreamOutput, StreamRequests},
		Headers: &[]Header{{Name: "Authorization", Value: "Bearer " + token}}}
	headers, err := normalizeWrite(&w, nil)
	if err != nil {
		return 0, err
	}
	sealed, err := s.seal(headers)
	if err != nil {
		return 0, err
	}
	now := s.now().Unix()
	var id int64
	err = tx.QueryRowContext(ctx, `INSERT INTO deploy_log_drains
		(name, kind, endpoint, enabled, streams_json, projects_json, trace_url, config_enc, created_at, updated_at, hub_server_id)
		VALUES(?,?,?,1,?,'[]','',?,?,?,?)
		ON CONFLICT(name) DO UPDATE SET kind=excluded.kind, endpoint=excluded.endpoint, enabled=1,
			streams_json=excluded.streams_json, projects_json='[]', trace_url='', config_enc=excluded.config_enc,
			updated_at=excluded.updated_at WHERE deploy_log_drains.hub_server_id=excluded.hub_server_id
		RETURNING id`, w.Name, w.Kind, w.Endpoint, mustJSON(w.Streams), sealed, now, now, serverID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNameTaken
	}
	return id, err
}

// RemoveHubTx also runs on unlink, including in the terminal where no
// manager runs. An empty serverID clears all link state on replacement.
func RemoveHubTx(ctx context.Context, tx *sql.Tx, serverID string) (bool, error) {
	res, err := tx.ExecContext(ctx, `DELETE FROM deploy_log_drains
		WHERE hub_server_id <> '' AND (? = '' OR hub_server_id = ?)`, serverID, serverID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// HubStatus reads only the delivery status, without opening the headers.
func (s *Store) HubStatus(ctx context.Context, serverID string) (set bool, success *int64, failure *string, err error) {
	var ns int64
	var last string
	err = s.db.QueryRowContext(ctx, `SELECT COALESCE(st.last_success_at,0), COALESCE(st.last_error,'')`+
		drainFrom+` WHERE d.hub_server_id <> '' AND d.hub_server_id=?`, serverID).Scan(&ns, &last)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil, nil, nil
	}
	if ns > 0 {
		seconds := ns / 1e9
		success = &seconds
	}
	if last != "" {
		failure = &last
	}
	return err == nil, success, failure, err
}

// HubSender sends a batch through the link's own tailnet transport. Only
// the HTTP status comes back. The peer could echo a header in its response.
type HubSender func(serverID string, req *http.Request) (int, error)

// SetHubSender is called before Start. Without it a managed drain cannot
// fall back to a normal HTTP client, including in agent mode.
func (m *Manager) SetHubSender(send HubSender) { m.sendHub = send }

type hubTransport struct {
	store *Store
	row   *drainRow
	send  HubSender
}

// clientFor binds both scheduled deliveries and Send test to the same rules.
func (m *Manager) clientFor(row *drainRow) *http.Client {
	if !row.HubManaged {
		return m.client
	}
	c := newClient()
	c.Transport = hubTransport{m.store, row, m.sendHub}
	return c
}

func (t hubTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	// A terminal unlink runs in a different process. Recheck the exact
	// credential before sending even when this shipper has yet to reload.
	var current int
	if t.send == nil || len(t.row.headers) != 1 || t.store.db.QueryRowContext(req.Context(),
		`SELECT 1 FROM deploy_log_drains WHERE id=? AND hub_server_id=? AND config_enc=?`,
		t.row.ID, t.row.hubServerID, t.row.sealed).Scan(&current) != nil {
		req.Body.Close()
		return nil, errors.New("the hub drain is unavailable")
	}
	code, err := t.send(t.row.hubServerID, req)
	if err != nil {
		return nil, errors.New("the hub could not be reached")
	}
	return &http.Response{StatusCode: code, Body: http.NoBody}, nil
}

// A terminal disconnect cannot call Reload in the running dashboard. Stop
// its readers on the next reconciliation even if no batch is being sent.
func (m *Manager) checkHubDrain(ctx context.Context) {
	m.mu.RLock()
	var id int64
	for _, s := range m.shippers {
		if s.drain.HubManaged {
			id = s.drain.ID
			break
		}
	}
	m.mu.RUnlock()
	if id != 0 {
		var one int
		if err := m.store.db.QueryRowContext(ctx, `SELECT 1 FROM deploy_log_drains WHERE id=?`, id).Scan(&one); errors.Is(err, sql.ErrNoRows) {
			_ = m.Reload(ctx)
		}
	}
}
