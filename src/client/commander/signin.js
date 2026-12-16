// The commander's sign-in sheet, in the OPTIONS card in place of its list: Google's "Sign in with Google" button
// (Google Identity Services, loaded only now, never before the commander is turned on), the required 18-and-terms box,
// the optional updates box (unticked). Google's button stays locked until the required box is ticked, and the
// credential is checked again before it goes (`signinBody`). When the terms version changes, the same sheet asks again
// with an ACCEPT button instead of Google's.
import { $ } from '../ui.js';
import { signinBody } from './api.js';

export const GIS_URL = 'https://accounts.google.com/gsi/client';
let gis = null;
/** Google Identity Services, loaded once (the CSP allows exactly this script and its /gsi/ frames, styles and calls). */
function loadGis() {
  if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);
  return gis ??= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = GIS_URL; s.async = true;
    s.onload = () => (window.google?.accounts?.id ? ok(window.google.accounts.id) : fail(new Error('no google.accounts.id')));
    s.onerror = () => { gis = null; s.remove(); fail(new Error('not loaded')); };
    document.head.appendChild(s);
  });
}

/** A stand-in for Google's button against the local server: the same callback, a made-up credential. */
function fakeGis() {
  let callback = null, nonce = '';
  return {
    initialize: (o) => { callback = o.callback; nonce = o.nonce; },
    renderButton: (el) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'ib'; b.id = 'cmdFakeGoogle';
      b.textContent = 'Sign in (local test account)';
      b.addEventListener('click', () => callback?.({ credential: 'fake:' + JSON.stringify({ sub: 'local', email: 'player@example.com', name: 'Local player', nonce }) }));
      el.appendChild(b);
    },
  };
}

const SIGNIN_ERRORS = {
  0: 'Could not reach Ebbfall. Check your connection and try again.',
  400: 'The commander terms changed. Close this, reload the page and try again.',
  401: 'Google could not confirm your sign-in. Try again.',
};

/** Google's button: dark, large, a pill (our buttons' shape), at the slot's width (GIS takes 200 to 400 px). */
export const GIS_BUTTON = { type: 'standard', theme: 'filled_black', size: 'large', text: 'signin_with', shape: 'pill', logo_alignment: 'left' };
/** How long the slot waits for Google's frame to load before showing whatever is there. */
export const REVEAL_MS = 1500;

/** Show the slot's button once it is drawn: Google's renders in a frame that first comes up larger and colored, so the
 *  slot keeps its size, hidden (`visibility`), until a frame inside it has loaded, or REVEAL_MS at most. */
function reveal(slot) {
  slot.classList.add('pending');
  let done = false, mo = null, t = 0;
  const show = () => { if (done) return; done = true; mo?.disconnect(); clearTimeout(t); slot.classList.remove('pending'); };
  const watch = (f) => { if (f.dataset.cmdWatched) return; f.dataset.cmdWatched = '1'; f.addEventListener('load', show, { once: true }); };
  const frame = slot.querySelector('iframe');
  if (frame) watch(frame);
  else if (slot.querySelector('button')) { show(); return; } // (the local server's own button: nothing to wait for)
  mo = new MutationObserver(() => { const f = slot.querySelector('iframe'); if (f) watch(f); });
  mo.observe(slot, { childList: true, subtree: true });
  t = setTimeout(show, REVEAL_MS);
}

let session = null; // the sheet open now: { mode, done(player|null), timer }
/** A sign-in nonce is good for 10 minutes (the relay's `expiresIn`): a fresh one a minute before. */
const NONCE_EARLY_S = 60;

const show = (on) => {
  $('cmdSignin').hidden = !on;
  $('optionsList').hidden = on;
  $('btnOptionsClose').closest('.row').hidden = on;
};
function say(text) { const e = $('cmdSigninError'); e.textContent = text; e.hidden = !text; }
function lock() {
  const on = $('cmdAdult').checked;
  $('cmdGoogle').classList.toggle('locked', !on);
  $('cmdGoogle').setAttribute('aria-disabled', String(!on));
  $('cmdAccept').disabled = !on;
  if (on) say('');
}

/** Close the sheet (cancelled when it was still open). */
export function closeSignin() {
  if (!session) return;
  const s = session; session = null; show(false); clearTimeout(s.timer);
  s.done(null);
}

/**
 * Open the sheet: `mode` 'signin' (Google's button) or 'terms' (the terms changed: ACCEPT); `config` the relay's;
 * `api` the account calls. Resolves with the player once signed in or accepted, null if cancelled.
 */
export function openSignin(mode, config, api) {
  closeSignin();
  return new Promise((resolve) => {
    const s = session = { mode, done: resolve };
    const finish = (player) => { if (session !== s) return; session = null; show(false); clearTimeout(s.timer); resolve(player); };
    $('cmdAdult').checked = false; $('cmdUpdates').checked = false; say('');
    $('cmdSigninTitle').textContent = mode === 'terms' ? 'Commander: the terms changed' : 'Commander: sign in';
    $('cmdSigninText').textContent = mode === 'terms'
      ? 'The Terms or the Privacy notice changed. Read them, then tick the box to carry on.'
      : 'The commander plays your side in solo games while you give it orders. Sign in with Google to use it.';
    $('cmdUpdatesRow').hidden = mode === 'terms';
    // (the terms the relay asks players to accept: its own address for them, on this site)
    if (typeof config.termsUrl === 'string' && /^\/[\w\-/]*$/.test(config.termsUrl)) $('cmdTermsLink').href = '.' + config.termsUrl;
    if (typeof config.privacyUrl === 'string' && /^\/[\w\-/]*(#[\w-]+)?$/.test(config.privacyUrl)) $('cmdPrivacyLink').href = '.' + config.privacyUrl;
    $('cmdGoogle').hidden = mode === 'terms'; $('cmdAccept').hidden = mode !== 'terms';
    $('cmdGoogle').replaceChildren();
    lock(); show(true);
    $('cmdAdult').focus();
    $('cmdAccept').onclick = async () => {
      if (!$('cmdAdult').checked) { say('Tick the box: you must be 18 or older and agree to the Terms.'); return; }
      const r = await api.terms(config.termsVersion);
      if (r.ok) finish(r.data?.player ?? { termsCurrent: true });
      else say(SIGNIN_ERRORS[r.status] ?? 'That did not work. Try again later.');
    };
    if (mode === 'terms') return;
    // The relay's local server (tools/commander-server.mjs --fake-google) takes a made-up credential: on this machine
    // only, a plain button gives one and Google's script is never loaded.
    const fake = config.fakeGoogle === true && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    const gis = fake ? Promise.resolve(fakeGis()) : loadGis();
    // Google's button with a fresh single-use nonce from the relay (its ID token carries it back): at the sheet's
    // opening, again a minute before it expires, and after a failed sign-in (a nonce is good once).
    const arm = async () => {
      clearTimeout(s.timer);
      let id;
      try { id = await gis; } catch { if (session === s) say('Google sign-in could not load. Check your connection, then try again.'); return; }
      const n = await api.nonce();
      if (session !== s) return;
      if (!n.ok || typeof n.data?.nonce !== 'string') { say(SIGNIN_ERRORS[n.status] ?? 'Sign-in is not available right now. Try again later.'); return; }
      id.initialize({
        client_id: config.clientId, nonce: n.data.nonce, ux_mode: 'popup', context: 'signin', auto_select: false, itp_support: true,
        callback: async (answer) => {
          if (session !== s) return;
          const b = signinBody({ credential: answer?.credential, adult: $('cmdAdult').checked, updates: $('cmdUpdates').checked, terms: config.termsVersion });
          if (b.error) { say(b.error); return; }
          const r = await api.signin(b.body);
          if (r.ok && r.data?.player) { finish(r.data.player); return; }
          const relay = typeof r.data?.message === 'string' && r.data.message.length <= 160 ? r.data.message : '';
          say(r.data?.error === 'notopen' ? "The commander isn't open yet." : relay || (SIGNIN_ERRORS[r.status] ?? 'Sign-in failed. Try again later.'));
          arm(); // (its nonce spent or refused: a fresh one for the next try)
        },
      });
      // (the sheet's primary action: Google's button, as wide as its slot, shown once drawn)
      const slot = $('cmdGoogle');
      slot.replaceChildren();
      slot.classList.add('pending');
      const width = Math.max(200, Math.min(400, Math.floor(slot.clientWidth) || 280));
      id.renderButton(slot, { ...GIS_BUTTON, width });
      reveal(slot);
      const life = Number.isFinite(n.data.expiresIn) ? n.data.expiresIn : 600;
      s.timer = setTimeout(arm, Math.max(30, life - NONCE_EARLY_S) * 1000);
    };
    arm();
  });
}

/** Wire the sheet's own controls once. */
export function initSignin() {
  $('cmdAdult').addEventListener('change', lock);
  $('cmdSigninCancel').addEventListener('click', closeSignin);
  // (a press on the locked button: say what is missing, as the box itself is the way on)
  $('cmdGoogle').addEventListener('pointerdown', () => { if (!$('cmdAdult').checked) say('Tick the first box: you must be 18 or older and agree to the Terms.'); }, true);
}
