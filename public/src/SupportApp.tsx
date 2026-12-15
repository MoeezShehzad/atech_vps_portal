import React, { useState, useEffect, Suspense, lazy } from 'react';
import { Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { LifeBuoy, Mail, Lock, Eye, EyeOff, AlertCircle, ArrowRight, Loader2 } from 'lucide-react';
import atcLogo from './assets/ATC_Logo.png';
import { AuthProvider, useAuth, type User } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider, useToast } from './components/Toast';
import { apiCall, setAccessToken } from './services/api';

const SupportDesk = lazy(() => import('./pages/SupportDesk'));

const SUPPORT_IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes strict staff idle timeout

function isStaffUser(user: User | null | undefined): boolean {
  if (!user) return false;
  const staffRoles = ['admin', 'superuser', 'support_staff', 'support_agent', 'support'];
  const role = (user.role || '').toLowerCase();
  return staffRoles.includes(role) || Boolean(user.roles?.some((r) => staffRoles.includes(r.toLowerCase())));
}

function getCustomerPortalUrl(): string {
  const configured = import.meta.env.VITE_CUSTOMER_URL as string | undefined;
  if (configured) return configured.replace(/\/$/, '');

  const { protocol, hostname, port } = window.location;
  if (hostname.startsWith('support.')) {
    return `${protocol}//${hostname.slice('support.'.length)}${port ? `:${port}` : ''}`;
  }
  if (port === '5176') {
    return `${protocol}//${hostname}:5174`;
  }
  return `${protocol}//${hostname}${port ? `:${port}` : ''}`;
}

function SupportLoadingFallback() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 dark:bg-[#0b0f19] gap-3">
      <div className="w-8 h-8 border-3 border-emerald-600/20 border-t-emerald-600 rounded-full animate-spin" />
      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Loading Support Desk...</p>
    </div>
  );
}

function SupportIdleMonitor() {
  const { isAuthenticated, logout } = useAuth();
  const { toast } = useToast();

  useEffect(() => {
    if (!isAuthenticated) return;

    let timer: number | undefined;
    const resetTimer = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        toast.warning('Support session expired after 30 minutes of inactivity.');
        logout();
      }, SUPPORT_IDLE_TIMEOUT_MS);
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

function SupportLogin() {
  const { isAuthenticated, user, login } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isAuthenticated && isStaffUser(user)) {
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

      if (!isStaffUser(data?.user)) {
        try {
          await apiCall('/auth/logout', { method: 'POST' });
        } catch {
          // ignore cleanup
        }
        setAccessToken(null);
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        setError('Access denied. Support Staff or Administrator privileges are required.');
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
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(16,185,129,0.16),transparent_55%)]" />

      <div className="relative sm:mx-auto sm:w-full sm:max-w-md text-center">
        <div className="inline-flex items-center justify-center gap-3 mb-4">
          <img src={atcLogo} alt="ATC Logo" className="h-10 w-auto object-contain brightness-200" />
        </div>
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-semibold mb-3">
          <LifeBuoy className="w-3.5 h-3.5" />
          Restricted Support Helpdesk
        </div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
          ATC Support Desk
        </h1>
        <p className="mt-2 text-xs sm:text-sm text-slate-400">
          Support staff &amp; engineers only. Sessions expire after 30 minutes of inactivity.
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
              <label htmlFor="support-email" className="block text-xs font-semibold text-slate-300 mb-1.5">
                Support Staff Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="support-email"
                  type="email"
                  required
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="support@atechconsult.com"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all"
                />
              </div>
            </div>

            <div>
              <label htmlFor="support-password" className="block text-xs font-semibold text-slate-300 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="support-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-10 pr-11 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all"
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
              className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-semibold text-sm shadow-lg shadow-emerald-600/20 transition-all flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Signing in...
                </>
              ) : (
                <>
                  Sign in to Support Desk
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-slate-800 text-center">
            <a
              href={`${getCustomerPortalUrl()}/support`}
              className="text-xs text-slate-400 hover:text-emerald-400 transition-colors"
            >
              Are you a customer needing help? Open a ticket on atechconsult.com →
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

function SupportGuard({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user, loading, logout } = useAuth();

  if (loading) return <SupportLoadingFallback />;
  if (!isAuthenticated || !user) return <Navigate to="/login" replace />;

  if (!isStaffUser(user)) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-400 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold text-white">Support Staff Access Required</h2>
          <p className="text-sm text-slate-400">
            Your account ({user.email}) is a customer account. Please submit and view your tickets on atechconsult.com.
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
              href={`${getCustomerPortalUrl()}/support`}
              className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors text-center"
            >
              Customer Support
            </a>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

function SupportRoutes() {
  return (
    <>
      <SupportIdleMonitor />
      <Suspense fallback={<SupportLoadingFallback />}>
        <Routes>
          <Route path="/login" element={<SupportLogin />} />
          <Route
            path="/"
            element={
              <SupportGuard>
                <SupportDesk />
              </SupportGuard>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}

export default function SupportApp() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <SupportRoutes />
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
