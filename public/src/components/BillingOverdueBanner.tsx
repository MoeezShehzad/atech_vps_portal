import React, { useEffect, useState } from 'react';
import { AlertTriangle, Clock, CreditCard, ShieldAlert } from 'lucide-react';
import { apiCall } from '../services/api';
import { useAuth } from '../context/AuthContext';
import StripePaymentModal from './StripePaymentModal';

interface LifecycleBannerData {
  viewId: number | null;
  subscriptionId: number;
  vpsId: number;
  vmName?: string;
  planName: string;
  status: string;
  outstandingBalance: number;
  graceEndsAt?: string | null;
  deletionScheduledAt?: string | null;
}

interface BillingOverdueBannerProps {
  onOpenBilling: () => void;
}

function formatUtcAndCentral(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const utc = d.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
  try {
    const central = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      month: 'short',
      day: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(d);
    return `${utc} (${central})`;
  } catch {
    return utc;
  }
}

function formatRemaining(iso?: string | null): string {
  if (!iso) return '';
  const diffMs = new Date(iso).getTime() - Date.now();
  if (diffMs <= 0) return 'Imminent';
  const days = Math.floor(diffMs / 86_400_000);
  const hours = Math.floor((diffMs % 86_400_000) / 3_600_000);
  if (days >= 1) return `${days} day${days === 1 ? '' : 's'}, ${hours}h remaining`;
  return `${Math.max(1, hours)} hour${hours === 1 ? '' : 's'} remaining`;
}

export default function BillingOverdueBanner({ onOpenBilling }: BillingOverdueBannerProps) {
  const { user } = useAuth();
  const [banner, setBanner] = useState<LifecycleBannerData | null>(null);
  const [showStripeModal, setShowStripeModal] = useState(false);

  const loadBanner = () => {
    apiCall('/billing/lifecycle/banner')
      .then((res) => {
        if (res?.showBanner && res?.banner) {
          setBanner(res.banner);
        } else {
          setBanner(null);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadBanner();
  }, []);

  if (!banner) return null;

  const isGrace = banner.status === 'GRACE';
  const isExpired = banner.status === 'EXPIRED';
  const isCritical = ['SUSPENDED', 'OVERDUE_60', 'CANCELLED_OVERDUE', 'DELETION_WARNING'].includes(banner.status);

  const handleActionClick = () => {
    apiCall('/billing/lifecycle/banner/acknowledge', {
      method: 'POST',
      body: JSON.stringify({
        viewId: banner.viewId,
        subscriptionId: banner.subscriptionId,
      }),
    }).catch(() => {});
    setShowStripeModal(true);
  };

  return (
    <div
      role="alert"
      className={`mb-6 rounded-2xl border p-4 sm:p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
        isCritical
          ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-100'
          : isGrace
          ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-100'
          : 'bg-slate-100 dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100'
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`p-2 rounded-xl shrink-0 mt-0.5 ${
            isCritical
              ? 'bg-rose-600 text-white'
              : isGrace
              ? 'bg-amber-500 text-white'
              : 'bg-slate-700 text-white'
          }`}
        >
          {isCritical ? (
            <ShieldAlert className="w-5 h-5" />
          ) : isGrace ? (
            <Clock className="w-5 h-5" />
          ) : (
            <AlertTriangle className="w-5 h-5" />
          )}
        </div>

        <div className="space-y-1 text-xs sm:text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-extrabold tracking-tight">
              {isGrace
                ? `Renewal Retry in Progress — No Late Fee (${banner.planName})`
                : isExpired
                ? `Subscription Ended — VMs Paused (${banner.planName})`
                : `Balance Due ($${Number(banner.outstandingBalance).toFixed(2)} USD) — VMs Temporarily Paused`}
            </span>
            {banner.deletionScheduledAt && !isGrace && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white">
                {formatRemaining(banner.deletionScheduledAt)}
              </span>
            )}
          </div>

          <p className="text-xs opacity-90 leading-relaxed">
            {isGrace && banner.graceEndsAt ? (
              <>
                Your VMs remain online with <strong>$0 late fee</strong> while we run up to 3 automatic payment retries (every 6 hours, until{' '}
                <strong>{formatUtcAndCentral(banner.graceEndsAt)}</strong>). You can settle{' '}
                <strong>${Number(banner.outstandingBalance).toFixed(2)}</strong> anytime to avoid a pause and a flat 10% monthly late fee.
              </>
            ) : (
              <>
                Controls and storage for <strong>{banner.vmName || `VPS #${banner.vpsId}`}</strong> are temporarily paused while your data stays safely preserved.
                {banner.deletionScheduledAt ? (
                  <>
                    {' '}
                    Please settle the balance before{' '}
                    <strong>{formatUtcAndCentral(banner.deletionScheduledAt)}</strong> (Day 90 retention date) to keep your data and restore full access smoothly.
                  </>
                ) : null}
              </>
            )}
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={handleActionClick}
        className={`shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs shadow-xs transition-all cursor-pointer ${
          isCritical
            ? 'bg-rose-600 hover:bg-rose-700 text-white'
            : isGrace
            ? 'bg-amber-600 hover:bg-amber-700 text-white'
            : 'bg-blue-600 hover:bg-blue-700 text-white'
        }`}
      >
        <CreditCard className="w-4 h-4" />
        <span>
          {isExpired
            ? 'Resubscribe & Restore'
            : `Pay $${Number(banner.outstandingBalance).toFixed(2)} Now`}
        </span>
      </button>

      <StripePaymentModal
        open={showStripeModal}
        onClose={() => setShowStripeModal(false)}
        onSuccess={() => {
          setShowStripeModal(false);
          setBanner(null);
          onOpenBilling();
          window.location.reload();
        }}
        subscriptionId={banner.subscriptionId}
        source="lifecycle"
        planName={`${banner.planName}${banner.vmName ? ` (${banner.vmName})` : ''}`}
        amountUsd={Number(banner.outstandingBalance || 0)}
        customerEmail={user?.email}
        customerName={user?.fullName}
        title="Settle Overdue Balance & Restore VPS"
        subtitle={`${banner.planName} · Real Stripe Card Charge`}
      />
    </div>
  );
}
