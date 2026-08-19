import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Isolate every run in a throwaway database + storage root.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_FILE = path.join(tmp, 'test.db');
process.env.STORAGE_ROOT = path.join(tmp, 'drives');
process.env.DEMO_AUTH = 'true';
process.env.JWT_SECRET = 'test-secret';

const { app } = await import('../src/index.js');
const { run, get, all } = await import('../src/db/index.js');
const { randomId } = await import('../src/lib/crypto.js');
const { matchUniversities, normaliseGpa, generateSummary } = await import('../src/services/ai.js');
const { runIntakePipeline } = await import('../src/services/pipeline.js');
const request = (await import('supertest')).default;

// ---- fixtures -------------------------------------------------
function seedUni(over = {}) {
  const u = {
    id: randomId('uni'),
    name: 'Test University',
    country: 'USA',
    city: 'Austin',
    course: 'MS Computer Science',
    min_gpa: 7,
    min_ielts: 6.5,
    min_gre: null,
    max_gap_years: 4,
    min_work_years: 0,
    tuition_usd: 40000,
    ranking: 100,
    ...over,
  };
  run(
    `INSERT INTO universities (id,name,country,city,course,degree_level,min_gpa,min_ielts,min_gre,max_gap_years,min_work_years,tuition_usd,ranking)
     VALUES (?,?,?,?,?,'masters',?,?,?,?,?,?,?)`,
    u.id, u.name, u.country, u.city, u.course, u.min_gpa, u.min_ielts, u.min_gre,
    u.max_gap_years, u.min_work_years, u.tuition_usd, u.ranking
  );
  return u;
}

function seedStudent(over = {}) {
  const uid = randomId('usr');
  const pid = randomId('prf');
  run(
    `INSERT INTO users (id,email,full_name,role,auth_provider,google_sub) VALUES (?,?,?,'student','google',?)`,
    uid, `${uid}@example.com`, 'Test Student', uid
  );
  const p = {
    college_attended: 'VIT',
    degree: 'BTech CSE',
    gpa: 8.2,
    gpa_scale: '10',
    test_scores: JSON.stringify({ IELTS: 7, GRE: 315 }),
    work_years: 2,
    education_gap_years: 0,
    preferred_countries: JSON.stringify(['USA']),
    preferred_courses: JSON.stringify(['Computer Science']),
    ...over,
  };
  run(
    `INSERT INTO student_profiles (id,user_id,college_attended,degree,gpa,gpa_scale,test_scores,work_years,education_gap_years,preferred_countries,preferred_courses)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    pid, uid, p.college_attended, p.degree, p.gpa, p.gpa_scale, p.test_scores,
    p.work_years, p.education_gap_years, p.preferred_countries, p.preferred_courses
  );
  return { userId: uid, profileId: pid, email: `${uid}@example.com` };
}

// ---- Phase 3: AI engine --------------------------------------
test('normaliseGpa converts every supported scale to /10', () => {
  assert.equal(normaliseGpa(3.6, '4').toFixed(2), '9.00');
  assert.equal(normaliseGpa(85, '100').toFixed(2), '8.50');
  assert.equal(normaliseGpa(8.2, '10').toFixed(2), '8.20');
});

test('summary is factual and flags an education gap as a risk', async () => {
  const { profileId } = seedStudent({ education_gap_years: 3, gap_reason: 'family illness' });
  const profile = get('SELECT p.*, u.full_name FROM student_profiles p JOIN users u ON u.id=p.user_id WHERE p.id=?', profileId);
  const s = await generateSummary(profile);
  assert.match(s.summary, /VIT/);
  assert.match(s.summary, /gap of 3/i);
  assert.ok(s.risks.some((r) => /gap/i.test(r)), 'gap should be listed as a risk');
});

test('matching prefers the requested course and ranks eligible schools first', () => {
  const wanted = seedUni({ name: 'Match U', course: 'MS Computer Science', country: 'USA' });
  seedUni({ name: 'Other U', course: 'MS Nursing', country: 'USA' });
  const { profileId } = seedStudent();
  const profile = get('SELECT * FROM student_profiles WHERE id=?', profileId);
  const { matches, usedFallback } = matchUniversities(profile, all('SELECT * FROM universities'));

  assert.equal(usedFallback, false);
  assert.ok(matches.length > 0);
  assert.equal(matches[0].universityId, wanted.id);
  assert.ok(matches.every((m) => m.universityId !== undefined));
});

// ---- Phase 5: fallback logic ---------------------------------
test('fallback engages when no university teaches the requested course', () => {
  seedUni({ name: 'Nursing Only', course: 'MS Nursing', country: 'JAPAN' });
  const { profileId } = seedStudent({
    preferred_courses: JSON.stringify(['Underwater Basket Weaving']),
    preferred_countries: JSON.stringify(['JAPAN']),
  });
  const profile = get('SELECT * FROM student_profiles WHERE id=?', profileId);
  const { matches, usedFallback } = matchUniversities(profile, all('SELECT * FROM universities'));

  assert.equal(usedFallback, true, 'no exact course => fallback');
  assert.ok(matches.length > 0, 'fallback must still recommend something');
  assert.ok(matches.every((m) => m.isFallback === true));
});

test('a candidate below every threshold still gets ambitious-tier suggestions', () => {
  seedUni({ name: 'Elite', course: 'MS Computer Science', min_gpa: 9.5, min_ielts: 8 });
  const { profileId } = seedStudent({ gpa: 5.0, test_scores: JSON.stringify({ IELTS: 5.5 }) });
  const profile = get('SELECT * FROM student_profiles WHERE id=?', profileId);
  const { matches } = matchUniversities(profile, all('SELECT * FROM universities'));
  assert.ok(matches.length > 0, 'never show an empty board');
});

// ---- Phase 3->4: draft staging -------------------------------
test('pipeline stages everything as pending_verification and opens an SLA task', async () => {
  seedUni({ name: 'Pipeline U', course: 'MS Computer Science' });
  const { profileId } = seedStudent();
  const result = await runIntakePipeline(profileId);

  assert.ok(result.matchCount > 0);
  const summary = get('SELECT * FROM ai_summaries WHERE profile_id=?', profileId);
  assert.equal(summary.status, 'pending_verification');

  const matches = all('SELECT * FROM eligibility_matches WHERE profile_id=?', profileId);
  assert.ok(matches.length > 0);
  assert.ok(matches.every((m) => m.status === 'pending_verification'), 'AI output must never auto-publish');

  const task = get('SELECT * FROM review_tasks WHERE profile_id=?', profileId);
  assert.equal(task.state, 'queued');
  assert.ok(task.sla_due_at, 'SLA deadline must be set');
  assert.equal(get('SELECT intake_status FROM student_profiles WHERE id=?', profileId).intake_status, 'in_review');
});

// ---- Phase 5: nothing leaks before approval ------------------
test('student portal hides pending matches, then reveals them after approval', async () => {
  seedUni({ name: 'Reveal U', course: 'MS Computer Science' });
  const { profileId, email } = seedStudent();
  await runIntakePipeline(profileId);

  const student = request.agent(app);
  await student.post('/api/auth/demo').send({ email }).expect(200);

  const before = await student.get('/api/portal/dashboard').expect(200);
  assert.equal(before.body.released, false);
  assert.equal(before.body.matches.length, 0, 'pending AI output must be invisible');

  // Counselor approves.
  const bcrypt = (await import('bcryptjs')).default;
  run(
    `INSERT INTO users (id,email,full_name,role,auth_provider,password_hash) VALUES (?,?,?,'counselor','local',?)`,
    randomId('usr'), 'c@test.com', 'Counselor', bcrypt.hashSync('pw123456', 4)
  );
  const staff = request.agent(app);
  await staff.post('/api/auth/staff/login').send({ email: 'c@test.com', password: 'pw123456' }).expect(200);

  const task = get('SELECT * FROM review_tasks WHERE profile_id=?', profileId);
  await staff.get(`/api/review/tasks/${task.id}`).expect(200);
  const approved = await staff.post(`/api/review/tasks/${task.id}/approve`).send({ note: 'looks good' }).expect(200);
  assert.ok(approved.body.published > 0);

  const after = await student.get('/api/portal/dashboard').expect(200);
  assert.equal(after.body.released, true);
  assert.ok(after.body.matches.length > 0, 'verified matches must now be visible');
  assert.ok(after.body.summary?.text);
});

// ---- Security -------------------------------------------------
test('students cannot reach the staff review dashboard', async () => {
  const { email } = seedStudent();
  const student = request.agent(app);
  await student.post('/api/auth/demo').send({ email }).expect(200);
  await student.get('/api/review/queue').expect(403);
});

test('anonymous callers are rejected', async () => {
  await request(app).get('/api/portal/dashboard').expect(401);
  await request(app).get('/api/intake/me').expect(401);
});

test('a student cannot download another student\'s document', async () => {
  const a = seedStudent();
  const b = seedStudent();
  const docId = randomId('doc');
  run(
    `INSERT INTO documents (id,profile_id,doc_type,original_name,storage_key,mime_type,size_bytes)
     VALUES (?,?,'transcript','secret.pdf','x/secret.pdf','application/pdf',10)`,
    docId, a.profileId
  );
  const intruder = request.agent(app);
  await intruder.post('/api/auth/demo').send({ email: b.email }).expect(200);
  await intruder.get(`/api/documents/${docId}/download`).expect(403);
});

test('no password is ever persisted for an OAuth student', async () => {
  const agent = request.agent(app);
  await agent.post('/api/auth/demo').send({ email: 'oauth.user@example.com' }).expect(200);
  const u = get('SELECT * FROM users WHERE email=?', 'oauth.user@example.com');
  assert.equal(u.password_hash, null, 'OAuth accounts must have no password hash');
  assert.equal(u.auth_provider, 'google');
  // Tokens are stored encrypted, not in plaintext.
  const tok = get('SELECT * FROM oauth_tokens WHERE user_id=?', u.id);
  assert.ok(tok.access_token_enc);
  assert.ok(!tok.access_token_enc.includes('demo-access-token'), 'token must be encrypted at rest');
});

test('session cookie adapts to HTTP vs embedded HTTPS contexts', async () => {
  // Local HTTP: a Secure cookie would be dropped by the browser, so we
  // must stay on Lax.
  const plain = await request(app)
    .post('/api/auth/demo')
    .send({ email: 'cookie.plain@example.com' })
    .expect(200);
  const plainCookie = plain.headers['set-cookie'][0];
  assert.match(plainCookie, /SameSite=Lax/i);
  assert.ok(!/;\s*Secure/i.test(plainCookie), 'must not be Secure over plain HTTP');

  // Embedded HTTPS preview (iframe): the cookie is third-party, so it
  // needs SameSite=None + Secure + Partitioned or the browser drops it
  // and the app bounces back to /login.
  const https = await request(app)
    .post('/api/auth/demo')
    .set('X-Forwarded-Proto', 'https')
    .set('Origin', 'https://5173-sandbox.e2b.app')
    .send({ email: 'cookie.https@example.com' })
    .expect(200);
  const httpsCookie = https.headers['set-cookie'][0];
  assert.match(httpsCookie, /SameSite=None/i);
  assert.match(httpsCookie, /;\s*Secure/i);
  assert.match(httpsCookie, /Partitioned/i);

  // And the session must actually round-trip in that context. We replay
  // the cookie by hand rather than using request.agent, because the test
  // client refuses to persist a Secure cookie over its plain-HTTP socket
  // - a harness limitation, not app behaviour.
  const me = await request(app)
    .get('/api/auth/me')
    .set('Cookie', httpsCookie.split(';')[0])
    .set('X-Forwarded-Proto', 'https')
    .expect(200);
  assert.equal(me.body.user.email, 'cookie.https@example.com');
});

test('registration provisions an isolated folder for the student', async () => {
  const agent = request.agent(app);
  await agent.post('/api/auth/demo').send({ email: 'folder.user@example.com' }).expect(200);
  await new Promise((r) => setTimeout(r, 150)); // background job
  const u = get('SELECT * FROM users WHERE email=?', 'folder.user@example.com');
  const p = get('SELECT * FROM student_profiles WHERE user_id=?', u.id);
  assert.ok(p.drive_folder_id, 'folder must be provisioned on registration');
  assert.ok(fs.existsSync(path.join(process.env.STORAGE_ROOT, p.drive_folder_id)));
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
