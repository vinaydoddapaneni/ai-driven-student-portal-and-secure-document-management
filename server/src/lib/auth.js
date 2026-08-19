import jwt from 'jsonwebtoken';
import { config, isProd } from './config.js';
import { get } from '../db/index.js';
import { audit } from './audit.js';

export const SESSION_COOKIE = 'sp_session';

/**
 * Is this request reaching us over HTTPS from the browser's point of view?
 *
 * We may sit behind a dev proxy or a hosted preview that terminates TLS,
 * so the socket itself is often plain HTTP. Check, in order: Express's
 * own flag (honours `trust proxy` + X-Forwarded-Proto), the forwarded
 * header directly, then the Origin/Referer the browser sent.
 */
function isHttps(req) {
  if (req?.secure) return true;
  const xfp = req?.headers?.['x-forwarded-proto'];
  if (xfp && String(xfp).split(',')[0].trim() === 'https') return true;
  const source = req?.headers?.origin || req?.headers?.referer || '';
  return source.startsWith('https://');
}

/**
 * Cookie attributes for the current request.
 *
 * Over HTTPS we must use SameSite=None so the session survives being
 * embedded in a cross-site iframe (hosted previews, LMS embeds). That
 * combination is only legal alongside Secure, which is exactly why the
 * two flags are derived together rather than hardcoded.
 *
 * Over plain HTTP (local dev) we keep SameSite=Lax, because a Secure
 * cookie would simply be dropped on http://localhost.
 */
function cookieOptions(req) {
  // An explicit mode always wins. Header sniffing is a best-effort
  // fallback only: Vite's proxy strips X-Forwarded-Proto, and a
  // same-origin GET sends no Origin, so `auto` can disagree between the
  // login POST and the /auth/me that follows it. That disagreement is
  // what made logout leave a stale cookie behind.
  if (config.cookieMode === 'cross') {
    return { httpOnly: true, sameSite: 'none', secure: true, partitioned: true, path: '/' };
  }
  if (config.cookieMode === 'lax') {
    return { httpOnly: true, sameSite: 'lax', secure: false, path: '/' };
  }
  const https = isHttps(req) || isProd;
  return {
    httpOnly: true,
    sameSite: https ? 'none' : 'lax',
    secure: https,
    // CHIPS. Chrome blocks third-party cookies even when they are
    // SameSite=None, unless they opt into partitioned storage. The
    // cookie is then keyed to the embedding site, which is precisely
    // the isolation we want for an embedded portal.
    ...(https ? { partitioned: true } : {}),
    path: '/',
  };
}

export function issueSession(req, res, user) {
  const token = jwt.sign(
    { sub: user.id, email: user.email, role: user.role, name: user.full_name },
    config.jwtSecret,
    { expiresIn: `${config.sessionHours}h` }
  );
  res.cookie(SESSION_COOKIE, token, {
    ...cookieOptions(req),
    maxAge: config.sessionHours * 3600 * 1000,
  });
  return token;
}

// Attributes must match those used at set-time or the browser keeps the cookie.
export function clearSession(req, res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions(req));
}

/** Populates req.user when a valid session exists. Never throws. */
export function attachUser(req, _res, next) {
  const bearer = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : null;
  const token = req.cookies?.[SESSION_COOKIE] || bearer;
  if (token) {
    try {
      const claims = jwt.verify(token, config.jwtSecret);
      const user = get('SELECT * FROM users WHERE id = ?', claims.sub);
      if (user) req.user = user;
    } catch {
      /* expired or tampered token -> anonymous */
    }
  }
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  next();
}

/** Role gate. requireRole('counselor','admin') */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if (!roles.includes(req.user.role)) {
      audit(req, 'access.denied', 'route', req.originalUrl, { required: roles });
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

/**
 * Students may only ever touch their own profile. Staff may touch any.
 * Returns the profile row or sends 403/404.
 */
export function loadOwnedProfile(req, res, next) {
  const id = req.params.profileId || req.params.id;
  const profile = get('SELECT * FROM student_profiles WHERE id = ?', id);
  if (!profile) return res.status(404).json({ error: 'Profile not found' });
  const isStaff = req.user.role === 'counselor' || req.user.role === 'admin';
  if (!isStaff && profile.user_id !== req.user.id) {
    audit(req, 'access.denied', 'profile', id, { reason: 'not owner' });
    return res.status(403).json({ error: 'Insufficient permissions' });
  }
  req.profile = profile;
  next();
}
