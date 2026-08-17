import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';

const STEPS = [
  ['draft', 'Intake form'],
  ['submitted', 'Submitted'],
  ['in_review', 'Counselor review'],
  ['verified', 'Shortlist published'],
];
const ORDER = { draft: 0, submitted: 1, processing: 1, in_review: 2, verified: 3 };

/** Phase 5 - the student-facing eligibility board. */
export default function Portal() {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const [d, s] = await Promise.all([api.get('/portal/dashboard'), api.get('/portal/status')]);
        setData(d);
        setStatus(s);
      } catch (e) {
        setErr(e.message);
      }
    })();
  }, []);

  if (err) return <div className="page"><div className="notice err">{err}</div></div>;
  if (!data) return <div className="spinner" />;

  const step = ORDER[data.status] ?? 0;

  return (
    <div className="page">
      <h1>Your university shortlist</h1>
      <p className="sub">{data.message || status?.message}</p>

      <div className="steps">
        {STEPS.map(([key, label], i) => (
          <div key={key} className={`step ${i < step ? 'done' : i === step ? 'now' : ''}`}>
            <div className="k">Step {i + 1}</div>
            <div className="v">{label}</div>
          </div>
        ))}
      </div>

      {!data.released ? (
        <PendingState data={data} status={status} />
      ) : (
        <>
          {data.summary && (
            <div className="card">
              <div className="between" style={{ marginBottom: 12 }}>
                <h2 style={{ margin: 0 }}>Your counselor-verified profile</h2>
                <span className="badge verified">✓ Verified by a counselor</span>
              </div>
              <p style={{ lineHeight: 1.7, fontSize: 14.5, margin: '0 0 16px' }}>{data.summary.text}</p>
              <div className="grid two">
                {data.summary.strengths?.length > 0 && (
                  <div>
                    <h3 style={{ color: '#34d399' }}>Strengths</h3>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, lineHeight: 1.8, color: '#cbd5f5' }}>
                      {data.summary.strengths.map((s, i) => <li key={i}>{s}</li>)}
                    </ul>
                  </div>
                )}
                {data.summary.risks?.length > 0 && (
                  <div>
                    <h3 style={{ color: '#fbbf24' }}>Things to work on</h3>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, lineHeight: 1.8, color: '#cbd5f5' }}>
                      {data.summary.risks.map((s, i) => <li key={i}>{s}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Smart fallback UI */}
          {data.fallback?.active && (
            <div className="notice warn">
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>
                💜 {data.fallback.headline}
              </div>
              {data.fallback.message}
            </div>
          )}

          {data.matches.length > 0 && (
            <>
              <div className="grid three" style={{ marginBottom: 18 }}>
                <div className="card stat" style={{ margin: 0 }}>
                  <div className="n" style={{ color: '#34d399' }}>{data.counts.safe}</div>
                  <div className="l">Safe</div>
                </div>
                <div className="card stat" style={{ margin: 0 }}>
                  <div className="n" style={{ color: '#a5b4fc' }}>{data.counts.target}</div>
                  <div className="l">Target</div>
                </div>
                <div className="card stat" style={{ margin: 0 }}>
                  <div className="n" style={{ color: '#fbbf24' }}>{data.counts.ambitious}</div>
                  <div className="l">Ambitious</div>
                </div>
              </div>

              <div className="grid two">
                {data.matches.map((m) => <UniCard key={m.id} m={m} />)}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function PendingState({ data, status }) {
  const due = status?.expectedBy ? new Date(status.expectedBy.replace(' ', 'T') + 'Z') : null;
  return (
    <div className="card" style={{ textAlign: 'center', padding: '46px 24px' }}>
      <div style={{ fontSize: 44, marginBottom: 14 }}>
        {data.status === 'draft' ? '📝' : data.status === 'in_review' ? '🔍' : '⚙️'}
      </div>
      <h2>
        {data.status === 'draft'
          ? 'Tell us about yourself'
          : data.status === 'in_review'
            ? 'A counselor is verifying your shortlist'
            : 'Analysing your profile'}
      </h2>
      <p className="sub" style={{ maxWidth: 520, margin: '0 auto 22px' }}>
        {data.status === 'draft'
          ? 'Complete the intake form and upload your documents. Our AI drafts a shortlist, then a human counselor verifies every recommendation before you see it.'
          : data.status === 'in_review'
            ? `Our AI has drafted your matches and a counselor is cross-checking them against each university's real eligibility criteria. This normally takes 1-2 days${due ? `, and by ${due.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })} at the latest` : ''}.`
            : 'This only takes a moment.'}
      </p>

      {status?.counselorNote && (
        <div className="notice warn" style={{ textAlign: 'left', maxWidth: 520, margin: '0 auto 20px' }}>
          <b>Note from your counselor:</b> {status.counselorNote}
        </div>
      )}

      {data.status === 'draft' && (
        <div className="row" style={{ justifyContent: 'center' }}>
          <Link className="btn" to="/intake">Start the intake form</Link>
          <Link className="btn ghost" to="/documents">Upload documents</Link>
        </div>
      )}
      {data.status === 'in_review' && (
        <div className="row" style={{ justifyContent: 'center' }}>
          <span className="chip">📎 {data.documentCount} documents on file</span>
          <span className="chip">🔒 Nothing is published until it is verified</span>
        </div>
      )}
    </div>
  );
}

function UniCard({ m }) {
  const u = m.university;
  return (
    <div className="uni">
      <div className="top">
        <div>
          <div className="name">{u.name}</div>
          <div className="muted" style={{ fontSize: 12.5 }}>
            {u.city ? `${u.city}, ` : ''}{u.country}{u.ranking ? ` · World #${u.ranking}` : ''}
          </div>
        </div>
        <div className="score" style={{ '--v': m.score }}>
          <span>{m.score}</span>
        </div>
      </div>
      <div className="course">{u.course}</div>
      <div className="row" style={{ marginBottom: 10 }}>
        <span className={`badge ${m.tier}`}>{m.tier}</span>
        {m.addedByStaff && <span className="chip">added by your counselor</span>}
      </div>
      <div className="meta">
        {u.minGpa ? <span>Min GPA {u.minGpa}</span> : null}
        {u.minIelts ? <span>IELTS {u.minIelts}</span> : null}
        {u.minGre ? <span>GRE {u.minGre}</span> : null}
        {u.tuitionUsd ? <span>${u.tuitionUsd.toLocaleString()}/yr</span> : null}
        {u.intakeMonths ? <span>Intake: {u.intakeMonths}</span> : null}
      </div>
      {m.rationale && <div className="why">{m.rationale}</div>}
    </div>
  );
}
