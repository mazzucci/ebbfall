// Sending a link (a challenge's: share.js, friend.js; a room's: online.js): the device's share sheet where it has one
// (phones), else copied to the clipboard with a note saying so. A sheet the player closed (AbortError) does nothing
// more; a sheet that failed or was refused (no target, not allowed) copies instead.
import { note } from './note.js';

/** Copy `text`: the Clipboard API, else (an older browser, a page that is not a secure context: a LAN) a selected
 *  field's copy command. Whether it was copied. */
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* not allowed, or not there */ }
  const t = document.createElement('textarea');
  try {
    t.value = text; t.readOnly = true; t.style.position = 'fixed'; t.style.opacity = '0'; t.style.top = '0';
    document.body.append(t); t.select();
    return document.execCommand('copy');
  } catch { return false; } finally { t.remove(); }
}

/** Send `url` with `text` (and `title`, for the targets that take one): 'shared', 'copied', 'cancelled' or 'failed'. */
export async function sendLink({ title = 'Ebbfall', text, url }) {
  if (typeof navigator.share === 'function') {
    try { await navigator.share({ title, text, url }); return 'shared'; } catch (e) {
      if (e?.name === 'AbortError') return 'cancelled'; // (the sheet closed without sharing: nothing to say)
    } // (refused, or nothing to share it with: copied instead)
  }
  if (await copy(url)) { note('Link copied'); return 'copied'; }
  note("Couldn't copy the link", true);
  return 'failed';
}
