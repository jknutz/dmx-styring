// Omdan et billede (tegning, plantegning eller foto af rummet) til en rum-plan via Claude.
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk').default;

const SECRETS = path.join(require('./paths').DATA_DIR, 'secrets.json');

function readSecrets() {
  try { return JSON.parse(fs.readFileSync(SECRETS, 'utf8')); } catch { return {}; }
}
function setApiKey(key) {
  const s = readSecrets();
  if (key) s.anthropicApiKey = String(key).trim(); else delete s.anthropicApiKey;
  fs.writeFileSync(SECRETS, JSON.stringify(s, null, 2));
}
function hasKey() { return !!(readSecrets().anthropicApiKey || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN); }

function client() {
  const key = readSecrets().anthropicApiKey;
  // Uden gemt nøgle bruger SDK'et miljøvariabler eller en `ant auth login`-profil
  return key ? new Anthropic({ apiKey: key }) : new Anthropic();
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['width', 'depth', 'walls', 'areas', 'notes'],
  properties: {
    width: { type: 'number', description: 'Rummets bredde i meter (x-aksen, venstre mod højre)' },
    depth: { type: 'number', description: 'Rummets dybde i meter (y-aksen, top mod bund)' },
    walls: {
      type: 'array',
      description: 'Vægge som linjestykker i meter. Origo (0,0) er øverste venstre hjørne.',
      items: {
        type: 'object', additionalProperties: false, required: ['x1', 'y1', 'x2', 'y2'],
        properties: { x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' } },
      },
    },
    areas: {
      type: 'array',
      description: 'Scene, møbler, døre, vinduer, søjler osv. som rektangler i meter.',
      items: {
        type: 'object', additionalProperties: false, required: ['kind', 'label', 'x', 'y', 'w', 'h'],
        properties: {
          kind: { type: 'string', enum: ['stage', 'seating', 'furniture', 'door', 'window', 'pillar', 'truss', 'other'] },
          label: { type: 'string' },
          x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' },
        },
      },
    },
    notes: { type: 'string', description: 'Kort note på dansk om antagelser, fx skønnede mål' },
  },
};

const PROMPT = `Du får et billede af et rum, hvor der skal hænge sceneLys. Det kan være en håndtegnet skitse, en plantegning eller et foto af selve rummet.
Lav en plantegning set ovenfra i meter, med origo (0,0) i øverste venstre hjørne, x mod højre og y nedad.
- Er der mål på tegningen, så brug dem. Ellers skøn mål ud fra typiske størrelser (dør ≈ 0,9 m bred, stol ≈ 0,5 m, loftshøjde ignoreres).
- Er det et foto, så rekonstruer rummets omrids og de vigtigste ting set ovenfra, så godt det lader sig gøre.
- Vægge som linjestykker langs rummets omrids (også skæve/L-formede rum).
- Scene/podie, stolerækker, døre, vinduer, søjler og trusser som rektangler (kind).
- Navne (label) på dansk. Skriv antagelser kort i notes.`;

async function roomFromImage({ data, mediaType, hint }) {
  if (!data) throw new Error('Intet billede modtaget');
  if (!/^image\/(png|jpeg|gif|webp)$/.test(mediaType)) throw new Error('Billedet skal være PNG, JPEG, GIF eller WebP');
  let response;
  try {
    response = await client().beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
          { type: 'text', text: PROMPT + (hint ? `\n\nBrugerens oplysninger om rummet: ${hint}` : '') },
        ],
      }],
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error('API-nøglen blev afvist. Tjek nøglen under "AI-indstillinger".');
    if (err instanceof Anthropic.RateLimitError) throw new Error('For mange forespørgsler lige nu. Prøv igen om lidt.');
    if (err instanceof Anthropic.APIConnectionError) throw new Error('Kunne ikke forbinde til Claude. Er der internet?');
    if (err instanceof Anthropic.APIError && err.status) throw new Error(`Claude-fejl (${err.status}): ${err.message}`);
    if (/credentials|apiKey|authToken/i.test(String(err?.message))) throw new Error('Der er ingen API-nøgle. Indsæt en under "AI-indstillinger".');
    throw err;
  }
  if (response.stop_reason === 'refusal') throw new Error('Claude afviste at behandle billedet. Prøv et andet billede.');
  if (response.stop_reason === 'max_tokens') throw new Error('Svaret blev for langt. Prøv et enklere billede.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let room;
  try { room = JSON.parse(text); } catch { throw new Error('Claude returnerede ikke en gyldig plan'); }
  return sanitize(room);
}

function num(v, min, max) { v = Number(v); return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min; }
function sanitize(r) {
  const W = num(r.width, 1, 200), D = num(r.depth, 1, 200);
  return {
    width: W, depth: D,
    walls: (r.walls || []).map((w) => ({ x1: num(w.x1, 0, W), y1: num(w.y1, 0, D), x2: num(w.x2, 0, W), y2: num(w.y2, 0, D) })),
    areas: (r.areas || []).map((a) => ({ kind: String(a.kind || 'other'), label: String(a.label || '').slice(0, 60), x: num(a.x, 0, W), y: num(a.y, 0, D), w: num(a.w, 0.1, W), h: num(a.h, 0.1, D) })),
    notes: String(r.notes || '').slice(0, 500),
  };
}

module.exports = { roomFromImage, setApiKey, hasKey };
