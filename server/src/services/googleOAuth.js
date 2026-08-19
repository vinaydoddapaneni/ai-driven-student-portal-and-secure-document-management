import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { config } from '../lib/config.js';

/**
 * Phase 1 - OAuth 2.0 workflow.
 *
 * The portal NEVER receives, transmits or stores a student's Gmail
 * password. We redirect to Google's consent screen, receive a short
 * lived authorization code, and exchange it server-side for tokens.
 * Only those scoped tokens (encrypted at rest) are ever held.
 *
 * When Google credentials are absent the module runs in demo mode and
 * mints a deterministic fake identity, so the end-to-end flow can be
 * exercised locally without leaking anything real.
 */

const client = config.google.clientId
  ? new OAuth2Client(config.google.clientId, config.google.clientSecret, config.google.redirectUri)
  : null;

// Short-lived CSRF state store (state -> expiry).
const stateStore = new Map();

export function createAuthState(extra = {}) {
  const state = crypto.randomBytes(16).toString('hex');
  stateStore.set(state, { expires: Date.now() + 10 * 60 * 1000, ...extra });
  return state;
}

export function consumeAuthState(state) {
  const entry = stateStore.get(state);
  if (!entry) return null;
  stateStore.delete(state);
  if (entry.expires < Date.now()) return null;
  return entry;
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of stateStore) if (v.expires < now) stateStore.delete(k);
}, 60_000).unref?.();

export function getAuthUrl(state) {
  if (config.demoAuth) {
    return `${config.appUrl}/auth/demo?state=${state}`;
  }
  return client.generateAuthUrl({
    access_type: 'offline', // we need a refresh token for background Drive writes
    prompt: 'consent',
    scope: config.google.scopes,
    state,
    include_granted_scopes: true,
  });
}

/**
 * Exchange the one-time authorization code for tokens and verify the
 * ID token signature against Google's public keys.
 * @returns {Promise<{profile:object, tokens:object}>}
 */
export async function exchangeCode(code) {
  if (config.demoAuth) return demoIdentity(code);

  const { tokens } = await client.getToken(code);
  const ticket = await client.verifyIdToken({
    idToken: tokens.id_token,
    audience: config.google.clientId,
  });
  const payload = ticket.getPayload();
  if (!payload?.email_verified) {
    throw Object.assign(new Error('Google account email is not verified'), { status: 400 });
  }
  return {
    profile: {
      sub: payload.sub,
      email: payload.email.toLowerCase(),
      name: payload.name || payload.email.split('@')[0],
      picture: payload.picture || null,
    },
    tokens: {
      access_token: tokens.access_token || null,
      refresh_token: tokens.refresh_token || null,
      scope: tokens.scope || config.google.scopes.join(' '),
      expiry_date: tokens.expiry_date || null,
    },
  };
}

/** Deterministic stand-in identity used only when DEMO_AUTH is on. */
function demoIdentity(seed) {
  const email = String(seed || 'demo.student@example.com').toLowerCase();
  const sub = 'demo-' + crypto.createHash('sha1').update(email).digest('hex').slice(0, 16);
  const name = email
    .split('@')[0]
    .split(/[._-]/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
  return {
    profile: { sub, email, name: name || 'Demo Student', picture: null },
    tokens: {
      access_token: 'demo-access-token',
      refresh_token: 'demo-refresh-token',
      scope: config.google.scopes.join(' '),
      expiry_date: Date.now() + 3600_000,
    },
  };
}

export const isDemo = () => config.demoAuth;
