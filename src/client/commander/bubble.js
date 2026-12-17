// The commander's speech bubble (speech in, text out; Stelian, Dec 16): the voice's replies as one line beside the
// commander's head, fading after a few seconds; a warning bold, longer. A tap on the head shows the last few lines. The
// head (characters.js: the Strategist's or the Cube's, by the player's side) is a small frameless cutout at the bottom
// right, beside the bubble; its light shows what it is doing, drawn in code at its glow point: idle, dim, with a twinkle
// now and then; listening (the mic open), brighter, breathing, leaning toward the bubble; speaking, pulsing while a line
// shows; a warning, a quick bright flash. Its own files: bubble.css, and the elements are made here, so the HUD's markup
// is untouched.
import './bubble.css';
import { characterFor, glowBox, headState, speakMs, WARN_FLASH_MS, srcsetFor, srcFor, SIZES } from './characters.js';

/** How long a line stays (ms), a warning's, and how many lines the history keeps. */
export const SHOW_MS = 5000, WARN_MS = 8000, KEEP = 5;

// (a stand-in drawn here for a head whose image does not load: a helmeted head, in the HUD's ally color)
const FALLBACK = '<svg class="cmd-fallback" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" class="bg"/>'
  + '<path class="crest" d="M16 3.5c-1.6 2-2 3.6-1.8 5h3.6c.2-1.4-.2-3-1.8-5z"/>'
  + '<path class="helm" d="M7.5 18c0-5.6 3.8-9.6 8.5-9.6s8.5 4 8.5 9.6v3.4c0 1-.8 1.6-1.7 1.6H9.2c-.9 0-1.7-.6-1.7-1.6z"/>'
  + '<rect class="visor" x="10.5" y="15.5" width="11" height="3" rx="1.2"/>'
  + '<path class="neck" d="M11.5 23h9l1.5 5.5h-12z"/></svg>';

/** Where the site's files are (Vite's base), for the heads' images. */
const BASE = import.meta.env?.BASE_URL || '/';

export class Bubble {
  /**
   * @param {object} o
   * @param {HTMLElement} o.host where it goes (#hud: its bottom right, over the battlefield's corner)
   * @param {Function} [o.later] setTimeout's shape (tests pass their own); [o.cancel] clearTimeout's; [o.now] the clock
   */
  constructor({ host, later = (f, ms) => setTimeout(f, ms), cancel = (t) => clearTimeout(t), now = () => performance.now(), doc = document } = {}) {
    Object.assign(this, { later, cancel, now });
    this.lines = [];
    this.mood = { warnUntil: 0, speakUntil: 0, listening: false };
    const box = this.box = doc.createElement('div');
    box.id = 'cmdSay'; box.hidden = true;
    box.innerHTML = '<div class="cmd-say-row"><p id="cmdBubble" role="status" aria-live="polite"></p>'
      + '<button id="cmdPortrait" type="button" aria-expanded="false" aria-controls="cmdHistory" aria-label="Commander: recent lines" title="Recent lines" data-state="idle">'
      + `<span class="cmd-head"><img alt="" draggable="false" decoding="async" width="84" height="84" sizes="${SIZES}"><span class="cmd-glow"></span>${FALLBACK}</span></button></div>`
      + '<ol id="cmdHistory" hidden aria-label="Recent lines"></ol>';
    host.appendChild(box);
    this.portrait = box.querySelector('#cmdPortrait');
    this.head = box.querySelector('.cmd-head');
    this.img = box.querySelector('.cmd-head img');
    this.bubble = box.querySelector('#cmdBubble');
    this.history = box.querySelector('#cmdHistory');
    this.portrait.addEventListener('click', () => this.toggle());
    this.img.addEventListener('error', () => { this.head.classList.add('failed'); });
    this.img.addEventListener('load', () => { this.head.classList.remove('failed'); });
  }

  /** The player's side's character ('kingdom' or 'expedition'): its head, its light at its glow point. */
  character(people) {
    const c = characterFor(people), g = glowBox(c.head);
    this.portrait.dataset.side = people === 'expedition' ? 'expedition' : 'kingdom';
    this.portrait.setAttribute('aria-label', `${c.name}: recent lines`);
    const src = srcFor(c.head, BASE);
    // (a new head, or one that failed to load before: asked for again)
    if (this.img.getAttribute('src') !== src || this.head.classList.contains('failed')) {
      this.head.classList.remove('failed'); this.img.removeAttribute('src'); this.img.srcset = srcsetFor(c.head, BASE); this.img.src = src;
    }
    const s = this.head.style;
    s.setProperty('--glow-x', `${g.left}%`); s.setProperty('--glow-y', `${g.top}%`);
    s.setProperty('--glow-w', `${g.width}%`); s.setProperty('--glow-h', `${g.height}%`);
    s.setProperty('--light-core', c.light.core); s.setProperty('--light', c.light.body); s.setProperty('--light-glow', c.light.glow);
  }

  /** Shown at a game's start (a gentle pop-in), with no line yet. */
  show() {
    if (!this.box.hidden) return;
    this.box.hidden = false;
    this.portrait.classList.remove('pop'); void this.portrait.offsetWidth; this.portrait.classList.add('pop');
  }

  /** Show `text` (one line), kept in the history unless `keep` is false (the greeting); `warning`: bold and longer,
   *  with the head's flash. */
  say(text, { warning = false, keep = true } = {}) {
    const line = String(text ?? '').trim();
    if (!line) return;
    if (keep) this.lines = [...this.lines, { text: line, warning }].slice(-KEEP);
    this.show();
    this.bubble.textContent = line;
    this.bubble.classList.toggle('warn', warning);
    this.bubble.classList.add('show');
    this.cancel(this.timer);
    this.timer = this.later(() => this.bubble.classList.remove('show'), warning ? WARN_MS : SHOW_MS);
    if (!this.history.hidden) this.fill();
    const now = this.now();
    this.mood.speakUntil = now + speakMs(line);
    if (warning) {
      // (a warning on a warning: the flash again)
      if (this.portrait.dataset.state === 'warning') { this.portrait.dataset.state = 'speaking'; void this.portrait.offsetWidth; }
      this.mood.warnUntil = now + WARN_FLASH_MS;
    }
    this.draw();
  }

  /** The mic open (listening) or not. */
  listening(on) { this.mood.listening = !!on; this.draw(); }

  /** The head's state drawn now, and again when a speaking or a flash ends. */
  draw() {
    const now = this.now(), state = headState(this.mood, now);
    if (this.portrait.dataset.state !== state) this.portrait.dataset.state = state;
    this.cancel(this.moodTimer);
    const next = [this.mood.warnUntil, this.mood.speakUntil].filter(t => t > now);
    if (next.length) this.moodTimer = this.later(() => this.draw(), Math.min(...next) - now + 5);
  }

  /** The head's state now (tests). */
  state() { return this.portrait.dataset.state; }

  /** The history shown or hidden (the head's tap). */
  toggle(open = this.history.hidden) {
    if (open) this.fill();
    this.history.hidden = !open;
    this.portrait.setAttribute('aria-expanded', String(open));
  }

  fill() {
    this.history.replaceChildren(...this.lines.map(l => {
      const li = this.history.ownerDocument.createElement('li');
      li.textContent = l.text;
      if (l.warning) li.className = 'warn';
      return li;
    }));
  }

  /** A new game: no line, no history, the head idle; hidden until the game shows it. */
  clear() {
    this.cancel(this.timer); this.cancel(this.moodTimer);
    this.lines = [];
    this.mood = { warnUntil: 0, speakUntil: 0, listening: false };
    this.bubble.textContent = ''; this.bubble.classList.remove('show', 'warn');
    this.portrait.dataset.state = 'idle';
    this.toggle(false);
    this.box.hidden = true;
  }
}
