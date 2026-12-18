import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Search, Trash2, UserX } from 'lucide-react';
import { apiCall } from '../../services/api';
import { useToast } from '../Toast';
import {
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  Field,
  LoadingBar,
  Skeleton,
  TableSkeleton,
  rowIn,
  useMinDuration,
  Pager,
  Pill,
  Select,
  cx,
  fmtDateTime,
  inputCls,
  nf,
  useDebounced,
} from './shared';

interface Suppression {
  email: string;
  reason: string;
  source: string | null;
  note: string | null;
  userId: number | null;
  createdBy: string | null;
  createdAt: string;
}

const PAGE = 50;
const REASONS: Record<string, { label: string; tone: 'slate' | 'amber' | 'red' | 'violet' }> = {
  UNSUBSCRIBED: { label: 'Unsubscribed', tone: 'slate' },
  HARD_BOUNCE: { label: 'Hard bounce', tone: 'red' },
  COMPLAINT: { label: 'Spam complaint', tone: 'amber' },
  MANUAL: { label: 'Blocked by admin', tone: 'violet' },
};

const SOURCES: Record<string, string> = {
  ONE_CLICK_HEADER: 'One-click (mail app)',
  EMAIL_LINK: 'Unsubscribe link',
  SMTP: 'Automatic (SMTP bounce)',
  ADMIN: 'Admin',
};

export function SuppressionTab({ onChanged }: { onChanged: () => void }) {
  const { toast } = useToast();
  const [items, setItems] = useState<Suppression[]>([]);
  const [total, setTotal] = useState(0);
  const [byReason, setByReason] = useState<Record<string, number>>({});
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [reason, setReason] = useState('ALL');

  const [newEmails, setNewEmails] = useState('');
  const [newReason, setNewReason] = useState('MANUAL');
  const [newNote, setNewNote] = useState('');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Suppression | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
      if (debounced.trim()) qs.set('search', debounced.trim());
      if (reason !== 'ALL') qs.set('reason', reason);
      const res = await apiCall(`/admin/broadcasts/suppressions?${qs}`);
      if (res?.success) {
        setItems(res.items || []);
        setTotal(res.total || 0);
        setByReason(res.byReason || {});
      }
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }, [offset, debounced, reason]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => setOffset(0), [debounced, reason]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmails.trim()) return;
    setAdding(true);
    try {
      const res = await apiCall('/admin/broadcasts/suppressions', {
        method: 'POST',
        body: JSON.stringify({ email: newEmails, reason: newReason, note: newNote }),
      });
      const added = res?.added?.length || 0;
      const invalid = res?.invalid?.length || 0;
      if (added) toast.success(`${added} address${added === 1 ? '' : 'es'} added to the suppression list.`);
      if (invalid) toast.warning(`${invalid} invalid address${invalid === 1 ? '' : 'es'} skipped: ${res.invalid.slice(0, 3).join(', ')}`);
      setNewEmails('');
      setNewNote('');
      load();
      onChanged();
    } catch (err: any) {
      toast.error(err?.message || 'Could not add addresses');
    } finally {
      setAdding(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    try {
      await apiCall(`/admin/broadcasts/suppressions/${encodeURIComponent(removing.email)}`, { method: 'DELETE' });
      toast.success(`${removing.email} can receive announcements again.`);
      setRemoving(null);
      load();
      onChanged();
    } catch (err: any) {
      toast.error(err?.message || 'Could not remove address');
    } finally {
      setRemoveBusy(false);
    }
  };

  const showSkeleton = useMinDuration(loading && !loadedOnce);
  const refreshing = loading && loadedOnce;

  const totalAll = Object.values(byReason).reduce((a, b) => a + b, 0);

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-5 items-start">
      <Card>
        <CardHeader
          icon={<UserX className="w-4 h-4" />}
          title="Suppression list"
          subtitle="These addresses never receive broadcast emails. Automated account emails (invoices, security alerts) are not affected."
        />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 px-5 py-4 border-b border-slate-100 dark:border-slate-800">
          {Object.entries(REASONS).map(([k, v]) => (
            <button
              key={k}
              type="button"
              onClick={() => setReason(reason === k ? 'ALL' : k)}
              className={cx(
                'bc-press text-left p-3 rounded-xl border cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
                reason === k ? 'border-blue-500 ring-1 ring-blue-500' : 'border-slate-200 dark:border-slate-800 hover:border-slate-300'
              )}
            >
              <p className="text-xs text-slate-500">{v.label}</p>
              {showSkeleton ? (
                <Skeleton className="h-6 w-12 mt-0.5" />
              ) : (
                <p className="text-lg font-semibold text-slate-900 dark:text-white tabular-nums bc-content-in">{nf(byReason[k] || 0)}</p>
              )}
            </button>
          ))}
        </div>
        <div className="flex flex-col sm:flex-row gap-2.5 px-5 py-3 border-b border-slate-100 dark:border-slate-800">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search email" className={cx(inputCls, 'pl-9')} aria-label="Search suppression list" />
          </div>
          <Select
            className="sm:w-48"
            ariaLabel="Reason"
            value={reason}
            onChange={setReason}
            options={[{ value: 'ALL', label: `All reasons (${nf(totalAll)})` }, ...Object.entries(REASONS).map(([k, v]) => ({ value: k, label: v.label }))]}
          />
        </div>

        <LoadingBar active={refreshing} />
        {showSkeleton ? (
          <TableSkeleton rows={6} cols={[{ w: 'w-56', grow: true }, { w: 'w-24' }, { w: 'w-32' }, { w: 'w-28' }, { w: 'w-16' }]} />
        ) : items.length === 0 && !refreshing ? (
          <EmptyState icon={<UserX className="w-5 h-5" />} title="Nobody is suppressed" description="Customers who unsubscribe and addresses that hard-bounce are added here automatically." />
        ) : (
          <div className={cx('overflow-x-auto bc-content-in', refreshing ? 'bc-refreshing' : 'bc-settled')} aria-busy={refreshing}>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40">
                  <th className="px-5 py-2.5 font-medium">Email</th>
                  <th className="px-3 py-2.5 font-medium">Reason</th>
                  <th className="px-3 py-2.5 font-medium hidden md:table-cell">Source</th>
                  <th className="px-3 py-2.5 font-medium hidden md:table-cell">Added (CT)</th>
                  <th className="px-5 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((s, i) => (
                  <tr key={s.email} className={cx('hover:bg-slate-50/60 dark:hover:bg-slate-800/30', rowIn(i).className)} style={rowIn(i).style}>
                    <td className="px-5 py-2.5 max-w-[280px]">
                      <span className="block text-slate-900 dark:text-white truncate">{s.email}</span>
                      {s.note && <span className="block text-xs text-slate-500 truncate" title={s.note}>{s.note}</span>}
                    </td>
                    <td className="px-3 py-2.5">
                      <Pill tone={REASONS[s.reason]?.tone || 'slate'}>{REASONS[s.reason]?.label || s.reason}</Pill>
                    </td>
                    <td className="px-3 py-2.5 hidden md:table-cell text-xs text-slate-500">{SOURCES[s.source || ''] || s.source || '—'}</td>
                    <td className="px-3 py-2.5 hidden md:table-cell text-xs text-slate-500 whitespace-nowrap">{fmtDateTime(s.createdAt)}</td>
                    <td className="px-5 py-2.5 text-right">
                      <Button size="sm" variant="ghost" icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => setRemoving(s)} aria-label={`Remove ${s.email}`}>
                        Remove
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {total > PAGE && <Pager total={total} limit={PAGE} offset={offset} onChange={setOffset} />}
      </Card>

      <Card>
        <CardHeader icon={<Plus className="w-4 h-4" />} title="Add addresses" subtitle="Block one or many addresses from broadcasts" />
        <form onSubmit={add} className="p-5 space-y-4">
          <Field label="Email addresses" htmlFor="supp-emails" hint="Separate with commas, spaces or new lines (max 500).">
            <textarea id="supp-emails" rows={5} value={newEmails} onChange={(e) => setNewEmails(e.target.value)} placeholder="name@example.com" className={cx(inputCls, 'h-auto py-2.5 resize-y')} />
          </Field>
          <Field label="Reason" htmlFor="supp-reason">
            <Select
              id="supp-reason"
              value={newReason}
              onChange={setNewReason}
              options={[
                { value: 'MANUAL', label: 'Blocked by admin' },
                { value: 'UNSUBSCRIBED', label: 'Asked to unsubscribe' },
                { value: 'COMPLAINT', label: 'Spam complaint' },
                { value: 'HARD_BOUNCE', label: 'Address does not exist' },
              ]}
            />
          </Field>
          <Field label="Note (optional)" htmlFor="supp-note">
            <input id="supp-note" value={newNote} onChange={(e) => setNewNote(e.target.value)} className={inputCls} placeholder="e.g. requested via support ticket #123" />
          </Field>
          <Button type="submit" variant="primary" className="w-full" loading={adding} disabled={!newEmails.trim()} icon={<Plus className="w-4 h-4" />}>
            Add to suppression list
          </Button>
        </form>
      </Card>

      <ConfirmDialog
        open={Boolean(removing)}
        title="Remove from suppression list?"
        confirmLabel="Remove"
        loading={removeBusy}
        onCancel={() => setRemoving(null)}
        onConfirm={remove}
        message={
          removing?.reason === 'UNSUBSCRIBED' ? (
            <>
              <strong>{removing.email}</strong> unsubscribed themselves. Only remove them if they asked to receive announcements again — emailing people who opted out leads to spam complaints.
            </>
          ) : removing?.reason === 'HARD_BOUNCE' ? (
            <>
              <strong>{removing.email}</strong> bounced as non-existent. Remove only if the address has been fixed — repeated bounces hurt your sender reputation.
            </>
          ) : (
            <>
              <strong>{removing?.email}</strong> will receive future broadcast emails again.
            </>
          )
        }
      />
    </div>
  );
}

export default SuppressionTab;
