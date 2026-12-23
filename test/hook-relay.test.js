import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { startApp } from './helpers.js';
import { installHooks, uninstallHooks, syncHooks, hooksInstalled, hooksKind, hooksPorts, buildHooks, ensureRelay, loadHookToken, HOOK_EVENTS, RELAY_FILE } from '../src/hooks.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const payload = (extra = {}) => JSON.stringify({ session_id: 's-relay', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: '/x', ...extra });
/* The server of these tests runs in this same process, so the relay must run asynchronously (never spawnSync). */
const run = (cmd, args, input, opts = {}) => new Promise((resolve, reject) => {
  const c = spawn(cmd, args, opts); let stdout = '', stderr = '';
  const timer = setTimeout(() => { c.kill(); reject(new Error('relay did not finish')); }, 15000);
  c.stdout.on('data', (d) => (stdout += d)); c.stderr.on('data', (d) => (stderr += d));
  c.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  c.stdin.end(input);
});
/** Runs the exact command Claude Code would run for one hook, with the payload on stdin. */
const runHook = (settingsFile, event, input) => {
  const h = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).hooks[event][0].hooks[0];
  return run(h.command, [], input, { shell: true });
};

test('installing with a data folder writes command hooks that run the relay, and keeps the token out of the settings file', () => {
  const dir = tmp('mp-rl-'), data = tmp('mp-rl-d-'), file = path.join(dir, 'settings.json');
  try {
    installHooks(file, { port: 9898, token: 'x', dataDir: data });
    const text = fs.readFileSync(file, 'utf8'), token = loadHookToken(data);
    assert.ok(!text.includes(token), 'the hook token must not be written into Claude Code settings');
    assert.ok(fs.existsSync(path.join(data, RELAY_FILE)), 'relay copied to the data folder');
    const h = JSON.parse(text).hooks.PreToolUse[0].hooks[0];
    assert.equal(h.type, 'command');
    assert.match(h.command, /hook-relay\.mjs" 9898 4$/);
    assert.equal(hooksKind(file), 'relay');
    assert.deepEqual(hooksPorts(file), [9898]);
    assert.equal(hooksInstalled(file).length, HOOK_EVENTS.length);
    assert.equal(uninstallHooks(file), HOOK_EVENTS.length);
    assert.equal(hooksKind(file), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); }
});

test('without a data folder the old HTTP hooks are still built, and sync moves them to the relay when a data folder is given', () => {
  const dir = tmp('mp-rl-'), data = tmp('mp-rl-d-'), file = path.join(dir, 'settings.json');
  try {
    assert.equal(buildHooks({ port: 1234, token: 't' }).PreToolUse[0].hooks[0].type, 'http');
    installHooks(file, { port: 9898, token: 't' });
    assert.equal(hooksKind(file), 'http');
    assert.deepEqual(syncHooks([file], { port: 9898, token: 't' }), [], 'no data folder: nothing to migrate to');
    const done = syncHooks([file], { port: 9898, token: 't', dataDir: data });
    assert.equal(done.length, 1);
    assert.equal(hooksKind(file), 'relay');
    assert.equal(hooksInstalled(file).length, HOOK_EVENTS.length);   // no duplicates
    assert.deepEqual(syncHooks([file], { port: 9898, token: 't', dataDir: data }), [], 'already on the relay and on the right port');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); }
});

test('the relay delivers an event to a running MeoPaw', async () => {
  const t = await startApp();
  const dir = tmp('mp-rl-'), file = path.join(dir, 'settings.json');
  try {
    installHooks(file, { port: t.port, token: 'x', dataDir: t.dataDir });
    const before = (await t.call('GET', '/api/local')).json.hooks.received;
    const r = await runHook(file, 'PreToolUse', payload());
    assert.equal(r.status, 0); assert.equal(r.stderr, '');
    assert.equal((await t.call('GET', '/api/local')).json.hooks.received, before + 1);
  } finally { await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('with MeoPaw stopped the relay prints nothing and exits 0, so Claude Code shows no hook error', async () => {
  const t = await startApp();
  const dir = tmp('mp-rl-'), file = path.join(dir, 'settings.json');
  const port = t.port, data = t.dataDir;
  try {
    installHooks(file, { port, token: 'x', dataDir: data });
    await t.srv.close();   // MeoPaw is stopped; nothing listens on that port now
    for (const ev of ['PreToolUse', 'PostToolUse', 'PermissionRequest', 'Stop']) {
      const r = await runHook(file, ev, payload({ hook_event_name: ev }));
      assert.equal(r.status, 0, ev); assert.equal(r.stdout, '', ev); assert.equal(r.stderr, '', ev);
    }
  } finally { fs.rmSync(data, { recursive: true, force: true }); fs.rmSync(t.cwd, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a wrong hook token is refused by MeoPaw and the relay stays quiet about it', async () => {
  const t = await startApp();
  const dir = tmp('mp-rl-'), file = path.join(dir, 'settings.json');
  try {
    installHooks(file, { port: t.port, token: 'x', dataDir: t.dataDir });
    fs.writeFileSync(path.join(t.dataDir, 'hook-token'), 'f'.repeat(48) + '\n');   // the server still holds the old one in memory
    const before = (await t.call('GET', '/api/local')).json.hooks.received;
    const r = await runHook(file, 'PreToolUse', payload());
    assert.equal(r.status, 0); assert.equal(r.stdout, ''); assert.equal(r.stderr, '');
    assert.equal((await t.call('GET', '/api/local')).json.hooks.received, before, 'nothing was accepted');
  } finally { await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the relay hands MeoPaw\'s JSON answer back to Claude Code on stdout (permission decisions)', async () => {
  const data = tmp('mp-rl-d-');
  ensureRelay(data);
  let seen;
  const answer = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', () => { seen = { url: req.url, token: req.headers['x-meopaw-hook-token'], body: b }; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(answer)); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    const r = await run(process.execPath, [path.join(data, RELAY_FILE), String(port), '4'], payload({ hook_event_name: 'PermissionRequest' }));
    assert.equal(r.status, 0); assert.equal(r.stderr, '');
    assert.deepEqual(JSON.parse(r.stdout), answer);
    assert.equal(seen.url, '/api/hook');
    assert.equal(seen.token, loadHookToken(data));
    assert.equal(JSON.parse(seen.body).hook_event_name, 'PermissionRequest');
  } finally { srv.close(); fs.rmSync(data, { recursive: true, force: true }); }
});
