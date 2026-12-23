import { now, clip } from './util.js';

/**
 * Wake and sleep for agents.
 *
 * An agent is awake when it has a claude session open under its own name, so the claude program in any
 * terminal on this machine can message it. Sleeping closes that process but keeps everything else: the
 * configuration, the chat log, tasks, skills, files and the conversation (it resumes when woken).
 * `agent.awake` is the saved wish; the process itself only exists while MeoPaw runs.
 */
export class Sessions {
  constructor({ store, runner, engine, opts }) {
    this.store = store;
    this.runner = runner;
    this.engine = engine;
    this.opts = opts;
    this.real = typeof engine.openSession === 'function';
    this.live = new Map();      // agent -> { session, lastActive }
    this.opening = new Map();   // agent -> Promise
    this.restartAfter = new Set();
    this.stopped = false;       // set when MeoPaw is stopping: nothing may open or stay open after that
    this.timer = null;
    this.onChange = null;
  }

  isAwake(name) { const a = this.store.agent(name); return !!a && a.awake !== false; }
  isLive(name) { return this.real ? !!this.live.get(name)?.session.alive : this.isAwake(name); }
  pid(name) { return this.live.get(name)?.session.pid || 0; }
  liveIds() { return new Set([...this.live.values()].map((l) => l.session.sessionId).filter(Boolean)); }
  changed() { this.onChange?.(); }
  sys(name, text, error) { this.store.post(name, { role: 'sys', text, ...(error ? { error: true } : {}) }); }

  touch(name) {
    const l = this.live.get(name);
    if (l) l.lastActive = now();
    if (this.restartAfter.has(name) && !this.runner.isBusy(name)) { this.restartAfter.delete(name); this.restart(name).catch(() => {}); }
  }

  /** the open session of an agent, waking the agent first if it was asleep; null with the mock engine */
  async ensure(name) {
    const a = this.store.agent(name);
    if (!a) return null;
    if (a.awake === false) { a.awake = true; this.store.save(); this.changed(); this.sys(name, `@${name} đã quay lại vì có việc mới`); }
    if (!this.real) return null;
    const session = await this._open(name);
    if (!session) throw new Error('Agent không còn hoạt động hoặc MeoPaw đang dừng');   // never fall back to a one-off process
    return session;
  }

  async _open(name) {
    const cur = this.live.get(name);
    if (cur?.session.alive) return cur.session;
    if (this.opening.has(name)) return this.opening.get(name);
    const a = this.store.agent(name);
    if (!a || this.stopped) return null;
    const p = this.engine.openSession({
      runner: this.runner, store: this.store, agent: a, room: name, opts: this.opts,
      onForeign: (v) => this.runner.setForeign(name, v),
      onEnd: (why) => this._ended(name, why)
    }).then(async (session) => {
      // opening takes a few seconds. If the agent was deleted, or MeoPaw began to stop, in the meantime, nobody
      // will ever close this session, so it is closed here instead of being left running as an orphan.
      if (this.stopped || this.store.agent(name) !== a) { await session.close().catch(() => {}); return null; }
      this.live.set(name, { session, lastActive: now() });
      this.changed();
      return session;
    }).finally(() => this.opening.delete(name));
    this.opening.set(name, p);
    return p;
  }

  _ended(name, why) {
    const l = this.live.get(name);
    if (!l || l.closing) return;
    this.live.delete(name);
    this.sys(name, `Phiên của @${name} đã dừng (${clip(String(why || 'không rõ lý do'), 200)}). Gửi tin để mở lại.`, true);
    this.changed();
  }

  async wake(name) {
    const a = this.store.agent(name);
    if (!a) throw new Error('Không có agent này');
    const was = a.awake === false;
    a.awake = true; this.store.save();
    if (this.real) {
      try { await this._open(name); }
      catch (e) { a.awake = was ? false : true; this.sys(name, `Không gọi lại được @${name}: ${clip(String(e.message || e), 300)}`, true); this.changed(); throw e; }
    }
    if (was) this.sys(name, this.real ? `@${name} đã hoạt động trở lại. Các phiên claude khác nhắn tới tên “${name}” là gặp được.` : `@${name} đã hoạt động trở lại.`);
    this.changed();
  }

  async sleep(name) {
    const a = this.store.agent(name);
    if (!a) throw new Error('Không có agent này');
    this.runner.stop(name);
    a.awake = false; this.store.save();
    await this._close(name);
    this.sys(name, `@${name} đã chuyển sang vắng mặt. Cấu hình, lịch sử, task và tệp vẫn còn; nhắn tin hoặc chọn Đang hoạt động để gọi lại.`);
    this.changed();
  }

  async _close(name) {
    const pending = this.opening.get(name);
    if (pending) await pending.catch(() => {});      // a session that is still opening is closed once it is there
    const l = this.live.get(name);
    if (!l) return;
    l.closing = true;
    this.live.delete(name);
    await l.session.close();
  }

  /** reopen with the current configuration (after a settings change or /clear) */
  async restart(name) {
    if (!this.real || !this.store.agent(name)) return;
    if (this.runner.isBusy(name)) { this.restartAfter.add(name); return; }
    await this._close(name);
    if (this.isAwake(name)) await this._open(name);
    this.changed();
  }

  /** open every agent that was awake when MeoPaw last ran, one after the other */
  async startup() {
    if (!this.real) return;
    for (const a of [...this.store.state.agents]) {
      if (a.awake === false) continue;
      try { await this._open(a.name); } catch (e) { this.sys(a.name, `Không mở được phiên của @${a.name}: ${clip(String(e.message || e), 300)}`, true); }
    }
    this.changed();
  }

  /** with --idle-sleep, put agents to sleep after a quiet while */
  startIdleWatch() {
    const ms = Number(this.opts.idleSleepMin || 0) * 60000;
    if (!ms) return;
    this.timer = setInterval(() => {
      for (const [name, l] of this.live) {
        const quiet = !this.runner.isBusy(name) && !this.runner.state(name).queue.length && !this.runner.pending(name);
        if (quiet && now() - l.lastActive > ms) this.sleep(name).catch(() => {});
      }
    }, 30000);
    this.timer.unref?.();
  }

  interrupt(name) { return this.live.get(name)?.session.interrupt?.(); }

  async closeAll() {
    clearInterval(this.timer);
    this.stopped = true;
    // sessions still opening close themselves when they arrive (see _open); wait for them, but not for ever
    const pending = Promise.allSettled([...this.opening.values()]);
    await Promise.race([pending, new Promise((r) => { const t = setTimeout(r, 8000); t.unref?.(); })]);
    await Promise.all([...this.live.keys()].map((n) => this._close(n).catch(() => {})));
  }
}
