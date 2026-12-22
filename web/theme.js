'use strict';
/* Display preferences, kept only in this browser: theme and which panels are collapsed.
   Loaded in <head> so the theme is applied before the first paint. */
const PREF_KEY = 'meopaw.ui';
const THEMES = ['system', 'dark', 'light'];
const Prefs = (() => {
  const p = { theme: 'system', side: false, panel: false, list: false, sk: false };
  try { const s = JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); for (const k of Object.keys(p)) if (typeof s[k] === typeof p[k]) p[k] = s[k]; } catch { /* unreadable: use defaults */ }
  if (!THEMES.includes(p.theme)) p.theme = 'system';
  return p;
})();
function savePrefs() { try { localStorage.setItem(PREF_KEY, JSON.stringify(Prefs)); } catch { /* storage blocked */ } }
function applyTheme() {
  const r = document.documentElement;
  if (Prefs.theme === 'system') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', Prefs.theme);
}
applyTheme();
