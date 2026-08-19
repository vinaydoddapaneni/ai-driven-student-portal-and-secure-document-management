import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';

const EMPTY = {
  phone: '', dateOfBirth: '', nationality: '',
  collegeAttended: '', degree: '', gpa: '', gpaScale: '10',
  testScores: { IELTS: '', TOEFL: '', GRE: '', GMAT: '' },
  workExperience: '', workYears: 0,
  educationGapYears: 0, gapReason: '',
  accomplishments: '',
  preferredCountries: [], preferredCourses: [],
};

/** Phase 2 - the interactive intake form. */
export default function Intake() {
  const [form, setForm] = useState(EMPTY);
  const [options, setOptions] = useState({ countries: [], courses: [] });
  const [status, setStatus] = useState('draft');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [courseInput, setCourseInput] = useState('');
  const { refresh } = useAuth();
  const nav = useNavigate();

  useEffect(() => {
    (async () => {
      try {
        const [{ profile }, opts] = await Promise.all([
          api.get('/intake/me'),
          api.get('/intake/options'),
        ]);
        setOptions(opts);
        setStatus(profile.intakeStatus);
        setForm({
          ...EMPTY,
          ...Object.fromEntries(
            Object.entries(profile).filter(([k, v]) => k in EMPTY && v !== null)
          ),
          testScores: { ...EMPTY.testScores, ...(profile.testScores || {}) },
          gpa: profile.gpa ?? '',
        });
      } catch (err) {
        setMsg({ type: 'err', text: err.message });
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setScore = (k, v) => setForm((f) => ({ ...f, testScores: { ...f.testScores, [k]: v } }));

  const toggle = (key, value) =>
    setForm((f) => ({
      ...f,
      [key]: f[key].includes(value) ? f[key].filter((x) => x !== value) : [...f[key], value],
    }));

  const payload = () => ({
    ...form,
    gpa: Number(form.gpa),
    workYears: Number(form.workYears) || 0,
    educationGapYears: Number(form.educationGapYears) || 0,
    testScores: Object.fromEntries(
      Object.entries(form.testScores)
        .filter(([, v]) => v !== '' && v !== null && !Number.isNaN(Number(v)))
        .map(([k, v]) => [k, Number(v)])
    ),
  });

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      await api.put('/intake/me', payload());
      setMsg({ type: 'ok', text: 'Draft saved. You can come back and finish later.' });
    } catch (err) {
      setMsg({ type: 'err', text: err.message });
    } finally { setBusy(false); }
  };

  const submit = async () => {
    setBusy(true); setMsg(null);
    try {
      await api.put('/intake/me', payload());
      const res = await api.post('/intake/me/submit');
      await refresh();
      setStatus('in_review');
      setMsg({ type: 'ok', text: res.message });
      setTimeout(() => nav('/portal'), 1400);
    } catch (err) {
      setMsg({ type: 'err', text: err.message });
    } finally { setBusy(false); }
  };

  if (loading) return <div className="spinner" />;

  const locked = status === 'verified' || status === 'in_review' || status === 'processing';

  return (
    <div className="page narrow">
      <h1>Your academic profile</h1>
      <p className="sub">
        These details drive your AI profile summary and university matching. Everything
        is stored in our encrypted CRM — never on a personal drive or spreadsheet.
      </p>

      {msg && <div className={`notice ${msg.type}`}>{msg.text}</div>}
      {locked && (
        <div className="notice warn">
          Your profile is <b>{status.replace('_', ' ')}</b>. It is locked while a counselor
          verifies it. Contact your counselor if something needs changing.
        </div>
      )}

      <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="card">
          <h2>Personal details</h2>
          <div className="grid two">
            <div className="field">
              <label>Phone</label>
              <input value={form.phone || ''} onChange={(e) => set('phone', e.target.value)} placeholder="+91 98765 43210" />
            </div>
            <div className="field">
              <label>Date of birth</label>
              <input type="date" value={form.dateOfBirth || ''} onChange={(e) => set('dateOfBirth', e.target.value)} />
            </div>
            <div className="field">
              <label>Nationality</label>
              <input value={form.nationality || ''} onChange={(e) => set('nationality', e.target.value)} placeholder="Indian" />
            </div>
          </div>
        </div>

        <div className="card">
          <h2>Education</h2>
          <div className="field">
            <label>College / university attended *</label>
            <input
              required value={form.collegeAttended || ''}
              onChange={(e) => set('collegeAttended', e.target.value)}
              placeholder="VIT Vellore"
            />
          </div>
          <div className="grid two">
            <div className="field">
              <label>Degree</label>
              <input value={form.degree || ''} onChange={(e) => set('degree', e.target.value)} placeholder="B.Tech Computer Science" />
            </div>
            <div className="field">
              <label>GPA / percentage *</label>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <input
                  type="number" step="0.01" required value={form.gpa}
                  onChange={(e) => set('gpa', e.target.value)} placeholder="8.2"
                />
                <select
                  value={form.gpaScale} onChange={(e) => set('gpaScale', e.target.value)}
                  style={{ width: 120 }}
                >
                  <option value="10">out of 10</option>
                  <option value="4">out of 4</option>
                  <option value="100">out of 100</option>
                </select>
              </div>
            </div>
          </div>

          <h3 style={{ marginTop: 10 }}>Test scores</h3>
          <div className="grid three">
            {['IELTS', 'TOEFL', 'GRE', 'GMAT'].map((k) => (
              <div className="field" key={k}>
                <label>{k}</label>
                <input
                  type="number" step="0.5"
                  value={form.testScores[k] ?? ''}
                  onChange={(e) => setScore(k, e.target.value)}
                  placeholder="—"
                />
              </div>
            ))}
          </div>
          <div className="hint">Leave blank if you have not taken the test yet.</div>
        </div>

        <div className="card">
          <h2>Experience &amp; gaps</h2>
          <div className="grid two">
            <div className="field">
              <label>Years of work experience</label>
              <input
                type="number" step="0.5" min="0" value={form.workYears}
                onChange={(e) => set('workYears', e.target.value)}
              />
            </div>
            <div className="field">
              <label>Education gap (years)</label>
              <input
                type="number" step="0.5" min="0" value={form.educationGapYears}
                onChange={(e) => set('educationGapYears', e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label>Describe your work experience</label>
            <textarea
              value={form.workExperience || ''}
              onChange={(e) => set('workExperience', e.target.value)}
              placeholder="Software Engineer at Infosys (2022-2024) — built payment reconciliation services…"
            />
          </div>
          {Number(form.educationGapYears) > 0 && (
            <div className="field">
              <label>Reason for the gap</label>
              <textarea
                value={form.gapReason || ''}
                onChange={(e) => set('gapReason', e.target.value)}
                placeholder="Prepared for competitive exams / family responsibilities / medical…"
              />
              <div className="hint">
                A clearly explained gap is rarely a problem — this text helps your counselor
                frame it in your application.
              </div>
            </div>
          )}
          <div className="field">
            <label>Learning accomplishments</label>
            <textarea
              value={form.accomplishments || ''}
              onChange={(e) => set('accomplishments', e.target.value)}
              placeholder="Publications, hackathons, certifications, open-source, leadership roles…"
            />
          </div>
        </div>

        <div className="card">
          <h2>Preferences</h2>
          <div className="field">
            <label>Preferred countries</label>
            <div className="row">
              {options.countries.map((c) => (
                <span
                  key={c}
                  className={`chip pick ${form.preferredCountries.includes(c) ? 'on' : ''}`}
                  onClick={() => !locked && toggle('preferredCountries', c)}
                >
                  {c}
                </span>
              ))}
            </div>
          </div>

          <div className="field">
            <label>Courses you are interested in</label>
            <div className="row" style={{ marginBottom: 10 }}>
              {form.preferredCourses.map((c) => (
                <span key={c} className="chip">
                  {c}
                  <button type="button" onClick={() => toggle('preferredCourses', c)}>×</button>
                </span>
              ))}
            </div>
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <input
                list="course-list" value={courseInput}
                onChange={(e) => setCourseInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const v = courseInput.trim();
                    if (v && !form.preferredCourses.includes(v)) toggle('preferredCourses', v);
                    setCourseInput('');
                  }
                }}
                placeholder="Type a course and press Enter (e.g. Data Science)"
              />
              <button
                type="button" className="btn ghost"
                onClick={() => {
                  const v = courseInput.trim();
                  if (v && !form.preferredCourses.includes(v)) toggle('preferredCourses', v);
                  setCourseInput('');
                }}
              >
                Add
              </button>
            </div>
            <datalist id="course-list">
              {options.courses.map((c) => <option key={c} value={c} />)}
            </datalist>
            <div className="hint">
              Not finding your exact course? Add it anyway — if we can't match it we'll
              recommend the closest verified alternatives.
            </div>
          </div>
        </div>

        <div className="row">
          <button className="btn ghost" onClick={save} disabled={busy}>
            Save draft
          </button>
          <button className="btn" onClick={submit} disabled={busy || !form.collegeAttended || form.gpa === ''}>
            {busy ? 'Submitting…' : 'Submit for review'}
          </button>
        </div>
        <div className="hint" style={{ marginTop: 10 }}>
          On submit, our AI drafts your profile summary and a university shortlist. A human
          counselor verifies it before anything appears on your dashboard.
        </div>
      </fieldset>
    </div>
  );
}
