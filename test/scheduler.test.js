import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { Scheduler } from '../src/scheduler.js';
import { until } from './helpers.js';

function setup({ concurrency = 2, fail = () => false, delay = 10 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-sched-'));
  const store = new Store(dir);
  for (const n of ['aa', 'bb', 'cc']) store.state.agents.push({ name: n, role: '', model: 'default', perm: 'default', cwd: dir, system: '', skills: [], dirs: [] });
  const order = [], busy = new Set();
  let peak = 0, current = 0;
  const runner = {
    isBusy: (n) => busy.has(n), stop() {},
    async send(agent, prompt) {
      busy.add(agent); current++; peak = Math.max(peak, current); order.push(prompt.split('\n')[0]);
      await new Promise((r) => setTimeout(r, delay));
      busy.delete(agent); current--;
      return fail(prompt) ? { text: '', artifacts: [], error: 'boom' } : { text: `ok ${prompt.split('\n')[0]}`, artifacts: [] };
    }
  };
  const sch = new Scheduler({ store, runner, concurrency, retryDelayMs: 10 });
  return { store, sch, order, peak: () => peak, dir };
}

test('priority and dependency order', async () => {
  const { sch, order } = setup({ concurrency: 1 });
  const a = sch.create({ title: 'a', prompt: 'A', agent: 'aa', priority: 1 });
  const b = sch.create({ title: 'b', prompt: 'B', agent: 'aa', priority: 9, deps: [a.id] });
  const c = sch.create({ title: 'c', prompt: 'C', agent: 'aa', priority: 5 });
  await until(() => [a, b, c].every((t) => t.status === 'done'));
  assert.deepEqual(order, ['C', 'A', 'B'].map((x) => x)); // c outranks a; b waits for a
});

test('concurrency limit and one task per agent', async () => {
  const { sch, peak } = setup({ concurrency: 2, delay: 40 });
  const ts = ['aa', 'aa', 'bb', 'cc'].map((agent, i) => sch.create({ title: `t${i}`, prompt: `T${i}`, agent }));
  await until(() => ts.every((t) => t.status === 'done'));
  assert.ok(peak() <= 2);
});

test('retry then fail, dependants get blocked', async () => {
  const { sch } = setup({ fail: (p) => p.startsWith('BAD') });
  const bad = sch.create({ title: 'bad', prompt: 'BAD', agent: 'aa', maxAttempts: 2 });
  const child = sch.create({ title: 'child', prompt: 'CHILD', agent: 'bb', deps: [bad.id] });
  await until(() => bad.status === 'failed');
  assert.equal(bad.attempts, 2);
  await until(() => child.status === 'blocked');
  assert.equal(sch.retry(child.id), true);
});

test('rejects unknown agent and unknown dependency', () => {
  const { sch } = setup();
  assert.throws(() => sch.create({ title: 'x', prompt: 'x', agent: 'zz' }), /@zz/);
  assert.throws(() => sch.create({ title: 'x', prompt: 'x', agent: 'aa', deps: ['nope'] }), /không tồn tại/);
});

test('cancel a pending task', () => {
  const { sch } = setup();
  const t = sch.create({ title: 'x', prompt: 'x', agent: 'aa', deps: [sch.create({ title: 'y', prompt: 'y', agent: 'bb', priority: 0 }).id] });
  assert.equal(sch.cancel(t.id), true);
  assert.equal(t.status, 'cancelled');
});
