import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { startApp, until } from './helpers.js';
import { LocalClaude } from '../src/claude-local.js';
import { installHooks, uninstallHooks, hooksInstalled, HOOK_EVENTS, hooksPorts, syncHooks } from '../src/hooks.js';
import { loadPty } from '../src/pty.js';
import { TurnRelay, BRIDGE_NAME } from '../src/bridge.js';
import { parseArgs, hooksCli, DEFAULT_PORT } from '../src/cli.js';

const SID = '11111111-1111-4111-8111-111111111111';
const DEAD = '22222222-2222-4222-8222-222222222222';
const OWN = '33333333-3333-4333-8333-333333333333';

function fakeClaudeDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-claude-'));
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  const entry = (pid, sessionId, extra = {}) => fs.writeFileSync(path.join(dir, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, cwd: '/work/demo', startedAt: 1000, version: '2.1.0', kind: 'interactive', entrypoint: 'cli', name: 'demo-1a', status: 'busy', messagingSocketPath: '/tmp/x.sock', ...extra }));
  entry(process.pid, SID);
  entry(999999999, DEAD);                                   // process is gone
  fs.writeFileSync(path.join(dir, 'sessions', `${process.pid}.deadbeef.key`), 'SECRET-DO-NOT-READ');
  fs.writeFileSync(path.join(dir, 'sessions', '5.json'), '{not json');
  fs.mkdirSync(path.join(dir, 'tasks', SID), { recursive: true });
  const t = (n, o) => fs.writeFileSync(path.join(dir, 'tasks', SID, `${n}.json`), JSON.stringify(o));
  t(1, { id: '1', subject: 'Viết test', description: 'chi tiết', status: 'in_progress', blocks: ['2'], blockedBy: [] });
  t(2, { id: '2', subject: 'Chạy test', status: 'weird', blocks: [], blockedBy: ['1'] });
  t(3, { id: '3', subject: 'Đã xóa', status: 'deleted' });
  fs.writeFileSync(path.join(dir, 'tasks', SID, '4.json'), 'garbage');
  fs.writeFileSync(path.join(dir, 'tasks', SID, '.lock'), '');
  return dir;
}

test('LocalClaude: live sessions, tasks, and files it must never read', async () => {
  const dir = fakeClaudeDir();
  const lc = new LocalClaude({ dir, isOwn: (id) => id === OWN });
  const live = lc.live();
  assert.deepEqual(live.map((s) => s.sessionId), [SID]);
  assert.equal(live[0].name, 'demo-1a');
  assert.equal(live[0].canMessage, true);
  const tasks = lc.tasks(SID);
  assert.deepEqual(tasks.map((x) => [x.id, x.status]), [['1', 'in_progress'], ['2', 'pending']]);
  assert.deepEqual(tasks[1].blockedBy, ['1']);
  assert.deepEqual(lc.tasks('../../etc'), []);
  assert.equal(lc.taskLists()[0].id, SID);
  // an empty or missing config dir is not an error
  assert.deepEqual(new LocalClaude({ dir: path.join(dir, 'nope') }).live(), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('API: /api/local needs auth, lists sessions and tasks, never leaks key files', async () => {
  const claudeDir = fakeClaudeDir();
  const t = await startApp({ claudeDir, localDeps: { listSessions: async () => [{ sessionId: SID, summary: 'đang chạy' }, { sessionId: DEAD, summary: 'Đã xong', cwd: '/w', lastModified: 5 }], getSessionMessages: async () => [{ type: 'user', message: { content: 'chào' } }, { type: 'assistant', message: { content: [{ type: 'text', text: 'xin chào' }, { type: 'tool_use', name: 'Bash' }] } }] } });
  try {
    const anon = await fetch(`${t.base}/api/local`);
    assert.equal(anon.status, 401);

    const r = await t.call('GET', '/api/local');
    assert.equal(r.status, 200);
    assert.equal(r.json.live.length, 1);
    assert.equal(r.json.live[0].sessionId, SID);
    assert.ok(!r.text.includes('SECRET-DO-NOT-READ'));
    assert.equal(r.json.taskLists[0].live, true);
    assert.equal(r.json.hooks.installed.user, 0);

    const d = await t.call('GET', `/api/local/sessions/${SID}`);
    assert.equal(d.json.tasks.length, 2);

    const past = await t.call('GET', '/api/local/past');
    assert.deepEqual(past.json.map((x) => x.sessionId), [DEAD]);
    assert.equal(past.json[0].title, 'Đã xong');

    const tr = await t.call('GET', `/api/local/transcript/${DEAD}`);
    assert.deepEqual(tr.json.map((x) => x.text), ['chào', 'xin chào\n[Bash]']);
    assert.equal((await t.call('GET', '/api/local/tasks/..%2F..')).status, 404);
  } finally { await t.cleanup(); fs.rmSync(claudeDir, { recursive: true, force: true }); }
});

test('bridge: forwards a message, keeps the thread in memory, and refuses bad targets', async () => {
  const claudeDir = fakeClaudeDir();
  const t = await startApp({ claudeDir });
  try {
    assert.equal((await t.call('POST', `/api/local/sessions/${SID}/send`, { text: '' })).status, 400);
    assert.equal((await t.call('POST', `/api/local/sessions/${SID}/send`, { text: 'x'.repeat(5000) })).status, 400);
    assert.equal((await t.call('POST', `/api/local/sessions/${DEAD}/send`, { text: 'hi' })).status, 404);

    assert.equal((await t.call('POST', `/api/local/sessions/${SID}/send`, { text: 'làm giúp tôi việc này' })).status, 202);
    const thread = await until(async () => { const r = await t.call('GET', `/api/local/sessions/${SID}`); return r.json.thread.length >= 2 && r.json.thread; });
    assert.deepEqual(thread.map((m) => m.role), ['user', 'peer']);
    assert.match(thread[1].text, /demo-1a/);
    assert.equal((await t.call('GET', '/api/local')).json.live[0].bridged, true);
    assert.equal((await t.call('DELETE', `/api/local/sessions/${SID}`)).status, 200);
    assert.ok(!fs.readdirSync(t.dataDir).some((f) => /bridge.*\.json$/.test(f)), 'threads are not written to disk');

    // a session started by one of MeoPaw's own agents is refused
    t.app.store.state.agents[0].sessionId = SID;
    assert.equal((await t.call('POST', `/api/local/sessions/${SID}/send`, { text: 'hi' })).status, 400);
  } finally { await t.cleanup(); fs.rmSync(claudeDir, { recursive: true, force: true }); }
});

const hookBody = (o) => JSON.stringify({ session_id: SID, cwd: '/work/demo', ...o });
const hookPost = (t, body, token) => fetch(`${t.base}/api/hook`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-MeoPaw-Hook-Token': token } : {}) }, body });

test('hooks: need their own token, record events, ignore unknown ones', async () => {
  const claudeDir = fakeClaudeDir();
  const t = await startApp({ claudeDir });
  try {
    const token = t.app.hooks.token;
    assert.equal((await hookPost(t, hookBody({ hook_event_name: 'PreToolUse' }))).status, 401);
    assert.equal((await hookPost(t, hookBody({ hook_event_name: 'PreToolUse' }), 'wrong')).status, 401);
    // the web token must not work as a hook token
    assert.equal((await hookPost(t, hookBody({ hook_event_name: 'PreToolUse' }), t.srv.token)).status, 401);

    const ok = await hookPost(t, hookBody({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } }), token);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), '');
    await hookPost(t, hookBody({ hook_event_name: 'NotAnEvent' }), token);
    await hookPost(t, hookBody({ hook_event_name: 'UserPromptSubmit', prompt: 'xin chào' }), token);
    await hookPost(t, JSON.stringify({ hook_event_name: 'Stop' }), token);               // no session id

    const ev = (await t.call('GET', `/api/local/sessions/${SID}`)).json.events;
    assert.deepEqual(ev.map((e) => [e.event, e.summary]), [['PreToolUse', 'npm test'], ['UserPromptSubmit', 'xin chào']]);

    // a foreign Host header is refused even with the right token
    const r = await t.raw({ method: 'POST', path: '/api/hook', headers: { Host: 'evil.test', 'Content-Type': 'application/json', 'X-MeoPaw-Hook-Token': token } }, '{}');
    assert.equal(r.status, 403);
    // and GET is not an entry point
    assert.equal((await fetch(`${t.base}/api/hook`, { headers: { 'X-MeoPaw-Hook-Token': token } })).status, 401);
  } finally { await t.cleanup(); fs.rmSync(claudeDir, { recursive: true, force: true }); }
});

test('hooks: permission requests are held for the UI only when approvals are on and someone is watching', async () => {
  const claudeDir = fakeClaudeDir();
  const t = await startApp({ claudeDir, hookHoldMs: 3000 });
  const ws = new WebSocket(`ws://127.0.0.1:${t.port}/ws`, { headers: t.headers });
  try {
    const token = t.app.hooks.token;
    const perm = (cmd) => hookPost(t, hookBody({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: cmd } }), token);
    await new Promise((r) => ws.once('open', r));

    // off by default: answered immediately, terminal keeps the decision
    const off = await perm('ls');
    assert.equal(await off.text(), '');

    await t.call('POST', `/api/local/sessions/${SID}/approvals`, { on: true });
    const held = perm('rm -rf build').then((r) => r.json());
    const pending = await until(async () => { const r = await t.call('GET', '/api/local'); return r.json.hooks.pending[0]; });
    assert.equal(pending.summary, 'rm -rf build');
    assert.equal((await t.call('POST', `/api/perms/${pending.id}`, { allow: true })).status, 200);
    assert.deepEqual((await held).hookSpecificOutput, { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } });

    const held2 = perm('curl x').then((r) => r.json());
    const p2 = await until(async () => (await t.call('GET', '/api/local')).json.hooks.pending[0]);
    await t.call('POST', `/api/perms/${p2.id}`, { allow: false });
    const d2 = (await held2).hookSpecificOutput.decision;
    assert.equal(d2.behavior, 'deny');

    // nobody watching: no hold
    ws.close();
    await until(() => t.app.hooks.hasViewers() === false);
    assert.equal(await (await perm('ls')).text(), '');
    assert.equal((await t.call('POST', '/api/perms/abc', { allow: true })).status, 404);
  } finally { ws.terminate(); await t.cleanup(); fs.rmSync(claudeDir, { recursive: true, force: true }); }
});

test('hooks settings: install keeps other hooks, is idempotent, uninstall removes only ours', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-set-'));
  const file = path.join(dir, 'sub', 'settings.json');
  fs.mkdirSync(path.dirname(file));
  const mine = { theme: 'dark', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }] } };
  fs.writeFileSync(file, JSON.stringify(mine));
  const token = 'a'.repeat(48);
  installHooks(file, { port: 7777, token });
  installHooks(file, { port: 7788, token });                       // re-install moves the port, no duplicates
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.theme, 'dark');
  assert.equal(s.hooks.PreToolUse.length, 2);
  assert.equal(s.hooks.PreToolUse[0].hooks[0].command, 'echo hi');
  assert.equal(s.hooks.PreToolUse[1].hooks[0].url, 'http://127.0.0.1:7788/api/hook');
  assert.equal(hooksInstalled(file).length, HOOK_EVENTS.length);
  assert.ok(fs.existsSync(file + '.meopaw-backup'));
  assert.deepEqual(JSON.parse(fs.readFileSync(file + '.meopaw-backup', 'utf8')), mine);
  assert.equal(uninstallHooks(file), HOOK_EVENTS.length);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), mine);
  assert.equal(uninstallHooks(file), 0);
  // a settings file that is not valid JSON is left alone
  fs.writeFileSync(file, '{oops');
  assert.throws(() => installHooks(file, { port: 1, token }), /Không đọc được/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{oops');
  fs.rmSync(dir, { recursive: true, force: true });
});

const hasPty = !!(await loadPty());

test('terminals: run only the claude program, check the origin, and echo typed input', { skip: !hasPty && 'node-pty not installed' }, async () => {
  const t = await startApp({ claudeBin: '/bin/cat' });
  try {
    assert.equal((await t.call('POST', '/api/terminals', { cwd: '/definitely/not/here' })).status, 400);
    assert.equal((await t.call('POST', '/api/terminals', { cwd: t.cwd, resume: '$(touch /tmp/pwn)' })).status, 400);
    assert.equal((await t.call('POST', '/api/terminals', { cwd: t.cwd }, { Origin: 'http://evil.test' })).status, 403);
    assert.ok([401, 403].includes((await fetch(`${t.base}/api/terminals`, { method: 'POST', body: '{}' })).status));

    const open = await t.call('POST', '/api/terminals', { cwd: t.cwd });
    assert.equal(open.status, 201);
    const id = open.json.id;
    assert.equal((await t.call('GET', '/api/terminals')).json.items.length, 1);

    for (const headers of [{}, { ...t.headers, Origin: 'http://evil.test' }]) {
      const bad = new WebSocket(`ws://127.0.0.1:${t.port}/ws/term/${id}`, { headers });
      const code = await new Promise((r) => { bad.on('unexpected-response', (_q, res) => r(res.statusCode)); bad.on('error', () => r('error')); bad.on('open', () => r('open')); });
      assert.notEqual(code, 'open');
    }

    const ws = new WebSocket(`ws://127.0.0.1:${t.port}/ws/term/${id}`, { headers: t.headers });
    let out = '';
    ws.on('message', (m) => { const j = JSON.parse(String(m)); if (j.t === 'out') out += j.d; });
    await new Promise((r) => ws.once('open', r));
    ws.send(JSON.stringify({ t: 'in', d: 'xin-chao-pty\n' }));
    ws.send(JSON.stringify({ t: 'resize', cols: 120, rows: 40 }));
    await until(() => out.includes('xin-chao-pty'));
    ws.close();

    assert.equal((await t.call('DELETE', `/api/terminals/${id}`)).status, 200);
    assert.equal((await t.call('GET', '/api/terminals')).json.items.length, 0);
  } finally { await t.cleanup(); }
});

test('terminals: without the pty library the API explains instead of crashing', async () => {
  const t = await startApp({ loadPty: async () => null });
  try {
    const r = await t.call('POST', '/api/terminals', { cwd: t.cwd });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /node-pty/);
    assert.equal((await t.call('GET', '/api/terminals')).json.pty, false);
  } finally { await t.cleanup(); }
});

test('vendor assets for the terminal are served from the package, not a CDN', async () => {
  const t = await startApp();
  try {
    for (const f of ['xterm.js', 'xterm.css', 'addon-fit.js']) {
      const r = await t.call('GET', `/vendor/${f}`);
      assert.equal(r.status, 200, f);
      assert.ok(r.text.length > 1000);
    }
    assert.equal((await t.call('GET', '/vendor/evil.js')).status, 404);
    assert.equal((await t.call('GET', '/vendor/../package.json')).status, 404);
  } finally { await t.cleanup(); }
});

test('bridge relay: narration of the forwarding turn is replaced by one status line, only the peer turn is shown', () => {
  const r = new TurnRelay();
  const text = (s) => ({ type: 'assistant', message: { content: [{ type: 'text', text: s }] } });
  const send = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'u1', name: 'SendMessage', input: { to: 'x' } }] } };
  const delivered = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: [{ type: 'text', text: '{"success":true,"message":"ok"}' }] }] } };
  const ok = (origin) => ({ type: 'result', subtype: 'success', ...(origin ? { origin } : {}) });
  assert.deepEqual([send, delivered, text('Đã gửi. Đang chờ phản hồi.')].flatMap((m) => r.feed(m)), []);
  assert.deepEqual(r.feed(ok()), [{ sys: true, text: 'Đã chuyển tin, đang chờ phản hồi' }]);
  r.feed(text('receiver-ack: ping')); r.feed(text('dòng thứ hai'));
  assert.deepEqual(r.feed(ok({ kind: 'peer' })), [{ text: 'receiver-ack: ping' }, { text: 'dòng thứ hai' }]);
  r.feed(text('x'));
  assert.deepEqual(r.feed({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['hỏng'] }), [{ sys: true, error: true, text: 'Lỗi: hỏng' }]);
  assert.deepEqual(r.feed(ok()), []);                       // a turn with nothing to report stays quiet
});

test('sessions started by the bridge itself are not listed', async () => {
  const claudeDir = fakeClaudeDir();
  const t = await startApp({ claudeDir });
  try {
    const bridgeDir = path.join(t.dataDir, 'bridge');
    fs.mkdirSync(bridgeDir, { recursive: true });
    const link = path.join(os.tmpdir(), `meopaw-link-${process.pid}`);
    fs.symlinkSync(bridgeDir, link);                          // the registry may hold either spelling of the path
    fs.writeFileSync(path.join(claudeDir, 'sessions', `${process.ppid}.json`), JSON.stringify({ pid: process.ppid, sessionId: '44444444-4444-4444-8444-444444444444', cwd: link, startedAt: 2000, kind: 'interactive', entrypoint: 'sdk-ts', name: 'Tin nhắn tới x' }));
    const live = (await t.call('GET', '/api/local')).json.live;
    assert.deepEqual(live.map((s) => s.sessionId), [SID]);
    fs.rmSync(link);
  } finally { await t.cleanup(); fs.rmSync(claudeDir, { recursive: true, force: true }); }
});

test('the bridge session has a fixed name and the page tells how to get it trusted', () => {
  assert.equal(BRIDGE_NAME, 'MeoPaw');
  const src = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  assert.match(src, /extraArgs:\s*\{\s*name:\s*BRIDGE_NAME\s*\}/);
  assert.match(fs.readFileSync(new URL('../web/local.js', import.meta.url), 'utf8'), /tin từ phiên tên MeoPaw là của tôi/);
});

test('default port is 9898, --port overrides it and hooks install follows the same default', async () => {
  assert.equal(DEFAULT_PORT, 9898);
  assert.equal(parseArgs([]).port, 9898);
  assert.equal(parseArgs(['--port', '4000']).port, 4000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-port-'));
  const lines = [];
  await hooksCli(['install', '--scope', 'user', '--claude-dir', dir, '--data', dir], (l) => lines.push(l));
  assert.match(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), /hook-relay\.mjs\\" 9898 /);   // the port is an argument of the relay command
  await hooksCli(['install', '--scope', 'user', '--claude-dir', dir, '--data', dir, '--port', '4000'], (l) => lines.push(l));
  const s = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8');
  assert.match(s, /hook-relay\.mjs\\" 4000 /); assert.doesNotMatch(s, /hook-relay\.mjs\\" 9898 /);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('hooks reinstall moves every installed scope to the new port and leaves other hooks alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-move-'));
  const work = path.join(dir, 'work'); fs.mkdirSync(path.join(work, '.claude'), { recursive: true });
  const user = path.join(dir, 'settings.json'), proj = path.join(work, '.claude', 'settings.json');
  fs.writeFileSync(user, JSON.stringify({ theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }));
  const run = (args) => { const lines = []; hooksCli([...args, '--claude-dir', dir, '--data', dir, '--cwd', work], (l) => lines.push(l)); return lines.join('\n'); };
  run(['install', '--port', '12279']);
  run(['install', '--scope', 'project', '--port', '12279']);
  assert.deepEqual(hooksPorts(user), [12279]);
  assert.match(run(['status']), /trỏ tới cổng 12279/);

  const out = run(['reinstall', '--port', '9898']);                   // no --scope: every scope that has hooks
  assert.deepEqual(hooksPorts(user), [9898]); assert.deepEqual(hooksPorts(proj), [9898]);
  assert.match(out, /12279 → 9898/);
  const s = JSON.parse(fs.readFileSync(user, 'utf8'));
  assert.equal(s.theme, 'dark');
  assert.equal(hooksInstalled(user).length, HOOK_EVENTS.length);      // no duplicates left behind
  assert.ok(s.hooks.Stop.some((g) => g.hooks.some((h) => h.command === 'echo mine')));

  run(['reinstall', '--scope', 'user', '--port', '7000']);            // an explicit scope touches only that one
  assert.deepEqual(hooksPorts(user), [7000]); assert.deepEqual(hooksPorts(proj), [9898]);

  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-move2-'));
  hooksCli(['reinstall', '--claude-dir', fresh, '--data', fresh, '--cwd', fresh], () => {});   // nothing installed yet: installs for user
  assert.deepEqual(hooksPorts(path.join(fresh, 'settings.json')), [9898]);
  for (const d of [dir, fresh]) fs.rmSync(d, { recursive: true, force: true });
});

test('--sync-hooks is a flag, off by default', () => {
  assert.equal(parseArgs([]).syncHooks, false);
  assert.equal(parseArgs(['--sync-hooks']).syncHooks, true);
});

test('syncHooks follows the running port, only where hooks already exist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-sync-'));
  const a = path.join(dir, 'a.json'), b = path.join(dir, 'b.json'), none = path.join(dir, 'none.json');
  installHooks(a, { port: 12279, token: 't' });
  installHooks(b, { port: 9898, token: 't' });
  const done = syncHooks([a, b, none], { port: 9898, token: 't' });
  assert.deepEqual(done.map((c) => [path.basename(c.file), c.from, c.to]), [['a.json', [12279], 9898]]);   // b already matches, none is left alone
  assert.deepEqual(hooksPorts(a), [9898]); assert.deepEqual(hooksPorts(b), [9898]);
  assert.equal(fs.existsSync(none), false);
  assert.equal(hooksInstalled(a).length, HOOK_EVENTS.length);
  assert.deepEqual(syncHooks([a, b], { port: 9898, token: 't' }), []);                                    // nothing to do the second time
  fs.rmSync(dir, { recursive: true, force: true });
});

test('`meopaw reload` is the short form of `hooks reinstall`', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-reload-'));
  const file = path.join(dir, 'settings.json');
  installHooks(file, { port: 12279, token: 't' });
  const bin = fileURLToPath(new URL('../bin/meopaw.js', import.meta.url));
  const r = spawnSync(process.execPath, [bin, 'reload', '--claude-dir', dir, '--data', dir, '--cwd', dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /12279 → 9898/);
  assert.deepEqual(hooksPorts(file), [9898]);
  assert.equal(hooksInstalled(file).length, HOOK_EVENTS.length);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the page ships the theme script and the controls for theme and collapsing panels', async () => {
  const t = await startApp({ claudeDir: fakeClaudeDir() });
  try {
    const theme = await t.call('GET', '/theme.js');
    assert.equal(theme.status, 200);
    assert.match(String(theme.text ?? theme.body ?? ''), /data-theme/);
    const html = String((await t.call('GET', '/')).text ?? '');
    assert.ok(html.indexOf('/theme.js') > 0 && html.indexOf('/theme.js') < html.indexOf('/app.js'), 'theme.js loads first');
    for (const a of ['system', 'dark', 'light']) assert.match(html, new RegExp(`data-act="theme" data-a="${a}"`));
    for (const a of ['colSide', 'colPanel', 'colSk']) assert.match(html, new RegExp(`data-act="${a}"`));
    assert.match(html, /id="pcontent"/);
  } finally { await t.cleanup(); }
});
