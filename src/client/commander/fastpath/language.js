// The grammar consumes the whole utterance. Keep word boundaries, questions and repairs
// significant: e.g. "stop?" and "stop. Attack" must never become a pause.
const HEDGE = /\b(?:no|not|never|dont|don't|wait|maybe|perhaps|actually|instead|unless|if|might|possibly|probably|should|could|would)\b|n't\b/;

export function utterance(text) {
  if (typeof text !== 'string' || text.length > 100) {
    return { words: '', short: false, single: false, unhedged: false };
  }
  const raw = text.trim().toLowerCase().replaceAll('’', "'");
  const words = raw.replace(/[.!]$/, '').replace(/[ \t]+/g, ' ');
  const wordCount = words.split(/[ -]+/).length;
  const short = raw.length > 0 && wordCount <= 12;
  // Hyphens are accepted only inside a written count. Reject punctuation instead of
  // deleting it from names. Multi-sentence input never matches a single command.
  const single = /^[a-z0-9]+(?:[ '-][a-z0-9]+)*$/.test(words);
  return { words, short, single, unhedged: !HEDGE.test(raw) };
}

const SMALL = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = ['twenty', 'thirty', 'forty', 'fifty'];
const counts = new Map();
for (let n = 1; n <= 50; n++) {
  const ones = n % 10;
  const name = n < 20 ? SMALL[n] : TENS[Math.floor(n / 10) - 2] + (ones ? ' ' + SMALL[ones] : '');
  counts.set(name, n);
  counts.set(String(n), n);
}
export const countOf = words => counts.get(words.replace('-', ' '));
