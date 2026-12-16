import React, { useCallback, useEffect, useState } from 'react';
import { Ban, Eye, Inbox, ListChecks, Pause, Play, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { apiCall } from '../../services/api';
import { useToast } from '../Toast';
import {
  type BroadcastLovs,
  type Campaign,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  Drawer,
  EmptyState,
  KeyValue,
  LoadingBar,
  TableSkeleton,
  Skeleton,
  rowIn,
  useMinDuration,
  Pager,
  ProgressBar,
  Segmented,
  Select,
  StatusBadge,
  audienceLabel,
  cx,
  fmtDate,
  fmtDateTime,
  fmtRelative,
  inputCls,
  nf,
  useDebounced,
} from './shared';

const PAGE = 20;
const ACTIVE = ['QUEUED', 'PROCESSING', 'PAUSED', 'SCHEDULED', 'ACTIVE_RECURRING'];

type Action = 'pause' | 'resume' | 'cancel' | 'retry-failed';

export function CampaignsTab({
  lovs,
  focusId,
  onViewLogs,
  onChanged,
}: {
  lovs: BroadcastLovs;
  focusId?: string | null;
  onViewLogs: (campaignId: string) => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const [items, setItems] = useState<Campaign[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [status, setStatus] = useState<'ALL' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED'>('ALL');
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [detail, setDetail] = useState<Campaign | null>(null);
  const [pending, setPending] = useState<{ action: Action; campaign: Campaign } | null>(null);
  const [acting, setActing] = useState(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
        if (status !== 'ALL') qs.set('status', status);
        if (debounced.trim()) qs.set('search', debounced.trim());
        const res = await apiCall(`/admin/broadcasts/history?${qs}`);
        if (res?.success) {
          setItems(res.history || []);
          setTotal(res.total || 0);
          setDetail((d) => (d ? (res.history || []).find((c: Campaign) => c.id === d.id) || d : d));
        }
      } catch {
        if (!silent) setItems([]);
      } finally {
        if (!silent) {
          setLoading(false);
          setLoadedOnce(true);
        }
      }
    },
    [offset, status, debounced]
  );

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => setOffset(0), [status, debounced]);

  // Live refresh while anything is in flight
  const hasActive = items.some((c) => ACTIVE.includes(c.status));
  useEffect(() => {
    if (!hasActive) return;
    const t = setInterval(() => load(true), 5000);
    return () => clearInterval(t);
  }, [hasActive, load]);

  useEffect(() => {
    if (!focusId) return;
    apiCall(`/admin/broadcasts/job/${encodeURIComponent(focusId)}`)
      .then((res) => res?.job && setDetail(res.job))
      .catch(() => {});
  }, [focusId]);

  // First load: skeleton (held >= 350ms so it never flashes). Later loads: keep rows, dim + top bar.
  const showSkeleton = useMinDuration(loading && !loadedOnce);
  const refreshing = loading && loadedOnce;

  const runAction = async () => {
    if (!pending) return;
    setActing(true);
    try {
      const res = await apiCall(`/admin/broadcasts/${encodeURIComponent(pending.campaign.id)}/${pending.action}`, { method: 'POST' });
      const msg =
        pending.action === 'retry-failed'
          ? `${res?.result?.requeued ?? 0} failed email(s) re-queued.`
          : `Campaign ${pending.action === 'cancel' ? 'cancelled' : pending.action === 'pause' ? 'paused' : 'resumed'}.`;
      toast.success(msg);
      setPending(null);
      await load(true);
      onChanged();
    } catch (err: any) {
      toast.error(err?.message || 'Action failed');
    } finally {
      setActing(false);
    }
  };

  const catLabel = (id: string) => lovs.categories.find((c) => c.id === id)?.label || id;

  return (
    <Card>
      <CardHeader
        icon={<ListChecks className="w-4 h-4" />}
        title="Campaigns"
        subtitle={`Every broadcast from the last ${lovs.retentionMonths} months, with live delivery progress`}
        actions={
          <Button size="sm" variant="ghost" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={() => load()}>
            Refresh
          </Button>
        }
      />
      <div className="flex flex-col sm:flex-row gap-3 px-5 py-3 border-b border-slate-100 dark:border-slate-800">
        <Segmented
          value={status}
          onChange={setStatus}
          options={[
            { value: 'ALL', label: 'All' },
            { value: 'ACTIVE', label: 'Active' },
            { value: 'COMPLETED', label: 'Completed' },
            { value: 'CANCELLED', label: 'Cancelled' },
          ]}
        />
        <div className="relative sm:ml-auto sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search subject or campaign ID" className={cx(inputCls, 'pl-9')} />
        </div>
      </div>

      <LoadingBar active={refreshing} />
      {showSkeleton ? (
        <TableSkeleton rows={5} cols={[{ w: 'w-64', sub: 'w-40', grow: true }, { w: 'w-28', sub: 'w-20' }, { w: 'w-44', sub: 'w-32' }, { w: 'w-16' }, { w: 'w-24' }]} />
      ) : items.length === 0 ? (
        <EmptyState icon={<Inbox className="w-5 h-5" />} title="No campaigns found" description="Campaigns you send from the Compose tab will appear here with their delivery progress." />
      ) : (
        <div className={cx('overflow-x-auto bc-content-in', refreshing ? 'bc-refreshing' : 'bc-settled')} aria-busy={refreshing}>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40">
                <th className="px-5 py-2.5 font-medium">Campaign</th>
                <th className="px-3 py-2.5 font-medium hidden md:table-cell">Audience</th>
                <th className="px-3 py-2.5 font-medium w-56">Delivery</th>
                <th className="px-3 py-2.5 font-medium">Status</th>
                <th className="px-5 py-2.5 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((c, i) => {
                const anim = rowIn(i);
                const done = c.sentCount + c.failedCount + c.bouncedCount;
                const emailOn = c.channels?.email !== false;
                return (
                  <tr key={c.id} className={cx('hover:bg-slate-50/60 dark:hover:bg-slate-800/30 align-top', anim.className)} style={anim.style}>
                    <td className="px-5 py-3">
                      <button type="button" onClick={() => setDetail(c)} className="block w-full max-w-[300px] text-left cursor-pointer group">
                        <span className="block font-medium text-slate-900 dark:text-white group-hover:text-blue-600 truncate">{c.title}</span>
                        <span className="block text-xs text-slate-500 mt-0.5">
                          {catLabel(c.category)} · {fmtDateTime(c.createdAt)}
                        </span>
                      </button>
                    </td>
                    <td className="px-3 py-3 hidden md:table-cell">
                      <span className="block text-slate-700 dark:text-slate-300">{audienceLabel(c.targetMode, c.targetAudience)}</span>
                      <span className="block text-xs text-slate-500 mt-0.5">{c.country ? `${c.country}${c.state ? ` · ${c.state}` : ''}` : 'All countries'}</span>
                    </td>
                    <td className="px-3 py-3">
                      {emailOn ? (
                        <>
                          <ProgressBar
                            segments={[
                              { value: c.sentCount, className: 'bg-emerald-500' },
                              { value: c.failedCount + c.bouncedCount, className: 'bg-red-500' },
                              { value: c.skippedCount, className: 'bg-slate-300 dark:bg-slate-600' },
                              { value: c.pendingCount, className: 'bg-slate-100 dark:bg-slate-800' },
                            ]}
                          />
                          <span className="block text-xs text-slate-500 mt-1.5 tabular-nums">
                            {nf(c.sentCount)} sent
                            {c.failedCount + c.bouncedCount > 0 && <span className="text-red-600"> · {nf(c.failedCount + c.bouncedCount)} failed</span>}
                            {c.pendingCount > 0 && <span> · {nf(c.pendingCount)} queued</span>}
                            {c.totalRecipients > 0 && <span className="text-slate-400"> / {nf(c.totalRecipients)}</span>}
                            {done === 0 && c.totalRecipients === 0 && c.status === 'SCHEDULED' && <span className="text-slate-400"> · not started</span>}
                          </span>
                        </>
                      ) : (
                        <span className="text-xs text-slate-500">In-app banner only</span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <StatusBadge status={c.status} />
                      {c.status === 'SCHEDULED' && c.nextRunAt && <span className="block text-xs text-slate-500 mt-1">{fmtRelative(c.nextRunAt)}</span>}
                      {c.status === 'ACTIVE_RECURRING' && c.nextRunAt && <span className="block text-xs text-slate-500 mt-1">next {fmtRelative(c.nextRunAt)}</span>}
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
                        {['PROCESSING', 'QUEUED'].includes(c.status) && (
                          <Button size="sm" variant="ghost" icon={<Pause className="w-3.5 h-3.5" />} onClick={() => setPending({ action: 'pause', campaign: c })}>
                            Pause
                          </Button>
                        )}
                        {c.status === 'PAUSED' && (
                          <Button size="sm" variant="ghost" icon={<Play className="w-3.5 h-3.5" />} onClick={() => setPending({ action: 'resume', campaign: c })}>
                            Resume
                          </Button>
                        )}
                        {c.failedCount > 0 && !['CANCELLED'].includes(c.status) && (
                          <Button size="sm" variant="ghost" icon={<RotateCcw className="w-3.5 h-3.5" />} onClick={() => setPending({ action: 'retry-failed', campaign: c })}>
                            Retry
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" icon={<Eye className="w-3.5 h-3.5" />} onClick={() => setDetail(c)} aria-label="View details">
                          View
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {total > PAGE && <Pager total={total} limit={PAGE} offset={offset} onChange={setOffset} />}

      <CampaignDrawer
        campaign={detail}
        lovs={lovs}
        onClose={() => setDetail(null)}
        onAction={(action) => detail && setPending({ action, campaign: detail })}
        onViewLogs={(id) => {
          setDetail(null);
          onViewLogs(id);
        }}
      />

      <ConfirmDialog
        open={Boolean(pending)}
        loading={acting}
        tone={pending?.action === 'cancel' ? 'danger' : 'primary'}
        title={
          pending?.action === 'cancel'
            ? 'Cancel this campaign?'
            : pending?.action === 'pause'
            ? 'Pause this campaign?'
            : pending?.action === 'resume'
            ? 'Resume this campaign?'
            : 'Retry failed emails?'
        }
        confirmLabel={pending?.action === 'cancel' ? 'Cancel campaign' : pending?.action === 'retry-failed' ? 'Retry' : pending?.action === 'pause' ? 'Pause' : 'Resume'}
        message={
          pending?.action === 'cancel' ? (
            <>Emails not yet sent ({nf(pending.campaign.pendingCount)}) will be dropped and any future repeats stopped. Emails already delivered can’t be recalled.</>
          ) : pending?.action === 'pause' ? (
            <>Sending stops after the current batch. Queued emails stay in the queue until you resume.</>
          ) : pending?.action === 'resume' ? (
            <>The remaining {nf(pending.campaign.pendingCount)} email(s) will continue at the normal safe rate.</>
          ) : (
            <>{nf(pending?.campaign.failedCount)} email(s) that failed with temporary errors will be queued again. Hard bounces stay excluded.</>
          )
        }
        onCancel={() => setPending(null)}
        onConfirm={runAction}
      />
    </Card>
  );
}

interface QueueRow {
  queueId: string;
  runNo: number;
  email: string;
  name: string | null;
  country: string | null;
  state: string | null;
  status: string;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  sentAt: string | null;
}

function CampaignDrawer({
  campaign,
  lovs,
  onClose,
  onAction,
  onViewLogs,
}: {
  campaign: Campaign | null;
  lovs: BroadcastLovs;
  onClose: () => void;
  onAction: (a: Action) => void;
  onViewLogs: (id: string) => void;
}) {
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [status, setStatus] = useState('ALL');
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const showSkeleton = useMinDuration(loading && !loadedOnce);
  const refreshing = loading && loadedOnce;

  useEffect(() => {
    setOffset(0);
    setStatus('ALL');
    setLoadedOnce(false);
  }, [campaign?.id]);

  useEffect(() => {
    if (!campaign) return;
    let cancelled = false;
    setLoading(true);
    const qs = new URLSearchParams({ limit: '25', offset: String(offset) });
    if (status !== 'ALL') qs.set('status', status);
    apiCall(`/admin/broadcasts/${encodeURIComponent(campaign.id)}/recipients?${qs}`)
      .then((res) => {
        if (cancelled) return;
        setRows(res?.items || []);
        setTotal(res?.total || 0);
      })
      .catch(() => !cancelled && setRows([]))
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        setLoadedOnce(true);
      });
    return () => {
      cancelled = true;
    };
  }, [campaign?.id, campaign?.sentCount, offset, status]);

  // Keep the last campaign while the drawer slides out
  const lastRef = React.useRef<Campaign | null>(campaign);
  if (campaign) lastRef.current = campaign;
  const c = lastRef.current;
  if (!c) return null;
  const failed = c.failedCount + c.bouncedCount;

  return (
    <Drawer
      open={Boolean(campaign)}
      onClose={onClose}
      width="max-w-2xl"
      title={c.title}
      subtitle={
        <span className="flex items-center gap-2 flex-wrap">
          <StatusBadge status={c.status} />
          <span className="font-mono">{c.id}</span>
        </span>
      }
      footer={
        <>
          {['PROCESSING', 'QUEUED'].includes(c.status) && (
            <Button icon={<Pause className="w-4 h-4" />} onClick={() => onAction('pause')}>
              Pause
            </Button>
          )}
          {c.status === 'PAUSED' && (
            <Button icon={<Play className="w-4 h-4" />} onClick={() => onAction('resume')}>
              Resume
            </Button>
          )}
          {c.failedCount > 0 && c.status !== 'CANCELLED' && (
            <Button icon={<RotateCcw className="w-4 h-4" />} onClick={() => onAction('retry-failed')}>
              Retry failed
            </Button>
          )}
          {!['COMPLETED', 'CANCELLED'].includes(c.status) && (
            <Button variant="danger" icon={<Ban className="w-4 h-4" />} onClick={() => onAction('cancel')}>
              Cancel campaign
            </Button>
          )}
          <Button variant="primary" onClick={() => onViewLogs(c.id)}>
            Open in email logs
          </Button>
        </>
      }
    >
      {c.statusReason && <div className="mb-4 p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-600 dark:text-slate-300">{c.statusReason}</div>}

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-5">
        {[
          { l: 'Recipients', v: c.totalRecipients, cls: 'text-slate-900 dark:text-white' },
          { l: 'Sent', v: c.sentCount, cls: 'text-emerald-600' },
          { l: 'Failed', v: failed, cls: failed ? 'text-red-600' : 'text-slate-900 dark:text-white' },
          { l: 'Queued', v: c.pendingCount, cls: 'text-blue-600' },
          { l: 'Skipped', v: c.skippedCount, cls: 'text-slate-500' },
        ].map((s) => (
          <div key={s.l} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800">
            <p className="text-xs text-slate-500">{s.l}</p>
            <p className={cx('text-lg font-semibold tabular-nums mt-0.5', s.cls)}>{nf(s.v)}</p>
          </div>
        ))}
      </div>

      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 mb-6">
        <KeyValue label="Audience">{audienceLabel(c.targetMode, c.targetAudience)}</KeyValue>
        <KeyValue label="Region">{c.country ? `${c.country}${c.state ? ` · ${c.state}` : ''}` : 'All countries'}</KeyValue>
        <KeyValue label="Category · priority">
          {lovs.categories.find((x) => x.id === c.category)?.label || c.category} · {c.priority}
        </KeyValue>
        <KeyValue label="From">{c.senderMailbox}</KeyValue>
        <KeyValue label="Channels">{[c.channels?.inApp && 'In-app banner', c.channels?.email && 'Email'].filter(Boolean).join(' + ')}</KeyValue>
        <KeyValue label="Schedule">
          {c.scheduleMode === 'SCHEDULED' ? `Scheduled for ${fmtDateTime(c.scheduledAt)} CT` : 'Sent immediately'} · {c.durationDays} day(s) ·{' '}
          {lovs.repeatCadences.find((r) => r.id === c.repeatCadence)?.label || c.repeatCadence}
        </KeyValue>
        <KeyValue label="Created">
          {fmtDateTime(c.createdAt)} CT by {c.createdBy || '—'}
        </KeyValue>
        <KeyValue label="Finished">{c.completedAt ? `${fmtDateTime(c.completedAt)} CT` : c.nextRunAt ? `Next run ${fmtDateTime(c.nextRunAt)} CT` : '—'}</KeyValue>
        <KeyValue label="Runs">{c.runCount}</KeyValue>
        <KeyValue label="Retained until">{fmtDate(c.retainUntil)}</KeyValue>
      </dl>

      <div className="mb-6">
        <p className="text-xs font-medium text-slate-500 mb-1.5">Message</p>
        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed break-words">{c.message}</div>
      </div>

      {c.channels?.email !== false && (
        <div>
          <div className="flex items-center justify-between gap-3 mb-2">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">Recipients</p>
            <Select
              className="w-40"
              ariaLabel="Filter recipients by status"
              value={status}
              onChange={(v) => {
                setStatus(v);
                setOffset(0);
              }}
              options={[
                { value: 'ALL', label: 'All statuses' },
                { value: 'SENT', label: 'Accepted' },
                { value: 'PENDING', label: 'Queued' },
                { value: 'FAILED', label: 'Failed' },
                { value: 'BOUNCED', label: 'Bounced' },
                { value: 'SKIPPED', label: 'Skipped' },
                { value: 'CANCELLED', label: 'Cancelled' },
              ]}
            />
          </div>
          <div className="relative border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <LoadingBar active={refreshing} />
            {showSkeleton ? (
              <div role="status" aria-label="Loading recipients" className="divide-y divide-slate-100 dark:divide-slate-800">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="space-y-1.5">
                      <Skeleton className={i % 2 ? 'h-3 w-32' : 'h-3 w-44'} />
                      <Skeleton className={i % 2 ? 'h-2.5 w-48' : 'h-2.5 w-36'} />
                    </div>
                    <Skeleton className="h-5 w-16 rounded-md" />
                  </div>
                ))}
              </div>
            ) : rows.length === 0 ? (
              <p className="p-4 text-sm text-slate-400 bc-content-in">No recipients with this status.</p>
            ) : (
              <ul className={cx('divide-y divide-slate-100 dark:divide-slate-800', refreshing ? 'bc-refreshing' : 'bc-settled')}>
                {rows.map((r, i) => (
                  <li key={r.queueId} className={cx('px-4 py-2.5 flex items-start justify-between gap-3', rowIn(i).className)} style={rowIn(i).style}>
                    <div className="min-w-0">
                      <p className="text-sm text-slate-900 dark:text-white truncate">{r.name || r.email}</p>
                      <p className="text-xs text-slate-500 truncate">
                        {r.name ? r.email : ''}
                        {r.sentAt ? `${r.name ? ' · ' : ''}${fmtDateTime(r.sentAt)}` : ''}
                        {r.status === 'PENDING' && r.attempts > 0 ? ` · retry ${fmtRelative(r.nextAttemptAt)}` : ''}
                      </p>
                      {r.lastError && <p className="text-xs text-red-600 mt-0.5 break-words">{r.lastError}</p>}
                    </div>
                    <StatusBadge status={r.status} />
                  </li>
                ))}
              </ul>
            )}
            {total > 25 && <Pager total={total} limit={25} offset={offset} onChange={setOffset} />}
          </div>
        </div>
      )}
    </Drawer>
  );
}

export default CampaignsTab;
