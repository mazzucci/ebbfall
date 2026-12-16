// A plain browser view of a voice run, until the commander client (branch commander-client) lands: the runner sends
// the map once, then frames (units, buildings, the player's sight) ten times a second, captions (the player's words,
// the commander's), headlines, the plan, action pings and both voices' audio, over a local WebSocket; viewer.html
// draws them on a canvas and plays the audio. Serves http://127.0.0.1:<port>/ (the page) and /ws.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { loadEngine } from '../bots/game.mjs';
import { pcmToBase64 } from '../../src/client/commander/voice/pcm.js';

const PAGE = new URL('./viewer.html', import.meta.url);
const b64 = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');

export async function startViewer({ port = 8765 } = {}) {
  const clients = new Set();
  let map = null;
  const server = createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(readFileSync(PAGE));
    } else { res.writeHead(404); res.end(); }
  });
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws) => {
    clients.add(ws);
    if (map) ws.send(map);
    ws.on('close', () => clients.delete(ws));
  });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  const send = (o) => {
    const m = JSON.stringify(o);
    if (o.t === 'map') map = m;
    for (const c of clients) if (c.readyState === 1) c.send(m);
  };
  const { schema } = loadEngine();
  const U = Object.fromEntries(schema.unit.map((k, i) => [k, i])), US = schema.unit.length;
  const B = Object.fromEntries(schema.bldg.map((k, i) => [k, i])), BS = schema.bldg.length;
  const N = Object.fromEntries(schema.node.map((k, i) => [k, i])), NS = schema.node.length;
  let data = null;

  return {
    url: `http://127.0.0.1:${port}/`,
    get clients() { return clients.size; },
    send,
    /** The map, once a game exists. */
    map(g, d) {
      data = d;
      const nodes = g.nodes(), ns = [];
      for (let i = 0; i < nodes.length; i += NS) ns.push([nodes[i + N.tx], nodes[i + N.ty], nodes[i + N.s] ?? 2]);
      send({ t: 'map', w: g.mapW(), h: g.mapH(), rock: b64(g.rock()), height: b64(new Uint8Array(g.height().buffer.slice(0))),
        water: g.water(), nodes: ns });
    },
    /** A frame: units, buildings and (every few) the seat's sight. */
    frame(g, hud, withVis) {
      const u = g.units(), units = [];
      for (let i = 0; i < u.length; i += US) {
        const kind = schema.unitKinds[u[i + U.kind]];
        units.push(Math.round(u[i + U.x]), Math.round(u[i + U.y]), u[i + U.team], data?.units[kind]?.worker ? 1 : 0, Math.round(u[i + U.r] ?? 8));
      }
      const b = g.buildings(), bldgs = [];
      for (let i = 0; i < b.length; i += BS) {
        const def = data?.buildings[schema.bldgKinds[b[i + B.kind]]];
        bldgs.push(b[i + B.tx], b[i + B.ty], b[i + B.team], def?.w ?? 2, def?.h ?? 2, b[i + B.done]);
      }
      send({ t: 'frame', ...hud, units, bldgs, vis: withVis ? b64(g.vis(0)) : undefined, explored: withVis ? b64(g.explored(0)) : undefined });
    },
    audio(who, pcm, rate) { send({ t: 'audio', who, rate, data: pcmToBase64(pcm) }); },
    close() { for (const c of clients) c.terminate(); wss.close(); server.close(); },
  };
}
