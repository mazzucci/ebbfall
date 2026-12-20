// The commander's settings from the Worker's environment (wrangler.toml vars and secrets; the Node server builds the
// same object): read once per request, never logged (the secrets above all).
import { TERMS_VERSION, TERMS_URL, PRIVACY_URL } from './terms.js';

/** The model while COMMANDER_MODEL is unset, per provider (OpenAI's: the lab's bake-off pick, Dec 16); the reasoning
 *  efforts each takes, and the defaults by urgency (COMMANDER_EFFORT_URGENT for start, typed, wake and handback;
 *  COMMANDER_EFFORT_BACKGROUND for each minute): the least for both, as the lab's games found best (Dec 16); Anthropic's
 *  provider takes `low` at least. */
export const DEFAULT_MODELS = { openai: 'gpt-6.1-terra', anthropic: 'claude-sonnet-5-5' };
const DEFAULT_EFFORTS = { openai: { urgent: 'none', background: 'none' }, anthropic: { urgent: 'low', background: 'low' } };
const PROVIDER_EFFORTS = { openai: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], anthropic: ['low', 'medium', 'high', 'xhigh', 'max'] };
const PROVIDERS = Object.keys(DEFAULT_MODELS);
const KEYS = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };

export const on = (v) => v !== undefined && v !== null && !['', '0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase());
// (a switch that spends money: on for exactly "on", any case, trimmed; "disabled", "1" or "yes" leave it off)
const paid = (v) => String(v ?? '').trim().toLowerCase() === 'on';
const number = (v, dflt) => { const n = Number(v); return v === undefined || v === '' || !Number.isFinite(n) || n < 0 ? dflt : n; };

// (a moment as epoch seconds, from epoch seconds or a date Date.parse reads; 0: none)
const until = (v) => { const t = /^\d+$/.test(String(v ?? '').trim()) ? Number(v) : Date.parse(v ?? '') / 1000; return Number.isFinite(t) && t > 0 ? t : 0; };

export function settings(env = {}) {
  const secret = env.COMMANDER_SECRET || '';
  const off = on(env.COMMANDER_OFF);
  const provider = PROVIDERS.includes(env.COMMANDER_PROVIDER) ? env.COMMANDER_PROVIDER : 'openai';
  const apiKey = env[KEYS[provider]] || '';
  const monthlyUsd = number(env.COMMANDER_MONTHLY_USD, 0);
  // model calls: only with the switch on, the provider's key set and a monthly cap above 0; else the mock answers (two
  // guards closed on the live site until Stelian opens them: COMMANDER_CALLS unset, COMMANDER_MONTHLY_USD 0)
  const calls = paid(env.COMMANDER_CALLS) && !!apiKey && monthlyUsd > 0;
  return {
    // COMMANDER_SECRET names the players' objects (and checks v1 cookies and nonces); COMMANDER_SESSION_KEY, once set
    // (32 characters at least: a shorter one counts as unset), signs the cookies and nonces; COMMANDER_V1_UNTIL (a date,
    // or epoch seconds) ends v1 cookies and nonces beside it (token.js)
    secret, sessionKey: String(env.COMMANDER_SESSION_KEY ?? '').length >= 32 ? String(env.COMMANDER_SESSION_KEY) : '',
    v1Until: until(env.COMMANDER_V1_UNTIL), clientId: env.COMMANDER_CLIENT_ID || '',
    termsVersion: env.COMMANDER_TERMS_VERSION || TERMS_VERSION, termsUrl: TERMS_URL, privacyUrl: PRIVACY_URL,
    daily: Math.floor(number(env.COMMANDER_DAILY_GAMES, 5)),
    monthlyUsd,
    off,
    provider, apiKey,
    model: env.COMMANDER_MODEL || DEFAULT_MODELS[provider],
    efforts: {
      urgent: PROVIDER_EFFORTS[provider].includes(env.COMMANDER_EFFORT_URGENT) ? env.COMMANDER_EFFORT_URGENT : DEFAULT_EFFORTS[provider].urgent,
      background: PROVIDER_EFFORTS[provider].includes(env.COMMANDER_EFFORT_BACKGROUND) ? env.COMMANDER_EFFORT_BACKGROUND : DEFAULT_EFFORTS[provider].background,
    },
    // who may play: "owner" (the default: turns only for the owner, owner.js) or "all"; the owner a secret
    allow: env.COMMANDER_ALLOW === 'all' ? 'all' : 'owner',
    owner: env.COMMANDER_OWNER || '',
    // whether OPTIONS shows the commander's toggle to everyone, or not at all (a client-side listing, not access: who
    // may play is `allow`)
    listed: on(env.COMMANDER_LISTED),
    // a game's timing (config's numbers for the client, and the game object's checks): the client's ping, the silence
    // after which a game is abandoned, a hidden tab's and an idle player's parking (the client's), the commander's
    // time a game, a page left's grace to come back
    timing: {
      pingS: number(env.COMMANDER_PING_S, 20), silentS: number(env.COMMANDER_SILENT_S, 60), hiddenS: number(env.COMMANDER_HIDDEN_S, 120),
      idleS: number(env.COMMANDER_IDLE_S, 600), idleGraceS: number(env.COMMANDER_IDLE_GRACE_S, 60),
      gameMaxMin: number(env.COMMANDER_GAME_MAX_MIN, 60), byeGraceS: number(env.COMMANDER_BYE_GRACE_S, 30),
    },
    // the whole feature: off with the kill switch or with no secret (no sign-in, no game)
    enabled: !off && !!secret,
    mock: !calls,
    // the voice (voice.js): always OpenAI Realtime, behind its own switch (COMMANDER_VOICE, off unless "on"), the same
    // two guards as the text model's calls and the voice's own key; a call's and a player's day's spend capped
    voice: {
      allowed: paid(env.COMMANDER_VOICE) && paid(env.COMMANDER_CALLS) && monthlyUsd > 0 && !!env.OPENAI_API_KEY,
      key: env.OPENAI_API_KEY || '',
      model: env.COMMANDER_VOICE_MODEL || 'gpt-realtime-2.1-mini',
      gameUsd: number(env.COMMANDER_VOICE_GAME_USD, 0.5),
      dayUsd: number(env.COMMANDER_VOICE_DAY_USD, 2),
      minutes: number(env.COMMANDER_VOICE_MINUTES, 30),
    },
    // Braintrust tracing (trace.js): its switch and project; the key a secret
    trace: on(env.COMMANDER_TRACE) && !!env.BRAINTRUST_API_KEY,
    traceKey: env.BRAINTRUST_API_KEY || '',
    traceProject: env.BRAINTRUST_PROJECT || '',
  };
}
