import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp, until } from './helpers.js';
import { resolveShown, ShowError } from '../src/showfile.js';

const roots = (...ps) => ps.map((p) => ({ path: p, mode: 'rw' }));

test('resolveShown accepts files inside a granted folder, also given relative to the cwd', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-sf-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.md'), '# a');
    const r = resolveShown({ roots: roots(dir), cwd: dir, raw: 'a.md' });
    assert.equal(r.name, 'a.md');
    assert.equal(r.file, fs.realpathSync(path.join(dir, 'a.md')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('resolveShown refuses missing files, folders, outside paths, .. and symlinks that leave the folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-sf-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-sf-out-'));
  try {
    fs.writeFileSync(path.join(out, 'secret.md'), 'x');
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.symlinkSync(path.join(out, 'secret.md'), path.join(dir, 'link.md'));
    const bad = (raw) => assert.throws(() => resolveShown({ roots: roots(dir), cwd: dir, raw }), ShowError);
    bad('missing.md'); bad('sub'); bad(path.join(out, 'secret.md')); bad('../' + path.basename(out) + '/secret.md'); bad('link.md'); bad(''); bad('a\0b');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); }
});

test('an agent can show a file outside outputs; the card is served, and refused once the path leaves the agent folders', async () => {
  const t = await startApp();
  try {
    const doc = path.join(t.cwd, 'tai-lieu.md');
    fs.writeFileSync(doc, '# Tài liệu\n\nxin chào');
    await t.call('POST', '/api/agents', { name: 'tam' });
    const sent = await t.call('POST', '/api/rooms/tam/send', { text: 'mở tai-lieu.md' });
    assert.ok(sent.status < 300, sent.text);
    const card = await until(() => t.app.store.messages('tam').find((m) => m.role === 'file'));
    assert.equal(card.files[0].name, 'tai-lieu.md');
    const r = await t.call('GET', `/api/shown/tam/${card.id}/0`);
    assert.equal(r.status, 200);
    assert.match(r.text, /xin chào/);
    assert.equal((await t.call('GET', `/api/shown/tam/${card.id}/1`)).status, 404);
    assert.equal((await t.call('GET', `/api/shown/tam/khong-co/0`)).status, 404);
    assert.equal((await t.call('GET', `/api/shown/nobody/${card.id}/0`)).status, 404);
    // the card itself cannot be turned into a path to another file
    card.files[0].path = '/etc/hostname';
    assert.equal((await t.call('GET', `/api/shown/tam/${card.id}/0`)).status, 403);
  } finally { await t.cleanup(); }
});

test('showing a file outside the agent folders is refused with a message', async () => {
  const t = await startApp();
  try {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-sf-out-'));
    fs.writeFileSync(path.join(other, 'ngoai.md'), 'x');
    await t.call('POST', '/api/agents', { name: 'tam' });
    await t.call('POST', '/api/rooms/tam/send', { text: `mở ${path.join(other, 'ngoai.md')}` });
    const m = await until(() => t.app.store.messages('tam').find((x) => x.role === 'tool' && x.tool?.name === 'show_file' && x.tool.state !== 'run'));
    assert.equal(m.tool.state, 'denied');
    assert.equal(t.app.store.messages('tam').some((x) => x.role === 'file'), false);
    fs.rmSync(other, { recursive: true, force: true });
  } finally { await t.cleanup(); }
});
