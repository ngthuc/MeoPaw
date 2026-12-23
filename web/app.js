'use strict';
/* MeoPaw web UI. Talks to the local server over REST plus one WebSocket. No external requests. */

const S = { agents: [], skills: [], tasks: [], cwd: '', models: [], perms: [], mock: false };
const ui = { room: 'group', view: 'chat', tab: 'files', gtab: 'files', skill: '' };
const msgs = new Map();   // room -> messages
const files = new Map();  // room -> { uploads, outputs }
const PERM_LABEL = { default: 'Hỏi trước khi ghi hoặc chạy lệnh', acceptEdits: 'Tự chấp nhận sửa tệp', plan: 'Chỉ lập kế hoạch, không thực thi' };
const STATUS_LABEL = { pending: 'Chờ', running: 'Đang chạy', done: 'Xong', failed: 'Lỗi', blocked: 'Bị chặn', cancelled: 'Đã hủy' };

/* ---------- helpers ---------- */
const hue = (n) => { let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
/* an avatar that opens that agent's room when it belongs to an agent; a plain avatar otherwise */
const avLink = (n, sz = 30) => (S.agents.some((a) => a.name === n)
  ? `<button type="button" class="avb" data-act="open" data-a="${esc(n)}" title="Mở phòng @${esc(n)}" aria-label="Mở phòng chat của @${esc(n)}">${av(n, sz)}</button>`
  : av(n, sz));
/* two letters, so names that start alike stay apart: "approval-manager" is AM, "approval-ba" is AB, "assistant" is AS */
const initials = (n) => {
  const parts = String(n || '?').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const cs = (s) => Array.from(s);
  const out = parts.length > 1 ? cs(parts[0])[0] + cs(parts[1])[0] : cs(parts[0] || '?').slice(0, 2).join('');
  return out.toLocaleUpperCase('vi');
};
const av = (n, sz = 30, hash = false) => `<span class="av" style="width:${sz}px;height:${sz}px;font-size:${Math.round(sz * (hash ? 0.46 : 0.38))}px;background:${hash ? 'var(--accent)' : `hsl(${hue(n)} 42% 38%)`}">${hash ? '#' : esc(initials(n))}</span>`;
/* a session id is shown next to a name only when another room has the same name */
const nameCount = (n) => S.agents.filter((a) => a.name.toLowerCase() === n.toLowerCase()).length + liveExt().filter((x) => x.name.toLowerCase() === n.toLowerCase()).length;
const procsNote = (x) => (x.procs > 1 ? `${x.procs} tiến trình cùng mở phiên này (pid ${(x.pids || []).join(', ')})` : '');
const fmtT = (t) => new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
const fmtS = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const agent = (n) => S.agents.find((a) => a.name === n);
const isGroup = () => ui.room === 'group';
/* a claude session running outside MeoPaw is a room like any agent: its id is "ext:<session id>" */
const isExt = () => String(ui.room).startsWith('ext:');
const extId = () => ui.room.slice(4);
const extLive = () => (typeof L === 'undefined' ? null : L.live.find((x) => x.sessionId === extId())) || null;
const clip = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const fileUrl = (owner, kind, name) => (String(owner).startsWith('ext:')
  ? `/api/local/sessions/${owner.slice(4)}/file/${encodeURIComponent(name)}`      // a file sent to a claude session in a terminal
  : `/api/file/${encodeURIComponent(owner)}/${kind}/${encodeURIComponent(name)}`);

function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('show'), 2600); }

async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await r.json(); } catch { /* empty */ }
  if (!r.ok) throw new Error(data?.error || `Lỗi ${r.status}`);
  return data;
}
const act = async (fn) => { try { return await fn(); } catch (e) { toast(e.message); return null; } };

async function loadState() {
  Object.assign(S, await api('GET', '/api/state'));
  if (ui.room !== 'group' && !agent(ui.room)) ui.room = 'group';
  if (!ui.skill && S.skills[0]) ui.skill = S.skills[0].name;
  $('#mockTag').style.display = S.mock ? '' : 'none';
  $('#sidemeta').innerHTML = `<span>Thư mục: ${esc(S.cwd)}</span><span>Dữ liệu: ${esc(S.dataDir)}</span><span>v${esc(S.version)}</span>`;
  $('#apiWarn').innerHTML = S.apiKeyInEnv && !S.mock ? '<div class="banner">ANTHROPIC_API_KEY đang được đặt, yêu cầu có thể bị tính phí theo API thay vì gói đăng ký.</div>' : '';
}
async function loadRoom(room) {
  if (!room) return;
  const [m, f] = await Promise.all([api('GET', `/api/rooms/${room}/messages`), api('GET', `/api/rooms/${room}/files`)]);
  msgs.set(room, m); files.set(room, f);
}
async function loadFiles(room) { files.set(room, await api('GET', `/api/rooms/${room}/files`)); draw(); }

function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onopen = async () => {
    $('#conn').textContent = '';
    try { await loadState(); msgs.clear(); if (!isExt()) await loadRoom(ui.room); renderLog.force = true; draw(); } catch (e) { toast(e.message); }
  };
  ws.onmessage = (ev) => onEvent(JSON.parse(ev.data));
  ws.onclose = () => { $('#conn').textContent = 'mất kết nối…'; setTimeout(connect, 1500); };
}

function onEvent(e) {
  if (typeof localEvent === 'function' && localEvent(e)) return;
  if (e.t === 'msg') { const l = msgs.get(e.room); if (l && !l.some((x) => x.id === e.msg.id)) l.push(e.msg); }
  else if (e.t === 'msg_patch') { const m = msgs.get(e.room)?.find((x) => x.id === e.id); if (m) Object.assign(m, e.patch); }
  else if (e.t === 'room_cleared') msgs.set(e.room, []);
  else if (e.t === 'status') { const a = agent(e.agent); if (a) { a.status = e.status; a.queued = e.queued; if (e.awake !== undefined) a.awake = e.awake; } }
  else if (e.t === 'pending') { const a = agent(e.agent); if (a) a.pending = e.count; }
  else if (e.t === 'agents') { S.agents = e.agents; if (ui.room !== 'group' && !isExt() && !agent(ui.room)) ui.room = 'group'; }
  else if (e.t === 'skills') S.skills = e.skills;
  else if (e.t === 'tasks') S.tasks = e.tasks;
  else if (e.t === 'files') { if (e.room === ui.room || ui.room === 'group') loadFiles(ui.room); return; }
  draw();
}

/* ---------- rendering ---------- */
let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; renderAll(); }); }
function renderAll() {
  const app = $('#app');
  app.classList.toggle('skmode', ui.view === 'skills');
  app.classList.toggle('taskmode', ui.view === 'tasks');
  app.classList.toggle('localmode', ui.view === 'local');
  app.classList.toggle('nopanel', ui.view !== 'chat' && ui.view !== 'local');
  renderPrefs();
  renderRooms();
  if (ui.view === 'chat') { renderHead(); renderLog(); renderComp(); renderPanel(); }
  else if (ui.view === 'tasks') renderTasks();
  else if (ui.view === 'local' && typeof renderLocal === 'function') renderLocal();
}

const liveExt = () => (typeof L === 'undefined' ? [] : L.live.filter((x) => !x.own));
function renderRooms() {
  let h = `<div class="sec">Phòng nhóm</div>
  <button class="room ${ui.view === 'chat' && isGroup() ? 'sel' : ''}" data-act="open" data-a="group" title="tổng-hợp-báo-cáo">${av('#', 34, true)}<span class="t"><span class="n">tổng-hợp-báo-cáo</span></span></button>
  <div class="sec"><span>Phòng chat · ${S.agents.length + liveExt().length}</span></div>`;
  for (const a of S.agents) {
    const st = a.status === 'working' ? ['work', 'Đang chạy'] : a.awake === false ? ['zz', 'Vắng mặt'] : ['idle', 'Đang hoạt động'];
    h += `<button class="room ${ui.view === 'chat' && ui.room === a.name ? 'sel' : ''} ${a.awake === false ? 'zz' : ''}" data-act="open" data-a="${esc(a.name)}" title="@${esc(a.name)}">${av(a.name, 34)}<span class="t"><span class="n"><span class="nm">@${esc(a.name)}</span><span class="dot ${st[0]}" title="${st[1]}"></span>${a.pending ? '<span class="chip warn" title="Có thao tác đang chờ bạn cho phép">chờ duyệt</span>' : ''}</span><span class="p">${a.awake === false ? 'vắng mặt · ' : ''}${esc(a.role)}</span></span></button>`;
  }
  for (const x of liveExt()) {
    h += `<button class="room ${ui.view === 'chat' && ui.room === 'ext:' + x.sessionId ? 'sel' : ''}" data-act="open" data-a="ext:${esc(x.sessionId)}" title="${esc(x.name)} · phiên claude ở terminal · mã ${esc(x.sessionId.slice(0, 8))}${x.procs > 1 ? ' · ' + esc(procsNote(x)) : ''}">${av(x.name, 34)}<span class="t"><span class="n"><span class="nm">${esc(x.name)}</span><span class="dot ${x.status === 'busy' ? 'work' : 'idle'}" title="${x.status === 'busy' ? 'Đang làm' : 'Rảnh'}"></span><span class="chip mono" title="Phiên claude đang chạy ở terminal">&gt;_</span>${x.procs > 1 ? `<span class="chip warn mono" title="${esc(procsNote(x))}">×${x.procs}</span>` : ''}</span><span class="p">${esc(x.cwd.split('/').filter(Boolean).slice(-2).join('/') || x.cwd)}${nameCount(x.name) > 1 ? ' · #' + esc(x.sessionId.slice(0, 6)) : ''}</span></span></button>`;
  }
  $('#rooms').innerHTML = h;
}

function renderHead() {
  const mob = '<button class="btn ghost mob" data-act="toggleSide" aria-label="Mở danh sách phòng">Menu</button>';
  const pbtn = '<button class="btn pb" data-act="togglePanel">Bảng phụ</button>';
  if (isGroup()) {
    $('#head').innerHTML = `${mob}${av('#', 36, true)}<div class="ti"><h2>tổng-hợp-báo-cáo</h2><div class="sub">${S.agents.length} agent · dùng @tên để giao việc (tạo task), /report để tổng hợp</div></div>
    <div class="stack">${S.agents.slice(0, 5).map((a) => avLink(a.name, 26)).join('')}</div>
    <div class="acts"><button class="btn pri" data-act="report">Tổng hợp báo cáo</button>${pbtn}</div>`;
  } else if (isExt()) {
    const x = extLive();
    if (!x) { $('#head').innerHTML = `${mob}<div class="ti"><h2>Phiên không còn chạy</h2><div class="sub">Phiên claude này đã thoát. Xem lại nội dung ở “Claude Code trên máy”, mục Phiên đã dừng.</div></div>`; return; }
    $('#head').innerHTML = `${mob}${av(x.name, 36)}<div class="ti"><h2>${esc(x.name)} <span class="chip ${x.status === 'busy' ? 'warn' : 'good'}">${x.status === 'busy' ? 'Đang làm' : 'Rảnh'}</span><span class="chip mono">terminal</span>${x.procs > 1 ? `<span class="chip warn mono" title="${esc(procsNote(x))}">×${x.procs} tiến trình</span>` : ''}</h2><div class="sub">phiên claude · ${esc(x.cwd)} · mã ${esc(x.sessionId.slice(0, 8))} · pid ${esc((x.pids || [x.pid]).join(', '))}</div></div>
    <div class="acts">${pbtn}</div>`;
  } else {
    const a = agent(ui.room);
    const state = a.status === 'working' ? ['work', 'Đang làm việc'] : a.awake === false ? ['zz', 'Vắng mặt'] : ['idle', 'Đang hoạt động'];
    $('#head').innerHTML = `${mob}${av(a.name, 36)}<div class="ti"><h2>@${esc(a.name)} <button type="button" class="pres" data-act="presMenu" aria-haspopup="menu" aria-expanded="false" title="Đổi trạng thái"><span class="dot ${state[0]}"></span>${state[1]}${a.queued ? ` · ${a.queued} chờ` : ''}<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></button><span class="chip mono">${esc(a.model)}</span></h2><div class="sub">${esc(a.role)} · cwd ${esc(a.cwd)}${a.live ? ` · claude ở terminal nhắn tới tên “${esc(a.name)}” là gặp` : ''}</div></div>
    <div class="acts"><button class="btn" data-act="pickSkill">Nạp skill</button>${pbtn}</div>`;
  }
}

function toolHTML(m) {
  const t = m.tool, st = { run: 'đang chạy', done: 'xong', denied: 'bị từ chối hoặc lỗi', stopped: 'đã dừng' }[t.state] || t.state;
  const icon = t.state === 'run' ? '<span class="spin"></span>' : '●';
  let h = `<div class="tool ${esc(t.state)} ${m.sub ? 'sub' : ''}"><div class="row"><span class="bul">${icon}</span><span class="nm">${esc(t.name)}</span><span class="ar">(${esc(t.arg)})</span><span class="st">${st}</span></div>`;
  if (t.result) h += `<details ${t.state === 'denied' ? 'open' : ''}><summary>Kết quả</summary><pre>${esc(t.result)}</pre></details>`;
  return h + '</div>';
}
function approvalHTML(m) {
  const done = m.state !== 'ask';
  return `<div class="apv ${esc(m.state)}"><div>${done ? (m.state === 'allowed' ? 'Đã cho phép' : 'Đã từ chối') : 'Chờ bạn cho phép'}: <b>${esc(m.tool)}</b></div><code>${esc(m.summary)}</code>${done ? '' : `<div style="display:flex;gap:8px"><button class="btn sm pri" data-act="decide" data-a="${esc(m.approvalId)}|1">Cho phép</button><button class="btn sm" data-act="decide" data-a="${esc(m.approvalId)}|0">Từ chối</button></div>`}</div>`;
}
function reportHTML(m) {
  let h = `<div class="rep"><h5><span>${m.rows ? 'Bản tổng hợp' : 'Báo cáo từ @' + esc(m.who)}</span></h5><div>${linkify(esc(m.text))}</div>`;
  if (m.rows) h += '<table><thead><tr><th>Agent</th><th>Trạng thái</th><th>Task</th><th>Xong</th><th>Lỗi</th><th>Artifact</th><th>Việc gần nhất</th></tr></thead><tbody>' + m.rows.map((r) => `<tr><td>@${esc(r.n)}</td><td>${esc(r.s)}</td><td>${r.q}</td><td>${r.d}</td><td>${r.f}</td><td>${r.a}</td><td>${esc(r.l)}</td></tr>`).join('') + '</tbody></table>';
  if (m.artifacts?.length) h += '<div class="links">' + m.artifacts.map((f) => `<button class="btn sm" data-act="viewFile" data-a="${esc(m.owner || m.who)}|outputs|${encodeURIComponent(f)}">${esc(f)}</button>`).join('') + '</div>';
  return h + '</div>';
}

/* a message that came from, or went to, another room (an agent or a claude session in a terminal) */
function peerHTML(m) {
  const out = m.dir === 'out';
  return `<div class="ln peer ${out ? 'out' : ''}"><span class="pw">${out ? '→ gửi tới ' + esc(m.who || '') : '← từ ' + esc(m.who || 'phiên khác')}</span>${m.pending ? '<span class="spin"></span>' : ''}${m.text ? md(m.text) : ''}</div>`;
}

function renderLog() {
  const el = $('#log');
  const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  const term = !isGroup();
  el.classList.toggle('term', term);
  if (isExt()) {
    el.innerHTML = extLogHTML();
    if (near || renderLog.force) { el.scrollTop = el.scrollHeight; renderLog.force = false; }
    return;
  }
  const list = msgs.get(ui.room) || [];
  let h = '';
  for (const m of list) {
    if (m.role === 'sys') { h += `<div class="ln sys" ${m.error ? 'style="color:var(--bad)"' : ''}>— ${esc(m.text)} —</div>`; continue; }
    if (m.role === 'approval') { h += approvalHTML(m); continue; }
    if (m.role === 'file') { h += fileCardHTML(m, ui.room); continue; }
    if (term) {
      if (m.role === 'user') h += `<div class="ln u"><span class="pr">❯</span>${linkify(esc(m.text))}${m.from ? `<span class="from">${m.from === 'group' ? 'từ #tổng-hợp' : 'task ' + esc(m.taskId || '')}</span>` : ''}</div>${attachedHTML(m, ui.room)}`;
      else if (m.role === 'peer') h += peerHTML(m);
      else if (m.role === 'think') h += `<div class="ln th">✻ ${esc(m.text)}</div>`;
      else if (m.role === 'tool') h += toolHTML(m);
      else if (m.role === 'agent') h += m.text ? `<div class="ln ag">${md(m.text)}</div>` : '';
    } else {
      const who = m.role === 'report' ? (m.rows ? 'Tổng hợp' : m.who) : m.who;
      const isAg = m.role === 'report' && !m.rows;
      h += `<div class="msg">${avLink(who, 34)}<div class="b"><div><span class="who">${isAg ? '@' : ''}${esc(who)}</span><span class="ts">${fmtT(m.ts)}</span></div>${m.role === 'report' ? reportHTML(m) : md(m.text)}</div></div>`;
    }
  }
  if (term && !list.some((m) => m.role === 'user' || m.role === 'agent')) h += '<div class="ln sys">Gõ yêu cầu bên dưới hoặc / để xem lệnh. Tệp tải lên nằm ở bảng phụ.</div>';
  el.innerHTML = h;
  if (near || renderLog.force) { el.scrollTop = el.scrollHeight; renderLog.force = false; }
}

const CMD_A = [['/help', 'Danh sách lệnh'], ['/skills', 'Skill đã nạp'], ['/files', 'Tệp và artifacts'], ['/dirs', 'Thư mục được truy cập'], ['/clear', 'Xóa hội thoại, bắt đầu phiên mới']];
const CMD_G = [['/report', 'Tổng hợp tình hình các agent'], ['/help', 'Danh sách lệnh']];
function renderComp() {
  renderAtts();
  if (isExt()) {
    const x = extLive();
    $('#comp').classList.add('term-in'); $('#pr').textContent = '❯';
    $('#in').placeholder = x ? `Nhắn tới ${x.name} · qua cầu nối, phiên trả lời khi rảnh · dán ảnh bằng Ctrl+V` : 'Phiên này không còn chạy';
    $('#in').disabled = !x || !x.canMessage;
    $('#stop').style.display = 'none';
    $('#chips').innerHTML = '';
    $('#metaL').textContent = 'Mỗi tin tính vào hạn mức như một lượt hỏi';
    $('#metaR').textContent = x && !x.canMessage ? 'Phiên này không nhận được tin nhắn' : 'Enter để gửi · Shift+Enter xuống dòng';
    return;
  }
  $('#in').disabled = false;
  const g = isGroup(), a = g ? null : agent(ui.room);
  $('#comp').classList.toggle('term-in', !g);
  $('#pr').textContent = g ? '#' : '❯';
  $('#in').placeholder = g ? 'Nhắn vào phòng nhóm. @agent giao việc, /report tổng hợp' : `Nhập yêu cầu cho @${a.name} · / để xem lệnh · dán ảnh bằng Ctrl+V`;
  const busy = !g && a.status === 'working';
  $('#stop').style.display = busy ? '' : 'none';
  $('#chips').innerHTML = g
    ? S.agents.map((x) => `<button data-act="fill" data-a="@${esc(x.name)} ">@${esc(x.name)}</button>`).join('') + '<button data-act="fill" data-a="/report">/report</button>'
    : ['Liệt kê tệp đã tải lên', 'Viết báo cáo tiến độ', '/skills'].map((x) => `<button data-act="fill" data-a="${esc(x)}">${esc(x)}</button>`).join('');
  $('#metaL').textContent = g ? 'Task tạo từ phòng nhóm chạy theo scheduler' : `Quyền: ${PERM_LABEL[a.perm] || a.perm}`;
  $('#metaR').textContent = busy ? 'Agent đang chạy · gửi thêm sẽ xếp hàng · Esc để dừng' : 'Enter để gửi · Shift+Enter xuống dòng';
}

function filesList(room, kind) {
  return (files.get(room) || { uploads: [], outputs: [] })[kind];
}
function renderPanel() {
  if (isExt()) return renderExtPanel();
  const g = isGroup(), a = g ? null : agent(ui.room);
  const f = files.get(ui.room) || { uploads: [], outputs: [] };
  const tabs = g ? [['files', 'Tệp', f.uploads.length], ['arts', 'Artifacts', f.outputs.length], ['mem', 'Agent', S.agents.length]]
    : [['files', 'Tệp', f.uploads.length], ['dirs', 'Thư mục', a.dirs.length], ['arts', 'Artifacts', f.outputs.length], ['cfg', 'Agent', '']];
  let tab = g ? ui.gtab : ui.tab;
  if (!tabs.some((t) => t[0] === tab)) tab = tabs[0][0];
  const keep = $('#pbody')?.scrollTop || 0, keepTab = renderPanel.tab;
  let h = `<div class="tabs" role="tablist">${tabs.map((t) => `<button role="tab" class="${t[0] === tab ? 'sel' : ''}" data-act="tab" data-a="${t[0]}">${t[1]}${t[2] !== '' ? `<span class="cnt">${t[2]}</span>` : ''}</button>`).join('')}<button class="btn ghost sm colb pcol" data-act="colPanel" aria-label="Thu gọn bảng phụ" title="Thu gọn bảng phụ"></button></div><div class="pbody" id="pbody">`;
  const hasFocus = document.activeElement && $('#panel').contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (hasFocus && renderPanel.sig === tab + (a ? a.name : 'g')) return; // do not rebuild while the user types in the panel
  if (tab === 'files') {
    h += `<div class="drop" id="drop" data-act="attach" tabindex="0" role="button">Kéo tệp vào đây hoặc bấm để chọn<br><span class="hint">${g ? 'Tệp ở phòng nhóm dùng chung.' : 'Agent đọc tệp này bằng công cụ Read.'}</span></div>`;
    h += f.uploads.length ? f.uploads.map((x) => `<div class="item"><div class="r"><span class="nm">${esc(x.name)}</span><span class="mt">${fmtS(x.size)}</span></div><div class="mt">${fmtT(x.mtime)}</div><div class="bt"><button class="btn sm" data-act="viewFile" data-a="${esc(x.owner)}|uploads|${encodeURIComponent(x.name)}">Xem</button><button class="btn sm danger" data-act="delFile" data-a="${esc(x.owner)}|uploads|${encodeURIComponent(x.name)}">Xóa</button></div></div>`).join('') : '<div class="empty">Chưa có tệp nào</div>';
  } else if (tab === 'dirs') {
    h += '<p class="hint">Agent chỉ được đọc hoặc ghi trong các thư mục này (cộng thư mục tệp và artifacts của riêng nó). Quyền “chỉ đọc” chặn Write và Edit. Lệnh Bash luôn cần bạn cho phép ở chế độ “hỏi trước”.</p>';
    h += a.dirs.map((d, i) => `<div class="item"><div class="r"><span class="nm mono">${esc(d.path)}</span>${d.path === a.cwd ? '<span class="chip on">cwd</span>' : ''}</div><div class="bt"><button class="btn sm" data-act="dirMode" data-a="${i}">${d.mode === 'rw' ? 'Đọc và ghi' : 'Chỉ đọc'}</button><button class="btn sm danger" data-act="dirDel" data-a="${i}">Gỡ</button></div></div>`).join('');
    h += '<h3>Thêm thư mục</h3><div class="row2"><input type="text" id="dirIn" placeholder="/đường/dẫn/tuyệt/đối hoặc ~/thư-mục" aria-label="Đường dẫn thư mục"><select id="dirMode" style="width:auto" aria-label="Quyền"><option value="rw">Ghi</option><option value="ro">Đọc</option></select></div><button class="btn" data-act="dirAdd">Thêm</button>';
  } else if (tab === 'arts') {
    h += '<p class="hint">Sản phẩm agent lưu trong thư mục outputs.</p>';
    h += f.outputs.length ? f.outputs.map((x) => { const ref = `${esc(x.owner)}|outputs|${encodeURIComponent(x.name)}`; return `<div class="item art" role="button" tabindex="0" data-act="viewFile" data-a="${ref}" title="Bấm để xem toàn màn hình"><div class="r"><span class="nm">${esc(x.name)}</span><span class="mt">${fmtS(x.size)}</span><button type="button" class="kebab" data-act="rowMenu" data-a="${ref}" aria-haspopup="menu" aria-expanded="false" aria-label="Tùy chọn cho ${esc(x.name)}"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><circle cx="8" cy="3" r="1.6"/><circle cx="8" cy="8" r="1.6"/><circle cx="8" cy="13" r="1.6"/></svg></button></div><div class="mt">${g ? '@' + esc(x.owner) + ' · ' : ''}${fmtT(x.mtime)}</div></div>`; }).join('') : '<div class="empty">Chưa có artifact</div>';
  } else if (tab === 'cfg') {
    h += `<h3>Skill đã nạp</h3><div class="checks">${a.skills.length ? a.skills.map((n) => `<span class="chip on">${esc(n)} <button class="btn ghost sm" style="padding:0 4px;border-radius:99px" data-act="unload" data-a="${esc(n)}" aria-label="Gỡ ${esc(n)}">×</button></span>`).join('') : '<span class="hint">Chưa nạp skill nào</span>'}</div><div><button class="btn" data-act="pickSkill">+ Nạp skill</button></div>
    <h3>Cấu hình</h3>
    <label class="f">Model<select id="cfgModel">${S.models.map((m) => `<option ${m === a.model ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
    <label class="f">Quyền<select id="cfgPerm">${S.perms.map((k) => `<option value="${k}" ${k === a.perm ? 'selected' : ''}>${k} · ${PERM_LABEL[k]}</option>`).join('')}</select></label>
    <label class="f">Thư mục làm việc (cwd)<input type="text" id="cfgCwd" value="${esc(a.cwd)}"></label>
    <label class="f">System prompt<textarea id="cfgSys" rows="5">${esc(a.system)}</textarea></label>
    <label class="chk" title="Mặc định MeoPaw hỏi bạn trước khi agent này nhắn vào một phiên claude ở terminal"><input type="checkbox" id="cfgRelay" ${a.relay ? 'checked' : ''}> Cho agent nhắn tới phiên claude ở terminal mà không hỏi</label>
    <div class="bt" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn pri" data-act="saveCfg">Lưu</button><button class="btn danger" data-act="delAgent" id="delAgent">Xóa agent</button></div>
    <p class="hint">${a.awake === false ? 'Agent đang vắng mặt: không có tiến trình claude nào chạy nên phiên claude ở terminal chưa nhắn tới được. Nhắn tin cho agent hoặc đổi trạng thái sang Đang hoạt động để gọi lại.' : a.live ? `Agent đang thức, phiên claude chạy với tên “${esc(a.name)}”${a.pid ? ` (pid ${a.pid})` : ''}. Từ terminal, nhờ claude nhắn tới tên này.` : 'Agent đã được đặt thức nhưng chưa mở được phiên.'}<br>Hội thoại: ${a.hasSession ? 'đang nối tiếp ngữ cảnh. /clear để bắt đầu phiên mới.' : 'chưa có, sẽ tạo ở yêu cầu đầu tiên.'}</p>`;
  } else if (tab === 'mem') {
    h += S.agents.map((x) => `<div class="item"><div class="r"><span style="display:flex;gap:8px;align-items:center">${avLink(x.name, 24)}<span><span class="nm">@${esc(x.name)}</span><br><span class="mt">${esc(x.role)}</span></span></span><button class="btn sm" data-act="open" data-a="${esc(x.name)}">Mở</button></div></div>`).join('') || '<div class="empty">Chưa có agent</div>';
  }
  renderPanel.sig = tab + (a ? a.name : 'g');
  $('#pcontent').innerHTML = h + '</div>';
  if ($('#pbody')) $('#pbody').scrollTop = keepTab === renderPanel.sig ? keep : 0;
  renderPanel.tab = renderPanel.sig;
  const d = $('#drop');
  if (d) {
    ['dragenter', 'dragover'].forEach((ev) => d.addEventListener(ev, (e) => { e.preventDefault(); d.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => d.addEventListener(ev, (e) => { e.preventDefault(); d.classList.remove('over'); }));
    d.addEventListener('drop', (e) => upload(e.dataTransfer.files));
  }
}

/* ---------- tasks view ---------- */
function renderTasks() {
  const body = $('#tasksBody');
  if (body.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
    // keep the form while typing; only refresh the table
    $('#tasksTable').innerHTML = taskRows();
    return;
  }
  body.innerHTML = `<form class="tform" id="taskForm">
    <label class="f">Việc cần làm<textarea id="tkPrompt" rows="3" placeholder="Mô tả việc giao cho agent"></textarea></label>
    <div class="g2"><label class="f">Giao cho<select id="tkAgent">${S.agents.map((a) => `<option value="${esc(a.name)}">@${esc(a.name)}</option>`).join('')}</select></label>
    <label class="f">Độ ưu tiên (0 đến 9)<input type="text" id="tkPrio" value="5" inputmode="numeric"></label></div>
    <label class="f">Chạy sau các task (giữ Ctrl hoặc Cmd để chọn nhiều)<select id="tkDeps" multiple size="3">${S.tasks.filter((t) => !['cancelled'].includes(t.status)).map((t) => `<option value="${esc(t.id)}">${esc(t.id)} · ${esc(clip(t.title, 50))}</option>`).join('')}</select></label>
    <div><button class="btn pri" type="submit">Thêm task</button></div></form>
    <table class="tbl"><thead><tr><th>ID</th><th>Việc</th><th>Agent</th><th>Ưu tiên</th><th>Trạng thái</th><th>Phụ thuộc</th><th>Lần</th><th></th></tr></thead><tbody id="tasksTable">${taskRows()}</tbody></table>`;
  $('#taskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const prompt = $('#tkPrompt').value.trim();
    if (!prompt) return toast('Hãy nhập việc cần làm');
    const ok = await act(() => api('POST', '/api/tasks', { title: prompt, prompt, agent: $('#tkAgent').value, priority: Number($('#tkPrio').value) || 5, deps: [...$('#tkDeps').selectedOptions].map((o) => o.value) }));
    if (ok) { $('#tkPrompt').value = ''; toast('Đã thêm task'); }
  });
}
function taskRows() {
  if (!S.tasks.length) return '<tr><td colspan="8" class="mute">Chưa có task. Giao việc ở đây, bằng @agent trong phòng nhóm, hoặc để một agent tự tạo qua MCP.</td></tr>';
  return [...S.tasks].reverse().map((t) => `<tr><td class="mono">${esc(t.id)}</td><td>${esc(clip(t.title, 90))}${t.note ? `<br><span class="mt mute">${esc(t.note)}</span>` : ''}${t.result && t.status === 'done' ? `<br><span class="mt mute">${esc(clip(t.result.replace(/\s+/g, ' '), 120))}</span>` : ''}</td><td>@${esc(t.agent)}</td><td>${t.priority}</td><td class="st-${esc(t.status)}">${STATUS_LABEL[t.status] || t.status}</td><td class="mono">${esc(t.deps.join(', ') || '-')}</td><td>${t.attempts}/${t.maxAttempts}</td><td style="white-space:nowrap">${['pending', 'running', 'blocked'].includes(t.status) ? `<button class="btn sm" data-act="taskCancel" data-a="${esc(t.id)}">Hủy</button>` : ''}${['failed', 'cancelled', 'blocked'].includes(t.status) ? `<button class="btn sm" data-act="taskRetry" data-a="${esc(t.id)}">Thử lại</button>` : ''}${t.status !== 'running' ? `<button class="btn sm danger" data-act="taskDel" data-a="${esc(t.id)}">Xóa</button>` : ''}</td></tr>`).join('');
}

/* ---------- modal ---------- */
function openModal(title, body, foot, wide) {
  const m = $('#modal');
  m.innerHTML = `<div class="card ${wide ? 'wide' : ''} ${wide === 'viewer' ? 'viewer' : ''}"><header><h3>${esc(title)}</h3><div class="hb">${wide === 'viewer' ? '<button class="btn ghost sm" data-act="cardFull" aria-pressed="false">Toàn màn hình</button>' : ''}<button class="btn ghost sm" data-act="close" aria-label="Đóng">Đóng</button></div></header><div class="mb">${body}</div>${foot ? `<footer>${foot}</footer>` : ''}</div>`;
  m.classList.add('open');
  const f = m.querySelector('input[type=text],textarea'); if (f) f.focus();
}
function closeModal() { $('#modal').classList.remove('open'); $('#modal').innerHTML = ''; }

/* a file an agent chose to show: a card with the name, size, folder and an open button */
function fileCardHTML(m, room) {
  const dir = (p) => { const parts = String(p || '').split('/').filter(Boolean); parts.pop(); return parts.slice(-2).join('/'); };
  return (m.files || []).map((f, i) => {
    const url = `/api/shown/${encodeURIComponent(room)}/${encodeURIComponent(m.id)}/${i}`;
    return `<div class="ln fl"><div class="fi"><span class="fn">${esc(f.name)}</span><span class="mt">${fmtS(f.size)}${dir(f.path) ? ' · ' + esc(dir(f.path)) : ''}${m.who ? ' · @' + esc(m.who) : ''}</span>${i === 0 && m.text ? `<span class="mt">${esc(m.text)}</span>` : ''}</div>
      <div class="fa"><button class="btn sm pri" data-act="viewShown" data-a="${esc(room)}|${esc(m.id)}|${i}|${encodeURIComponent(f.name)}">Mở</button><a class="btn sm" href="${url}" download="${esc(f.name)}">Tải xuống</a></div></div>`;
  }).join('');
}

async function openViewer(owner, kind, name, opts = {}) {
  /* a file in uploads or outputs can also open on its own page (the share page) */
  return openViewerAt(fileUrl(owner, kind, name), name, { ...opts, page: ['uploads', 'outputs'].includes(kind) && !String(owner).startsWith('ext:') ? `${owner}|${kind}|${encodeURIComponent(name)}` : '' });
}

/* opts.full opens it at full screen straight away */
async function openViewerAt(url, name, opts = {}) {
  let v;
  try { v = await withLoading(() => viewerBody(url, name)); } catch (e) { return toast(e.message); }
  openModal(name, v.html, '', 'viewer');
  /* the only extra buttons live in the header: raw text (Markdown only) and "open on its own page" */
  const hb = $('#modal .hb');
  if (opts.page) hb.insertAdjacentHTML('afterbegin', `<button class="btn ghost sm" data-act="shareFile" data-a="${opts.page}" title="Mở ở tab mới, chỉ có phần xem">Mở trang riêng ↗</button>`);
  if (v.raw !== undefined) hb.insertAdjacentHTML('afterbegin', `<button class="btn ghost sm" data-act="rawToggle" data-a="${encodeURIComponent(v.raw)}">Xem dạng thô</button>`);
  v.mount?.($('#modal'));
  if (opts.full) { const c = $('#modal .card'), b = c.querySelector('[data-act="cardFull"]'); c.classList.add('full'); if (b) { b.textContent = 'Thu nhỏ lại'; b.setAttribute('aria-pressed', 'true'); } mmRefit(); }
}


/* ---------- agents / skills UI ---------- */
function newAgentModal() {
  openModal('Tạo agent (user mới)', `
   <p class="hint" style="margin:0">Tên người dùng chính là tên agent. Agent làm việc qua phòng chat riêng của nó, như một terminal.</p>
   <label class="f">Tên người dùng<input type="text" id="naName" placeholder="ví dụ: hoa-research" maxlength="24" autocomplete="off"></label>
   <label class="f">Vai trò<input type="text" id="naRole" placeholder="ví dụ: Tìm tài liệu và tóm tắt" autocomplete="off"></label>
   <div class="g2"><label class="f">Model<select id="naModel">${S.models.map((m) => `<option>${esc(m)}</option>`).join('')}</select></label>
   <label class="f">Quyền<select id="naPerm">${S.perms.map((k) => `<option value="${k}">${k} · ${PERM_LABEL[k]}</option>`).join('')}</select></label></div>
   <label class="f">Thư mục làm việc (cwd)<input type="text" id="naCwd" value="${esc(S.cwd)}" autocomplete="off"></label>
   <label class="f">System prompt<textarea id="naSys" rows="3" placeholder="Mô tả cách agent làm việc"></textarea></label>
   <div class="f" style="display:grid;gap:4px">Skill nạp sẵn<div class="checks">${S.skills.map((s) => `<label><input type="checkbox" name="naSk" value="${esc(s.name)}"><span>${esc(s.name)}</span></label>`).join('') || '<span class="hint">Chưa có skill</span>'}</div></div>
   <div class="err" id="naErr"></div>`, '<button class="btn" data-act="close">Hủy</button><button class="btn pri" data-act="createAgent">Tạo agent</button>');
}
function skillPicker() {
  const a = agent(ui.room); if (!a) return;
  const rest = S.skills.filter((s) => !a.skills.includes(s.name));
  openModal(`Nạp skill cho @${a.name}`, rest.length ? `<div style="display:grid;gap:8px">${rest.map((s) => `<div class="item"><div class="r"><span class="nm">${esc(s.name)}</span><button class="btn sm pri" data-act="loadSkill" data-a="${esc(s.name)}">Nạp</button></div><div class="mt">${esc(s.description)}</div></div>`).join('')}</div>` : '<div class="empty">Agent đã nạp tất cả skill. Tạo skill mới trong Kho skill.</div>', '<button class="btn" data-act="view" data-a="skills">Mở kho skill</button><button class="btn pri" data-act="close">Xong</button>');
}
function renderSkList() {
  const q = ($('#skq').value || '').toLowerCase();
  const l = S.skills.filter((s) => (s.name + s.description).toLowerCase().includes(q));
  $('#skList').innerHTML = l.map((s) => `<button class="sk ${ui.skill === s.name ? 'sel' : ''}" data-act="skSel" data-a="${esc(s.name)}"><span style="font-weight:500">${esc(s.name)} <span class="chip">${S.agents.filter((a) => a.skills.includes(s.name)).length} agent</span></span><span class="d">${esc(s.description)}</span></button>`).join('') || '<div class="empty">Không có skill khớp</div>';
}
function renderSkEd() {
  const isNew = ui.skill === '__new', s = isNew ? { name: '', description: '', body: '' } : S.skills.find((k) => k.name === ui.skill);
  if (!s) { $('#skEd').innerHTML = '<div class="empty">Chọn một skill ở danh sách bên trái.</div>'; return; }
  $('#skEd').innerHTML = `
   <div class="g2"><label class="f">Tên skill<input type="text" id="skName" value="${esc(s.name)}" ${isNew ? '' : 'disabled'} placeholder="ví dụ: web-research" autocomplete="off"></label>
   <div class="f">Thư mục<div class="skpath" id="skPath" style="padding:9px 0">skills/${esc(s.name || '<tên>')}/SKILL.md</div></div></div>
   <label class="f">Mô tả (agent dựa vào đây để quyết định có dùng skill hay không)<input type="text" id="skDesc" value="${esc(s.description)}" autocomplete="off"></label>
   <label class="f">Nội dung hướng dẫn (Markdown)<textarea id="skBody" spellcheck="false">${esc(s.body)}</textarea></label>
   ${isNew ? '' : `<div class="f" style="display:grid;gap:6px">Gán cho agent<div class="chips">${S.agents.map((a) => `<button class="chip ${a.skills.includes(s.name) ? 'on' : ''}" data-act="skAssign" data-a="${esc(a.name)}" style="cursor:pointer">@${esc(a.name)}</button>`).join('')}</div></div>`}
   <div class="err" id="skErr"></div>
   <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn pri" data-act="skSave">${isNew ? 'Tạo skill' : 'Lưu thay đổi'}</button>${isNew ? '' : '<button class="btn danger" id="skDel" data-act="skDel">Xóa skill</button>'}</div>`;
  const nm = $('#skName'); if (isNew) nm.addEventListener('input', () => { $('#skPath').textContent = `skills/${nm.value || '<tên>'}/SKILL.md`; });
}
/* ---------- display preferences: theme and collapsed panels ---------- */
function renderPrefs() {
  const app = $('#app');
  for (const [k, attr] of [['side', 'sidec'], ['panel', 'panelc'], ['list', 'listc'], ['sk', 'skc']]) { if (Prefs[k]) app.dataset[attr] = '1'; else delete app.dataset[attr]; }
  document.querySelectorAll('.seg [data-act=theme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.a === Prefs.theme)));
  const lab = Prefs.side ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên';
  const cs = $('.colside'); if (cs) { cs.title = lab; cs.setAttribute('aria-label', lab); }
}
function setPref(k, v) { Prefs[k] = v; savePrefs(); renderPrefs(); }
function setTheme(t) { Prefs.theme = THEMES.includes(t) ? t : 'system'; savePrefs(); applyTheme(); renderPrefs(); if (typeof retheme === 'function') retheme(); }
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (Prefs.theme === 'system' && typeof retheme === 'function') retheme(); });

function setView(v) {
  ui.view = v; $('#app').dataset.side = '';
  renderLog.force = true; renderAll();
  if (v === 'skills') { renderSkList(); renderSkEd(); }
  if (v === 'local' && typeof localOpen === 'function') localOpen();
}

async function openRoom(room) {
  ui.room = room; ui.view = 'chat'; $('#app').dataset.side = ''; $('#app').dataset.panel = '';
  renderPanel.sig = '';
  await withLoading(() => (isExt() ? act(() => loadExt(extId())) : !msgs.has(room) ? act(() => loadRoom(room)) : act(() => loadFiles(room))));
  renderLog.force = true; renderAll(); $('#in').focus();
}

/* ---------- files attached to a message: pasted, dropped or picked, uploaded at once, sent with the next message ---------- */
const attached = new Map();   // room -> [{ name, size, image, busy }]
let fileMode = 'files';      // what the hidden file picker is for: 'msg' (attach) or 'files' (the room's upload list)
const isImg = (n) => /\.(png|jpe?g|gif|webp)$/i.test(n);
const attList = (room = ui.room) => attached.get(room) || [];
const canAttach = () => !isGroup();
function attachedHTML(m, room) {
  if (!m.attach?.length) return '';
  return `<div class="ln atts">${m.attach.map((f) => `<button type="button" class="att ${f.image ? 'img' : 'file'}" data-act="viewFile" data-a="${esc(room)}|uploads|${encodeURIComponent(f.name)}" title="${esc(f.name)}">${f.image ? `<img src="${fileUrl(room, 'uploads', f.name)}" alt="${esc(f.name)}" loading="lazy">` : `<span class="fn">${esc(f.name)}</span>`}</button>`).join('')}</div>`;
}
function renderAtts() {
  const box = $('#atts'), l = canAttach() ? attList() : [];
  box.hidden = !l.length;
  box.innerHTML = l.map((f) => `<div class="att ${f.image ? 'img' : 'file'} ${f.busy ? 'busy' : ''}" title="${esc(f.name)}">${f.image && !f.busy ? `<img src="${fileUrl(ui.room, 'uploads', f.name)}" alt="${esc(f.name)}">` : f.image ? '<span class="ph"></span>' : `<span class="fn">${esc(f.name)}</span>`}${f.busy ? '<span class="sp" aria-label="Đang tải lên"></span>' : ''}<button type="button" class="x" data-act="unattach" data-a="${esc(f.name)}" aria-label="Bỏ ${esc(f.name)}" title="Bỏ khỏi tin nhắn">×</button></div>`).join('');
}
/* a pasted screenshot is called "image.png" every time: give it a name of its own so it never replaces an earlier one */
function attachName(f, taken) {
  const ext = (f.type.match(/^image\/(png|jpe?g|gif|webp)/) || [])[1];
  let name = f.name;
  if (!name || /^(image|screenshot|clipboard|unnamed|blob)(\.\w+)?$/i.test(name)) {
    const d = new Date(), z = (x) => String(x).padStart(2, '0');
    name = `anh-dan-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}.${ext === 'jpeg' ? 'jpg' : ext || 'png'}`;
  }
  const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, tail = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; taken.has(name); i++) name = `${stem}-${i}${tail}`;
  return name;
}
async function attach(list) {
  if (!canAttach()) return toast('Phòng tổng hợp không nhận tệp đính kèm. Hãy vào phòng của agent hoặc của một phiên để gửi ảnh.');
  const room = ui.room, cur = attached.get(room) || (attached.set(room, []), attached.get(room));
  for (const f of [...list]) {
    if (cur.length >= 8) { toast('Mỗi tin đính kèm tối đa 8 tệp'); break; }
    const name = attachName(f, new Set(cur.map((x) => x.name))), item = { name, size: f.size, image: isImg(name), busy: true };
    cur.push(item); if (ui.room === room) renderAtts();
    try {
      const r = await fetch(room.startsWith('ext:') ? `/api/local/sessions/${room.slice(4)}/upload?name=${encodeURIComponent(name)}` : `/api/upload/${room}?quiet=1&name=${encodeURIComponent(name)}`, { method: 'POST', body: f });   // quiet: the message itself shows the file
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Không tải lên được ${name}`);
      item.busy = false;
    } catch (e) { cur.splice(cur.indexOf(item), 1); toast(e.message); }
    if (ui.room === room) renderAtts();
  }
}

async function upload(list) {
  if (isExt()) return toast('Phiên claude ở terminal không nhận tệp tải lên. Hãy nhắn đường dẫn tệp cho phiên.');
  for (const f of list) {
    const r = await fetch(`/api/upload/${ui.room}?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
    if (!r.ok) toast((await r.json().catch(() => ({}))).error || `Không tải lên được ${f.name}`);
  }
  ui.tab = 'files'; ui.gtab = 'files';
}

/* ---------- actions ---------- */
const acts = {
  open: (a) => openRoom(a),
  view: (a) => (a === 'chat' ? openRoom(ui.room) : (closeModal(), setView(a))),
  theme: (a) => setTheme(a),
  colSide: () => setPref('side', !Prefs.side),
  colPanel: () => setPref('panel', !Prefs.panel),
  sleepAgent: () => { closeCtx(); return act(() => api('POST', `/api/agents/${ui.room}/sleep`)); },
  wakeAgent: () => { closeCtx(); return act(() => api('POST', `/api/agents/${ui.room}/wake`)); },
  colList: () => setPref('list', !Prefs.list),
  colSk: () => setPref('sk', !Prefs.sk),
  toggleSide: () => { const e = $('#app'); e.dataset.side = e.dataset.side === 'open' ? '' : 'open'; },
  togglePanel: () => { const e = $('#app'); e.dataset.panel = e.dataset.panel === 'open' ? '' : 'open'; },
  tab: (a) => { if (isGroup()) ui.gtab = a; else ui.tab = a; renderPanel.sig = ''; renderPanel(); },
  send: () => send(),
  stop: () => act(() => api('POST', `/api/rooms/${ui.room}/stop`, {})),
  attach: () => { fileMode = 'files'; $('#fileIn').click(); },
  attachMsg: () => { fileMode = canAttach() ? 'msg' : 'files'; $('#fileIn').click(); },
  unattach: (a) => { const l = attList(); const i = l.findIndex((x) => x.name === a); if (i >= 0) l.splice(i, 1); renderAtts(); $('#in').focus(); },
  fill: (a) => { const e = $('#in'); e.value = a; e.focus(); autosize(); showCmds(); },
  decide: (a) => { const [id, v] = a.split('|'); act(() => api('POST', `/api/approvals/${id}`, { allow: v === '1' })); },
  report: () => act(() => api('POST', '/api/report', {})),
  mdJump: (a) => { const t = $('#modal').querySelector(`[id="${CSS.escape('mdx-' + decodeURIComponent(a))}"]`); if (t) t.scrollIntoView({ block: 'start' }); },
  viewShown: (a) => { const [room, id, idx, name] = a.split('|'); openViewerAt(`/api/shown/${encodeURIComponent(room)}/${encodeURIComponent(id)}/${idx}`, decodeURIComponent(name)); },
  viewFile: (a) => { const [o, k, n] = a.split('|'); openViewer(o, k, decodeURIComponent(n), { full: true }); },
  presMenu: (_, el) => { const on = agent(ui.room)?.awake !== false; openCtx(el, [['Đang hoạt động', 'wakeAgent', '', false, on], ['Vắng mặt', 'sleepAgent', '', false, !on]]); },
  rowMenu: (a, el) => openCtx(el, [['Chia sẻ', 'shareFile', a], ['Xóa', 'askDelFile', a, true]]),
  shareFile: (a) => { closeCtx(); const [o, k, n] = a.split('|'); act(async () => { const r = await withLoading(() => api('POST', '/api/share', { owner: o, kind: k, name: decodeURIComponent(n) })); const w = window.open(r.url, '_blank'); if (w) w.opener = null; else location.assign(r.url); }); },
  askDelFile: (a) => { closeCtx(); const n = decodeURIComponent(a.split('|')[2]); openModal('Xóa artifact', `<p style="margin:0">Xóa <b>${esc(n)}</b>? Tệp bị xóa khỏi máy và không hoàn tác được.</p>`, `<button class="btn" data-act="close">Hủy</button><button class="btn danger" data-act="delFileOk" data-a="${a}">Xóa</button>`); },
  delFileOk: async (a) => { closeModal(); await acts.delFile(a); },
  rawToggle: (a, el) => { const t = decodeURIComponent(a); $('#modal .viewer').innerHTML = `<pre class="code" style="white-space:pre-wrap">${esc(t)}</pre>`; el.remove(); },
  delFile: async (a) => { const [o, k, n] = a.split('|'); await act(() => api('DELETE', fileUrl(o, k, decodeURIComponent(n)))); },
  dirMode: (a) => { const x = agent(ui.room), dirs = x.dirs.map((d, i) => (i === +a ? { ...d, mode: d.mode === 'rw' ? 'ro' : 'rw' } : d)); act(() => api('PATCH', `/api/agents/${x.name}`, { dirs })); },
  dirDel: (a) => { const x = agent(ui.room); if (x.dirs[+a].path === x.cwd) return toast('Không gỡ được cwd. Đổi cwd trước.'); act(() => api('PATCH', `/api/agents/${x.name}`, { dirs: x.dirs.filter((_, i) => i !== +a) })); },
  dirAdd: () => { const v = $('#dirIn').value.trim(); if (!v) return toast('Nhập đường dẫn thư mục'); const x = agent(ui.room); act(() => api('PATCH', `/api/agents/${x.name}`, { dirs: [...x.dirs, { path: v, mode: $('#dirMode').value }] })); },
  pickSkill: () => skillPicker(),
  loadSkill: async (a) => { const x = agent(ui.room); await act(() => api('PATCH', `/api/agents/${x.name}`, { skills: [...x.skills, a] })); closeModal(); },
  unload: (a) => { const x = agent(ui.room); act(() => api('PATCH', `/api/agents/${x.name}`, { skills: x.skills.filter((n) => n !== a) })); },
  saveCfg: async () => { const x = agent(ui.room); const r = await act(() => api('PATCH', `/api/agents/${x.name}`, { model: $('#cfgModel').value, perm: $('#cfgPerm').value, cwd: $('#cfgCwd').value.trim(), system: $('#cfgSys').value, relay: $('#cfgRelay').checked })); if (r) { renderPanel.sig = ''; toast('Đã lưu cấu hình'); } },
  delAgent: (a, el) => {
    if (!el.dataset.sure) { el.dataset.sure = 1; el.textContent = 'Bấm lần nữa để xóa'; setTimeout(() => { el.dataset.sure = ''; el.textContent = 'Xóa agent'; }, 3000); return; }
    const n = ui.room; act(async () => { await api('DELETE', `/api/agents/${n}`); msgs.delete(n); openRoom('group'); toast(`Đã xóa @${n}`); });
  },
  newAgent: () => newAgentModal(),
  createAgent: async () => {
    const body = { name: $('#naName').value.trim().toLowerCase(), role: $('#naRole').value.trim(), model: $('#naModel').value, perm: $('#naPerm').value, cwd: $('#naCwd').value.trim(), system: $('#naSys').value.trim(), skills: [...document.querySelectorAll('[name=naSk]:checked')].map((x) => x.value) };
    try { const a = await api('POST', '/api/agents', body); closeModal(); await loadState(); await openRoom(a.name); toast(`Đã tạo @${a.name}`); } catch (e) { $('#naErr').textContent = e.message; }
  },
  close: () => closeModal(),
  cardFull: (_, el) => { const c = el.closest('.card'), on = c.classList.toggle('full'); el.textContent = on ? 'Thu nhỏ lại' : 'Toàn màn hình'; el.setAttribute('aria-pressed', String(on)); mmRefit(); },
  mmZ: (a, el) => mmZoom(el.closest('.mmd'), a),
  skSel: (a) => { ui.skill = a; renderSkList(); renderSkEd(); },
  skNew: () => { ui.skill = '__new'; renderSkList(); renderSkEd(); $('#skName').focus(); },
  skImport: () => $('#skFile').click(),
  skAssign: async (a, el) => { const x = agent(a), n = ui.skill; const r = await act(() => api('PATCH', `/api/agents/${a}`, { skills: x.skills.includes(n) ? x.skills.filter((k) => k !== n) : [...x.skills, n] })); if (r) { el.classList.toggle('on'); renderSkList(); } },
  skSave: async () => {
    const isNew = ui.skill === '__new', name = isNew ? $('#skName').value.trim() : ui.skill;
    try { await api('PUT', `/api/skills/${encodeURIComponent(name || '_')}`, { description: $('#skDesc').value, body: $('#skBody').value }); ui.skill = name; await loadState(); renderSkList(); renderSkEd(); toast(isNew ? 'Đã tạo skill' : 'Đã lưu skill'); } catch (e) { $('#skErr').textContent = e.message; }
  },
  skDel: (a, el) => {
    if (!el.dataset.sure) { el.dataset.sure = 1; el.textContent = 'Bấm lần nữa để xóa'; setTimeout(() => { el.dataset.sure = ''; el.textContent = 'Xóa skill'; }, 3000); return; }
    act(async () => { await api('DELETE', `/api/skills/${ui.skill}`); ui.skill = ''; await loadState(); renderSkList(); renderSkEd(); toast('Đã xóa skill'); });
  },
  taskCancel: (a) => act(() => api('POST', `/api/tasks/${a}/cancel`, {})),
  taskRetry: (a) => act(() => api('POST', `/api/tasks/${a}/retry`, {})),
  taskDel: (a) => act(() => api('DELETE', `/api/tasks/${a}`))
};
/* the small menu that opens from a row's three-dot button */
function closeCtx() { $('#ctx')?.remove(); document.querySelectorAll('.kebab[aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false')); }
function openCtx(btn, items) {
  const again = btn.getAttribute('aria-expanded') === 'true'; closeCtx(); if (again) return;
  const m = document.createElement('div'); m.id = 'ctx'; m.setAttribute('role', 'menu');
  m.innerHTML = items.map(([label, act, a, danger, on]) => `<button type="button" role="menuitemradio" aria-checked="${!!on}" class="${danger ? 'danger' : ''}${on ? ' on' : ''}" data-act="${act}" data-a="${a}">${esc(label)}</button>`).join('');
  document.body.append(m); btn.setAttribute('aria-expanded', 'true');
  const r = btn.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
  m.style.top = (r.bottom + h + 12 > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
  m.querySelector('button')?.focus();
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#ctx') && !e.target.closest('.kebab')) closeCtx();
  const el = e.target.closest('[data-act]');
  if (el) { acts[el.dataset.act]?.(el.dataset.a, el, e); return; }
  if (e.target.id === 'modal') closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#ctx')) { const b = document.querySelector('.kebab[aria-expanded="true"]'); closeCtx(); b?.focus(); return; }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('art')) { e.preventDefault(); e.target.click(); return; }
  if (e.key === 'Escape') { if ($('#modal').classList.contains('open')) closeModal(); else if (ui.view === 'chat' && !isGroup() && agent(ui.room)?.status === 'working') acts.stop(); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.id === 'drop') { e.preventDefault(); acts.attach(); }
});
document.addEventListener('change', async (e) => {
  if (e.target.id === 'fileIn') { const l = [...e.target.files]; e.target.value = ''; await (fileMode === 'msg' ? attach(l) : upload(l)); fileMode = 'files'; }
  if (e.target.id === 'skFile') {
    const f = e.target.files[0]; if (!f) return;
    const t = await f.text(), fm = t.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    let name = f.name.replace(/\.(md|txt)$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), desc = '', body = t;
    if (fm) { const n = fm[1].match(/^name:\s*(.+)$/m), d = fm[1].match(/^description:\s*(.+)$/m); if (n) name = n[1].trim(); if (d) desc = d[1].trim(); body = fm[2].trim(); }
    if (S.skills.some((s) => s.name === name)) name += '-2';
    try { await api('PUT', `/api/skills/${encodeURIComponent(name)}`, { description: desc || `Skill nhập từ tệp ${f.name}`, body }); ui.skill = name; await loadState(); renderSkList(); renderSkEd(); toast(`Đã nhập skill ${name}`); } catch (er) { toast(er.message); }
    e.target.value = '';
  }
});
document.addEventListener('input', (e) => { if (e.target.id === 'skq') renderSkList(); if (e.target.id === 'in') { autosize(); showCmds(); } });
$('#chatView').addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
$('#chatView').addEventListener('drop', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); const l = [...e.dataTransfer.files]; if (canAttach()) attach(l); else upload(l); } });
/* Ctrl+V of a screenshot or a copied image: attach it. Text that comes along with files (copied from a page or a document) pastes as text. */
$('#chatView').addEventListener('paste', (e) => {
  const l = [...(e.clipboardData?.files || [])];
  if (!l.length || e.clipboardData.getData('text/plain')) return;
  e.preventDefault(); attach(l); $('#in').focus();
});
$('#in').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });

async function send() {
  const el = $('#in'), text = el.value.trim(), room = ui.room, list = canAttach() ? attList(room) : [];
  if (list.some((f) => f.busy)) return toast('Đang tải tệp đính kèm lên, chờ một chút rồi gửi.');
  if (!text && !list.length) return;
  const files = list.map((f) => f.name);
  el.value = ''; autosize(); hideCmds(); renderLog.force = true;
  const r = await act(() => (isExt() ? api('POST', `/api/local/sessions/${extId()}/send`, files.length ? { text, files } : { text }) : api('POST', `/api/rooms/${room}/send`, files.length ? { text, files } : { text })));
  if (!r) { el.value = text; autosize(); return; }
  if (files.length) { attached.set(room, attList(room).filter((f) => !files.includes(f.name))); if (ui.room === room) renderAtts(); }
}
function autosize() { const t = $('#in'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 160) + 'px'; }
function showCmds() {
  const v = $('#in').value, box = $('#cmds');
  if (!v.startsWith('/') || /\s/.test(v)) return hideCmds();
  const l = (isGroup() ? CMD_G : CMD_A).filter((c) => c[0].startsWith(v));
  if (!l.length) return hideCmds();
  box.innerHTML = l.map((c) => `<button data-act="fill" data-a="${c[0]} "><b>${c[0]}</b><span class="mute">${c[1]}</span></button>`).join(''); box.style.display = 'block';
}
function hideCmds() { $('#cmds').style.display = 'none'; }

/* ---------- boot ---------- */
(async () => {
  try { await loadState(); await loadRoom('group'); renderLog.force = true; renderAll(); } catch (e) { document.body.textContent = e.message; return; }
  /* a link such as /#room=name&tab=arts (from the share page) opens that room */
  const hv = new URLSearchParams(location.hash.slice(1)), want = hv.get('room');
  if (want && (want === 'group' || agent(want))) { if (hv.get('tab')) ui[want === 'group' ? 'gtab' : 'tab'] = hv.get('tab'); await openRoom(want); }
  if (location.hash) history.replaceState(null, '', location.pathname);
  connect();
  loading.stop();   // the page shipped with the overlay on; the first screen is ready now
})();
