/** The body, at most limit bytes (null past that, whatever Content-Length says). */
export async function readCapped(req, limit, { binary = false } = {}) {
  const len = Number(req.headers.get('Content-Length'));
  if (Number.isFinite(len) && len > limit) return null;
  if (!req.body) return binary ? new Uint8Array() : '';
  const reader = req.body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return binary ? all : new TextDecoder('utf-8', { fatal: true }).decode(all);
}
