import express from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { get, run, tx } from '../db/index.js';
import { config } from '../lib/config.js';
import { randomId, encrypt } from '../lib/crypto.js';
import { issueSession, clearSession, requireAuth, SESSION_COOKIE } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { createAuthState, consumeAuthState, getAuthUrl, exchangeCode, isDemo } from '../services/googleOAuth.js';
import { provisionStudentFolder } from '../services/storage.js';
import { sendTemplate } from '../services/email.js';

export const authRouter = express.Router();

/**
 * Phase 1 - OAuth 2.0 sign-in.
 * GET /api/auth/google  -> redirect to Google's consent screen.
 * We never render a Gmail password field anywhere in this app.
 */
authRouter.get('/google', (req, res) => {
  const state = createAuthState({ returnTo: req.query.returnTo || '/portal' });
  res.redirect(getAuthUrl(state));
});

/** OAuth callback: exchange code -> tokens, upsert user, provision drive. */
authRouter.get('/google/callback', async (req, res, next) => {
  try {
    const { code, state, error } = req.query;
    if (error) return res.redirect(`${config.appUrl}/login?error=${encodeURIComponent(error)}`);
    const entry = consumeAuthState(state);
    if (!entry) return res.redirect(`${config.appUrl}/login?error=invalid_state`);
    if (!code) return res.redirect(`${config.appUrl}/login?error=missing_code`);

    const { user } = await signInWithGoogle(String(code), req);
    issueSession(req, res, user);
    res.redirect(`${config.appUrl}${entry.returnTo || '/portal'}`);
  } catch (err) {
    next(err);
  }
});

/**
 * Demo sign-in. Only enabled when no Google client is configured.
 * Mirrors the real OAuth code path exactly - same upsert, same drive
 * provisioning - it just skips the round trip to Google.
 */
authRouter.post('/demo', async (req, res, next) => {
  try {
    if (!isDemo()) return res.status(404).json({ error: 'Demo auth is disabled' });
    const { email } = z.object({ email: z.string().email() }).parse(req.body);
    const { user, profile } = await signInWithGoogle(email, req);
    issueSession(req, res, user);
    res.json({ user: publicUser(user), profileId: profile?.id ?? null });
  } catch (err) {
    next(err);
  }
});

/** Staff login (counselors/admins) - local credentials, bcrypt hashed. */
authRouter.post('/staff/login', async (req, res, next) => {
  try {
    const { email, password } = z
      .object({ email: z.string().email(), password: z.string().min(1) })
      .parse(req.body);
    const user = get('SELECT * FROM users WHERE email = ? AND auth_provider = ?', email.toLowerCase(), 'local');
    const ok = user && user.password_hash && (await bcrypt.compare(password, user.password_hash));
    if (!ok) {
      audit(req, 'auth.staff.failed', 'user', email);
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    run(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`, user.id);
    issueSession(req, res, user);
    audit({ ...req, user }, 'auth.staff.login', 'user', user.id);
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', (req, res) => {
  audit(req, 'auth.logout', 'user', req.user?.id ?? null);
  clearSession(req, res);
  res.json({ ok: true });
});

/** Current session + profile snapshot. */
authRouter.get('/me', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  const profile = get('SELECT * FROM student_profiles WHERE user_id = ?', req.user.id);
  res.json({
    user: publicUser(req.user),
    profile: profile
      ? {
          id: profile.id,
          intakeStatus: profile.intake_status,
          driveFolderUrl: profile.drive_folder_url,
        }
      : null,
  });
});

/** Revoke stored OAuth tokens without deleting the account. */
authRouter.post('/revoke-tokens', requireAuth, (req, res) => {
  run('DELETE FROM oauth_tokens WHERE user_id = ?', req.user.id);
  audit(req, 'auth.tokens.revoked', 'user', req.user.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------

/**
 * Shared sign-in path: verify with Google, upsert the CRM user, create
 * the student profile row, and fire the drive provisioning job.
 */
async function signInWithGoogle(codeOrEmail, req) {
  const { profile: gp, tokens } = await exchangeCode(codeOrEmail);

  let user = get('SELECT * FROM users WHERE google_sub = ? OR email = ?', gp.sub, gp.email);
  let isNew = false;

  if (!user) {
    isNew = true;
    const id = randomId('usr');
    run(
      `INSERT INTO users (id, email, full_name, role, auth_provider, google_sub, picture_url, last_login_at)
       VALUES (?, ?, ?, 'student', 'google', ?, ?, datetime('now'))`,
      id,
      gp.email,
      gp.name,
      gp.sub,
      gp.picture
    );
    user = get('SELECT * FROM users WHERE id = ?', id);
  } else {
    run(
      `UPDATE users SET google_sub = COALESCE(google_sub, ?), picture_url = COALESCE(?, picture_url),
                        last_login_at = datetime('now') WHERE id = ?`,
      gp.sub,
      gp.picture,
      user.id
    );
    user = get('SELECT * FROM users WHERE id = ?', user.id);
  }

  // Tokens are encrypted at rest and kept in a separate table.
  run(
    `INSERT INTO oauth_tokens (user_id, access_token_enc, refresh_token_enc, scope, expires_at, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       access_token_enc = excluded.access_token_enc,
       refresh_token_enc = COALESCE(excluded.refresh_token_enc, oauth_tokens.refresh_token_enc),
       scope = excluded.scope,
       expires_at = excluded.expires_at,
       updated_at = datetime('now')`,
    user.id,
    encrypt(tokens.access_token),
    encrypt(tokens.refresh_token),
    tokens.scope,
    tokens.expiry_date ? new Date(tokens.expiry_date).toISOString() : null
  );

  let profile = get('SELECT * FROM student_profiles WHERE user_id = ?', user.id);
  if (!profile && user.role === 'student') {
    const pid = randomId('prf');
    run('INSERT INTO student_profiles (id, user_id) VALUES (?, ?)', pid, user.id);
    profile = get('SELECT * FROM student_profiles WHERE id = ?', pid);
  }

  audit({ ...req, user }, isNew ? 'auth.oauth.register' : 'auth.oauth.login', 'user', user.id);

  // Phase 2 - automatic isolated folder provisioning on registration.
  if (profile && !profile.drive_folder_id) {
    provisionFolderInBackground(user, profile, tokens.access_token);
  }
  if (isNew) {
    sendTemplate(user.email, 'welcome', { name: user.full_name }).catch(() => {});
  }

  return { user, profile };
}

/** Fire-and-forget so sign-in latency never depends on the drive API. */
function provisionFolderInBackground(user, profile, accessToken) {
  setImmediate(async () => {
    try {
      const { folderId, folderUrl, driver } = await provisionStudentFolder({
        profileId: profile.id,
        email: user.email,
        fullName: user.full_name,
        accessToken,
      });
      run(
        `UPDATE student_profiles SET drive_folder_id=?, drive_folder_url=?, updated_at=datetime('now') WHERE id=?`,
        folderId,
        folderUrl,
        profile.id
      );
      audit({ user }, 'storage.folder.provisioned', 'profile', profile.id, { folderId, driver });
      console.log(`[storage] provisioned isolated folder ${folderId} (${driver}) for ${user.email}`);
    } catch (err) {
      console.error('[storage] provisioning failed for', user.email, err.message);
    }
  });
}

export const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  name: u.full_name,
  role: u.role,
  picture: u.picture_url,
  authProvider: u.auth_provider,
});

export { SESSION_COOKIE };
