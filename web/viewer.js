'use strict';
/* File viewer pieces shared by the chat page (web/app.js) and the stand-alone share page (web/share.js):
   Markdown with Mermaid diagrams, and the body for each kind of file. No requests leave this machine. */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* The overlay with the blinking paw. Each page ships it visible (so the first paint already has it) and calls
   loading.stop() once it is ready. Later loads show it only if they take longer than 150 ms, and then keep it
   for at least 350 ms so it does not flash. */
const loading = {
  n: 1, shown: true, since: Date.now(), timer: 0,
  show(on) { this.shown = on; if (on) this.since = Date.now(); document.getElementById('loading')?.classList.toggle('on', on); },
  start() { if (this.n++ > 0) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.show(true), 150); },
  stop() {
    if (--this.n > 0) return;
    this.n = 0; clearTimeout(this.timer);
    if (this.shown) setTimeout(() => { if (this.n === 0) this.show(false); }, Math.max(0, 350 - (Date.now() - this.since)));
  },
};
const withLoading = async (fn) => { loading.start(); try { return await fn(); } finally { loading.stop(); } };
const note = (t) => (typeof toast === 'function' ? toast(t) : console.warn(t));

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
  try { mm = await loadMermaid(); } catch (e) { nodes.forEach((n) => n.classList.add('err')); return note(e.message); }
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

/* The body of the viewer for one file. Returns { html, raw?, mount(root) }: html goes in a container, then
   mount(container) draws what needs the DOM (diagrams, drawings). Throws if a text file cannot be read. */
async function viewerBody(url, name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (['html', 'htm'].includes(ext)) return { html: `<div class="viewer"><p class="hint" style="margin:0">Trang HTML chạy trong khung cô lập, không truy cập được dữ liệu của MeoPaw.</p><iframe sandbox="allow-scripts" src="${url}" title="${esc(name)}"></iframe></div>` };
  if (ext === 'pdf') return { html: `<div class="viewer"><iframe src="${url}" title="${esc(name)}"></iframe></div>` };
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return { html: `<div class="viewer"><img src="${url}" alt="${esc(name)}"></div>` };
  if (ext === 'excalidraw') {
    let out;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('Không mở được tệp');
      if (Number(r.headers.get('content-length')) > 10e6) throw new Error('Tệp lớn hơn 10 MB nên không xem được ở đây. Hãy tải xuống.');
      out = window.ExcalidrawView.render(await r.text());
    } catch (e) { return { html: `<div class="viewer"><p class="hint">${esc(e.message)}</p></div>` }; }
    const notes = [out.skipped ? `${out.skipped} phần tử chưa được hỗ trợ nên bị bỏ qua` : '', out.truncated ? `chỉ hiện ${out.drawn} trên ${out.total} phần tử` : ''].filter(Boolean);
    return {
      html: `<div class="viewer"><div class="xdw"></div><p class="hint" style="margin:8px 0 0">Bản xem chỉ đọc, nét vẽ gọn chứ không giống kiểu vẽ tay của Excalidraw. Cuộn chuột để phóng to, kéo để di chuyển, bấm đúp để vừa khung.${notes.length ? ' ' + esc(notes.join('; ')) + '.' : ''}</p></div>`,
      mount: (root) => window.ExcalidrawView.mount(root.querySelector('.xdw'), out)
    };
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error('Không mở được tệp');
  const text = (await r.text()).slice(0, 400000);
  if (ext === 'md') return { raw: text, html: `<div class="viewer"><div class="md">${md(text, { rich: true })}</div></div>`, mount: (root) => renderMermaid(root.querySelector('.md')) };
  return { html: `<div class="viewer"><pre class="code" style="white-space:pre-wrap">${esc(text)}</pre></div>` };
}
