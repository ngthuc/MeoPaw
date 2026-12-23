import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { WebSocketServer } from 'ws';
import { Store } from './store.js';
import { Skills } from './skills.js';
import { Runner } from './runner.js';
import { Sessions } from './sessions.js';
import { Scheduler } from './scheduler.js';
import { LocalClaude, defaultClaudeDir, isSessionId, pickLive, describeLive } from './claude-local.js';
import { Bridge, mockEngine, sdkEngine } from './bridge.js';
import { HookHub, HOOK_PATH, HOOK_HEADER, loadHookToken, hooksInstalled } from './hooks.js';
import { Terminals } from './pty.js';
import { rootsFor } from './agent-real.js';
import { resolveShown, ShowError } from './showfile.js';
import { MIME, expandHome, isAgentName, isSkillName, safeFileName, within, listDir, clip, now, nid } from './util.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const MODELS = ['default', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'];
const PERMS = ['default', 'acceptEdits', 'plan'];
const COOKIE = 'meopaw_token';
const require = createRequire(import.meta.url);
const VENDOR = { '/vendor/xterm.js': '@xterm/xterm/lib/xterm.js', '/vendor/xterm.css': '@xterm/xterm/css/xterm.css', '/vendor/addon-fit.js': '@xterm/addon-fit/lib/addon-fit.js' };
const MAX_UPLOAD = 100 * 1024 * 1024;
const MAX_ATTACH = 8;

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

export async function createApp(opts) {
  const store = new Store(opts.dataDir);
  const skills = new Skills(store);
  skills.seed();
  const engine = opts.mock ? await import('./agent-mock.js') : await import('./agent-real.js');
  const runner = new Runner(store, engine, opts);
  const sessions = new Sessions({ store, runner, engine, opts });
  runner.sessions = sessions;
  const scheduler = new Scheduler({ store, runner, concurrency: opts.concurrency });
  const claudeDir = opts.claudeDir || defaultClaudeDir();
  const sdkFns = opts.mock ? {} : await import('@anthropic-ai/claude-agent-sdk').then((m) => ({ listSessions: m.listSessions, getSessionMessages: m.getSessionMessages })).catch(() => ({}));
  const local = new LocalClaude({ dir: claudeDir, ...sdkFns, ...(opts.localDeps || {}), isOwn: (id) => store.state.agents.some((a) => a.sessionId === id) || sessions.liveIds().has(id), hide: (cwd) => sameDir(cwd, path.join(opts.dataDir, 'bridge')) });
  const bridge = new Bridge({ store, dataDir: opts.dataDir, mock: !!opts.mock, engine: opts.bridgeEngine || (opts.mock ? mockEngine : sdkEngine) });
  const hooks = new HookHub({ store, token: loadHookToken(opts.dataDir), hasViewers: () => clients.size > 0, holdMs: opts.hookHoldMs });
  const terms = new Terminals({ store, claudeBin: opts.claudeBin, load: opts.loadPty });
  const app = { store, skills, runner, sessions, scheduler, opts, local, bridge, hooks, terms };
  opts.app = app;

  if (!store.state.agents.length) {
    store.state.agents.push(newAgent({ name: 'assistant', role: 'Trợ lý chung cho dự án hiện tại', skills: ['report-writer'] }, opts));
    store.flush();
  }

  const token = opts.token || crypto.randomBytes(24).toString('hex');
  const clients = new Set();
  let port = 0;

  /* ---------- helpers ---------- */
  const publicAgent = (a) => ({ ...a, sessionId: undefined, hasSession: !!a.sessionId, awake: sessions.isAwake(a.name), live: sessions.isLive(a.name), pid: sessions.pid(a.name) || undefined, status: runner.status(a.name), queued: runner.state(a.name).queue.length, pending: runner.pending(a.name) });
  const snapshot = () => ({ agents: store.state.agents.map(publicAgent), skills: skills.list(), tasks: store.state.tasks, cwd: opts.cwd, dataDir: opts.dataDir, mock: !!opts.mock, models: MODELS, perms: PERMS, apiKeyInEnv: !!process.env.ANTHROPIC_API_KEY, version: opts.version });
  const pushAgents = () => store.emit('event', { t: 'agents', agents: store.state.agents.map(publicAgent) });
  sessions.onChange = () => pushAgents();
  const pushSkills = () => store.emit('event', { t: 'skills', skills: skills.list() });
  const roomOk = (r) => r === 'group' || !!store.agent(r);
  const ownerFiles = (owner) => ({ uploads: listDir(store.uploadsDir(owner)), outputs: listDir(store.outputsDir(owner)) });

  function roomFiles(room) {
    if (room !== 'group') return { uploads: ownerFiles(room).uploads.map((f) => ({ ...f, owner: room })), outputs: ownerFiles(room).outputs.map((f) => ({ ...f, owner: room })) };
    const outputs = [];
    for (const o of ['group', ...store.state.agents.map((a) => a.name)]) for (const f of listDir(store.outputsDir(o))) outputs.push({ ...f, owner: o });
    outputs.sort((a, b) => b.mtime - a.mtime);
    return { uploads: listDir(store.uploadsDir('group')).map((f) => ({ ...f, owner: 'group' })), outputs };
  }

  function compileReport() {
    const rows = store.state.agents.map((a) => {
      const ts = store.state.tasks.filter((t) => t.agent === a.name);
      const last = [...store.messages(a.name)].reverse().find((m) => m.role === 'user');
      return { n: a.name, s: runner.isBusy(a.name) ? 'Đang chạy' : sessions.isAwake(a.name) ? 'Sẵn sàng' : 'Vắng mặt', q: ts.length, d: ts.filter((t) => t.status === 'done').length, f: ts.filter((t) => t.status === 'failed').length, a: listDir(store.outputsDir(a.name)).length, l: last ? clip(last.text, 48) : 'Chưa có' };
    });
    const total = rows.reduce((s, r) => s + r.q, 0), arts = rows.reduce((s, r) => s + r.a, 0);
    const text = `${rows.length} agent · ${total} task · ${arts} artifact · ${rows.filter((r) => r.s === 'Đang chạy').length} agent đang chạy.`;
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const file = `tong-hop-${stamp}.md`;
    const md = `# Tổng hợp báo cáo\n\n${new Date().toLocaleString('vi-VN')}\n\n${text}\n\n| Agent | Trạng thái | Task | Xong | Lỗi | Artifact | Việc gần nhất |\n|---|---|---|---|---|---|---|\n${rows.map((r) => `| @${r.n} | ${r.s} | ${r.q} | ${r.d} | ${r.f} | ${r.a} | ${r.l.replace(/\|/g, '/')} |`).join('\n')}\n`;
    fs.writeFileSync(path.join(store.outputsDir('group'), file), md);
    store.post('group', { role: 'report', who: 'Tổng hợp', owner: 'group', text, rows, artifacts: [file] });
    store.emit('event', { t: 'files', room: 'group' });
  }

  function groupSend(text) {
    store.post('group', { role: 'user', who: 'bạn', text });
    if (text.trim() === '/report') return compileReport();
    if (text.trim() === '/help') return void store.post('group', { role: 'sys', text: 'Lệnh: /report · @agent nội dung để giao việc' });
    if (text.startsWith('/')) return void store.post('group', { role: 'sys', text: 'Lệnh không tồn tại. Gõ /help.' });
    const mentioned = [...new Set([...text.matchAll(/@([A-Za-z0-9_-]+)/g)].map((m) => m[1]))];
    const names = mentioned.filter((n) => store.agent(n));
    const picked = new Map(mentioned.filter((n) => !store.agent(n)).map((n) => [n, liveByName(n)]));
    const outside = [...picked].filter(([, r]) => r.one).map(([n]) => n);
    let ambiguous = false;
    for (const [n, r] of picked) {
      if (r.many.length > 1) ambiguous = true;
      if (r.many.length > 1) store.post('group', { role: 'sys', error: true, text: `Có ${r.many.length} phiên claude tên @${n}: ${r.many.map(describeLive).join('; ')}. Viết @mã (vài ký tự đầu của mã phiên) để chọn đúng phiên.` });
    }
    if (ambiguous && !names.length && !outside.length) return;
    if (names.length || outside.length) {
      const task = text.replace(/@[A-Za-z0-9_-]+/g, '').trim();
      if (!task) return void store.post('group', { role: 'sys', text: 'Hãy viết nội dung yêu cầu sau @tên' });
      for (const n of names) {
        const t = scheduler.create({ title: task, prompt: task, agent: n, priority: 6, fromGroup: true });
        store.post('group', { role: 'sys', text: `Đã giao task ${t.id} cho @${n}. Nếu agent ở chế độ “hỏi trước”, hãy cho phép thao tác trong phòng của agent.` });
      }
      for (const n of outside) {
        bridge.send(picked.get(n).one, task)
          .then(() => store.post('group', { role: 'sys', text: `Đã nhắn tới phiên @${n}. Phản hồi hiện trong phòng của phiên đó.` }))
          .catch((e) => store.post('group', { role: 'sys', text: `Không nhắn được tới @${n}: ${e.message}`, error: true }));
      }
    } else if (/(báo cáo|tổng hợp|report)/i.test(text)) compileReport();
    else store.post('group', { role: 'sys', text: 'Dùng @tên-agent để giao việc hoặc /report để tổng hợp' });
  }

  /**
   * Files the user attached to a message must already be in the room's uploads folder (the page uploads them first).
   * Only names that really are files there are accepted, so a message cannot point the agent at any other path.
   */
  /** Files sent to a claude session in a terminal wait here until that session reads them. */
  const sessionFilesDir = (id) => path.join(opts.dataDir, 'session-uploads', id);

  function attachments(room, names) { return attachmentsIn(store.uploadsDir(room), names); }

  /** Files that a message may carry: real files directly inside `dir`, by name. */
  function attachmentsIn(dir, names) {
    if (names === undefined || names === null) return [];
    if (!Array.isArray(names) || names.length > MAX_ATTACH) throw new HttpError(400, `Đính kèm tối đa ${MAX_ATTACH} tệp mỗi tin`);
    const out = [], seen = new Set();
    for (const n of names) {
      if (typeof n !== 'string' || safeFileName(n) !== n || seen.has(n)) throw new HttpError(400, 'Tên tệp đính kèm không hợp lệ');
      seen.add(n);
      const file = path.join(dir, n);
      let st; try { st = fs.statSync(file); } catch { st = null; }
      if (!within(dir, file) || !st || !st.isFile()) throw new HttpError(400, `Không thấy tệp đính kèm “${n}” trong thư mục tải lên`);
      out.push({ name: n, size: st.size, path: file, image: /\.(png|jpe?g|gif|webp)$/i.test(n) });
    }
    return out;
  }

  function agentSend(name, text, files = []) {
    store.post(name, { role: 'user', who: 'bạn', text, ...(files.length ? { attach: files.map(({ name: n, size, image }) => ({ name: n, size, image })) } : {}) });
    if (text.startsWith('/')) return agentCommand(name, text);
    // the agent reads the files itself (the Read tool shows images), so it gets their real paths
    const note = files.length ? `\n\n[Tệp đính kèm, đọc bằng công cụ Read:\n${files.map((f) => `- ${f.path}`).join('\n')}]` : '';
    runner.send(name, (text || 'Xem tệp đính kèm.') + note, {});
  }

  function agentCommand(name, text) {
    const a = store.agent(name), c = text.trim().split(/\s+/)[0];
    const sys = (t) => store.post(name, { role: 'sys', text: t });
    if (c === '/help') sys('Lệnh: /help · /skills · /files · /dirs · /clear');
    else if (c === '/skills') sys(a.skills.length ? `Skill đã nạp: ${a.skills.join(', ')}` : 'Chưa nạp skill nào');
    else if (c === '/files') { const f = ownerFiles(name); sys(`Tải lên: ${f.uploads.map((x) => x.name).join(', ') || '(trống)'} · Artifacts: ${f.outputs.map((x) => x.name).join(', ') || '(trống)'}`); }
    else if (c === '/dirs') sys(`Thư mục: ${a.dirs.map((d) => `${d.path} (${d.mode})`).join(', ')}`);
    else if (c === '/clear') { store.clearRoom(name); a.sessionId = undefined; store.save(); sessions.restart(name).catch(() => {}); sys('Đã xóa hội thoại và bắt đầu phiên mới'); }
    else sys('Lệnh không tồn tại. Gõ /help để xem danh sách.');
  }

  /** One conversation for a claude session outside MeoPaw: what its saved transcript holds, plus what MeoPaw sent that is not in it yet. */
  async function sessionChat(id) {
    // what MeoPaw itself sent arrives in the transcript as a message from "MeoPaw": show it as the user's own line
    const thread = bridge.thread(id);
    // a message with files is kept from the thread (it has the thumbnails); its copy in the transcript carries the file paths and is dropped
    const withFiles = thread.filter((m) => m.role === 'user' && m.attach?.length);
    const isCopy = (t) => t.includes('[Tệp đính kèm trên máy này') && withFiles.some((m) => t.startsWith((m.text || 'Xem tệp đính kèm.').slice(0, 60)));
    const saved = (await local.transcript(id, { limit: 80 }).catch(() => [])).map((m) => (m.role === 'peer' && m.who === 'MeoPaw' ? { ...m, role: 'user', who: undefined } : m))
      .filter((m) => !(m.role === 'user' && isCopy(m.text)));
    const seen = saved.map((m) => m.text);
    const extra = thread.filter((m) => m.role !== 'user' || m.attach?.length || !seen.some((t) => t.includes(m.text.slice(0, 60))));
    return [...saved.map((m) => ({ role: m.role === 'assistant' ? 'agent' : m.role, who: m.who, text: m.text })),
      ...extra.map((m) => ({ role: m.role === 'user' ? 'user' : m.role === 'peer' ? 'agent' : 'sys', ts: m.ts, text: m.text, bridge: true, ...(m.attach?.length ? { attach: m.attach } : {}), ...(m.error ? { error: true } : {}) }))];
  }

  /** @name in the group room can also be a claude session that is running outside MeoPaw */
  /** the session outside MeoPaw that @n points to: its name, or the start of its id when several share a name */
  function liveByName(n) { return pickLive(local.live(), n, { messageable: true }); }

  /* ---------- http plumbing ---------- */
  const allowedHosts = () => new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const cookieOf = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')]));
  const tokEq = (a) => { const x = Buffer.from(String(a || '')), y = Buffer.from(token); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  /* A share link opens one file in the stand-alone viewer page. Its key is derived from the access token and the
     exact file, so it opens that file only (read-only), never another file or any other part of the API. */
  const shareKey = (owner, kind, name) => crypto.createHmac('sha256', token).update(`share|${owner}|${kind}|${name}`).digest('hex');
  const shareOk = (url) => {
    const g = url.pathname.match(/^\/api\/file\/([a-z0-9_-]+)\/(uploads|outputs)\/(.+)$/);
    if (!g) return false;
    let name; try { name = decodeURIComponent(g[3]); } catch { return false; }
    const k = Buffer.from(String(url.searchParams.get('k') || '')), want = Buffer.from(shareKey(g[1], g[2], name));
    return k.length === want.length && crypto.timingSafeEqual(k, want);
  };
  const SHARE_ASSETS = new Set(['/share.html', '/style.css', '/theme.js', '/excalidraw.js', '/viewer.js', '/share.js', '/logo-64.png', '/logo-192.png', '/vendor/mermaid.min.js']); // no secrets in these
  const authed = (req) => tokEq(cookieOf(req)[COOKIE]) || tokEq((req.headers.authorization || '').replace(/^Bearer /, ''));
  const hostOk = (req) => allowedHosts().has(String(req.headers.host || '').toLowerCase());
  const originOk = (req, strict) => {
    const o = req.headers.origin;
    if (!o) return !strict;
    try { return allowedHosts().has(new URL(o).host.toLowerCase()) && new URL(o).protocol === 'http:'; } catch { return false; }
  };

  const send = (res, code, body, headers = {}) => {
    const isObj = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
    res.writeHead(code, { 'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(isObj ? JSON.stringify(body) : body);
  };

  const readJson = (req) => new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > 1024 * 1024) { reject(new HttpError(413, 'Nội dung quá lớn')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new HttpError(400, 'JSON không hợp lệ')); } });
    req.on('error', reject);
  });

  const CSP_APP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

  function serveStatic(req, res, pathname) {
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    let file = path.join(WEB, rel);
    if (VENDOR[pathname]) { try { file = require.resolve(VENDOR[pathname]); } catch { throw new HttpError(404, 'Không tìm thấy'); } }
    else if (!within(WEB, file)) throw new HttpError(404, 'Không tìm thấy');
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'Không tìm thấy');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP_APP, 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
  }

  function resolveFile(owner, kind, name) {
    if (!roomOk(owner) || !['uploads', 'outputs'].includes(kind)) throw new HttpError(404, 'Không tìm thấy');
    if (!name || path.basename(name) !== name || name.includes('\0')) throw new HttpError(400, 'Tên tệp không hợp lệ');
    const dir = kind === 'uploads' ? store.uploadsDir(owner) : store.outputsDir(owner);
    const file = path.join(dir, name);
    if (!within(dir, file)) throw new HttpError(400, 'Tên tệp không hợp lệ');
    return file;
  }

  function serveFile(req, res, file, name) {
    let st; try { st = fs.statSync(file); } catch { throw new HttpError(404, 'Không tìm thấy tệp'); }
    if (!st.isFile()) throw new HttpError(404, 'Không tìm thấy tệp');
    const ext = path.extname(name).toLowerCase();
    const type = MIME[ext];
    const headers = { 'Content-Type': type || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    const inlineImg = ['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(ext);
    if (ext !== '.pdf' && !inlineImg) headers['Content-Security-Policy'] = ext === '.html' || ext === '.htm' ? "sandbox allow-scripts; default-src 'unsafe-inline' data: blob:; connect-src 'none'" : 'sandbox';
    if (!type) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  }

  function upload(req, res, room, rawName, quiet = false) {
    if (!roomOk(room)) throw new HttpError(404, 'Không có phòng này');
    return saveUpload(req, res, store.uploadsDir(room), rawName, (name) => { if (!quiet) store.post(room, { role: 'sys', text: `Đã tải lên: ${name}` }); store.emit('event', { t: 'files', room }); });
  }

  /** Streams the request body into `dir/<name>` (at most MAX_UPLOAD) and answers with the stored name and size. */
  function saveUpload(req, res, dir, rawName, done) {
    const name = safeFileName(rawName || 'file');
    const len = Number(req.headers['content-length'] || 0);
    if (len > MAX_UPLOAD) throw new HttpError(413, 'Tệp quá lớn (tối đa 100 MB)');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    if (!within(dir, file)) throw new HttpError(400, 'Tên tệp không hợp lệ');
    let n = 0, failed = false;
    const out = fs.createWriteStream(file);
    req.on('data', (c) => { n += c.length; if (n > MAX_UPLOAD && !failed) { failed = true; out.destroy(); fs.rmSync(file, { force: true }); send(res, 413, { error: 'Tệp quá lớn (tối đa 100 MB)' }); req.destroy(); } });
    req.pipe(out);
    out.on('finish', () => { if (failed) return; done(name); send(res, 200, { name, size: n }); });
    out.on('error', () => { if (!failed) send(res, 500, { error: 'Không ghi được tệp' }); });
  }

  /* ---------- API ---------- */
  async function api(req, res, url) {
    const m = req.method, p = url.pathname;
    let g;
    if (m === 'GET' && p === '/api/state') return send(res, 200, snapshot());

    if (m === 'POST' && p === '/api/agents') {
      const b = await readJson(req);
      if (!isAgentName(b.name)) throw new HttpError(400, 'Tên chỉ gồm chữ thường không dấu, số, gạch nối hoặc gạch dưới, dài 2 đến 24 ký tự.');
      if (store.agent(b.name)) throw new HttpError(409, 'Tên này đã tồn tại. Chọn tên khác.');
      const a = newAgent(b, opts);
      validateAgent(a, skills);
      store.state.agents.push(a); store.save(); pushAgents();
      store.post('group', { role: 'sys', text: `@${a.name} đã tham gia phòng nhóm` });
      store.post(a.name, { role: 'sys', text: `Phòng @${a.name} đã sẵn sàng` });
      sessions.wake(a.name).catch(() => {});   // a new agent starts awake so other sessions can reach it
      return send(res, 201, publicAgent(a));
    }
    if ((g = p.match(/^\/api\/agents\/([a-z0-9_-]+)$/))) {
      const a = store.agent(g[1]);
      if (!a) throw new HttpError(404, 'Không có agent này');
      if (m === 'PATCH') {
        const b = await readJson(req);
        const next = { ...a };
        for (const k of ['role', 'model', 'perm', 'system', 'cwd', 'skills', 'dirs', 'relay']) if (b[k] !== undefined) next[k] = b[k];
        validateAgent(next, skills);
        Object.assign(a, next);
        store.save(); pushAgents();
        sessions.restart(a.name).catch(() => {});   // an awake agent reopens with the new settings
        return send(res, 200, publicAgent(a));
      }
      if (m === 'DELETE') {
        runner.stop(a.name);
        await sessions._close(a.name);
        for (const t of store.state.tasks) if (t.agent === a.name && ['pending', 'running', 'blocked'].includes(t.status)) t.status = 'cancelled';
        store.state.agents = store.state.agents.filter((x) => x.name !== a.name);
        store.removeAgentData(a.name); store.flush(); pushAgents(); scheduler.changed();
        store.post('group', { role: 'sys', text: `@${a.name} đã rời phòng nhóm` });
        return send(res, 200, { ok: true });
      }
    }

    if ((g = p.match(/^\/api\/agents\/([a-z0-9_-]+)\/(sleep|wake)$/)) && m === 'POST') {
      if (!store.agent(g[1])) throw new HttpError(404, 'Không có agent này');
      try { await (g[2] === 'sleep' ? sessions.sleep(g[1]) : sessions.wake(g[1])); } catch (e) { throw new HttpError(500, String(e.message || e)); }
      return send(res, 200, publicAgent(store.agent(g[1])));
    }

    if (m === 'GET' && p === '/api/skills') return send(res, 200, skills.list());
    if ((g = p.match(/^\/api\/skills\/([a-z0-9-]+)$/))) {
      if (m === 'PUT') {
        const b = await readJson(req);
        try { const s = skills.put(g[1], b.description, b.body); pushSkills(); return send(res, 200, s); } catch (e) { throw new HttpError(400, e.message); }
      }
      if (m === 'DELETE') {
        skills.remove(g[1]);
        for (const a of store.state.agents) a.skills = a.skills.filter((s) => s !== g[1]);
        store.save(); pushSkills(); pushAgents();
        return send(res, 200, { ok: true });
      }
    }

    if ((g = p.match(/^\/api\/rooms\/([a-z0-9_-]+)\/(messages|send|stop|files)$/))) {
      const [, room, act] = g;
      if (!roomOk(room)) throw new HttpError(404, 'Không có phòng này');
      if (m === 'GET' && act === 'messages') { const all = store.messages(room); return send(res, 200, all.slice(-Number(url.searchParams.get('limit') || 400))); }
      if (m === 'GET' && act === 'files') return send(res, 200, roomFiles(room));
      if (m === 'POST' && act === 'send') {
        const b = await readJson(req);
        const text = String(b.text || '').trim();
        if (room === 'group' && b.files?.length) throw new HttpError(400, 'Phòng tổng hợp không nhận tệp đính kèm. Hãy gửi ảnh trong phòng của agent.');
        const files = attachments(room, b.files);
        if (!text && !files.length) throw new HttpError(400, 'Tin nhắn trống');
        if (text.length > 20000) throw new HttpError(400, 'Tin nhắn quá dài');
        if (files.length && text.startsWith('/')) throw new HttpError(400, 'Lệnh bắt đầu bằng / không kèm tệp');
        if (room === 'group') groupSend(text); else agentSend(room, text, files);
        return send(res, 202, { ok: true });
      }
      if (m === 'POST' && act === 'stop') return send(res, 200, { stopped: room !== 'group' && runner.stop(room) });
    }

    if (m === 'GET' && (g = p.match(/^\/api\/shown\/([a-z0-9_-]+)\/([A-Za-z0-9_-]+)\/(\d{1,3})$/))) {
      // A file an agent chose to show. Only files named in a "file" message of that room are served, and the
      // path is checked against the agent's folders again now, so a removed folder or a swapped symlink is refused.
      if (!roomOk(g[1])) throw new HttpError(404, 'Không tìm thấy');
      const msg = store.messages(g[1]).find((x) => x.id === g[2] && x.role === 'file');
      const f = msg?.files?.[Number(g[3])];
      const ag = f && store.agent(g[1] === 'group' ? msg.who : g[1]);
      if (!f || !ag) throw new HttpError(404, 'Không tìm thấy');
      try {
        const r = resolveShown({ roots: rootsFor(store, ag), cwd: path.resolve(expandHome(ag.cwd)), raw: f.path });
        return serveFile(req, res, r.file, r.name);
      } catch (e) { if (e instanceof ShowError) throw new HttpError(403, e.message); throw e; }
    }
    if (m === 'POST' && p === '/api/share') {
      const b = await readJson(req);
      const owner = String(b.owner || ''), kind = String(b.kind || ''), name = String(b.name || '');
      if (!roomOk(owner) || !['uploads', 'outputs'].includes(kind)) throw new HttpError(400, 'Tệp không hợp lệ');
      const file = resolveFile(owner, kind, name);
      try { if (!fs.statSync(file).isFile()) throw 0; } catch { throw new HttpError(404, 'Không tìm thấy tệp'); }
      const q = new URLSearchParams({ o: owner, kind, n: name, k: shareKey(owner, kind, name) });
      return send(res, 200, { url: `/share.html?${q}` });
    }
    if (m === 'POST' && (g = p.match(/^\/api\/upload\/([a-z0-9_-]+)$/))) return upload(req, res, g[1], url.searchParams.get('name'), url.searchParams.get('quiet') === '1');
    if ((g = p.match(/^\/api\/file\/([a-z0-9_-]+)\/(uploads|outputs)\/(.+)$/)) && m === 'GET') {
      const name = decodeURIComponent(g[3]);
      return serveFile(req, res, resolveFile(g[1], g[2], name), name);
    }
    if ((g = p.match(/^\/api\/file\/([a-z0-9_-]+)\/(uploads|outputs)\/(.+)$/)) && m === 'DELETE') {
      const name = decodeURIComponent(g[3]);
      fs.rmSync(resolveFile(g[1], g[2], name), { force: true });
      store.emit('event', { t: 'files', room: g[1] });
      return send(res, 200, { ok: true });
    }

    if (m === 'POST' && (g = p.match(/^\/api\/approvals\/([a-f0-9]+)$/))) {
      const b = await readJson(req);
      return send(res, runner.decide(g[1], !!b.allow) ? 200 : 404, { ok: true });
    }

    if (m === 'GET' && p === '/api/tasks') return send(res, 200, store.state.tasks);
    if (m === 'POST' && p === '/api/tasks') {
      const b = await readJson(req);
      try { return send(res, 201, scheduler.create({ title: b.title, prompt: String(b.prompt || ''), agent: b.agent, priority: Number(b.priority ?? 5), deps: b.deps || [] })); } catch (e) { throw new HttpError(400, e.message); }
    }
    if ((g = p.match(/^\/api\/tasks\/([a-f0-9]+)\/(cancel|retry)$/)) && m === 'POST') return send(res, scheduler[g[2]](g[1]) ? 200 : 409, { ok: true });
    if ((g = p.match(/^\/api\/tasks\/([a-f0-9]+)$/)) && m === 'DELETE') return send(res, scheduler.remove(g[1]) ? 200 : 409, { ok: true });
    if (m === 'POST' && p === '/api/report') { compileReport(); return send(res, 200, { ok: true }); }

    /* ----- Claude Code sessions on this machine ----- */
    if (m === 'GET' && p === '/api/local') {
      const liveList = local.live();
      const ids = new Set(liveList.map((x) => x.sessionId));
      const settingsFiles = { user: path.join(claudeDir, 'settings.json'), project: path.join(opts.cwd, '.claude', 'settings.json'), local: path.join(opts.cwd, '.claude', 'settings.local.json') };
      return send(res, 200, {
        claudeDir, live: liveList.map((x) => ({ ...x, approvals: hooks.approvalsOn(x.sessionId), bridged: bridge.active().includes(x.sessionId) })),
        taskLists: local.taskLists().map((x) => ({ ...x, live: ids.has(x.id) })),
        hooks: { received: hooks.received, approvals: [...hooks.approvals], pending: hooks.listPending(), installed: Object.fromEntries(Object.entries(settingsFiles).map(([k, f]) => [k, hooksInstalled(f).length])) },
        terminals: { ...(await terms.available()), items: terms.list() }
      });
    }
    if (m === 'GET' && p === '/api/local/past') return send(res, 200, await local.past({ limit: Math.min(Number(url.searchParams.get('limit') || 30), 100) }).catch(() => []));
    if ((g = p.match(/^\/api\/local\/transcript\/([0-9a-f-]{36})$/)) && m === 'GET') return send(res, 200, await local.transcript(g[1]).catch(() => []));
    if ((g = p.match(/^\/api\/local\/sessions\/([0-9a-f-]{36})\/chat$/)) && m === 'GET') return send(res, 200, await sessionChat(g[1]));
    if ((g = p.match(/^\/api\/local\/sessions\/([0-9a-f-]{36})\/(upload|file)(?:\/(.+))?$/))) {
      const [, id, kind, rest] = g;
      if (!isSessionId(id)) throw new HttpError(400, 'Mã phiên không hợp lệ');
      if (m === 'POST' && kind === 'upload' && !rest) {
        const target = local.live().find((x) => x.sessionId === id);
        if (!target || target.own) throw new HttpError(404, 'Phiên này không nhận tệp đính kèm');
        return saveUpload(req, res, sessionFilesDir(id), url.searchParams.get('name'), () => {});
      }
      if (m === 'GET' && kind === 'file' && rest) {
        const name = decodeURIComponent(rest), dir = sessionFilesDir(id), file = path.join(dir, name);
        if (!name || path.basename(name) !== name || name.includes('\0') || !within(dir, file)) throw new HttpError(400, 'Tên tệp không hợp lệ');
        return serveFile(req, res, file, name);
      }
      throw new HttpError(404, 'Không tìm thấy');
    }
    if ((g = p.match(/^\/api\/local\/sessions\/([0-9a-f-]{36})(?:\/(send|approvals))?$/))) {
      const [, id, act] = g;
      if (!isSessionId(id)) throw new HttpError(400, 'Mã phiên không hợp lệ');
      if (m === 'GET' && !act) return send(res, 200, { tasks: local.tasks(id), events: hooks.events(id), thread: bridge.thread(id) });
      const target = local.live().find((x) => x.sessionId === id);
      if (m === 'POST' && act === 'send') {
        if (!target) throw new HttpError(404, 'Phiên này không còn chạy');
        if (target.own) throw new HttpError(400, 'Đây là phiên của agent trong MeoPaw. Hãy nhắn qua phòng chat của agent.');
        const b = await readJson(req);
        const files = attachmentsIn(sessionFilesDir(id), b.files);
        if (!String(b.text || '').trim() && !files.length) throw new HttpError(400, 'Tin nhắn trống');
        try { await bridge.send(target, b.text, files); } catch (e) { throw new HttpError(400, e.message); }
        return send(res, 202, { ok: true });
      }
      if (m === 'POST' && act === 'approvals') {
        const b = await readJson(req);
        hooks.setApprovals(id, !!b.on);
        return send(res, 200, { ok: true });
      }
      if (m === 'DELETE' && !act) { bridge.close(id); return send(res, 200, { ok: true }); }
    }
    if ((g = p.match(/^\/api\/local\/tasks\/([A-Za-z0-9_-]{1,100})$/)) && m === 'GET') return send(res, 200, local.tasks(g[1]));
    if ((g = p.match(/^\/api\/perms\/([a-f0-9]+)$/)) && m === 'POST') {
      const b = await readJson(req);
      return send(res, hooks.decide(g[1], b.allow === null ? null : !!b.allow) ? 200 : 404, { ok: true });
    }

    /* ----- terminals running the claude program ----- */
    if (p === '/api/terminals' && m === 'GET') return send(res, 200, { ...(await terms.available()), items: terms.list() });
    if (p === '/api/terminals' && m === 'POST') {
      const b = await readJson(req);
      try {
        const resume = b.resume || '';
        if (resume) {
          // A session can be open in one process at a time: a second `claude --resume` on it would write to the same
          // conversation twice and show up as the same room over and over.
          const mine = terms.findResume(resume);
          if (mine) return send(res, 200, { ...mine, reused: true });
          const running = isSessionId(resume) ? local.live().find((x) => x.sessionId === resume && !x.own) : null;
          if (running) return send(res, 409, { error: `Phiên này đang chạy ở một terminal khác (pid ${running.pids?.join(', ') || running.pid}). Nhắn tin cho phiên đó trong phòng chat của nó, hoặc thoát nó trước rồi tiếp tục lại.` });
        }
        return send(res, 201, await terms.open({ cwd: b.cwd || opts.cwd, resume, cols: b.cols, rows: b.rows }));
      } catch (e) { throw new HttpError(400, e.message); }
    }
    if ((g = p.match(/^\/api\/terminals\/([a-f0-9]+)$/)) && m === 'DELETE') return send(res, terms.close(g[1]) ? 200 : 404, { ok: true });

    throw new HttpError(404, 'Không tìm thấy');
  }

  /* Claude Code hooks post here with their own token. No cookie and no Origin: the Host check still applies. */
  async function hookEndpoint(req, res) {
    if (!hooks.tokenOk(req.headers[HOOK_HEADER.toLowerCase()])) throw new HttpError(401, 'Token hook không đúng');
    const out = hooks.handle(await readJson(req));
    const body = out && typeof out.then === 'function' ? await out : out;
    if (!body) { res.writeHead(200, { 'Cache-Control': 'no-store' }); return res.end(); }
    return send(res, 200, body);
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!hostOk(req)) throw new HttpError(403, 'Host không hợp lệ');
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'POST' && url.pathname === HOOK_PATH) return await hookEndpoint(req, res);
      const isRead = req.method === 'GET' || req.method === 'HEAD';
      if (!originOk(req, !isRead)) throw new HttpError(403, 'Origin không hợp lệ');
      if (url.pathname === '/' && url.searchParams.get('token')) {
        if (!tokEq(url.searchParams.get('token'))) throw new HttpError(401, 'Token không đúng');
        return send(res, 302, '', { Location: '/', 'Set-Cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/` });
      }
      if (isRead && SHARE_ASSETS.has(url.pathname)) return serveStatic(req, res, url.pathname);
      if (!authed(req) && !(isRead && shareOk(url))) return send(res, 401, 'Cần token. Hãy mở đúng địa chỉ MeoPaw in ra ở terminal (có ?token=...).');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (isRead) return serveStatic(req, res, url.pathname);
      throw new HttpError(405, 'Không hỗ trợ');
    } catch (e) {
      if (res.headersSent) return res.end();
      send(res, e.code || 500, { error: e.code ? e.message : 'Lỗi máy chủ' });
      if (!e.code) console.error(e);
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const twss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const bad = (c) => { socket.write(`HTTP/1.1 ${c} Forbidden\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (!hostOk(req) || !originOk(req, true) || !authed(req)) return bad(403);
    const pathname = new URL(req.url, 'http://x').pathname;
    const term = pathname.match(/^\/ws\/term\/([a-f0-9]+)$/);
    if (pathname === '/ws') wss.handleUpgrade(req, socket, head, (ws) => { clients.add(ws); ws.on('close', () => clients.delete(ws)); ws.on('error', () => clients.delete(ws)); });
    else if (term) twss.handleUpgrade(req, socket, head, (ws) => { if (!terms.attach(term[1], ws)) ws.close(); });
    else bad(403);
  });
  store.on('event', (e) => { const s = JSON.stringify(e); for (const c of clients) if (c.readyState === 1) c.send(s); });
  store.on('event', (e) => { if (e.t === 'status') queueMicrotask(() => scheduler.tick()); });

  return {
    app, token,
    get port() { return port; },
    async listen(preferred) {
      for (let i = 0; i < 20; i++) {
        const p = preferred === 0 ? 0 : preferred + i;
        try {
          await new Promise((resolve, reject) => { server.once('error', reject); server.listen(p, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
          port = server.address().port;
          scheduler.start();
          sessions.startIdleWatch();
          sessions.startup().catch(() => {});
          return port;
        } catch (e) { if (e.code !== 'EADDRINUSE' || preferred === 0) throw e; }
      }
      throw new Error('Không tìm được cổng trống');
    },
    url() { return `http://127.0.0.1:${port}/?token=${token}`; },
    async close() {
      scheduler.stop();
      hooks.stop(); bridge.closeAll(); terms.closeAll();
      for (const n of store.state.agents) runner.stop(n.name);
      await sessions.closeAll();
      for (const c of clients) c.terminate();
      store.flush();
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
  };
}

// The bridge sessions MeoPaw opens run in this folder; they are plumbing, not sessions to show.
function sameDir(a, b) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  return !!a && real(a) === real(b);
}

function newAgent(b, opts) {
  const cwd = b.cwd || opts.cwd;
  return {
    name: b.name, role: String(b.role || 'Trợ lý đa năng').slice(0, 120), model: b.model || 'default', perm: b.perm || 'default',
    cwd, system: String(b.system || ''), skills: Array.isArray(b.skills) ? b.skills : [],
    dirs: Array.isArray(b.dirs) && b.dirs.length ? b.dirs : [{ path: cwd, mode: 'rw' }], awake: true, createdAt: now()
  };
}

function validateAgent(a, skills) {
  if (!PERMS.includes(a.perm)) throw new HttpError(400, 'Chế độ quyền không hợp lệ');
  if (typeof a.model !== 'string' || a.model.length > 60 || /\s/.test(a.model)) throw new HttpError(400, 'Model không hợp lệ');
  if (typeof a.cwd !== 'string') throw new HttpError(400, 'cwd không hợp lệ');
  try { if (!fs.statSync(expandHome(a.cwd)).isDirectory()) throw 0; } catch { throw new HttpError(400, `Thư mục làm việc không tồn tại: ${a.cwd}`); }
  if (!Array.isArray(a.dirs) || a.dirs.some((d) => typeof d?.path !== 'string' || !['rw', 'ro'].includes(d.mode))) throw new HttpError(400, 'Danh sách thư mục không hợp lệ');
  if (!Array.isArray(a.skills) || a.skills.some((s) => !isSkillName(s) || !skills.get(s))) throw new HttpError(400, 'Có skill không tồn tại');
  if (typeof a.system !== 'string' || a.system.length > 20000) throw new HttpError(400, 'System prompt không hợp lệ');
  a.relay = a.relay === true;
  a.role = String(a.role || '').slice(0, 120);
}
