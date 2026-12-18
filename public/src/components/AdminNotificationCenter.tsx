// ==============================================================================
// Safe Broadcast Center (Admin)
//   Compose      targeted announcements (segment / region / hand-picked users)
//   Campaigns    live progress, pause / resume / cancel / retry, per-recipient view
//   Email logs   every customer email (broadcast + automated) for 8 months, CSV export
//   Suppression  unsubscribes, hard bounces, manual blocks
//   Limits       throttle, warm-up, auto-pause, sending hours, DNS / blocklist health
// ==============================================================================
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Gauge, ListChecks, MailSearch, PenSquare, Pause, Play, ShieldCheck, TriangleAlert, UserX } from 'lucide-react';
import { apiCall } from '../services/api';
import { useToast } from './Toast';
import {
  type BroadcastLovs,
  type EmailStats,
  type EngineStatus,
  Button,
  Card,
  ConfirmDialog,
  Skeleton,
  useMinDuration,
  DEFAULT_LOVS,
  UsageMeter,
  cx,
  fmtDateTime,
  fmtDuration,
  fmtRelative,
  nf,
} from './broadcast/shared';
import { ComposeTab } from './broadcast/ComposeTab';
import { CampaignsTab } from './broadcast/CampaignsTab';
import { LogsTab } from './broadcast/LogsTab';
import { SuppressionTab } from './broadcast/SuppressionTab';
import { LimitsTab } from './broadcast/LimitsTab';

type TabKey = 'compose' | 'campaigns' | 'logs' | 'suppression' | 'limits';

function HourlyBars({ data }: { data: EmailStats['hourly'] }) {
  // Build a fixed 24-slot series ending at the current hour
  // SQL buckets are UTC hour starts, so align on UTC hours
  const now = new Date();
  now.setUTCMinutes(0, 0, 0);
  const map = new Map(data.map((d) => [Math.round(new Date(d.bucket).getTime() / 3600000), d]));
  const slots = Array.from({ length: 24 }, (_, i) => {
    const t = now.getTime() - (23 - i) * 3600000;
    const d = map.get(Math.round(t / 3600000));
    return { t, sent: d?.sent || 0, failed: d?.failed || 0 };
  });
  const max = Math.max(1, ...slots.map((s) => s.sent + s.failed));
  return (
    <div className="flex items-end gap-[3px] h-10" aria-label="Emails per hour, last 24 hours">
      {slots.map((s) => {
        const h = ((s.sent + s.failed) / max) * 100;
        const fh = s.sent + s.failed ? (s.failed / (s.sent + s.failed)) * 100 : 0;
        return (
          <div
            key={s.t}
            className="flex-1 min-w-[3px] rounded-sm bg-slate-100 dark:bg-slate-800 relative overflow-hidden"
            style={{ height: '100%' }}
            title={`${fmtDateTime(new Date(s.t).toISOString())} CT — ${s.sent} accepted, ${s.failed} failed`}
          >
            <div className="absolute bottom-0 left-0 right-0 bg-blue-500/80 flex flex-col justify-start" style={{ height: `${Math.max(h, s.sent + s.failed ? 6 : 0)}%` }}>
              {fh > 0 && <div className="bg-red-500 w-full" style={{ height: `${fh}%` }} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone = 'default',
  onClick,
  loading,
}: {
  loading?: boolean;
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: 'default' | 'good' | 'bad' | 'warn';
  onClick?: () => void;
}) {
  const toneCls = { default: 'text-slate-900 dark:text-white', good: 'text-emerald-600', bad: 'text-red-600', warn: 'text-amber-600' }[tone];
  const Comp: any = onClick ? 'button' : 'div';
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cx(
        'text-left p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800',
        onClick && 'bc-press hover:border-slate-300 dark:hover:border-slate-700 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40'
      )}
    >
      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
      {loading ? (
        <>
          <Skeleton className="h-7 w-20 mt-1.5" />
          <Skeleton className="h-2.5 w-28 mt-2.5" />
        </>
      ) : (
        <div className="bc-content-in">
          <p className={cx('text-2xl font-semibold tabular-nums mt-1', toneCls)}>{value}</p>
          {sub && <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">{sub}</p>}
        </div>
      )}
    </Comp>
  );
}

function TabBar({
  tabs,
  active,
  onSelect,
}: {
  tabs: { key: TabKey; label: string; icon: React.ReactNode; badge?: number }[];
  active: TabKey;
  onSelect: (k: TabKey) => void;
}) {
  // One underline that slides between tabs (translate + scale, no layout animation)
  const navRef = useRef<HTMLElement>(null);
  const [line, setLine] = useState<{ x: number; w: number } | null>(null);
  const [ready, setReady] = useState(false);
  const badgeKey = tabs.map((t) => t.badge || 0).join(',');

  const measure = useCallback(() => {
    const el = navRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (el) setLine({ x: el.offsetLeft, w: el.offsetWidth });
  }, []);
  useLayoutEffect(() => {
    measure();
  }, [active, badgeKey, measure]);
  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    // Re-measure when any tab changes size (web font swap, badge counts, viewport)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && navRef.current) {
      ro.observe(navRef.current);
      navRef.current.querySelectorAll('[role="tab"]').forEach((el) => ro.observe(el));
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
    const i = tabs.findIndex((t) => t.key === active);
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    onSelect(next.key);
    requestAnimationFrame(() => {
      const el = navRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
      el?.focus();
      el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  };

  return (
    <div className="border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
      <nav ref={navRef} onKeyDown={onKeyDown} className="relative flex gap-1 min-w-max" role="tablist" aria-label="Broadcast sections">
        {tabs.map((t) => {
          const selected = active === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(t.key)}
              className={cx(
                'inline-flex items-center gap-2 px-3.5 h-10 text-sm font-medium bc-color cursor-pointer whitespace-nowrap rounded-t-md focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500/40',
                selected ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              )}
            >
              {t.icon}
              {t.label}
              {t.badge ? (
                <span
                  className={cx(
                    'px-1.5 min-w-5 h-5 inline-flex items-center justify-center rounded-full text-xs tabular-nums bc-color',
                    selected ? 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  )}
                >
                  {nf(t.badge)}
                </span>
              ) : null}
            </button>
          );
        })}
        {line && (
          <span
            aria-hidden="true"
            data-ready={ready}
            className="bc-underline bg-blue-600 dark:bg-blue-400"
            style={{ transform: `translateX(${line.x}px) scaleX(${line.w})` }}
          />
        )}
      </nav>
    </div>
  );
}

export const AdminNotificationCenter: React.FC = () => {
  const { toast } = useToast();
  const [tab, setTab] = useState<TabKey>('compose');
  const [lovs, setLovs] = useState<BroadcastLovs>(DEFAULT_LOVS);
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [stats, setStats] = useState<EmailStats | null>(null);
  const [logCampaign, setLogCampaign] = useState<string | null>(null);
  const [logStatus, setLogStatus] = useState<string | undefined>(undefined);
  const [focusCampaign, setFocusCampaign] = useState<string | null>(null);
  const [engineConfirm, setEngineConfirm] = useState<'pause' | 'resume' | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);

  const loadEngine = useCallback(async () => {
    try {
      const res = await apiCall('/admin/broadcasts/engine');
      if (res?.success) setEngine(res);
    } catch {
      /* keep last */
    }
  }, []);

  const loadStats = useCallback(async () => {
    try {
      const res = await apiCall('/admin/broadcasts/stats');
      if (res?.success) setStats(res.stats);
    } catch {
      /* keep last */
    }
  }, []);

  useEffect(() => {
    apiCall('/admin/broadcasts/lovs')
      .then((res) => res?.lovs && setLovs(res.lovs))
      .catch(() => {});
    loadEngine();
    loadStats();
  }, [loadEngine, loadStats]);

  // Faster polling while emails are moving
  const busy = Boolean(engine && (engine.queue.pending > 0 || engine.queue.sending > 0));
  useEffect(() => {
    const t = setInterval(loadEngine, busy ? 4000 : 15000);
    return () => clearInterval(t);
  }, [busy, loadEngine]);
  useEffect(() => {
    const t = setInterval(loadStats, busy ? 15000 : 60000);
    return () => clearInterval(t);
  }, [busy, loadStats]);

  const refreshAll = () => {
    loadEngine();
    loadStats();
  };

  const toggleEngine = async () => {
    if (!engineConfirm) return;
    setEngineBusy(true);
    try {
      const res = await apiCall(`/admin/broadcasts/engine/${engineConfirm}`, { method: 'POST', body: JSON.stringify({}) });
      if (res?.success) setEngine(res);
      toast.success(engineConfirm === 'pause' ? 'All broadcast sending paused.' : 'Broadcast sending resumed.');
      setEngineConfirm(null);
    } catch (err: any) {
      toast.error(err?.message || 'Action failed');
    } finally {
      setEngineBusy(false);
    }
  };

  // Skeletons until the first data arrives (held >= 350ms so they never flash)
  const engineSkeleton = useMinDuration(!engine);
  const statsSkeleton = useMinDuration(!stats);

  const paused = engine?.engine.state === 'PAUSED';
  const failRate24 = stats && stats.sent24h + stats.failed24h > 0 ? (stats.failed24h / (stats.sent24h + stats.failed24h)) * 100 : 0;
  const activeCampaigns = engine ? engine.campaigns.processing + engine.campaigns.paused + engine.campaigns.scheduled : 0;
  const healthFailing = engine?.health?.failing || [];

  const tabs: { key: TabKey; label: string; icon: React.ReactNode; badge?: number }[] = [
    { key: 'compose', label: 'Compose', icon: <PenSquare className="w-4 h-4" /> },
    { key: 'campaigns', label: 'Campaigns', icon: <ListChecks className="w-4 h-4" />, badge: activeCampaigns || undefined },
    { key: 'logs', label: 'Email logs', icon: <MailSearch className="w-4 h-4" /> },
    { key: 'suppression', label: 'Suppression list', icon: <UserX className="w-4 h-4" />, badge: engine?.suppressedCount || undefined },
    { key: 'limits', label: 'Sending limits', icon: <Gauge className="w-4 h-4" /> },
  ];

  return (
    <div className="bc-root space-y-5">
      {/* ---------------- Engine status ---------------- */}
      <Card className={cx(paused && 'border-amber-300 dark:border-amber-800')}>
        <div className="p-5 grid grid-cols-1 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] gap-5 lg:gap-8">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className={cx('relative flex h-2.5 w-2.5')}>
                {!paused && busy && <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 motion-safe:animate-ping" />}
                <span className={cx('relative inline-flex rounded-full h-2.5 w-2.5 bc-color', engineSkeleton ? 'bg-slate-200 dark:bg-slate-700' : paused ? 'bg-amber-500' : 'bg-emerald-500')} />
              </span>
              {engineSkeleton ? (
                <Skeleton className="h-3.5 w-36" />
              ) : (
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white bc-content-in">
                  {paused ? 'Email sending is paused' : busy ? 'Sending safely' : 'Sending engine ready'}
                </h3>
              )}
            </div>
            {engineSkeleton && (
              <div className="mt-2.5 space-y-1.5" aria-hidden="true">
                <Skeleton className="h-2.5 w-full max-w-sm" />
                <Skeleton className="h-2.5 w-2/3 max-w-xs" />
                <div className="flex gap-2 pt-2">
                  <Skeleton className="h-8 w-32 rounded-lg" />
                  <Skeleton className="h-8 w-28 rounded-lg" />
                </div>
              </div>
            )}
            <p className={cx('text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed', engineSkeleton && 'hidden')}>
              {!engine
                ? ''
                : paused
                ? engine.engine.reason || 'Paused by an administrator.'
                : busy
                ? `${nf(engine.queue.pending)} email(s) queued — about ${fmtDuration(engine.estimateForBacklog.etaMinutes)} to finish at current limits.${engine.queue.retrying ? ` ${nf(engine.queue.retrying)} waiting to retry.` : ''}`
                : `Emails are throttled to ${nf(Math.min(engine.usage.perHour, engine.usage.perMinute * 60))}/hour with per-provider limits, auto-pause and one-click unsubscribe.`}
            </p>
            {engine && paused && engine.engine.cooldownUntil && new Date(engine.engine.cooldownUntil).getTime() > Date.now() && (
              <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">Resumes automatically {fmtRelative(engine.engine.cooldownUntil)}.</p>
            )}
            {engine && !engine.sendWindowOpen && !paused && (
              <p className="text-xs text-amber-700 dark:text-amber-400 mt-1">
                Outside sending hours ({engine.settings.sendWindowStart}–{engine.settings.sendWindowEnd} {engine.settings.sendWindowTimezone}) — queued emails wait.
              </p>
            )}
            {engine && (engine.logSpoolPending || 0) > 0 && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                {nf(engine.logSpoolPending)} email log(s) are waiting to be written to the database (it was unavailable). They are saved on disk and will be stored automatically.
              </p>
            )}
            {healthFailing.length > 0 && (
              <button type="button" onClick={() => setTab('limits')} className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:underline cursor-pointer">
                <TriangleAlert className="w-3.5 h-3.5" /> Deliverability issue: {healthFailing.join(', ')}
              </button>
            )}
            <div className={cx('mt-3 flex gap-2', engineSkeleton && 'hidden')}>
              {engine &&
                (paused ? (
                  <Button size="sm" variant="success" icon={<Play className="w-3.5 h-3.5" />} onClick={() => setEngineConfirm('resume')}>
                    Resume sending
                  </Button>
                ) : (
                  <Button size="sm" icon={<Pause className="w-3.5 h-3.5" />} onClick={() => setEngineConfirm('pause')}>
                    Pause all sending
                  </Button>
                ))}
              <Button size="sm" variant="ghost" icon={<ShieldCheck className="w-3.5 h-3.5" />} onClick={() => setTab('limits')}>
                Limits & health
              </Button>
            </div>
          </div>

          <div className="space-y-2.5">
            {engine && !engineSkeleton ? (
              <div className="bc-content-in space-y-2.5">
                <UsageMeter label="This minute" used={engine.usage.lastMinute} limit={engine.usage.perMinute} />
                <UsageMeter label="This hour" used={engine.usage.lastHour} limit={engine.usage.perHour} />
                <UsageMeter
                  label={engine.usage.warmupDay ? `Last 24 h · warm-up day ${engine.usage.warmupDay}` : 'Last 24 h'}
                  used={engine.usage.last24h}
                  limit={engine.usage.dailyCap}
                />
              </div>
            ) : (
              <div className="space-y-3.5" aria-hidden="true">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="space-y-1.5">
                    <div className="flex justify-between">
                      <Skeleton className="h-2.5 w-20" />
                      <Skeleton className="h-2.5 w-14" />
                    </div>
                    <Skeleton className="h-1.5 w-full rounded-full" />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="flex items-baseline justify-between text-xs mb-2">
              <span className="text-slate-500 dark:text-slate-400">Emails per hour · last 24 h</span>
              <span className="flex items-center gap-2 text-slate-400">
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-blue-500" />accepted</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-red-500" />failed</span>
              </span>
            </div>
            {stats && !statsSkeleton ? (
              <div className="bc-content-in">
                <HourlyBars data={stats.hourly} />
              </div>
            ) : (
              <div className="flex items-end gap-[3px] h-10" aria-hidden="true">
                {Array.from({ length: 24 }).map((_, i) => (
                  <Skeleton key={i} className="flex-1 rounded-sm" style={{ height: `${30 + ((i * 37) % 70)}%` }} />
                ))}
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* ---------------- KPIs ---------------- */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        <Kpi
          label="Accepted · 24 h"
          loading={statsSkeleton}
          value={stats ? nf(stats.sent24h) : '—'}
          sub={stats ? `${nf(stats.sent7d)} in 7 days` : undefined}
          onClick={() => {
            setLogStatus('SENT');
            setLogCampaign(null);
            setTab('logs');
          }}
        />
        <Kpi
          label="Failed · 24 h"
          loading={statsSkeleton}
          value={stats ? nf(stats.failed24h) : '—'}
          tone={failRate24 >= 5 ? 'bad' : stats?.failed24h ? 'warn' : 'default'}
          sub={stats ? `${failRate24.toFixed(1)}% failure rate` : undefined}
          onClick={() => {
            setLogStatus('PROBLEMS');
            setLogCampaign(null);
            setTab('logs');
          }}
        />
        <Kpi
          label="Queued now"
          loading={engineSkeleton}
          value={engine ? nf(engine.queue.pending + engine.queue.pendingPaused) : '—'}
          sub={engine ? (engine.queue.pendingPaused ? `${nf(engine.queue.pendingPaused)} in paused campaigns` : engine.queue.pending ? `≈ ${fmtDuration(engine.estimateForBacklog.etaMinutes)} left` : 'Nothing waiting') : undefined}
        />
        <Kpi
          label="Active campaigns"
          loading={engineSkeleton}
          value={engine ? nf(activeCampaigns) : '—'}
          sub={engine ? `${engine.campaigns.processing} sending · ${engine.campaigns.scheduled} scheduled` : undefined}
          onClick={() => setTab('campaigns')}
        />
        <Kpi
          label="Suppressed addresses"
          loading={engineSkeleton || statsSkeleton}
          value={engine ? nf(engine.suppressedCount) : '—'}
          sub={stats ? `${nf(stats.totalRetained)} emails on record (${lovs.retentionMonths} mo)` : undefined}
          onClick={() => setTab('suppression')}
        />
      </div>

      {/* ---------------- Tabs ---------------- */}
      <TabBar tabs={tabs} active={tab} onSelect={(k) => {
        setTab(k);
        if (k === 'logs') setLogStatus(undefined);
      }} />

      <div role="tabpanel" key={tab} className="bc-reveal">
        {tab === 'compose' && (
          <ComposeTab
            lovs={lovs}
            engine={engine}
            onSent={(id) => {
              refreshAll();
              setFocusCampaign(id || null);
              setTab('campaigns');
            }}
          />
        )}
        {tab === 'campaigns' && (
          <CampaignsTab
            lovs={lovs}
            focusId={focusCampaign}
            onChanged={refreshAll}
            onViewLogs={(id) => {
              setFocusCampaign(null);
              setLogCampaign(id);
              setLogStatus(undefined);
              setTab('logs');
            }}
          />
        )}
        {tab === 'logs' && <LogsTab lovs={lovs} campaignFilter={logCampaign} initialStatus={logStatus} onClearCampaign={() => setLogCampaign(null)} />}
        {tab === 'suppression' && <SuppressionTab onChanged={refreshAll} />}
        {tab === 'limits' && <LimitsTab onSaved={refreshAll} />}
      </div>

      <ConfirmDialog
        open={Boolean(engineConfirm)}
        loading={engineBusy}
        tone={engineConfirm === 'pause' ? 'danger' : 'primary'}
        title={engineConfirm === 'pause' ? 'Pause all broadcast sending?' : 'Resume broadcast sending?'}
        confirmLabel={engineConfirm === 'pause' ? 'Pause sending' : 'Resume'}
        message={
          engineConfirm === 'pause'
            ? 'Every campaign stops after the current batch. Queued emails stay in the queue. Automated account emails (invoices, password resets) are not affected.'
            : engine?.engine.reason
            ? `Sending was paused because: “${engine.engine.reason}”. Make sure the cause is fixed before resuming.`
            : 'Queued campaigns continue at the configured safe rate.'
        }
        onCancel={() => setEngineConfirm(null)}
        onConfirm={toggleEngine}
      />
    </div>
  );
};

export default AdminNotificationCenter;
