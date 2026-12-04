import React, { useState, useEffect } from 'react';
import {
  Monitor,
  Smartphone,
  Tablet,
  Terminal,
  MapPin,
  Globe,
  Clock,
  LogOut,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Download,
  ShieldCheck,
} from 'lucide-react';
import { apiCall } from '../services/api';

interface ActiveSession {
  sessionId: string;
  isCurrent: boolean;
  createdAt: string;
  expiresAt: string;
  ipAddress: string;
  deviceType: string;
  browser: string;
  os: string;
  deviceLabel: string;
  location: string;
  isp?: string | null;
  method: string;
  isNewDevice?: boolean;
}

interface LoginHistoryItem {
  id: string;
  date: string;
  time: string;
  timestamp: string;
  action: string;
  result: string;
  method: string;
  deviceType: string;
  browser: string;
  os: string;
  deviceLabel: string;
  location: string;
  isp?: string | null;
  ipAddress: string;
  isNewDevice: boolean;
}

function DeviceIcon({ type }: { type: string }) {
  const lower = (type || '').toLowerCase();
  if (lower.includes('mobile')) return <Smartphone className="w-5 h-5" />;
  if (lower.includes('tablet')) return <Tablet className="w-5 h-5" />;
  if (lower.includes('api') || lower.includes('cli')) return <Terminal className="w-5 h-5" />;
  return <Monitor className="w-5 h-5" />;
}

export default function LoginDevicesPanel() {
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [history, setHistory] = useState<LoginHistoryItem[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'SUCCESS' | 'FAILED'>('ALL');
  const [loading, setLoading] = useState<boolean>(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const [sessRes, histRes] = await Promise.all([
        apiCall('/security/sessions'),
        apiCall(`/security/login-history?filter=${filter}&limit=50`),
      ]);
      if (sessRes?.success) setSessions(sessRes.sessions || []);
      if (histRes?.success) setHistory(histRes.history || []);
    } catch (err) {
      console.error('[LoginDevicesPanel] Load error:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [filter]);

  const handleRevokeOne = async (sessionId: string, label: string) => {
    if (!window.confirm(`Sign out "${label}" from your account?`)) return;
    setRevokingId(sessionId);
    setStatusMsg(null);
    try {
      const res = await apiCall(`/security/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
      });
      if (res?.success) {
        setSessions((prev) => prev.filter((s) => s.sessionId !== sessionId));
        setStatusMsg(`Signed out session: ${label}`);
      }
    } catch (err) {
      console.error('[LoginDevicesPanel] Revoke error:', err);
    } finally {
      setRevokingId(null);
    }
  };

  const exportHistoryCsv = () => {
    const headers = ['Date', 'Time', 'Device', 'OS', 'Browser', 'Device_Type', 'Location', 'Public_IP', 'Method', 'Status', 'New_Device'];
    const esc = (v: any) => `"${String(v ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
    const rows = history.map((h) =>
      [
        esc(h.date),
        esc(h.time),
        esc(h.deviceLabel),
        esc(h.os),
        esc(h.browser),
        esc(h.deviceType),
        esc(h.location),
        esc(h.ipAddress),
        esc(h.method),
        esc(h.result),
        esc(h.isNewDevice ? 'YES' : 'NO'),
      ].join(',')
    );
    const csv = `\uFEFF${headers.join(',')}\r\n${rows.join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `login_history_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* 1. WHERE YOU'RE LOGGED IN (ACTIVE DEVICES) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              Where You&apos;re Logged In ({sessions.length} Active Device{sessions.length === 1 ? '' : 's'})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Review devices currently signed in to your account. New unrecognized devices automatically trigger an email alert.
            </p>
          </div>
          <button
            onClick={loadData}
            disabled={loading}
            className="px-3 py-1.5 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 flex items-center gap-1.5 self-start sm:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {statusMsg && (
          <div className="mx-5 mt-4 px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 font-medium">
            {statusMsg}
          </div>
        )}

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {loading && sessions.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">Loading active device sessions...</div>
          ) : sessions.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No active sessions found.</div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.sessionId}
                className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
              >
                <div className="flex items-start gap-3.5">
                  <div
                    className={`p-2.5 rounded-xl shrink-0 ${
                      s.isCurrent
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-400'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    <DeviceIcon type={s.deviceType} />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-900 dark:text-white">{s.deviceLabel}</span>
                      {s.isCurrent && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/80 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                          Current Device
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {s.method}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-xs text-slate-500 dark:text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-slate-400" />
                        {s.location}
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Globe className="w-3.5 h-3.5 text-slate-400" />
                        {s.ipAddress}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        Signed in {new Date(s.createdAt).toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>

                {!s.isCurrent && (
                  <button
                    onClick={() => handleRevokeOne(s.sessionId, s.deviceLabel)}
                    disabled={revokingId === s.sessionId}
                    className="px-3 py-1.5 text-xs font-semibold rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/70 disabled:opacity-50 flex items-center gap-1.5 self-start sm:self-auto"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    {revokingId === s.sessionId ? 'Signing out...' : 'Sign Out'}
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* 2. LOGIN HISTORY (WHO LOGGED IN, FROM WHERE & WHICH DEVICE) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Account Sign-In &amp; Device History
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Complete record of successful and failed login attempts with Date, Time, Device, Location, and Public IP.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(['ALL', 'SUCCESS', 'FAILED'] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  filter === f
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                }`}
              >
                {f === 'ALL' ? 'All Logins' : f === 'SUCCESS' ? 'Successful' : 'Failed Attempts'}
              </button>
            ))}
            <button
              onClick={exportHistoryCsv}
              disabled={history.length === 0}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Time</th>
                <th className="py-3 px-4">Device &amp; Browser</th>
                <th className="py-3 px-4">Location</th>
                <th className="py-3 px-4">Public IP</th>
                <th className="py-3 px-4">Method</th>
                <th className="py-3 px-4">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {history.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    No login events recorded for this filter yet.
                  </td>
                </tr>
              ) : (
                history.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-mono whitespace-nowrap text-slate-700 dark:text-slate-300">{h.date}</td>
                    <td className="py-3 px-4 font-mono whitespace-nowrap text-slate-500 dark:text-slate-400">{h.time}</td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">{h.deviceLabel}</span>
                        {h.isNewDevice && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                            <AlertTriangle className="w-2.5 h-2.5" /> New Device
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">{h.deviceType}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-slate-400" />
                        {h.location}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {h.ipAddress}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium">
                        {h.method}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {h.result === 'FAILED' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 font-semibold text-[11px]">
                          <XCircle className="w-3 h-3" /> FAILED
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-semibold text-[11px]">
                          <CheckCircle2 className="w-3 h-3" /> SUCCESS
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
