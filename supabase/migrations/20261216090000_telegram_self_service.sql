-- =====================================================================
-- Telegram self-service role (one bot, one webhook, one Edge Function).
--
-- * public.telegram_self_links: Telegram chat id → ONE employee. Nothing
--   else about the employee is stored here. Edited only by the owner
--   (web settings → api → svc_tg_link_*), never readable by app users.
-- * svc_bot_self_*: everything the bot shows/changes for a linked chat.
--   Every function takes ONLY the chat id that Telegram delivered on the
--   authenticated webhook and resolves the employee itself; ids that come
--   from callback data are checked against that employee (row lock), so a
--   tampered button can never read or change someone else's record.
-- * The owner chat always keeps the owner role (a link can never be the
--   owner chat id, and resolution ignores it even if settings change).
-- =====================================================================

create table if not exists public.telegram_self_links (
  chat_id     text primary key check (chat_id ~ '^[1-9][0-9]{3,15}$'),
  employee_id uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists telegram_self_links_employee_idx on public.telegram_self_links (employee_id);
alter table public.telegram_self_links enable row level security;
revoke all on public.telegram_self_links from public, anon, authenticated;
grant all on public.telegram_self_links to service_role;

-- linked, active staff member for this chat (null otherwise)
create or replace function private.tg_self_employee(p_chat text)
returns uuid language sql stable security definer set search_path = '' as $$
  select l.employee_id
    from public.telegram_self_links l
    join public.profiles p on p.id = l.employee_id and p.role = 'staff' and p.active
    cross join public.settings s
   where s.id and l.chat_id = p_chat
     and l.chat_id is distinct from btrim(coalesce(s.owner_telegram_chat_id, ''))
$$;
revoke all on function private.tg_self_employee(text) from public, anon, authenticated;

-- ------------------------------------------------------------ owner side
create or replace function public.svc_tg_links_list(p_actor uuid, p jsonb default '{}')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_active_owner(p_actor) then perform private.err('forbidden'); end if;
  return jsonb_build_object(
    'links', coalesce((select jsonb_agg(jsonb_build_object('chat_id', l.chat_id, 'employee_id', l.employee_id,
                 'name_ar', p.full_name_ar, 'name_en', p.full_name_en, 'active', p.active) order by l.created_at)
               from public.telegram_self_links l join public.profiles p on p.id = l.employee_id), '[]'::jsonb),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name_ar', p.full_name_ar, 'name_en', p.full_name_en) order by p.full_name_ar)
               from public.profiles p where p.role = 'staff' and p.active), '[]'::jsonb));
end $$;

create or replace function public.svc_tg_link_save(p_actor uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_chat text := btrim(coalesce(p ->> 'chat_id', '')); v_old text := nullif(btrim(coalesce(p ->> 'old_chat_id', '')), '');
  v_emp uuid; b public.telegram_self_links; s public.settings := private.settings();
begin
  if not private.is_active_owner(p_actor) then perform private.err('forbidden'); end if;
  if v_chat !~ '^[1-9][0-9]{3,15}$' then perform private.err('invalid_chat_id'); end if;
  if v_chat = btrim(coalesce(s.owner_telegram_chat_id, '')) then perform private.err('owner_chat_id'); end if;
  begin v_emp := (p ->> 'employee_id')::uuid; exception when others then perform private.err('invalid_employee'); end;
  if not exists (select 1 from public.profiles where id = v_emp and role = 'staff' and active) then perform private.err('invalid_employee'); end if;
  if v_old is not null and v_old <> v_chat then
    if exists (select 1 from public.telegram_self_links where chat_id = v_chat) then perform private.err('chat_id_taken'); end if;
    delete from public.telegram_self_links where chat_id = v_old returning * into b;
  else
    select * into b from public.telegram_self_links where chat_id = v_chat;
  end if;
  insert into public.telegram_self_links (chat_id, employee_id) values (v_chat, v_emp)
  on conflict (chat_id) do update set employee_id = excluded.employee_id;
  perform private.audit(p_actor, 'telegram_link.save', 'telegram_self_links', v_chat,
    case when b.chat_id is null then null else jsonb_build_object('chat_id', b.chat_id, 'employee_id', b.employee_id) end,
    jsonb_build_object('chat_id', v_chat, 'employee_id', v_emp), null, 'user');
  return public.svc_tg_links_list(p_actor, '{}');
end $$;

create or replace function public.svc_tg_link_delete(p_actor uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.telegram_self_links;
begin
  if not private.is_active_owner(p_actor) then perform private.err('forbidden'); end if;
  delete from public.telegram_self_links where chat_id = btrim(coalesce(p ->> 'chat_id', '')) returning * into b;
  if b.chat_id is null then perform private.err('not_found'); end if;
  delete from public.telegram_bot_state where chat_id = b.chat_id;
  perform private.audit(p_actor, 'telegram_link.delete', 'telegram_self_links', b.chat_id,
    jsonb_build_object('chat_id', b.chat_id, 'employee_id', b.employee_id), null, null, 'user');
  return public.svc_tg_links_list(p_actor, '{}');
end $$;

-- ------------------------------------------------------------ self-service (bot)
create or replace function public.svc_bot_self_link(p_chat text)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.tg_self_employee(p_chat) is not null
$$;

create or replace function public.svc_bot_self_today(p_chat text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_emp uuid := private.tg_self_employee(p_chat); v_local timestamp := private.local_now(); v_today date := v_local::date;
  di record; v_close time; a public.attendance_days;
begin
  if v_emp is null then perform private.err('forbidden'); end if;
  select * into di from private.day_info(v_today);
  v_close := private.checkin_close_time(v_today);
  select * into a from public.attendance_days where employee_id = v_emp and work_date = v_today;
  return jsonb_build_object('date', v_today, 'is_work_day', di.is_work_day, 'holiday', di.holiday_name_ar,
    'closes_at', private.fmt12(v_close, 'ar'), 'closed', v_close is not null and v_local::time >= v_close,
    'in', private.fmt12_ts(a.checked_in_at, 'ar'), 'out', private.fmt12_ts(a.checked_out_at, 'ar'),
    'outcome', a.check_in_outcome, 'window', a.window_label_snapshot, 'manual', coalesce(a.corrected, false),
    'leave', exists (select 1 from public.leave_requests l where l.employee_id = v_emp and l.status = 'approved' and v_today between l.from_date and l.to_date),
    'early_leave', (select private.fmt12(r.requested_leave_time, 'ar') from public.early_leave_requests r
                     where r.employee_id = v_emp and r.work_date = v_today and r.status = 'approved' limit 1),
    'absence_pending', exists (select 1 from public.point_events e where e.employee_id = v_emp and e.effective_work_date = v_today
                                and e.source = 'auto_absence' and e.status = 'pending_approval'));
end $$;

create or replace function public.svc_bot_self_pending(p_chat text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_emp uuid := private.tg_self_employee(p_chat);
begin
  if v_emp is null then perform private.err('forbidden'); end if;
  return jsonb_build_object(
    'early_leave', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'work_date', r.work_date,
        'time', private.fmt12(r.requested_leave_time, 'ar'), 'reason', r.reason) order by r.created_at)
      from public.early_leave_requests r where r.employee_id = v_emp and r.status = 'pending'), '[]'::jsonb),
    'leave', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'type', r.type, 'from_date', r.from_date, 'to_date', r.to_date,
        'reason', r.reason) order by r.created_at)
      from public.leave_requests r where r.employee_id = v_emp and r.status = 'pending'), '[]'::jsonb),
    'permission', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'work_date', r.work_date,
        'from', private.fmt12(r.from_time, 'ar'), 'to', private.fmt12(r.to_time, 'ar'), 'reason', r.reason) order by r.created_at)
      from public.permission_requests r where r.employee_id = v_emp and r.status = 'pending'), '[]'::jsonb));
end $$;

-- Decide one of the linked employee's OWN pending requests. The request is
-- locked and its owner compared with the employee resolved from the chat;
-- anything else is refused before any read is returned or change made.
create or replace function public.svc_bot_self_decide(p_chat text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_emp uuid := private.tg_self_employee(p_chat); v_kind text := p ->> 'kind'; v_id text := p ->> 'id';
  v_approve boolean := coalesce((p ->> 'approve')::boolean, false); v_owner uuid; v_row_emp uuid; v_status text; r jsonb;
begin
  if v_emp is null then perform private.err('forbidden'); end if;
  if v_kind = 'early_leave' and v_id ~ '^[0-9]{1,12}$' then
    select employee_id, status::text into v_row_emp, v_status from public.early_leave_requests where id = v_id::bigint for update;
  elsif v_kind = 'permission' and v_id ~ '^[0-9]{1,12}$' then
    select employee_id, status::text into v_row_emp, v_status from public.permission_requests where id = v_id::bigint for update;
  elsif v_kind = 'leave' and v_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select employee_id, status::text into v_row_emp, v_status from public.leave_requests where id = v_id::uuid for update;
  else
    perform private.err('forbidden');
  end if;
  if v_row_emp is null or v_row_emp <> v_emp then perform private.err('forbidden'); end if;
  if v_status <> 'pending' then return jsonb_build_object('result', 'already_decided', 'status', v_status); end if;

  -- the decision is made under the owner's authority (the owner linked this chat)
  select id into v_owner from public.profiles where role = 'owner' and active order by created_at limit 1;
  if v_owner is null then perform private.err('forbidden'); end if;
  if v_kind = 'early_leave' then
    r := public.svc_decide_early_leave(v_owner, jsonb_build_object('id', v_id::bigint, 'approve', v_approve, 'channel', 'telegram'));
  elsif v_kind = 'permission' then
    r := public.svc_decide_permission(v_owner, jsonb_build_object('id', v_id::bigint, 'approve', v_approve, 'deduct', false, 'channel', 'telegram'));
  else
    r := public.svc_decide_leave(v_owner, jsonb_build_object('id', v_id::uuid, 'approve', v_approve));
  end if;
  perform private.audit(v_emp, 'telegram_self.decide', v_kind || '_requests', v_id, null,
    jsonb_build_object('approve', v_approve, 'status', r ->> 'status'), 'telegram self-service (linked chat)', 'telegram');
  return jsonb_build_object('result', r ->> 'result', 'status', r ->> 'status');
end $$;

-- ------------------------------------------------------------ grants
do $$
declare f text;
begin
  foreach f in array array['public.svc_tg_links_list(uuid, jsonb)', 'public.svc_tg_link_save(uuid, jsonb)', 'public.svc_tg_link_delete(uuid, jsonb)',
    'public.svc_bot_self_link(text)', 'public.svc_bot_self_today(text)', 'public.svc_bot_self_pending(text)', 'public.svc_bot_self_decide(text, jsonb)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
