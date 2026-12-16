// The commander's game object: one Durable Object per player's live game (named by the player's key: a player runs one
// commander game at a time; a new game id starts afresh, the same one carries on after a reconnect), holding its
// socket through the WebSocket Hibernation API (as relay/'s rooms) and its session (session.js) with the conversation
// in storage, so the object may sleep between turns and wake with it. One session, whatever the socket: a reconnect
// (or a second tab, which closes the first with "busy") rebinds it, so a turn running meanwhile answers on the new
// socket and nothing is stored twice. The stored conversation is deleted when the game ends, when the player signs out
// or is deleted (POST https://do/close from routes.js), and two hours after its last change.
import { Session, MESSAGES } from './session.js';
import { sessionPorts } from './ports.js';
import { settings } from './config.js';
import { tracer } from './trace.js';

const FORGET_MS = 2 * 3600 * 1000;
/** The heartbeat's frames, exactly as the client sends and reads them (session.js answers the same when awake). */
export const PING = '{"t":"ping"}', PONG = '{"t":"pong"}';
const pad = (i) => String(i).padStart(6, '0');

export class CommanderGame {
  constructor(state, env) {
    this.state = state;
    this.env = env || {};
    this.session = null;
    // the client's heartbeat answered by the runtime itself, the object left asleep (a paused game sends nothing else,
    // and an idle socket is dropped on the way)
    try { if (typeof WebSocketRequestResponsePair === 'function') state.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair(PING, PONG)); } catch { /* not this runtime */ }
  }

  /** The upgrade, from the Worker (routes.js) once the cookie checked out: the player's key in X-Commander-Player. Or
   *  `close`: the player signed out or was deleted. */
  async fetch(req) {
    if (new URL(req.url).pathname === '/close' && req.method === 'POST') return this.closeAll();
    if (req.headers.get('Upgrade') !== 'websocket') return new Response(null, { status: 426 });
    const key = req.headers.get('X-Commander-Player'), signIn = /^(\d+)\.(\d+)$/.exec(req.headers.get('X-Commander-Sign-In') || '');
    if (!/^[0-9a-f]{64}$/.test(key || '') || !signIn) return new Response(null, { status: 400 });
    const att = { key, g: Number(signIn[1]), e: Number(signIn[2]) };
    for (const old of this.state.getWebSockets()) {
      try { old.send(JSON.stringify({ t: 'error', code: 'busy', message: MESSAGES.busy })); old.close(4005, 'busy'); } catch { /* gone */ }
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    try { server.serializeAttachment(att); } catch { /* kept in memory below */ }
    this.socket = server;
    this.att = att;
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The player signed out or was deleted: the socket closed, the game dropped, nothing kept. */
  async closeAll() {
    for (const ws of this.state.getWebSockets()) {
      try { ws.send(JSON.stringify({ t: 'error', code: 'auth', message: MESSAGES.auth })); ws.close(4001, 'auth'); } catch { /* gone */ }
    }
    await this.session?.stop();
    this.session = null;
    await this.state.storage.deleteAll();
    await this.state.storage.deleteAlarm?.();
    return Response.json(true);
  }

  /** The session (restored from storage after a sleep), its messages to socket `ws` from now on. */
  async sessionFor(ws) {
    this.socket = ws;
    try { this.att = ws.deserializeAttachment?.() ?? this.att; } catch { /* the one in memory */ }
    if (this.session) return this.session;
    const storage = this.state.storage;
    const meta = (await storage.get('meta')) ?? null;
    const history = meta ? [...(await storage.list({ prefix: 'h:' })).values()] : [];
    const key = this.att?.key;
    if (!key) throw new Error('no player on this socket');
    const env = this.env, s = settings(env);
    this.tracer = tracer(s);
    const ports = sessionPorts({
      trace: this.tracer,
      auth: () => this.att ?? null,
      s, player: env.COMMANDER_PLAYER.get(env.COMMANDER_PLAYER.idFromName(key)),
      budget: env.COMMANDER_BUDGET.get(env.COMMANDER_BUDGET.idFromName('global')),
      save: async (m, added) => {
        const at = (await storage.get('length')) ?? 0, puts = { meta: m, length: at + added.length };
        added.forEach((h, i) => { puts['h:' + pad(at + i)] = h; });
        await storage.put(puts);
        await storage.setAlarm(Date.now() + FORGET_MS);
      },
      // (a game's end, a new game, a sign-out: everything the object stored goes)
      clear: async () => { await storage.deleteAll(); await storage.deleteAlarm?.(); },
    });
    // (sent to the socket of the moment: a reconnect gets the rest of a turn running)
    const session = new Session({
      send: (m) => { try { this.socket?.send(JSON.stringify(m)); } catch { /* closed */ } },
      close: (code, reason) => { try { this.socket?.close(code, reason); } catch { /* closed */ } },
      ports, state: meta ? { meta, history } : null,
    });
    this.session = session;
    return session;
  }

  async webSocketMessage(ws, data) {
    const session = await this.sessionFor(ws);
    await session.receive(typeof data === 'string' ? data : '');
    await session.idle(); // (the object stays awake while a turn runs)
    await this.tracer?.flush(); // (and while its trace rows go, each within its timeouts, after the client has its answer)
  }

  webSocketClose(ws) { if (this.socket === ws) this.socket = null; }
  webSocketError(ws) { this.webSocketClose(ws); }

  /** Two hours after the last change: the conversation forgotten (the session too, if the object is awake). */
  async alarm() {
    if (this.session?.running) { await this.state.storage.setAlarm(Date.now() + FORGET_MS); return; }
    this.session = null;
    await this.state.storage.deleteAll();
  }
}
