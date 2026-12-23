'use strict';
/* MeoPaw web UI. Talks to the local server over REST plus one WebSocket. No external requests. */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = { agents: [], skills: [], tasks: [], cwd: '', models: [], perms: [], mock: false };
const ui = { room: 'group', view: 'chat', tab: 'files', gtab: 'files', skill: '' };
const msgs = new Map();   // room -> messages
const files = new Map();  // room -> { uploads, outputs }
const PERM_LABEL = { default: 'Hỏi trước khi ghi hoặc chạy lệnh', acceptEdits: 'Tự chấp nhận sửa tệp', plan: 'Chỉ lập kế hoạch, không thực thi' };
const STATUS_LABEL = { pending: 'Chờ', running: 'Đang chạy', done: 'Xong', failed: 'Lỗi', blocked: 'Bị chặn', cancelled: 'Đã hủy' };

/* ---------- helpers ---------- */
const hue = (n) => { let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const av = (n, sz = 30, hash = false) => `<span class="av" style="width:${sz}px;height:${sz}px;font-size:${Math.round(sz * 0.46)}px;background:${hash ? 'var(--accent)' : `hsl(${hue(n)} 42% 38%)`}">${hash ? '#' : esc(n[0].toUpperCase())}</span>`;
const fmtT = (t) => new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
const fmtS = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);
const agent = (n) => S.agents.find((a) => a.name === n);
const isGroup = () => ui.room === 'group';
/* a claude session running outside MeoPaw is a room like any agent: its id is "ext:<session id>" */
const isExt = () => String(ui.room).startsWith('ext:');
const extId = () => ui.room.slice(4);
const extLive = () => (typeof L === 'undefined' ? null : L.live.find((x) => x.sessionId === extId())) || null;
const clip = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const fileUrl = (owner, kind, name) => `/api/file/${encodeURIComponent(owner)}/${kind}/${encodeURIComponent(name)}`;

function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('show'), 2600); }

async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await r.json(); } catch { /* empty */ }
  if (!r.ok) throw new Error(data?.error || `Lỗi ${r.status}`);
  return data;
}
const act = async (fn) => { try { return await fn(); } catch (e) { toast(e.message); return null; } };

/* Turns bare http(s) addresses into links that open in a new tab. Works on text that is already
   HTML-escaped, and leaves existing links and inline code alone. */
const URL_RE = /https?:\/\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\s<>"'`“”‘’«»])+/g;
function linkify(html) {
  return String(html).split(/(<a [^>]*>[\s\S]*?<\/a>|<code>[\s\S]*?<\/code>)/).map((part, i) => (i % 2 ? part : part.replace(URL_RE, (u) => {
    let tail = '';
    for (;;) {                                   // sentence punctuation and an unbalanced ")" are not part of the address
      const m = u.match(/[.,;:!?\]…。，；：！？、]$/) || (u.endsWith(')') && !u.includes('(') ? [')'] : null);
      if (!m) break;
      tail = m[0] + tail; u = u.slice(0, -1);
    }
    return /^https?:\/\/[^/?#\s]+/.test(u) ? `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>${tail}` : u + tail;
  }))).join('');
}
function mdInline(x) {
  return linkify(x.replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\[([^\]\n]+)\]\(#([^)\s]+)\)/g, (_, t, id) => `<a href="#" data-act="mdJump" data-a="${id}">${t}</a>`));
}
const slug = (x) => String(x).toLowerCase().replace(/<[^>]*>/g, '').replace(/&[a-z#0-9]+;/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-');
/* opts.rich: also draw ```mermaid blocks (placeholder, drawn by renderMermaid) and give headings ids for #links */
function md(t, opts = {}) {
  return esc(t).split(/(```[\s\S]*?```)/).map((seg) => {
    if (seg.startsWith('```')) {
      const lang = (seg.slice(3).match(/^[^\n]*/) || [''])[0].trim().toLowerCase();
      const body = seg.slice(3, -3).replace(/^[^\n]*\n/, (m) => (/^\w+\n$/.test(m) ? '' : m));
      if (opts.rich && lang === 'mermaid') return `<div class="mmd"><pre class="mmsrc">${body}</pre></div>`;
      return '<pre>' + body + '</pre>';
    }
    const lines = seg.split('\n');
    let out = '', list = null;
    const close = () => { if (list) { out += `</${list}>`; list = null; } };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      let m;
      if ((m = l.match(/^\s*[-*] (.*)$/))) { if (list !== 'ul') { close(); out += '<ul>'; list = 'ul'; } out += `<li>${mdInline(m[1])}</li>`; continue; }
      if ((m = l.match(/^\s*\d+[.)] (.*)$/))) { if (list !== 'ol') { close(); out += '<ol>'; list = 'ol'; } out += `<li>${mdInline(m[1])}</li>`; continue; }
      close();
      if (/^\|.*\|\s*$/.test(l) && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
        const row = (r, tag) => '<tr>' + r.trim().replace(/^\||\|$/g, '').split('|').map((c) => `<${tag}>${mdInline(c.trim())}</${tag}>`).join('') + '</tr>';
        out += '<table><thead>' + row(l, 'th') + '</thead><tbody>';
        i += 2;
        while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) out += row(lines[i++], 'td');
        i--; out += '</tbody></table>';
      } else if ((m = l.match(/^\s*&lt;a (?:id|name)=&quot;([\w.:-]+)&quot;\s*&gt;\s*&lt;\/a&gt;\s*$/))) { if (opts.rich) out += `<span id="mdx-${m[1]}"></span>`; }
      else if ((m = l.match(/^(#{1,4}) (.*)$/))) out += `<h${m[1].length}${opts.rich ? ` id="mdx-${slug(m[2])}"` : ''}>${mdInline(m[2])}</h${m[1].length}>`;
      else if (/^&gt; /.test(l)) out += `<blockquote>${mdInline(l.slice(5))}</blockquote>`;
      else if (/^---+$/.test(l.trim())) out += '<hr>';
      else if (l.trim()) out += `<p>${mdInline(l)}</p>`;
    }
    close();
    return out;
  }).join('');
}

/* ---------- data ---------- */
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
    const st = a.status === 'working' ? ['work', 'Đang chạy'] : a.awake === false ? ['zz', 'Đang ngủ'] : ['idle', 'Thức, sẵn sàng'];
    h += `<button class="room ${ui.view === 'chat' && ui.room === a.name ? 'sel' : ''} ${a.awake === false ? 'zz' : ''}" data-act="open" data-a="${esc(a.name)}" title="@${esc(a.name)}">${av(a.name, 34)}<span class="t"><span class="n">@${esc(a.name)}<span class="dot ${st[0]}" title="${st[1]}"></span>${a.pending ? '<span class="chip warn" title="Có thao tác đang chờ bạn cho phép">chờ duyệt</span>' : ''}</span><span class="p">${a.awake === false ? 'đang ngủ · ' : ''}${esc(a.role)}</span></span></button>`;
  }
  for (const x of liveExt()) {
    h += `<button class="room ${ui.view === 'chat' && ui.room === 'ext:' + x.sessionId ? 'sel' : ''}" data-act="open" data-a="ext:${esc(x.sessionId)}" title="${esc(x.name)} · phiên claude ở terminal">${av(x.name, 34)}<span class="t"><span class="n">${esc(x.name)}<span class="dot ${x.status === 'busy' ? 'work' : 'idle'}" title="${x.status === 'busy' ? 'Đang làm' : 'Rảnh'}"></span><span class="chip mono" title="Phiên claude đang chạy ở terminal">terminal</span></span><span class="p">${esc(x.cwd.split('/').filter(Boolean).slice(-2).join('/') || x.cwd)}</span></span></button>`;
  }
  $('#rooms').innerHTML = h;
}

function renderHead() {
  const mob = '<button class="btn ghost mob" data-act="toggleSide" aria-label="Mở danh sách phòng">Menu</button>';
  const pbtn = '<button class="btn pb" data-act="togglePanel">Bảng phụ</button>';
  if (isGroup()) {
    $('#head').innerHTML = `${mob}${av('#', 36, true)}<div class="ti"><h2>tổng-hợp-báo-cáo</h2><div class="sub">${S.agents.length} agent · dùng @tên để giao việc (tạo task), /report để tổng hợp</div></div>
    <div class="stack" aria-hidden="true">${S.agents.slice(0, 5).map((a) => av(a.name, 26)).join('')}</div>
    <div class="acts"><button class="btn pri" data-act="report">Tổng hợp báo cáo</button>${pbtn}</div>`;
  } else if (isExt()) {
    const x = extLive();
    if (!x) { $('#head').innerHTML = `${mob}<div class="ti"><h2>Phiên không còn chạy</h2><div class="sub">Phiên claude này đã thoát. Xem lại nội dung ở “Claude Code trên máy”, mục Phiên đã dừng.</div></div>`; return; }
    $('#head').innerHTML = `${mob}${av(x.name, 36)}<div class="ti"><h2>${esc(x.name)} <span class="chip ${x.status === 'busy' ? 'warn' : 'good'}">${x.status === 'busy' ? 'Đang làm' : 'Rảnh'}</span><span class="chip mono">terminal</span></h2><div class="sub">phiên claude · ${esc(x.cwd)} · pid ${x.pid}</div></div>
    <div class="acts">${pbtn}</div>`;
  } else {
    const a = agent(ui.room);
    const state = a.status === 'working' ? ['warn', 'Đang chạy'] : a.awake === false ? ['', 'Đang ngủ'] : ['good', 'Thức'];
    $('#head').innerHTML = `${mob}${av(a.name, 36)}<div class="ti"><h2>@${esc(a.name)} <span class="chip ${state[0]}">${state[1]}${a.queued ? ` · ${a.queued} chờ` : ''}</span><span class="chip mono">${esc(a.model)}</span></h2><div class="sub">${esc(a.role)} · cwd ${esc(a.cwd)}${a.live ? ` · claude ở terminal nhắn tới tên “${esc(a.name)}” là gặp` : ''}</div></div>
    <div class="acts"><button class="btn" data-act="${a.awake === false ? 'wakeAgent' : 'sleepAgent'}" title="${a.awake === false ? 'Mở lại phiên claude của agent' : 'Đóng phiên claude của agent. Giữ nguyên cấu hình, lịch sử, task và tệp'}">${a.awake === false ? 'Đánh thức' : 'Cho ngủ'}</button><button class="btn" data-act="pickSkill">Nạp skill</button>${pbtn}</div>`;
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
      if (m.role === 'user') h += `<div class="ln u"><span class="pr">❯</span>${linkify(esc(m.text))}${m.from ? `<span class="from">${m.from === 'group' ? 'từ #tổng-hợp' : 'task ' + esc(m.taskId || '')}</span>` : ''}</div>`;
      else if (m.role === 'peer') h += peerHTML(m);
      else if (m.role === 'think') h += `<div class="ln th">✻ ${esc(m.text)}</div>`;
      else if (m.role === 'tool') h += toolHTML(m);
      else if (m.role === 'agent') h += m.text ? `<div class="ln ag">${md(m.text)}</div>` : '';
    } else {
      const who = m.role === 'report' ? (m.rows ? 'Tổng hợp' : m.who) : m.who;
      const isAg = m.role === 'report' && !m.rows;
      h += `<div class="msg">${av(who, 34)}<div class="b"><div><span class="who">${isAg ? '@' : ''}${esc(who)}</span><span class="ts">${fmtT(m.ts)}</span></div>${m.role === 'report' ? reportHTML(m) : md(m.text)}</div></div>`;
    }
  }
  if (term && !list.some((m) => m.role === 'user' || m.role === 'agent')) h += '<div class="ln sys">Gõ yêu cầu bên dưới hoặc / để xem lệnh. Tệp tải lên nằm ở bảng phụ.</div>';
  el.innerHTML = h;
  if (near || renderLog.force) { el.scrollTop = el.scrollHeight; renderLog.force = false; }
}

const CMD_A = [['/help', 'Danh sách lệnh'], ['/skills', 'Skill đã nạp'], ['/files', 'Tệp và artifacts'], ['/dirs', 'Thư mục được truy cập'], ['/clear', 'Xóa hội thoại, bắt đầu phiên mới']];
const CMD_G = [['/report', 'Tổng hợp tình hình các agent'], ['/help', 'Danh sách lệnh']];
function renderComp() {
  if (isExt()) {
    const x = extLive();
    $('#comp').classList.add('term-in'); $('#pr').textContent = '❯';
    $('#in').placeholder = x ? `Nhắn tới ${x.name} · qua cầu nối, phiên trả lời khi rảnh` : 'Phiên này không còn chạy';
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
  $('#in').placeholder = g ? 'Nhắn vào phòng nhóm. @agent giao việc, /report tổng hợp' : `Nhập yêu cầu cho @${a.name} · / để xem lệnh`;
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
    h += f.outputs.length ? f.outputs.map((x) => `<div class="item"><div class="r"><span class="nm">${esc(x.name)}</span><span class="mt">${fmtS(x.size)}</span></div><div class="mt">${g ? '@' + esc(x.owner) + ' · ' : ''}${fmtT(x.mtime)}</div><div class="bt"><button class="btn sm" data-act="viewFile" data-a="${esc(x.owner)}|outputs|${encodeURIComponent(x.name)}">Xem</button><a class="btn sm" href="${fileUrl(x.owner, 'outputs', x.name)}" download="${esc(x.name)}">Tải xuống</a><button class="btn sm danger" data-act="delFile" data-a="${esc(x.owner)}|outputs|${encodeURIComponent(x.name)}">Xóa</button></div></div>`).join('') : '<div class="empty">Chưa có artifact</div>';
  } else if (tab === 'cfg') {
    h += `<h3>Skill đã nạp</h3><div class="checks">${a.skills.length ? a.skills.map((n) => `<span class="chip on">${esc(n)} <button class="btn ghost sm" style="padding:0 4px;border-radius:99px" data-act="unload" data-a="${esc(n)}" aria-label="Gỡ ${esc(n)}">×</button></span>`).join('') : '<span class="hint">Chưa nạp skill nào</span>'}</div><div><button class="btn" data-act="pickSkill">+ Nạp skill</button></div>
    <h3>Cấu hình</h3>
    <label class="f">Model<select id="cfgModel">${S.models.map((m) => `<option ${m === a.model ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
    <label class="f">Quyền<select id="cfgPerm">${S.perms.map((k) => `<option value="${k}" ${k === a.perm ? 'selected' : ''}>${k} · ${PERM_LABEL[k]}</option>`).join('')}</select></label>
    <label class="f">Thư mục làm việc (cwd)<input type="text" id="cfgCwd" value="${esc(a.cwd)}"></label>
    <label class="f">System prompt<textarea id="cfgSys" rows="5">${esc(a.system)}</textarea></label>
    <label class="chk" title="Mặc định MeoPaw hỏi bạn trước khi agent này nhắn vào một phiên claude ở terminal"><input type="checkbox" id="cfgRelay" ${a.relay ? 'checked' : ''}> Cho agent nhắn tới phiên claude ở terminal mà không hỏi</label>
    <div class="bt" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn pri" data-act="saveCfg">Lưu</button><button class="btn danger" data-act="delAgent" id="delAgent">Xóa agent</button></div>
    <p class="hint">${a.awake === false ? 'Agent đang ngủ: không có tiến trình claude nào chạy, và phiên claude ở terminal chưa tìm thấy được. Nhắn tin hoặc bấm Đánh thức để mở lại.' : a.live ? `Agent đang thức, phiên claude chạy với tên “${esc(a.name)}”${a.pid ? ` (pid ${a.pid})` : ''}. Từ terminal, nhờ claude nhắn tới tên này.` : 'Agent đã được đặt thức nhưng chưa mở được phiên.'}<br>Hội thoại: ${a.hasSession ? 'đang nối tiếp ngữ cảnh. /clear để bắt đầu phiên mới.' : 'chưa có, sẽ tạo ở yêu cầu đầu tiên.'}</p>`;
  } else if (tab === 'mem') {
    h += S.agents.map((x) => `<div class="item"><div class="r"><span style="display:flex;gap:8px;align-items:center">${av(x.name, 24)}<span><span class="nm">@${esc(x.name)}</span><br><span class="mt">${esc(x.role)}</span></span></span><button class="btn sm" data-act="open" data-a="${esc(x.name)}">Mở</button></div></div>`).join('') || '<div class="empty">Chưa có agent</div>';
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

/* ---------- zoom and pan for rendered diagrams ---------- */
const MM_BTN = (a, t, l) => `<button type="button" class="btn sm" data-act="mmZ" data-a="${a}" aria-label="${l || t}">${t}</button>`;
function mmSetup(n) {
  const box = n.querySelector('.mmsvg'), svg = box?.querySelector('svg');
  if (!svg) return;
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  n._mm = { nat: vb[2] > 0 ? vb[2] : svg.getBoundingClientRect().width || 600, scale: 1, fit: true };
  box.insertAdjacentHTML('beforebegin', `<div class="mmtools" role="toolbar" aria-label="Phóng to sơ đồ">${MM_BTN('out', '−', 'Thu nhỏ')}<span class="mmpct" aria-live="polite"></span>${MM_BTN('in', '+', 'Phóng to')}${MM_BTN('fit', 'Vừa khung')}${MM_BTN('one', '100%')}${MM_BTN('full', 'Toàn màn hình')}</div>`);
  mmApply(n);
}
function mmApply(n) {
  const s = n._mm, box = n.querySelector('.mmsvg'), svg = box?.querySelector('svg');
  if (!s || !svg) return;
  if (s.fit && box.clientWidth > 40) s.scale = Math.min(n.classList.contains('mmfull') ? 2 : 1, Math.max(0.1, (box.clientWidth - 8) / s.nat));
  svg.style.maxWidth = 'none'; svg.style.height = 'auto'; svg.style.width = Math.round(s.nat * s.scale) + 'px';
  const pct = n.querySelector('.mmpct'); if (pct) pct.textContent = Math.round(s.scale * 100) + '%';
}
function mmZoom(n, a) {
  const s = n?._mm;
  if (!s) return;
  if (a === 'full') {
    const on = n.classList.toggle('mmfull'); s.fit = true;
    n.querySelector('[data-a="full"]').textContent = on ? 'Thu nhỏ lại' : 'Toàn màn hình';
  } else if (a === 'fit') s.fit = true;
  else { s.fit = false; s.scale = a === 'one' ? 1 : Math.min(6, Math.max(0.1, s.scale * (a === 'in' ? 1.25 : 0.8))); }
  mmApply(n);
}
const mmRefit = () => document.querySelectorAll('.mmd').forEach((n) => n._mm?.fit && mmApply(n));
addEventListener('resize', mmRefit);
document.addEventListener('wheel', (e) => { // Ctrl or Cmd with the wheel (a trackpad pinch too) zooms; the plain wheel still scrolls the page
  if (!e.ctrlKey && !e.metaKey) return;
  const n = e.target.closest?.('.mmd');
  if (n?._mm) { e.preventDefault(); mmZoom(n, e.deltaY < 0 ? 'in' : 'out'); }
}, { passive: false });
document.addEventListener('pointerdown', (e) => { // drag a zoomed diagram to move around
  const box = e.target.closest?.('.mmd .mmsvg');
  if (!box || e.button !== 0 || box.scrollWidth <= box.clientWidth + 1 && box.scrollHeight <= box.clientHeight + 1) return;
  const d = { x: e.clientX, y: e.clientY, l: box.scrollLeft, t: box.scrollTop };
  box.setPointerCapture(e.pointerId); box.classList.add('grab');
  const move = (ev) => { box.scrollLeft = d.l - (ev.clientX - d.x); box.scrollTop = d.t - (ev.clientY - d.y); };
  const up = () => { box.classList.remove('grab'); box.removeEventListener('pointermove', move); box.removeEventListener('pointerup', up); box.removeEventListener('pointercancel', up); };
  box.addEventListener('pointermove', move); box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
});
addEventListener('keydown', (e) => { // Esc leaves the full-screen diagram first, before it would close the dialog
  const f = e.key === 'Escape' && document.querySelector('.mmd.mmfull');
  if (f) { e.stopPropagation(); mmZoom(f, 'full'); }
}, true);

/* ---------- mermaid (bundled, loaded on first use) ---------- */
let mermaidLoad;
function loadMermaid() {
  if (window.mermaid) return Promise.resolve(window.mermaid);
  return (mermaidLoad ||= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = '/vendor/mermaid.min.js';
    el.onload = () => (window.mermaid ? resolve(window.mermaid) : reject(new Error('Thư viện sơ đồ không hợp lệ')));
    el.onerror = () => { mermaidLoad = null; reject(new Error('Không tải được thư viện vẽ sơ đồ')); };
    document.head.append(el);
  }));
}
const darkNow = () => { const t = document.documentElement.dataset.theme; return t === 'dark' || (!t && matchMedia('(prefers-color-scheme: dark)').matches); };
let mermaidSeq = 0;
async function renderMermaid(root) {
  const nodes = [...(root?.querySelectorAll('.mmd') || [])];
  if (!nodes.length) return;
  let mm;
  try { mm = await loadMermaid(); } catch (e) { nodes.forEach((n) => n.classList.add('err')); return toast(e.message); }
  mm.initialize({ startOnLoad: false, securityLevel: 'strict', theme: darkNow() ? 'dark' : 'default', fontFamily: 'inherit' });
  for (const n of nodes) {
    const src = n.querySelector('.mmsrc')?.textContent || '';
    const id = 'mmd' + (++mermaidSeq);
    try {
      const { svg } = await mm.render(id, src);
      if (!n.isConnected) continue; // the dialog was closed while drawing
      n.innerHTML = `<div class="mmsvg">${svg}</div><details class="mmraw"><summary>Mã sơ đồ</summary><pre>${esc(src)}</pre></details>`;
      mmSetup(n);
    } catch (e) {
      document.getElementById('d' + id)?.remove(); // mermaid leaves its error graphic behind
      if (n.isConnected) { n.classList.add('err'); n.insertAdjacentHTML('afterbegin', `<div class="mmerr">Không vẽ được sơ đồ: ${esc(String(e?.message || e).split('\n')[0].slice(0, 160))}</div>`); }
    }
  }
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

/* Excalidraw drawings: read-only SVG with zoom and pan (web/excalidraw.js) */
async function openExcalidraw(url, name, foot) {
  let out;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Không mở được tệp');
    if (Number(r.headers.get('content-length')) > 10e6) throw new Error('Tệp lớn hơn 10 MB nên không xem được ở đây. Hãy tải xuống.');
    out = window.ExcalidrawView.render(await r.text());
  } catch (e) { return openModal(name, `<div class="viewer"><p class="hint">${esc(e.message)}</p></div>`, foot, 'viewer'); }
  const notes = [out.skipped ? `${out.skipped} phần tử chưa được hỗ trợ nên bị bỏ qua` : '', out.truncated ? `chỉ hiện ${out.drawn} trên ${out.total} phần tử` : ''].filter(Boolean);
  openModal(name, `<div class="viewer"><div class="xdw"></div><p class="hint" style="margin:8px 0 0">Bản xem chỉ đọc, nét vẽ gọn chứ không giống kiểu vẽ tay của Excalidraw. Cuộn chuột để phóng to, kéo để di chuyển, bấm đúp để vừa khung.${notes.length ? ' ' + esc(notes.join('; ')) + '.' : ''}</p></div>`, foot, 'viewer');
  window.ExcalidrawView.mount($('#modal .xdw'), out);
}

async function openViewer(owner, kind, name) { return openViewerAt(fileUrl(owner, kind, name), name); }

async function openViewerAt(url, name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const foot = `<a class="btn" href="${url}" target="_blank" rel="noopener">Mở tab mới</a><a class="btn" href="${url}" download="${esc(name)}">Tải xuống</a><button class="btn pri" data-act="close">Xong</button>`;
  if (['html', 'htm'].includes(ext)) return openModal(name, `<div class="viewer"><p class="hint" style="margin:0">Trang HTML chạy trong khung cô lập, không truy cập được dữ liệu của MeoPaw.</p><iframe sandbox="allow-scripts" src="${url}" title="${esc(name)}"></iframe></div>`, foot, 'viewer');
  if (ext === 'pdf') return openModal(name, `<div class="viewer"><iframe src="${url}" title="${esc(name)}"></iframe></div>`, foot, 'viewer');
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return openModal(name, `<div class="viewer"><img src="${url}" alt="${esc(name)}"></div>`, foot, 'viewer');
  if (ext === 'excalidraw') return openExcalidraw(url, name, foot);
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Không mở được tệp');
    const text = (await r.text()).slice(0, 400000);
    if (ext === 'md') { openModal(name, `<div class="viewer"><div class="md">${md(text, { rich: true })}</div></div>`, `<button class="btn" data-act="rawToggle" data-a="${encodeURIComponent(text)}">Xem dạng thô</button>${foot}`, 'viewer'); renderMermaid($('#modal .md')); }
    else openModal(name, `<div class="viewer"><pre class="code" style="white-space:pre-wrap">${esc(text)}</pre></div>`, foot, 'viewer');
  } catch (e) { toast(e.message); }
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
  if (isExt()) await act(() => loadExt(extId()));
  else if (!msgs.has(room)) await act(() => loadRoom(room)); else await act(() => loadFiles(room));
  renderLog.force = true; renderAll(); $('#in').focus();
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
  sleepAgent: () => act(() => api('POST', `/api/agents/${ui.room}/sleep`)),
  wakeAgent: () => act(async () => { await api('POST', `/api/agents/${ui.room}/wake`); toast('Đã đánh thức'); }),
  colList: () => setPref('list', !Prefs.list),
  colSk: () => setPref('sk', !Prefs.sk),
  toggleSide: () => { const e = $('#app'); e.dataset.side = e.dataset.side === 'open' ? '' : 'open'; },
  togglePanel: () => { const e = $('#app'); e.dataset.panel = e.dataset.panel === 'open' ? '' : 'open'; },
  tab: (a) => { if (isGroup()) ui.gtab = a; else ui.tab = a; renderPanel.sig = ''; renderPanel(); },
  send: () => send(),
  stop: () => act(() => api('POST', `/api/rooms/${ui.room}/stop`, {})),
  attach: () => $('#fileIn').click(),
  fill: (a) => { const e = $('#in'); e.value = a; e.focus(); autosize(); showCmds(); },
  decide: (a) => { const [id, v] = a.split('|'); act(() => api('POST', `/api/approvals/${id}`, { allow: v === '1' })); },
  report: () => act(() => api('POST', '/api/report', {})),
  mdJump: (a) => { const t = $('#modal').querySelector(`[id="${CSS.escape('mdx-' + decodeURIComponent(a))}"]`); if (t) t.scrollIntoView({ block: 'start' }); },
  viewShown: (a) => { const [room, id, idx, name] = a.split('|'); openViewerAt(`/api/shown/${encodeURIComponent(room)}/${encodeURIComponent(id)}/${idx}`, decodeURIComponent(name)); },
  viewFile: (a) => { const [o, k, n] = a.split('|'); openViewer(o, k, decodeURIComponent(n)); },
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
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el) { acts[el.dataset.act]?.(el.dataset.a, el, e); return; }
  if (e.target.id === 'modal') closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if ($('#modal').classList.contains('open')) closeModal(); else if (ui.view === 'chat' && !isGroup() && agent(ui.room)?.status === 'working') acts.stop(); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.id === 'drop') { e.preventDefault(); acts.attach(); }
});
document.addEventListener('change', async (e) => {
  if (e.target.id === 'fileIn') { await upload(e.target.files); e.target.value = ''; }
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
$('#chatView').addEventListener('drop', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); upload(e.dataTransfer.files); } });
$('#in').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });

async function send() {
  const el = $('#in'), text = el.value.trim(); if (!text) return;
  el.value = ''; autosize(); hideCmds(); renderLog.force = true;
  const r = await act(() => (isExt() ? api('POST', `/api/local/sessions/${extId()}/send`, { text }) : api('POST', `/api/rooms/${ui.room}/send`, { text })));
  if (!r) { el.value = text; autosize(); }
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
  connect();
})();
