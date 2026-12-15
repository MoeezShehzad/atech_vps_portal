import React, { useState, useEffect } from 'react';
import {
  HardDrive,
  Search,
  Download,
  RefreshCw,
  Globe,
  ShieldAlert,
  FileSpreadsheet,
  Server,
} from 'lucide-react';
import { apiCall } from '../services/api';

export default function AdminForensicLogsPanel() {
  const [diskHealth, setDiskHealth] = useState<any>(null);
  const [vmQuery, setVmQuery] = useState<string>('');
  const [category, setCategory] = useState<string>('all');
  const [includeHostEvents, setIncludeHostEvents] = useState<boolean>(false);
  const [vmLogs, setVmLogs] = useState<any[]>([]);
  const [hostEvents, setHostEvents] = useState<any[]>([]);
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);

  const [ipQuery, setIpQuery] = useState<string>('');
  const [ipResult, setIpResult] = useState<any>(null);
  const [loadingIp, setLoadingIp] = useState<boolean>(false);

  const loadDiskHealth = async (fresh = false) => {
    try {
      const res = await apiCall(`/admin/logs/disk-health?fresh=${fresh ? 'true' : 'false'}`);
      if (res && res.success) setDiskHealth(res);
    } catch (_) {}
  };

  useEffect(() => {
    loadDiskHealth(false);
  }, []);

  const searchVmLogs = async () => {
    if (!vmQuery.trim()) return;
    setLoadingLogs(true);
    try {
      const qs = new URLSearchParams({
        category,
        includeArchived: 'true',
        includeHostEvents: includeHostEvents ? 'true' : 'false',
        limit: '200',
      });
      const res = await apiCall(`/admin/vms/${encodeURIComponent(vmQuery.trim())}/logs?${qs.toString()}`);
      if (res && res.success) {
        setVmLogs(res.logs || []);
        setHostEvents(res.hostEvents || []);
      }
    } catch (err) {
      console.error('[AdminForensicLogs] Error:', err);
    } finally {
      setLoadingLogs(false);
    }
  };

  const searchIp = async () => {
    if (!ipQuery.trim()) return;
    setLoadingIp(true);
    try {
      const res = await apiCall(`/admin/logs/ip-lookup?ip=${encodeURIComponent(ipQuery.trim())}`);
      if (res && res.success) setIpResult(res);
    } catch (err) {
      console.error('[AdminIpLookup] Error:', err);
    } finally {
      setLoadingIp(false);
    }
  };

  const exportCsv = () => {
    if (vmLogs.length === 0) return;
    const headers = ['Date', 'Time', 'UTC_Timestamp', 'VM_Name', 'Category', 'Role', 'Actor', 'Public_IP', 'Action', 'Status', 'Archived', 'Details'];
    const esc = (v: any) => `"${String(v ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
    const rows = vmLogs.map((r) => {
      const d = new Date(r.timestamp || Date.now());
      const date = r.date || d.toISOString().slice(0, 10);
      const time = r.time || d.toTimeString().slice(0, 8);
      const details = typeof r.details === 'object' ? JSON.stringify(r.details) : (r.details || '');
      return [
        esc(date),
        esc(time),
        esc(r.timestamp),
        esc(r.vmName || vmQuery),
        esc(r.category || 'activity'),
        esc(r.actorRole || 'SYSTEM'),
        esc(r.actor || 'system'),
        esc(r.actorIp || 'N/A'),
        esc(r.action),
        esc(r.status || 'SUCCESS'),
        esc(r.archived ? 'YES' : 'NO'),
        esc(details),
      ].join(',');
    });
    const csv = `\uFEFF${headers.join(',')}\r\n${rows.join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `forensic_${vmQuery.trim()}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const primary = diskHealth?.drives?.primary;
  const nas = diskHealth?.drives?.nas;

  return (
    <div className="space-y-4 mb-6">
      {/* 1. Disk Guard Storage Health Strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[
          { label: 'Hyper-V Primary Storage (D:\\ VMs & Active Logs)', drive: primary },
          { label: 'Synology NAS Archive (E:\\ Archived Logs & Snapshots)', drive: nas },
        ].map(({ label, drive }) => (
          <div
            key={label}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm"
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
                <HardDrive className="w-4 h-4 text-blue-500" />
                {label}
              </div>
              <button
                onClick={() => loadDiskHealth(true)}
                className="text-[11px] text-slate-500 hover:text-blue-600 flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" /> Check
              </button>
            </div>
            {drive?.available ? (
              <>
                <div className="w-full h-2.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden mb-1.5">
                  <div
                    className={`h-full transition-all ${
                      drive.usedPercent >= 92
                        ? 'bg-red-600'
                        : drive.usedPercent >= 85
                          ? 'bg-amber-500'
                          : 'bg-emerald-500'
                    }`}
                    style={{ width: `${Math.min(100, drive.usedPercent || 0)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span>
                    Used: <strong>{drive.usedGb} GB</strong> / {drive.totalGb} GB ({drive.usedPercent}%)
                  </span>
                  <span>Free: <strong>{drive.freeGb} GB</strong> · {drive.status}</span>
                </div>
              </>
            ) : (
              <div className="text-xs text-slate-400">Host storage telemetry unavailable</div>
            )}
          </div>
        ))}
      </div>

      {/* 2. Per-VM Forensic Log Explorer (Active + Archived + Hyper-V VMMS Events) */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-3">
          <div>
            <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              Admin Forensic VM Log Explorer (Active + Destroyed Archives)
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Search any VM name (e.g. <span className="font-mono">srv-vps-6367</span>) to inspect column-wise Date/Time/Role/Public IP logs or export to Excel.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={vmQuery}
              onChange={(e) => setVmQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && searchVmLogs()}
              placeholder="Enter VM name (e.g. srv-vps-6367)"
              className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white w-52"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
            >
              <option value="all">All Categories</option>
              <option value="lifecycle">Lifecycle</option>
              <option value="provisioning">Provisioning</option>
              <option value="console-sessions">Console (SSH/RDP)</option>
              <option value="activity">Activity &amp; Firewall</option>
              <option value="anomalies">Anomalies</option>
            </select>
            <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={includeHostEvents}
                onChange={(e) => setIncludeHostEvents(e.target.checked)}
              />
              Hyper-V VMMS Events
            </label>
            <button
              onClick={searchVmLogs}
              disabled={loadingLogs || !vmQuery.trim()}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white flex items-center gap-1"
            >
              <Search className="w-3.5 h-3.5" /> {loadingLogs ? 'Searching...' : 'Load Logs'}
            </button>
            <button
              onClick={exportCsv}
              disabled={vmLogs.length === 0}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" /> Excel (.csv)
            </button>
          </div>
        </div>

        {vmLogs.length > 0 && (
          <div className="overflow-x-auto max-h-80 border border-slate-100 dark:border-slate-800 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Time</th>
                  <th className="py-2 px-3">Category</th>
                  <th className="py-2 px-3">Role</th>
                  <th className="py-2 px-3">Actor</th>
                  <th className="py-2 px-3">Public IP</th>
                  <th className="py-2 px-3">Action</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {vmLogs.map((r, i) => (
                  <tr key={`${r.timestamp}-${i}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2 px-3 font-mono whitespace-nowrap">{r.date || String(r.timestamp || '').slice(0, 10)}</td>
                    <td className="py-2 px-3 font-mono whitespace-nowrap">{r.time || String(r.timestamp || '').slice(11, 19)}</td>
                    <td className="py-2 px-3 font-mono">{r.category}</td>
                    <td className="py-2 px-3 font-bold">{r.actorRole || 'SYSTEM'}</td>
                    <td className="py-2 px-3 max-w-[160px] truncate">{r.actor || 'system'}</td>
                    <td className="py-2 px-3 font-mono whitespace-nowrap">{r.actorIp || 'N/A'}</td>
                    <td className="py-2 px-3 font-mono font-semibold whitespace-nowrap">{r.action}</td>
                    <td className="py-2 px-3">{r.status}</td>
                    <td className="py-2 px-3 max-w-xs truncate" title={typeof r.details === 'object' ? JSON.stringify(r.details) : r.details}>
                      {typeof r.details === 'object' ? JSON.stringify(r.details) : (r.details || '-')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {hostEvents.length > 0 && (
          <div className="mt-3 p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-200 mb-2 flex items-center gap-1.5">
              <Server className="w-3.5 h-3.5 text-amber-500" /> Windows Hyper-V Event Log ({hostEvents.length} events)
            </div>
            <div className="space-y-1 max-h-40 overflow-y-auto text-[11px] font-mono">
              {hostEvents.map((ev, i) => (
                <div key={i} className="text-slate-600 dark:text-slate-300">
                  [{ev.timestamp}] [{ev.level}] Event #{ev.eventId}: {ev.message}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 3. DMCA / Abuse Public IP Attribution Lookup */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-500" />
              DMCA / Abuse Public IP Lookup
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Trace any public or private IP across IPPool, Virtual Machines, Security Logs, and Activity Logs.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Globe className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={ipQuery}
                onChange={(e) => setIpQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && searchIp()}
                placeholder="Enter IP (e.g. 39.42.118.25)"
                className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white w-56"
              />
            </div>
            <button
              onClick={searchIp}
              disabled={loadingIp || !ipQuery.trim()}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white"
            >
              {loadingIp ? 'Tracing...' : 'Trace IP'}
            </button>
          </div>
        </div>

        {ipResult && (
          <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              <div className="font-bold text-slate-700 dark:text-slate-200 mb-1">Matched VMs ({ipResult.vmMatches?.length || 0})</div>
              {(ipResult.vmMatches || []).map((v: any) => (
                <div key={v.vmId} className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                  {v.vmName} ({v.status}) — {v.user?.email || 'N/A'}
                </div>
              ))}
              {(ipResult.vmMatches || []).length === 0 && <div className="text-slate-400">No direct VM match</div>}
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              <div className="font-bold text-slate-700 dark:text-slate-200 mb-1">Security Auth Logs ({ipResult.securityMatches?.length || 0})</div>
              {(ipResult.securityMatches || []).slice(0, 5).map((s: any) => (
                <div key={s.logId} className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                  {String(s.timestamp).slice(0, 19).replace('T', ' ')} · {s.action} · {s.user?.email || 'Anon'}
                </div>
              ))}
              {(ipResult.securityMatches || []).length === 0 && <div className="text-slate-400">No security log hits</div>}
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              <div className="font-bold text-slate-700 dark:text-slate-200 mb-1">Activity Mentions ({ipResult.activityMatches?.length || 0})</div>
              {(ipResult.activityMatches || []).slice(0, 5).map((a: any) => (
                <div key={a.activityId} className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                  {String(a.createdAt).slice(0, 19).replace('T', ' ')} · {a.action} · {a.vm?.vmName || 'Portal'}
                </div>
              ))}
              {(ipResult.activityMatches || []).length === 0 && <div className="text-slate-400">No activity hits</div>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
