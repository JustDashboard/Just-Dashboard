package store

// These triggers stay in the database when the operator rolls back the
// binary. Install them after the revision columns and proxy tables exist.
const alertDeliveryTriggers = `
CREATE INDEX IF NOT EXISTS idx_alert_outbox_rule ON deploy_alert_outbox(source, rule_id);
CREATE INDEX IF NOT EXISTS idx_alert_outbox_channel ON deploy_alert_outbox(channel_id);

-- 0.9.27 writes updated_at even for a same-second edit, including its
-- separate webhook secret update. Evaluator writes and offline re-sealing
-- do not name updated_at. Current writers already advance the revision.
CREATE TRIGGER IF NOT EXISTS alert_legacy_channel_edit
AFTER UPDATE OF updated_at ON deploy_notification_channels WHEN NEW.revision=OLD.revision
BEGIN
  UPDATE deploy_notification_channels SET revision=revision+1 WHERE id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_legacy_proxy_edit
AFTER UPDATE OF updated_at ON proxy_alert_rules WHEN NEW.revision=OLD.revision
BEGIN
  UPDATE proxy_alert_rules SET revision=revision+1 WHERE id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_legacy_traffic_edit
AFTER UPDATE OF updated_at ON deploy_traffic_alerts WHEN NEW.revision=OLD.revision
BEGIN
  UPDATE deploy_traffic_alerts SET revision=revision+1 WHERE id=NEW.id;
END;

-- A direct send during rollback supersedes older queued messages for
-- that subject. Only a direct sender inserts a nonzero recipient count.
-- Queue workers update counts later, and a host rule test is not a transition.
CREATE TRIGGER IF NOT EXISTS alert_legacy_host_transition
AFTER INSERT ON host_alert_events WHEN NEW.test=0 AND NEW.delivered+NEW.failed>0
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='host' AND rule_id=NEW.rule_id
    AND EXISTS (SELECT 1 FROM host_alert_events WHERE id=history_id AND subject=NEW.subject);
END;
CREATE TRIGGER IF NOT EXISTS alert_legacy_database_transition
AFTER INSERT ON db_alert_events WHEN NEW.delivered+NEW.failed>0
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='database' AND rule_id=NEW.rule_id
    AND EXISTS (SELECT 1 FROM db_alert_events WHERE id=history_id AND subject=NEW.subject);
END;
CREATE TRIGGER IF NOT EXISTS alert_legacy_proxy_transition
AFTER INSERT ON proxy_alert_events WHEN NEW.delivered+NEW.failed>0
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='proxy' AND rule_id=NEW.rule_id
    AND EXISTS (SELECT 1 FROM proxy_alert_events WHERE id=history_id AND subject=NEW.subject);
END;

-- Traffic has one subject per rule and no history. A current evaluator
-- advances transition_revision with the state. An edit advances revision.
CREATE TRIGGER IF NOT EXISTS alert_legacy_traffic_transition
AFTER UPDATE OF state ON deploy_traffic_alerts
WHEN NEW.state<>OLD.state AND NEW.transition_revision=OLD.transition_revision AND NEW.revision=OLD.revision
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='traffic' AND rule_id=NEW.id;
END;

-- SQLite cannot derive the subject key. Defer pruning just the events
-- still needed for a rollback until the first sweep after retirement.
-- A connection deletion must still cascade through its database events.
CREATE TRIGGER IF NOT EXISTS alert_host_keep_subject
BEFORE DELETE ON host_alert_events
WHEN EXISTS (SELECT 1 FROM deploy_alert_outbox WHERE source='host' AND history_id=OLD.id AND cancelled=0)
BEGIN
  SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS alert_database_keep_subject
BEFORE DELETE ON db_alert_events
WHEN (OLD.connection_id IS NULL OR EXISTS (SELECT 1 FROM db_connections WHERE id=OLD.connection_id))
  AND EXISTS (SELECT 1 FROM deploy_alert_outbox WHERE source='database' AND history_id=OLD.id AND cancelled=0)
BEGIN
  SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS alert_proxy_keep_subject
BEFORE DELETE ON proxy_alert_events
WHEN EXISTS (SELECT 1 FROM deploy_alert_outbox WHERE source='proxy' AND history_id=OLD.id AND cancelled=0)
BEGIN
  SELECT RAISE(IGNORE);
END;

-- A channel deletion already cascades to its queue and delivery log.
-- Rule history can be pruned independently, so bind each row to its rule.
CREATE TRIGGER IF NOT EXISTS alert_channel_edit
AFTER UPDATE OF revision, enabled ON deploy_notification_channels
WHEN NEW.revision<>OLD.revision OR NEW.enabled<>OLD.enabled
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE channel_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_host_edit
AFTER UPDATE OF revision, enabled ON host_alert_rules
WHEN NEW.revision<>OLD.revision OR NEW.enabled<>OLD.enabled
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='host' AND rule_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_proxy_edit
AFTER UPDATE OF revision, enabled ON proxy_alert_rules
WHEN NEW.revision<>OLD.revision OR NEW.enabled<>OLD.enabled
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='proxy' AND rule_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_database_edit
AFTER UPDATE OF revision, enabled ON db_alert_rules
WHEN NEW.revision<>OLD.revision OR NEW.enabled<>OLD.enabled
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='database' AND rule_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_traffic_edit
AFTER UPDATE OF revision, enabled ON deploy_traffic_alerts
WHEN NEW.revision<>OLD.revision OR NEW.enabled<>OLD.enabled
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='traffic' AND rule_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_host_delete AFTER DELETE ON host_alert_rules
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='host' AND rule_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_proxy_delete AFTER DELETE ON proxy_alert_rules
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='proxy' AND rule_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_database_delete AFTER DELETE ON db_alert_rules
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='database' AND rule_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS alert_traffic_delete AFTER DELETE ON deploy_traffic_alerts
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='traffic' AND rule_id=OLD.id;
END;

-- Current mute writes advance mute_revision and cancel by subject key in
-- the same transaction. Older binaries cannot derive that key here. For
-- those writes only, match the subject through its event. If it has been
-- pruned, fail closed for that row of the same rule.
CREATE TRIGGER IF NOT EXISTS alert_host_mute
AFTER UPDATE OF muted ON host_alert_state
WHEN NEW.muted=1 AND NEW.mute_revision=OLD.mute_revision
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='host' AND rule_id=NEW.rule_id
    AND NOT EXISTS (SELECT 1 FROM host_alert_events WHERE id=history_id AND subject<>NEW.subject);
END;
CREATE TRIGGER IF NOT EXISTS alert_proxy_mute
AFTER UPDATE OF muted ON proxy_alert_state
WHEN NEW.muted=1 AND NEW.mute_revision=OLD.mute_revision
BEGIN
  UPDATE deploy_alert_outbox SET cancelled=1 WHERE source='proxy' AND rule_id=NEW.rule_id
    AND NOT EXISTS (SELECT 1 FROM proxy_alert_events WHERE id=history_id AND subject<>NEW.subject);
END;

-- Retire unsent messages and failed attempts immediately. A pending
-- attempt owns its lease until completion or recovery after a crash.
CREATE TRIGGER IF NOT EXISTS alert_cancel
AFTER UPDATE OF cancelled ON deploy_alert_outbox
WHEN NEW.cancelled=1 AND NOT EXISTS (
  SELECT 1 FROM deploy_notification_deliveries WHERE id=NEW.delivery_id AND status='pending'
)
BEGIN
  UPDATE deploy_notification_deliveries SET next_attempt_at=0 WHERE id=NEW.delivery_id;
  UPDATE host_alert_events SET failed=failed+1 WHERE NEW.attempts>0 AND NEW.source='host' AND id=NEW.history_id;
  UPDATE proxy_alert_events SET failed=failed+1 WHERE NEW.attempts>0 AND NEW.source='proxy' AND id=NEW.history_id;
  UPDATE db_alert_events SET failed=failed+1 WHERE NEW.attempts>0 AND NEW.source='database' AND id=NEW.history_id;
  DELETE FROM deploy_alert_outbox WHERE id=NEW.id;
END;
`
