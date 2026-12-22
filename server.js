// DMX-styring – webserver, API, WebSocket og OSC (Bitfocus Companion)
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const dgram = require('dgram');
const { WebSocketServer } = require('ws');
const { Engine } = require('./engine');
const ofl = require('./ofl');
const { DRIVERS, listPorts, findDll } = require('./outputs');
const osc = require('./osc');
const aiRoom = require('./ai-room');
const effectsLib = require('./effects');
const freeshowFollow = require('./freeshow-follow');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC = path.join(__dirname, 'public');
const { DATA_DIR: DATA } = require('./paths');
const engine = new Engine();

// Følg FreeShow (slås til i fanen Companion, via /api/cmd/freeshow/on|off|toggle eller OSC /dmx/freeshow/...)
const follower = freeshowFollow.createFollower({
  dmxUrl: `http://127.0.0.1:${PORT}`,
  getConfig: () => engine.show.settings.freeshow,
});
function setFollow(on) {
  const cur = freeshowFollow.config(engine.show.settings.freeshow);
  const enabled = on === 'toggle' ? !cur.enabled : !!on;
  engine.show.settings.freeshow = { ...(engine.show.settings.freeshow || {}), enabled };
  if (enabled) follower.reset();
  engine.changed();
}

// ---------- Fælles kommandoer (bruges af både OSC og HTTP fra Companion) ----------
function pct(v) { return Math.round((Math.max(0, Math.min(100, Number(v) || 0)) / 100) * 255); }

function command(parts, args) {
  const [a, b, c, d] = parts;
  const arg0 = args[0];
  switch (a) {
    case 'scene': {
      const s = engine.scene(b, true);
      if (!s) throw new Error(`Scene ${b} findes ikke`);
      if (c === 'go' || c === undefined) engine.goScene(s.id, arg0);
      else if (c === 'toggle') engine.toggleScene(s.id, arg0);
      else throw new Error(`Ukendt scene-kommando: ${c}`);
      return;
    }
    case 'off': return engine.allOff(arg0 === undefined || arg0 === '' ? undefined : Number(arg0));
    case 'freeshow': return setFollow(b === 'on' ? true : b === 'off' ? false : 'toggle');
    case 'effect': {
      // /dmx/effect/stop = stop alle effekter, /dmx/effect/<nr>/start|stop|toggle
      if (b === 'stop' || b === 'stopall') return engine.stopAllEffects();
      const e = engine.effect(b, true);
      if (!e) throw new Error(`Effekt ${b} findes ikke`);
      if (c === 'start') return engine.startEffect(e.id);
      if (c === 'stop') return engine.stopEffect(e.id);
      if (c === 'toggle' || c === undefined) return engine.toggleEffect(e.id);
      throw new Error(`Ukendt effekt-kommando: ${c}`);
    }
    case 'master':
      if (b === 'up') return engine.setMaster(engine.master + pct(arg0 ?? 10));
      if (b === 'down') return engine.setMaster(engine.master - pct(arg0 ?? 10));
      return engine.setMaster(pct(arg0));
    case 'blackout':
      return engine.setBlackout(arg0 === undefined || arg0 === '' || arg0 === 'toggle' ? 'toggle' : Number(arg0) > 0 || arg0 === true || arg0 === 'true');
    case 'fixture':
    case 'all': {
      const ids = a === 'all' ? engine.show.fixtures.map((f) => f.id) : [Number(b)];
      const what = a === 'all' ? b : c;
      const extra = a === 'all' ? c : d;
      if (a === 'fixture' && !engine.fixture(b)) throw new Error(`Fixture ${b} findes ikke`);
      for (const id of ids) {
        if (what === 'intensity') engine.setIntensity(id, pct(arg0));
        else if (what === 'color') engine.setColor(id, String(arg0));
        else if (what === 'channel') engine.setChannel(id, Number(extra) - 1, Number(arg0));
        else throw new Error(`Ukendt fixture-kommando: ${what}`);
      }
      return;
    }
    default:
      throw new Error(`Ukendt kommando: ${parts.join('/')}`);
  }
}

// ---------- HTTP ----------
const MIME = { '.jpg': 'image/jpeg', '.webp': 'image/webp', '.html': 'text/html; charset=utf-8','.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 20e6) reject(new Error('For stor forespørgsel')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Ugyldig JSON')); } });
  });
}

async function api(req, res, url) {
  const p = url.pathname.replace(/^\/api\//, '').split('/').filter(Boolean).map(decodeURIComponent);
  const m = req.method;
  const q = Object.fromEntries(url.searchParams);
  const body = m === 'POST' || m === 'PUT' ? await readBody(req) : {};

  // Companion / fjernstyring: /api/cmd/scene/3/go?fade=1
  if (p[0] === 'cmd') {
    const args = [];
    const v = body.value ?? q.value ?? body.fade ?? q.fade;
    if (v !== undefined) args.push(v);
    command(p.slice(1), args);
    return send(res, 200, { ok: true, ...engine.globalState() });
  }

  const route = `${m} ${p[0] || ''}${p[1] !== undefined ? '/:' : ''}${p[2] ? '/' + p[2] : ''}`;
  switch (route) {
    case 'GET state':
      return send(res, 200, {
        ...engine.globalState(),
        activeSceneNumber: engine.scene(engine.activeScene)?.number ?? null,
        scenes: engine.show.scenes.map((s) => ({ number: s.number, name: s.name, color: s.color, active: s.id === engine.activeScene })),
        effects: engine.show.effects.map((e) => ({ number: e.number, name: e.name, color: e.color, running: engine.running.has(e.id) })),
        fixtures: engine.show.fixtures.map((f) => ({ id: f.id, name: f.name, intensity: Math.round((engine.getIntensity(f.id) / 255) * 100) })),
      });
    case 'GET ofl/:':
      if (p[1] === 'search') return send(res, 200, await ofl.search(q.q));
      if (p[1] === 'fixture') return send(res, 200, await ofl.buildProfile(q.key));
      if (p[1] === 'refresh') { await ofl.getIndex(true); return send(res, 200, { ok: true }); }
      break;
    case 'PUT room': {
      const r = body.room || {};
      engine.show.room = {
        width: Math.max(1, Number(r.width) || 12), depth: Math.max(1, Number(r.depth) || 8),
        walls: Array.isArray(r.walls) ? r.walls : [], areas: Array.isArray(r.areas) ? r.areas : [],
        background: r.background === undefined ? engine.show.room?.background ?? null : r.background,
      };
      engine.changed();
      return send(res, 200, engine.show.room);
    }
    case 'POST room/:':
      if (p[1] === 'background') {
        const m = /^image\/(png|jpeg|webp)$/.exec(body.mediaType || '');
        if (!m || !body.data) throw new Error('Billedet skal være PNG, JPEG eller WebP');
        for (const f of fs.readdirSync(DATA)) if (f.startsWith('room-bg.')) fs.unlinkSync(path.join(DATA, f));
        const file = `room-bg.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
        fs.writeFileSync(path.join(DATA, file), Buffer.from(body.data, 'base64'));
        engine.show.room.background = { file, v: Date.now(), opacity: 0.5, x: 0, y: 0, w: engine.show.room.width, h: engine.show.room.depth };
        engine.changed();
        return send(res, 200, engine.show.room);
      }
      if (p[1] === 'ai') return send(res, 200, await aiRoom.roomFromImage(body));
      break;
    case 'GET ai':
      return send(res, 200, { hasKey: aiRoom.hasKey() });
    case 'PUT ai':
      aiRoom.setApiKey(body.apiKey);
      return send(res, 200, { hasKey: aiRoom.hasKey() });
    case 'GET freeshow':
      return send(res, 200, { config: freeshowFollow.config(engine.show.settings.freeshow), status: follower.status });
    case 'PUT freeshow':
      engine.show.settings.freeshow = { ...freeshowFollow.config(engine.show.settings.freeshow), ...body };
      follower.reset();
      engine.changed();
      return send(res, 200, { config: freeshowFollow.config(engine.show.settings.freeshow), status: follower.status });
    case 'GET info':
      return send(res, 200, { ips: lanIps(), port: PORT, oscPort: engine.show.settings.oscPort });
    case 'GET generic':
      return send(res, 200, ofl.GENERIC);
    case 'POST fixtures':
      return send(res, 200, engine.addFixtures(body));
    case 'PUT fixtures':
      engine.reorderFixtures(body.order || []);
      return send(res, 200, { ok: true });
    case 'PUT fixtures/:':
      if (body.mode !== undefined) {
        const f = engine.fixture(p[1]);
        if (!f) throw new Error('Fixture findes ikke');
        if (!f.oflKey) throw new Error('Lampen er ikke fra Open Fixture Library');
        const profile = await ofl.buildProfile(f.oflKey);
        const mode = profile.modes.find((m) => m.name === body.mode);
        if (!mode) throw new Error(`Ukendt mode: ${body.mode}`);
        engine.changeMode(f.id, mode);
      }
      return send(res, 200, engine.updateFixture(p[1], body));
    case 'DELETE fixtures/:':
      engine.removeFixture(p[1]);
      return send(res, 200, { ok: true });
    case 'GET effecttypes':
      return send(res, 200, { types: effectsLib.TYPES, directions: effectsLib.DIRECTIONS, defaults: Object.fromEntries(Object.keys(effectsLib.TYPES).map((t) => [t, effectsLib.defaults(t)])) });
    case 'POST effects':
      return send(res, 200, engine.createEffect(body));
    case 'PUT effects/:':
      return send(res, 200, engine.updateEffect(p[1], body));
    case 'DELETE effects/:':
      engine.removeEffect(p[1]);
      return send(res, 200, { ok: true });
    case 'POST effects/:/start': engine.startEffect(p[1]); return send(res, 200, { ok: true });
    case 'POST effects/:/stop': engine.stopEffect(p[1]); return send(res, 200, { ok: true });
    case 'POST effects/:/toggle': engine.toggleEffect(p[1]); return send(res, 200, { ok: true });
    case 'POST scenes':
      return send(res, 200, engine.createScene(body));
    case 'PUT scenes/:':
      return send(res, 200, engine.updateScene(p[1], body));
    case 'DELETE scenes/:':
      engine.removeScene(p[1]);
      return send(res, 200, { ok: true });
    case 'POST scenes/:/go':
      engine.goScene(p[1], body.fade);
      return send(res, 200, { ok: true });
    case 'POST off':
      engine.allOff(body.fade);
      return send(res, 200, { ok: true });
    case 'GET ports':
      return send(res, 200, { ports: await listPorts(), drivers: Object.fromEntries(Object.entries(DRIVERS).map(([k, v]) => [k, { name: v.name, needsPort: !!v.needsPort }])), mydmxDll: findDll() });
    case 'PUT universes':
      await engine.setUniverses(body.universes || []);
      return send(res, 200, engine.outputStatus());
    case 'PUT settings':
      engine.show.settings = { ...engine.show.settings, ...body };
      engine.changed();
      restartOsc();
      return send(res, 200, engine.show.settings);
    case 'GET show':
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="show.json"' });
      return res.end(JSON.stringify(engine.show, null, 2));
    case 'POST show':
      if (!Array.isArray(body.fixtures) || !Array.isArray(body.scenes)) throw new Error('Filen ligner ikke en show-fil');
      engine.show = { ...engine.show, ...body };
      engine.live = {};
      for (const f of engine.show.fixtures) engine.ensureLive(f);
      engine.changed();
      await engine.openOutputs();
      return send(res, 200, { ok: true });
  }
  send(res, 404, { error: 'Ukendt API-kald' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE', 'Access-Control-Allow-Headers': 'Content-Type' });
    return res.end();
  }
  if (url.pathname.startsWith('/api/')) {
    try { await api(req, res, url); } catch (e) { send(res, 400, { error: e.message }); }
    return;
  }
  let file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
  if (/^\/room-bg\.(png|jpg|webp)$/.test(url.pathname)) file = path.join(DATA, url.pathname.slice(1));
  else if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Ikke fundet'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server });
function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const c of wss.clients) if (c.readyState === 1) c.send(s);
}
function fullState() {
  return { t: 'init', show: engine.show, live: engine.liveSnapshot(), global: engine.globalState(), outputs: engine.outputStatus(), conflicts: engine.conflicts() };
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify(fullState()));
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    try {
      switch (msg.t) {
        case 'ch': for (const id of [].concat(msg.id)) engine.setChannel(id, msg.i, msg.v); break;
        case 'dim': for (const id of [].concat(msg.id)) engine.setIntensity(id, msg.v); break;
        case 'color': for (const id of [].concat(msg.id)) engine.setColor(id, msg.v); break;
        case 'master': engine.setMaster(msg.v); break;
        case 'blackout': engine.setBlackout(msg.v); break;
        case 'monitor': ws.monitor = !!msg.on; break;
      }
    } catch (e) { ws.send(JSON.stringify({ t: 'error', error: e.message })); }
  });
});

// Saml live-opdateringer og send max 25 gange i sekundet
let pendingLive = new Set();
engine.on('live', (ids) => ids.forEach((id) => pendingLive.add(id)));
setInterval(() => {
  if (pendingLive.size) {
    broadcast({ t: 'live', live: engine.liveSnapshot([...pendingLive]) });
    pendingLive = new Set();
  }
}, 40);
engine.on('live-global', () => { broadcast({ t: 'global', global: engine.globalState() }); sendFeedback(); });
engine.on('show', () => { broadcast({ ...fullState(), t: 'show' }); sendFeedback(true); });
engine.on('status', () => broadcast({ t: 'status', outputs: engine.outputStatus() }));

// DMX-monitor
setInterval(() => {
  const watchers = [...wss.clients].filter((c) => c.monitor && c.readyState === 1);
  if (!watchers.length) return;
  const data = Object.fromEntries(Object.entries(engine.buffers).map(([n, b]) => [n, b.toString('base64')]));
  const s = JSON.stringify({ t: 'dmx', data });
  for (const c of watchers) c.send(s);
}, 100);

// ---------- OSC (Companion) ----------
let oscSock = null;
function restartOsc() {
  if (oscSock) { try { oscSock.close(); } catch { /* */ } oscSock = null; }
  const port = Number(engine.show.settings.oscPort);
  if (!port) return;
  oscSock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  oscSock.on('error', (e) => console.error('OSC-fejl:', e.message));
  oscSock.on('message', (buf, rinfo) => {
    for (const m of osc.decode(buf)) {
      const parts = m.address.split('/').filter(Boolean);
      if (parts[0] !== 'dmx') continue;
      try { command(parts.slice(1), m.args); }
      catch (e) { console.warn(`OSC ${m.address} fra ${rinfo.address}: ${e.message}`); }
    }
  });
  oscSock.bind(port, () => console.log(`OSC lytter på UDP ${port}`));
}

const fbSock = dgram.createSocket('udp4');
let lastFb = {};
function sendFeedback(force = false) {
  const { feedbackHost, feedbackPort } = engine.show.settings;
  if (!feedbackHost || !feedbackPort) return;
  const msgs = [
    ['/dmx/master', [{ type: 'i', value: Math.round((engine.master / 255) * 100) }]],
    ['/dmx/blackout', [{ type: 'i', value: engine.blackout ? 1 : 0 }]],
    ['/dmx/scene/active', [{ type: 'i', value: engine.scene(engine.activeScene)?.number ?? 0 }]],
    ['/dmx/freeshow/active', [{ type: 'i', value: freeshowFollow.config(engine.show.settings.freeshow).enabled ? 1 : 0 }]],
  ];
  for (const s of engine.show.scenes) {
    msgs.push([`/dmx/scene/${s.number}/active`, [{ type: 'i', value: s.id === engine.activeScene ? 1 : 0 }]]);
    msgs.push([`/dmx/scene/${s.number}/name`, [{ type: 's', value: s.name }]]);
  }
  for (const e of engine.show.effects) {
    msgs.push([`/dmx/effect/${e.number}/active`, [{ type: 'i', value: engine.running.has(e.id) ? 1 : 0 }]]);
    msgs.push([`/dmx/effect/${e.number}/name`, [{ type: 's', value: e.name }]]);
  }
  for (const [addr, args] of msgs) {
    const key = JSON.stringify(args);
    if (!force && lastFb[addr] === key) continue;
    lastFb[addr] = key;
    fbSock.send(osc.encode(addr, args), Number(feedbackPort), feedbackHost);
  }
}
setInterval(() => sendFeedback(true), 5000);

// ---------- Start ----------
function lanIps() {
  return Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
}

// Lukker udgangene pænt (så donglen ikke hænger)
async function closeOutputs() {
  await engine.closeOutputs();
}

// Promise, der afgøres når serveren lytter (bruges af Windows-programmet)
const ready = new Promise((resolve, reject) => {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE') err.message = `Port ${PORT} er allerede i brug. Kører DMX-styring allerede et andet sted på denne PC?`;
    reject(err);
  });
  server.listen(PORT, '0.0.0.0', () => {
    restartOsc();
    follower.start();
    const ips = lanIps();
    console.log('');
    console.log('  DMX-styring kører');
    console.log(`  På denne PC:   http://localhost:${PORT}`);
    for (const ip of ips) console.log(`  På netværket:  http://${ip}:${PORT}`);
    console.log('  Luk vinduet eller tryk Ctrl+C for at stoppe.');
    console.log('');
    resolve({ port: PORT, ips });
  });
});

if (require.main === module) {
  ready.catch((e) => { console.error(e.message); process.exit(1); });
  const shutdown = async () => { await closeOutputs(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { ready, closeOutputs, lanIps, PORT };
