package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
)

// backupDatabaseDumper is the Databases owner's side of a backup job's native
// dumps. It opens a saved connection the same way every Databases route does
// (sealed DSN, contained again against the current roots) and delegates the
// dump and restore to dbx, which already knows each engine's native tool and
// its built-in fallback. Backups never sees a credential.
type backupDatabaseDumper struct {
	server *Server
}

// Hash the parsed target, excluding the DSN, passwords and display label.
// Oracle normally dumps the session's own schema within the named service.
func backupDatabaseSource(conn *dbConnection) string {
	target := []string{string(conn.Driver), conn.Host, conn.Port, conn.Database}
	if conn.Driver == dbx.DriverOracle {
		target = append(target, conn.User)
	}
	endpoint, _ := json.Marshal(target)
	return fmt.Sprintf("sha256:%x", sha256.Sum256(endpoint))
}

func (d *backupDatabaseDumper) DescribeDatabase(ctx context.Context, id int64) (backups.DatabaseDescription, error) {
	conn, dsn, err := d.server.dbConnRow(ctx, id)
	if err != nil {
		return backups.DatabaseDescription{}, errors.New("database connection was not found")
	}
	return backups.DatabaseDescription{ID: conn.ID, Name: conn.Name, Driver: string(conn.Driver), Database: connectionDatabase(conn, dsn), SourceDigest: backupDatabaseSource(conn)}, nil
}

// connectionDatabase is the database a dump of the connection takes: the one
// its connection string names, as dbx.Dump reads it, or the one saved beside
// it when the string cannot be read here.
func connectionDatabase(conn *dbConnection, dsn string) string {
	if info, err := dbx.ParseDSN(conn.Driver, dsn); err == nil && info.Database != "" {
		return info.Database
	}
	return conn.Database
}

func (d *backupDatabaseDumper) DumpDatabase(ctx context.Context, id int64, directory string) (backups.DatabaseDumpResult, error) {
	conn, dsn, err := d.server.dbConnRow(ctx, id)
	if err != nil {
		return backups.DatabaseDumpResult{}, errors.New("database connection was not found")
	}
	result, err := dbx.Dump(ctx, conn.Driver, dsn, "", directory)
	if err != nil {
		// A backup run records why a dump failed, and shows it.
		return backups.DatabaseDumpResult{}, withoutSecrets(dsn, err)
	}
	method := result.Tool
	if method == "" || method == dbx.BuiltInDumpTool {
		method = "built-in dump"
	}
	return backups.DatabaseDumpResult{
		Description: backups.DatabaseDescription{ID: conn.ID, Name: conn.Name, Driver: string(conn.Driver), Database: result.Database, SourceDigest: backupDatabaseSource(conn)},
		Path:        result.Path, Method: method,
	}, nil
}

func (d *backupDatabaseDumper) RestoreDatabase(ctx context.Context, id int64, database, dumpPath string) (string, error) {
	conn, dsn, err := d.server.dbConnRow(ctx, id)
	if err != nil {
		return "", errors.New("database connection was not found")
	}
	// The route that reaches this refuses a protected connection with its own
	// answer. This is the same refusal where nothing can come past it: a
	// restore replaces what is in the database, by whichever road it arrives.
	if conn.ReadOnly {
		return "", fmt.Errorf("%s is protected: a dump cannot be restored into it until protection is turned off in its settings", conn.Name)
	}
	// And where the dump lands in a database a protected connection to the
	// same server is on: the dump is in hand here, so a Redis archive is asked
	// which numbered databases it will write into.
	for _, into := range restoreDestinations(conn, strings.TrimSpace(database), dumpPath) {
		if err := d.server.refuseDatabaseOfProtected(ctx, conn, into); err != nil {
			return "", err
		}
	}
	// The dashboard's own sessions go first, as they do for a restore started
	// from the Databases page: a pooled one would carry plans for tables that
	// are about to be replaced, and on SQLite would hold a lock on the file.
	if conn.Driver.IsSQL() {
		d.server.modules.dbs.Close(id)
		defer d.server.modules.dbs.Close(id)
	}
	output, err := dbx.Restore(ctx, conn.Driver, dsn, database, dumpPath)
	return output, withoutSecrets(dsn, err)
}
