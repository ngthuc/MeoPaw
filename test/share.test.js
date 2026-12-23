import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startApp } from './helpers.js';

/* A request that carries no cookie and no Bearer token, like another browser that opens a share link. */
const anon = (t, p, method = 'GET') => t.raw({ method, path: p, headers: { Origin: t.base } });

async function withArtifacts(fn) {
  const t = await startApp();
  try {
    await t.call('POST', '/api/agents', { name: 'tam' });
    const dir = t.app.store.outputsDir('tam');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'bao-cao.md'), '# Báo cáo\n\nnội dung');
    fs.writeFileSync(path.join(dir, 'khac.md'), '# Tệp khác');
    fs.mkdirSync(t.app.store.uploadsDir('tam'), { recursive: true });
    fs.writeFileSync(path.join(t.app.store.uploadsDir('tam'), 'bao-cao.md'), '# Tệp tải lên cùng tên');
    await fn(t);
  } finally { await t.cleanup(); }
}
const share = async (t, body) => t.call('POST', '/api/share', body);
const keyOf = (r) => new URL(r.json.url, 'http://x').searchParams.get('k');

test('POST /api/share returns a relative link to the stand-alone page with a key for exactly that file', () => withArtifacts(async (t) => {
  const r = await share(t, { owner: 'tam', kind: 'outputs', name: 'bao-cao.md' });
  assert.equal(r.status, 200, r.text);
  const u = new URL(r.json.url, 'http://x');
  assert.equal(u.pathname, '/share.html');
  assert.equal(u.searchParams.get('o'), 'tam');
  assert.equal(u.searchParams.get('kind'), 'outputs');
  assert.equal(u.searchParams.get('n'), 'bao-cao.md');
  assert.match(u.searchParams.get('k'), /^[0-9a-f]{64}$/);
  assert.ok(!r.text.includes(t.srv.token), 'the link must not contain the main access token');
  // the same file always gets the same key, so a link can be reopened or copied again
  assert.equal(keyOf(await share(t, { owner: 'tam', kind: 'outputs', name: 'bao-cao.md' })), u.searchParams.get('k'));
}));

test('POST /api/share refuses unknown rooms, bad kinds, missing files and paths that leave the folder', () => withArtifacts(async (t) => {
  assert.equal((await share(t, { owner: 'nobody', kind: 'outputs', name: 'bao-cao.md' })).status, 400);
  assert.equal((await share(t, { owner: 'tam', kind: 'secrets', name: 'bao-cao.md' })).status, 400);
  assert.equal((await share(t, { owner: 'tam', kind: 'outputs', name: 'khong-co.md' })).status, 404);
  const bad = await share(t, { owner: 'tam', kind: 'outputs', name: '../uploads/bao-cao.md' });
  assert.ok(bad.status >= 400 && bad.status < 500, `status ${bad.status}`);
  assert.equal((await t.call('POST', '/api/share', {})).status, 400);
}));

test('POST /api/share needs the main access token: without it nobody can mint a link', () => withArtifacts(async (t) => {
  const r = await t.raw({ method: 'POST', path: '/api/share', headers: { Origin: t.base, 'Content-Type': 'application/json' } }, JSON.stringify({ owner: 'tam', kind: 'outputs', name: 'bao-cao.md' }));
  assert.equal(r.status, 401);
}));

test('a share key opens that one file read-only, with no cookie at all', () => withArtifacts(async (t) => {
  const k = keyOf(await share(t, { owner: 'tam', kind: 'outputs', name: 'bao-cao.md' }));
  const file = `/api/file/tam/outputs/bao-cao.md`;
  const ok = await anon(t, `${file}?k=${k}`);
  assert.equal(ok.status, 200);
  assert.match(ok.text, /nội dung/);
  assert.equal((await anon(t, file)).status, 401, 'no key');
  assert.equal((await anon(t, `${file}?k=${k.replace(/.$/, k.endsWith('0') ? '1' : '0')}`)).status, 401, 'wrong key');
  assert.equal((await anon(t, `${file}?k=`)).status, 401, 'empty key');
  assert.equal((await anon(t, `${file}?k=${k.slice(0, 10)}`)).status, 401, 'short key');
  // the key does not stretch to another file, another folder kind or another room
  assert.equal((await anon(t, `/api/file/tam/outputs/khac.md?k=${k}`)).status, 401);
  assert.equal((await anon(t, `/api/file/tam/uploads/bao-cao.md?k=${k}`)).status, 401, 'same name in uploads');
  assert.equal((await anon(t, `/api/file/group/outputs/bao-cao.md?k=${k}`)).status, 401);
}));

test('a share key never lets a request change or delete anything, or reach the rest of the API', () => withArtifacts(async (t) => {
  const k = keyOf(await share(t, { owner: 'tam', kind: 'outputs', name: 'bao-cao.md' }));
  const file = `/api/file/tam/outputs/bao-cao.md?k=${k}`;
  assert.equal((await anon(t, file, 'DELETE')).status, 401);
  assert.ok(fs.existsSync(path.join(t.app.store.outputsDir('tam'), 'bao-cao.md')), 'the file is still there');
  assert.equal((await anon(t, `/api/state?k=${k}`)).status, 401);
  assert.equal((await anon(t, `/api/rooms/tam/messages?k=${k}`)).status, 401);
  assert.equal((await anon(t, `/api/share?k=${k}`, 'POST')).status, 401);
  assert.equal((await anon(t, `/?k=${k}`)).status, 401);
  assert.equal((await anon(t, `/app.js?k=${k}`)).status, 401);
}));

test('the share page and the files it needs load without a cookie, while the main page and app code stay private', () => withArtifacts(async (t) => {
  for (const f of ['/share.html', '/share.js', '/viewer.js', '/style.css', '/theme.js', '/excalidraw.js', '/vendor/mermaid.min.js']) {
    assert.equal((await anon(t, f)).status, 200, f);
  }
  for (const f of ['/', '/index.html', '/app.js', '/local.js']) assert.equal((await anon(t, f)).status, 401, f);
  const page = (await anon(t, '/share.html')).text;
  assert.match(page, /viewer\.js/);
  assert.doesNotMatch(page, /meopaw_token|Bearer/);
}));

test('a signed-in browser can delete from the share page, and the same call refuses a missing file afterwards', () => withArtifacts(async (t) => {
  const file = '/api/file/tam/outputs/khac.md';
  assert.equal((await t.call('DELETE', file)).status, 200);
  assert.ok(!fs.existsSync(path.join(t.app.store.outputsDir('tam'), 'khac.md')));
  assert.equal((await share(t, { owner: 'tam', kind: 'outputs', name: 'khac.md' })).status, 404);
}));

test('the share page, the viewer and the artifact rows ship the pieces the design needs', async () => {
  const t = await startApp();
  try {
    const page = (await t.call('GET', '/share.html')).text;
    for (const id of ['id="back"', 'id="title"', 'id="del"', 'id="main"']) assert.ok(page.includes(id), id);
    const idx = (await t.call('GET', '/')).text;
    assert.ok(idx.indexOf('/viewer.js') > 0 && idx.indexOf('/viewer.js') < idx.indexOf('/app.js'));
    const app = (await t.call('GET', '/app.js')).text;
    for (const mark of ['rowMenu', 'shareFile', 'askDelFile', 'delFileOk', 'class="kebab"', "{ full: true }", 'presMenu', 'avLink']) assert.ok(app.includes(mark), mark);
    // artifact rows carry no inline Xem / Tải xuống / Xóa buttons any more, only the three-dot menu
    const row = app.slice(app.indexOf('item art'), app.indexOf('item art') + 900);
    assert.ok(!/>Xem<|>Tải xuống<|>Xóa</.test(row), 'row still has text buttons');
    // the sleep and wake buttons are gone from the room header; presence is a menu
    assert.ok(!/>Cho ngủ<|>Đánh thức</.test(app));
    const css = (await t.call('GET', '/style.css')).text;
    for (const mark of ['.kebab', '#ctx', '.sharebar', '.pres', '.avb']) assert.ok(css.includes(mark), mark);
  } finally { await t.cleanup(); }
});

test('the share page can scroll and keeps Delete and Back hidden when signed out', async () => {
  const t = await startApp();
  try {
    const css = (await t.call('GET', '/style.css')).text;
    // the app page has overflow:hidden on body; the share page must override it or long files cannot be scrolled
    assert.match(css, /body\.sharepage\{[^}]*overflow:auto/);
    assert.match(css, /\[hidden\]\{display:none !important\}/);
  } finally { await t.cleanup(); }
});

test('the viewer dialog has no footer buttons; extra actions sit in the header and the file opens on its own page', async () => {
  const t = await startApp();
  try {
    const app = (await t.call('GET', '/app.js')).text;
    const fn = app.slice(app.indexOf('async function openViewerAt'), app.indexOf('/* ---------- agents / skills UI'));
    for (const gone of ['Mở tab mới', 'Tải xuống', '>Xong<', 'foot']) assert.ok(!fn.includes(gone), `the dialog still has ${gone}`);
    assert.ok(fn.includes('Mở trang riêng') && fn.includes('data-act="shareFile"'));
    assert.ok(fn.includes('Xem dạng thô'));
    // files that are not in uploads or outputs (shown by an agent) have no own page, so no button is offered
    assert.ok(app.includes("['uploads', 'outputs'].includes(kind) && !String(owner).startsWith('ext:') ?"));   // no own page for files sent to a terminal session
  } finally { await t.cleanup(); }
});
