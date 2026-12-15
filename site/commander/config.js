// The commander's settings from the Worker's environment (wrangler.toml vars and secrets; the Node server builds the
// same object): read once per request, never logged (the secrets above all).
import { TERMS_VERSION, TERMS_URL } from './terms.js';

export const DEFAULT_MODEL = 'claude-sonnet-5-5';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const on = (v) => v !== undefined && v !== null && !['', '0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase());
const number = (v, dflt) => { const n = Number(v); return v === undefined || v === '' || !Number.isFinite(n) || n < 0 ? dflt : n; };

export function settings(env = {}) {
  const secret = env.COMMANDER_SECRET || '';
  const off = on(env.COMMANDER_OFF);
  return {
    secret, clientId: env.COMMANDER_CLIENT_ID || '',
    termsVersion: env.COMMANDER_TERMS_VERSION || TERMS_VERSION, termsUrl: TERMS_URL,
    daily: Math.floor(number(env.COMMANDER_DAILY_GAMES, 5)),
    monthlyUsd: number(env.COMMANDER_MONTHLY_USD, 0),
    off,
    apiKey: env.ANTHROPIC_API_KEY || '',
    model: env.COMMANDER_MODEL || DEFAULT_MODEL,
    effort: EFFORTS.includes(env.COMMANDER_EFFORT) ? env.COMMANDER_EFFORT : 'low',
    // the whole feature: off with the kill switch or with no secret (no sign-in, no game)
    enabled: !off && !!secret,
    // the mock answers while no model key is set
    mock: !env.ANTHROPIC_API_KEY,
  };
}
