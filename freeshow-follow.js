// Følg FreeShow: skifter lysscene ud fra det, FreeShow viser.
//  - Sang live  -> scene der passer til baggrundsvideoen (ellers standard-sangscene)
//  - Ikke-sang (fx skriftsted) eller sektion som Velkomst/Prædiken/Juleevangeliet -> tale-scene (dæmpede floods)
//  - Film (video der ikke looper, fx Kalenderlyset) -> film-scene
// Skifter kun når FreeShow skifter tilstand, så manuelle ændringer i DMX-styring får lov at blive.
// Kan køre inde i DMX-styring (server.js) eller alene:  node freeshow-follow.js --dmx http://host:8080 --freeshow http://host:5506

const DEFAULTS = {
  enabled: false,
  freeshowUrl: 'http://127.0.0.1:5506',
  songScene: 'Standard-Jul',
  talkScene: 'FS Tale',
  videoScene: 'FS Film',
  backgrounds: [
    { match: 'lysslor', scene: 'FS Lysslør' },
    { match: 'fire-lys', scene: 'FS Lysslør' },
    { match: 'redwhite', scene: 'FS Rød-hvid' },
    { match: 'golden', scene: 'FS Guld' },
    { match: 'gold', scene: 'FS Guld' },
  ],
  graceSeconds: 4,   // så længe skal FreeShow være uden sang, før lyset skifter til tale
  fade: null,        // null = scenens egen fade
};

function config(raw) {
  return { ...DEFAULTS, ...(raw || {}) };
}

function createFollower({ dmxUrl, getConfig, log = console.log, dryRun = false }) {
  const status = { running: false, connected: false, state: null, scene: null, detail: '', lastError: null };
  let timer = null;
  let lastSent = null;          // senest valgte scene-navn
  let lastKey = null;           // senest fundne FreeShow-tilstand
  let pendingKey = null, pendingSince = 0;
  let lastProjectIndex = null;  // hvor i programmet vi sidst var
  let project = null, projectAt = 0;
  const showCache = new Map();

  async function fs(cfg, action, params = {}) {
    const r = await fetch(cfg.freeshowUrl.replace(/\/?$/, '/'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...params }), signal: AbortSignal.timeout(4000),
    });
    const t = await r.text();
    if (!t) return null;
    const j = JSON.parse(t);
    return j && typeof j === 'object' && 'data' in j ? j.data : j;
  }

  async function dmx(method, p) {
    const r = await fetch(`${dmxUrl}/api/${p}`, { method, signal: AbortSignal.timeout(4000) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  async function getShow(cfg, id) {
    if (!showCache.has(id)) {
      const s = await fs(cfg, 'get_show', { id });
      showCache.set(id, s ? { name: s.name, category: s.category } : null);
    }
    return showCache.get(id);
  }

  // Det program (projekt), der senest er brugt i FreeShow
  async function getProject(cfg) {
    if (project && Date.now() - projectAt < 30000) return project;
    const list = await fs(cfg, 'get_projects');
    const all = Object.entries(list || {}).map(([id, p]) => ({ id, ...p }));
    all.sort((a, b) => (b.used || b.modified || 0) - (a.used || a.modified || 0));
    project = all[0] ? (await fs(cfg, 'get_project', { id: all[0].id })) : null;
    projectAt = Date.now();
    return project;
  }

  const bgName = (bg) => bg?.name || String(bg?.path || '').split(/[\\/]/).pop();

  function bgScene(cfg, bg) {
    const p = String(bg?.path || bg?.name || '').toLowerCase();
    if (!p) return cfg.songScene;
    const hit = cfg.backgrounds.find((b) => b.match && p.includes(String(b.match).toLowerCase()));
    return hit ? hit.scene : cfg.songScene;
  }

  // Hvad bør lyset være lige nu? Returnerer { key, scene, why } eller null (= lad lyset være)
  async function decide(cfg) {
    const out = await fs(cfg, 'get_output');
    const slide = out?.slide?.id ? out.slide : null;
    const bg = out?.background || null;
    if (slide && Number.isInteger(slide.projectIndex)) lastProjectIndex = slide.projectIndex;

    const proj = await getProject(cfg);
    const items = proj?.shows || [];
    const isVideoItem = bg?.path && items.some((it) => it.type === 'video' && it.id === bg.path);
    if (isVideoItem) {
      const i = items.findIndex((it) => it.id === bg.path);
      if (i >= 0) lastProjectIndex = i;
    }

    if (slide) {
      const show = await getShow(cfg, slide.id);
      if (show?.category === 'song') {
        const scene = bgScene(cfg, bg);
        return { key: `sang:${scene}`, scene, why: `Sang: ${show.name}${bg ? ` (${bgName(bg)})` : ''}` };
      }
      return { key: 'tale:tekst', scene: cfg.talkScene, why: `Tekst: ${show?.name || slide.id}` };
    }
    if (bg && bg.type === 'video' && (isVideoItem || bg.loop === false)) {
      return { key: 'film', scene: cfg.videoScene, why: `Film: ${bgName(bg)}` };
    }
    // Ingen sang på skærmen: står vi foran en sektion (Velkomst, Prædiken, Juleevangeliet ...)?
    if (lastProjectIndex !== null) {
      const next = items[lastProjectIndex + 1];
      if (next?.type === 'section') return { key: `tale:${next.name}`, scene: cfg.talkScene, why: `Sektion: ${next.name}` };
    }
    return null;
  }

  async function tick() {
    const cfg = config(await getConfig());
    status.running = !!cfg.enabled;
    if (!cfg.enabled) { lastKey = null; pendingKey = null; return; }
    let d;
    try { d = await decide(cfg); status.connected = true; status.lastError = null; }
    catch (e) { status.connected = false; status.lastError = `FreeShow: ${e.message}`; return; }
    if (!d) { pendingKey = null; return; }
    if (d.key === lastKey) { pendingKey = null; return; }

    // Tale/film kræver at tilstanden har holdt et øjeblik (undgå blink mellem slides og sange)
    if (!d.key.startsWith('sang:')) {
      if (pendingKey !== d.key) { pendingKey = d.key; pendingSince = Date.now(); return; }
      if (Date.now() - pendingSince < cfg.graceSeconds * 1000) return;
    }
    pendingKey = null;
    lastKey = d.key;
    status.state = d.key; status.detail = d.why;
    if (d.scene === lastSent) return;
    if (dryRun) { lastSent = d.scene; status.scene = d.scene; log(`[FreeShow] (prøve) ${d.why} -> ${d.scene}`); return; }
    try {
      const st = await dmx('GET', 'state');
      const sc = st.scenes.find((s) => s.name.toLowerCase() === String(d.scene).toLowerCase()) || st.scenes.find((s) => String(s.number) === String(d.scene));
      if (!sc) throw new Error(`Scenen "${d.scene}" findes ikke`);
      await dmx('POST', `cmd/scene/${sc.number}/go${cfg.fade != null ? `?fade=${cfg.fade}` : ''}`);
      lastSent = d.scene; status.scene = sc.name;
      log(`[FreeShow] ${d.why} -> ${sc.name}`);
    } catch (e) { status.lastError = `DMX: ${e.message}`; lastKey = null; }
  }

  let busy = false;
  return {
    status,
    start() {
      if (timer) return;
      timer = setInterval(async () => { if (busy) return; busy = true; try { await tick(); } finally { busy = false; } }, 1000);
    },
    stop() { clearInterval(timer); timer = null; },
    reset() { lastSent = null; lastKey = null; showCache.clear(); project = null; },
  };
}

module.exports = { createFollower, DEFAULTS, config };

if (require.main === module) {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
  const dmxUrl = arg('dmx', 'http://127.0.0.1:8080').replace(/\/$/, '');
  const freeshowUrl = arg('freeshow', 'http://127.0.0.1:5506');
  let cfgCache = null, cfgAt = 0;
  const f = createFollower({
    dmxUrl,
    getConfig: async () => {
      if (!cfgCache || Date.now() - cfgAt > 30000) {
        try {
          const show = await (await fetch(`${dmxUrl}/api/show`, { signal: AbortSignal.timeout(5000) })).json();
          cfgCache = show.settings?.freeshow || {}; cfgAt = Date.now();
        } catch { cfgCache = cfgCache || {}; }
      }
      return { ...cfgCache, enabled: true, freeshowUrl };
    },
    log: (m) => console.log(new Date().toLocaleTimeString('da-DK'), m),
    dryRun: process.argv.includes('--prove'),
  });
  f.start();
  console.log(`Følger FreeShow (${freeshowUrl}) -> DMX-styring (${dmxUrl}). Ctrl+C stopper.`);
  setInterval(() => { if (f.status.lastError) console.log('  !', f.status.lastError); }, 15000);
}
