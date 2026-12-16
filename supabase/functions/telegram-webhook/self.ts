// =====================================================================
// حاضر (Hadir) — Telegram self-service role (one linked employee).
// The owner links a Telegram chat id to ONE employee (web settings). That
// chat sees only that employee's own day and own pending requests.
// Security rules:
//   * the only identity used is the chat id Telegram delivered on the
//     authenticated webhook; every SQL call re-resolves the employee from
//     it (svc_bot_self_*), so the role and the link are re-checked on
//     every message and every button tap;
//   * ids inside callback data are only "which request" hints: the
//     database locks the row and refuses it unless it belongs to the
//     linked employee — nothing about other people is ever read or shown;
//   * no lists, names, counts, points, pay, reports, announcements or
//     settings exist in this role, not even in empty states or errors.
// =====================================================================
import { esc, APP } from "../_shared/telegram.ts";
import type { Deps } from "./bot.ts";

type Btn = { text: string; callback_data: string };
const H = `<b>${APP}</b>\n`;
const kb = (rows: Btn[][]) => ({ inline_keyboard: rows });
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const SELF_MENU: Btn[][] = [
  [{ text: "📅 حضوري النهارده", callback_data: "sv:today" }],
  [{ text: "📝 طلباتي المعلّقة", callback_data: "sv:pending" }],
];
export const NOT_ALLOWED = "⛔ غير مسموح.";
const KIND: Record<string, "early_leave" | "leave" | "permission"> = { el: "early_leave", lv: "leave", pm: "permission" };

export class SelfBot {
  constructor(private d: Deps, private chatId: string) {}

  private send(text: string, markup?: unknown) {
    return this.d.tg("sendMessage", { chat_id: this.chatId, text: H + text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: markup });
  }

  async onText(text: string) {
    const cmd = /^\/([a-z_]+)(?:@\w+)?(?:\s+.*)?$/i.exec(text.trim());
    switch (cmd?.[1].toLowerCase()) {
      case "today": return this.today();
      case "pending": return this.pending();
      default: return this.menu();
    }
  }

  /** Returns the text for answerCallbackQuery (a short refusal) or null. */
  async onCallback(data: string, message: { message_id: number; text?: string; entities?: unknown[] }): Promise<string | null> {
    if (data === "sv:menu") { await this.menu(); return null; }
    if (data === "sv:today") { await this.today(); return null; }
    if (data === "sv:pending") { await this.pending(); return null; }
    const m = new RegExp(`^sv:(el|pm):(a|r):(\\d{1,12})$|^sv:(lv):(a|r):(${UUID})$`).exec(data);
    if (!m) return NOT_ALLOWED;
    const kind = KIND[m[1] ?? m[4]]; const approve = (m[2] ?? m[5]) === "a"; const id = m[3] ?? m[6];
    let r: Record<string, unknown>;
    try {
      r = await this.d.rpc<Record<string, unknown>>("svc_bot_self_decide", { p_chat: this.chatId, p: { kind, id, approve } });
    } catch (e) {
      const code = /ZH:([a-z_]+)/.exec(e instanceof Error ? e.message : String(e ?? ""))?.[1] ?? (e as { code?: string })?.code;
      if (code === "forbidden") return NOT_ALLOWED;
      await this.send("⚠️ حصلت مشكلة، جرّب تاني.");
      return null;
    }
    const line = r.result === "already_decided" ? "ℹ️ الطلب ده اتحسم قبل كده."
      : r.status === "approved" ? "✅ تم القبول." : "❌ تم الرفض.";
    await this.stamp(message, line);
    return null;
  }

  menu() { return this.send("أهلًا 👋 اختار:", kb(SELF_MENU)); }

  async today() {
    const t = await this.d.rpc<Record<string, unknown>>("svc_bot_self_today", { p_chat: this.chatId });
    const back = kb([[{ text: "↩️ القائمة", callback_data: "sv:menu" }]]);
    const head = `📅 النهارده ${esc(t.date)}`;
    if (t.holiday) return this.send(`${head}\nإجازة رسمية: ${esc(t.holiday)} 🎉`, back);
    if (t.leave) return this.send(`${head}\n🌴 النهارده إجازة معتمدة.`, back);
    if (!t.is_work_day && !t.in) return this.send(`${head}\nالنهارده يوم راحة.`, back);
    const status = t.outcome === "red" ? "🟥 متأخر" : t.outcome === "green" ? "🟢 حضور مبكر" : t.in ? "✅ حاضر"
      : t.closed || t.absence_pending ? "❌ غياب" : "⏳ لسه مفيش تسجيل حضور";
    const lines = [head, `الحالة: ${status}`,
      `• الحضور: ${t.in ? `${esc(t.in)}${t.window ? ` (${esc(t.window)})` : ""}${t.manual ? " (يدوي)" : ""}` : "—"}`,
      `• الانصراف: ${t.out ? esc(t.out) : "—"}`];
    if (t.early_leave) lines.push(`• انصراف مبكر متوافق عليه: ${esc(t.early_leave)}`);
    if (!t.in && !t.closed && t.closes_at) lines.push(`• آخر ميعاد لتسجيل الحضور: ${esc(t.closes_at)}`);
    return this.send(lines.join("\n"), back);
  }

  async pending() {
    const p = await this.d.rpc<Record<string, Array<Record<string, unknown>>>>("svc_bot_self_pending", { p_chat: this.chatId });
    const early = p.early_leave || []; const leave = p.leave || []; const perm = p.permission || [];
    if (!early.length && !leave.length && !perm.length) return this.send("مفيش طلبات معلّقة.", kb([[{ text: "↩️ القائمة", callback_data: "sv:menu" }]]));
    const btns = (k: string, id: unknown) => kb([[{ text: "✅ قبول", callback_data: `sv:${k}:a:${id}` }, { text: "❌ رفض", callback_data: `sv:${k}:r:${id}` }]]);
    const why = (r: Record<string, unknown>) => (r.reason ? `\n• السبب: ${esc(r.reason)}` : "");
    for (const r of early) await this.send(`🕒 طلب انصراف مبكر\n• اليوم: ${esc(r.work_date)} — الساعة ${esc(r.time)}${why(r)}`, btns("el", r.id));
    for (const r of leave) {
      const period = r.from_date === r.to_date ? esc(r.from_date) : `من ${esc(r.from_date)} لـ ${esc(r.to_date)}`;
      await this.send(`🌴 طلب إجازة ${r.type === "sick" ? "مرضية" : "شخصية"}\n• ${period}${why(r)}`, btns("lv", r.id));
    }
    for (const r of perm) await this.send(`🚪 طلب إذن\n• يوم ${esc(r.work_date)} من ${esc(r.from)} لـ ${esc(r.to)}${why(r)}`, btns("pm", r.id));
    return null;
  }

  /** Rewrite the request message with the decision and no buttons. */
  private stamp(message: { message_id: number; text?: string; entities?: unknown[] }, line: string) {
    if (!message.text) return this.d.tg("editMessageReplyMarkup", { chat_id: this.chatId, message_id: message.message_id, reply_markup: { inline_keyboard: [] } });
    return this.d.tg("editMessageText", { chat_id: this.chatId, message_id: message.message_id, text: `${message.text}\n\n— ${line}`,
      entities: message.entities ?? [], reply_markup: { inline_keyboard: [] } });
  }
}
