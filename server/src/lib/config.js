import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Anchor all data paths to the server package, never to process.cwd(),
// so `npm run dev -w server` and a root-level `npm run seed` agree on
// exactly one database file.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const bool = (v, d = false) => (v === undefined ? d : /^(1|true|yes|on)$/i.test(String(v)));
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: num(process.env.PORT, 4000),
  appUrl: process.env.APP_URL || 'http://localhost:5173',

  dbFile: process.env.DB_FILE || path.join(root, 'data', 'portal.db'),

  // Secrets. In production these MUST come from the environment.
  jwtSecret: process.env.JWT_SECRET || 'dev-only-jwt-secret-change-me',
  encryptionKey: process.env.ENCRYPTION_KEY || 'dev-only-encryption-key-change-me',
  sessionHours: num(process.env.SESSION_HOURS, 12),

  // ---- Phase 1: OAuth 2.0 (Google Sign-In) ----
  // We never ask a student for their Gmail password. When these are
  // unset the server runs in DEMO_AUTH mode with a mock provider so
  // the whole flow stays testable without real Google credentials.
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    redirectUri:
      process.env.GOOGLE_REDIRECT_URI || 'http://localhost:4000/api/auth/google/callback',
    scopes: (
      process.env.GOOGLE_SCOPES ||
      'openid email profile https://www.googleapis.com/auth/drive.file'
    ).split(/\s+/),
  },

  // ---- Transactional email (corporate domain, not student mailboxes) ----
  email: {
    provider: process.env.EMAIL_PROVIDER || 'console', // console | sendgrid
    apiKey: process.env.SENDGRID_API_KEY || '',
    from: process.env.EMAIL_FROM || 'no-reply@studyabroad.example.com',
    fromName: process.env.EMAIL_FROM_NAME || 'Admissions Office',
  },

  // ---- Phase 2: cloud drive provisioning ----
  storage: {
    driver: process.env.STORAGE_DRIVER || 'local', // local | gdrive
    localRoot: process.env.STORAGE_ROOT || path.join(root, 'data', 'student-drives'),
    driveParentFolderId: process.env.GDRIVE_PARENT_FOLDER_ID || '',
    maxUploadMb: num(process.env.MAX_UPLOAD_MB, 20),
    allowedMime: (
      process.env.ALLOWED_MIME ||
      'application/pdf,image/png,image/jpeg,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ).split(','),
  },

  // ---- Phase 3: AI provider ----
  // Falls back to a deterministic local heuristic engine when no key
  // is configured, so the pipeline is fully demonstrable offline.
  ai: {
    provider: process.env.AI_PROVIDER || 'heuristic', // heuristic | openai
    apiKey: process.env.OPENAI_API_KEY || '',
    model: process.env.AI_MODEL || 'gpt-4o-mini',
    baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
  },

  // ---- Phase 4: review SLA ----
  reviewSlaHours: num(process.env.REVIEW_SLA_HOURS, 48),

  demoAuth: bool(process.env.DEMO_AUTH, !process.env.GOOGLE_CLIENT_ID),

  /**
   * Cookie mode for the session.
   *
   *   auto   - Lax over plain HTTP, None+Secure+Partitioned over HTTPS.
   *   cross  - always None+Secure+Partitioned. Required when the portal
   *            is served over HTTPS and embedded in a cross-site iframe
   *            (hosted previews), because request headers alone are not
   *            a reliable signal: dev proxies drop X-Forwarded-Proto and
   *            same-origin GETs send no Origin header.
   *   lax    - always Lax. Plain-HTTP local development.
   */
  cookieMode: process.env.COOKIE_MODE || 'auto',
};

export const isProd = config.env === 'production';
