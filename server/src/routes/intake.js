import express from 'express';
import { z } from 'zod';
import { get, run, all, toJson, fromJson } from '../db/index.js';
import { requireAuth, requireRole } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { runIntakePipeline } from '../services/pipeline.js';

export const intakeRouter = express.Router();
intakeRouter.use(requireAuth);

/**
 * Phase 2 - Interactive intake form.
 * Captures college, GPA/scores, interview notes, work experience,
 * education gaps, accomplishments and course/country preferences.
 */
const intakeSchema = z.object({
  phone: z.string().max(32).optional().nullable(),
  dateOfBirth: z.string().max(32).optional().nullable(),
  nationality: z.string().max(64).optional().nullable(),
  collegeAttended: z.string().min(2).max(160),
  degree: z.string().max(160).optional().nullable(),
  gpa: z.coerce.number().min(0).max(100),
  gpaScale: z.enum(['4', '10', '100']).default('10'),
  testScores: z.record(z.coerce.number()).optional().default({}),
  workExperience: z.string().max(4000).optional().nullable(),
  workYears: z.coerce.number().min(0).max(60).optional().default(0),
  educationGapYears: z.coerce.number().min(0).max(40).optional().default(0),
  gapReason: z.string().max(2000).optional().nullable(),
  accomplishments: z.string().max(4000).optional().nullable(),
  preferredCountries: z.array(z.string().max(64)).max(10).optional().default([]),
  preferredCourses: z.array(z.string().max(120)).max(10).optional().default([]),
});

/** Fetch the signed-in student's own intake record. */
intakeRouter.get('/me', (req, res) => {
  const profile = get('SELECT * FROM student_profiles WHERE user_id = ?', req.user.id);
  if (!profile) return res.status(404).json({ error: 'No student profile for this account' });
  res.json({ profile: serialiseProfile(profile, req.user.role) });
});

/** Save/patch the intake form. Stays a draft until explicitly submitted. */
intakeRouter.put('/me', (req, res, next) => {
  try {
    const profile = get('SELECT * FROM student_profiles WHERE user_id = ?', req.user.id);
    if (!profile) return res.status(404).json({ error: 'No student profile for this account' });
    if (profile.intake_status === 'verified') {
      return res.status(409).json({
        error: 'Your profile is already verified. Contact your counselor to make changes.',
      });
    }
    const d = intakeSchema.parse(req.body);

    run(
      `UPDATE student_profiles SET
         phone=?, date_of_birth=?, nationality=?, college_attended=?, degree=?,
         gpa=?, gpa_scale=?, test_scores=?, work_experience=?, work_years=?,
         education_gap_years=?, gap_reason=?, accomplishments=?,
         preferred_countries=?, preferred_courses=?,
         intake_status=CASE WHEN intake_status='draft' THEN 'draft' ELSE intake_status END,
         updated_at=datetime('now')
       WHERE id=?`,
      d.phone ?? null,
      d.dateOfBirth ?? null,
      d.nationality ?? null,
      d.collegeAttended,
      d.degree ?? null,
      d.gpa,
      d.gpaScale,
      toJson(d.testScores),
      d.workExperience ?? null,
      d.workYears,
      d.educationGapYears,
      d.gapReason ?? null,
      d.accomplishments ?? null,
      toJson(d.preferredCountries),
      toJson(d.preferredCourses),
      profile.id
    );
    audit(req, 'intake.saved', 'profile', profile.id);
    res.json({ profile: serialiseProfile(get('SELECT * FROM student_profiles WHERE id=?', profile.id), req.user.role) });
  } catch (err) {
    next(err);
  }
});

/**
 * Submit the intake -> kicks off the AI pipeline (Phase 3) and opens a
 * staff review task (Phase 4). Results stay hidden until approved.
 */
intakeRouter.post('/me/submit', async (req, res, next) => {
  try {
    const profile = get('SELECT * FROM student_profiles WHERE user_id = ?', req.user.id);
    if (!profile) return res.status(404).json({ error: 'No student profile for this account' });
    if (!profile.college_attended || profile.gpa === null) {
      return res.status(400).json({ error: 'Complete the intake form before submitting' });
    }
    if (profile.intake_status === 'processing') {
      return res.status(409).json({ error: 'Your submission is already being processed' });
    }

    run(
      `UPDATE student_profiles SET intake_status='submitted', submitted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`,
      profile.id
    );
    audit(req, 'intake.submitted', 'profile', profile.id);

    const result = await runIntakePipeline(profile.id);

    res.json({
      ok: true,
      status: 'in_review',
      message:
        'Your profile has been submitted. Our counselors are verifying your AI-generated shortlist.',
      // Deliberately NOT returning the matches - they are pending verification.
      queued: result.matchCount,
    });
  } catch (err) {
    next(err);
  }
});

/** Staff-only: interview notes are never exposed to the student. */
intakeRouter.put('/:profileId/interview-notes', requireRole('counselor', 'admin'), (req, res, next) => {
  try {
    const { notes } = z.object({ notes: z.string().max(8000) }).parse(req.body);
    const profile = get('SELECT * FROM student_profiles WHERE id = ?', req.params.profileId);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    run(`UPDATE student_profiles SET interview_notes=?, updated_at=datetime('now') WHERE id=?`, notes, profile.id);
    audit(req, 'intake.notes.updated', 'profile', profile.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Reference data for the form dropdowns. */
intakeRouter.get('/options', (_req, res) => {
  const countries = all('SELECT DISTINCT country FROM universities ORDER BY country').map((r) => r.country);
  const courses = all('SELECT DISTINCT course FROM universities ORDER BY course').map((r) => r.course);
  res.json({ countries, courses });
});

export function serialiseProfile(p, viewerRole = 'student') {
  const isStaff = viewerRole === 'counselor' || viewerRole === 'admin';
  return {
    id: p.id,
    phone: p.phone,
    dateOfBirth: p.date_of_birth,
    nationality: p.nationality,
    collegeAttended: p.college_attended,
    degree: p.degree,
    gpa: p.gpa,
    gpaScale: p.gpa_scale,
    testScores: fromJson(p.test_scores, {}),
    workExperience: p.work_experience,
    workYears: p.work_years,
    educationGapYears: p.education_gap_years,
    gapReason: p.gap_reason,
    accomplishments: p.accomplishments,
    preferredCountries: fromJson(p.preferred_countries, []),
    preferredCourses: fromJson(p.preferred_courses, []),
    intakeStatus: p.intake_status,
    driveFolderUrl: p.drive_folder_url,
    submittedAt: p.submitted_at,
    updatedAt: p.updated_at,
    ...(isStaff ? { interviewNotes: p.interview_notes } : {}),
  };
}
