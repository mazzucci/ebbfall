// The commander's mic toggle (in the game's main bundle: small): an open mic, tapped on and off, off by default each
// game, shown only when the relay's config offers voice. Its first tap loads the voice itself (voice-run.js, a chunk
// of its own) and, inside the tap, opens the game's audio and primes the <audio> the voice will play in (iPhone and iPad
// play only what a tap started). In an in-app browser (Instagram, Facebook, LinkedIn, TikTok and the like: the mic or
// WebRTC often fails there) the toggle gives way to a line to open the page in Safari or Chrome. The mic is let go on
// every way out: tapped off, the game's end, sign-out (the commander turned off), the page hidden or left, the game
// paused, the link dropped or set aside; the player taps it on again. While it is starting or on, the screen is kept
// awake (the wake lock's 'voice' reason), let go with the mic.

/** An in-app browser (a social app's own web view), by its user agent: the voice is not offered there. */
export function inAppBrowser(ua = '') {
  return /\b(Instagram|FBAN|FBAV|FB_IAB|FBIOS|LinkedInApp|TikTok|musical_ly|BytedanceWebview|Snapchat|Pinterest|Twitter|Line\/|MicroMessenger|GSA\/)/i.test(ua)
    || /; wv\)/.test(ua); // (an Android web view)
}

export const IN_APP = 'Voice needs your browser: open this page in Safari or Chrome.';

/** A tiny silent WAV as a blob: played inside the tap, it unlocks the <audio> element on iOS (the CSP allows blob:
 *  media, never data:). */
function silentWav() {
  const b = new ArrayBuffer(46), v = new DataView(b), str = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 38, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, 2, true); v.setInt16(44, 0, true);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}

/**
 * The toggle. `deps`: `{button, line, unlock(), load() -> Promise<{VoiceRun}>, runDeps() -> deps for VoiceRun,
 * refuse() -> why a tap cannot start it now (paused, no link) or '', wake: {set(reason, on)}, userAgent}`. Returns
 * `{show(on, voice), stop(why), hangUp(why), reset(), on(), shown()}`.
 */
export function micToggle(deps) {
  const { button, line } = deps;
  let offered = false, run = null, loading = null, audioEl = null, state = 'off';
  const inApp = inAppBrowser(deps.userAgent ?? navigator.userAgent);
  const say = (text) => { line.textContent = text; line.hidden = !text; };
  const draw = (s) => {
    state = s;
    deps.wake?.set('voice', s !== 'off');
    deps.onState?.(s); // (the commander's head listens while it is live)
    button.classList.toggle('live', s === 'live');
    button.classList.toggle('starting', s === 'starting');
    button.setAttribute('aria-pressed', String(s !== 'off'));
    const label = s === 'live' ? 'Mic on: the commander is listening. Tap to turn it off.' : s === 'starting' ? 'Mic starting…' : 'Mic off. Tap to talk to the commander.';
    button.setAttribute('aria-label', label); button.title = label;
    const t = button.querySelector('span'); if (t) t.textContent = s === 'live' ? 'LIVE' : s === 'starting' ? '…' : 'MIC';
  };
  const ui = { state: draw, line: say };

  async function tap() {
    // (a tap while on or starting turns it off; while the voice code still loads, the start is dropped once it has)
    if (state !== 'off') { if (run) run.stop(); else draw('off'); return; }
    const no = deps.refuse?.() ?? '';
    if (no) { say(no); return; }
    // (inside the tap: the game's audio opened, the voice's <audio> unlocked)
    deps.unlock();
    if (!audioEl) {
      audioEl = new Audio(); audioEl.autoplay = true; audioEl.setAttribute('playsinline', '');
      const url = silentWav(); audioEl.src = url;
      // (once played, its source let go: the voice's stream takes the element, and nothing ever reloads a revoked URL)
      const done = () => { try { audioEl.pause(); audioEl.removeAttribute('src'); audioEl.load(); } catch { /* none */ } URL.revokeObjectURL(url); };
      Promise.resolve(audioEl.play()).then(done, done);
    }
    draw('starting'); say('');
    try {
      loading ??= deps.load();
      const { VoiceRun } = await loading;
      if (state !== 'starting') return; // (stopped while loading)
      run ??= new VoiceRun({ ...deps.runDeps(), ui, audioEl });
      await run.start();
    } catch {
      loading = null;
      draw('off'); say('Voice could not load: check your connection and try again.');
    }
  }
  button.addEventListener('click', tap);
  draw('off');

  return {
    /** The commander runs in a game (`on`) where voice is offered (`voice`), or not. */
    show(on, voice) {
      offered = on && voice;
      button.hidden = !offered || inApp;
      if (!offered) { this.stop(); say(''); return; }
      if (inApp) say(IN_APP);
    },
    /** Off, the mic let go (`why`: a line to show). */
    stop(why = '') {
      if (run) run.stop(why);
      else { draw('off'); if (why) say(why); }
      if (!why && !inApp) say('');
    },
    /** Hung up for `why` (the game paused, the link dropped or set aside), only if it was on: a line to tap it on again. */
    hangUp(why) { if (state !== 'off') this.stop(why); },
    /** Whether it is starting or on. */
    on: () => state !== 'off',
    /** A new game: off, a fresh run (off by default each game). */
    reset() { run?.stop(); run = null; draw('off'); say(''); },
    shown: () => ({ offered, inApp, state, live: state === 'live', line: line.hidden ? '' : line.textContent, mic: run?.micSettings ?? null,
      lang: run?.lang ?? null, replies: run?.log ?? [] }),
  };
}
