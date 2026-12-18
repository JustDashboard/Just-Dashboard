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
			AND (SELECT revision FROM proxy_alert_rules WHERE channels='[5]')=1
			AND ((run_id=0 AND attempt=12 AND next_attempt_at=0) OR (run_id=10 AND attempt=2 AND next_attempt_at=123))`).
			Scan(&attempts, &queued)
		st.Close()
		if err != nil || attempts != 2 || queued != 0 {
			t.Fatalf("after upgrade: %d attempts, %d queued, %v", attempts, queued, err)
		}
	}
}
