// The commander's speech bubble (speech in, text out; Stelian, Dec 16): the voice's replies as one line beside a small
// portrait under the commander's bar, fading after a few seconds; a warning bold, longer. A tap on the portrait shows
// the last few lines. The portrait is a placeholder drawn here (the real art comes later). Its own files: bubble.css,
// and the elements are made here, in #cmdBar, so the HUD's markup is untouched.
import './bubble.css';

/** How long a line stays (ms), a warning's, and how many lines the history keeps. */
export const SHOW_MS = 5000, WARN_MS = 8000, KEEP = 5;

// (a placeholder: a helmeted head with a visor and a crest, in the HUD's ally color)
const PORTRAIT = '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" class="bg"/>'
  + '<path class="crest" d="M16 3.5c-1.6 2-2 3.6-1.8 5h3.6c.2-1.4-.2-3-1.8-5z"/>'
  + '<path class="helm" d="M7.5 18c0-5.6 3.8-9.6 8.5-9.6s8.5 4 8.5 9.6v3.4c0 1-.8 1.6-1.7 1.6H9.2c-.9 0-1.7-.6-1.7-1.6z"/>'
  + '<rect class="visor" x="10.5" y="15.5" width="11" height="3" rx="1.2"/>'
  + '<path class="neck" d="M11.5 23h9l1.5 5.5h-12z"/></svg>';

export class Bubble {
  /**
   * @param {object} o
   * @param {HTMLElement} o.host where it goes (#cmdBar)
   * @param {Function} [o.later] setTimeout's shape (tests pass their own); [o.cancel] clearTimeout's
   */
  constructor({ host, later = (f, ms) => setTimeout(f, ms), cancel = (t) => clearTimeout(t), doc = document } = {}) {
    Object.assign(this, { later, cancel });
    this.lines = [];
    const box = this.box = doc.createElement('div');
    box.id = 'cmdSay'; box.hidden = true;
    box.innerHTML = '<div class="cmd-say-row"><p id="cmdBubble" role="status" aria-live="polite"></p>'
      + `<button id="cmdPortrait" type="button" aria-expanded="false" aria-controls="cmdHistory" aria-label="Commander: recent lines" title="Recent lines">${PORTRAIT}</button></div>`
      + '<ol id="cmdHistory" hidden aria-label="Recent lines"></ol>';
    host.appendChild(box);
    this.portrait = box.querySelector('#cmdPortrait');
    this.bubble = box.querySelector('#cmdBubble');
    this.history = box.querySelector('#cmdHistory');
    this.portrait.addEventListener('click', () => this.toggle());
  }

  /** Show `text` (one line), kept in the history; `warning`: bold and longer. */
  say(text, { warning = false } = {}) {
    const line = String(text ?? '').trim();
    if (!line) return;
    this.lines = [...this.lines, { text: line, warning }].slice(-KEEP);
    this.box.hidden = false;
    this.bubble.textContent = line;
    this.bubble.classList.toggle('warn', warning);
    this.bubble.classList.add('show');
    this.cancel(this.timer);
    this.timer = this.later(() => this.bubble.classList.remove('show'), warning ? WARN_MS : SHOW_MS);
    if (!this.history.hidden) this.fill();
  }

  /** The history shown or hidden (the portrait's tap). */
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

  /** A new game: no line, no history. */
  clear() {
    this.cancel(this.timer);
    this.lines = [];
    this.bubble.textContent = ''; this.bubble.classList.remove('show', 'warn');
    this.toggle(false);
    this.box.hidden = true;
  }
}
