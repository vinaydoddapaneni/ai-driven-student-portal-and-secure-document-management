# AI-Driven Student Portal & Secure Document Management

A full-stack admissions platform that replaces the risky "email us your Gmail password
and your documents" workflow with OAuth 2.0 sign-in, per-student isolated document
storage, an AI profiling/matching engine, and a **mandatory human verification gate**
before anything reaches a student.

> **Core safety property:** no AI output is ever shown to a student. Every summary and
> university match is written to the database as `pending_verification` and is
> structurally unreachable from the student portal until a counselor clicks Approve.

---

## Quick start

```bash
npm install
npm run seed     # 32 universities + demo staff accounts
npm run dev      # API on :4000, portal on :5173
```

Open **http://localhost:5173**.

| Role | Credentials |
|---|---|
| Student | Any email via "Continue with Google" (demo mode simulates the handshake) |
| Counselor | `counselor@studyabroad.example.com` / `Counsel@12345` |
| Admin | `admin@studyabroad.example.com` / `Admin@12345` |

The app runs with **zero external credentials**. Google, SendGrid and OpenAI keys are
all optional — see [Going to production](#going-to-production).

```bash
npm test         # 12 tests covering the pipeline + access control
```

---

## Phase 1 — Security architecture & authentication

**The credential risk is eliminated, not mitigated.** There is no password field for
students anywhere in the app.

- **OAuth 2.0 (Google Sign-In)** — the student authenticates directly with Google. We
  receive a short-lived authorization code, exchange it server-side, and verify the ID
  token signature against Google's public keys. The portal never sees the password.
- **Tokens encrypted at rest** — access/refresh tokens are AES-256-GCM encrypted and
  held in a separate `oauth_tokens` table so they can be revoked independently
  (`POST /api/auth/revoke-tokens`) without deleting the account.
- **Transactional email** — all notifications route through a corporate domain via
  SendGrid (`services/email.js`). We never authenticate as, or send from, a student's
  mailbox. Every message is recorded in an `email_outbox` table.
- **Central CRM database** — personal data lives in one access-controlled store
  (`server/data/portal.db`), never on personal drives or spreadsheets. The whole `data/`
  directory is gitignored.
- **Defence in depth** — httpOnly/SameSite session cookies, Helmet, rate-limited auth
  routes, bcrypt (cost 12) for staff, Zod validation on every input, an append-only
  `audit_log`, and role gates on every route.

Staff use local bcrypt credentials because they are employees on a corporate identity,
not students whose personal mailboxes we are trying to keep out of scope.

## Phase 2 — Intake forms & secure document storage

- **Interactive intake form** captures college attended, GPA (auto-normalised across
  /4, /10 and /100 scales), IELTS/TOEFL/GRE/GMAT, work experience, education gap years
  **and the reason for them**, learning accomplishments, and course/country preferences.
  Interview notes are staff-authored and never serialised to a student response.
- **Automated drive provisioning** — a background job fires on registration and creates
  one **isolated folder per student**, pre-partitioned into `transcripts/`,
  `semester-marksheets/`, `identity/`, `essays/` and `other/`. It is idempotent and
  runs off the request path, so sign-in latency never depends on the Drive API.
- **Direct-save uploads** — files stream into the student's own folder only. There is
  no shared staging area to mis-sort out of. Uploads are MIME-allowlisted, size-capped,
  SHA-256 checksummed, and written `0600` inside `0700` folders. Path traversal is
  blocked by an explicit `safeJoin` boundary check.

Storage is driver-based: `local` (default) or `gdrive` using the student's OAuth token.

## Phase 3 — AI summarization & matching engine

- **Summary generation** analyses education history, gaps and scores into a clean
  candidate profile with explicit `strengths` and `risks` arrays.
- **Eligibility recommendations** score every catalogue university on course match,
  country preference, GPA headroom, English proficiency, GRE, work experience and gap
  limits — then bucket results into `safe` / `target` / `ambitious` tiers with a written
  rationale for each, so a counselor can audit the reasoning rather than trust a number.
- **Draft staging state** — the pipeline writes everything with
  `status = 'pending_verification'` and opens a review task. `runIntakePipeline()` is the
  single entry point, so this guarantee cannot be bypassed by a new caller.

Two interchangeable backends: `openai` (JSON-mode, prompt-constrained against inventing
facts, with output validation) and `heuristic` (default) — a deterministic rules engine
so the pipeline is fully demonstrable offline and gives CI a stable golden baseline.
If an OpenAI call fails the engine falls back to the heuristic rather than dropping the
submission.

## Phase 4 — Staff review dashboard & manual verification

- **Counselors' dashboard** lists the queue sorted by urgency, showing document counts
  and pending match counts at a glance.
- **Review SLA** — a configurable window (default **48h**, `REVIEW_SLA_HOURS`) is stamped
  on every task, and the queue flags each one `on_track` / `at_risk` / `breached`.
- **Full override control** — counselors read the uploaded documents side by side with
  the AI output, rewrite the summary, remove wrong matches, add universities the AI
  missed, or re-run the pipeline after correcting intake data.
- **Publishing trigger** — Approve flips summaries, matches and the profile to
  `verified` in a single transaction and emails the student. Rejecting returns the
  profile to `draft` with a note the student sees on their dashboard.

Every privileged action is written to the audit log with actor, entity and IP.

## Phase 5 — Student personalisation & fallback UI

- **Dynamic eligibility board** shows the verified shortlist with tier badges, match
  scores, entry requirements, tuition and intake months, plus a progress tracker while
  the profile is still in review.
- **Smart fallback logic** — when nothing matches the student's exact course interest,
  the portal shows a warm apology banner — *"We are so sorry we couldn't find your exact
  interest, but here are specific recommended universities to select from…"* — above
  the closest verified alternatives, preferring their chosen country. The board is
  **never** empty; a candidate below every threshold still receives ambitious-tier
  suggestions.

---

## Architecture

```
client/                     React 18 + Vite + React Router
  src/pages/                Login, Intake, Documents, Portal, ReviewQueue, ReviewDetail
  src/lib/                  api.js (relative /api calls), auth.jsx (session context)

server/                     Express + SQLite (node:sqlite, zero native deps)
  src/db/schema.sql         Full CRM schema with CHECK-constrained status columns
  src/lib/                  config, crypto (AES-256-GCM), auth (JWT + role gates), audit
  src/services/
    googleOAuth.js          OAuth 2.0 code exchange + ID token verification
    storage.js              Isolated folder provisioning, direct-save, traversal guard
    ai.js                   Summarisation + eligibility scoring + fallback selection
    pipeline.js             Orchestrator: AI output -> pending_verification -> SLA task
    email.js                Transactional email (SendGrid / console) + outbox
  src/routes/               auth, intake, documents, review (staff), portal (student)
  test/pipeline.test.js     12 tests
```

**Data flow:** OAuth sign-in → folder provisioned → intake + uploads → AI pipeline →
`pending_verification` → counselor review within SLA → Approve → published to portal.

### Status lifecycle

`draft → submitted → processing → in_review → verified`

A rejection returns the profile to `draft` with a counselor note attached.

---

## Test coverage

The suite locks down the properties that actually matter:

- AI output is always staged as `pending_verification`, never auto-published
- the student dashboard shows nothing before approval and the full list after
- students receive 403 on the staff dashboard; anonymous callers get 401
- a student cannot download another student's document
- OAuth accounts persist **no password hash**, and tokens are unreadable at rest
- registration provisions an isolated folder on disk
- fallback always returns recommendations, even for an unmatchable course
- GPA normalisation is correct across all three scales

---

## Going to production

The defaults are deliberately dependency-free for evaluation. To go live:

1. **Secrets** — set `JWT_SECRET` and `ENCRYPTION_KEY` to `openssl rand -hex 32` values.
   The dev fallbacks are placeholders and must not ship.
2. **Google OAuth** — create credentials in Google Cloud Console, set
   `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, and register the redirect URI. Setting a
   client ID automatically disables demo mode.
3. **Storage** — `STORAGE_DRIVER=gdrive` plus `GDRIVE_PARENT_FOLDER_ID`. For a corporate
   Drive, prefer a service account with domain-wide delegation so folders survive a
   student revoking consent.
4. **Email** — `EMAIL_PROVIDER=sendgrid` with `SENDGRID_API_KEY` and a verified sender.
5. **AI** — `AI_PROVIDER=openai` with `OPENAI_API_KEY`.
6. **Database** — SQLite is fine for a single node; migrate to Postgres for concurrent
   writers. The schema is standard SQL and the query layer is a thin wrapper.
7. **Rotate the seeded staff passwords** before exposing the app.

Copy `.env.example` to `.env` to configure. `.env` and `data/` are both gitignored.

---

## API reference

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| GET | `/api/auth/google` | public | Start OAuth 2.0 consent |
| GET | `/api/auth/google/callback` | public | Code exchange, provision folder |
| POST | `/api/auth/staff/login` | public | Staff bcrypt login |
| GET | `/api/auth/me` | auth | Session + profile snapshot |
| POST | `/api/auth/revoke-tokens` | auth | Revoke stored OAuth tokens |
| GET/PUT | `/api/intake/me` | student | Read / save intake form |
| POST | `/api/intake/me/submit` | student | Run AI pipeline, open review task |
| POST | `/api/documents/upload` | auth | Direct-save into isolated folder |
| GET | `/api/documents/:id/download` | owner/staff | Fetch a document |
| GET | `/api/review/queue` | staff | Review queue with SLA status |
| GET | `/api/review/tasks/:id` | staff | Full verification packet |
| PUT | `/api/review/summaries/:id` | staff | Override the AI summary |
| POST | `/api/review/matches/:id/reject` | staff | Drop a proposed university |
| POST | `/api/review/profiles/:id/matches` | staff | Add a missed university |
| POST | `/api/review/tasks/:id/approve` | staff | **Publish to the student** |
| POST | `/api/review/tasks/:id/reject` | staff | Send back with a note |
| GET | `/api/review/audit` | admin | Audit trail |
| GET | `/api/portal/dashboard` | student | Verified shortlist + fallback |
| GET | `/api/portal/status` | student | Progress + expected date |

## Running the portal

Two modes, both single-command:

```bash
npm run preview   # single origin on :5173 - use this for hosted/embedded previews
npm run dev       # two processes, Vite proxies /api - convenient for hot reload
```

`preview` builds the client and serves it from the API process, so the page and
`/api` share one origin. That is the reliable mode when the portal is embedded in
an HTTPS iframe: no dev proxy in the path, and no cross-site cookie negotiation.

### Session cookie (`COOKIE_MODE`)

| Mode | Cookie | When |
|---|---|---|
| `auto` (default) | Lax on HTTP, None+Secure+Partitioned on HTTPS | Normal deployments |
| `cross` | Always None+Secure+Partitioned | HTTPS **and** embedded in a cross-site iframe |
| `lax` | Always Lax | Plain-HTTP local development |

Header sniffing alone is not dependable: Vite's proxy strips `X-Forwarded-Proto`,
and same-origin GETs send no `Origin`, so `auto` can classify the login POST and
the `/auth/me` that follows it differently. Set `COOKIE_MODE` explicitly when the
portal is embedded.
