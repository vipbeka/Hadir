-- Reverts 20261129090000_rls_owner_reports.sql
alter table private.owner_reports disable row level security;
