import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './motion.css';
import { ChevronLeft, ChevronRight, LoaderCircle, X } from 'lucide-react';

// ==============================================================================
// Types
// ==============================================================================
export interface LovItem {
  id: string;
  label: string;
  desc?: string;
}

export interface BroadcastLovs {
  categories: LovItem[];
  priorities: LovItem[];
  senderMailboxes: LovItem[];
  audiences: LovItem[];
  repeatCadences: LovItem[];
  durationPresets: number[];
  retentionMonths: number;
}

export const DEFAULT_LOVS: BroadcastLovs = {
  categories: [
    { id: 'GENERAL', label: 'General Announcement' },
    { id: 'MAINTENANCE', label: 'Scheduled Maintenance' },
    { id: 'SECURITY', label: 'Security Advisory' },
    { id: 'BILLING_PROMO', label: 'Billing & Promotions' },
    { id: 'FEATURE_RELEASE', label: 'New Feature Release' },
    { id: 'REGIONAL_NOTICE', label: 'Regional / Local Notice' },
  ],
  priorities: [
    { id: 'normal', label: 'Normal' },
    { id: 'high', label: 'High priority' },
    { id: 'urgent', label: 'Critical / urgent' },
  ],
  senderMailboxes: [
    { id: 'alerts@atechconsult.com', label: 'ATC Alerts — alerts@atechconsult.com' },
    { id: 'billing@atechconsult.com', label: 'ATC Billing — billing@atechconsult.com' },
    { id: 'customer-support@atechconsult.com', label: 'ATC Support — customer-support@atechconsult.com' },
    { id: 'no-reply@atechconsult.com', label: 'ATC No-Reply — no-reply@atechconsult.com' },
  ],
  audiences: [
    { id: 'ALL_USERS', label: 'All users', desc: 'Every active portal account' },
    { id: 'ACTIVE_VPS_USERS', label: 'Active VPS owners', desc: 'Customers with a running VM' },
    { id: 'SERVICE_PROVIDERS', label: 'Service providers', desc: 'Resellers and B2B partners' },
    { id: 'UNPAID_INVOICES', label: 'Pending invoices', desc: 'Customers with unpaid invoices' },
  ],
  repeatCadences: [
    { id: 'ONCE', label: 'Send once' },
    { id: 'DAILY', label: 'Daily during the active period' },
    { id: 'EVERY_2_DAYS', label: 'Every 2 days during the active period' },
    { id: 'WEEKLY', label: 'Weekly during the active period' },
  ],
  durationPresets: [1, 3, 7, 14, 30],
  retentionMonths: 8,
};

export interface ThrottleSettings {
  perMinute: number;
  perHour: number;
  perDay: number;
  perDomainPerMinute: number;
  concurrency: number;
  jitterMs: number;
  maxAttempts: number;
  retryDelayMinutes: number;
  warmupEnabled: boolean;
  warmupStartDate: string | null;
  warmupStartVolume: number;
  warmupGrowthPct: number;
  autoPauseEnabled: boolean;
  autoPauseFailureRatePct: number;
  autoPauseWindow: number;
  blockCooldownMinutes: number;
  blacklistCheckEnabled: boolean;
  sendWindowEnabled: boolean;
  sendWindowStart: string;
  sendWindowEnd: string;
  sendWindowTimezone: string;
}

export interface EngineStatus {
  engine: { state: 'RUNNING' | 'PAUSED'; reason: string | null; pausedAt: string | null; pausedBy: string | null; cooldownUntil: string | null };
  settings: ThrottleSettings;
  usage: {
    lastMinute: number;
    lastHour: number;
    last24h: number;
    perMinute: number;
    perHour: number;
    dailyCap: number;
    warmupDay: number | null;
    warmupComplete: boolean;
  };
  queue: { pending: number; pendingPaused: number; sending: number; retrying: number };
  campaigns: { processing: number; paused: number; scheduled: number };
  suppressedCount: number;
  sendWindowOpen: boolean;
  logSpoolPending?: number;
  estimateForBacklog: { etaMinutes: number; finishesAt: string };
  recentFailureRate: number;
  lastTick: { at: string | null; sent: number; note: string | null };
  health: { checkedAt: string; failing: string[] } | null;
}

export interface EmailStats {
  sent24h: number;
  failed24h: number;
  sent7d: number;
  failed7d: number;
  bouncedTotal: number;
  totalRetained: number;
  hourly: { bucket: string; sent: number; failed: number }[];
}

export interface Campaign {
  id: string;
  jobId: string;
  title: string;
  message: string;
  category: string;
  priority: string;
  senderMailbox: string;
  targetMode: string;
  targetAudience: string;
  country: string | null;
  state: string | null;
  channels: { inApp: boolean; email: boolean };
  scheduleMode: string;
  scheduledAt: string | null;
  durationDays: number;
  repeatCadence: string;
  nextRunAt: string | null;
  expiresAt: string | null;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  bouncedCount: number;
  skippedCount: number;
  pendingCount: number;
  runCount: number;
  status: string;
  statusReason: string | null;
  createdBy: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  lastActivityAt: string | null;
  retainUntil: string | null;
}

export interface EmailLog {
  logId: string;
  campaignId: string | null;
  userId: number | null;
  recipientEmail: string;
  recipientName: string | null;
  country: string | null;
  state: string | null;
  subject: string;
  bodyText: string | null;
  targetMode: string | null;
  targetAudience: string | null;
  category: string;
  priority: string;
  senderMailbox: string;
  channel: string;
  status: string;
  messageId: string | null;
  errorMessage: string | null;
  smtpResponse: string | null;
  attempts: number | null;
  emailType: string | null;
  sentBy: string | null;
  sentAt: string;
  retainUntil: string;
}

// ==============================================================================
// Formatters
// ==============================================================================
const TZ = 'America/Chicago';

export function fmtDateTime(dt?: string | null, withSeconds = false) {
  if (!dt) return '—';
  const d = new Date(dt);
  if (isNaN(d.getTime())) return String(dt);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
    hour12: true,
  }).format(d);
}

export function fmtDate(dt?: string | null) {
  if (!dt) return '—';
  const d = new Date(dt);
  if (isNaN(d.getTime())) return String(dt);
  return new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' }).format(d);
}

export function fmtRelative(dt?: string | null) {
  if (!dt) return '—';
  const d = new Date(dt).getTime();
  if (isNaN(d)) return '—';
  const diff = Date.now() - d;
  const abs = Math.abs(diff);
  const future = diff < 0;
  const m = Math.round(abs / 60000);
  let s: string;
  if (m < 1) s = 'just now';
  else if (m < 60) s = `${m} min`;
  else if (m < 1440) s = `${Math.round(m / 60)} h`;
  else s = `${Math.round(m / 1440)} d`;
  if (s === 'just now') return s;
  return future ? `in ${s}` : `${s} ago`;
}

export function fmtDuration(mins: number) {
  if (!Number.isFinite(mins) || mins <= 0) return 'now';
  if (mins < 60) return `${Math.max(1, Math.round(mins))} min`;
  if (mins < 1440) {
    const h = Math.floor(mins / 60);
    const m = Math.round(mins % 60);
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  const d = Math.floor(mins / 1440);
  const h = Math.round((mins % 1440) / 60);
  return h ? `${d} d ${h} h` : `${d} d`;
}

export const nf = (n: number | null | undefined) => new Intl.NumberFormat('en-US').format(Number(n || 0));

export function audienceLabel(targetMode?: string | null, targetAudience?: string | null) {
  const mode = String(targetMode || '').toUpperCase();
  const aud = String(targetAudience || '').toUpperCase();
  if (mode === 'SPECIFIC_USERS' || aud === 'SPECIFIC_USERS') return 'Selected users';
  if (aud === 'ACTIVE_VPS_USERS' || aud === 'VPS_OWNERS') return 'Active VPS owners';
  if (aud === 'SERVICE_PROVIDERS') return 'Service providers';
  if (aud === 'UNPAID_INVOICES' || aud === 'UNPAID') return 'Pending invoices';
  if (aud === 'TRANSACTIONAL' || mode === 'TRANSACTIONAL') return 'Automated (system)';
  return 'All users';
}

export function emailTypeLabel(t?: string | null, category?: string | null) {
  const map: Record<string, string> = {
    BROADCAST: 'Broadcast',
    BROADCAST_TEST: 'Test email',
    ACCOUNT_VERIFICATION: 'Account verification',
    PASSWORD_RESET: 'Password reset',
    OTP_CODE: 'One-time code',
    SECURITY_ALERT: 'Security alert',
    VM_PROVISIONED: 'VM provisioned',
    BILLING: 'Billing',
    SUPPORT: 'Support',
    SERVICE_LIFECYCLE: 'Service lifecycle',
    TEAM_INVITE: 'Team invite',
    SYSTEM_ALERT: 'System alert',
    ACCOUNT: 'Account',
  };
  if (t && map[t]) return map[t];
  if (category === 'TRANSACTIONAL') return 'Automated';
  if (category === 'TEST') return 'Test email';
  return 'Broadcast';
}

export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob(['﻿' + content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ==============================================================================
// Hooks
// ==============================================================================
export function useDebounced<T>(value: T, delay = 350): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return v;
}

// ==============================================================================
// UI primitives (one consistent size scale: h-9 controls, text-sm body, text-xs meta)
// ==============================================================================
export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export const inputCls =
  'w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-base sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 bc-color disabled:opacity-60';

export const selectCls = cx(inputCls, 'pr-8 cursor-pointer');

export function Card({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div className={cx('relative bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl', className)}>
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  subtitle,
  icon,
  actions,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-100 dark:border-slate-800">
      <div className="flex items-center gap-3 min-w-0">
        {icon && (
          <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            {icon}
          </div>
        )}
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">{title}</h3>
          {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
    </div>
  );
}

type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
const btnVariants: Record<BtnVariant, string> = {
  primary: 'bg-blue-600 hover:bg-blue-700 text-white border border-blue-600 shadow-sm',
  secondary:
    'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700',
  ghost: 'bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 border border-transparent',
  danger: 'bg-white dark:bg-slate-900 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900',
  success: 'bg-emerald-600 hover:bg-emerald-700 text-white border border-emerald-600 shadow-sm',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  loading,
  icon,
  className,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant;
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
  icon?: React.ReactNode;
}) {
  const sizes = { sm: 'h-8 px-3 text-xs gap-1.5', md: 'h-9 px-3.5 text-sm gap-2', lg: 'h-11 px-5 text-sm gap-2' };
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || loading}
      className={cx(
        'inline-flex items-center justify-center rounded-lg font-semibold whitespace-nowrap bc-press pointer-coarse:min-h-11 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
        sizes[size],
        btnVariants[variant],
        className
      )}
    >
      {loading ? <LoaderCircle className="w-4 h-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function Field({
  label,
  hint,
  children,
  className,
  htmlFor,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  htmlFor?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
        {label}
      </label>
      {children}
      {hint && <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">{hint}</p>}
    </div>
  );
}

export function Select({
  value,
  onChange,
  options,
  className,
  id,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
  id?: string;
  ariaLabel?: string;
}) {
  return (
    <div className={cx('relative', className)}>
      <select id={id} aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} className={cx(selectCls, 'appearance-none')}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <svg className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.17l3.71-3.94a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
      </svg>
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: React.ReactNode }[];
  className?: string;
}) {
  // Sliding "thumb" behind the active option (moves on screen -> ease-in-out)
  const wrapRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  const [ready, setReady] = useState(false);

  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    const el = wrap?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (!wrap || !el) return;
    setThumb({ x: el.offsetLeft, w: el.offsetWidth });
  }, []);

  useLayoutEffect(() => {
    measure();
  }, [value, options.length, measure]);

  useEffect(() => {
    // enable the transition only after the first paint so it never slides in from 0
    const id = requestAnimationFrame(() => setReady(true));
    // Re-measure when any tab changes size (web font swap, badge counts, viewport)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && wrapRef.current) {
      ro.observe(wrapRef.current);
      wrapRef.current.querySelectorAll('[role="tab"]').forEach((el) => ro.observe(el));
    }
    let alive = true;
    document.fonts?.ready.then(() => alive && measure());
    return () => {
      alive = false;
      cancelAnimationFrame(id);
      ro?.disconnect();
    };
  }, [measure]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const next = options[(i + (e.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length];
    onChange(next.value);
    requestAnimationFrame(() => wrapRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
  };

  return (
    <div
      ref={wrapRef}
      onKeyDown={onKeyDown}
      className={cx('relative isolate inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800 gap-1', className)}
      role="tablist"
    >
      {thumb && (
        <span
          aria-hidden="true"
          data-ready={ready}
          className="bc-indicator -z-10 top-1 bottom-1 left-0 rounded-md bg-white dark:bg-slate-900 shadow-sm"
          style={{ width: thumb.w, transform: `translateX(${thumb.x}px)` }}
        />
      )}
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={cx(
              'flex-1 h-8 px-3 rounded-md text-sm font-medium bc-color cursor-pointer whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
              active ? 'text-slate-900 dark:text-white' : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200',
              !thumb && active && 'bg-white dark:bg-slate-900 shadow-sm'
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: React.ReactNode; description?: React.ReactNode }) {
  return (
    <label className="flex items-start justify-between gap-4 cursor-pointer">
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-800 dark:text-slate-200">{label}</span>
        {description && <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx(
          'bc-toggle-track bc-press relative inline-flex h-5 w-9 shrink-0 rounded-full mt-0.5 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 focus-visible:ring-offset-2',
          checked ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-600'
        )}
      >
        <span className={cx('bc-toggle-thumb absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow', checked && 'translate-x-4')} />
      </button>
    </label>
  );
}

const STATUS_STYLES: Record<string, string> = {
  SENT: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-950/50 dark:text-emerald-300',
  COMPLETED: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-950/50 dark:text-emerald-300',
  RUNNING: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-950/50 dark:text-emerald-300',
  PROCESSING: 'bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-950/50 dark:text-blue-300',
  QUEUED: 'bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-950/50 dark:text-blue-300',
  PENDING: 'bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-300',
  SENDING: 'bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-950/50 dark:text-blue-300',
  SCHEDULED: 'bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-950/50 dark:text-violet-300',
  ACTIVE_RECURRING: 'bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-950/50 dark:text-violet-300',
  PAUSED: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-950/50 dark:text-amber-300',
  FAILED: 'bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950/50 dark:text-red-300',
  BOUNCED: 'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-950/50 dark:text-rose-300',
  CANCELLED: 'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-400',
  SKIPPED: 'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-400',
};

const STATUS_LABELS: Record<string, string> = {
  SENT: 'Accepted',
  ACTIVE_RECURRING: 'Recurring',
  PROCESSING: 'Sending',
};

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const s = String(status || '').toUpperCase();
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium ring-1 ring-inset whitespace-nowrap',
        STATUS_STYLES[s] || STATUS_STYLES.PENDING
      )}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70" />
      {label || STATUS_LABELS[s] || s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ')}
    </span>
  );
}

export function Pill({ children, tone = 'slate' }: { children: React.ReactNode; tone?: 'slate' | 'blue' | 'amber' | 'red' | 'violet' }) {
  const tones = {
    slate: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
    blue: 'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300',
    amber: 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
    red: 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300',
    violet: 'bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300',
  };
  return <span className={cx('inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium whitespace-nowrap', tones[tone])}>{children}</span>;
}

export function ProgressBar({ segments, className }: { segments: { value: number; className: string }[]; className?: string }) {
  // Segments are stacked layers scaled from the left (transform only, no width/layout animation)
  const total = segments.reduce((a, s) => a + Math.max(0, s.value), 0);
  let cumulative = 0;
  const layers = segments.map((s) => {
    cumulative += Math.max(0, s.value);
    return { className: s.className, end: total > 0 ? cumulative / total : 0 };
  });
  return (
    <div className={cx('relative h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden isolate', className)}>
      {layers
        .map((l, i) => (
          <div key={i} className={cx('bc-meter-fill absolute inset-0', l.className)} style={{ transform: `scaleX(${l.end})`, zIndex: layers.length - i }} />
        ))
        .reverse()}
    </div>
  );
}

export function UsageMeter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
  const color = ratio >= 0.95 ? 'bg-red-500' : ratio >= 0.75 ? 'bg-amber-500' : 'bg-blue-600';
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs mb-1">
        <span className="text-slate-500 dark:text-slate-400">{label}</span>
        <span className="font-medium text-slate-700 dark:text-slate-200 tabular-nums">
          {nf(used)} <span className="text-slate-400">/ {nf(limit)}</span>
        </span>
      </div>
      <div
        className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
      >
        <div className={cx('bc-meter-fill h-full w-full rounded-full', color)} style={{ transform: `scaleX(${ratio})` }} />
      </div>
    </div>
  );
}

export function Pager({
  total,
  limit,
  offset,
  onChange,
}: {
  total: number;
  limit: number;
  offset: number;
  onChange: (offset: number) => void;
}) {
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(total, offset + limit);
  return (
    <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
      <span className="tabular-nums">
        {nf(from)}–{nf(to)} of {nf(total)}
      </span>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))} icon={<ChevronLeft className="w-4 h-4" />} aria-label="Previous page">
          Prev
        </Button>
        <Button size="sm" variant="ghost" disabled={to >= total} onClick={() => onChange(offset + limit)} aria-label="Next page">
          Next <ChevronRight className="w-4 h-4" />
        </Button>
      </div>
    </div>
  );
}

export function EmptyState({ icon, title, description, action }: { icon: React.ReactNode; title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-14 px-6">
      <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mb-3">{icon}</div>
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">{title}</p>
      {description && <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function LoadingRows({ rows = 6 }: { rows?: number }) {
  return <TableSkeleton rows={rows} />;
}

/** A shimmering placeholder block. Size it with Tailwind classes (h-*, w-*). */
export function Skeleton({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <span aria-hidden="true" className={cx('bc-skeleton', className)} style={style} />;
}

/**
 * Table-shaped skeleton: column widths vary per row so it reads like real data.
 * `cols` describes each column: a width class plus an optional second line.
 */
export function TableSkeleton({
  rows = 6,
  cols = [
    { w: 'w-28' },
    { w: 'w-40', sub: 'w-28' },
    { w: 'w-64', sub: 'w-40' },
    { w: 'w-20' },
  ],
}: {
  rows?: number;
  cols?: { w: string; sub?: string; grow?: boolean }[];
}) {
  const jitter = ['', 'opacity-90', 'opacity-80'];
  return (
    <div role="status" aria-live="polite" aria-label="Loading" className="divide-y divide-slate-100 dark:divide-slate-800">
      <div className="flex items-center gap-6 px-5 h-9 bg-slate-50/70 dark:bg-slate-800/40">
        {cols.map((c, i) => (
          <Skeleton key={i} className={cx('h-2.5 w-14', i === cols.length - 1 && 'ml-auto')} />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className={cx('flex items-center gap-6 px-5 py-3.5', jitter[r % 3])}>
          {cols.map((c, i) => (
            <div key={i} className={cx('min-w-0 space-y-1.5', i === cols.length - 1 && 'ml-auto', c.grow && 'flex-1')}>
              <Skeleton className={cx('h-3', r % 2 && c.sub ? c.sub : c.w)} />
              {c.sub && <Skeleton className={cx('h-2.5', r % 3 === 1 ? 'w-20' : c.sub)} />}
            </div>
          ))}
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/** Indeterminate progress line pinned to the top of a (relative) card. */
export function LoadingBar({ active }: { active: boolean }) {
  if (!active) return null;
  return <div className="bc-loading-bar" role="progressbar" aria-label="Refreshing" />;
}

/**
 * Keeps `active` true for at least `minMs` once it turns on, so skeletons never
 * flash for a few milliseconds on a fast network and then snap to content.
 */
export function useMinDuration(active: boolean, minMs = 350) {
  const [shown, setShown] = useState(active);
  const startRef = useRef(active ? Date.now() : 0);
  useEffect(() => {
    if (active) {
      startRef.current = Date.now();
      setShown(true);
      return;
    }
    const remaining = minMs - (Date.now() - startRef.current);
    if (remaining <= 0) {
      setShown(false);
      return;
    }
    const t = setTimeout(() => setShown(false), remaining);
    return () => clearTimeout(t);
  }, [active, minMs]);
  return shown;
}

/** Staggered entrance for list rows: capped so long lists don't drag. */
export function rowIn(index: number): { className: string; style: React.CSSProperties } {
  return { className: 'bc-row-in', style: { animationDelay: `${Math.min(index, 12) * 28}ms` } };
}

export function usePresence(open: boolean, exitMs = 180) {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) return;
    setClosing(true);
    const t = setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, exitMs);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return { mounted, closing };
}

/** Moves focus into an opened dialog and restores it to the trigger when it closes. Traps Tab inside. */
function useDialogFocus(open: boolean, ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const focusables = () =>
      Array.from(node?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])') || []);
    requestAnimationFrame(() => (focusables()[0] || node)?.focus({ preventScroll: true }));
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const els = focusables();
      if (!els.length) return;
      const first = els[0];
      const last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    node?.addEventListener('keydown', onKey);
    return () => {
      node?.removeEventListener('keydown', onKey);
      previous?.focus?.({ preventScroll: true });
    };
  }, [open, ref]);
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = 'max-w-xl',
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: string;
}) {
  const { mounted, closing } = usePresence(open, 180);
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(open && mounted, panelRef);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!mounted) return null;
  return createPortal(
    <div className="bc-root fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
      <div className={cx('absolute inset-0 bg-slate-900/40', closing ? 'bc-overlay-out' : 'bc-overlay-in')} onClick={onClose} />
      <div
        ref={panelRef}
        tabIndex={-1}
        className={cx('relative h-full w-full bg-white dark:bg-slate-900 shadow-2xl flex flex-col focus:outline-none', width, closing ? 'bc-drawer-out' : 'bc-drawer-in')}
      >
        <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-slate-100 dark:border-slate-800">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white break-words">{title}</h3>
            {subtitle && <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="bc-press p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-6 py-5">{children}</div>
        {footer && <div className="px-6 py-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  tone = 'primary',
  loading,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  tone?: 'primary' | 'danger';
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { mounted, closing } = usePresence(open, 140);
  const boxRef = useRef<HTMLDivElement>(null);
  useDialogFocus(open && mounted, boxRef);

  // Keep the last content during the exit animation so text doesn't vanish mid-fade
  const last = useRef({ title, message, confirmLabel, tone });
  if (open) last.current = { title, message, confirmLabel, tone };
  const c = last.current;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, loading, onCancel]);

  if (!mounted) return null;
  return createPortal(
    <div className="bc-root fixed inset-0 z-[60] flex items-center justify-center p-4" role="alertdialog" aria-modal="true" aria-labelledby="bc-confirm-title">
      <div className={cx('absolute inset-0 bg-slate-900/40', closing ? 'bc-overlay-out' : 'bc-overlay-in')} onClick={() => !loading && onCancel()} />
      <div
        ref={boxRef}
        tabIndex={-1}
        className={cx(
          'relative w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 focus:outline-none',
          closing ? 'bc-dialog-out' : 'bc-dialog-in'
        )}
      >
        <h3 id="bc-confirm-title" className="text-base font-semibold text-slate-900 dark:text-white">
          {c.title}
        </h3>
        <div className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">{c.message}</div>
        <div className="flex justify-end gap-2 mt-6">
          <Button onClick={onCancel} disabled={loading}>
            Cancel
          </Button>
          <Button variant={c.tone === 'danger' ? 'danger' : 'primary'} onClick={onConfirm} loading={loading}>
            {c.confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export function KeyValue({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className={cx('text-sm text-slate-900 dark:text-slate-100 mt-0.5 break-words', mono && 'font-mono text-xs')}>{children}</dd>
    </div>
  );
}
