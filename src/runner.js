import { nid, listDir, clip } from './util.js';

/**
 * Runs one turn at a time per agent, queues the rest, tracks approvals.
 * The actual engine (real SDK or mock) is injected.
 */
export class Runner {
  constructor(store, engine, opts) {
    this.store = store;
    this.engine = engine;
    this.opts = opts;
    this.live = new Map();      // agent -> { abort, queue: [], busy }
    this.approvals = new Map(); // id -> { agent, room, msgId, resolve }
    this.sessions = null;       // wake and sleep, set by the server
  }

  state(name) {
    if (!this.live.has(name)) this.live.set(name, { abort: null, queue: [], busy: false, foreign: false });
    return this.live.get(name);
  }

  isBusy(name) { const s = this.state(name); return s.busy || s.foreign; }
  status(name) { return this.isBusy(name) ? 'working' : 'idle'; }
  active() { return [...this.live.values()].filter((s) => s.busy || s.foreign).length; }

  /** another claude session started a turn in this agent by messaging it */
  setForeign(name, on) {
    const st = this.state(name);
    st.foreign = !!on;
    this.emitStatus(name);
    if (!on && st.queue.length && !st.busy) this.drain(name);
  }

  pending(name) { let n = 0; for (const a of this.approvals.values()) if (a.agent === name) n++; return n; }
  emitPending(name) { this.store.emit('event', { t: 'pending', agent: name, count: this.pending(name) }); }

  emitStatus(name) { this.store.emit('event', { t: 'status', agent: name, status: this.status(name), queued: this.state(name).queue.length, awake: this.sessions ? this.sessions.isAwake(name) : true }); }

  /** queue a prompt for an agent; resolves with { text, artifacts, error } */
  send(name, prompt, ctx = {}) {
    return new Promise((resolve) => {
      const st = this.state(name);
      st.queue.push({ prompt, ctx, resolve });
      if (st.busy || st.foreign) {
        this.store.post(name, { role: 'sys', text: 'Agent đang bận, yêu cầu đã xếp hàng' });
        this.emitStatus(name);
      } else this.drain(name);
    });
  }

  async drain(name) {
    const st = this.state(name);
    if (st.busy || st.foreign) return;
    st.busy = true;
    try {
      while (st.queue.length) {
        const job = st.queue.shift();
        const agent = this.store.agent(name);
        if (!agent) { job.resolve({ text: '', artifacts: [], error: 'Agent không còn tồn tại' }); continue; }
        st.abort = new AbortController();
        this.emitStatus(name);
        const before = new Map(listDir(this.store.outputsDir(name)).map((f) => [f.name, f.mtime]));
        let result;
        try {
          const session = this.sessions ? await this.sessions.ensure(name) : null;
          result = session
            ? await session.run({ prompt: job.prompt, abort: st.abort })
            : await this.engine.runTurn({ runner: this, store: this.store, agent, prompt: job.prompt, room: name, abort: st.abort, opts: this.opts, ctx: job.ctx });
        } catch (e) {
          result = { text: '', error: e?.name === 'AbortError' ? 'Đã dừng' : String(e?.message || e) };
        }
        const stopped = st.abort.signal.aborted;
        const after = listDir(this.store.outputsDir(name));
        const artifacts = after.filter((f) => before.get(f.name) !== f.mtime).map((f) => f.name);
        if (artifacts.length) this.store.emit('event', { t: 'files', room: name });
        if (stopped) this.store.post(name, { role: 'sys', text: 'Đã dừng' });
        else if (result.error) this.store.post(name, { role: 'sys', text: `Lỗi: ${clip(result.error, 400)}`, error: true });
        if (result.sessionId && result.sessionId !== agent.sessionId) { agent.sessionId = result.sessionId; this.store.save(); }
        st.abort = null;
        this.sessions?.touch(name);
        job.resolve({ text: result.text || '', artifacts, error: stopped ? 'Đã dừng' : result.error });
      }
    } finally {
      st.busy = false;
      this.emitStatus(name);
    }
  }

  stop(name) {
    const st = this.state(name);
    for (const j of st.queue.splice(0)) j.resolve({ text: '', artifacts: [], error: 'Đã dừng' });
    for (const [id, a] of this.approvals) if (a.agent === name) this.decide(id, false, 'Đã dừng');
    st.abort?.abort();
    if (st.foreign) this.sessions?.interrupt(name);
    return st.busy || st.foreign;
  }

  /** ask the user to allow a tool call; resolves true/false */
  ask(agent, room, tool, summary, signal) {
    return new Promise((resolve) => {
      const id = nid();
      const msg = this.store.post(room, { role: 'approval', approvalId: id, tool, summary, state: 'ask' }, { commit: false });
      this.approvals.set(id, { agent, room, msgId: msg.id, resolve });
      this.emitPending(agent);
      signal?.addEventListener('abort', () => this.decide(id, false, 'Đã dừng'), { once: true });
    });
  }

  decide(id, allow, note) {
    const a = this.approvals.get(id);
    if (!a) return false;
    this.approvals.delete(id);
    this.emitPending(a.agent);
    this.store.patch(a.room, a.msgId, { state: allow ? 'allowed' : 'denied', note }, { commit: true });
    a.resolve(!!allow);
    return true;
  }
}
