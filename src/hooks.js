import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { clip, nid, now, writeJsonAtomic } from './util.js';

/*
 * Live feed from Claude Code sessions running outside MeoPaw, through Claude Code hooks.
 *
 * Hooks are opt-in: `meopaw hooks install` adds hooks to a Claude Code settings file. Each one runs a tiny
 * relay (hook-relay.js, copied to <data dir>/hook-relay.mjs) that posts to this server with a dedicated token
 * (not the web UI token), and stays silent when MeoPaw is not running. Events are kept in memory only.
 * Older installs used plain HTTP hooks; those still work, but Claude Code reports an error on every tool call
 * while MeoPaw is stopped. `meopaw reload` moves them to the relay.
 */

export const HOOK_PATH = '/api/hook';
export const HOOK_HEADER = 'X-MeoPaw-Hook-Token';
export const HOOK_EVENTS = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SubagentStop', 'TaskCreated', 'TaskCompleted', 'PermissionRequest'];
const MAX_PER_SESSION = 200;
const MAX_SESSIONS = 50;
const HOLD_MS = 20000;

export function loadHookToken(dataDir) {
  const file = path.join(dataDir, 'hook-token');
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (/^[a-f0-9]{48}$/.test(t)) return t;
  } catch { /* create below */ }
  const t = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, t + '\n', { mode: 0o600 });
  return t;
}

/** One-line description of what a tool call does, for the feed. */
export function summarizeTool(tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  const v = i.command || i.file_path || i.path || i.pattern || i.url || i.query || i.prompt || i.description || '';
  return clip(String(v).replace(/\s+/g, ' '), 160);
}

export class HookHub {
  constructor({ store, token, hasViewers = () => true, holdMs = HOLD_MS }) {
    this.store = store; this.token = token; this.hasViewers = hasViewers; this.holdMs = holdMs;
    this.sessions = new Map();   // sessionId -> { events: [], lastSeen }
    this.approvals = new Set();  // sessionIds (or '*') where remote approval is on
    this.pending = new Map();    // id -> { sessionId, resolve, timer, tool, summary }
    this.received = 0;
    this.tap = null;             // (ev, body) => void, called for every accepted event
  }

  tokenOk(t) {
    const a = Buffer.from(String(t || '')), b = Buffer.from(this.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  events(sessionId) { return this.sessions.get(sessionId)?.events || []; }
  seen() { return [...this.sessions.entries()].map(([sessionId, s]) => ({ sessionId, lastSeen: s.lastSeen, count: s.events.length })); }
  approvalsOn(sessionId) { return this.approvals.has('*') || this.approvals.has(sessionId); }
  listPending() { return [...this.pending.entries()].map(([id, p]) => ({ id, sessionId: p.sessionId, tool: p.tool, summary: p.summary, ts: p.ts })); }

  setApprovals(sessionId, on) {
    if (on) this.approvals.add(sessionId); else this.approvals.delete(sessionId);
    if (!on) for (const [id, p] of this.pending) if (p.sessionId === sessionId || sessionId === '*') this.decide(id, null);
    this.store.emit('event', { t: 'hook_settings', approvals: [...this.approvals] });
  }

  /** Handle one hook payload. Returns the response body for Claude Code (a promise for held approvals). */
  handle(body) {
    const sessionId = typeof body?.session_id === 'string' ? body.session_id.slice(0, 100) : '';
    const event = typeof body?.hook_event_name === 'string' ? body.hook_event_name.slice(0, 40) : '';
    if (!sessionId || !HOOK_EVENTS.includes(event)) return null;
    this.received++;
    let s = this.sessions.get(sessionId);
    if (!s) {
      if (this.sessions.size >= MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value);
      s = { events: [], lastSeen: 0 };
      this.sessions.set(sessionId, s);
    }
    const tool = typeof body.tool_name === 'string' ? body.tool_name.slice(0, 80) : '';
    const ev = { ts: now(), sessionId, event, tool, cwd: clip(String(body.cwd || ''), 300), summary: '' };
    if (tool) ev.summary = summarizeTool(tool, body.tool_input);
    else if (event === 'UserPromptSubmit') ev.summary = clip(String(body.prompt || ''), 200);
    else if (event === 'Notification') ev.summary = clip(String(body.message || body.notification_type || ''), 200);
    else if (event === 'Stop') ev.summary = clip(String(body.last_assistant_message || ''), 200);
    else if (event === 'TaskCreated' || event === 'TaskCompleted') ev.summary = clip(String(body.task_subject || ''), 200);
    s.lastSeen = ev.ts;
    s.events.push(ev);
    if (s.events.length > MAX_PER_SESSION) s.events.splice(0, s.events.length - MAX_PER_SESSION);
    this.store.emit('event', { t: 'hook', ev });
    try { this.tap?.(ev, body); } catch { /* a listener must never break hook handling */ }

    if (event === 'PermissionRequest' && this.approvalsOn(sessionId) && this.hasViewers()) return this._hold(sessionId, tool, ev.summary);
    return null;
  }

  _hold(sessionId, tool, summary) {
    const id = nid();
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.decide(id, null), this.holdMs);
      timer.unref?.();
      this.pending.set(id, { sessionId, tool, summary, resolve, timer, ts: now() });
      this.store.emit('event', { t: 'perm', perm: { id, sessionId, tool, summary, ts: now() } });
    });
  }

  /** allow: true | false, or null to leave the decision to the terminal prompt. */
  decide(id, allow) {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(id);
    this.store.emit('event', { t: 'perm_done', id, sessionId: p.sessionId, allow });
    if (allow === null) return p.resolve(null), true;
    const decision = allow ? { behavior: 'allow' } : { behavior: 'deny', message: 'Bị từ chối từ giao diện MeoPaw' };
    p.resolve({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
    return true;
  }

  stop() { for (const id of [...this.pending.keys()]) this.decide(id, null); }
}

/* ---------- settings file management (used by `meopaw hooks ...`) ---------- */

export const RELAY_FILE = 'hook-relay.mjs';
const quote = (p) => `"${String(p).replace(/"/g, '')}"`;

/** Copies the relay next to the hook token and returns its path. Safe to call again. */
export function ensureRelay(dataDir) {
  loadHookToken(dataDir);   // the relay reads the token from this folder
  const src = fs.readFileSync(new URL('./hook-relay.js', import.meta.url));
  const dest = path.join(dataDir, RELAY_FILE);
  let same = false;
  try { same = fs.readFileSync(dest).equals(src); } catch { /* not there yet */ }
  if (!same) fs.writeFileSync(dest, src, { mode: 0o644 });
  return dest;
}

/** With `relay`, hooks run the relay (quiet when MeoPaw is stopped). Without it, plain HTTP hooks. */
export function buildHooks({ port, token, relay, node = process.execPath }) {
  const url = `http://127.0.0.1:${port}${HOOK_PATH}`;
  const hooks = {};
  for (const ev of HOOK_EVENTS) {
    const timeout = ev === 'PermissionRequest' ? Math.ceil(HOLD_MS / 1000) + 5 : 5;
    const handler = relay
      ? { type: 'command', command: `${quote(node)} ${quote(relay)} ${port} ${timeout - 1}`, timeout }
      : { type: 'http', url, headers: { [HOOK_HEADER]: token }, timeout };
    hooks[ev] = [{ hooks: [handler] }];
  }
  return hooks;
}

const isHttp = (h) => h && h.type === 'http' && typeof h.url === 'string' && h.url.includes(HOOK_PATH) && h.headers && HOOK_HEADER in h.headers;
const isRelay = (h) => h && h.type === 'command' && typeof h.command === 'string' && h.command.includes(RELAY_FILE);
const isOurs = (h) => isHttp(h) || isRelay(h);

function stripOurs(hooks) {
  const out = {};
  for (const [ev, groups] of Object.entries(hooks || {})) {
    if (!Array.isArray(groups)) { out[ev] = groups; continue; }
    const kept = groups.map((g) => (g && Array.isArray(g.hooks) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h)) } : g)).filter((g) => !(g && Array.isArray(g.hooks) && g.hooks.length === 0));
    if (kept.length) out[ev] = kept;
  }
  return out;
}

function readSettings(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return {}; throw new Error(`Không đọc được ${file}: ${e.message}`); }
}

export function hooksInstalled(file) {
  try {
    const s = readSettings(file);
    return HOOK_EVENTS.filter((ev) => (s.hooks?.[ev] || []).some((g) => (g.hooks || []).some(isOurs)));
  } catch { return []; }
}

/** Ports our hooks in this file point at (normally one). Empty when none are installed. */
export function hooksPorts(file) {
  try {
    const s = readSettings(file);
    const ports = new Set();
    for (const ev of HOOK_EVENTS) for (const g of s.hooks?.[ev] || []) for (const h of g.hooks || []) {
      if (!isOurs(h)) continue;
      try { ports.add(isRelay(h) ? Number(h.command.match(/hook-relay\.mjs"?\s+(\d+)/)[1]) : Number(new URL(h.url).port)); } catch { /* no port in it */ }
    }
    return [...ports];
  } catch { return []; }
}

/** 'relay', 'http', 'mixed', or null when none are installed in this file. */
export function hooksKind(file) {
  try {
    const s = readSettings(file); let http = 0, relay = 0;
    for (const ev of HOOK_EVENTS) for (const g of s.hooks?.[ev] || []) for (const h of g.hooks || []) { if (isHttp(h)) http++; else if (isRelay(h)) relay++; }
    return http && relay ? 'mixed' : http ? 'http' : relay ? 'relay' : null;
  } catch { return null; }
}

/**
 * Points the hooks that are already installed in these files at `port`. Files without MeoPaw hooks
 * are left alone. Returns what changed, as [{ file, from: [ports], to }].
 */
export function syncHooks(files, { port, token, dataDir }) {
  const changed = [];
  for (const file of files) {
    if (!hooksInstalled(file).length) continue;
    const from = hooksPorts(file);
    const modern = !dataDir || hooksKind(file) === 'relay';   // with a data dir, old HTTP hooks are moved to the relay too
    if (modern && from.length === 1 && from[0] === port && hooksInstalled(file).length === HOOK_EVENTS.length) continue;
    uninstallHooks(file);
    installHooks(file, { port, token, dataDir });
    changed.push({ file, from, to: port });
  }
  return changed;
}

export function installHooks(file, { port, token, dataDir }) {
  const s = readSettings(file);
  if (s === null || typeof s !== 'object' || Array.isArray(s)) throw new Error(`${file} không phải một đối tượng JSON`);
  if (fs.existsSync(file) && !fs.existsSync(file + '.meopaw-backup')) fs.copyFileSync(file, file + '.meopaw-backup');
  const base = stripOurs(s.hooks);
  const add = buildHooks({ port, token, relay: dataDir ? ensureRelay(dataDir) : null });
  for (const [ev, groups] of Object.entries(add)) base[ev] = [...(base[ev] || []), ...groups];
  s.hooks = base;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomic(file, s);
  return HOOK_EVENTS.length;
}

export function uninstallHooks(file) {
  if (!fs.existsSync(file)) return 0;
  const s = readSettings(file);
  const before = hooksInstalled(file).length;
  if (!before) return 0;
  const rest = stripOurs(s.hooks);
  if (Object.keys(rest).length) s.hooks = rest; else delete s.hooks;
  writeJsonAtomic(file, s);
  return before;
}
