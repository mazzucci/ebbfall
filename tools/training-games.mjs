// Access the private training namespace through the Cloudflare API.
import { pathToFileURL } from 'node:url';
import { isHash } from '../src/training/key.js';

const HELP = `Usage: node tools/training-games.mjs [list | pending | get GAME_KEY | approve HASH | revoke HASH | --help]

list      Print game keys and their metadata, one JSON object per line.
pending   Print pending hashes for comparison with the owner's fingerprint.
get       Download one game as JSON on stdout (redirect to a file to keep it).
approve   Allow uploads from the device with this full SHA-256 hash.
revoke    Remove upload access for the device with this full SHA-256 hash.

Set CF_ACCOUNT_ID and CF_API_TOKEN in the environment. Workers KV Storage Read permits
list, pending and get. Use Workers KV Storage Write for approve and revoke.`;
const namespace = '573d669bff1544758636d895ec01cacc';
const gameKey = /^game:\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z:[0-9a-f]{6}$/;

export async function run(args, env, send = fetch, print = console.log) {
  if (args[0] === '--help') return print(HELP);
  const [action = 'list', key] = args;
  const changeAccess = action === 'approve' || action === 'revoke';
  const valid = (['list', 'pending'].includes(action) && args.length <= 1)
    || (action === 'get' && args.length === 2 && gameKey.test(key))
    || (changeAccess && args.length === 2 && isHash(key.toLowerCase()));
  if (!valid) throw new Error('Invalid arguments. Run with --help.');
  const { CF_ACCOUNT_ID: account, CF_API_TOKEN: token } = env;
  if (!/^[0-9a-f]{32}$/i.test(account || '') || !token) throw new Error('Set CF_ACCOUNT_ID and CF_API_TOKEN.');
  const root = `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${namespace}/`;
  async function request(path, options = {}) {
    let response;
    try { response = await send(root + path, { ...options, headers: { Authorization: 'Bearer ' + token }, redirect: 'error' }); }
    catch { throw new Error('Could not reach the KV API.'); }
    if (!response.ok) throw new Error('KV API returned HTTP ' + response.status);
    try { return await response.json(); }
    catch { throw new Error('Invalid JSON from the KV API.'); }
  }
  if (changeAccess) {
    const path = 'values/' + encodeURIComponent('allow:' + key.toLowerCase());
    const options = action === 'approve' ? { method: 'PUT', body: '1' } : { method: 'DELETE' };
    const result = await request(path, options);
    if (!result.success) throw new Error('Could not ' + action + ' device.');
    return;
  }
  if (action === 'get') return print(JSON.stringify(await request('values/' + encodeURIComponent(key))));
  const query = new URLSearchParams({ prefix: action === 'pending' ? 'pending:' : 'game:' });
  for (;;) {
    const page = await request('keys?' + query);
    if (!page.success || !Array.isArray(page.result)) throw new Error('Could not list training keys.');
    for (const entry of page.result) print(action === 'pending' ? entry.name : JSON.stringify(entry));
    const cursor = page.result_info?.cursor;
    if (!cursor) break;
    query.set('cursor', cursor);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2), process.env).catch(error => { console.error(error.message); process.exitCode = 1; });
}
