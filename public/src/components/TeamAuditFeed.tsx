import React, { useState, useEffect } from 'react';
import {
  Users,
  Server,
  Calendar,
  Search,
  Download,
  Printer,
  RefreshCw,
  Globe,
  CheckCircle2,
  XCircle,
  Shield,
  Activity,
} from 'lucide-react';
import { apiCall } from '../services/api';

interface MemberOption {
  userId: number;
  fullName: string;
  email: string;
  role: string;
}

interface VmOption {
  vmId: number;
  vmName: string;
  status: string;
}

interface TeamAuditRow {
  id: string;
  date: string;
  time: string;
  timestamp: string;
  category: string;
  actorId: number | null;
  actorName: string;
  actorEmail: string;
  actorRole: string;
  vmId: number | null;
  vmName: string | null;
  action: string;
  status: string;
  publicIp: string;
  details: string;
}

interface AuditSummary {
  totalEvents: number;
  vmOperations: number;
  loginEvents: number;
  failedEvents: number;
  uniqueActors: number;
}

export default function TeamAuditFeed() {
  const [hasOrg, setHasOrg] = useState<boolean>(false);
  const [orgName, setOrgName] = useState<string>('');
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [vms, setVms] = useState<VmOption[]>([]);
  const [summary, setSummary] = useState<AuditSummary>({
    totalEvents: 0,
    vmOperations: 0,
    loginEvents: 0,
    failedEvents: 0,
    uniqueActors: 0,
  });
  const [logs, setLogs] = useState<TeamAuditRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  const [memberId, setMemberId] = useState<string>('all');
  const [vmId, setVmId] = useState<string>('all');
  const [month, setMonth] = useState<string>(''); // '' = All recent, or 'YYYY-MM'
  const [search, setSearch] = useState<string>('');

  const fetchFeed = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        memberId,
        vmId,
        month,
        search,
        limit: '200',
      });
      const res = await apiCall(`/company/audit-logs?${qs.toString()}`);
      if (res && res.success) {
        setHasOrg(Boolean(res.hasOrganization));
        setOrgName(res.organization?.name || '');
        setMembers(res.members || []);
        setVms(res.vms || []);
        setSummary(res.summary || { totalEvents: 0, vmOperations: 0, loginEvents: 0, failedEvents: 0, uniqueActors: 0 });
        setLogs(res.logs || []);
      }
    } catch (err) {
      console.error('[TeamAuditFeed] Error loading team audit logs:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      fetchFeed();
    }, 200);
    return () => clearTimeout(t);
  }, [memberId, vmId, month, search]);

  const exportExcelCsv = () => {
    const headers = [
      'Date',
      'Time',
      'UTC_Timestamp',
      'Organization',
      'Team_Member',
      'Email',
      'Workspace_Role',
      'VM_Name',
      'Category',
      'Action',
      'Status',
      'Public_IP',
      'Details',
    ];
    const esc = (v: any) => `"${String(v ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
    const rows = logs.map((l) =>
      [
        esc(l.date),
        esc(l.time),
        esc(l.timestamp),
        esc(orgName),
        esc(l.actorName),
        esc(l.actorEmail),
        esc(l.actorRole),
        esc(l.vmName || 'Account / Workspace'),
        esc(l.category),
        esc(l.action),
        esc(l.status),
        esc(l.publicIp),
        esc(l.details),
      ].join(',')
    );
    const csv = `\uFEFF${headers.join(',')}\r\n${rows.join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug = (orgName || 'organization').replace(/[^a-zA-Z0-9_-]/g, '_');
    const period = month || new Date().toISOString().slice(0, 7);
    a.href = url;
    a.download = `${slug}_compliance_audit_${period}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const printCompliancePdf = () => {
    const periodLabel = month || 'All Recent Activity';
    const escHtml = (s: any) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    const rowsHtml = logs
      .map(
        (l) => `
      <tr>
        <td>${escHtml(l.date)}</td>
        <td>${escHtml(l.time)}</td>
        <td><strong>${escHtml(l.actorName)}</strong><br/><span style="color:#64748b;font-size:10px;">${escHtml(l.actorEmail)}</span></td>
        <td>${escHtml(l.actorRole)}</td>
        <td>${escHtml(l.vmName || 'Workspace')}</td>
        <td style="font-family:monospace;font-weight:600;">${escHtml(l.action)}</td>
        <td>${escHtml(l.status)}</td>
        <td style="font-family:monospace;">${escHtml(l.publicIp)}</td>
        <td>${escHtml(l.details)}</td>
      </tr>`
      )
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escHtml(orgName)} - Monthly Compliance Audit Report (${escHtml(periodLabel)})</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; padding: 28px; }
    .hdr { display:flex; justify-content:space-between; align-items:flex-end; border-bottom:2px solid #0f172a; padding-bottom:12px; margin-bottom:18px; }
    .hdr h1 { margin:0; font-size:20px; }
    .hdr .sub { font-size:12px; color:#475569; margin-top:4px; }
    .kpis { display:grid; grid-template-columns:repeat(5,1fr); gap:10px; margin-bottom:18px; }
    .kpi { border:1px solid #cbd5e1; border-radius:8px; padding:10px; background:#f8fafc; }
    .kpi .lbl { font-size:10px; text-transform:uppercase; color:#64748b; font-weight:700; }
    .kpi .val { font-size:18px; font-weight:800; margin-top:4px; }
    table { width:100%; border-collapse:collapse; font-size:11px; }
    th { background:#0f172a; color:#fff; text-align:left; padding:7px 8px; font-size:10px; text-transform:uppercase; }
    td { border-bottom:1px solid #e2e8f0; padding:6px 8px; vertical-align:top; }
    tr:nth-child(even) td { background:#f8fafc; }
    .foot { margin-top:18px; font-size:10px; color:#64748b; text-align:right; }
    @media print { body { padding: 10px; } }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <h1>ATC Cloud — Organization Compliance Audit Report</h1>
      <div class="sub">Organization: <strong>${escHtml(orgName)}</strong> &nbsp;|&nbsp; Reporting Period: <strong>${escHtml(periodLabel)}</strong></div>
    </div>
    <div style="text-align:right;font-size:11px;color:#475569;">
      Generated: ${new Date().toLocaleString()}<br/>ISO 27001 / SOC 2 Activity Ledger
    </div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="lbl">Total Events</div><div class="val">${summary.totalEvents}</div></div>
    <div class="kpi"><div class="lbl">VM Operations</div><div class="val">${summary.vmOperations}</div></div>
    <div class="kpi"><div class="lbl">Team Logins</div><div class="val">${summary.loginEvents}</div></div>
    <div class="kpi"><div class="lbl">Failed / Alerts</div><div class="val">${summary.failedEvents}</div></div>
    <div class="kpi"><div class="lbl">Active Members</div><div class="val">${summary.uniqueActors}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Date</th><th>Time</th><th>Team Member</th><th>Role</th><th>VM / Target</th><th>Action</th><th>Status</th><th>Public IP</th><th>Details</th>
      </tr>
    </thead>
    <tbody>${rowsHtml || '<tr><td colspan="9" style="text-align:center;padding:20px;">No events in selected period.</td></tr>'}</tbody>
  </table>
  <div class="foot">Confidential Compliance Export — Generated by ATC Cloud Audit Engine</div>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`;

    const win = window.open('', '_blank', 'width=1100,height=800');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
    }
  };

  if (!loading && !hasOrg) return null;

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
      {/* Header */}
      <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Users className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            Team &amp; Organization Audit Feed {orgName ? `— ${orgName}` : ''}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Track exactly who touched which VM across your team, filter by member or month, and export compliance-ready Excel CSV or PDF reports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={fetchFeed}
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
          <button
            onClick={printCompliancePdf}
            disabled={logs.length === 0}
            className="px-3.5 py-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white flex items-center gap-1.5 shadow-sm"
          >
            <Printer className="w-3.5 h-3.5" />
            Compliance PDF
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 p-4 bg-slate-50/60 dark:bg-slate-800/30 border-b border-slate-100 dark:border-slate-800">
        {[
          { label: 'Total Events', value: summary.totalEvents, color: 'text-slate-900 dark:text-white' },
          { label: 'VM Operations', value: summary.vmOperations, color: 'text-blue-600 dark:text-blue-400' },
          { label: 'Team Logins', value: summary.loginEvents, color: 'text-emerald-600 dark:text-emerald-400' },
          { label: 'Failed / Alerts', value: summary.failedEvents, color: summary.failedEvents > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-600 dark:text-slate-400' },
          { label: 'Active Members', value: summary.uniqueActors, color: 'text-indigo-600 dark:text-indigo-400' },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200/80 dark:border-slate-800 p-3">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{kpi.label}</div>
            <div className={`text-lg font-extrabold mt-0.5 ${kpi.color}`}>{kpi.value}</div>
          </div>
        ))}
      </div>

      {/* Filter Bar */}
      <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2.5">
        <div className="flex items-center gap-1.5">
          <Users className="w-3.5 h-3.5 text-slate-400" />
          <select
            value={memberId}
            onChange={(e) => setMemberId(e.target.value)}
            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
          >
            <option value="all">All Team Members ({members.length})</option>
            {members.map((m) => (
              <option key={m.userId} value={String(m.userId)}>
                {m.fullName} ({m.role})
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <Server className="w-3.5 h-3.5 text-slate-400" />
          <select
            value={vmId}
            onChange={(e) => setVmId(e.target.value)}
            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
          >
            <option value="all">All Organization VMs ({vms.length})</option>
            {vms.map((v) => (
              <option key={v.vmId} value={String(v.vmId)}>
                {v.vmName}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-slate-400" />
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
          />
          {month && (
            <button
              onClick={() => setMonth('')}
              className="text-[11px] text-blue-600 hover:underline font-medium"
            >
              Clear Month
            </button>
          )}
        </div>

        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by teammate, VM, action, or Public IP..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
          />
        </div>
      </div>

      {/* Column-Wise Team Audit Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <th className="py-3 px-4">Date</th>
              <th className="py-3 px-4">Time</th>
              <th className="py-3 px-4">Team Member</th>
              <th className="py-3 px-4">Role</th>
              <th className="py-3 px-4">VM / Target</th>
              <th className="py-3 px-4">Action</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4">Public IP</th>
              <th className="py-3 px-4">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {loading && logs.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-slate-400">
                  Loading team audit feed...
                </td>
              </tr>
            ) : logs.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-slate-400">
                  No team events match your current filters.
                </td>
              </tr>
            ) : (
              logs.map((row) => {
                const statusUp = String(row.status || 'SUCCESS').toUpperCase();
                return (
                  <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-mono whitespace-nowrap text-slate-700 dark:text-slate-300">{row.date}</td>
                    <td className="py-3 px-4 font-mono whitespace-nowrap text-slate-500 dark:text-slate-400">{row.time}</td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 dark:text-white">{row.actorName}</div>
                      <div className="text-[11px] text-slate-400">{row.actorEmail}</div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          row.actorRole === 'OWNER'
                            ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                            : row.actorRole === 'ADMIN'
                              ? 'bg-purple-100 text-purple-700 dark:bg-purple-950/70 dark:text-purple-300'
                              : row.actorRole === 'DEVOPS'
                                ? 'bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300'
                                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {row.actorRole}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {row.vmName ? (
                        <span className="font-mono text-xs font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 px-2 py-0.5 rounded-md border border-blue-100 dark:border-blue-900">
                          {row.vmName}
                        </span>
                      ) : (
                        <span className="text-slate-400 inline-flex items-center gap-1">
                          {row.category === 'SECURITY_AUTH' ? <Shield className="w-3 h-3" /> : <Activity className="w-3 h-3" />}
                          {row.category === 'SECURITY_AUTH' ? 'Account Auth' : 'Workspace'}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                      {row.action}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {statusUp === 'FAILED' || statusUp === 'ERROR' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 font-semibold text-[11px]">
                          <XCircle className="w-3 h-3" /> {statusUp}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 font-semibold text-[11px]">
                          <CheckCircle2 className="w-3 h-3" /> {statusUp}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">
                        <Globe className="w-3 h-3 text-slate-400" />
                        {row.publicIp}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300 max-w-xs truncate" title={row.details}>
                      {row.details}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
