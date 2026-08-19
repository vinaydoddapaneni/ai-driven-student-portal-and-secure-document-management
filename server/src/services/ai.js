import { config } from '../lib/config.js';
import { fromJson } from '../db/index.js';

/**
 * Phase 3 - AI summarization & matching.
 *
 * Two interchangeable backends:
 *   openai    - real LLM call, JSON-mode, with strict output validation
 *   heuristic - deterministic rules engine (default). Guarantees the
 *               pipeline works offline/in CI and gives us a golden
 *               baseline to compare LLM output against.
 *
 * Whatever the backend, output is treated as UNTRUSTED: callers store
 * it as `pending_verification` until a human approves it.
 */

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/** Normalise a GPA onto a 0-10 scale for comparison. */
export function normaliseGpa(gpa, scale) {
  const g = Number(gpa) || 0;
  const s = String(scale || '10');
  if (s === '4') return clamp((g / 4) * 10, 0, 10);
  if (s === '100') return clamp(g / 10, 0, 10);
  return clamp(g, 0, 10);
}

export function profileFacts(profile) {
  const scores = fromJson(profile.test_scores, {}) || {};
  return {
    name: profile.full_name || 'The candidate',
    college: profile.college_attended || 'an unnamed institution',
    degree: profile.degree || 'an undergraduate degree',
    gpa10: normaliseGpa(profile.gpa, profile.gpa_scale),
    rawGpa: profile.gpa,
    gpaScale: profile.gpa_scale || '10',
    ielts: Number(scores.IELTS ?? scores.ielts ?? 0) || null,
    toefl: Number(scores.TOEFL ?? scores.toefl ?? 0) || null,
    gre: Number(scores.GRE ?? scores.gre ?? 0) || null,
    gmat: Number(scores.GMAT ?? scores.gmat ?? 0) || null,
    workYears: Number(profile.work_years) || 0,
    workExperience: profile.work_experience || '',
    gapYears: Number(profile.education_gap_years) || 0,
    gapReason: profile.gap_reason || '',
    accomplishments: profile.accomplishments || '',
    interviewNotes: profile.interview_notes || '',
    countries: fromJson(profile.preferred_countries, []) || [],
    courses: fromJson(profile.preferred_courses, []) || [],
  };
}

// ---------------------------------------------------------------
// Summary generation
// ---------------------------------------------------------------

export async function generateSummary(profile) {
  if (config.ai.provider === 'openai' && config.ai.apiKey) {
    try {
      return await openAiSummary(profile);
    } catch (err) {
      console.error('[ai] OpenAI summary failed, using heuristic:', err.message);
    }
  }
  return heuristicSummary(profile);
}

function heuristicSummary(profile) {
  const f = profileFacts(profile);
  const strengths = [];
  const risks = [];

  if (f.gpa10 >= 8.5) strengths.push(`Strong academic record (${f.rawGpa}/${f.gpaScale} GPA)`);
  else if (f.gpa10 >= 7) strengths.push(`Solid academic standing (${f.rawGpa}/${f.gpaScale} GPA)`);
  else if (f.gpa10 > 0) risks.push(`GPA of ${f.rawGpa}/${f.gpaScale} is below the bar at selective programmes`);

  if (f.ielts >= 7) strengths.push(`Competitive IELTS score of ${f.ielts}`);
  else if (f.ielts && f.ielts < 6.5) risks.push(`IELTS ${f.ielts} falls under the common 6.5 minimum`);
  else if (!f.ielts && !f.toefl) risks.push('No English proficiency score on file yet');

  if (f.gre >= 315) strengths.push(`GRE ${f.gre} supports applications to ranked programmes`);
  if (f.workYears >= 2) strengths.push(`${f.workYears} year(s) of relevant work experience`);
  if (f.accomplishments) strengths.push('Documented extracurricular and project accomplishments');

  if (f.gapYears >= 2) {
    risks.push(
      `${f.gapYears} year education gap${f.gapReason ? ` (stated reason: ${f.gapReason})` : ''} will need justification in the SOP`
    );
  } else if (f.gapYears > 0) {
    strengths.push(`Short, explainable ${f.gapYears} year gap`);
  }
  if (!f.countries.length) risks.push('No target country selected yet');
  if (!f.courses.length) risks.push('No course preference recorded yet');

  const summary = [
    `${f.name} completed ${f.degree} at ${f.college} with a GPA of ${f.rawGpa ?? 'n/a'}/${f.gpaScale} (${f.gpa10.toFixed(1)}/10 normalised).`,
    f.ielts || f.gre || f.toefl || f.gmat
      ? `Standardised testing: ${[
          f.ielts && `IELTS ${f.ielts}`,
          f.toefl && `TOEFL ${f.toefl}`,
          f.gre && `GRE ${f.gre}`,
          f.gmat && `GMAT ${f.gmat}`,
        ]
          .filter(Boolean)
          .join(', ')}.`
      : 'No standardised test scores have been submitted so far.',
    f.workYears
      ? `The candidate brings ${f.workYears} year(s) of work experience${f.workExperience ? `: ${trim(f.workExperience, 180)}` : ''}.`
      : 'The candidate has no formal work experience recorded.',
    f.gapYears
      ? `There is an education gap of ${f.gapYears} year(s)${f.gapReason ? ` attributed to ${trim(f.gapReason, 120)}` : ''}.`
      : 'There is no education gap in the academic timeline.',
    f.accomplishments ? `Notable accomplishments: ${trim(f.accomplishments, 200)}.` : '',
    f.courses.length
      ? `Stated interest in ${f.courses.join(', ')}${f.countries.length ? ` with a preference to study in ${f.countries.join(', ')}` : ''}.`
      : 'Course preferences have not been finalised.',
    `Overall the profile reads as a ${band(f)} candidate for the selected preferences.`,
  ]
    .filter(Boolean)
    .join(' ');

  return { summary, strengths, risks, model: 'heuristic-v1' };
}

function band(f) {
  let s = f.gpa10;
  if (f.ielts >= 7) s += 0.6;
  if (f.gre >= 315) s += 0.6;
  if (f.workYears >= 2) s += 0.5;
  if (f.gapYears >= 3) s -= 1;
  if (s >= 9) return 'highly competitive';
  if (s >= 7.5) return 'competitive';
  if (s >= 6) return 'viable';
  return 'developing';
}

const trim = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));

async function openAiSummary(profile) {
  const f = profileFacts(profile);
  const body = {
    model: config.ai.model,
    response_format: { type: 'json_object' },
    temperature: 0.2,
    messages: [
      {
        role: 'system',
        content:
          'You are an admissions counselor assistant. Summarise the candidate factually. ' +
          'Never invent scores, institutions or achievements that are not in the input. ' +
          'Respond as JSON: {"summary": string, "strengths": string[], "risks": string[]}.',
      },
      { role: 'user', content: JSON.stringify(f) },
    ],
  };
  const res = await fetch(`${config.ai.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.ai.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${await res.text()}`);
  const json = await res.json();
  const parsed = JSON.parse(json.choices[0].message.content);
  if (!parsed.summary || typeof parsed.summary !== 'string') {
    throw new Error('Model returned no usable summary');
  }
  return {
    summary: parsed.summary,
    strengths: Array.isArray(parsed.strengths) ? parsed.strengths : [],
    risks: Array.isArray(parsed.risks) ? parsed.risks : [],
    model: config.ai.model,
  };
}

// ---------------------------------------------------------------
// Eligibility matching
// ---------------------------------------------------------------

/**
 * Score a candidate against every university row.
 * @returns {{matches:Array, usedFallback:boolean}}
 */
export function matchUniversities(profile, universities) {
  const f = profileFacts(profile);
  const wantsCourse = f.courses.map((c) => c.toLowerCase().trim()).filter(Boolean);
  const wantsCountry = f.countries.map((c) => c.toLowerCase().trim()).filter(Boolean);

  const scored = universities.map((u) => {
    const courseHit = wantsCourse.length
      ? wantsCourse.some((c) => courseSimilar(c, u.course))
      : false;
    const countryHit = wantsCountry.length
      ? wantsCountry.includes(String(u.country).toLowerCase())
      : false;

    const reasons = [];
    let score = 0;

    if (courseHit) { score += 40; reasons.push(`Course "${u.course}" matches a stated interest`); }
    if (countryHit) { score += 20; reasons.push(`Located in preferred country ${u.country}`); }

    // Academic fit
    const gpaGap = f.gpa10 - (u.min_gpa || 0);
    if (gpaGap >= 1.5) { score += 20; reasons.push('GPA comfortably clears the requirement'); }
    else if (gpaGap >= 0) { score += 14; reasons.push('GPA meets the minimum requirement'); }
    else if (gpaGap >= -0.5) { score += 5; reasons.push('GPA marginally below the stated minimum'); }
    else reasons.push(`GPA below the ${u.min_gpa} minimum`);

    // English proficiency
    if (u.min_ielts) {
      const eff = f.ielts || (f.toefl ? f.toefl / 13.3 : 0);
      if (eff >= u.min_ielts) { score += 10; reasons.push('English proficiency requirement satisfied'); }
      else if (eff) reasons.push(`IELTS ${eff.toFixed(1)} below required ${u.min_ielts}`);
      else reasons.push('English proficiency score still missing');
    } else score += 4;

    if (u.min_gre) {
      if (f.gre >= u.min_gre) { score += 8; reasons.push(`GRE ${f.gre} meets the ${u.min_gre} bar`); }
      else if (f.gre) reasons.push(`GRE ${f.gre} below required ${u.min_gre}`);
      else reasons.push('GRE not submitted');
    }

    if (f.workYears >= (u.min_work_years || 0)) {
      if (u.min_work_years > 0) { score += 6; reasons.push('Work experience requirement met'); }
    } else reasons.push(`Requires ${u.min_work_years} year(s) work experience`);

    if (f.gapYears <= (u.max_gap_years ?? 99)) {
      if (f.gapYears > 0) score += 2;
    } else { score -= 10; reasons.push(`Education gap exceeds the ${u.max_gap_years} year limit`); }

    const eligible = eligibilityCheck(f, u);
    if (!eligible.ok) score -= 15;

    return {
      university: u,
      score: clamp(Math.round(score), 0, 100),
      courseHit,
      countryHit,
      eligible: eligible.ok,
      blockers: eligible.blockers,
      rationale: reasons.join('. ') + '.',
    };
  });

  // Primary set: the course the student actually asked for.
  let pool = scored.filter((s) => s.courseHit && s.score > 0);
  let usedFallback = false;

  // Phase 5 - Smart fallback: no exact course match, so widen to the
  // preferred country / adjacent fields rather than showing nothing.
  if (pool.length === 0) {
    usedFallback = true;
    pool = scored
      .filter((s) => s.countryHit || s.eligible)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6);
    if (pool.length === 0) {
      pool = scored.sort((a, b) => b.score - a.score).slice(0, 5);
    }
  }

  const matches = pool
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((s) => ({
      universityId: s.university.id,
      score: s.score,
      tier: tierFor(s),
      rationale: s.rationale,
      isFallback: usedFallback,
    }));

  return { matches, usedFallback };
}

function eligibilityCheck(f, u) {
  const blockers = [];
  if (f.gpa10 < (u.min_gpa || 0)) blockers.push('gpa');
  if (u.min_ielts) {
    const eff = f.ielts || (f.toefl ? f.toefl / 13.3 : 0);
    if (eff < u.min_ielts) blockers.push('english');
  }
  if (u.min_gre && f.gre && f.gre < u.min_gre) blockers.push('gre');
  if (f.workYears < (u.min_work_years || 0)) blockers.push('work');
  if (f.gapYears > (u.max_gap_years ?? 99)) blockers.push('gap');
  return { ok: blockers.length === 0, blockers };
}

function tierFor(s) {
  if (!s.eligible || s.score < 45) return 'ambitious';
  if (s.score >= 75) return 'safe';
  return 'target';
}

/** Loose course similarity so "Data Science" hits "MS Data Science". */
function courseSimilar(want, have) {
  const a = want.toLowerCase();
  const b = String(have).toLowerCase();
  if (b.includes(a) || a.includes(b)) return true;
  const stop = new Set(['ms', 'msc', 'ma', 'in', 'of', 'and', 'the', 'science', 'studies']);
  const tok = (s) => new Set(s.split(/[^a-z0-9]+/).filter((w) => w && !stop.has(w)));
  const ta = tok(a);
  const tb = tok(b);
  if (!ta.size || !tb.size) return false;
  let hits = 0;
  for (const w of ta) if (tb.has(w)) hits++;
  return hits / Math.min(ta.size, tb.size) >= 0.5;
}
