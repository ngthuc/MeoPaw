import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startApp } from './helpers.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('the bundled diagram library is served as script and is not loaded until a document needs it', async () => {
  const t = await startApp();
  try {
    const lib = await t.call('GET', '/vendor/mermaid.min.js');
    assert.equal(lib.status, 200);
    assert.match(lib.headers.get('content-type'), /javascript/);
    assert.match(lib.headers.get('content-security-policy'), /script-src 'self'/);
    assert.ok(lib.text.length > 1_000_000);
    const page = await t.call('GET', '/');
    assert.doesNotMatch(page.text, /mermaid/i, 'index.html must not load the diagram library up front');
    const app = await t.call('GET', '/app.js');
    assert.match(app.text, /securityLevel: 'strict'/);
  } finally { await t.cleanup(); }
});

test('the diagram library ships with its license and is not pulled from the network', () => {
  assert.match(fs.readFileSync(`${root}web/vendor/mermaid.LICENSE`, 'utf8'), /MIT License/);
  const app = fs.readFileSync(`${root}web/app.js`, 'utf8');
  assert.doesNotMatch(app, /cdn\.|unpkg|jsdelivr/i);
  assert.ok(JSON.parse(fs.readFileSync(`${root}package.json`, 'utf8')).files.includes('web'));
});

test('the page ships zoom controls for diagrams and a full-screen toggle for the viewer dialog', async () => {
  const t = await startApp();
  try {
    const app = (await t.call('GET', '/app.js')).text;
    for (const mark of ['mmSetup', 'mmZoom', 'cardFull', "'viewer'"]) assert.ok(app.includes(mark), mark);
    const css = (await t.call('GET', '/style.css')).text;
    for (const mark of ['.mmfull', '.card.viewer.full', '.mmtools']) assert.ok(css.includes(mark), mark);
    // the viewer dialog is opened through one helper, so every viewer gets the toggle
    assert.ok(!/openModal\([^)]*, foot, true\)/.test(app), 'a viewer still opens without the viewer variant');
  } finally { await t.cleanup(); }
});
