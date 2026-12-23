import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startApp } from './helpers.js';

const root = new URL('../', import.meta.url).pathname;
const anon = (t, p) => t.raw({ method: 'GET', path: p, headers: { Origin: t.base } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pngSize = (buf) => ({ sig: buf.subarray(0, 8).toString('hex'), w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });

test('the logo icons are real PNGs of the right size and stay small', () => {
  for (const [file, px, max] of [['logo-64.png', 64, 12_000], ['logo-192.png', 192, 60_000]]) {
    const buf = fs.readFileSync(`${root}web/${file}`);
    const s = pngSize(buf);
    assert.equal(s.sig, '89504e470d0a1a0a', `${file} is a PNG`);
    assert.deepEqual([s.w, s.h], [px, px], file);
    assert.ok(buf.length < max, `${file} is ${buf.length} bytes`);
  }
});

test('the pages use the logo: favicon, brand image, loading overlay; the old letter badge is gone', async () => {
  const t = await startApp();
  try {
    const page = (await t.call('GET', '/')).text;
    assert.match(page, /<link rel="icon" type="image\/png" href="\/logo-64\.png">/);
    assert.match(page, /<span class="logo"><img src="\/logo-64\.png"/);
    assert.ok(!page.includes('<span class="logo">M</span>'));
    assert.match(page, /<div id="loading" class="on" role="status" aria-live="polite"[^>]*><img src="\/logo-192\.png"/);
    // the overlay comes first in the body, so the very first paint already has it
    assert.ok(page.indexOf('id="loading"') < page.indexOf('class="app"'));
    const share = (await t.call('GET', '/share.html')).text;
    assert.match(share, /<link rel="icon" type="image\/png" href="logo-64\.png">/);
    assert.match(share, /id="loading" class="on"/);
    assert.match(share, /class="sharelogo" src="logo-64\.png"/);
    // every image the pages mention is really served, as an image
    for (const f of ['/logo-64.png', '/logo-192.png']) {
      const r = await t.call('GET', f);
      assert.equal(r.status, 200, f); assert.equal(r.headers.get('content-type'), 'image/png', f);
    }
  } finally { await t.cleanup(); }
});

test('the share page gets its icons without a cookie, and nothing else of the app opens', async () => {
  const t = await startApp();
  try {
    for (const f of ['/logo-64.png', '/logo-192.png']) {
      const r = await anon(t, f);
      assert.equal(r.status, 200, f);
    }
    assert.equal((await anon(t, '/')).status, 401);
    assert.equal((await anon(t, '/app.js')).status, 401);
  } finally { await t.cleanup(); }
});

test('the loading overlay covers the screen, dims and blurs it, and blinks unless motion is reduced', () => {
  const css = fs.readFileSync(`${root}web/style.css`, 'utf8');
  assert.match(css, /#loading\{[^}]*position:fixed;inset:0[^}]*display:none[^}]*backdrop-filter:blur/);
  assert.match(css, /#loading\.on\{display:grid\}/);
  assert.match(css, /#loading img\{[^}]*animation:mpblink/);
  assert.match(css, /@keyframes mpblink\{0%,100%\{opacity:\.2[^}]*\}50%\{opacity:1/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{#loading img\{animation:none/);
});

test('loading is wired to the page boot, room switch, file viewer, share link, the local view and the share page', () => {
  const app = fs.readFileSync(`${root}web/app.js`, 'utf8');
  assert.match(app, /connect\(\);\n\s*loading\.stop\(\);/, 'boot turns the first overlay off');
  assert.match(app, /async function openRoom[\s\S]*?withLoading\(/);
  assert.match(app, /viewerBody\(url, name\)\)[\s\S]{0,40}catch/);
  assert.match(app, /withLoading\(\(\) => api\('POST', '\/api\/share'/);
  assert.match(fs.readFileSync(`${root}web/local.js`, 'utf8'), /withLoading\(\(\) => act\(localLoad\)\)/);
  assert.match(fs.readFileSync(`${root}web/share.js`, 'utf8'), /loading\.stop\(\)/);
  // sending a message or stopping an agent goes through act() and must not cover the screen
  assert.doesNotMatch(app, /const act = async \(fn\) => \{[^}]*withLoading/);
});

/* the timing rules of the overlay, run for real with a stand-in for the page element */
function makeLoading() {
  const src = fs.readFileSync(`${root}web/viewer.js`, 'utf8');
  const code = src.match(/const loading = \{[\s\S]*?\n\};\nconst withLoading = .*\n/)[0];
  const log = [];
  const el = { classList: { toggle: (c, on) => log.push(on) } };
  const { loading, withLoading } = new Function('document', `${code}; return { loading, withLoading };`)({ getElementById: () => el });
  return { loading, withLoading, log, on: () => log.at(-1) === true };
}

test('a quick load never shows the overlay; a slow one shows it and keeps it long enough not to flash', async () => {
  const { loading, withLoading, log, on } = makeLoading();
  loading.stop();                                  // the page boot finished (the overlay started on)
  await wait(420); assert.equal(on(), false, 'the first overlay goes away');
  log.length = 0;
  await withLoading(() => wait(30));               // fast
  await wait(250); assert.equal(log.length, 0, 'a 30 ms load must not touch the overlay');
  const slow = withLoading(() => wait(260));       // slow
  await wait(200); assert.equal(on(), true, 'shown after 150 ms');
  await slow;                                      // finished about 110 ms after it appeared
  assert.equal(on(), true, 'still there right after the load: kept for at least 350 ms');
  await wait(400); assert.equal(on(), false, 'gone afterwards');
});

test('overlapping loads keep the overlay until the last one is done, and a failing load still releases it', async () => {
  const { loading, withLoading, on } = makeLoading();
  loading.stop(); await wait(420);
  const a = withLoading(() => wait(300)), b = withLoading(() => wait(700));
  await wait(220); assert.equal(on(), true);
  await a; await wait(250); assert.equal(on(), true, 'the second load is still running');
  await b; await wait(60); assert.equal(on(), false, 'shown for over 350 ms already, so it goes as soon as the last load ends');
  await assert.rejects(withLoading(async () => { await wait(10); throw new Error('boom'); }), /boom/);
  assert.equal(loading.n, 0, 'the counter is released after an error');
});
