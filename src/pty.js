import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expandHome, nid, now } from './util.js';
import { isSessionId } from './claude-local.js';

/*
 * Terminal tab: runs the real `claude` program in a pseudo-terminal that MeoPaw owns, so you can
 * type into it from the browser. It can only start `claude` (never an arbitrary command), with
 * arguments built here. A terminal that is already open in another window cannot be taken over.
 * The PTY library is an optional dependency; without it the tab is hidden and the rest still works.
 */

const require = createRequire(import.meta.url);
const SCROLLBACK = 256 * 1024;
const MAX_TERMS = 6;

let ptyMod;
export async function loadPty() {
  if (ptyMod !== undefined) return ptyMod;
  try { ptyMod = await import('@lydell/node-pty'); ptyMod = ptyMod.default?.spawn ? ptyMod.default : ptyMod; } catch { ptyMod = null; }
  return ptyMod;
}

function onPath(name) {
  const exts = process.platform === 'win32' ? ['.exe'] : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const e of exts) {
      const f = path.join(dir, name + e);
      try { if (fs.statSync(f).isFile()) { fs.accessSync(f, fs.constants.X_OK); return f; } } catch { /* next */ }
    }
  }
  return null;
}

/** The `claude` to launch: MEOPAW_CLAUDE_BIN, then PATH, then the copy bundled with the Agent SDK. */
export function findClaude() {
  if (process.env.MEOPAW_CLAUDE_BIN) return process.env.MEOPAW_CLAUDE_BIN;
  const found = onPath('claude');
  if (found) return found;
  const suffixes = process.platform === 'linux' ? ['', '-musl'] : [''];
  for (const s of suffixes) {
    try { return require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${s}/claude${process.platform === 'win32' ? '.exe' : ''}`); } catch { /* next */ }
  }
  return null;
}

export class Terminals {
  constructor({ store, claudeBin, load = loadPty }) {
    this.store = store; this.claudeBin = claudeBin; this.load = load;
    this.items = new Map();
  }

  async available() {
    return { pty: !!(await this.load()), claude: this.bin() };
  }

  bin() { return this.claudeBin || findClaude(); }

  /** an open terminal that already continues this session, if there is one */
  findResume(id) {
    const t = [...this.items.values()].find((x) => x.resume === id && !x.exited);
    return t ? { id: t.id, title: t.title, cwd: t.cwd, resume: t.resume } : null;
  }

  list() {
    return [...this.items.values()].map((t) => ({ id: t.id, title: t.title, cwd: t.cwd, resume: t.resume || '', startedAt: t.startedAt, exited: t.exited }));
  }

  async open({ cwd, resume, cols = 100, rows = 30 }) {
    const pty = await this.load();
    if (!pty) throw new Error('Chưa có thư viện terminal (@lydell/node-pty). Hãy cài lại gói để có tab Terminal.');
    const bin = this.bin();
    if (!bin) throw new Error('Không tìm thấy chương trình claude. Cài Claude Code hoặc đặt biến MEOPAW_CLAUDE_BIN.');
    if (this.items.size >= MAX_TERMS) throw new Error(`Đang mở tối đa ${MAX_TERMS} terminal. Đóng bớt một cái trước.`);
    if (resume && !isSessionId(resume)) throw new Error('Mã phiên không hợp lệ');
    const dir = path.resolve(expandHome(String(cwd || '')));
    try { if (!fs.statSync(dir).isDirectory()) throw 0; } catch { throw new Error(`Thư mục không tồn tại: ${dir}`); }
    const args = resume ? ['--resume', resume] : [];
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
    const p = pty.spawn(bin, args, { name: 'xterm-256color', cols: clampN(cols, 20, 400, 100), rows: clampN(rows, 5, 200, 30), cwd: dir, env });
    const t = { id: nid(), title: resume ? `resume ${resume.slice(0, 8)}` : 'claude', cwd: dir, resume, startedAt: now(), p, buf: '', sockets: new Set(), exited: false };
    this.items.set(t.id, t);
    p.onData((d) => {
      t.buf += d; if (t.buf.length > SCROLLBACK) t.buf = t.buf.slice(-SCROLLBACK);
      const m = JSON.stringify({ t: 'out', d });
      for (const ws of t.sockets) if (ws.readyState === 1) ws.send(m);
    });
    p.onExit((e) => {
      t.exited = true;
      const m = JSON.stringify({ t: 'exit', code: e.exitCode });
      for (const ws of t.sockets) if (ws.readyState === 1) ws.send(m);
      this.store.emit('event', { t: 'terms' });
    });
    this.store.emit('event', { t: 'terms' });
    return { id: t.id, title: t.title, cwd: t.cwd, resume: t.resume };
  }

  attach(id, ws) {
    const t = this.items.get(id);
    if (!t) return false;
    t.sockets.add(ws);
    if (t.buf) ws.send(JSON.stringify({ t: 'out', d: t.buf }));
    if (t.exited) ws.send(JSON.stringify({ t: 'exit', code: 0 }));
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.t === 'in' && typeof m.d === 'string' && m.d.length <= 65536 && !t.exited) t.p.write(m.d);
      else if (m.t === 'resize' && !t.exited) { try { t.p.resize(clampN(m.cols, 20, 400, 100), clampN(m.rows, 5, 200, 30)); } catch { /* exited */ } }
    });
    const drop = () => t.sockets.delete(ws);
    ws.on('close', drop); ws.on('error', drop);
    return true;
  }

  close(id) {
    const t = this.items.get(id);
    if (!t) return false;
    try { t.p.kill(); } catch { /* already gone */ }
    for (const ws of t.sockets) { try { ws.close(); } catch { /* ignore */ } }
    this.items.delete(id);
    this.store.emit('event', { t: 'terms' });
    return true;
  }

  closeAll() { for (const id of [...this.items.keys()]) this.close(id); }
}

const clampN = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d; };
