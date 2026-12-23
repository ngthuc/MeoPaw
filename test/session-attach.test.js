import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp, until } from './helpers.js';

const SID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function claudeDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-sa-'));
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SID, cwd: '/work/demo', startedAt: 1000, version: '2.1.0', kind: 'interactive', entrypoint: 'cli', name: 'approval-manager', status: 'idle', messagingSocketPath: '/tmp/x.sock' }));
  return dir;
}
async function boot() {
  const sent = [];
  const bridgeEngine = { async run({ input }) { for await (const t of input) sent.push(String(t)); } };
  const cd = claudeDir();
  const t = await startApp({ claudeDir: cd, bridgeEngine });
  const up = (name, body = PNG, id = SID) => t.raw({ method: 'POST', path: `/api/local/sessions/${id}/upload?name=${encodeURIComponent(name)}`, headers: { ...t.headers, 'Content-Length': body.length } }, body);
  return { t, sent, up, cd, close: async () => { await t.cleanup(); fs.rmSync(cd, { recursive: true, force: true }); } };
}

test('a file sent to a terminal session is stored for it, served back and shown in its chat', async () => {
  const { t, sent, up, close } = await boot();
  try {
    assert.equal((await up('anh-dan-1.png')).status, 200);
    assert.ok(fs.existsSync(path.join(t.dataDir, 'session-uploads', SID, 'anh-dan-1.png')));
    const img = await fetch(`${t.base}/api/local/sessions/${SID}/file/anh-dan-1.png`, { headers: t.headers });
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);

    const r = await t.call('POST', `/api/local/sessions/${SID}/send`, { text: 'Xem ảnh này giúp tôi', files: ['anh-dan-1.png'] });
    assert.equal(r.status, 202, r.text);
    await until(() => sent.length === 1);
    assert.match(sent[0], /^Xem ảnh này giúp tôi\n\n\[Tệp đính kèm trên máy này, đọc bằng công cụ Read:\n- .*session-uploads.*anh-dan-1\.png\]$/);

    const chat = (await t.call('GET', `/api/local/sessions/${SID}/chat`)).json;
    const mine = chat.filter((m) => m.role === 'user');
    assert.equal(mine.length, 1);
    assert.equal(mine[0].text, 'Xem ảnh này giúp tôi');                 // the path note is for the session, not for the chat
    assert.deepEqual(mine[0].attach, [{ name: 'anh-dan-1.png', size: PNG.length, image: true }]);
    assert.doesNotMatch(JSON.stringify(chat), /session-uploads/);
  } finally { await close(); }
});

test('a message may carry only files', async () => {
  const { t, sent, up, close } = await boot();
  try {
    await up('a.png');
    assert.equal((await t.call('POST', `/api/local/sessions/${SID}/send`, { text: '', files: ['a.png'] })).status, 202);
    await until(() => sent.length === 1);
    assert.match(sent[0], /^Xem tệp đính kèm\./);
    assert.equal((await t.call('POST', `/api/local/sessions/${SID}/send`, { text: '' })).status, 400);
    assert.equal((await t.call('POST', `/api/local/sessions/${SID}/send`, { text: '', files: [] })).status, 400);
  } finally { await close(); }
});

test('only real files inside the session folder can be attached, and nothing is sent when one is refused', async () => {
  const { t, sent, up, close } = await boot();
  try {
    await up('ok.png');
    fs.mkdirSync(path.join(t.dataDir, 'session-uploads', SID, 'dir'));
    const bad = [['../x.png'], ['sub/x.png'], ['missing.png'], ['dir'], [5], ['ok.png', 'ok.png'], 'ok.png', Array.from({ length: 9 }, (_, i) => `f${i}.png`)];
    for (const files of bad) {
      const r = await t.call('POST', `/api/local/sessions/${SID}/send`, { text: 'x', files });
      assert.equal(r.status, 400, JSON.stringify(files));
    }
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sent.length, 0);
    assert.equal((await t.call('GET', `/api/local/sessions/${SID}/chat`)).json.filter((m) => m.role === 'user').length, 0);
  } finally { await close(); }
});

test('files for another session, a session that is gone or a bad name are refused', async () => {
  const { t, up, close } = await boot();
  try {
    assert.equal((await up('a.png', PNG, OTHER)).status, 404);        // not a live session
    assert.equal((await up('a.png', PNG, 'not-an-id')).status, 404);
    assert.equal((await fetch(`${t.base}/api/local/sessions/${SID}/file/..%2F..%2Fpackage.json`, { headers: t.headers })).status, 400);
    assert.equal((await fetch(`${t.base}/api/local/sessions/${SID}/file/none.png`, { headers: t.headers })).status, 404);
    assert.equal((await fetch(`${t.base}/api/local/sessions/${OTHER}/file/a.png`, { headers: t.headers })).status, 404);
    const noAuth = await fetch(`${t.base}/api/local/sessions/${SID}/file/a.png`);
    assert.equal(noAuth.status, 401);
    const sneaky = await t.raw({ method: 'POST', path: `/api/local/sessions/${SID}/upload?name=${encodeURIComponent('../../evil.png')}`, headers: { ...t.headers, 'Content-Length': PNG.length } }, PNG);
    assert.equal(sneaky.status, 200);
    assert.ok(!fs.existsSync(path.join(t.dataDir, 'evil.png')));      // the name is flattened into the session folder
  } finally { await close(); }
});

test('the page lets a terminal session room attach and paste files', () => {
  const app = fs.readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(app, /const canAttach = \(\) => !isGroup\(\);/);
  assert.match(app, /\/api\/local\/sessions\/\$\{room\.slice\(4\)\}\/upload/);
  assert.match(app, /files\.length \? \{ text, files \} : \{ text \}\)\)/);
  assert.match(app, /startsWith\('ext:'\)\s*\n?\s*\? `\/api\/local\/sessions\/\$\{owner\.slice\(4\)\}\/file/);
  assert.match(fs.readFileSync(new URL('../web/local.js', import.meta.url), 'utf8'), /attachedHTML\(m, ui\.room\)/);
});
