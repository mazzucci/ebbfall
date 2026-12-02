// The relay as a Node WebSocket server (local play, a LAN or Tailscale game, the e2e tests): rooms by code over one
// endpoint. The rules are relay/room.js's; this file only moves bytes and keeps time. Usage: node relay/server.mjs
// [port] (default 8788). A client connects to ws://host:port/?room=CODE (or ?new=1 to open a room) and says hello.
// Over plain HTTP on the same port, the device test's reports (relay/bench.js, kept in memory here) and GET /version
// (relay/version.js; the build is RELAY_BUILD from the environment, or none). The rooms' limits are the Worker's
// (relay/limits.js, counted here in memory: `RoomLimits`; a room in everyone's once its first hello seats someone), for
// every address but this machine's own (the developer, the tests); a LAN or Tailscale friend counts as any address.
// One clock ticks every room here (nothing is billed by the hour on this machine; the Worker ticks a room only while its
// game runs, relay/worker.js), and a quiet room closes as the Worker's does (relay/room.js QUIET_MS: everyone told, its
// sockets closed with QUIET_CLOSE, the room gone).
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { WebSocketServer } from 'ws';
import { Room, TURN_MS, QUIET_SAY, QUIET_CLOSE } from './room.js';
import { benchRequest, BenchStore, memoryStorage } from './bench.js';
import { versionRequest } from './version.js';
import { RoomLimits, addressKey, SAY, messageBucket, MSG_CLOSE } from './limits.js';
import { newCode, parseCode, oldCode } from '../src/net/roomcode.js';

const MAX_MSG = 64 * 1024;
const ROOM_IDLE_MS = 10 * 60 * 1000; // a room with nobody in it this long is closed
const HELLO_MS = 10000; // a connection that has not said hello by then is closed

/** This machine's own address (the limits leave it be). */
const loopback = (a) => a === '::1' || /^(::ffff:)?127\./.test(a);

/** Start a relay on `port` (0: any free one). `latency`/`jitter` (ms): test knobs, a delay on everything the relay
 *  sends (in order per connection). `build`: what GET /version says it is (null: none). `free(address)`: an address
 *  (as the socket has it) the limits leave be (this machine's by default; the tests' `() => false` counts it too),
 *  `now` their clock. Returns { port, ready, close, rooms, limits }. */
export function startRelay({ port = 8788, latency = 0, jitter = 0, build = null, free = loopback, now } = {}) {
  const rooms = new Map(), limits = new RoomLimits(now);
  let seed = Date.now() >>> 0;
  const random = () => crypto.getRandomValues(new Uint32Array(1))[0]; // (as the Worker's)
  const code = () => { for (;;) { const c = newCode(random); if (!rooms.has(c)) return c; } };
  // Every connection's messages go out in order, after the test delay if any (one queue, one timer at a time).
  const flush = (ws) => {
    ws.timer = null;
    while (ws.queue.length && ws.queue[0].at <= Date.now()) {
      const m = ws.queue.shift();
      if (m.close) { ws.close(m.code, m.reason); ws.queue.length = 0; return; }
      if (ws.readyState === 1) ws.send(m.data);
    }
    if (ws.queue.length) ws.timer = setTimeout(() => flush(ws), ws.queue[0].at - Date.now());
  };
  const later = (ws, m) => {
    const at = Math.max(ws.queue.at(-1)?.at ?? 0, Date.now() + latency + Math.random() * jitter);
    ws.queue.push({ ...m, at });
    if (!ws.timer) ws.timer = setTimeout(() => flush(ws), at - Date.now());
  };
  const send = (ws, msg) => {
    const data = JSON.stringify(msg);
    if (latency || jitter) later(ws, { data });
    else if (ws.readyState === 1) ws.send(data);
  };
  const kick = (ws, code, reason) => { if (latency || jitter) later(ws, { close: true, code, reason }); else ws.close(code, reason); };
  const bench = new BenchStore(memoryStorage());
  const http = createServer(async (req, res) => {
    const body = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' ? undefined : Readable.toWeb(req);
    const headers = Object.entries(req.headers).filter(([, v]) => typeof v === 'string');
    try {
      const r = new Request(`http://${req.headers.host || 'localhost'}${req.url}`, { method: req.method, headers, body, duplex: 'half' });
      const out = versionRequest(r, build) || await benchRequest(r, { origins: '', ip: req.socket.remoteAddress || '', store: (q) => bench.fetch(q) }) || new Response('Ebbfall relay: WebSocket only', { status: 426 });
      res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(Buffer.from(await out.arrayBuffer()));
    } catch { res.writeHead(400); res.end(); }
  });
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MSG });
  http.on('error', () => {}); wss.on('error', () => {}); // (a failed listen is reported through `ready`)
  wss.on('connection', (ws, req) => {
    ws.queue = []; ws.timer = null;
    ws.on('error', () => {}); // (an oversize or broken frame: `close` follows; it must not take the server down)
    const q = new URL(req.url, 'http://x').searchParams;
    const limited = !free(req.socket.remoteAddress || ''), from = limited ? addressKey(req.socket.remoteAddress) : ''; // (this machine's own: no address, so a REMOVE bars no local tab)
    const refuse = (code, msg) => { send(ws, { t: 'error', code, msg }); kick(ws); };
    let room = null;
    if (q.get('new')) {
      const no = limited ? limits.open(from) : '';
      if (no) { refuse('limit', no); return; }
      const c = code(); room = new Room({ code: c, send, kick: (ws) => kick(ws), seed: seed++, now: Date.now() }); room.lastUsed = Date.now(); room.counted = !limited; room.sockets = new Set(); rooms.set(c, room);
    } else {
      const typed = q.get('room') || '';
      if (oldCode(typed)) { refuse('update', 'Ebbfall has an update. Tap UPDATE to get it'); return; } // (a client from before PROTO 7)
      if (limited && !limits.join(from)) { refuse('limit', SAY.minute); return; }
      room = rooms.get(parseCode(typed));
      if (!room) { if (limited) limits.miss(from); refuse('noroom', 'No room with that code'); return; }
    }
    let seated = false;
    room.sockets.add(ws);
    const silent = setTimeout(() => { if (!seated) ws.terminate(); }, HELLO_MS), take = messageBucket();
    ws.on('message', (data) => {
      if (!take()) { ws.close(MSG_CLOSE, 'Too many messages'); return; } // (a flood: the client reconnects by itself, relay/limits.js)
      let msg; try { msg = JSON.parse(data); } catch { return; }
      room.lastUsed = Date.now();
      if (!seated) {
        if (rooms.get(room.code) !== room) { send(ws, { t: 'error', code: 'noroom', msg: 'No room with that code' }); kick(ws); return; } // (closed meanwhile)
        seated = room.connect(ws, msg, from) >= 0;
        if (!seated) kick(ws);
        else if (room.counted === false) { room.counted = true; limits.seated(); } // (everyone's rooms: one somebody sat in)
        return;
      }
      room.receive(ws, msg);
    });
    ws.on('close', () => { clearTimeout(silent); clearTimeout(ws.timer); room.sockets.delete(ws); room.close(ws); room.lastUsed = Date.now(); });
  });
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [c, r] of rooms) {
      r.tick(now);
      if (r.endReason || (r.sockets.size && r.idle(now))) { // (quiet: closed, as on the Worker)
        rooms.delete(c);
        for (const ws of r.sockets) { send(ws, { t: 'error', code: 'noroom', msg: r.endReason || QUIET_SAY }); kick(ws, QUIET_CLOSE, 'Room closed'); }
      } else if (r.seats.every(s => !s.conn) && now - r.lastUsed > ROOM_IDLE_MS) rooms.delete(c);
    }
  }, TURN_MS / 4);
  const ready = new Promise((res, rej) => { http.once('listening', res); http.once('error', rej); });
  http.listen(port);
  return {
    rooms, ready, bench, limits,
    get port() { return http.address().port; },
    close: () => new Promise(res => { clearInterval(timer); for (const c of wss.clients) c.terminate(); wss.close(() => { http.close(() => res()); http.closeAllConnections(); }); }),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = startRelay({ port: Number(process.argv[2] || 8788), build: process.env.RELAY_BUILD || null });
  await r.ready;
  console.log(`Ebbfall relay on ws://localhost:${r.port}`);
}
