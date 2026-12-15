import React, { useState, useEffect } from 'react';
import {
  Server,
  Download,
  RefreshCw,
  Search,
  Globe,
  Clock,
  Shield,
  Terminal,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  FileSpreadsheet,
} from 'lucide-react';
import { apiCall } from '../services/api';

interface VmItem {
  id?: string | number;
  vmId?: string | number;
  encodedId?: string;
  vmName?: string;
  name?: string;
  status?: string;
}

interface VmLogRow {
  date?: string;
  time?: string;
  timestamp: string;
  vmName?: string;
  category?: string;
  level?: string;
  actorRole?: string;
  actor?: string;
  actorIp?: string;
  action: string;
  status?: string;
  durationMs?: number | null;
  details?: any;
  error?: string | null;
}

const CATEGORIES = [
  { key: 'all', label: 'All Categories' },
  { key: 'lifecycle', label: 'Lifecycle (Power)' },
  { key: 'provisioning', label: 'Provisioning & Disk' },
  { key: 'console-sessions', label: 'Console (SSH / RDP)' },
  { key: 'activity', label: 'Portal & Firewall' },
  { key: 'anomalies', label: 'Anomalies' },
];

function formatDateTime(row: VmLogRow) {
  if (row.date && row.time) return { date: row.date, time: row.time };
  const d = new Date(row.timestamp || Date.now());
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
  };
}

function summarizeDetails(details: any, error?: string | null): string {
  let base = '-';
  if (typeof details === 'string') {
    try {
      const parsed = JSON.parse(details);
      base = Object.entries(parsed)
        .filter(([k, v]) => !['date', 'time', 'actorRole', 'actor', 'actorIp'].includes(k) && v !== null && v !== '')
        .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
        .join(' | ') || details;
    } catch {
      base = details;
    }
  } else if (details && typeof details === 'object') {
    base = Object.entries(details)
      .filter(([_, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
      .join(' | ') || '-';
  }
  return error ? `${base} [ERROR: ${error}]` : base;
}

export default function VmLogsViewer() {
  const [vms, setVms] = useState<VmItem[]>([]);
  const [selectedVmId, setSelectedVmId] = useState<string>('');
  const [category, setCategory] = useState<string>('all');
  const [search, setSearch] = useState<string>('');
  const [logs, setLogs] = useState<VmLogRow[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [hostOnline, setHostOnline] = useState<boolean>(true);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiCall('/vms');
        const list: VmItem[] = res?.vms || res?.data || (Array.isArray(res) ? res : []);
        setVms(list);
        if (list.length > 0) {
          const first = list[0];
          setSelectedVmId(String(first.encodedId || first.id || first.vmId || ''));
        }
      } catch (err) {
        console.error('[VmLogsViewer] Failed to load VMs:', err);
      }
    })();
  }, []);

  const fetchVmLogs = async () => {
    if (!selectedVmId) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        category,
        search,
        limit: '150',
      });
      const res = await apiCall(`/vms/${encodeURIComponent(selectedVmId)}/logs?${qs.toString()}`);
      if (res && res.success) {
        setLogs(res.logs || []);
        setHostOnline(res.hostOnline !== false);
      }
    } catch (err) {
      console.error('[VmLogsViewer] Failed to fetch VM logs:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      fetchVmLogs();
    }, 200);
    return () => clearTimeout(t);
  }, [selectedVmId, category, search]);

  const exportExcelCsv = () => {
    const headers = ['Date', 'Time', 'UTC_Timestamp', 'Category', 'Role', 'Actor', 'Public_IP', 'Action', 'Status', 'Details'];
    const esc = (v: any) => `"${String(v ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
    const rows = logs.map((row) => {
      const { date, time } = formatDateTime(row);
      return [
        esc(date),
        esc(time),
        esc(row.timestamp),
        esc(row.category || 'activity'),
        esc(row.actorRole || 'USER'),
        esc(row.actor || 'system'),
        esc(row.actorIp || 'N/A'),
        esc(row.action),
        esc(row.status || 'SUCCESS'),
        esc(summarizeDetails(row.details, row.error)),
      ].join(',');
    });
    const csv = `\uFEFF${headers.join(',')}\r\n${rows.join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const selectedVm = vms.find((v) => String(v.encodedId || v.id || v.vmId) === selectedVmId);
    const nameSlug = selectedVm?.vmName || selectedVm?.name || 'vm';
    a.href = url;
    a.download = `${nameSlug}_${category}_logs_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (vms.length === 0) return null;

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
      {/* Header */}
      <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            Per-VM Physical &amp; Host Logs (Column-Wise Excel View)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Synced directly from your VM&apos;s <span className="font-mono">Logs\</span> directory &amp; portal audit ledger — includes Date, Time, User/Admin Role, and Public IP.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedVmId}
            onChange={(e) => setSelectedVmId(e.target.value)}
            className="px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
          >
            {vms.map((vm) => {
              const val = String(vm.encodedId || vm.id || vm.vmId || '');
              return (
                <option key={val} value={val}>
                  {vm.vmName || vm.name || `VM #${val}`}
                </option>
              );
            })}
          </select>

          <button
            onClick={fetchVmLogs}
            disabled={loading}
            className="px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            onClick={exportExcelCsv}
            disabled={logs.length === 0}
            className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white flex items-center gap-1.5 shadow-sm"
          >
            <Download className="w-3.5 h-3.5" />
            Export Excel (.csv)
          </button>
        </div>
      </div>

      {/* Category Pills & Search */}
      <div className="px-5 py-3 bg-slate-50/60 dark:bg-slate-800/30 border-b border-slate-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((c) => (
            <button
              key={c.key}
              onClick={() => setCategory(c.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                category === c.key
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by IP, action, actor..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
          />
        </div>
      </div>

      {/* Column-Wise Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <th className="py-3 px-4">Date</th>
              <th className="py-3 px-4">Time</th>
              <th className="py-3 px-4">Category</th>
              <th className="py-3 px-4">Role</th>
              <th className="py-3 px-4">Actor</th>
              <th className="py-3 px-4">Public IP</th>
              <th className="py-3 px-4">Action</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {loading && logs.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-slate-400">
                  Loading structured VM logs...
                </td>
              </tr>
            ) : logs.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-slate-400">
                  No log entries recorded for this VM and category yet. Perform any power, console, or firewall action to see it appear immediately.
                </td>
              </tr>
            ) : (
              logs.map((row, idx) => {
                const { date, time } = formatDateTime(row);
                const role = (row.actorRole || 'USER').toUpperCase();
                const status = (row.status || 'SUCCESS').toUpperCase();
                return (
                  <tr key={`${row.timestamp}-${idx}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">{date}</td>
                    <td className="py-3 px-4 font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-400" />
                      {time}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono text-[11px]">
                        {row.category || 'activity'}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          role === 'ADMIN'
                            ? 'bg-purple-100 text-purple-700 dark:bg-purple-950/70 dark:text-purple-300'
                            : role === 'SYSTEM'
                              ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                              : 'bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300'
                        }`}
                      >
                        {role}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-300 max-w-[180px] truncate" title={row.actor || 'system'}>
                      {row.actor || 'system'}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">
                        <Globe className="w-3 h-3 text-slate-400" />
                        {row.actorIp || 'N/A'}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                      {row.action}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {status === 'FAILED' || status === 'ERROR' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 font-semibold text-[11px]">
                          <XCircle className="w-3 h-3" /> {status}
                        </span>
                      ) : status === 'ALERT' || status === 'WARN' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 font-semibold text-[11px]">
                          <AlertTriangle className="w-3 h-3" /> {status}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-semibold text-[11px]">
                          <CheckCircle2 className="w-3 h-3" /> {status}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300 max-w-xs truncate" title={summarizeDetails(row.details, row.error)}>
                      {summarizeDetails(row.details, row.error)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Footer */}
      <div className="px-5 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-800/20 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
        <span>Showing {logs.length} column-structured event(s)</span>
        <span className={`font-medium flex items-center gap-1.5 ${hostOnline ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}`}>
          <span className={`w-2 h-2 rounded-full ${hostOnline ? 'bg-emerald-500' : 'bg-amber-500'}`} />
          {hostOnline ? 'Hyper-V Host Log Sync Online' : 'Host Offline (Showing DB Ledger)'}
        </span>
      </div>
    </div>
  );
}
