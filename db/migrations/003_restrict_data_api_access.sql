-- PulseMonitor Migration 003: Keep application data accessible only through the trusted backend.
-- The server connects directly with its private PostgreSQL DATABASE_URL. Browser-facing
-- Supabase roles must not receive direct table or sequence privileges.

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- Revoke the same privileges from objects created by future migrations under this role.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL PRIVILEGES ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL PRIVILEGES ON SEQUENCES FROM PUBLIC, anon, authenticated;

-- Enable RLS everywhere as defense in depth. With no browser-role policies and no
-- direct grants, client-side Supabase access remains denied; the trusted backend
-- connects using its private database credentials.
DO $$
DECLARE
  table_record RECORD;
BEGIN
  FOR table_record IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_record.tablename);
  END LOOP;
END $$;
