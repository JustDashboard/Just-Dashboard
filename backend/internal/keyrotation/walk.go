package keyrotation

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

type report map[string]int

func reseal(ctx context.Context, tx *sql.Tx, current, next string) (report, error) {
	old, err := auth.SealerForStore(ctx, tx, current)
	if err != nil {
		return nil, err
	}
	fresh, err := auth.NewSealer(next)
	if err != nil {
		return nil, err
	}
	history, err := readDatabaseHistory(ctx, tx)
	if err != nil {
		return nil, err
	}
	if err := old.PreserveDerivation(ctx, tx); err != nil {
		return nil, err
	}

	// This trigger protects even the ciphertext of historical variables.
	// Its suspension is invisible outside this transaction. Rollback restores
	// the trigger along with the variables on any failure.
	if _, err := tx.ExecContext(ctx, "DROP TRIGGER deploy_variable_revision_identity_immutable"); err != nil {
		return nil, err
	}
	write := finder{open: old, seal: fresh}
	written, err := walk(ctx, tx, &write)
	if err != nil {
		return nil, err
	}
	if !old.HasStoredDerivation() && write.count == 1 {
		return nil, errors.New("no existing value authenticates under JD_MASTER_KEY; verify the original key before rotating")
	}
	if err := history.move(ctx, tx); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, store.VariableRevisionTrigger); err != nil {
		return nil, err
	}
	// Audit and ciphertext share a commit. Recovery must never write a
	// second audit row for a change already committed.
	if _, err := tx.ExecContext(ctx, `INSERT INTO audit_log(ts,username,role,actor,method,action,status,success,detail)
		VALUES(unixepoch(),'root','admin','cli','CLI','dashboard.master-key.rotate',200,1,?)`, fmt.Sprintf(`{"values":%d}`, write.count)); err != nil {
		return nil, errors.New("cannot audit master key rotation")
	}
	loaded, err := auth.SealerForStore(ctx, tx, next)
	if err != nil || !loaded.HasStoredDerivation() ||
		!bytes.Equal(old.DeriveHMAC("rotation", nil), loaded.DeriveHMAC("rotation", nil)) {
		return nil, errors.New("cannot verify preservation of the derivation key")
	}
	// Run the old-key test on every visited string, including the interiors
	// of *new* seals. A standalone old-key walk cannot see inside those.
	check := finder{open: loaded, reject: old}
	read, err := walk(ctx, tx, &check)
	if err != nil {
		return nil, err
	}
	if !maps.Equal(written, read) || !maps.Equal(write.rows, check.rows) {
		return nil, errors.New("rotated cells or their plaintexts failed exact verification")
	}
	verified, err := readDatabaseHistory(ctx, tx)
	if err != nil {
		return nil, err
	}
	if history.proof != verified.proof {
		return nil, errors.New("database history failed verification")
	}
	return written, nil
}

type table struct {
	name         string
	withoutRowID bool
}

func tables(ctx context.Context, tx *sql.Tx) ([]table, error) {
	rows, err := tx.QueryContext(ctx, `SELECT name,wr,type FROM pragma_table_list
		WHERE schema='main' AND name NOT GLOB 'sqlite_*' AND type!='view' ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []table
	for rows.Next() {
		var t table
		var kind string
		if err := rows.Scan(&t.name, &t.withoutRowID, &kind); err != nil {
			return nil, err
		}
		if kind != "table" {
			return nil, errors.New("cannot verify a virtual table")
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func quote(name string) string { return `"` + strings.ReplaceAll(name, `"`, `""`) + `"` }

func (t table) identity(ctx context.Context, tx *sql.Tx) ([]string, error) {
	rows, err := tx.QueryContext(ctx, "SELECT name, pk FROM pragma_table_info(?) ORDER BY pk", t.name)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var keys []string
	names := map[string]bool{}
	for rows.Next() {
		var name string
		var pk int
		if err := rows.Scan(&name, &pk); err != nil {
			return nil, err
		}
		names[strings.ToLower(name)] = true
		if pk > 0 {
			keys = append(keys, quote(name))
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if !t.withoutRowID {
		for _, alias := range []string{"_rowid_", "rowid", "oid"} {
			if !names[alias] {
				return []string{alias}, nil
			}
		}
		return nil, errors.New("all SQLite rowid aliases are shadowed")
	}
	if len(keys) == 0 {
		return nil, errors.New("missing primary key")
	}
	return keys, nil
}

func walk(ctx context.Context, tx *sql.Tx, f *finder) (report, error) {
	list, err := tables(ctx, tx)
	if err != nil {
		return nil, err
	}
	counts := report{}
	f.proof = sha256.New()
	f.rows = make(map[[sha256.Size]byte]int)
	for _, t := range list {
		before := f.count
		if err := t.scan(ctx, tx, f); err != nil {
			return nil, err
		}
		if f.count != before {
			counts[t.name] = f.count - before
		}
	}
	return counts, nil
}

type update struct {
	fields []string
	args   []any
}

func (t table) scan(ctx context.Context, tx *sql.Tx, f *finder) error {
	keys, err := t.identity(ctx, tx)
	if err != nil {
		return err
	}
	order := strings.Join(keys, ",")
	rows, err := tx.QueryContext(ctx, "SELECT "+order+", * FROM "+quote(t.name)+" ORDER BY "+order)
	if err != nil {
		return err
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		return err
	}
	values := make([]any, len(columns))
	dest := make([]any, len(columns))
	for i := range values {
		dest[i] = &values[i]
	}

	// SQLite leaves it undefined which rows a cursor sees if its own
	// connection updates the same table mid-scan. Retain only changed
	// ciphertexts and their locators until the cursor closes.
	var updates []update
	for rows.Next() {
		if err := rows.Scan(dest...); err != nil {
			return err
		}
		var u update
		identity := values[:len(keys)]
		rowStart := f.count
		for i := len(keys); i < len(values); i++ {
			var text string
			switch v := values[i].(type) {
			case string:
				text = v
			case []byte:
				text = string(v)
			default:
				continue
			}
			before := f.count
			edits, err := f.visit(text, 0)
			if err != nil {
				return err
			}
			if f.count == before {
				continue
			}
			expected := applyEdits(text, edits)
			// Include surrounding bytes and every token, so a swap, duplicate
			// or rewrite of unrelated JSON cannot pass by count.
			fmt.Fprintf(f.proof, "%q/%T/%d/%x\n", columns[i], values[i], f.count-before, sha256.Sum256([]byte(expected)))
			if len(edits) > 0 {
				u.fields = append(u.fields, quote(columns[i])+"=?")
				if _, blob := values[i].([]byte); blob {
					u.args = append(u.args, []byte(expected))
				} else {
					u.args = append(u.args, expected)
				}
				// A WITHOUT ROWID table can itself have a sealed text key.
				// Address the update by its old key, verify at its new one.
				if t.withoutRowID {
					if k := slices.Index(keys, quote(columns[i])); k >= 0 {
						identity = slices.Clone(identity)
						identity[k] = u.args[len(u.args)-1]
					}
				}
			}
		}
		if f.count != rowStart {
			fmt.Fprintf(f.proof, "%q/%#v", t.name, identity)
			f.rows[[sha256.Size]byte(f.proof.Sum(nil))]++
			f.proof.Reset()
		}
		if len(u.fields) > 0 {
			u.args = append(u.args, values[:len(keys)]...)
			updates = append(updates, u)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	where := strings.Join(keys, "=? AND ") + "=?"
	for _, u := range updates {
		res, err := tx.ExecContext(ctx, "UPDATE "+quote(t.name)+" SET "+strings.Join(u.fields, ",")+" WHERE "+where, u.args...)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n != 1 {
			return errors.New("rotation did not update exactly one row")
		}
	}
	return nil
}
