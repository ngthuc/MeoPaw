import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp, until } from './helpers.js';
import { parseInbound } from '../src/util.js';
import { roomList, sendToRoom, readRoom, terminalByName } from '../src/agent-real.js';

const SID = '44444444-4444-4444-8444-444444444444';

function claudeDirWith(name = 'approval-manager') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-claude-'));
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', `${process.pid}.json`), JSON.stringify({
    pid: process.pid, sessionId: SID, cwd: '/work/portal', startedAt: 1000, version: '2.1.0', kind: 'interactive',
    entrypoint: 'cli', name, status: 'idle', messagingSocketPath: '/tmp/x.sock'
  }));
  return dir;
}

const TRANSCRIPT = [
  { type: 'user', message: { content: 'Hãy nhắn cho approval-ba' } },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'Đã gửi.' }] } },
  { type: 'user', message: { content: '<cross-session-message from="uds:/tmp/a.sock" from-name="approval-ba" from-mode="default">\nĐã nhận, tôi cập nhật tài liệu.\n</cross-session-message>' } }
];

test('parseInbound: reads the sender name and strips the wrapper', () => {
  assert.deepEqual(parseInbound('<cross-session-message from="uds:/x" from-name="approval-ba" from-mode="bypass">\nxin chào\n</cross-session-message>'), { who: 'approval-ba', body: 'xin chào' });
  assert.deepEqual(parseInbound('không có thẻ'), { who: undefined, body: 'không có thẻ' });
  assert.equal(parseInbound('<cross-session-message from="uds:/x">chỉ nội dung</cross-session-message>').who, undefined);
});

test('agents: new ones are awake; sleep keeps everything and wake brings it back', async () => {
  const t = await startApp();
  try {
    const made = await t.call('POST', '/api/agents', { name: 'tam' });
    assert.equal(made.status, 201);
    assert.equal(made.json.awake, true);
    await t.call('POST', '/api/rooms/tam/send', { text: 'xin chào' });
    await until(async () => (await t.call('GET', '/api/rooms/tam/messages')).json.some((m) => m.role === 'agent'));
    const before = (await t.call('GET', '/api/rooms/tam/messages')).json.length;

    const slept = await t.call('POST', '/api/agents/tam/sleep');
    assert.equal(slept.status, 200);
    assert.equal(slept.json.awake, false);
    const after = (await t.call('GET', '/api/rooms/tam/messages')).json;
    assert.ok(after.length > before, 'a line says the agent went to sleep');
    assert.ok(after.some((m) => m.role === 'sys' && /vắng mặt/.test(m.text)));
    assert.ok(before <= after.filter((m) => m.role !== 'sys').length + 1, 'history is kept');
    assert.ok((await t.call('GET', '/api/state')).json.agents.some((a) => a.name === 'tam' && a.awake === false), 'still listed');

    const woke = await t.call('POST', '/api/agents/tam/wake');
    assert.equal(woke.json.awake, true);
    assert.equal((await t.call('POST', '/api/agents/nobody/sleep')).status, 404);
  } finally { await t.cleanup(); }
});

test('agents: a message wakes a sleeping agent, and being asleep survives a restart of the store', async () => {
  const t = await startApp();
  try {
    await t.call('POST', '/api/agents', { name: 'tam' });
    await t.call('POST', '/api/agents/tam/sleep');
    assert.equal(t.app.store.agent('tam').awake, false);
    t.app.store.flush();
    assert.match(fs.readFileSync(path.join(t.dataDir, 'state.json'), 'utf8'), /"awake": ?false/, 'saved to disk');

    await t.call('POST', '/api/rooms/tam/send', { text: 'dậy đi' });
    await until(async () => t.app.store.agent('tam').awake === true);
    assert.ok((await t.call('GET', '/api/rooms/tam/messages')).json.some((m) => /quay lại/.test(m.text)));
  } finally { await t.cleanup(); }
});

test('sessions outside MeoPaw: the chat endpoint merges the saved transcript with what MeoPaw sent', async () => {
  const claudeDir = claudeDirWith();
  const t = await startApp({ claudeDir, localDeps: { getSessionMessages: async () => TRANSCRIPT, listSessions: async () => [] } });
  try {
    const r = await t.call('GET', `/api/local/sessions/${SID}/chat`);
    assert.equal(r.status, 200);
    assert.equal(r.json[0].role, 'user');
    assert.equal(r.json[1].role, 'agent');
    const peer = r.json.find((m) => m.role === 'peer');
    assert.equal(peer.who, 'approval-ba');
    assert.equal(peer.text, 'Đã nhận, tôi cập nhật tài liệu.');
    assert.ok(!r.text.includes('cross-session-message'));
    assert.equal((await fetch(`${t.base}/api/local/sessions/${SID}/chat`)).status, 401);
  } finally { await t.cleanup(); fs.rmSync(claudeDir, { recursive: true, force: true }); }
});

test('rooms: agents and live terminal sessions are listed together, and a terminal is found by name', async () => {
  const claudeDir = claudeDirWith();
  const t = await startApp({ claudeDir, localDeps: { getSessionMessages: async () => TRANSCRIPT, listSessions: async () => [] } });
  try {
    await t.call('POST', '/api/agents', { name: 'tam' });
    await t.call('POST', '/api/agents', { name: 'ba' });
    const rooms = roomList(t.app, 'tam');
    assert.ok(rooms.some((r) => r.room === 'ba' && r.kind === 'agent'));
    assert.ok(!rooms.some((r) => r.room === 'tam'), 'not itself');
    assert.ok(rooms.some((r) => r.room === 'approval-manager' && r.kind === 'terminal'));
    assert.equal(terminalByName(t.app, 'Approval-Manager').sessionId, SID);
    assert.equal(terminalByName(t.app, SID.slice(0, 8)).sessionId, SID);
    assert.equal(terminalByName(t.app, 'khong-co'), undefined);
  } finally { await t.cleanup(); fs.rmSync(claudeDir, { recursive: true, force: true }); }
});

test('send_to_room: agent to agent posts in both rooms and starts a turn; sleeping targets wake up', async () => {
  const t = await startApp();
  try {
    await t.call('POST', '/api/agents', { name: 'tam' });
    await t.call('POST', '/api/agents', { name: 'ba' });
    await t.call('POST', '/api/agents/ba/sleep');
    const from = t.app.store.agent('tam');
    const msg = await sendToRoom(t.app, from, 'ba', 'Cập nhật tài liệu nhé');
    assert.match(msg, /đang vắng mặt, đã được gọi lại/);
    const ba = (await t.call('GET', '/api/rooms/ba/messages')).json;
    assert.ok(ba.some((m) => m.role === 'peer' && m.who === 'tam' && m.text === 'Cập nhật tài liệu nhé'));
    const tam = (await t.call('GET', '/api/rooms/tam/messages')).json;
    assert.ok(tam.some((m) => m.role === 'peer' && m.dir === 'out' && m.who === 'ba'));
    await until(async () => t.app.store.agent('ba').awake === true);
    assert.match(await readRoom(t.app, 'ba', 5), /Cập nhật tài liệu/);
    await assert.rejects(() => sendToRoom(t.app, from, 'tam', 'x'), /chính mình/);
    await assert.rejects(() => sendToRoom(t.app, from, 'khong-co', 'x'), /Không có phòng/);
  } finally { await t.cleanup(); }
});

test('send_to_room: reaches a live terminal session through the bridge and is rate limited per pair', async () => {
  const claudeDir = claudeDirWith();
  const t = await startApp({ claudeDir, localDeps: { getSessionMessages: async () => TRANSCRIPT, listSessions: async () => [] } });
  try {
    await t.call('POST', '/api/agents', { name: 'tam' });
    const from = t.app.store.agent('tam');
    const msg = await sendToRoom(t.app, from, 'approval-manager', 'Đăng artifact giúp tôi');
    assert.match(msg, /approval-manager/);
    const thread = t.app.bridge.thread(SID);
    assert.ok(thread.some((m) => m.role === 'user' && /\[Tin từ agent @tam/.test(m.text)));
    assert.match(await readRoom(t.app, 'approval-manager', 5), /approval-ba: Đã nhận/);
    let failed = 0;
    for (let i = 0; i < 25; i++) { try { await sendToRoom(t.app, from, 'approval-manager', 'tin ' + i); } catch (e) { if (/quá nhiều/.test(e.message)) failed++; } }
    assert.ok(failed > 0, 'too many messages are refused');
  } finally { await t.cleanup(); fs.rmSync(claudeDir, { recursive: true, force: true }); }
});

test('group room: @name reaches a terminal session when no agent has that name, and agents come first', async () => {
  const claudeDir = claudeDirWith();
  const t = await startApp({ claudeDir, localDeps: { getSessionMessages: async () => TRANSCRIPT, listSessions: async () => [] } });
  try {
    await t.call('POST', '/api/rooms/group/send', { text: '@approval-manager chạy kiểm tra giúp' });
    await until(async () => t.app.bridge.thread(SID).length > 0);
    assert.ok((await t.call('GET', '/api/rooms/group/messages')).json.some((m) => /Đã nhắn tới phiên @approval-manager/.test(m.text)));

    await t.call('POST', '/api/agents', { name: 'approval-manager' });
    await t.call('POST', '/api/rooms/group/send', { text: '@approval-manager việc khác' });
    await until(async () => (await t.call('GET', '/api/rooms/group/messages')).json.some((m) => /Đã giao task/.test(m.text)));
    assert.ok(!t.app.bridge.thread(SID).some((m) => /việc khác/.test(m.text)), 'the agent of that name got it, not the terminal');
    await until(async () => t.app.store.state.tasks.every((x) => ['done', 'failed', 'cancelled'].includes(x.status))); // let the turn finish before the folder goes
  } finally { await t.cleanup(); fs.rmSync(claudeDir, { recursive: true, force: true }); }
});

test('agents: the relay option can be saved and must be a boolean', async () => {
  const t = await startApp();
  try {
    await t.call('POST', '/api/agents', { name: 'tam' });
    assert.equal((await t.call('PATCH', '/api/agents/tam', { relay: true })).json.relay, true);
    assert.equal((await t.call('PATCH', '/api/agents/tam', { relay: 'yes' })).json.relay, false);
  } finally { await t.cleanup(); }
});
