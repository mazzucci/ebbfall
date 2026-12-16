// tools/staging-signin.mjs `stagingContext`, in Chromium, against two local servers: one stands in for staging, the
// other for any other host. Access's service token must reach staging on every request, the WebSocket's upgrade
// included (strict service token authentication: no Access cookie carries it), and never leave for another host: not
// a fetch, an image, a navigation or a WebSocket.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { chromium } from 'playwright-core';
import { test } from './harness.mjs';
import { stagingContext } from '../../tools/staging-signin.mjs';

const TOKEN = { 'CF-Access-Client-Id': 'test-id.access', 'CF-Access-Client-Secret': 'test-secret' };

/** A server that records every request and WebSocket upgrade (path and headers); `page` is its / when given. */
async function recorder(page) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ kind: 'http', path: req.url, headers: req.headers });
    if (page && req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page()); }
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
    res.end('ok');
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, sock, head) => {
    seen.push({ kind: 'ws', path: req.url, headers: req.headers });
    wss.handleUpgrade(req, sock, head, (ws) => ws.send('hello'));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { seen, origin: `http://127.0.0.1:${server.address().port}`, close: () => { for (const c of wss.clients) c.terminate(); server.close(); } };
}

let browser, servers = [];
after(async () => { await browser?.close(); for (const s of servers) s.close(); });

test('stagingContext: the service token on every request to staging, the WebSocket\'s upgrade too, and nothing to another host', { chromium: 'the page\'s WebSocket upgrade headers are checked in Chromium, the engine agents drive' }, async () => {
  const other = await recorder();
  const host = `localhost:${new URL(other.origin).port}`; // (another host as well as another origin)
  const staging = await recorder(() => `<!doctype html><script>
    const o = ${JSON.stringify(other.origin)}, h = ${JSON.stringify('http://' + host)};
    window.results = {};
    fetch(o + '/fetch').then(() => results.fetch = 'sent', () => results.fetch = 'blocked');
    fetch(h + '/fetch-host').then(() => results.fetchHost = 'sent', () => results.fetchHost = 'blocked');
    const img = new Image(); img.src = o + '/img.png';
    fetch('/api/own').then(r => r.text()).then(t => results.own = t);
    const own = new WebSocket('ws://' + location.host + '/api/commander/ws');
    own.onmessage = (e) => results.ownWs = e.data;
    const away = new WebSocket(o.replace('http', 'ws') + '/ws');
    away.onmessage = () => results.awayWs = 'open'; away.onclose = () => results.awayWsClosed = true;
  </script>`);
  servers = [other, staging];
  browser = await chromium.launch();
  const context = await stagingContext(browser, { origin: staging.origin, state: null, headers: TOKEN });
  const page = await context.newPage();
  await page.goto(staging.origin + '/');
  await page.waitForFunction(() => results.own === 'ok' && results.ownWs === 'hello' && results.awayWsClosed && results.fetch && results.fetchHost, null, { timeout: 15000 });
  const results = await page.evaluate(() => results);
  await page.goto(other.origin + '/navigated').catch(() => {}); // (a navigation away: stopped too)
  await new Promise(r => setTimeout(r, 300));
  await context.close();

  const carries = (r) => r.headers['cf-access-client-id'] === TOKEN['CF-Access-Client-Id'] && r.headers['cf-access-client-secret'] === TOKEN['CF-Access-Client-Secret'];
  const kinds = staging.seen.map(r => `${r.kind} ${r.path}`);
  for (const k of ['http /', 'http /api/own', 'ws /api/commander/ws']) assert.ok(kinds.includes(k), `staging saw ${k}: ${kinds.join(', ')}`);
  for (const r of staging.seen) assert.ok(carries(r), `${r.kind} ${r.path} to staging carries the service token`);
  assert.deepEqual(other.seen.map(r => `${r.kind} ${r.path}`), [], 'nothing reached the other host');
  assert.equal(results.awayWs, undefined, 'the other host\'s WebSocket never opened');
});
