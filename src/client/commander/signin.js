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
  let callback = null;
  return {
    initialize: (o) => { callback = o.callback; },
    renderButton: (el) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'ib'; b.id = 'cmdFakeGoogle';
      b.textContent = 'Sign in (local test account)';
      b.addEventListener('click', () => callback?.({ credential: 'fake:' + JSON.stringify({ sub: 'local', email: 'player@example.com', name: 'Local player' }) }));
      el.appendChild(b);
    },
  };
}

const SIGNIN_ERRORS = {
  0: 'Could not reach Ebbfall. Check your connection and try again.',
  400: 'The commander terms changed. Close this, reload the page and try again.',
  401: 'Google could not confirm your sign-in. Try again.',
};

let session = null; // the sheet open now: { mode, done(player|null) }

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
  const s = session; session = null; show(false);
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
    const finish = (player) => { if (session !== s) return; session = null; show(false); resolve(player); };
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
    (fake ? Promise.resolve(fakeGis()) : loadGis()).then((id) => {
      if (session !== s) return;
      id.initialize({
        client_id: config.clientId, ux_mode: 'popup', context: 'signin', auto_select: false, itp_support: true,
        callback: async (answer) => {
          if (session !== s) return;
          const b = signinBody({ credential: answer?.credential, adult: $('cmdAdult').checked, updates: $('cmdUpdates').checked, terms: config.termsVersion });
          if (b.error) { say(b.error); return; }
          const r = await api.signin(b.body);
          if (r.ok && r.data?.player) finish(r.data.player);
          else say(r.data?.error === 'notopen' ? "The commander isn't open yet." : SIGNIN_ERRORS[r.status] ?? 'Sign-in failed. Try again later.');
        },
      });
      // (the sheet's primary action: Google's filled button, wide)
      id.renderButton($('cmdGoogle'), { type: 'standard', theme: 'filled_blue', size: 'large', text: 'signin_with', shape: 'pill', logo_alignment: 'left', width: 280 });
    }, () => { if (session === s) say('Google sign-in could not load. Check your connection, then try again.'); });
  });
}

/** Wire the sheet's own controls once. */
export function initSignin() {
  $('cmdAdult').addEventListener('change', lock);
  $('cmdSigninCancel').addEventListener('click', closeSignin);
  // (a press on the locked button: say what is missing, as the box itself is the way on)
  $('cmdGoogle').addEventListener('pointerdown', () => { if (!$('cmdAdult').checked) say('Tick the first box: you must be 18 or older and agree to the Terms.'); }, true);
}
