-- =====================================================================
-- Telegram self-service role: chat id → one employee. Owner-only link
-- management, the owner chat can never be linked, and a linked chat can
-- read and decide ONLY its own employee's pending requests.
-- Temporary rows only; ONE transaction, rolled back.
-- =====================================================================
create function pg_temp.ok(cond boolean, msg text) returns text language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'ASSERTION FAILED: %', msg; end if;
  raise notice 'ok: %', msg; return 'ok';
end $$;
create function pg_temp.err(stmt text, code text, msg text) returns text language plpgsql as $$
begin
  execute stmt;
  raise exception 'ASSERTION FAILED: % (no error, expected %)', msg, code;
exception when others then
  if sqlerrm like 'ASSERTION%' then raise; end if;
  if sqlerrm <> 'ZH:' || code then raise exception 'ASSERTION FAILED: % (got %, expected ZH:%)', msg, sqlerrm, code; end if;
  raise notice 'ok: % (%)', msg, sqlerrm; return 'ok';
end $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Africa/Cairo')::date $$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-e000-000000000001', 'o@test.invalid'),
  ('00000000-0000-4000-e000-00000000000a', 'a@test.invalid'),
  ('00000000-0000-4000-e000-00000000000b', 'b@test.invalid');
insert into public.profiles (id, full_name_ar, full_name_en, role, created_at) values
  ('00000000-0000-4000-e000-000000000001', 'المالك', 'Owner', 'owner', now() - interval '3650 days'),
  ('00000000-0000-4000-e000-00000000000a', 'منى', 'Mona', 'staff', now() - interval '60 days'),
  ('00000000-0000-4000-e000-00000000000b', 'سارة', 'Sara', 'staff', now() - interval '60 days');
update public.settings set owner_telegram_chat_id = '1360140225' where id;

-- ---- owner-only management
select pg_temp.err($$select public.svc_tg_link_save('00000000-0000-4000-e000-00000000000a', '{"chat_id":"5550001","employee_id":"00000000-0000-4000-e000-00000000000a"}')$$, 'forbidden', 'staff cannot add a link');
select pg_temp.err($$select public.svc_tg_link_save('00000000-0000-4000-e000-000000000001', '{"chat_id":"1360140225","employee_id":"00000000-0000-4000-e000-00000000000a"}')$$, 'owner_chat_id', 'owner chat id cannot be linked');
select pg_temp.err($$select public.svc_tg_link_save('00000000-0000-4000-e000-000000000001', '{"chat_id":"-100123","employee_id":"00000000-0000-4000-e000-00000000000a"}')$$, 'invalid_chat_id', 'group / malformed chat id refused');
select pg_temp.err($$select public.svc_tg_link_save('00000000-0000-4000-e000-000000000001', '{"chat_id":"5550001","employee_id":"00000000-0000-4000-e000-000000000001"}')$$, 'invalid_employee', 'owner profile cannot be the linked employee');
select pg_temp.ok(jsonb_array_length(public.svc_tg_link_save('00000000-0000-4000-e000-000000000001',
  '{"chat_id":"5550001","employee_id":"00000000-0000-4000-e000-00000000000a"}') -> 'links') = 1, 'owner links chat 5550001 → Mona');
select pg_temp.ok((select count(*) = 1 from public.telegram_self_links where chat_id = '5550001'), 'link stored');
select pg_temp.ok((select (to_jsonb(l) - 'chat_id' - 'employee_id' - 'created_at') = '{}'::jsonb from public.telegram_self_links l limit 1), 'nothing else about the employee is stored');
select pg_temp.ok(public.svc_bot_self_link('5550001'), 'linked chat resolves');
select pg_temp.ok(not public.svc_bot_self_link('5550009'), 'unknown chat does not resolve');
select pg_temp.ok(not public.svc_bot_self_link('1360140225'), 'owner chat never resolves as self-service');

-- ---- requests: Mona (linked) and Sara (not linked)
insert into public.early_leave_requests (employee_id, work_date, requested_leave_time, reason) values
  ('00000000-0000-4000-e000-00000000000a', pg_temp.today(), '15:00', 'mine'),
  ('00000000-0000-4000-e000-00000000000b', pg_temp.today(), '15:00', 'other');
insert into public.leave_requests (employee_id, type, from_date, to_date, reason) values
  ('00000000-0000-4000-e000-00000000000a', 'personal', pg_temp.today() + 7, pg_temp.today() + 7, 'mine'),
  ('00000000-0000-4000-e000-00000000000b', 'personal', pg_temp.today() + 7, pg_temp.today() + 7, 'other');

select pg_temp.ok((select jsonb_array_length(public.svc_bot_self_pending('5550001') -> 'early_leave') = 1
  and jsonb_array_length(public.svc_bot_self_pending('5550001') -> 'leave') = 1), 'pending shows only her own requests');
select pg_temp.ok(public.svc_bot_self_pending('5550001')::text not like '%other%' and public.svc_bot_self_pending('5550001')::text not like '%سارة%', 'no other employee data in pending');
select pg_temp.ok((public.svc_bot_self_today('5550001') ? 'date') and public.svc_bot_self_today('5550001')::text not like '%سارة%', 'today view is her own');
select pg_temp.err($$select public.svc_bot_self_today('5550009')$$, 'forbidden', 'unlinked chat cannot read');

-- decide someone else's request → refused, untouched
select pg_temp.err(format($$select public.svc_bot_self_decide('5550001', '{"kind":"early_leave","id":"%s","approve":true}')$$,
  (select id from public.early_leave_requests where reason = 'other')), 'forbidden', 'cannot approve another employee''s early leave');
select pg_temp.err(format($$select public.svc_bot_self_decide('5550001', '{"kind":"leave","id":"%s","approve":true}')$$,
  (select id from public.leave_requests where reason = 'other')), 'forbidden', 'cannot approve another employee''s leave');
select pg_temp.err($$select public.svc_bot_self_decide('5550001', '{"kind":"early_leave","id":"999999","approve":true}')$$, 'forbidden', 'unknown id refused');
select pg_temp.err($$select public.svc_bot_self_decide('5550001', '{"kind":"payroll","id":"1","approve":true}')$$, 'forbidden', 'unknown kind refused');
select pg_temp.ok((select status = 'pending' from public.early_leave_requests where reason = 'other')
  and (select status = 'pending' from public.leave_requests where reason = 'other'), 'other employee''s requests unchanged');

-- her own → decided
select pg_temp.ok(public.svc_bot_self_decide('5550001', jsonb_build_object('kind', 'early_leave', 'approve', true,
  'id', (select id::text from public.early_leave_requests where reason = 'mine'))) ->> 'status' = 'approved', 'own early leave approved');
select pg_temp.ok(public.svc_bot_self_decide('5550001', jsonb_build_object('kind', 'leave', 'approve', false,
  'id', (select id::text from public.leave_requests where reason = 'mine'))) ->> 'status' = 'rejected', 'own leave rejected');
select pg_temp.ok(public.svc_bot_self_decide('5550001', jsonb_build_object('kind', 'leave', 'approve', true,
  'id', (select id::text from public.leave_requests where reason = 'mine'))) ->> 'result' = 'already_decided', 'decided request cannot be flipped');
select pg_temp.ok((select count(*) = 2 from public.audit_log where action = 'telegram_self.decide' and actor_id = '00000000-0000-4000-e000-00000000000a'), 'self decisions audited');

-- deactivated or unlinked → no role
update public.profiles set active = false where id = '00000000-0000-4000-e000-00000000000a';
select pg_temp.ok(not public.svc_bot_self_link('5550001'), 'deactivated employee loses the role');
update public.profiles set active = true where id = '00000000-0000-4000-e000-00000000000a';
select pg_temp.ok(jsonb_array_length(public.svc_tg_link_delete('00000000-0000-4000-e000-000000000001', '{"chat_id":"5550001"}') -> 'links') = 0, 'owner removes the link');
select pg_temp.ok(not public.svc_bot_self_link('5550001'), 'removed link no longer resolves');

-- ---- privileges: nothing reachable by app users
select pg_temp.ok(not has_table_privilege('authenticated', 'public.telegram_self_links', 'select')
  and not has_table_privilege('anon', 'public.telegram_self_links', 'select'), 'link table not readable by app users');
select pg_temp.ok(not has_function_privilege('authenticated', 'public.svc_bot_self_decide(text, jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.svc_tg_link_save(uuid, jsonb)', 'execute'), 'self/link functions service_role only');
select pg_temp.ok((select relrowsecurity from pg_class where oid = 'public.telegram_self_links'::regclass), 'RLS on');
select 'telegram self-service: ALL PASSED' as result;
