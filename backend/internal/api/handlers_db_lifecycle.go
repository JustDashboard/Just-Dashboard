package api

import (
	"context"
	"fmt"
	"mime"
	"net"
	"net/http"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/go-chi/chi/v5"
)

// The two ends of a database's life that the rest of the database surface does
// not cover: getting a dump off the server, and removing the database itself.

// dbDumpDir is where this connection's dumps land. One directory per
// connection, named after it, which is why connNameRe excludes a separator.
func (s *Server) dbDumpDir(connName string) string {
	return filepath.Join(s.Cfg.BackupLocalDir, "databases", connName)
}

// handleDBBackupDownload streams a dump back to the browser.
//
// A dump that only exists on the server is half a backup: the machine it is
// protecting against losing is the machine it is stored on. The file stays
// where it was written — that is what the scheduled jobs and the restore route
// read — and this hands a copy to whoever asked for it.
//
// Invariant 6 with a different root. The client supplies a name, not a path,
// and the containment is against this connection's dump directory rather than
// JD_FILE_ROOTS: the roots are about what an operator may browse, and a
// narrowed set of them must not stop the dashboard handing back a file it
// wrote itself. files.Service is reused rather than reimplemented so the
// symlink rule is the same one every other path check applies.
func (s *Server) handleDBBackupDownload(w http.ResponseWriter, r *http.Request) error {
	id, err := parseID(r)
	if err != nil {
		return err
	}
	conn, _, err := s.dbConnRow(r.Context(), id)
	if err != nil {
		return err
	}
	name := r.URL.Query().Get("file")
	// A dump's name and nothing else: not a path, and not the description
	// kept beside a dump.
	if err := validDumpName(name); err != nil {
		return httpx.Refused(err)
	}
	dir := s.dbDumpDir(conn.Name)
	f, st, err := files.New([]string{dir}).Open(filepath.Join(dir, name))
	if err != nil {
		return mapFileError(err)
	}
	defer f.Close()
	if st.IsDir() {
		return httpx.BadRequest("%s is a directory", name)
	}
	base := filepath.Base(st.Name())
	// A whole database leaving the server is worth a line, and a GET never
	// reaches the mutation middleware's record, so it is written here.
	s.recordRead(r, "database.backup.download", conn.Name, map[string]any{"file": base, "size": st.Size()}, nil)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition",
		mime.FormatMediaType("attachment", map[string]string{"filename": base}))
	http.ServeContent(w, r, base, st.ModTime(), f)
	return nil
}

type dbDropDatabaseRequest struct {
	Database string `json:"database"`
	// RemoveContainer takes the whole server away rather than one database
	// on it: the container and the named volumes it was writing to. It is
	// the only form of delete that works on a server the dashboard can see
	// but can no longer sign in to, and for a server started from this page
	// it is what "delete" meant all along.
	RemoveContainer bool `json:"removeContainer"`
}

// handleDBDropDatabase removes the database itself, as opposed to the
// dashboard's connection to it.
//
// Typed confirmation, and this is the clearest case for one in the whole
// product: it is done rarely, it takes everything with it, and there is no way
// back that does not involve a dump taken beforehand. The phrase is the
// database's own name, so the operator has to read which one they are pointing
// at — the mistake this guards is not "did I mean to do this" but "did I have
// the right connection selected".
func (s *Server) handleDBDropDatabase(w http.ResponseWriter, r *http.Request) error {
	id, err := parseID(r)
	if err != nil {
		return err
	}
	var req dbDropDatabaseRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	conn, dsn, err := s.dbConnRow(r.Context(), id)
	if err != nil {
		return err
	}
	target := dropTargetName(conn, req.Database)
	if target == "" {
		return httpx.BadRequest("this connection names no database to drop")
	}
	// Asked through this connection, done to another: a database a protected
	// connection is on, or the container every database of the server is in.
	if req.RemoveContainer {
		err = s.refuseServerOfProtected(r.Context(), conn)
	} else {
		err = s.refuseDatabaseOfProtected(r.Context(), conn, dropArgument(conn, req.Database))
	}
	if err != nil {
		return err
	}
	if err := httpx.RequireTypedConfirmation(w, r, target); err != nil {
		return err
	}
	if sameDatabase(conn, target) || req.RemoveContainer {
		var linked bool
		if err := s.Store.DB.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM deploy_database_bindings WHERE connection_id=?)`, id).Scan(&linked); err != nil {
			return httpx.Internal(err)
		}
		if linked {
			return httpx.Err(http.StatusConflict, "database_linked", "remove the deployment's managed database network before dropping this linked database")
		}
	}
	if sameDatabase(conn, target) && !req.RemoveContainer {
		// The connection goes with its database, and the server would keep its
		// certificate with nothing left to renew it.
		if err := s.refuseWhileTLS(r.Context(), id); err != nil {
			return err
		}
	}
	// Let go of our own connections first. Postgres refuses to drop a database
	// while anything is attached to it, and the pool this dashboard has been
	// browsing with is one of the things attached.
	s.modules.dbs.Close(id)

	ctx, cancel := timeoutCtx(r, 5*time.Minute)
	defer cancel()
	if req.RemoveContainer {
		return s.removeDatabaseContainer(ctx, w, r, id, conn, dsn, target)
	}
	res, err := dbx.DropDatabase(ctx, conn.Driver, dsn, dropArgument(conn, req.Database))
	if err != nil {
		// The drop dials for itself, and a driver that could not use the
		// connection string says so by quoting it.
		refusal := connectError(dsn, err)
		httpx.SetAudit(r, "database.drop", conn.Name,
			map[string]any{"database": target, "error": refusal})
		return httpx.Err(http.StatusBadGateway, "drop_failed", refusal)
	}

	// A connection whose database no longer exists cannot answer a single
	// request, so leaving the row behind would leave a picker entry that errors
	// on every tab. It goes with the database it pointed at — but only then:
	// dropping some *other* database on the same server leaves the connection
	// perfectly usable.
	var forgotten forgottenConnection
	if res.Gone && sameDatabase(conn, target) {
		// A deployment may have linked the connection during the engine call.
		// Retain that identity rather than reporting a successful drop as failed.
		forgotten, err = s.forgetConnection(r.Context(), id, httpx.MustPrincipal(r).Username())
		if err != nil {
			return err
		}
	}
	httpx.SetAudit(r, "database.drop", conn.Name, forgotten.audited(map[string]any{
		"database": target, "detail": res.Detail, "connectionRemoved": forgotten.removed,
	}))
	httpx.JSON(w, http.StatusOK, map[string]any{
		"detail":            res.Detail,
		"database":          target,
		"connectionRemoved": forgotten.removed,
	})
	return nil
}

// removeDatabaseContainer is the delete that does not need a password.
//
// The DROP path signs in and asks the engine, which is the right thing for a
// database on a server that holds others — and no use at all on the case
// that actually arrives here: a container this dashboard started, whose data
// volume was initialised under an older password than the one its environment
// now states, so every connection fails with "password authentication
// failed" and the drop fails the same way. The container is the database.
// Removing it, with the volumes it was writing to, is what the operator
// meant, and Docker does not need the engine's cooperation to do it.
//
// A volume another container still uses is refused by Docker and reported as
// a warning rather than forced: the connection's server is what was asked
// for, not whatever else shares its storage. A compose-owned container is
// refused outright, since the stack would recreate it on the next deploy.
func (s *Server) removeDatabaseContainer(
	ctx context.Context, w http.ResponseWriter, r *http.Request,
	id int64, conn *dbConnection, dsn, target string,
) error {
	if s.modules.docker == nil {
		return httpx.Err(http.StatusServiceUnavailable, "docker_unavailable", "this host has no Docker socket")
	}
	info, err := dbx.ParseDSN(conn.Driver, dsn)
	if err != nil {
		return httpx.BadRequest("the saved connection could not be read")
	}
	server := s.serverBehind(ctx, conn, info)
	if server == nil {
		return httpx.BadRequest("no container on this server runs %s; drop the database instead", conn.Name)
	}
	if project := server.container.Labels["com.docker.compose.project"]; project != "" {
		return httpx.Err(http.StatusConflict, "compose_managed",
			fmt.Sprintf("%s belongs to the compose project %s; take the stack down from the Docker page instead", server.container.Name, project))
	}
	detail, err := s.modules.docker.Inspect(ctx, server.container.ID)
	if err != nil {
		return s.dockerErr(err)
	}
	volumes := []string{}
	for _, m := range detail.Mounts {
		if m.Type == "volume" && m.Name != "" {
			volumes = append(volumes, m.Name)
		}
	}
	if err := s.modules.docker.RemoveContainer(ctx, server.container.ID, true, true); err != nil {
		httpx.SetAudit(r, "database.drop", conn.Name,
			map[string]any{"database": target, "container": server.container.Name, "error": err.Error()})
		return s.dockerErr(err)
	}
	warnings := []string{}
	removedVolumes := []string{}
	for _, name := range volumes {
		if err := s.modules.docker.RemoveVolume(ctx, name, false); err != nil {
			warnings = append(warnings, fmt.Sprintf("volume %s was kept: %v", name, err))
			continue
		}
		removedVolumes = append(removedVolumes, name)
	}
	// A list the gateway kept the port to would go on refusing whatever
	// publishes that port next.
	if keeper := s.portKeeper(); keeper != nil {
		if _, err := keeper.RemovePortAllowlist(ctx, dbPortOwner(server.container.Name)); err != nil {
			warnings = append(warnings, fmt.Sprintf("the gateway's list for the port %s published could not be taken away (%v); the next database to keep that port to a list replaces it", server.container.Name, err))
		}
	}
	forgotten, err := s.forgetConnection(r.Context(), id, httpx.MustPrincipal(r).Username())
	if err != nil {
		return err
	}
	summary := "container " + server.container.Name + " removed"
	if len(removedVolumes) > 0 {
		summary += " with its data"
	}
	httpx.SetAudit(r, "database.drop", conn.Name, forgotten.audited(map[string]any{
		"database": target, "container": server.container.Name, "volumes": removedVolumes,
		"warnings": warnings, "connectionRemoved": forgotten.removed,
	}))
	httpx.JSON(w, http.StatusOK, map[string]any{
		"detail":            summary,
		"database":          target,
		"container":         server.container.Name,
		"volumes":           removedVolumes,
		"warnings":          warnings,
		"connectionRemoved": forgotten.removed,
	})
	return nil
}

// dropTargetName is what the operator has to type, and what the toast reports.
//
// It is the database's name on six engines. SQLite's database is a file, so it
// is the file's name rather than the path — a phrase nobody can type without
// copying it is a phrase that gets copied without being read. Redis numbers its
// keyspaces, and "0" is not a confirmation, so it takes the form Redis itself
// uses in INFO keyspace.
func dropTargetName(conn *dbConnection, requested string) string {
	name := requested
	if name == "" {
		name = conn.Database
	}
	switch conn.Driver {
	case dbx.DriverSQLite:
		return filepath.Base(conn.Database)
	case dbx.DriverRedis:
		if name == "" {
			name = "0"
		}
		return "db" + strings.TrimPrefix(name, "db")
	}
	return name
}

// dropArgument is what dbx is asked to remove, which for SQLite is decided by
// the connection string rather than by anything the client sent.
func dropArgument(conn *dbConnection, requested string) string {
	if conn.Driver == dbx.DriverSQLite {
		return ""
	}
	if requested == "" {
		return conn.Database
	}
	return requested
}

// sameDatabase reports whether the dropped database was this connection's own.
func sameDatabase(conn *dbConnection, target string) bool {
	switch conn.Driver {
	case dbx.DriverSQLite:
		return true
	case dbx.DriverRedis:
		// Never: flushing a keyspace leaves the connection working.
		return false
	}
	return strings.EqualFold(target, conn.Database)
}

// handleDBConnURL hands back the connection string this dashboard holds.
//
// Every other database route exists so nobody has to see a DSN. This one
// exists because of what happens next: the string is pasted into another
// deployment's DATABASE_URL, and a server the operator can browse but cannot
// connect an application to is half a feature. The secret is already theirs —
// it is readable from the container by anyone who can reach this route — so
// the protection that matters is that the read is deliberate and recorded,
// not that it is impossible.
func (s *Server) handleDBConnURL(w http.ResponseWriter, r *http.Request) error {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil {
		return httpx.BadRequest("invalid id")
	}
	conn, dsn, err := s.dbConnRow(r.Context(), id)
	if err != nil {
		return err
	}
	target := r.URL.Query().Get("target")
	pooled, err := httpx.QueryBool(r, "pooled")
	if err != nil {
		return err
	}
	if target != "" && target != "host" && target != "container" && target != "public" {
		return httpx.BadRequest("target must be host, container or public")
	}
	ctx, cancel := timeoutCtx(r, 15*time.Second)
	defer cancel()
	if pooled {
		// The same three places, through the pooler instead of straight to the
		// database: only the address differs.
		dsn, err = s.poolerConnectionURL(ctx, conn, dsn, target)
	} else {
		dsn, err = s.directConnectionURL(ctx, conn, dsn, target)
	}
	if err != nil {
		return err
	}
	// A consumer that parses JDBC, ADO.NET or Rails' mysql2:// form gets the
	// same connection in that shape, and Rails' further databases on the same
	// server get their own names; the typed reference records both so the
	// release resolves the same shape.
	format, database := r.URL.Query().Get("format"), r.URL.Query().Get("database")
	if !databaseURLFormatRE.MatchString(format) || (database != "" && !dbNameRe.MatchString(database)) {
		return httpx.BadRequest("format must be url, jdbc, jdbc-mariadb, adonet or mysql2, and database a plain name")
	}
	if format != "" && format != "url" || database != "" {
		dsn, err = deploy.ConnectionStringForFormat(dsn, format, database)
		if err != nil {
			return httpx.Refused(err)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	// Written directly. This is a GET, which the mutation middleware passes
	// through with nothing to annotate: the SetAudit that used to stand here
	// recorded nothing, and "deliberate and recorded" was half true.
	s.recordRead(r, "database.connection.reveal", conn.Name,
		map[string]any{"driver": string(conn.Driver), "target": target, "format": format, "pooled": pooled}, nil)
	reference := ""
	if target == "container" {
		// A pooled string is a different reference: it resolves to the pooler's
		// name on the environment's network, not the database's.
		ref := strconv.FormatInt(conn.ID, 10)
		if pooled {
			ref += ".pooled"
		}
		reference = fmt.Sprintf("${{database.%s}}", ref)
		if format != "" && format != "url" || database != "" {
			suffix := format
			if suffix == "" {
				suffix = "url"
			}
			if database != "" {
				suffix += "." + database
			}
			reference = fmt.Sprintf("${{database.%s.%s}}", ref, suffix)
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"id": conn.ID, "name": conn.Name, "driver": conn.Driver, "url": dsn, "reference": reference,
	})
	return nil
}

// directConnectionURL is the saved string for the place a program will run.
func (s *Server) directConnectionURL(ctx context.Context, conn *dbConnection, dsn, target string) (string, error) {
	switch target {
	case "", "host":
		// Pasted into another program, which has no copy of the authority's file.
		return s.applicationDSN(ctx, conn, dsn), nil
	case "container":
		return s.databaseApplicationURL(ctx, conn, dsn)
	case "public":
		// The same string with this machine's public address where loopback
		// was: what gets pasted on a laptop. A connection that already names
		// another machine is handed back as it is — that address is the one
		// everybody else uses too.
		return s.publicDatabaseURL(ctx, conn, s.outsideDSN(ctx, conn, dsn))
	}
	return dsn, nil
}

// outsideDSN is the string for a program on another machine, before the address
// is put in. What it sends crosses a network nobody here controls, so where the
// server speaks TLS the string asks for it, even while the server still accepts
// plain text from programs that do not.
//
// MySQL is left as applicationDSN words it: a URL has no portable word for its
// TLS, and a driver-format option would leave no string to hand out at all.
func (s *Server) outsideDSN(ctx context.Context, conn *dbConnection, dsn string) string {
	if conn.Driver != dbx.DriverMySQL && dbx.ServerTLSRequired(conn.Driver, dsn) {
		return dbx.ForApplication(conn.Driver, dsn, true)
	}
	return s.applicationDSN(ctx, conn, dsn)
}

// databaseURLFormatRE is the closed set of connection shapes the URL route
// renders; empty means the engine's own URL.
var databaseURLFormatRE = regexp.MustCompile(`^(?:|url|jdbc|jdbc-mariadb|adonet|mysql2)$`)

func (s *Server) publicDatabaseURL(ctx context.Context, conn *dbConnection, dsn string) (string, error) {
	info, err := dbx.ParseDSN(conn.Driver, dsn)
	if err != nil {
		return "", httpx.BadRequest("the saved connection could not be read")
	}
	if !databaseLoopback(info.Host) && !isContainerAddress(info.Host) {
		return dsn, nil
	}
	address := preferredPublicAddress(proxysvc.PublicAddresses())
	// A port published on one of this machine's own addresses is reached
	// there, and the public address would lead nowhere.
	if server := s.serverBehind(ctx, conn, info); server != nil && exposureOf(server) == exposurePrivate {
		address = strings.Trim(server.binding.IP, "[]")
	}
	out, err := publicConnectionURL(conn.Driver, dsn, info, address)
	if err != nil {
		return "", httpx.Refused(err)
	}
	return out, nil
}

// preferredPublicAddress picks the IPv4 address where the host has one: it is
// the one the operator's own network can be relied on to route to.
func preferredPublicAddress(addrs []string) string {
	for _, a := range addrs {
		if ip := net.ParseIP(a); ip != nil && ip.To4() != nil {
			return a
		}
	}
	if len(addrs) > 0 {
		return addrs[0]
	}
	return ""
}
