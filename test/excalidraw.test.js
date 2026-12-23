import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';

await import('../web/excalidraw.js');
const { render } = globalThis.ExcalidrawView;

const base = { angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', opacity: 100, isDeleted: false };
const el = (type, o) => ({ id: Math.random().toString(36).slice(2), type, x: 0, y: 0, width: 100, height: 60, ...base, ...o });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('draws each supported shape and fits the view box around them', () => {
  const out = render({
    elements: [
      el('rectangle', { x: 10, y: 10, backgroundColor: '#ffc9c9', roundness: { type: 3 } }),
      el('diamond', { x: 200, y: 10 }), el('ellipse', { x: 400, y: 10 }),
      el('text', { x: 20, y: 100, text: 'Xin chào\ndòng hai', fontSize: 20, fontFamily: 1, textAlign: 'center', width: 120, height: 50 }),
      el('arrow', { x: 10, y: 200, width: 200, height: 0, points: [[0, 0], [100, 40], [200, 0]], roundness: { type: 2 }, startArrowhead: 'dot', endArrowhead: 'triangle' }),
      el('line', { x: 10, y: 260, points: [[0, 0], [100, 0]], strokeStyle: 'dashed' }),
      el('freedraw', { x: 300, y: 200, points: [[0, 0], [5, 8], [12, 10]] }),
      el('image', { x: 500, y: 200, fileId: 'f1' }),
      el('frame', { x: -50, y: -50, width: 700, height: 400, name: 'Khung' })
    ],
    files: { f1: { dataURL: PNG } }
  });
  for (const tag of ['<rect', '<polygon', '<ellipse', '<text', '<path', '<circle', '<image', 'stroke-dasharray']) assert.ok(out.svg.includes(tag), tag);
  assert.match(out.svg, /rx="15"/); // rounded corners: a quarter of the short side
  assert.match(out.svg, /Xin chào/);
  assert.match(out.svg, /dòng hai/);
  assert.equal(out.drawn, 9);
  assert.ok(out.viewBox.x <= -50 && out.viewBox.y <= -50, 'frame is inside the view');
  assert.ok(out.viewBox.x + out.viewBox.w >= 650 && out.viewBox.y + out.viewBox.h >= 350);
});

test('hachure and cross-hatch fills use patterns, solid fills use the colour', () => {
  const out = render({ elements: [el('rectangle', { backgroundColor: '#a5d8ff', fillStyle: 'hachure' }), el('ellipse', { backgroundColor: '#b2f2bb', fillStyle: 'cross-hatch' }), el('diamond', { backgroundColor: '#ffec99' })] });
  assert.equal((out.svg.match(/<pattern /g) || []).length, 2);
  assert.match(out.svg, /fill="url\(#x[a-z0-9]+p0\)"/);
  assert.match(out.svg, /fill="#ffec99"/);
});

test('untrusted content cannot add markup, attributes or scripts', () => {
  const out = render({
    appState: { viewBackgroundColor: 'red" onload="alert(1)' },
    elements: [
      el('text', { text: '</text><script>alert(1)</script><img src=x onerror=alert(1)>', strokeColor: 'red" onload="alert(1)', fontFamily: '1" onload="x' }),
      el('rectangle', { backgroundColor: '#fff"><script>alert(2)</script>', strokeColor: 'url(javascript:alert(3))' }),
      el('frame', { name: '<b onmouseover=alert(4)>' }),
      el('image', { fileId: 'bad' })
    ],
    files: { bad: { dataURL: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+' } }
  });
  const tags = new Set([...out.svg.matchAll(/<\/?([a-zA-Z]+)/g)].map((m) => m[1]));
  const allowed = new Set(['svg', 'defs', 'rect', 'text', 'tspan']);
  for (const t of tags) assert.ok(allowed.has(t), `unexpected tag <${t}>`);
  assert.doesNotMatch(out.svg, /\son\w+=["']/i, 'no event handler attribute');
  assert.doesNotMatch(out.svg, /javascript:/i);
  assert.match(out.svg, /&lt;script&gt;/);
  assert.doesNotMatch(out.svg, /image\/svg/);
});

test('deleted and unknown elements are skipped and counted; rotation widens the view', () => {
  const flat = render({ elements: [el('rectangle', { x: 0, y: 0, width: 200, height: 20 })] });
  const rot = render({ elements: [el('rectangle', { x: 0, y: 0, width: 200, height: 20, angle: Math.PI / 2 }), el('rectangle', { isDeleted: true, x: 5000 }), el('widget', {})] });
  assert.equal(rot.skipped, 1);
  assert.equal(rot.drawn, 1);
  assert.ok(rot.viewBox.h > flat.viewBox.h + 100, 'a rotated bar is taller');
  assert.ok(rot.viewBox.x + rot.viewBox.w < 1000, 'deleted element is not counted');
  assert.match(rot.svg, /rotate\(90 /);
});

test('opacity, dotted lines and arrowhead variants render', () => {
  const heads = ['arrow', 'bar', 'dot', 'circle', 'triangle', 'diamond', 'triangle_outline', 'something-new'];
  const out = render({ elements: [el('rectangle', { opacity: 40 }), el('line', { points: [[0, 0], [50, 0]], strokeStyle: 'dotted' }), ...heads.map((h) => el('arrow', { points: [[0, 0], [60, 20]], endArrowhead: h }))] });
  assert.match(out.svg, /opacity="0\.4"/);
  assert.match(out.svg, /stroke-dasharray="2 /);
  assert.equal((out.svg.match(/<path /g) || []).length >= 9, true);
});

test('bad input gives a clear message', () => {
  assert.throws(() => render('{nope'), /JSON/);
  assert.throws(() => render({ nodes: [] }), /elements/);
  assert.throws(() => render({ elements: [] }), /không có phần tử/);
  assert.throws(() => render({ elements: [el('rectangle', { isDeleted: true })] }), /không có phần tử/);
  assert.throws(() => render({ elements: [el('widget', {})] }), /chưa được hỗ trợ/);
  assert.doesNotThrow(() => render({ elements: [el('arrow', { points: [] }), el('line', { points: [[0, 0]] }), el('rectangle', { width: 'x', height: null }), null, 5] }));
});

test('a very large drawing is cut at a limit and says so', () => {
  const out = render({ elements: Array.from({ length: 20050 }, (_, i) => el('rectangle', { x: i, y: 0, width: 2, height: 2 })) });
  assert.equal(out.truncated, true);
  assert.equal(out.drawn, 20000);
  assert.equal(out.total, 20050);
});

test('the server ships the script and the page loads it before the app', async () => {
  const t = await startApp();
  try {
    const js = await t.call('GET', '/excalidraw.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    const page = await t.call('GET', '/');
    assert.ok(page.text.indexOf('/excalidraw.js') > 0 && page.text.indexOf('/excalidraw.js') < page.text.indexOf('/viewer.js') && page.text.indexOf('/viewer.js') < page.text.indexOf('/app.js'));
    const viewer = await t.call('GET', '/viewer.js');
    assert.match(viewer.text, /ext === 'excalidraw'/);
  } finally { await t.cleanup(); }
});
