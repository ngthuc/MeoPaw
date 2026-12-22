import path from 'node:path';
import { expandHome, within, clip } from './util.js';
import { Skills } from './skills.js';
import { VERSION } from './version.js';
import { showFile, ShowError } from './showfile.js';

const AUTO_ALLOW = new Set(['Read', 'Glob', 'Grep', 'Skill', 'TodoWrite', 'Task', 'Agent']);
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

export async function runTurn({ runner, store, agent, prompt, room, abort, opts, ctx }) {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  const { z } = await import('zod');
  const app = opts.app;
  const cwd = path.resolve(expandHome(agent.cwd));
  const roots = rootsFor(store, agent);
  const plugin = new Skills(store).materialize(agent);
  const extraDirs = roots.map((r) => r.path).filter((p) => p !== cwd);

  const append = [
    agent.system,
    `Thư mục outputs của bạn: ${store.outputsDir(agent.name)}. Lưu mọi sản phẩm (báo cáo, tệp) vào đó để người dùng xem trong giao diện.`,
    `Thư mục tệp người dùng tải lên: ${store.uploadsDir(agent.name)}.`,
    'Muốn cho người dùng xem một tệp (ở bất kỳ thư mục nào bạn được cấp), gọi mcp__meopaw__show_file với đường dẫn của tệp. Đừng mở ứng dụng ngoài như xdg-open hay code: MeoPaw đã có trình xem Markdown, HTML, PDF và ảnh.',
    'Bạn là một agent trong MeoPaw. Dùng công cụ mcp__meopaw__* để báo cáo vào phòng nhóm hoặc giao việc cho agent khác khi cần.'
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
    abortController: abort,
    mcpServers: { meopaw: buildMcp({ sdk, z, app, agent, room, roots, cwd }) },
    canUseTool: async (tool, input, o) => {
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
  if (opts.maxTurns) options.maxTurns = opts.maxTurns;

  const streamed = new Map();   // api message id -> [store msg ids]
  const seen = new Map();       // api message id -> text blocks processed
  const toolMsgs = new Map();   // tool_use id -> store msg id
  let sessionId, lastText = '', error;

  const q = sdk.query({ prompt, options });
  for await (const m of q) {
    if (m.session_id && !sessionId) sessionId = m.session_id;
    const sub = !!m.parent_tool_use_id;

    if (m.type === 'stream_event' && !sub) {
      const e = m.event;
      const key = m.api_message_id || m.uuid;
      if (e.type === 'content_block_start' && e.content_block?.type === 'text') {
        const msg = store.post(room, { role: 'agent', text: '' }, { commit: false });
        if (!streamed.has(key)) streamed.set(key, []);
        streamed.get(key).push(msg.id);
      } else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
        const ids = streamed.get(key);
        const id = ids?.[ids.length - 1];
        const cur = id && store.messages(room).find((x) => x.id === id);
        if (cur) store.patch(room, id, { text: cur.text + e.delta.text }, { commit: false });
      }
      continue;
    }

    if (m.type === 'assistant') {
      const key = m.message?.id;
      for (const b of m.message?.content || []) {
        if (b.type === 'text') {
          const n = seen.get(key) || 0;
          seen.set(key, n + 1);
          const id = !sub && streamed.get(key)?.[n];
          if (id) store.patch(room, id, { text: b.text }, { commit: true });
          else if (b.text.trim()) store.post(room, { role: 'agent', text: b.text, sub });
          if (!sub) lastText = b.text;
        } else if (b.type === 'thinking' && b.thinking?.trim()) {
          store.post(room, { role: 'think', text: clip(b.thinking.trim().replace(/\s+/g, ' '), 240) });
        } else if (b.type === 'tool_use') {
          const msg = store.post(room, { role: 'tool', sub, tool: { name: b.name.replace(/^mcp__meopaw__/, 'meopaw:'), arg: summarize(b.name, b.input), state: 'run', result: '' } }, { commit: false });
          toolMsgs.set(b.id, msg.id);
        }
      }
    } else if (m.type === 'user' && Array.isArray(m.message?.content)) {
      for (const b of m.message.content) {
        if (b.type !== 'tool_result') continue;
        const id = toolMsgs.get(b.tool_use_id);
        if (!id) continue;
        const cur = store.messages(room).find((x) => x.id === id);
        const out = typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join('\n');
        store.patch(room, id, { tool: { ...cur.tool, state: b.is_error ? 'denied' : 'done', result: clip(out, 4000) } }, { commit: true });
      }
    } else if (m.type === 'result') {
      if (m.is_error || m.subtype !== 'success') error = (m.errors && m.errors.join('; ')) || m.result || m.subtype;
      else if (m.result && !lastText) lastText = m.result;
    }
  }
  return { text: lastText, error, sessionId };
}
