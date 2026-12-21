// Anonymous totals only. A second start occurs once per device's local history. A later-day
// start can occur many times, so report the measurable subset of returning devices separately.
import { pathToFileURL } from 'node:url';
import { blobs } from '../site/metrics.js';

const column = field => 'blob' + (blobs.indexOf(field) + 1);
const week = "FROM ebbfall_games WHERE timestamp >= NOW() - INTERVAL '7' DAY";
const total = 'SUM(_sample_interval) AS total';
export const queries = {
  funnel: `SELECT index1 AS event, ${total} ${week} GROUP BY index1`,
  returns: `SELECT ${column('games')} AS games, ${column('age')} AS age, ${total} ${week} AND index1 = 'start' GROUP BY games, age`,
  sources: `SELECT ${column('source')} AS source, ${column('device')} AS device, ${total} ${week} AND index1 = 'start' GROUP BY source, device ORDER BY total DESC`,
  errors: `SELECT ${column('kind')} AS kind, ${column('build')} AS build, ${total} ${week} AND index1 = 'error' GROUP BY kind, build ORDER BY total DESC`,
  // Play a friend: challenges sent by when (after a game, or now), and games by mode (a challenge accepted: `challenge`).
  friends: `SELECT index1 AS event, ${column('mode')} AS mode, ${column('via')} AS via, ${total} ${week} AND index1 IN ('start', 'challenge_shared') GROUP BY event, mode, via`,
};

export async function stats(args, env, request = fetch) {
  if (args.includes('--help')) return 'Usage: node tools/stats.mjs [--help]\nLast 7 days of anonymous game counts. Set CF_ACCOUNT_ID and CF_API_TOKEN (Account Analytics Read).';
  if (args.length) throw new Error('Unknown argument. Use --help.');
  const { CF_ACCOUNT_ID: account, CF_API_TOKEN: token } = env;
  if (!account || !token) throw new Error('Set CF_ACCOUNT_ID and CF_API_TOKEN. See --help.');
  const url = 'https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(account) + '/analytics_engine/sql';
  const results = {};
  for (const [name, sql] of Object.entries(queries)) {
    const res = await request(url, { method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + token },
      body: sql + ' FORMAT JSON' });
    if (!res.ok) throw new Error(`Analytics query ${name} failed (HTTP ${res.status}).`);
    results[name] = (await res.json()).data;
  }
  const count = (rows, matches) => rows.filter(matches).reduce((n, r) => n + Number(r.total), 0);
  const events = kind => count(results.funnel, r => r.event === kind);
  const started = events('start'), ended = events('end');
  const rows = (data, a, b) => data.length ? data.map(r => `${r[a]}\t${r[b]}\t${r.total}`).join('\n') : '(none)';
  return [
    'Ebbfall · last 7 days', `Starts\t${started}`, `Ends\t${ended}`, `Hidden mid-game\t${events('left')}`,
    `Ends / starts\t${started ? (100 * ended / started).toFixed(1) + '%' : 'n/a'}`,
    `Second games\t${count(results.returns, r => r.games === '2')}`,
    `Devices whose second game was on a later day\t${count(results.returns, r => r.games === '2' && r.age !== '0')}`,
    `All later-day starts (can repeat per device)\t${count(results.returns, r => r.age !== '0')}`,
    '', 'Play a friend', `Challenges sent after a game\t${count(results.friends, r => r.event === 'challenge_shared' && r.via === 'game')}`,
    `Challenges sent before playing\t${count(results.friends, r => r.event === 'challenge_shared' && r.via === 'now')}`,
    `Challenges sent back\t${events('challenge_back')}`, `Challenge links opened\t${events('challenge_opened')}`,
    `Challenges accepted (games started)\t${count(results.friends, r => r.event === 'start' && r.mode === 'challenge')}`,
    `Online games started\t${count(results.friends, r => r.event === 'start' && r.mode === 'online')}`,
    `Rooms opened from a challenge\t${events('challenge_live')}`,
    '', 'Source\tDevice class\tStarts', rows(results.sources, 'source', 'device'),
    '', 'Error kind\tBuild\tErrors', rows(results.errors, 'kind', 'build'),
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(await stats(process.argv.slice(2), process.env)); }
  catch (e) {
    // Never echo a URL, token, response body or transport error to the terminal.
    const safe = /^(Set CF_ACCOUNT_ID|Unknown argument\.|Analytics query \w+ failed \(HTTP \d+\)\.)/.test(e.message);
    console.error(safe ? e.message : 'Could not read Analytics Engine. Check the connection and credentials.');
    process.exitCode = 1;
  }
}
