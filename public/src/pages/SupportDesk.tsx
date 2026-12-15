import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  LifeBuoy,
  Search,
  RefreshCw,
  Send,
  Clock,
  CheckCircle2,
  AlertTriangle,
  MessageSquare,
  LogOut,
  User as UserIcon,
  ShieldCheck,
  Inbox,
  Loader2,
} from 'lucide-react';
import atcLogo from '../assets/ATC_Logo.png';
import { apiCall } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/Toast';
import ThemeToggle from '../components/ThemeToggle';
import { formatDateTime } from '../utils/dateFormatter';

interface ChatMessage {
  id: string;
  sender: 'CUSTOMER' | 'SUPPORT' | string;
  senderName?: string;
  message: string;
  timestamp: string;
}

interface SupportTicket {
  id: number;
  userId: number;
  subject: string;
  message: string;
  priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT' | string;
  status: 'OPEN' | 'IN_PROGRESS' | 'AWAITING_USER_ACTION' | 'RESOLVED' | 'CLOSED' | 'CLOSED_TIMEOUT' | string;
  createdAt: string;
  updatedAt?: string;
  user?: {
    userId?: number;
    fullName?: string;
    email?: string;
  };
  chatHistory?: ChatMessage[];
}

const STATUS_FILTERS = ['ALL', 'OPEN', 'IN_PROGRESS', 'AWAITING_USER_ACTION', 'RESOLVED', 'CLOSED'] as const;

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'OPEN':
      return 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30';
    case 'IN_PROGRESS':
      return 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30';
    case 'AWAITING_USER_ACTION':
      return 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30';
    case 'RESOLVED':
      return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30';
    default:
      return 'bg-slate-500/15 text-slate-600 dark:text-slate-400 border-slate-500/30';
  }
}

function priorityBadgeClass(priority: string): string {
  switch (priority) {
    case 'URGENT':
      return 'bg-rose-600 text-white';
    case 'HIGH':
      return 'bg-amber-500/20 text-amber-700 dark:text-amber-300';
    case 'LOW':
      return 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400';
    default:
      return 'bg-blue-500/15 text-blue-700 dark:text-blue-300';
  }
}

export default function SupportDesk() {
  const { user, logout } = useAuth();
  const { toast } = useToast();

  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const [replyText, setReplyText] = useState('');
  const [replyStatus, setReplyStatus] = useState<string>('AWAITING_USER_ACTION');
  const [sending, setSending] = useState(false);

  const fetchTickets = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      else setRefreshing(true);

      const res = await apiCall('/support/tickets', { method: 'GET' });
      const list: SupportTicket[] = Array.isArray(res?.tickets) ? res.tickets : [];
      setTickets(list);
      setSelectedTicketId((prev) => {
        if (prev && list.some((t) => t.id === prev)) return prev;
        return list.length > 0 ? list[0].id : null;
      });
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load support tickets');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchTickets(false);
    const interval = window.setInterval(() => fetchTickets(true), 30000);
    return () => window.clearInterval(interval);
  }, [fetchTickets]);

  const selectedTicket = useMemo(
    () => tickets.find((t) => t.id === selectedTicketId) || null,
    [tickets, selectedTicketId]
  );

  useEffect(() => {
    if (selectedTicket) {
      setReplyStatus(
        selectedTicket.status === 'OPEN'
          ? 'AWAITING_USER_ACTION'
          : selectedTicket.status === 'CLOSED_TIMEOUT'
          ? 'CLOSED'
          : selectedTicket.status
      );
    }
  }, [selectedTicket?.id]);

  const filteredTickets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tickets.filter((t) => {
      if (statusFilter !== 'ALL') {
        if (statusFilter === 'CLOSED') {
          if (t.status !== 'CLOSED' && t.status !== 'CLOSED_TIMEOUT') return false;
        } else if (t.status !== statusFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        String(t.id).includes(q) ||
        t.subject.toLowerCase().includes(q) ||
        (t.user?.email || '').toLowerCase().includes(q) ||
        (t.user?.fullName || '').toLowerCase().includes(q)
      );
    });
  }, [tickets, searchQuery, statusFilter]);

  const stats = useMemo(() => ({
    total: tickets.length,
    open: tickets.filter((t) => t.status === 'OPEN').length,
    inProgress: tickets.filter((t) => t.status === 'IN_PROGRESS').length,
    awaiting: tickets.filter((t) => t.status === 'AWAITING_USER_ACTION').length,
    resolved: tickets.filter((t) => t.status === 'RESOLVED' || t.status === 'CLOSED' || t.status === 'CLOSED_TIMEOUT').length,
  }), [tickets]);

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket) return;
    if (!replyText.trim() && replyStatus === selectedTicket.status) {
      toast.warning('Please write a reply or change the ticket status.');
      return;
    }

    setSending(true);
    try {
      const res = await apiCall(`/support/tickets/${selectedTicket.id}/reply`, {
        method: 'POST',
        body: JSON.stringify({
          response: replyText.trim() || undefined,
          status: replyStatus,
        }),
      });
      if (res?.success || res?.ticket) {
        toast.success(`Ticket #${selectedTicket.id} updated successfully.`);
        setReplyText('');
        await fetchTickets(true);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to send reply');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0b0f19] text-slate-900 dark:text-slate-100 flex flex-col">
      {/* TOP BAR */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <img src={atcLogo} alt="ATC Logo" className="h-8 w-auto object-contain dark:brightness-200" />
          <div className="h-6 w-px bg-slate-200 dark:bg-slate-800" />
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <LifeBuoy className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-sm font-bold leading-tight">ATC Support Desk</h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Customer Helpdesk Queue</p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => fetchTickets(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <ThemeToggle />

          <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
            <span className="font-semibold truncate max-w-[160px]">{user?.fullName || user?.email}</span>
          </div>

          <button
            type="button"
            onClick={() => logout()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 text-xs font-semibold hover:bg-rose-100 dark:hover:bg-rose-900/40 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </header>

      {/* STATS BAR */}
      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-5">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
            <div className="text-[11px] font-semibold text-slate-500 uppercase">Total Tickets</div>
            <div className="text-2xl font-extrabold mt-1">{stats.total}</div>
          </div>
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900/50 p-4">
            <div className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 uppercase flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" /> Open
            </div>
            <div className="text-2xl font-extrabold text-rose-600 dark:text-rose-400 mt-1">{stats.open}</div>
          </div>
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
            <div className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 uppercase">In Progress</div>
            <div className="text-2xl font-extrabold text-blue-600 dark:text-blue-400 mt-1">{stats.inProgress}</div>
          </div>
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
            <div className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 uppercase flex items-center gap-1">
              <Clock className="w-3 h-3" /> Awaiting User
            </div>
            <div className="text-2xl font-extrabold text-amber-600 dark:text-amber-400 mt-1">{stats.awaiting}</div>
          </div>
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 col-span-2 sm:col-span-1">
            <div className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 uppercase flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" /> Resolved / Closed
            </div>
            <div className="text-2xl font-extrabold text-emerald-600 dark:text-emerald-400 mt-1">{stats.resolved}</div>
          </div>
        </div>
      </div>

      {/* MAIN SPLIT PANE */}
      <main className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 flex-1 grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* LEFT: TICKET QUEUE */}
        <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl flex flex-col overflow-hidden max-h-[72vh]">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by #ID, subject, or customer email..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {STATUS_FILTERS.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                    statusFilter === st
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {st.replace(/_/g, ' ')}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {loading ? (
              <div className="p-10 flex flex-col items-center justify-center text-slate-400 gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                <span className="text-xs">Loading support queue...</span>
              </div>
            ) : filteredTickets.length === 0 ? (
              <div className="p-10 text-center text-slate-400 space-y-2">
                <Inbox className="w-8 h-8 mx-auto opacity-50" />
                <p className="text-xs font-medium">No tickets match the current filter.</p>
              </div>
            ) : (
              filteredTickets.map((ticket) => {
                const active = ticket.id === selectedTicketId;
                return (
                  <button
                    key={ticket.id}
                    type="button"
                    onClick={() => setSelectedTicketId(ticket.id)}
                    className={`w-full text-left p-4 transition-colors ${
                      active
                        ? 'bg-blue-50/80 dark:bg-blue-950/30 border-l-4 border-l-blue-600'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[11px] font-mono font-bold text-slate-500">#{ticket.id}</span>
                      <div className="flex items-center gap-1.5">
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${priorityBadgeClass(ticket.priority)}`}>
                          {ticket.priority}
                        </span>
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${statusBadgeClass(ticket.status)}`}>
                          {ticket.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                    </div>
                    <h3 className="text-xs font-bold text-slate-900 dark:text-white line-clamp-1">
                      {ticket.subject}
                    </h3>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="truncate max-w-[60%]">
                        {ticket.user?.fullName || 'Customer'} ({ticket.user?.email || `#${ticket.userId}`})
                      </span>
                      <span>{formatDateTime(ticket.createdAt)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* RIGHT: CONVERSATION & REPLY */}
        <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl flex flex-col overflow-hidden max-h-[72vh]">
          {!selectedTicket ? (
            <div className="flex-1 flex flex-col items-center justify-center p-10 text-slate-400 gap-2">
              <MessageSquare className="w-10 h-10 opacity-40" />
              <p className="text-sm font-semibold">Select a ticket to view conversation</p>
            </div>
          ) : (
            <>
              <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-xs font-mono font-bold text-blue-600 dark:text-blue-400">
                      Ticket #{selectedTicket.id}
                    </span>
                    <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${priorityBadgeClass(selectedTicket.priority)}`}>
                      {selectedTicket.priority}
                    </span>
                    <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${statusBadgeClass(selectedTicket.status)}`}>
                      {selectedTicket.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">{selectedTicket.subject}</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5">
                    <UserIcon className="w-3.5 h-3.5" />
                    {selectedTicket.user?.fullName || 'Customer'} — {selectedTicket.user?.email || `User #${selectedTicket.userId}`}
                  </p>
                </div>
                <div className="text-[11px] text-slate-400">
                  Opened {formatDateTime(selectedTicket.createdAt)}
                </div>
              </div>

              {/* CHAT THREAD */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3 bg-slate-50/60 dark:bg-slate-950/40">
                {(selectedTicket.chatHistory || []).map((msg) => {
                  const isStaff = msg.sender === 'SUPPORT';
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isStaff ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[85%] rounded-2xl px-4 py-3 text-xs leading-relaxed shadow-xs ${
                          isStaff
                            ? 'bg-blue-600 text-white rounded-br-sm'
                            : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-bl-sm'
                        }`}
                      >
                        <div className={`text-[10px] font-bold mb-1 ${isStaff ? 'text-blue-100' : 'text-slate-400'}`}>
                          {msg.senderName || (isStaff ? 'Support Engineer' : 'Customer')} • {formatDateTime(msg.timestamp)}
                        </div>
                        <p className="whitespace-pre-wrap">{msg.message}</p>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* REPLY COMPOSER */}
              <form onSubmit={handleSendReply} className="p-4 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
                <textarea
                  rows={3}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      handleSendReply(e);
                    }
                  }}
                  placeholder="Write your support response... (Ctrl+Enter to send)"
                  className="w-full rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 px-3.5 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <label htmlFor="ticket-status" className="text-[11px] font-semibold text-slate-500">
                      Set Status:
                    </label>
                    <select
                      id="ticket-status"
                      value={replyStatus}
                      onChange={(e) => setReplyStatus(e.target.value)}
                      className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="OPEN">OPEN</option>
                      <option value="IN_PROGRESS">IN PROGRESS</option>
                      <option value="AWAITING_USER_ACTION">AWAITING USER ACTION</option>
                      <option value="RESOLVED">RESOLVED</option>
                      <option value="CLOSED">CLOSED</option>
                    </select>
                  </div>

                  <button
                    type="submit"
                    disabled={sending}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold shadow-sm transition-colors"
                  >
                    {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    Send Reply
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
