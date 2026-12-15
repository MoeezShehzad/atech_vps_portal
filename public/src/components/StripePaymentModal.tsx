// ==============================================================================
// Component: StripePaymentModal.tsx
// Purpose: Real Stripe Elements Payment Modal (<Elements>, CardNumberElement,
//          CardExpiryElement, CardCvcElement, stripe.confirmCardPayment + 3DS)
//          Used across Dashboard Overdue Banner & Billing Reactivation — ZERO
//          dummy or raw card inputs anywhere.
// ==============================================================================

import React, { useEffect, useState } from 'react';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import {
  Elements,
  CardNumberElement,
  CardExpiryElement,
  CardCvcElement,
  useStripe,
  useElements,
} from '@stripe/react-stripe-js';
import { CreditCard, Lock, ShieldCheck, X, Loader2, AlertCircle } from 'lucide-react';
import { apiCall } from '../services/api';

const STRIPE_ELEMENT_OPTIONS = {
  style: {
    base: {
      fontSize: '14px',
      color: '#0f172a',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontWeight: '600',
      '::placeholder': {
        color: '#94a3b8',
        fontWeight: '500',
      },
    },
    invalid: {
      color: '#dc2626',
    },
  },
};

export interface StripePaymentModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (result: any) => void;
  subscriptionId: number;
  source?: 'lifecycle' | 'portal' | 'vm';
  planName: string;
  amountUsd: number;
  customerEmail?: string;
  customerName?: string;
  title?: string;
  subtitle?: string;
}

export default function StripePaymentModal(props: StripePaymentModalProps) {
  const [stripePromise, setStripePromise] = useState<Promise<Stripe | null> | null>(null);
  const [configError, setConfigError] = useState('');

  useEffect(() => {
    if (!props.open) return;
    let active = true;
    setConfigError('');
    apiCall('/payments/config')
      .then((res) => {
        if (!active) return;
        if (res?.publishableKey) {
          setStripePromise(loadStripe(res.publishableKey));
        } else {
          setConfigError('Stripe publishable key is not configured on the server.');
        }
      })
      .catch(() => {
        if (active) setConfigError('Unable to load Stripe configuration.');
      });
    return () => {
      active = false;
    };
  }, [props.open]);

  if (!props.open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 bg-slate-900 text-white">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-blue-600/20 text-blue-400">
              <CreditCard className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold">{props.title || 'Pay Overdue Balance via Stripe'}</h3>
              <p className="text-[11px] text-slate-300">{props.subtitle || props.planName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={props.onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6">
          {configError ? (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{configError}</span>
            </div>
          ) : !stripePromise ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-slate-500 text-xs">
              <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
              <span>Loading secure Stripe Elements...</span>
            </div>
          ) : (
            <Elements stripe={stripePromise}>
              <StripeElementsForm {...props} />
            </Elements>
          )}
        </div>
      </div>
    </div>
  );
}

function StripeElementsForm({
  onClose,
  onSuccess,
  subscriptionId,
  source = 'lifecycle',
  planName,
  amountUsd,
  customerEmail,
  customerName,
}: StripePaymentModalProps) {
  const stripe = useStripe();
  const elements = useElements();

  const [holderName, setHolderName] = useState(customerName || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [cardState, setCardState] = useState({
    numberComplete: false,
    expiryComplete: false,
    cvcComplete: false,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!stripe || !elements) {
      setError('Stripe is still loading. Please try again in a moment.');
      return;
    }
    if (!holderName.trim()) {
      setError('Please enter the cardholder name.');
      return;
    }
    if (!cardState.numberComplete || !cardState.expiryComplete || !cardState.cvcComplete) {
      setError('Please complete your card number, expiration date, and CVC.');
      return;
    }

    const cardNumberElement = elements.getElement(CardNumberElement);
    if (!cardNumberElement) {
      setError('Stripe Card Element failed to initialize.');
      return;
    }

    setSubmitting(true);
    try {
      // 1. Create real Stripe PaymentIntent on the server
      const intentRes = await apiCall(`/billing/lifecycle/subscriptions/${subscriptionId}/create-payment-intent`, {
        method: 'POST',
        body: JSON.stringify({ source }),
      });

      if (!intentRes?.clientSecret) {
        throw new Error(intentRes?.error || 'Could not initialize Stripe payment intent.');
      }

      // 2. Confirm real Stripe charge directly via Stripe Elements (supports 3DS / SCA)
      const { error: stripeError, paymentIntent } = await stripe.confirmCardPayment(intentRes.clientSecret, {
        payment_method: {
          card: cardNumberElement,
          billing_details: {
            name: holderName.trim(),
            email: customerEmail || undefined,
          },
        },
      });

      if (stripeError) {
        throw new Error(stripeError.message || 'Your card was declined by Stripe.');
      }
      if (!paymentIntent || paymentIntent.status !== 'succeeded') {
        throw new Error(`Payment did not complete (status: ${paymentIntent?.status || 'unknown'}).`);
      }

      // 3. Verify PaymentIntent server-side, save tokenized card, unlock VMs & close penalty cycle
      const settleRes = await apiCall(`/billing/lifecycle/subscriptions/${subscriptionId}/settle`, {
        method: 'POST',
        body: JSON.stringify({
          paymentIntentId: paymentIntent.id,
          source,
          lifecycleSubscriptionId: intentRes.lifecycleSubscriptionId || undefined,
        }),
      });

      onSuccess(settleRes);
    } catch (err: any) {
      setError(err?.message || 'Payment failed. Please check your card details and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex items-center justify-between p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
        <div>
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Amount Charged Today</p>
          <p className="text-xs font-medium text-slate-700 dark:text-slate-300">{planName}</p>
        </div>
        <span className="text-xl font-black text-slate-950 dark:text-white">${Number(amountUsd).toFixed(2)} USD</span>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div>
        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
          Cardholder Name *
        </label>
        <input
          type="text"
          value={holderName}
          onChange={(e) => setHolderName(e.target.value)}
          placeholder="Name on card"
          required
          className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:border-blue-600"
        />
      </div>

      <div>
        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
          Card Number *
        </label>
        <div className="px-3.5 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white">
          <CardNumberElement
            options={STRIPE_ELEMENT_OPTIONS}
            onChange={(e) => setCardState((s) => ({ ...s, numberComplete: e.complete }))}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
            Expiration (MM/YY) *
          </label>
          <div className="px-3.5 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white">
            <CardExpiryElement
              options={STRIPE_ELEMENT_OPTIONS}
              onChange={(e) => setCardState((s) => ({ ...s, expiryComplete: e.complete }))}
            />
          </div>
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
            CVC *
          </label>
          <div className="px-3.5 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white">
            <CardCvcElement
              options={STRIPE_ELEMENT_OPTIONS}
              onChange={(e) => setCardState((s) => ({ ...s, cvcComplete: e.complete }))}
            />
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 text-[11px] text-slate-500 pt-1">
        <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
        <span>Encrypted & processed directly by Stripe. ATC never stores raw card numbers or CVC.</span>
      </div>

      <div className="flex items-center justify-end gap-2.5 pt-2">
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={submitting || !stripe}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-all cursor-pointer"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
          <span>{submitting ? 'Processing Stripe Charge...' : `Pay $${Number(amountUsd).toFixed(2)} Now`}</span>
        </button>
      </div>
    </form>
  );
}
