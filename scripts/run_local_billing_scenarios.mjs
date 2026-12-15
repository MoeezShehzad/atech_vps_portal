// ==============================================================================
// Local Verification Harness: scripts/run_local_billing_scenarios.mjs
// Purpose: Creates and executes 4 real end-to-end scenarios under
//          mshahzad@atechconsult.com with deletion_dry_run=true, real MS SQL
//          persistence, real itemized PDFs, real 3-sink audit logs, and real
//          emails delivered to mshahzad@atechconsult.com (zero real Stripe charges).
// ==============================================================================

import dotenv from 'dotenv';
dotenv.config();

import assert from 'node:assert/strict';
import prisma from '../lib/prisma.js';
import { ensureBillingLifecycleSchema, updateBillingPolicy } from '../services/billingPolicyService.js';
import {
  createLifecycleSubscription,
  resolveOriginalSubscribedPackage,
  executeLifecycleJob,
  cancelLifecycleSubscription,
  settleLifecycleBalance,
  getLifecycleSubscription,
} from '../services/billingLifecycleScheduler.js';

const TARGET_EMAIL = process.env.BILLING_TEST_EMAIL || 'mshahzad@atechconsult.com';
const SEND_REAL_EMAILS = process.env.BILLING_TEST_SEND_EMAILS !== 'false';

async function main() {
  await ensureBillingLifecycleSchema();
  // Ensure deletion_dry_run=true during local testing
  await updateBillingPolicy('deletion_dry_run', 'true', 'Safe dry-run mode for local scenario verification');

  const user = await prisma.user.findUnique({ where: { email: TARGET_EMAIL } });
  if (!user) {
    throw new Error(`Local test user ${TARGET_EMAIL} not found in Users table.`);
  }
  const originalPkg = await resolveOriginalSubscribedPackage(user.userId);
  const pkgName = originalPkg?.planName || 'VPS Basic';
  const pkgSpecs = originalPkg?.planSpecs || '2 vCPU | 4 GB RAM | 120 GB SSD';
  const pkgPrice = originalPkg?.catalogPrice || originalPkg?.packagePrice || 6.99;

  console.log(`\n=== Running 4 Live Local Billing Scenarios for ${user.email} (userId=${user.userId}) ===`);
  console.log(`Original Subscribed Package: ${pkgName} (${pkgSpecs}) @ $${pkgPrice.toFixed(2)}/30d`);
  console.log(`Real SMTP emails: ${SEND_REAL_EMAILS ? 'ENABLED -> ' + user.email : 'SKIPPED'}\n`);

  const skipSmtp = !SEND_REAL_EMAILS;
  const baseStart = new Date('2026-03-01T14:23:17.000Z');
  const alwaysDecline = async () => ({
    success: false,
    failureCode: 'insufficient_funds',
    failureMessage: 'Simulated card decline (insufficient funds).',
  });
  const alwaysSucceed = async () => ({
    success: true,
    providerIntentId: `pi_sim_${Date.now()}`,
    paymentMethodToken: 'pm_sim_card_4242',
  });

  // --------------------------------------------------------------------------
  // SCENARIO 1: PATH A Full Unpaid Lifecycle (Day 23 -> 30 -> 31 -> 33 -> 60 -> 83 -> 90)
  // Proves exact $7.69 -> $16.15 -> $25.45 + Defaulter + Dry-Run Deletion Record
  // --------------------------------------------------------------------------
  console.log('--- SCENARIO 1: PATH A Full Overdue ($6.99 -> $7.69 -> $16.15 -> $25.45 -> Day 90 Dry-Run) ---');
  const sub1 = await createLifecycleSubscription({
    customerId: user.userId,
    vpsId: 99001,
    vmName: 'test-pathA-overdue-vps',
    planId: originalPkg?.planId || 1,
    planName: pkgName,
    planSpecs: pkgSpecs,
    packagePrice: pkgPrice,
    autoRenew: true,
    cycleStartedAt: baseStart,
    isTestScenario: true,
    scenarioTag: 'SCENARIO_1_PATH_A_FULL',
  });

  const s1d23 = await executeLifecycleJob({ subscriptionId: sub1.subscription_id, jobType: 'DAY23_NOTICE', skipSmtp });
  const s1d30 = await executeLifecycleJob({ subscriptionId: sub1.subscription_id, jobType: 'DAY30_RENEW', chargeAdapter: alwaysDecline, skipSmtp });
  assert.equal(s1d30.status, 'GRACE');
  const s1d31 = await executeLifecycleJob({ subscriptionId: sub1.subscription_id, jobType: 'GRACE_RETRY_1', chargeAdapter: alwaysDecline, skipSmtp });
  assert.equal(s1d31.status, 'GRACE');
  // Duplicate replay test on Day 30 charge (must NOT create duplicate payment!)
  const s1d30Replay = await executeLifecycleJob({ subscriptionId: sub1.subscription_id, jobType: 'DAY30_RENEW', chargeAdapter: alwaysDecline, skipSmtp });
  assert.equal(s1d30Replay.idempotentReplay, true);

  const s1d33 = await executeLifecycleJob({ subscriptionId: sub1.subscription_id, jobType: 'DAY33_SUSPEND', skipSmtp });
  assert.equal(s1d33.totalDue, 7.69);
  assert.equal(s1d33.penalty, 0.70);

  const s1d60 = await executeLifecycleJob({ subscriptionId: sub1.subscription_id, jobType: 'DAY60_OVERDUE', skipSmtp });
  assert.equal(s1d60.totalDue, 16.15);
  assert.equal(s1d60.penalty, 1.47);

  const s1d83 = await executeLifecycleJob({ subscriptionId: sub1.subscription_id, jobType: 'DAY83_WARNING', skipSmtp });
  assert.equal(s1d83.status, 'DELETION_WARNING');

  const s1d90 = await executeLifecycleJob({ subscriptionId: sub1.subscription_id, jobType: 'DAY90_DELETE', skipSmtp });
  assert.equal(s1d90.totalDue, 25.45);
  assert.equal(s1d90.penalty, 2.31);
  assert.equal(s1d90.status, 'TERMINATED_DEFAULTER');
  assert.equal(s1d90.dryRun, true);

  // Payment on Day 91 AFTER deletion -> settles debt, dataRestorable = false
  const s1d91 = await settleLifecycleBalance({ subscriptionId: sub1.subscription_id, paidAmount: 25.45, skipSmtp });
  assert.equal(s1d91.dataRestorable, false);
  console.log(`  ✓ Scenario 1 PASSED (subId=${sub1.subscription_id}): Day 33=$7.69, Day 60=$16.15, Day 90=$25.45 (DEFAULTER, dry-run deletion recorded), Day 91 pay -> dataRestorable=false`);

  // --------------------------------------------------------------------------
  // SCENARIO 2: Payment Inside Grace Window (Day 30 fail -> Day 31 paid, $0 penalty)
  // --------------------------------------------------------------------------
  console.log('--- SCENARIO 2: Grace-Period Payment ($0 penalty, VMs stay active, clock resets) ---');
  const sub2 = await createLifecycleSubscription({
    customerId: user.userId,
    vpsId: 99002,
    vmName: 'test-grace-paid-vps',
    planId: originalPkg?.planId || 1,
    planName: pkgName,
    planSpecs: pkgSpecs,
    packagePrice: pkgPrice,
    autoRenew: true,
    cycleStartedAt: baseStart,
    isTestScenario: true,
    scenarioTag: 'SCENARIO_2_GRACE_PAID',
  });
  await executeLifecycleJob({ subscriptionId: sub2.subscription_id, jobType: 'DAY30_RENEW', chargeAdapter: alwaysDecline, skipSmtp: true });
  const s2d31 = await executeLifecycleJob({ subscriptionId: sub2.subscription_id, jobType: 'GRACE_RETRY_1', chargeAdapter: alwaysSucceed, skipSmtp });
  assert.equal(s2d31.status, 'ACTIVE');
  assert.equal(s2d31.charged, 6.99);
  console.log(`  ✓ Scenario 2 PASSED (subId=${sub2.subscription_id}): Retry on Day 31 charged $6.99 ($0 penalty), nextRenewalAt=${s2d31.nextRenewalAt}`);

  // --------------------------------------------------------------------------
  // SCENARIO 3: PATH B Unsubscribed Customer (No charge, no penalty, Day 30 EXPIRED -> Day 83 -> Day 90)
  // --------------------------------------------------------------------------
  console.log('--- SCENARIO 3: PATH B Unsubscribed ($0 charge, $0 penalty, term-end power-off -> Day 90) ---');
  const sub3 = await createLifecycleSubscription({
    customerId: user.userId,
    vpsId: 99003,
    vmName: 'test-pathB-unsubscribed-vps',
    planId: originalPkg?.planId || 1,
    planName: pkgName,
    planSpecs: pkgSpecs,
    packagePrice: pkgPrice,
    autoRenew: false,
    cycleStartedAt: baseStart,
    isTestScenario: true,
    scenarioTag: 'SCENARIO_3_PATH_B',
  });
  const s3d23 = await executeLifecycleJob({ subscriptionId: sub3.subscription_id, jobType: 'DAY23_NOTICE', skipSmtp });
  assert.equal(s3d23.eventType, 'SERVICE_ENDING_D23');
  const s3d30 = await executeLifecycleJob({ subscriptionId: sub3.subscription_id, jobType: 'DAY30_RENEW', skipSmtp });
  assert.equal(s3d30.status, 'EXPIRED');
  assert.equal(s3d30.charged, 0);
  const s3d83 = await executeLifecycleJob({ subscriptionId: sub3.subscription_id, jobType: 'DAY83_WARNING', skipSmtp: true });
  assert.equal(s3d83.status, 'DELETION_WARNING');
  const s3d90 = await executeLifecycleJob({ subscriptionId: sub3.subscription_id, jobType: 'DAY90_DELETE', skipSmtp: true });
  assert.equal(s3d90.status, 'DELETED');
  assert.equal(s3d90.finalTotal, 0);
  console.log(`  ✓ Scenario 3 PASSED (subId=${sub3.subscription_id}): Day 23 SERVICE_ENDING, Day 30 EXPIRED ($0), Day 90 DELETED ($0)`);

  // --------------------------------------------------------------------------
  // SCENARIO 4: Cancel While Overdue on Day 40 (Balance freezes at $7.69, Day 60 skipped, kept SUSPENDED for 402 lock test!)
  // --------------------------------------------------------------------------
  console.log('--- SCENARIO 4: Cancel While Overdue on Day 40 (Freeze $7.69, Day 60 skipped, stays locked for 402 API test) ---');
  const sub4 = await createLifecycleSubscription({
    customerId: user.userId,
    vpsId: 99004,
    vmName: 'test-cancel-overdue-vps',
    planId: originalPkg?.planId || 1,
    planName: pkgName,
    planSpecs: pkgSpecs,
    packagePrice: pkgPrice,
    autoRenew: true,
    cycleStartedAt: baseStart,
    isTestScenario: true,
    scenarioTag: 'SCENARIO_4_CANCEL_OVERDUE',
  });
  await executeLifecycleJob({ subscriptionId: sub4.subscription_id, jobType: 'DAY30_RENEW', chargeAdapter: alwaysDecline, skipSmtp: true });
  const s4d33 = await executeLifecycleJob({ subscriptionId: sub4.subscription_id, jobType: 'DAY33_SUSPEND', skipSmtp: true });
  assert.equal(s4d33.totalDue, 7.69);

  // Customer cancels at Day 40
  const s4Cancel = await cancelLifecycleSubscription({ subscriptionId: sub4.subscription_id, actorJob: `customer:${user.userId}`, skipSmtp });
  assert.equal(s4Cancel.status, 'CANCELLED_OVERDUE');
  assert.equal(s4Cancel.frozenOutstandingBalance, 7.69);

  // Day 60 MUST skip (no new charge, no new penalty)
  const s4d60 = await executeLifecycleJob({ subscriptionId: sub4.subscription_id, jobType: 'DAY60_OVERDUE', skipSmtp: true });
  assert.equal(s4d60.skipped, true);
  const sub4After = await getLifecycleSubscription(sub4.subscription_id);
  assert.equal(Number(sub4After.outstanding_balance), 7.69);
  assert.ok(sub4After.deletion_scheduled_at, 'Day 90 deletion clock must NOT be paused/cleared');
  console.log(`  ✓ Scenario 4 PASSED (subId=${sub4.subscription_id}, vpsId=99004): Frozen at $7.69, Day 60 skipped, Day 90 clock intact (${sub4After.deletion_scheduled_at})`);

  // Restore user billing_status to GOOD_STANDING so mshahzad's real account stays clean
  await prisma.$executeRawUnsafe(`UPDATE [dbo].[Users] SET billing_status = 'GOOD_STANDING' WHERE user_id = @P1`, user.userId);

  // Print 3-sink summary counts
  const [notifCount, auditCount, delCount, invCount] = await Promise.all([
    prisma.$queryRawUnsafe(`SELECT COUNT(*) AS cnt FROM [dbo].[Billing_Notifications] WHERE customer_id = @P1`, user.userId),
    prisma.$queryRawUnsafe(`SELECT COUNT(*) AS cnt FROM [dbo].[Billing_Audit_Log] WHERE customer_id = @P1`, user.userId),
    prisma.$queryRawUnsafe(`SELECT COUNT(*) AS cnt FROM [dbo].[Billing_Deletion_Records] WHERE customer_id = @P1`, user.userId),
    prisma.$queryRawUnsafe(`SELECT COUNT(*) AS cnt FROM [dbo].[Billing_Invoices] WHERE customer_id = @P1`, user.userId),
  ]);

  console.log('\n=== 3-SINK VERIFICATION SUMMARY ===');
  console.log({
    Billing_Invoices: Number(invCount[0].cnt),
    Billing_Notifications: Number(notifCount[0].cnt),
    Billing_Audit_Log: Number(auditCount[0].cnt),
    Billing_Deletion_Records: Number(delCount[0].cnt),
    PerVpsJsonLogDir: 'backend_logs/vps/<99001..99004>/notifications/',
    InvoicePdfDir: 'backend_logs/invoices/',
  });

  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error('SCENARIO RUNNER ERROR:', err);
  await prisma.$disconnect();
  process.exit(1);
});
