-- Reverts 20261216090000_telegram_self_service.sql
drop function if exists public.svc_bot_self_decide(text, jsonb);
drop function if exists public.svc_bot_self_pending(text);
drop function if exists public.svc_bot_self_today(text);
drop function if exists public.svc_bot_self_link(text);
drop function if exists public.svc_tg_link_delete(uuid, jsonb);
drop function if exists public.svc_tg_link_save(uuid, jsonb);
drop function if exists public.svc_tg_links_list(uuid, jsonb);
drop function if exists private.tg_self_employee(text);
drop table if exists public.telegram_self_links;
