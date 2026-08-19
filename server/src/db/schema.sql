-- ============================================================
--  AI-Driven Student Portal & Secure Document Management
--  Central CRM database. Personal data is isolated here and
--  never written to personal drives or shared spreadsheets.
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ---------- Phase 1: identity & authentication ----------
-- No raw Gmail password is EVER stored. Students authenticate
-- via OAuth 2.0 (Google Sign-In); staff use local credentials
-- with a bcrypt hash. `password_hash` is NULL for OAuth users.
CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  full_name      TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('student','counselor','admin')),
  auth_provider  TEXT NOT NULL CHECK (auth_provider IN ('google','local')),
  google_sub     TEXT UNIQUE,       -- stable Google account id
  password_hash  TEXT,              -- staff only; bcrypt
  picture_url    TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- OAuth tokens live apart from the profile row so they can be
-- revoked/rotated independently. Tokens are encrypted at rest.
CREATE TABLE IF NOT EXISTS oauth_tokens (
  user_id            TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  access_token_enc   TEXT,
  refresh_token_enc  TEXT,
  scope              TEXT,
  expires_at         TEXT,
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- Phase 2: CRM record + intake form ----------
CREATE TABLE IF NOT EXISTS student_profiles (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  phone               TEXT,
  date_of_birth       TEXT,
  nationality         TEXT,
  college_attended    TEXT,
  degree              TEXT,
  gpa                 REAL,          -- normalised 0-10 scale
  gpa_scale           TEXT DEFAULT '10',
  test_scores         TEXT,          -- JSON: {"IELTS":7.5,"GRE":320}
  work_experience     TEXT,          -- free text
  work_years          REAL DEFAULT 0,
  education_gap_years REAL DEFAULT 0,
  gap_reason          TEXT,
  accomplishments     TEXT,
  interview_notes     TEXT,          -- staff-authored, hidden from student
  preferred_countries TEXT,          -- JSON array
  preferred_courses   TEXT,          -- JSON array
  intake_status       TEXT NOT NULL DEFAULT 'draft'
                      CHECK (intake_status IN ('draft','submitted','processing','in_review','verified')),
  drive_folder_id     TEXT,          -- provisioned isolated folder
  drive_folder_url    TEXT,
  submitted_at        TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_profiles_status ON student_profiles(intake_status);

-- Every uploaded file is direct-saved into the student's own
-- isolated folder; nothing is ever written to a shared root.
CREATE TABLE IF NOT EXISTS documents (
  id              TEXT PRIMARY KEY,
  profile_id      TEXT NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
  doc_type        TEXT NOT NULL,   -- transcript | semester_marksheet | passport | sop | lor | other
  label           TEXT,
  original_name   TEXT NOT NULL,
  storage_key     TEXT NOT NULL,   -- path/id inside the isolated folder
  drive_file_id   TEXT,
  mime_type       TEXT,
  size_bytes      INTEGER,
  checksum_sha256 TEXT,
  uploaded_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_documents_profile ON documents(profile_id);

-- ---------- Phase 3: AI output, staged as drafts ----------
-- AI results are born "pending_verification" and stay invisible
-- to the student until a human approves them.
CREATE TABLE IF NOT EXISTS ai_summaries (
  id              TEXT PRIMARY KEY,
  profile_id      TEXT NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
  summary         TEXT NOT NULL,
  strengths       TEXT,   -- JSON array
  risks           TEXT,   -- JSON array
  model           TEXT,
  status          TEXT NOT NULL DEFAULT 'pending_verification'
                  CHECK (status IN ('pending_verification','verified','rejected')),
  edited_by_staff INTEGER NOT NULL DEFAULT 0,
  reviewed_by     TEXT REFERENCES users(id),
  reviewed_at     TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_summaries_profile ON ai_summaries(profile_id);

CREATE TABLE IF NOT EXISTS universities (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  country           TEXT NOT NULL,
  city              TEXT,
  course            TEXT NOT NULL,
  degree_level      TEXT NOT NULL DEFAULT 'masters',
  min_gpa           REAL NOT NULL DEFAULT 0,
  min_ielts         REAL,
  min_gre           INTEGER,
  max_gap_years     REAL NOT NULL DEFAULT 99,
  min_work_years    REAL NOT NULL DEFAULT 0,
  tuition_usd       INTEGER,
  ranking           INTEGER,
  intake_months     TEXT,
  notes             TEXT
);
CREATE INDEX IF NOT EXISTS idx_uni_country ON universities(country);
CREATE INDEX IF NOT EXISTS idx_uni_course ON universities(course);

CREATE TABLE IF NOT EXISTS eligibility_matches (
  id             TEXT PRIMARY KEY,
  profile_id     TEXT NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
  university_id  TEXT NOT NULL REFERENCES universities(id),
  match_score    REAL NOT NULL,
  tier           TEXT NOT NULL CHECK (tier IN ('ambitious','target','safe')),
  rationale      TEXT,
  is_fallback    INTEGER NOT NULL DEFAULT 0,  -- surfaced by fallback logic
  status         TEXT NOT NULL DEFAULT 'pending_verification'
                 CHECK (status IN ('pending_verification','verified','rejected')),
  added_by_staff INTEGER NOT NULL DEFAULT 0,
  reviewed_by    TEXT REFERENCES users(id),
  reviewed_at    TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (profile_id, university_id)
);
CREATE INDEX IF NOT EXISTS idx_matches_profile_status ON eligibility_matches(profile_id, status);

-- ---------- Phase 4: staff review queue & SLA ----------
CREATE TABLE IF NOT EXISTS review_tasks (
  id           TEXT PRIMARY KEY,
  profile_id   TEXT NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
  state        TEXT NOT NULL DEFAULT 'queued'
               CHECK (state IN ('queued','in_progress','approved','rejected')),
  assigned_to  TEXT REFERENCES users(id),
  sla_due_at   TEXT NOT NULL,     -- created_at + REVIEW_SLA_HOURS (default 48h)
  decided_at   TEXT,
  decided_by   TEXT REFERENCES users(id),
  decision_note TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tasks_state ON review_tasks(state);

-- Append-only audit trail for every privileged action.
CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT,
  actor_email TEXT,
  action      TEXT NOT NULL,
  entity      TEXT,
  entity_id   TEXT,
  detail      TEXT,
  ip          TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);

-- Outbound mail goes through a transactional provider on the
-- corporate domain; individual student mailboxes are untouched.
CREATE TABLE IF NOT EXISTS email_outbox (
  id          TEXT PRIMARY KEY,
  to_email    TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  template    TEXT,
  provider    TEXT NOT NULL DEFAULT 'console',
  status      TEXT NOT NULL DEFAULT 'queued'
              CHECK (status IN ('queued','sent','failed')),
  error       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at     TEXT
);
