import React, { useState, useEffect, useCallback } from 'react';
import {
  Mail,
  Send,
  Globe,
  MapPin,
  Users,
  Calendar,
  Search,
  RefreshCw,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  Filter,
  Loader2,
} from 'lucide-react';
import { apiCall } from '../services/api';
import { useToast } from './Toast';
import {
  ModernCountrySelect,
  ModernStateSelect,
  type CountryOption,
  type GeoItem,
} from './ModernFormControls';

interface RecipientUser {
  userId: number;
  email: string;
  fullName: string;
  country?: string | null;
  state?: string | null;
  city?: string | null;
}

interface BroadcastLovs {
  categories: { id: string; label: string }[];
  priorities: { id: string; label: string }[];
  senderMailboxes: { id: string; label: string }[];
  audiences: { id: string; label: string; desc: string }[];
  repeatCadences: { id: string; label: string }[];
  durationPresets: number[];
  retentionMonths: number;
}

const DEFAULT_LOVS: BroadcastLovs = {
  categories: [
    { id: 'GENERAL', label: 'General Announcement' },
    { id: 'MAINTENANCE', label: 'Scheduled Maintenance' },
    { id: 'SECURITY', label: 'Security Advisory' },
    { id: 'BILLING_PROMO', label: 'Billing & Promotions' },
    { id: 'FEATURE_RELEASE', label: 'New Feature Release' },
    { id: 'REGIONAL_NOTICE', label: 'Regional / Local Notice' },
  ],
  priorities: [
    { id: 'normal', label: 'Normal (Standard Notification)' },
    { id: 'high', label: 'High Priority (Urgent Notice)' },
    { id: 'urgent', label: 'Critical / Urgent Advisory' },
  ],
  senderMailboxes: [
    { id: 'alerts@atechconsult.com', label: 'ATC Alerts (alerts@atechconsult.com)' },
    { id: 'billing@atechconsult.com', label: 'ATC Billing (billing@atechconsult.com)' },
    { id: 'customer-support@atechconsult.com', label: 'ATC Support (customer-support@atechconsult.com)' },
    { id: 'no-reply@atechconsult.com', label: 'ATC No-Reply (no-reply@atechconsult.com)' },
  ],
  audiences: [
    { id: 'ALL_USERS', label: 'All Users', desc: 'All active portal accounts' },
    { id: 'ACTIVE_VPS_USERS', label: 'Active VPS Owners', desc: 'Tenants with deployed VMs' },
    { id: 'SERVICE_PROVIDERS', label: 'Service Providers', desc: 'Resellers and B2B partners' },
    { id: 'UNPAID_INVOICES', label: 'Pending Invoices', desc: 'Customers with unpaid invoices' },
  ],
  repeatCadences: [
    { id: 'ONCE', label: 'One-Time Send' },
    { id: 'DAILY', label: 'Daily Reminder (for duration days)' },
    { id: 'EVERY_2_DAYS', label: 'Every 2 Days (for duration days)' },
    { id: 'WEEKLY', label: 'Weekly Reminder (for duration days)' },
  ],
  durationPresets: [1, 3, 7, 14, 30],
  retentionMonths: 8,
};

function formatDateTimeUS(dt?: string | null) {
  if (!dt) return '—';
  const d = new Date(dt);
  if (isNaN(d.getTime())) return String(dt);
  return `${new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(d)} (US Central)`;
}

function formatDateOnlyUS(dt?: string | null) {
  if (!dt) return '—';
  const d = new Date(dt);
  if (isNaN(d.getTime())) return String(dt);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(d);
}

function formatAudienceLabel(targetMode?: string | null, targetAudience?: string | null) {
  const mode = String(targetMode || '').toUpperCase();
  const aud = String(targetAudience || '').toUpperCase();
  if (mode === 'SPECIFIC_USERS' || aud === 'SPECIFIC_USERS') return 'Specific Users (Manual Selection)';
  if (aud === 'ACTIVE_VPS_USERS' || aud === 'VPS_OWNERS') return 'Active VPS Owners Only';
  if (aud === 'SERVICE_PROVIDERS') return 'Service Providers Only';
  if (aud === 'UNPAID_INVOICES' || aud === 'UNPAID') return 'Pending Invoices Only';
  if (aud === 'TRANSACTIONAL' || mode === 'TRANSACTIONAL') return 'Transactional / Automated';
  return 'All Users';
}

export const AdminNotificationCenter: React.FC = () => {
  const { toast } = useToast();

  // LOVs & Geo Data
  const [lovs, setLovs] = useState<BroadcastLovs>(DEFAULT_LOVS);
  const [countries, setCountries] = useState<CountryOption[]>([]);
  const [loadingCountries, setLoadingCountries] = useState(true);
  const [provinces, setProvinces] = useState<GeoItem[]>([]);
  const [loadingProvinces, setLoadingProvinces] = useState(false);

  // Composer State
  const [selectedCountryCode, setSelectedCountryCode] = useState('ALL');
  const [selectedCountryName, setSelectedCountryName] = useState('All Countries (Global)');
  const [selectedStateName, setSelectedStateName] = useState('All States / Provinces');
  const [targetMode, setTargetMode] = useState<'ALL_MATCHING' | 'SPECIFIC_USERS'>('ALL_MATCHING');
  const [targetAudience, setTargetAudience] = useState('ALL_USERS');
  const [matchingUsers, setMatchingUsers] = useState<RecipientUser[]>([]);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [selectedUserIds, setSelectedUserIds] = useState<number[]>([]);
  const [selectedUsersMap, setSelectedUsersMap] = useState<Record<number, RecipientUser>>({});

  const [category, setCategory] = useState('GENERAL');
  const [priority, setPriority] = useState<'normal' | 'high' | 'urgent'>('normal');
  const [senderMailbox, setSenderMailbox] = useState('alerts@atechconsult.com');
  const [inApp, setInApp] = useState(true);
  const [sendEmail, setSendEmail] = useState(true);

  const [scheduleMode, setScheduleMode] = useState<'IMMEDIATE' | 'SCHEDULED'>('IMMEDIATE');
  const [scheduleDate, setScheduleDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [scheduleTime, setScheduleTime] = useState('09:00');
  const [durationDays, setDurationDays] = useState<number>(7);
  const [repeatCadence, setRepeatCadence] = useState('ONCE');

  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [activeJob, setActiveJob] = useState<any | null>(null);

  // History & 8-Month Audit Logs
  const [rightTab, setRightTab] = useState<'campaigns' | 'audit_logs'>('campaigns');
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditStatusFilter, setAuditStatusFilter] = useState('ALL');
  const [auditCategoryFilter, setAuditCategoryFilter] = useState('ALL');

  // Load LOVs + Countries on mount
  useEffect(() => {
    apiCall('/admin/broadcasts/lovs')
      .then((res) => {
        if (res?.lovs) setLovs(res.lovs);
      })
      .catch(() => {});

    setLoadingCountries(true);
    apiCall('/geo/countries')
      .then((res) => {
        if (res?.countries) {
          const globalOption: CountryOption = {
            id: 0,
            code: 'ALL',
            name: 'All Countries (Global)',
            flag: '🌐',
            dialCode: '',
          };
          setCountries([globalOption, ...res.countries]);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingCountries(false));
  }, []);

  // Fetch Provinces when Country changes
  useEffect(() => {
    if (!selectedCountryCode || selectedCountryCode === 'ALL') {
      setProvinces([{ id: 'ALL', name: 'All States / Provinces', code: 'ALL' }]);
      setSelectedStateName('All States / Provinces');
      return;
    }
    setLoadingProvinces(true);
    apiCall(`/geo/provinces?countryCode=${encodeURIComponent(selectedCountryCode)}`)
      .then((res) => {
        const list: GeoItem[] = res?.provinces || [];
        setProvinces([{ id: 'ALL', name: 'All States / Provinces', code: 'ALL' }, ...list]);
      })
      .catch(() => setProvinces([{ id: 'ALL', name: 'All States / Provinces', code: 'ALL' }]))
      .finally(() => setLoadingProvinces(false));
  }, [selectedCountryCode]);

  const isAllCountries = selectedCountryCode === 'ALL' || selectedCountryName.startsWith('All Countries');
  const isAllStates = !selectedStateName || selectedStateName === 'ALL' || selectedStateName.startsWith('All States');

  // Preview matching recipients whenever Country, State, or Audience changes
  const fetchMatchingRecipients = useCallback(async () => {
    setLoadingRecipients(true);
    try {
      const res = await apiCall('/admin/broadcasts/preview-recipients', {
        method: 'POST',
        body: JSON.stringify({
          targetMode,
          targetAudience,
          country: isAllCountries ? '' : selectedCountryName,
          state: isAllStates ? '' : selectedStateName,
          search: userSearch,
          ignoreGeoOnSearch: targetMode === 'SPECIFIC_USERS' && userSearch.trim().length > 0,
        }),
      });
      if (res?.success) {
        setMatchingUsers(res.users || []);
      }
    } catch {
      setMatchingUsers([]);
    } finally {
      setLoadingRecipients(false);
    }
  }, [targetMode, targetAudience, isAllCountries, selectedCountryName, isAllStates, selectedStateName, userSearch]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchMatchingRecipients();
    }, 200);
    return () => clearTimeout(timer);
  }, [fetchMatchingRecipients]);

  const fetchCampaigns = useCallback(async () => {
    try {
      const res = await apiCall('/admin/broadcasts/history');
      if (res?.success) setCampaigns(res.history || []);
    } catch {}
  }, []);

  const fetchAuditLogs = useCallback(async () => {
    setAuditLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (auditSearch.trim()) qs.set('search', auditSearch.trim());
      if (auditStatusFilter !== 'ALL') qs.set('status', auditStatusFilter);
      if (auditCategoryFilter !== 'ALL') qs.set('category', auditCategoryFilter);
      const res = await apiCall(`/admin/broadcasts/email-logs?${qs.toString()}`);
      if (res?.success) {
        setAuditLogs(res.logs || []);
        setAuditTotal(res.total || 0);
      }
    } catch {
      setAuditLogs([]);
    } finally {
      setAuditLoading(false);
    }
  }, [auditSearch, auditStatusFilter, auditCategoryFilter]);

  useEffect(() => {
    fetchCampaigns();
    fetchAuditLogs();
  }, [fetchCampaigns, fetchAuditLogs]);

  // Poll live active broadcast job
  useEffect(() => {
    if (!activeJob || ['COMPLETED', 'FAILED', 'SCHEDULED', 'ACTIVE_RECURRING'].includes(activeJob.status)) return;
    const interval = setInterval(async () => {
      try {
        const res = await apiCall(`/admin/broadcasts/job/${activeJob.jobId}`);
        if (res?.job) {
          setActiveJob(res.job);
          if (['COMPLETED', 'ACTIVE_RECURRING', 'FAILED'].includes(res.job.status)) {
            toast.success(`Broadcast finished! Delivered to ${res.job.sentCount} customer(s).`);
            fetchCampaigns();
            fetchAuditLogs();
          }
        }
      } catch {}
    }, 2000);
    return () => clearInterval(interval);
  }, [activeJob?.jobId, activeJob?.status, fetchCampaigns, fetchAuditLogs, toast]);

  const toggleUserSelection = (u: RecipientUser) => {
    setSelectedUserIds((prev) => {
      const exists = prev.includes(u.userId);
      if (exists) {
        return prev.filter((id) => id !== u.userId);
      }
      return [...prev, u.userId];
    });
    setSelectedUsersMap((prev) => ({ ...prev, [u.userId]: u }));
  };

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subject.trim() || !body.trim()) {
      toast.error('Please enter both subject and message body.');
      return;
    }
    if (!inApp && !sendEmail) {
      toast.error('Select at least one delivery channel (In-App or Email).');
      return;
    }
    if (targetMode === 'SPECIFIC_USERS' && selectedUserIds.length === 0) {
      toast.error('Please select at least one specific customer to notify.');
      return;
    }

    let scheduledAtIso: string | null = null;
    if (scheduleMode === 'SCHEDULED') {
      const combined = new Date(`${scheduleDate}T${scheduleTime || '09:00'}:00`);
      if (isNaN(combined.getTime()) || combined.getTime() <= Date.now()) {
        toast.error('Please select a future date & time for scheduled dispatch.');
        return;
      }
      scheduledAtIso = combined.toISOString();
    }

    try {
      setSending(true);
      const res = await apiCall('/admin/broadcasts/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          title: subject.trim(),
          message: body.trim(),
          category,
          priority,
          senderMailbox,
          targetMode,
          targetAudience,
          country: isAllCountries ? '' : selectedCountryName,
          state: isAllStates ? '' : selectedStateName,
          specificUserIds: targetMode === 'SPECIFIC_USERS' ? selectedUserIds : [],
          channels: { inApp, email: sendEmail },
          scheduleMode,
          scheduledAt: scheduledAtIso,
          durationDays,
          repeatCadence,
        }),
      });

      if (res?.success && res?.job) {
        setActiveJob(res.job);
        toast.success(res.message || 'Notification campaign launched!');
        setSubject('');
        setBody('');
        setSelectedUserIds([]);
        fetchCampaigns();
        fetchAuditLogs();
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to launch notification campaign.');
    } finally {
      setSending(false);
    }
  };

  const effectiveRecipientCount =
    targetMode === 'SPECIFIC_USERS' ? selectedUserIds.length : matchingUsers.length;

  return (
    <div className="space-y-6">
      {/* 8-Month Audit Retention Policy Banner */}
      <div className="p-4 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-extrabold text-emerald-950 dark:text-emerald-200">
              8-Month Customer Email Audit Retention Active
            </p>
            <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
              Every notification email sent to every customer is persisted in MS SQL for <strong>{lovs.retentionMonths} months</strong> with delivery status, timestamp, country/state, and sender mailbox.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setRightTab('audit_logs');
            fetchAuditLogs();
          }}
          className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0 cursor-pointer transition-colors"
        >
          View 8-Month Audit Log ({auditTotal})
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* LEFT: Notification Email Composer */}
        <div className="xl:col-span-7 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
            <h3 className="font-bold text-slate-900 dark:text-white text-base font-poppins flex items-center gap-2">
              <Mail className="w-4 h-4 text-blue-600" /> Targeted Notification Email Composer
            </h3>
            <span className="px-2.5 py-1 rounded-full bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[11px] font-bold border border-blue-200 dark:border-blue-800">
              {loadingRecipients ? 'Counting...' : `${effectiveRecipientCount} Recipient${effectiveRecipientCount === 1 ? '' : 's'}`}
            </span>
          </div>

          <form onSubmit={handleDispatch} className="space-y-5">
            {/* 1. GEOGRAPHIC TARGETING: COUNTRY -> STATE LOVs (Hide State when All Countries selected) */}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/80 space-y-3">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-blue-600" /> 1. Geographic Targeting {isAllCountries ? '(Global — All Countries)' : '(Country → State / Province)'}
              </div>
              <div className={`grid grid-cols-1 ${isAllCountries ? '' : 'sm:grid-cols-2'} gap-3`}>
                <ModernCountrySelect
                  label="Country / Region (LOV)"
                  countries={countries}
                  selectedCode={selectedCountryCode}
                  loading={loadingCountries}
                  onSelect={(c) => {
                    setSelectedCountryCode(c.code);
                    setSelectedCountryName(c.name);
                    setSelectedStateName('All States / Provinces');
                    if (targetMode !== 'SPECIFIC_USERS') {
                      setSelectedUserIds([]);
                    }
                  }}
                />

                {!isAllCountries && (
                  <ModernStateSelect
                    label="State / Province (LOV)"
                    states={provinces}
                    selectedState={selectedStateName}
                    loading={loadingProvinces}
                    placeholder="Search or select state..."
                    onSelect={(name) => {
                      setSelectedStateName(name || 'All States / Provinces');
                      if (targetMode !== 'SPECIFIC_USERS') {
                        setSelectedUserIds([]);
                      }
                    }}
                  />
                )}
              </div>
            </div>

            {/* 2. RECIPIENT MODE: ALL MATCHING USERS vs SPECIFIC USERS */}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/80 space-y-3">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-blue-600" /> 2. Recipient Selection (All Users vs Specific Users)
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTargetMode('ALL_MATCHING')}
                  className={`p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                    targetMode === 'ALL_MATCHING'
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  All Matching Users ({matchingUsers.length})
                </button>
                <button
                  type="button"
                  onClick={() => setTargetMode('SPECIFIC_USERS')}
                  className={`p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                    targetMode === 'SPECIFIC_USERS'
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Specific Users ({selectedUserIds.length} selected)
                </button>
              </div>

              {targetMode === 'ALL_MATCHING' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {lovs.audiences.map((aud) => (
                    <label
                      key={aud.id}
                      className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs cursor-pointer transition-all ${
                        targetAudience === aud.id
                          ? 'border-blue-600 bg-white dark:bg-slate-900 text-blue-900 dark:text-blue-100'
                          : 'border-slate-200 dark:border-slate-700 bg-white/60 dark:bg-slate-900/50 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <input
                        type="radio"
                        name="notifAudience"
                        checked={targetAudience === aud.id}
                        onChange={() => setTargetAudience(aud.id)}
                        className="mt-0.5 text-blue-600"
                      />
                      <div>
                        <span className="font-bold block text-slate-900 dark:text-white">{aud.label}</span>
                        <span className="text-[10px] text-slate-500">{aud.desc}</span>
                      </div>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={userSearch}
                        onChange={(e) => setUserSearch(e.target.value)}
                        placeholder="Search users by name, email, or city..."
                        className="w-full pl-8 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const mapCopy = { ...selectedUsersMap };
                        matchingUsers.forEach((u) => {
                          mapCopy[u.userId] = u;
                        });
                        setSelectedUsersMap(mapCopy);
                        setSelectedUserIds((prev) => Array.from(new Set([...prev, ...matchingUsers.map((u) => u.userId)])));
                      }}
                      className="px-2.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedUserIds([])}
                      className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-500 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>

                  {selectedUserIds.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {selectedUserIds.map((uid) => {
                        const u = selectedUsersMap[uid];
                        return (
                          <span
                            key={uid}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200 text-[10px] font-bold"
                          >
                            {u ? `${u.fullName} (${u.email})` : `User #${uid}`}
                            <button
                              type="button"
                              onClick={() => setSelectedUserIds((prev) => prev.filter((id) => id !== uid))}
                              className="hover:text-red-600 ml-0.5 cursor-pointer"
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
                    {loadingRecipients ? (
                      <div className="p-4 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading users...
                      </div>
                    ) : matchingUsers.length === 0 ? (
                      <div className="p-4 text-center text-xs text-slate-400">
                        {userSearch.trim()
                          ? `No active user found matching "${userSearch.trim()}".`
                          : 'No users in this region yet. Type an email or name above to search all customers.'}
                      </div>
                    ) : (
                      matchingUsers.map((u) => (
                        <label
                          key={u.userId}
                          className="flex items-center justify-between px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer text-xs"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={selectedUserIds.includes(u.userId)}
                              onChange={() => toggleUserSelection(u)}
                              className="rounded text-blue-600"
                            />
                            <div className="truncate">
                              <span className="font-bold text-slate-900 dark:text-white">{u.fullName}</span>
                              <span className="text-slate-500 ml-1.5 text-[11px]">{u.email}</span>
                            </div>
                          </div>
                          {(u.country || u.state) && (
                            <span className="text-[10px] text-slate-400 shrink-0 ml-2 flex items-center gap-0.5">
                              <MapPin className="w-3 h-3" />
                              {[u.state, u.country].filter(Boolean).join(', ')}
                            </span>
                          )}
                        </label>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 3. LOVs: CATEGORY, PRIORITY, SENDER MAILBOX */}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/80 space-y-3">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5 text-blue-600" /> 3. Notification Classification &amp; Sender (LOVs)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                    Category (LOV)
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    {lovs.categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                    Priority (LOV)
                  </label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as any)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    {lovs.priorities.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                    Sender Mailbox (From)
                  </label>
                  <select
                    value={senderMailbox}
                    onChange={(e) => setSenderMailbox(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    {lovs.senderMailboxes.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* 4. SCHEDULE DATE & TIME + DURATION (FOR HOW MANY DAYS) + REPEAT CADENCE */}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/80 space-y-3">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-blue-600" /> 3. Date, Time &amp; Duration Settings
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setScheduleMode('IMMEDIATE')}
                  className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer ${
                    scheduleMode === 'IMMEDIATE'
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600'
                  }`}
                >
                  ⚡ Send Immediately
                </button>
                <button
                  type="button"
                  onClick={() => setScheduleMode('SCHEDULED')}
                  className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer ${
                    scheduleMode === 'SCHEDULED'
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600'
                  }`}
                >
                  🗓️ Schedule Date &amp; Time
                </button>
              </div>

              {scheduleMode === 'SCHEDULED' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                      Dispatch Date
                    </label>
                    <input
                      type="date"
                      value={scheduleDate}
                      onChange={(e) => setScheduleDate(e.target.value)}
                      className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                      Dispatch Time
                    </label>
                    <input
                      type="time"
                      value={scheduleTime}
                      onChange={(e) => setScheduleTime(e.target.value)}
                      className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                    Active Duration (For How Many Days)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={durationDays}
                      onChange={(e) => setDurationDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))}
                      className="w-20 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-900 dark:text-white"
                    />
                    <div className="flex items-center gap-1 flex-wrap">
                      {lovs.durationPresets.map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => setDurationDays(d)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer ${
                            durationDays === d
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white dark:bg-slate-900 text-slate-600 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {d}d
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                    Repeat Cadence (LOV)
                  </label>
                  <select
                    value={repeatCadence}
                    onChange={(e) => setRepeatCadence(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    {lovs.repeatCadences.map((r) => (
                      <option key={r.id} value={r.id}>{r.label}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Delivery Channels */}
            <div className="flex items-center gap-6 p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                <input type="checkbox" checked={inApp} onChange={(e) => setInApp(e.target.checked)} className="rounded text-blue-600" />
                <span>In-App Banner</span>
              </label>
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} className="rounded text-blue-600" />
                <span>Email Dispatch (Logged 8 Months)</span>
              </label>
            </div>

            {/* Subject & Message */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                Notification Subject
              </label>
              <input
                type="text"
                placeholder="e.g. Scheduled Network Maintenance — US Central Cluster"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                required
                className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                Message Body
              </label>
              <textarea
                rows={4}
                placeholder="Enter complete announcement details, schedule window, and customer guidance..."
                value={body}
                onChange={(e) => setBody(e.target.value)}
                required
                className="w-full p-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white leading-relaxed resize-none"
              />
            </div>

            <button
              type="submit"
              disabled={sending}
              className="w-full py-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-md shadow-blue-500/20 transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <Send className={`w-4 h-4 ${sending ? 'animate-spin' : ''}`} />
              <span>
                {sending
                  ? 'Submitting Campaign...'
                  : scheduleMode === 'SCHEDULED'
                  ? `Schedule Notification (${effectiveRecipientCount} Recipients • ${durationDays}d)`
                  : `Send Notification Now (${effectiveRecipientCount} Recipients • ${durationDays}d)`}
              </span>
            </button>
          </form>
        </div>

        {/* RIGHT: Live Tracker + Persistent Campaigns + 8-Month Customer Email Audit Log */}
        <div className="xl:col-span-5 space-y-5">
          {activeJob && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-blue-300 dark:border-blue-800 p-5 shadow-md space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-blue-600">Live Campaign Status</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-700">
                  {activeJob.status}
                </span>
              </div>
              <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">{activeJob.title}</h4>
              <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2 overflow-hidden">
                <div
                  className="bg-blue-600 h-2 rounded-full transition-all duration-500"
                  style={{
                    width: `${
                      activeJob.totalRecipients > 0
                        ? Math.round((activeJob.sentCount / activeJob.totalRecipients) * 100)
                        : 100
                    }%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>Delivered {activeJob.sentCount} of {activeJob.totalRecipients}</span>
                <span>Duration: {activeJob.durationDays}d • {activeJob.repeatCadence}</span>
              </div>
            </div>
          )}

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRightTab('campaigns')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    rightTab === 'campaigns'
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Campaigns ({campaigns.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRightTab('audit_logs');
                    fetchAuditLogs();
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    rightTab === 'audit_logs'
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  8-Month Email Logs ({auditTotal})
                </button>
              </div>
              <button
                type="button"
                onClick={() => (rightTab === 'campaigns' ? fetchCampaigns() : fetchAuditLogs())}
                className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                title="Refresh"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            {rightTab === 'campaigns' ? (
              <div className="space-y-4 max-h-[760px] overflow-y-auto pr-1">
                {campaigns.map((item) => (
                  <div
                    key={item.id}
                    className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200/80 dark:border-slate-700 space-y-3"
                  >
                    {/* Title + Status */}
                    <div className="flex items-start justify-between gap-2 border-b border-slate-200/70 dark:border-slate-700 pb-2.5">
                      <div className="min-w-0">
                        <span className="font-extrabold text-sm text-slate-900 dark:text-white block">
                          {item.title}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          Campaign ID: {item.id}
                        </span>
                      </div>
                      <span
                        className={`text-[10px] px-2.5 py-0.5 rounded-full font-bold shrink-0 ${
                          item.status === 'COMPLETED'
                            ? 'bg-emerald-100 text-emerald-700'
                            : item.status === 'SCHEDULED'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-blue-100 text-blue-700'
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>

                    {/* Structured Target & Audit Metadata */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] bg-white dark:bg-slate-900 p-3 rounded-lg border border-slate-200/70 dark:border-slate-800">
                      <div>
                        <span className="text-slate-400 font-semibold block text-[10px] uppercase">Sent To (Audience Option)</span>
                        <span className="font-bold text-blue-700 dark:text-blue-300">
                          {formatAudienceLabel(item.targetMode, item.targetAudience)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 font-semibold block text-[10px] uppercase">Region</span>
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          {item.country ? `${item.country}${item.state ? ` • ${item.state}` : ''}` : 'All Countries (Global)'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 font-semibold block text-[10px] uppercase">From (Mailbox / Admin)</span>
                        <span className="font-semibold text-slate-700 dark:text-slate-300 break-all">
                          {item.senderMailbox || 'alerts@atechconsult.com'}
                        </span>
                        {item.createdBy && (
                          <span className="block text-[10px] text-slate-400">By: {item.createdBy}</span>
                        )}
                      </div>
                      <div>
                        <span className="text-slate-400 font-semibold block text-[10px] uppercase">Category / Duration</span>
                        <span className="font-semibold text-slate-700 dark:text-slate-300">
                          {item.category || 'GENERAL'} • {item.durationDays || 1}d ({item.repeatCadence || 'ONCE'})
                        </span>
                      </div>
                      <div className="sm:col-span-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                        <span className="text-slate-400 font-semibold block text-[10px] uppercase">Sent Date &amp; Time</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {formatDateTimeUS(item.scheduledAt || item.startedAt)}
                        </span>
                      </div>
                    </div>

                    {/* Complete Full Message Content (No Truncation) */}
                    <div className="bg-white dark:bg-slate-900 p-3 rounded-lg border border-slate-200/70 dark:border-slate-800">
                      <span className="text-[10px] font-bold uppercase text-slate-400 block mb-1">Full Email Content</span>
                      <p className="text-xs text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                        {item.message}
                      </p>
                    </div>

                    {/* Confirmation & 8-Month Retention Footer */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] pt-1">
                      <span className="font-bold text-emerald-700 dark:text-emerald-400">
                        ✓ Delivery Confirmed: {item.sentCount || 0} / {item.totalRecipients || 0} Sent
                        {Number(item.failedCount || 0) > 0 ? ` (${item.failedCount} Failed)` : ''}
                      </span>
                      <span className="text-slate-400">
                        Retained until: <strong className="text-slate-600 dark:text-slate-300">{formatDateOnlyUS(item.retainUntil)}</strong>
                      </span>
                    </div>
                  </div>
                ))}
                {campaigns.length === 0 && (
                  <p className="text-center py-8 text-xs text-slate-400">
                    No notification campaigns dispatched in the last 8 months.
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {/* Audit Log Filters */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="relative sm:col-span-1">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                      placeholder="Email / subject..."
                      className="w-full pl-8 pr-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-[11px]"
                    />
                  </div>
                  <select
                    value={auditStatusFilter}
                    onChange={(e) => setAuditStatusFilter(e.target.value)}
                    className="px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-[11px] font-semibold"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="SENT">✓ SENT</option>
                    <option value="FAILED">✕ FAILED</option>
                  </select>
                  <select
                    value={auditCategoryFilter}
                    onChange={(e) => setAuditCategoryFilter(e.target.value)}
                    className="px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-[11px] font-semibold"
                  >
                    <option value="ALL">All Categories</option>
                    <option value="TRANSACTIONAL">Transactional (System)</option>
                    {lovs.categories.map((c) => (
                      <option key={c.id} value={c.id}>{c.label}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-3 max-h-[680px] overflow-y-auto pr-1">
                  {auditLoading ? (
                    <div className="py-8 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" /> Loading 8-month audit records...
                    </div>
                  ) : auditLogs.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-400 flex flex-col items-center gap-1">
                      <Filter className="w-4 h-4 text-slate-300" />
                      <span>No customer email records match this filter.</span>
                    </div>
                  ) : (
                    auditLogs.map((log) => (
                      <div
                        key={log.logId}
                        className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 text-[11px] space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-extrabold text-slate-900 dark:text-white">
                              To: {log.recipientName || log.recipientEmail}
                              {log.userId ? (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-[10px] font-mono text-slate-700 dark:text-slate-300">
                                  User #{log.userId}
                                </span>
                              ) : null}
                            </div>
                            <div className="text-slate-500 font-mono text-[10px] break-all">{log.recipientEmail}</div>
                          </div>
                          {log.status === 'SENT' ? (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full shrink-0">
                              <CheckCircle2 className="w-3 h-3" /> CONFIRMED SENT
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-red-700 bg-red-100 px-2 py-0.5 rounded-full shrink-0">
                              <XCircle className="w-3 h-3" /> FAILED
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200/70 dark:border-slate-800 text-[10px]">
                          <div><span className="text-slate-400 font-bold">From:</span> <span className="font-mono text-slate-700 dark:text-slate-300">{log.senderMailbox}</span></div>
                          <div><span className="text-slate-400 font-bold">Sent By:</span> <span className="text-slate-700 dark:text-slate-300">{log.sentBy || 'system'}</span></div>
                          <div><span className="text-slate-400 font-bold">Audience:</span> <span className="font-semibold text-blue-700 dark:text-blue-300">{formatAudienceLabel(log.targetMode, log.targetAudience || log.category)}</span></div>
                          <div><span className="text-slate-400 font-bold">Region:</span> <span className="text-slate-700 dark:text-slate-300">{[log.state, log.country].filter(Boolean).join(', ') || 'All Countries (Global)'}</span></div>
                          <div className="sm:col-span-2"><span className="text-slate-400 font-bold">Sent Timestamp:</span> <span className="font-semibold text-slate-800 dark:text-slate-200">{formatDateTimeUS(log.sentAt)}</span></div>
                          {log.messageId && (
                            <div className="sm:col-span-2 truncate"><span className="text-slate-400 font-bold">SMTP Ref:</span> <span className="font-mono text-slate-500">{log.messageId}</span></div>
                          )}
                        </div>

                        <div className="bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200/70 dark:border-slate-800 space-y-1">
                          <div className="font-bold text-slate-900 dark:text-white text-xs">{log.subject}</div>
                          {log.bodyText && (
                            <p className="text-[11px] text-slate-600 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                              {log.bodyText}
                            </p>
                          )}
                          {log.errorMessage && (
                            <p className="text-[10px] text-red-600 font-mono">Error: {log.errorMessage}</p>
                          )}
                        </div>

                        <div className="flex items-center justify-between text-[10px] text-slate-400">
                          <span>Log ID: #{log.logId} • {log.category}</span>
                          <span>Retained until: <strong className="text-slate-600 dark:text-slate-300">{formatDateOnlyUS(log.retainUntil)}</strong></span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminNotificationCenter;
