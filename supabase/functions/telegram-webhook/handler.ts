// Update routing for the bot (imported by index.ts and the tests).
// Roles, resolved on EVERY update from the chat Telegram delivered:
//   * /id            — anyone: replies with that chat's id only (no auth,
//                      nothing logged, nothing else answered);
//   * owner chat     — the full manager bot, exactly as before;
//   * linked chat    — self-service for its ONE linked employee (self.ts),
//                      private chat only, re-checked in SQL on every call;
//   * anyone else    — no response at all (unchanged).
import { Bot, type Deps } from "./bot.ts";
import { SelfBot, NOT_ALLOWED } from "./self.ts";

const ID_CMD = /^\/id(?:@\w+)?\s*$/i;

export async function handle(update: Record<string, unknown>, d: Deps): Promise<void> {
  const cq = update.callback_query as Record<string, any> | undefined;
  const msg = update.message as Record<string, any> | undefined;
  const chatId = String(cq ? (cq.message?.chat?.id ?? "") : (msg?.chat?.id ?? ""));
  const fromId = String(cq ? (cq.from?.id ?? "") : (msg?.from?.id ?? ""));
  const chatType = cq ? cq.message?.chat?.type : msg?.chat?.type;
  const claim = async () => typeof update.update_id !== "number" || await d.rpc<boolean>("svc_bot_claim_update", { p_update_id: update.update_id });

  // ID helper: any sender, no authorization; the reply is only the chat id.
  if (!cq && chatId && typeof msg?.text === "string" && ID_CMD.test(msg.text.trim())) {
    if (!(await claim())) return;
    await d.tg("sendMessage", { chat_id: chatId, text: `<code>${chatId.replace(/[^0-9-]/g, "")}</code>`, parse_mode: "HTML" });
    return;
  }

  const ctx = await d.rpc<{ chat_id: string; owner_id: string }>("svc_telegram_context");
  const owner = String(ctx.chat_id ?? "");

  // owner: the chat must be the owner's, and in a private chat the sender too
  if (owner && chatId === owner) {
    if (chatType === "private" && fromId !== owner) return;
    if (!(await claim())) return;
    // the owner writing from a private chat proves the report destination
    if (chatType === "private" && fromId === owner) await d.rpc("svc_owner_chat_verified", { p_chat: owner, p_type: "private" }).catch(() => null);

    const bot = new Bot(d, { chatId: owner, ownerId: String(ctx.owner_id) });
    if (cq) {
      await d.tg("answerCallbackQuery", { callback_query_id: cq.id });
      if (cq.message) await bot.onCallback(String(cq.data ?? ""), cq.message);
    } else if (typeof msg?.text === "string") {
      await bot.onText(msg.text.slice(0, 2000), Number(msg.message_id));
    }
    return;
  }

  // self-service: a private chat with the person themself, linked by the owner
  if (chatType !== "private" || !chatId || fromId !== chatId) return;
  if (!(await d.rpc<boolean>("svc_bot_self_link", { p_chat: chatId }).catch(() => false))) return;
  if (!(await claim())) return;
  const self = new SelfBot(d, chatId);
  if (cq) {
    const refusal = cq.message ? await self.onCallback(String(cq.data ?? ""), cq.message) : NOT_ALLOWED;
    await d.tg("answerCallbackQuery", { callback_query_id: cq.id, ...(refusal ? { text: refusal, show_alert: false } : {}) });
  } else if (typeof msg?.text === "string") {
    await self.onText(msg.text.slice(0, 200));
  }
}
