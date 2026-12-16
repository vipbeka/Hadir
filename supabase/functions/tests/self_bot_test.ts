// Telegram self-service role + /id: simulated updates with fake Telegram
// and database dependencies (no network). The fake database mirrors the
// SQL rules: the employee is resolved from the chat id only, and a
// request that isn't hers is refused with ZH:forbidden.
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import type { Deps } from "../telegram-webhook/bot.ts";
Deno.env.set("SUPABASE_URL", "http://localhost:54321"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test"); Deno.env.set("SUPABASE_ANON_KEY", "test");
const { handle } = await import("../telegram-webhook/handler.ts");

const OWNER = "1360140225";
const LINKED = "5550001";
const STRANGER = "7770007";
const LEAVE_MINE = "11111111-2222-4333-8444-555555555555";
const LEAVE_OTHER = "99999999-2222-4333-8444-555555555555";

function harness({ empty = false } = {}) {
  const sent: Array<{ method: string; body: Record<string, any> }> = [];
  const calls: Array<{ fn: string; args: Record<string, any> }> = [];
  const claimed = new Set<number>();
  const mine = new Set(["el:7", "pm:12", `lv:${LEAVE_MINE}`]);
  const d: Deps = {
    tg: async (method, body) => { sent.push({ method, body: body as Record<string, any> }); return { ok: true, result: { message_id: 900 } }; },
    rpc: (async (fn: string, args: Record<string, any> = {}) => {
      calls.push({ fn, args });
      switch (fn) {
        case "svc_telegram_context": return { chat_id: OWNER, owner_id: "owner-id" };
        case "svc_bot_claim_update": if (claimed.has(args.p_update_id)) return false; claimed.add(args.p_update_id); return true;
        case "svc_bot_state": return null;
        case "svc_owner_chat_verified": return {};
        case "svc_bot_self_link": return args.p_chat === LINKED;
        case "svc_bot_self_today":
          if (args.p_chat !== LINKED) throw new Error("ZH:forbidden");
          return { date: "2026-12-16", is_work_day: true, closed: false, closes_at: "11:00 ص", in: "7:40 ص", out: null, outcome: "green", window: "مبكر" };
        case "svc_bot_self_pending":
          if (args.p_chat !== LINKED) throw new Error("ZH:forbidden");
          if (empty) return { early_leave: [], leave: [], permission: [] };
          return { early_leave: [{ id: 7, work_date: "2026-12-16", time: "3:00 م", reason: "دكتور" }],
            leave: [{ id: LEAVE_MINE, type: "personal", from_date: "2026-12-20", to_date: "2026-12-20" }], permission: [] };
        case "svc_bot_self_decide": {
          if (args.p_chat !== LINKED) throw new Error("ZH:forbidden");
          const k = { early_leave: "el", leave: "lv", permission: "pm" }[String(args.p.kind)];
          if (!mine.has(`${k}:${args.p.id}`)) throw new Error("ZH:forbidden");
          return { result: "decided", status: args.p.approve ? "approved" : "rejected" };
        }
        case "svc_pending": return { early_leave: [], leave: [], permission: [], correction: [] };
      }
      throw new Error(`unexpected rpc ${fn}`);
    }) as Deps["rpc"],
    employees: { create: async () => ({ employee: {}, code: "" }), setActive: async () => ({}), regenerate: async () => undefined },
  };
  let upd = 1;
  const msg = (text: string, chat: string, type = "private", from = chat) =>
    handle({ update_id: upd++, message: { message_id: 50, text, chat: { id: Number(chat), type }, from: { id: Number(from) } } }, d);
  const tap = (data: string, chat: string) => handle({ update_id: upd++, callback_query: { id: "cq", data, from: { id: Number(chat) },
    message: { message_id: 77, text: "Zintra حاضر\nطلب", entities: [], chat: { id: Number(chat), type: "private" } } } }, d);
  const texts = () => sent.filter((s) => s.method === "sendMessage" || s.method === "editMessageText").map((s) => String(s.body.text ?? ""));
  const buttons = () => sent.flatMap((s) => (s.body.reply_markup?.inline_keyboard ?? []).flat().map((b: Record<string, string>) => b.callback_data));
  return { sent, calls, msg, tap, texts, buttons };
}

const FORBIDDEN_WORDS = /الموظفين|التقارير|الإعدادات|إعلان|النقاط|ترتيب|مرتب|راتب|كود|ملخص|سارة|أحمد/;

Deno.test("/id answers anyone with only their chat id", async () => {
  const h = harness();
  await h.msg("/id", STRANGER);
  await h.msg("/id@HadirBot", "-1001234", "group", "42");
  assertEquals(h.texts(), [`<code>${STRANGER}</code>`, "<code>-1001234</code>"]);
  assert(!h.calls.some((c) => c.fn === "svc_telegram_context"), "no authorization lookup for /id");
});

Deno.test("strangers still get nothing (messages and buttons)", async () => {
  const h = harness();
  await h.msg("/menu", STRANGER);
  await h.tap("sv:el:a:7", STRANGER);
  await h.tap("el:a:7", STRANGER);
  assertEquals(h.sent.length, 0);
  assert(!h.calls.some((c) => c.fn === "svc_bot_self_decide" || c.fn.startsWith("svc_decide")));
});

Deno.test("linked chat in a group (or another sender) gets nothing", async () => {
  const h = harness();
  await h.msg("/menu", LINKED, "group", "42");
  await h.msg("/menu", LINKED, "private", "42");
  assertEquals(h.sent.length, 0);
});

Deno.test("linked employee: menu has only her day and her requests", async () => {
  const h = harness();
  await h.msg("/start", LINKED);
  assertEquals(h.buttons(), ["sv:today", "sv:pending"]);
  await h.msg("/menu", LINKED);
  await h.tap("sv:today", LINKED);
  await h.tap("sv:pending", LINKED);
  const all = h.texts().join("\n");
  assertMatch(all, /الحضور: 7:40 ص \(مبكر\)/);
  assertMatch(all, /الانصراف: —/);
  assertMatch(all, /طلب انصراف مبكر/);
  assertMatch(all, /طلب إجازة شخصية/);
  assert(!FORBIDDEN_WORDS.test(all), "nothing about other people or owner tools");
  assert(h.buttons().every((b) => /^sv:/.test(b)), "only self-service buttons");
  // owner-only commands fall back to her menu; no owner data is read
  await h.msg("/report", LINKED); await h.msg("/broadcast", LINKED); await h.msg("/points", LINKED);
  assert(!h.calls.some((c) => ["svc_pending", "svc_bot_today", "svc_bot_points", "svc_list_employees", "svc_payroll"].includes(c.fn)));
});

Deno.test("linked employee decides her own request; the message is stamped", async () => {
  const h = harness();
  await h.tap("sv:el:a:7", LINKED);
  await h.tap(`sv:lv:r:${LEAVE_MINE}`, LINKED);
  const decide = h.calls.filter((c) => c.fn === "svc_bot_self_decide");
  assertEquals(decide.map((c) => [c.args.p_chat, c.args.p.kind, c.args.p.approve]), [[LINKED, "early_leave", true], [LINKED, "leave", false]]);
  assertMatch(h.texts().join("\n"), /تم القبول/);
  assertMatch(h.texts().join("\n"), /تم الرفض/);
});

Deno.test("someone else's record or an owner button → short 'not allowed', nothing changed", async () => {
  const h = harness();
  await h.tap("sv:el:a:8", LINKED);                  // not hers
  await h.tap(`sv:lv:a:${LEAVE_OTHER}`, LINKED);     // not hers
  await h.tap("el:a:7", LINKED);                     // owner-style button
  await h.tap("m:emp", LINKED);                      // owner menu
  await h.tap("sv:el:a:7;drop", LINKED);             // malformed
  const answers = h.sent.filter((s) => s.method === "answerCallbackQuery");
  assertEquals(answers.length, 5);
  assert(answers.every((a) => a.body.text === "⛔ غير مسموح."));
  assertEquals(h.sent.filter((s) => s.method !== "answerCallbackQuery").length, 0);
  assert(!h.calls.some((c) => c.fn.startsWith("svc_decide") || c.fn === "svc_list_employees"));
});

Deno.test("no requests → one plain line", async () => {
  const h = harness({ empty: true });
  await h.msg("/pending", LINKED);
  assertEquals(h.texts().length, 1);
  assertMatch(h.texts()[0], /\nمفيش طلبات معلّقة\.$/);
});

Deno.test("owner chat keeps the full manager bot", async () => {
  const h = harness();
  await h.msg("/menu", OWNER);
  assert(h.buttons().includes("m:emp") && h.buttons().includes("m:set"));
  assert(!h.calls.some((c) => c.fn === "svc_bot_self_link"));
});
