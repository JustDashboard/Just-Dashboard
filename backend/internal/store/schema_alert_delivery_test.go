package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

// Keep the pre-queue columns this migration depends on. Old attempts include
// a run awaiting retry and a run-less failure that must never be replayed.
func TestAlertDeliveryUpgradePreservesExistingAttempts(t *testing.T) {
	dir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dir, DatabaseFile))
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`
		CREATE TABLE deploy_notification_channels(id INTEGER PRIMARY KEY, secret_enc TEXT);
		CREATE TABLE deploy_notification_deliveries(id INTEGER PRIMARY KEY, channel_id INTEGER,
			run_id INTEGER, event TEXT, attempt INTEGER, status TEXT, next_attempt_at INTEGER);
		CREATE TABLE deploy_traffic_alerts(id INTEGER PRIMARY KEY, project_id INTEGER);
		CREATE TABLE proxy_alert_rules(id INTEGER PRIMARY KEY, channels TEXT);
		INSERT INTO deploy_notification_channels VALUES(5,'original');
		INSERT INTO deploy_notification_deliveries VALUES(1,5,0,'host.alert.firing',12,'failed',0),
			(2,5,10,'run.failed',2,'failed',123);
		INSERT INTO deploy_traffic_alerts VALUES(1,1);
		INSERT INTO proxy_alert_rules VALUES(1,'[5]');`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		st, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		var attempts, queued int
		err = st.DB.QueryRow(`SELECT COUNT(*), (SELECT COUNT(*) FROM deploy_alert_outbox)
			FROM deploy_notification_deliveries d JOIN deploy_notification_channels c ON c.id=d.channel_id
			WHERE d.alert_delivery_id=0 AND d.alert_attempt=0 AND c.revision=1 AND c.secret_enc='original'
			AND (SELECT revision FROM deploy_traffic_alerts WHERE id=1)=1
			AND (SELECT transition_revision FROM deploy_traffic_alerts WHERE id=1)=0
			AND (SELECT revision FROM proxy_alert_rules WHERE channels='[5]')=1
			AND ((run_id=0 AND attempt=12 AND next_attempt_at=0) OR (run_id=10 AND attempt=2 AND next_attempt_at=123))`).
			Scan(&attempts, &queued)
		st.Close()
		if err != nil || attempts != 2 || queued != 0 {
			t.Fatalf("after upgrade: %d attempts, %d queued, %v", attempts, queued, err)
		}
	}
}

// Upgrade the tables a rollback can still edit, then open the retained file
// without store.Open. These are the actual 0.9.27 writes, including their
// same-second updated_at values. No new-binary callback runs on that handle.
func TestAlertDeliveryLegacyEditsAfterUpgrade(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, DatabaseFile)
	openLegacy := func() *sql.DB {
		t.Helper()
		db, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	db := openLegacy()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`
		CREATE TABLE deploy_notification_channels(id INTEGER PRIMARY KEY, name TEXT, url TEXT, target TEXT,
			headers_enc TEXT, config_enc TEXT, secret_enc TEXT, events TEXT, enabled INTEGER, updated_at INTEGER);
		CREATE TABLE host_alert_state(rule_id INTEGER, subject TEXT, muted INTEGER DEFAULT 0);
		CREATE TABLE proxy_alert_state(rule_id INTEGER, subject TEXT, level TEXT, muted INTEGER DEFAULT 0, notified_at INTEGER);
		CREATE TABLE proxy_alert_rules(id INTEGER PRIMARY KEY, kind TEXT, params TEXT, channels TEXT,
			enabled INTEGER, updated_at INTEGER);
		CREATE TABLE deploy_traffic_alerts(id INTEGER PRIMARY KEY, project_id INTEGER, kind TEXT, threshold REAL,
			window_minutes INTEGER, channels TEXT, enabled INTEGER, state TEXT, state_since INTEGER,
			observed REAL, checked_at INTEGER, fired_at INTEGER, updated_at INTEGER);
		INSERT INTO deploy_notification_channels(id,name,enabled,updated_at) VALUES(1,'ops',1,10);
		INSERT INTO proxy_alert_rules(id,enabled,updated_at) VALUES(1,1,10);
		INSERT INTO deploy_traffic_alerts(id,project_id,enabled,state,updated_at) VALUES(1,7,1,'firing',10);`)
	db.Close()
	for range 2 {
		st, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		st.Close()
	}
	db = openLegacy()
	defer db.Close()
	exec(`
		INSERT INTO host_alert_rules(id,kind,created_at,updated_at) VALUES(1,'cpu_high',1,10);
		INSERT INTO host_alert_state(rule_id,subject) VALUES(1,'a'),(1,'b');
		INSERT INTO proxy_alert_state(rule_id,subject,level) VALUES(1,'a','7'),(1,'a','21'),(1,'b','7');
		INSERT INTO host_alert_events(id,rule_id,kind,subject,event,created_at)
			VALUES(1,1,'cpu_high','a','firing',1),(2,1,'cpu_high','b','firing',1);
		INSERT INTO proxy_alert_events(id,rule_id,kind,subject,level,event,created_at)
			VALUES(1,1,'cert_expiring','a','7','firing',1),(2,1,'cert_expiring','b','7','firing',1);`)
	queue := func(source string, history int) {
		t.Helper()
		exec(`INSERT INTO deploy_alert_outbox(channel_id,channel_revision,source,history_id,rule_id,rule_revision,
			subject_key,envelope_enc,created_at,due_at)
			SELECT 1,revision,?,?,1,1,randomblob(32),'sealed',10,500 FROM deploy_notification_channels`, source, history)
	}
	check := func(channel, proxy, traffic, left int) {
		t.Helper()
		var c, p, tr, n int
		err := db.QueryRow(`SELECT (SELECT revision FROM deploy_notification_channels),
			(SELECT revision FROM proxy_alert_rules), (SELECT revision FROM deploy_traffic_alerts WHERE id=1),
			(SELECT COUNT(*) FROM deploy_alert_outbox)`).Scan(&c, &p, &tr, &n)
		if err != nil || c != channel || p != proxy || tr != traffic || n != left {
			t.Fatalf("revisions channel=%d proxy=%d traffic=%d queued=%d: %v", c, p, tr, n, err)
		}
	}
	for _, source := range []string{"host", "proxy"} {
		queue(source, 1)
		queue(source, 2)
		queue(source, 3) // already pruned, so a legacy mute must fail closed
	}
	queue("traffic", 0)
	for _, column := range []string{"secret_enc", "config_enc", "headers_enc"} {
		exec("UPDATE deploy_notification_channels SET "+column+"=? WHERE id=?", "resealed", 1)
	}
	exec(`UPDATE deploy_alert_outbox SET envelope_enc=?`, "resealed")
	// A repeated reading must leave the retry intact, including when
	// both checks fall in the same second.
	exec(`UPDATE deploy_traffic_alerts SET state=?, observed=?, checked_at=?, state_since=? WHERE id=?`,
		"firing", 1, 10, 10, 1)
	exec(`UPDATE proxy_alert_state SET notified_at=? WHERE rule_id=? AND subject=? AND level=?`, 10, 1, "a", "7")
	check(1, 1, 1, 7)
	// A recovery or a new firing supersedes work for this rule alone.
	exec(`INSERT INTO deploy_traffic_alerts(id,project_id,enabled,state,updated_at) VALUES(2,7,1,'firing',10);
		INSERT INTO deploy_alert_outbox(channel_id,channel_revision,source,history_id,rule_id,rule_revision,
			subject_key,envelope_enc,created_at,due_at) VALUES(1,1,'traffic',0,2,1,randomblob(32),'sealed',10,500)`)
	exec(`UPDATE deploy_traffic_alerts SET state=?, observed=?, checked_at=?, state_since=? WHERE id=?`,
		"ok", 0, 10, 10, 1)
	check(1, 1, 1, 7)
	queue("traffic", 0)
	exec(`UPDATE deploy_traffic_alerts SET state=?, observed=?, checked_at=?, state_since=?, fired_at=? WHERE id=?`,
		"firing", 1, 10, 10, 10, 1)
	check(1, 1, 1, 7)
	exec(`DELETE FROM deploy_traffic_alerts WHERE id=2`)
	check(1, 1, 1, 6)
	queue("traffic", 0)
	for _, muted := range []int{1, 0} {
		exec(`UPDATE host_alert_state SET muted=? WHERE rule_id=? AND subject=?`, muted, 1, "a")
		exec(`UPDATE proxy_alert_state SET muted=? WHERE rule_id=? AND subject=?`, muted, 1, "a")
	}
	check(1, 1, 1, 3)
	var wrong int
	if err := db.QueryRow(`SELECT COUNT(*) FROM deploy_alert_outbox WHERE history_id IN (1,3)`).Scan(&wrong); err != nil || wrong != 0 {
		t.Fatalf("mute cancelled the wrong subject: %d, %v", wrong, err)
	}
	exec(`UPDATE proxy_alert_rules SET kind=?, params=?, channels=?, enabled=?, updated_at=? WHERE id=?`,
		"cert_expired", "{}", "[1]", 1, 10, 1)
	check(1, 2, 1, 2)
	exec(`UPDATE deploy_traffic_alerts SET kind=?, threshold=?, window_minutes=?, channels=?, enabled=?, state=?, state_since=0, observed=0, updated_at=? WHERE id=? AND project_id=?`,
		"error_rate", 5, 10, "[1]", 1, "ok", 10, 1, 7)
	check(1, 2, 2, 1)
	exec(`UPDATE deploy_notification_channels SET name=?,url=?,target=?,headers_enc=?,config_enc=?,events=?,enabled=?,updated_at=? WHERE id=?`,
		"ops", "https://replacement.invalid", "", "headers", "config", "[]", 1, 10, 1)
	check(2, 2, 2, 0)
	queue("host", 2)
	exec(`UPDATE deploy_notification_channels SET secret_enc=?,updated_at=? WHERE id=?`, "replacement", 10, 1)
	check(3, 2, 2, 0)
	queue("host", 2)
	for _, enabled := range []int{0, 1} {
		exec(`UPDATE deploy_notification_channels SET enabled=?,updated_at=? WHERE id=?`, enabled, 10, 1)
	}
	check(5, 2, 2, 0)
	// A modern edit must not double-increment or act like a legacy edit.
	exec(`UPDATE deploy_notification_channels SET revision=revision+1, updated_at=? WHERE id=?`, 10, 1)
	check(6, 2, 2, 0)
}

// A rollback uses the migrated database but has neither QueueAlert nor its
// subject key. Use a plain SQLite handle for the writes it makes instead.
func TestAlertDeliveryLegacyTransitions(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(dir, DatabaseFile)+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO deploy_notification_channels(id,name,url,created_at,updated_at) VALUES(1,'ops','',1,1)`); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ source, table, insert, firing, recovery string }{
		{"host", "host_alert_events",
			`INSERT INTO host_alert_events(rule_id,kind,subject,event,delivered,failed,test,created_at)
				VALUES(?,'disk_filling',?,?,?,?,0,1)`, "host.alert.firing", "host.alert.recovered"},
		{"database", "db_alert_events",
			`INSERT INTO db_alert_events(rule_id,kind,subject,event,delivered,failed,kept,created_at)
				VALUES(?,'backup_failed',?,?,?,?,'',1)`, "fired", "recovered"},
		{"proxy", "proxy_alert_events",
			`INSERT INTO proxy_alert_events(rule_id,kind,subject,level,event,delivered,failed,created_at)
				VALUES(?,'cert_expiring',?,'7',?,?,?,1)`, "proxy.alert.firing", "proxy.alert.recovered"},
	} {
		t.Run(tc.source, func(t *testing.T) {
			exec := func(query string, args ...any) {
				t.Helper()
				if _, err := db.Exec(query, args...); err != nil {
					t.Fatal(err)
				}
			}
			check := func(want string) {
				t.Helper()
				var got string
				err := db.QueryRow(`SELECT group_concat(history_id,',' ORDER BY history_id)
					FROM deploy_alert_outbox WHERE source=? AND cancelled=0`, tc.source).Scan(&got)
				if err != nil || got != want {
					t.Fatalf("queued events %q, want %q: %v", got, want, err)
				}
			}
			exec(tc.insert, 1, "a", tc.firing, 0, 0)
			exec(tc.insert, 1, "b", tc.firing, 0, 0)
			exec(tc.insert, 2, "a", tc.firing, 0, 0)
			exec(`INSERT INTO deploy_alert_outbox(channel_id,channel_revision,source,history_id,rule_id,rule_revision,
				subject_key,envelope_enc,created_at,due_at)
				SELECT 1,1,?,id,rule_id,1,randomblob(32),'sealed',1,61 FROM `+tc.table, tc.source)
			// A current recovery starts with zero counts. Finishing a
			// delivery changes counts by UPDATE. Neither is a direct send.
			exec(tc.insert, 1, "a", tc.recovery, 0, 0)
			exec("UPDATE " + tc.table + " SET delivered=1 WHERE id=4")
			if tc.source == "host" {
				exec(`INSERT INTO host_alert_events(rule_id,kind,subject,event,delivered,test,created_at)
					VALUES(1,'disk_filling','a','host.alert.firing',1,1,1)`)
			}
			check("1,2,3")
			// Even a history sweep just before the direct send must leave
			// enough evidence to distinguish two subjects of one rule.
			exec("DELETE FROM " + tc.table + " WHERE id<=4")
			exec(tc.insert, 1, "a", tc.recovery, 1, 0)
			check("2,3")
			exec(tc.insert, 1, "b", tc.firing, 0, 1)
			check("3")
			exec("DELETE FROM " + tc.table + " WHERE id<=4")
			var left int
			if err := db.QueryRow("SELECT count(*) FROM " + tc.table + " WHERE id<=4").Scan(&left); err != nil || left != 1 {
				t.Fatalf("history retained %d rows, want only the active event: %v", left, err)
			}
			// A database connection can be forgotten while an all-database
			// rule still has a message about it in the queue.
			if tc.source == "database" {
				exec(`INSERT INTO db_connections(id,name,driver,dsn_enc,created_at) VALUES(1,'app','postgres','',1);
					UPDATE db_alert_events SET connection_id=1 WHERE id=3;
					DELETE FROM db_connections WHERE id=1;`)
				if err := db.QueryRow("SELECT count(*) FROM db_alert_events WHERE id=3").Scan(&left); err != nil || left != 0 {
					t.Fatalf("events after connection deletion: %d, %v", left, err)
				}
			}
		})
	}
}
