import { Routes, Route, Navigate, NavLink, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth.jsx';
import Login from './pages/Login.jsx';
import Intake from './pages/Intake.jsx';
import Documents from './pages/Documents.jsx';
import Portal from './pages/Portal.jsx';
import ReviewQueue from './pages/ReviewQueue.jsx';
import ReviewDetail from './pages/ReviewDetail.jsx';

function Nav() {
  const { user, logout, isStaff } = useAuth();
  if (!user) return null;
  return (
    <nav className="nav">
      <div className="brand">
        <div className="dot">🎓</div>
        <span>StudyPath</span>
      </div>
      <div className="links">
        {isStaff ? (
          <NavLink to="/review" className={({ isActive }) => (isActive ? 'active' : '')}>
            Review Queue
          </NavLink>
        ) : (
          <>
            <NavLink to="/portal" className={({ isActive }) => (isActive ? 'active' : '')}>
              My Shortlist
            </NavLink>
            <NavLink to="/intake" className={({ isActive }) => (isActive ? 'active' : '')}>
              Intake Form
            </NavLink>
            <NavLink to="/documents" className={({ isActive }) => (isActive ? 'active' : '')}>
              Documents
            </NavLink>
          </>
        )}
      </div>
      <div className="spacer" />
      <div className="who">
        <b>{user.name}</b>
        {user.role} · {user.email}
      </div>
      <button className="btn ghost sm" onClick={logout}>
        Sign out
      </button>
    </nav>
  );
}

function Protected({ children, staffOnly = false }) {
  const { user, loading, isStaff } = useAuth();
  const location = useLocation();
  if (loading) return <div className="spinner" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (staffOnly && !isStaff) return <Navigate to="/portal" replace />;
  if (!staffOnly && isStaff) return <Navigate to="/review" replace />;
  return children;
}

export default function App() {
  const { user, loading, isStaff } = useAuth();
  return (
    <div className="shell">
      <Nav />
      <Routes>
        <Route
          path="/login"
          element={user ? <Navigate to={isStaff ? '/review' : '/portal'} replace /> : <Login />}
        />
        <Route path="/portal" element={<Protected><Portal /></Protected>} />
        <Route path="/intake" element={<Protected><Intake /></Protected>} />
        <Route path="/documents" element={<Protected><Documents /></Protected>} />
        <Route path="/review" element={<Protected staffOnly><ReviewQueue /></Protected>} />
        <Route path="/review/:taskId" element={<Protected staffOnly><ReviewDetail /></Protected>} />
        <Route
          path="*"
          element={
            loading ? <div className="spinner" /> : <Navigate to={user ? (isStaff ? '/review' : '/portal') : '/login'} replace />
          }
        />
      </Routes>
    </div>
  );
}
