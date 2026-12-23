import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clip, parseInbound } from './util.js';

/*
 * Read-only view of the Claude Code sessions and task lists on this machine.
 *
 * Claude Code keeps a registry of live sessions in <config>/sessions/<pid>.json and each
 * session's task list in <config>/tasks/<id>/<n>.json. These formats are internal and not
 * documented, so everything here is parsed defensively and anything unexpected is skipped.
 * Files that are not plain .json (for example the *.key files next to the registry entries
 * hold credentials) are never opened.
 */

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const STATUS = new Set(['pending', 'in_progress', 'completed']);

export const isSessionId = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);

export function defaultClaudeDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readJson(file, maxBytes = 256 * 1024) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > maxBytes) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

const str = (v, n = 200) => (typeof v === 'string' ? clip(v, n) : '');
const num = (v) => (Number.isFinite(v) ? v : 0);

export class LocalClaude {
  constructor({ dir, listSessions, getSessionMessages, isOwn = () => false, hide = () => false } = {}) {
    this.dir = dir || defaultClaudeDir();
    this._list = listSessions;
    this._messages = getSessionMessages;
    this.isOwn = isOwn;
    this.hide = hide;
  }

  /**
   * Sessions currently running on this machine (process still alive). One entry per session: when
   * several processes have the same session open (e.g. `claude --resume <id>` started more than once)
   * they share one entry that says how many there are, instead of showing the same room again and again.
   */
  live() {
    const root = path.join(this.dir, 'sessions');
    let names;
    try { names = fs.readdirSync(root); } catch { return []; }
    const all = [];
    for (const f of names) {
      if (!/^[0-9]+\.json$/.test(f)) continue; // skips *.key and anything else
      const d = readJson(path.join(root, f));
      if (!d || !isSessionId(d.sessionId) || !pidAlive(d.pid)) continue;
      const cwd = str(d.cwd, 500);
      if (this.hide(cwd, d)) continue;
      all.push({
        sessionId: d.sessionId,
        pid: d.pid,
        name: str(d.name, 80) || d.sessionId.slice(0, 8),
        cwd,
        status: str(d.status, 20) || 'unknown',
        statusUpdatedAt: num(d.statusUpdatedAt),
        startedAt: num(d.startedAt),
        kind: str(d.kind, 30),
        entrypoint: str(d.entrypoint, 30),
        version: str(d.version, 30),
        canMessage: typeof d.messagingSocketPath === 'string' && d.messagingSocketPath.length > 0,
        own: !!this.isOwn(d.sessionId)
      });
    }
    const bySession = new Map();
    for (const x of all) { const l = bySession.get(x.sessionId); if (l) l.push(x); else bySession.set(x.sessionId, [x]); }
    const out = [];
    for (const group of bySession.values()) {
      // the process that can take messages and was active last speaks for the session
      group.sort((a, b) => Number(b.canMessage) - Number(a.canMessage) || b.statusUpdatedAt - a.statusUpdatedAt || b.startedAt - a.startedAt);
      out.push({ ...group[0], procs: group.length, pids: group.map((g) => g.pid).sort((a, b) => a - b) });
    }
    out.sort((a, b) => b.startedAt - a.startedAt);
    return out;
  }

  /** Task lists on disk: one folder per task-list id, normally the session id. */
  taskLists() {
    const root = path.join(this.dir, 'tasks');
    let names;
    try { names = fs.readdirSync(root); } catch { return []; }
    const out = [];
    for (const id of names) {
      if (!ID_RE.test(id)) continue;
      try {
        const dir = path.join(root, id);
        if (!fs.statSync(dir).isDirectory()) continue;
        const files = fs.readdirSync(dir).filter((f) => /^[0-9]+\.json$/.test(f));
        if (!files.length) continue;
        const mtime = Math.max(...files.map((f) => fs.statSync(path.join(dir, f)).mtimeMs));
        out.push({ id, count: files.length, mtime: Math.round(mtime) });
      } catch { /* ignore */ }
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  tasks(listId) {
    if (!ID_RE.test(String(listId))) return [];
    const dir = path.join(this.dir, 'tasks', listId);
    let files;
    try { files = fs.readdirSync(dir).filter((f) => /^[0-9]+\.json$/.test(f)); } catch { return []; }
    const list = [];
    for (const f of files.slice(0, 500)) {
      const d = readJson(path.join(dir, f));
      if (!d || d.status === 'deleted') continue;
      list.push({
        id: str(String(d.id ?? f.replace('.json', '')), 20),
        subject: str(d.subject, 200),
        description: str(d.description, 2000),
        activeForm: str(d.activeForm, 200),
        status: STATUS.has(d.status) ? d.status : 'pending',
        owner: str(d.owner, 80),
        blocks: Array.isArray(d.blocks) ? d.blocks.map(String).slice(0, 50) : [],
        blockedBy: Array.isArray(d.blockedBy) ? d.blockedBy.map(String).slice(0, 50) : []
      });
    }
    return list.sort((a, b) => Number(a.id) - Number(b.id));
  }

  /** Sessions that are no longer running, newest first (needs the Agent SDK). */
  async past({ limit = 30, dir } = {}) {
    if (!this._list) return [];
    const live = new Set(this.live().map((s) => s.sessionId));
    const rows = await this._list({ limit: Math.min(Math.max(limit, 1), 100) + live.size, ...(dir ? { dir } : {}) });
    return rows.filter((r) => !live.has(r.sessionId)).slice(0, limit).map((r) => ({
      sessionId: r.sessionId,
      title: str(r.customTitle || r.summary || r.firstPrompt, 160),
      firstPrompt: str(r.firstPrompt, 200),
      cwd: str(r.cwd, 500),
      gitBranch: str(r.gitBranch, 100),
      lastModified: num(r.lastModified)
    }));
  }

  /** Readable text of a stored session, trimmed. */
  async transcript(sessionId, { limit = 60 } = {}) {
    if (!this._messages || !isSessionId(sessionId)) return [];
    const msgs = await this._messages(sessionId, { limit: 400 });
    const out = [];
    for (const m of msgs) {
      const c = m?.message?.content;
      let text = '';
      if (typeof c === 'string') text = c;
      else if (Array.isArray(c)) text = c.map((b) => (b?.type === 'text' ? b.text : b?.type === 'tool_use' ? `[${b.name}]` : '')).filter(Boolean).join('\n');
      text = text.trim();
      if (!text || (m.type !== 'user' && m.type !== 'assistant')) continue;
      if (m.type === 'user' && text.includes('<cross-session-message')) { const { who, body } = parseInbound(text); out.push({ role: 'peer', who, text: clip(body, 4000) }); continue; }
      out.push({ role: m.type, text: clip(text, 4000) });
    }
    return out.slice(-limit);
  }
}

/**
 * Find the live session a name (or the start of a session id) points to, outside MeoPaw.
 * Several different sessions can share a name, so this never guesses between them:
 * `one` is set only when exactly one session matches, `many` lists them otherwise.
 */
export function pickLive(list, name, { messageable = false } = {}) {
  const n = String(name || '').trim().toLowerCase();
  const pool = list.filter((x) => !x.own && (!messageable || x.canMessage));
  if (!n) return { one: null, many: [] };
  let hit = pool.filter((x) => x.name.toLowerCase() === n);
  if (!hit.length) hit = pool.filter((x) => x.sessionId.toLowerCase().startsWith(n));
  return hit.length === 1 ? { one: hit[0], many: [] } : { one: null, many: hit };
}

/** "approval-manager (mã baeabc70, ~/portal-v3)" for the lists in error messages */
export function describeLive(x) {
  return `${x.name} (mã ${x.sessionId.slice(0, 8)}, ${String(x.cwd || '').split('/').filter(Boolean).slice(-2).join('/') || '?'})`;
}
