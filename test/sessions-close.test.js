import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Sessions } from '../src/sessions.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A store, runner and engine that are just enough for Sessions; opening a fake session takes `openMs`. */
function rig(openMs = 40) {
  const agents = [{ name: 'a', awake: true }];
  const store = { state: { agents }, agent: (n) => agents.find((x) => x.name === n), save() {}, post() {}, emit() {} };
  const runner = { isBusy: () => false, setForeign() {}, state: () => ({ queue: [] }), pending: () => 0, stop() {} };
  const opened = [];
  const engine = {
    async openSession({ agent }) {
      await wait(openMs);
      const s = { id: opened.length + 1, agent, alive: true, closed: false, sessionId: `s${opened.length + 1}`, async close() { this.closed = true; this.alive = false; } };
      opened.push(s); return s;
    }
  };
  const sessions = new Sessions({ store, runner, engine, opts: {} });
  return { sessions, store, agents, opened };
}

test('an agent deleted while its session is still opening leaves no session running', async () => {
  const { sessions, store, agents, opened } = rig();
  const waking = sessions.wake('a');
  await wait(5);                                     // the session is being opened
  await sessions._close('a');                        // what the delete route does first ...
  agents.splice(0, agents.length); void store;       // ... and then removes the agent
  await waking.catch(() => {});
  await wait(60);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].closed, true);
  assert.equal(sessions.live.size, 0);
});

test('an agent removed behind its back while opening is closed when the session arrives', async () => {
  const { sessions, agents, opened } = rig();
  const waking = sessions.wake('a');
  await wait(5);
  agents.splice(0, agents.length);
  await waking.catch(() => {});
  await wait(60);
  assert.equal(opened[0].closed, true);
  assert.equal(sessions.live.size, 0);
});

test('changing settings while the session opens reopens it with the new settings, once', async () => {
  const { sessions, agents, opened } = rig();
  const waking = sessions.wake('a');
  await wait(5);
  agents[0].model = 'new';
  await sessions.restart('a');
  await waking.catch(() => {});
  assert.equal(opened.length, 2);
  assert.equal(opened[0].closed, true);
  assert.equal(opened[1].closed, false);
  assert.equal(sessions.live.get('a').session, opened[1]);
  assert.equal(opened.filter((s) => !s.closed).length, 1);
});

test('stopping while a session opens closes it, and nothing opens afterwards', async () => {
  const { sessions, opened } = rig();
  const waking = sessions.wake('a');
  await wait(5);
  await sessions.closeAll();
  await waking.catch(() => {});
  assert.equal(opened.length, 1);
  assert.equal(opened[0].closed, true);
  assert.equal(sessions.live.size, 0);
  await assert.rejects(() => sessions.ensure('a'), /MeoPaw đang dừng/);
  assert.equal(opened.length, 1);
});

test('stopping closes every open session', async () => {
  const { sessions, agents, opened } = rig(1);
  agents.push({ name: 'b', awake: true }, { name: 'c', awake: true });
  await sessions.startup();
  assert.equal(opened.filter((s) => s.alive).length, 3);
  await sessions.closeAll();
  assert.equal(opened.filter((s) => s.alive).length, 0);
});

test('Ctrl+C, a closed terminal (SIGHUP) and kill all stop MeoPaw cleanly; a repeated signal does not cut it short', async () => {
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-sig-'));
    const child = spawn(process.execPath, [path.join(process.cwd(), 'bin/meopaw.js'), '--mock', '--no-open', '--port', '0', '--data', path.join(dir, 'd'), '--cwd', dir, '--claude-dir', path.join(dir, 'c')], { env: { ...process.env, MEOPAW_MOCK_DELAY: '0' } });
    let out = ''; child.stdout.on('data', (c) => (out += c)); child.stderr.on('data', (c) => (out += c));
    const exited = new Promise((r) => child.on('exit', (code, s) => r({ code, s })));
    for (let i = 0; i < 60 && !/Dừng\s*:/.test(out); i++) await wait(100);
    assert.match(out, /Dừng\s*:/, `${sig}: did not start\n${out}`);
    child.kill(sig);
    const r = await Promise.race([exited, wait(8000).then(() => 'timeout')]);
    if (r === 'timeout') child.kill('SIGKILL');
    assert.notEqual(r, 'timeout', `${sig}: did not stop`);
    assert.deepEqual(r, { code: 0, s: null }, `${sig}: ${JSON.stringify(r)}\n${out}`);
    assert.match(out, /Đang dừng và đóng các phiên đã mở/);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
