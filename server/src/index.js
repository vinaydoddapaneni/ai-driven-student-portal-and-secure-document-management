import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { ZodError } from 'zod';
import { config, isProd } from './lib/config.js';
import { attachUser } from './lib/auth.js';
import { authRouter } from './routes/auth.js';
import { intakeRouter } from './routes/intake.js';
import { documentsRouter } from './routes/documents.js';
import { reviewRouter } from './routes/review.js';
import { portalRouter } from './routes/portal.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const app = express();

app.set('trust proxy', 1);
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    // Helmet's default frame-ancestors:'self' stops the portal being
    // embedded in a hosted preview iframe, and its default script-src
    // blocks the built bundle's inline module preloads.
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        'frame-ancestors': ["'self'", 'https:'],
        'script-src': ["'self'", "'unsafe-inline'"],
        'connect-src': ["'self'", 'https:', 'wss:'],
        'img-src': ["'self'", 'data:', 'https:'],
      },
    },
  })
);
// Helmet also sets X-Frame-Options: SAMEORIGIN, which older browsers
// honour over frame-ancestors and would break the preview iframe.
app.use((_req, res, next) => {
  res.removeHeader('X-Frame-Options');
  next();
});
app.use(
  cors({
    origin: (origin, cb) => cb(null, true), // cookie auth is same-site; preview hosts vary
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(attachUser);

// Auth endpoints are the obvious brute-force target.
app.use(
  '/api/auth',
  rateLimit({ windowMs: 15 * 60 * 1000, max: 100, standardHeaders: true, legacyHeaders: false })
);

app.get('/api/health', (_req, res) =>
  res.json({
    ok: true,
    env: config.env,
    demoAuth: config.demoAuth,
    aiProvider: config.ai.provider,
    storageDriver: config.storage.driver,
    emailProvider: config.email.provider,
    reviewSlaHours: config.reviewSlaHours,
  })
);

app.use('/api/auth', authRouter);
app.use('/api/intake', intakeRouter);
app.use('/api/documents', documentsRouter);
app.use('/api/review', reviewRouter);
app.use('/api/portal', portalRouter);

app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint not found' }));

/**
 * Single-origin mode.
 *
 * When the client has been built, serve it from this same process so the
 * page and /api share one origin. That removes the dev proxy from the
 * path entirely - no header rewriting, no cross-site cookie, no reliance
 * on the proxy forwarding X-Forwarded-Proto. Any non-API path falls
 * through to index.html for client-side routing.
 */
const clientDist = path.resolve(__dirname, '..', '..', 'client', 'dist');
if (fs.existsSync(path.join(clientDist, 'index.html'))) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
  console.log('[api] serving built client from', clientDist);
}

// Central error handler - never leak stack traces to clients.
app.use((err, _req, res, _next) => {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: 'Validation failed',
      issues: err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: `File exceeds the ${config.storage.maxUploadMb}MB limit` });
  }
  const status = err.status || 500;
  if (status >= 500) console.error('[error]', err);
  res.status(status).json({ error: status >= 500 && isProd ? 'Internal server error' : err.message });
});

if (process.env.NODE_ENV !== 'test') {
  app.listen(config.port, '0.0.0.0', () => {
    console.log(`[api] listening on http://0.0.0.0:${config.port}`);
    console.log(
      `[api] auth=${config.demoAuth ? 'DEMO (no Google creds)' : 'Google OAuth 2.0'} | ai=${config.ai.provider} | storage=${config.storage.driver} | sla=${config.reviewSlaHours}h`
    );
  });
}
