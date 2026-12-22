import { nid, now, clip } from './util.js';

/**
 * Task scheduler: priority, dependencies, concurrency limit and retry.
 * Tasks are persisted in the store, so a restart picks them up again.
 */
export class Scheduler {
  constructor({ store, runner, concurrency = 2, retryDelayMs = 5000 }) {
    this.store = store;
    this.runner = runner;
    this.concurrency = concurrency;
    this.retryDelayMs = retryDelayMs;
    this.timer = null;
    this.running = new Set();
  }

  start() {
    this.timer = setInterval(() => this.tick(), 2000);
    this.timer.unref?.();
    this.tick();
  }

  stop() { clearInterval(this.timer); }

  get tasks() { return this.store.state.tasks; }
  find(id) { return this.tasks.find((t) => t.id === id); }

  changed() {
    this.store.save();
    this.store.emit('event', { t: 'tasks', tasks: this.tasks });
  }

  create({ title, prompt, agent, priority = 5, deps = [], maxAttempts = 2, createdBy = 'bạn', fromGroup = false }) {
    if (!this.store.agent(agent)) throw new Error(`Không có agent @${agent}`);
    for (const d of deps) if (!this.find(d)) throw new Error(`Task phụ thuộc không tồn tại: ${d}`);
    const t = { id: nid().slice(0, 6), title: clip(String(title || prompt), 120), prompt, agent, priority, deps, status: 'pending', attempts: 0, maxAttempts, createdAt: now(), createdBy, fromGroup, result: '', artifacts: [] };
    this.tasks.push(t);
    this.changed();
    queueMicrotask(() => this.tick());
    return t;
  }

  cancel(id) {
    const t = this.find(id);
    if (!t || ['done', 'failed', 'cancelled'].includes(t.status)) return false;
    if (t.status === 'running') this.runner.stop(t.agent);
    t.status = 'cancelled';
    this.changed();
    return true;
  }

  retry(id) {
    const t = this.find(id);
    if (!t || !['failed', 'cancelled', 'blocked'].includes(t.status)) return false;
    t.status = 'pending'; t.attempts = 0; t.retryAt = 0; t.note = '';
    this.changed();
    this.tick();
    return true;
  }

  remove(id) {
    const i = this.tasks.findIndex((t) => t.id === id);
    if (i < 0 || this.tasks[i].status === 'running') return false;
    this.tasks.splice(i, 1);
    this.changed();
    return true;
  }

  /** pick ready tasks and start them */
  tick() {
    let dirty = false;
    for (const t of this.tasks) {
      if (t.status !== 'pending') continue;
      const deps = t.deps.map((d) => this.find(d));
      if (deps.some((d) => !d || ['failed', 'cancelled', 'blocked'].includes(d.status))) { t.status = 'blocked'; t.note = 'Task phụ thuộc đã thất bại hoặc bị hủy'; dirty = true; }
    }
    const ready = this.tasks
      .filter((t) => t.status === 'pending' && (t.retryAt || 0) <= now() && t.deps.every((d) => this.find(d)?.status === 'done'))
      .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt);
    for (const t of ready) {
      if (this.running.size >= this.concurrency) break;
      if (this.runner.isBusy(t.agent) || [...this.running].some((id) => this.find(id)?.agent === t.agent)) continue;
      this.run(t);
      dirty = true;
    }
    if (dirty) this.changed();
  }

  async run(t) {
    this.running.add(t.id);
    t.status = 'running'; t.attempts += 1; t.startedAt = now(); t.note = '';
    this.changed();
    const depText = t.deps.map((d) => this.find(d)).filter(Boolean).map((d) => `Kết quả task ${d.id} (${d.title}):\n${d.result}`).join('\n\n');
    const prompt = depText ? `${t.prompt}\n\n---\nBối cảnh từ các task trước:\n${depText}` : t.prompt;
    this.store.post(t.agent, { role: 'user', who: 'bạn', from: t.fromGroup ? 'group' : 'task', text: t.prompt, taskId: t.id });
    const res = await this.runner.send(t.agent, prompt, { taskId: t.id });
    this.running.delete(t.id);
    if (t.status === 'cancelled') { this.changed(); return; }
    t.finishedAt = now();
    t.result = clip(res.text || '', 4000);
    t.artifacts = res.artifacts || [];
    if (res.error) {
      if (t.attempts < t.maxAttempts) { t.status = 'pending'; t.retryAt = now() + this.retryDelayMs; t.note = `Thử lại sau lỗi: ${clip(res.error, 120)}`; setTimeout(() => this.tick(), this.retryDelayMs + 5).unref?.(); }
      else { t.status = 'failed'; t.note = clip(res.error, 200); }
    } else t.status = 'done';
    if (t.status === 'done' || t.status === 'failed') {
      this.store.post('group', {
        role: 'report', who: t.agent, taskId: t.id,
        text: t.status === 'done' ? `Xong: “${clip(t.title, 80)}”. ${t.artifacts.length ? `Tạo ${t.artifacts.length} artifact.` : 'Không có artifact mới.'}` : `Thất bại: “${clip(t.title, 80)}”. ${t.note}`,
        artifacts: t.artifacts, owner: t.agent
      });
    }
    this.changed();
    this.tick();
  }
}
