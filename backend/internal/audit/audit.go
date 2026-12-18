// Package audit keeps the record of who did what: one Entry per audited
// action, written to the audit_log table and mirrored to the process log
// (Record), and the filtered read the Audit log page makes (List). It records
// and never decides: which requests are audited is httpx.AuditMutations'
// business, and nothing here changes or removes an entry. See "Auth, secrets,
// state" in docs/internal/architecture/runtime-boundaries.md.
package audit

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

// Entry is one immutable record of who did what, when, from where.
type Entry struct {
	ID       int64     `json:"id"`
	TS       time.Time `json:"ts,omitzero"`
	UserID   int64     `json:"userId"`
	Username string    `json:"username"`
	Role     string    `json:"role"`
	IP       string    `json:"ip"`
	Actor    string    `json:"actor"`
	Action   string    `json:"action"`
	Target   string    `json:"target"`
	Method   string    `json:"method"`
	Path     string    `json:"path"`
	Status   int       `json:"status"`
	Success  bool      `json:"success"`
	Detail   string    `json:"detail"`
	// KeyID and KeyName are the API key the request came with, when it came
	// with one: an account can hold many keys, and a leaked one is found by
	// which of them acted.
	KeyID   int64  `json:"keyId,omitempty"`
	KeyName string `json:"keyName,omitempty"`
	// SessionID and HubUser are the session a Just Hub sign-in ticket opened
	// and the hub user whose grant opened it, on every entry such a session
	// writes (actor "hub-session", or "assistant" for the assistant acting in
	// one): the session id is the one the hub.signin entry that made it
	// records, so what was done in it can be found after the hub is lost.
	// Empty for every other entry.
	SessionID string `json:"sessionId,omitempty"`
	HubUser   string `json:"hubUser,omitempty"`
}

// The longest a field is kept, in bytes. A username or a path can be whatever
// a request said, including one that was refused, and every one of them is
// written twice: to the table and to the process log.
const (
	maxUsernameLen = 128
	maxTargetLen   = 1000
	maxPathLen     = 2048
	maxDetailLen   = 4000
	maxKeyNameLen  = 200
	maxSessionLen  = 64
	maxHubUserLen  = 128
)

type Logger struct {
	st  *store.Store
	log *slog.Logger
}

func New(st *store.Store, log *slog.Logger) *Logger {
	return &Logger{st: st, log: log}
}

// Record writes the entry to the audit table and mirrors it to the process log,
// so an operator retains a trail even if the database is later tampered with.
func (l *Logger) Record(ctx context.Context, e Entry) {
	// The row outlives the request. A client that disconnects after its
	// mutation applied cancels the request context, and a guest acceptance
	// lost exactly that row ("context canceled") while the change stood.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	e = normalized(e)
	if err := insert(ctx, l.st.DB, e); err != nil {
		l.log.Error("audit write failed", "err", err, "action", e.Action)
	}
	l.mirror(e)
}

// RecordTx binds an outcome to its durable state change. Call the returned
// function only after commit, so the process log cannot report a rolled-back event.
func (l *Logger) RecordTx(ctx context.Context, tx *sql.Tx, e Entry) (func(), error) {
	e = normalized(e)
	if err := insert(ctx, tx, e); err != nil {
		return nil, err
	}
	return func() { l.mirror(e) }, nil
}

func normalized(e Entry) Entry {
	if e.TS.IsZero() {
		e.TS = time.Now()
	}
	if e.Actor == "" {
		e.Actor = "session"
	}
	e.Username = truncate(e.Username, maxUsernameLen)
	e.Target = truncate(e.Target, maxTargetLen)
	e.Path = truncate(e.Path, maxPathLen)
	e.Detail = truncate(e.Detail, maxDetailLen)
	e.KeyName = truncate(e.KeyName, maxKeyNameLen)
	e.SessionID = truncate(e.SessionID, maxSessionLen)
	e.HubUser = truncate(e.HubUser, maxHubUserLen)
	return e
}

func insert(ctx context.Context, db interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, e Entry) error {
	success := 1
	if !e.Success {
		success = 0
	}
	_, err := db.ExecContext(ctx,
		`INSERT INTO audit_log(ts, user_id, username, role, ip, actor, action, target, method, path, status, success, detail, key_id, key_name, session_id, hub_user)
		 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		e.TS.Unix(), e.UserID, e.Username, e.Role, e.IP, e.Actor, e.Action, e.Target,
		e.Method, e.Path, e.Status, success, e.Detail, e.KeyID, e.KeyName, e.SessionID, e.HubUser)
	return err
}

func (l *Logger) mirror(e Entry) {
	attrs := []any{"user", e.Username, "role", e.Role, "ip", e.IP, "actor", e.Actor,
		"action", e.Action, "target", e.Target, "status", e.Status, "success", e.Success}
	if e.KeyID != 0 {
		attrs = append(attrs, "key", e.KeyID, "keyName", e.KeyName)
	}
	if e.HubUser != "" || e.SessionID != "" {
		attrs = append(attrs, "hubUser", e.HubUser, "session", e.SessionID)
	}
	l.log.Info("audit", attrs...)
}

type Filter struct {
	Username string
	Action   string
	// ActionPrefixes keeps entries whose action starts with any of these,
	// so one page can ask for a whole family ("proxy.", "certificates.")
	// without the substring match Action does catching unrelated names.
	ActionPrefixes []string
	Since          time.Time
	Until          time.Time
	OnlyFail       bool
	Limit          int
	Offset         int
}

func (l *Logger) List(ctx context.Context, f Filter) ([]Entry, int, error) {
	where := []string{"1=1"}
	args := []any{}
	if f.Username != "" {
		where = append(where, "username LIKE ?")
		args = append(args, "%"+f.Username+"%")
	}
	if f.Action != "" {
		where = append(where, "action LIKE ?")
		args = append(args, "%"+f.Action+"%")
	}
	if prefixes := nonEmpty(f.ActionPrefixes); len(prefixes) > 0 {
		terms := make([]string, len(prefixes))
		for i, p := range prefixes {
			terms[i] = `action LIKE ? ESCAPE '\'`
			args = append(args, likeEscaper.Replace(p)+"%")
		}
		where = append(where, "("+strings.Join(terms, " OR ")+")")
	}
	if !f.Since.IsZero() {
		where = append(where, "ts >= ?")
		args = append(args, f.Since.Unix())
	}
	if !f.Until.IsZero() {
		where = append(where, "ts <= ?")
		args = append(args, f.Until.Unix())
	}
	if f.OnlyFail {
		where = append(where, "success = 0")
	}
	clause := strings.Join(where, " AND ")

	// Through the read pool: a filter is a LIKE over the whole trail, and the
	// page that asks must not hold up the next entry being written.
	read := l.st.Reader()
	var total int
	if err := read.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_log WHERE `+clause, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	if f.Limit <= 0 || f.Limit > 500 {
		f.Limit = 100
	}
	rows, err := read.QueryContext(ctx,
		`SELECT id, ts, user_id, username, role, ip, actor, action, target, method, path, status, success, detail, key_id, key_name, session_id, hub_user
		 FROM audit_log WHERE `+clause+` ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`,
		append(args, f.Limit, f.Offset)...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	out := []Entry{}
	for rows.Next() {
		var e Entry
		var ts int64
		var success int
		if err := rows.Scan(&e.ID, &ts, &e.UserID, &e.Username, &e.Role, &e.IP, &e.Actor,
			&e.Action, &e.Target, &e.Method, &e.Path, &e.Status, &success, &e.Detail, &e.KeyID, &e.KeyName,
			&e.SessionID, &e.HubUser); err != nil {
			return nil, 0, err
		}
		e.TS = time.Unix(ts, 0).UTC()
		e.Success = success == 1
		out = append(out, e)
	}
	return out, total, rows.Err()
}

// Detail renders structured context as compact JSON for the detail column,
// with anything that looks like a secret replaced.
//
// Callers are expected to build a purpose-made map and never hand over a
// request struct — but one of them did, and a password reset spent its life
// written in clear into the one table here that is not sealed. The redaction
// pass is the backstop, not the rule: it is cheap because audit writes are
// rare, and it means the next handler that forgets cannot leak anything worse
// than a field name.
func Detail(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	var decoded any
	if err := json.Unmarshal(b, &decoded); err != nil {
		return string(b)
	}
	redacted, err := json.Marshal(redact(decoded))
	if err != nil {
		return string(b)
	}
	return string(redacted)
}

// secretish are substrings of a field name that mean "never write the value".
// Bare "key" is absent on purpose: deploy.env.set logs the *name* of the
// variable it set, and that is the useful half of the record.
var secretish = []string{
	"password", "passwd", "secret", "token", "credential",
	"passphrase", "dsn", "apikey", "api_key", "privatekey", "private_key",
}

func redact(v any) any {
	switch t := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, val := range t {
			if isSecretField(k) {
				out[k] = "[redacted]"
				continue
			}
			out[k] = redact(val)
		}
		return out
	case []any:
		for i, val := range t {
			t[i] = redact(val)
		}
		return t
	default:
		return v
	}
}

func isSecretField(name string) bool {
	lower := strings.ToLower(name)
	for _, needle := range secretish {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

// likeEscaper keeps a prefix literal: an underscore in an action name would
// otherwise match any character.
var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

func nonEmpty(values []string) []string {
	out := values[:0:0]
	for _, v := range values {
		if v != "" {
			out = append(out, v)
		}
	}
	return out
}

// truncate cuts on a character boundary, so what is kept stays valid UTF-8.
func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n] + "…"
}
