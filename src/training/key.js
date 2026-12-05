// The bearer is the hex encoding of 32 random bytes. Fingerprints hash the bytes themselves.
export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
export const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export async function deviceHash(key) {
  if (!isHash(key)) throw new Error('Invalid device key');
  const bytes = Uint8Array.from(key.match(/../g), pair => parseInt(pair, 16));
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

export const KEY = 'endfall.training.key';
export const QUEUE = 'endfall.training.queue';
export function currentKey() {
  try {
    const key = localStorage.getItem(KEY);
    return isHash(key) ? key : null;
  } catch { return null; }
}
