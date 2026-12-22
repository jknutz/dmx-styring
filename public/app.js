'use strict';
// ================= Hjælpere =================
const $ = (s, el = document) => el.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(t._t); t._t = setTimeout(() => (t.className = 'toast'), 2600);
}
async function api(method, url, body) {
  const res = await fetch('/api/' + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Ukendt fejl');
  return data;
}
const pct = (v) => Math.round((v / 255) * 100);
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Kopieret: ' + text); } catch { toast(text); }
}

// ================= Tilstand =================
const S = { show: null, live: {}, global: {}, outputs: [], conflicts: [], sel: new Set(), tab: 'live', info: null };
const COLOR_TYPES = ['red', 'green', 'blue', 'white', 'amber', 'uv', 'cyan', 'magenta', 'yellow', 'lime', 'color'];
const TYPE_LABEL = { intensity: 'Dimmer', red: 'Rød', green: 'Grøn', blue: 'Blå', white: 'Hvid', amber: 'Amber', uv: 'UV', pan: 'Pan', tilt: 'Tilt', strobe: 'Strobe', colormacro: 'Farvemakro', wheel: 'Hjul', zoom: 'Zoom', focus: 'Fokus', effect: 'Effekt' };
const SWATCHES = [
  ['Rød', '#ff0000'], ['Orange', '#ff6a00'], ['Gul', '#ffd000'], ['Grøn', '#00ff00'], ['Cyan', '#00ffff'], ['Blå', '#0000ff'],
  ['Lilla', '#7a00ff'], ['Magenta', '#ff00ff'], ['Pink', '#ff5fa0'], ['Varm hvid', '#ffc58a'], ['Hvid', '#ffffff'], ['Kold hvid', '#cfe3ff'],
];
const fx = (id) => S.show.fixtures.find((f) => f.id === Number(id));

// ================= WebSocket =================
let ws;
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  ws.onopen = () => { $('#conn').classList.add('ok'); if (S.tab === 'outputs') ws.send(JSON.stringify({ t: 'monitor', on: true })); };
  ws.onclose = () => { $('#conn').classList.remove('ok'); setTimeout(connect, 1500); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'init' || m.t === 'show') {
      S.show = m.show; S.live = { ...S.live, ...m.live }; S.global = m.global; S.outputs = m.outputs; S.conflicts = m.conflicts;
      for (const id of [...S.sel]) if (!fx(id)) S.sel.delete(id);
      renderAll();
    } else if (m.t === 'live') {
      Object.assign(S.live, m.live); updateLive();
    } else if (m.t === 'global') {
      S.global = m.global; updateGlobal();
    } else if (m.t === 'status') {
      S.outputs = m.outputs; updateOutStat(); if (S.tab === 'outputs') updateOutputStatusTags();
    } else if (m.t === 'dmx') {
      updateMonitor(m.data);
    } else if (m.t === 'error') toast(m.error, true);
  };
}
const throttles = {};
function wsSend(msg, key) {
  const go = () => ws?.readyState === 1 && ws.send(JSON.stringify(msg));
  if (!key) return go();
  const t = throttles[key] || (throttles[key] = { last: 0, timer: null });
  const now = performance.now();
  clearTimeout(t.timer);
  if (now - t.last > 30) { t.last = now; go(); } else t.timer = setTimeout(() => { t.last = performance.now(); go(); }, 30);
}

// ================= Globalt =================
$('#master').addEventListener('input', (e) => { $('#masterOut').textContent = pct(e.target.value) + '%'; wsSend({ t: 'master', v: Number(e.target.value) }, 'master'); });
$('#blackout').addEventListener('click', () => wsSend({ t: 'blackout', v: 'toggle' }));
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) setTab(b.dataset.tab); });
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea') || $('#dialog').open) return;
  if (e.key === 'b' || e.key === 'B') wsSend({ t: 'blackout', v: 'toggle' });
  if (e.key === 'Escape' && !(S.tab === 'room' && R.draft)) { S.sel.clear(); renderAll(); }
  if (/^[1-9]$/.test(e.key)) { const s = S.show?.scenes.find((x) => x.number === Number(e.key)); if (s) goScene(s); }
});

function setTab(tab) {
  S.tab = tab;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + tab));
  wsSend({ t: 'monitor', on: tab === 'outputs' });
  renderAll();
}

function updateGlobal() {
  const m = $('#master');
  if (document.activeElement !== m) m.value = S.global.master;
  $('#masterOut').textContent = pct(S.global.master) + '%';
  $('#blackout').classList.toggle('on', !!S.global.blackout);
  document.querySelectorAll('[data-scene]').forEach((el) => el.classList.toggle('active', Number(el.dataset.scene) === S.global.activeScene));
  const runningFx = new Set(S.global.effects || []);
  document.querySelectorAll('[data-effect]').forEach((el) => {
    const on = runningFx.has(Number(el.dataset.effect));
    el.classList.toggle('active', on);
    const st = el.querySelector('.fxstate');
    if (st) st.textContent = on ? '■ Kører – tryk for at stoppe' : '▶ Tryk for at starte';
  });
  updateLive();
}

function updateOutStat() {
  const el = $('#outstat'); el.innerHTML = '';
  for (const o of S.outputs) {
    const color = o.status === 'aktiv' ? 'var(--ok)' : o.status === 'fejl' ? 'var(--danger)' : o.status === 'simulering' ? 'var(--muted)' : 'var(--warn)';
    el.append(h('span', { title: `Univers ${o.number}: ${o.status === 'søger' ? (o.info || 'søger efter donglen') : o.status}${o.error ? ' – ' + o.error : ''}`, style: { marginLeft: '8px', cursor: 'pointer' }, onclick: () => setTab('outputs') },
      h('span', { class: 'dot', style: { background: color } }), `U${o.number}`));
  }
}

function renderAll() {
  if (!S.show) return;
  updateOutStat();
  updateGlobal();
  document.querySelectorAll('.view:not(.active)').forEach((v) => (v.innerHTML = ''));
  ({ live: renderLive, room: renderRoom, scenes: renderScenes, effects: renderEffects, patch: renderPatch, outputs: renderOutputs, companion: renderCompanion })[S.tab]();
}

// ================= Farve-forhåndsvisning =================
function previewColor(f, l) {
  if (!l) return { css: '#000', level: 0 };
  const m = S.global.blackout ? 0 : (S.global.master ?? 255) / 255;
  let r = 0, g = 0, b = 0, hasColor = false, intensity = 1, hasInt = false;
  f.channels.forEach((c, i) => {
    const v = l.ch[i] || 0;
    switch (c.type) {
      case 'intensity': intensity = v / 255; hasInt = true; break;
      case 'red': r += v; hasColor = true; break;
      case 'green': g += v; hasColor = true; break;
      case 'blue': b += v; hasColor = true; break;
      case 'white': r += v; g += v; b += v; hasColor = true; break;
      case 'amber': r += v; g += v * 0.6; hasColor = true; break;
      case 'uv': r += v * 0.3; b += v * 0.6; hasColor = true; break;
      case 'lime': r += v * 0.5; g += v; hasColor = true; break;
      case 'cyan': hasColor = true; r -= v; break;
      case 'magenta': hasColor = true; g -= v; break;
      case 'yellow': hasColor = true; b -= v; break;
      case 'colormacro': case 'wheel': {
        const cap = c.capabilities?.find((k) => v >= k.from && v <= k.to && k.color);
        if (cap) { r += parseInt(cap.color.slice(1, 3), 16); g += parseInt(cap.color.slice(3, 5), 16); b += parseInt(cap.color.slice(5, 7), 16); hasColor = true; }
      }
    }
  });
  if (f.channels.some((c) => ['cyan', 'magenta', 'yellow'].includes(c.type))) { r += 255; g += 255; b += 255; }
  if (!hasColor) { r = g = b = 255; }
  if (!hasInt) intensity = (l.dim ?? 0) / 255;
  intensity *= m;
  const k = (x) => Math.max(0, Math.min(255, Math.round(x * intensity)));
  const level = hasInt ? (l.ch[f.channels.findIndex((c) => c.type === 'intensity')] || 0) : (l.dim || 0);
  return { css: `rgb(${k(r)},${k(g)},${k(b)})`, glow: intensity > 0.05 ? `0 0 ${Math.round(18 * intensity)}px rgb(${k(r)},${k(g)},${k(b)})` : 'none', level };
}

// ================= LIVE =================
function renderLive() {
  const v = $('#view-live'); v.innerHTML = '';
  if (!S.show.fixtures.length) {
    v.append(h('div', { class: 'empty' },
      h('h2', {}, 'Ingen lamper endnu'),
      h('p', { class: 'hint' }, 'Start med at tilføje dine lamper. Du kan hente næsten alle modeller fra Open Fixture Library.'),
      h('button', { class: 'btn primary', onclick: () => { setTab('patch'); openAddDialog(); } }, '+ Tilføj lampe')));
    return;
  }
  // Scener og effekter
  if (S.show.scenes.length || S.show.effects?.length) {
    v.append(h('div', { class: 'scene-strip' },
      S.show.scenes.map((s) => h('button', { class: 'chip', 'data-scene': s.id, style: { '--c': s.color }, onclick: () => goScene(s) }, s.name)),
      (S.show.effects || []).map((e) => h('button', { class: 'chip fxchip', 'data-effect': e.id, style: { '--c': e.color }, onclick: () => toggleEffect(e) }, '✦ ' + e.name)),
      h('button', { class: 'chip', onclick: () => api('POST', 'off', {}).catch((e) => toast(e.message, true)) }, 'Sluk alt')));
  }
  const left = h('div', {},
    h('div', { class: 'row sel-actions' },
      h('button', { class: 'btn small', onclick: () => { S.show.fixtures.forEach((f) => S.sel.add(f.id)); renderLive(); } }, 'Vælg alle'),
      h('button', { class: 'btn small', onclick: () => { S.sel.clear(); renderLive(); } }, 'Ryd valg'),
      sameTypeGroups().map((g) => h('button', { class: 'btn small', onclick: () => { S.sel = new Set(g.ids); renderLive(); } }, `Alle ${g.label}`)),
      h('span', { class: 'hint', style: { margin: 0 } }, 'Tryk på lamper for at vælge dem.')),
    h('div', { class: 'fixture-grid' }, S.show.fixtures.map((f) =>
      h('button', { class: 'fx' + (S.sel.has(f.id) ? ' sel' : ''), 'data-fx': f.id, onclick: (e) => toggleSel(f.id, e) },
        h('span', { class: 'pct' }, '0%'),
        h('div', { class: 'top' }, h('span', { class: 'lamp' }), h('div', {}, h('div', { class: 'name' }, f.name), h('div', { class: 'sub' }, `U${f.universe} · ${f.address}`))),
        h('div', { class: 'bar' }, h('i'))))));
  v.append(h('div', { class: 'live-layout' }, left, h('div', { class: 'card panel-ctrl', id: 'ctrl' })));
  renderControl();
}

function sameTypeGroups() {
  const groups = {};
  for (const f of S.show.fixtures) {
    const k = `${f.model}|${f.mode}`;
    (groups[k] ||= { label: f.model, ids: [] }).ids.push(f.id);
  }
  return Object.values(groups).filter((g) => g.ids.length > 1);
}

function toggleSel(id, e) {
  if (e.shiftKey && S.lastSel) {
    const ids = S.show.fixtures.map((f) => f.id);
    const [a, b] = [ids.indexOf(S.lastSel), ids.indexOf(id)].sort((x, y) => x - y);
    ids.slice(a, b + 1).forEach((i) => S.sel.add(i));
  } else if (S.sel.has(id)) S.sel.delete(id);
  else S.sel.add(id);
  S.lastSel = id;
  document.querySelectorAll('[data-fx]').forEach((el) => el.classList.toggle('sel', S.sel.has(Number(el.dataset.fx))));
  renderControl();
}

function renderControl() {
  const c = $('#ctrl'); if (!c) return;
  c.innerHTML = '';
  const ids = [...S.sel];
  if (!ids.length) {
    c.append(h('h2', {}, 'Styring'), h('p', { class: 'hint' }, 'Vælg en eller flere lamper til venstre. Derefter kan du styre lysstyrke, farve og alle andre kanaler her.'),
      h('p', { class: 'hint' }, 'Genveje: B = blackout · 1–9 = scene · Esc = ryd valg · Shift+klik = vælg række'));
    updateLive();
    return;
  }
  const fixtures = ids.map(fx).filter(Boolean);
  const first = fixtures[0];
  c.append(h('h2', {}, fixtures.length === 1 ? first.name : `${fixtures.length} lamper valgt`));

  // Lysstyrke
  const dimIn = h('input', { type: 'range', min: 0, max: 255, id: 'ctrl-dim', oninput: (e) => { $('#ctrl-dimout').textContent = pct(e.target.value) + '%'; wsSend({ t: 'dim', id: ids, v: Number(e.target.value) }, 'dim'); } });
  c.append(h('h3', {}, 'Lysstyrke'), h('div', { class: 'big-fader' }, dimIn, h('output', { id: 'ctrl-dimout' }, '0%')),
    h('div', { class: 'quick' }, [0, 25, 50, 75, 100].map((p) => h('button', { class: 'btn small', onclick: () => wsSend({ t: 'dim', id: ids, v: Math.round((p / 100) * 255) }) }, p === 0 ? 'Sluk' : p + '%'))));

  // Farve
  const colorable = fixtures.some((f) => f.channels.some((ch) => COLOR_TYPES.includes(ch.type) || ch.type === 'colormacro' || (ch.type === 'wheel' && ch.capabilities?.some((k) => k.color))));
  if (colorable) {
    c.append(h('h3', {}, 'Farve'),
      h('div', { class: 'swatches' }, SWATCHES.map(([n, col]) => h('button', { class: 'swatch', title: n, style: { background: col }, onclick: () => wsSend({ t: 'color', id: ids, v: col }) }))),
      h('div', { class: 'colorpick' }, h('input', { type: 'color', value: '#ff8800', oninput: (e) => wsSend({ t: 'color', id: ids, v: e.target.value }, 'color') }), h('span', { class: 'hint', style: { margin: 0 } }, 'Vælg en præcis farve')));
  }

  // Kanaler
  const sameType = fixtures.every((f) => f.model === first.model && f.mode === first.mode);
  c.append(h('h3', {}, 'Kanaler'));
  if (!sameType) {
    c.append(h('p', { class: 'hint' }, 'Vælg lamper af samme type for at se alle kanaler.'));
    updateLive();
    return;
  }
  first.channels.forEach((ch, i) => {
    if (ch.type === 'fine' || ch.type === 'unused') return;
    const inp = h('input', { type: 'range', min: 0, max: 255, 'data-ch': i, oninput: (e) => { e.target.nextSibling.textContent = e.target.value; wsSend({ t: 'ch', id: ids, i, v: Number(e.target.value) }, 'ch' + i); } });
    c.append(h('div', { class: 'chan' }, h('span', { class: 'cn', title: ch.name }, ch.name), inp, h('output', {}, '0')));
    if (ch.capabilities && ch.capabilities.length <= 40) {
      c.append(h('div', { class: 'caps' }, ch.capabilities.map((k) =>
        h('button', { 'data-cap': `${i}:${k.from}:${k.to}`, title: `${k.from}–${k.to}`, onclick: () => wsSend({ t: 'ch', id: ids, i, v: k.from === k.to ? k.from : Math.round((k.from + k.to) / 2) }) },
          k.color ? h('i', { style: { background: k.color } }) : null, k.label))));
    }
  });
  updateLive();
}

function updateLive() {
  if ((S.tab !== 'live' && S.tab !== 'room') || !S.show) return;
  if (S.tab === 'room') updateRoom();
  document.querySelectorAll('[data-fx]').forEach((el) => {
    const f = fx(el.dataset.fx); if (!f) return;
    const p = previewColor(f, S.live[f.id]);
    const lamp = el.querySelector('.lamp');
    lamp.style.background = p.css; lamp.style.boxShadow = p.glow;
    el.querySelector('.bar i').style.width = pct(p.level) + '%';
    el.querySelector('.pct').textContent = pct(p.level) + '%';
  });
  const first = fx([...S.sel][0]);
  if (!first) return;
  const l = S.live[first.id]; if (!l) return;
  const dim = $('#ctrl-dim');
  const ii = first.channels.findIndex((c) => c.type === 'intensity');
  const level = ii >= 0 ? l.ch[ii] : l.dim;
  if (dim && document.activeElement !== dim) { dim.value = level; $('#ctrl-dimout').textContent = pct(level) + '%'; }
  document.querySelectorAll('#ctrl [data-ch]').forEach((inp) => {
    if (document.activeElement === inp) return;
    const v = l.ch[Number(inp.dataset.ch)] ?? 0;
    inp.value = v; inp.nextSibling.textContent = v;
  });
  document.querySelectorAll('#ctrl [data-cap]').forEach((b) => {
    const [i, from, to] = b.dataset.cap.split(':').map(Number);
    const v = l.ch[i]; b.classList.toggle('on', v >= from && v <= to);
  });
}

// ================= SCENER =================
function goScene(s) { api('POST', `scenes/${s.id}/go`, {}).catch((e) => toast(e.message, true)); }

function renderScenes() {
  const v = $('#view-scenes'); v.innerHTML = '';
  v.append(h('div', { class: 'row', style: { marginBottom: '14px' } },
    h('h2', { style: { margin: 0 } }, 'Scener'), h('span', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: () => api('POST', 'off', {}).catch((e) => toast(e.message, true)) }, 'Sluk alt (med fade)'),
    h('button', { class: 'btn primary', onclick: () => sceneDialog() }, '+ Gem nuværende lys som scene')));
  if (!S.show.scenes.length) {
    v.append(h('div', { class: 'empty' }, h('h2', {}, 'Ingen scener endnu'),
      h('p', { class: 'hint' }, 'Indstil lyset på fanen Live, og kom tilbage hertil og tryk "Gem nuværende lys som scene". Scener kan startes herfra, med tasterne 1–9 eller fra Companion.')));
    return;
  }
  v.append(h('div', { class: 'scene-grid' }, S.show.scenes.map((s) =>
    h('div', { class: 'scene' + (s.id === S.global.activeScene ? ' active' : ''), 'data-scene': s.id, style: { '--c': s.color, cursor: 'pointer' }, onclick: () => goScene(s) },
      h('button', { class: 'edit', onclick: (e) => { e.stopPropagation(); sceneDialog(s); } }, 'Rediger'),
      h('div', { class: 'num' }, `Scene ${s.number}`),
      h('div', { class: 'nm' }, s.name),
      h('div', { class: 'meta' }, `Fade ${s.fade} s · ${Object.keys(s.values).length} lamper`)))));
}

function sceneDialog(scene) {
  const isNew = !scene;
  const name = h('input', { type: 'text', value: scene?.name || '', placeholder: 'Fx "Gudstjeneste", "Lovsang", "Prædiken"' });
  const fade = h('input', { type: 'number', min: 0, step: 0.5, value: scene?.fade ?? S.show.settings.defaultFade });
  const color = h('input', { type: 'color', value: scene?.color || '#3b82f6', style: { width: '60px', height: '38px' } });
  const number = h('input', { type: 'number', min: 1, value: scene?.number || '' });
  const which = h('select', {}, h('option', { value: 'all' }, 'Alle lamper'), S.sel.size ? h('option', { value: 'sel' }, `Kun valgte lamper (${S.sel.size})`) : null);
  const body = [
    h('div', { class: 'grid-form' },
      h('label', { class: 'field', style: { gridColumn: '1 / -1' } }, 'Navn', name),
      h('label', { class: 'field' }, 'Fade-tid (sekunder)', fade),
      h('label', { class: 'field' }, 'Farve på knap', color),
      !isNew ? h('label', { class: 'field' }, 'Nummer (bruges af Companion)', number) : null,
      isNew ? h('label', { class: 'field' }, 'Gem', which) : null),
    isNew ? h('p', { class: 'hint' }, 'Scenen gemmer lyset, som det ser ud lige nu. Lamper, der ikke er med i scenen, bliver ikke ændret, når scenen startes.') : null,
  ];
  if (!isNew) {
    const count = S.show.fixtures.filter((f) => scene.values[f.id]).length;
    const total = S.show.fixtures.length, sel = [...S.sel];
    const lamps = (n) => `${n} ${n === 1 ? 'lampe' : 'lamper'}`;
    const scope = h('select', {},
      count ? h('option', { value: 'scene' }, `Scenens egne lamper (${count} af ${total})`) : null,
      h('option', { value: 'all' }, `Alle lamper (${total}) – tager også nye lamper med`),
      sel.length ? h('option', { value: 'selected' }, `Kun de valgte på Live (${sel.length}) – tilføjer eller opdaterer dem`) : null);
    body.push(h('label', { class: 'field', style: { marginTop: '16px' } }, 'Gem det nuværende lys for', scope),
      h('p', { class: 'hint' }, 'Vil du kun ændre eller tilføje enkelte lamper, så vælg dem på Live først. Så bliver resten af scenen ikke rørt.'),
      h('button', { class: 'btn', onclick: async () => {
        const what = { scene: `scenens ${lamps(count)}`, all: `alle ${lamps(total)}`, selected: `de valgte ${lamps(sel.length)}` }[scope.value];
        if (!confirm(`Gem det nuværende lys i "${scene.name}" for ${what}?`)) return;
        try {
          await api('PUT', `scenes/${scene.id}`, { recapture: scope.value, fixtureIds: sel });
          toast('Scenen er opdateret'); closeDialog();
        } catch (e) { toast(e.message, true); }
      } }, 'Overskriv med nuværende lys'));
  }
  const footer = [];
  if (!isNew) {
    footer.push(h('button', { class: 'btn danger', onclick: async () => { if (confirm(`Slet scenen "${scene.name}"?`)) { await api('DELETE', `scenes/${scene.id}`); closeDialog(); } } }, 'Slet'));
    footer.push(h('span', { class: 'spacer' }));
  }
  footer.push(h('button', { class: 'btn', onclick: closeDialog }, 'Annuller'));
  footer.push(h('button', { class: 'btn primary', onclick: async () => {
    try {
      if (isNew) await api('POST', 'scenes', { name: name.value.trim(), fade: Number(fade.value), color: color.value, fixtureIds: which.value === 'sel' ? [...S.sel] : null });
      else await api('PUT', `scenes/${scene.id}`, { name: name.value.trim() || scene.name, fade: Number(fade.value), color: color.value, number: Number(number.value) || scene.number });
      closeDialog(); toast(isNew ? 'Scenen er gemt' : 'Gemt');
    } catch (e) { toast(e.message, true); }
  } }, isNew ? 'Gem scene' : 'Gem'));
  openDialog(isNew ? 'Ny scene' : 'Rediger scene', body, footer);
  setTimeout(() => name.focus(), 50);
}

// ================= LAMPER (patch) =================
function renderPatch() {
  const v = $('#view-patch'); v.innerHTML = '';
  const importInput = h('input', { type: 'file', accept: '.json', style: { display: 'none' }, onchange: async (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (!confirm('Erstat hele det nuværende show med filen?')) return;
    try { await api('POST', 'show', JSON.parse(await file.text())); toast('Show indlæst'); } catch (err) { toast(err.message, true); }
  } });
  v.append(h('div', { class: 'row', style: { marginBottom: '14px' } },
    h('h2', { style: { margin: 0 } }, 'Lamper'), h('span', { class: 'spacer' }),
    h('a', { class: 'btn', href: '/api/show', download: 'show.json' }, 'Gem backup'),
    h('button', { class: 'btn', onclick: () => importInput.click() }, 'Indlæs backup'), importInput,
    h('button', { class: 'btn primary', onclick: () => openAddDialog() }, '+ Tilføj lampe')));
  if (!S.show.fixtures.length) {
    v.append(h('div', { class: 'empty' }, h('p', { class: 'hint' }, 'Ingen lamper. Tryk "+ Tilføj lampe" for at søge i Open Fixture Library.')));
    return;
  }
  if (S.conflicts.length) v.append(h('div', { class: 'card', style: { borderColor: 'var(--danger)', marginBottom: '14px' } }, '⚠ Nogle lamper bruger de samme DMX-kanaler. De er markeret med rødt nedenfor.'));
  const conflicts = new Set(S.conflicts);
  const save = (id, patch) => api('PUT', `fixtures/${id}`, patch).catch((e) => { toast(e.message, true); renderPatch(); });
  v.append(h('div', { class: 'card', style: { padding: 0, overflow: 'auto' } }, h('table', {},
    h('thead', {}, h('tr', {}, ['ID', 'Navn', 'Type', 'Univers', 'Adresse', 'Kanaler', ''].map((t) => h('th', {}, t)))),
    h('tbody', {}, S.show.fixtures.map((f) => h('tr', { class: conflicts.has(f.id) ? 'conflict' : '' },
      h('td', {}, h('span', { class: 'tag' }, f.id)),
      h('td', {}, h('input', { type: 'text', value: f.name, onchange: (e) => save(f.id, { name: e.target.value }) })),
      h('td', {}, h('div', {}, `${f.manufacturer} ${f.model}`),
        h('div', { class: 'row', style: { gap: '6px', marginTop: '2px' } }, h('small', { class: 'hint', style: { margin: 0 } }, `Mode: ${f.mode}`),
          f.oflKey ? h('button', { class: 'btn small', onclick: () => changeModeDialog(f) }, 'Skift mode') : null)),
      h('td', {}, h('input', { type: 'number', min: 1, max: 32, value: f.universe, style: { width: '70px' }, onchange: (e) => save(f.id, { universe: Number(e.target.value) }) })),
      h('td', {}, h('input', { type: 'number', min: 1, max: 512, value: f.address, onchange: (e) => save(f.id, { address: Number(e.target.value) }) })),
      h('td', {}, h('button', { class: 'btn small', title: 'Vis kanaler', onclick: () => showChannels(f) }, `${f.address}–${f.address + f.channels.length - 1}`)),
      h('td', { style: { textAlign: 'right' } }, h('button', { class: 'btn small danger', onclick: async () => { if (confirm(`Fjern "${f.name}"?`)) await api('DELETE', `fixtures/${f.id}`); } }, 'Fjern'))))))));
}

function showChannels(f) {
  openDialog(f.name, [h('p', { class: 'hint' }, `${f.manufacturer} ${f.model} · ${f.mode} · Univers ${f.universe}`),
    h('table', {}, h('tbody', {}, f.channels.map((c, i) => h('tr', {}, h('td', {}, f.address + i), h('td', {}, c.name), h('td', {}, h('span', { class: 'tag' }, TYPE_LABEL[c.type] || c.type))))))],
  [h('button', { class: 'btn primary', onclick: closeDialog }, 'Luk')]);
}

// Kort med alle kanal-modes. Returnerer { el, value } hvor value er det valgte mode-indeks.
function modePicker(modes, initial = 0, current = null) {
  const picker = { value: initial };
  const cards = h('div', { class: 'modes' });
  const detail = h('ol', { class: 'chanlist' });
  const render = () => {
    cards.innerHTML = '';
    modes.forEach((m, i) => cards.append(h('button', {
      type: 'button', class: 'modecard' + (i === picker.value ? ' on' : ''),
      onclick: () => { picker.value = i; render(); },
    },
    h('b', {}, m.name),
    h('span', { class: 'tag' + (m.name === current ? ' ok' : '') }, `${m.channels.length} ${m.channels.length === 1 ? 'kanal' : 'kanaler'}${m.name === current ? ' · nuværende' : ''}`),
    h('small', {}, m.channels.filter((c) => c.type !== 'fine' && c.type !== 'unused').slice(0, 6).map((c) => c.name).join(', ') + (m.channels.length > 6 ? ' …' : '')))));
    detail.innerHTML = '';
    modes[picker.value].channels.forEach((c) => detail.append(h('li', {}, c.name)));
  };
  render();
  picker.el = h('div', {}, cards, h('div', { class: 'hint', style: { margin: '10px 0 0' } }, 'Kanaler i den valgte mode:'), detail);
  return picker;
}

// Skift kanal-mode på en lampe, der allerede er tilføjet
async function changeModeDialog(f) {
  if (!f.oflKey) return toast('Generiske lamper har kun én mode', true);
  let profile;
  try { profile = await api('GET', 'ofl/fixture?key=' + encodeURIComponent(f.oflKey)); } catch (e) { return toast(e.message, true); }
  const start = Math.max(0, profile.modes.findIndex((m) => m.name === f.mode));
  const picker = modePicker(profile.modes, start, f.mode);
  openDialog(`Skift mode – ${f.name}`, [
    h('p', { class: 'hint' }, `${f.manufacturer} ${f.model} · adresse ${f.address} i univers ${f.universe}. Husk også at indstille selve lampen til samme mode.`),
    picker.el,
    S.show.scenes.some((s) => s.values[f.id]) ? h('p', { class: 'hint', style: { color: 'var(--warn)' } }, 'Bemærk: lampen fjernes fra de scener, den er med i, fordi kanalerne ændrer sig. Gem scenerne igen bagefter.') : null,
  ], [h('button', { class: 'btn', onclick: closeDialog }, 'Annuller'), h('button', { class: 'btn primary', onclick: async () => {
    try { await api('PUT', `fixtures/${f.id}`, { mode: profile.modes[picker.value].name }); toast('Mode skiftet'); closeDialog(); }
    catch (e) { toast(e.message, true); }
  } }, 'Skift mode')]);
}

function openAddDialog() {
  let source = 'ofl', profile = null, searchTimer;
  const search = h('input', { type: 'text', placeholder: 'Søg efter producent eller model, fx "cameo flat" eller "eurolite par"', style: { width: '100%' } });
  const results = h('div', { class: 'results' });
  const config = h('div');
  const seg = h('div', { class: 'seg' },
    h('button', { class: 'on', onclick: (e) => switchSrc('ofl', e) }, 'Open Fixture Library'),
    h('button', { onclick: (e) => switchSrc('generic', e) }, 'Generisk lampe'));
  const searchBox = h('div', {}, search, results, h('p', { class: 'hint' }, 'Data hentes fra open-fixture-library.org og gemmes lokalt, så de også virker uden internet bagefter.'));
  const addBtn = h('button', { class: 'btn primary', disabled: true }, 'Tilføj');

  function switchSrc(s, e) {
    source = s;
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.target));
    profile = null; config.innerHTML = ''; addBtn.disabled = true;
    if (s === 'ofl') { searchBox.style.display = ''; doSearch(); }
    else {
      searchBox.style.display = 'none';
      api('GET', 'generic').then((g) => {
        results.innerHTML = '';
        config.append(h('div', { class: 'results', style: { marginTop: 0 } }, Object.values(g).map((p) => h('button', { onclick: (ev) => {
          ev.currentTarget.parentNode.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
          ev.currentTarget.classList.add('on'); pick(p, true);
        } }, p.model))));
      });
    }
  }
  async function doSearch() {
    results.innerHTML = '<div class="hint" style="padding:10px">Søger…</div>';
    try {
      const list = await api('GET', 'ofl/search?q=' + encodeURIComponent(search.value));
      results.innerHTML = '';
      if (!list.length) results.append(h('div', { class: 'hint', style: { padding: '10px' } }, 'Ingen fundet. Prøv et kortere søgeord.'));
      for (const item of list) results.append(h('button', { onclick: async (ev) => {
        results.querySelectorAll('button').forEach((b) => b.classList.remove('on')); ev.currentTarget.classList.add('on');
        config.innerHTML = '<p class="hint">Henter lampe…</p>';
        try { pick(await api('GET', 'ofl/fixture?key=' + encodeURIComponent(item.key))); } catch (e) { config.innerHTML = ''; toast(e.message, true); }
      } }, item.name, h('small', {}, item.manufacturer)));
    } catch (e) { results.innerHTML = ''; results.append(h('div', { class: 'hint', style: { padding: '10px' } }, 'Kunne ikke hente listen: ' + e.message)); }
  }
  search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(doSearch, 250); });

  function pick(p, keepList) {
    profile = p;
    const old = keepList ? config.firstChild : null;
    config.innerHTML = ''; if (old) config.append(old);
    const mode = modePicker(p.modes, 0);
    const name = h('input', { type: 'text', value: p.model });
    const count = h('input', { type: 'number', min: 1, max: 64, value: 1 });
    const uni = h('input', { type: 'number', min: 1, max: 32, value: 1 });
    const addr = h('input', { type: 'number', min: 1, max: 512, placeholder: 'Automatisk' });
    config.append(h('h3', {}, `${p.manufacturer} – ${p.model}`),
      h('div', { class: 'field', style: { marginBottom: '12px' } },
        h('span', {}, `Kanal-mode – vælg den, lampen er indstillet til (${p.modes.length} ${p.modes.length === 1 ? 'mulighed' : 'muligheder'})`), mode.el),
      h('div', { class: 'grid-form' },
        h('label', { class: 'field' }, 'Navn', name),
        h('label', { class: 'field' }, 'Antal', count),
        h('label', { class: 'field' }, 'Univers', uni),
        h('label', { class: 'field' }, 'Startadresse', addr)),
      h('p', { class: 'hint' }, 'Tilføjer du flere, får de adresser i forlængelse af hinanden. Lad startadressen være tom for at bruge første ledige.'));
    addBtn.disabled = false;
    addBtn.onclick = async () => {
      try {
        const added = await api('POST', 'fixtures', { profile, modeIndex: Number(mode.value), name: name.value.trim(), count: Number(count.value), universe: Number(uni.value), address: addr.value ? Number(addr.value) : null });
        toast(added.length === 1 ? `${added[0].name} tilføjet på adresse ${added[0].address}` : `${added.length} lamper tilføjet (${added[0].address}–${added.at(-1).address + added.at(-1).channels.length - 1})`);
        closeDialog();
      } catch (e) { toast(e.message, true); }
    };
  }

  openDialog('Tilføj lampe', [seg, searchBox, config], [h('button', { class: 'btn', onclick: closeDialog }, 'Annuller'), addBtn]);
  doSearch();
  setTimeout(() => search.focus(), 50);
}

// ================= UDGANGE =================
let portInfo = null;
async function renderOutputs() {
  const v = $('#view-outputs'); v.innerHTML = '';
  if (!portInfo) { v.append(h('p', { class: 'hint' }, 'Indlæser…')); portInfo = await api('GET', 'ports').catch(() => ({ ports: [], drivers: {} })); return renderOutputs(); }
  const draft = JSON.parse(JSON.stringify(S.show.universes));
  const cards = h('div');
  const renderCards = () => {
    cards.innerHTML = '';
    draft.forEach((u, idx) => {
      const o = u.output;
      const fields = h('div', { class: 'grid-form' });
      const field = (label, el) => fields.append(h('label', { class: 'field' }, label, el));
      const drv = h('select', { onchange: (e) => { o.driver = e.target.value; renderCards(); } },
        Object.entries(portInfo.drivers).map(([k, d]) => h('option', { value: k, selected: o.driver === k }, d.name)));
      field('Udgang', drv);
      if (portInfo.drivers[o.driver]?.needsPort) {
        const sel = h('select', { onchange: (e) => { o.port = e.target.value; delete o.usb; } }, h('option', { value: '' }, '– vælg port –'),
          portInfo.ports.map((p) => h('option', { value: p.path, selected: o.port === p.path }, p.label)));
        if (o.port && !portInfo.ports.some((p) => p.path === o.port)) sel.append(h('option', { value: o.port, selected: true }, `${o.port} (ikke fundet)`));
        field('USB-port', sel);
      }
      if (o.driver === 'artnet') {
        field('IP-adresse (tom = broadcast)', h('input', { type: 'text', value: o.host || '', placeholder: '255.255.255.255', onchange: (e) => (o.host = e.target.value.trim()) }));
        field('Art-Net univers (0-baseret)', h('input', { type: 'number', min: 0, value: o.artnetUniverse ?? idx, onchange: (e) => (o.artnetUniverse = Number(e.target.value)) }));
      }
      if (o.driver === 'sacn') {
        field('sACN univers', h('input', { type: 'number', min: 1, value: o.sacnUniverse ?? u.number, onchange: (e) => (o.sacnUniverse = Number(e.target.value)) }));
        field('IP (tom = multicast)', h('input', { type: 'text', value: o.host || '', onchange: (e) => (o.host = e.target.value.trim()) }));
      }
      if (o.driver === 'mydmx') {
        field('Sti til DasHard2006.dll', h('input', { type: 'text', value: o.dllPath || '', placeholder: portInfo.mydmxDll || 'Findes automatisk', onchange: (e) => (o.dllPath = e.target.value.trim()) }));
        field('DLL-type', h('select', { onchange: (e) => (o.dllBits = e.target.value) }, h('option', { value: '32', selected: o.dllBits !== '64' }, '32-bit (standard)'), h('option', { value: '64', selected: o.dllBits === '64' }, '64-bit')));
      }
      const st = S.outputs.find((x) => x.number === u.number);
      cards.append(h('div', { class: 'card' },
        h('div', { class: 'row', style: { marginBottom: '12px' } },
          h('h2', { style: { margin: 0 } }, 'Univers ', h('input', { type: 'number', min: 1, max: 32, value: u.number, style: { width: '64px' }, onchange: (e) => (u.number = Number(e.target.value)) })),
          h('span', { class: 'outtag', 'data-u': u.number }, statusTag(st)),
          h('span', { class: 'spacer' }),
          draft.length > 1 ? h('button', { class: 'btn small danger', onclick: () => { draft.splice(idx, 1); renderCards(); } }, 'Fjern') : null),
        fields,
        o.driver === 'mydmx' ? h('p', { class: 'hint' }, 'Eksperimentel: Bruger ADJ/Nicolaudies egen driver (DasHard2006.dll), som installeres sammen med MyDMX 2.0-softwaren. Luk MyDMX-programmet, før du forbinder. Virker det ikke, så prøv at skifte DLL-type.') : null,
        o.driver === 'opendmx' ? h('p', { class: 'hint' }, 'Open DMX-dongles har ingen egen processor, så timingen afhænger af PC\'en. Har du valget, er en "Pro"-dongle mere stabil.') : null));
    });
  };
  renderCards();
  v.append(h('div', { class: 'row', style: { marginBottom: '14px' } },
    h('h2', { style: { margin: 0 } }, 'Udgange'), h('span', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: async () => { portInfo = null; renderOutputs(); } }, 'Søg efter dongles igen'),
    h('button', { class: 'btn', onclick: () => { const n = Math.max(0, ...draft.map((u) => u.number)) + 1; draft.push({ number: n, output: { driver: 'none' } }); renderCards(); } }, '+ Univers'),
    h('button', { class: 'btn primary', onclick: async () => {
      try { await api('PUT', 'universes', { universes: draft }); toast('Gemt – forbinder…'); } catch (e) { toast(e.message, true); }
    } }, 'Gem og forbind')),
  h('p', { class: 'hint' }, 'Et univers er 512 DMX-kanaler. Hvert univers sendes ud gennem én udgang: en USB-dongle eller netværket (Art-Net/sACN). Programmet forbinder selv til donglen, når den sættes i, også i en anden USB-port.'),
  cards);

  // Monitor
  const uniSel = h('select', { id: 'mon-uni' }, S.show.universes.map((u) => h('option', { value: u.number }, `Univers ${u.number}`)));
  const grid = h('div', { class: 'monitor', id: 'monitor' });
  for (let i = 0; i < 512; i++) grid.append(h('div', {}, h('b', {}, i + 1), h('span', {}, '0'), h('i', { style: { height: '0%' } })));
  v.append(h('div', { class: 'card' }, h('div', { class: 'row', style: { marginBottom: '10px' } }, h('h2', { style: { margin: 0 } }, 'DMX-monitor'), uniSel,
    h('span', { class: 'hint', style: { margin: 0 } }, 'Viser præcis hvad der sendes ud – også uden dongle.')), grid));
}
function statusTag(st) {
  if (!st) return h('span', { class: 'tag' }, 'ikke gemt');
  const cls = st.status === 'aktiv' ? 'tag ok' : st.status === 'fejl' ? 'tag err' : 'tag';
  if (st.status === 'søger') return h('span', { class: 'tag', title: st.info || '' }, 'Søger efter donglen …');
  return h('span', { class: cls, title: st.error || st.info || '' }, st.status + (st.status === 'aktiv' && st.port ? ' (' + st.port + ')' : '') + (st.error ? ': ' + st.error : ''));
}
function updateOutputStatusTags() {
  document.querySelectorAll('.outtag').forEach((el) => { el.innerHTML = ''; el.append(statusTag(S.outputs.find((x) => x.number === Number(el.dataset.u)))); });
}
function updateMonitor(data) {
  const grid = $('#monitor'); if (!grid) return;
  const u = $('#mon-uni')?.value; const b64 = data[u]; if (!b64) return;
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const cells = grid.children;
  for (let i = 0; i < 512; i++) {
    const v = bytes[i];
    const cell = cells[i];
    if (cell._v === v) continue;
    cell._v = v;
    cell.children[1].textContent = v;
    cell.children[2].style.height = (v / 255) * 100 + '%';
  }
}

// ================= COMPANION =================
async function renderCompanion() {
  const v = $('#view-companion'); v.innerHTML = '';
  if (!S.info) S.info = await api('GET', 'info').catch(() => ({ ips: [], port: 8080 }));
  const st = S.show.settings;
  const ip = (location.hostname === 'localhost' || location.hostname === '127.0.0.1') ? (S.info.ips[0] || '127.0.0.1') : location.hostname;
  const base = `http://${ip}:${location.port || 80}`;
  const oscPort = h('input', { type: 'number', value: st.oscPort });
  const fbHost = h('input', { type: 'text', value: st.feedbackHost, placeholder: 'fx 127.0.0.1' });
  const fbPort = h('input', { type: 'number', value: st.feedbackPort });
  const defFade = h('input', { type: 'number', min: 0, step: 0.5, value: st.defaultFade });

  v.append(h('h2', {}, 'Bitfocus Companion'),
    h('div', { class: 'card' },
      h('h3', { style: { marginTop: 0 } }, 'Nemmest: brug DMX-styring-modulet'),
      h('p', { class: 'hint' }, 'I mappen companion-module ligger dmx-styring-0.1.0.tgz. Importér den i Companion under Modules → Import module package, og tilføj forbindelsen "DMX-styring" med IP og port 8080. Så får du færdige knapper til alle scener under Presets.'),
      h('h3', {}, 'Alternativ: Generic OSC eller HTTP'),
      h('ol', { class: 'hint', style: { lineHeight: 1.8 } },
        h('li', {}, 'I Companion: gå til ', h('b', {}, 'Connections'), ' og tilføj ', h('b', {}, 'Generic: OSC'), '.'),
        h('li', {}, 'Sæt ', h('b', {}, 'Target IP'), ' til ', h('code', { onclick: () => copy('127.0.0.1') }, '127.0.0.1'), ' hvis Companion kører på denne PC, ellers til PC\'ens adresse: ',
          (S.info.ips.length ? S.info.ips : [ip]).map((a, i) => [i ? ' / ' : '', h('code', { onclick: () => copy(a) }, a)]),
          '. Sæt ', h('b', {}, 'Target Port'), ' til ', h('code', { onclick: () => copy(String(st.oscPort)) }, st.oscPort), '.'),
        h('li', {}, 'Lav en knap, vælg handlingen ', h('b', {}, 'Send message without arguments'), ' (eller med et tal), og indsæt en sti fra listen nedenfor.'),
        h('li', {}, 'Vil du hellere bruge HTTP: tilføj ', h('b', {}, 'Generic: HTTP Requests'), ' og brug URL\'erne i højre kolonne (GET).'),
        h('li', {}, 'For at knapperne lyser, når en scene er aktiv: slå "Listen for feedback" til i OSC-forbindelsen og skriv Companions IP og port herunder.'))),
    h('div', { class: 'card' },
      h('h3', { style: { marginTop: 0 } }, 'Indstillinger'),
      h('div', { class: 'grid-form' },
        h('label', { class: 'field' }, 'OSC-port (modtager)', oscPort),
        h('label', { class: 'field' }, 'Feedback til IP (Companion)', fbHost),
        h('label', { class: 'field' }, 'Feedback-port', fbPort),
        h('label', { class: 'field' }, 'Standard fade-tid (s)', defFade)),
      h('div', { class: 'row end', style: { marginTop: '12px' } }, h('button', { class: 'btn primary', onclick: async () => {
        try { await api('PUT', 'settings', { oscPort: Number(oscPort.value), feedbackHost: fbHost.value.trim(), feedbackPort: Number(fbPort.value), defaultFade: Number(defFade.value) }); toast('Gemt'); }
        catch (e) { toast(e.message, true); }
      } }, 'Gem'))));

  v.append(await freeshowCard());

  const cmds = [
    ['Start scene (nummer)', '/dmx/scene/1/go', '', 'cmd/scene/1/go'],
    ['Start scene med egen fade (sek.)', '/dmx/scene/1/go', '3', 'cmd/scene/1/go?fade=3'],
    ['Tænd/sluk scene (toggle)', '/dmx/scene/1/toggle', '', 'cmd/scene/1/toggle'],
    ['Sluk alt (fade)', '/dmx/off', '', 'cmd/off'],
    ['Sæt master (0–100)', '/dmx/master', '80', 'cmd/master?value=80'],
    ['Master op / ned', '/dmx/master/up', '10', 'cmd/master/up?value=10'],
    ['Blackout til/fra', '/dmx/blackout', '', 'cmd/blackout'],
    ['Blackout til (1) / fra (0)', '/dmx/blackout', '1', 'cmd/blackout?value=1'],
    ['Lampe-lysstyrke (0–100)', '/dmx/fixture/<ID>/intensity', '100', 'cmd/fixture/<ID>/intensity?value=100'],
    ['Lampe-farve', '/dmx/fixture/<ID>/color', '#ff0000', 'cmd/fixture/<ID>/color?value=%23ff0000'],
    ['Lampe-kanal (1-baseret, 0–255)', '/dmx/fixture/<ID>/channel/<n>', '255', 'cmd/fixture/<ID>/channel/<n>?value=255'],
    ['Alle lamper: lysstyrke', '/dmx/all/intensity', '50', 'cmd/all/intensity?value=50'],
    ['Alle lamper: farve', '/dmx/all/color', '#0000ff', 'cmd/all/color?value=%230000ff'],
    ['Effekt til/fra (nummer)', '/dmx/effect/1/toggle', '', 'cmd/effect/1/toggle'],
    ['Start / stop effekt', '/dmx/effect/1/start', '', 'cmd/effect/1/stop'],
    ['Stop alle effekter', '/dmx/effect/stop', '', 'cmd/effect/stop'],
    ['Følg FreeShow til/fra', '/dmx/freeshow/toggle', '', 'cmd/freeshow/toggle'],
    ['Følg FreeShow til / fra', '/dmx/freeshow/on', '', 'cmd/freeshow/off'],
  ];
  v.append(h('div', { class: 'card', style: { overflow: 'auto' } },
    h('h3', { style: { marginTop: 0 } }, 'Kommandoer'),
    h('p', { class: 'hint' }, 'Tryk på en sti for at kopiere den. <ID> er lampens ID fra fanen Lamper. Tal sendes som OSC-argument (integer eller float).'),
    h('table', { class: 'cmd-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Funktion'), h('th', {}, 'OSC-sti'), h('th', {}, 'Argument'), h('th', {}, 'HTTP (GET)'))),
      h('tbody', {}, cmds.map(([d, p, a, u]) => h('tr', {}, h('td', {}, d), h('td', {}, h('code', { onclick: () => copy(p) }, p)), h('td', {}, a ? h('code', {}, a) : ''), h('td', {}, h('code', { onclick: () => copy(`${base}/api/${u}`) }, `/api/${u}`))))))));

  if (S.show.scenes.length) {
    v.append(h('div', { class: 'card', style: { overflow: 'auto' } }, h('h3', { style: { marginTop: 0 } }, 'Dine scener'),
      h('table', { class: 'cmd-table' }, h('tbody', {}, S.show.scenes.map((s) => h('tr', {},
        h('td', {}, `${s.number}. ${s.name}`),
        h('td', {}, h('code', { onclick: () => copy(`/dmx/scene/${s.number}/go`) }, `/dmx/scene/${s.number}/go`)),
        h('td', {}, h('code', { onclick: () => copy(`${base}/api/cmd/scene/${s.number}/go`) }, `${base}/api/cmd/scene/${s.number}/go`))))))));
  }
  v.append(h('div', { class: 'card' }, h('h3', { style: { marginTop: 0 } }, 'Feedback (sendes til Companion)'),
    h('table', { class: 'cmd-table' }, h('tbody', {},
      [['/dmx/scene/<n>/active', '1 når scenen er aktiv, ellers 0'], ['/dmx/scene/<n>/name', 'Scenens navn (tekst)'], ['/dmx/scene/active', 'Nummer på aktiv scene (0 = ingen)'],
        ['/dmx/master', 'Master i procent'], ['/dmx/blackout', '1 når blackout er slået til'], ['/dmx/freeshow/active', '1 når Følg FreeShow er slået til']].map(([p, d]) => h('tr', {}, h('td', {}, h('code', {}, p)), h('td', {}, d))))),
    h('p', { class: 'hint' }, `Status kan også hentes som JSON: ${base}/api/state`)));
}

// ================= Følg FreeShow =================
async function freeshowCard() {
  const { config: c, status } = await api('GET', 'freeshow').catch(() => ({ config: {}, status: {} }));
  const scenes = S.show.scenes.map((s) => s.name);
  const pick = (val) => h('select', {}, scenes.map((n) => h('option', { value: n, selected: n === val }, n)));
  const enabled = h('input', { type: 'checkbox', checked: !!c.enabled });
  const url = h('input', { type: 'text', value: c.freeshowUrl || 'http://127.0.0.1:5506' });
  const song = pick(c.songScene), talk = pick(c.talkScene), video = pick(c.videoScene);
  const grace = h('input', { type: 'number', min: 0, step: 1, value: c.graceSeconds ?? 4 });
  const bgs = h('textarea', { rows: 5, style: { width: '100%', fontFamily: 'monospace' } },
    (c.backgrounds || []).map((b) => `${b.match} = ${b.scene}`).join('\n'));
  const stat = h('p', { class: 'hint' });
  const showStatus = (st) => {
    stat.textContent = !st.running ? 'Slået fra.' : st.lastError ? `Fejl: ${st.lastError}` : `Følger FreeShow. ${st.detail || 'Venter på FreeShow …'}${st.scene ? ` → ${st.scene}` : ''}`;
  };
  showStatus(status);
  const iv = setInterval(async () => {
    if (!stat.isConnected) return clearInterval(iv);
    try { showStatus((await api('GET', 'freeshow')).status); } catch { /* */ }
  }, 2000);
  return h('div', { class: 'card' },
    h('h3', { style: { marginTop: 0 } }, 'Følg FreeShow'),
    h('p', { class: 'hint' }, 'Lyset skifter selv efter FreeShow: sange får scenen der passer til baggrundsvideoen, tekst og sektioner (Velkomst, Prædiken, Juleevangeliet …) får tale-scenen, og film får film-scenen. Ryd sangteksten i FreeShow, når der skal tales, så skifter lyset. Lyset ændres kun, når FreeShow skifter, så du kan stadig styre manuelt imellem.'),
    h('label', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, enabled, h('b', {}, 'Følg FreeShow')),
    h('div', { class: 'grid-form' },
      h('label', { class: 'field' }, 'FreeShow-adresse', url),
      h('label', { class: 'field' }, 'Sang (ukendt baggrund)', song),
      h('label', { class: 'field' }, 'Tale / prædiken', talk),
      h('label', { class: 'field' }, 'Film', video),
      h('label', { class: 'field' }, 'Vent før tale-lys (s)', grace)),
    h('label', { class: 'field' }, 'Baggrunde: "del af filnavn = scene", én pr. linje', bgs),
    stat,
    h('div', { class: 'row end', style: { marginTop: '12px' } }, h('button', { class: 'btn primary', onclick: async () => {
      const backgrounds = bgs.value.split('\n').map((l) => l.split('=')).filter((x) => x.length >= 2 && x[0].trim())
        .map(([m, ...r]) => ({ match: m.trim(), scene: r.join('=').trim() }));
      try {
        const r = await api('PUT', 'freeshow', { enabled: enabled.checked, freeshowUrl: url.value.trim(), songScene: song.value, talkScene: talk.value, videoScene: video.value, graceSeconds: Number(grace.value), backgrounds });
        showStatus(r.status); toast('Gemt');
      } catch (e) { toast(e.message, true); }
    } }, 'Gem')));
}

// ================= Dialog =================
function openDialog(title, body, footer) {
  const d = $('#dialog'); d.innerHTML = '';
  d.append(h('div', { class: 'dh' }, h('h2', {}, title), h('span', { class: 'spacer' }), h('button', { class: 'btn small', onclick: closeDialog }, '✕')),
    h('div', { class: 'db' }, body), h('div', { class: 'df' }, footer));
  d.showModal();
}
function closeDialog() { $('#dialog').close(); }

connect();
