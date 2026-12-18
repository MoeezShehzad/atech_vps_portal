import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, FlaskConical, Globe, Mail, MapPin, Megaphone, Search, Send, TriangleAlert, Users, X, Zap } from 'lucide-react';
import { apiCall } from '../../services/api';
import { useToast } from '../Toast';
import { ModernCountrySelect, ModernStateSelect, type CountryOption, type GeoItem } from '../ModernFormControls';
import {
  type BroadcastLovs,
  type EngineStatus,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  Field,
  Segmented,
  Select,
  Toggle,
  Skeleton,
  rowIn,
  useMinDuration,
  cx,
  fmtDateTime,
  fmtDuration,
  inputCls,
  nf,
  useDebounced,
} from './shared';

interface RecipientUser {
  userId: number;
  email: string;
  fullName: string;
  country?: string | null;
  state?: string | null;
  city?: string | null;
}

interface Preview {
  count: number;
  suppressedCount: number;
  deliverableCount: number;
  users: RecipientUser[];
  estimate: { etaMinutes: number; perHourEffective: number; perDayEffective: number; finishesAt: string };
  backlog: number;
}

const SUBJECT_MAX = 200;
const ALL_STATES = 'All States / Provinces';

export function ComposeTab({
  lovs,
  engine,
  onSent,
}: {
  lovs: BroadcastLovs;
  engine: EngineStatus | null;
  onSent: (campaignId?: string) => void;
}) {
  const { toast } = useToast();

  // Audience
  const [targetMode, setTargetMode] = useState<'ALL_MATCHING' | 'SPECIFIC_USERS'>('ALL_MATCHING');
  const [targetAudience, setTargetAudience] = useState('ALL_USERS');
  const [countries, setCountries] = useState<CountryOption[]>([]);
  const [loadingCountries, setLoadingCountries] = useState(true);
  const [countryCode, setCountryCode] = useState('ALL');
  const [countryName, setCountryName] = useState('');
  const [provinces, setProvinces] = useState<GeoItem[]>([]);
  const [loadingProvinces, setLoadingProvinces] = useState(false);
  const [stateName, setStateName] = useState(ALL_STATES);

  // Specific users
  const [userSearch, setUserSearch] = useState('');
  const debouncedSearch = useDebounced(userSearch, 300);
  const [selected, setSelected] = useState<Record<number, RecipientUser>>({});

  // Message
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState('GENERAL');
  const [priority, setPriority] = useState('normal');
  const [senderMailbox, setSenderMailbox] = useState('alerts@atechconsult.com');

  // Delivery
  const [inApp, setInApp] = useState(true);
  const [sendEmail, setSendEmail] = useState(true);
  const [scheduleMode, setScheduleMode] = useState<'IMMEDIATE' | 'SCHEDULED'>('IMMEDIATE');
  const [scheduleDate, setScheduleDate] = useState(() => new Date(Date.now() + 86400000).toISOString().split('T')[0]);
  const [scheduleTime, setScheduleTime] = useState('09:00');
  const [durationDays, setDurationDays] = useState(7);
  const [repeatCadence, setRepeatCadence] = useState('ONCE');

  // Preview + actions
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [picker, setPicker] = useState<{ users: RecipientUser[]; mode: string; hasMore: boolean }>({ users: [], mode: 'recent', hasMore: false });
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerLoadedOnce, setPickerLoadedOnce] = useState(false);
  const [previewLoadedOnce, setPreviewLoadedOnce] = useState(false);
  const [sending, setSending] = useState(false);
  const [testing, setTesting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Summary + user list: shimmer until the first answer arrives (held >= 350ms), then dim while refetching
  const previewSkeleton = useMinDuration(!previewLoadedOnce);
  const previewRefreshing = loadingPreview && previewLoadedOnce;
  const pickerSkeleton = useMinDuration(pickerLoading && !pickerLoadedOnce);
  const pickerRefreshing = pickerLoading && pickerLoadedOnce;

  const isAllCountries = countryCode === 'ALL';
  const isAllStates = !stateName || stateName === ALL_STATES;

  useEffect(() => {
    setLoadingCountries(true);
    apiCall('/geo/countries')
      .then((res) => {
        const globalOption: CountryOption = { id: 0, code: 'ALL', name: 'All countries', flag: '🌐', dialCode: '' } as CountryOption;
        setCountries([globalOption, ...(res?.countries || [])]);
      })
      .catch(() => setCountries([{ id: 0, code: 'ALL', name: 'All countries', flag: '🌐', dialCode: '' } as CountryOption]))
      .finally(() => setLoadingCountries(false));
  }, []);

  useEffect(() => {
    setStateName(ALL_STATES);
    if (isAllCountries) {
      setProvinces([]);
      return;
    }
    setLoadingProvinces(true);
    apiCall(`/geo/provinces?countryCode=${encodeURIComponent(countryCode)}`)
      .then((res) => setProvinces([{ id: 'ALL', name: ALL_STATES, code: 'ALL' } as GeoItem, ...(res?.provinces || [])]))
      .catch(() => setProvinces([{ id: 'ALL', name: ALL_STATES, code: 'ALL' } as GeoItem]))
      .finally(() => setLoadingProvinces(false));
  }, [countryCode, isAllCountries]);

  // Audience segment: counts only (server caches 30s). Not called in "Specific users" mode.
  useEffect(() => {
    if (targetMode !== 'ALL_MATCHING') return;
    let cancelled = false;
    const t = setTimeout(async () => {
      setLoadingPreview(true);
      try {
        const res = await apiCall('/admin/broadcasts/preview-recipients', {
          method: 'POST',
          body: JSON.stringify({
            mode: 'segment',
            targetAudience,
            country: isAllCountries ? '' : countryName,
            state: isAllStates ? '' : stateName,
          }),
        });
        if (!cancelled && res?.success) setPreview(res);
      } catch {
        if (!cancelled) setPreview(null);
      } finally {
        if (!cancelled) {
          setLoadingPreview(false);
          setPreviewLoadedOnce(true);
        }
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [targetMode, targetAudience, isAllCountries, countryName, isAllStates, stateName]);

  // "Specific users" picker: 5 newest accounts until you type, then up to 20 matches. Never the full table.
  useEffect(() => {
    if (targetMode !== 'SPECIFIC_USERS') return;
    const q = debouncedSearch.trim();
    if (q.length === 1) {
      setPicker({ users: [], mode: 'too_short', hasMore: false });
      return;
    }
    let cancelled = false;
    setPickerLoading(true);
    apiCall('/admin/broadcasts/preview-recipients', { method: 'POST', body: JSON.stringify({ mode: 'picker', search: q }) })
      .then((res) => {
        if (!cancelled && res?.success) setPicker({ users: res.users || [], mode: res.mode, hasMore: Boolean(res.hasMore) });
      })
      .catch(() => !cancelled && setPicker({ users: [], mode: 'error', hasMore: false }))
      .finally(() => {
        if (cancelled) return;
        setPickerLoading(false);
        setPickerLoadedOnce(true);
      });
    return () => {
      cancelled = true;
    };
  }, [targetMode, debouncedSearch]);

  const selectedList = useMemo(() => Object.values(selected), [selected]);
  const recipientCount = targetMode === 'SPECIFIC_USERS' ? selectedList.length : preview?.deliverableCount ?? 0;

  const settings = engine?.settings;
  const perHourEff = settings ? Math.min(settings.perHour, settings.perMinute * 60) : 0;
  const etaMinutes = useMemo(() => {
    if (!sendEmail || !recipientCount) return 0;
    if (targetMode === 'ALL_MATCHING' && preview?.estimate) return preview.estimate.etaMinutes;
    return perHourEff ? Math.ceil(((recipientCount + (preview?.backlog || 0)) / perHourEff) * 60) : 0;
  }, [sendEmail, recipientCount, targetMode, preview, perHourEff]);

  const toggleUser = (u: RecipientUser) =>
    setSelected((prev) => {
      const next = { ...prev };
      if (next[u.userId]) delete next[u.userId];
      else next[u.userId] = u;
      return next;
    });

  const validate = (): string | null => {
    if (!subject.trim()) return 'Enter a subject.';
    if (!body.trim()) return 'Enter the message.';
    if (!inApp && !sendEmail) return 'Choose at least one channel (in-app banner or email).';
    if (targetMode === 'SPECIFIC_USERS' && selectedList.length === 0) return 'Select at least one user.';
    if (targetMode === 'ALL_MATCHING' && recipientCount === 0 && sendEmail && !inApp) return 'No recipients match this audience.';
    if (scheduleMode === 'SCHEDULED') {
      const when = new Date(`${scheduleDate}T${scheduleTime || '09:00'}:00`);
      if (isNaN(when.getTime()) || when.getTime() <= Date.now() + 60000) return 'Pick a date and time in the future.';
    }
    return null;
  };

  const requestSend = () => {
    const err = validate();
    if (err) {
      toast.error(err);
      return;
    }
    setConfirmOpen(true);
  };

  // Ctrl/Cmd + Enter opens the send confirmation (Enter alone keeps typing)
  const onSubmitShortcut = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      requestSend();
    }
  };

  const doSend = async () => {
    setSending(true);
    try {
      let scheduledAt: string | null = null;
      if (scheduleMode === 'SCHEDULED') scheduledAt = new Date(`${scheduleDate}T${scheduleTime || '09:00'}:00`).toISOString();
      const res = await apiCall('/admin/broadcasts/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          title: subject.trim(),
          message: body.trim(),
          category,
          priority,
          senderMailbox,
          targetMode,
          targetAudience: targetMode === 'SPECIFIC_USERS' ? 'SPECIFIC_USERS' : targetAudience,
          country: targetMode === 'SPECIFIC_USERS' || isAllCountries ? '' : countryName,
          state: targetMode === 'SPECIFIC_USERS' || isAllStates ? '' : stateName,
          specificUserIds: targetMode === 'SPECIFIC_USERS' ? selectedList.map((u) => u.userId) : [],
          channels: { inApp, email: sendEmail },
          scheduleMode,
          scheduledAt,
          durationDays,
          repeatCadence,
        }),
      });
      if (res?.success) {
        toast.success(res.message || 'Campaign created.');
        setSubject('');
        setBody('');
        setSelected({});
        setConfirmOpen(false);
        onSent(res.job?.jobId);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to create campaign.');
    } finally {
      setSending(false);
    }
  };

  const sendTest = async () => {
    if (!subject.trim() || !body.trim()) {
      toast.error('Write a subject and message first.');
      return;
    }
    setTesting(true);
    try {
      const res = await apiCall('/admin/broadcasts/test', {
        method: 'POST',
        body: JSON.stringify({ title: subject.trim(), message: body.trim(), category, priority, senderMailbox }),
      });
      toast.success(res?.message || 'Test email sent.');
    } catch (err: any) {
      toast.error(err?.message || 'Test email failed.');
    } finally {
      setTesting(false);
    }
  };

  const categoryLabel = lovs.categories.find((c) => c.id === category)?.label || category;
  const regionLabel = isAllCountries ? 'All countries' : `${countryName}${isAllStates ? '' : ` · ${stateName}`}`;
  const audienceText =
    targetMode === 'SPECIFIC_USERS' ? `${selectedList.length} selected user(s)` : lovs.audiences.find((a) => a.id === targetAudience)?.label || 'All users';
  const enginePaused = engine?.engine.state === 'PAUSED';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-5 items-start">
      {/* ================= LEFT: FORM ================= */}
      <div className="space-y-5 min-w-0">
        {/* 1. Audience */}
        <Card>
          <CardHeader icon={<Users className="w-4 h-4" />} title="1. Audience" subtitle="Who should receive this announcement" />
          <div className="p-5 space-y-5">
            <Segmented
              value={targetMode}
              onChange={setTargetMode}
              className="w-full sm:w-auto"
              options={[
                { value: 'ALL_MATCHING', label: 'Audience segment' },
                { value: 'SPECIFIC_USERS', label: `Specific users${selectedList.length ? ` (${selectedList.length})` : ''}` },
              ]}
            />

            {targetMode === 'ALL_MATCHING' ? (
              <div key="segment" className="bc-reveal space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Audience segment">
                  {lovs.audiences.map((a) => {
                    const active = targetAudience === a.id;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setTargetAudience(a.id)}
                        className={cx(
                          'bc-press flex items-start gap-3 p-3.5 rounded-xl border text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                          active
                            ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30 ring-1 ring-blue-500'
                            : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                        )}
                      >
                        <span
                          className={cx(
                            'mt-0.5 w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center',
                            active ? 'border-blue-600' : 'border-slate-300 dark:border-slate-600'
                          )}
                        >
                          <span className={cx('w-2 h-2 rounded-full bg-blue-600 bc-toggle-thumb', active ? 'scale-100' : 'scale-0')} />
                        </span>
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-slate-900 dark:text-white">{a.label}</span>
                          <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">{a.desc}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <ModernCountrySelect
                    label="Country"
                    countries={countries}
                    selectedCode={countryCode}
                    loading={loadingCountries}
                    required={false}
                    onSelect={(c) => {
                      setCountryCode(c.code);
                      setCountryName(c.code === 'ALL' ? '' : c.name);
                    }}
                  />
                  {isAllCountries ? (
                    <div className="flex items-center gap-2 px-3 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-400 min-h-[48px]">
                      <MapPin className="w-4 h-4" /> Pick a country to narrow by state / province
                    </div>
                  ) : (
                    <ModernStateSelect
                      label="State / province"
                      states={provinces}
                      selectedState={stateName}
                      loading={loadingProvinces}
                      onSelect={(name) => setStateName(name || ALL_STATES)}
                      placeholder={ALL_STATES}
                    />
                  )}
                </div>
              </div>
            ) : (
              <div key="specific" className="bc-reveal space-y-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Search by name or email (min. 2 characters)…"
                    className={cx(inputCls, 'pl-9')}
                    aria-label="Search users"
                  />
                </div>

                {selectedList.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedList.map((u) => (
                      <span key={u.userId} className="bc-chip-in inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-md bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 text-xs font-medium">
                        {u.fullName || u.email}
                        <button type="button" onClick={() => toggleUser(u)} className="bc-press p-0.5 rounded hover:bg-blue-100 dark:hover:bg-blue-900 cursor-pointer" aria-label={`Remove ${u.email}`}>
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                    <button type="button" onClick={() => setSelected({})} className="text-xs text-slate-500 hover:text-red-600 px-2 cursor-pointer">
                      Clear all
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 px-0.5">
                  <span>
                    {picker.mode === 'search'
                      ? `${picker.users.length}${picker.hasMore ? '+' : ''} match${picker.users.length === 1 ? '' : 'es'} for “${debouncedSearch.trim()}”`
                      : picker.mode === 'too_short'
                      ? 'Keep typing…'
                      : `Newest ${picker.users.length || ''} accounts — search to find anyone else`}
                  </span>
                  {pickerRefreshing && <span className="text-slate-400">Searching…</span>}
                </div>
                <div
                  className={cx(
                    'border border-slate-200 dark:border-slate-700 rounded-xl max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800',
                    pickerRefreshing ? 'bc-refreshing' : 'bc-settled'
                  )}
                  aria-busy={pickerLoading}
                >
                  {pickerSkeleton ? (
                    Array.from({ length: 5 }).map((_, i) => (
                      <div key={i} className="flex items-center gap-3 px-3.5 py-3" aria-hidden="true">
                        <Skeleton className="w-4 h-4 rounded" />
                        <div className="flex-1 space-y-1.5">
                          <Skeleton className={i % 2 ? 'h-3 w-28' : 'h-3 w-40'} />
                          <Skeleton className={i % 2 ? 'h-2.5 w-44' : 'h-2.5 w-36'} />
                        </div>
                        <Skeleton className="h-2.5 w-24 hidden sm:block" />
                      </div>
                    ))
                  ) : picker.mode === 'too_short' ? (
                    <p className="p-4 text-sm text-slate-400 bc-content-in">Type at least 2 characters of a name or email.</p>
                  ) : picker.users.length === 0 ? (
                    <p className="p-4 text-sm text-slate-400 bc-content-in">
                      {picker.mode === 'error' ? 'Could not load users. Try again.' : userSearch.trim() ? `No users match “${userSearch.trim()}”.` : 'No active users yet.'}
                    </p>
                  ) : (
                    picker.users.map((u, i) => {
                      const checked = Boolean(selected[u.userId]);
                      return (
                        <label key={u.userId} style={rowIn(i).style} className={cx('bc-row-in flex items-center gap-3 px-3.5 py-2.5 cursor-pointer', checked ? 'bg-blue-50/50 dark:bg-blue-950/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50')}>
                          <input type="checkbox" checked={checked} onChange={() => toggleUser(u)} className="w-4 h-4 rounded accent-blue-600" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium text-slate-900 dark:text-white truncate">{u.fullName || '—'}</span>
                            <span className="block text-xs text-slate-500 truncate">{u.email}</span>
                          </span>
                          {(u.state || u.country) && <span className="text-xs text-slate-400 shrink-0 hidden sm:block">{[u.state, u.country].filter(Boolean).join(', ')}</span>}
                        </label>
                      );
                    })
                  )}
                </div>
                {picker.hasMore && (
                  <p className="text-xs text-slate-400">Showing the first 20 matches — type more of the name or email to narrow it down.</p>
                )}
              </div>
            )}
          </div>
        </Card>

        {/* 2. Message */}
        <Card>
          <CardHeader icon={<Mail className="w-4 h-4" />} title="2. Message" subtitle="Plain text — line breaks are kept in the email" />
          <div className="p-5 space-y-4">
            <Field
              label={
                <span className="flex justify-between">
                  <span>Subject</span>
                  <span className={cx('tabular-nums', subject.length > SUBJECT_MAX * 0.9 ? 'text-amber-600' : 'text-slate-400')}>
                    {subject.length}/{SUBJECT_MAX}
                  </span>
                </span>
              }
              htmlFor="bc-subject"
            >
              <input
                id="bc-subject"
                type="text"
                value={subject}
                maxLength={SUBJECT_MAX}
                onChange={(e) => setSubject(e.target.value)}
                onKeyDown={onSubmitShortcut}
                placeholder="e.g. Scheduled network maintenance — US Central cluster"
                className={inputCls}
              />
            </Field>

            <Field label="Message" htmlFor="bc-body" hint="Ctrl/⌘ + Enter to send. Keep it short and clear. Avoid ALL CAPS, lots of links or words like “FREE!!!” — they trigger spam filters.">
              <textarea
                id="bc-body"
                rows={8}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onKeyDown={onSubmitShortcut}
                placeholder="What is happening, when, what the customer needs to do, and where to get help…"
                className={cx(inputCls, 'h-auto py-2.5 leading-relaxed resize-y min-h-[160px]')}
              />
            </Field>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Field label="Category" htmlFor="bc-cat">
                <Select id="bc-cat" value={category} onChange={setCategory} options={lovs.categories.map((c) => ({ value: c.id, label: c.label }))} />
              </Field>
              <Field label="Priority" htmlFor="bc-pri">
                <Select id="bc-pri" value={priority} onChange={setPriority} options={lovs.priorities.map((p) => ({ value: p.id, label: p.label }))} />
              </Field>
              <Field label="Send from" htmlFor="bc-from">
                <Select
                  id="bc-from"
                  value={senderMailbox}
                  onChange={setSenderMailbox}
                  options={lovs.senderMailboxes.map((m) => ({ value: m.id, label: m.id }))}
                />
              </Field>
            </div>
          </div>
        </Card>

        {/* 3. Delivery */}
        <Card>
          <CardHeader icon={<CalendarClock className="w-4 h-4" />} title="3. Delivery & schedule" subtitle="Channels, timing and how long the notice stays active" />
          <div className="p-5 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800">
              <Toggle checked={inApp} onChange={setInApp} label="In-app banner" description="Shown in the customer portal" />
              <Toggle checked={sendEmail} onChange={setSendEmail} label="Email" description="Throttled & logged for 8 months" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="When">
                <Segmented
                  value={scheduleMode}
                  onChange={setScheduleMode}
                  className="w-full"
                  options={[
                    { value: 'IMMEDIATE', label: <span className="inline-flex items-center gap-1.5"><Zap className="w-3.5 h-3.5" />Send now</span> },
                    { value: 'SCHEDULED', label: <span className="inline-flex items-center gap-1.5"><CalendarClock className="w-3.5 h-3.5" />Schedule</span> },
                  ]}
                />
              </Field>
              {scheduleMode === 'SCHEDULED' ? (
                <div className="bc-reveal grid grid-cols-2 gap-3">
                  <Field label="Date" htmlFor="bc-date">
                    <input id="bc-date" type="date" value={scheduleDate} min={new Date().toISOString().split('T')[0]} onChange={(e) => setScheduleDate(e.target.value)} className={inputCls} />
                  </Field>
                  <Field label="Time (your local time)" htmlFor="bc-time">
                    <input id="bc-time" type="time" value={scheduleTime} onChange={(e) => setScheduleTime(e.target.value)} className={inputCls} />
                  </Field>
                </div>
              ) : (
                <div className="hidden sm:block" />
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Active period" hint="How long the in-app banner stays up and recurring sends continue">
                <div className="flex items-center gap-2">
                  <div className="relative w-24 shrink-0">
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={durationDays}
                      onChange={(e) => setDurationDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))}
                      className={cx(inputCls, 'pr-9 tabular-nums')}
                      aria-label="Active days"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">days</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {lovs.durationPresets.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDurationDays(d)}
                        className={cx(
                          'bc-press h-9 min-w-9 px-2 rounded-lg text-xs font-semibold border cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                          durationDays === d
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                        )}
                      >
                        {d}d
                      </button>
                    ))}
                  </div>
                </div>
              </Field>
              <Field label="Repeat" htmlFor="bc-repeat" hint={repeatCadence !== 'ONCE' && sendEmail ? 'Each repeat re-sends the email to everyone — use sparingly.' : undefined}>
                <Select id="bc-repeat" value={repeatCadence} onChange={setRepeatCadence} options={lovs.repeatCadences.map((r) => ({ value: r.id, label: r.label }))} />
              </Field>
            </div>
          </div>
        </Card>
      </div>

      {/* ================= RIGHT: SUMMARY ================= */}
      <div className="space-y-5 lg:sticky lg:top-4">
        <Card>
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Recipients</p>
            <p className="text-3xl font-semibold text-slate-900 dark:text-white tabular-nums mt-1">
              {previewSkeleton && targetMode === 'ALL_MATCHING' ? (
                <Skeleton className="h-9 w-36" />
              ) : (
                <span key={recipientCount} className={cx('inline-block bc-content-in', previewRefreshing && targetMode === 'ALL_MATCHING' ? 'bc-refreshing' : 'bc-settled')}>
                  {nf(recipientCount)}
                </span>
              )}
            </p>

            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">Audience</dt>
                <dd className="text-slate-900 dark:text-slate-100 text-right">{audienceText}</dd>
              </div>
              {targetMode === 'ALL_MATCHING' && (
                <>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500 dark:text-slate-400 flex items-center gap-1"><Globe className="w-3.5 h-3.5" />Region</dt>
                    <dd className="text-slate-900 dark:text-slate-100 text-right">{regionLabel}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500 dark:text-slate-400">Matching accounts</dt>
                    <dd className="text-slate-900 dark:text-slate-100 tabular-nums">{previewSkeleton ? <Skeleton className="h-3.5 w-14 mt-1" /> : nf(preview?.count)}</dd>
                  </div>
                  {(preview?.suppressedCount || 0) > 0 && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-500 dark:text-slate-400">Excluded (unsubscribed / bounced)</dt>
                      <dd className="text-amber-700 dark:text-amber-400 tabular-nums">−{nf(preview?.suppressedCount)}</dd>
                    </div>
                  )}
                </>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">Channels</dt>
                <dd className="text-slate-900 dark:text-slate-100 text-right">{[inApp && 'In-app', sendEmail && 'Email'].filter(Boolean).join(' + ') || '—'}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">Starts</dt>
                <dd className="text-slate-900 dark:text-slate-100 text-right">
                  {scheduleMode === 'IMMEDIATE' ? 'Immediately' : fmtDateTime(new Date(`${scheduleDate}T${scheduleTime || '09:00'}:00`).toISOString()) + ' CT'}
                </dd>
              </div>
            </dl>

            {sendEmail && (previewSkeleton || !settings) && targetMode === 'ALL_MATCHING' && (
              <div className="mt-4 p-3 rounded-xl border border-slate-100 dark:border-slate-800 space-y-2" aria-hidden="true">
                <Skeleton className="h-3 w-44" />
                <Skeleton className="h-2.5 w-full" />
                <Skeleton className="h-2.5 w-2/3" />
              </div>
            )}
            {sendEmail && recipientCount > 0 && settings && !previewSkeleton && (
              <div className="bc-content-in mt-4 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800">
                <p className="text-xs font-medium text-slate-700 dark:text-slate-200">Estimated delivery time ≈ {fmtDuration(etaMinutes)}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                  Sent safely at up to {nf(perHourEff)}/hour and {nf(engine?.usage.dailyCap)}/day
                  {(preview?.backlog || 0) > 0 ? `, after ${nf(preview?.backlog)} emails already queued` : ''}. Change this in Sending limits.
                </p>
              </div>
            )}

            {enginePaused && sendEmail && (
              <div className="bc-reveal mt-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 flex gap-2">
                <TriangleAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="text-xs text-amber-800 dark:text-amber-300">Email sending is paused. The campaign will be queued and start when sending resumes.</p>
              </div>
            )}

            <div className="mt-5 space-y-2">
              <Button variant="primary" size="lg" className="w-full" loading={sending} onClick={requestSend} icon={scheduleMode === 'SCHEDULED' ? <CalendarClock className="w-4 h-4" /> : <Send className="w-4 h-4" />}>
                {scheduleMode === 'SCHEDULED' ? 'Schedule campaign' : previewSkeleton && targetMode === 'ALL_MATCHING' ? 'Send campaign' : `Send to ${nf(recipientCount)} recipient${recipientCount === 1 ? '' : 's'}`}
              </Button>
              <Button className="w-full" loading={testing} onClick={sendTest} icon={<FlaskConical className="w-4 h-4" />}>
                Send a test to my inbox
              </Button>
            </div>
          </div>
        </Card>

        {/* Email preview */}
        <Card>
          <div className="px-5 pt-4 pb-2 flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <Megaphone className="w-3.5 h-3.5" /> Email preview
          </div>
          <div className="px-5 pb-5">
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700 space-y-0.5">
                <p className="text-xs text-slate-500 truncate">From: {senderMailbox}</p>
                <p className="text-sm font-semibold text-slate-900 dark:text-white break-words">
                  [{categoryLabel}] {subject || <span className="text-slate-400 font-normal">Your subject</span>}
                </p>
              </div>
              <div className="px-4 py-3">
                <div className={cx('h-1 w-10 rounded-full mb-3', priority === 'urgent' ? 'bg-red-500' : priority === 'high' ? 'bg-amber-500' : 'bg-blue-600')} />
                <p className="text-xs text-slate-500 mb-2">Hello {targetMode === 'SPECIFIC_USERS' && selectedList[0] ? selectedList[0].fullName : 'Customer name'},</p>
                <p className="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line break-words leading-relaxed max-h-56 overflow-y-auto">
                  {body || <span className="text-slate-400">Your message will appear here.</span>}
                </p>
                <p className="text-xs text-slate-400 mt-3 pt-3 border-t border-slate-100 dark:border-slate-800">Includes a one-click unsubscribe link and plain-text version.</p>
              </div>
            </div>
          </div>
        </Card>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title={scheduleMode === 'SCHEDULED' ? 'Schedule this campaign?' : 'Send this campaign now?'}
        confirmLabel={scheduleMode === 'SCHEDULED' ? 'Schedule' : 'Send now'}
        loading={sending}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={doSend}
        message={
          <div className="space-y-2">
            <p>
              <strong className="text-slate-900 dark:text-white">“{subject}”</strong> will go to <strong className="text-slate-900 dark:text-white">{nf(recipientCount)}</strong> recipient(s) via{' '}
              {[inApp && 'in-app banner', sendEmail && 'email'].filter(Boolean).join(' and ')}.
            </p>
            {sendEmail && recipientCount > 0 && (
              <p className="text-xs text-slate-500">Emails are queued and delivered gradually (≈ {fmtDuration(etaMinutes)}). You can pause or cancel from the Campaigns tab at any time.</p>
            )}
            {repeatCadence !== 'ONCE' && <p className="text-xs text-amber-700 dark:text-amber-400">Repeats {lovs.repeatCadences.find((r) => r.id === repeatCadence)?.label.toLowerCase()} for {durationDays} day(s).</p>}
          </div>
        }
      />
    </div>
  );
}

export default ComposeTab;
