import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const nid = () => crypto.randomBytes(6).toString('hex');
export const now = () => Date.now();

export function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

const RESERVED = ['group', 'all', 'everyone'];
export const isAgentName = (n) => typeof n === 'string' && /^[a-z0-9][a-z0-9_-]{1,23}$/.test(n) && !RESERVED.includes(n);
export const isSkillName = (n) => typeof n === 'string' && /^[a-z0-9][a-z0-9-]{1,39}$/.test(n);

export function safeFileName(name) {
  const base = path.basename(String(name).replace(/\\/g, '/'));
  const clean = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '_').slice(0, 200);
  return clean || 'file';
}

/** true when target is base itself or inside base */
export function within(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function writeJsonAtomic(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

export const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.excalidraw': 'application/json; charset=utf-8'
};

export const clip = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

/** list files in a directory (non-recursive), newest first */
export function listDir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const st = fs.statSync(path.join(dir, e.name));
        return { name: e.name, size: st.size, mtime: Math.round(st.mtimeMs) };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

/** The saved form of a message from another claude session wraps the text in a tag that names the sender. */
export function parseInbound(raw) {
  const t = String(raw || '').trim();
  const m = t.match(/<cross-session-message\b([^>]*)>\s*([\s\S]*?)\s*<\/cross-session-message>/);
  if (!m) return { who: undefined, body: t };
  const name = (m[1].match(/from-name="([^"]{1,60})"/) || [])[1];
  return { who: name || undefined, body: m[2] || t };
}
