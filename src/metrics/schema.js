import { SITE } from '../net/roomcode.js';

// Shared wire vocabulary. The worker only copies checked fields into fixed Analytics Engine columns.
export const ages = ['0', '1', '2-7', '8-30', '31+'];
export const counts = ['1', '2', '3-5', '6+'];
export const minutes = ['<2', '2-5', '5-10', '10-20', '20-40', '40+'];
export const validSource = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,16}$/.test(s);
// The AI assistants a player may come from, by the site their link or its utm_source names (ChatGPT adds chatgpt.com to
// the links it gives): one fixed word each, never the address.
const ASSISTANTS = { 'chatgpt.com': 'chatgpt', 'chat.openai.com': 'chatgpt', 'claude.ai': 'claude', 'gemini.google.com': 'gemini', 'perplexity.ai': 'perplexity', 'copilot.microsoft.com': 'copilot', 'grok.com': 'grok', 'muse.ai': 'muse', 'meta.ai': 'muse' };
export const assistant = host => (typeof host === 'string' && Object.hasOwn(ASSISTANTS, host.toLowerCase().replace(/^www\./, '')) ? ASSISTANTS[host.toLowerCase().replace(/^www\./, '')] : null);
export const ownOrigin = origin => origin === SITE || origin === 'https://www.ebbfall.com';
export const itchFrame = origin => /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.itch\.zone$/.test(origin);

// Exceptions can quote chat, a name, a URL or an entire JSON input. Only literal, known diagnostic
// prefixes survive. An unfamiliar message still counts its kind, with an empty excerpt.
// `load`: the game's module that failed (Chromium, Firefox, WebKit: their words, never the address after them), its
// WASM (wasm-bindgen's glue on a status that is not ok; each engine's on a response that is not WASM), a fetch cut off
// (the same three), Vite's preload of a stylesheet, the art, and a file of the page's own that failed
// (listeners.js `elementFailure`: fixed words by its kind, never its address).
export const elementFailures = ['Failed to load script', 'Failed to load module preload', 'Failed to load stylesheet',
  'Failed to load image', 'Failed to load media', 'Failed to load element'];
const diagnostics = {
  js: ['Cannot read properties of undefined', 'Cannot read properties of null', 'Maximum call stack size exceeded', 'Script error.'],
  wasm: ['unreachable', 'memory access out of bounds', 'Out of bounds memory access', 'index out of bounds'],
  load: ['Failed to fetch dynamically imported module', 'error loading dynamically imported module', 'Importing a module script failed',
    'failed to fetch Wasm', "Failed to execute 'compile' on 'WebAssembly'", 'WebAssembly: Response has unsupported MIME type',
    'Unexpected response MIME type', 'Failed to fetch', 'NetworkError when attempting to fetch resource', 'Load failed',
    'Unable to preload CSS', 'Game art failed to load', ...elementFailures],
  webgl: ['WebGL context lost'],
  desync: ['Out of sync'],
};
export function excerpt(kind, message) {
  if (typeof message !== 'string') return '';
  const head = message.slice(0, 120);
  return diagnostics[kind]?.find(prefix => head.startsWith(prefix)) || '';
}

const common = {
  build: s => typeof s === 'string' && /^(?:dev|[0-9a-f]{7})$/.test(s),
  input: ['touch', 'mouse'], device: ['phone', 'tablet', 'desktop'], source: validSource,
  age: ages, days: counts, games: counts,
};
const seats = n => Number.isInteger(n) && n >= 2 && n <= 8;
// A game's mode: the guided game, against the computer (`challenge`: a challenge link's game, accepted), online.
export const modes = ['tutorial', 'single', 'online', 'challenge'];
// Play a friend's challenges (src/client/challenge.js): never the link, its code or a name. challenge_shared: a link
// sent after a game (`game`) or before one (`now`, SEND NOW); challenge_back: one sent back after a challenge's game
// (CHALLENGE THEM BACK); challenge_opened: a link that opened its challenge (counted by the game on a good code, never
// by the Worker: link crawlers fetch card addresses too); challenge_live: a room opened from a challenge (PLAY THEM
// LIVE). A challenge accepted is a `start` of mode `challenge`.
const fields = {
  start: { mode: modes, size: [96, 128], seats, teams: seats,
    people: ['humans', 'vael'], computers: s => typeof s === 'string' && /^(?:[0-2][hv]){0,7}$/.test(s) },
  end: { result: ['won', 'lost', 'conceded'], minutes, mode: modes },
  left: { minutes },
  error: { kind: Object.keys(diagnostics), message: s => typeof s === 'string' && s.length <= 120 },
  challenge_shared: { via: ['game', 'now'] },
  challenge_back: {},
  challenge_opened: {},
  challenge_live: {},
};
// Fields an older copy of the game leaves out (a page still open across a deploy): `end` gained its mode in Dec 2026.
const optional = { end: ['mode'] };

export function validEvent(event) {
  if (!event || typeof event !== 'object' || typeof event.event !== 'string' || !Object.hasOwn(fields, event.event)) return false;
  const schema = { ...common, ...fields[event.event] }, skip = (optional[event.event] || []).filter(k => !Object.hasOwn(event, k));
  if (Object.keys(event).length !== Object.keys(schema).length - skip.length + 1) return false;
  for (const [key, rule] of Object.entries(schema)) {
    if (skip.includes(key)) continue;
    if (!Object.hasOwn(event, key) || !(Array.isArray(rule) ? rule.includes(event[key]) : rule(event[key]))) return false;
  }
  if (event.event === 'start') {
    const capacity = event.size === 96 ? 4 : 8;
    return event.seats <= capacity && event.teams <= event.seats && event.computers.length / 2 < event.seats;
  }
  return event.event !== 'error' || excerpt(event.kind, event.message) === event.message;
}
