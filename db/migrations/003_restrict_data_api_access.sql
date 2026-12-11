-- StatusPulse Migration 003: keep application data behind the authenticated backend API.
-- The application uses Firebase Auth plus a server-side PostgreSQL connection;
-- it does not use Supabase's anon/authenticated/service_role Data API for app data.
-- RLS remains enabled as defense in depth, while direct Data API grants are removed.

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public
  FROM anon, authenticated, service_role;

REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public
  FROM anon, authenticated, service_role;

-- This is an event-trigger function, not a client RPC. The event trigger is owned
-- by postgres and continues to run for DDL performed by its owner.
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable()
  FROM PUBLIC, anon, authenticated, service_role;

-- Prevent future application migrations (run as postgres) from reintroducing
-- broad Data API grants on new tables, sequences, or functions.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated, service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;
