import { all, get, run, tx, toJson } from '../db/index.js';
import { randomId } from '../lib/crypto.js';
import { config } from '../lib/config.js';
import { generateSummary, matchUniversities } from './ai.js';
import { sendTemplate } from './email.js';

/**
 * Phase 3 -> Phase 4 bridge.
 *
 * Runs the AI pipeline for a submitted intake and stages EVERYTHING as
 * `pending_verification`, then opens a review task with an SLA clock.
 * Nothing produced here is visible to the student.
 */
export async function runIntakePipeline(profileId) {
  const profile = get(
    `SELECT p.*, u.full_name, u.email
       FROM student_profiles p JOIN users u ON u.id = p.user_id
      WHERE p.id = ?`,
    profileId
  );
  if (!profile) throw Object.assign(new Error('Profile not found'), { status: 404 });

  run(`UPDATE student_profiles SET intake_status='processing', updated_at=datetime('now') WHERE id=?`, profileId);

  const summary = await generateSummary(profile);
  const universities = all('SELECT * FROM universities');
  const { matches, usedFallback } = matchUniversities(profile, universities);

  tx(() => {
    // Supersede any previous un-reviewed draft.
    run(
      `DELETE FROM ai_summaries WHERE profile_id=? AND status='pending_verification'`,
      profileId
    );
    run(
      `DELETE FROM eligibility_matches
        WHERE profile_id=? AND status='pending_verification' AND added_by_staff=0`,
      profileId
    );

    run(
      `INSERT INTO ai_summaries (id, profile_id, summary, strengths, risks, model, status)
       VALUES (?, ?, ?, ?, ?, ?, 'pending_verification')`,
      randomId('sum'),
      profileId,
      summary.summary,
      toJson(summary.strengths),
      toJson(summary.risks),
      summary.model
    );

    for (const m of matches) {
      run(
        `INSERT INTO eligibility_matches
           (id, profile_id, university_id, match_score, tier, rationale, is_fallback, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_verification')
         ON CONFLICT(profile_id, university_id) DO UPDATE SET
           match_score=excluded.match_score,
           tier=excluded.tier,
           rationale=excluded.rationale,
           is_fallback=excluded.is_fallback`,
        randomId('mat'),
        profileId,
        m.universityId,
        m.score,
        m.tier,
        m.rationale,
        m.isFallback ? 1 : 0
      );
    }

    // Open (or refresh) the staff review task with its SLA deadline.
    const open = get(
      `SELECT id FROM review_tasks WHERE profile_id=? AND state IN ('queued','in_progress')`,
      profileId
    );
    if (!open) {
      run(
        `INSERT INTO review_tasks (id, profile_id, state, sla_due_at)
         VALUES (?, ?, 'queued', datetime('now', ?))`,
        randomId('rev'),
        profileId,
        `+${config.reviewSlaHours} hours`
      );
    }

    run(
      `UPDATE student_profiles SET intake_status='in_review', updated_at=datetime('now') WHERE id=?`,
      profileId
    );
  });

  await sendTemplate(profile.email, 'intake_submitted', {
    name: profile.full_name,
    slaHours: config.reviewSlaHours,
  });

  return { profileId, matchCount: matches.length, usedFallback, model: summary.model };
}
