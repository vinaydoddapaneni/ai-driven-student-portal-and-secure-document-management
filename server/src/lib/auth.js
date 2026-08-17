import jwt from 'jsonwebtoken';
import { config, isProd } from './config.js';
import { get } from '../db/index.js';
import { audit } from './audit.js';

export const SESSION_COOKIE = 'sp_session';

export function issueSession(res, user) {
  const token = jwt.sign(
    { sub: user.id, email: user.email, role: user.role, name: user.full_name },
    config.jwtSecret,
    { expiresIn: `${config.sessionHours}h` }
  );
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: config.sessionHours * 3600 * 1000,
    path: '/',
  });
  return token;
}

export function clearSession(res) {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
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
