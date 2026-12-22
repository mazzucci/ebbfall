// What this device remembers (localStorage, under endfall.*): the menu's choices, the sound, the record, a name for
// online play. Private browsing or a full disk only means nothing is remembered.
export const store = {
  get: (k) => { try { return localStorage.getItem('endfall.' + k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem('endfall.' + k, v); } catch { /* private mode */ } },
};

/** A name is at most this long (the relay's MAX_NAME: relay/room.js cuts a hello's name to it). */
export const MAX_NAME = 16;
/** A player's name as the relay takes it: any characters, trimmed, cut to MAX_NAME and trimmed again ('' for none or
 *  anything not a string). */
export const cleanName = (v) => (typeof v === 'string' ? v.trim().slice(0, MAX_NAME).trim() : '');
/** The multiplayer name on this device. An empty string clears it. */
export const playerName = {
  get: () => cleanName(store.get('name')),
  set: (v) => { const n = cleanName(v); store.set('name', n); return n; },
};
/** Whether this device sends its challenges without the player's first name (the share line's "Without my name",
 *  shareas.js). Off unless the player turned it on. */
export const shareAnon = {
  get: () => store.get('shareAnon') === '1',
  set: (on) => store.set('shareAnon', on ? '1' : '0'),
};
