import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';

export default function Login() {
  const [tab, setTab] = useState('student');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [health, setHealth] = useState(null);
  const { refresh } = useAuth();
  const nav = useNavigate();

  useEffect(() => {
    api.get('/health').then(setHealth).catch(() => {});
  }, []);

  const studentSignIn = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (health && !health.demoAuth) {
        // Real Google OAuth 2.0 consent flow.
        window.location.href = '/api/auth/google?returnTo=/portal';
        return;
      }
      await api.post('/auth/demo', { email });
      const u = await refresh();
      nav(u?.role === 'student' ? '/portal' : '/review');
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const staffSignIn = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/auth/staff/login', { email, password });
      await refresh();
      nav('/review');
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="center-wrap">
      <div className="login-card">
        <div style={{ textAlign: 'center', marginBottom: 26 }}>
          <div
            style={{
              width: 56, height: 56, borderRadius: 16, margin: '0 auto 14px',
              background: 'linear-gradient(135deg,#6366f1,#8b5cf6)',
              display: 'grid', placeItems: 'center', fontSize: 27,
            }}
          >
            🎓
          </div>
          <h1>StudyPath Portal</h1>
          <p className="sub" style={{ marginBottom: 0 }}>
            Secure admissions profiling &amp; document management
          </p>
        </div>

        <div className="card">
          <div className="tabs">
            <button className={tab === 'student' ? 'on' : ''} onClick={() => { setTab('student'); setError(''); }}>
              Student
            </button>
            <button className={tab === 'staff' ? 'on' : ''} onClick={() => { setTab('staff'); setError(''); }}>
              Staff
            </button>
          </div>

          {error && <div className="notice err">{error}</div>}

          {tab === 'student' ? (
            <form onSubmit={studentSignIn}>
              <div className="notice">
                🔒 <b>We never ask for your Gmail password.</b> Sign-in uses Google
                OAuth 2.0 — Google confirms who you are and issues us a limited,
                revocable token. Your credentials stay with Google.
              </div>

              {health?.demoAuth && (
                <div className="field">
                  <label>Google account email</label>
                  <input
                    type="email" required value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@gmail.com"
                  />
                  <div className="hint">
                    Demo mode: no Google credentials are configured on this server, so
                    the OAuth handshake is simulated. The account, token storage and
                    folder provisioning all behave identically.
                  </div>
                </div>
              )}

              <button className="btn" style={{ width: '100%' }} disabled={busy}>
                {busy ? 'Signing in…' : 'Continue with Google'}
              </button>
            </form>
          ) : (
            <form onSubmit={staffSignIn}>
              <div className="field">
                <label>Work email</label>
                <input
                  type="email" required value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="counselor@studyabroad.example.com"
                />
              </div>
              <div className="field">
                <label>Password</label>
                <input
                  type="password" required value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </div>
              <button className="btn" style={{ width: '100%' }} disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
              <div className="hint" style={{ marginTop: 12 }}>
                Seeded demo staff — counselor@studyabroad.example.com / Counsel@12345
              </div>
            </form>
          )}
        </div>

        {health && (
          <div className="row" style={{ justifyContent: 'center', fontSize: 12 }}>
            <span className="chip">auth: {health.demoAuth ? 'demo' : 'google oauth'}</span>
            <span className="chip">ai: {health.aiProvider}</span>
            <span className="chip">storage: {health.storageDriver}</span>
            <span className="chip">SLA: {health.reviewSlaHours}h</span>
          </div>
        )}
      </div>
    </div>
  );
}
