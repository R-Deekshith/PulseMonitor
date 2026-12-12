-- PulseMonitor Migration 002: Double opt-in subscriber verification, unsubscribe tokens,
-- and subscriber incident notification delivery tracking.

ALTER TABLE subscribers
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'subscribers_status_check'
  ) THEN
    ALTER TABLE subscribers
      ADD CONSTRAINT subscribers_status_check
      CHECK (status IN ('pending', 'active', 'unsubscribed'));
  END IF;
END $$;

ALTER TABLE subscribers
  ADD COLUMN IF NOT EXISTS confirm_token_hash TEXT,
  ADD COLUMN IF NOT EXISTS confirm_token_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unsubscribe_token_hash TEXT,
  ADD COLUMN IF NOT EXISTS unsubscribed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_subscribers_confirm_hash
  ON subscribers(confirm_token_hash)
  WHERE confirm_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscribers_unsub_hash
  ON subscribers(unsubscribe_token_hash)
  WHERE unsubscribe_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscribers_page_active
  ON subscribers(status_page_id, status)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS subscriber_notification_deliveries (
  id BIGSERIAL PRIMARY KEY,
  status_page_id UUID NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
  subscriber_id UUID NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  incident_id UUID REFERENCES incidents(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('confirm', 'down', 'recovery')),
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 1,
  error_message TEXT,
  unsubscribe_token_hash TEXT,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Prevent duplicate 'sent' incident notifications per subscriber + incident + event
CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_deliveries_dedup_sent
  ON subscriber_notification_deliveries(subscriber_id, incident_id, event_type)
  WHERE incident_id IS NOT NULL AND status = 'sent';

CREATE INDEX IF NOT EXISTS idx_sub_deliveries_unsub_hash
  ON subscriber_notification_deliveries(unsubscribe_token_hash)
  WHERE unsubscribe_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sub_deliveries_page_sent
  ON subscriber_notification_deliveries(status_page_id, sent_at DESC);
