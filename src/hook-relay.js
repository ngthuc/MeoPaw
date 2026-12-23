/*
 * Sits between one Claude Code hook and a running MeoPaw.
 *
 *   node hook-relay.mjs <port> [seconds to wait]
 *
 * Claude Code writes the hook payload to stdin. This script posts it to MeoPaw on 127.0.0.1 and prints
 * MeoPaw's answer (if there is one) on stdout. When MeoPaw is not running, refuses the token, or takes too
 * long, it prints nothing and exits 0, so stopping MeoPaw does not leave an error line on every tool call.
 *
 * It uses only Node's built-in modules and is copied to <data dir>/hook-relay.mjs by `meopaw hooks install`.
 * The hook token is read from <data dir>/hook-token, so it is not written into Claude Code's settings.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = Number(process.argv[2]);
const wait = Math.min(120, Math.max(1, Number(process.argv[3]) || 4)) * 1000;
const quit = () => process.exit(0);

if (!Number.isInteger(port) || port < 1 || port > 65535) quit();
let token = '';
try { token = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'hook-token'), 'utf8').trim(); } catch { quit(); }

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('error', quit);
process.stdin.on('end', () => {
  const body = Buffer.concat(chunks);
  if (!body.length) quit();
  const req = http.request({
    host: '127.0.0.1', port, path: '/api/hook', method: 'POST', timeout: wait,
    headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, 'X-MeoPaw-Hook-Token': token },
  }, (res) => {
    const out = [];
    res.on('data', (c) => out.push(c));
    res.on('error', quit);
    res.on('end', () => {
      const text = Buffer.concat(out).toString('utf8').trim();
      if (res.statusCode === 200 && text.startsWith('{')) process.stdout.write(text + '\n', quit); else quit();
    });
  });
  req.on('timeout', () => { req.destroy(); quit(); });
  req.on('error', quit);
  req.end(body);
});
setTimeout(quit, wait + 2000).unref();
