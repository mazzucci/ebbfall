// The commander's game object: one Durable Object per player's live game (named by the player's key: a player runs one
// commander game at a time; a new game id starts afresh, the same one carries on after a reconnect), holding its
// socket through the WebSocket Hibernation API (as relay/'s rooms) and its session (session.js) with the conversation
// in storage, so the object may sleep between turns and wake with it. One session, whatever the socket: a reconnect
// (or a second tab, which closes the first with "busy") rebinds it, so a turn running meanwhile answers on the new
// socket and nothing is stored twice. The stored conversation is deleted when the game ends, when the player signs out
// or is deleted (POST https://do/close from routes.js), and two hours after its last change. The player's key and
// sign-in (its cookie's generation and expiry) ride on the socket's attachment only, never in storage beside the game,
// and are checked against the player's row before every turn. A live game may have a voice call (voice.js: POST
// https://do/voice from routes.js), hung up with the game, and checked by the same alarm while it lasts.
import { Session, MESSAGES, CLOSE } from './session.js';
import { sessionPorts } from './ports.js';
import { settings } from './config.js';
import { tracer } from './trace.js';
import { VoiceCalls, voiceAnswer } from './voice.js';
import { logLine, errorFields, who, clean } from './log.js';
import { accounts } from './registry.js';

const FORGET_MS = 2 * 3600 * 1000;
/** The heartbeat's frames, exactly as the client sends and reads them (session.js answers the same when awake). */
export const PING = '{"t":"ping"}', PONG = '{"t":"pong"}';
const pad = (i) => String(i).padStart(6, '0');
const respond = ({ status, body, headers }) => new Response(body, { status, headers });

export class CommanderGame {
  constructor(state, env) {
    this.state = state;
    this.env = env || {};
    this.session = null;
    // the client's heartbeat answered by the runtime itself, the object left asleep (a paused game sends nothing else,
    // and an idle socket is dropped on the way)
    try { if (typeof WebSocketRequestResponsePair === 'function') state.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair(PING, PONG)); } catch { /* not this runtime */ }
    this.voiceDeps = {}; // (the tests' fake OpenAI)
    this.now = () => Date.now(); // (the tests' clock)
    // the client's heartbeat answered by the runtime itself, the object left asleep (a paused game sends nothing else,
    // and an idle socket is dropped on the way)
    try { if (typeof WebSocketRequestResponsePair === 'function') state.setWebSocketAutoResponse?.(new WebSocketRequestResponsePair(PING, PONG)); } catch { /* not this runtime */ }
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
   *  `close`: the player signed out or was deleted; or `voice`: a voice call for the live game. */
  async fetch(req) {
    this.wake();
    const path = new URL(req.url).pathname;
    if (path === '/close' && req.method === 'POST') return this.closeAll();
    if (path === '/bye' && req.method === 'POST') { await this.bye((await req.json().catch(() => ({})))?.game, 'bye'); return new Response(null, { status: 204 }); }
    const key = req.headers.get('X-Commander-Player'), signIn = /^(\d+)\.(\d+)$/.exec(req.headers.get('X-Commander-Sign-In') || '');
    if (!/^[0-9a-f]{64}$/.test(key || '') || !signIn) return new Response(null, { status: 400 });
    const att = { key, g: Number(signIn[1]), e: Number(signIn[2]) };
    if (path === '/voice' && req.method === 'POST') return this.voiceCall(req, att);
    if (req.headers.get('Upgrade') !== 'websocket') return new Response(null, { status: 426 });
    for (const old of this.state.getWebSockets()) {
      try { old.send(JSON.stringify({ t: 'error', code: 'busy', message: MESSAGES.busy })); old.close(4005, 'busy'); this.closed('server:replaced', 4005, 'busy'); } catch { /* gone */ }
    }
    await this.back(); // (the player is back: no longer leaving, nor abandoned)
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    try { server.serializeAttachment(att); } catch { /* kept in memory below */ }
    this.socket = server;
    this.att = att;
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The socket's player (its attachment), after a sleep too. */
  attachment() {
    if (this.att) return this.att;
    for (const ws of this.state.getWebSockets?.() ?? []) {
      try { const a = ws.deserializeAttachment?.(); if (a?.key) return (this.att = a); } catch { /* none */ }
    }
    return null;
  }

  /** The session's ports for the socket's player (made once per player). */
  portsFor(key) {
    if (this.ports?.key === key) return this.ports.ports;
    const env = this.env, s = settings(env), storage = this.state.storage;
    this.tracer ??= tracer(s);
    const ports = sessionPorts({
      trace: this.tracer,
      auth: () => this.att ?? null,
      // (a new game: the player seen in the account registry, once a UTC day)
      seen: () => accounts(env.COMMANDER_ACCOUNTS).touch(key),
      s, player: env.COMMANDER_PLAYER.get(env.COMMANDER_PLAYER.idFromName(key)),
      budget: env.COMMANDER_BUDGET.get(env.COMMANDER_BUDGET.idFromName('global')),
      save: async (m, added) => {
        const at = (await storage.get('length')) ?? 0, puts = { meta: m, length: at + added.length, forgetAt: Date.now() + FORGET_MS };
        added.forEach((h, i) => { puts['h:' + pad(at + i)] = h; });
        await storage.put(puts);
        await this.schedule();
      },
      // (a game's end, a new game, a sign-out: the voice call hung up, everything the object stored gone)
      clear: async () => { await this.voice()?.hangup('end'); await this.wipe(); },
    });
    this.ports = { key, ports };
    return ports;
  }

  /** This instance's first event (a new one after a deploy or an eviction): a live voice call's sideband joined again
   *  at once, not at the next alarm (voice.js resume: the gap charged). Not awaited: the call's lock orders it. */
  wake() {
    this.woken ??= (async () => {
      if (this.attachment() && (await this.state.storage.get('voice'))) await this.voice()?.resume();
    })().catch(() => {});
    return this.woken;
  }

  /** The voice calls of this game, for the socket's player (null without one). */
  voice() {
    const a = this.attachment();
    if (!a) return this.voiceCalls ?? null;
    if (this.voiceCalls?.key === a.key) return this.voiceCalls;
    const env = this.env, s = settings(env), ports = this.portsFor(a.key);
    this.voiceCalls = new VoiceCalls({
      storage: this.state.storage, s, trace: this.tracer,
      player: env.COMMANDER_PLAYER.get(env.COMMANDER_PLAYER.idFromName(a.key)),
      budget: env.COMMANDER_BUDGET.get(env.COMMANDER_BUDGET.idFromName('global')),
      gate: () => ports.gate(), deps: this.voiceDeps,
    });
    this.voiceCalls.key = a.key;
    return this.voiceCalls;
  }

  /** A voice call for the live game (routes.js checked the cookie, the origin, the owner and the call guards). */
  async voiceCall(req, att) {
    const live = this.attachment();
    const meta = this.session?.meta ?? (await this.state.storage.get('meta'));
    // (the player's own game, live: its socket open now, its game not over, not left nor abandoned, its time not up)
    const open = (this.state.getWebSockets?.() ?? []).length > 0, storage = this.state.storage;
    if (!open || !live || live.key !== att.key || !meta || meta.ended || meta.maxed || (await storage.get('abandoned')) || (await storage.get('byeUntil'))) {
      return respond(voiceAnswer(409, { error: 'nogame', message: 'Start a commander game first.' }));
    }
    const sdp = await req.text();
    const out = await this.voice().start({ sdp, game: meta.setup.game, root: meta.trace?.root ?? null, people: meta.setup.people, them: meta.setup.them ?? null });
    await this.schedule();
    await this.tracer?.flush();
    return respond(out);
  }

  /** The player signed out or was deleted: the socket closed, the voice hung up, the game dropped, nothing kept. */
  async closeAll() {
    for (const ws of this.state.getWebSockets()) {
      try { ws.send(JSON.stringify({ t: 'error', code: 'auth', message: MESSAGES.auth })); ws.close(4001, 'auth'); this.closed('server:signout', 4001, 'auth'); } catch { /* gone */ }
    }
    await this.voiceCalls?.starting; // (a call being made: made first, then hung up below, never missed)
    if (await this.state.storage.get('voice')) await (this.voice() ?? this.orphan()).hangup('signout');
    await this.session?.stop();
    this.session = null;
    await this.wipe();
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
    const ports = this.portsFor(key);
    // (sent to the socket of the moment: a reconnect gets the rest of a turn running)
    const session = new Session({
      send: (m) => { try { this.socket?.send(JSON.stringify(m)); } catch { /* closed */ } },
      close: (code, reason) => {
        try { this.socket?.close(code, reason); this.closed('server:refused', code, reason); } catch { /* closed */ }
        // (the player refused, signed out or no longer the owner: no voice either)
        if (reason === 'auth' || reason === 'notopen') this.voice()?.hangup(reason).catch(() => {});
      },
      ports, state: meta ? { meta, history } : null,
    });
    this.session = session;
    return session;
  }

  async webSocketMessage(ws, data) {
    this.wake();
    try {
      const session = await this.sessionFor(ws);
      // (a frame: the game is alive; after a page left or a silence, the player is back)
      await this.state.storage.put('seenAt', this.now());
      await this.back();
      const hello = typeof data === 'string' && data.includes('"hello"');
      await session.receive(typeof data === 'string' ? data : '');
      if (hello) await this.schedule(); // (the game's checks from its hello on: silence, its time, its voice)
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
    }
    // the game's last socket closed (not an old one replaced by a newer, closing late): the voice never outlives it (a
    // page left, parked or dropped hangs it up; it starts again on the player's word), and a page leaving is a bye
    const others = (this.state.getWebSockets?.() ?? []).filter(w => w !== ws && w.readyState !== 2 && w.readyState !== 3);
    if (!others.length) {
      const meta = this.session?.meta ?? (await this.state.storage.get('meta').catch(() => null)) ?? null;
      if (await this.state.storage.get('voice')) await (this.voice() ?? this.orphan()).hangup('closed').catch(() => {});
      if (reason === 'leaving' && meta?.setup?.game) await this.bye(meta.setup.game, 'close');
    }
    await this.tracer?.flush();
    if (this.socket === ws) this.socket = null;
  }

  /** The page is leaving (its beacon, or its socket closed "leaving") for game `game`: if it is the live one, its model
   *  calls stopped and its voice hung up at once, the game kept COMMANDER_BYE_GRACE_S for a hello to resume it, then
   *  ended (the alarm). */
  async bye(game, how) {
    const storage = this.state.storage, meta = this.session?.meta ?? (await storage.get('meta')) ?? null;
    if (!meta || meta.ended || meta.setup?.game !== game || (await storage.get('byeUntil'))) return;
    await this.session?.halt();
    if (await storage.get('voice')) await (this.voice() ?? this.orphan()).hangup('leaving').catch(() => {});
    const until = this.now() + settings(this.env).timing.byeGraceS * 1000;
    await storage.put('byeUntil', until);
    for (const ws of this.state.getWebSockets?.() ?? []) { try { ws.close(1000, 'leaving'); } catch { /* gone */ } }
    this.tracer ??= tracer(settings(this.env));
    this.closed(`server:leaving:${how}`, null, 'leaving', meta);
    await this.schedule(until);
    await this.tracer?.flush();
  }

  /** The player is back (a frame or a new socket): a page left or a silence forgotten. */
  async back() {
    const storage = this.state.storage;
    if (await storage.get('byeUntil')) await storage.delete('byeUntil');
    if (await storage.get('abandoned')) await storage.delete('abandoned');
  }

  /** Nothing from the game for COMMANDER_SILENT_S (no frame, no ping): its model calls stopped, its voice hung up, its
   *  socket closed `abandoned` (4100: the client may come back, and its hello resumes the game, counted once). */
  async abandon(meta) {
    const storage = this.state.storage;
    await this.session?.halt();
    if (await storage.get('voice')) await (this.voice() ?? this.orphan()).hangup('abandoned').catch(() => {});
    await storage.put('abandoned', this.now());
    const sockets = this.state.getWebSockets?.() ?? [];
    for (const ws of sockets) {
      try { ws.send(JSON.stringify({ t: 'error', code: 'abandoned', message: MESSAGES.abandoned })); ws.close(4000 + CLOSE.abandoned, 'abandoned'); } catch { /* gone */ }
    }
    this.tracer ??= tracer(settings(this.env));
    this.closed('server:abandoned', sockets.length ? 4000 + CLOSE.abandoned : null, 'abandoned', meta);
  }

  /** The commander's time for this game is up (COMMANDER_GAME_MAX_MIN from its start): told (`maxtime`, final), its
   *  calls stopped, its voice hung up; the game marked, so a resume is refused. */
  async maxtime(meta) {
    const storage = this.state.storage;
    if (await storage.get('voice')) await (this.voice() ?? this.orphan()).hangup('maxtime').catch(() => {});
    const ws = this.state.getWebSockets?.()[0] ?? null;
    if (ws && this.attachment()) { await (await this.sessionFor(ws)).maxtime(); return; }
    // (no socket: the game marked, in memory and stored, for its resume to be refused)
    if (this.session?.meta) { await this.session.halt(); this.session.meta.maxed = true; await this.session.save([]); }
    else await storage.put('meta', { ...meta, maxed: true });
    this.tracer ??= tracer(settings(this.env));
    this.closed('server:maxtime', null, 'maxtime', meta);
  }

  /** The game's own checks, at each alarm while it is live: a page left past its grace (the game ended), its time up,
   *  a silence past COMMANDER_SILENT_S (abandoned). */
  async checkGame() {
    const storage = this.state.storage, meta = this.session?.meta ?? (await storage.get('meta')) ?? null;
    if (!meta || meta.ended) return;
    const t = settings(this.env).timing, now = this.now();
    const byeUntil = await storage.get('byeUntil');
    if (byeUntil && now >= byeUntil) {
      if (await storage.get('voice')) await (this.voice() ?? this.orphan()).hangup('leaving').catch(() => {});
      // (the page may have come back meanwhile: its socket open, or its hello forgot the bye)
      if ((await storage.get('byeUntil')) !== byeUntil || (this.state.getWebSockets?.() ?? []).some(w => w.readyState !== 3 && w.readyState !== 2)) return;
      this.tracer ??= tracer(settings(this.env));
      this.closed('server:ended', null, 'leaving', meta);
      await this.session?.stop();
      this.session = null;
      await this.wipe();
      return;
    }
    if (!meta.maxed && Number.isFinite(meta.started) && now - meta.started >= t.gameMaxMin * 60000) return this.maxtime(meta);
    if (byeUntil) return;
    if (await storage.get('abandoned')) {
      // (abandoned: no call, no voice either, whatever started since)
      if (this.session?.current || this.session?.waiting) await this.session.halt();
      if (await storage.get('voice')) await (this.voice() ?? this.orphan()).hangup('abandoned').catch(() => {});
      return;
    }
    // (the last sign of life: a frame, or a ping the runtime answered while the object slept)
    let last = (await storage.get('seenAt')) ?? meta.started ?? now;
    for (const ws of this.state.getWebSockets?.() ?? []) {
      const at = this.state.getWebSocketAutoResponseTimestamp?.(ws);
      if (at) last = Math.max(last, +at);
    }
    if (now - last >= t.silentS * 1000) await this.abandon(meta);
  }
  webSocketError(ws, error) {
    logLine('socket error', { p: who(this.att?.key), ...errorFields(error) }, 'error');
    if (this.socket === ws) this.socket = null;
  }

  /** One alarm for both: the conversation's forgetting (two hours after its last change) and a voice call's check. */
  async schedule(next = null) {
    const storage = this.state.storage, forgetAt = await storage.get('forgetAt');
    const live = (await storage.get('voice')) || (await storage.get('hangup'));
    // (a live game: its next check, a silence's length from now, or sooner for its time or a page's grace)
    const meta = this.session?.meta ?? (await storage.get('meta')) ?? null, t = settings(this.env).timing;
    const watching = meta && !meta.ended && !meta.maxed && !(await storage.get('abandoned'));
    const game = watching ? Math.min(this.now() + t.silentS * 1000, (meta.started ?? Infinity) + t.gameMaxMin * 60000) : null;
    const times = [forgetAt, next ?? (live ? Date.now() + 30000 : null), game, await storage.get('byeUntil')].filter(t => Number.isFinite(t));
    if (times.length) await storage.setAlarm(Math.min(...times));
  }

  async alarm() {
    logLine('game object alarm', { p: who(this.attachment()?.key), live: !!this.session });
    const storage = this.state.storage;
    // a voice call's check: its deadline, the switches, the player's gate, its sideband (joined again after an
    // eviction); a call whose game socket is gone (the player left) ends
    let next = null;
    if (await storage.get('voice')) next = this.attachment() ? await this.voice().tick() : await this.orphan().hangup('gone').then(() => null);
    else if (await storage.get('hangup')) next = await (this.voice() ?? this.orphan()).tick(); // (a hang-up not yet taken)
    await this.checkGame();
    if (!(await storage.get('meta')) && !(await storage.get('hangup'))) return; // (the game ended: nothing to check)
    const forgetAt = await storage.get('forgetAt');
    if (forgetAt && Date.now() >= forgetAt) {
      if (this.session?.running) await storage.put('forgetAt', Date.now() + FORGET_MS);
      else {
        if (await storage.get('voice')) await (this.voice() ?? this.orphan()).hangup('gone');
        this.session = null;
        await this.wipe();
        return;
      }
    }
    await this.schedule(next);
  }

  /** Everything stored deleted, but a hang-up OpenAI has not taken yet (a call id alone, tried again by the alarm). */
  async wipe() {
    const storage = this.state.storage, pending = await storage.get('hangup');
    await storage.deleteAll();
    if (pending) { await storage.put('hangup', pending); await this.schedule(); }
    else await storage.deleteAlarm?.();
  }

  /** A voice call's ending with no player on the object (its socket gone): OpenAI told, the budget settled. */
  orphan() {
    const env = this.env;
    return new VoiceCalls({ storage: this.state.storage, s: settings(env), trace: null, player: null,
      budget: env.COMMANDER_BUDGET.get(env.COMMANDER_BUDGET.idFromName('global')), deps: this.voiceDeps });
  }
}
