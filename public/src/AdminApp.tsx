import React, { useState, useEffect, Suspense, lazy } from 'react';
import { Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { ShieldCheck, Mail, Lock, Eye, EyeOff, AlertCircle, ArrowRight, Loader2 } from 'lucide-react';
import atcLogo from './assets/ATC_Logo.png';
import { AuthProvider, useAuth, type User } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider, useToast } from './components/Toast';
import { apiCall, setAccessToken } from './services/api';

const AdminDashboard = lazy(() => import('./pages/AdminDashboard'));

const ADMIN_IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes strict admin idle timeout

function isAdminUser(user: User | null | undefined): boolean {
  if (!user) return false;
  const adminRoles = ['admin', 'superuser'];
  const role = (user.role || '').toLowerCase();
  return adminRoles.includes(role) || Boolean(user.roles?.some((r) => adminRoles.includes(r.toLowerCase())));
}

function getCustomerPortalUrl(): string {
  const configured = import.meta.env.VITE_CUSTOMER_URL as string | undefined;
  if (configured) return configured.replace(/\/$/, '');

  const { protocol, hostname, port } = window.location;
  if (hostname.startsWith('admin.')) {
    return `${protocol}//${hostname.slice('admin.'.length)}${port ? `:${port}` : ''}`;
  }
  if (port === '5175') {
    return `${protocol}//${hostname}:5174`;
  }
  return `${protocol}//${hostname}${port ? `:${port}` : ''}`;
}

function getSupportPortalUrl(): string {
  const configured = import.meta.env.VITE_SUPPORT_URL as string | undefined;
  if (configured) return configured.replace(/\/$/, '');

  const { protocol, hostname, port } = window.location;
  if (hostname.startsWith('admin.')) {
    return `${protocol}//support.${hostname.slice('admin.'.length)}${port ? `:${port}` : ''}`;
  }
  if (port === '5175') {
    return `${protocol}//${hostname}:5176`;
  }
  return `${protocol}//support.atechconsult.com`;
}

function AdminLoadingFallback() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 dark:bg-[#0b0f19] gap-3">
      <div className="w-8 h-8 border-3 border-blue-600/20 border-t-blue-600 rounded-full animate-spin" />
      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Loading Admin Control Center...</p>
    </div>
  );
}

function RedirectToCustomerPortal() {
  useEffect(() => {
    window.location.href = `${getCustomerPortalUrl()}/dashboard`;
  }, []);
  return <AdminLoadingFallback />;
}

function AdminIdleMonitor() {
  const { isAuthenticated, logout } = useAuth();
  const { toast } = useToast();

  useEffect(() => {
    if (!isAuthenticated) return;

    let timer: number | undefined;
    const resetTimer = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        toast.warning('Admin session expired after 30 minutes of inactivity.');
        logout();
      }, ADMIN_IDLE_TIMEOUT_MS);
    };

    const events: Array<keyof WindowEventMap> = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));
    resetTimer();

    return () => {
      if (timer) window.clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [isAuthenticated, logout, toast]);

  return null;
}

function AdminLogin() {
  const { isAuthenticated, user, login } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isAuthenticated && isAdminUser(user)) {
      navigate('/', { replace: true });
    }
  }, [isAuthenticated, user, navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const data = await apiCall('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password }),
      });

      if (!isAdminUser(data?.user)) {
        try {
          await apiCall('/auth/logout', { method: 'POST' });
        } catch {
          // ignore cleanup errors
        }
        setAccessToken(null);
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        setError('Access denied. Full Administrator privileges are required. Support staff should use the Support Desk.');
        return;
      }

      const token = data.accessToken || data.token;
      if (token) {
        setAccessToken(token);
        localStorage.setItem('token', token);
      }
      if (data.user) {
        localStorage.setItem('user', JSON.stringify(data.user));
      }

      login(token, data.user);
      navigate('/', { replace: true });
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Authentication failed. Please check your credentials.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 relative overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(37,99,235,0.18),transparent_55%)]" />

      <div className="relative sm:mx-auto sm:w-full sm:max-w-md text-center">
        <div className="inline-flex items-center justify-center gap-3 mb-4">
          <img src={atcLogo} alt="ATC Logo" className="h-10 w-auto object-contain brightness-200" />
        </div>
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/30 text-blue-300 text-xs font-semibold mb-3">
          <ShieldCheck className="w-3.5 h-3.5" />
          Restricted Admin Surface
        </div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
          ATC Admin Control Center
        </h1>
        <p className="mt-2 text-xs sm:text-sm text-slate-400">
          Authorized administrators only. Sessions expire after 30 minutes of inactivity.
        </p>
      </div>

      <div className="relative mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-slate-900/90 backdrop-blur-xl py-8 px-6 sm:px-8 shadow-2xl border border-slate-800 rounded-2xl">
          {error && (
            <div className="mb-5 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-medium flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label htmlFor="admin-email" className="block text-xs font-semibold text-slate-300 mb-1.5">
                Administrator Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="admin-email"
                  type="email"
                  required
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@atechconsult.com"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                />
              </div>
            </div>

            <div>
              <label htmlFor="admin-password" className="block text-xs font-semibold text-slate-300 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="admin-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-10 pr-11 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 p-1"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white font-semibold text-sm shadow-lg shadow-blue-600/20 transition-all flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Verifying credentials...
                </>
              ) : (
                <>
                  Sign in to Admin Console
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-slate-800 flex flex-col gap-2 text-center">
            <a
              href={getSupportPortalUrl()}
              className="text-xs text-emerald-400 hover:text-emerald-300 transition-colors"
            >
              Support staff? Go to Support Desk →
            </a>
            <a
              href={getCustomerPortalUrl()}
              className="text-xs text-slate-400 hover:text-blue-400 transition-colors"
            >
              Customer portal → atechconsult.com
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

function AdminGuard({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user, loading, logout } = useAuth();

  if (loading) return <AdminLoadingFallback />;
  if (!isAuthenticated || !user) return <Navigate to="/login" replace />;

  if (!isAdminUser(user)) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-400 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold text-white">Administrator Access Required</h2>
          <p className="text-sm text-slate-400">
            Your account ({user.email}) does not have full administrator permissions. Support staff should use the dedicated Support Desk.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            <button
              type="button"
              onClick={() => logout()}
              className="flex-1 py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold transition-colors"
            >
              Sign out
            </button>
            <a
              href={getSupportPortalUrl()}
              className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors text-center"
            >
              Support Desk
            </a>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

function AdminRoutes() {
  return (
    <>
      <AdminIdleMonitor />
      <Suspense fallback={<AdminLoadingFallback />}>
        <Routes>
          <Route path="/login" element={<AdminLogin />} />
          <Route path="/dashboard" element={<RedirectToCustomerPortal />} />
          <Route
            path="/"
            element={
              <AdminGuard>
                <AdminDashboard />
              </AdminGuard>
            }
          />
          <Route
            path="/admin"
            element={
              <AdminGuard>
                <AdminDashboard />
              </AdminGuard>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}

export default function AdminApp() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <AdminRoutes />
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
