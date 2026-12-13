-- Cover foreign-key lookups used by notification and status-page relations.
-- These indexes are additive and do not change application data or RLS policies.
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_channel_id
  ON notification_deliveries (channel_id);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_incident_id
  ON notification_deliveries (incident_id);

CREATE INDEX IF NOT EXISTS idx_status_page_monitors_monitor_id
  ON status_page_monitors (monitor_id);

CREATE INDEX IF NOT EXISTS idx_subscriber_notification_deliveries_incident_id
  ON subscriber_notification_deliveries (incident_id);
