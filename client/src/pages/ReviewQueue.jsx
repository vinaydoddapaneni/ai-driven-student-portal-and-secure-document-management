import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';

/** Phase 4 - the counselors' queue, ordered by SLA urgency. */
export default function ReviewQueue() {
  const [tasks, setTasks] = useState([]);
  const [slaHours, setSlaHours] = useState(48);
  const [filter, setFilter] = useState('open');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const nav = useNavigate();

  useEffect(() => {
    setLoading(true);
    api
      .get(`/review/queue?state=${filter}`)
      .then((d) => { setTasks(d.tasks); setSlaHours(d.slaHours); })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, [filter]);

  const breached = tasks.filter((t) => t.slaStatus === 'breached').length;
  const atRisk = tasks.filter((t) => t.slaStatus === 'at_risk').length;

  return (
    <div className="page">
      <div className="between" style={{ marginBottom: 8 }}>
        <div>
          <h1>Review queue</h1>
          <p className="sub" style={{ marginBottom: 0 }}>
            Verify every AI-drafted profile before it reaches the student. Target
            turnaround is {slaHours} hours.
          </p>
        </div>
        <div className="row">
          {['open', 'approved', 'all'].map((f) => (
            <button key={f} className={`btn ${filter === f ? '' : 'ghost'} sm`} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
      </div>

      {err && <div className="notice err">{err}</div>}

      <div className="grid three" style={{ marginTop: 22, marginBottom: 4 }}>
        <div className="card stat"><div className="n">{tasks.length}</div><div className="l">In queue</div></div>
        <div className="card stat"><div className="n" style={{ color: '#fbbf24' }}>{atRisk}</div><div className="l">Due soon</div></div>
        <div className="card stat"><div className="n" style={{ color: '#f87171' }}>{breached}</div><div className="l">SLA breached</div></div>
      </div>

      <div className="card">
        {loading ? (
          <div className="spinner" />
        ) : tasks.length === 0 ? (
          <p className="muted" style={{ fontSize: 14, margin: 0 }}>Nothing in this view. 🎉</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th>Student</th><th>College</th><th>GPA</th><th>Interests</th>
                  <th>Docs</th><th>Matches</th><th>SLA</th><th>State</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id} onClick={() => nav(`/review/${t.id}`)}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{t.student.name}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{t.student.email}</div>
                    </td>
                    <td>{t.college || '—'}</td>
                    <td>{t.gpa != null ? `${t.gpa}/${t.gpaScale}` : '—'}</td>
                    <td style={{ maxWidth: 200 }}>
                      <div style={{ fontSize: 13 }}>{t.courses.join(', ') || '—'}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{t.countries.join(', ')}</div>
                    </td>
                    <td>{t.documentCount}</td>
                    <td>{t.pendingMatches}</td>
                    <td>
                      <span className={`badge ${t.slaStatus}`}>
                        {t.slaStatus === 'breached'
                          ? `${Math.abs(t.hoursRemaining).toFixed(0)}h over`
                          : `${t.hoursRemaining.toFixed(0)}h left`}
                      </span>
                    </td>
                    <td><span className="chip">{t.state.replace('_', ' ')}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
