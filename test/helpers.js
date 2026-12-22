import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../src/server.js';

export async function startApp(extra = {}) {
  process.env.MEOPAW_MOCK_DELAY = '0';
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-test-'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'meopaw-cwd-'));
  const srv = await createApp({ dataDir, cwd, mock: true, concurrency: 2, version: 'test', ...extra });
  const port = await srv.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const headers = { Cookie: `meopaw_token=${srv.token}`, Origin: base };
  const call = async (method, p, body, h = {}) => {
    const r = await fetch(base + p, { method, headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...h }, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text, headers: r.headers };
  };
  const raw = (opts, body) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, ...opts }, (res) => { let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => resolve({ status: res.statusCode, text: t })); });
    r.on('error', reject); if (body) r.write(body); r.end();
  });
  const cleanup = async () => { await srv.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true }); };
  return { srv, app: srv.app, dataDir, cwd, port, base, headers, call, raw, cleanup };
}

export const until = async (fn, ms = 5000) => {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error('timeout waiting for condition');
};
