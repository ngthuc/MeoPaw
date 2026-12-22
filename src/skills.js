import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSkillName } from './util.js';
import { VERSION } from './version.js';

const BUNDLED = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills');

export function parseSkill(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const fm = {};
  let body = String(text);
  if (m) {
    body = m[2].replace(/^\s*\n/, '');
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z_-]+):\s*(.*)$/);
      if (kv) fm[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return { name: fm.name, description: fm.description || '', body };
}

export function skillFile(s) {
  return `---\nname: ${s.name}\ndescription: ${String(s.description).replace(/\r?\n/g, ' ')}\n---\n\n${s.body.replace(/\s+$/, '')}\n`;
}

export class Skills {
  constructor(store) {
    this.dir = path.join(store.dir, 'skills');
    this.plugins = path.join(store.dir, 'plugins');
  }

  /** copy bundled starter skills on the very first run only */
  seed() {
    if (fs.readdirSync(this.dir).length) return;
    try {
      for (const n of fs.readdirSync(BUNDLED)) {
        fs.cpSync(path.join(BUNDLED, n), path.join(this.dir, n), { recursive: true });
      }
    } catch { /* no bundled skills */ }
  }

  list() {
    const out = [];
    for (const e of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !isSkillName(e.name)) continue;
      const s = this.get(e.name);
      if (s) out.push(s);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name) {
    if (!isSkillName(name)) return null;
    try {
      const p = parseSkill(fs.readFileSync(path.join(this.dir, name, 'SKILL.md'), 'utf8'));
      return { name, description: p.description, body: p.body };
    } catch { return null; }
  }

  put(name, description, body) {
    if (!isSkillName(name)) throw new Error('Tên skill chỉ gồm chữ thường không dấu, số và gạch nối, dài 2 đến 40 ký tự.');
    if (!String(description || '').trim()) throw new Error('Cần nhập mô tả để agent biết khi nào dùng skill.');
    fs.mkdirSync(path.join(this.dir, name), { recursive: true });
    fs.writeFileSync(path.join(this.dir, name, 'SKILL.md'), skillFile({ name, description: String(description).trim(), body: String(body || '') }));
    return this.get(name);
  }

  remove(name) {
    if (!isSkillName(name)) return;
    fs.rmSync(path.join(this.dir, name), { recursive: true, force: true });
  }

  /**
   * Build a small local plugin for one agent so its skills load without
   * writing anything into the user's project. Returns the plugin path and
   * the qualified skill names to enable.
   */
  materialize(agent) {
    const root = path.join(this.plugins, agent.name);
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'meopaw', version: VERSION, description: 'Skills quản lý bởi MeoPaw' }));
    const names = [];
    for (const n of agent.skills || []) {
      const src = path.join(this.dir, n);
      if (!isSkillName(n) || !fs.existsSync(path.join(src, 'SKILL.md'))) continue;
      fs.cpSync(src, path.join(root, 'skills', n), { recursive: true });
      names.push(`meopaw:${n}`);
    }
    return { path: root, names };
  }
}
