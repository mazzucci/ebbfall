// The commander's characters (Stelian, Dec 17): the player's side picks which. The Kingdom's is the Strategist, a wizard
// whose light is the gold crystal on his staff; the Expedition's is the Cube, whose light is its cyan lens. Each is a
// small frameless head beside the text bubble (bubble.js): one transparent cutout, with its states (idle, listening,
// speaking, a warning) drawn in code at the glow point. The cursor that plays while the commander drives is drawn in
// code in the same light (cursor-art.js).
//
// The manifest, the one place the art is named: each head's files (public/commander/<name>-<px>[@2x].webp, made at the
// sizes it is shown at: 56 px under a finger, 84 px on a desktop), its glow point (the light's centre and radius, and
// the lit shape's box, as shares of the image's side: measured on the final art, glow-points.json), and the side's light
// (its core, body and glow colors, measured on the head).

export const CHARACTERS = {
  kingdom: {
    id: 'k2-strategist', name: 'The Strategist',
    head: { file: 'commander/strategist-head', sizes: [56, 84], glow: { x: 0.8814, y: 0.5461, r: 0.0791, box: [0.7996, 0.4121, 0.9527, 0.6475] } },
    light: { core: '#fffbe6', body: '#ffd866', glow: 'rgba(255, 216, 102, .6)' },
  },
  expedition: {
    id: 'e3-cube', name: 'The Cube',
    head: { file: 'commander/cube-head', sizes: [56, 84], glow: { x: 0.4355, y: 0.6282, r: 0.1026, box: [0.3254, 0.5188, 0.5383, 0.73] } },
    light: { core: '#d6ffff', body: '#45f8fc', glow: 'rgba(69, 248, 252, .6)' },
  },
};

/** The character for a people ('kingdom' or 'expedition'; the Kingdom's for anything else). */
export const characterFor = (people) => CHARACTERS[people] ?? CHARACTERS.kingdom;

/** A head's files as an image's `srcset` (each size and its @2x, by width) under `base` (the site's root). */
export const srcsetFor = (head, base = '/') => head.sizes
  .flatMap(px => [`${base}${head.file}-${px}.webp ${px}w`, `${base}${head.file}-${px}@2x.webp ${px * 2}w`]).join(', ');
/** The smallest file, the image's `src` (a browser that ignores `srcset`). */
export const srcFor = (head, base = '/') => `${base}${head.file}-${head.sizes[0]}.webp`;
/** Which width the image is shown at (its `sizes`): 56 px under a finger, else 84 px. */
export const SIZES = '(pointer: coarse) 56px, 84px';

/** A head's glow as shares of its box (%): the lit shape's ellipse (its box, centred on the light). */
export function glowBox(head) {
  const g = head.glow, [l, t, r, b] = g.box ?? [g.x - g.r, g.y - g.r, g.x + g.r, g.y + g.r];
  return { left: g.x * 100, top: g.y * 100, width: (r - l) * 100, height: (b - t) * 100 };
}

/** The first game's greeting, in the player's language (Romanian where the browser's first language is). */
export const GREETING = { en: 'Tap the mic and give me your orders', ro: 'Apasă pe microfon și dă-mi ordinele' };
export const greetingFor = (languages = []) => (/^ro\b/i.test(String(languages[0] ?? '')) ? GREETING.ro : GREETING.en);

/** The head's state now: a warning's flash first, then speaking, then listening (the mic open), else idle. */
export function headState({ warnUntil = 0, speakUntil = 0, listening = false }, now) {
  if (now < warnUntil) return 'warning';
  if (now < speakUntil) return 'speaking';
  return listening ? 'listening' : 'idle';
}

/** How long the head speaks for a line of `text`: while it would take to read, a little more than a second at least. */
export const speakMs = (text) => Math.min(4000, 900 + 45 * String(text ?? '').length);
/** A warning's flash. */
export const WARN_FLASH_MS = 700;
