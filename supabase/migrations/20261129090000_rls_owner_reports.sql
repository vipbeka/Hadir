-- =====================================================================
-- حاضر — RLS on the last table that lacked it (defense in depth)
-- private.owner_reports is never exposed through the API and anon /
-- authenticated hold no grants on it. Enabling RLS (with no policy) makes
-- that explicit: only the table owner (postgres), SECURITY DEFINER
-- functions owned by it, and service_role (BYPASSRLS) can use it, which is
-- exactly how the Telegram reports already read and write it.
-- =====================================================================
alter table private.owner_reports enable row level security;
