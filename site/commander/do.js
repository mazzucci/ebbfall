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
import { logLine, errorFields, who, clean } from './log.js';

const FORGET_MS = 2 * 3600 * 1000;
const pad = (i) => String(i).padStart(6, '0');

export class CommanderGame {
  constructor(state, env) {
    this.state = state;
    this.env = env || {};
    this.session = null;
    // (a new instance: the first, or after a sleep, an eviction, a reset or a deploy; with the sockets it inherits)
    let sockets = 0, key = null;
    try { for (const ws of state.getWebSockets?.() ?? []) { sockets++; key ??= ws.deserializeAttachment?.()?.key ?? null; } } catch { /* none */ }
    logLine('game object up', { p: who(key), sockets });
  }

  /** One line and one trace row for a socket's close: its code and reason, who closed it (`client`, or the server's
   *  path), and the game's age and turns. */
  closed(side, code, reason, meta = this.session?.meta ?? null) {
    const att = this.att ?? null;
    const ageS = Number.isFinite(meta?.started) ? Math.round((Date.now() - meta.started) / 1000) : null, turns = meta?.turns ?? null;
    logLine('socket closed', { p: who(att?.key), side, code: Number.isInteger(code) ? code : null, reason: reason ?? '', ageS, turns });
    if (this.tracer && meta?.trace?.root) this.tracer.closed(meta.trace.root, { game: meta.setup?.game, code, reason: clean(reason, 60), side, ageS, turns });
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
      try { old.send(JSON.stringify({ t: 'error', code: 'busy', message: MESSAGES.busy })); old.close(4005, 'busy'); this.closed('server:replaced', 4005, 'busy'); } catch { /* gone */ }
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
      try { ws.send(JSON.stringify({ t: 'error', code: 'auth', message: MESSAGES.auth })); ws.close(4001, 'auth'); this.closed('server:signout', 4001, 'auth'); } catch { /* gone */ }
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
      close: (code, reason) => { try { this.socket?.close(code, reason); this.closed('server:refused', code, reason); } catch { /* closed */ } },
      ports, state: meta ? { meta, history } : null,
    });
    this.session = session;
    return session;
  }

  async webSocketMessage(ws, data) {
    try {
      const session = await this.sessionFor(ws);
      await session.receive(typeof data === 'string' ? data : '');
      await session.idle(); // (the object stays awake while a turn runs)
      await this.tracer?.flush(); // (and while its trace rows go, each within its timeouts, after the client has its answer)
    } catch (e) {
      logLine('exception', { where: 'webSocketMessage', p: who(this.att?.key), ...errorFields(e) }, 'error');
      throw e;
    }
  }

  async webSocketClose(ws, code, reason) {
    try { if (!this.att) this.att = ws.deserializeAttachment?.() ?? null; } catch { /* none */ }
    if (this.socket === ws || !this.socket) {
      // (after a sleep: the game read back for its age and turns, and a tracer made for the row)
      const meta = this.session?.meta ?? (await this.state.storage.get('meta').catch(() => null)) ?? null;
      this.tracer ??= tracer(settings(this.env));
      this.closed('client', code, reason, meta);
      await this.tracer?.flush();
    }
    if (this.socket === ws) this.socket = null;
  }
  webSocketError(ws, error) {
    logLine('socket error', { p: who(this.att?.key), ...errorFields(error) }, 'error');
    if (this.socket === ws) this.socket = null;
  }

  /** Two hours after the last change: the conversation forgotten (the session too, if the object is awake). */
  async alarm() {
    logLine('game object alarm', { p: who(this.att?.key), live: !!this.session });
    if (this.session?.running) { await this.state.storage.setAlarm(Date.now() + FORGET_MS); return; }
    this.session = null;
    await this.state.storage.deleteAll();
  }
}
