/* Read-only viewer for Excalidraw drawings (.excalidraw). It turns the JSON into plain SVG with no library
 * and no network: shapes are drawn clean, not hand-drawn. render() is a pure function that returns an SVG
 * string, so it can run in tests; mount() adds zoom and pan in the browser. */
(function (root) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const r2 = (n) => Math.round(n * 100) / 100;
  const COLOR = /^(#[0-9a-f]{3,8}|transparent|[a-z]{3,20}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i;
  const color = (c, d) => (typeof c === 'string' && COLOR.test(c.trim()) ? c.trim() : d);
  const IMG = /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/;
  // Excalidraw font ids: 1 Virgil, 2 Helvetica, 3 Cascadia, 5 Excalifont, 6 Nunito, 7 Lilita One, 8 Comic Shanns, 9 Liberation Sans
  const FONT = { 1: '"Segoe Print","Comic Sans MS",cursive', 5: '"Segoe Print","Comic Sans MS",cursive', 8: '"Comic Sans MS",cursive', 3: 'ui-monospace,Menlo,Consolas,monospace', 4: 'ui-monospace,Menlo,Consolas,monospace' };
  const fontOf = (id) => FONT[id] || 'system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
  const MAX_ELEMENTS = 20000;

  function rotate(px, py, cx, cy, a) { const c = Math.cos(a), s = Math.sin(a); return [cx + (px - cx) * c - (py - cy) * s, cy + (px - cx) * s + (py - cy) * c]; }
  const absPoints = (el) => (Array.isArray(el.points) ? el.points : []).map((p) => [num(el.x) + num(p?.[0]), num(el.y) + num(p?.[1])]);

  function bounds(el) {
    const a = num(el.angle);
    let x1, y1, x2, y2;
    if ((el.type === 'line' || el.type === 'arrow' || el.type === 'freedraw') && absPoints(el).length) {
      const ps = absPoints(el);
      x1 = Math.min(...ps.map((p) => p[0])); x2 = Math.max(...ps.map((p) => p[0]));
      y1 = Math.min(...ps.map((p) => p[1])); y2 = Math.max(...ps.map((p) => p[1]));
    } else {
      x1 = Math.min(num(el.x), num(el.x) + num(el.width)); x2 = Math.max(num(el.x), num(el.x) + num(el.width));
      y1 = Math.min(num(el.y), num(el.y) + num(el.height)); y2 = Math.max(num(el.y), num(el.y) + num(el.height));
    }
    if (!a) return [x1, y1, x2, y2];
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
    const cs = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map(([x, y]) => rotate(x, y, cx, cy, a));
    return [Math.min(...cs.map((c) => c[0])), Math.min(...cs.map((c) => c[1])), Math.max(...cs.map((c) => c[0])), Math.max(...cs.map((c) => c[1]))];
  }

  /** smooth path through points (Catmull-Rom converted to cubic curves) */
  function curve(ps) {
    if (ps.length < 3) return 'M' + ps.map((p) => `${r2(p[0])} ${r2(p[1])}`).join('L');
    let d = `M${r2(ps[0][0])} ${r2(ps[0][1])}`;
    for (let i = 0; i < ps.length - 1; i++) {
      const p0 = ps[i - 1] || ps[i], p1 = ps[i], p2 = ps[i + 1], p3 = ps[i + 2] || p2;
      d += `C${r2(p1[0] + (p2[0] - p0[0]) / 6)} ${r2(p1[1] + (p2[1] - p0[1]) / 6)} ${r2(p2[0] - (p3[0] - p1[0]) / 6)} ${r2(p2[1] - (p3[1] - p1[1]) / 6)} ${r2(p2[0])} ${r2(p2[1])}`;
    }
    return d;
  }

  function arrowhead(kind, tip, from, sw, col) {
    const ang = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
    const L = 14 + sw * 2, at = (a, l) => [tip[0] + Math.cos(ang + a) * l, tip[1] + Math.sin(ang + a) * l];
    const pt = (p) => `${r2(p[0])},${r2(p[1])}`;
    const outline = /_outline$/.test(kind), k = kind.replace(/_outline$/, '');
    const fill = outline ? '#ffffff' : col;
    const base = `stroke="${col}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"`;
    if (k === 'bar') { const a = at(Math.PI / 2, L * 0.45), b = at(-Math.PI / 2, L * 0.45); return `<path d="M${pt(a)}L${pt(b)}" fill="none" ${base}/>`; }
    if (k === 'dot' || k === 'circle') { const r = L * 0.35, c = [tip[0] - Math.cos(ang) * r, tip[1] - Math.sin(ang) * r]; return `<circle cx="${r2(c[0])}" cy="${r2(c[1])}" r="${r2(r)}" fill="${fill}" ${base}/>`; }
    if (k === 'triangle') return `<polygon points="${pt(tip)} ${pt(at(Math.PI - 0.4, L))} ${pt(at(Math.PI + 0.4, L))}" fill="${fill}" ${base}/>`;
    if (k === 'diamond') { const m = at(Math.PI, L * 0.9), s1 = at(Math.PI - 0.5, L * 0.5), s2 = at(Math.PI + 0.5, L * 0.5); return `<polygon points="${pt(tip)} ${pt(s1)} ${pt(m)} ${pt(s2)}" fill="${fill}" ${base}/>`; }
    return `<path d="M${pt(at(Math.PI - 0.45, L))}L${pt(tip)}L${pt(at(Math.PI + 0.45, L))}" fill="none" ${base}/>`;
  }

  function render(input) {
    let data = input;
    if (typeof input === 'string') { try { data = JSON.parse(input); } catch { throw new Error('Tệp không phải JSON hợp lệ'); } }
    if (!data || !Array.isArray(data.elements)) throw new Error('Không thấy danh sách elements, đây có vẻ không phải tệp Excalidraw');
    const all = data.elements.filter((e) => e && typeof e === 'object' && typeof e.type === 'string' && !e.isDeleted);
    if (!all.length) throw new Error('Bản vẽ không có phần tử nào');
    const truncated = all.length > MAX_ELEMENTS;
    const els = truncated ? all.slice(0, MAX_ELEMENTS) : all;
    const files = data.files && typeof data.files === 'object' ? data.files : {};
    const app = data.appState && typeof data.appState === 'object' ? data.appState : {};
    const uid = 'x' + Math.floor(Math.random() * 1e6).toString(36);
    const defs = new Map();
    let skipped = 0, drawn = 0;

    const pattern = (kind, col) => {
      const key = kind + col;
      if (!defs.has(key)) {
        const id = `${uid}p${defs.size}`;
        const cross = kind === 'cross-hatch' ? `<line x1="0" y1="0" x2="8" y2="0" stroke="${col}" stroke-width="1.4"/>` : '';
        defs.set(key, { id, svg: `<pattern id="${id}" patternUnits="userSpaceOnUse" width="8" height="8" patternTransform="rotate(-45)"><line x1="0" y1="0" x2="0" y2="8" stroke="${col}" stroke-width="1.4"/>${cross}</pattern>` });
      }
      return `url(#${defs.get(key).id})`;
    };

    function style(el) {
      const sw = Math.max(0.5, num(el.strokeWidth, 1));
      const stroke = color(el.strokeColor, '#1e1e1e');
      const bg = color(el.backgroundColor, 'transparent');
      let fill = 'none';
      if (bg !== 'transparent') fill = el.fillStyle === 'solid' || !el.fillStyle ? bg : pattern(el.fillStyle, bg);
      const dash = el.strokeStyle === 'dashed' ? ` stroke-dasharray="${r2(sw * 4 + 4)} ${r2(sw * 3 + 3)}"` : el.strokeStyle === 'dotted' ? ` stroke-dasharray="${r2(sw)} ${r2(sw * 3 + 3)}"` : '';
      const strokeOff = stroke === 'transparent' ? ' stroke="none"' : ` stroke="${stroke}" stroke-width="${sw}"${dash}`;
      return { sw, stroke, fill, attrs: `fill="${fill}"${strokeOff} stroke-linejoin="round" stroke-linecap="round"` };
    }

    function shape(el) {
      const x = Math.min(num(el.x), num(el.x) + num(el.width)), y = Math.min(num(el.y), num(el.y) + num(el.height));
      const w = Math.abs(num(el.width)), h = Math.abs(num(el.height));
      const st = style(el);
      switch (el.type) {
        case 'rectangle': {
          const rx = el.roundness ? Math.min(32, Math.min(w, h) * 0.25) : 0;
          return `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" rx="${r2(rx)}" ${st.attrs}/>`;
        }
        case 'diamond':
          return `<polygon points="${r2(x + w / 2)},${r2(y)} ${r2(x + w)},${r2(y + h / 2)} ${r2(x + w / 2)},${r2(y + h)} ${r2(x)},${r2(y + h / 2)}" ${st.attrs}/>`;
        case 'ellipse':
          return `<ellipse cx="${r2(x + w / 2)}" cy="${r2(y + h / 2)}" rx="${r2(w / 2)}" ry="${r2(h / 2)}" ${st.attrs}/>`;
        case 'line':
        case 'arrow': {
          const ps = absPoints(el);
          if (ps.length < 2) return '';
          const smooth = el.roundness && ps.length > 2;
          let d = smooth ? curve(ps) : 'M' + ps.map((p) => `${r2(p[0])} ${r2(p[1])}`).join('L');
          const closed = el.type === 'line' && el.polygon;
          if (closed) d += 'Z';
          let out = `<path d="${d}" ${closed ? st.attrs : st.attrs.replace(/fill="[^"]*"/, 'fill="none"')}/>`;
          if (el.type === 'arrow') {
            const n = ps.length;
            if (typeof el.endArrowhead === 'string') out += arrowhead(el.endArrowhead, ps[n - 1], ps[n - 2], st.sw, st.stroke);
            if (typeof el.startArrowhead === 'string') out += arrowhead(el.startArrowhead, ps[0], ps[1], st.sw, st.stroke);
          }
          return out;
        }
        case 'freedraw': {
          const ps = absPoints(el);
          if (!ps.length) return '';
          if (ps.length === 1) return `<circle cx="${r2(ps[0][0])}" cy="${r2(ps[0][1])}" r="${r2(st.sw / 2)}" fill="${st.stroke}"/>`;
          return `<path d="${curve(ps)}" fill="none" stroke="${st.stroke}" stroke-width="${r2(st.sw * 1.1)}" stroke-linejoin="round" stroke-linecap="round"/>`;
        }
        case 'text': {
          const fs = Math.max(4, num(el.fontSize, 20)), lh = fs * num(el.lineHeight, 1.25);
          const lines = String(el.text ?? '').split('\n');
          const al = el.textAlign === 'center' ? 'middle' : el.textAlign === 'right' ? 'end' : 'start';
          const tx = al === 'middle' ? num(el.x) + num(el.width) / 2 : al === 'end' ? num(el.x) + num(el.width) : num(el.x);
          const spans = lines.map((ln, i) => `<tspan x="${r2(tx)}" y="${r2(num(el.y) + i * lh + lh / 2)}">${esc(ln) || ' '}</tspan>`).join('');
          return `<text font-family='${fontOf(el.fontFamily).replace(/'/g, '')}' font-size="${fs}" fill="${st.stroke}" text-anchor="${al}" dominant-baseline="central" xml:space="preserve">${spans}</text>`;
        }
        case 'image': {
          const f = files[el.fileId];
          const url = typeof f?.dataURL === 'string' && IMG.test(f.dataURL) ? f.dataURL : '';
          if (!url) return `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" fill="#f1f3f5" stroke="#adb5bd" stroke-dasharray="6 4"/><text x="${r2(x + w / 2)}" y="${r2(y + h / 2)}" font-size="14" fill="#868e96" text-anchor="middle" dominant-baseline="central" font-family="sans-serif">ảnh</text>`;
          const sx = Array.isArray(el.scale) && num(el.scale[0], 1) < 0 ? -1 : 1, sy = Array.isArray(el.scale) && num(el.scale[1], 1) < 0 ? -1 : 1;
          const flip = sx < 0 || sy < 0 ? ` transform="translate(${r2(x + w / 2)} ${r2(y + h / 2)}) scale(${sx} ${sy}) translate(${r2(-(x + w / 2))} ${r2(-(y + h / 2))})"` : '';
          return `<image href="${url}" x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" preserveAspectRatio="none"${flip}/>`;
        }
        case 'frame':
        case 'magicframe': {
          const name = el.name ? `<text x="${r2(x)}" y="${r2(y - 6)}" font-size="14" fill="#868e96" font-family="sans-serif">${esc(el.name)}</text>` : '';
          return `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" rx="4" fill="none" stroke="#bbb" stroke-width="1.5"/>${name}`;
        }
        case 'embeddable':
        case 'iframe':
          return `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" fill="#f8f9fa" stroke="#adb5bd" stroke-dasharray="6 4"/><text x="${r2(x + w / 2)}" y="${r2(y + h / 2)}" font-size="14" fill="#868e96" text-anchor="middle" dominant-baseline="central" font-family="sans-serif">nội dung nhúng</text>`;
        default:
          return null;
      }
    }

    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    const body = [];
    for (const el of els) {
      const s = shape(el);
      if (s === null) { skipped++; continue; }
      if (!s) continue;
      drawn++;
      const [a, b, c, d] = bounds(el);
      x1 = Math.min(x1, a); y1 = Math.min(y1, b); x2 = Math.max(x2, c); y2 = Math.max(y2, d);
      const ang = num(el.angle), op = Math.min(100, Math.max(0, num(el.opacity, 100))) / 100;
      const cx = num(el.x) + num(el.width) / 2, cy = num(el.y) + num(el.height) / 2;
      const rot = ang && el.type !== 'line' && el.type !== 'arrow' && el.type !== 'freedraw' ? ` transform="rotate(${r2((ang * 180) / Math.PI)} ${r2(cx)} ${r2(cy)})"` : '';
      body.push(op < 1 || rot ? `<g${op < 1 ? ` opacity="${r2(op)}"` : ''}${rot}>${s}</g>` : s);
    }
    if (!drawn) throw new Error('Bản vẽ chỉ có các phần tử chưa được hỗ trợ');
    const pad = 24;
    const vb = { x: r2(x1 - pad), y: r2(y1 - pad), w: r2(Math.max(40, x2 - x1 + pad * 2)), h: r2(Math.max(40, y2 - y1 + pad * 2)) };
    const bg = color(app.viewBackgroundColor, '#ffffff');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.x} ${vb.y} ${vb.w} ${vb.h}" width="${vb.w}" height="${vb.h}" role="img" aria-label="Bản vẽ Excalidraw">`
      + `<defs>${[...defs.values()].map((d) => d.svg).join('')}</defs><rect x="${vb.x}" y="${vb.y}" width="${vb.w}" height="${vb.h}" fill="${bg}"/>${body.join('')}</svg>`;
    return { svg, viewBox: vb, drawn, skipped, truncated, total: all.length };
  }

  /** Puts the drawing into host with zoom (wheel or buttons), pan (drag) and fit (double click). */
  function mount(host, out) {
    host.innerHTML = `<div class="xdtools"><button class="btn sm" type="button" data-z="out" aria-label="Thu nhỏ">−</button><button class="btn sm" type="button" data-z="fit" aria-label="Vừa khung">Vừa khung</button><button class="btn sm" type="button" data-z="in" aria-label="Phóng to">+</button></div><div class="xdc">${out.svg}</div>`;
    const box = host.querySelector('.xdc'), svg = box.querySelector('svg');
    svg.removeAttribute('width'); svg.removeAttribute('height');
    const full = { ...out.viewBox };
    let vb = { ...full };
    const apply = () => svg.setAttribute('viewBox', `${r2(vb.x)} ${r2(vb.y)} ${r2(vb.w)} ${r2(vb.h)}`);
    const geom = () => {
      const r = box.getBoundingClientRect(), s = Math.min(r.width / vb.w, r.height / vb.h) || 1;
      return { r, s, ox: (r.width - vb.w * s) / 2, oy: (r.height - vb.h * s) / 2 };
    };
    const zoom = (f, cx, cy) => {
      const g = geom(), fit = Math.min(g.r.width / full.w, g.r.height / full.h) || 1;
      const ns = Math.min(fit * 16, Math.max(fit * 0.1, g.s * f)), k = ns / g.s;
      const px = cx === undefined ? g.r.left + g.r.width / 2 : cx, py = cy === undefined ? g.r.top + g.r.height / 2 : cy;
      const ux = vb.x + (px - g.r.left - g.ox) / g.s, uy = vb.y + (py - g.r.top - g.oy) / g.s;
      const nw = vb.w / k, nh = vb.h / k;
      vb = { x: ux - (px - g.r.left - g.ox) / ns, y: uy - (py - g.r.top - g.oy) / ns, w: nw, h: nh };
      apply();
    };
    host.querySelector('.xdtools').addEventListener('click', (e) => {
      const z = e.target.closest('[data-z]')?.dataset.z;
      if (z === 'in') zoom(1.25); else if (z === 'out') zoom(1 / 1.25); else if (z === 'fit') { vb = { ...full }; apply(); }
    });
    box.addEventListener('wheel', (e) => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY); }, { passive: false });
    box.addEventListener('dblclick', () => { vb = { ...full }; apply(); });
    let drag = null;
    box.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y, s: geom().s }; box.setPointerCapture(e.pointerId); box.classList.add('grab'); });
    box.addEventListener('pointermove', (e) => { if (!drag) return; vb.x = drag.vx - (e.clientX - drag.x) / drag.s; vb.y = drag.vy - (e.clientY - drag.y) / drag.s; apply(); });
    const end = () => { drag = null; box.classList.remove('grab'); };
    box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
  }

  root.ExcalidrawView = { render, mount };
})(typeof window !== 'undefined' ? window : globalThis);
