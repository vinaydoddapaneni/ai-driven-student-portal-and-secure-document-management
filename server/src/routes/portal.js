import express from 'express';
import { all, get, fromJson } from '../db/index.js';
import { requireAuth } from '../lib/auth.js';
import { serialiseMatch } from './review.js';

/**
 * Phase 5 - Student personalisation & fallback match UI.
 *
 * This router is the ONLY thing the student portal reads from, and it
 * filters on status='verified' everywhere. Pending AI drafts are
 * structurally unreachable from here.
 */
export const portalRouter = express.Router();
portalRouter.use(requireAuth);

portalRouter.get('/dashboard', (req, res) => {
  const profile = get('SELECT * FROM student_profiles WHERE user_id=?', req.user.id);
  if (!profile) return res.status(404).json({ error: 'No student profile for this account' });

  const docCount = get('SELECT COUNT(*) AS c FROM documents WHERE profile_id=?', profile.id).c;

  // Nothing is released until the counselor has approved it.
  if (profile.intake_status !== 'verified') {
    return res.json({
      status: profile.intake_status,
      released: false,
      documentCount: docCount,
      message: statusMessage(profile.intake_status),
      summary: null,
      matches: [],
      fallback: null,
    });
  }

  const summary = get(
    `SELECT * FROM ai_summaries WHERE profile_id=? AND status='verified' ORDER BY reviewed_at DESC LIMIT 1`,
    profile.id
  );
  const rows = all(
    `SELECT m.*, u.name, u.country, u.city, u.course, u.min_gpa, u.min_ielts, u.min_gre,
            u.tuition_usd, u.ranking, u.intake_months
       FROM eligibility_matches m JOIN universities u ON u.id = m.university_id
      WHERE m.profile_id=? AND m.status='verified'
      ORDER BY m.match_score DESC`,
    profile.id
  );

  const wanted = (fromJson(profile.preferred_courses, []) || []).map((c) => c.toLowerCase());
  const matches = rows.map(serialiseMatch);

  // Smart fallback: did we actually land the course they asked for?
  const exactHits = matches.filter((m) =>
    wanted.some(
      (w) =>
        m.university.course.toLowerCase().includes(w) || w.includes(m.university.course.toLowerCase())
    )
  );
  const isFallback = matches.length > 0 && exactHits.length === 0;

  res.json({
    status: 'verified',
    released: true,
    documentCount: docCount,
    student: { name: req.user.full_name, email: req.user.email },
    preferences: {
      courses: fromJson(profile.preferred_courses, []),
      countries: fromJson(profile.preferred_countries, []),
    },
    summary: summary
      ? {
          text: summary.summary,
          strengths: fromJson(summary.strengths, []),
          risks: fromJson(summary.risks, []),
          verifiedAt: summary.reviewed_at,
        }
      : null,
    matches,
    counts: {
      total: matches.length,
      safe: matches.filter((m) => m.tier === 'safe').length,
      target: matches.filter((m) => m.tier === 'target').length,
      ambitious: matches.filter((m) => m.tier === 'ambitious').length,
    },
    fallback:
      matches.length === 0
        ? {
            active: true,
            headline: "We couldn't finalise a shortlist just yet",
            message:
              'Your counselor is still sourcing programmes that fit your profile. We will email you the moment your list is ready.',
          }
        : isFallback
          ? {
              active: true,
              headline: "We are so sorry we couldn't find your exact interest",
              message: `We could not find a programme matching ${(fromJson(profile.preferred_courses, []) || []).join(' or ') || 'your exact course interest'}, but here are specific recommended universities to select from - each one has been verified by your counselor as a strong fit for your profile.`,
            }
          : null,
  });
});

/** Timeline shown while the student waits for verification. */
portalRouter.get('/status', (req, res) => {
  const profile = get('SELECT * FROM student_profiles WHERE user_id=?', req.user.id);
  if (!profile) return res.status(404).json({ error: 'No student profile for this account' });
  const task = get(
    `SELECT * FROM review_tasks WHERE profile_id=? ORDER BY created_at DESC LIMIT 1`,
    profile.id
  );
  res.json({
    status: profile.intake_status,
    message: statusMessage(profile.intake_status),
    submittedAt: profile.submitted_at,
    // The student sees the SLA promise, never the internal queue.
    expectedBy: task?.sla_due_at ?? null,
    counselorNote: task?.state === 'rejected' ? task.decision_note : null,
  });
});

function statusMessage(status) {
  switch (status) {
    case 'draft':
      return 'Complete and submit your intake form to get your university shortlist.';
    case 'submitted':
    case 'processing':
      return 'We are analysing your profile right now.';
    case 'in_review':
      return 'Your shortlist is being verified by a counselor. This usually takes 1-2 days.';
    case 'verified':
      return 'Your verified shortlist is ready.';
    default:
      return 'Profile in progress.';
  }
}
