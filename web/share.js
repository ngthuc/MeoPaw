'use strict';
/* The stand-alone page for one shared file: the viewer for its kind, a header with the name, and, when this
   browser is signed in to MeoPaw, a button back to the chat room and a button to delete the file. */
function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('show'), 2600); }

(async () => {
  const q = new URLSearchParams(location.search);
  const owner = q.get('o') || '', kind = q.get('kind') || '', name = q.get('n') || '', key = q.get('k') || '';
  const main = $('#main');
  if (!owner || !name || !['uploads', 'outputs'].includes(kind)) { $('#title').textContent = 'Liên kết không hợp lệ'; main.innerHTML = '<p class="hint">Liên kết chia sẻ thiếu thông tin.</p>'; return; }
  const file = `/api/file/${encodeURIComponent(owner)}/${kind}/${encodeURIComponent(name)}`;
  const url = `${file}?k=${encodeURIComponent(key)}`;
  $('#title').textContent = name;
  document.title = `${name} · MeoPaw`;

  let signedIn = false;
  try { signedIn = (await fetch('/api/state')).ok; } catch { /* offline */ }
  $('#back').href = `./#${new URLSearchParams({ room: owner, tab: kind === 'outputs' ? 'arts' : 'files' })}`;
  $('#back').hidden = !signedIn; $('#del').hidden = !signedIn; $('#note').hidden = signedIn;

  try {
    const v = await viewerBody(url, name);
    main.innerHTML = v.html;
    v.mount?.(main);
  } catch (e) { main.innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
  loading.stop();

  let armed = 0;
  $('#del').addEventListener('click', async (ev) => {
    const b = ev.currentTarget;
    if (!armed) { armed = setTimeout(() => { armed = 0; b.textContent = 'Xóa'; }, 4000); b.textContent = 'Bấm lần nữa để xóa'; return; }
    clearTimeout(armed); armed = 0; b.disabled = true;
    try {
      const r = await fetch(file, { method: 'DELETE' });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Lỗi ${r.status}`);
      main.innerHTML = `<p class="hint">Đã xóa <b>${esc(name)}</b>.</p>`;
      $('#title').textContent = `${name} (đã xóa)`; b.hidden = true;
    } catch (e) { b.disabled = false; b.textContent = 'Xóa'; toast(e.message); }
  });
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    if (el.dataset.act === 'mmZ') mmZoom(el.closest('.mmd'), el.dataset.a);
    else if (el.dataset.act === 'mdJump') { e.preventDefault(); document.querySelector(`[id="${CSS.escape('mdx-' + decodeURIComponent(el.dataset.a))}"]`)?.scrollIntoView({ block: 'start' }); }
  });
})();
