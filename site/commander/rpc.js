// Calls into the commander's Durable Objects (players.js, budget.js, the game's do.js), over the object's fetch: a POST
// to https://do/<method> with the arguments as JSON, answered with the result as JSON. The Node server
// (tools/commander-server.mjs) and the tests hold the same classes in memory, with the same fetch, so one path serves
// both.

/** `method(args)` on `stub` (a Durable Object stub, or an object in memory with its fetch). */
export async function call(stub, method, args = {}) {
  const res = await stub.fetch(new Request('https://do/' + method, { method: 'POST', body: JSON.stringify(args) }));
  if (!res.ok) throw new Error(`${method}: ${res.status}`);
  return res.json();
}

/** Answer a `call` on `obj`: one of its `methods`, with the request's JSON arguments. */
export async function serve(obj, req, methods) {
  const method = new URL(req.url).pathname.slice(1);
  if (req.method !== 'POST' || !methods.includes(method)) return new Response(null, { status: 404 });
  const args = await req.json();
  return Response.json((await obj[method](args)) ?? null);
}

/** A Durable Object's storage, in memory (the Node server's and the tests'): get, put, delete, deleteAll, list,
 *  transaction, alarms. */
export function memoryStorage() {
  const data = new Map();
  let alarm = null, last = Promise.resolve();
  const storage = {
    data,
    async get(k) { return structuredClone(data.get(k)); },
    async put(k, v) { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) data.set(a, structuredClone(b)); else data.set(k, structuredClone(v)); },
    async delete(k) { return Array.isArray(k) ? k.filter(x => data.delete(x)).length : data.delete(k); },
    async deleteAll() { data.clear(); },
    async list({ prefix = '' } = {}) { return new Map([...data.keys()].filter(k => k.startsWith(prefix)).sort().map(k => [k, structuredClone(data.get(k))])); },
    transaction(fn) { last = last.then(() => fn(storage)); return last; },
    async setAlarm(t) { alarm = t; },
    async getAlarm() { return alarm; },
    async deleteAlarm() { alarm = null; },
  };
  return storage;
}
