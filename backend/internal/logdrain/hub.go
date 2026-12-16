package logdrain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
)

// A rollback keeps the database. A manual reader such as 0.9.22 must
// find no endpoint, streams or reusable headers, even on a test or edit.
// Keep these fields distinct from sealedConfig.Headers.
type sealedHubConfig struct {
	ServerID      string `json:"serverId"`
	Endpoint      string `json:"endpoint"`
	Authorization string `json:"authorization"`
}

func (s *Store) openHub(row *drainRow) ([]Header, error) {
	row.Streams = []string{StreamOutput, StreamRequests}
	plain, err := s.sealer.Open(row.sealed)
	var config sealedHubConfig
	if err != nil || json.Unmarshal([]byte(plain), &config) != nil || config.ServerID != row.hubServerID ||
		row.Kind != KindHTTP || config.Endpoint == "" || config.Authorization == "" {
		return nil, errors.New("the hub drain cannot be opened. Set it up again from the hub")
	}
	row.Endpoint = config.Endpoint
	return []Header{{Name: "Authorization", Value: config.Authorization}}, nil
}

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
	sealed, err := s.sealer.Seal(mustJSON(sealedHubConfig{
		ServerID: serverID, Endpoint: w.Endpoint, Authorization: headers[0].Value,
	}))
	if err != nil {
		return 0, err
	}
	now := s.now()
	var id int64
	err = tx.QueryRowContext(ctx, `INSERT INTO deploy_log_drains
		(name, kind, endpoint, enabled, streams_json, projects_json, trace_url, config_enc, created_at, updated_at, hub_server_id, hub_since_ns)
		VALUES(?,?,'',1,'[]','[]','',?,?,?,?,?)
		ON CONFLICT(name) DO UPDATE SET kind=excluded.kind, endpoint=excluded.endpoint, enabled=1,
			streams_json=excluded.streams_json, projects_json='[]', trace_url='', config_enc=excluded.config_enc,
			updated_at=excluded.updated_at,
			hub_since_ns=CASE WHEN deploy_log_drains.enabled=1 AND deploy_log_drains.hub_since_ns>0
				THEN deploy_log_drains.hub_since_ns
				ELSE max(deploy_log_drains.hub_since_ns+1, excluded.hub_since_ns) END
		WHERE deploy_log_drains.hub_server_id=excluded.hub_server_id
		RETURNING id`, w.Name, w.Kind, sealed, now.Unix(), now.Unix(), serverID, now.UnixNano()).Scan(&id)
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
	// credential and activation before sending, even before a reload.
	// Only an explicit test can originate from a disabled row.
	var current int
	if t.send == nil || len(t.row.headers) != 1 || t.store.db.QueryRowContext(req.Context(),
		`SELECT 1 FROM deploy_log_drains WHERE id=? AND hub_server_id=? AND config_enc=?
			AND enabled=? AND hub_since_ns=?`,
		t.row.ID, t.row.hubServerID, t.row.sealed, boolInt(t.row.Enabled), t.row.hubSinceNS).Scan(&current) != nil {
		req.Body.Close()
		return nil, errors.New("the hub drain is unavailable")
	}
	code, err := t.send(t.row.hubServerID, req)
	if err != nil {
		return nil, errors.New("the hub could not be reached")
	}
	return &http.Response{StatusCode: code, Body: http.NoBody}, nil
}

// The CLI cannot reload this process, and cancellation after a commit can
// interrupt a local reload. Compare the active row in both directions.
func (m *Manager) checkHubDrain(ctx context.Context) {
	if m.sendHub == nil {
		return
	}
	var id, since int64
	var sealed string
	err := m.store.db.QueryRowContext(ctx, `SELECT id, hub_since_ns, config_enc FROM deploy_log_drains
		WHERE hub_server_id<>'' AND enabled=1`).Scan(&id, &since, &sealed)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return
	}
	m.mu.RLock()
	matches := id == 0
	for _, s := range m.shippers {
		if s.drain.HubManaged {
			matches = s.drain.ID == id && s.hubSinceNS == since && s.sealed == sealed
			break
		}
	}
	m.mu.RUnlock()
	if !matches {
		_ = m.Reload(ctx)
	}
}
