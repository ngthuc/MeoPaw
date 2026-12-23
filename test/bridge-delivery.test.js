import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TurnRelay, sendOutcome, sendVerdict } from '../src/bridge.js';

const text = (s) => ({ type: 'assistant', message: { content: [{ type: 'text', text: s }] } });
const send = (id, to) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'SendMessage', input: { to } }] } });
const res = (id, body, is_error = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: typeof body === 'string' ? body : [{ type: 'text', text: JSON.stringify(body) }] }] } });
const done = (extra = {}) => ({ type: 'result', subtype: 'success', ...extra });
const feedAll = (r, ms) => ms.flatMap((m) => r.feed(m));

const CROWDED = { success: false, message: "3 agents are named 'dup-a'. Re-send with the ref of the one you mean:\n  dup-a [011d44] — Claude session, on this machine, active 18s ago" };

test('sendOutcome reads both shapes of a SendMessage answer', () => {
  assert.deepEqual(sendOutcome({ content: [{ type: 'text', text: '{"success":true,"message":"ok"}' }] }), { ok: true });
  assert.equal(sendOutcome({ content: '{"success":true}' }).ok, true);
  const bad = sendOutcome({ is_error: false, content: [{ type: 'text', text: JSON.stringify(CROWDED) }] });
  assert.equal(bad.ok, false);
  assert.equal(bad.crowded, 3);
  assert.match(bad.why, /3 tiến trình cùng tên/);
  assert.equal(sendOutcome({ is_error: true, content: 'Không có phiên này' }).ok, false);
  assert.equal(sendOutcome({ content: 'không phải JSON' }).ok, true);   // plain text, no error flag: nothing says it failed
});

test('relay: a send the tool refused is reported as a failure, not as forwarded', () => {
  const r = new TurnRelay();
  assert.deepEqual(feedAll(r, [send('a', 'dup-a'), res('a', CROWDED), text('Em chưa chắc gửi cho phiên nào, anh chọn giúp.')]), []);
  const out = r.feed(done());
  assert.equal(out.length, 1);
  assert.equal(out[0].error, true);
  assert.match(out[0].text, /^Chưa gửi được tin tới phiên: 3 tiến trình cùng tên/);
  assert.doesNotMatch(out[0].text, /Đã chuyển tin/);
});

test('relay: a retry by ref after a refusal ends as delivered and names the crowded session', () => {
  const r = new TurnRelay();
  feedAll(r, [send('a', 'dup-a'), res('a', CROWDED), send('b', 'dup-a [011d44]'), res('b', { success: true, message: 'ok' })]);
  const out = r.feed(done());
  assert.equal(out.length, 1);
  assert.equal(out[0].error, undefined);
  assert.match(out[0].text, /^Có 3 tiến trình cùng tên phiên này, đã gửi tới một tiến trình \(011d44\)/);
});

test('relay: a clean first send keeps the short status line and reports delivery once', () => {
  let delivered = 0;
  const r = new TurnRelay({ onDelivered: () => { delivered++; } });
  feedAll(r, [send('a', 'dup-a'), res('a', { success: true })]);
  assert.deepEqual(r.feed(done()), [{ sys: true, text: 'Đã chuyển tin, đang chờ phản hồi' }]);
  assert.equal(delivered, 1);
  assert.deepEqual(r.feed(done({ origin: { kind: 'peer' } })), []);   // nothing carried over into the next turn
});

test('relay: results of old turns do not leak into the next one', () => {
  const r = new TurnRelay();
  feedAll(r, [send('a', 'x'), res('a', CROWDED)]); r.feed(done());
  feedAll(r, [send('b', 'x'), res('b', { success: true })]);
  assert.deepEqual(r.feed(done()), [{ sys: true, text: 'Đã chuyển tin, đang chờ phản hồi' }]);
});

test('sendVerdict only lets the target through, at most twice and never after a delivery', () => {
  const target = { name: 'Approval Manager', sessionId: 'BAEABC70-1EE5-4C19-8A31-86E54EC77DD9' };
  const fresh = () => ({ forwards: 0, delivered: false });
  assert.equal(sendVerdict({ to: 'approval manager' }, target, fresh()), '');
  assert.equal(sendVerdict({ to: 'baeabc70-1ee5-4c19-8a31-86e54ec77dd9' }, target, fresh()), '');
  assert.equal(sendVerdict({ recipient: 'Approval Manager [011d44]' }, target, fresh()), '');
  for (const to of ['nobody', '', 'approval manager [', 'approval manager [x]', 'approval manager [011d44] extra', 'approval manager, other', '*', 'other [011d44]'])
    assert.match(sendVerdict({ to }, target, fresh()), /Chỉ được gửi tới phiên đích/, JSON.stringify(to));
  const b = fresh();
  assert.equal(sendVerdict({ to: 'approval manager' }, target, b), '');
  assert.equal(sendVerdict({ to: 'approval manager [011d44]' }, target, b), '');
  assert.match(sendVerdict({ to: 'approval manager [011d44]' }, target, b), /đủ số lần/);
  assert.match(sendVerdict({ to: 'approval manager' }, target, { forwards: 0, delivered: true }), /đã được gửi rồi/);
});

test('the bridge enforces its limits in a PreToolUse hook and the room shows failures in red', () => {
  const src = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  assert.match(src, /PreToolUse:\s*\[\{\s*matcher:\s*'SendMessage'/);
  assert.match(src, /permissionDecision:\s*'deny'/);
  assert.doesNotMatch(src, /if \(tool === 'SendMessage'\) \{/);        // the old canUseTool check never ran for this tool
  assert.match(fs.readFileSync(new URL('../web/local.js', import.meta.url), 'utf8'), /m\.error \? 'style="color:var\(--bad\)"'/);
});

test('with hooks, the answer of the turn the message started is shown even when the session does not message back', async () => {
  const { Bridge } = await import('../src/bridge.js');
  const posted = [];
  const store = { emit: (_, e) => { if (e?.t === 'bridge') posted.push(e.msg); } };
  const engine = { async run({ input, onDelivered }) { for await (const _ of input) onDelivered(); } };
  const br = new Bridge({ store, dataDir: fs.mkdtempSync('/tmp/bd-'), engine });
  const target = { sessionId: 'S1', name: 'dup-a', canMessage: true };
  const at = (event, extra = {}) => ({ sessionId: 'S1', event, ts: Date.now() + 1, ...extra });
  await br.send(target, 'Báo cáo tiến độ đi');
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(br.awaiting.has('S1'));
  br.onHook(at('Stop'), { last_assistant_message: 'đây là câu trả lời của lượt TRƯỚC' });      // a Stop before the message started a turn
  assert.equal(posted.filter((m) => m.role === 'peer').length, 0);
  br.onHook(at('UserPromptSubmit'), {});
  br.onHook({ sessionId: 'OTHER', event: 'Stop', ts: Date.now() + 2 }, { last_assistant_message: 'phiên khác' });
  br.onHook(at('Stop'), { last_assistant_message: 'Tiến độ: xong 3/5 việc.' });
  const peers = posted.filter((m) => m.role === 'peer');
  assert.deepEqual(peers.map((m) => m.text), ['Tiến độ: xong 3/5 việc.']);
  assert.equal(peers[0].via, 'hook');
  br.onHook(at('Stop'), { last_assistant_message: 'lượt sau không liên quan' });                 // answered once; later turns are not ours
  assert.equal(posted.filter((m) => m.role === 'peer').length, 1);
  br.closeAll();
});

test('the hook hub passes every accepted event to the bridge', () => {
  const src = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(src, /hooks\.tap = \(ev, body\) => bridge\.onHook\(ev, body\)/);
});
