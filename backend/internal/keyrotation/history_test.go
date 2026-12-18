package keyrotation

import (
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

func TestDatabaseHistoryRotationScopesByConnection(t *testing.T) {
	r, st, s := fixture(t)
	dsn := seal(t, s, "fixture")
	identity := store.DatabaseHistoryIdentity("postgres", dsn)
	// A copied connection can have exactly the same ciphertext. Each gets
	// its own nonce and must take only its own rows to the new identity.
	_, err := st.DB.Exec(`INSERT INTO db_connections(id,name,driver,dsn_enc,created_at)
		VALUES(1,'a','postgres',?,0),(2,'b','postgres',?,0)`, dsn, dsn)
	must(t, err)
	_, err = st.DB.Exec(`INSERT INTO db_metric_samples VALUES(1,?,1,'a'),(2,?,1,'b')`, identity, identity)
	must(t, err)
	must(t, st.Close())
	var report strings.Builder
	r.dry, r.out = true, &report
	must(t, r.run(t.Context()))
	// The two DSNs, the fixture's marker and the derivation seed are sealed.
	if !strings.Contains(report.String(), "Verified 4 sealed values") || strings.Contains(report.String(), "db_metric_samples") {
		t.Fatal("dry run counted unsealed history links as sealed values")
	}
	r.dry = false
	must(t, r.run(t.Context()))
	st, err = store.Open(r.data)
	must(t, err)
	defer st.Close()
	for _, name := range []string{"a", "b"} {
		var sealed, got string
		must(t, st.DB.QueryRow(`SELECT c.dsn_enc,m.identity FROM db_connections c
			JOIN db_metric_samples m ON m.connection_id=c.id WHERE c.name=? AND m.snapshot=c.name`, name).Scan(&sealed, &got))
		if got == identity || got != store.DatabaseHistoryIdentity("postgres", sealed) {
			t.Fatal("a different connection took this target's history")
		}
	}
}

func TestDatabaseHistoryVerificationRollsBack(t *testing.T) {
	r, st, s := fixture(t)
	dsn := seal(t, s, "fixture")
	identity := store.DatabaseHistoryIdentity("postgres", dsn)
	_, err := st.DB.Exec(`INSERT INTO db_connections(id,name,driver,dsn_enc,created_at)
		VALUES(1,'shop','postgres',?,0)`, dsn)
	must(t, err)
	_, err = st.DB.Exec(`INSERT INTO db_metric_samples VALUES(1,?,1,'{}')`, identity)
	must(t, err)
	// Keep both row counts and every sealed cell correct, but leave the
	// interval behind after a successful UPDATE.
	_, err = st.DB.Exec(`INSERT INTO db_statement_intervals VALUES(1,?,1,300,12,0);
		CREATE TRIGGER undo_interval AFTER UPDATE OF identity ON db_statement_intervals
		BEGIN UPDATE db_statement_intervals SET identity=OLD.identity WHERE rowid=NEW.rowid; END`, identity)
	must(t, err)
	must(t, st.Close())
	if err := r.run(t.Context()); err == nil || !strings.Contains(err.Error(), "database history") {
		t.Fatalf("history substitution was not detected: %v", err)
	}
	st, err = store.Open(r.data)
	must(t, err)
	defer st.Close()
	var sealed, metric, interval string
	must(t, st.DB.QueryRow(`SELECT c.dsn_enc,m.identity,i.identity FROM db_connections c
		JOIN db_metric_samples m ON m.connection_id=c.id
		JOIN db_statement_intervals i ON i.connection_id=c.id`).Scan(&sealed, &metric, &interval))
	if sealed != dsn || metric != identity || interval != identity || envKey(t, r) != r.key {
		t.Fatal("history verification did not roll back the entire rotation")
	}
	var audits int
	must(t, st.DB.QueryRow(`SELECT count(*) FROM audit_log WHERE action='dashboard.master-key.rotate'`).Scan(&audits))
	if audits != 0 {
		t.Fatal("failed rotation recorded a successful audit")
	}
}
