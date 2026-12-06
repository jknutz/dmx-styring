// Effekter: beregner et "lag" oven på det almindelige lys for de lamper, effekten bruger.
// Hver effekt giver pr. lampe: intensity (0–1), color ([r,g,b]) og/eller pan/tilt-udsving (−127..127).

const TYPES = {
  chase:   { label: 'Løbelys',    kind: 'intensity', desc: 'Lyset løber fra lampe til lampe.' },
  wave:    { label: 'Bølge',      kind: 'intensity', desc: 'En blød bølge af lys glider henover lamperne.' },
  pulse:   { label: 'Puls',       kind: 'intensity', desc: 'Alle lamper ånder op og ned sammen.' },
  blink:   { label: 'Blink',      kind: 'intensity', desc: 'Tænd/sluk i takt. Med "Skiftevis" blinker hver anden.' },
  sparkle: { label: 'Glimt',      kind: 'intensity', desc: 'Tilfældige lamper blinker op.' },
  rainbow: { label: 'Regnbue',    kind: 'color',     desc: 'Farverne glider rundt i regnbuen henover lamperne.' },
  colors:  { label: 'Farveskift', kind: 'color',     desc: 'Skifter mellem dine valgte farver.' },
  circle:  { label: 'Cirkel',     kind: 'move',      desc: 'Moving heads tegner en cirkel (pan/tilt).' },
  eight:   { label: '8-tal',      kind: 'move',      desc: 'Moving heads tegner et 8-tal (pan/tilt).' },
};

const DIRECTIONS = { forward: 'Fremad', reverse: 'Baglæns', bounce: 'Frem og tilbage', center: 'Fra midten og ud', alternate: 'Skiftevis' };

function defaults(type = 'chase') {
  return {
    type,
    speed: type === 'pulse' ? 3 : type === 'rainbow' ? 6 : type === 'circle' || type === 'eight' ? 4 : 2, // sekunder pr. runde
    spread: type === 'pulse' ? 0 : 100,   // % – hvor meget lamperne er forskudt i forhold til hinanden
    size: type === 'chase' ? 30 : type === 'sparkle' ? 25 : type === 'circle' || type === 'eight' ? 40 : 100, // bredde / tæthed / udsving
    direction: type === 'blink' ? 'alternate' : 'forward',
    soft: type !== 'blink',
    min: 0, max: 100,                      // lysstyrke i %
    colors: ['#ff0000', '#0000ff'],
  };
}

const frac = (x) => x - Math.floor(x);

// Deterministisk "tilfældigt" tal 0..1 (så alle klienter ser det samme)
function hash(a, b, c) {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function hsv(h, s = 1, v = 1) {
  const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}
function hexRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Beregn effektens lag for de givne lamper på tidspunktet t (sekunder siden start)
function compute(e, fixtureIds, t) {
  const out = new Map();
  const n = fixtureIds.length;
  if (!n) return out;
  const speed = Math.max(0.05, Number(e.speed) || 1);
  const base = t / speed;
  const spread = Math.max(0, Math.min(100, Number(e.spread) || 0)) / 100;
  const size = Math.max(1, Math.min(100, Number(e.size) || 1)) / 100;
  const lo = (Number(e.min) || 0) / 100, hi = (e.max === undefined ? 100 : Number(e.max)) / 100;
  let g = frac(base);
  if (e.direction === 'bounce') g = g < 0.5 ? g * 2 : 2 - g * 2;

  fixtureIds.forEach((id, i) => {
    // Lampens forskydning i rækken
    let order = i;
    if (e.direction === 'reverse') order = n - 1 - i;
    if (e.direction === 'center') order = Math.abs(i - (n - 1) / 2) * 2;
    let p;
    if (e.type === 'pulse') p = frac(base);
    else if (e.direction === 'alternate') p = frac(base + (i % 2) * 0.5);
    else p = frac(g - (order / n) * spread);

    const o = {};
    switch (e.type) {
      case 'chase': {
        const w = Math.max(1 / n, size);
        const lvl = p < w ? (e.soft ? 1 - p / w : 1) : 0;
        o.intensity = lo + (hi - lo) * lvl;
        break;
      }
      case 'wave':
      case 'pulse':
        o.intensity = lo + (hi - lo) * (0.5 - 0.5 * Math.cos(2 * Math.PI * p));
        break;
      case 'blink':
        o.intensity = lo + (hi - lo) * (e.soft ? 0.5 + 0.5 * Math.cos(2 * Math.PI * p) : p < 0.5 ? 1 : 0);
        break;
      case 'sparkle': {
        const steps = base * 4;
        const step = Math.floor(steps);
        const on = hash(step, i, e.id || 0) < size;
        const lvl = on ? (e.soft ? 1 - frac(steps) : 1) : 0;
        o.intensity = lo + (hi - lo) * lvl;
        break;
      }
      case 'rainbow':
        o.color = hsv(p);
        o.intensity = hi;
        break;
      case 'colors': {
        const cols = (e.colors && e.colors.length ? e.colors : ['#ffffff']).map(hexRgb);
        const x = p * cols.length;
        const a = cols[Math.floor(x) % cols.length], b = cols[(Math.floor(x) + 1) % cols.length];
        const k = e.soft ? frac(x) : 0;
        o.color = a.map((v, j) => Math.round(v + (b[j] - v) * k));
        o.intensity = hi;
        break;
      }
      case 'circle': {
        const amp = size * 127;
        o.pan = Math.cos(2 * Math.PI * p) * amp;
        o.tilt = Math.sin(2 * Math.PI * p) * amp;
        break;
      }
      case 'eight': {
        const amp = size * 127;
        o.pan = Math.sin(2 * Math.PI * p) * amp;
        o.tilt = (Math.sin(4 * Math.PI * p) * amp) / 2;
        break;
      }
    }
    out.set(id, o);
  });
  return out;
}

module.exports = { TYPES, DIRECTIONS, defaults, compute };
