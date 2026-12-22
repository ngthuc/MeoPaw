import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import { startApp, until } from './helpers.js';

test('security: token, host, origin', async (t) => {
  const s = await startApp();
  t.after(s.cleanup);
  const anon = await fetch(`${s.base}/api/state`);
  assert.equal(anon.status, 401);
  const viaUrl = await fetch(`${s.base}/?token=${s.srv.token}`, { redirect: 'manual' });
  assert.equal(viaUrl.status, 302);
  assert.match(viaUrl.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await fetch(`${s.base}/?token=wrong`, { redirect: 'manual' })).status, 401);
  assert.equal((await s.call('GET', '/api/state')).status, 200);
  assert.equal((await s.raw({ path: '/api/state', headers: { Host: 'evil.example:80', Cookie: s.headers.Cookie } })).status, 403);
  assert.equal((await s.call('POST', '/api/report', {}, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await s.raw({ path: '/api/report', method: 'POST', headers: { Host: `127.0.0.1:${s.port}`, Cookie: s.headers.Cookie } })).status, 403, 'POST without Origin is refused');
});

test('security: websocket needs cookie and origin', async (t) => {
  const s = await startApp();
  t.after(s.cleanup);
  const open = (headers) => new Promise((resolve) => { const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws`, { headers }); ws.on('open', () => resolve({ ok: true, ws })); ws.on('error', () => resolve({ ok: false })); ws.on('unexpected-response', () => resolve({ ok: false })); });
  assert.equal((await open({})).ok, false);
  assert.equal((await open({ Cookie: s.headers.Cookie, Origin: 'http://evil.example' })).ok, false);
  const good = await open(s.headers);
  assert.equal(good.ok, true);
  good.ws.close();
});

test('agents: validation and lifecycle', async (t) => {
  const s = await startApp();
  t.after(s.cleanup);
  assert.equal((await s.call('POST', '/api/agents', { name: 'Bad Name' })).status, 400);
  assert.equal((await s.call('POST', '/api/agents', { name: 'group' })).status, 400);
  const ok = await s.call('POST', '/api/agents', { name: 'hoa-research', role: 'Tìm tài liệu', skills: ['report-writer'] });
  assert.equal(ok.status, 201);
  assert.equal((await s.call('POST', '/api/agents', { name: 'hoa-research' })).status, 409);
  assert.equal((await s.call('PATCH', '/api/agents/hoa-research', { cwd: '/khong/ton/tai' })).status, 400);
  assert.equal((await s.call('PATCH', '/api/agents/hoa-research', { skills: ['nope'] })).status, 400);
  assert.equal((await s.call('PATCH', '/api/agents/hoa-research', { perm: 'plan' })).json.perm, 'plan');
  assert.equal((await s.call('DELETE', '/api/agents/hoa-research')).status, 200);
  assert.equal((await s.call('GET', '/api/rooms/hoa-research/messages')).status, 404);
});

test('skills: crud on disk, removed from agents', async (t) => {
  const s = await startApp();
  t.after(s.cleanup);
  assert.ok((await s.call('GET', '/api/skills')).json.some((k) => k.name === 'report-writer'), 'starter skills are seeded');
  assert.equal((await s.call('PUT', '/api/skills/Bad_Name', { description: 'x', body: 'y' })).status, 404);
  assert.equal((await s.call('PUT', '/api/skills/web-research', { description: '', body: 'y' })).status, 400);
  const put = await s.call('PUT', '/api/skills/web-research', { description: 'Tìm kiếm web', body: '# Hướng dẫn' });
  assert.equal(put.status, 200);
  const file = fs.readFileSync(path.join(s.dataDir, 'skills', 'web-research', 'SKILL.md'), 'utf8');
  assert.match(file, /^---\nname: web-research\ndescription: Tìm kiếm web\n---/);
  await s.call('PATCH', '/api/agents/assistant', { skills: ['web-research'] });
  await s.call('DELETE', '/api/skills/web-research');
  assert.deepEqual((await s.call('GET', '/api/state')).json.agents[0].skills, []);
  assert.equal(fs.existsSync(path.join(s.dataDir, 'skills', 'web-research')), false);
});

test('files: upload, serve with sandbox headers, traversal refused', async (t) => {
  const s = await startApp();
  t.after(s.cleanup);
  const up = await fetch(`${s.base}/api/upload/assistant?name=${encodeURIComponent('../../evil.html')}`, { method: 'POST', headers: s.headers, body: '<script>1</script>' });
  assert.equal(up.status, 200);
  assert.equal((await up.json()).name, 'evil.html', 'path components are stripped');
  assert.ok(fs.existsSync(path.join(s.dataDir, 'agents', 'assistant', 'uploads', 'evil.html')));
  const f = await s.call('GET', '/api/file/assistant/uploads/evil.html');
  assert.equal(f.status, 200);
  assert.match(f.headers.get('content-security-policy'), /sandbox/);
  assert.equal((await s.call('GET', '/api/file/assistant/uploads/..%2F..%2Fstate.json')).status, 400);
  assert.ok([400, 404].includes((await s.call('GET', '/api/file/assistant/uploads/..')).status));
  assert.equal((await s.call('GET', '/api/file/nobody/uploads/x')).status, 404);
  const list = (await s.call('GET', '/api/rooms/assistant/files')).json;
  assert.equal(list.uploads[0].name, 'evil.html');
  assert.equal((await s.call('DELETE', '/api/file/assistant/uploads/evil.html')).status, 200);
});

test('group: @mention becomes a task, runs, reports back', async (t) => {
  const s = await startApp();
  t.after(s.cleanup);
  await s.call('PATCH', '/api/agents/assistant', { perm: 'acceptEdits' });
  await s.call('POST', '/api/rooms/group/send', { text: '@assistant viết báo cáo tiến độ' });
  const task = await until(() => s.app.store.state.tasks.find((x) => x.status === 'done'));
  assert.equal(task.agent, 'assistant');
  assert.ok(task.artifacts.length >= 1);
  const msgs = (await s.call('GET', '/api/rooms/group/messages')).json;
  assert.ok(msgs.some((m) => m.role === 'report' && m.who === 'assistant'));
  const rep = await s.call('POST', '/api/report', {});
  assert.equal(rep.status, 200);
  const after = (await s.call('GET', '/api/rooms/group/messages')).json.filter((m) => m.role === 'report' && m.rows);
  assert.equal(after.length, 1);
});

test('approvals: default mode asks before writing', async (t) => {
  const s = await startApp();
  t.after(s.cleanup);
  await s.call('POST', '/api/rooms/assistant/send', { text: 'viết báo cáo' });
  const ask = await until(() => s.app.store.messages('assistant').find((m) => m.role === 'approval' && m.state === 'ask'));
  assert.equal(s.app.runner.status('assistant'), 'working');
  assert.equal((await s.call('POST', `/api/approvals/${ask.approvalId}`, { allow: true })).status, 200);
  await until(() => s.app.runner.status('assistant') === 'idle');
  assert.equal(s.app.store.messages('assistant').find((m) => m.role === 'approval').state, 'allowed');
  assert.ok(fs.readdirSync(path.join(s.dataDir, 'agents', 'assistant', 'outputs')).length >= 1);
});

test('stop: aborts a run waiting for approval', async (t) => {
  const s = await startApp();
  t.after(s.cleanup);
  await s.call('POST', '/api/rooms/assistant/send', { text: 'viết báo cáo' });
  await until(() => s.app.store.messages('assistant').find((m) => m.role === 'approval' && m.state === 'ask'));
  await s.call('POST', '/api/rooms/assistant/stop', {});
  await until(() => s.app.runner.status('assistant') === 'idle');
  assert.equal(s.app.store.messages('assistant').find((m) => m.role === 'approval').state, 'denied');
});

test('messages persist across restarts', async (t) => {
  const s = await startApp();
  t.after(s.cleanup);
  await s.call('POST', '/api/rooms/assistant/send', { text: '/skills' });
  await until(() => s.app.store.messages('assistant').some((m) => m.role === 'sys' && /Skill/.test(m.text)));
  s.app.store.flush();
  const { Store } = await import('../src/store.js');
  const again = new Store(s.dataDir);
  assert.ok(again.messages('assistant').some((m) => m.role === 'user' && m.text === '/skills'));
  assert.equal(again.state.agents[0].name, 'assistant');
});
