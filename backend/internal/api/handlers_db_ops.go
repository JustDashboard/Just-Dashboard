package api

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/go-chi/chi/v5"
)

// Watching a SQL server and keeping it healthy: how busy it is, who is
// waiting on whom, what its tables and indexes cost, the maintenance commands
// that fix what those show, its parameters, and what each account may do.
//
// The capability on each route follows what the act does, as everywhere:
//
//   - Reading any of it is on the read surface. A lock table, a replication
//     position and a table's scan count carry nothing the activity list and
//     the storage overview do not already hand any role.
//   - Running a maintenance command is service.control: it changes how the
//     server performs and no data. The maintenance actions that lock a table
//     against the application while they run, or can lose rows — VACUUM FULL,
//     REINDEX, OPTIMIZE TABLE, REPAIR, SQLite's VACUUM — demand the
//     destructive capability and its budget by hand, because the route cannot
//     know from its path which action the body names. A form is never a cheaper way to run what the
//     SQL console would refuse the same role; the actions left on
//     service.control are the ones that read, or work alongside the
//     application, and the console's stricter answer to those is its not
//     knowing what a typed statement does, which a closed list does.
//   - Stopping a statement sits with ending a session, in the destructive
//     group: work in flight is thrown away either way.
//   - Zeroing the statement statistics is in the destructive group too. No
//     row of anybody's data goes, but the server's whole record of what cost
//     it the most does, for everyone, and cannot be had back; on MySQL the
//     statement is a TRUNCATE the console holds to that capability, and the
//     Redis slow log is cleared from the same group.
//   - Changing a server parameter and granting or revoking a privilege are
//     system.admin, beside creating an account. Adding the statistics module
//     to the libraries a server loads at start is a parameter change, the one
//     statement statistics wait on; the restart that loads it is the power
//     route's, under its own capability.
//
// Nothing here takes SQL from the request. An action, a privilege, a sort and
// a checkpoint mode are each one of a closed set; a table, a role and a
// parameter are names the engine layer validates and quotes, or looks up in
// the engine's own list.

func (s *Server) mountDatabaseOpsRoutes(r chi.Router) {
	r.Method(http.MethodGet, "/{id}/locks", s.handle(s.handleDBLocks))
	r.Method(http.MethodGet, "/{id}/replication", s.handle(s.handleDBReplication))
	r.Method(http.MethodGet, "/{id}/tablestats", s.handle(s.handleDBTableStats))
	r.Method(http.MethodGet, "/{id}/indexstats", s.handle(s.handleDBIndexStats))
	// Which maintenance actions this engine has, so the page builds its menu
	// from the server's list rather than from one of its own.
	r.Method(http.MethodGet, "/{id}/maintenance", s.handle(s.handleDBMaintenanceActions))
	r.Method(http.MethodGet, "/{id}/settings", s.handle(s.handleDBSettingsList))
	r.Method(http.MethodGet, "/{id}/server/roles/{name}", s.handle(s.handleDBRoleDetail))
	r.Method(http.MethodGet, "/{id}/server/grants", s.handle(s.handleDBGrants))
	r.Method(http.MethodGet, "/{id}/server/privileges", s.handle(s.handleDBPrivilegeLevels))
	// The views that are one engine's own.
	r.Method(http.MethodGet, "/{id}/clickhouse/parts", s.handle(s.handleClickHouseParts))
	r.Method(http.MethodGet, "/{id}/clickhouse/merges", s.handle(s.handleClickHouseMerges))
	r.Method(http.MethodGet, "/{id}/clickhouse/mutations", s.handle(s.handleClickHouseMutations))
	r.Method(http.MethodGet, "/{id}/clickhouse/queries", s.handle(s.handleClickHouseQueries))
	r.Method(http.MethodGet, "/{id}/sqlite/file", s.handle(s.handleSQLiteFile))
	r.Group(func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapServiceControl))
		r.Method(http.MethodPost, "/{id}/maintenance", s.handle(s.handleDBMaintenance))
	})
	r.Group(func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
		r.Method(http.MethodPut, "/{id}/settings", s.handle(s.handleDBSettingChange))
		r.Method(http.MethodPost, "/{id}/statements/preload", s.handle(s.handleDBStatementsPreload))
		r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/{id}/server/roles/{name}/privileges", s.handle(s.handleDBPrivilegeGrant))
		r.Method(http.MethodPost, "/{id}/server/roles/{name}/privileges/revoke", s.handle(s.handleDBPrivilegeRevoke))
	})
	s.destructive(r, func(r chi.Router) {
		// Cancelling stops the statement and keeps the session; killing, in
		// the group beside this one, ends the session. Both discard work in
		// flight, which is what puts them here.
		r.Method(http.MethodPost, "/{id}/activity/cancel", s.handle(s.handleDBCancel))
		r.Method(http.MethodPost, "/{id}/statements/reset", s.handle(s.handleDBStatementsReset))
	})
}

// --- the snapshot ------------------------------------------------------------

// dbStatsResponse is a SQL engine's snapshot with the dashboard's own pool
// beside it. The pool was the whole answer before there was a snapshot, and
// stays under its old key.
type dbStatsResponse struct {
	*dbx.ServerStats
	Pool *dbx.PoolStats `json:"pool"`
}

// --- sessions ----------------------------------------------------------------

// handleDBCancel stops the statement a session is running and leaves the
// session connected.
//
// It is the first thing to reach for: the application's connection survives,
// so its pool never notices, and only the one statement's work is lost.
// What it cannot do is free a session that is idle inside a transaction —
// there is no statement to stop — and that is what kill is for. No typed
// phrase, for the reason kill has none.
func (s *Server) handleDBCancel(w http.ResponseWriter, r *http.Request) error {
	id, err := parseID(r)
	if err != nil {
		return err
	}
	var req killRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if strings.TrimSpace(req.PID) == "" {
		return httpx.BadRequest("a session id is required")
	}
	pool, conn, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	if err := dbx.CancelQuery(ctx, pool, conn.Driver, req.PID); err != nil {
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "database.session.cancel", conn.Name, map[string]any{"pid": req.PID})
	httpx.JSON(w, http.StatusOK, map[string]any{"cancelled": req.PID})
	return nil
}

// --- locks, replication, statistics --------------------------------------------

func (s *Server) handleDBLocks(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	id, err := parseID(r)
	if err != nil {
		return err
	}
	pool, conn, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	report, err := dbx.ListLocks(ctx, pool, conn.Driver)
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, report)
	return nil
}

func (s *Server) handleDBReplication(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	id, err := parseID(r)
	if err != nil {
		return err
	}
	pool, conn, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	report, err := dbx.ReadReplication(ctx, pool, conn.Driver)
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, report)
	return nil
}

// statsOptions reads the bounds a statistics read takes. The limit is clamped
// inside dbx; a caller cannot raise it past what is safe to ask of a server.
func statsOptions(r *http.Request) (dbx.StatsOptions, error) {
	limitParam, err := httpx.QueryInt(r, "limit", 0, 0, math.MaxInt)
	if err != nil {
		return dbx.StatsOptions{}, err
	}
	q := r.URL.Query()
	return dbx.StatsOptions{
		Schema: strings.TrimSpace(q.Get("schema")),
		Table:  strings.TrimSpace(q.Get("table")),
		Limit:  limitParam,
	}, nil
}

func (s *Server) handleDBTableStats(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	id, err := parseID(r)
	if err != nil {
		return err
	}
	pool, conn, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 60*time.Second)
	defer cancel()
	opts, err := statsOptions(r)
	if err != nil {
		return err
	}
	report, err := dbx.ReadTableStats(ctx, pool, conn.Driver, opts)
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, report)
	return nil
}

func (s *Server) handleDBIndexStats(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	id, err := parseID(r)
	if err != nil {
		return err
	}
	pool, conn, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 60*time.Second)
	defer cancel()
	opts, err := statsOptions(r)
	if err != nil {
		return err
	}
	report, err := dbx.ReadIndexStats(ctx, pool, conn.Driver, opts)
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, report)
	return nil
}

// --- maintenance -------------------------------------------------------------

// handleDBMaintenanceActions lists what the engine can be asked to do to
// itself. It reads the saved connection and nothing else: the list depends on
// the engine, not on whether the server is up.
func (s *Server) handleDBMaintenanceActions(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	id, err := parseID(r)
	if err != nil {
		return err
	}
	conn, _, err := s.dbConnRow(r.Context(), id)
	if err != nil {
		return err
	}
	actions := dbx.MaintenanceActionsFor(conn.Driver)
	httpx.JSON(w, http.StatusOK, map[string]any{"actions": actions, "supported": len(actions) > 0})
	return nil
}

type maintenanceRequest struct {
	Action  string                 `json:"action"`
	Schema  string                 `json:"schema"`
	Table   string                 `json:"table"`
	Index   string                 `json:"index"`
	Options dbx.MaintenanceOptions `json:"options"`
}

// handleDBMaintenance runs one maintenance action and returns what the engine
// printed.
//
// The action is looked up before anything is dialled, for two reasons. An
// unknown one is refused without a connection. And whether the action needs
// the destructive capability is a property of the action, read from the same
// closed list the page drew its menu from — so the check cannot be skipped by
// naming an action the list does not have: that request has already failed.
//
// The request is held open for as long as the command runs. Closing it, or
// its half-hour running out, stops the command on PostgreSQL, MySQL, MariaDB
// and SQLite; the engine layer sees to that, because none of their drivers
// does it unasked.
func (s *Server) handleDBMaintenance(w http.ResponseWriter, r *http.Request) error {
	id, err := parseID(r)
	if err != nil {
		return err
	}
	var req maintenanceRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	conn, dsn, err := s.dbConnRow(r.Context(), id)
	if err != nil {
		return err
	}
	if !conn.Driver.IsSQL() {
		return httpx.BadRequest("this endpoint is for SQL engines; %s uses its own surface", conn.Driver)
	}
	action, ok := dbx.MaintenanceActionFor(conn.Driver, strings.TrimSpace(req.Action))
	if !ok {
		ids := []string{}
		for _, a := range dbx.MaintenanceActionsFor(conn.Driver) {
			ids = append(ids, a.ID)
		}
		if len(ids) == 0 {
			return httpx.BadRequest("%s has no maintenance actions from here", conn.Driver)
		}
		return httpx.BadRequest("action must be one of %s", strings.Join(ids, ", "))
	}
	if action.NeedsDestructive() {
		p := httpx.MustPrincipal(r)
		if !p.Can(auth.CapDestructive) {
			why := "locks what it works on until it finishes"
			if action.Destructive {
				why = "can discard data it cannot recover"
			}
			return httpx.Err(http.StatusForbidden, "forbidden",
				action.ID+" "+why+" and your role does not permit it")
		}
		if err := s.destrLim.SpendPrincipal(r); err != nil {
			return err
		}
	}
	pool, _, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	// As long as an index build is given: a VACUUM FULL of a large table is
	// the same order of work.
	ctx, cancel := timeoutCtx(r, 30*time.Minute)
	defer cancel()
	detail := map[string]any{"action": action.ID, "driver": conn.Driver}
	for key, value := range map[string]string{"schema": req.Schema, "table": req.Table, "index": req.Index} {
		if strings.TrimSpace(value) != "" {
			detail[key] = strings.TrimSpace(value)
		}
	}
	result, err := dbx.RunMaintenance(ctx, pool, conn.Driver, dsn, dbx.MaintenanceRequest{
		Action: action.ID, Schema: req.Schema, Table: req.Table, Index: req.Index, Options: req.Options,
	})
	if err != nil {
		// PostgreSQL's maintenance runs on a connection opened for it, and a
		// failure to open one is a driver speaking of the connection string.
		refusal := connectError(dsn, err)
		detail["error"] = refusal
		httpx.SetAudit(r, "database.maintenance", conn.Name, detail)
		// The engine's own refusal — a table that is not there, a lock it
		// could not take — is about what was asked, as a rejected DDL is.
		return httpx.BadRequest("%s", refusal)
	}
	detail["statements"], detail["ok"] = result.Statements, result.OK
	httpx.SetAudit(r, "database.maintenance", conn.Name, detail)
	httpx.JSON(w, http.StatusOK, result)
	return nil
}

// handleDBStatementsReset zeroes the engine's statement statistics. Nothing
// in the database changes; what goes is the history the statements list is
// drawn from, which is why this is an ordinary write.
func (s *Server) handleDBStatementsReset(w http.ResponseWriter, r *http.Request) error {
	id, err := parseID(r)
	if err != nil {
		return err
	}
	pool, conn, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	statement, err := dbx.ResetStatements(ctx, pool, conn.Driver)
	if errors.Is(err, dbx.ErrUnsupported) {
		return httpx.BadRequest("%s keeps no statement statistics that can be reset from here", conn.Driver)
	}
	if err != nil {
		httpx.SetAudit(r, "database.statements.reset", conn.Name, map[string]any{"error": err.Error()})
		return httpx.Refused(err)
	}
	s.dbStatements.noteReset(conn.ID)
	httpx.SetAudit(r, "database.statements.reset", conn.Name, map[string]any{"statement": statement})
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true, "statement": statement})
	return nil
}

// handleDBStatementsPreload is the first step of turning statement
// statistics on where the module was never loaded: pg_stat_statements is
// added to shared_preload_libraries beside every library already listed. The
// parameter is read only at start, so the answer says a restart is needed;
// restarting is the power route, and creating the extension once the module
// is loaded is the extensions route — each the operator's own decision, under
// its own capability and audit entry.
func (s *Server) handleDBStatementsPreload(w http.ResponseWriter, r *http.Request) error {
	id, err := parseID(r)
	if err != nil {
		return err
	}
	pool, conn, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	change, err := dbx.PreloadStatements(ctx, pool, conn.Driver)
	if errors.Is(err, dbx.ErrUnsupported) {
		return httpx.BadRequest("%s loads no statistics library at start; there is nothing to add", conn.Driver)
	}
	var refused dbx.ErrSettingRequest
	if errors.As(err, &refused) {
		httpx.SetAudit(r, "database.statements.preload", conn.Name, map[string]any{"refused": err.Error()})
		return httpx.Refused(err)
	}
	if err != nil {
		httpx.SetAudit(r, "database.statements.preload", conn.Name, map[string]any{"error": err.Error()})
		return queryFailed(err)
	}
	httpx.SetAudit(r, "database.statements.preload", conn.Name, map[string]any{
		"setting": change.Name, "value": change.Value, "statements": change.Statements,
		"restartRequired": change.RestartRequired,
	})
	httpx.JSON(w, http.StatusOK, change)
	return nil
}

// --- settings ----------------------------------------------------------------

// sensitiveSettings are the engines' own parameters whose value can carry a
// credential: a replication connection string with its password, a command
// line with a token in it, the password a replica reports to its source. The
// engine shows these to a superuser, which is what the dashboard's connection
// usually is — so the engine's own guard does not apply to the person looking
// at this page.
//
// They are named one by one. A pattern on the word "password" hid
// password_encryption and default_password_lifetime, which are policy and no
// secret, from the same viewer the advisor tells "new passwords are hashed
// with MD5"; one on "token" hid the full-text parser's token sizes.
var sensitiveSettings = map[dbx.Driver]map[string]bool{
	dbx.DriverPostgres: {
		"primary_conninfo": true, "ssl_passphrase_command": true, "archive_command": true,
		"restore_command": true, "archive_cleanup_command": true, "recovery_end_command": true,
	},
	dbx.DriverMySQL: {
		"report_password": true, "wsrep_sst_auth": true, "file_key_management_filekey": true,
		"authentication_ldap_simple_bind_root_pwd": true, "authentication_ldap_sasl_bind_root_pwd": true,
		"hashicorp_key_management_token": true, "keyring_hashicorp_secret_id": true,
	},
}

// sensitiveSettingEnding catches what the lists above have not heard of yet: a
// parameter whose name ends in the word for a secret. The whole last word,
// so that a name which merely contains one — validate_password.length,
// innodb_ft_max_token_size, ssl_passphrase_command_supports_reload — is left
// alone.
var sensitiveSettingEnding = regexp.MustCompile(`(?i)(^|[_.])(password|passwd|pwd|secret|secret_id|token|passphrase|conninfo|connstring|connection_string|credentials?|private_key|api_?key)$`)

// sensitiveCustomSetting is the rule for a PostgreSQL parameter with a dot in
// its name. Those are defined by an extension or by the application itself
// (pgrst.jwt_secret, citus.node_conninfo, app.api_token), so no list can know
// them and the name is all there is to go on: any of these words anywhere in
// it withholds the value.
var sensitiveCustomSetting = regexp.MustCompile(`(?i)secret|token|jwt|passw|pwd|passphrase|conninfo|connstring|credential|key|licen[cs]e`)

// sensitiveSetting reports whether a parameter's value may be a credential.
func sensitiveSetting(driver dbx.Driver, name string) bool {
	name = strings.ToLower(strings.TrimSpace(name))
	if sensitiveSettings[driver][name] || sensitiveSettingEnding.MatchString(name) {
		return true
	}
	return driver == dbx.DriverPostgres && strings.Contains(name, ".") && sensitiveCustomSetting.MatchString(name)
}

type settingView struct {
	dbx.Setting
	Configured string `json:"configured,omitempty"`
}

// Only an administrator sees the saved value of a waiting setting, and
// never for a name that can hold a credential. The running value keeps the
// existing distinction between administrators and other viewers.
func redactSettings(driver dbx.Driver, list []dbx.Setting, admin bool) []settingView {
	out := make([]settingView, len(list))
	for i, setting := range list {
		sensitive := sensitiveSetting(driver, setting.Name)
		if admin && !sensitive {
			out[i].Configured = setting.RestartValue(driver)
		}
		if !admin && sensitive && (setting.Value != "" || setting.Default != "") {
			setting.Value, setting.Default, setting.Redacted = "", "", true
		}
		setting.PendingValue = ""
		out[i].Setting = setting
	}
	return out
}

// handleDBSettingsList returns the server's parameters: the ones an operator
// asks about, or with ?all=1 every one the engine has, each with its type,
// its bounds, its default and whether a change needs a restart.
func (s *Server) handleDBSettingsList(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	id, err := parseID(r)
	if err != nil {
		return err
	}
	conn, _, err := s.dbConnRow(r.Context(), id)
	if err != nil {
		return err
	}
	if !conn.Driver.IsSQL() {
		// Redis and MongoDB report their server through the older route's
		// shape; it is the same list under this address.
		return s.handleDBSettings(w, r)
	}
	all, err := httpx.QueryBool(r, "all")
	if err != nil {
		return err
	}
	pool, _, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	list, err := dbx.ListSettings(ctx, pool, conn.Driver, all)
	if errors.Is(err, dbx.ErrUnsupported) {
		httpx.JSON(w, http.StatusOK, map[string]any{"settings": []dbx.Setting{}, "supported": false, "all": all,
			"writable": false, "reason": fmt.Sprintf("%s parameters are not read from here", conn.Driver)})
		return nil
	}
	// An account the engine will not show its parameters to: said where the
	// list would be, with the grant it lacks, rather than failed.
	var refused dbx.ErrSettingsRefused
	if errors.As(err, &refused) {
		httpx.JSON(w, http.StatusOK, map[string]any{"settings": []dbx.Setting{}, "supported": false, "all": all,
			"writable": false, "reason": refused.Error()})
		return nil
	}
	if err != nil {
		return queryFailed(err)
	}
	admin := httpx.MustPrincipal(r).Can(auth.CapSystemAdmin)
	if admin && all && conn.Driver == dbx.DriverPostgres {
		dbx.ReadPostgresPending(ctx, pool, list, func(name string) bool {
			return !sensitiveSetting(conn.Driver, name)
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"settings": redactSettings(conn.Driver, list, admin), "supported": true, "all": all,
		// Whether the engine can persist a change at all; whether this
		// viewer may ask for one is the capability's to say.
		"writable": dbx.SettingsWritable(conn.Driver),
	})
	return nil
}

type settingRequest struct {
	Name  string `json:"name"`
	Value string `json:"value"`
	// Reset returns the parameter to its default instead of setting Value.
	Reset bool `json:"reset"`
}

// handleDBSettingChange sets one server parameter, or resets it, and persists
// the change where the engine can.
//
// The name is not trusted to be a name: it is looked up in the engine's own
// list and the list's spelling is what reaches the statement. The value is
// checked against the type and range the engine published before the engine
// sees it. A value that may be a credential is kept out of the audit trail,
// which is read by more people than may read the parameter.
func (s *Server) handleDBSettingChange(w http.ResponseWriter, r *http.Request) error {
	id, err := parseID(r)
	if err != nil {
		return err
	}
	var req settingRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return httpx.BadRequest("a parameter name is required")
	}
	pool, conn, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 60*time.Second)
	defer cancel()
	action := "database.setting.set"
	if req.Reset {
		action = "database.setting.reset"
	}
	sensitive := sensitiveSetting(conn.Driver, name)
	detail := map[string]any{"name": name, "driver": conn.Driver}
	if !req.Reset && !sensitive {
		detail["value"] = req.Value
	}
	change, err := dbx.ChangeSetting(ctx, pool, conn.Driver, name, req.Value, req.Reset)
	if err != nil {
		var refused dbx.ErrSettingRequest
		if !errors.As(err, &refused) && !errors.Is(err, dbx.ErrUnsupported) {
			detail["error"] = err.Error()
			httpx.SetAudit(r, action, conn.Name, detail)
		}
		// A refusal of ours and a refusal of the engine's are both about the
		// value that was sent, and both are printed beside the field.
		return httpx.Refused(err)
	}
	detail["persisted"], detail["restartRequired"] = change.Persisted, change.RestartRequired
	if !sensitive {
		detail["statements"] = change.Statements
	}
	httpx.SetAudit(r, action, conn.Name, detail)
	httpx.JSON(w, http.StatusOK, change)
	return nil
}

// --- roles and privileges ------------------------------------------------------

// handleDBRoleDetail describes one account: its attributes, its memberships
// and what it holds. For Redis and MongoDB it is the row the list already
// shows, in the same shape.
func (s *Server) handleDBRoleDetail(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	name := httpx.URLParam(r, "name")
	host := r.URL.Query().Get("host")
	_, conn, dsn, err := s.dbAdmin(r)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	if !conn.Driver.IsSQL() {
		roles, err := s.documentRoles(ctx, conn, dsn)
		if err != nil {
			return err
		}
		for _, role := range roles {
			if role.Name == name {
				httpx.JSON(w, http.StatusOK, dbx.RoleDetail{Role: role, Attributes: map[string]bool{},
					Members: []string{}, Config: []string{}, Grants: []dbx.Grant{},
					Editable: dbx.EditableRoleAttributes(conn.Driver)})
				return nil
			}
		}
		return httpx.ErrNotFound
	}
	pool, _, err := s.dbPool(ctx, conn.ID)
	if err != nil {
		return err
	}
	detail, err := dbx.ReadRoleDetail(ctx, pool, conn.Driver, name, host)
	if errors.Is(err, dbx.ErrNoSuchRole) {
		return httpx.ErrNotFound
	}
	if err != nil {
		return queryFailed(err)
	}
	redactRoleConfig(conn.Driver, detail, httpx.MustPrincipal(r).Can(auth.CapSystemAdmin))
	httpx.JSON(w, http.StatusOK, detail)
	return nil
}

// redactRoleConfig withholds, from a viewer who is not an administrator, the
// per-role settings whose value may be a credential.
//
// ALTER ROLE … SET is where PostgREST's documented in-database configuration
// puts its JWT signing secret, and where applications keep tokens of their
// own. Two kinds of name are withheld: the ones the server settings list
// withholds, and any with a dot in it — a parameter PostgreSQL itself does
// not define, whose meaning only the extension or application that reads it
// knows. The server's own parameters (search_path, statement_timeout) stay.
// The name remains, in ConfigRedacted, so the page says what it is not
// showing.
func redactRoleConfig(driver dbx.Driver, detail *dbx.RoleDetail, admin bool) {
	if admin {
		return
	}
	kept := []string{}
	for _, entry := range detail.Config {
		name, _, _ := strings.Cut(entry, "=")
		if strings.Contains(name, ".") || sensitiveSetting(driver, name) {
			detail.ConfigRedacted = append(detail.ConfigRedacted, name)
			continue
		}
		kept = append(kept, entry)
	}
	detail.Config = kept
}

// documentRoles lists a Redis or MongoDB server's accounts.
func (s *Server) documentRoles(ctx context.Context, conn *dbConnection, dsn string) ([]dbx.Role, error) {
	if conn.Driver == dbx.DriverMongo {
		client, err := dbx.MongoClient(ctx, dsn)
		if err != nil {
			return nil, connectFailed(dsn, err)
		}
		defer client.Disconnect(context.Background())
		roles, err := dbx.MongoUsers(ctx, client)
		if err != nil {
			return nil, queryFailed(err)
		}
		return roles, nil
	}
	client, err := dbx.RedisClient(ctx, dsn, 0)
	if err != nil {
		return nil, connectFailed(dsn, err)
	}
	defer client.Close()
	roles, err := dbx.RedisUsers(ctx, client)
	if err != nil {
		return nil, queryFailed(err)
	}
	return withoutACLSecrets(roles), nil
}

// handleDBPrivilegeLevels publishes the closed set a grant is made from: the
// levels this engine grants at, the privileges each takes, and which names
// identify the object. No server is dialled; the set belongs to the engine.
func (s *Server) handleDBPrivilegeLevels(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	id, err := parseID(r)
	if err != nil {
		return err
	}
	conn, _, err := s.dbConnRow(r.Context(), id)
	if err != nil {
		return err
	}
	levels := dbx.PrivilegeLevelsFor(conn.Driver)
	httpx.JSON(w, http.StatusOK, map[string]any{
		"levels": levels, "supported": len(levels) > 0,
		"editable": dbx.EditableRoleAttributes(conn.Driver),
	})
	return nil
}

// handleDBGrants lists what roles hold: one role's grants with ?role=, or
// everybody's on one schema or table with ?schema= and ?table=.
func (s *Server) handleDBGrants(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	id, err := parseID(r)
	if err != nil {
		return err
	}
	q := r.URL.Query()
	pool, conn, err := s.dbPool(r.Context(), id)
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	grants, truncated, err := dbx.ListGrants(ctx, pool, conn.Driver, dbx.GrantFilter{
		Role: strings.TrimSpace(q.Get("role")), Host: strings.TrimSpace(q.Get("host")),
		Schema: strings.TrimSpace(q.Get("schema")), Table: strings.TrimSpace(q.Get("table")),
	})
	if errors.Is(err, dbx.ErrUnsupported) {
		httpx.JSON(w, http.StatusOK, map[string]any{"grants": []dbx.Grant{}, "truncated": false, "supported": false,
			"reason": fmt.Sprintf("%s grants are not listed from here", conn.Driver)})
		return nil
	}
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"grants": grants, "truncated": truncated, "supported": true})
	return nil
}

type privilegeRequest struct {
	Host     string `json:"host"`
	Level    string `json:"level"`
	Database string `json:"database"`
	Schema   string `json:"schema"`
	Table    string `json:"table"`
	// Routine names a function at the function level, and Arguments the types
	// it takes as the catalogue lists them: absent, the function is named by
	// its name alone. Columns are the columns of Table at the column level.
	Routine    string   `json:"routine"`
	Arguments  *string  `json:"arguments"`
	Columns    []string `json:"columns"`
	Privileges []string `json:"privileges"`
	// MemberOf is the role to grant, at the role level.
	MemberOf    string `json:"memberOf"`
	GrantOption bool   `json:"grantOption"`
	// Future extends the change to objects created later.
	Future bool `json:"future"`
}

func (s *Server) handleDBPrivilegeGrant(w http.ResponseWriter, r *http.Request) error {
	return s.changePrivileges(w, r, false)
}

func (s *Server) handleDBPrivilegeRevoke(w http.ResponseWriter, r *http.Request) error {
	return s.changePrivileges(w, r, true)
}

// changePrivileges grants or revokes privileges at one level, on the
// database that holds the object.
//
// With ?preview=1 the statements are rendered and returned without being
// run, so the page can show the server's own SQL before the operator commits
// to it — the same capability either way, since a preview of a grant is only
// useful to somebody who may make it. A preview dials nothing, with one
// exception: a change that also covers objects created later depends on who
// creates objects in that schema, and only the server knows.
func (s *Server) changePrivileges(w http.ResponseWriter, r *http.Request, revoke bool) error {
	id, err := parseID(r)
	if err != nil {
		return err
	}
	var req privilegeRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	conn, dsn, err := s.dbConnRow(r.Context(), id)
	if err != nil {
		return err
	}
	if !conn.Driver.IsSQL() {
		return httpx.BadRequest("%s privileges are not granted object by object from here", conn.Driver)
	}
	change := dbx.PrivilegeChange{
		Role: httpx.URLParam(r, "name"), Host: strings.TrimSpace(req.Host), Level: strings.TrimSpace(req.Level),
		Database: strings.TrimSpace(req.Database), Schema: strings.TrimSpace(req.Schema), Table: strings.TrimSpace(req.Table),
		Routine: strings.TrimSpace(req.Routine), Arguments: req.Arguments, Columns: req.Columns,
		Privileges: req.Privileges, MemberOf: strings.TrimSpace(req.MemberOf),
		GrantOption: req.GrantOption, Future: req.Future, Revoke: revoke,
	}
	// The connection's own database is the one meant when none is named.
	if change.Database == "" {
		change.Database = conn.Database
	}
	statements, err := dbx.PrivilegeStatements(conn.Driver, change)
	if err != nil {
		return privilegeError(conn.Driver, err)
	}
	// A database reached by rewriting the connection string is bounded like
	// every other database name that becomes part of one.
	if privilegeElsewhere(conn, change) && !dbNameRe.MatchString(change.Database) {
		return httpx.BadRequest("a database name is letters, digits and underscores")
	}
	// Read strictly: a preview that failed to parse as one must never fall
	// through to the grant or the revoke.
	preview, err := httpx.QueryBool(r, "preview")
	if err != nil {
		return err
	}
	if preview {
		// Nothing changes, whether it answers or fails.
		httpx.SkipAudit(r)
		if !change.Future {
			httpx.JSON(w, http.StatusOK, map[string]any{"statements": statements, "preview": true})
			return nil
		}
	}
	ctx, cancel := timeoutCtx(r, 60*time.Second)
	defer cancel()
	action := "database.role.grant"
	if revoke {
		action = "database.role.revoke"
	}
	detail := map[string]any{"role": change.Role, "level": change.Level, "driver": conn.Driver}
	for key, value := range map[string]string{"host": change.Host, "database": change.Database,
		"schema": change.Schema, "table": change.Table, "routine": change.Routine, "memberOf": change.MemberOf} {
		if value != "" {
			detail[key] = value
		}
	}
	if change.Arguments != nil {
		detail["arguments"] = *change.Arguments
	}
	if len(change.Columns) > 0 {
		detail["columns"] = change.Columns
	}
	if len(change.Privileges) > 0 {
		detail["privileges"] = change.Privileges
	}
	outcome, err := s.runPrivilegeChange(ctx, conn, dsn, change, preview)
	if err != nil {
		var refused dbx.ErrPrivilegeRequest
		if errors.As(err, &refused) || errors.Is(err, dbx.ErrUnsupported) {
			return privilegeError(conn.Driver, err)
		}
		detail["error"] = err.Error()
		httpx.SetAudit(r, action, conn.Name, detail)
		return httpx.Err(http.StatusBadGateway, "query_failed", err.Error())
	}
	out := map[string]any{"statements": outcome.Statements}
	if len(outcome.FutureOwners) > 0 {
		out["futureOwners"], detail["futureOwners"] = outcome.FutureOwners, outcome.FutureOwners
	}
	if len(outcome.Notes) > 0 {
		out["notes"] = outcome.Notes
	}
	if preview {
		out["preview"] = true
		httpx.JSON(w, http.StatusOK, out)
		return nil
	}
	out["ok"] = true
	detail["statements"] = outcome.Statements
	httpx.SetAudit(r, action, conn.Name, detail)
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

func privilegeError(driver dbx.Driver, err error) error {
	if errors.Is(err, dbx.ErrUnsupported) {
		return httpx.BadRequest("%s privileges are not granted object by object from here", driver)
	}
	return httpx.Refused(err)
}

// privilegeElsewhere reports whether a change has to run on a connection to
// another database of the same server than the one this connection opens.
func privilegeElsewhere(conn *dbConnection, change dbx.PrivilegeChange) bool {
	return dbx.PrivilegesNeedDatabase(conn.Driver, change.Level) && change.Database != "" && change.Database != conn.Database
}

// runPrivilegeChange runs a change, or previews it, connected to the database
// that holds the object, where the engine keeps its privileges per database.
// The sibling pool lives for this request, as the one a database grant opens
// does.
func (s *Server) runPrivilegeChange(ctx context.Context, conn *dbConnection, dsn string, change dbx.PrivilegeChange, preview bool) (*dbx.PrivilegeOutcome, error) {
	if privilegeElsewhere(conn, change) {
		db, err := dbx.OpenDatabase(ctx, conn.Driver, dsn, change.Database)
		if err != nil {
			return nil, withoutSecrets(dsn, err)
		}
		defer db.Close()
		return dbx.ChangePrivileges(ctx, db, conn.Driver, change, preview)
	}
	pool, err := s.modules.dbs.Pool(ctx, conn.ID, conn.Driver, dsn)
	if err != nil {
		// What the driver said goes into the answer, the audit entry and the
		// log, and a driver that cannot use a connection string quotes it.
		return nil, withoutSecrets(dsn, err)
	}
	return dbx.ChangePrivileges(ctx, pool, conn.Driver, change, preview)
}

// --- engine views ------------------------------------------------------------

// engineView resolves a connection for a route that belongs to one engine,
// refusing the others by name.
func (s *Server) engineView(r *http.Request, want dbx.Driver, label string) (*sql.DB, *dbConnection, error) {
	id, err := parseID(r)
	if err != nil {
		return nil, nil, err
	}
	conn, _, err := s.dbConnRow(r.Context(), id)
	if err != nil {
		return nil, nil, err
	}
	if conn.Driver != want {
		return nil, nil, httpx.BadRequest("this endpoint is for %s; this connection is %s", label, conn.Driver)
	}
	pool, _, err := s.dbPool(r.Context(), id)
	if err != nil {
		return nil, nil, err
	}
	return pool, conn, nil
}

func (s *Server) handleClickHouseParts(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	pool, _, err := s.engineView(r, dbx.DriverClickHouse, "ClickHouse")
	if err != nil {
		return err
	}
	q := r.URL.Query()
	inactive, err := httpx.QueryBool(r, "inactive")
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	parts, err := dbx.ClickHouseTableParts(ctx, pool, strings.TrimSpace(q.Get("database")),
		strings.TrimSpace(q.Get("table")), inactive)
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, parts)
	return nil
}

func (s *Server) handleClickHouseMerges(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	pool, _, err := s.engineView(r, dbx.DriverClickHouse, "ClickHouse")
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	merges, err := dbx.ClickHouseMerges(ctx, pool)
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"merges": merges})
	return nil
}

func (s *Server) handleClickHouseMutations(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	pool, _, err := s.engineView(r, dbx.DriverClickHouse, "ClickHouse")
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	mutations, err := dbx.ClickHouseMutations(ctx, pool, strings.TrimSpace(r.URL.Query().Get("database")))
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"mutations": mutations})
	return nil
}

func (s *Server) handleClickHouseQueries(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	pool, _, err := s.engineView(r, dbx.DriverClickHouse, "ClickHouse")
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	queries, err := dbx.ClickHouseQueries(ctx, pool)
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"queries": queries})
	return nil
}

// handleSQLiteFile describes the database as a file. The path it reports is
// the one the connection already shows as its database; nothing here reads a
// path from the request.
func (s *Server) handleSQLiteFile(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	pool, _, err := s.engineView(r, dbx.DriverSQLite, "SQLite")
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	file, err := dbx.ReadSQLiteFile(ctx, pool)
	if err != nil {
		return queryFailed(err)
	}
	httpx.JSON(w, http.StatusOK, file)
	return nil
}
