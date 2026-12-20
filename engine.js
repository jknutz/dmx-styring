// Kernen: show (patch, scener, udgange), live-værdier, fades og DMX-udsendelse.
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { createOutput, resolvePort, findEnttecPort, DRIVERS } = require('./outputs');
const effects = require('./effects');

const SHOW_FILE = path.join(require('./paths').DATA_DIR, 'show.json');
const FPS = 40;
const COLOR_TYPES = new Set(['red', 'green', 'blue', 'white', 'amber', 'uv', 'cyan', 'magenta', 'yellow', 'lime', 'color']);

function defaultRoom() {
  return {
    width: 12, depth: 8,
    walls: [{ x1: 0, y1: 0, x2: 12, y2: 0 }, { x1: 12, y1: 0, x2: 12, y2: 8 }, { x1: 12, y1: 8, x2: 0, y2: 8 }, { x1: 0, y1: 8, x2: 0, y2: 0 }],
    areas: [{ kind: 'stage', label: 'Scene', x: 3, y: 0.5, w: 6, h: 2.5 }],
    background: null,
  };
}

function defaultShow() {
  return {
    fixtures: [],
    scenes: [],
    effects: [],
    universes: [{ number: 1, output: { driver: 'none' } }],
    settings: { oscPort: 9000, feedbackHost: '', feedbackPort: 12321, defaultFade: 2 },
    room: defaultRoom(),
    nextId: 1,
  };
}

class Engine extends EventEmitter {
  constructor() {
    super();
    this.show = defaultShow();
    this.load();
    this.live = {};          // id -> {ch:[...], dim}
    this.master = 255;
    this.blackout = false;
    this.activeScene = null;
    this.fade = null;        // {start, dur, from:{}, to:{}}
    this.outputs = {};       // universe -> output
    this.dirty = new Set();
    this.buffers = {};
    this.running = new Map();  // effekt-id -> starttid (ms)
    this.effective = {};       // id -> {ch, dim}: lys inkl. effekter (kun for lamper med effekt)
    if (!Array.isArray(this.show.effects)) this.show.effects = [];
    for (const f of this.show.fixtures) this.ensureLive(f);
    this.openOutputs();
    this.timer = setInterval(() => this.tick(), 1000 / FPS);
    this.watchTimer = setInterval(() => this.watchOutputs(), 1000);
  }

  // ---------- Persistens ----------
  load() {
    try {
      if (fs.existsSync(SHOW_FILE)) this.show = { ...defaultShow(), ...JSON.parse(fs.readFileSync(SHOW_FILE, 'utf8')) };
    } catch (e) {
      console.error('Kunne ikke læse show.json – starter tomt.', e.message);
      try { fs.copyFileSync(SHOW_FILE, SHOW_FILE + '.defekt'); } catch { /* */ }
    }
    this.show.settings = { ...defaultShow().settings, ...this.show.settings };
    if (!this.show.room) this.show.room = defaultRoom();
  }
  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const tmp = SHOW_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.show, null, 2));
      fs.renameSync(tmp, SHOW_FILE);
    }, 300);
  }
  changed() { this.save(); this.emit('show'); }

  newId() { return this.show.nextId++; }

  // ---------- Fixtures ----------
  fixture(id) { return this.show.fixtures.find((f) => f.id === Number(id)); }

  ensureLive(f) {
    if (!this.live[f.id] || this.live[f.id].ch.length !== f.channels.length) {
      this.live[f.id] = { ch: f.channels.map((c) => c.default || 0), dim: 0 };
    }
    return this.live[f.id];
  }

  intensityIndex(f) { return f.channels.findIndex((c) => c.type === 'intensity'); }

  addFixtures({ profile, modeIndex = 0, name, universe = 1, address, count = 1 }) {
    const mode = profile.modes[modeIndex];
    if (!mode) throw new Error('Ukendt mode');
    const size = mode.channels.length;
    let addr = Number(address) || this.nextFreeAddress(Number(universe), size);
    const added = [];
    for (let i = 0; i < Math.max(1, Number(count)); i++) {
      if (addr + size - 1 > 512) throw new Error(`Der er ikke plads til fixture ${i + 1} i univers ${universe}`);
      const f = {
        id: this.newId(),
        name: count > 1 ? `${name || profile.model} ${i + 1}` : name || profile.model,
        manufacturer: profile.manufacturer,
        model: profile.model,
        oflKey: profile.key || null,
        mode: mode.name,
        universe: Number(universe),
        address: addr,
        channels: mode.channels,
      };
      this.show.fixtures.push(f);
      this.ensureLive(f);
      added.push(f);
      addr += size;
    }
    this.ensureUniverse(Number(universe));
    this.changed();
    return added;
  }

  updateFixture(id, patch) {
    const f = this.fixture(id);
    if (!f) throw new Error('Fixture findes ikke');
    if (patch.name !== undefined) f.name = String(patch.name);
    if (patch.pos !== undefined) f.pos = patch.pos ? { x: Number(patch.pos.x) || 0, y: Number(patch.pos.y) || 0, rot: Number(patch.pos.rot) || 0 } : null;
    if (patch.universe !== undefined) { f.universe = Number(patch.universe); this.ensureUniverse(f.universe); }
    if (patch.address !== undefined) {
      const a = Number(patch.address);
      if (a < 1 || a + f.channels.length - 1 > 512) throw new Error('Adressen ligger uden for 1–512');
      f.address = a;
    }
    this.changed();
    return f;
  }

  // Skift kanal-mode (mode = { name, channels } fra Open Fixture Library)
  changeMode(id, mode) {
    const f = this.fixture(id);
    if (!f) throw new Error('Fixture findes ikke');
    if (f.address + mode.channels.length - 1 > 512) {
      throw new Error(`Der er ikke plads: ${mode.channels.length} kanaler fra adresse ${f.address} går ud over 512. Flyt lampen først.`);
    }
    f.mode = mode.name;
    f.channels = mode.channels;
    delete this.live[f.id];
    this.ensureLive(f);
    this.cancelFadeFor(f.id);
    for (const s of this.show.scenes) delete s.values[f.id];  // kanalerne passer ikke længere
    this.touch(f.id);
    this.changed();
    return f;
  }

  removeFixture(id) {
    id = Number(id);
    this.show.fixtures = this.show.fixtures.filter((f) => f.id !== id);
    delete this.live[id];
    for (const s of this.show.scenes) delete s.values[id];
    for (const e of this.show.effects || []) e.fixtureIds = e.fixtureIds.filter((x) => x !== id);
    this.changed();
  }

  // ---------- Effekter ----------
  effect(idOrNumber, byNumber = false) {
    return this.show.effects.find((e) => (byNumber ? e.number === Number(idOrNumber) : e.id === Number(idOrNumber)));
  }

  cleanEffect(patch, base = {}) {
    const e = { ...base };
    if (patch.name !== undefined) e.name = String(patch.name).slice(0, 60);
    if (patch.type !== undefined && effects.TYPES[patch.type]) e.type = patch.type;
    if (patch.fixtureIds !== undefined) e.fixtureIds = patch.fixtureIds.map(Number).filter((id) => this.fixture(id));
    for (const k of ['speed', 'spread', 'size', 'min', 'max']) if (patch[k] !== undefined) e[k] = Number(patch[k]) || 0;
    if (patch.direction !== undefined && effects.DIRECTIONS[patch.direction]) e.direction = patch.direction;
    if (patch.soft !== undefined) e.soft = !!patch.soft;
    if (patch.colors !== undefined) e.colors = patch.colors.filter((c) => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 12);
    if (patch.color !== undefined) e.color = String(patch.color);
    return e;
  }

  createEffect(patch) {
    const used = new Set(this.show.effects.map((e) => e.number));
    let number = 1; while (used.has(number)) number++;
    const type = effects.TYPES[patch.type] ? patch.type : 'chase';
    const e = this.cleanEffect(patch, { id: this.newId(), number, name: `${effects.TYPES[type].label} ${number}`, color: '#a855f7', fixtureIds: [], ...effects.defaults(type) });
    this.show.effects.push(e);
    this.changed();
    return e;
  }

  updateEffect(id, patch) {
    const i = this.show.effects.findIndex((e) => e.id === Number(id));
    if (i < 0) throw new Error('Effekten findes ikke');
    this.show.effects[i] = this.cleanEffect(patch, this.show.effects[i]);
    this.changed();
    return this.show.effects[i];
  }

  removeEffect(id) {
    this.stopEffect(id);
    this.show.effects = this.show.effects.filter((e) => e.id !== Number(id));
    this.changed();
  }

  startEffect(id) {
    const e = this.effect(id); if (!e) throw new Error('Effekten findes ikke');
    // Den nye effekt overtager: andre effekter stopper, og scenen er ikke længere den aktive
    for (const other of [...this.running.keys()]) if (other !== e.id) this.running.delete(other);
    this.activeScene = null;
    if (!this.running.has(e.id)) this.running.set(e.id, Date.now());
    this.emit('live-global');
  }

  stopEffect(id) {
    if (this.running.delete(Number(id))) this.emit('live-global');
  }

  toggleEffect(id) {
    if (this.running.has(Number(id))) this.stopEffect(id); else this.startEffect(id);
  }

  stopAllEffects() {
    if (!this.running.size) return;
    this.running.clear();
    this.emit('live-global');
  }

  // Lys inkl. effekter for alle lamper, der er med i en kørende effekt
  computeEffects() {
    const layers = new Map();  // fixtureId -> samlet lag
    const now = Date.now();
    for (const e of this.show.effects) {
      const start = this.running.get(e.id);
      if (start === undefined) continue;
      const ids = e.fixtureIds.filter((id) => this.fixture(id));
      for (const [id, o] of effects.compute(e, ids, (now - start) / 1000)) layers.set(id, { ...(layers.get(id) || {}), ...o });
    }
    const prev = this.effective;
    this.effective = {};
    for (const [id, o] of layers) {
      const f = this.fixture(id);
      const l = this.ensureLive(f);
      const eff = { ch: [...l.ch], dim: l.dim };
      if (o.color) this.applyColor(f, eff, '#' + o.color.map((v) => v.toString(16).padStart(2, '0')).join(''));
      if (o.intensity !== undefined) {
        const v = Math.round(Math.max(0, Math.min(1, o.intensity)) * 255);
        // Lampe uden dimmer og uden farve: brug hvidt, ellers ses effekten ikke
        if (!o.color && this.intensityIndex(f) < 0 && !f.channels.some((c, i) => COLOR_TYPES.has(c.type) && eff.ch[i] > 0)) this.applyColor(f, eff, '#ffffff');
        eff.dim = v;
        f.channels.forEach((c, i) => { if (c.type === 'intensity') eff.ch[i] = v; });
      }
      if (o.pan !== undefined || o.tilt !== undefined) {
        f.channels.forEach((c, i) => {
          if (c.type === 'pan' && o.pan !== undefined) eff.ch[i] = clamp(l.ch[i] + o.pan);
          if (c.type === 'tilt' && o.tilt !== undefined) eff.ch[i] = clamp(l.ch[i] + o.tilt);
        });
      }
      this.effective[id] = eff;
      this.touch(id);
    }
    // Lamper, der lige er sluppet fri af en effekt, skal også opdateres i brugerfladen
    for (const id of Object.keys(prev)) if (!this.effective[id]) this.touch(id);
  }

  reorderFixtures(ids) {
    const map = new Map(this.show.fixtures.map((f) => [f.id, f]));
    const ordered = ids.map((id) => map.get(Number(id))).filter(Boolean);
    for (const f of this.show.fixtures) if (!ordered.includes(f)) ordered.push(f);
    this.show.fixtures = ordered;
    this.changed();
  }

  nextFreeAddress(universe, size) {
    const used = new Array(513).fill(false);
    for (const f of this.show.fixtures) if (f.universe === universe)
      for (let i = 0; i < f.channels.length; i++) used[f.address + i] = true;
    for (let a = 1; a + size - 1 <= 512; a++) {
      let ok = true;
      for (let i = 0; i < size; i++) if (used[a + i]) { ok = false; break; }
      if (ok) return a;
    }
    throw new Error(`Univers ${universe} er fuldt`);
  }

  conflicts() {
    const owners = {};
    const result = new Set();
    for (const f of this.show.fixtures) {
      for (let i = 0; i < f.channels.length; i++) {
        const k = `${f.universe}:${f.address + i}`;
        if (owners[k]) { result.add(f.id); result.add(owners[k]); } else owners[k] = f.id;
      }
    }
    return [...result];
  }

  // ---------- Live-kontrol ----------
  clearActive() {
    if (this.activeScene !== null) { this.activeScene = null; this.emit('live-global'); }
  }

  touch(id) { this.dirty.add(Number(id)); }

  setChannel(id, idx, value) {
    const f = this.fixture(id); if (!f) return;
    const l = this.ensureLive(f);
    l.ch[idx] = clamp(value);
    if (idx === this.intensityIndex(f)) l.dim = l.ch[idx];
    this.cancelFadeFor(f.id);
    this.clearActive();
    this.touch(id);
  }

  getIntensity(id) {
    const f = this.fixture(id); if (!f) return 0;
    const l = this.ensureLive(f);
    const ii = this.intensityIndex(f);
    return ii >= 0 ? l.ch[ii] : l.dim;
  }

  setIntensity(id, value) {
    const f = this.fixture(id); if (!f) return;
    const l = this.ensureLive(f);
    const v = clamp(value);
    l.dim = v;
    for (const [i, c] of f.channels.entries()) if (c.type === 'intensity') l.ch[i] = v;
    // Har lampen ingen farve sat og ingen dimmer, så tænd hvid så den faktisk lyser
    if (this.intensityIndex(f) < 0 && v > 0 && !f.channels.some((c, i) => COLOR_TYPES.has(c.type) && l.ch[i] > 0)) {
      this.applyColor(f, l, '#ffffff');
    }
    this.cancelFadeFor(f.id);
    this.clearActive();
    this.touch(id);
  }

  setColor(id, hex) {
    const f = this.fixture(id); if (!f) return;
    const l = this.ensureLive(f);
    this.applyColor(f, l, hex);
    // Tænd lampen, hvis den er slukket, så farven ses
    if (this.getIntensity(id) === 0) {
      l.dim = 255;
      for (const [i, c] of f.channels.entries()) if (c.type === 'intensity') l.ch[i] = 255;
    }
    this.cancelFadeFor(f.id);
    this.clearActive();
    this.touch(id);
  }

  applyColor(f, l, hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex));
    if (!m) return;
    let r = parseInt(m[1].slice(0, 2), 16), g = parseInt(m[1].slice(2, 4), 16), b = parseInt(m[1].slice(4, 6), 16);
    const types = f.channels.map((c) => c.type);
    const has = (t) => types.includes(t);
    let w = 0;
    if (has('white') && has('red')) { w = Math.min(r, g, b); r -= w; g -= w; b -= w; }
    const set = (t, v) => types.forEach((tt, i) => { if (tt === t) l.ch[i] = clamp(v); });
    if (has('red') || has('green') || has('blue')) {
      set('red', r); set('green', g); set('blue', b); set('white', w);
      set('amber', 0); set('uv', 0); set('lime', 0);
    } else if (has('cyan') || has('magenta') || has('yellow')) {
      set('cyan', 255 - r); set('magenta', 255 - g); set('yellow', 255 - b);
    } else {
      // Kun farvemakro/farvehjul: vælg nærmeste farve
      f.channels.forEach((c, i) => {
        if ((c.type === 'colormacro' || c.type === 'wheel') && c.capabilities) {
          let best = null, bestD = Infinity;
          for (const cap of c.capabilities) {
            if (!cap.color) continue;
            const cr = parseInt(cap.color.slice(1, 3), 16), cg = parseInt(cap.color.slice(3, 5), 16), cb = parseInt(cap.color.slice(5, 7), 16);
            const d = (cr - r) ** 2 + (cg - g) ** 2 + (cb - b) ** 2;
            if (d < bestD) { bestD = d; best = cap; }
          }
          if (best) l.ch[i] = Math.round((best.from + best.to) / 2);
        }
      });
    }
  }

  setMaster(v) { this.master = clamp(v); this.emit('live-global'); }
  setBlackout(v) { this.blackout = v === 'toggle' ? !this.blackout : !!v; this.emit('live-global'); }

  // ---------- Scener ----------
  scene(idOrNumber, byNumber = false) {
    return this.show.scenes.find((s) => (byNumber ? s.number === Number(idOrNumber) : s.id === Number(idOrNumber)));
  }

  snapshot(fixtureIds) {
    const values = {};
    const ids = fixtureIds?.length ? fixtureIds.map(Number) : this.show.fixtures.map((f) => f.id);
    for (const id of ids) {
      const f = this.fixture(id); if (!f) continue;
      const l = this.ensureLive(f);
      values[id] = { ch: [...l.ch], dim: l.dim };
    }
    return values;
  }

  createScene({ name, fade, color, fixtureIds }) {
    const used = new Set(this.show.scenes.map((s) => s.number));
    let number = 1; while (used.has(number)) number++;
    const s = {
      id: this.newId(), number,
      name: name || `Scene ${number}`,
      color: color || '#3b82f6',
      fade: fade ?? this.show.settings.defaultFade,
      values: this.snapshot(fixtureIds),
    };
    this.show.scenes.push(s);
    this.show.scenes.sort((a, b) => a.number - b.number);
    this.activeScene = s.id;
    this.changed();
    this.emit('live-global');
    return s;
  }

  updateScene(id, patch) {
    const s = this.scene(id); if (!s) throw new Error('Scenen findes ikke');
    if (patch.name !== undefined) s.name = String(patch.name);
    if (patch.color !== undefined) s.color = String(patch.color);
    if (patch.fade !== undefined) s.fade = Math.max(0, Number(patch.fade) || 0);
    if (patch.number !== undefined) {
      const n = Number(patch.number);
      if (this.show.scenes.some((o) => o !== s && o.number === n)) throw new Error(`Nummer ${n} er allerede brugt`);
      s.number = n;
      this.show.scenes.sort((a, b) => a.number - b.number);
    }
    // Gem det nuværende lys i scenen: 'all' = alle lamper, 'selected' = kun de valgte (resten af scenen røres ikke), ellers scenens egne lamper
    if (patch.recapture === 'all') s.values = this.snapshot(null);
    else if (patch.recapture === 'selected') {
      if (!patch.fixtureIds?.length) throw new Error('Ingen lamper valgt');
      s.values = { ...s.values, ...this.snapshot(patch.fixtureIds) };
    } else if (patch.recapture) s.values = this.snapshot(Object.keys(s.values).length ? Object.keys(s.values) : null);
    this.changed();
    return s;
  }

  removeScene(id) {
    this.show.scenes = this.show.scenes.filter((s) => s.id !== Number(id));
    if (this.activeScene === Number(id)) this.activeScene = null;
    this.changed();
  }

  goScene(id, fadeOverride) {
    const s = this.scene(id); if (!s) throw new Error('Scenen findes ikke');
    const fade = fadeOverride !== undefined && fadeOverride !== null && fadeOverride !== '' ? Number(fadeOverride) : s.fade;
    const target = {};
    for (const [fid, v] of Object.entries(s.values)) if (this.fixture(fid)) target[fid] = v;
    // Scenen overtager: stop effekter, og fade fra det lys, lamperne viser lige nu
    for (const fid of Object.keys(target)) {
      const eff = this.effective[fid];
      if (eff) this.live[fid] = { ch: [...eff.ch], dim: eff.dim };
    }
    this.stopAllEffects();
    this.startFade(target, fade);
    this.activeScene = s.id;
    this.emit('live-global');
  }

  toggleScene(id, fade) {
    if (this.activeScene === Number(id)) this.allOff(fade);
    else this.goScene(id, fade);
  }

  allOff(fade) {
    this.stopAllEffects();
    const target = {};
    for (const f of this.show.fixtures) {
      const l = this.ensureLive(f);
      const ch = [...l.ch];
      f.channels.forEach((c, i) => { if (c.type === 'intensity') ch[i] = 0; });
      target[f.id] = { ch, dim: 0 };
    }
    this.startFade(target, fade ?? this.show.settings.defaultFade);
    this.activeScene = null;
    this.emit('live-global');
  }

  startFade(target, seconds) {
    const from = {};
    for (const fid of Object.keys(target)) {
      const f = this.fixture(fid);
      const l = this.ensureLive(f);
      from[fid] = { ch: [...l.ch], dim: l.dim };
      // Kanaler med trin (farvemakro, gobo, strobe…) skifter med det samme
      f.channels.forEach((c, i) => {
        if (c.capabilities || c.type === 'unused') { l.ch[i] = target[fid].ch[i] ?? l.ch[i]; from[fid].ch[i] = l.ch[i]; }
      });
    }
    const dur = Math.max(0, Number(seconds) || 0) * 1000;
    if (dur === 0) {
      for (const [fid, v] of Object.entries(target)) { this.live[fid] = { ch: [...v.ch], dim: v.dim }; this.touch(fid); }
      this.fade = null;
      return;
    }
    this.fade = { start: Date.now(), dur, from, to: target };
  }

  cancelFadeFor(id) {
    if (!this.fade) return;
    delete this.fade.from[id]; delete this.fade.to[id];
  }

  // ---------- Udgange ----------
  ensureUniverse(n) {
    if (!this.show.universes.some((u) => u.number === n)) {
      this.show.universes.push({ number: n, output: { driver: 'none' } });
      this.show.universes.sort((a, b) => a.number - b.number);
      this.openOutputs();
    }
  }

  async setUniverses(list) {
    this.show.universes = list.map((u) => ({ number: Number(u.number), output: { ...u.output } }));
    this.changed();
    await this.openOutputs();
  }

  async openOutputs() {
    const old = this.outputs;
    this.outputs = {};
    await Promise.all(Object.values(old).map((o) => o.close().catch(() => {})));
    for (const u of this.show.universes) {
      if ((u.output?.driver || 'none') === 'none') {
        const out = createOutput({ driver: 'none' });
        out.status = 'simulering';
        this.outputs[u.number] = out;
      } else this.connectOutput(u.number, 0);
    }
    this.emit('status');
  }

  // Forbind (eller forbind igen) til et universets udgang. Mislykkes det, prøver watchOutputs igen senere.
  async connectOutput(n, tries) {
    const u = this.show.universes.find((x) => x.number === n);
    if (!u || this.stopped) return;
    const old = this.outputs[n];
    const out = createOutput(u.output);
    out.status = tries ? 'søger' : 'starter';
    out.info = old?.info;
    out.opening = true;
    this.outputs[n] = out;
    if (old) old.close().catch(() => {});
    this.emit('status');
    try {
      const cfg = u.output;
      if (DRIVERS[cfg.driver]?.needsPort) {
        if (!cfg.port && !cfg.usb) throw new Error('Ingen USB-port valgt');
        let found = await resolvePort(cfg);
        // ENTTEC: gemt port findes ikke, eller er ikke kendt som dongle (fx Bluetooth) → led selv på USB-portene
        if (!found && cfg.driver === 'enttecpro') {
          const busy = this.show.universes.filter((x) => x.number !== n).map((x) => x.output?.port).filter(Boolean);
          found = await findEnttecPort(busy);
          if (this.outputs[n] !== out || this.stopped) return;
        }
        if (!found) throw new Error(`Donglen${cfg.port ? ` (${cfg.port})` : ''} er ikke sat i`);
        if (found.path !== cfg.port || JSON.stringify(found.usb) !== JSON.stringify(cfg.usb || null)) {
          cfg.port = found.path; cfg.usb = found.usb;
          this.changed();
        }
      }
      await out.open();
      if (this.outputs[n] !== out || this.stopped) { out.close().catch(() => {}); return; }
      out.tries = 0; out.info = null;
    } catch (e) {
      if (this.outputs[n] !== out) return;
      out.close().catch(() => {});
      out.tries = tries + 1;
      out.status = 'søger';
      out.error = null;
      out.info = `Søger efter donglen … (${String(e?.message || e).trim()})`;
      out.nextTry = Date.now() + Math.min(10000, 2000 * out.tries);
    } finally {
      out.opening = false;
      this.emit('status');
    }
  }

  // Kører hvert sekund: genopret udgange, der er faldet ud (dongle taget ud, fejl osv.)
  watchOutputs() {
    if (this.stopped) return;
    for (const u of this.show.universes) {
      const o = this.outputs[u.number];
      if (!o || o.opening || (u.output?.driver || 'none') === 'none') continue;
      if (o.status === 'aktiv' || o.status === 'starter') continue;
      if (o.status !== 'søger') { o.tries = o.tries || 0; o.nextTry = 0; }  // lige faldet ud: prøv med det samme
      if (Date.now() >= (o.nextTry || 0)) this.connectOutput(u.number, o.tries || 0);
    }
  }

  async closeOutputs() {
    this.stopped = true;
    clearInterval(this.watchTimer);
    await Promise.all(Object.values(this.outputs).map((o) => o.close().catch(() => {})));
  }

  outputStatus() {
    return this.show.universes.map((u) => {
      const o = this.outputs[u.number];
      return { number: u.number, driver: u.output?.driver || 'none', status: o?.status || 'lukket', error: o?.error || null, info: o?.info || null, port: u.output?.port || null };
    });
  }

  // ---------- Løkken ----------
  tick() {
    // Fade
    if (this.fade) {
      const t = Math.min(1, (Date.now() - this.fade.start) / this.fade.dur);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      for (const [fid, to] of Object.entries(this.fade.to)) {
        const from = this.fade.from[fid]; const l = this.live[fid];
        if (!from || !l) continue;
        for (let i = 0; i < l.ch.length; i++) l.ch[i] = from.ch[i] + ((to.ch[i] ?? from.ch[i]) - from.ch[i]) * e;
        l.dim = from.dim + (to.dim - from.dim) * e;
        this.touch(fid);
      }
      if (t >= 1) {
        for (const [fid, to] of Object.entries(this.fade.to)) if (this.live[fid]) this.live[fid] = { ch: [...to.ch], dim: to.dim };
        this.fade = null;
      }
    }

    this.computeEffects();

    // Byg universer
    const m = this.blackout ? 0 : this.master / 255;
    const bufs = {};
    for (const u of this.show.universes) bufs[u.number] = Buffer.alloc(512);
    for (const f of this.show.fixtures) {
      const buf = bufs[f.universe]; if (!buf) continue;
      const l = this.effective[f.id] || this.ensureLive(f);
      const hasInt = this.intensityIndex(f) >= 0;
      const dimScale = hasInt ? 1 : l.dim / 255;
      f.channels.forEach((c, i) => {
        let v = l.ch[i];
        if (c.type === 'intensity') v *= m;
        else if (!hasInt && COLOR_TYPES.has(c.type)) v *= dimScale * m;
        const a = f.address - 1 + i;
        if (a >= 0 && a < 512) buf[a] = clamp(v);
      });
    }
    this.buffers = bufs;
    for (const [n, buf] of Object.entries(bufs)) {
      const o = this.outputs[n];
      if (o && o.status === 'aktiv') { try { o.send(buf); } catch (e) { o.setError(e); } }
    }
    if (this.dirty.size) { this.emit('live', [...this.dirty]); this.dirty.clear(); }
  }

  liveSnapshot(ids) {
    const out = {};
    for (const id of ids || Object.keys(this.live)) {
      const l = this.effective[id] || this.live[id]; if (!l) continue;
      out[id] = { ch: l.ch.map((v) => Math.round(v)), dim: Math.round(l.dim), fx: !!this.effective[id] };
    }
    return out;
  }

  globalState() {
    return { master: this.master, blackout: this.blackout, activeScene: this.activeScene, fading: !!this.fade, effects: [...this.running.keys()] };
  }
}

function clamp(v) { v = Math.round(Number(v) || 0); return v < 0 ? 0 : v > 255 ? 255 : v; }

module.exports = { Engine };
