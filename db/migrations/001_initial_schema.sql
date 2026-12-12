-- PulseMonitor Initial PostgreSQL Schema (Supabase compatible)
-- Preserves Firebase Auth UIDs as text primary keys on users(uid)

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS schema_migrations (
  filename TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free',
  account_status TEXT NOT NULL DEFAULT 'active',
  monitor_limit INTEGER NOT NULL DEFAULT 10 CHECK (monitor_limit BETWEEN 1 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS monitors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('website', 'api')),
  method TEXT NOT NULL CHECK (method IN ('GET', 'HEAD', 'POST')),
  expected_status_codes INTEGER[] NOT NULL DEFAULT ARRAY[200, 201, 202, 204, 301, 302],
  custom_headers JSONB NOT NULL DEFAULT '{}'::jsonb,
  interval_seconds INTEGER NOT NULL DEFAULT 300 CHECK (interval_seconds >= 300),
  failure_threshold INTEGER NOT NULL DEFAULT 2 CHECK (failure_threshold BETWEEN 1 AND 10),
  recovery_threshold INTEGER NOT NULL DEFAULT 1 CHECK (recovery_threshold BETWEEN 1 AND 10),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('operational', 'degraded', 'down', 'paused', 'pending')),
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  consecutive_successes INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_successes >= 0),
  last_check_at TIMESTAMPTZ,
  last_status_code INTEGER,
  last_response_time_ms INTEGER,
  last_error TEXT,
  uptime_24h DOUBLE PRECISION,
  avg_latency_24h INTEGER,
  total_checks INTEGER NOT NULL DEFAULT 0 CHECK (total_checks >= 0),
  successful_checks INTEGER NOT NULL DEFAULT 0 CHECK (successful_checks >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS monitor_checks (
  id BIGSERIAL PRIMARY KEY,
  monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  owner_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  success BOOLEAN NOT NULL,
  status_code INTEGER,
  response_time_ms INTEGER NOT NULL CHECK (response_time_ms >= 0),
  error_category TEXT NOT NULL,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  owner_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  monitor_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'resolved')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  duration_seconds INTEGER,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enforce at most one active incident per monitor at the database level
CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_one_active_per_monitor
  ON incidents(monitor_id)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS incident_events (
  id BIGSERIAL PRIMARY KEY,
  incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('opened', 'update', 'resolved')),
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS alert_channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('email', 'webhook')),
  target TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  notify_down BOOLEAN NOT NULL DEFAULT TRUE,
  notify_recovery BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id BIGSERIAL PRIMARY KEY,
  owner_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  incident_id UUID REFERENCES incidents(id) ON DELETE SET NULL,
  channel_id UUID REFERENCES alert_channels(id) ON DELETE SET NULL,
  channel_type TEXT NOT NULL CHECK (channel_type IN ('email', 'webhook')),
  event_type TEXT NOT NULL CHECK (event_type IN ('down', 'recovery', 'test')),
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 1,
  error_message TEXT,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS status_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_published BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS status_page_monitors (
  status_page_id UUID NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
  monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  display_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (status_page_id, monitor_id)
);

CREATE TABLE IF NOT EXISTS subscribers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  status_page_id UUID NOT NULL REFERENCES status_pages(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (status_page_id, email)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  owner_uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scheduler_runs (
  id BIGSERIAL PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE,
  trigger_source TEXT NOT NULL CHECK (trigger_source IN ('cron', 'manual', 'internal')),
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  due_count INTEGER NOT NULL DEFAULT 0,
  checked_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  skipped_overlap BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'skipped', 'failed'))
);

-- Indexes for fast tenant-scoped queries, due-monitor selection, and check retention
CREATE INDEX IF NOT EXISTS idx_monitors_owner_created ON monitors(owner_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_monitors_due ON monitors(status, last_check_at);
CREATE INDEX IF NOT EXISTS idx_checks_monitor_time ON monitor_checks(monitor_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_checks_owner_time ON monitor_checks(owner_uid, checked_at);
CREATE INDEX IF NOT EXISTS idx_incidents_owner_started ON incidents(owner_uid, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_incident_events_inc ON incident_events(incident_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_channels_owner ON alert_channels(owner_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deliveries_owner_sent ON notification_deliveries(owner_uid, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_status_pages_owner ON status_pages(owner_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_owner ON audit_logs(owner_uid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scheduler_runs_started ON scheduler_runs(started_at DESC);
