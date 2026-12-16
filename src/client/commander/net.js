// The commander's connection as the player sees it (the dot on the driver chip, commander.js): live (green), connecting
// or reconnecting (amber, "Reconnecting…"), or refused (red, with the reason). Each refusal says its own thing, never
// "not connected"; only a real drop of the link is "Reconnecting…". Pure.

/** What a refusal shows: its short label on the chip, its detail (the relay's own words when it gave them), and the
 *  retry it allows ('reconnect': try the link again; 'here': take the game back to this tab; null: none). */
export function refusal(code, message = '') {
  const said = typeof message === 'string' && message.length > 0 && message.length <= 200 ? message : '';
  switch (code) {
    case 'limit': return { short: 'Daily limit reached', detail: said || "You've played today's commander games. More tomorrow.", retry: null };
    case 'cap': return { short: 'Commander unavailable', detail: said || "The commander is resting: this month's budget is spent.", retry: null };
    case 'off': return { short: 'Commander unavailable', detail: said || 'The commander is switched off for now.', retry: null };
    case 'auth': return { short: 'Signed out', detail: said || 'Sign in again in OPTIONS, Commander.', retry: null };
    case 'terms': return { short: 'New terms to accept', detail: said || 'The terms changed: turn the commander on in OPTIONS to read and accept them.', retry: null };
    case 'notopen': return { short: 'Not open yet', detail: said || "The commander isn't open yet.", retry: null };
    case 'busy': return { short: 'In another tab', detail: said || 'The commander is playing in another tab.', retry: 'here' };
    case 'gamelimit': return { short: "Game's turns used", detail: said || 'This game has had all its commander turns.', retry: null };
    case 'maxtime': return { short: 'Game time is up', detail: said || "The commander's time for this game is up. Start a new game to play with it again.", retry: null };
    case 'closed': return { short: "Can't reach the commander", detail: 'The commander could not be reached. Check your connection.', retry: 'reconnect' };
    default: return { short: 'Commander unavailable', detail: said || 'The commander had a problem.', retry: 'reconnect' };
  }
}

/** "2:41 PM, 3 min ago" for the last time the link was up (`at` ms, `now` ms); '' for never. */
export function lastConnected(at, now, locale) {
  if (!at) return '';
  const s = Math.max(0, Math.round((now - at) / 1000));
  const ago = s < 5 ? 'just now' : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} h ago`;
  let clock = '';
  try { clock = new Date(at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }); } catch { /* no Intl */ }
  return clock ? `${clock}, ${ago}` : ago;
}

/** The dot's state from the loop's status and the last refusal: {state: 'live'|'amber'|'red', label, detail, retry}. */
export function dotOf({ status, refused, queued = 0 }) {
  if (refused) { const r = refusal(refused.code, refused.message); return { state: 'red', label: r.short, detail: r.detail, retry: r.retry }; }
  if (status === 'live') return { state: 'live', label: '', detail: 'Connected.', retry: null };
  const waiting = queued ? ` ${queued === 1 ? 'Your order goes' : `Your ${queued} orders go`} as soon as it is back.` : '';
  if (status === 'connecting') return { state: 'amber', label: 'Connecting…', detail: `Connecting to the commander.${waiting}`, retry: null };
  if (status === 'parked') return { state: 'amber', label: 'Paused', detail: `The commander is set aside while you are away: it picks up again when you play.${waiting}`, retry: 'reconnect' };
  return { state: 'amber', label: 'Reconnecting…', detail: `The link to the commander dropped: trying again.${waiting}`, retry: 'reconnect' };
}
