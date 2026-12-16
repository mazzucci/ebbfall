// The commander's server on this machine (local dev and the e2e tests): the site Worker's /api/commander/* endpoints
// (site/commander/routes.js) and its game socket with the same session (site/commander/session.js), the players and the
// budget held in memory (the Durable Objects' own classes over a storage in memory), nothing kept after it stops. The
// dev server proxies /api/commander here (vite.config.js); the e2e harness starts one per run.
//
//   node tools/commander-server.mjs [--port 8790] [--fake-google] [--client-id ID] [--daily N] [--monthly-usd N] [--off]
//                                   [--real-model] [--allow all|owner]   (all by default here; owner: COMMANDER_OWNER from the environment)
//   npm run commander-server   (with --fake-google)
//
// --fake-google: sign-in takes a made-up credential, `fake:{"sub":"1","email":"a@example.com","name":"A","nonce":N}`
// (N from GET /api/commander/nonce, as a real sign-in's: good once, with that request's `ebn` cookie), instead of
// a Google ID token (config says `fakeGoogle: true` and, with no --client-id, the client id "fake"). Only here, only
// with this flag; the Worker always checks Google's signature. The mock answers unless --real-model is given (model
// calls on) with the provider's key in the environment (OPENAI_API_KEY, or ANTHROPIC_API_KEY with
// COMMANDER_PROVIDER=anthropic; COMMANDER_MODEL too) and --monthly-usd above 0; never together with --fake-google (npm
// run dev serves the LAN, and its proxy would let anyone there spend). No tracing here. The cookie's key is
// random per run (COMMANDER_SECRET from the environment otherwise), so a restart signs everyone out.
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { commander, socketAuth, PREFIX } from '../site/commander/routes.js';
import { settings } from '../site/commander/config.js';
import { CommanderPlayer } from '../site/commander/players.js';
import { CommanderBudget } from '../site/commander/budget.js';
import { memoryStorage } from '../site/commander/rpc.js';
import { sessionPorts } from '../site/commander/ports.js';
import { Session, LIMITS, MESSAGES, CLOSE } from '../site/commander/session.js';
import { TokenError, googleVerifier } from '../site/commander/google.js';

export const PORT = 8790;

/** The fake Google: `fake:` and the claims as JSON. */
export function fakeVerify(token) {
  if (typeof token !== 'string' || !token.startsWith('fake:')) throw new TokenError('not a fake credential');
  let c;
  try { c = JSON.parse(token.slice(5)); } catch { throw new TokenError('malformed fake credential'); }
  if (typeof c?.sub !== 'string' || !c.sub) throw new TokenError('no subject');
  return { sub: c.sub, email: String(c.email ?? ''), name: String(c.name ?? ''), nonce: String(c.nonce ?? '') };
}

/**
 * Start the server on `port` (0: any free one). `env`: the Worker's vars and secrets (merged over the defaults below).
 * `fetch`: the model's (tests). Returns `{port, ready, close, players, budget}`.
 */
export function startCommanderServer({ port = PORT, fakeGoogle = false, env: given = {}, fetch } = {}) {
  const env = {
    COMMANDER_SECRET: randomBytes(32).toString('hex'), COMMANDER_DAILY_GAMES: '5', COMMANDER_MONTHLY_USD: '0',
    COMMANDER_ALLOW: 'all', // (this machine: everyone plays; --allow owner with COMMANDER_OWNER tries the owner-only stage)
    COMMANDER_LISTED: 'on', // (this machine: the toggle listed for everyone, as the e2e expects)
    ...given,
  };
  if (fakeGoogle && !env.COMMANDER_CLIENT_ID) env.COMMANDER_CLIENT_ID = 'fake';
  // (the fake sign-in lets anyone who reaches the dev server in, the LAN included: never with paid calls, whoever starts it)
  if (fakeGoogle && !settings(env).mock) throw new Error('fake Google sign-in and real model calls do not go together');
  const s = () => settings(env);
  const players = new Map(), budget = new CommanderBudget({ storage: memoryStorage() }, env);
  const player = (key) => {
    if (!players.has(key)) players.set(key, new CommanderPlayer({ storage: memoryStorage() }));
    return players.get(key);
  };
  const google = googleVerifier({ clientId: env.COMMANDER_CLIENT_ID });
  const deps = {
    players: player, budget: () => budget,
    verify: fakeGoogle ? fakeVerify : google,
    extraConfig: fakeGoogle ? { fakeGoogle: true } : {},
  };

  const http = createServer(async (req, res) => {
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req);
    const headers = Object.entries(req.headers).filter(([, v]) => typeof v === 'string');
    try {
      const r = new Request(`http://${req.headers.host || 'localhost'}${req.url}`, { method: req.method, headers, body, duplex: 'half' });
      const out = new URL(r.url).pathname.startsWith(PREFIX) ? await commander(r, env, deps) : new Response('Not found\n', { status: 404 });
      const h = {};
      for (const [k, v] of out.headers) if (k !== 'set-cookie') h[k] = v;
      const cookies = out.headers.getSetCookie();
      if (cookies.length) h['set-cookie'] = cookies; // (each cookie its own header)
      res.writeHead(out.status, h);
      res.end(Buffer.from(await out.arrayBuffer()));
    } catch {
      res.writeHead(500); res.end();
    }
  });

  // the game sockets: one live game per player, as the Worker's game object holds it: one session that outlives its
  // sockets (a reconnect, or a second tab, which closes the first with "busy", takes it over, a turn running included),
  // its conversation kept in memory until the game ends or the player signs out
  const games = new Map(); // key -> {session, ws, kept: {meta, history}}
  const gameOf = (key) => {
    let g = games.get(key);
    if (g) return g;
    g = { ws: null, kept: null, auth: null };
    const ports = sessionPorts({
      s: s(), player: player(key), budget, fetch, auth: () => g.auth,
      save: async (meta, added) => { g.kept = { meta: structuredClone(meta), history: [...(g.kept?.history ?? []), ...structuredClone(added)] }; },
      clear: async () => { g.kept = null; },
    });
    g.session = new Session({
      send: (m) => { if (g.ws?.readyState === 1) g.ws.send(JSON.stringify(m)); },
      close: (code, reason) => g.ws?.close(code, reason), ports,
    });
    games.set(key, g);
    return g;
  };
  deps.endGame = async (key) => {
    const g = games.get(key);
    if (!g) return;
    games.delete(key);
    if (g.ws?.readyState === 1) { g.ws.send(JSON.stringify({ t: 'error', code: 'auth', message: MESSAGES.auth })); g.ws.close(4001, 'auth'); }
    await g.session.stop();
  };
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.message });
  http.on('upgrade', async (req, sock, head) => {
    if (new URL(req.url, 'http://x').pathname !== PREFIX + 'ws') { sock.destroy(); return; }
    const headers = Object.entries(req.headers).filter(([, v]) => typeof v === 'string');
    let auth;
    try { auth = await socketAuth(new Request(`http://${req.headers.host || 'localhost'}${req.url}`, { headers }), env, s(), deps); } catch { sock.destroy(); return; }
    wss.handleUpgrade(req, sock, head, (ws) => {
      ws.on('error', () => {});
      // (each refusal its own close code, as the Worker's: auth 4001, notopen 4007, terms 4008...)
      if (auth.code) { ws.send(JSON.stringify({ t: 'error', code: auth.code, message: auth.message })); ws.close(4000 + (CLOSE[auth.code] ?? CLOSE.auth), auth.code); return; }
      const g = gameOf(auth.key);
      if (g.ws && g.ws.readyState === 1) { g.ws.send(JSON.stringify({ t: 'error', code: 'busy', message: MESSAGES.busy })); g.ws.close(4005, 'busy'); }
      g.ws = ws;
      g.auth = { g: auth.g, e: auth.e }; // (this socket's sign-in, checked before every turn)
      ws.on('message', (data, binary) => { if (!binary) g.session.receive(data.toString()); });
      ws.on('close', () => { if (g.ws === ws) g.ws = null; });
    });
  });

  http.on('error', () => {});
  const ready = new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, '127.0.0.1', () => resolve(http.address().port)); // (this machine only: the fake sign-in lets anyone in)
  });
  return {
    ready, players, budget, env, games,
    get port() { return http.address()?.port; },
    close: () => new Promise(r => { for (const ws of wss.clients) ws.terminate(); wss.close(); http.close(() => r()); }),
  };
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--fake-google', '--off', '--real-model'].includes(a)) o[a.slice(2)] = true;
    else if (a.startsWith('--')) o[a.slice(2)] = argv[++i];
    else throw new Error('unknown argument ' + a);
  }
  return o;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const o = args(process.argv.slice(2));
  // (the fake sign-in lets anyone who reaches the dev server in, the LAN included: never with a paid model)
  if (o['real-model'] && o['fake-google']) { console.error('commander server: --real-model and --fake-google do not go together'); process.exit(1); }
  const env = {};
  if (process.env.COMMANDER_SECRET) env.COMMANDER_SECRET = process.env.COMMANDER_SECRET;
  if (o['client-id'] ?? process.env.COMMANDER_CLIENT_ID) env.COMMANDER_CLIENT_ID = o['client-id'] ?? process.env.COMMANDER_CLIENT_ID;
  if (o.daily !== undefined) env.COMMANDER_DAILY_GAMES = o.daily;
  if (o['monthly-usd'] !== undefined) env.COMMANDER_MONTHLY_USD = o['monthly-usd'];
  if (o.off) env.COMMANDER_OFF = '1';
  if (o.allow) env.COMMANDER_ALLOW = o.allow;
  if (process.env.COMMANDER_OWNER) env.COMMANDER_OWNER = process.env.COMMANDER_OWNER;
  for (const k of ['COMMANDER_PROVIDER', 'COMMANDER_MODEL', 'COMMANDER_EFFORT_URGENT', 'COMMANDER_EFFORT_BACKGROUND']) if (process.env[k]) env[k] = process.env[k];
  if (o['real-model']) {
    env.COMMANDER_CALLS = 'on';
    for (const k of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) if (process.env[k]) env[k] = process.env[k];
  }
  const server = startCommanderServer({ port: o.port === undefined ? PORT : Number(o.port), fakeGoogle: !!o['fake-google'], env });
  server.ready.then((port) => {
    const st = settings(server.env);
    console.log(`commander server on http://127.0.0.1:${port}${PREFIX} (${st.mock ? 'the mock' : st.model}${o['fake-google'] ? ', fake Google sign-in' : ''}${st.enabled ? '' : ', off'})`);
  }, (e) => { console.error('commander server: ' + e.message); process.exit(1); });
}
