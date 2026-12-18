package deploy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// A rule can recover before its firing gets through. Keep that pair in order
// on each channel without holding up a different subject or recipient.
func (d *NotificationDispatcher) alertSubjectKey(source string, ruleID int64, subject string) []byte {
	return d.store.sealer.DeriveHMAC("alert-subject", []byte(fmt.Sprintf("%s/%d/%s", source, ruleID, subject)))
}

// CancelMutedAlerts makes a mute permanent for work already queued, even if
// the subject is unmuted before the next sweep. A send in flight may finish.
func (d *NotificationDispatcher) CancelMutedAlerts(ctx context.Context, tx *sql.Tx, source string, ruleID int64, subject string) error {
	_, err := tx.ExecContext(ctx, `UPDATE deploy_alert_outbox SET cancelled=1 WHERE subject_key=?`,
		d.alertSubjectKey(source, ruleID, subject))
	return err
}

func alertSubject(e NotificationEnvelope) (source string, ruleID int64, subject string) {
	switch {
	case e.Host != nil && !e.Host.Test:
		return "host", e.Host.RuleID, e.Host.Subject
	case e.Database != nil && !e.Database.Test:
		return "database", e.Database.RuleID, e.Database.Subject
	case e.Proxy != nil && !e.Proxy.Test:
		return "proxy", e.Proxy.RuleID, e.Proxy.Subject
	case e.Alert != nil:
		return "traffic", e.Alert.ID, ""
	}
	return "", 0, ""
}

// QueueAlert belongs to the transaction that advances the evaluator's state
// and inserts its history row. A traffic rule has no separate history (id 0).
// Snapshot only enabled recipients, including for a rule naming no channels.
// Neither a later addition nor a replacement can inherit this message.
func (d *NotificationDispatcher) QueueAlert(ctx context.Context, tx *sql.Tx, envelope NotificationEnvelope, channels []int64, revision, historyID int64) error {
	source, ruleID, subject := alertSubject(envelope)
	if source == "" || ruleID == 0 || envelope.RunID != 0 {
		return errors.New("invalid alert transition")
	}
	raw, err := json.Marshal(envelope)
	if err != nil {
		return err
	}
	sealed, err := d.store.sealer.Seal(string(raw))
	if err != nil {
		return err
	}
	now := d.store.now().Unix()
	_, err = tx.ExecContext(ctx, `INSERT INTO deploy_alert_outbox
		(channel_id,channel_revision,source,history_id,rule_id,rule_revision,subject_key,envelope_enc,created_at,due_at)
		SELECT id,revision,?,?,?,?,?,?,?,? FROM deploy_notification_channels
		WHERE enabled=1 AND (?=0 OR id IN (SELECT value FROM json_each(?))) ORDER BY id`,
		source, historyID, ruleID, revision, d.alertSubjectKey(source, ruleID, subject), sealed, now, now, len(channels), string(mustJSON(channels)))
	return err
}

// After a long outage a page saying something is down may be actively
// misleading. The retry count alone cannot bound the age across a restart.
const alertDeliveryLifetime = 30 * time.Minute
const alertSendBudget = 15 * time.Second

type alertDelivery struct {
	id, channelID, historyID, deliveryID int64
	created                              int64
	attempts                             int
	source                               string
	target                               notificationTarget
	envelope                             NotificationEnvelope
}

const alertConcurrency = 4

// Evaluators and the scheduler share the limit. A slow recipient can occupy
// just one slot, even when several passes find its backlog at once.
type alertDispatch struct {
	slots  chan struct{}
	active sync.Map // channel ID -> struct{}
	after  atomic.Int64
}

// DispatchAlerts runs after an evaluator commits and on the scheduler's
// startup and 30-second passes. No provider I/O holds a database transaction
// or another recipient's lease.
func (d *NotificationDispatcher) DispatchAlerts(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	// Leave time for a complete attempt even when all slots are taken.
	deadline, _ := ctx.Deadline()
	claim, stop := context.WithDeadline(ctx, deadline.Add(-alertSendBudget))
	defer stop()
	if claim.Err() != nil {
		return
	}
	// Take one head per channel before filling the batch with second
	// messages. Resume after the last channel started, so even a full set of
	// blocked workers cannot keep later channels out of every pass.
	rows, err := d.store.db.QueryContext(claim, `SELECT q.id, q.channel_id FROM deploy_alert_outbox q
		WHERE due_at<=? AND NOT EXISTS (SELECT 1 FROM deploy_alert_outbox older
			WHERE older.subject_key=q.subject_key AND older.channel_id=q.channel_id AND older.id<q.id
			  AND older.rule_revision=q.rule_revision AND older.channel_revision=q.channel_revision AND older.cancelled=0)
		ORDER BY row_number() OVER (PARTITION BY channel_id ORDER BY due_at,id), channel_id<=?, channel_id
		LIMIT 50`, d.store.now().Unix(), d.alerts.after.Load())
	if err != nil {
		d.warn(0, "alert delivery lookup failed", err)
		return
	}
	var channels []int64
	batch := make(map[int64][]int64)
	for rows.Next() {
		var id, channel int64
		if err := rows.Scan(&id, &channel); err != nil {
			rows.Close()
			d.warn(0, "alert delivery lookup failed", err)
			return
		}
		if batch[channel] == nil {
			channels = append(channels, channel)
		}
		batch[channel] = append(batch[channel], id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		d.warn(0, "alert delivery lookup failed", err)
		return
	}
	var workers sync.WaitGroup
	defer workers.Wait()
	for _, channel := range channels {
		select {
		case <-claim.Done():
			return
		case d.alerts.slots <- struct{}{}:
		}
		if claim.Err() != nil {
			<-d.alerts.slots
			return
		}
		if _, busy := d.alerts.active.LoadOrStore(channel, struct{}{}); busy {
			<-d.alerts.slots
			continue
		}
		d.alerts.after.Store(channel)
		workers.Go(func() {
			defer func() {
				d.alerts.active.Delete(channel)
				<-d.alerts.slots
			}()
			defer safego.Recover(d.log, "alert delivery")
			d.dispatchChannelAlerts(ctx, claim, batch[channel])
		})
	}
}

func (d *NotificationDispatcher) dispatchChannelAlerts(ctx, claim context.Context, ids []int64) {
	for _, id := range ids {
		if claim.Err() != nil {
			return
		}
		item, err := d.claimAlert(claim, id)
		if err != nil && claim.Err() != nil {
			return
		}
		if err != nil {
			d.warn(0, "alert delivery claim failed", err)
			continue
		}
		if item == nil {
			continue
		}
		if err := d.sendAlert(ctx, item); err != nil {
			d.warn(0, "alert delivery result not recorded", err)
		}
	}
}

// Each claim takes a new attempt, even if the previous process disappeared
// mid-send. An IMMEDIATE transaction serializes concurrent sweepers.
func (d *NotificationDispatcher) claimAlert(ctx context.Context, id int64) (*alertDelivery, error) {
	tx, err := d.store.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := d.store.now().UTC()
	item := &alertDelivery{id: id}
	var channelRevision, ruleRevision int64
	var sealed string
	var cancelled bool
	err = tx.QueryRowContext(ctx, `SELECT channel_id,channel_revision,source,history_id,rule_revision,envelope_enc,
		created_at,attempts,delivery_id,cancelled FROM deploy_alert_outbox WHERE id=? AND due_at<=?`, id, now.Unix()).
		Scan(&item.channelID, &channelRevision, &item.source, &item.historyID, &ruleRevision, &sealed,
			&item.created, &item.attempts, &item.deliveryID, &cancelled)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if item.deliveryID != 0 {
		if _, err := tx.ExecContext(ctx, `UPDATE deploy_notification_deliveries SET next_attempt_at=0,
			response_class=CASE WHEN status='pending' THEN 'interrupted' ELSE response_class END,
			completed_at=CASE WHEN status='pending' THEN ? ELSE completed_at END,status='failed' WHERE id=?`,
			now.Unix(), item.deliveryID); err != nil {
			return nil, err
		}
	}
	stop := func(failed bool) (*alertDelivery, error) {
		if err := item.retire(ctx, tx, false, failed); err != nil {
			return nil, err
		}
		return nil, tx.Commit()
	}
	if cancelled || item.attempts >= notificationMaxAttempts || now.Unix() >= item.expires() {
		return stop(!cancelled || item.attempts > 0)
	}
	item.target, err = readNotificationTarget(tx.QueryRowContext(ctx, notificationTargetSQL+` AND revision=?`, item.channelID, channelRevision))
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, ErrHookDisabled) {
		return stop(item.attempts > 0)
	}
	if err != nil {
		return nil, err
	}
	raw, err := d.store.sealer.Open(sealed)
	if err != nil || json.Unmarshal([]byte(raw), &item.envelope) != nil {
		return stop(true)
	}
	current, err := item.current(ctx, tx, ruleRevision)
	if err != nil {
		return nil, err
	}
	if !current {
		return stop(item.attempts > 0)
	}

	// Run zero also holds all explicit tests and historical alerts. Preserve
	// its unique sequence, numbering this message's attempts separately.
	item.attempts++
	res, err := tx.ExecContext(ctx, `INSERT INTO deploy_notification_deliveries
		(channel_id,run_id,event,attempt,alert_delivery_id,alert_attempt,status,created_at)
		SELECT ?,0,?,COALESCE(MAX(attempt),0)+1,?,?,'pending',? FROM deploy_notification_deliveries
		WHERE channel_id=? AND run_id=0 AND event=?`, item.channelID, item.envelope.Event, id, item.attempts,
		now.Unix(), item.channelID, item.envelope.Event)
	if err != nil {
		return nil, err
	}
	if item.deliveryID, err = res.LastInsertId(); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE deploy_alert_outbox SET delivery_id=?,attempts=?,due_at=? WHERE id=?`,
		item.deliveryID, item.attempts, now.Add(notificationReservationTTL).Unix(), id); err != nil {
		return nil, err
	}
	return item, tx.Commit()
}

func (a *alertDelivery) expires() int64 {
	return a.created + int64(alertDeliveryLifetime/time.Second)
}

// Recheck policy in the same snapshot as the credentials. Rules bump their
// revision even for an edit that only changes which channels they select.
func (a *alertDelivery) current(ctx context.Context, tx *sql.Tx, revision int64) (bool, error) {
	source, ruleID, subject := alertSubject(a.envelope)
	if source != a.source || ruleID == 0 {
		return false, nil
	}
	var row *sql.Row
	switch source {
	case "host":
		row = tx.QueryRowContext(ctx, `SELECT 1 FROM host_alert_rules WHERE id=? AND enabled=1 AND revision=?
			AND NOT EXISTS (SELECT 1 FROM host_alert_state WHERE rule_id=? AND subject=? AND muted=1)`, ruleID, revision, ruleID, subject)
	case "proxy":
		row = tx.QueryRowContext(ctx, `SELECT 1 FROM proxy_alert_rules WHERE id=? AND enabled=1 AND revision=?
			AND NOT EXISTS (SELECT 1 FROM proxy_alert_state WHERE rule_id=? AND subject=? AND muted=1)`, ruleID, revision, ruleID, subject)
	case "database":
		conn := a.envelope.Database.ConnectionID
		row = tx.QueryRowContext(ctx, `SELECT 1 FROM db_alert_rules WHERE id=? AND enabled=1 AND revision=?
			AND (?=0 OR EXISTS (SELECT 1 FROM db_connections WHERE id=?))`, ruleID, revision, conn, conn)
	case "traffic":
		row = tx.QueryRowContext(ctx, `SELECT 1 FROM deploy_traffic_alerts WHERE id=? AND enabled=1 AND revision=?`, ruleID, revision)
	default:
		return false, nil
	}
	var found int
	if err := row.Scan(&found); errors.Is(err, sql.ErrNoRows) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	return true, nil
}

func (d *NotificationDispatcher) sendAlert(ctx context.Context, a *alertDelivery) error {
	send, cancel := context.WithTimeout(ctx, alertSendBudget)
	class, sendErr := d.store.sendNotification(send, d.client, a.target, a.envelope)
	cancel()

	// Only the status class leaves the provider boundary. Finish even when
	// the deadline elapsed waiting for the remote side.
	write, done := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer done()
	tx, err := d.store.db.BeginTx(write, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := d.store.now().UTC()
	status, next := "delivered", int64(0)
	if sendErr != nil {
		status = "failed"
		if a.attempts < notificationMaxAttempts {
			if retry := now.Add(notificationRetryDelays[a.attempts-1]).Unix(); retry < a.expires() {
				// An edit or mute can commit while the provider is answering.
				// Only the same live lease may schedule another attempt.
				var active bool
				if err := tx.QueryRowContext(write, `SELECT EXISTS(SELECT 1 FROM deploy_alert_outbox
					WHERE id=? AND delivery_id=? AND cancelled=0)`, a.id, a.deliveryID).Scan(&active); err != nil {
					return err
				}
				if active {
					next = retry
				}
			}
		}
	}
	// Fence a late completion from an older claim. A deleted channel cascades
	// both its attempts and its pending messages.
	res, err := tx.ExecContext(write, `UPDATE deploy_notification_deliveries SET status=?,response_class=?,completed_at=?,next_attempt_at=?
		WHERE id=? AND status='pending'`, status, class, now.Unix(), next, a.deliveryID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return err
	}
	if next > 0 {
		_, err = tx.ExecContext(write, `UPDATE deploy_alert_outbox SET due_at=? WHERE id=? AND delivery_id=?`, next, a.id, a.deliveryID)
	} else {
		err = a.retire(write, tx, sendErr == nil, sendErr != nil)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

// Keep only terminal recipient counts in the evaluator's history. Pending
// counts come from the live queue, so history pruning cannot lose deliveries.
func (a *alertDelivery) retire(ctx context.Context, tx *sql.Tx, delivered, failed bool) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM deploy_alert_outbox WHERE id=?`, a.id); err != nil {
		return err
	}
	var table string
	switch a.source {
	case "host":
		table = "host_alert_events"
	case "database":
		table = "db_alert_events"
	case "proxy":
		table = "proxy_alert_events"
	default:
		return nil
	}
	_, err := tx.ExecContext(ctx, `UPDATE `+table+` SET delivered=delivered+?,failed=failed+? WHERE id=?`,
		boolInt(delivered), boolInt(failed), a.historyID)
	return err
}
