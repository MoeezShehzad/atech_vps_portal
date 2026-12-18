// ==============================================================================
// Script: scripts/enroll_active_subscriptions.mjs
// Purpose: Idempotent backfill that enrolls existing ACTIVE production
//          subscriptions from [dbo].[Subscriptions] into [dbo].[Billing_Subscriptions]
//          and [dbo].[Billing_Scheduled_Jobs] (Day 23 reminder + exact-UTC Day 30).
//
// Usage:
//   node scripts/enroll_active_subscriptions.mjs --dry-run
//   node scripts/enroll_active_subscriptions.mjs --email=brokofyllc@gmail.com --dry-run
//   node scripts/enroll_active_subscriptions.mjs --email=brokofyllc@gmail.com
//   node scripts/enroll_active_subscriptions.mjs
//   node scripts/enroll_active_subscriptions.mjs --poll-now   (runs due Day 23 jobs immediately)
//
// Safety Guarantees:
//   - Unique DB index UX_BillingSub_SourceSub prevents duplicate enrollment.
//   - Past-due subscriptions (renewalAt <= now) are skipped by default unless --include-past-due.
//   - Never touches Stripe Elements or creates charges on --dry-run.
// ==============================================================================

import dotenv from 'dotenv';
dotenv.config({ quiet: true });

import prisma from '../lib/prisma.js';
import {
  enrollPortalSubscription,
  pollDueLifecycleJobsOnce,
} from '../services/billingLifecycleScheduler.js';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const INCLUDE_PAST_DUE = args.includes('--include-past-due');
const POLL_NOW = args.includes('--poll-now');
const emailArg = args.find((a) => a.startsWith('--email='));
const FILTER_EMAIL = emailArg ? emailArg.slice('--email='.length).trim().toLowerCase() : null;

async function main() {
  console.log(`\n=== Production Subscription Lifecycle Enrollment (${DRY_RUN ? 'DRY-RUN — NO DB WRITES' : 'LIVE COMMIT'}) ===`);
  if (FILTER_EMAIL) console.log(`Filter email: ${FILTER_EMAIL}`);
  console.log('');

  const where = {
    status: 'ACTIVE',
    ...(FILTER_EMAIL ? { user: { email: FILTER_EMAIL } } : {}),
  };

  const activeSubs = await prisma.subscription.findMany({
    where,
    include: {
      user: { select: { userId: true, email: true, fullName: true } },
      plan: { select: { name: true, monthlyPrice: true } },
    },
    orderBy: { subscriptionId: 'asc' },
  });

  console.log(`Found ${activeSubs.length} ACTIVE subscription(s) in [dbo].[Subscriptions].\n`);

  const summary = {
    dryRun: DRY_RUN,
    totalScanned: activeSubs.length,
    enrolled: 0,
    alreadyEnrolled: 0,
    skippedPastDue: 0,
    skippedOther: 0,
    day23ImmediateCount: 0,
  };

  for (const sub of activeSubs) {
    const res = await enrollPortalSubscription(sub.subscriptionId, {
      dryRun: DRY_RUN,
      includePastDue: INCLUDE_PAST_DUE,
    });

    if (res.alreadyEnrolled) {
      summary.alreadyEnrolled++;
      console.log(`  [ALREADY ENROLLED] Sub #${sub.subscriptionId} (${res.customerEmail}) -> Lifecycle #${res.lifecycleSubscriptionId}`);
    } else if (res.skipped) {
      if (res.reason === 'PAST_DUE_SKIPPED') summary.skippedPastDue++;
      else summary.skippedOther++;
      console.log(`  [SKIPPED: ${res.reason}] Sub #${sub.subscriptionId} (${res.customerEmail || sub.user?.email}) renewal=${res.renewalAt || 'n/a'}`);
    } else if (res.wouldEnroll || res.enrolled) {
      summary.enrolled++;
      if (res.day23WillFireImmediately) summary.day23ImmediateCount++;
      const tag = DRY_RUN ? 'WOULD ENROLL' : `ENROLLED -> Lifecycle #${res.lifecycleSubscriptionId}`;
      const noticeNote = res.day23WillFireImmediately
        ? '⚡ Day 23 reminder DUE NOW (fires on next poll)'
        : `Day 23 scheduled ${res.day23At}`;
      console.log(
        `  [${tag}] Sub #${sub.subscriptionId} | ${res.customerEmail} | ${res.planName} ($${res.packagePrice.toFixed(2)}) | VM: ${res.vmName} | Renewal: ${res.renewalAt} | ${noticeNote}`
      );
    }
  }

  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));

  if (!DRY_RUN && POLL_NOW && summary.day23ImmediateCount > 0) {
    console.log('\n=== RUNNING DUE LIFECYCLE JOBS NOW (--poll-now) ===');
    const pollRes = await pollDueLifecycleJobsOnce();
    console.log('Poll result:', JSON.stringify(pollRes));

    const latestNotifs = await prisma.$queryRawUnsafe(
      `SELECT TOP 10 n.id, u.email, n.type, n.status, n.sent_at, n.message_id
       FROM [dbo].[Billing_Notifications] n
       JOIN [dbo].[Users] u ON u.user_id = n.customer_id
       ORDER BY n.sent_at DESC`
    );
    console.table(latestNotifs);
  }
}

main()
  .catch((err) => {
    console.error('\n[ENROLLMENT ERROR]:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
    process.exit(process.exitCode || 0);
  });
