import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, Download, Funnel, MailSearch, RefreshCw, Search, X } from 'lucide-react';
import { apiCall } from '../../services/api';
import { useToast } from '../Toast';
import {
  type BroadcastLovs,
  type EmailLog,
  Button,
  Card,
  CardHeader,
  Drawer,
  EmptyState,
  KeyValue,
  LoadingBar,
  TableSkeleton,
  rowIn,
  useMinDuration,
  Pill,
  Select,
  StatusBadge,
  audienceLabel,
  cx,
  downloadTextFile,
  emailTypeLabel,
  fmtDate,
  fmtDateTime,
  inputCls,
  nf,
  useDebounced,
} from './shared';

const PAGE_SIZES = [25, 50, 100];
const MIN_SEARCH = 3;

type RangeKey = '24h' | '7d' | '30d' | 'all' | 'custom';

function rangeToDates(range: RangeKey, from: string, to: string) {
  // Rounded to the minute so the filter stays identical while typing (no needless refetch)
  const now = Math.floor(Date.now() / 60000) * 60000;
  if (range === '24h') return { dateFrom: new Date(now - 86400000).toISOString(), dateTo: '' };
  if (range === '7d') return { dateFrom: new Date(now - 7 * 86400000).toISOString(), dateTo: '' };
  if (range === '30d') return { dateFrom: new Date(now - 30 * 86400000).toISOString(), dateTo: '' };
  if (range === 'custom')
    return {
      dateFrom: from ? new Date(`${from}T00:00:00`).toISOString() : '',
      dateTo: to ? new Date(`${to}T23:59:59`).toISOString() : '',
    };
  return { dateFrom: '', dateTo: '' };
}

const EMAIL_TYPES = [
  'ACCOUNT_VERIFICATION',
  'PASSWORD_RESET',
  'OTP_CODE',
  'SECURITY_ALERT',
  'VM_PROVISIONED',
  'BILLING',
  'SUPPORT',
  'SERVICE_LIFECYCLE',
  'TEAM_INVITE',
  'SYSTEM_ALERT',
  'ACCOUNT',
];

export function LogsTab({
  lovs,
  campaignFilter,
  onClearCampaign,
  initialStatus,
}: {
  lovs: BroadcastLovs;
  campaignFilter: string | null;
  onClearCampaign: () => void;
  initialStatus?: string;
}) {
  const { toast } = useToast();
  const [logs, setLogs] = useState<EmailLog[]>([]);
  // Cursor paging: cursors[i] is the cursor that loads page i ('' = newest). No OFFSET on the server.
  const [total, setTotal] = useState(0);
  const [totalCapped, setTotalCapped] = useState(false);
  const [pageSize, setPageSize] = useState(25);
  const [paging, setPaging] = useState<{ key: string; cursors: string[]; index: number }>({ key: '', cursors: [''], index: 0 });
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [detail, setDetail] = useState<EmailLog | null>(null);

  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [status, setStatus] = useState(initialStatus || 'ALL');
  const [category, setCategory] = useState('ALL');
  const [emailType, setEmailType] = useState('ALL');
  const [range, setRange] = useState<RangeKey>('7d');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  useEffect(() => {
    if (initialStatus) setStatus(initialStatus);
  }, [initialStatus]);

  const filtersRaw = useMemo(() => {
    const { dateFrom, dateTo } = rangeToDates(range, from, to);
    const f: Record<string, string> = {};
    // Short fragments would scan every row in the range, so search starts at 3 characters (or a full email)
    const q = debounced.trim();
    if (q.length >= MIN_SEARCH || q.includes('@')) f.search = q;
    if (status !== 'ALL') f.status = status;
    if (category !== 'ALL') f.category = category;
    if (category === 'TRANSACTIONAL' && emailType !== 'ALL') f.emailType = emailType;
    if (campaignFilter) {
      f.campaignId = campaignFilter;
      delete f.category;
    }
    if (dateFrom && !campaignFilter) f.dateFrom = dateFrom;
    if (dateTo && !campaignFilter) f.dateTo = dateTo;
    return f;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, status, category, emailType, range, from, to, campaignFilter]);
  // Stable identity by content, so re-typing the same search doesn't refetch
  const filtersKey = JSON.stringify(filtersRaw);
  const filters = useMemo(() => JSON.parse(filtersKey) as Record<string, string>, [filtersKey]);

  // Paging belongs to one filter set + page size. When those change we are on page 1
  // immediately (same render), so a stale "page 2 of the old filters" is never requested.
  const pagingKey = `${filtersKey}|${pageSize}`;
  const live = paging.key === pagingKey ? paging : { key: pagingKey, cursors: [''], index: 0 };
  const pageIndex = live.index;
  const currentCursor = live.cursors[pageIndex] || '';



  const load = useCallback(async () => {
    setLoading(true);
    try {
      const cursor = currentCursor;
      // The (capped) total is only counted for the first page; later pages reuse it
      const qs = new URLSearchParams({ ...filters, limit: String(pageSize), cursor, withCount: cursor ? '0' : '1' });
      const res = await apiCall(`/admin/broadcasts/email-logs?${qs}`);
      if (res?.success) {
        setLogs(res.logs || []);
        setNextCursor(res.nextCursor || null);
        if (res.total !== null && res.total !== undefined) {
          setTotal(res.total);
          setTotalCapped(Boolean(res.totalCapped));
        }
      }
    } catch {
      setLogs([]);
      setNextCursor(null);
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }, [filters, pageSize, currentCursor]);

  const goNext = () => {
    if (!nextCursor) return;
    setPaging({ key: pagingKey, cursors: [...live.cursors.slice(0, pageIndex + 1), nextCursor], index: pageIndex + 1 });
  };
  const goPrev = () => setPaging({ key: pagingKey, cursors: live.cursors, index: Math.max(0, pageIndex - 1) });
  const totalLabel = `${nf(total)}${totalCapped ? '+' : ''}`;
  const searchTooShort = (() => {
    const q = search.trim();
    return q.length > 0 && q.length < MIN_SEARCH && !q.includes('@');
  })();

  useEffect(() => {
    load();
  }, [load]);

  const showSkeleton = useMinDuration(loading && !loadedOnce);
  const refreshing = loading && loadedOnce;

  const exportCsv = async () => {
    setExporting(true);
    try {
      const res = await apiCall(`/admin/broadcasts/email-logs/export?${new URLSearchParams(filters)}`);
      if (res?.csv) {
        downloadTextFile(`email-logs-${new Date().toISOString().slice(0, 10)}.csv`, res.csv);
        toast.success(`Exported ${nf(res.count)} rows${res.count >= 50000 ? ' (limit 50,000 — narrow the filters for the rest)' : ''}.`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const activeFilterCount = [debounced.trim(), status !== 'ALL', category !== 'ALL', range !== '7d'].filter(Boolean).length;
  const resetFilters = () => {
    setSearch('');
    setStatus('ALL');
    setCategory('ALL');
    setEmailType('ALL');
    setRange('7d');
    setFrom('');
    setTo('');
  };

  return (
    <Card>
      <CardHeader
        icon={<MailSearch className="w-4 h-4" />}
        title="Email logs"
        subtitle={`Every email sent to a customer — broadcasts and automated emails — kept for ${lovs.retentionMonths} months`}
        actions={
          <>
            <Button size="sm" variant="ghost" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={load}>
              Refresh
            </Button>
            <Button size="sm" icon={<Download className="w-3.5 h-3.5" />} loading={exporting} onClick={exportCsv} disabled={total === 0}>
              Export CSV
            </Button>
          </>
        }
      />

      {/* Filters */}
      <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))] gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Full email, or 3+ letters of name / subject" className={cx(inputCls, 'pl-9')} aria-label="Search logs" />
          </div>
          <Select
            ariaLabel="Status"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'ALL', label: 'All statuses' },
              { value: 'SENT', label: 'Accepted by server' },
              { value: 'PROBLEMS', label: 'Failed + bounced' },
              { value: 'FAILED', label: 'Failed' },
              { value: 'BOUNCED', label: 'Bounced' },
            ]}
          />
          <Select
            ariaLabel="Email type"
            value={category}
            onChange={(v) => {
              setCategory(v);
              setEmailType('ALL');
            }}
            options={[
              { value: 'ALL', label: 'All email types' },
              { value: 'BROADCAST', label: 'Broadcasts (all)' },
              ...lovs.categories.map((c) => ({ value: c.id, label: `Broadcast · ${c.label}` })),
              { value: 'TRANSACTIONAL', label: 'Automated system emails' },
              { value: 'TEST', label: 'Test emails' },
            ]}
          />
          {category === 'TRANSACTIONAL' ? (
            <Select
              ariaLabel="Automated email kind"
              value={emailType}
              onChange={setEmailType}
              options={[{ value: 'ALL', label: 'All automated kinds' }, ...EMAIL_TYPES.map((t) => ({ value: t, label: emailTypeLabel(t) }))]}
            />
          ) : (
            <Select
              ariaLabel="Date range"
              value={range}
              onChange={(v) => setRange(v as RangeKey)}
              options={[
                { value: '24h', label: 'Last 24 hours' },
                { value: '7d', label: 'Last 7 days' },
                { value: '30d', label: 'Last 30 days' },
                { value: 'all', label: `All (${lovs.retentionMonths} months)` },
                { value: 'custom', label: 'Custom range…' },
              ]}
            />
          )}
        </div>

        {searchTooShort && <p className="text-xs text-amber-600 dark:text-amber-400 bc-content-in">Type at least 3 characters, or a full email address for an instant exact match.</p>}
        {(category === 'TRANSACTIONAL' || range === 'custom' || campaignFilter || activeFilterCount > 0) && (
          <div className="flex flex-wrap items-center gap-2.5">
            {category === 'TRANSACTIONAL' && (
              <Select
                className="w-44"
                ariaLabel="Date range"
                value={range}
                onChange={(v) => setRange(v as RangeKey)}
                options={[
                  { value: '24h', label: 'Last 24 hours' },
                  { value: '7d', label: 'Last 7 days' },
                  { value: '30d', label: 'Last 30 days' },
                  { value: 'all', label: `All (${lovs.retentionMonths} months)` },
                  { value: 'custom', label: 'Custom range…' },
                ]}
              />
            )}
            {range === 'custom' && (
              <div className="flex items-center gap-2">
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={cx(inputCls, 'w-40')} aria-label="From date" />
                <span className="text-xs text-slate-400">to</span>
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={cx(inputCls, 'w-40')} aria-label="To date" />
              </div>
            )}
            {campaignFilter && (
              <span className="inline-flex items-center gap-1.5 h-8 pl-3 pr-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 text-xs font-medium">
                Campaign <span className="font-mono">{campaignFilter}</span>
                <button type="button" onClick={onClearCampaign} className="p-1 rounded hover:bg-blue-100 dark:hover:bg-blue-900 cursor-pointer" aria-label="Clear campaign filter">
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            )}
            {activeFilterCount > 0 && (
              <Button size="sm" variant="ghost" icon={<Funnel className="w-3.5 h-3.5" />} onClick={resetFilters}>
                Reset filters
              </Button>
            )}
            <span className="ml-auto text-xs text-slate-500 tabular-nums">{totalLabel} emails</span>
          </div>
        )}
      </div>

      {/* Table */}
      <LoadingBar active={refreshing} />
      {showSkeleton ? (
        <TableSkeleton rows={8} cols={[{ w: 'w-28' }, { w: 'w-36', sub: 'w-44' }, { w: 'w-72', sub: 'w-56', grow: true }, { w: 'w-20' }, { w: 'w-16' }]} />
      ) : logs.length === 0 && !refreshing ? (
        <EmptyState
          icon={<MailSearch className="w-5 h-5" />}
          title="No emails match these filters"
          description="Try a wider date range or clear the filters."
          action={activeFilterCount > 0 ? <Button onClick={resetFilters}>Reset filters</Button> : undefined}
        />
      ) : (
        <div className={cx('overflow-x-auto bc-content-in', refreshing ? 'bc-refreshing' : 'bc-settled')} aria-busy={refreshing}>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40">
                <th className="px-5 py-2.5 font-medium whitespace-nowrap">Sent (CT)</th>
                <th className="px-3 py-2.5 font-medium">Recipient</th>
                <th className="px-3 py-2.5 font-medium">Subject</th>
                <th className="px-3 py-2.5 font-medium hidden lg:table-cell">Type</th>
                <th className="px-5 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {logs.map((l, i) => (
                <tr
                  key={l.logId}
                  style={rowIn(i).style}
                  onClick={() => setDetail(l)}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setDetail(l)}
                  tabIndex={0}
                  className="bc-row-in hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer focus:outline-none focus:bg-blue-50/50 dark:focus:bg-blue-950/20"
                >
                  <td className="px-5 py-2.5 text-xs text-slate-500 whitespace-nowrap tabular-nums">{fmtDateTime(l.sentAt)}</td>
                  <td className="px-3 py-2.5 max-w-[240px]">
                    <span className="block text-slate-900 dark:text-white truncate">{l.recipientName || l.recipientEmail}</span>
                    {l.recipientName && <span className="block text-xs text-slate-500 truncate">{l.recipientEmail}</span>}
                  </td>
                  <td className="px-3 py-2.5 max-w-[360px]">
                    <span className="block text-slate-700 dark:text-slate-300 truncate">{l.subject}</span>
                    {l.errorMessage && <span className="block text-xs text-red-600 truncate">{l.errorMessage}</span>}
                  </td>
                  <td className="px-3 py-2.5 hidden lg:table-cell">
                    <Pill tone={l.campaignId ? 'blue' : l.category === 'TEST' ? 'violet' : 'slate'}>{emailTypeLabel(l.emailType, l.category)}</Pill>
                  </td>
                  <td className="px-5 py-2.5">
                    <StatusBadge status={l.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(logs.length > 0 || pageIndex > 0) && !showSkeleton && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
          <span className="tabular-nums">
            {nf(pageIndex * pageSize + (logs.length ? 1 : 0))}–{nf(pageIndex * pageSize + logs.length)} of {totalLabel}
          </span>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5">
              <span>Rows</span>
              <Select
                className="w-20"
                ariaLabel="Rows per page"
                value={String(pageSize)}
                onChange={(v) => setPageSize(Number(v))}
                options={PAGE_SIZES.map((n) => ({ value: String(n), label: String(n) }))}
              />
            </label>
            <Button size="sm" variant="ghost" disabled={pageIndex === 0 || loading} onClick={goPrev} icon={<ChevronLeft className="w-4 h-4" />} aria-label="Newer emails">
              Newer
            </Button>
            <Button size="sm" variant="ghost" disabled={!nextCursor || loading} onClick={goNext} aria-label="Older emails">
              Older <ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      )}

      <LogDrawer log={detail} lovs={lovs} onClose={() => setDetail(null)} />
    </Card>
  );
}

function LogDrawer({ log, lovs, onClose }: { log: EmailLog | null; lovs: BroadcastLovs; onClose: () => void }) {
  const { toast } = useToast();
  // Keep the last row while the drawer slides out
  const lastRef = React.useRef<EmailLog | null>(log);
  if (log) lastRef.current = log;
  const l = lastRef.current;
  if (!l) return null;
  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).then(() => toast.success('Copied'));
  };
  const statusExplain: Record<string, string> = {
    SENT: 'Your mail server accepted this email for delivery. It does not guarantee inbox placement — later bounces from the receiving provider are not visible here.',
    FAILED: 'The mail server refused or could not send this email after all retries.',
    BOUNCED: 'The recipient address does not exist (permanent bounce). It was added to the suppression list automatically.',
  };
  return (
    <Drawer
      open={Boolean(log)}
      onClose={onClose}
      title={l.subject}
      subtitle={
        <span className="flex items-center gap-2 flex-wrap">
          <StatusBadge status={l.status} />
          <span>Log #{l.logId}</span>
        </span>
      }
    >
      <p className="text-xs text-slate-500 dark:text-slate-400 mb-5 leading-relaxed">{statusExplain[l.status] || ''}</p>

      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 mb-6">
        <KeyValue label="Recipient">
          {l.recipientName ? (
            <>
              {l.recipientName}
              <span className="block text-xs text-slate-500">{l.recipientEmail}</span>
            </>
          ) : (
            l.recipientEmail
          )}
        </KeyValue>
        <KeyValue label="Customer account">{l.userId ? `User #${l.userId}` : 'Not linked to an account'}</KeyValue>
        <KeyValue label="Sent">{fmtDateTime(l.sentAt, true)} CT</KeyValue>
        <KeyValue label="From mailbox">{l.senderMailbox}</KeyValue>
        <KeyValue label="Email type">{emailTypeLabel(l.emailType, l.category)}</KeyValue>
        <KeyValue label="Category">{lovs.categories.find((c) => c.id === l.category)?.label || (l.category === 'TRANSACTIONAL' ? 'Automated (system)' : l.category === 'TEST' ? 'Test email' : l.category)}</KeyValue>
        <KeyValue label="Audience">{audienceLabel(l.targetMode, l.targetAudience)}</KeyValue>
        <KeyValue label="Region">{[l.state, l.country].filter(Boolean).join(', ') || '—'}</KeyValue>
        <KeyValue label="Sent by">{l.sentBy || 'system'}</KeyValue>
        <KeyValue label="Attempts">{l.attempts ?? 1}</KeyValue>
        {l.campaignId && <KeyValue label="Campaign" mono>{l.campaignId}</KeyValue>}
        <KeyValue label="Retained until">{fmtDate(l.retainUntil)}</KeyValue>
      </dl>

      {(l.messageId || l.smtpResponse || l.errorMessage) && (
        <div className="mb-6 rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
          {l.messageId && (
            <div className="px-4 py-3 flex items-start justify-between gap-3">
              <KeyValue label="SMTP message ID" mono>
                {l.messageId}
              </KeyValue>
              <button type="button" onClick={() => copy(l.messageId!)} className="p-1.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer" aria-label="Copy message ID">
                <Copy className="w-4 h-4" />
              </button>
            </div>
          )}
          {l.smtpResponse && (
            <div className="px-4 py-3">
              <KeyValue label="Server response" mono>
                {l.smtpResponse}
              </KeyValue>
            </div>
          )}
          {l.errorMessage && (
            <div className="px-4 py-3 bg-red-50/50 dark:bg-red-950/20">
              <dt className="text-xs text-red-600">Error</dt>
              <dd className="font-mono text-xs text-red-700 dark:text-red-300 mt-0.5 break-words">{l.errorMessage}</dd>
            </div>
          )}
        </div>
      )}

      <p className="text-xs font-medium text-slate-500 mb-1.5">Message content</p>
      <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed break-words max-h-[420px] overflow-y-auto">
        {l.bodyText || <span className="text-slate-400">No body was recorded for this email (sent before detailed logging was enabled).</span>}
      </div>
    </Drawer>
  );
}

export default LogsTab;
