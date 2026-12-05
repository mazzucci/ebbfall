import { hex, deviceHash, KEY, QUEUE, currentKey } from './key.js';

export async function setupTraining() {
  const card = document.createElement('dialog');
  card.className = 'card small training-setup';
  card.setAttribute('aria-label', 'Training recording');
  const message = document.createElement('p');
  const off = document.createElement('button'), close = document.createElement('button');
  off.textContent = 'Turn off';
  close.textContent = 'Close';
  off.className = close.className = 'ib';
  card.append(message, off, close);
  document.body.append(card);
  close.onclick = () => card.close();
  off.onclick = () => {
    localStorage.removeItem(KEY);
    localStorage.removeItem(QUEUE);
    card.close();
  };
  card.onclose = () => {
    const url = new URL(location.href);
    url.searchParams.delete('training');
    history.replaceState(history.state, '', url);
    card.remove();
  };
  try {
    // Reopening setup shows the same fingerprint, including after the PM approves it.
    const key = currentKey() || hex(crypto.getRandomValues(new Uint8Array(32)));
    localStorage.setItem(KEY, key);
    const hash = await deviceHash(key);
    const res = await fetch('/api/training/enroll', {
      method: 'POST', body: JSON.stringify({ hash }), headers: { 'Content-Type': 'application/json' },
      credentials: 'omit', referrerPolicy: 'origin', redirect: 'error',
    });
    if (res.status !== 204) throw new Error();
    message.textContent = `Training recording is on for this device. Fingerprint: ${hash.slice(0, 8)}-${hash.slice(8, 16)}`;
  } catch {
    off.hidden = !currentKey();
    message.textContent = 'Could not enroll this device. Open the setup link again to retry.';
  }
  card.showModal();
}
