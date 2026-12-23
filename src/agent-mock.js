import fs from 'node:fs';
import path from 'node:path';
import { clip, safeFileName, expandHome } from './util.js';
import { rootsFor } from './agent-real.js';
import { showFile } from './showfile.js';

const wait = (ms, signal) => new Promise((res) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
});

/** Offline engine for demos and tests. Produces the same events as the real one. */
export async function runTurn({ runner, store, agent, prompt, room, abort }) {
  const signal = abort.signal;
  const pace = Number(process.env.MEOPAW_MOCK_DELAY ?? 250);
  const tools = [];
  const think = store.post(room, { role: 'think', text: 'Đọc yêu cầu và chọn công cụ (chế độ mô phỏng)…' });
  await wait(pace, signal);
  if (signal.aborted) return { text: '' };

  const steps = [];
  for (const s of agent.skills || []) if (prompt.toLowerCase().includes(s.split('-')[0])) steps.push({ name: 'Skill', arg: s, result: `Đã nạp skill ${s}` });
  const shown = prompt.match(/\b(?:mở|xem|show|open)\s+(\S+\.[A-Za-z0-9]{1,8})\b/i);
  if (shown) steps.push({ name: 'show_file', arg: shown[1], show: true });
  if (/(tệp|file|csv|tải lên)/i.test(prompt)) steps.push({ name: 'Glob', arg: 'uploads/*', result: store.uploadsDir(agent.name) });
  if (/(test|chạy|lệnh)/i.test(prompt)) steps.push({ name: 'Bash', arg: 'echo mock', ask: true, result: 'mock' });
  if (/(báo cáo|viết|soạn|tóm tắt)/i.test(prompt)) steps.push({ name: 'Write', arg: `${safeFileName(clip(prompt, 24).replace(/\s+/g, '-'))}.md`, write: true, ask: agent.perm === 'default' });
  if (!steps.length) steps.push({ name: 'Glob', arg: agent.cwd, result: '(mô phỏng)' });

  for (const st of steps) {
    if (signal.aborted) break;
    const m = store.post(room, { role: 'tool', tool: { name: st.name, arg: st.arg, state: 'run', result: '' } }, { commit: false });
    if (st.ask) {
      const ok = await runner.ask(agent.name, room, st.name, st.arg, signal);
      if (!ok) { store.patch(room, m.id, { tool: { name: st.name, arg: st.arg, state: 'denied', result: 'Bị từ chối' } }); continue; }
    } else await wait(pace, signal);
    if (st.show) {
      try { st.result = `Đã hiện nút mở ${showFile({ store, roots: rootsFor(store, agent), cwd: path.resolve(expandHome(agent.cwd)), agent: agent.name, room, raw: st.arg }).name}`; }
      catch (e) { store.patch(room, m.id, { tool: { name: st.name, arg: st.arg, state: 'denied', result: e.message } }); continue; }
    }
    if (st.write) {
      const file = path.join(store.outputsDir(agent.name), st.arg);
      fs.writeFileSync(file, `# ${clip(prompt, 70)}\n\n_Tạo bởi @${agent.name} (chế độ mô phỏng)_\n\n> ${prompt}\n`);
      st.result = `Đã ghi ${st.arg}`;
    }
    store.patch(room, m.id, { tool: { name: st.name, arg: st.arg, state: 'done', result: st.result || '' } });
    tools.push(st.name);
  }
  if (signal.aborted) return { text: '' };
  const text = `Đã xử lý (mô phỏng): “${clip(prompt, 80)}”.\n\n- Công cụ đã dùng: ${tools.join(', ') || 'không có'}`;
  const m = store.post(room, { role: 'agent', text: '' }, { commit: false });
  for (const w of text.split(/(\s+)/)) { m.text += w; store.patch(room, m.id, { text: m.text }, { commit: false }); if (w.trim()) await wait(8, signal); }
  store.commit(room, m);
  return { text };
}
