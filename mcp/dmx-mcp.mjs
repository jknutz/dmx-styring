#!/usr/bin/env node
// MCP-server til DMX-styring: lader Claude styre lyset live gennem programmets eget API.
// Ingen afhængigheder – taler MCP (JSON-RPC over stdio) direkte. Kræver Node 22+ (indbygget fetch og WebSocket).
// Adresse: miljøvariablen DMX_URL (standard http://localhost:8080).

const BASE = (process.env.DMX_URL || 'http://localhost:8080').replace(/\/$/, '');
const WS_URL = BASE.replace(/^http/, 'ws');

// ---------- Forbindelse til DMX-styring ----------
async function http(method, path, body) {
  let res;
  try {
    res = await fetch(`${BASE}/api/${path}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new Error(`DMX-styring svarer ikke på ${BASE}. Er programmet startet?`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const cmd = (path, value) => http('POST', `cmd/${path}`, value === undefined ? {} : { value });

// Hele showet (lamper med kanaler, scener, effekter, udgange og live-værdier) – fås fra WebSocket'ens første besked
function fullState() {
  return new Promise((resolve, reject) => {
    let ws;
    const t = setTimeout(() => { try { ws?.close(); } catch {} reject(new Error(`DMX-styring svarer ikke på ${WS_URL}. Er programmet startet?`)); }, 5000);
    try { ws = new WebSocket(WS_URL); } catch (e) { clearTimeout(t); return reject(e); }
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'init') { clearTimeout(t); ws.close(); resolve(m); }
    };
    ws.onerror = () => { clearTimeout(t); reject(new Error(`DMX-styring svarer ikke på ${WS_URL}. Er programmet startet?`)); };
  });
}

// Find lamper ud fra id, navn (del af navn) eller "alle"
function pickFixtures(show, which) {
  const list = [].concat(which ?? []);
  if (!list.length) throw new Error('Angiv hvilke lamper (id, navn eller "alle")');
  if (list.some((w) => /^(alle|all|\*)$/i.test(String(w)))) return show.fixtures;
  const out = new Map();
  for (const w of list) {
    const byId = show.fixtures.find((f) => String(f.id) === String(w));
    const hits = byId ? [byId] : show.fixtures.filter((f) => f.name.toLowerCase().includes(String(w).toLowerCase()));
    if (!hits.length) throw new Error(`Ingen lampe matcher "${w}". Brug dmx_status for at se lamperne.`);
    for (const f of hits) out.set(f.id, f);
  }
  return [...out.values()];
}

const pct = (v) => Math.round((v / 255) * 100);
const hex = (n) => n.toString(16).padStart(2, '0');

function describe(st) {
  const { show, live, global: g, outputs } = st;
  const scene = show.scenes.find((s) => s.id === g.activeScene);
  const fx = show.effects || [];
  const lines = [
    `Master ${pct(g.master)} %${g.blackout ? ' · BLACKOUT TIL' : ''}${g.fading ? ' · fader' : ''}`,
    `Aktiv scene: ${scene ? `${scene.number} "${scene.name}"` : 'ingen'}`,
    `Udgange: ${outputs.map((o) => `univers ${o.number} ${o.driver} = ${o.status}${o.port ? ` (${o.port})` : ''}`).join(', ') || 'ingen'}`,
    '',
    'Scener: ' + (show.scenes.map((s) => `${s.number} "${s.name}"`).join(', ') || 'ingen'),
    'Effekter: ' + (fx.map((e) => `${e.number} "${e.name}"${g.effects.includes(e.id) ? ' (kører)' : ''}`).join(', ') || 'ingen'),
    '',
    'Lamper (id · navn · adresse · lys · kanaler=værdi):',
  ];
  for (const f of show.fixtures) {
    const l = live[f.id] || { ch: [], dim: 0 };
    const ii = f.channels.findIndex((c) => c.type === 'intensity');
    const on = ii >= 0 ? l.ch[ii] : l.dim;
    const chans = f.channels.map((c, i) => `${i + 1}:${c.name}=${l.ch[i] ?? 0}`).join(' ');
    lines.push(`${f.id} · ${f.name} · U${f.universe}/${f.address} · ${pct(on || 0)} %${l.fx ? ' (effekt)' : ''} · ${chans}`);
  }
  return lines.join('\n');
}

// ---------- Værktøjer ----------
const fixturesArg = {
  description: 'Lamper: id\'er (tal), navne eller dele af navne (fx "PAR" rammer alle med PAR i navnet), eller "alle".',
  type: 'array', items: { type: ['string', 'number'] },
};

const TOOLS = [
  {
    name: 'dmx_status',
    description: 'Vis lysets tilstand lige nu: master, blackout, aktiv scene, udgange, alle scener og effekter, og hver lampe med id, navn, adresse, lysstyrke og alle kanalværdier. Kald denne først for at kende lamperne.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => describe(await fullState()),
  },
  {
    name: 'dmx_lamper',
    description: 'Sæt lys på en eller flere lamper live: lysstyrke i procent, farve som hex (#ff8800) og/eller enkelte kanaler (DMX-værdi 0-255). Det der ikke angives, bliver som det er.',
    inputSchema: {
      type: 'object', required: ['lamper'],
      properties: {
        lamper: fixturesArg,
        lysstyrke: { type: 'number', minimum: 0, maximum: 100, description: 'Lysstyrke i procent' },
        farve: { type: 'string', description: 'Farve som hex, fx #ff0000 = rød, #ffffff = hvid, #ffa040 = varm' },
        kanaler: {
          type: 'array', description: 'Enkelte kanaler, fx [{"kanal":5,"værdi":128}] (kanalnummer i lampen, 1 = første)',
          items: { type: 'object', required: ['kanal', 'værdi'], properties: { kanal: { type: 'integer', minimum: 1 }, 'værdi': { type: 'integer', minimum: 0, maximum: 255 } } },
        },
      },
    },
    run: async (a) => {
      const st = await fullState();
      const fs = pickFixtures(st.show, a.lamper);
      if (a.farve !== undefined && !/^#?[0-9a-f]{6}$/i.test(a.farve)) throw new Error('Farve skal være hex med 6 tegn, fx #ff8800');
      if (a.lysstyrke === undefined && a.farve === undefined && !a.kanaler?.length) throw new Error('Angiv lysstyrke, farve eller kanaler');
      for (const f of fs) {
        if (a.farve !== undefined) await cmd(`fixture/${f.id}/color`, a.farve.startsWith('#') ? a.farve : `#${a.farve}`);
        for (const k of a.kanaler || []) {
          if (k.kanal > f.channels.length) throw new Error(`${f.name} har kun ${f.channels.length} kanaler`);
          await cmd(`fixture/${f.id}/channel/${k.kanal}`, k['værdi']);
        }
        if (a.lysstyrke !== undefined) await cmd(`fixture/${f.id}/intensity`, a.lysstyrke);
      }
      return `Sat på ${fs.length} ${fs.length === 1 ? 'lampe' : 'lamper'}: ${fs.map((f) => f.name).join(', ')}`;
    },
  },
  {
    name: 'dmx_scene',
    description: 'Start en gemt scene (med dens fade, eller egen fade i sekunder). "toggle" slukker, hvis scenen allerede er aktiv.',
    inputSchema: {
      type: 'object', required: ['scene'],
      properties: {
        scene: { type: ['integer', 'string'], description: 'Scenens nummer eller navn' },
        handling: { type: 'string', enum: ['go', 'toggle'], default: 'go' },
        fade: { type: 'number', minimum: 0, description: 'Fade-tid i sekunder (valgfri)' },
      },
    },
    run: async (a) => {
      const { show } = await fullState();
      const s = show.scenes.find((x) => String(x.number) === String(a.scene)) || show.scenes.find((x) => x.name.toLowerCase() === String(a.scene).toLowerCase())
        || show.scenes.find((x) => x.name.toLowerCase().includes(String(a.scene).toLowerCase()));
      if (!s) throw new Error(`Scenen "${a.scene}" findes ikke. Scener: ${show.scenes.map((x) => `${x.number} "${x.name}"`).join(', ') || 'ingen'}`);
      await cmd(`scene/${s.number}/${a.handling || 'go'}`, a.fade);
      return `Scene ${s.number} "${s.name}": ${a.handling === 'toggle' ? 'skiftet' : 'startet'}${a.fade !== undefined ? ` med ${a.fade} s fade` : ''}`;
    },
  },
  {
    name: 'dmx_effekt',
    description: 'Start, stop eller skift en gemt effekt (løbelys, regnbue osv.), eller stop alle effekter. En ny effekt overtager fra den, der kørte.',
    inputSchema: {
      type: 'object', required: ['handling'],
      properties: {
        effekt: { type: ['integer', 'string'], description: 'Effektens nummer eller navn (ikke nødvendig ved stop_alle)' },
        handling: { type: 'string', enum: ['start', 'stop', 'toggle', 'stop_alle'] },
      },
    },
    run: async (a) => {
      if (a.handling === 'stop_alle') { await cmd('effect/stop'); return 'Alle effekter er stoppet'; }
      const { show } = await fullState();
      const fx = show.effects || [];
      const e = fx.find((x) => String(x.number) === String(a.effekt)) || fx.find((x) => x.name.toLowerCase().includes(String(a.effekt ?? '').toLowerCase()));
      if (!e || a.effekt === undefined) throw new Error(`Effekten "${a.effekt}" findes ikke. Effekter: ${fx.map((x) => `${x.number} "${x.name}"`).join(', ') || 'ingen'}`);
      await cmd(`effect/${e.number}/${a.handling}`);
      return `Effekt ${e.number} "${e.name}": ${a.handling}`;
    },
  },
  {
    name: 'dmx_master',
    description: 'Styr hele lyset: master i procent, blackout til/fra, eller sluk alt (med fade). Sluk alt stopper også effekter.',
    inputSchema: {
      type: 'object',
      properties: {
        master: { type: 'number', minimum: 0, maximum: 100, description: 'Master i procent' },
        blackout: { type: 'string', enum: ['til', 'fra', 'skift'] },
        sluk_alt: { type: 'boolean', description: 'Sluk alle lamper og stop effekter' },
        fade: { type: 'number', minimum: 0, description: 'Fade-tid i sekunder ved sluk alt' },
      },
    },
    run: async (a) => {
      const done = [];
      if (a.master !== undefined) { await cmd('master', a.master); done.push(`master ${a.master} %`); }
      if (a.blackout) { await cmd('blackout', { til: 1, fra: 0, skift: 'toggle' }[a.blackout]); done.push(`blackout ${a.blackout}`); }
      if (a.sluk_alt) { await cmd('off', a.fade); done.push('alt slukket'); }
      if (!done.length) throw new Error('Angiv master, blackout eller sluk_alt');
      return done.join(', ');
    },
  },
  {
    name: 'dmx_gem_scene',
    description: 'Gem det lys, der er tændt lige nu, som en ny scene – eller opdatér en eksisterende scene med det nuværende lys.',
    inputSchema: {
      type: 'object', required: ['navn'],
      properties: {
        navn: { type: 'string', description: 'Navn på den nye scene, eller navn/nummer på den scene der skal opdateres' },
        opdater: { type: 'boolean', description: 'true = overskriv en eksisterende scene i stedet for at lave en ny' },
        lamper: { ...fixturesArg, description: 'Hvilke lamper der gemmes (standard: ny scene = alle, opdatering = scenens egne lamper). Ved opdatering bliver resten af scenen ikke rørt.' },
        fade: { type: 'number', minimum: 0, description: 'Fade-tid for en ny scene' },
        farve: { type: 'string', description: 'Knapfarve for en ny scene (hex)' },
      },
    },
    run: async (a) => {
      const { show } = await fullState();
      const ids = a.lamper ? pickFixtures(show, a.lamper).map((f) => f.id) : null;
      if (a.opdater) {
        const s = show.scenes.find((x) => String(x.number) === String(a.navn)) || show.scenes.find((x) => x.name.toLowerCase() === a.navn.toLowerCase());
        if (!s) throw new Error(`Scenen "${a.navn}" findes ikke`);
        const all = ids && ids.length === show.fixtures.length;
        await http('PUT', `scenes/${s.id}`, ids ? { recapture: all ? 'all' : 'selected', fixtureIds: ids } : { recapture: 'scene' });
        return `Scene ${s.number} "${s.name}" er opdateret med det nuværende lys${ids ? ` for ${ids.length} lamper` : ''}`;
      }
      const s = await http('POST', 'scenes', { name: a.navn, fade: a.fade, color: a.farve, fixtureIds: ids });
      return `Ny scene ${s.number} "${s.name}" er gemt med ${Object.keys(s.values).length} lamper`;
    },
  },
];

// ---------- MCP over stdio ----------
const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notifikationer (fx notifications/initialized)
  try {
    if (method === 'initialize') {
      return write({ jsonrpc: '2.0', id, result: {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'dmx-styring', version: '1.0.0' },
        instructions: 'Styrer lyset i DMX-styring live. Kald dmx_status først for at se lamper, scener og effekter. Ændringer slår igennem med det samme på de rigtige lamper.',
      } });
    }
    if (method === 'ping') return write({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') {
      return write({ jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
    }
    if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return write({ jsonrpc: '2.0', id, error: { code: -32602, message: `Ukendt værktøj: ${params?.name}` } });
      try {
        const text = await tool.run(params.arguments || {});
        return write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      } catch (e) {
        return write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Fejl: ${e.message}` }], isError: true } });
      }
    }
    write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Ukendt metode: ${method}` } });
  } catch (e) {
    write({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
