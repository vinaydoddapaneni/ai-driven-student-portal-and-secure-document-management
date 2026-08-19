import express from 'express';
import { z } from 'zod';
import { all, get, run, tx, toJson, fromJson } from '../db/index.js';
import { config } from '../lib/config.js';
import { randomId } from '../lib/crypto.js';
import { requireAuth, requireRole } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { sendTemplate } from '../services/email.js';
import { serialiseProfile } from './intake.js';
import { runIntakePipeline } from '../services/pipeline.js';

/**
 * Phase 4 - Staff review dashboard & manual verification flow.
 * Every route here is staff-only.
 */
export const reviewRouter = express.Router();
reviewRouter.use(requireAuth, requireRole('counselor', 'admin'));

/** The review queue, with SLA status computed per task. */
reviewRouter.get('/queue', (req, res) => {
  const state = req.query.state || 'open';
  const clause =
    state === 'all' ? '1=1' : state === 'open' ? `t.state IN ('queued','in_progress')` : 't.state = ?';
  const params = state === 'all' || state === 'open' ? [] : [state];

  const rows = all(
    `SELECT t.*, p.intake_status, p.college_attended, p.gpa, p.gpa_scale,
            p.preferred_courses, p.preferred_countries, p.submitted_at,
            u.full_name, u.email,
            (SELECT COUNT(*) FROM documents d WHERE d.profile_id = p.id) AS doc_count,
            (SELECT COUNT(*) FROM eligibility_matches m
              WHERE m.profile_id = p.id AND m.status = 'pending_verification') AS pending_matches
       FROM review_tasks t
       JOIN student_profiles p ON p.id = t.profile_id
       JOIN users u ON u.id = p.user_id
      WHERE ${clause}
      ORDER BY t.sla_due_at ASC`,
    ...params
  );

  const now = Date.now();
  res.json({
    slaHours: config.reviewSlaHours,
    tasks: rows.map((r) => {
      const due = new Date(r.sla_due_at.replace(' ', 'T') + 'Z').getTime();
      const hoursLeft = (due - now) / 3_600_000;
      return {
        id: r.id,
        profileId: r.profile_id,
        state: r.state,
        student: { name: r.full_name, email: r.email },
        college: r.college_attended,
        gpa: r.gpa,
        gpaScale: r.gpa_scale,
        courses: fromJson(r.preferred_courses, []),
        countries: fromJson(r.preferred_countries, []),
        documentCount: r.doc_count,
        pendingMatches: r.pending_matches,
        submittedAt: r.submitted_at,
        slaDueAt: r.sla_due_at,
        hoursRemaining: Math.round(hoursLeft * 10) / 10,
        slaStatus: hoursLeft < 0 ? 'breached' : hoursLeft < 8 ? 'at_risk' : 'on_track',
      };
    }),
  });
});

/** Full review packet: profile, documents, AI summary, proposed matches. */
reviewRouter.get('/tasks/:taskId', (req, res) => {
  const task = get('SELECT * FROM review_tasks WHERE id=?', req.params.taskId);
  if (!task) return res.status(404).json({ error: 'Review task not found' });

  const profile = get('SELECT * FROM student_profiles WHERE id=?', task.profile_id);
  const student = get('SELECT * FROM users WHERE id=?', profile.user_id);
  const summary = get(
    `SELECT * FROM ai_summaries WHERE profile_id=? ORDER BY created_at DESC LIMIT 1`,
    profile.id
  );
  const matches = all(
    `SELECT m.*, u.name, u.country, u.city, u.course, u.min_gpa, u.min_ielts, u.min_gre,
            u.tuition_usd, u.ranking, u.intake_months
       FROM eligibility_matches m JOIN universities u ON u.id = m.university_id
      WHERE m.profile_id=? AND m.status != 'rejected'
      ORDER BY m.match_score DESC`,
    profile.id
  );
  const documents = all('SELECT * FROM documents WHERE profile_id=? ORDER BY uploaded_at DESC', profile.id);

  audit(req, 'review.opened', 'task', task.id);
  if (task.state === 'queued') {
    run(`UPDATE review_tasks SET state='in_progress', assigned_to=? WHERE id=?`, req.user.id, task.id);
  }

  res.json({
    task: { id: task.id, state: task.state, slaDueAt: task.sla_due_at },
    student: { id: student.id, name: student.full_name, email: student.email },
    profile: serialiseProfile(profile, req.user.role),
    summary: summary
      ? {
          id: summary.id,
          text: summary.summary,
          strengths: fromJson(summary.strengths, []),
          risks: fromJson(summary.risks, []),
          model: summary.model,
          status: summary.status,
          editedByStaff: !!summary.edited_by_staff,
        }
      : null,
    matches: matches.map(serialiseMatch),
    documents: documents.map((d) => ({
      id: d.id,
      docType: d.doc_type,
      originalName: d.original_name,
      sizeBytes: d.size_bytes,
      uploadedAt: d.uploaded_at,
      downloadUrl: `/api/documents/${d.id}/download`,
    })),
  });
});

/** Counselor overrides the AI-written summary. */
reviewRouter.put('/summaries/:id', (req, res, next) => {
  try {
    const { text, strengths, risks } = z
      .object({
        text: z.string().min(10).max(8000),
        strengths: z.array(z.string()).optional(),
        risks: z.array(z.string()).optional(),
      })
      .parse(req.body);
    const summary = get('SELECT * FROM ai_summaries WHERE id=?', req.params.id);
    if (!summary) return res.status(404).json({ error: 'Summary not found' });

    run(
      `UPDATE ai_summaries SET summary=?, strengths=COALESCE(?,strengths), risks=COALESCE(?,risks), edited_by_staff=1 WHERE id=?`,
      text,
      strengths ? toJson(strengths) : null,
      risks ? toJson(risks) : null,
      summary.id
    );
    audit(req, 'review.summary.edited', 'summary', summary.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Drop an AI-proposed university the counselor disagrees with. */
reviewRouter.post('/matches/:id/reject', (req, res) => {
  const m = get('SELECT * FROM eligibility_matches WHERE id=?', req.params.id);
  if (!m) return res.status(404).json({ error: 'Match not found' });
  run(
    `UPDATE eligibility_matches SET status='rejected', reviewed_by=?, reviewed_at=datetime('now') WHERE id=?`,
    req.user.id,
    m.id
  );
  audit(req, 'review.match.rejected', 'match', m.id);
  res.json({ ok: true });
});

/** Counselor adds a university the AI missed. */
reviewRouter.post('/profiles/:profileId/matches', (req, res, next) => {
  try {
    const { universityId, tier, rationale } = z
      .object({
        universityId: z.string(),
        tier: z.enum(['ambitious', 'target', 'safe']).default('target'),
        rationale: z.string().max(2000).optional(),
      })
      .parse(req.body);

    const profile = get('SELECT * FROM student_profiles WHERE id=?', req.params.profileId);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    const uni = get('SELECT * FROM universities WHERE id=?', universityId);
    if (!uni) return res.status(404).json({ error: 'University not found' });

    const id = randomId('mat');
    run(
      `INSERT INTO eligibility_matches
         (id, profile_id, university_id, match_score, tier, rationale, status, added_by_staff, reviewed_by, reviewed_at)
       VALUES (?, ?, ?, 100, ?, ?, 'pending_verification', 1, ?, datetime('now'))
       ON CONFLICT(profile_id, university_id) DO UPDATE SET
         status='pending_verification', added_by_staff=1, tier=excluded.tier,
         rationale=excluded.rationale, reviewed_by=excluded.reviewed_by`,
      id,
      profile.id,
      uni.id,
      tier,
      rationale ?? `Added manually by ${req.user.full_name}`,
      req.user.id
    );
    audit(req, 'review.match.added', 'profile', profile.id, { universityId });
    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Publishing trigger. Flips everything to `verified` and the data
 * becomes instantly visible in the student portal.
 */
reviewRouter.post('/tasks/:taskId/approve', async (req, res, next) => {
  try {
    const { note } = z.object({ note: z.string().max(2000).optional() }).parse(req.body ?? {});
    const task = get('SELECT * FROM review_tasks WHERE id=?', req.params.taskId);
    if (!task) return res.status(404).json({ error: 'Review task not found' });
    if (task.state === 'approved') return res.status(409).json({ error: 'Already approved' });

    const profile = get('SELECT * FROM student_profiles WHERE id=?', task.profile_id);
    const student = get('SELECT * FROM users WHERE id=?', profile.user_id);

    const matchCount = tx(() => {
      run(
        `UPDATE ai_summaries SET status='verified', reviewed_by=?, reviewed_at=datetime('now')
          WHERE profile_id=? AND status='pending_verification'`,
        req.user.id,
        profile.id
      );
      run(
        `UPDATE eligibility_matches SET status='verified', reviewed_by=?, reviewed_at=datetime('now')
          WHERE profile_id=? AND status='pending_verification'`,
        req.user.id,
        profile.id
      );
      run(
        `UPDATE review_tasks SET state='approved', decided_at=datetime('now'), decided_by=?, decision_note=? WHERE id=?`,
        req.user.id,
        note ?? null,
        task.id
      );
      run(
        `UPDATE student_profiles SET intake_status='verified', updated_at=datetime('now') WHERE id=?`,
        profile.id
      );
      return get(
        `SELECT COUNT(*) AS c FROM eligibility_matches WHERE profile_id=? AND status='verified'`,
        profile.id
      ).c;
    });

    audit(req, 'review.approved', 'profile', profile.id, { matchCount });
    await sendTemplate(student.email, 'results_published', { name: student.full_name, matchCount });

    res.json({ ok: true, published: matchCount });
  } catch (err) {
    next(err);
  }
});

/** Send the profile back to the student for more information. */
reviewRouter.post('/tasks/:taskId/reject', async (req, res, next) => {
  try {
    const { note } = z.object({ note: z.string().min(3).max(2000) }).parse(req.body);
    const task = get('SELECT * FROM review_tasks WHERE id=?', req.params.taskId);
    if (!task) return res.status(404).json({ error: 'Review task not found' });
    const profile = get('SELECT * FROM student_profiles WHERE id=?', task.profile_id);
    const student = get('SELECT * FROM users WHERE id=?', profile.user_id);

    tx(() => {
      run(
        `UPDATE review_tasks SET state='rejected', decided_at=datetime('now'), decided_by=?, decision_note=? WHERE id=?`,
        req.user.id,
        note,
        task.id
      );
      run(`UPDATE student_profiles SET intake_status='draft', updated_at=datetime('now') WHERE id=?`, profile.id);
    });

    audit(req, 'review.rejected', 'profile', profile.id, { note });
    await sendTemplate(student.email, 'review_rejected', { name: student.full_name, note });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Re-run the AI pipeline after a counselor fixes intake data. */
reviewRouter.post('/profiles/:profileId/rerun', async (req, res, next) => {
  try {
    const result = await runIntakePipeline(req.params.profileId);
    audit(req, 'review.pipeline.rerun', 'profile', req.params.profileId, result);
    res.json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});

/** University catalogue for the "add manually" picker. */
reviewRouter.get('/universities', (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  const rows = all('SELECT * FROM universities ORDER BY ranking IS NULL, ranking ASC');
  const filtered = q
    ? rows.filter((u) =>
        [u.name, u.country, u.course, u.city].some((v) => String(v || '').toLowerCase().includes(q))
      )
    : rows;
  res.json({ universities: filtered.slice(0, 50) });
});

/** Audit trail viewer (admin only). */
reviewRouter.get('/audit', requireRole('admin'), (req, res) => {
  const rows = all('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 200');
  res.json({ entries: rows });
});

export const serialiseMatch = (m) => ({
  id: m.id,
  status: m.status,
  score: m.match_score,
  tier: m.tier,
  rationale: m.rationale,
  isFallback: !!m.is_fallback,
  addedByStaff: !!m.added_by_staff,
  university: {
    id: m.university_id,
    name: m.name,
    country: m.country,
    city: m.city,
    course: m.course,
    minGpa: m.min_gpa,
    minIelts: m.min_ielts,
    minGre: m.min_gre,
    tuitionUsd: m.tuition_usd,
    ranking: m.ranking,
    intakeMonths: m.intake_months,
  },
});
