/** Consume a basic setup link before the menu handles other links. A missing or unknown
 *  choice leaves that part of the duel alone. Other destinations take precedence. */
export function takeBasicLink(url) {
  const q = url.searchParams;
  if (!q.has('side') && !q.has('level')) return null;
  const side = q.get('side')?.toLowerCase(), level = q.get('level');
  q.delete('side');
  q.delete('level');
  if (['vs', 'plan', 'spar', 'room', 'join', 'online', 'tutorial', 'bench'].some(key => q.has(key))
      || url.pathname.startsWith('/r/') || url.pathname.startsWith('/vs/')) return null;
  const race = side === 'expedition' ? 'vael' : side === 'kingdom' ? 'humans' : null;
  const diff = ['1', '2', '3'].includes(level) ? Number(level) - 1 : null;
  return { race, diff };
}
