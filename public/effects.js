'use strict';
// ================= EFFEKTER =================
let FX = null;  // typer, retninger og standardværdier fra serveren
async function fxMeta() { return FX || (FX = await api('GET', 'effecttypes')); }

const FX_ICON = { chase: '➜', wave: '〰', pulse: '◉', blink: '◐', sparkle: '✦', rainbow: '🌈', colors: '🎨', circle: '◯', eight: '∞' };

// Hastighed: skyder 0–100 ↔ 0,2–20 sekunder pr. runde (logaritmisk, så langsomme og hurtige er lige nemme at ramme)
const speedToSlider = (s) => Math.round((Math.log(s / 0.2) / Math.log(100)) * 100);
const sliderToSpeed = (v) => Math.round(0.2 * 100 ** (v / 100) * 100) / 100;
const fmtSpeed = (s) => `${String(s).replace('.', ',')} s pr. runde · ${Math.round(60 / s)} BPM`;

function toggleEffect(e) { api('POST', `effects/${e.id}/toggle`, {}).catch((err) => toast(err.message, true)); }

async function renderEffects() {
  const v = $('#view-effects'); v.innerHTML = '';
  const meta = await fxMeta().catch(() => null);
  if (!meta) { v.append(h('p', { class: 'hint' }, 'Kunne ikke hente effekttyper.')); return; }
  const running = new Set(S.global.effects || []);
  v.append(h('div', { class: 'row', style: { marginBottom: '14px' } },
    h('h2', { style: { margin: 0 } }, 'Effekter'), h('span', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: () => api('GET', 'cmd/effect/stop').catch((e) => toast(e.message, true)) }, '■ Stop alle'),
    h('button', { class: 'btn primary', onclick: newEffect }, '+ Ny effekt')));

  if (!S.show.fixtures.length) {
    v.append(h('div', { class: 'empty' }, h('p', { class: 'hint' }, 'Tilføj først nogle lamper under Lamper.')));
    return;
  }
  if (!(S.show.effects || []).length) {
    v.append(h('div', { class: 'empty' }, h('h2', {}, 'Ingen effekter endnu'),
      h('p', { class: 'hint' }, 'En effekt får lyset til at bevæge sig i et mønster henover de lamper, du vælger, fx et løbelys, en bølge eller en regnbue. Vælg gerne lamperne på Live først, så kommer de med automatisk.'),
      h('button', { class: 'btn primary', onclick: newEffect }, '+ Ny effekt')));
    return;
  }
  v.append(h('div', { class: 'scene-grid' }, S.show.effects.map((e) => {
    const t = meta.types[e.type] || { label: e.type };
    return h('div', { class: 'scene fxcard' + (running.has(e.id) ? ' active' : ''), 'data-effect': e.id, style: { '--c': e.color, cursor: 'pointer' }, onclick: () => toggleEffect(e) },
      h('button', { class: 'edit', onclick: (ev) => { ev.stopPropagation(); effectEditor(e); } }, 'Rediger'),
      h('div', { class: 'num' }, `Effekt ${e.number} · ${FX_ICON[e.type] || ''} ${t.label}`),
      h('div', { class: 'nm' }, e.name),
      h('div', { class: 'meta' }, `${e.fixtureIds.length} lamper · ${String(e.speed).replace('.', ',')} s`),
      h('div', { class: 'fxstate' }, running.has(e.id) ? '■ Kører – tryk for at stoppe' : '▶ Tryk for at starte'));
  })));
  v.append(h('p', { class: 'hint', style: { marginTop: '14px' } }, 'Når du starter en scene eller en ny effekt, overtager den automatisk fra den effekt, der kørte før. "Sluk alt" stopper også effekterne. Effekter kan startes fra Companion med /dmx/effect/<nr>/toggle.'));
}

async function newEffect() {
  const meta = await fxMeta();
  const ids = S.sel.size ? [...S.sel] : S.show.fixtures.map((f) => f.id);
  try {
    const e = await api('POST', 'effects', { type: 'chase', fixtureIds: ids });
    effectEditor(e, true);
  } catch (err) { toast(err.message, true); }
  return meta;
}

async function effectEditor(effect, isNew = false) {
  const meta = await fxMeta();
  let e = JSON.parse(JSON.stringify(effect));
  let saveTimer;
  const save = (patch, now = false) => {
    Object.assign(e, patch);
    clearTimeout(saveTimer);
    const go = () => api('PUT', `effects/${e.id}`, patch).catch((err) => toast(err.message, true));
    if (now) go(); else { pending = { ...pending, ...patch }; saveTimer = setTimeout(() => { const p = pending; pending = {}; api('PUT', `effects/${e.id}`, p).catch((err) => toast(err.message, true)); }, 120); }
  };
  let pending = {};
  const body = h('div');

  function build() {
    body.innerHTML = '';
    const t = meta.types[e.type];
    const running = (S.global.effects || []).includes(e.id);

    // Navn og knapfarve
    body.append(h('div', { class: 'grid-form' },
      h('label', { class: 'field', style: { gridColumn: 'span 2' } }, 'Navn', h('input', { type: 'text', value: e.name, oninput: (ev) => save({ name: ev.target.value }) })),
      h('label', { class: 'field' }, 'Farve på knap', h('input', { type: 'color', value: e.color || '#a855f7', style: { width: '60px', height: '38px' }, onchange: (ev) => save({ color: ev.target.value }) }))));

    // Type
    body.append(h('h3', {}, 'Mønster'), h('div', { class: 'modes fxtypes' }, Object.entries(meta.types).map(([k, tt]) =>
      h('button', { type: 'button', class: 'modecard' + (k === e.type ? ' on' : ''), onclick: () => {
        // Skift type: brug typens standardværdier, men behold lamper, navn og farver
        const d = meta.defaults[k];
        const patch = { type: k, speed: d.speed, spread: d.spread, size: d.size, direction: d.direction, soft: d.soft };
        if (/^(Løbelys|Bølge|Puls|Blink|Glimt|Regnbue|Farveskift|Cirkel|8-tal) \d+$/.test(e.name)) patch.name = `${tt.label} ${e.number}`;
        save(patch, true); build();
      } }, h('b', {}, `${FX_ICON[k] || ''} ${tt.label}`), h('small', {}, tt.desc)))));

    // Lamper
    const chosen = new Set(e.fixtureIds);
    const fxList = h('div', { class: 'fxlist' }, S.show.fixtures.map((f) => h('label', { class: 'fxpick' + (chosen.has(f.id) ? ' on' : '') },
      h('input', { type: 'checkbox', checked: chosen.has(f.id), onchange: (ev) => {
        if (ev.target.checked) chosen.add(f.id); else chosen.delete(f.id);
        const ordered = S.show.fixtures.map((x) => x.id).filter((id) => chosen.has(id));
        save({ fixtureIds: ordered }, true); build();
      } }), f.name)));
    body.append(h('h3', {}, `Lamper (${chosen.size}) – rækkefølgen følger listen under Lamper`),
      h('div', { class: 'row', style: { marginBottom: '8px' } },
        h('button', { class: 'btn small', onclick: () => { save({ fixtureIds: S.show.fixtures.map((f) => f.id) }, true); build(); } }, 'Alle'),
        h('button', { class: 'btn small', onclick: () => { save({ fixtureIds: [] }, true); build(); } }, 'Ingen'),
        S.sel.size ? h('button', { class: 'btn small', onclick: () => { save({ fixtureIds: S.show.fixtures.map((f) => f.id).filter((id) => S.sel.has(id)) }, true); build(); } }, `Valgte på Live (${S.sel.size})`) : null),
      fxList);
    if (t.kind === 'move' && !S.show.fixtures.some((f) => chosen.has(f.id) && f.channels.some((c) => c.type === 'pan' || c.type === 'tilt'))) {
      body.append(h('p', { class: 'hint', style: { color: 'var(--warn)' } }, 'Ingen af de valgte lamper har pan/tilt, så bevægelseseffekten gør ingenting. Vælg moving heads.'));
    }

    // Indstillinger
    const slider = (label, key, min, max, fmt, toVal = (x) => x, fromVal = (x) => x) => {
      const out = h('output', {}, fmt(e[key]));
      return h('label', { class: 'field fxslider' }, h('span', { class: 'row', style: { justifyContent: 'space-between' } }, label, out),
        h('input', { type: 'range', min, max, value: fromVal(e[key]), oninput: (ev) => { const val = toVal(Number(ev.target.value)); out.textContent = fmt(val); save({ [key]: val }); } }));
    };
    const settings = h('div', { class: 'grid-form fxsettings' });
    settings.append(slider('Hastighed', 'speed', 0, 100, fmtSpeed, sliderToSpeed, speedToSlider));
    if (e.type !== 'pulse') settings.append(slider(e.direction === 'alternate' ? 'Spredning (bruges ikke ved skiftevis)' : 'Spredning henover lamperne', 'spread', 0, 100, (x) => `${x} %`));
    if (e.type === 'chase') settings.append(slider('Bredde (hvor mange lyser ad gangen)', 'size', 1, 100, (x) => `${x} %`));
    if (e.type === 'sparkle') settings.append(slider('Tæthed', 'size', 1, 100, (x) => `${x} %`));
    if (t.kind === 'move') settings.append(slider('Udsving', 'size', 1, 100, (x) => `${x} %`));
    if (t.kind === 'intensity') {
      settings.append(slider('Lysstyrke, lav', 'min', 0, 100, (x) => `${x} %`));
      settings.append(slider('Lysstyrke, høj', 'max', 0, 100, (x) => `${x} %`));
    }
    if (t.kind === 'color') settings.append(slider('Lysstyrke', 'max', 0, 100, (x) => `${x} %`));
    if (e.type !== 'pulse' && e.type !== 'sparkle') {
      settings.append(h('label', { class: 'field' }, 'Retning', h('select', { onchange: (ev) => { save({ direction: ev.target.value }, true); build(); } },
        Object.entries(meta.directions).map(([k, lbl]) => h('option', { value: k, selected: k === e.direction }, lbl)))));
    }
    if (t.kind !== 'move') {
      settings.append(h('label', { class: 'field' }, 'Overgang', h('select', { onchange: (ev) => save({ soft: ev.target.value === '1' }, true) },
        h('option', { value: '1', selected: e.soft }, 'Blød'), h('option', { value: '0', selected: !e.soft }, 'Hård'))));
    }
    body.append(h('h3', {}, 'Indstillinger'), settings);

    // Farver
    if (e.type === 'colors') {
      const cols = [...(e.colors || [])];
      body.append(h('h3', {}, 'Farver'), h('div', { class: 'row' },
        cols.map((c, i) => h('span', { class: 'colchip', style: { background: c } },
          h('input', { type: 'color', value: c, title: 'Skift farve', onchange: (ev) => { cols[i] = ev.target.value; save({ colors: cols }, true); build(); } }),
          cols.length > 1 ? h('button', { title: 'Fjern', onclick: () => { cols.splice(i, 1); save({ colors: cols }, true); build(); } }, '×') : null)),
        cols.length < 12 ? h('button', { class: 'btn small', onclick: () => { cols.push(SWATCHES[cols.length % SWATCHES.length][1]); save({ colors: cols }, true); build(); } }, '+ Farve') : null));
    }

    // Start/stop
    body.append(h('div', { class: 'row', style: { marginTop: '16px' } },
      h('button', { class: 'btn ' + (running ? '' : 'primary'), onclick: async () => { await api('POST', `effects/${e.id}/${running ? 'stop' : 'start'}`, {}); setTimeout(build, 80); } }, running ? '■ Stop effekten' : '▶ Prøv effekten'),
      h('span', { class: 'hint', style: { margin: 0 } }, 'Ændringer slår igennem med det samme, mens effekten kører.')));
  }

  build();
  openDialog(isNew ? 'Ny effekt' : `Rediger effekt ${e.number}`, [body], [
    h('button', { class: 'btn danger', onclick: async () => { if (confirm(`Slet effekten "${e.name}"?`)) { await api('DELETE', `effects/${e.id}`); closeDialog(); } } }, 'Slet'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn primary', onclick: closeDialog }, 'Færdig'),
  ]);
}
