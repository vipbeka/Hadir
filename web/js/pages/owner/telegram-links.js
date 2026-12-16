// Owner settings → «ربط تيليجرام بموظف»: map a Telegram chat id to ONE
// employee. That chat then gets the bot's self-service role (her own day
// and her own pending requests only). Nothing else about the employee is
// stored in this list; every change is validated and audited server-side.
import { h, fill } from '../../core/dom.js';
import { t, getLang } from '../../core/i18n.js';
import { api } from '../../core/api.js';
import { errorMessage } from '../../core/errors.js';
import { card, alert, skeletonCard } from '../../ui/display.js';
import { button, setLoading } from '../../ui/button.js';
import { input, select, setFieldError } from '../../ui/field.js';
import { toast } from '../../ui/toast.js';
import { confirmDialog } from '../../ui/modal.js';
import { icon } from '../../ui/icons.js';

const CHAT_RE = /^[1-9][0-9]{3,15}$/;

export async function renderTelegramLinks(slot) {
  fill(slot, skeletonCard(t('common.loading')));
  let data;
  try { data = await api('tg_links'); }
  catch (err) { fill(slot, card({ title: t('tgl.title'), body: alert(errorMessage(err), { tone: 'danger' }) })); return; }
  const name = (x) => (getLang() === 'en' ? x.name_en || x.name_ar : x.name_ar);
  const staffOptions = (current) => {
    const opts = data.staff.map((s) => ({ value: s.id, label: name(s) }));
    if (current && !opts.some((o) => o.value === current.employee_id)) opts.unshift({ value: current.employee_id, label: name(current) });
    return [{ value: '', label: t('tgl.pick') }, ...opts];
  };

  const run = async (btn, action, params, okMsg, fieldForError) => {
    setLoading(btn, true);
    try { data = await api(action, params); toast({ title: okMsg, tone: 'success' }); draw(); }
    catch (err) {
      const msg = errorMessage(err);
      if (fieldForError) setFieldError(fieldForError, msg);
      toast({ title: t('error.title'), text: msg, tone: 'danger' });
    } finally { setLoading(btn, false); }
  };

  /** One editable row: chat id + employee, save / remove. */
  function row(link) {
    const fChat = input({ label: t('tgl.chatId'), value: link?.chat_id || '', attrs: { dir: 'ltr', inputmode: 'numeric', autocomplete: 'off' } });
    const fEmp = select({ label: t('tgl.employee'), options: staffOptions(link), value: link?.employee_id || '' });
    const save = button({ label: link ? t('common.save') : t('tgl.add'), variant: 'primary', size: 'sm', icon: link ? undefined : 'plus', onClick: () => {
      const chat = fChat.querySelector('input').value.trim(); const emp = fEmp.querySelector('select').value;
      setFieldError(fChat, CHAT_RE.test(chat) ? null : t('err.invalid_chat_id'));
      setFieldError(fEmp, emp ? null : t('tgl.pickError'));
      if (!CHAT_RE.test(chat) || !emp) return;
      run(save, 'tg_link_save', { chat_id: chat, employee_id: emp, old_chat_id: link?.chat_id || null }, t('set.saved'), fChat);
    } });
    const actions = [save];
    if (link) {
      const del = button({ label: t('tgl.remove'), variant: 'ghost', size: 'sm', icon: 'trash', onClick: async () => {
        if (!(await confirmDialog({ title: t('tgl.remove'), text: t('tgl.removeConfirm'), confirmLabel: t('tgl.remove'), variant: 'danger' }))) return;
        run(del, 'tg_link_delete', { chat_id: link.chat_id }, t('tgl.removed'));
      } });
      actions.push(del);
    }
    return h('div', { class: 'stack stack--sm', 'data-tg-link': link?.chat_id || 'new' },
      h('div', { class: 'form-grid' }, fChat, fEmp), h('div', { class: 'cluster' }, ...actions));
  }

  function draw() {
    const links = data.links || [];
    fill(slot, card({
      title: h('span', { class: 'cluster cluster--sm' }, icon('send'), t('tgl.title')),
      body: [
        h('p', { class: 'text-sm text-muted' }, ...t('tgl.hint').split('/id').flatMap((part, i) => (i ? [h('bdi', { dir: 'ltr' }, h('code', {}, '/id')), part] : [part]))),
        ...links.map((l) => row(l)),
        links.length ? h('hr', { style: 'border: 0; border-top: var(--border-width) solid var(--color-border); margin: 0' }) : null,
        h('p', { class: 'text-sm' }, h('strong', {}, t('tgl.new'))),
        row(null),
      ],
    }));
  }
  draw();
}
