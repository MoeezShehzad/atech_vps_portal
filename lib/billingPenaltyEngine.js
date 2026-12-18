// ==============================================================================
// Module: lib/billingPenaltyEngine.js
// Purpose: Deterministic Half-Up 2-Decimal Penalty Math, Exact UTC Timestamp
//          Scheduling, Idempotency Keys, and Signed Short-Lived Payment Links
// ==============================================================================

import crypto from 'crypto';
import jwt from 'jsonwebtoken';

const ACTION_TOKEN_SECRET =
  process.env.BILLING_ACTION_SECRET ||
  process.env.JWT_SECRET ||
  'atc_cloud_billing_action_secret_change_me';

/**
 * Deterministic Half-Up rounding to 2 decimal places.
 * Avoids IEEE-754 drift (e.g., 1.005 -> 1.01, 14.68 * 0.10 -> 1.47, 23.14 * 0.10 -> 2.31).
 */
export function roundHalfUp2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid monetary value for roundHalfUp2: ${value}`);
  }
  const scaled = num * 100;
  const sign = scaled < 0 ? -1 : 1;
  const rounded = Math.floor(Math.abs(scaled) + 0.5 + 1e-9) * sign;
  return Number((rounded / 100).toFixed(2));
}

/**
 * Computes one PATH A NON-COMPOUNDING (flat monthly) late-fee checkpoint:
 *   Subtotal(n)    = roundHalfUp2(Outstanding(n-1) + P)
 *   Penalty(n)     = roundHalfUp2(P * r)                 (flat 10% of monthly fee, non-compounding)
 *   Outstanding(n) = roundHalfUp2(Subtotal(n) + Penalty(n))
 *
 * Worked example (P = $6.99, r = 10%):
 *   Day 30 (after 3 failed retries): 0.00 + 6.99 = 6.99  -> penalty 0.70 -> total 7.69
 *   Day 60:                          7.69 + 6.99 = 14.68 -> penalty 0.70 -> total 15.38
 *   Day 90:                         15.38 + 6.99 = 22.37 -> penalty 0.70 -> total 23.07
 *   Total package charges $20.97, total penalties $2.10, final due $23.07.
 */
export function calculateCheckpoint({ previousOutstanding = 0, packagePrice, penaltyRate = 0.10 }) {
  const prev = roundHalfUp2(previousOutstanding);
  const charge = roundHalfUp2(packagePrice);
  const subtotal = roundHalfUp2(prev + charge);
  const penalty = roundHalfUp2(charge * Number(penaltyRate));
  const totalDue = roundHalfUp2(subtotal + penalty);

  return {
    previousOutstanding: prev,
    newCharge: charge,
    subtotal,
    penalty,
    totalDue,
  };
}

/**
 * Simulates a full PATH A overdue schedule using configurable parameters.
 * If cancelledAtDay is set, stops ALL future cycle charges & penalties after that day.
 */
export function simulatePathASchedule({
  packagePrice,
  penaltyRate = 0.10,
  checkpoints = [30, 60, 90],
  cancelledAtDay = null,
}) {
  let previousOutstanding = 0;
  let totalPackageCharges = 0;
  let totalPenalties = 0;
  const ledger = [];

  for (const day of checkpoints) {
    if (cancelledAtDay !== null && day > cancelledAtDay) {
      break;
    }
    const step = calculateCheckpoint({
      previousOutstanding,
      packagePrice,
      penaltyRate,
    });
    previousOutstanding = step.totalDue;
    totalPackageCharges = roundHalfUp2(totalPackageCharges + step.newCharge);
    totalPenalties = roundHalfUp2(totalPenalties + step.penalty);
    ledger.push({ day, ...step });
  }

  return {
    ledger,
    totalPackageCharges,
    totalPenalties,
    finalDue: previousOutstanding,
  };
}

/**
 * Exact UTC day addition using epoch milliseconds (86,400,000 ms/day).
 * Completely immune to server local timezone, DST transitions, and leap-day quirks.
 */
export function addExactUtcDays(dateOrIso, days) {
  const ms = dateOrIso instanceof Date ? dateOrIso.getTime() : Date.parse(String(dateOrIso));
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid UTC timestamp: ${dateOrIso}`);
  }
  return new Date(ms + Number(days) * 86_400_000);
}

/**
 * Exact UTC hour addition using epoch milliseconds (3,600,000 ms/hour).
 * Used for 6-hour payment retry intervals (0h, +6h, +12h).
 */
export function addExactUtcHours(dateOrIso, hours) {
  const ms = dateOrIso instanceof Date ? dateOrIso.getTime() : Date.parse(String(dateOrIso));
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid UTC timestamp: ${dateOrIso}`);
  }
  return new Date(ms + Number(hours) * 3_600_000);
}

/**
 * Formats a UTC Date cleanly in both UTC and US Central (America/Chicago) for emails/PDFs.
 */
export function formatBillingTimestamps(dateOrIso) {
  const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
  const utc = d.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
  let usCentral = utc;
  try {
    usCentral =
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Chicago',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short',
      }).format(d);
  } catch {
    // Fallback to UTC
  }
  return { iso: d.toISOString(), utc, usCentral };
}

/**
 * Generates deterministic idempotency keys so retries and duplicate job runs
 * never double-charge, double-invoice, or double-email.
 */
export function buildIdempotencyKey(namespace, ...parts) {
  const raw = [namespace, ...parts.map((p) => String(p ?? '').trim())].join(':');
  if (raw.length <= 120) return raw;
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return `${namespace}:${hash}`;
}

/**
 * Signs a short-lived HMAC-SHA256 payment or resubscribe link token (default 72h TTL).
 */
export function signBillingActionToken({ customerId, subscriptionId, invoiceId = null, action = 'PAY_INVOICE', ttlHours = 72 }) {
  return jwt.sign(
    {
      purpose: 'atc_billing_action',
      customerId: Number(customerId),
      subscriptionId: Number(subscriptionId),
      invoiceId: invoiceId ? Number(invoiceId) : null,
      action,
    },
    ACTION_TOKEN_SECRET,
    { expiresIn: `${Number(ttlHours) || 72}h` }
  );
}

export function verifyBillingActionToken(token) {
  const decoded = jwt.verify(String(token || ''), ACTION_TOKEN_SECRET);
  if (decoded?.purpose !== 'atc_billing_action') {
    throw new Error('Invalid billing action token purpose.');
  }
  return decoded;
}
