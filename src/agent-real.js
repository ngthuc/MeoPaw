import path from 'node:path';
import { expandHome, within, clip, parseInbound, now } from './util.js';
import { Skills } from './skills.js';
import { VERSION } from './version.js';
import { showFile, ShowError } from './showfile.js';
import { pickLive, describeLive } from './claude-local.js';

const AUTO_ALLOW = new Set(['Read', 'Glob', 'Grep', 'Skill', 'TodoWrite', 'Task', 'Agent', 'ListAgents']);
const PATH_TOOLS = { Read: 'file_path', Write: 'file_path', Edit: 'file_path', NotebookEdit: 'notebook_path', Glob: 'path', Grep: 'path' };
const WRITE_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit']);

export function summarize(name, input = {}) {
  const v = input.command || input.file_path || input.notebook_path || input.pattern || input.skill || input.url || input.query || input.description;
  if (v) return clip(String(v), 160);
  try { return clip(JSON.stringify(input), 120); } catch { return ''; }
}

/** roots the agent may touch: cwd, configured dirs, its own uploads/outputs */
export function rootsFor(store, agent) {
  const roots = [];
  for (const d of agent.dirs || []) roots.push({ path: path.resolve(expandHome(d.path)), mode: d.mode });
  const cwd = path.resolve(expandHome(agent.cwd));
  if (!roots.some((r) => r.path === cwd)) roots.push({ path: cwd, mode: 'rw' });
  roots.push({ path: path.resolve(store.uploadsDir(agent.name)), mode: 'rw' }, { path: path.resolve(store.outputsDir(agent.name)), mode: 'rw' });
  return roots;
}

/** returns null when allowed, otherwise a message explaining why not */
export function checkPath(roots, cwd, tool, input) {
  const key = PATH_TOOLS[tool];
  if (!key) return null;
  const raw = input[key];
  if (!raw) return null; // Glob/Grep default to cwd
  const target = path.resolve(cwd, expandHome(String(raw)));
  const hits = roots.filter((r) => within(r.path, target)).sort((a, b) => b.path.length - a.path.length);
  if (!hits.length) return `Đường dẫn ${target} nằm ngoài các thư mục được cấp. Thêm thư mục này trong tab Thư mục nếu muốn cho phép.`;
  if (WRITE_TOOLS.has(tool) && hits[0].mode !== 'rw') return `Thư mục ${hits[0].path} đang ở chế độ chỉ đọc.`;
  return null;
}

/** Every room another room can talk to: MeoPaw agents and claude sessions running in a terminal. */
export function roomList(app, self) {
  const outside = app.local.live().filter((x) => !x.own && x.name && x.canMessage);
  const taken = (n) => outside.filter((x) => x.name.toLowerCase() === n.toLowerCase()).length;
  return [
    ...app.store.state.agents.filter((a) => a.name !== self).map((a) => ({ room: a.name, kind: 'agent', role: a.role, status: app.runner.status(a.name), awake: app.sessions.isAwake(a.name) })),
    // two sessions with one name cannot both be reached by it, so they are listed by session id instead
    ...outside.map((x) => ({ room: taken(x.name) > 1 ? x.sessionId.slice(0, 8) : x.name, kind: 'terminal', name: x.name, status: x.status, cwd: x.cwd }))
  ];
}

const RELAY_LIMIT = 20; // messages per hour between the same two rooms, so two rooms cannot answer each other forever
function relayAllowed(app, from, to) {
  app.relay ||= new Map();
  const key = `${from}>${to}`, t = now();
  const recent = (app.relay.get(key) || []).filter((x) => x > t - 3600e3);
  if (recent.length >= RELAY_LIMIT) return false;
  recent.push(t); app.relay.set(key, recent);
  return true;
}

/** the claude session running outside MeoPaw that answers to this name (or session id) */
export function terminalByName(app, name) {
  const { one, many } = pickLive(app.local.live(), name);
  if (many.length > 1) throw new Error(`Có ${many.length} phiên claude tên "${name}": ${many.map(describeLive).join('; ')}. Dùng mã phiên (vài ký tự đầu) thay cho tên để chọn đúng phiên.`);
  return one || undefined;
}

export async function sendToRoom(app, from, to, body) {
  if (to === from.name) throw new Error('Không thể nhắn cho chính mình.');
  if (!relayAllowed(app, from.name, to)) throw new Error(`Đã gửi quá nhiều tin từ @${from.name} tới ${to} trong một giờ. Chờ người dùng xem lại.`);
  const target = app.store.agent(to);
  if (target) {
    const wasAsleep = !app.sessions.isAwake(to); // sending wakes it, so look first
    app.store.post(to, { role: 'peer', who: from.name, text: body });
    app.store.post(from.name, { role: 'peer', dir: 'out', who: to, text: body });
    app.runner.send(to, `[Tin từ @${from.name}] ${body}\n\n(Muốn trả lời, gọi mcp__meopaw__send_to_room với room "${from.name}".)`, { from: from.name });
    return `Đã gửi tới @${to}${wasAsleep ? ' (đang vắng mặt, đã được gọi lại)' : ''}. Gọi read_room để xem phản hồi.`;
  }
  const ext = terminalByName(app, to);
  if (!ext) throw new Error(`Không có phòng "${to}". Gọi list_rooms để xem tên đúng.`);
  await app.bridge.send(ext, `[Tin từ agent @${from.name} của MeoPaw] ${body}`);
  app.store.post(from.name, { role: 'peer', dir: 'out', who: ext.name, text: body });
  return `Đã gửi tới phiên ${ext.name}. Phản hồi hiện trong phòng của phiên đó; gọi read_room để đọc.`;
}

export async function readRoom(app, name, limit) {
  const a = app.store.agent(name);
  if (a) {
    const rows = app.store.messages(name).filter((m) => ['user', 'agent', 'peer'].includes(m.role) && m.text).slice(-limit);
    return rows.map((m) => `${m.role === 'agent' ? '@' + name : m.who || m.role}: ${clip(m.text, 600)}`).join('\n') || '(chưa có tin nào)';
  }
  const ext = terminalByName(app, name);
  if (!ext) throw new Error(`Không có phòng "${name}".`);
  const rows = (await app.local.transcript(ext.sessionId, { limit })).slice(-limit);
  return rows.map((m) => `${m.role === 'assistant' ? ext.name : m.who || m.role}: ${clip(m.text, 600)}`).join('\n') || '(chưa có tin nào)';
}

function buildMcp({ sdk, z, app, agent, room, roots, cwd }) {
  const { createSdkMcpServer, tool } = sdk;
  const text = (t) => ({ content: [{ type: 'text', text: t }] });
  return createSdkMcpServer({
    name: 'meopaw',
    version: VERSION,
    tools: [
      tool('post_message', 'Gửi một tin nhắn vào phòng nhóm để báo cáo tiến độ cho người dùng.', { text: z.string().min(1).max(4000) }, async ({ text: t }) => {
        app.store.post('group', { role: 'report', who: agent.name, text: t, artifacts: [] });
        return text('Đã gửi vào phòng nhóm.');
      }),
      tool('list_agents', 'Liệt kê các agent hiện có cùng vai trò và trạng thái.', {}, async () => text(JSON.stringify(app.store.state.agents.map((a) => ({ name: a.name, role: a.role, status: app.runner.status(a.name) }))))),
      tool('list_rooms', 'Liệt kê mọi phòng chat bạn có thể nhắn tới: agent của MeoPaw và các phiên claude đang chạy ở terminal.', {}, async () => text(JSON.stringify(roomList(app, agent.name)))),
      tool('send_to_room', 'Gửi một tin nhắn tới phòng khác: một agent của MeoPaw (nó sẽ quay lại nếu đang vắng mặt) hoặc một phiên claude đang chạy ở terminal. Bên nhận trả lời bằng cách gọi lại công cụ này. Dùng read_room để đọc phản hồi.', {
        room: z.string().min(1).max(60).describe('Tên phòng, lấy từ list_rooms'),
        text: z.string().min(1).max(4000)
      }, async ({ room: to, text: t }) => {
        try { return text(await sendToRoom(app, agent, to, t)); } catch (e) { return { ...text(String(e.message)), isError: true }; }
      }),
      tool('read_room', 'Đọc các tin gần đây của một phòng (agent hoặc phiên claude đang chạy), ví dụ để xem phản hồi sau khi gửi.', {
        room: z.string().min(1).max(60), limit: z.number().int().min(1).max(30).optional()
      }, async ({ room: from, limit }) => {
        try { return text(await readRoom(app, from, limit || 10)); } catch (e) { return { ...text(String(e.message)), isError: true }; }
      }),
      tool('create_task', 'Tạo một task giao cho agent khác (hoặc chính mình). Có thể phụ thuộc task khác.', {
        title: z.string().min(1).max(120),
        prompt: z.string().min(1).max(8000),
        agent: z.string().describe('Tên agent nhận việc'),
        priority: z.number().int().min(0).max(9).optional(),
        depends_on: z.array(z.string()).optional()
      }, async (a) => {
        try {
          const t = app.scheduler.create({ title: a.title, prompt: a.prompt, agent: a.agent, priority: a.priority ?? 5, deps: a.depends_on || [], createdBy: agent.name });
          return text(`Đã tạo task ${t.id}.`);
        } catch (e) { return { ...text(String(e.message)), isError: true }; }
      }),
      tool('list_tasks', 'Liệt kê các task và trạng thái.', {}, async () => text(JSON.stringify(app.store.state.tasks.slice(-50).map((t) => ({ id: t.id, title: t.title, agent: t.agent, status: t.status }))))),
      tool('show_file', 'Mở một tệp trong trình xem của MeoPaw để người dùng xem (Markdown, HTML, PDF, ảnh, văn bản). Dùng khi người dùng muốn xem hoặc mở một tệp, thay vì mở ứng dụng ngoài. Nhận đường dẫn tới tệp nằm trong các thư mục bạn được cấp, tệp không cần nằm trong outputs. Kết quả là một nút mở tệp trong phòng chat.', {
        path: z.string().min(1).describe('Đường dẫn tuyệt đối hoặc tương đối với thư mục làm việc'),
        note: z.string().max(300).optional().describe('Một dòng ngắn nói tệp này là gì')
      }, async ({ path: p, note }) => {
        try {
          const r = showFile({ store: app.store, roots, cwd, agent: agent.name, room, raw: p, note });
          return text(`Đã hiện nút mở "${r.name}" trong phòng chat. Người dùng bấm vào đó để xem.`);
        } catch (e) { return { ...text(e instanceof ShowError ? e.message : 'Không mở được tệp.'), isError: true }; }
      }),
      tool('read_task_result', 'Đọc kết quả của một task đã xong.', { id: z.string() }, async ({ id }) => {
        const t = app.store.state.tasks.find((x) => x.id === id);
        return text(t ? JSON.stringify({ status: t.status, result: t.result || '' }) : 'Không tìm thấy task.');
      })
    ]
  });
}


/**
 * A long-lived session for one agent. The claude process stays open while the agent is awake and has a
 * name equal to the agent's, so other claude sessions on this machine can find and message it. Closing
 * the session puts the agent to sleep; opening it again resumes the same conversation.
 */
export async function openSession({ runner, store, agent, room, opts, onForeign = () => {}, onEnd = () => {} }) {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  const { z } = await import('zod');
  const app = opts.app;
  const cwd = path.resolve(expandHome(agent.cwd));
  const roots = rootsFor(store, agent);
  const plugin = new Skills(store).materialize(agent);
  const extraDirs = roots.map((r) => r.path).filter((p) => p !== cwd);
  const life = new AbortController();
  const abort = life;

  const append = [
    agent.system,
    `Thư mục outputs của bạn: ${store.outputsDir(agent.name)}. Lưu mọi sản phẩm (báo cáo, tệp) vào đó để người dùng xem trong giao diện.`,
    `Thư mục tệp người dùng tải lên: ${store.uploadsDir(agent.name)}.`,
    'Muốn cho người dùng xem một tệp (ở bất kỳ thư mục nào bạn được cấp), gọi mcp__meopaw__show_file với đường dẫn của tệp. Đừng mở ứng dụng ngoài như xdg-open hay code: MeoPaw đã có trình xem Markdown, HTML, PDF và ảnh.',
    'Bạn là một agent trong MeoPaw. Dùng công cụ mcp__meopaw__* để báo cáo vào phòng nhóm hoặc giao việc cho agent khác khi cần. Phòng chat của agent và của phiên claude ở terminal đều là phòng như nhau: list_rooms để xem, send_to_room để nhắn, read_room để đọc phản hồi.'
  ].filter(Boolean).join('\n\n');

  const options = {
    cwd,
    additionalDirectories: extraDirs,
    systemPrompt: { type: 'preset', preset: 'claude_code', append },
    settingSources: opts.userSettings ? ['user', 'project', 'local'] : ['project', 'local'],
    plugins: [{ type: 'local', path: plugin.path }],
    skills: plugin.names,
    permissionMode: agent.perm || 'default',
    includePartialMessages: true,
    abortController: life,
    extraArgs: { name: agent.name },
    // An agent runs unattended inside MeoPaw, so there is no terminal dialog to approve a held message. Messages from
    // other sessions of this user are accepted; the agent's own tool calls still go through the approval cards.
    settings: { crossSessionInbound: 'accept' },
    mcpServers: { meopaw: buildMcp({ sdk, z, app, agent, room, roots, cwd }) },
    canUseTool: async (tool, input, o) => {
      if (tool === 'mcp__meopaw__send_to_room' && !app.store.agent(String(input?.room || '')) && !agent.relay) {
        // a message into a claude session in a terminal is the user's call, unless they allowed it for this agent
        const ok = await runner.ask(agent.name, room, 'send_to_room', `→ ${input?.room}: ${clip(String(input?.text || ''), 160)}`, o?.signal || abort.signal);
        return ok ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Người dùng đã từ chối gửi tin này.' };
      }
      if (tool.startsWith('mcp__meopaw__')) return { behavior: 'allow', updatedInput: input };
      const why = checkPath(roots, cwd, tool, input || {});
      if (why) return { behavior: 'deny', message: why };
      if (AUTO_ALLOW.has(tool)) return { behavior: 'allow', updatedInput: input };
      const ok = await runner.ask(agent.name, room, tool, summarize(tool, input), o?.signal || abort.signal);
      return ok ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Người dùng đã từ chối thao tác này.' };
    }
  };
  if (agent.model && agent.model !== 'default') options.model = agent.model;
  if (agent.sessionId) options.resume = agent.sessionId;


  const inbox = [];
  let wakeInput, closed = false;
  async function* input() {
    while (!closed) {
      if (inbox.length) yield inbox.shift();
      else await new Promise((r) => { wakeInput = r; });
    }
  }
  const q = sdk.query({ prompt: input(), options });

  const fresh = () => ({ streamed: new Map(), seen: new Map(), toolMsgs: new Map(), lastText: '', calls: 0, limit: false });
  let ts = fresh();            // state of the turn being read
  let cur = null;              // the turn MeoPaw started: { resolve }
  let foreign = null;          // a turn another session started by messaging this one: { ph }
  let sessionId = agent.sessionId, dead = '', pid = 0;
  const idleWaiters = [];

  const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '');

  /** The message a peer sent is not in the event stream, only in the saved conversation: read it from there. */
  async function readInbound(ph) {
    for (const wait of [150, 500, 1200, 2500]) {
      await new Promise((r) => setTimeout(r, wait));
      if (!sessionId || !sdk.getSessionMessages) continue;
      try {
        const msgs = await sdk.getSessionMessages(sessionId, { limit: 12 });
        const last = [...msgs].reverse().find((m) => m.type === 'user' && text(m.message?.content).trim());
        if (last) {
          const { who, body } = parseInbound(text(last.message.content));
          store.patch(room, ph, { text: clip(body, 4000), who, pending: false }, { commit: true });
          return;
        }
      } catch { /* the file may not be flushed yet */ }
    }
    store.patch(room, ph, { text: 'Tin từ một phiên khác (không đọc được nội dung).', pending: false }, { commit: true });
  }

  function startForeign() {
    const ph = store.post(room, { role: 'peer', text: 'Đang nhận tin từ một phiên khác…', pending: true }, { commit: false }).id;
    foreign = { ph };
    onForeign(true);
    readInbound(ph);
  }

  function endTurn(m) {
    const failed = m.is_error || (m.subtype && m.subtype !== 'success');
    const error = ts.limit ? `Vượt giới hạn ${opts.maxTurns} lượt gọi công cụ` : failed ? ((m.errors && m.errors.join('; ')) || m.result || m.subtype) : undefined;
    const out = ts.lastText || (!failed && m.result) || '';
    if (cur) { const c = cur; cur = null; c.resolve({ text: out, error, sessionId }); }
    else if (foreign) {
      if (error) store.post(room, { role: 'sys', text: `Lỗi: ${clip(String(error), 400)}`, error: true });
      foreign = null; onForeign(false);
      for (const w of idleWaiters.splice(0)) w();
    }
    ts = fresh();
  }

  function handle(m) {
    if (m.session_id && !sessionId) sessionId = m.session_id;
    const sub = !!m.parent_tool_use_id;
    if (!cur && !foreign && !sub && ['stream_event', 'assistant', 'user'].includes(m.type)) startForeign();

    if (m.type === 'stream_event' && !sub) {
      const e = m.event;
      const key = m.api_message_id || m.uuid;
      if (e.type === 'content_block_start' && e.content_block?.type === 'text') {
        const msg = store.post(room, { role: 'agent', text: '' }, { commit: false });
        if (!ts.streamed.has(key)) ts.streamed.set(key, []);
        ts.streamed.get(key).push(msg.id);
      } else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
        const ids = ts.streamed.get(key);
        const id = ids?.[ids.length - 1];
        const c = id && store.messages(room).find((x) => x.id === id);
        if (c) store.patch(room, id, { text: c.text + e.delta.text }, { commit: false });
      }
      return;
    }
    if (m.type === 'assistant') {
      const key = m.message?.id;
      for (const b of m.message?.content || []) {
        if (b.type === 'text') {
          const n = ts.seen.get(key) || 0;
          ts.seen.set(key, n + 1);
          const id = !sub && ts.streamed.get(key)?.[n];
          if (id) store.patch(room, id, { text: b.text }, { commit: true });
          else if (b.text.trim()) store.post(room, { role: 'agent', text: b.text, sub });
          if (!sub) ts.lastText = b.text;
        } else if (b.type === 'thinking' && b.thinking?.trim()) {
          store.post(room, { role: 'think', text: clip(b.thinking.trim().replace(/\s+/g, ' '), 240) });
        } else if (b.type === 'tool_use') {
          // the per-request cap of --max-turns, kept per turn because the session itself lives on
          if (!sub && cur && opts.maxTurns && ++ts.calls > opts.maxTurns && !ts.limit) { ts.limit = true; q.interrupt().catch(() => {}); }
          const msg = store.post(room, { role: 'tool', sub, tool: { name: b.name.replace(/^mcp__meopaw__/, 'meopaw:'), arg: summarize(b.name, b.input), state: 'run', result: '' } }, { commit: false });
          ts.toolMsgs.set(b.id, msg.id);
        }
      }
    } else if (m.type === 'user' && Array.isArray(m.message?.content)) {
      for (const b of m.message.content) {
        if (b.type !== 'tool_result') continue;
        const id = ts.toolMsgs.get(b.tool_use_id);
        if (!id) continue;
        const c = store.messages(room).find((x) => x.id === id);
        const out = typeof b.content === 'string' ? b.content : (b.content || []).map((x) => x.text || '').join('\n');
        store.patch(room, id, { tool: { ...c.tool, state: b.is_error ? 'denied' : 'done', result: clip(out, 4000) } }, { commit: true });
      }
    } else if (m.type === 'result') endTurn(m);
  }

  const pump = (async () => {
    try { for await (const m of q) handle(m); dead = dead || 'Phiên đã kết thúc'; }
    catch (e) { dead = dead || (e?.name === 'AbortError' ? 'Đã đóng' : String(e?.message || e)); }
    finally {
      closed = true; wakeInput?.();
      if (cur) { const c = cur; cur = null; c.resolve({ text: '', error: dead, sessionId }); }
      if (foreign) { foreign = null; onForeign(false); }
      for (const w of idleWaiters.splice(0)) w();
      onEnd(dead);
    }
  })();

  try { pid = (await q.initializationResult())?.pid || 0; } catch (e) { closed = true; life.abort(); throw e; }

  return {
    get pid() { return pid; },
    get sessionId() { return sessionId; },
    get alive() { return !closed && !dead; },
    get busy() { return !!cur || !!foreign; },
    interrupt() { return q.interrupt().catch(() => {}); },
    /** run one prompt as a turn; resolves with { text, error, sessionId } */
    async run({ prompt, abort: turnAbort }) {
      while (foreign) await new Promise((r) => idleWaiters.push(r));
      if (dead || closed) return { text: '', error: dead || 'Phiên đã đóng', sessionId };
      return new Promise((resolve) => {
        const stop = () => { q.interrupt().catch(() => {}); };
        turnAbort?.signal.addEventListener('abort', stop, { once: true });
        cur = { resolve: (r) => { turnAbort?.signal.removeEventListener('abort', stop); resolve(r); } };
        if (turnAbort?.signal.aborted) return stop();
        inbox.push({ type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null, session_id: '' });
        wakeInput?.();
      });
    },
    async close() {
      closed = true; wakeInput?.();
      try { q.close(); } catch { /* already gone */ }
      life.abort();
      await pump.catch(() => {});
    }
  };
}
