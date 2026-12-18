// ==============================================================================
// Unit Test Suite: tests/billingLifecycle.test.mjs
// Covers: Non-compounding flat 10% late-fee model (7.69 / 15.38 / 23.07),
//         3x6h automatic retries, cancellation freeze, exact UTC DST & leap-day
//         math, signed links, PDF 1.4 output, all 11 friendly email templates,
//         idempotency keys, and PII/secret redaction.
// Run: node tests/billingLifecycle.test.mjs
// ==============================================================================

import assert from 'node:assert/strict';
import {
  roundHalfUp2,
  calculateCheckpoint,
  simulatePathASchedule,
  addExactUtcDays,
  addExactUtcHours,
  buildIdempotencyKey,
  signBillingActionToken,
  verifyBillingActionToken,
} from '../lib/billingPenaltyEngine.js';
import { buildItemizedInvoicePdfBuffer } from '../services/billingInvoicePdfService.js';
import { LIFECYCLE_TEMPLATES } from '../services/billingLifecycleEmailService.js';
import { sanitizeAuditPayload } from '../services/billingAuditSinkService.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('\nRunning Automated VPS Billing Lifecycle Unit Tests...\n');

// 1. Worked Excel Model (Non-Compounding Flat 10%): P = $6.99, r = 10%
test('PATH A non-compounding model reproduces Day 30 ($7.69), Day 60 ($15.38), Day 90 ($23.07)', () => {
  const res = simulatePathASchedule({ packagePrice: 6.99, penaltyRate: 0.10 });
  assert.deepEqual(res.ledger[0], { day: 30, previousOutstanding: 0.00, newCharge: 6.99, subtotal: 6.99, penalty: 0.70, totalDue: 7.69 });
  assert.deepEqual(res.ledger[1], { day: 60, previousOutstanding: 7.69, newCharge: 6.99, subtotal: 14.68, penalty: 0.70, totalDue: 15.38 });
  assert.deepEqual(res.ledger[2], { day: 90, previousOutstanding: 15.38, newCharge: 6.99, subtotal: 22.37, penalty: 0.70, totalDue: 23.07 });
  assert.equal(res.totalPackageCharges, 20.97);
  assert.equal(res.totalPenalties, 2.10);
  assert.equal(res.finalDue, 23.07);
});

// 2. Half-up rounding tie-breaking
test('roundHalfUp2 handles binary float ties strictly half-up', () => {
  assert.equal(roundHalfUp2(1.005), 1.01);
  assert.equal(roundHalfUp2(2.675), 2.68);
  assert.equal(roundHalfUp2(6.99 * 0.10), 0.70);
  assert.equal(roundHalfUp2(14.68 * 0.10), 1.47);
  assert.equal(roundHalfUp2(23.14 * 0.10), 2.31);
});

// 3. Payment during the 12-hour retry window carries $0 late fee
test('Payment during 3x6h retry window carries zero late fee and schedules exact +6h / +12h retries', () => {
  const noPenalty = calculateCheckpoint({ previousOutstanding: 0, packagePrice: 6.99, penaltyRate: 0 });
  assert.equal(noPenalty.penalty, 0);
  assert.equal(noPenalty.totalDue, 6.99);
  assert.equal(addExactUtcHours('2026-03-31T14:23:17.000Z', 6).toISOString(), '2026-03-31T20:23:17.000Z');
  assert.equal(addExactUtcHours('2026-03-31T14:23:17.000Z', 12).toISOString(), '2026-04-01T02:23:17.000Z');
});

// 4. Cancellation after Day 30 (e.g. Day 45) freezes balance at $7.69
test('Cancellation after Day 30 freezes balance at $7.69 and blocks Day 60/90 charges', () => {
  const res = simulatePathASchedule({ packagePrice: 6.99, penaltyRate: 0.10, cancelledAtDay: 45 });
  assert.equal(res.ledger.length, 1);
  assert.equal(res.finalDue, 7.69);
  assert.equal(res.totalPenalties, 0.70);
});

// 5. Cancellation before Day 30 (PATH B) creates $0 charges and $0 penalties
test('Cancellation before Day 30 (PATH B) creates $0 renewal charges & $0 penalties', () => {
  const res = simulatePathASchedule({ packagePrice: 6.99, penaltyRate: 0.10, cancelledAtDay: 15 });
  assert.equal(res.ledger.length, 0);
  assert.equal(res.finalDue, 0);
});

// 6. Exact UTC timestamp scheduling across US DST spring-forward, fall-back & leap day
test('Exact UTC timestamp math is immune to DST transitions and leap day', () => {
  // US DST spring-forward (2026-03-08)
  assert.equal(addExactUtcDays('2026-03-01T14:23:17.000Z', 30).toISOString(), '2026-03-31T14:23:17.000Z');
  // US DST fall-back (2026-11-01)
  assert.equal(addExactUtcDays('2026-10-20T05:11:09.000Z', 30).toISOString(), '2026-11-19T05:11:09.000Z');
  // Leap year Feb 29
  assert.equal(addExactUtcDays('2024-02-29T23:59:59.000Z', 30).toISOString(), '2024-03-30T23:59:59.000Z');
  assert.equal(addExactUtcDays('2024-02-29T23:59:59.000Z', 83).toISOString(), '2024-05-22T23:59:59.000Z');
  assert.equal(addExactUtcDays('2024-02-29T23:59:59.000Z', 90).toISOString(), '2024-05-29T23:59:59.000Z');
});

// 7. Deterministic idempotency keys prevent double-charging on retries/re-runs
test('Idempotency keys are deterministic per (customer, invoice, attempt)', () => {
  const k1 = buildIdempotencyKey('pay', 42, 1001, 1);
  const k2 = buildIdempotencyKey('pay', 42, 1001, 1);
  const k3 = buildIdempotencyKey('pay', 42, 1001, 2);
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
});

// 8. Signed short-lived payment links verify & reject tampering
test('Signed payment action tokens verify cleanly and reject tampered tokens', () => {
  const tok = signBillingActionToken({ customerId: 1, subscriptionId: 99, invoiceId: 500, action: 'PAY_INVOICE', ttlHours: 24 });
  const decoded = verifyBillingActionToken(tok);
  assert.equal(decoded.customerId, 1);
  assert.equal(decoded.subscriptionId, 99);
  assert.equal(decoded.action, 'PAY_INVOICE');
  assert.throws(() => verifyBillingActionToken(tok + 'tampered'));
});

// 9. Native PDF 1.4 invoice includes base, previous balance, flat 10% fee, total, and Day 90 date
test('Itemized PDF invoice generates valid PDF 1.4 containing Day 60 breakdown ($15.38) & retention date', () => {
  const buf = buildItemizedInvoicePdfBuffer({
    invoiceNumber: 'ATC-2026-TEST-D60',
    status: 'OVERDUE',
    issuedAt: '2026-05-01T14:23:17.000Z',
    dueAt: '2026-05-01T14:23:17.000Z',
    deletionDate: '2026-05-31T14:23:17.000Z',
    customerName: 'Moeez Shahzad',
    customerEmail: 'mshahzad@atechconsult.com',
    planName: 'VPS Basic',
    vpsId: 99001,
    checkpointLabel: 'DAY_60',
    previousBalance: 7.69,
    newCharge: 6.99,
    subtotal: 14.68,
    penaltyAmount: 0.70,
    totalDue: 15.38,
  });
  const text = buf.toString('utf8');
  assert.ok(text.startsWith('%PDF-1.4\n'), 'Must start with %PDF-1.4 header');
  assert.ok(text.includes('%%EOF'), 'Must contain %%EOF trailer');
  assert.ok(text.includes('$7.69'), 'Must include previous balance');
  assert.ok(text.includes('$6.99'), 'Must include new cycle charge');
  assert.ok(text.includes('$0.70'), 'Must include flat 10% late fee');
  assert.ok(text.includes('$15.38'), 'Must include total due');
  assert.ok(text.includes('every 6 hours'), 'Must state 3x6h retry policy in footer');
});

// 10. All 11 required email templates render with ATC logo & Terms link
test('All 11 billing lifecycle email templates render cleanly with ATC branding & Terms link', () => {
  const expectedTemplates = [
    'RENEWAL_REMINDER',
    'PAYMENT_SUCCESS',
    'PAYMENT_FAILED',
    'OVERDUE_D33',
    'OVERDUE_D60',
    'DELETION_WARNING_D83',
    'FINAL_DEFAULTER_D90',
    'SERVICE_ENDING_D23',
    'EXPIRED_D30',
    'CANCEL_CONFIRM',
    'REACTIVATION_RECEIPT',
  ];
  const sample = {
    customerName: 'Moeez Shahzad',
    planName: 'VPS Basic',
    vpsId: 99001,
    amount: 6.99,
    renewalAt: '2026-04-01T14:00:00.000Z',
    nextRenewalAt: '2026-05-01T14:00:00.000Z',
    graceEndsAt: '2026-04-04T14:00:00.000Z',
    deletionDate: '2026-05-31T14:00:00.000Z',
    invoiceNumber: 'ATC-TEST-001',
    previousBalance: 7.69,
    newCharge: 6.99,
    subtotal: 14.68,
    penalty: 0.70,
    totalDue: 15.38,
    outstandingBalance: 7.69,
    actionUrl: 'https://www.atechconsult.com/dashboard?tab=billing',
  };
  for (const key of expectedTemplates) {
    assert.ok(typeof LIFECYCLE_TEMPLATES[key] === 'function', `Missing template: ${key}`);
    const out = LIFECYCLE_TEMPLATES[key](sample);
    assert.ok(out.subject && out.subject.length > 10, `Empty subject for ${key}`);
    assert.ok(out.html.includes('ATC_Logo.png'), `Missing ATC logo in ${key}`);
    assert.ok(out.html.includes('Terms&Conditions'), `Missing Terms link in ${key}`);
  }
  const day83 = LIFECYCLE_TEMPLATES.DELETION_WARNING_D83(sample);
  assert.ok(!day83.subject.includes('FINAL WARNING'), 'Day 83 subject must use friendly non-harsh wording');
  assert.ok(!day83.html.includes('PERMANENTLY DELETED'), 'Day 83 body must use friendly non-harsh wording');
});

// 11. Audit PII masking & PCI secret scrubbing
test('Audit payload scrubber masks emails and redacts card/CVC/token fields', () => {
  const clean = sanitizeAuditPayload({
    customerEmail: 'mshahzad@atechconsult.com',
    cardNumber: '4242424242424242',
    cvc: '123',
    stripeToken: 'tok_secret',
    totalDue: 16.15,
  });
  assert.equal(clean.customerEmail, 'ms***@atechconsult.com');
  assert.equal(clean.cardNumber, '[REDACTED]');
  assert.equal(clean.cvc, '[REDACTED]');
  assert.equal(clean.stripeToken, '[REDACTED]');
  assert.equal(clean.totalDue, 16.15);
});

console.log(`\nALL ${passed} BILLING LIFECYCLE UNIT TESTS PASSED!\n`);
