// Single supabase-js client for the browser (publishable key only).
// The vendored UMD bundle (vendor/supabase-js-2.119.2) exposes `window.supabase`.
// Sessions persist (refresh token stored by supabase-js) and access
// tokens refresh silently, so reopening the app skips the code screen.
// The session lives in localStorage (durable: survives closing the app,
// a killed process and reopening from the home-screen icon). It is set
// explicitly so no default can ever switch it to a per-tab store.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../config.js';

function durableStorage() {
  try { const k = '__zh_probe'; window.localStorage.setItem(k, '1'); window.localStorage.removeItem(k); return window.localStorage; }
  catch { return undefined; } // storage blocked: supabase-js falls back to memory (browser tab only)
}

export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storageKey: 'zh.auth',
    storage: durableStorage(),
  },
});
