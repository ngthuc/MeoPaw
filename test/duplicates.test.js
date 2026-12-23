import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startApp, until } from './helpers.js';
import { LocalClaude, pickLive, describeLive } from '../src/claude-local.js';
import { roomList, terminalByName } from '../src/agent-real.js';

const S1 = 'aaaaaaaa-1111-4111-8111-111111111111';   // one conversation, opened in three processes
const S2 = 'bbbbbbbb-2222-4222-8222-222222222222';   // another conversation that has the same name
const FREE = 'cccccccc-3333-4333-8333-333333333333'; // not running anywhere

/** processes that stay alive for the test, so their pids count as running sessions */
async function sleepers(n) {
  const kids = Array.from({ length: n }, () => spawn('sleep', ['60'], { stdio: 'ignore' }));
  await until(() => kids.every((k) => k.pid));
  return { pids: kids.map((k) => k.pid), stop: () => kids.forEach((k) => k.kill()) };
}

async function withRegistry(fn) {
  const kids = await sleepers(4);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-dup-'));
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  const entry = (pid, sessionId, extra = {}) => fs.writeFileSync(path.join(dir, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, cwd: '/home/u/Documents/portal-v3', startedAt: 1000 + pid % 7, version: '2.1.0', kind: 'interactive', entrypoint: 'cli', name: 'approval-manager', status: 'idle', messagingSocketPath: '/tmp/x.sock', ...extra }));
  const [a, b, c, d] = kids.pids;
  entry(a, S1); entry(b, S1); entry(c, S1);       // the same session in three processes
  entry(d, S2, { cwd: '/home/u/other' });         // a different session with the same name
  try { return await fn({ dir, pids: kids.pids }); } finally { kids.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('three processes on one session are one live entry, and a different session with the same name stays separate', () => withRegistry(async ({ dir, pids }) => {
  const live = new LocalClaude({ dir }).live();
  assert.equal(live.length, 2, 'one row per session, not one per process');
  const one = live.find((x) => x.sessionId === S1), other = live.find((x) => x.sessionId === S2);
  assert.equal(one.procs, 3);
  assert.deepEqual(one.pids, pids.slice(0, 3).sort((a, b) => a - b));
  assert.ok(one.pids.includes(one.pid));
  assert.equal(other.procs, 1);
  assert.deepEqual(other.pids, [pids[3]]);
}));

test('the process that can take messages speaks for the session', async () => {
  const kids = await sleepers(2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-dup-'));
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  const w = (pid, extra) => fs.writeFileSync(path.join(dir, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: S1, cwd: '/w', startedAt: 5, name: 'x', ...extra }));
  try {
    w(kids.pids[0], { statusUpdatedAt: 900 });                                              // newer, but cannot be messaged
    w(kids.pids[1], { statusUpdatedAt: 100, messagingSocketPath: '/tmp/y.sock' });
    const [x] = new LocalClaude({ dir }).live();
    assert.equal(x.pid, kids.pids[1]); assert.equal(x.canMessage, true); assert.equal(x.procs, 2);
  } finally { kids.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pickLive never guesses between sessions that share a name', () => {
  const mk = (id, name, extra = {}) => ({ sessionId: id, name, own: false, canMessage: true, cwd: '/w/p', ...extra });
  const list = [mk(S1, 'approval-manager'), mk(S2, 'approval-manager'), mk(FREE, 'solo'), mk('dddddddd-4444-4444-8444-444444444444', 'mine', { own: true }), mk('eeeeeeee-5555-4555-8555-555555555555', 'mute', { canMessage: false })];
  assert.equal(pickLive(list, 'solo').one.sessionId, FREE);
  assert.equal(pickLive(list, 'SOLO').one.sessionId, FREE, 'names ignore case');
  const two = pickLive(list, 'approval-manager');
  assert.equal(two.one, null); assert.equal(two.many.length, 2);
  assert.equal(pickLive(list, 'bbbb').one.sessionId, S2, 'the start of a session id picks one');
  assert.equal(pickLive(list, 'aaaaaaaa-1111').one.sessionId, S1);
  assert.deepEqual(pickLive(list, 'nobody'), { one: null, many: [] });
  assert.deepEqual(pickLive(list, ''), { one: null, many: [] });
  assert.equal(pickLive(list, 'mine').one, null, 'a session MeoPaw runs itself is not an outside session');
  assert.equal(pickLive(list, 'mute', { messageable: true }).one, null);
  assert.equal(pickLive(list, 'mute').one.sessionId, 'eeeeeeee-5555-4555-8555-555555555555');
  assert.match(describeLive(list[0]), /^approval-manager \(mã aaaaaaaa, w\/p\)$/);
});

test('agents are told which session is which: by-name lookup refuses to guess, the room list uses ids for shared names', () => withRegistry(async ({ dir }) => {
  const t = await startApp({ claudeDir: dir });
  try {
    assert.throws(() => terminalByName(t.app, 'approval-manager'), (e) => /Có 2 phiên claude tên "approval-manager"/.test(e.message) && e.message.includes('mã aaaaaaaa') && e.message.includes('mã bbbbbbbb'));
    assert.equal(terminalByName(t.app, 'aaaaaaaa').sessionId, S1);
    assert.equal(terminalByName(t.app, 'nobody'), undefined);
    const rooms = roomList(t.app, 'assistant').filter((r) => r.kind === 'terminal');
    assert.deepEqual(rooms.map((r) => r.room).sort(), ['aaaaaaaa', 'bbbbbbbb'], 'a shared name cannot address one session, so the id does');
    assert.ok(rooms.every((r) => r.name === 'approval-manager'));
  } finally { await t.cleanup(); }
}));

test('the group room says which sessions a shared name could mean, and sends nothing', () => withRegistry(async ({ dir }) => {
  const t = await startApp({ claudeDir: dir });
  try {
    const sent = []; t.app.bridge.send = async (x, task) => { sent.push([x.sessionId, task]); };
    await t.call('POST', '/api/rooms/group/send', { text: '@approval-manager làm báo cáo' });
    const sys = () => t.app.store.messages('group').filter((m) => m.role === 'sys');
    await until(() => sys().length >= 1);
    assert.equal(sys().length, 1, 'one message, without the generic hint after it');
    assert.match(sys()[0].text, /Có 2 phiên claude tên @approval-manager/);
    assert.equal(sys()[0].error, true);
    assert.deepEqual(sent, []);
    // the id picks the session
    await t.call('POST', '/api/rooms/group/send', { text: '@bbbbbbbb làm báo cáo' });
    await until(() => sent.length === 1);
    assert.deepEqual(sent, [[S2, 'làm báo cáo']]);
  } finally { await t.cleanup(); }
}));

/** a stand-in for the terminal library: no real process is started */
function fakePty() {
  const spawned = [];
  return { spawned, mod: { spawn: (bin, args) => { const h = { exit: null }; spawned.push({ bin, args, h }); return { pid: 4242, onData() {}, onExit: (fn) => { h.exit = fn; }, write() {}, resize() {}, kill() { h.exit?.({ exitCode: 0 }); } }; } } };
}

test('Resume never starts a second process on a session: it reuses MeoPaw’s terminal and refuses one that runs elsewhere', () => withRegistry(async ({ dir, pids }) => {
  const fp = fakePty();
  const t = await startApp({ claudeDir: dir, claudeBin: '/bin/cat', loadPty: async () => fp.mod });
  try {
    const open = () => t.call('POST', '/api/terminals', { cwd: t.cwd, resume: FREE, cols: 100, rows: 30 });
    const first = await open();
    assert.equal(first.status, 201); assert.equal(fp.spawned.length, 1);
    assert.deepEqual(fp.spawned[0].args, ['--resume', FREE]);
    for (let i = 0; i < 3; i++) {               // clicking again and again
      const again = await open();
      assert.equal(again.status, 200); assert.equal(again.json.reused, true); assert.equal(again.json.id, first.json.id);
    }
    assert.equal(fp.spawned.length, 1, 'still one process');
    assert.equal((await t.call('GET', '/api/terminals')).json.items.length, 1);
    // once it is closed, the session can be continued again
    assert.equal((await t.call('DELETE', `/api/terminals/${first.json.id}`)).status, 200);
    assert.equal((await open()).status, 201); assert.equal(fp.spawned.length, 2);
    // a session that runs in another terminal is not opened a second time
    const busy = await t.call('POST', '/api/terminals', { cwd: t.cwd, resume: S1 });
    assert.equal(busy.status, 409);
    assert.match(busy.json.error, /đang chạy ở một terminal khác/);
    assert.ok(pids.slice(0, 3).some((p) => busy.json.error.includes(String(p))), 'it names the pids');
    assert.equal(fp.spawned.length, 2);
    // a new conversation (no resume) is always allowed
    assert.equal((await t.call('POST', '/api/terminals', { cwd: t.cwd })).status, 201);
  } finally { await t.cleanup(); }
}));

/* ---- the web side ---- */
const root = new URL('../', import.meta.url).pathname;
const app = fs.readFileSync(`${root}web/app.js`, 'utf8');

test('avatars carry two letters taken from the name', () => {
  const src = app.match(/const initials = [\s\S]*?\n\};\n/)[0];
  const initials = new Function(`${src}; return initials;`)();
  const cases = { 'approval-manager': 'AM', 'approval-ba': 'AB', 'approval-gateway': 'AG', assistant: 'AS', meopaw: 'ME', x: 'X', 'portal_v3': 'PV', 'đạt-nguyễn': 'ĐN', 'đạt': 'ĐẠ', 'a b c': 'AB', '--x--': 'X', '': '?' };
  for (const [name, want] of Object.entries(cases)) assert.equal(initials(name), want, JSON.stringify(name));
  assert.match(app, /esc\(initials\(n\)\)/, 'the avatar prints them');
  assert.ok(!/esc\(n\[0\]\.toUpperCase\(\)\)/.test(app), 'the one-letter avatar is gone');
});

test('the sidebar and header show how many processes share a session and which one is which', () => {
  assert.match(app, /x\.procs > 1 \? `<span class="chip warn mono" title="\$\{esc\(procsNote\(x\)\)\}">×\$\{x\.procs\}<\/span>`/);
  assert.match(app, /nameCount\(x\.name\) > 1 \? ' · #' \+ esc\(x\.sessionId\.slice\(0, 6\)\)/);
  assert.match(app, /×\$\{x\.procs\} tiến trình/);
  const local = fs.readFileSync(`${root}web/local.js`, 'utf8');
  assert.match(local, /live\.procs > 1/); assert.match(local, /x\.procs > 1/);
});
