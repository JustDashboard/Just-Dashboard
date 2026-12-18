package deploy

import (
	"bytes"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

// A queued message holds sealed data and a separately derived subject key.
// Losing either would break a retry or let it get past a later mute.
func TestOfflineMasterKeyRotationKeepsQueuedAlertIdentity(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	dispatcher := func() *NotificationDispatcher {
		return NewNotificationDispatcher(NewAutomationStore(f.Store, f.Sealer), nil, nil, nil)
	}
	d := dispatcher()
	recipient := alertChannel(t, d.store, "fixture", "https://example.invalid/alert")
	tx, err := f.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec("INSERT INTO host_alert_rules (id,kind,created_at,updated_at) VALUES(1,'cpu_high',1,1)"); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	envelope := NotificationEnvelope{Event: NotificationEventHostFiring, SentAt: now,
		Host: &HostAlertEnvelope{RuleID: 1, Kind: "cpu_high", Subject: "cpu", Detail: "private reading", Since: now}}
	if err := d.QueueAlert(ctx, tx, envelope, []int64{recipient}, 1, 0); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	d = dispatcher()
	var id int64
	var key []byte
	if err := f.Store.DB.QueryRowContext(ctx, "SELECT id, subject_key FROM deploy_alert_outbox").Scan(&id, &key); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(key, d.alertSubjectKey("host", 1, "cpu")) {
		t.Fatal("queued alert no longer matches its subject")
	}
	// Exercise the real reader and channel policy without sending a request.
	item, err := d.claimAlert(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if item == nil || item.channelID != recipient || item.envelope.Host == nil || item.envelope.Host.Detail != envelope.Host.Detail {
		t.Fatal("could not resume the encrypted alert for the original channel")
	}
}
