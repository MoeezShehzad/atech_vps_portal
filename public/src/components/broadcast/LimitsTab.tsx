import React, { useEffect, useMemo, useState } from 'react';
import { CircleCheck, CircleX, Gauge, RefreshCw, RotateCcw, Save, ShieldCheck, TriangleAlert } from 'lucide-react';
import { apiCall } from '../../services/api';
import { useToast } from '../Toast';
import { type ThrottleSettings, Button, Card, CardHeader, Field, Select, Skeleton, Toggle, cx, fmtDateTime, fmtDuration, inputCls, nf, rowIn, useMinDuration } from './shared';

interface HealthCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}
interface Health {
  checkedAt: string;
  domain: string;
  smtpHost: string;
  ip: string | null;
  checks: HealthCheck[];
  blocklists: { zone: string; name: string; listed: boolean; status: string; detail?: string }[];
}

const PRESETS: { id: string; label: string; desc: string; values: Partial<ThrottleSettings> }[] = [
  {
    id: 'conservative',
    label: 'Conservative',
    desc: 'New or recently-blocked IP',
    values: { perMinute: 20, perHour: 500, perDay: 5000, perDomainPerMinute: 8, concurrency: 1, jitterMs: 1500, warmupEnabled: true, warmupStartVolume: 300, warmupGrowthPct: 40 },
  },
  {
    id: 'standard',
    label: 'Standard',
    desc: 'Recommended default',
    values: { perMinute: 60, perHour: 1500, perDay: 20000, perDomainPerMinute: 20, concurrency: 2, jitterMs: 600 },
  },
  {
    id: 'high',
    label: 'High volume',
    desc: 'Warmed IP, clean reputation',
    values: { perMinute: 150, perHour: 6000, perDay: 60000, perDomainPerMinute: 50, concurrency: 3, jitterMs: 300, warmupEnabled: false },
  },
];

const TIMEZONES = [
  'America/Chicago',
  'America/New_York',
  'America/Denver',
  'America/Los_Angeles',
  'UTC',
  'Europe/London',
  'Asia/Karachi',
  'Asia/Dubai',
];

function NumberField({
  label,
  hint,
  value,
  onChange,
  suffix,
  min = 1,
  max,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (n: number) => void;
  suffix?: string;
  min?: number;
  max?: number;
}) {
  return (
    <Field label={label} hint={hint}>
      <div className="relative">
        <input
          type="number"
          min={min}
          max={max}
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => onChange(Number(e.target.value))}
          className={cx(inputCls, 'tabular-nums', suffix && 'pr-16')}
        />
        {suffix && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">{suffix}</span>}
      </div>
    </Field>
  );
}

function LimitsSkeleton() {
  const block = (fields: number, key: number) => (
    <Card key={key}>
      <div className="flex items-center gap-3 px-5 py-4 border-b border-slate-100 dark:border-slate-800">
        <Skeleton className="w-8 h-8 rounded-lg" />
        <div className="space-y-1.5">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-2.5 w-64" />
        </div>
      </div>
      <div className="p-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
        {Array.from({ length: fields }).map((_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-2.5 w-20" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        ))}
      </div>
    </Card>
  );
  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-5 items-start" role="status" aria-label="Loading sending limits">
      <div className="space-y-5">
        {block(6, 0)}
        {block(2, 1)}
        {block(3, 2)}
      </div>
      <Card>
        <div className="flex items-center gap-3 px-5 py-4 border-b border-slate-100 dark:border-slate-800">
          <Skeleton className="w-8 h-8 rounded-lg" />
          <div className="space-y-1.5">
            <Skeleton className="h-3.5 w-36" />
            <Skeleton className="h-2.5 w-48" />
          </div>
        </div>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="px-5 py-3 flex gap-3">
            <Skeleton className="w-4 h-4 rounded-full shrink-0" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-2.5 w-full" />
            </div>
          </div>
        ))}
      </Card>
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export function LimitsTab({ onSaved }: { onSaved: () => void }) {
  const { toast } = useToast();
  const [settings, setSettings] = useState<ThrottleSettings | null>(null);
  const [defaults, setDefaults] = useState<ThrottleSettings | null>(null);
  const [saved, setSaved] = useState<ThrottleSettings | null>(null);
  const [meta, setMeta] = useState<{ updatedBy?: string; updatedAt?: string }>({});
  const [saving, setSaving] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    apiCall('/admin/broadcasts/settings')
      .then((res) => {
        if (res?.success) {
          setSettings(res.settings);
          setSaved(res.settings);
          setDefaults(res.defaults);
          setMeta({ updatedBy: res.updatedBy, updatedAt: res.updatedAt });
        }
      })
      .catch(() => toast.error('Could not load sending limits'));
    runHealth(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runHealth = async (refresh: boolean) => {
    setChecking(true);
    try {
      const res = await apiCall(`/admin/broadcasts/health${refresh ? '?refresh=1' : ''}`);
      if (res?.health) setHealth(res.health);
    } catch {
      /* ignore */
    } finally {
      setChecking(false);
    }
  };

  const set = <K extends keyof ThrottleSettings>(k: K, v: ThrottleSettings[K]) => setSettings((s) => (s ? { ...s, [k]: v } : s));
  const dirty = useMemo(() => JSON.stringify(settings) !== JSON.stringify(saved), [settings, saved]);

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const res = await apiCall('/admin/broadcasts/settings', { method: 'PUT', body: JSON.stringify(settings) });
      if (res?.success) {
        setSettings(res.settings);
        setSaved(res.settings);
        setMeta({ updatedBy: res.updatedBy, updatedAt: res.updatedAt });
        toast.success('Sending limits saved. They apply from the next send.');
        onSaved();
      }
    } catch (err: any) {
      toast.error(err?.message || 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const restartWarmup = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const res = await apiCall('/admin/broadcasts/settings', { method: 'PUT', body: JSON.stringify({ ...settings, warmupEnabled: true, restartWarmup: true }) });
      if (res?.success) {
        setSettings(res.settings);
        setSaved(res.settings);
        toast.success('Warm-up restarted from day 1.');
        onSaved();
      }
    } catch (err: any) {
      toast.error(err?.message || 'Could not restart warm-up');
    } finally {
      setSaving(false);
    }
  };

  const settingsSkeleton = useMinDuration(!settings);
  const healthSkeleton = useMinDuration(!health && checking);

  if (!settings || settingsSkeleton) {
    return <LimitsSkeleton />;
  }

  const perHourEff = Math.min(settings.perHour, settings.perMinute * 60);
  const windowHours = (() => {
    if (!settings.sendWindowEnabled) return 24;
    const [sh, sm] = settings.sendWindowStart.split(':').map(Number);
    const [eh, em] = settings.sendWindowEnd.split(':').map(Number);
    const s = sh * 60 + sm;
    const e = eh * 60 + em;
    return (s === e ? 1440 : s < e ? e - s : 1440 - s + e) / 60;
  })();
  const perDayEff = Math.min(settings.perDay, Math.floor(perHourEff * windowHours));
  const lakhDays = perDayEff > 0 ? 100000 / perDayEff : Infinity;

  const warmupPlan = (() => {
    if (!settings.warmupEnabled) return [];
    const out: { day: number; cap: number }[] = [];
    for (let d = 0; d < 60; d++) {
      const cap = Math.min(settings.perDay, Math.round(settings.warmupStartVolume * Math.pow(1 + settings.warmupGrowthPct / 100, d)));
      out.push({ day: d + 1, cap });
      if (cap >= settings.perDay) break;
    }
    return out;
  })();
  const warmupDay = settings.warmupStartDate ? Math.floor((Date.now() - new Date(settings.warmupStartDate).getTime()) / 86400000) + 1 : null;

  return (
    <div className="bc-content-in grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-5 items-start">
      <div className="space-y-5 min-w-0">
        {/* Rate */}
        <Card>
          <CardHeader
            icon={<Gauge className="w-4 h-4" />}
            title="Sending rate"
            subtitle="Caps that keep your mail server IP under the radar of Gmail, Outlook, Yahoo and blocklists"
            actions={
              <div className="flex gap-1.5 flex-wrap">
                {PRESETS.map((p) => (
                  <Button key={p.id} size="sm" title={p.desc} onClick={() => setSettings((s) => (s ? { ...s, ...p.values } : s))}>
                    {p.label}
                  </Button>
                ))}
              </div>
            }
          />
          <div className="p-5 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <NumberField label="Per minute" value={settings.perMinute} onChange={(n) => set('perMinute', n)} suffix="emails" max={2000} />
              <NumberField label="Per hour" value={settings.perHour} onChange={(n) => set('perHour', n)} suffix="emails" max={100000} hint="Keep below your mail server’s own hourly limit" />
              <NumberField label="Per day" value={settings.perDay} onChange={(n) => set('perDay', n)} suffix="emails" max={2000000} />
              <NumberField label="Per provider, per minute" value={settings.perDomainPerMinute} onChange={(n) => set('perDomainPerMinute', n)} suffix="emails" max={1000} hint="e.g. max to gmail.com each minute" />
              <NumberField label="Parallel connections" value={settings.concurrency} onChange={(n) => set('concurrency', n)} max={10} />
              <NumberField label="Random pause between sends" value={settings.jitterMs} onChange={(n) => set('jitterMs', n)} suffix="ms" min={0} max={10000} />
            </div>
            <div className="p-4 rounded-xl bg-blue-50/60 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/60 text-sm text-slate-700 dark:text-slate-300">
              Effective speed: <strong>{nf(perHourEff)}/hour</strong>, up to <strong>{nf(perDayEff)}/day</strong>. A campaign to <strong>1,00,000 users</strong> would take about{' '}
              <strong>{Number.isFinite(lakhDays) ? (lakhDays < 1 ? fmtDuration((100000 / perHourEff) * 60) : `${Math.ceil(lakhDays)} day${Math.ceil(lakhDays) === 1 ? '' : 's'}`) : '—'}</strong>
              {settings.warmupEnabled ? ' once warm-up is complete' : ''}.
            </div>
          </div>
        </Card>

        {/* Warm-up */}
        <Card>
          <CardHeader
            icon={<ShieldCheck className="w-4 h-4" />}
            title="IP warm-up"
            subtitle="Start small and grow the daily cap each day so providers learn to trust a new IP"
            actions={settings.warmupEnabled && settings.warmupStartDate ? <Button size="sm" icon={<RotateCcw className="w-3.5 h-3.5" />} onClick={restartWarmup}>Restart from day 1</Button> : undefined}
          />
          <div className="p-5 space-y-4">
            <Toggle
              checked={settings.warmupEnabled}
              onChange={(v) => set('warmupEnabled', v)}
              label="Enable warm-up schedule"
              description={
                settings.warmupEnabled && warmupDay
                  ? `Started ${fmtDateTime(settings.warmupStartDate)} CT — today is day ${warmupDay}`
                  : 'Turn on for a new server IP, or after being delisted from a blocklist'
              }
            />
            {settings.warmupEnabled && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <NumberField label="Day 1 volume" value={settings.warmupStartVolume} onChange={(n) => set('warmupStartVolume', n)} suffix="emails" min={50} />
                  <NumberField label="Daily growth" value={settings.warmupGrowthPct} onChange={(n) => set('warmupGrowthPct', n)} suffix="%" min={5} max={200} />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {warmupPlan.slice(0, 14).map((d) => (
                    <span
                      key={d.day}
                      className={cx(
                        'px-2 py-1 rounded-md text-xs tabular-nums',
                        warmupDay === d.day ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      )}
                    >
                      Day {d.day}: {nf(d.cap)}
                    </span>
                  ))}
                  {warmupPlan.length > 14 && <span className="px-2 py-1 text-xs text-slate-500">… full {nf(settings.perDay)}/day on day {warmupPlan[warmupPlan.length - 1].day}</span>}
                </div>
              </>
            )}
          </div>
        </Card>

        {/* Safety */}
        <Card>
          <CardHeader icon={<TriangleAlert className="w-4 h-4" />} title="Automatic protection" subtitle="What the engine does when something goes wrong" />
          <div className="p-5 space-y-5">
            <Toggle
              checked={settings.autoPauseEnabled}
              onChange={(v) => set('autoPauseEnabled', v)}
              label="Pause when too many emails fail"
              description="Stops all broadcast sending so a bad list or server problem doesn’t damage your reputation"
            />
            {settings.autoPauseEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pl-0 sm:pl-4 sm:border-l-2 border-slate-100 dark:border-slate-800">
                <NumberField label="Failure rate limit" value={settings.autoPauseFailureRatePct} onChange={(n) => set('autoPauseFailureRatePct', n)} suffix="%" max={100} />
                <NumberField label="Measured over the last" value={settings.autoPauseWindow} onChange={(n) => set('autoPauseWindow', n)} suffix="sends" min={10} max={1000} />
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <NumberField label="Attempts per email" value={settings.maxAttempts} onChange={(n) => set('maxAttempts', n)} max={10} hint="For temporary (4xx) errors" />
              <NumberField label="First retry after" value={settings.retryDelayMinutes} onChange={(n) => set('retryDelayMinutes', n)} suffix="min" max={1440} hint="Doubles each retry" />
              <NumberField
                label="Cool-down on throttling"
                value={settings.blockCooldownMinutes}
                onChange={(n) => set('blockCooldownMinutes', n)}
                suffix="min"
                min={5}
                max={1440}
                hint="Auto-pause when a provider rate-limits or blocks"
              />
            </div>
            <Toggle
              checked={settings.blacklistCheckEnabled}
              onChange={(v) => set('blacklistCheckEnabled', v)}
              label="Check IP blocklists every 6 hours"
              description="Pauses sending automatically if your mail server IP appears on Spamhaus, SpamCop, Barracuda and others"
            />
          </div>
        </Card>

        {/* Window */}
        <Card>
          <CardHeader icon={<Gauge className="w-4 h-4" />} title="Sending hours" subtitle="Optionally only send during business hours" />
          <div className="p-5 space-y-4">
            <Toggle checked={settings.sendWindowEnabled} onChange={(v) => set('sendWindowEnabled', v)} label="Only send within a time window" description="Emails outside the window wait in the queue" />
            {settings.sendWindowEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Field label="From">
                  <input type="time" value={settings.sendWindowStart} onChange={(e) => set('sendWindowStart', e.target.value)} className={inputCls} />
                </Field>
                <Field label="Until">
                  <input type="time" value={settings.sendWindowEnd} onChange={(e) => set('sendWindowEnd', e.target.value)} className={inputCls} />
                </Field>
                <Field label="Time zone">
                  <Select value={settings.sendWindowTimezone} onChange={(v) => set('sendWindowTimezone', v)} options={TIMEZONES.map((t) => ({ value: t, label: t.replace('_', ' ') }))} />
                </Field>
              </div>
            )}
          </div>
        </Card>

        <div className="flex flex-wrap items-center justify-between gap-3 sticky bottom-0 py-3 bg-slate-50/90 dark:bg-slate-950/90 backdrop-blur-sm">
          <p className="text-xs text-slate-500">{meta.updatedAt ? `Last saved ${fmtDateTime(meta.updatedAt)} CT by ${meta.updatedBy || 'system'}` : 'Using default limits'}</p>
          <div className="flex gap-2">
            <Button onClick={() => defaults && setSettings({ ...defaults })} icon={<RotateCcw className="w-4 h-4" />}>
              Defaults
            </Button>
            <Button disabled={!dirty} onClick={() => saved && setSettings(saved)}>
              Discard
            </Button>
            <Button variant="primary" loading={saving} disabled={!dirty} onClick={save} icon={<Save className="w-4 h-4" />}>
              Save limits
            </Button>
          </div>
        </div>
      </div>

      {/* Health */}
      <div className="space-y-5 xl:sticky xl:top-4">
        <Card>
          <CardHeader
            icon={<ShieldCheck className="w-4 h-4" />}
            title="Deliverability health"
            subtitle={health ? `${health.domain} · ${health.smtpHost}${health.ip ? ` (${health.ip})` : ''}` : 'DNS authentication & blocklists'}
            actions={
              <Button size="sm" variant="ghost" loading={checking} icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={() => runHealth(true)}>
                Re-check
              </Button>
            }
          />
          {!health ? (
            healthSkeleton || checking ? (
              <div role="status" aria-label="Checking DNS records and blocklists">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="px-5 py-3 flex gap-3 border-b border-slate-100 dark:border-slate-800 last:border-0">
                    <Skeleton className="w-4 h-4 rounded-full shrink-0" />
                    <div className="flex-1 space-y-1.5">
                      <Skeleton className={i % 2 ? 'h-3 w-28' : 'h-3 w-36'} />
                      <Skeleton className={i % 3 ? 'h-2.5 w-full' : 'h-2.5 w-3/4'} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="p-5 text-sm text-slate-400">No check yet.</p>
            )
          ) : (
            <>
              <ul className={cx('divide-y divide-slate-100 dark:divide-slate-800', checking ? 'bc-refreshing' : 'bc-settled')} aria-busy={checking}>
                {health.checks.map((c, i) => (
                  <li key={c.id} className={cx('px-5 py-3 flex gap-3', rowIn(i).className)} style={rowIn(i).style}>
                    {c.status === 'pass' ? (
                      <CircleCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : c.status === 'warn' ? (
                      <TriangleAlert className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                    ) : (
                      <CircleX className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-white">{c.label}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 break-words">{c.detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
              {health.blocklists.length > 0 && (
                <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800">
                  <p className="text-xs font-medium text-slate-500 mb-2">Blocklists</p>
                  <div className="flex flex-wrap gap-1.5">
                    {health.blocklists.map((b) => (
                      <span
                        key={b.zone}
                        title={b.detail || b.zone}
                        className={cx(
                          'px-2 py-0.5 rounded-md text-xs font-medium',
                          b.listed
                            ? 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                            : b.status === 'unknown'
                            ? 'bg-slate-100 text-slate-500 dark:bg-slate-800'
                            : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                        )}
                      >
                        {b.name}: {b.listed ? 'listed' : b.status === 'unknown' ? 'n/a' : 'clean'}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <p className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-400">Checked {fmtDateTime(health.checkedAt)} CT</p>
            </>
          )}
        </Card>

        <Card>
          <div className="p-5">
            <p className="text-sm font-semibold text-slate-900 dark:text-white mb-2">Before sending to a large list</p>
            <ul className="space-y-2 text-xs text-slate-600 dark:text-slate-400 leading-relaxed list-disc pl-4">
              <li>SPF, DKIM and DMARC must all pass — Gmail and Yahoo reject bulk mail without them.</li>
              <li>Set the per-hour limit below your hosting’s own cap (cPanel “max hourly emails per domain”), or the server itself starts deferring mail.</li>
              <li>Send a test to Gmail and Outlook inboxes first and check it isn’t landing in spam.</li>
              <li>Register the domain in Google Postmaster Tools and Microsoft SNDS to watch your reputation.</li>
              <li>For very large or frequent sends, consider a dedicated sending IP or a relay (Amazon SES, Postmark, SendGrid) so a bad day never affects invoices and password emails.</li>
            </ul>
          </div>
        </Card>
      </div>
    </div>
  );
}

export default LimitsTab;
