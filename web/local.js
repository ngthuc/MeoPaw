'use strict';
/* "Máy này": Claude Code sessions outside MeoPaw (read-only view, bridge messages, hook feed, terminals).
   Loaded after app.js and shares its helpers ($, esc, api, act, toast, S, ui, draw). */

const L = { live: [], taskLists: [], hooks: { installed: {}, pending: [], approvals: [], received: 0 }, terminals: { pty: false, claude: null, items: [] }, claudeDir: '',
  past: null, sel: '', detail: { tasks: [], events: [], thread: [] }, transcript: [], ltab: 'sessions', tsel: '', shellFor: '' };
const TERMS = new Map(); // terminal id -> { term, fit, ws, el }
const X = { chat: new Map(), xtab: 'feed' }; // chat of claude sessions opened as rooms: session id -> messages
let lTimer = 0;

const ago = (t) => { if (!t) return ''; const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s trước` : s < 3600 ? `${Math.round(s / 60)} phút trước` : s < 86400 ? `${Math.round(s / 3600)} giờ trước` : `${Math.round(s / 86400)} ngày trước`; };
const shortPath = (p) => { p = String(p || ''); return p.length > 44 ? '…' + p.slice(-43) : p; };
const TASK_ICON = { pending: '○', in_progress: '▶', completed: '●' };
const TASK_CLS = { pending: 'st-pending', in_progress: 'st-running', completed: 'st-done' };

async function localLoad() {
  const d = await api('GET', '/api/local');
  Object.assign(L, { live: d.live, taskLists: d.taskLists, hooks: d.hooks, terminals: d.terminals, claudeDir: d.claudeDir });
  if (L.sel.startsWith('live:') && !L.live.some((x) => x.sessionId === L.sel.slice(5))) { L.sel = ''; L.shellFor = ''; }
  for (const t of L.terminals.items) if (!TERMS.has(t.id) && !t.exited) attachTerm(t);
}
async function localOpen() {
  clearInterval(lTimer);
  await withLoading(() => act(localLoad));
  if (L.sel) await loadDetail();
  renderLocal();
  lTimer = setInterval(async () => { if (ui.view !== 'local') return clearInterval(lTimer); try {
    await localLoad(); renderLocalList(); renderHead2(); renderPerms(); renderRooms();
    const [kind] = L.sel.split(':'), id = L.sel.slice(L.sel.indexOf(':') + 1);
    if (kind === 'live') { L.detail.tasks = (await api('GET', `/api/local/sessions/${id}`)).tasks; renderTasksBox(); }
    else if (kind === 'list') { L.detail.tasks = await api('GET', `/api/local/tasks/${id}`); renderTasksBox(); }
  } catch { /* retry next tick */ } }, 4000);
}

async function selectLocal(key, quiet) {
  L.sel = key; L.transcript = [];
  const [kind, id] = [key.split(':')[0], key.slice(key.indexOf(':') + 1)];
  if (kind === 'live') L.detail = await api('GET', `/api/local/sessions/${id}`).catch(() => ({ tasks: [], events: [], thread: [] }));
  else if (kind === 'list') L.detail = { tasks: await api('GET', `/api/local/tasks/${id}`).catch(() => []), events: [], thread: [] };
  else if (kind === 'past') { L.detail = { tasks: await api('GET', `/api/local/tasks/${id}`).catch(() => []), events: [], thread: [] }; L.transcript = await api('GET', `/api/local/transcript/${id}`).catch(() => []); }
  if (!quiet) renderLocal();
}
const loadDetail = () => selectLocal(L.sel, true);

/* ---------- rendering ---------- */
function renderLocal() {
  if (ui.view !== 'local') return;
  $('#ltabs').innerHTML = [['sessions', 'Phiên đã dừng'], ['terms', `Terminal${L.terminals.items.length ? ' · ' + L.terminals.items.length : ''}`], ['hooks', 'Hook']]
    .map(([k, t]) => `<button class="${L.ltab === k ? 'on' : ''}" data-act="lTab" data-a="${k}">${t}</button>`).join('');
  $('#lbody').style.display = L.ltab === 'terms' ? 'none' : '';
  $('#termwrap').style.display = L.ltab === 'terms' ? 'flex' : 'none';
  if (L.ltab === 'sessions') { buildShell(); renderLocalList(); renderDetail(); }
  else if (L.ltab === 'hooks') { L.shellFor = ''; renderHooksTab(); }
  else { L.shellFor = ''; renderTermBar(); fitAll(); }
  renderFeed();
}
const renderHead2 = () => { if (L.ltab === 'sessions') renderDetailHead(); };

function buildShell() {
  if (L.shellFor === L.sel && $('#lList')) return;
  $('#lbody').innerHTML = `<div class="lgrid"><div class="llist" id="lList"></div><div class="ldetail" id="lDetail">
    <div id="ldHead"></div><div id="ldTasks"></div><div id="ldThread" class="lthread"></div><div class="lcomp" id="ldComp"></div></div></div>`;
  L.shellFor = L.sel;
  renderComp2();
}

function renderLocalList() {
  const el = $('#lList'); if (!el) return;
  let h = '<div class="colbar"><span class="ct">Phiên</span><button class="btn ghost sm colb" data-act="colList" aria-label="Thu gọn danh sách phiên" title="Thu gọn"></button></div>';
  h += `<div class="sec"><span>Phiên đang chạy hiện trong danh sách phòng chat, bên trái</span><button class="btn ghost sm" data-act="lRefresh" title="Làm mới">↻</button></div>`;
  const others = L.taskLists.filter((x) => !x.live);
  if (others.length) {
    h += `<div class="sec"><span>Danh sách task khác · ${others.length}</span></div>`;
    for (const t of others.slice(0, 12)) h += `<button class="item lrow ${L.sel === 'list:' + t.id ? 'sel' : ''}" data-act="lSel" data-a="list:${esc(t.id)}"><div class="r"><span class="nm mono">${esc(t.id.length > 20 ? t.id.slice(0, 8) + '…' : t.id)}</span><span class="chip">${t.count} task</span></div><div class="mt">${ago(t.mtime)}</div></button>`;
  }
  h += `<div class="sec"><span>Đã dừng</span>${L.past ? '' : '<button class="btn sm" data-act="lPast">Tải danh sách</button>'}</div>`;
  if (L.past) {
    if (!L.past.length) h += '<div class="empty">Chưa có phiên nào đã lưu.</div>';
    for (const p of L.past) h += `<button class="item lrow ${L.sel === 'past:' + p.sessionId ? 'sel' : ''}" data-act="lSel" data-a="past:${esc(p.sessionId)}"><div class="r"><span class="nm">${esc(clip(p.title || p.sessionId.slice(0, 8), 44))}</span></div><div class="mt mono">${esc(shortPath(p.cwd))}${p.gitBranch ? ' · ' + esc(p.gitBranch) : ''}</div><div class="mt">${ago(p.lastModified)}</div></button>`;
  }
  const y = el.scrollTop; el.innerHTML = h; el.scrollTop = y;
}

const cur = () => { const [kind] = L.sel.split(':'); const id = L.sel.slice(L.sel.indexOf(':') + 1); return { kind, id, live: L.live.find((x) => x.sessionId === id), past: (L.past || []).find((x) => x.sessionId === id) }; };

function renderDetail() { renderDetailHead(); renderTasksBox(); renderFeed(); renderThread(); }

function renderDetailHead() {
  const el = $('#ldHead'); if (!el) return;
  const { kind, id, live, past } = cur();
  if (!L.sel) { el.innerHTML = '<div class="empty">Chọn một phiên đã dừng để xem lại nội dung hoặc tiếp tục trong terminal. Phiên đang chạy nằm trong danh sách phòng chat.</div>'; return; }
  if (kind === 'live' && live) {
    const hk = L.hooks.installed;
    el.innerHTML = `<div class="r"><h3>${esc(live.name)}</h3><span class="chip ${live.status === 'busy' ? 'warn' : 'good'}">${live.status === 'busy' ? 'đang làm' : 'rảnh'}</span><span class="chip mono">${esc(live.entrypoint || live.kind)}</span><span class="chip mono">v${esc(live.version)}</span><span class="chip mono">pid ${esc((live.pids || [live.pid]).join(', '))}</span>${live.procs > 1 ? `<span class="chip warn mono" title="Nhiều tiến trình claude cùng mở phiên này">×${live.procs} tiến trình</span>` : ''}</div>
      <div class="mt mono">${esc(live.cwd)}</div><div class="mt">Bắt đầu ${ago(live.startedAt)} · mã phiên <span class="mono">${esc(id.slice(0, 8))}</span></div>
      <div class="r" style="margin-top:8px"><label class="chk"><input type="checkbox" data-act="lApprove" ${live.approvals ? 'checked' : ''}> Duyệt quyền từ MeoPaw (cần bật hook)</label>${live.bridged ? '<button class="btn sm" data-act="lCloseBridge">Đóng cầu nối</button>' : ''}</div>
      ${Object.values(hk).some((n) => n) || L.detail.events?.length ? '' : '<div class="hint">Chưa bật hook nên chưa có luồng hoạt động trực tiếp. Xem tab Hook.</div>'}`;
  } else if (kind === 'past') {
    el.innerHTML = `<div class="r"><h3>${esc(clip(past?.title || id.slice(0, 8), 60))}</h3><span class="chip">đã dừng</span></div><div class="mt mono">${esc(past?.cwd || '')}</div>
      <div class="r" style="margin-top:8px">${L.terminals.pty ? '<button class="btn pri sm" data-act="lResume">Tiếp tục trong terminal MeoPaw</button>' : '<span class="mt">Cần thư viện terminal để tiếp tục phiên.</span>'}</div>
      <div class="hint">Chỉ nên tiếp tục phiên đã dừng. Hai nơi cùng ghi vào một phiên có thể làm lộn lịch sử.</div>`;
  } else if (kind === 'list') el.innerHTML = `<div class="r"><h3>Danh sách task</h3><span class="chip mono">${esc(id.length > 24 ? id.slice(0, 8) + '…' : id)}</span></div><div class="mt">Không gắn với phiên đang chạy.</div>`;
  else el.innerHTML = '<div class="empty">Phiên này không còn chạy.</div>';
}

function renderTasksBox() {
  const el = $('#ldTasks'); if (!el) return;
  const t = L.detail.tasks || [];
  el.innerHTML = `<div class="sec"><span>Task của phiên · ${t.length}</span></div>` + (t.length ? t.map((x) => `<div class="ltask ${TASK_CLS[x.status]}"><span class="ic">${TASK_ICON[x.status]}</span><div><div class="s">${esc(x.status === 'in_progress' && x.activeForm ? x.activeForm : x.subject)}</div>${x.description ? `<details><summary>Chi tiết</summary><div class="mt">${esc(x.description)}</div></details>` : ''}${x.blockedBy.length ? `<div class="mt">chờ task ${x.blockedBy.map(esc).join(', ')}</div>` : ''}</div></div>`).join('') : '<div class="empty">Phiên này chưa có task nào.</div>');
}

function renderFeed() {
  if (ui.view !== 'local') return;
  const el = $('#pcontent'); if (!el) return;
  const { kind } = cur();
  const all = kind === 'live' && L.ltab === 'sessions' ? (L.detail.events || []) : [];
  const ev = all.slice(-80).reverse();
  let body;
  if (L.ltab !== 'sessions') body = '<div class="empty">Hoạt động hiện ra khi bạn chọn một phiên ở tab “Phiên Claude Code”.</div>';
  else if (kind !== 'live') body = '<div class="empty">Chỉ phiên đang chạy mới có luồng hoạt động trực tiếp.</div>';
  else if (!ev.length) body = '<div class="empty">Chưa nhận sự kiện nào. Hook phải được bật và phiên cần khởi động lại sau đó.</div>';
  else body = `<div class="pfeed">${ev.map((e) => `<div class="fe"><div class="h"><span class="t">${fmtT(e.ts)}</span><span class="e">${esc(e.event)}</span>${e.tool ? `<span class="chip mono">${esc(e.tool)}</span>` : ''}</div><div class="s">${esc(e.summary)}</div></div>`).join('')}</div>`;
  const keep = $('#pbody')?.scrollTop || 0, same = renderFeed.key === L.sel;
  el.innerHTML = `<div class="phead"><span class="pt">Hoạt động trực tiếp<span class="cnt">${all.length}</span></span><button class="btn ghost sm colb pcol" data-act="colPanel" aria-label="Thu gọn bảng phụ" title="Thu gọn bảng phụ"></button></div><div class="pbody" id="pbody">${body}</div>`;
  if ($('#pbody')) $('#pbody').scrollTop = same ? keep : 0;
  renderFeed.key = L.sel;
  renderPanel.sig = '';
}

function renderThread() {
  const el = $('#ldThread'); if (!el) return;
  const { kind } = cur();
  const stick = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  if (kind === 'past') {
    el.innerHTML = '<div class="sec"><span>Nội dung phiên (đọc)</span></div>' + (L.transcript.length ? L.transcript.map((m) => `<div class="lm ${m.role === 'user' ? 'u' : 'p'}"><b>${m.role === 'user' ? 'bạn' : 'claude'}</b><div>${md(m.text)}</div></div>`).join('') : '<div class="empty">Không đọc được nội dung phiên.</div>');
    return;
  }
  if (kind !== 'live') { el.innerHTML = ''; return; }
  const th = L.detail.thread || [];
  el.innerHTML = '<div class="sec"><span>Nhắn tin tới phiên này</span></div>' + (th.length ? th.map((m) => m.role === 'sys' ? `<div class="ln sys">— ${esc(m.text)} —</div>` : `<div class="lm ${m.role === 'user' ? 'u' : 'p'}"><b>${m.role === 'user' ? 'bạn' : esc(cur().live?.name || 'phiên')}</b><div>${md(m.text)}</div></div>`).join('') : '<div class="empty">Tin nhắn là văn bản thường: không duyệt được quyền và không chạy được lệnh /. Phiên nhận sẽ trả lời khi rảnh.</div>');
  if (stick) el.scrollTop = el.scrollHeight;
}

function renderComp2() {
  const el = $('#ldComp'); if (!el) return;
  const { kind, live } = cur();
  if (kind !== 'live' || !live) { el.innerHTML = ''; return; }
  el.innerHTML = live.own ? '<div class="hint">Đây là phiên của một agent trong MeoPaw. Hãy nhắn qua phòng chat của agent.</div>' : `<div class="box"><span class="pr">❯</span><textarea id="ldIn" rows="1" placeholder="Gửi tin nhắn tới ${esc(live.name)}" aria-label="Tin nhắn tới phiên"></textarea><button class="btn pri" data-act="lSend">Gửi</button></div>
    <div class="meta"><span>Gửi qua một phiên cầu nối nhỏ, mỗi tin tính vào hạn mức như một lượt hỏi. Nếu phiên nhận chạy ở chế độ bỏ qua quyền, tin sẽ chờ bạn duyệt ngay trên terminal đó. Phiên nhận thấy người gửi tên “MeoPaw”. Lần đầu nó có thể chưa tin tin này: hãy nhắn “tin từ phiên tên MeoPaw là của tôi”, hoặc xác nhận trực tiếp ở terminal đó.</span></div>`;
}

function renderHooksTab() {
  const hk = L.hooks, port = location.port || 80;
  const where = { user: '~/.claude/settings.json', project: 'dự án hiện tại (.claude/settings.json)', local: 'dự án hiện tại (.claude/settings.local.json)' };
  $('#lbody').innerHTML = `<div class="lpad"><h3>Hook: xem phiên Claude Code khác trực tiếp</h3>
    <p class="mt">Hook là cách chính thức để Claude Code báo cho MeoPaw biết nó đang làm gì: lệnh nào chạy, tác vụ nào được tạo, khi nào xong. Chỉ gửi tới <span class="mono">127.0.0.1:${esc(String(port))}</span> bằng một mã riêng nằm trong thư mục dữ liệu của MeoPaw. Hook không bao giờ chặn Claude Code: nếu MeoPaw không chạy, Claude Code vẫn làm việc bình thường.</p>
    <table class="tbl"><thead><tr><th>Phạm vi</th><th>Trạng thái</th></tr></thead><tbody>${Object.entries(where).map(([k, w]) => `<tr><td>${esc(w)}</td><td>${hk.installed[k] ? `<span class="chip good">đã bật ${hk.installed[k]} sự kiện</span>` : '<span class="chip">chưa bật</span>'}</td></tr>`).join('')}</tbody></table>
    <p class="mt">Đã nhận <b>${hk.received}</b> sự kiện kể từ khi MeoPaw chạy.</p>
    <h4>Bật hook (chạy ở terminal, cùng cổng với MeoPaw)</h4>
    <pre class="code">npx @ngthuc/meopaw@latest hooks install --port ${esc(String(port))}</pre>
    <h4>Tắt hook</h4><pre class="code">npx @ngthuc/meopaw@latest hooks uninstall</pre>
    <h4>Chỉ xem, không ghi gì</h4><pre class="code">npx @ngthuc/meopaw@latest hooks print --port ${esc(String(port))}</pre>
    <p class="mt">Lệnh <span class="mono">install</span> chỉ thêm các hook của MeoPaw vào tệp cài đặt, giữ nguyên phần còn lại và tạo bản sao lưu <span class="mono">.meopaw-backup</span> lần đầu. Cổng hook được ghi cố định, nên hãy chạy MeoPaw với đúng cổng đó (<span class="mono">--port</span>). Các phiên <span class="mono">claude</span> đang mở cần khởi động lại để nhận hook.</p>
    <p class="mt">Thư mục cấu hình Claude Code đang đọc: <span class="mono">${esc(L.claudeDir)}</span></p></div>`;
}

/* ---------- permission requests from hooks (shown on every screen) ---------- */
function renderPerms() {
  const box = $('#permBox'); if (!box) return;
  const p = L.hooks.pending || [];
  document.querySelector('.brand')?.classList.toggle('alert', p.length > 0);
  box.innerHTML = p.map((x) => `<div class="apv"><div>Phiên <b>${esc((L.live.find((s) => s.sessionId === x.sessionId)?.name) || x.sessionId.slice(0, 8))}</b> xin quyền: <b>${esc(x.tool)}</b></div><code>${esc(x.summary)}</code><div style="display:flex;gap:8px"><button class="btn sm pri" data-act="lPerm" data-a="${esc(x.id)}|1">Cho phép</button><button class="btn sm" data-act="lPerm" data-a="${esc(x.id)}|0">Từ chối</button><button class="btn sm ghost" data-act="lPerm" data-a="${esc(x.id)}|n">Để terminal quyết</button></div></div>`).join('');
}

/* ---------- WebSocket events ---------- */
function localEvent(e) {
  if (e.t === 'hook') {
    L.hooks.received++;
    if (L.sel === 'live:' + e.ev.sessionId) {
      (L.detail.events ||= []).push(e.ev); if (L.detail.events.length > 200) L.detail.events.shift();
      if (ui.view === 'local') { renderFeed(); if (L.detail.events.length === 1) renderDetailHead(); }
      else if (ui.view === 'chat' && isExt()) { renderExtPanel(); if (e.ev.event === 'Stop' || e.ev.event === 'UserPromptSubmit') refreshChat(); }
    }
    return true;
  }
  if (e.t === 'bridge') {
    if (L.sel === 'live:' + e.sessionId) { (L.detail.thread ||= []).push(e.msg); if (ui.view === 'local') renderThread(); else if (ui.view === 'chat' && isExt()) refreshChat(150); }
    return true;
  }
  if (e.t === 'perm') { if (!L.hooks.pending.some((x) => x.id === e.perm.id)) L.hooks.pending.push(e.perm); renderPerms(); if (document.hidden) document.title = '● MeoPaw: có yêu cầu quyền'; return true; }
  if (e.t === 'perm_done') { L.hooks.pending = L.hooks.pending.filter((x) => x.id !== e.id); renderPerms(); document.title = 'MeoPaw'; return true; }
  if (e.t === 'terms') { if (ui.view === 'local') localLoad().then(renderLocal).catch(() => {}); return true; }
  if (e.t === 'hook_settings') { L.hooks.approvals = e.approvals; return true; }
  return false;
}

/* ---------- terminals ---------- */
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Không tải được ' + src)); document.head.appendChild(s); }); }
let xtermReady;
function loadXterm() {
  xtermReady ||= (async () => {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/vendor/xterm.css'; document.head.appendChild(l);
    await loadScript('/vendor/xterm.js'); await loadScript('/vendor/addon-fit.js');
  })();
  return xtermReady;
}
const termTheme = () => ({ background: cssVar('--panel') || '#111', foreground: cssVar('--ink') || '#eee', cursor: cssVar('--accent') || undefined, selectionBackground: cssVar('--accent-soft') || undefined });
/* called when the theme changes, so open terminals follow it */
function retheme() { requestAnimationFrame(() => { for (const t of TERMS.values()) { try { t.term.options.theme = termTheme(); } catch { /* terminal gone */ } } }); }
function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }

async function attachTerm(info) {
  if (TERMS.has(info.id)) return;
  await loadXterm();
  const el = document.createElement('div'); el.className = 'termpane'; el.style.display = 'none'; $('#termHost').appendChild(el);
  const term = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', scrollback: 5000, theme: termTheme() });
  const fit = new FitAddon.FitAddon(); term.loadAddon(fit); term.open(el);
  const ws = new WebSocket(`ws://${location.host}/ws/term/${info.id}`);
  const t = { term, fit, ws, el, info };
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.t === 'out') term.write(m.d); else if (m.t === 'exit') term.write('\r\n\x1b[2m[claude đã thoát]\x1b[0m\r\n'); };
  ws.onopen = () => { fitOne(t); };
  term.onData((d) => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'in', d })); });
  new ResizeObserver(() => fitOne(t)).observe(el);
  TERMS.set(info.id, t);
  if (!L.tsel) L.tsel = info.id;
}
function fitOne(t) { if (t.el.style.display === 'none') return; try { t.fit.fit(); if (t.ws.readyState === 1) t.ws.send(JSON.stringify({ t: 'resize', cols: t.term.cols, rows: t.term.rows })); } catch { /* not visible yet */ } }
function fitAll() { for (const [id, t] of TERMS) { t.el.style.display = id === L.tsel ? '' : 'none'; } const t = TERMS.get(L.tsel); if (t) { requestAnimationFrame(() => { fitOne(t); t.term.focus(); }); } }

function renderTermBar() {
  const items = L.terminals.items, ok = L.terminals.pty;
  $('#termbar').innerHTML = `<div class="tabs2">${items.map((t) => `<span class="tt ${L.tsel === t.id ? 'on' : ''}"><button data-act="tSel" data-a="${esc(t.id)}">${esc(t.title)} <span class="mt">${esc(shortPath(t.cwd).slice(-18))}</span></button><button class="x" data-act="tClose" data-a="${esc(t.id)}" aria-label="Đóng terminal">×</button></span>`).join('')}</div>
    <div class="tnew">${ok ? `<input type="text" id="tCwd" value="${esc(S.cwd)}" aria-label="Thư mục chạy claude"><button class="btn pri sm" data-act="tNew">Mở claude mới</button>` : '<span class="mt">Thiếu thư viện terminal (@lydell/node-pty). Cài lại gói để dùng tab này.</span>'}</div>
    ${ok && !L.terminals.claude ? '<div class="hint">Không tìm thấy chương trình claude. Cài Claude Code hoặc đặt MEOPAW_CLAUDE_BIN.</div>' : ''}
    ${items.length ? '' : '<div class="empty" style="padding:16px">Chưa có terminal nào. MeoPaw chỉ mở được terminal của chính nó, không chen vào terminal bạn đã mở sẵn ở nơi khác.</div>'}`;
}

/* ---------- actions ---------- */
Object.assign(acts, {
  local: () => { closeModal(); setView('local'); },
  openLive: (a) => { closeModal(); openRoom('ext:' + a); },
  xtab: (a) => { X.xtab = a; renderPanel.sig = ''; renderExtPanel(); },
  xApprove: (a, el) => act(async () => { await api('POST', `/api/local/sessions/${extId()}/approvals`, { on: el.checked }); await localLoad(); renderExtPanel(); toast(el.checked ? 'Sẽ hỏi bạn trên MeoPaw trước khi phiên này chạy lệnh' : 'Đã trả quyền duyệt về terminal'); }),
  xCloseBridge: () => act(async () => { await api('DELETE', `/api/local/sessions/${extId()}`); await loadExt(extId()); await localLoad(); draw(); }),
  lTab: (a) => { L.ltab = a; L.shellFor = ''; renderLocal(); },
  lRefresh: () => act(async () => { await localLoad(); if (L.sel) await loadDetail(); renderLocal(); }),
  lSel: (a) => act(() => selectLocal(a)),
  lPast: () => act(async () => { L.past = await api('GET', '/api/local/past?limit=30'); renderLocalList(); }),
  lApprove: (a, el) => { const { id } = cur(); act(async () => { await api('POST', `/api/local/sessions/${id}/approvals`, { on: el.checked }); await localLoad(); renderDetailHead(); toast(el.checked ? 'Sẽ hỏi bạn khi phiên này xin quyền' : 'Đã tắt, terminal tự hỏi như thường'); }); },
  lCloseBridge: () => act(async () => { await api('DELETE', `/api/local/sessions/${cur().id}`); await loadDetail(); await localLoad(); renderLocal(); }),
  lPerm: (a) => { const [id, v] = a.split('|'); act(() => api('POST', `/api/perms/${id}`, { allow: v === 'n' ? null : v === '1' })); },
  lSend: async () => {
    const el = $('#ldIn'), text = el?.value.trim(); if (!text) return;
    el.value = '';
    const r = await act(() => api('POST', `/api/local/sessions/${cur().id}/send`, { text }));
    if (!r) el.value = text;
  },
  lResume: () => act(async () => { const { id, past } = cur(); await loadXterm(); const r = await api('POST', '/api/terminals', { cwd: past?.cwd || S.cwd, resume: id, cols: 100, rows: 30 }); await localLoad(); L.tsel = r.id; L.ltab = 'terms'; renderLocal(); }),
  tNew: () => act(async () => { await loadXterm(); const r = await api('POST', '/api/terminals', { cwd: $('#tCwd').value.trim() || S.cwd, cols: 100, rows: 30 }); await localLoad(); L.tsel = r.id; renderLocal(); }),
  tSel: (a) => { L.tsel = a; renderTermBar(); fitAll(); },
  tClose: (a) => act(async () => { await api('DELETE', `/api/terminals/${a}`); const t = TERMS.get(a); if (t) { t.ws.close(); t.term.dispose(); t.el.remove(); TERMS.delete(a); } if (L.tsel === a) L.tsel = [...TERMS.keys()][0] || ''; await localLoad(); renderLocal(); })
});
document.addEventListener('keydown', (e) => { if (e.target.id === 'ldIn' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); acts.lSend(); } });
window.addEventListener('resize', () => { if (ui.view === 'local' && L.ltab === 'terms') fitAll(); });

localLoad().then(renderPerms).catch(() => {});

/* keep the sidebar list of running sessions fresh while another view is open */
setInterval(() => { if (!document.hidden && ui.view !== 'local') localLoad().then(() => { renderPerms(); draw(); }).catch(() => {}); }, 5000);


/* ---------- a claude session as a chat room ---------- */
async function loadExt(id) {
  const [d, chat] = await Promise.all([
    api('GET', `/api/local/sessions/${id}`).catch(() => ({ tasks: [], events: [], thread: [] })),
    api('GET', `/api/local/sessions/${id}/chat`).catch(() => [])
  ]);
  L.sel = 'live:' + id; L.detail = d; X.chat.set(id, chat);
}

let chatTimer = 0;
function refreshChat(delay = 500) {
  clearTimeout(chatTimer);
  chatTimer = setTimeout(async () => {
    if (!isExt()) return;
    const id = extId();
    try { X.chat.set(id, await api('GET', `/api/local/sessions/${id}/chat`)); if (isExt() && extId() === id) renderLog(); } catch { /* next tick */ }
  }, delay);
}

function extLogHTML() {
  const list = X.chat.get(extId());
  if (!list) return '<div class="ln sys">Đang tải hội thoại…</div>';
  if (!list.length) return '<div class="ln sys">Chưa có nội dung. Gõ tin nhắn bên dưới để gửi tới phiên này.</div>';
  let h = '';
  for (const m of list) {
    if (m.role === 'sys') h += `<div class="ln sys" ${m.error ? 'style="color:var(--bad)"' : ''}>— ${esc(m.text)} —</div>`;
    else if (m.role === 'user') h += `<div class="ln u"><span class="pr">❯</span>${linkify(esc(m.text))}</div>${attachedHTML(m, ui.room)}`;
    else if (m.role === 'peer') h += peerHTML(m);
    else if (/^(\[[^\]\n]+\]\s*)+$/.test(m.text)) h += `<div class="ln th">⚙ ${esc(m.text.replace(/[\[\]]/g, '').trim().replace(/\s+/g, ', '))}</div>`;
    else h += `<div class="ln ag">${md(m.text)}</div>`;
  }
  return h;
}

function renderExtPanel() {
  const el = $('#pcontent'); if (!el) return;
  const x = extLive();
  const ev = L.detail.events || [], tasks = L.detail.tasks || [];
  const tabs = [['feed', 'Hoạt động', ev.length], ['tasks', 'Task', tasks.length], ['info', 'Phiên', '']];
  if (!tabs.some((t) => t[0] === X.xtab)) X.xtab = 'feed';
  let body;
  if (X.xtab === 'feed') {
    body = ev.length ? `<div class="pfeed">${ev.slice(-80).reverse().map((e) => `<div class="fe"><div class="h"><span class="t">${fmtT(e.ts)}</span><span class="e">${esc(e.event)}</span>${e.tool ? `<span class="chip mono">${esc(e.tool)}</span>` : ''}</div><div class="s">${esc(e.summary)}</div></div>`).join('')}</div>`
      : '<div class="empty">Chưa nhận sự kiện nào. Bật hook (Claude Code trên máy, tab Hook) rồi khởi động lại phiên để xem hoạt động trực tiếp.</div>';
  } else if (X.xtab === 'tasks') {
    body = tasks.length ? tasks.map((t) => `<div class="ltask ${TASK_CLS[t.status]}"><span class="ic">${TASK_ICON[t.status]}</span><div><div class="s">${esc(t.status === 'in_progress' && t.activeForm ? t.activeForm : t.subject)}</div></div></div>`).join('') : '<div class="empty">Phiên này chưa có task nào.</div>';
  } else {
    body = x ? `<div class="item"><div class="r"><span class="nm">${esc(x.name)}</span><span class="chip ${x.status === 'busy' ? 'warn' : 'good'}">${x.status === 'busy' ? 'đang làm' : 'rảnh'}</span></div>
      <div class="mt mono">${esc(x.cwd)}</div><div class="mt">${esc(x.entrypoint || x.kind)} · v${esc(x.version)} · pid ${esc((x.pids || [x.pid]).join(', '))}${x.procs > 1 ? ` (${x.procs} tiến trình cùng một phiên)` : ''} · mã phiên <span class="mono">${esc(x.sessionId.slice(0, 8))}</span></div></div>
      <label class="chk" style="margin:10px 0"><input type="checkbox" data-act="xApprove" ${x.approvals ? 'checked' : ''}> Duyệt quyền từ MeoPaw (cần bật hook)</label>
      ${x.bridged ? '<div class="bt"><button class="btn sm" data-act="xCloseBridge">Đóng cầu nối</button></div>' : ''}
      <p class="hint">Phòng này và phòng của agent là như nhau: nhắn ở khung chat bên trái, hoặc trong phòng nhóm bằng <span class="mono">@${esc(x.name)} nội dung</span>. Agent trong MeoPaw dùng công cụ send_to_room để nhắn vào đây, MeoPaw sẽ hỏi bạn trước.</p>` : '<div class="empty">Phiên này không còn chạy.</div>';
  }
  const keep = $('#pbody')?.scrollTop || 0, same = renderPanel.sig === 'ext' + X.xtab + extId();
  el.innerHTML = `<div class="tabs" role="tablist">${tabs.map((t) => `<button role="tab" class="${t[0] === X.xtab ? 'sel' : ''}" data-act="xtab" data-a="${t[0]}">${t[1]}${t[2] !== '' ? `<span class="cnt">${t[2]}</span>` : ''}</button>`).join('')}<button class="btn ghost sm colb pcol" data-act="colPanel" aria-label="Thu gọn bảng phụ" title="Thu gọn bảng phụ"></button></div><div class="pbody" id="pbody">${body}</div>`;
  if ($('#pbody')) $('#pbody').scrollTop = same ? keep : 0;
  renderPanel.sig = 'ext' + X.xtab + extId();
}

/* keep an open session room fresh: its saved conversation changes when the terminal is used */
setInterval(async () => {
  if (document.hidden || ui.view !== 'chat' || !isExt()) return;
  const id = extId();
  try { await loadExt(id); if (isExt() && extId() === id) draw(); } catch { /* next tick */ }
}, 4000);
