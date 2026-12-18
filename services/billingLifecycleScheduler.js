// ==============================================================================
// Service: services/billingLifecycleScheduler.js
// Purpose: Deterministic, Auditable, Idempotent Automated VPS Renewal, Grace,
//          Compounding Penalty (10% half-up), Cancellation & Day-90 Deletion Engine
//
// STRICT ISOLATION:
//   - Never modifies Checkout.tsx or services/stripeService.js
//   - Calls existing chargeSavedPaymentMethod() read-only on production PATH A
//   - Supports injectable payment/VM/SMTP adapters for deterministic testing
// ==============================================================================

import os from 'os';
import crypto from 'crypto';
import prisma from '../lib/prisma.js';
import hypervService from './hypervService.js';
import {
  chargeSavedPaymentMethod,
  decodeStripePaymentMethodRef,
  isStripeLiveMode,
} from './stripeService.js';
import {
  roundHalfUp2,
  calculateCheckpoint,
  addExactUtcDays,
  addExactUtcHours,
  buildIdempotencyKey,
  signBillingActionToken,
} from '../lib/billingPenaltyEngine.js';
import { ensureBillingLifecycleSchema, getBillingPolicy } from './billingPolicyService.js';
import { recordBillingLifecycleEvent } from './billingAuditSinkService.js';
import { generateAndStoreInvoicePdf } from './billingInvoicePdfService.js';
import { sendBillingLifecycleEmail } from './billingLifecycleEmailService.js';

const PORTAL_BASE_URL = process.env.FRONTEND_URL || 'https://www.atechconsult.com';
const WORKER_ID = `billing-worker-${os.hostname()}-${process.pid}`;

// ------------------------------------------------------------------------------
// Helper: Load subscription + customer row cleanly
// ------------------------------------------------------------------------------
export async function getLifecycleSubscription(subscriptionId) {
  await ensureBillingLifecycleSchema();
  const rows = await prisma.$queryRawUnsafe(
    `SELECT s.*,
            COALESCE(NULLIF(s.vps_id, 0), vm.vm_id, 0) AS live_vps_id,
            COALESCE(vm.vm_name, s.vm_name) AS live_vm_name,
            u.email AS customer_email,
            u.full_name AS customer_name,
            u.legal_hold AS user_legal_hold,
            u.billing_status AS user_billing_status
     FROM [dbo].[Billing_Subscriptions] s
     JOIN [dbo].[Users] u ON u.user_id = s.customer_id
     OUTER APPLY (
       SELECT TOP 1 v.vm_id, v.vm_name
       FROM [dbo].[VirtualMachines] v
       WHERE s.source_subscription_id IS NOT NULL
         AND v.subscription_id = s.source_subscription_id
         AND v.status NOT IN ('TERMINATED')
       ORDER BY v.vm_id DESC
     ) vm
     WHERE s.subscription_id = @P1`,
    Number(subscriptionId)
  );
  const row = rows?.[0] || null;
  if (row) {
    if (row.live_vps_id && Number(row.vps_id) !== Number(row.live_vps_id)) {
      row.vps_id = Number(row.live_vps_id);
    }
    if (row.live_vm_name) {
      row.vm_name = row.live_vm_name;
    }
  }
  return row;
}

function buildActionUrl({ customerId, subscriptionId, invoiceId = null, action = 'PAY_INVOICE', ttlHours = 72 }) {
  const token = signBillingActionToken({ customerId, subscriptionId, invoiceId, action, ttlHours });
  return `${PORTAL_BASE_URL}/dashboard?tab=billing&actionToken=${encodeURIComponent(token)}`;
}

// ------------------------------------------------------------------------------
// Helper: Idempotent Job Enqueue & Cancel
// ------------------------------------------------------------------------------
export async function enqueueBillingJob({ subscriptionId, jobType, runAt, idempotencyKey }) {
  await ensureBillingLifecycleSchema();
  const runAtIso = (runAt instanceof Date ? runAt : new Date(runAt)).toISOString();
  const key = idempotencyKey.slice(0, 128);
  await prisma.$executeRawUnsafe(
    `IF NOT EXISTS (SELECT 1 FROM [dbo].[Billing_Scheduled_Jobs] WHERE idempotency_key = @P1)
     INSERT INTO [dbo].[Billing_Scheduled_Jobs] (subscription_id, job_type, run_at, status, idempotency_key)
     VALUES (@P2, @P3, CAST(@P4 AS DATETIME2(3)), 'PENDING', @P1);`,
    key,
    Number(subscriptionId),
    String(jobType),
    runAtIso
  );
}

export async function cancelPendingJobsForSubscription(subscriptionId, jobTypes = null) {
  await ensureBillingLifecycleSchema();
  if (Array.isArray(jobTypes) && jobTypes.length > 0) {
    const quoted = jobTypes.map((t) => `'${String(t).replace(/'/g, '')}'`).join(',');
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Scheduled_Jobs]
       SET status = 'CANCELLED'
       WHERE subscription_id = @P1 AND status = 'PENDING' AND job_type IN (${quoted})`,
      Number(subscriptionId)
    );
  } else {
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Scheduled_Jobs]
       SET status = 'CANCELLED'
       WHERE subscription_id = @P1 AND status = 'PENDING'`,
      Number(subscriptionId)
    );
  }
}

/**
 * Schedules Day 23 and exact-UTC Day 30 jobs for a freshly started or renewed cycle.
 */
export async function scheduleInitialCycleJobs(sub, policy) {
  const renewalAt = new Date(sub.renewal_at);
  const cycleKey = new Date(sub.cycle_started_at).toISOString();
  const day23At = addExactUtcDays(renewalAt, -policy.pre_renewal_notice_days);

  await enqueueBillingJob({
    subscriptionId: sub.subscription_id,
    jobType: 'DAY23_NOTICE',
    runAt: day23At,
    idempotencyKey: buildIdempotencyKey('job', sub.subscription_id, cycleKey, 'DAY23_NOTICE'),
  });

  await enqueueBillingJob({
    subscriptionId: sub.subscription_id,
    jobType: 'DAY30_RENEW',
    runAt: renewalAt,
    idempotencyKey: buildIdempotencyKey('job', sub.subscription_id, cycleKey, 'DAY30_RENEW'),
  });
}

/**
 * Resolves the customer's ACTUAL original subscribed package from [Subscriptions] + [Plans]
 * so invoices and emails always show the customer's real subscribed plan, specs, and price.
 */
export async function resolveOriginalSubscribedPackage(customerId) {
  const existingSub = await prisma.subscription.findFirst({
    where: { userId: Number(customerId) },
    include: { plan: true, virtualMachines: true },
    orderBy: { subscriptionId: 'desc' },
  });
  if (existingSub?.plan) {
    const p = existingSub.plan;
    const specs = `${p.cpuCores} vCPU | ${p.ramGb} GB RAM | ${p.storageGb} GB ${p.storageType || 'SSD'}`;
    const vm = existingSub.virtualMachines?.[0];
    return {
      planId: p.planId,
      planName: p.name,
      planSpecs: specs,
      packagePrice: roundHalfUp2(Number(existingSub.monthlyPrice || p.monthlyPrice || 6.99)),
      catalogPrice: roundHalfUp2(Number(p.monthlyPrice || existingSub.monthlyPrice || 6.99)),
      vmName: vm?.vmName || null,
      vpsId: vm?.vmId || null,
    };
  }
  return null;
}

/**
 * Creates a new lifecycle-tracked subscription (used by onboarding or local test harness).
 * Automatically resolves original subscribed plan & specs from DB when not explicitly provided.
 */
export async function createLifecycleSubscription({
  sourceSubscriptionId = null,
  customerId,
  vpsId,
  vmName,
  planId,
  planName,
  planSpecs,
  packagePrice,
  autoRenew = true,
  cycleStartedAt = new Date(),
  renewalAt: explicitRenewalAt = null,
  isTestScenario = false,
  scenarioTag = null,
}) {
  await ensureBillingLifecycleSchema();
  const policy = await getBillingPolicy();
  const originalPkg = await resolveOriginalSubscribedPackage(customerId);
  const resolvedPlanId = planId ?? originalPkg?.planId ?? 1;
  const resolvedPlanName = planName ?? originalPkg?.planName ?? 'VPS Basic';
  const resolvedPlanSpecs = planSpecs ?? originalPkg?.planSpecs ?? '2 vCPU | 4 GB RAM | 120 GB SSD';
  const resolvedPrice = packagePrice ?? originalPkg?.packagePrice ?? 6.99;

  const start = cycleStartedAt instanceof Date ? cycleStartedAt : new Date(cycleStartedAt);
  const renewalAt = explicitRenewalAt
    ? (explicitRenewalAt instanceof Date ? explicitRenewalAt : new Date(explicitRenewalAt))
    : addExactUtcDays(start, policy.billing_cycle_days);

  const inserted = await prisma.$queryRawUnsafe(
    `INSERT INTO [dbo].[Billing_Subscriptions]
       (source_subscription_id, customer_id, vps_id, vm_name, plan_id, plan_name, plan_specs, package_price, auto_renew, status,
        cycle_started_at, renewal_at, outstanding_balance, is_test_scenario, scenario_tag)
     OUTPUT INSERTED.subscription_id
     VALUES (@P14, @P1, @P2, @P3, @P4, @P5, @P6, @P7, @P8, @P9, CAST(@P10 AS DATETIME2(3)), CAST(@P11 AS DATETIME2(3)), 0.00, @P12, @P13)`,
    Number(customerId),
    Number(vpsId || 0),
    vmName || originalPkg?.vmName || (vpsId ? `vps-${vpsId}` : 'Pending VM Provisioning'),
    Number(resolvedPlanId),
    String(resolvedPlanName),
    String(resolvedPlanSpecs).slice(0, 255),
    roundHalfUp2(resolvedPrice),
    autoRenew ? 1 : 0,
    autoRenew ? 'ACTIVE' : 'CANCELLED',
    start.toISOString(),
    renewalAt.toISOString(),
    isTestScenario ? 1 : 0,
    scenarioTag ? String(scenarioTag).slice(0, 64) : null,
    sourceSubscriptionId ? Number(sourceSubscriptionId) : null
  );

  const subId = Number(inserted[0].subscription_id);
  const sub = await getLifecycleSubscription(subId);
  await scheduleInitialCycleJobs(sub, policy);
  return sub;
}

/**
 * Idempotently enrolls a real production subscription from [dbo].[Subscriptions]
 * into [dbo].[Billing_Subscriptions] + [dbo].[Billing_Scheduled_Jobs].
 * Uses `nextBillingDate || endDate` as the authoritative exact-UTC renewal timestamp.
 * Safe to call repeatedly (unique index on source_subscription_id guarantees zero duplicates).
 */
export async function enrollPortalSubscription(
  sourceSubscriptionId,
  { dryRun = false, includePastDue = false, now = new Date() } = {}
) {
  await ensureBillingLifecycleSchema();
  const policy = await getBillingPolicy();

  const portalSub = await prisma.subscription.findUnique({
    where: { subscriptionId: Number(sourceSubscriptionId) },
    include: {
      user: { select: { userId: true, email: true, fullName: true } },
      plan: true,
      virtualMachines: {
        where: { status: { notIn: ['TERMINATED'] } },
        orderBy: { vmId: 'desc' },
      },
    },
  });

  if (!portalSub) {
    return { skipped: true, reason: 'SUBSCRIPTION_NOT_FOUND', sourceSubscriptionId: Number(sourceSubscriptionId) };
  }
  if (String(portalSub.status || '').toUpperCase() !== 'ACTIVE') {
    return {
      skipped: true,
      reason: `STATUS_NOT_ACTIVE (${portalSub.status})`,
      sourceSubscriptionId: portalSub.subscriptionId,
      customerEmail: portalSub.user?.email,
    };
  }

  // Idempotency check by source_subscription_id
  const existingRows = await prisma.$queryRawUnsafe(
    `SELECT TOP 1 * FROM [dbo].[Billing_Subscriptions] WHERE source_subscription_id = @P1`,
    portalSub.subscriptionId
  );
  if (Array.isArray(existingRows) && existingRows.length > 0) {
    return {
      alreadyEnrolled: true,
      sourceSubscriptionId: portalSub.subscriptionId,
      lifecycleSubscriptionId: existingRows[0].subscription_id,
      customerEmail: portalSub.user?.email,
      renewalAt: existingRows[0].renewal_at,
    };
  }

  const cycleStart = portalSub.startDate ? new Date(portalSub.startDate) : new Date(now);
  const rawRenewal = portalSub.nextBillingDate || portalSub.endDate;
  const renewalAt = rawRenewal ? new Date(rawRenewal) : addExactUtcDays(cycleStart, policy.billing_cycle_days);
  const day23At = addExactUtcDays(renewalAt, -policy.pre_renewal_notice_days);

  if (renewalAt.getTime() <= now.getTime() && !includePastDue) {
    return {
      skipped: true,
      reason: 'PAST_DUE_SKIPPED',
      sourceSubscriptionId: portalSub.subscriptionId,
      customerEmail: portalSub.user?.email,
      planName: portalSub.plan?.name || 'VPS Plan',
      renewalAt: renewalAt.toISOString(),
    };
  }

  const vm = portalSub.virtualMachines?.[0] || null;
  const plan = portalSub.plan;
  const planSpecs = plan
    ? `${plan.cpuCores} vCPU | ${plan.ramGb} GB RAM | ${plan.storageGb} GB ${plan.storageType || 'SSD'}`
    : 'Dedicated SSD Cloud Virtual Server';
  const packagePrice = roundHalfUp2(Number(portalSub.monthlyPrice || plan?.monthlyPrice || 6.99));

  const summary = {
    sourceSubscriptionId: portalSub.subscriptionId,
    customerId: portalSub.userId,
    customerEmail: portalSub.user?.email || '',
    customerName: portalSub.user?.fullName || '',
    vpsId: vm?.vmId || 0,
    vmName: vm?.vmName || 'Pending VM Provisioning',
    planId: portalSub.planId,
    planName: plan?.name || 'VPS Basic',
    planSpecs,
    packagePrice,
    cycleStartedAt: cycleStart.toISOString(),
    renewalAt: renewalAt.toISOString(),
    day23At: day23At.toISOString(),
    day23WillFireImmediately: day23At.getTime() <= now.getTime(),
  };

  if (dryRun) {
    return { dryRun: true, wouldEnroll: true, ...summary };
  }

  // Also backfill Subscriptions.next_billing_date if it was NULL so DB stays consistent
  if (!portalSub.nextBillingDate) {
    await prisma.subscription.update({
      where: { subscriptionId: portalSub.subscriptionId },
      data: { nextBillingDate: renewalAt },
    }).catch(() => {});
  }

  const created = await createLifecycleSubscription({
    sourceSubscriptionId: portalSub.subscriptionId,
    customerId: portalSub.userId,
    vpsId: summary.vpsId,
    vmName: summary.vmName,
    planId: summary.planId,
    planName: summary.planName,
    planSpecs: summary.planSpecs,
    packagePrice: summary.packagePrice,
    autoRenew: true,
    cycleStartedAt: cycleStart,
    renewalAt,
    isTestScenario: false,
  });

  return {
    enrolled: true,
    lifecycleSubscriptionId: created.subscription_id,
    ...summary,
  };
}

// ------------------------------------------------------------------------------
// Helper: Idempotent Invoice + Line Items + PDF Creation
// ------------------------------------------------------------------------------
async function createOrGetInvoiceWithPdf({
  sub,
  checkpoint,
  previousBalance = 0,
  newCharge = 0,
  subtotal = 0,
  penaltyAmount = 0,
  totalDue = 0,
  status = 'UNPAID',
  dueAt = new Date(),
  deletionDate = null,
  policy,
}) {
  const cycleKey = new Date(sub.cycle_started_at).toISOString();
  const idemKey = buildIdempotencyKey('inv', sub.subscription_id, cycleKey, checkpoint);

  const existing = await prisma.$queryRawUnsafe(
    `SELECT TOP 1 * FROM [dbo].[Billing_Invoices] WHERE idempotency_key = @P1`,
    idemKey
  );

  const actionUrl = buildActionUrl({
    customerId: sub.customer_id,
    subscriptionId: sub.subscription_id,
    action: 'PAY_INVOICE',
    ttlHours: policy.signed_link_ttl_hours,
  });

  if (Array.isArray(existing) && existing.length > 0) {
    const inv = existing[0];
    const pdf = generateAndStoreInvoicePdf({
      invoiceNumber: inv.invoice_number,
      status: inv.status,
      issuedAt: inv.issued_at,
      dueAt: inv.due_at,
      deletionDate: inv.deletion_date,
      customerName: sub.customer_name,
      customerEmail: sub.customer_email,
      planName: sub.plan_name,
      planSpecs: sub.plan_specs || '',
      vpsId: sub.vps_id,
      vmName: sub.vm_name,
      checkpointLabel: checkpoint,
      previousBalance: inv.previous_balance,
      newCharge: inv.new_charge,
      subtotal: inv.subtotal,
      penaltyAmount: inv.penalty_amount,
      totalDue: inv.total_due,
      payUrl: actionUrl,
    });
    return { invoice: inv, pdf, alreadyExisted: true };
  }

  const shortCp = String(checkpoint).replace('DAY_', 'D');
  const invoiceNumber = `ATC-${new Date().getUTCFullYear()}-${String(sub.subscription_id).padStart(4, '0')}-${shortCp}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const lines = [];
  if (Number(previousBalance) > 0) {
    lines.push({
      lineType: 'PREVIOUS_BALANCE',
      description: 'Previous Outstanding Balance Carried Forward',
      amount: roundHalfUp2(previousBalance),
    });
  }
  if (Number(newCharge) > 0) {
    lines.push({
      lineType: 'PACKAGE_CHARGE',
      description: `${sub.plan_name} — ${policy.billing_cycle_days}-Day Renewal Cycle Charge`,
      amount: roundHalfUp2(newCharge),
    });
  }
  if (Number(penaltyAmount) > 0) {
    lines.push({
      lineType: 'LATE_PENALTY',
      description: `Late Payment Fee (${Math.round(policy.penalty_rate * 100)}% Flat Monthly Fee — Non-Compounding)`,
      amount: roundHalfUp2(penaltyAmount),
    });
  }

  const pdf = generateAndStoreInvoicePdf({
    invoiceNumber,
    status,
    issuedAt: new Date(),
    dueAt,
    deletionDate,
    customerName: sub.customer_name,
    customerEmail: sub.customer_email,
    planName: sub.plan_name,
    vpsId: sub.vps_id,
    vmName: sub.vm_name,
    checkpointLabel: checkpoint,
    lines,
    previousBalance,
    newCharge,
    subtotal,
    penaltyAmount,
    totalDue,
    payUrl: actionUrl,
  });

  const inserted = await prisma.$queryRawUnsafe(
    `INSERT INTO [dbo].[Billing_Invoices]
       (invoice_number, customer_id, subscription_id, cycle_checkpoint,
        previous_balance, new_charge, subtotal, penalty_amount, total_due,
        status, issued_at, due_at, deletion_date, pdf_storage_path, idempotency_key)
     OUTPUT INSERTED.*
     VALUES (@P1, @P2, @P3, @P4, @P5, @P6, @P7, @P8, @P9, @P10, SYSUTCDATETIME(),
             CAST(@P11 AS DATETIME2(3)), TRY_CAST(NULLIF(@P12, '') AS DATETIME2(3)), @P13, @P14)`,
    invoiceNumber,
    Number(sub.customer_id),
    Number(sub.subscription_id),
    checkpoint,
    roundHalfUp2(previousBalance),
    roundHalfUp2(newCharge),
    roundHalfUp2(subtotal),
    roundHalfUp2(penaltyAmount),
    roundHalfUp2(totalDue),
    status,
    (dueAt instanceof Date ? dueAt : new Date(dueAt)).toISOString(),
    deletionDate ? (deletionDate instanceof Date ? deletionDate : new Date(deletionDate)).toISOString() : '',
    pdf.filePath,
    idemKey
  );

  const invoice = inserted[0];
  for (let idx = 0; idx < lines.length; idx++) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO [dbo].[Billing_Invoice_Lines] (invoice_id, line_type, description, amount, sort_order)
       VALUES (@P1, @P2, @P3, @P4, @P5)`,
      Number(invoice.invoice_id),
      lines[idx].lineType,
      lines[idx].description,
      lines[idx].amount,
      idx + 1
    );
  }

  return { invoice, pdf, alreadyExisted: false };
}

// ------------------------------------------------------------------------------
// Default Production Charge Adapter (calls existing stripeService.js READ-ONLY)
// ------------------------------------------------------------------------------
async function defaultProductionChargeAdapter({ sub, invoice, amount, attemptNumber, idempotencyKey }) {
  if (sub.is_test_scenario) {
    return { success: false, failureCode: 'test_card_declined', failureMessage: 'Simulated card decline for local test scenario.' };
  }

  const savedMethod = await prisma.userPaymentMethod.findFirst({
    where: { userId: Number(sub.customer_id), isDefault: true },
  });

  if (!savedMethod) {
    return { success: false, failureCode: 'no_payment_method', failureMessage: 'No saved payment method on file.' };
  }

  const stripeRef = decodeStripePaymentMethodRef(savedMethod.encryptedCardNumber);
  if (!isStripeLiveMode() || !stripeRef) {
    return { success: false, failureCode: 'card_requires_update', failureMessage: 'Saved payment method requires re-authentication.' };
  }

  try {
    const res = await chargeSavedPaymentMethod({
      amount: roundHalfUp2(amount),
      currency: 'usd',
      customerId: stripeRef.stripeCustomerId,
      paymentMethodId: stripeRef.stripePaymentMethodId,
      customerEmail: sub.customer_email,
      customerName: sub.customer_name,
      offSession: true,
      metadata: {
        userId: String(sub.customer_id),
        subscriptionId: String(sub.subscription_id),
        invoiceId: String(invoice.invoice_id),
        attempt: String(attemptNumber),
        idempotencyKey,
        type: 'AUTOMATED_LIFECYCLE_RENEWAL',
      },
    });
    return {
      success: true,
      providerIntentId: res?.transactionId || res?.id || res?.paymentIntentId || null,
      paymentMethodToken: stripeRef.stripePaymentMethodId,
    };
  } catch (err) {
    return {
      success: false,
      failureCode: err?.code || 'charge_failed',
      failureMessage: err?.message || 'Automatic card charge was declined.',
      paymentMethodToken: stripeRef.stripePaymentMethodId,
    };
  }
}

// ------------------------------------------------------------------------------
// Helper: Power OFF / Power ON / Destroy VMs (safe no-op for synthetic test VMs)
// ------------------------------------------------------------------------------
async function powerOffCustomerVms(sub, { vmAdapter } = {}) {
  if (vmAdapter?.powerOff) return vmAdapter.powerOff(sub);
  if (sub.is_test_scenario) {
    return { poweredOff: [sub.vm_name || `test-vps-${sub.vps_id}`], simulated: true };
  }
  const vmWhere = sub.source_subscription_id
    ? { subscriptionId: Number(sub.source_subscription_id), status: { notIn: ['TERMINATED', 'FAILED'] } }
    : { userId: Number(sub.customer_id), status: { notIn: ['TERMINATED', 'FAILED'] } };
  const vms = await prisma.virtualMachine.findMany({ where: vmWhere });
  const poweredOff = [];
  for (const vm of vms) {
    try {
      await hypervService.executePowerAction(vm.vmName, 'STOP');
      await prisma.virtualMachine.update({ where: { vmId: vm.vmId }, data: { status: 'SUSPENDED' } });
      poweredOff.push(vm.vmName);
    } catch (err) {
      console.warn(`[BillingLifecycle] Hyper-V STOP warning for ${vm.vmName}:`, err.message);
    }
  }
  return { poweredOff, simulated: false };
}

async function powerOnCustomerVms(sub, { vmAdapter } = {}) {
  if (vmAdapter?.powerOn) return vmAdapter.powerOn(sub);
  if (sub.is_test_scenario) {
    return { poweredOn: [sub.vm_name || `test-vps-${sub.vps_id}`], simulated: true };
  }
  const vmWhere = sub.source_subscription_id
    ? { subscriptionId: Number(sub.source_subscription_id), status: 'SUSPENDED' }
    : { userId: Number(sub.customer_id), status: 'SUSPENDED' };
  const vms = await prisma.virtualMachine.findMany({ where: vmWhere });
  const poweredOn = [];
  for (const vm of vms) {
    try {
      await hypervService.executePowerAction(vm.vmName, 'START');
      await prisma.virtualMachine.update({ where: { vmId: vm.vmId }, data: { status: 'RUNNING' } });
      poweredOn.push(vm.vmName);
    } catch (err) {
      console.warn(`[BillingLifecycle] Hyper-V START warning for ${vm.vmName}:`, err.message);
    }
  }
  return { poweredOn, simulated: false };
}

async function destroyCustomerVmsAndStorage(sub, { dryRun = true, vmAdapter } = {}) {
  if (vmAdapter?.destroy) return vmAdapter.destroy(sub, { dryRun });
  if (dryRun || sub.is_test_scenario) {
    return {
      dryRun: true,
      vpsId: sub.vps_id,
      vmName: sub.vm_name,
      storageVolumes: [`nas-vol-${sub.vps_id}`],
      snapshotsPurged: true,
      backupsPurged: true,
    };
  }
  const vmWhere = sub.source_subscription_id
    ? { subscriptionId: Number(sub.source_subscription_id), status: { not: 'TERMINATED' } }
    : { userId: Number(sub.customer_id), status: { not: 'TERMINATED' } };
  const vms = await prisma.virtualMachine.findMany({ where: vmWhere });
  const deletedVms = [];
  for (const vm of vms) {
    try {
      await hypervService.destroyVM(vm.vmName);
      await prisma.virtualMachine.update({ where: { vmId: vm.vmId }, data: { status: 'TERMINATED' } });
      deletedVms.push({ vmId: vm.vmId, vmName: vm.vmName });
    } catch (err) {
      console.error(`[BillingLifecycle] Destroy VM error (${vm.vmName}):`, err.message);
    }
  }
  return { dryRun: false, deletedVms, snapshotsPurged: true, backupsPurged: true };
}

// ==============================================================================
// CORE LIFECYCLE HANDLERS (STEP 0 + DAY 23 / 30 / 31-32 / 33 / 60 / 83 / 90)
// ==============================================================================

/**
 * Executes a single lifecycle checkpoint deterministically & idempotently.
 */
export async function executeLifecycleJob({
  subscriptionId,
  jobType,
  actorJob = WORKER_ID,
  chargeAdapter = defaultProductionChargeAdapter,
  vmAdapter = null,
  skipSmtp = false,
  now = new Date(),
}) {
  await ensureBillingLifecycleSchema();
  const policy = await getBillingPolicy();

  // STEP 0: Always read live subscription status & auto_renew first
  const sub = await getLifecycleSubscription(subscriptionId);
  if (!sub) throw new Error(`Billing subscription #${subscriptionId} not found.`);
  if (['DELETED', 'TERMINATED_DEFAULTER'].includes(sub.status)) {
    return { skipped: true, reason: `Subscription already finalized (${sub.status}).` };
  }

  const isSubscribedPathA = Boolean(sub.auto_renew);
  const cycleKey = new Date(sub.cycle_started_at).toISOString();
  const P = roundHalfUp2(sub.package_price);
  const r = Number(policy.penalty_rate);

  // --------------------------------------------------------------------------
  // 1. DAY 23 — PATH A (Renewal Reminder) vs PATH B (Service Ending Notice)
  // --------------------------------------------------------------------------
  if (jobType === 'DAY23_NOTICE') {
    const templateKey = isSubscribedPathA ? 'RENEWAL_REMINDER' : 'SERVICE_ENDING_D23';
    const actionUrl = buildActionUrl({
      customerId: sub.customer_id,
      subscriptionId: sub.subscription_id,
      action: isSubscribedPathA ? 'MANAGE_PAYMENT' : 'RESUBSCRIBE',
      ttlHours: policy.signed_link_ttl_hours,
    });

    const savedCard = await prisma.userPaymentMethod
      .findFirst({
        where: { userId: Number(sub.customer_id), isDefault: true },
        select: { cardBrand: true, last4: true },
      })
      .catch(() => null);
    const cardSummary = savedCard
      ? `${savedCard.cardBrand} ending in •••• ${savedCard.last4}`
      : 'Default saved card on file';

    const mailRes = await sendBillingLifecycleEmail({
      to: sub.customer_email,
      templateKey,
      skipSmtp,
      params: {
        customerName: sub.customer_name,
        planName: sub.plan_name,
        vpsId: sub.vps_id,
        amount: P,
        renewalAt: sub.renewal_at,
        cardSummary,
        actionUrl,
      },
    });

    if (isSubscribedPathA && sub.status === 'ACTIVE') {
      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Billing_Subscriptions] SET status = 'RENEWAL_NOTICE', updated_at = SYSUTCDATETIME() WHERE subscription_id = @P1`,
        sub.subscription_id
      );
    }

    await recordBillingLifecycleEvent({
      customerId: sub.customer_id,
      vpsId: sub.vps_id,
      subscriptionId: sub.subscription_id,
      eventType: templateKey,
      template: templateKey,
      notificationStatus: mailRes.status,
      messageId: mailRes.messageId,
      actorJob,
      idempotencyKey: buildIdempotencyKey('notif', sub.subscription_id, cycleKey, templateKey),
      payload: { path: isSubscribedPathA ? 'PATH_A' : 'PATH_B', amount: P, renewalAt: sub.renewal_at },
    });

    return { ok: true, path: isSubscribedPathA ? 'PATH_A' : 'PATH_B', eventType: templateKey };
  }

  // --------------------------------------------------------------------------
  // 2. DAY 30 — PATH A (Auto-charge P) vs PATH B (Term End, Power OFF, No Fee)
  // --------------------------------------------------------------------------
  if (jobType === 'DAY30_RENEW') {
    if (!isSubscribedPathA) {
      // PATH B: Unsubscribed -> No auto-charge, no penalty, power OFF, Day 90 counted from term end
      const powerRes = await powerOffCustomerVms(sub, { vmAdapter });
      const deletionAt = addExactUtcDays(sub.renewal_at, policy.deletion_day);
      const warningAt = addExactUtcDays(sub.renewal_at, policy.deletion_warning_day);

      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Billing_Subscriptions]
         SET status = 'EXPIRED', deletion_scheduled_at = CAST(@P2 AS DATETIME2(3)), updated_at = SYSUTCDATETIME()
         WHERE subscription_id = @P1`,
        sub.subscription_id,
        deletionAt.toISOString()
      );

      await enqueueBillingJob({
        subscriptionId: sub.subscription_id,
        jobType: 'DAY83_WARNING',
        runAt: warningAt,
        idempotencyKey: buildIdempotencyKey('job', sub.subscription_id, cycleKey, 'PATHB_DAY83_WARNING'),
      });
      await enqueueBillingJob({
        subscriptionId: sub.subscription_id,
        jobType: 'DAY90_DELETE',
        runAt: deletionAt,
        idempotencyKey: buildIdempotencyKey('job', sub.subscription_id, cycleKey, 'PATHB_DAY90_DELETE'),
      });

      const actionUrl = buildActionUrl({
        customerId: sub.customer_id,
        subscriptionId: sub.subscription_id,
        action: 'RESUBSCRIBE',
        ttlHours: policy.signed_link_ttl_hours,
      });

      const mailRes = await sendBillingLifecycleEmail({
        to: sub.customer_email,
        templateKey: 'EXPIRED_D30',
        skipSmtp,
        params: {
          customerName: sub.customer_name,
          planName: sub.plan_name,
          vpsId: sub.vps_id,
          deletionDate: deletionAt,
          actionUrl,
        },
      });

      await recordBillingLifecycleEvent({
        customerId: sub.customer_id,
        vpsId: sub.vps_id,
        subscriptionId: sub.subscription_id,
        eventType: 'EXPIRED_D30',
        template: 'EXPIRED_D30',
        notificationStatus: mailRes.status,
        messageId: mailRes.messageId,
        actorJob,
        idempotencyKey: buildIdempotencyKey('notif', sub.subscription_id, cycleKey, 'EXPIRED_D30'),
        payload: { path: 'PATH_B', charged: 0, penalty: 0, powerRes, deletionScheduledAt: deletionAt.toISOString() },
      });

      return { ok: true, path: 'PATH_B', status: 'EXPIRED', charged: 0, deletionAt: deletionAt.toISOString() };
    }

    // PATH A: Create Day 30 renewal invoice & attempt idempotent charge #1
    const { invoice, pdf } = await createOrGetInvoiceWithPdf({
      sub,
      checkpoint: 'DAY_30',
      previousBalance: 0,
      newCharge: P,
      subtotal: P,
      penaltyAmount: 0,
      totalDue: P,
      status: 'UNPAID',
      dueAt: new Date(sub.renewal_at),
      policy,
    });

    return attemptRenewalCharge({
      sub,
      invoice,
      pdf,
      attemptNumber: 1,
      policy,
      actorJob,
      chargeAdapter,
      vmAdapter,
      skipSmtp,
    });
  }

  // --------------------------------------------------------------------------
  // 3. DAY 30 RETRIES (+6h & +12h) — Up to 3 Auto-Charge Tries Before Suspension
  // --------------------------------------------------------------------------
  if (jobType === 'GRACE_RETRY_1' || jobType === 'GRACE_RETRY_2') {
    if (!isSubscribedPathA || sub.status !== 'GRACE') {
      return { skipped: true, reason: `Subscription no longer in retry window (${sub.status}).` };
    }
    const attemptNumber = jobType === 'GRACE_RETRY_1' ? 2 : 3;
    const invRows = await prisma.$queryRawUnsafe(
      `SELECT TOP 1 * FROM [dbo].[Billing_Invoices]
       WHERE subscription_id = @P1 AND cycle_checkpoint = 'DAY_30' AND status = 'UNPAID'
       ORDER BY invoice_id DESC`,
      sub.subscription_id
    );
    if (!invRows?.length) return { skipped: true, reason: 'No unpaid Day 30 invoice to retry.' };
    const invoice = invRows[0];
    const pdf = generateAndStoreInvoicePdf({
      invoiceNumber: invoice.invoice_number,
      status: 'PAID',
      issuedAt: invoice.issued_at,
      dueAt: invoice.due_at,
      customerName: sub.customer_name,
      customerEmail: sub.customer_email,
      planName: sub.plan_name,
      planSpecs: sub.plan_specs || '',
      vpsId: sub.vps_id,
      vmName: sub.vm_name,
      checkpointLabel: 'DAY_30_RETRY',
      newCharge: invoice.new_charge,
      subtotal: invoice.subtotal,
      penaltyAmount: 0,
      totalDue: invoice.total_due,
    });

    return attemptRenewalCharge({
      sub,
      invoice,
      pdf,
      attemptNumber,
      policy,
      actorJob,
      chargeAdapter,
      vmAdapter,
      skipSmtp,
    });
  }

  // --------------------------------------------------------------------------
  // 4. DAY 30 (AFTER 3 FAILED RETRIES) — Power OFF VMs, Lock Usage, Apply Flat 10% Fee ($7.69)
  //    Supports both DAY30_SUSPEND and legacy DAY33_SUSPEND jobType names.
  // --------------------------------------------------------------------------
  if (jobType === 'DAY30_SUSPEND' || jobType === 'DAY33_SUSPEND') {
    if (!isSubscribedPathA || !['GRACE', 'RENEWAL_NOTICE'].includes(sub.status)) {
      return { skipped: true, reason: `Subscription not eligible for Day 30 suspension (${sub.status}).` };
    }

    const powerRes = await powerOffCustomerVms(sub, { vmAdapter });
    const calc = calculateCheckpoint({ previousOutstanding: 0, packagePrice: P, penaltyRate: r });
    const deletionAt = addExactUtcDays(sub.cycle_started_at, policy.deletion_day);
    const day60At = addExactUtcDays(sub.cycle_started_at, policy.second_notice_day);
    const day83At = addExactUtcDays(sub.cycle_started_at, policy.deletion_warning_day);

    const { invoice, pdf } = await createOrGetInvoiceWithPdf({
      sub,
      checkpoint: 'DAY_30_OVERDUE',
      previousBalance: calc.previousOutstanding,
      newCharge: calc.newCharge,
      subtotal: calc.subtotal,
      penaltyAmount: calc.penalty,
      totalDue: calc.totalDue,
      status: 'OVERDUE',
      dueAt: now,
      deletionDate: deletionAt,
      policy,
    });

    await persistPenaltyRow({ sub, invoice, checkpointDay: 30, calc, penaltyRate: r });

    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Subscriptions]
       SET status = 'SUSPENDED',
           outstanding_balance = @P2,
           deletion_scheduled_at = CAST(@P3 AS DATETIME2(3)),
           updated_at = SYSUTCDATETIME()
       WHERE subscription_id = @P1`,
      sub.subscription_id,
      calc.totalDue,
      deletionAt.toISOString()
    );
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Users] SET billing_status = 'OVERDUE' WHERE user_id = @P1`,
      sub.customer_id
    );
    if (sub.source_subscription_id) {
      await prisma.subscription.update({
        where: { subscriptionId: Number(sub.source_subscription_id) },
        data: { status: 'SUSPENDED' },
      }).catch(() => {});
    }

    // Schedule Day 60, Day 83, Day 90
    await enqueueBillingJob({
      subscriptionId: sub.subscription_id,
      jobType: 'DAY60_OVERDUE',
      runAt: day60At,
      idempotencyKey: buildIdempotencyKey('job', sub.subscription_id, cycleKey, 'DAY60_OVERDUE'),
    });
    await enqueueBillingJob({
      subscriptionId: sub.subscription_id,
      jobType: 'DAY83_WARNING',
      runAt: day83At,
      idempotencyKey: buildIdempotencyKey('job', sub.subscription_id, cycleKey, 'DAY83_WARNING'),
    });
    await enqueueBillingJob({
      subscriptionId: sub.subscription_id,
      jobType: 'DAY90_DELETE',
      runAt: deletionAt,
      idempotencyKey: buildIdempotencyKey('job', sub.subscription_id, cycleKey, 'DAY90_DELETE'),
    });

    const actionUrl = buildActionUrl({
      customerId: sub.customer_id,
      subscriptionId: sub.subscription_id,
      invoiceId: invoice.invoice_id,
      action: 'PAY_INVOICE',
      ttlHours: policy.signed_link_ttl_hours,
    });

    const mailRes = await sendBillingLifecycleEmail({
      to: sub.customer_email,
      templateKey: 'OVERDUE_D33',
      skipSmtp,
      pdfAttachment: { filename: pdf.filename, buffer: pdf.buffer },
      params: {
        customerName: sub.customer_name,
        planName: sub.plan_name,
        vpsId: sub.vps_id,
        invoiceNumber: invoice.invoice_number,
        previousBalance: calc.previousOutstanding,
        newCharge: calc.newCharge,
        subtotal: calc.subtotal,
        penalty: calc.penalty,
        totalDue: calc.totalDue,
        deletionDate: deletionAt,
        actionUrl,
      },
    });

    await recordBillingLifecycleEvent({
      customerId: sub.customer_id,
      vpsId: sub.vps_id,
      subscriptionId: sub.subscription_id,
      eventType: 'OVERDUE_D33',
      template: 'OVERDUE_D33',
      notificationStatus: mailRes.status,
      invoiceId: invoice.invoice_id,
      messageId: mailRes.messageId,
      actorJob,
      idempotencyKey: buildIdempotencyKey('notif', sub.subscription_id, cycleKey, 'OVERDUE_D33'),
      payload: { ...calc, powerRes, deletionScheduledAt: deletionAt.toISOString() },
    });

    return { ok: true, status: 'SUSPENDED', checkpoint: 33, ...calc, invoiceId: invoice.invoice_id };
  }

  // --------------------------------------------------------------------------
  // 5. DAY 60 — Still Unpaid & Still Subscribed: +P + 10% on Total ($16.15)
  // --------------------------------------------------------------------------
  if (jobType === 'DAY60_OVERDUE') {
    if (!isSubscribedPathA || sub.status === 'CANCELLED_OVERDUE' || sub.status === 'ACTIVE') {
      return { skipped: true, reason: `Day 60 skipped (auto_renew=${isSubscribedPathA}, status=${sub.status}).` };
    }

    const prevOutstanding = roundHalfUp2(sub.outstanding_balance);
    const calc = calculateCheckpoint({ previousOutstanding: prevOutstanding, packagePrice: P, penaltyRate: r });
    const deletionAt = sub.deletion_scheduled_at
      ? new Date(sub.deletion_scheduled_at)
      : addExactUtcDays(sub.cycle_started_at, policy.deletion_day);

    const { invoice, pdf } = await createOrGetInvoiceWithPdf({
      sub,
      checkpoint: 'DAY_60',
      previousBalance: calc.previousOutstanding,
      newCharge: calc.newCharge,
      subtotal: calc.subtotal,
      penaltyAmount: calc.penalty,
      totalDue: calc.totalDue,
      status: 'OVERDUE',
      dueAt: now,
      deletionDate: deletionAt,
      policy,
    });

    await persistPenaltyRow({ sub, invoice, checkpointDay: 60, calc, penaltyRate: r });

    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Subscriptions]
       SET status = 'OVERDUE_60', outstanding_balance = @P2, updated_at = SYSUTCDATETIME()
       WHERE subscription_id = @P1`,
      sub.subscription_id,
      calc.totalDue
    );

    const actionUrl = buildActionUrl({
      customerId: sub.customer_id,
      subscriptionId: sub.subscription_id,
      invoiceId: invoice.invoice_id,
      action: 'PAY_INVOICE',
      ttlHours: policy.signed_link_ttl_hours,
    });

    const mailRes = await sendBillingLifecycleEmail({
      to: sub.customer_email,
      templateKey: 'OVERDUE_D60',
      skipSmtp,
      pdfAttachment: { filename: pdf.filename, buffer: pdf.buffer },
      params: {
        customerName: sub.customer_name,
        planName: sub.plan_name,
        vpsId: sub.vps_id,
        invoiceNumber: invoice.invoice_number,
        previousBalance: calc.previousOutstanding,
        newCharge: calc.newCharge,
        subtotal: calc.subtotal,
        penalty: calc.penalty,
        totalDue: calc.totalDue,
        deletionDate: deletionAt,
        actionUrl,
      },
    });

    await recordBillingLifecycleEvent({
      customerId: sub.customer_id,
      vpsId: sub.vps_id,
      subscriptionId: sub.subscription_id,
      eventType: 'OVERDUE_D60',
      template: 'OVERDUE_D60',
      notificationStatus: mailRes.status,
      invoiceId: invoice.invoice_id,
      messageId: mailRes.messageId,
      actorJob,
      idempotencyKey: buildIdempotencyKey('notif', sub.subscription_id, cycleKey, 'OVERDUE_D60'),
      payload: { ...calc, deletionScheduledAt: deletionAt.toISOString() },
    });

    return { ok: true, status: 'OVERDUE_60', checkpoint: 60, ...calc, invoiceId: invoice.invoice_id };
  }

  // --------------------------------------------------------------------------
  // 6. DAY 83 — Final 7-Day Deletion Warning (PATH A, PATH B & CANCELLED_OVERDUE)
  // --------------------------------------------------------------------------
  if (jobType === 'DAY83_WARNING') {
    if (sub.status === 'ACTIVE') {
      return { skipped: true, reason: 'Subscription already active/paid.' };
    }
    const deletionAt = sub.deletion_scheduled_at
      ? new Date(sub.deletion_scheduled_at)
      : addExactUtcDays(sub.cycle_started_at, policy.deletion_day);

    const owed = roundHalfUp2(sub.outstanding_balance);
    const pdf =
      owed > 0
        ? generateAndStoreInvoicePdf({
            invoiceNumber: `ATC-WARN-${sub.subscription_id}-D83`,
            status: 'OVERDUE',
            issuedAt: now,
            dueAt: now,
            deletionDate: deletionAt,
            customerName: sub.customer_name,
            customerEmail: sub.customer_email,
            planName: sub.plan_name,
            vpsId: sub.vps_id,
            vmName: sub.vm_name,
            checkpointLabel: 'DAY_83_FINAL_WARNING',
            previousBalance: owed,
            newCharge: 0,
            subtotal: owed,
            penaltyAmount: 0,
            totalDue: owed,
          })
        : null;

    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Subscriptions] SET status = 'DELETION_WARNING', updated_at = SYSUTCDATETIME() WHERE subscription_id = @P1`,
      sub.subscription_id
    );

    const actionUrl = buildActionUrl({
      customerId: sub.customer_id,
      subscriptionId: sub.subscription_id,
      action: owed > 0 ? 'PAY_INVOICE' : 'RESUBSCRIBE',
      ttlHours: policy.signed_link_ttl_hours,
    });

    const mailRes = await sendBillingLifecycleEmail({
      to: sub.customer_email,
      templateKey: 'DELETION_WARNING_D83',
      skipSmtp,
      pdfAttachment: pdf ? { filename: pdf.filename, buffer: pdf.buffer } : null,
      params: {
        customerName: sub.customer_name,
        planName: sub.plan_name,
        vpsId: sub.vps_id,
        previousBalance: owed,
        totalDue: owed,
        deletionDate: deletionAt,
        actionUrl,
      },
    });

    await recordBillingLifecycleEvent({
      customerId: sub.customer_id,
      vpsId: sub.vps_id,
      subscriptionId: sub.subscription_id,
      eventType: 'DELETION_WARNING_D83',
      template: 'DELETION_WARNING_D83',
      notificationStatus: mailRes.status,
      messageId: mailRes.messageId,
      actorJob,
      idempotencyKey: buildIdempotencyKey('notif', sub.subscription_id, cycleKey, 'DELETION_WARNING_D83'),
      payload: { outstandingBalance: owed, deletionScheduledAt: deletionAt.toISOString() },
    });

    return { ok: true, status: 'DELETION_WARNING', outstandingBalance: owed };
  }

  // --------------------------------------------------------------------------
  // 7. DAY 90 — Mandatory Safety Re-Check, Final Notice ($25.45 if PATH A) & Permanent Deletion
  // --------------------------------------------------------------------------
  if (jobType === 'DAY90_DELETE') {
    const fresh = await getLifecycleSubscription(sub.subscription_id);
    const pendingPayments = await prisma.$queryRawUnsafe(
      `SELECT TOP 1 payment_id FROM [dbo].[Billing_Payments] WHERE subscription_id = @P1 AND status = 'PENDING'`,
      sub.subscription_id
    );

    const preCheck = {
      checkedAtUtc: new Date().toISOString(),
      status: fresh.status,
      autoRenew: Boolean(fresh.auto_renew),
      outstandingBalance: roundHalfUp2(fresh.outstanding_balance),
      subscriptionLegalHold: Boolean(fresh.legal_hold),
      userLegalHold: Boolean(fresh.user_legal_hold),
      paymentInProgress: Boolean(fresh.payment_in_progress),
      hasPendingPayment: Array.isArray(pendingPayments) && pendingPayments.length > 0,
      dryRun: Boolean(policy.deletion_dry_run),
    };

    if (fresh.status === 'ACTIVE') {
      return { skipped: true, reason: 'Payment settled prior to Day 90 deletion.', preCheck };
    }
    if (preCheck.subscriptionLegalHold || preCheck.userLegalHold) {
      await recordBillingLifecycleEvent({
        customerId: fresh.customer_id,
        vpsId: fresh.vps_id,
        subscriptionId: fresh.subscription_id,
        eventType: 'DELETION_BLOCKED_LEGAL_HOLD',
        actorJob,
        payload: preCheck,
      });
      return { blocked: true, reason: 'Emergency legal hold active.', preCheck };
    }
    if (preCheck.paymentInProgress || preCheck.hasPendingPayment) {
      return { deferred: true, reason: 'Customer is mid-payment; deletion deferred.', preCheck };
    }

    let finalCalc = null;
    let finalInvoice = null;
    let finalTotal = roundHalfUp2(fresh.outstanding_balance);

    // Only apply Day 90 cycle charge + 10% penalty if still subscribed (PATH A)
    if (Boolean(fresh.auto_renew)) {
      finalCalc = calculateCheckpoint({
        previousOutstanding: finalTotal,
        packagePrice: P,
        penaltyRate: r,
      });
      finalTotal = finalCalc.totalDue;

      const created = await createOrGetInvoiceWithPdf({
        sub: fresh,
        checkpoint: 'DAY_90',
        previousBalance: finalCalc.previousOutstanding,
        newCharge: finalCalc.newCharge,
        subtotal: finalCalc.subtotal,
        penaltyAmount: finalCalc.penalty,
        totalDue: finalCalc.totalDue,
        status: 'DEFAULTER_FINAL',
        dueAt: now,
        deletionDate: now,
        policy,
      });
      finalInvoice = created.invoice;
      await persistPenaltyRow({ sub: fresh, invoice: finalInvoice, checkpointDay: 90, calc: finalCalc, penaltyRate: r });

      const actionUrl = buildActionUrl({
        customerId: fresh.customer_id,
        subscriptionId: fresh.subscription_id,
        invoiceId: finalInvoice.invoice_id,
        action: 'VIEW_INVOICES',
        ttlHours: policy.signed_link_ttl_hours,
      });

      const mailRes = await sendBillingLifecycleEmail({
        to: fresh.customer_email,
        templateKey: 'FINAL_DEFAULTER_D90',
        skipSmtp,
        pdfAttachment: { filename: created.pdf.filename, buffer: created.pdf.buffer },
        params: {
          customerName: fresh.customer_name,
          planName: fresh.plan_name,
          vpsId: fresh.vps_id,
          invoiceNumber: finalInvoice.invoice_number,
          previousBalance: finalCalc.previousOutstanding,
          newCharge: finalCalc.newCharge,
          subtotal: finalCalc.subtotal,
          penalty: finalCalc.penalty,
          totalDue: finalCalc.totalDue,
          deletedAt: now,
          dryRun: Boolean(policy.deletion_dry_run),
          actionUrl,
        },
      });

      await recordBillingLifecycleEvent({
        customerId: fresh.customer_id,
        vpsId: fresh.vps_id,
        subscriptionId: fresh.subscription_id,
        eventType: 'FINAL_DEFAULTER_D90',
        template: 'FINAL_DEFAULTER_D90',
        notificationStatus: mailRes.status,
        invoiceId: finalInvoice.invoice_id,
        messageId: mailRes.messageId,
        actorJob,
        idempotencyKey: buildIdempotencyKey('notif', fresh.subscription_id, cycleKey, 'FINAL_DEFAULTER_D90'),
        payload: { ...finalCalc, dryRun: Boolean(policy.deletion_dry_run) },
      });
    }

    // Execute permanent deletion (or dry-run)
    const destroyed = await destroyCustomerVmsAndStorage(fresh, {
      dryRun: Boolean(policy.deletion_dry_run),
      vmAdapter,
    });

    const finalStatus = Boolean(fresh.auto_renew) || finalTotal > 0 ? 'TERMINATED_DEFAULTER' : 'DELETED';
    const pathType = finalStatus === 'TERMINATED_DEFAULTER' ? 'PATH_A_DEFAULTER' : 'PATH_B_EXPIRED';

    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Subscriptions]
       SET status = @P2, outstanding_balance = @P3, updated_at = SYSUTCDATETIME()
       WHERE subscription_id = @P1`,
      fresh.subscription_id,
      finalStatus,
      finalTotal
    );

    if (finalStatus === 'TERMINATED_DEFAULTER') {
      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Users] SET billing_status = 'DEFAULTER' WHERE user_id = @P1`,
        fresh.customer_id
      );
    }

    // Permanent Deletion Confirmation Record (outlives deleted VPS data)
    const delKey = buildIdempotencyKey('del', fresh.subscription_id, cycleKey, 'DAY90');
    await prisma.$executeRawUnsafe(
      `IF NOT EXISTS (SELECT 1 FROM [dbo].[Billing_Deletion_Records] WHERE idempotency_key = @P1)
       INSERT INTO [dbo].[Billing_Deletion_Records]
         (customer_id, subscription_id, vps_id, vm_name, path_type, final_outstanding,
          deleted_resources_json, dry_run, executed_by_job, pre_delete_check_json, idempotency_key)
       VALUES (@P2, @P3, @P4, @P5, @P6, @P7, @P8, @P9, @P10, @P11, @P1)`,
      delKey,
      Number(fresh.customer_id),
      Number(fresh.subscription_id),
      Number(fresh.vps_id),
      String(fresh.vm_name || `vps-${fresh.vps_id}`),
      pathType,
      finalTotal,
      JSON.stringify(destroyed),
      policy.deletion_dry_run ? 1 : 0,
      String(actorJob).slice(0, 64),
      JSON.stringify(preCheck)
    );

    await recordBillingLifecycleEvent({
      customerId: fresh.customer_id,
      vpsId: fresh.vps_id,
      subscriptionId: fresh.subscription_id,
      eventType: 'VPS_PERMANENTLY_DELETED',
      invoiceId: finalInvoice?.invoice_id || null,
      actorJob,
      payload: { pathType, finalStatus, finalTotal, destroyed, preCheck },
      isDeletionArchive: true,
    });

    return {
      ok: true,
      status: finalStatus,
      checkpoint: 90,
      finalTotal,
      ...(finalCalc || {}),
      dryRun: Boolean(policy.deletion_dry_run),
      destroyed,
    };
  }

  throw new Error(`Unsupported billing lifecycle jobType: ${jobType}`);
}

// ------------------------------------------------------------------------------
// Helper: Idempotent Renewal Charge Attempt (Day 30 / 31 / 32)
// ------------------------------------------------------------------------------
async function attemptRenewalCharge({ sub, invoice, pdf, attemptNumber, policy, actorJob, chargeAdapter, vmAdapter = null, skipSmtp }) {
  const idemKey = buildIdempotencyKey('pay', sub.customer_id, invoice.invoice_id, attemptNumber);
  const existingPay = await prisma.$queryRawUnsafe(
    `SELECT TOP 1 * FROM [dbo].[Billing_Payments] WHERE idempotency_key = @P1`,
    idemKey
  );
  if (Array.isArray(existingPay) && existingPay.length > 0) {
    return { ok: existingPay[0].status === 'SUCCEEDED', idempotentReplay: true, payment: existingPay[0] };
  }

  const amount = roundHalfUp2(invoice.total_due);
  const chargeRes = await chargeAdapter({ sub, invoice, amount, attemptNumber, idempotencyKey: idemKey });

  await prisma.$executeRawUnsafe(
    `INSERT INTO [dbo].[Billing_Payments]
       (customer_id, invoice_id, subscription_id, attempt_number, idempotency_key, provider,
        provider_intent_id, payment_method_token, amount, currency, status, failure_code, failure_message)
     VALUES (@P1, @P2, @P3, @P4, @P5, 'STRIPE', @P6, @P7, @P8, 'USD', @P9, @P10, @P11)`,
    Number(sub.customer_id),
    Number(invoice.invoice_id),
    Number(sub.subscription_id),
    Number(attemptNumber),
    idemKey,
    chargeRes.providerIntentId || null,
    chargeRes.paymentMethodToken || null,
    amount,
    chargeRes.success ? 'SUCCEEDED' : 'FAILED',
    chargeRes.failureCode || null,
    chargeRes.failureMessage ? String(chargeRes.failureMessage).slice(0, 500) : null
  );

  const cycleKey = new Date(sub.cycle_started_at).toISOString();

  if (chargeRes.success) {
    // Advance renewal_at by exact billing_cycle_days UTC (same time of day)
    const newCycleStart = new Date(sub.renewal_at);
    const nextRenewalAt = addExactUtcDays(newCycleStart, policy.billing_cycle_days);

    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Invoices] SET status = 'PAID', paid_at = SYSUTCDATETIME() WHERE invoice_id = @P1`,
      Number(invoice.invoice_id)
    );
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Subscriptions]
       SET status = 'ACTIVE',
           cycle_started_at = CAST(@P2 AS DATETIME2(3)),
           renewal_at = CAST(@P3 AS DATETIME2(3)),
           grace_ends_at = NULL,
           outstanding_balance = 0.00,
           updated_at = SYSUTCDATETIME()
       WHERE subscription_id = @P1`,
      sub.subscription_id,
      newCycleStart.toISOString(),
      nextRenewalAt.toISOString()
    );
    await cancelPendingJobsForSubscription(sub.subscription_id, ['GRACE_RETRY_1', 'GRACE_RETRY_2', 'DAY30_SUSPEND', 'DAY33_SUSPEND']);

    if (sub.source_subscription_id) {
      await prisma.subscription.update({
        where: { subscriptionId: Number(sub.source_subscription_id) },
        data: {
          status: 'ACTIVE',
          nextBillingDate: nextRenewalAt,
          endDate: nextRenewalAt,
        },
      }).catch(() => {});
    }

    const refreshed = await getLifecycleSubscription(sub.subscription_id);
    await scheduleInitialCycleJobs(refreshed, policy);

    const paidPdf = generateAndStoreInvoicePdf({
      invoiceNumber: invoice.invoice_number,
      status: 'PAID',
      issuedAt: invoice.issued_at,
      dueAt: invoice.due_at,
      customerName: sub.customer_name,
      customerEmail: sub.customer_email,
      planName: sub.plan_name,
      planSpecs: sub.plan_specs || '',
      vpsId: sub.vps_id,
      vmName: sub.vm_name,
      checkpointLabel: 'RENEWAL_PAID',
      newCharge: amount,
      subtotal: amount,
      penaltyAmount: 0,
      totalDue: amount,
    });

    const actionUrl = buildActionUrl({
      customerId: sub.customer_id,
      subscriptionId: sub.subscription_id,
      invoiceId: invoice.invoice_id,
      action: 'VIEW_INVOICES',
      ttlHours: policy.signed_link_ttl_hours,
    });

    const mailRes = await sendBillingLifecycleEmail({
      to: sub.customer_email,
      templateKey: 'PAYMENT_SUCCESS',
      skipSmtp,
      pdfAttachment: { filename: paidPdf.filename, buffer: paidPdf.buffer },
      params: {
        customerName: sub.customer_name,
        planName: sub.plan_name,
        vpsId: sub.vps_id,
        invoiceNumber: invoice.invoice_number,
        amount,
        nextRenewalAt,
        actionUrl,
      },
    });

    await recordBillingLifecycleEvent({
      customerId: sub.customer_id,
      vpsId: sub.vps_id,
      subscriptionId: sub.subscription_id,
      eventType: 'PAYMENT_SUCCESS',
      template: 'PAYMENT_SUCCESS',
      notificationStatus: mailRes.status,
      invoiceId: invoice.invoice_id,
      messageId: mailRes.messageId,
      actorJob,
      idempotencyKey: buildIdempotencyKey('notif', sub.subscription_id, cycleKey, `PAYMENT_SUCCESS_${attemptNumber}`),
      payload: { amount, attemptNumber, nextRenewalAt: nextRenewalAt.toISOString() },
    });

    return { ok: true, status: 'ACTIVE', charged: amount, nextRenewalAt: nextRenewalAt.toISOString() };
  }

  // FAILURE on Day 30 -> Run up to 3 automatic retries spaced 6 hours apart (0h, +6h, +12h).
  // VMs remain active during the 12-hour retry window with $0 penalty; as soon as Attempt #3 fails,
  // immediately suspend VMs and apply the flat 10% late fee (no 3-day grace window).
  const retryMaxAttempts = Math.max(1, Number(policy.retry_max_attempts || 3));
  const retryIntervalHours = Math.max(1, Number(policy.retry_interval_hours || 6));
  const retryWindowEndsAt = addExactUtcHours(sub.renewal_at, retryIntervalHours * (retryMaxAttempts - 1));

  if (attemptNumber === 1) {
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Subscriptions]
       SET status = 'GRACE',
           grace_ends_at = CAST(@P2 AS DATETIME2(3)),
           outstanding_balance = @P3,
           updated_at = SYSUTCDATETIME()
       WHERE subscription_id = @P1`,
      sub.subscription_id,
      retryWindowEndsAt.toISOString(),
      amount
    );

    // Schedule Retry #2 (+6h) and Retry #3 (+12h)
    await enqueueBillingJob({
      subscriptionId: sub.subscription_id,
      jobType: 'GRACE_RETRY_1',
      runAt: addExactUtcHours(sub.renewal_at, retryIntervalHours),
      idempotencyKey: buildIdempotencyKey('job', sub.subscription_id, cycleKey, 'GRACE_RETRY_1'),
    });
    await enqueueBillingJob({
      subscriptionId: sub.subscription_id,
      jobType: 'GRACE_RETRY_2',
      runAt: addExactUtcHours(sub.renewal_at, retryIntervalHours * 2),
      idempotencyKey: buildIdempotencyKey('job', sub.subscription_id, cycleKey, 'GRACE_RETRY_2'),
    });

    const actionUrl = buildActionUrl({
      customerId: sub.customer_id,
      subscriptionId: sub.subscription_id,
      invoiceId: invoice.invoice_id,
      action: 'PAY_INVOICE',
      ttlHours: policy.signed_link_ttl_hours,
    });

    const mailRes = await sendBillingLifecycleEmail({
      to: sub.customer_email,
      templateKey: 'PAYMENT_FAILED',
      skipSmtp,
      params: {
        customerName: sub.customer_name,
        planName: sub.plan_name,
        vpsId: sub.vps_id,
        amount,
        graceEndsAt: retryWindowEndsAt,
        retryIntervalHours,
        retryMaxAttempts,
        failureReason: chargeRes.failureMessage,
        actionUrl,
      },
    });

    await recordBillingLifecycleEvent({
      customerId: sub.customer_id,
      vpsId: sub.vps_id,
      subscriptionId: sub.subscription_id,
      eventType: 'PAYMENT_FAILED',
      template: 'PAYMENT_FAILED',
      notificationStatus: mailRes.status,
      invoiceId: invoice.invoice_id,
      messageId: mailRes.messageId,
      actorJob,
      idempotencyKey: buildIdempotencyKey('notif', sub.subscription_id, cycleKey, 'PAYMENT_FAILED_D30'),
      payload: {
        amount,
        attemptNumber,
        retryIntervalHours,
        retryMaxAttempts,
        failureCode: chargeRes.failureCode,
        failureMessage: chargeRes.failureMessage,
        retryWindowEndsAt: retryWindowEndsAt.toISOString(),
        vmsSuspended: false,
      },
    });
  } else {
    await recordBillingLifecycleEvent({
      customerId: sub.customer_id,
      vpsId: sub.vps_id,
      subscriptionId: sub.subscription_id,
      eventType: `GRACE_RETRY_${attemptNumber}_FAILED`,
      invoiceId: invoice.invoice_id,
      actorJob,
      payload: { amount, attemptNumber, failureCode: chargeRes.failureCode, failureMessage: chargeRes.failureMessage },
    });

    // All 3 retry attempts exhausted -> immediately suspend VMs & apply flat 10% late fee
    if (attemptNumber >= retryMaxAttempts) {
      return executeLifecycleJob({
        subscriptionId: sub.subscription_id,
        jobType: 'DAY30_SUSPEND',
        actorJob,
        vmAdapter,
        skipSmtp,
      });
    }
  }

  return { ok: false, status: 'GRACE', attemptNumber, graceEndsAt: retryWindowEndsAt.toISOString(), failureCode: chargeRes.failureCode };
}

async function persistPenaltyRow({ sub, invoice, checkpointDay, calc, penaltyRate }) {
  const cycleKey = new Date(sub.cycle_started_at).toISOString();
  const penKey = buildIdempotencyKey('pen', sub.subscription_id, cycleKey, `day${checkpointDay}`);
  await prisma.$executeRawUnsafe(
    `IF NOT EXISTS (SELECT 1 FROM [dbo].[Billing_Penalties] WHERE idempotency_key = @P1)
     INSERT INTO [dbo].[Billing_Penalties]
       (subscription_id, invoice_id, checkpoint_day, previous_outstanding, new_cycle_charge,
        subtotal, penalty_rate, penalty_amount, resulting_outstanding, idempotency_key)
     VALUES (@P2, @P3, @P4, @P5, @P6, @P7, @P8, @P9, @P10, @P1)`,
    penKey,
    Number(sub.subscription_id),
    Number(invoice.invoice_id),
    Number(checkpointDay),
    calc.previousOutstanding,
    calc.newCharge,
    calc.subtotal,
    Number(penaltyRate),
    calc.penalty,
    calc.totalDue
  );
}

// ==============================================================================
// CANCELLATION (Active OR While Overdue — freezes balance, keeps Day 90 clock!)
// ==============================================================================
export async function cancelLifecycleSubscription({
  subscriptionId,
  actorJob = 'customer-api',
  skipSmtp = false,
}) {
  await ensureBillingLifecycleSchema();
  const policy = await getBillingPolicy();
  const sub = await getLifecycleSubscription(subscriptionId);
  if (!sub) throw new Error(`Subscription #${subscriptionId} not found.`);

  const isOverdue = ['SUSPENDED', 'OVERDUE_60', 'DELETION_WARNING', 'GRACE'].includes(sub.status) || Number(sub.outstanding_balance) > 0;
  const newStatus = isOverdue ? 'CANCELLED_OVERDUE' : 'CANCELLED';

  await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Billing_Subscriptions]
     SET auto_renew = 0,
         status = @P2,
         cancelled_at = SYSUTCDATETIME(),
         updated_at = SYSUTCDATETIME()
     WHERE subscription_id = @P1`,
    sub.subscription_id,
    newStatus
  );

  // Stop any future cycle charges / penalties, NEVER cancel DAY83_WARNING or DAY90_DELETE!
  await cancelPendingJobsForSubscription(sub.subscription_id, ['GRACE_RETRY_1', 'GRACE_RETRY_2', 'DAY60_OVERDUE']);

  const actionUrl = buildActionUrl({
    customerId: sub.customer_id,
    subscriptionId: sub.subscription_id,
    action: isOverdue ? 'PAY_INVOICE' : 'RESUBSCRIBE',
    ttlHours: policy.signed_link_ttl_hours,
  });

  const mailRes = await sendBillingLifecycleEmail({
    to: sub.customer_email,
    templateKey: 'CANCEL_CONFIRM',
    skipSmtp,
    params: {
      customerName: sub.customer_name,
      planName: sub.plan_name,
      vpsId: sub.vps_id,
      outstandingBalance: roundHalfUp2(sub.outstanding_balance),
      deletionDate: sub.deletion_scheduled_at,
      actionUrl,
    },
  });

  await recordBillingLifecycleEvent({
    customerId: sub.customer_id,
    vpsId: sub.vps_id,
    subscriptionId: sub.subscription_id,
    eventType: 'CANCEL_CONFIRM',
    template: 'CANCEL_CONFIRM',
    notificationStatus: mailRes.status,
    messageId: mailRes.messageId,
    actorJob,
    idempotencyKey: buildIdempotencyKey('notif', sub.subscription_id, 'CANCEL_CONFIRM', Date.now()),
    payload: {
      previousStatus: sub.status,
      newStatus,
      frozenOutstandingBalance: roundHalfUp2(sub.outstanding_balance),
      deletionClockUnchangedAt: sub.deletion_scheduled_at,
    },
  });

  return {
    ok: true,
    status: newStatus,
    autoRenew: false,
    frozenOutstandingBalance: roundHalfUp2(sub.outstanding_balance),
    deletionScheduledAt: sub.deletion_scheduled_at,
  };
}

// ==============================================================================
// PAYMENT SETTLEMENT (Inside Grace, Before Day 90, or After Day 90 Deletion)
// ==============================================================================
export async function settleLifecycleBalance({
  subscriptionId,
  paidAmount,
  providerIntentId = null,
  actorJob = 'customer-payment',
  vmAdapter = null,
  skipSmtp = false,
  now = new Date(),
}) {
  await ensureBillingLifecycleSchema();
  const policy = await getBillingPolicy();
  const sub = await getLifecycleSubscription(subscriptionId);
  if (!sub) throw new Error(`Subscription #${subscriptionId} not found.`);

  const due = roundHalfUp2(sub.outstanding_balance > 0 ? sub.outstanding_balance : sub.package_price);
  const paid = roundHalfUp2(paidAmount ?? due);
  if (paid < due) {
    throw new Error(`Full outstanding balance of $${due.toFixed(2)} is required (received $${paid.toFixed(2)}).`);
  }

  // Case A: Payment AFTER Day 90 Deletion -> Settle accounting balance ONLY, cannot restore deleted data!
  if (['TERMINATED_DEFAULTER', 'DELETED'].includes(sub.status)) {
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Subscriptions] SET outstanding_balance = 0.00, updated_at = SYSUTCDATETIME() WHERE subscription_id = @P1`,
      sub.subscription_id
    );
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Invoices] SET status = 'PAID', paid_at = SYSUTCDATETIME() WHERE subscription_id = @P1 AND status <> 'PAID'`,
      sub.subscription_id
    );
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Users] SET billing_status = 'GOOD_STANDING' WHERE user_id = @P1`,
      sub.customer_id
    );
    await recordBillingLifecycleEvent({
      customerId: sub.customer_id,
      vpsId: sub.vps_id,
      subscriptionId: sub.subscription_id,
      eventType: 'POST_DELETION_DEBT_SETTLED',
      actorJob,
      payload: { paid, dataRestorable: false, providerIntentId },
    });
    return {
      ok: true,
      paid,
      dataRestorable: false,
      message: 'Outstanding balance settled, but VM & storage data was permanently deleted at Day 90 and cannot be restored. Please create a new VPS service.',
    };
  }

  // Case B: Payment inside Grace OR before Day 90 -> Restore access, power ON VMs, reset clock to Day 0!
  const nextRenewalAt = addExactUtcDays(now, policy.billing_cycle_days);
  const wasGrace = sub.status === 'GRACE';

  await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Billing_Invoices] SET status = 'PAID', paid_at = SYSUTCDATETIME() WHERE subscription_id = @P1 AND status <> 'PAID'`,
    sub.subscription_id
  );
  await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Billing_Subscriptions]
     SET status = 'ACTIVE',
         auto_renew = 1,
         cycle_started_at = CAST(@P2 AS DATETIME2(3)),
         renewal_at = CAST(@P3 AS DATETIME2(3)),
         grace_ends_at = NULL,
         deletion_scheduled_at = NULL,
         cancelled_at = NULL,
         outstanding_balance = 0.00,
         payment_in_progress = 0,
         updated_at = SYSUTCDATETIME()
     WHERE subscription_id = @P1`,
    sub.subscription_id,
    now.toISOString(),
    nextRenewalAt.toISOString()
  );
  await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Users] SET billing_status = 'GOOD_STANDING' WHERE user_id = @P1`,
    sub.customer_id
  );

  // Cancel all pending overdue/deletion/retry jobs and schedule fresh cycle
  await cancelPendingJobsForSubscription(sub.subscription_id);
  const refreshed = await getLifecycleSubscription(sub.subscription_id);
  await scheduleInitialCycleJobs(refreshed, policy);

  const powerRes = wasGrace ? { alreadyActive: true } : await powerOnCustomerVms(sub, { vmAdapter });

  const receiptNumber = `ATC-RCPT-${sub.subscription_id}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const pdf = generateAndStoreInvoicePdf({
    invoiceNumber: receiptNumber,
    status: 'PAID',
    issuedAt: now,
    dueAt: now,
    customerName: sub.customer_name,
    customerEmail: sub.customer_email,
    planName: sub.plan_name,
    vpsId: sub.vps_id,
    vmName: sub.vm_name,
    checkpointLabel: wasGrace ? 'GRACE_PAID_NO_PENALTY' : 'REACTIVATION_PAID',
    newCharge: paid,
    subtotal: paid,
    penaltyAmount: 0,
    totalDue: paid,
  });

  const actionUrl = buildActionUrl({
    customerId: sub.customer_id,
    subscriptionId: sub.subscription_id,
    action: 'OPEN_DASHBOARD',
    ttlHours: policy.signed_link_ttl_hours,
  });

  const templateKey = wasGrace ? 'PAYMENT_SUCCESS' : 'REACTIVATION_RECEIPT';
  const mailRes = await sendBillingLifecycleEmail({
    to: sub.customer_email,
    templateKey,
    skipSmtp,
    pdfAttachment: { filename: pdf.filename, buffer: pdf.buffer },
    params: {
      customerName: sub.customer_name,
      planName: sub.plan_name,
      vpsId: sub.vps_id,
      invoiceNumber: receiptNumber,
      amount: paid,
      nextRenewalAt,
      actionUrl,
    },
  });

  await recordBillingLifecycleEvent({
    customerId: sub.customer_id,
    vpsId: sub.vps_id,
    subscriptionId: sub.subscription_id,
    eventType: templateKey,
    template: templateKey,
    notificationStatus: mailRes.status,
    messageId: mailRes.messageId,
    actorJob,
    idempotencyKey: buildIdempotencyKey('notif', sub.subscription_id, templateKey, now.toISOString()),
    payload: { paid, wasGrace, penaltyApplied: !wasGrace && due > Number(sub.package_price), powerRes, nextRenewalAt: nextRenewalAt.toISOString() },
  });

  return {
    ok: true,
    status: 'ACTIVE',
    paid,
    dataRestorable: true,
    penaltyClosed: true,
    nextRenewalAt: nextRenewalAt.toISOString(),
    powerRes,
  };
}

// ==============================================================================
// BACKGROUND EXACT-UTC POLLER (Runs every 30 seconds with row-level lease lock)
// ==============================================================================
let schedulerTimer = null;

export async function pollDueLifecycleJobsOnce() {
  const policy = await getBillingPolicy();
  if (!policy.billing_scheduler_enabled) return { processed: 0, disabled: true };

  const dueJobs = await prisma.$queryRawUnsafe(
    `SELECT TOP 20 *
     FROM [dbo].[Billing_Scheduled_Jobs]
     WHERE status = 'PENDING' AND run_at <= SYSUTCDATETIME()
     ORDER BY run_at ASC`
  );

  let processed = 0;
  for (const job of dueJobs || []) {
    // Atomic lease claim
    const claimed = await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Scheduled_Jobs]
       SET status = 'LOCKED', locked_by = @P2, locked_until = DATEADD(SECOND, 120, SYSUTCDATETIME()), attempts = attempts + 1
       WHERE job_id = @P1 AND status = 'PENDING'`,
      Number(job.job_id),
      WORKER_ID
    );
    if (!claimed) continue;

    try {
      const res = await executeLifecycleJob({
        subscriptionId: job.subscription_id,
        jobType: job.job_type,
        actorJob: WORKER_ID,
      });

      if (res?.deferred) {
        await prisma.$executeRawUnsafe(
          `UPDATE [dbo].[Billing_Scheduled_Jobs]
           SET status = 'PENDING', run_at = DATEADD(MINUTE, 10, SYSUTCDATETIME()), locked_by = NULL, locked_until = NULL
           WHERE job_id = @P1`,
          Number(job.job_id)
        );
      } else {
        await prisma.$executeRawUnsafe(
          `UPDATE [dbo].[Billing_Scheduled_Jobs]
           SET status = 'DONE', locked_by = NULL, locked_until = NULL
           WHERE job_id = @P1`,
          Number(job.job_id)
        );
      }
      processed++;
    } catch (err) {
      const nextStatus = Number(job.attempts || 0) >= 4 ? 'FAILED' : 'PENDING';
      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Billing_Scheduled_Jobs]
         SET status = @P2, run_at = DATEADD(MINUTE, 5, SYSUTCDATETIME()), last_error = @P3, locked_by = NULL, locked_until = NULL
         WHERE job_id = @P1`,
        Number(job.job_id),
        nextStatus,
        String(err.message || err).slice(0, 1000)
      );
    }
  }
  return { processed };
}

export function startAutomatedBillingLifecycleWorker() {
  ensureBillingLifecycleSchema()
    .then(() => {
      console.log('[BillingLifecycle] Schema verified & exact-UTC scheduler active (30s poll).');
    })
    .catch((err) => {
      console.error('[BillingLifecycle] Startup schema init warning:', err.message);
    });

  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(() => {
    pollDueLifecycleJobsOnce().catch((err) => {
      console.error('[BillingLifecycle] Poll cycle error:', err.message);
    });
  }, 30_000);
}
