package keyrotation

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

type databaseTarget struct {
	driver, identity string
}

type databaseHistory struct {
	targets map[int64]databaseTarget
	tables  []string
	proof   [sha256.Size]byte
}

func databaseTargets(ctx context.Context, tx *sql.Tx) (map[int64]databaseTarget, error) {
	rows, err := tx.QueryContext(ctx, "SELECT id, driver, dsn_enc FROM db_connections")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	targets := make(map[int64]databaseTarget)
	for rows.Next() {
		var id int64
		var driver, sealed string
		if err := rows.Scan(&id, &driver, &sealed); err != nil {
			return nil, errors.New("cannot read database target for history verification")
		}
		targets[id] = databaseTarget{driver, store.DatabaseHistoryIdentity(driver, sealed)}
	}
	return targets, rows.Err()
}

// Only the current target follows a resealed DSN. Updating shapes in place
// keeps their ids and the statement samples that reference them.
func (before *databaseHistory) move(ctx context.Context, tx *sql.Tx) error {
	after, err := databaseTargets(ctx, tx)
	if err != nil {
		return err
	}
	for id, old := range before.targets {
		next, ok := after[id]
		if !ok || next.driver != old.driver {
			return errors.New("database connection changed during rotation")
		}
		if next.identity == old.identity {
			continue
		}
		for _, name := range before.tables {
			if _, err := tx.ExecContext(ctx, "UPDATE "+quote(name)+" SET identity=? WHERE connection_id=? AND identity=?",
				next.identity, id, old.identity); err != nil {
				return err
			}
		}
	}
	return nil
}

// These identities are hashes, so the sealed-cell proof cannot see a lost
// link. Compare the same rows before and after, representing a link to the
// current target by a marker and every other identity by its exact value.
// Stream in rowid order to avoid keeping a digest per retained sample.
func readDatabaseHistory(ctx context.Context, tx *sql.Tx) (*databaseHistory, error) {
	targets, err := databaseTargets(ctx, tx)
	if err != nil {
		return nil, err
	}
	list, err := tables(ctx, tx)
	if err != nil {
		return nil, err
	}
	history := &databaseHistory{targets: targets}
	h := sha256.New()
	for _, t := range list {
		name := t.name
		switch name {
		case "db_metric_samples", "db_statement_intervals", "db_statement_shapes":
			history.tables = append(history.tables, name)
		default:
			continue
		}
		fmt.Fprintln(h, name)
		rows, err := tx.QueryContext(ctx, "SELECT rowid, connection_id, identity FROM "+quote(name)+" ORDER BY rowid")
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var row, id int64
			// A BLOB with the same bytes does not match the reader's TEXT key.
			var identity any
			if err := rows.Scan(&row, &id, &identity); err != nil {
				rows.Close()
				return nil, errors.New("cannot read database history link")
			}
			if target, ok := targets[id]; ok && identity == target.identity {
				fmt.Fprintf(h, "%d/%d/current\n", row, id)
			} else {
				fmt.Fprintf(h, "%d/%d/%#v\n", row, id, identity)
			}
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	h.Sum(history.proof[:0])
	return history, nil
}
