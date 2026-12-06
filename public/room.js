'use strict';
// ================= RUM: plan, lampeplacering, tegning og billede → rum =================
const SVGNS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

const AREA_STYLE = {
  stage: { fill: 'rgba(245,185,66,.16)', stroke: '#f5b942', name: 'Scene' },
  seating: { fill: 'rgba(79,140,255,.12)', stroke: '#4f8cff', name: 'Siddepladser' },
  furniture: { fill: 'rgba(154,161,174,.12)', stroke: '#9aa1ae', name: 'Møbel' },
  door: { fill: 'rgba(34,197,94,.15)', stroke: '#22c55e', name: 'Dør' },
  window: { fill: 'rgba(103,232,249,.15)', stroke: '#67e8f9', name: 'Vindue' },
  pillar: { fill: 'rgba(154,161,174,.35)', stroke: '#cbd5e1', name: 'Søjle' },
  truss: { fill: 'rgba(200,200,200,.08)', stroke: '#e5e7eb', name: 'Truss / bom' },
  other: { fill: 'rgba(154,161,174,.08)', stroke: '#6b7280', name: 'Andet' },
};

const R = { mode: 'control', tool: 'wall', draft: null, drag: null, svg: null, rotSel: null };
const snap = (v, step = 0.25) => Math.round(v / step) * step;

function room() { return S.show.room; }
function saveRoom(patch = {}) {
  return api('PUT', 'room', { room: { ...room(), ...patch } }).catch((e) => toast(e.message, true));
}

// Lamper uden placering får en midlertidig plads foran scenen
function fixturePos(f, i) {
  if (f.pos) return f.pos;
  const r = room();
  const n = S.show.fixtures.filter((x) => !x.pos).length;
  const idx = S.show.fixtures.filter((x) => !x.pos).indexOf(f);
  const stage = r.areas.find((a) => a.kind === 'stage');
  const y = stage ? Math.min(r.depth - 0.5, stage.y + stage.h + 1) : r.depth / 2;
  return { x: ((idx + 1) * r.width) / (n + 1), y, rot: 0, temp: true };
}

function svgPoint(evt) {
  const pt = R.svg.createSVGPoint();
  pt.x = evt.clientX; pt.y = evt.clientY;
  const p = pt.matrixTransform(R.svg.getScreenCTM().inverse());
  return { x: p.x, y: p.y };
}

// ---------- Beskriv hvad lampen gør ----------
function describe(f, l) {
  if (!l) return { on: false, parts: [] };
  const parts = [];
  const p = previewColor(f, l);
  const level = pct(p.level);
  const out = { on: level > 0 && !S.global.blackout, level, color: p.css, parts, strobe: false, pan: null, tilt: null };
  f.channels.forEach((c, i) => {
    const v = l.ch[i] || 0;
    if (c.type === 'pan') out.pan = v;
    if (c.type === 'tilt') out.tilt = v;
    if (!c.capabilities) {
      if (c.type === 'strobe' && v > 10 && Math.abs(v - (c.default || 0)) > 10) { out.strobe = true; parts.push(`Strobe ${pct(v)}%`); }
      return;
    }
    const cap = c.capabilities.find((k) => v >= k.from && v <= k.to);
    if (!cap) return;
    const label = cap.label;
    if (c.type === 'strobe') {
      if (!/åben|open|lukket|closed|ingen|no function/i.test(label)) { out.strobe = true; parts.push(`Strobe: ${label}`); }
    } else if (!/ingen funktion|no function|nofunction/i.test(label) && v > 0) {
      parts.push(`${c.name}: ${label}`);
    }
  });
  return out;
}

// ---------- Visning ----------
function renderRoom() {
  const v = $('#view-room'); v.innerHTML = '';
  const r = room();
  const modeBtn = (m, label) => h('button', { class: R.mode === m ? 'on' : '', onclick: () => { R.mode = m; R.draft = null; renderRoom(); } }, label);
  const toolBtn = (t, label) => h('button', { class: R.tool === t ? 'on' : '', onclick: () => { R.tool = t; R.draft = null; renderRoom(); } }, label);
  const fileIn = h('input', { type: 'file', accept: 'image/*', capture: 'environment', style: { display: 'none' }, onchange: (e) => e.target.files[0] && imageDialog(e.target.files[0]) });

  const toolbar = h('div', { class: 'row', style: { marginBottom: '10px' } },
    h('div', { class: 'seg', style: { margin: 0 } }, modeBtn('control', 'Styr lys'), modeBtn('move', 'Flyt lamper'), modeBtn('draw', 'Tegn rum')),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: () => fileIn.click() }, '📷 Billede → rum'), fileIn);
  v.append(toolbar);

  if (R.mode === 'draw') {
    const W = h('input', { type: 'number', min: 1, step: 0.5, value: r.width, style: { width: '74px' }, onchange: (e) => saveRoom({ width: Number(e.target.value) }) });
    const D = h('input', { type: 'number', min: 1, step: 0.5, value: r.depth, style: { width: '74px' }, onchange: (e) => saveRoom({ depth: Number(e.target.value) }) });
    v.append(h('div', { class: 'row card', style: { marginBottom: '10px', padding: '10px' } },
      h('div', { class: 'seg', style: { margin: 0 } }, toolBtn('wall', 'Væg'), toolBtn('rect', 'Område'), toolBtn('erase', 'Slet')),
      h('label', { class: 'row', style: { gap: '6px' } }, 'Bredde', W, 'm'),
      h('label', { class: 'row', style: { gap: '6px' } }, 'Dybde', D, 'm'),
      h('span', { class: 'spacer' }),
      r.background ? h('label', { class: 'row', style: { gap: '6px' } }, 'Billede', h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: r.background.opacity, style: { width: '90px' },
        onchange: (e) => saveRoom({ background: { ...r.background, opacity: Number(e.target.value) } }) }),
      h('button', { class: 'btn small', onclick: () => saveRoom({ background: null }) }, 'Fjern billede')) : null,
      h('button', { class: 'btn small', onclick: () => { if (confirm('Ryd alle vægge og områder?')) saveRoom({ walls: [], areas: [] }); } }, 'Ryd tegning')),
    h('p', { class: 'hint' }, R.tool === 'wall' ? 'Klik for at starte en væg, klik igen for at slutte den. Væggene fortsætter, indtil du trykker Esc eller højreklikker.'
      : R.tool === 'rect' ? 'Træk for at tegne et område, fx scene, stolerækker eller en dør.' : 'Klik på en væg eller et område for at slette det.'));
  } else if (R.mode === 'move') {
    v.append(h('p', { class: 'hint' }, 'Træk lamperne på plads. Hold musen over en lampe og brug scrollhjulet for at dreje den, eller brug knapperne. Stiplede lamper er ikke placeret endnu.'),
      h('div', { class: 'row', style: { marginBottom: '10px' } },
        h('button', { class: 'btn small', onclick: () => rotateSel(-45) }, '⟲ Drej valgte'),
        h('button', { class: 'btn small', onclick: () => rotateSel(45) }, '⟳ Drej valgte'),
        h('button', { class: 'btn small', onclick: autoPlace }, 'Placér alle på række')));
  }

  // SVG
  const pad = 0.6;
  R.svg = s('svg', { class: 'roomsvg', viewBox: `${-pad} ${-pad} ${r.width + pad * 2} ${r.depth + pad * 2}`, preserveAspectRatio: 'xMidYMid meet' });
  const svg = R.svg;
  if (r.background) svg.append(s('image', { href: `/${r.background.file}?v=${r.background.v || ''}`, x: r.background.x, y: r.background.y, width: r.background.w, height: r.background.h, opacity: r.background.opacity, preserveAspectRatio: 'none' }));
  const grid = s('g', { class: 'grid' });
  for (let x = 0; x <= r.width + 1e-6; x += 1) grid.append(s('line', { x1: x, y1: 0, x2: x, y2: r.depth }));
  for (let y = 0; y <= r.depth + 1e-6; y += 1) grid.append(s('line', { x1: 0, y1: y, x2: r.width, y2: y }));
  svg.append(grid);
  svg.append(s('text', { x: r.width / 2, y: r.depth + 0.45, class: 'dim' }, `${r.width} m`));
  svg.append(s('text', { x: -0.4, y: r.depth / 2, class: 'dim', transform: `rotate(-90 ${-0.4} ${r.depth / 2})` }, `${r.depth} m`));

  r.areas.forEach((a, i) => {
    const st = AREA_STYLE[a.kind] || AREA_STYLE.other;
    svg.append(s('g', { class: 'area' + (R.mode === 'draw' && R.tool === 'erase' ? ' erasable' : ''), onclick: () => eraseShape('areas', i) },
      s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: st.fill, stroke: st.stroke, rx: 0.08 }),
      s('text', { x: a.x + a.w / 2, y: a.y + a.h / 2, class: 'alabel' }, a.label || st.name)));
  });
  r.walls.forEach((w, i) => svg.append(s('line', { class: 'wall' + (R.mode === 'draw' && R.tool === 'erase' ? ' erasable' : ''), x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, onclick: () => eraseShape('walls', i) })));
  svg.append(s('g', { id: 'draft' }));

  // Lamper
  const layer = s('g', { id: 'fxlayer' });
  S.show.fixtures.forEach((f) => {
    const pos = fixturePos(f);
    const g = s('g', { class: 'rfx' + (S.sel.has(f.id) ? ' sel' : '') + (pos.temp ? ' temp' : ''), 'data-rfx': f.id, transform: `translate(${pos.x} ${pos.y})` });
    g.append(
      s('polygon', { class: 'beam', points: '0,0 -0.9,-2.6 0.9,-2.6' }),
      s('circle', { class: 'body', r: 0.28 }),
      s('text', { class: 'strobe', y: -0.42 }, '⚡'),
      s('text', { class: 'fxname', y: 0.62 }, f.name),
      s('text', { class: 'fxpct', y: 0.09 }, ''),
      s('title', {}, f.name));
    g.addEventListener('pointerdown', (e) => fxPointerDown(e, f));
    g.addEventListener('wheel', (e) => { if (R.mode !== 'move') return; e.preventDefault(); rotateFixture(f, e.deltaY > 0 ? 15 : -15); }, { passive: false });
    layer.append(g);
  });
  svg.append(layer);

  svg.addEventListener('pointerdown', svgPointerDown);
  svg.addEventListener('pointermove', svgPointerMove);
  svg.addEventListener('pointerup', svgPointerUp);
  svg.addEventListener('contextmenu', (e) => { if (R.mode === 'draw') { e.preventDefault(); R.draft = null; drawDraft(); } });

  const left = h('div', {}, h('div', { class: 'card roomwrap' }, svg), h('div', { id: 'activelist', class: 'card', style: { marginTop: '12px' } }));
  v.append(h('div', { class: 'live-layout' }, left, h('div', { class: 'card panel-ctrl', id: 'ctrl' })));
  renderControl();
  updateRoom();
}

// ---------- Live-opdatering af lamperne i rummet ----------
function updateRoom() {
  if (S.tab !== 'room' || !R.svg) return;
  const active = [];
  document.querySelectorAll('[data-rfx]').forEach((g) => {
    const f = fx(g.dataset.rfx); if (!f) return;
    const d = describe(f, S.live[f.id]);
    const pos = fixturePos(f);
    // Pan flytter strålen lidt til siden, tilt gør den længere/kortere
    const panOff = d.pan !== null ? ((d.pan - 128) / 128) * 60 : 0;
    const len = 1.2 + (d.level / 100) * 2.2 * (d.tilt !== null ? 0.5 + d.tilt / 255 : 1);
    const beam = g.querySelector('.beam');
    beam.setAttribute('points', `0,0 ${-0.55 - len * 0.18},${-len} ${0.55 + len * 0.18},${-len}`);
    beam.setAttribute('transform', `rotate(${(pos.rot || 0) + panOff})`);
    beam.style.fill = d.color; beam.style.opacity = d.on ? 0.15 + (d.level / 100) * 0.45 : 0;
    const body = g.querySelector('.body');
    body.style.fill = d.on ? d.color : '#111';
    body.style.filter = d.on ? `drop-shadow(0 0 0.25px ${d.color})` : 'none';
    g.querySelector('.fxpct').textContent = d.on ? d.level : '';
    g.querySelector('.strobe').style.display = d.strobe && d.on ? '' : 'none';
    g.classList.toggle('strobing', d.strobe && d.on);
    g.querySelector('title').textContent = `${f.name} – ${d.on ? d.level + '%' : 'slukket'}${d.parts.length ? '\n' + d.parts.join('\n') : ''}`;
    if (d.on) active.push({ f, d });
  });
  const list = $('#activelist');
  if (list) {
    list.innerHTML = '';
    list.append(h('h3', { style: { marginTop: 0 } }, `Aktive lamper (${active.length} af ${S.show.fixtures.length})`));
    if (!active.length) list.append(h('p', { class: 'hint' }, S.global.blackout ? 'Blackout er slået til.' : 'Ingen lamper lyser lige nu.'));
    for (const { f, d } of active) {
      list.append(h('div', { class: 'activerow', onclick: () => { S.sel = new Set([f.id]); renderRoom(); } },
        h('span', { class: 'lampdot', style: { background: d.color } }),
        h('b', {}, f.name), h('span', { class: 'tag' }, d.level + '%'),
        d.parts.length ? h('span', { class: 'hint', style: { margin: 0 } }, d.parts.join(' · ')) : null));
    }
  }
}

// ---------- Mus/touch ----------
function fxPointerDown(e, f) {
  if (R.mode === 'draw') return;
  e.stopPropagation();
  if (R.mode === 'control') {
    toggleSel(f.id, e);
    document.querySelectorAll('[data-rfx]').forEach((g) => g.classList.toggle('sel', S.sel.has(Number(g.dataset.rfx))));
    return;
  }
  // Flyt
  if (!S.sel.has(f.id)) { S.sel = new Set([f.id]); document.querySelectorAll('[data-rfx]').forEach((g) => g.classList.toggle('sel', S.sel.has(Number(g.dataset.rfx)))); renderControl(); }
  const p = svgPoint(e);
  const pos = fixturePos(f);
  R.drag = { f, dx: p.x - pos.x, dy: p.y - pos.y, moved: false, pos: { ...pos } };
  R.svg.setPointerCapture(e.pointerId);
}

function svgPointerDown(e) {
  if (R.mode === 'control' && e.target === R.svg) { S.sel.clear(); renderRoom(); return; }
  if (R.mode !== 'draw' || e.button === 2) return;
  const r = room();
  const p = svgPoint(e);
  const x = Math.min(r.width, Math.max(0, snap(p.x))), y = Math.min(r.depth, Math.max(0, snap(p.y)));
  if (R.tool === 'wall') {
    if (R.draft) {
      if (R.draft.x1 !== x || R.draft.y1 !== y) {
        const walls = [...r.walls, { x1: R.draft.x1, y1: R.draft.y1, x2: x, y2: y }];
        room().walls = walls;
        saveRoom({ walls });
      }
      R.draft = { x1: x, y1: y, x2: x, y2: y };
    } else R.draft = { x1: x, y1: y, x2: x, y2: y };
    drawDraft();
  } else if (R.tool === 'rect') {
    R.draft = { x0: x, y0: y, x, y, w: 0, h: 0 };
    R.svg.setPointerCapture(e.pointerId);
    drawDraft();
  }
}

function svgPointerMove(e) {
  const p = svgPoint(e);
  if (R.drag) {
    const r = room();
    R.drag.pos.x = Math.min(r.width, Math.max(0, snap(p.x - R.drag.dx, 0.1)));
    R.drag.pos.y = Math.min(r.depth, Math.max(0, snap(p.y - R.drag.dy, 0.1)));
    R.drag.moved = true;
    R.svg.querySelector(`[data-rfx="${R.drag.f.id}"]`)?.setAttribute('transform', `translate(${R.drag.pos.x} ${R.drag.pos.y})`);
    return;
  }
  if (!R.draft) return;
  const x = snap(p.x), y = snap(p.y);
  if (R.tool === 'wall') { R.draft.x2 = x; R.draft.y2 = y; }
  if (R.tool === 'rect') { R.draft.x = Math.min(R.draft.x0, x); R.draft.y = Math.min(R.draft.y0, y); R.draft.w = Math.abs(x - R.draft.x0); R.draft.h = Math.abs(y - R.draft.y0); }
  drawDraft();
}

function svgPointerUp() {
  if (R.drag) {
    const { f, pos, moved } = R.drag;
    R.drag = null;
    if (moved || pos.temp) { const { temp, ...clean } = pos; api('PUT', `fixtures/${f.id}`, { pos: clean }).catch((e) => toast(e.message, true)); }
    return;
  }
  if (R.mode === 'draw' && R.tool === 'rect' && R.draft) {
    const d = R.draft; R.draft = null; drawDraft();
    if (d.w >= 0.25 && d.h >= 0.25) areaDialog({ x: d.x, y: d.y, w: d.w, h: d.h });
  }
}

function drawDraft() {
  const g = R.svg?.querySelector('#draft'); if (!g) return;
  g.innerHTML = '';
  const d = R.draft; if (!d) return;
  if (R.tool === 'wall') {
    g.append(s('line', { class: 'wall draft', x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2 }));
    const len = Math.hypot(d.x2 - d.x1, d.y2 - d.y1);
    if (len > 0) g.append(s('text', { class: 'dim', x: (d.x1 + d.x2) / 2, y: (d.y1 + d.y2) / 2 - 0.15 }, `${len.toFixed(2)} m`));
    g.append(s('circle', { cx: d.x1, cy: d.y1, r: 0.08, fill: '#f5b942' }));
  } else g.append(s('rect', { x: d.x, y: d.y, width: d.w, height: d.h, fill: 'rgba(245,185,66,.15)', stroke: '#f5b942', 'stroke-dasharray': '0.1 0.08' }));
}

function eraseShape(kind, i) {
  if (R.mode !== 'draw' || R.tool !== 'erase') return;
  const list = room()[kind].filter((_, j) => j !== i);
  saveRoom({ [kind]: list });
}

function areaDialog(rect) {
  const kind = h('select', {}, Object.entries(AREA_STYLE).map(([k, v]) => h('option', { value: k }, v.name)));
  const label = h('input', { type: 'text', placeholder: 'Valgfrit navn' });
  openDialog('Nyt område', [h('div', { class: 'grid-form' }, h('label', { class: 'field' }, 'Type', kind), h('label', { class: 'field' }, 'Navn', label)),
    h('p', { class: 'hint' }, `${rect.w.toFixed(2)} × ${rect.h.toFixed(2)} m`)],
  [h('button', { class: 'btn', onclick: closeDialog }, 'Annuller'), h('button', { class: 'btn primary', onclick: () => {
    saveRoom({ areas: [...room().areas, { ...rect, kind: kind.value, label: label.value.trim() }] }); closeDialog();
  } }, 'Tilføj')]);
}

function rotateFixture(f, delta) {
  const pos = { ...fixturePos(f) }; delete pos.temp;
  pos.rot = (((pos.rot || 0) + delta) % 360 + 360) % 360;
  f.pos = pos; // lokalt med det samme
  updateRoom();
  clearTimeout(R.rotTimer);
  R.rotTimer = setTimeout(() => api('PUT', `fixtures/${f.id}`, { pos }).catch((e) => toast(e.message, true)), 300);
}
function rotateSel(delta) {
  if (!S.sel.size) return toast('Vælg først en eller flere lamper');
  for (const id of S.sel) { const f = fx(id); if (f) rotateFixture(f, delta); }
}
async function autoPlace() {
  const r = room();
  const stage = r.areas.find((a) => a.kind === 'stage');
  const y = stage ? Math.min(r.depth - 0.5, stage.y + stage.h + 1) : r.depth / 2;
  const n = S.show.fixtures.length;
  for (const [i, f] of S.show.fixtures.entries()) {
    await api('PUT', `fixtures/${f.id}`, { pos: { x: Math.round((((i + 1) * r.width) / (n + 1)) * 10) / 10, y, rot: 0 } }).catch(() => {});
  }
}

// ---------- Billede → rum ----------
function loadImageScaled(file, max = 1600) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const url = c.toDataURL('image/jpeg', 0.85);
      resolve({ url, data: url.split(',')[1], mediaType: 'image/jpeg', w: c.width, h: c.height });
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => reject(new Error('Kunne ikke læse billedet'));
    img.src = URL.createObjectURL(file);
  });
}

async function imageDialog(file) {
  let img;
  try { img = await loadImageScaled(file); } catch (e) { return toast(e.message, true); }
  const ai = await api('GET', 'ai').catch(() => ({ hasKey: false }));
  const hint = h('input', { type: 'text', placeholder: 'Fx "Kirkesalen er ca. 14 × 9 m, scenen er i den ene ende"', style: { width: '100%' } });
  const status = h('div');
  const useBg = h('button', { class: 'btn', onclick: async () => {
    try {
      await api('POST', 'room/background', { data: img.data, mediaType: img.mediaType });
      // Tilpas billedets højde til rummet, så proportionerne holder
      const r = room(); const bgH = (r.width * img.h) / img.w;
      await saveRoom({ background: { ...room().background, h: bgH } });
      closeDialog(); R.mode = 'draw'; R.tool = 'wall'; renderRoom();
      toast('Billedet er lagt ind som baggrund. Tegn væggene ovenpå.');
    } catch (e) { toast(e.message, true); }
  } }, 'Brug som baggrund og tegn selv');
  const aiBtn = h('button', { class: 'btn primary', onclick: async () => {
    if (!(await api('GET', 'ai')).hasKey) return aiKeyDialog(() => imageDialog(file));
    aiBtn.disabled = true; useBg.disabled = true;
    status.innerHTML = '<p class="hint">⏳ Claude analyserer billedet. Det kan tage op til et minut…</p>';
    try {
      const plan = await api('POST', 'room/ai', { data: img.data, mediaType: img.mediaType, hint: hint.value.trim() });
      planPreview(plan, img);
    } catch (e) { status.innerHTML = ''; status.append(h('p', { class: 'hint', style: { color: '#fca5a5' } }, e.message)); aiBtn.disabled = false; useBg.disabled = false; }
  } }, '✨ Omdan til rum med AI');
  openDialog('Billede → rum', [
    h('img', { src: img.url, style: { maxWidth: '100%', maxHeight: '300px', borderRadius: '8px', display: 'block', margin: '0 auto 12px' } }),
    h('p', { class: 'hint' }, 'Det kan være en håndtegning, en plantegning eller et foto af rummet. Står der mål på tegningen, bliver de brugt.'),
    h('label', { class: 'field' }, 'Oplysninger om rummet (valgfrit)', hint),
    !ai.hasKey ? h('p', { class: 'hint' }, 'AI-omdannelsen kræver en Claude API-nøgle. Du bliver bedt om den første gang.') : null,
    status,
  ], [h('button', { class: 'btn small', onclick: () => aiKeyDialog() }, 'AI-indstillinger'), h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: closeDialog }, 'Annuller'), useBg, aiBtn]);
}

function planPreview(plan, img) {
  const pad = 0.4;
  const svg = s('svg', { class: 'roomsvg', viewBox: `${-pad} ${-pad} ${plan.width + pad * 2} ${plan.depth + pad * 2}`, style: 'max-height:340px' });
  plan.areas.forEach((a) => { const st = AREA_STYLE[a.kind] || AREA_STYLE.other; svg.append(s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: st.fill, stroke: st.stroke }), s('text', { class: 'alabel', x: a.x + a.w / 2, y: a.y + a.h / 2 }, a.label || st.name)); });
  plan.walls.forEach((w) => svg.append(s('line', { class: 'wall', x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2 })));
  const keepBg = h('input', { type: 'checkbox' });
  openDialog('Forslag til rum', [
    h('div', { class: 'card', style: { padding: '8px' } }, svg),
    h('p', {}, `${plan.width} × ${plan.depth} m · ${plan.walls.length} vægge · ${plan.areas.length} områder`),
    plan.notes ? h('p', { class: 'hint' }, plan.notes) : null,
    h('label', { class: 'row', style: { gap: '8px' } }, keepBg, 'Behold billedet som baggrund'),
    h('p', { class: 'hint' }, 'Du kan rette alt bagefter under "Tegn rum". Lampernes placering bevares.'),
  ], [h('button', { class: 'btn', onclick: closeDialog }, 'Kassér'), h('button', { class: 'btn primary', onclick: async () => {
    try {
      let background = null;
      if (keepBg.checked) {
        await api('POST', 'room/background', { data: img.data, mediaType: img.mediaType });
        background = { ...room().background, w: plan.width, h: plan.depth, opacity: 0.35 };
      }
      await api('PUT', 'room', { room: { width: plan.width, depth: plan.depth, walls: plan.walls, areas: plan.areas, background } });
      closeDialog(); R.mode = 'move'; renderRoom(); toast('Rummet er oprettet. Træk nu lamperne på plads.');
    } catch (e) { toast(e.message, true); }
  } }, 'Brug dette rum')]);
}

function aiKeyDialog(then) {
  const key = h('input', { type: 'password', placeholder: 'sk-ant-…', style: { width: '100%' }, autocomplete: 'off' });
  openDialog('AI-indstillinger', [
    h('p', {}, 'Billede → rum bruger Claude fra Anthropic. Det kræver en API-nøgle.'),
    h('ol', { class: 'hint', style: { lineHeight: 1.7 } },
      h('li', {}, 'Gå til ', h('a', { href: 'https://console.anthropic.com/settings/keys', target: '_blank', rel: 'noopener', style: { color: 'var(--accent)' } }, 'console.anthropic.com'), ' og opret en nøgle.'),
      h('li', {}, 'Indsæt den herunder. Den gemmes kun på denne PC (data/secrets.json) og kommer ikke med i backup-filen.'),
      h('li', {}, 'Hver omdannelse koster typisk få kroner.')),
    h('label', { class: 'field' }, 'API-nøgle', key),
  ], [
    h('button', { class: 'btn danger', onclick: async () => { await api('PUT', 'ai', { apiKey: '' }); toast('Nøglen er fjernet'); closeDialog(); } }, 'Fjern nøgle'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: closeDialog }, 'Annuller'),
    h('button', { class: 'btn primary', onclick: async () => {
      if (!key.value.trim()) return toast('Indsæt en nøgle', true);
      await api('PUT', 'ai', { apiKey: key.value.trim() }); toast('Nøglen er gemt'); closeDialog(); then?.();
    } }, 'Gem')]);
  setTimeout(() => key.focus(), 50);
}

document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && R.draft) { R.draft = null; drawDraft(); } });
