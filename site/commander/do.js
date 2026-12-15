// The commander's game object: one Durable Object per player's live game (named by the player's key: a player runs one
// commander game at a time; a new game id starts afresh, the same one carries on after a reconnect), holding its
// socket through the WebSocket Hibernation API (as relay/'s rooms) and its session (session.js) with the conversation
// in storage, so the object may sleep between turns and wake with it. A second socket for the player closes the first
// ("busy": another tab). The stored conversation is deleted when the game ends, and two hours after its last turn.
import { Session } from './session.js';
import { sessionPorts } from './ports.js';
import { settings } from './config.js';

const FORGET_MS = 2 * 3600 * 1000;
const pad = (i) => String(i).padStart(6, '0');

export class CommanderGame {
  constructor(state, env) {
    this.state = state;
    this.env = env || {};
    this.session = null;
  }

  /** The upgrade, from the Worker (routes.js) once the cookie checked out: the player's key in X-Commander-Player. */
  async fetch(req) {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response(null, { status: 426 });
    const key = req.headers.get('X-Commander-Player');
    if (!/^[0-9a-f]{64}$/.test(key || '')) return new Response(null, { status: 400 });
    await this.state.storage.put('player', key);
    for (const old of this.state.getWebSockets()) {
      try { old.send(JSON.stringify({ t: 'error', code: 'busy', message: 'The commander is playing in another tab.' })); old.close(4005, 'busy'); } catch { /* gone */ }
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    this.session = null; // (bound to the new socket on its first message)
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The session for socket `ws`, restored from storage after a sleep. */
  async sessionFor(ws) {
    if (this.session?.ws === ws) return this.session;
    const storage = this.state.storage;
    const meta = (await storage.get('meta')) ?? null;
    const history = meta ? [...(await storage.list({ prefix: 'h:' })).values()] : [];
    const env = this.env, s = settings(env), key = await storage.get('player');
    const ports = sessionPorts({
      s, player: env.COMMANDER_PLAYER.get(env.COMMANDER_PLAYER.idFromName(key)),
      budget: env.COMMANDER_BUDGET.get(env.COMMANDER_BUDGET.idFromName('global')),
      save: async (m, added) => {
        const at = (await storage.get('length')) ?? 0, puts = { meta: m, length: at + added.length };
        added.forEach((h, i) => { puts['h:' + pad(at + i)] = h; });
        await storage.put(puts);
        await storage.setAlarm(Date.now() + FORGET_MS);
      },
      clear: async () => {
        const keys = [...(await storage.list({ prefix: 'h:' })).keys()];
        for (let i = 0; i < keys.length; i += 128) await storage.delete(keys.slice(i, i + 128)); // (128 keys a call at most)
        await storage.delete(['meta', 'length']);
      },
    });
    const session = new Session({
      send: (m) => { try { ws.send(JSON.stringify(m)); } catch { /* closed */ } },
      close: (code, reason) => { try { ws.close(code, reason); } catch { /* closed */ } },
      ports, state: meta ? { meta, history } : null,
    });
    session.ws = ws;
    this.session = session;
    return session;
  }

  async webSocketMessage(ws, data) {
    const session = await this.sessionFor(ws);
    await session.receive(typeof data === 'string' ? data : '');
    await session.idle(); // (the object stays awake while a turn runs)
  }

  webSocketClose(ws) { if (this.session?.ws === ws) this.session = null; }
  webSocketError(ws) { this.webSocketClose(ws); }

  /** Two hours after the last turn: the conversation forgotten. */
  async alarm() {
    const key = await this.state.storage.get('player');
    await this.state.storage.deleteAll();
    if (key) await this.state.storage.put('player', key);
  }
}
