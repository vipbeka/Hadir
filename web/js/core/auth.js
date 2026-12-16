// Code-only sign-in, session state and sign-out.
// The code is sent once to the `login` Edge Function and never stored.
// The returned Supabase session is installed with setSession() and then
// persisted/refreshed by supabase-js.
import { sb } from './supabase.js';
import { callFunction } from './api.js';
import { store } from './storage.js';

function deviceId() {
  // Random per-browser identifier used only for brute-force rate limiting
  // (stored server-side as an HMAC). Not a secret, not a tracker.
  let id = store.get('zh.device');
  if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    id = crypto.randomUUID();
    store.set('zh.device', id);
  }
  return id;
}

export async function signInWithCode(code) {
  const res = await callFunction('login', { code, device_id: deviceId() }, { auth: false });
  const { error } = await sb.auth.setSession({ access_token: res.access_token, refresh_token: res.refresh_token });
  if (error) throw error;
  return res.role;
}

const STORAGE_KEY = 'zh.auth';
const PROFILE_COLS = 'id, full_name_ar, full_name_en, job_title_ar, job_title_en, phone, role, active, reminders_enabled';

/** Thrown when the server could not be reached. The saved session is kept. */
export class SessionUnreachable extends Error { constructor() { super('session_unreachable'); this.code = 'network'; } }

export const hasStoredSession = () => { try { return !!localStorage.getItem(STORAGE_KEY); } catch { return false; } };
const retryable = (e) => !!e && (window.supabase?.isAuthRetryableFetchError?.(e) || e.name === 'AuthRetryableFetchError'
  || e.status === 0 || (!e.code && /fetch|network|load failed|timeout|abort/i.test(String(e.message || ''))));
const jwtError = (e) => !!e && (e.code === 'PGRST301' || e.code === 'PGRST303' || /JWT|token/i.test(String(e.message || '')));

/** Current person, or null when the server says this session is no longer
 *  valid (refresh token revoked/expired, profile deactivated → RLS returns
 *  nothing). A network problem never returns null: it throws
 *  SessionUnreachable so the caller keeps the saved session and retries. */
export async function currentPerson() {
  let res;
  try { res = await sb.auth.getSession(); } catch { throw new SessionUnreachable(); }
  if (!res.data?.session) {
    // supabase-js keeps the stored session after a network failure and
    // removes it only when the server rejected the refresh token.
    if (hasStoredSession()) throw new SessionUnreachable();
    return null;
  }
  const uid = res.data.session.user.id;
  for (let attempt = 0; attempt < 2; attempt++) {
    let data; let error;
    try { ({ data, error } = await sb.from('profiles').select(PROFILE_COLS).eq('id', uid).maybeSingle()); }
    catch { throw new SessionUnreachable(); }
    if (!error) return data ? { ...data, sessionUserId: uid } : null;
    if (jwtError(error) && attempt === 0) {
      // access token rejected (clock skew / expired in flight): refresh once
      const r = await sb.auth.refreshSession().catch(() => ({ error: { name: 'AuthRetryableFetchError' } }));
      if (r.error) { if (retryable(r.error)) throw new SessionUnreachable(); return null; }
      continue;
    }
    if (jwtError(error)) return null;
    throw new SessionUnreachable();
  }
  return null;
}

/** supabase-js waits 60 s before retrying a refresh that failed. When the
 *  network is back (online event, app foregrounded, «إعادة المحاولة») we
 *  retry at once instead of keeping the person on the "connecting" screen. */
export function allowRefreshRetry() {
  try { if (sb.auth && 'lastRefreshFailure' in sb.auth) sb.auth.lastRefreshFailure = null; } catch { /* internal field moved: keep the default cooldown */ }
}

/** Ask the browser to keep this site's storage under storage pressure
 *  (Android grants it to installed apps). Never prompts, never throws. */
export function requestDurableStorage() {
  try { navigator.storage?.persisted?.().then((p) => (p ? true : navigator.storage.persist?.())).catch(() => {}); } catch { /* unsupported */ }
}

export async function signOut() {
  // scope 'local': ends THIS device's session server-side and clears storage.
  try { await sb.auth.signOut({ scope: 'local' }); } catch { /* offline: still clear locally */ }
  try { localStorage.removeItem('zh.auth'); } catch { /* ignore */ }
}

export const onAuthChange = (fn) => sb.auth.onAuthStateChange((event, session) => fn(event, session));
