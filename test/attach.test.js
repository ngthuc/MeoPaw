import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startApp, until } from './helpers.js';

const root = new URL('../', import.meta.url).pathname;
const app = fs.readFileSync(`${root}web/app.js`, 'utf8');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function withAgent(fn) {
  const t = await startApp();
  try {
    await t.call('POST', '/api/agents', { name: 'tam' });
    const up = (name, body = PNG, q = '') => t.raw({ method: 'POST', path: `/api/upload/tam?${q}name=${encodeURIComponent(name)}`, headers: { ...t.headers, 'Content-Length': body.length } }, body);
    const sent = []; const real = t.app.runner.send.bind(t.app.runner);
    t.app.runner.send = (name, prompt, ctx) => { sent.push({ name, prompt }); return real(name, prompt, ctx); };
    return await fn({ t, up, sent });
  } finally { await t.cleanup(); }
}
const msgs = (t) => t.app.store.messages('tam');

test('a message can carry files that were uploaded to the room: they show in the chat and the agent gets their paths', () => withAgent(async ({ t, up, sent }) => {
  assert.equal((await up('anh-dan-1.png')).status, 200);
  assert.equal((await up('ghi-chu.pdf', Buffer.from('%PDF-1.4'))).status, 200);
  const r = await t.call('POST', '/api/rooms/tam/send', { text: 'Xem giúp tôi', files: ['anh-dan-1.png', 'ghi-chu.pdf'] });
  assert.equal(r.status, 202);
  const m = msgs(t).find((x) => x.role === 'user');
  assert.equal(m.text, 'Xem giúp tôi');
  assert.deepEqual(m.attach.map((f) => [f.name, f.image, f.size]), [['anh-dan-1.png', true, PNG.length], ['ghi-chu.pdf', false, 8]]);
  assert.ok(!('path' in m.attach[0]), 'the stored message does not carry the server path');
  const dir = t.app.store.uploadsDir('tam');
  assert.equal(sent.length, 1);
  assert.ok(sent[0].prompt.startsWith('Xem giúp tôi'));
  assert.ok(sent[0].prompt.includes(`- ${path.join(dir, 'anh-dan-1.png')}`) && sent[0].prompt.includes(`- ${path.join(dir, 'ghi-chu.pdf')}`), sent[0].prompt);
  assert.ok(fs.existsSync(path.join(dir, 'anh-dan-1.png')));
}));

test('a message may be only an image, and a message without text or files is still refused', () => withAgent(async ({ t, up, sent }) => {
  await up('a.png');
  assert.equal((await t.call('POST', '/api/rooms/tam/send', { text: '  ', files: ['a.png'] })).status, 202);
  assert.match(sent[0].prompt, /^Xem tệp đính kèm\./);
  assert.equal((await t.call('POST', '/api/rooms/tam/send', { text: '   ' })).status, 400);
  assert.equal((await t.call('POST', '/api/rooms/tam/send', { text: '', files: [] })).status, 400);
}));

test('only real files of that room’s uploads folder are accepted', () => withAgent(async ({ t, up, sent }) => {
  await up('ok.png');
  const bad = async (files, why) => { const r = await t.call('POST', '/api/rooms/tam/send', { text: 'x', files }); assert.equal(r.status, 400, why); return r.json.error; };
  assert.match(await bad(['../../etc/passwd'], 'path out of the folder'), /không hợp lệ/);
  assert.match(await bad(['sub/ok.png'], 'a folder part'), /không hợp lệ/);
  assert.match(await bad(['khong-co.png'], 'not uploaded'), /Không thấy tệp đính kèm/);
  assert.match(await bad([123], 'not a string'), /không hợp lệ/);
  assert.match(await bad('ok.png', 'not an array'), /tối đa 8|không hợp lệ/);
  assert.match(await bad(['ok.png', 'ok.png'], 'twice'), /không hợp lệ/);
  assert.match(await bad(Array.from({ length: 9 }, (_, i) => `f${i}.png`), 'nine files'), /tối đa 8/);
  fs.mkdirSync(path.join(t.app.store.uploadsDir('tam'), 'thu-muc'));
  assert.match(await bad(['thu-muc'], 'a folder'), /Không thấy tệp đính kèm/);
  // another room's upload cannot be named
  await t.call('POST', '/api/agents', { name: 'khac' });
  await t.raw({ method: 'POST', path: '/api/upload/khac?name=bi-mat.png', headers: { ...t.headers, 'Content-Length': PNG.length } }, PNG);
  assert.match(await bad(['bi-mat.png'], 'another room'), /Không thấy tệp đính kèm/);
  assert.equal(sent.length, 0, 'nothing reached the agent');
  assert.equal(msgs(t).filter((x) => x.role === 'user').length, 0, 'and nothing was posted');
}));

test('the group room and slash commands do not take attachments', () => withAgent(async ({ t, up }) => {
  await up('a.png');
  const g = await t.call('POST', '/api/rooms/group/send', { text: 'báo cáo', files: ['a.png'] });
  assert.equal(g.status, 400); assert.match(g.json.error, /Phòng tổng hợp không nhận tệp đính kèm/);
  const c = await t.call('POST', '/api/rooms/tam/send', { text: '/files', files: ['a.png'] });
  assert.equal(c.status, 400); assert.match(c.json.error, /Lệnh bắt đầu bằng \//);
  assert.equal((await t.call('POST', '/api/rooms/tam/send', { text: '/files' })).status, 202, 'a plain command still works');
}));

test('a quiet upload (used for attachments) does not add a line to the chat, a normal one still does', () => withAgent(async ({ t, up }) => {
  assert.equal((await up('quiet.png', PNG, 'quiet=1&')).status, 200);
  assert.equal(msgs(t).filter((x) => x.role === 'sys' && /quiet\.png/.test(x.text)).length, 0);
  assert.ok(fs.existsSync(path.join(t.app.store.uploadsDir('tam'), 'quiet.png')), 'the file is stored');
  assert.equal((await up('loud.png')).status, 200);
  assert.equal(msgs(t).filter((x) => x.role === 'sys' && /Đã tải lên: loud\.png/.test(x.text)).length, 1);
}));

/* ---- the page ---- */
test('a pasted image gets a name of its own, never the generic "image.png"', () => {
  const src = app.match(/function attachName\(f, taken\) \{[\s\S]*?\n\}\n/)[0];
  const attachName = new Function(`${src}; return attachName;`)();
  const f = (name, type) => ({ name, type });
  const a = attachName(f('image.png', 'image/png'), new Set());
  assert.match(a, /^anh-dan-\d{8}-\d{6}\.png$/);
  assert.equal(attachName(f('image.png', 'image/png'), new Set([a])), a.replace('.png', '-2.png'), 'a second paste in the same second');
  assert.equal(attachName(f('image.png', 'image/png'), new Set([a, a.replace('.png', '-2.png')])), a.replace('.png', '-3.png'));
  assert.match(attachName(f('', 'image/jpeg'), new Set()), /^anh-dan-.*\.jpg$/);
  assert.match(attachName(f('Screenshot.png', 'image/png'), new Set()), /^anh-dan-/);
  assert.equal(attachName(f('bao-cao.pdf', 'application/pdf'), new Set()), 'bao-cao.pdf', 'a real file name is kept');
  assert.equal(attachName(f('bao-cao.pdf', 'application/pdf'), new Set(['bao-cao.pdf'])), 'bao-cao-2.pdf');
  assert.equal(attachName(f('ghi-chu', 'text/plain'), new Set(['ghi-chu'])), 'ghi-chu-2');
});

test('the page wires paste, drop, the paperclip and the tray to the message', () => {
  const html = fs.readFileSync(`${root}web/index.html`, 'utf8');
  assert.match(html, /<div class="atts" id="atts" hidden><\/div>/);
  assert.match(html, /data-act="attachMsg"[^>]*title="Đính kèm tệp vào tin nhắn/);
  assert.match(app, /\$\('#chatView'\)\.addEventListener\('paste'/);
  assert.match(app, /if \(!l\.length \|\| e\.clipboardData\.getData\('text\/plain'\)\) return;/, 'text that comes with files pastes as text');
  assert.match(app, /if \(canAttach\(\)\) attach\(l\); else upload\(l\);/);
  assert.match(app, /files\.length \? \{ text, files \} : \{ text \}/);
  assert.match(app, /list\.some\(\(f\) => f\.busy\)/, 'no send while a file is still uploading');
  assert.match(app, /quiet=1/);
  assert.match(app, /\$\{attachedHTML\(m, ui\.room\)\}/);
});
