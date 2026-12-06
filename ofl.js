// Open Fixture Library: hent oversigt og fixtures, og omsæt dem til en simpel profil.
const fs = require('fs');
const path = require('path');

const RAW = 'https://raw.githubusercontent.com/OpenLightingProject/open-fixture-library/master/fixtures';
const TREE = 'https://api.github.com/repos/OpenLightingProject/open-fixture-library/git/trees/master?recursive=1';
const CACHE_DIR = path.join(require('./paths').DATA_DIR, 'ofl-cache');
const INDEX_FILE = path.join(CACHE_DIR, 'index.json');
const INDEX_MAX_AGE = 7 * 24 * 3600 * 1000;

fs.mkdirSync(CACHE_DIR, { recursive: true });

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'dmx-styring', Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Hentning fejlede (${res.status}): ${url}`);
  return res.json();
}

let indexCache = null;

// Liste over alle fixtures: [{key:'cameo/flat-pro-18', manufacturer:'Cameo', name:'Flat Pro 18'}]
async function getIndex(force = false) {
  if (indexCache && !force) return indexCache;
  if (!force && fs.existsSync(INDEX_FILE)) {
    const stat = fs.statSync(INDEX_FILE);
    if (Date.now() - stat.mtimeMs < INDEX_MAX_AGE) {
      indexCache = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
      return indexCache;
    }
  }
  try {
    const [tree, manufacturers] = await Promise.all([getJson(TREE), getJson(`${RAW}/manufacturers.json`)]);
    const list = [];
    for (const item of tree.tree) {
      const m = /^fixtures\/([^/]+)\/([^/]+)\.json$/.exec(item.path);
      if (!m) continue;
      const [, man, fix] = m;
      list.push({
        key: `${man}/${fix}`,
        manufacturer: manufacturers[man]?.name || man,
        name: fix.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      });
    }
    list.sort((a, b) => (a.manufacturer + a.name).localeCompare(b.manufacturer + b.name));
    fs.writeFileSync(INDEX_FILE, JSON.stringify(list));
    indexCache = list;
    return list;
  } catch (err) {
    // Offline: brug gammel cache hvis den findes
    if (fs.existsSync(INDEX_FILE)) {
      indexCache = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
      return indexCache;
    }
    throw err;
  }
}

async function search(query) {
  const list = await getIndex();
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list.slice(0, 50);
  return list
    .filter((f) => {
      const hay = `${f.manufacturer} ${f.name} ${f.key}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .slice(0, 100);
}

async function getFixture(key) {
  if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(key)) throw new Error('Ugyldig fixture-nøgle');
  const file = path.join(CACHE_DIR, key.replace('/', '__') + '.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const data = await getJson(`${RAW}/${key}.json`);
  fs.writeFileSync(file, JSON.stringify(data));
  return data;
}

// ---------- Omsætning af OFL-kanaler ----------

const COLOR_TYPES = {
  red: 'red', green: 'green', blue: 'blue', white: 'white', 'warm white': 'white', 'cold white': 'white',
  amber: 'amber', uv: 'uv', cyan: 'cyan', magenta: 'magenta', yellow: 'yellow', lime: 'lime', indigo: 'uv',
};

function classify(channel) {
  const caps = channel.capability ? [channel.capability] : channel.capabilities || [];
  const first = caps[0] || {};
  const all = caps.map((c) => c.type);
  switch (first.type) {
    case 'Intensity':
      return { type: 'intensity' };
    case 'ColorIntensity': {
      const t = COLOR_TYPES[String(first.color).toLowerCase()];
      return { type: t || 'color', color: first.color };
    }
    case 'Pan': return { type: 'pan' };
    case 'Tilt': return { type: 'tilt' };
    case 'ShutterStrobe':
    case 'StrobeSpeed':
      return { type: 'strobe' };
    case 'ColorPreset':
    case 'WheelSlot':
      return { type: all.every((t) => t === 'ColorPreset' || t === 'NoFunction') ? 'colormacro' : 'wheel' };
    case 'Zoom': return { type: 'zoom' };
    case 'Focus': return { type: 'focus' };
    case 'Effect':
    case 'EffectSpeed':
      return { type: 'effect' };
    default:
      return { type: 'generic' };
  }
}

function dmx8(value, resolution) {
  // OFL-værdier kan være angivet i 16-bit; vi bruger kun grov værdi
  if (typeof value !== 'number') return 0;
  return resolution && resolution > 1 ? Math.round(value / 256 ** (resolution - 1)) : value;
}

function defaultValue(ch, cls) {
  const v = ch.defaultValue;
  if (typeof v === 'number') return Math.max(0, Math.min(255, dmx8(v, ch.dmxValueResolution === '16bit' ? 2 : 1)));
  if (typeof v === 'string' && v.endsWith('%')) return Math.round((parseFloat(v) / 100) * 255);
  if (cls.type === 'pan' || cls.type === 'tilt') return 128;
  if (cls.type === 'strobe') {
    // Find "åben" shutter-værdi
    const open = (ch.capabilities || []).find((c) => c.type === 'ShutterStrobe' && c.shutterEffect === 'Open');
    if (open?.dmxRange) return open.dmxRange[0];
  }
  return 0;
}

function capabilityLabel(c) {
  if (c.comment) return c.comment;
  if (c.type === 'ShutterStrobe') return c.shutterEffect === 'Open' ? 'Åben' : c.shutterEffect === 'Closed' ? 'Lukket' : c.shutterEffect || 'Strobe';
  if (c.type === 'NoFunction') return 'Ingen funktion';
  if (c.type === 'WheelSlot') return `Slot ${c.slotNumber ?? ''}`.trim();
  return c.type;
}

function convertChannel(name, ch) {
  const cls = classify(ch);
  const out = { name, type: cls.type, default: defaultValue(ch, cls) };
  if (cls.color) out.color = cls.color;
  const caps = ch.capabilities || [];
  if (caps.length > 1) {
    out.capabilities = caps
      .filter((c) => Array.isArray(c.dmxRange))
      .map((c) => ({
        from: c.dmxRange[0],
        to: c.dmxRange[1],
        label: capabilityLabel(c),
        ...(c.colors?.length ? { color: c.colors[0] } : {}),
      }));
  }
  return out;
}

// Udvid matrix-kanaler ({insert:'matrixChannels', ...}) til almindelige kanalnavne
function pixelKeys(fixture) {
  const m = fixture.matrix;
  if (!m) return [];
  if (m.pixelKeys) {
    const keys = [];
    for (const z of m.pixelKeys) for (const y of z) for (const x of y) if (x) keys.push(x);
    return keys;
  }
  if (m.pixelCount) {
    const [xs, ys, zs] = m.pixelCount;
    const keys = [];
    const multiDim = [xs, ys, zs].filter((n) => n > 1).length > 1;
    let i = 0;
    for (let z = 1; z <= zs; z++)
      for (let y = 1; y <= ys; y++)
        for (let x = 1; x <= xs; x++) {
          i++;
          keys.push(multiDim ? `(${x}, ${y}, ${z})` : `${i}`);
        }
    return keys;
  }
  return [];
}

function expandModeChannels(fixture, modeChannels) {
  const result = [];
  for (const entry of modeChannels) {
    if (entry === null || typeof entry === 'string') {
      result.push(entry);
      continue;
    }
    if (entry.insert === 'matrixChannels') {
      let keys = pixelKeys(fixture);
      if (Array.isArray(entry.repeatFor)) keys = entry.repeatFor;
      if (entry.channelOrder === 'perChannel') {
        for (const t of entry.templateChannels) for (const k of keys) result.push(t.replace('$pixelKey', k));
      } else {
        for (const k of keys) for (const t of entry.templateChannels) result.push(t.replace('$pixelKey', k));
      }
    }
  }
  return result;
}

function findChannelDef(fixture, name) {
  const avail = fixture.availableChannels || {};
  if (avail[name]) return { def: avail[name], baseName: name };
  // Fine-kanal?
  for (const [key, def] of Object.entries(avail)) {
    const idx = (def.fineChannelAliases || []).indexOf(name);
    if (idx >= 0) return { fineOf: key, fineLevel: idx + 1 };
  }
  // Matrix-skabelon
  const templ = fixture.templateChannels || {};
  for (const [tName, def] of Object.entries(templ)) {
    const re = new RegExp('^' + tName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\$pixelKey', '(.+)') + '$');
    if (re.test(name)) return { def, baseName: name };
    for (const [i, alias] of (def.fineChannelAliases || []).entries()) {
      const reF = new RegExp('^' + alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\$pixelKey', '(.+)') + '$');
      const m = reF.exec(name);
      if (m) return { fineOf: tName.replace('$pixelKey', m[1]), fineLevel: i + 1 };
    }
  }
  // Switch-kanal: brug første mulighed
  for (const def of Object.values(avail)) {
    if (def.switchChannels && def.switchChannels[name]) {
      const target = def.switchChannels[name];
      return findChannelDef(fixture, Object.values(target)[0] ?? target);
    }
  }
  return null;
}

// Lav en profil pr. mode: {manufacturer, model, modes:[{name, channels:[...]}]}
async function buildProfile(key) {
  const fixture = await getFixture(key);
  const index = await getIndex().catch(() => []);
  const entry = index.find((f) => f.key === key);
  const modes = (fixture.modes || []).map((mode) => {
    const names = expandModeChannels(fixture, mode.channels || []);
    const channels = names.map((name) => {
      if (name === null) return { name: '(ubrugt)', type: 'unused', default: 0 };
      const found = findChannelDef(fixture, name);
      if (!found) return { name, type: 'generic', default: 0 };
      if (found.fineOf) return { name, type: 'fine', default: 0, fineOfName: found.fineOf, fineLevel: found.fineLevel };
      return convertChannel(name, found.def);
    });
    // Koble fine-kanaler til deres grove kanal (index)
    channels.forEach((c) => {
      if (c.type === 'fine') {
        c.fineOf = channels.findIndex((o) => o.name === c.fineOfName);
        delete c.fineOfName;
      }
    });
    return { name: mode.name || mode.shortName || `${channels.length} kanaler`, channels };
  });
  return {
    source: 'ofl',
    key,
    manufacturer: entry?.manufacturer || key.split('/')[0],
    model: fixture.name,
    categories: fixture.categories || [],
    modes,
  };
}

// Indbyggede generiske profiler
const GENERIC = {
  dimmer: { manufacturer: 'Generisk', model: 'Dimmer (1 kanal)', modes: [{ name: '1 kanal', channels: [{ name: 'Dimmer', type: 'intensity', default: 0 }] }] },
  rgb: {
    manufacturer: 'Generisk', model: 'RGB',
    modes: [{ name: '3 kanaler', channels: [
      { name: 'Rød', type: 'red', default: 0 }, { name: 'Grøn', type: 'green', default: 0 }, { name: 'Blå', type: 'blue', default: 0 }] }],
  },
  drgb: {
    manufacturer: 'Generisk', model: 'Dimmer + RGB',
    modes: [{ name: '4 kanaler', channels: [
      { name: 'Dimmer', type: 'intensity', default: 0 },
      { name: 'Rød', type: 'red', default: 0 }, { name: 'Grøn', type: 'green', default: 0 }, { name: 'Blå', type: 'blue', default: 0 }] }],
  },
  rgbw: {
    manufacturer: 'Generisk', model: 'RGBW',
    modes: [{ name: '4 kanaler', channels: [
      { name: 'Rød', type: 'red', default: 0 }, { name: 'Grøn', type: 'green', default: 0 },
      { name: 'Blå', type: 'blue', default: 0 }, { name: 'Hvid', type: 'white', default: 0 }] }],
  },
};

module.exports = { search, buildProfile, getIndex, GENERIC };
