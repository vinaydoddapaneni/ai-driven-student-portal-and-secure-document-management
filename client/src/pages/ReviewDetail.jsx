import { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { api } from '../lib/api.js';

/** Phase 4 - the full verification workspace for one candidate. */
export default function ReviewDetail() {
  const { taskId } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [summaryText, setSummaryText] = useState('');
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState([]);

  const load = async () => {
    try {
      const data = await api.get(`/review/tasks/${taskId}`);
      setD(data);
      setSummaryText(data.summary?.text || '');
    } catch (e) { setErr(e.message); }
  };
  useEffect(() => { load(); }, [taskId]);

  const act = async (fn, okMsg) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (okMsg) setMsg({ type: 'ok', text: okMsg }); await load(); }
    catch (e) { setMsg({ type: 'err', text: e.message }); }
    finally { setBusy(false); }
  };

  const approve = async () => {
    setBusy(true); setMsg(null);
    try {
      const res = await api.post(`/review/tasks/${taskId}/approve`, { note });
      setMsg({ type: 'ok', text: `Published ${res.published} universities to the student portal.` });
      setTimeout(() => nav('/review'), 1200);
    } catch (e) { setMsg({ type: 'err', text: e.message }); setBusy(false); }
  };

  const reject = async () => {
    if (!note.trim()) { setMsg({ type: 'err', text: 'Add a note explaining what the student must fix.' }); return; }
    setBusy(true);
    try {
      await api.post(`/review/tasks/${taskId}/reject`, { note });
      nav('/review');
    } catch (e) { setMsg({ type: 'err', text: e.message }); setBusy(false); }
  };

  const doSearch = async (q) => {
    setSearch(q);
    if (q.length < 2) return setResults([]);
    const r = await api.get(`/review/universities?q=${encodeURIComponent(q)}`);
    setResults(r.universities.slice(0, 6));
  };

  if (err) return <div className="page"><div className="notice err">{err}</div></div>;
  if (!d) return <div className="spinner" />;

  const p = d.profile;
  const pending = d.matches.filter((m) => m.status === 'pending_verification');
  const isFallback = d.matches.some((m) => m.isFallback);
  const decided = d.task.state === 'approved' || d.task.state === 'rejected';

  return (
    <div className="page">
      <Link to="/review" className="muted" style={{ fontSize: 13 }}>← Back to queue</Link>
      <div className="between" style={{ margin: '10px 0 6px' }}>
        <div>
          <h1 style={{ marginBottom: 2 }}>{d.student.name}</h1>
          <p className="sub" style={{ marginBottom: 0 }}>{d.student.email}</p>
        </div>
        <span className={`badge ${decided ? 'verified' : 'pending'}`}>
          {decided ? d.task.state : 'Pending verification'}
        </span>
      </div>

      {msg && <div className={`notice ${msg.type}`} style={{ marginTop: 16 }}>{msg.text}</div>}
      {!decided && (
        <div className="notice" style={{ marginTop: 16 }}>
          🔒 Everything below is <b>hidden from the student</b> until you approve it.
          Cross-check the AI output against the uploaded documents before publishing.
        </div>
      )}

      <div className="grid two" style={{ alignItems: 'start' }}>
        <div>
          <div className="card">
            <h2>Intake data</h2>
            <Row k="College" v={p.collegeAttended} />
            <Row k="Degree" v={p.degree} />
            <Row k="GPA" v={p.gpa != null ? `${p.gpa} / ${p.gpaScale}` : null} />
            <Row k="Test scores" v={Object.entries(p.testScores || {}).map(([a, b]) => `${a} ${b}`).join(', ')} />
            <Row k="Work experience" v={p.workYears ? `${p.workYears} yrs` : 'None'} />
            <Row k="Education gap" v={p.educationGapYears ? `${p.educationGapYears} yrs — ${p.gapReason || 'no reason given'}` : 'None'} />
            <Row k="Accomplishments" v={p.accomplishments} />
            <Row k="Wants" v={`${(p.preferredCourses || []).join(', ') || '—'} in ${(p.preferredCountries || []).join(', ') || '—'}`} />
          </div>

          <div className="card">
            <h2>Documents ({d.documents.length})</h2>
            {d.documents.length === 0 ? (
              <p className="muted" style={{ fontSize: 13.5, margin: 0 }}>
                No documents uploaded. Consider rejecting until transcripts are provided.
              </p>
            ) : (
              d.documents.map((doc) => (
                <div className="doc" key={doc.id}>
                  <div className="ico">📎</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="n">{doc.originalName}</div>
                    <div className="m">{doc.docType.replace('_', ' ')} · {Math.round(doc.sizeBytes / 1024)} KB</div>
                  </div>
                  <a className="btn ghost sm" href={doc.downloadUrl} target="_blank" rel="noreferrer">Open</a>
                </div>
              ))
            )}
          </div>
        </div>

        <div>
          <div className="card">
            <div className="between" style={{ marginBottom: 10 }}>
              <h2 style={{ margin: 0 }}>AI profile summary</h2>
              <span className="chip">{d.summary?.model || 'n/a'}</span>
            </div>
            {d.summary ? (
              editing ? (
                <>
                  <textarea
                    value={summaryText} onChange={(e) => setSummaryText(e.target.value)}
                    style={{ minHeight: 170 }}
                  />
                  <div className="row" style={{ marginTop: 10 }}>
                    <button
                      className="btn sm" disabled={busy}
                      onClick={() =>
                        act(
                          () => api.put(`/review/summaries/${d.summary.id}`, { text: summaryText }),
                          'Summary overridden.'
                        ).then(() => setEditing(false))
                      }
                    >
                      Save override
                    </button>
                    <button className="btn ghost sm" onClick={() => { setEditing(false); setSummaryText(d.summary.text); }}>
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p style={{ lineHeight: 1.7, fontSize: 14, margin: '0 0 12px' }}>{d.summary.text}</p>
                  {d.summary.editedByStaff && <span className="chip" style={{ marginBottom: 10 }}>✎ edited by staff</span>}
                  <div className="grid two" style={{ marginBottom: 12 }}>
                    <div>
                      <h3 style={{ color: '#34d399' }}>Strengths</h3>
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7, color: '#cbd5f5' }}>
                        {d.summary.strengths.map((s, i) => <li key={i}>{s}</li>)}
                      </ul>
                    </div>
                    <div>
                      <h3 style={{ color: '#fbbf24' }}>Risks</h3>
                      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7, color: '#cbd5f5' }}>
                        {d.summary.risks.map((s, i) => <li key={i}>{s}</li>)}
                      </ul>
                    </div>
                  </div>
                  {!decided && <button className="btn ghost sm" onClick={() => setEditing(true)}>Override summary</button>}
                </>
              )
            ) : (
              <p className="muted" style={{ fontSize: 13.5 }}>No summary generated yet.</p>
            )}
          </div>

          <div className="card">
            <div className="between" style={{ marginBottom: 12 }}>
              <h2 style={{ margin: 0 }}>Proposed universities ({d.matches.length})</h2>
              {!decided && (
                <button className="btn ghost sm" disabled={busy}
                  onClick={() => act(() => api.post(`/review/profiles/${p.id}/rerun`), 'Pipeline re-run.')}>
                  Re-run AI
                </button>
              )}
            </div>

            {isFallback && (
              <div className="notice warn">
                ⚠️ No university in the catalogue teaches this student's exact course.
                These are fallback recommendations — the student will see an apology
                banner alongside them.
              </div>
            )}

            {d.matches.map((m) => (
              <div className="uni" key={m.id} style={{ marginBottom: 10 }}>
                <div className="top">
                  <div>
                    <div className="name">{m.university.name}</div>
                    <div className="course">{m.university.course}</div>
                  </div>
                  <div className="score" style={{ '--v': m.score }}><span>{m.score}</span></div>
                </div>
                <div className="meta">
                  <span>{m.university.country}</span>
                  <span>Min GPA {m.university.minGpa}</span>
                  {m.university.minIelts && <span>IELTS {m.university.minIelts}</span>}
                </div>
                <div className="row" style={{ marginBottom: 8 }}>
                  <span className={`badge ${m.tier}`}>{m.tier}</span>
                  {m.addedByStaff && <span className="chip">manual</span>}
                  {m.isFallback && <span className="chip">fallback</span>}
                </div>
                <div className="why">{m.rationale}</div>
                {!decided && (
                  <button
                    className="btn danger sm" style={{ marginTop: 10 }} disabled={busy}
                    onClick={() => act(() => api.post(`/review/matches/${m.id}/reject`), 'Match removed.')}
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}

            {!decided && (
              <div style={{ marginTop: 16 }}>
                <label>Add a university the AI missed</label>
                <input value={search} onChange={(e) => doSearch(e.target.value)} placeholder="Search the catalogue…" />
                {results.map((u) => (
                  <div className="doc" key={u.id} style={{ marginTop: 8 }}>
                    <div style={{ flex: 1 }}>
                      <div className="n">{u.name}</div>
                      <div className="m">{u.course} · {u.country}</div>
                    </div>
                    <button
                      className="btn sm" disabled={busy}
                      onClick={() =>
                        act(
                          () => api.post(`/review/profiles/${p.id}/matches`, { universityId: u.id, tier: 'target' }),
                          'University added.'
                        ).then(() => { setSearch(''); setResults([]); })
                      }
                    >
                      Add
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {!decided && (
        <div className="card">
          <h2>Decision</h2>
          <div className="field">
            <label>Note (required to send back, optional to approve)</label>
            <textarea
              value={note} onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Verified transcripts against GPA. Removed CMU — GRE below cutoff."
            />
          </div>
          <div className="row">
            <button className="btn ok" onClick={approve} disabled={busy || pending.length === 0}>
              ✓ Approve &amp; publish {pending.length} to student
            </button>
            <button className="btn danger" onClick={reject} disabled={busy}>
              Send back for more info
            </button>
          </div>
          <div className="hint" style={{ marginTop: 10 }}>
            Approving flips the status to <b>Verified</b> and the shortlist appears in the
            student's portal instantly.
          </div>
        </div>
      )}
    </div>
  );
}

const Row = ({ k, v }) => (
  <div style={{ display: 'flex', gap: 14, padding: '9px 0', borderBottom: '1px solid rgba(38,50,88,0.5)', fontSize: 13.5 }}>
    <div className="muted" style={{ width: 130, flexShrink: 0 }}>{k}</div>
    <div style={{ flex: 1 }}>{v || <span className="muted">—</span>}</div>
  </div>
);
