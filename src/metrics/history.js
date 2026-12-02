import { counts, ages, minutes } from './schema.js';

export const countBucket = n => counts[n >= 6 ? 3 : n >= 3 ? 2 : n >= 2 ? 1 : 0];
export const ageBucket = n => ages[n >= 31 ? 4 : n >= 8 ? 3 : n >= 2 ? 2 : n >= 1 ? 1 : 0];
export const minuteBucket = seconds => minutes[[120, 300, 600, 1200, 2400, Infinity].findIndex(end => seconds < end)];

// Six distinct UTC dates saturate the last bucket. Stop writing once it is full. Errors before
// first play use the lowest buckets without creating history or advancing the game's existing counter.
export function history(store, now, playing) {
  const today = Math.floor(now / 86400000);
  const first = store.get('firstGameDay');
  const day = today.toString(36);
  const saved = store.get('playDays') || '';
  const days = saved.split('.').filter(s => /^[0-9a-z]{1,5}$/.test(s)).slice(0, 6);
  if (playing) {
    if (!first) store.set('firstGameDay', day);
    if (days.length < 6 && !days.includes(day)) {
      days.push(day);
      store.set('playDays', days.join('.'));
    }
  }
  return { age: ageBucket(today - parseInt(first || day, 36)), days: countBucket(days.length),
    games: countBucket(Number(store.get('games'))) };
}
