import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { nid, now, writeJsonAtomic } from './util.js';

/**
 * Local store. Everything lives under one data directory:
 *   state.json            agents, tasks
 *   rooms/<room>.jsonl    message log per room
 *   skills/<name>/        skill library (SKILL.md)
 *   agents/<name>/{uploads,outputs}, group/{uploads,outputs}
 */
export class Store extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = dir;
    this.file = path.join(dir, 'state.json');
    this.state = { version: 1, agents: [], tasks: [] };
    this.rooms = new Map();
    this.timer = null;
    for (const d of ['rooms', 'skills', 'agents', 'group', 'plugins']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    this.load();
  }

  load() {
    try {
      const s = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (s && Array.isArray(s.agents)) this.state = { version: 1, agents: s.agents, tasks: Array.isArray(s.tasks) ? s.tasks : [] };
    } catch { /* first run */ }
    // anything that was running when the process died is not running now
    for (const t of this.state.tasks) if (t.status === 'running') { t.status = 'pending'; t.note = 'Khôi phục sau khi khởi động lại'; }
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 150);
    this.timer.unref?.();
  }

  flush() {
    clearTimeout(this.timer);
    writeJsonAtomic(this.file, this.state);
  }

  agent(name) { return this.state.agents.find((a) => a.name === name); }

  ownerDir(owner) { return owner === 'group' ? path.join(this.dir, 'group') : path.join(this.dir, 'agents', owner); }
  uploadsDir(owner) { const d = path.join(this.ownerDir(owner), 'uploads'); fs.mkdirSync(d, { recursive: true }); return d; }
  outputsDir(owner) { const d = path.join(this.ownerDir(owner), 'outputs'); fs.mkdirSync(d, { recursive: true }); return d; }

  removeAgentData(name) {
    fs.rmSync(path.join(this.dir, 'agents', name), { recursive: true, force: true });
    fs.rmSync(path.join(this.dir, 'rooms', `${name}.jsonl`), { force: true });
    fs.rmSync(path.join(this.dir, 'plugins', name), { recursive: true, force: true });
    this.rooms.delete(name);
  }

  /* ---------- messages ---------- */
  roomFile(room) { return path.join(this.dir, 'rooms', `${room}.jsonl`); }

  messages(room) {
    if (!this.rooms.has(room)) {
      const byId = new Map();
      try {
        for (const line of fs.readFileSync(this.roomFile(room), 'utf8').split('\n')) {
          if (!line.trim()) continue;
          try { const m = JSON.parse(line); if (m.op === 'clear') byId.clear(); else byId.set(m.id, m); } catch { /* skip bad line */ }
        }
      } catch { /* no log yet */ }
      this.rooms.set(room, [...byId.values()]);
    }
    return this.rooms.get(room);
  }

  commit(room, msg) {
    try { fs.appendFileSync(this.roomFile(room), JSON.stringify(msg) + '\n'); } catch { /* disk full etc: keep running */ }
  }

  /** add a message; commit=false for messages still streaming */
  post(room, msg, { commit = true } = {}) {
    const m = { id: nid(), ts: now(), ...msg };
    this.messages(room).push(m);
    if (commit) this.commit(room, m);
    this.emit('event', { t: 'msg', room, msg: m });
    return m;
  }

  patch(room, id, patch, { commit = true } = {}) {
    const m = this.messages(room).find((x) => x.id === id);
    if (!m) return null;
    Object.assign(m, patch);
    if (commit) this.commit(room, m);
    this.emit('event', { t: 'msg_patch', room, id, patch });
    return m;
  }

  clearRoom(room) {
    this.rooms.set(room, []);
    this.commit(room, { op: 'clear', id: '_clear' });
    this.emit('event', { t: 'room_cleared', room });
  }
}
