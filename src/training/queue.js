import { KEY, QUEUE } from './key.js';

function pack(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

async function upload(send, key, body, keepalive) {
  try {
    const response = await send('/api/training/games', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/gzip' },
      body, keepalive, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    });
    return response.status === 204;
  } catch { return false; }
}

function pending(store) {
  try {
    const queue = JSON.parse(store.getItem(QUEUE));
    if (Array.isArray(queue)) return queue.filter(s => typeof s === 'string').slice(-5);
  } catch { /* An unreadable queue must not prevent recording the next game. */ }
  return [];
}

function save(store, entries) {
  if (!entries.length) { store.removeItem(QUEUE); return; }
  let queue = entries.slice(-5);
  while (queue.length) {
    try { store.setItem(QUEUE, JSON.stringify(queue)); return; }
    catch { queue = queue.slice(1); } // A phone short on space keeps the newest games that fit.
  }
  // Even the newest game is too large. The previous queue is still intact.
}

// Web Locks also serialize a reload in a second tab with a still-running upload in the first.
let previous = Promise.resolve();
export function trainingQueue(store, send, locks) {
  function run(work) {
    if (locks) return locks.request(QUEUE, work);
    previous = previous.catch(() => {}).then(work);
    return previous;
  }
  return {
    submit(key, buffer) {
      return run(async () => {
        if (store.getItem(KEY) !== key) return;
        const queue = pending(store);
        // Journal before the request so navigating away during a failed keepalive leaves it retryable.
        const entry = pack(buffer);
        save(store, [...queue, entry]);
        if (await upload(send, key, buffer, true) && store.getItem(KEY) === key) {
          save(store, queue); // A successful sixth upload leaves all five older failures retryable.
        }
      });
    },
    retry(key) {
      return run(async () => {
        const queue = pending(store);
        for (const entry of [...queue]) {
          if (store.getItem(KEY) !== key) break;
          let body;
          try { body = Uint8Array.from(atob(entry), c => c.charCodeAt(0)); }
          catch { /* Discard an unreadable entry. */ }
          // A fresh page can send a large replay with an ordinary fetch above the keepalive budget.
          if (body && !await upload(send, key, body, body.length <= 65536)) continue;
          if (store.getItem(KEY) !== key) break;
          queue.splice(queue.indexOf(entry), 1);
          save(store, queue);
        }
      });
    },
  };
}
