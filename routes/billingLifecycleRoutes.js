// ==============================================================================
// Routes: routes/billingLifecycleRoutes.js
// Purpose: Customer & Admin API endpoints for automated billing lifecycle,
//          PDF invoices, cancellation, settlement, policy config, legal hold,
//          and RBAC-protected audit logs.
// ==============================================================================

import express from 'express';
import fs from 'fs';
import authenticateToken from '../middleware/authMiddleware.js';
import { userHasAdminRole } from '../middleware/auth.js';
import prisma from '../lib/prisma.js';
import { ensureBillingLifecycleSchema, getBillingPolicy, updateBillingPolicy, recordTermsAcceptance } from '../services/billingPolicyService.js';
import { recordBillingLifecycleEvent } from '../services/billingAuditSinkService.js';
import {
  getLifecycleSubscription,
  cancelLifecycleSubscription,
  settleLifecycleBalance,
} from '../services/billingLifecycleScheduler.js';
import { generateAndStoreInvoicePdf } from '../services/billingInvoicePdfService.js';
import { verifyBillingActionToken, roundHalfUp2 } from '../lib/billingPenaltyEngine.js';
import {
  getOrCreateStripeCustomer,
  createPaymentIntent,
  retrievePaymentIntent,
  encodeStripePaymentMethodRef,
  formatCardBrand,
} from '../services/stripeService.js';

const router = express.Router();

// SECURITY: exact, DB-backed admin check (no substring matching, no JWT role trust)
async function requireAdmin(req, res, next) {
  try {
    const isAdmin = req.user?.isImpersonated !== true && (await userHasAdminRole(req.user?.userId || req.user?.id));
    if (!isAdmin) {
      return res.status(403).json({ success: false, error: 'Admin privileges required for billing policy & audit logs.' });
    }
    return next();
  } catch (err) {
    console.error('[billingLifecycle requireAdmin] Role verification failed:', err.message);
    return res.status(503).json({ success: false, error: 'Unable to verify privileges. Please try again.' });
  }
}

// Public signed-link verifier (short-lived HMAC-SHA256 email CTA token)
router.get('/verify-action-token', async (req, res) => {
  try {
    const decoded = verifyBillingActionToken(req.query.token);
    const sub = await getLifecycleSubscription(decoded.subscriptionId);
    if (!sub || Number(sub.customer_id) !== Number(decoded.customerId)) {
      return res.status(404).json({ success: false, error: 'Subscription not found for this link.' });
    }
    return res.json({
      success: true,
      action: decoded.action,
      subscriptionId: Number(sub.subscription_id),
      status: sub.status,
      outstandingBalance: Number(sub.outstanding_balance),
      deletionScheduledAt: sub.deletion_scheduled_at,
    });
  } catch {
    return res.status(401).json({ success: false, error: 'Payment link is invalid or has expired.' });
  }
});

router.use(authenticateToken);

// 1. Customer Billing Lifecycle Overview (always accessible even when SUSPENDED/DEFAULTER!)
router.get('/status', async (req, res) => {
  try {
    await ensureBillingLifecycleSchema();
    const userId = Number(req.user.userId || req.user.id);

    const [subscriptions, invoices, penalties, notifications] = await Promise.all([
      prisma.$queryRawUnsafe(
        `SELECT * FROM [dbo].[Billing_Subscriptions] WHERE customer_id = @P1 ORDER BY subscription_id DESC`,
        userId
      ),
      prisma.$queryRawUnsafe(
        `SELECT TOP 50 * FROM [dbo].[Billing_Invoices] WHERE customer_id = @P1 ORDER BY invoice_id DESC`,
        userId
      ),
      prisma.$queryRawUnsafe(
        `SELECT TOP 50 p.* FROM [dbo].[Billing_Penalties] p
         JOIN [dbo].[Billing_Subscriptions] s ON s.subscription_id = p.subscription_id
         WHERE s.customer_id = @P1 ORDER BY p.penalty_id DESC`,
        userId
      ),
      prisma.$queryRawUnsafe(
        `SELECT TOP 50 * FROM [dbo].[Billing_Notifications] WHERE customer_id = @P1 ORDER BY id DESC`,
        userId
      ),
    ]);

    return res.json({ success: true, subscriptions, invoices, penalties, notifications });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 1b. Persistent Dashboard Overdue / Deletion-Countdown Banner + DB "banner viewed" Legal Proof
router.get('/banner', async (req, res) => {
  try {
    await ensureBillingLifecycleSchema();
    const userId = Number(req.user.userId || req.user.id);
    const includeTest = req.query.includeTest === '1';

    const rows = await prisma.$queryRawUnsafe(
      `SELECT TOP 1 subscription_id, vps_id, vm_name, plan_name, status,
              outstanding_balance, grace_ends_at, deletion_scheduled_at, is_test_scenario
       FROM [dbo].[Billing_Subscriptions]
       WHERE customer_id = @P1
         AND (${includeTest ? '1 = 1' : 'is_test_scenario = 0'})
         AND status IN ('GRACE','SUSPENDED','OVERDUE_60','CANCELLED_OVERDUE','EXPIRED','DELETION_WARNING')
       ORDER BY
         CASE status
           WHEN 'DELETION_WARNING' THEN 1
           WHEN 'OVERDUE_60' THEN 2
           WHEN 'SUSPENDED' THEN 3
           WHEN 'CANCELLED_OVERDUE' THEN 4
           WHEN 'EXPIRED' THEN 5
           WHEN 'GRACE' THEN 6
           ELSE 7
         END ASC, updated_at DESC`,
      userId
    );

    const active = rows?.[0];
    if (!active) {
      return res.json({ success: true, showBanner: false, banner: null });
    }

    const ip = String(req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 64);
    const ua = String(req.headers['user-agent'] || '').slice(0, 500);

    // Log "banner viewed" timestamp in DB (throttled to 1 insert per 30 min per subscription)
    const recentView = await prisma.$queryRawUnsafe(
      `SELECT TOP 1 view_id FROM [dbo].[Billing_Banner_Views]
       WHERE customer_id = @P1 AND subscription_id = @P2
         AND viewed_at >= DATEADD(MINUTE, -30, SYSUTCDATETIME())
       ORDER BY view_id DESC`,
      userId,
      Number(active.subscription_id)
    );

    let viewId = recentView?.[0]?.view_id ? Number(recentView[0].view_id) : null;
    if (!viewId) {
      const inserted = await prisma.$queryRawUnsafe(
        `INSERT INTO [dbo].[Billing_Banner_Views]
           (customer_id, subscription_id, banner_status, outstanding_balance, deletion_scheduled_at, ip_address, user_agent, viewed_at)
         OUTPUT INSERTED.view_id
         VALUES (@P1, @P2, @P3, @P4, TRY_CAST(NULLIF(@P5, '') AS DATETIME2(3)), @P6, @P7, SYSUTCDATETIME())`,
        userId,
        Number(active.subscription_id),
        String(active.status),
        Number(active.outstanding_balance || 0),
        active.deletion_scheduled_at ? new Date(active.deletion_scheduled_at).toISOString() : '',
        ip || null,
        ua || null
      );
      viewId = inserted?.[0]?.view_id ? Number(inserted[0].view_id) : null;

      recordBillingLifecycleEvent({
        customerId: userId,
        vpsId: active.vps_id,
        subscriptionId: active.subscription_id,
        eventType: 'BILLING_BANNER_VIEWED',
        actorJob: `customer:${userId}`,
        payload: {
          viewId,
          status: active.status,
          outstandingBalance: Number(active.outstanding_balance || 0),
          deletionScheduledAt: active.deletion_scheduled_at || null,
          ipAddress: ip,
        },
      }).catch(() => {});
    }

    return res.json({
      success: true,
      showBanner: true,
      banner: {
        viewId,
        subscriptionId: Number(active.subscription_id),
        vpsId: Number(active.vps_id),
        vmName: active.vm_name,
        planName: active.plan_name,
        status: active.status,
        outstandingBalance: Number(active.outstanding_balance || 0),
        graceEndsAt: active.grace_ends_at || null,
        deletionScheduledAt: active.deletion_scheduled_at || null,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 1c. Record Explicit Customer Acknowledgement / CTA Click on Overdue Banner
router.post('/banner/acknowledge', async (req, res) => {
  try {
    await ensureBillingLifecycleSchema();
    const userId = Number(req.user.userId || req.user.id);
    const viewId = Number(req.body?.viewId || 0);
    const subscriptionId = Number(req.body?.subscriptionId || 0);

    if (viewId > 0) {
      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Billing_Banner_Views]
         SET acknowledged_at = SYSUTCDATETIME()
         WHERE view_id = @P1 AND customer_id = @P2`,
        viewId,
        userId
      );
    } else if (subscriptionId > 0) {
      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Billing_Banner_Views]
         SET acknowledged_at = SYSUTCDATETIME()
         WHERE view_id = (
           SELECT TOP 1 view_id FROM [dbo].[Billing_Banner_Views]
           WHERE customer_id = @P1 AND subscription_id = @P2
           ORDER BY view_id DESC
         )`,
        userId,
        subscriptionId
      );
    }

    return res.json({ success: true, acknowledgedAt: new Date().toISOString() });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 1d. Explicit Terms of Contract Acceptance Endpoint (Checkout / Renewal)
router.post('/terms-accept', async (req, res) => {
  try {
    const userId = Number(req.user.userId || req.user.id);
    const email = req.user.email || req.body?.email || '';
    await recordTermsAcceptance({
      customerId: userId,
      email,
      source: req.body?.source || 'CHECKOUT_OR_PORTAL',
      ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '',
      userAgent: req.headers['user-agent'] || '',
    });
    return res.json({ success: true, acceptedAt: new Date().toISOString() });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Download Itemized Invoice PDF
router.get('/invoices/:invoiceId/pdf', async (req, res) => {
  try {
    await ensureBillingLifecycleSchema();
    const userId = Number(req.user.userId || req.user.id);
    const isAdmin = await userHasAdminRole(userId);
    const invoiceId = Number(req.params.invoiceId);

    const rows = await prisma.$queryRawUnsafe(
      `SELECT i.*, u.full_name, u.email, s.plan_name, s.plan_specs, s.vps_id, s.vm_name
       FROM [dbo].[Billing_Invoices] i
       JOIN [dbo].[Users] u ON u.user_id = i.customer_id
       JOIN [dbo].[Billing_Subscriptions] s ON s.subscription_id = i.subscription_id
       WHERE i.invoice_id = @P1`,
      invoiceId
    );
    const inv = rows?.[0];
    if (!inv) return res.status(404).json({ success: false, error: 'Invoice not found.' });
    if (!isAdmin && Number(inv.customer_id) !== userId) {
      return res.status(403).json({ success: false, error: 'Forbidden.' });
    }

    if (inv.pdf_storage_path && fs.existsSync(inv.pdf_storage_path)) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${inv.invoice_number}.pdf"`);
      return fs.createReadStream(inv.pdf_storage_path).pipe(res);
    }

    const lines = await prisma.$queryRawUnsafe(
      `SELECT description, amount FROM [dbo].[Billing_Invoice_Lines] WHERE invoice_id = @P1 ORDER BY sort_order ASC`,
      invoiceId
    );
    const pdf = generateAndStoreInvoicePdf({
      invoiceNumber: inv.invoice_number,
      status: inv.status,
      issuedAt: inv.issued_at,
      dueAt: inv.due_at,
      deletionDate: inv.deletion_date,
      customerName: inv.full_name,
      customerEmail: inv.email,
      planName: inv.plan_name,
      planSpecs: inv.plan_specs || '',
      vpsId: inv.vps_id,
      vmName: inv.vm_name,
      checkpointLabel: inv.cycle_checkpoint,
      lines,
      previousBalance: inv.previous_balance,
      newCharge: inv.new_charge,
      subtotal: inv.subtotal,
      penaltyAmount: inv.penalty_amount,
      totalDue: inv.total_due,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${pdf.filename}"`);
    return res.send(pdf.buffer);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Cancel Subscription (Active OR While Overdue — freezes balance, keeps Day 90 clock!)
router.post('/subscriptions/:id/cancel', async (req, res) => {
  try {
    const userId = Number(req.user.userId || req.user.id);
    const sub = await getLifecycleSubscription(req.params.id);
    if (!sub) return res.status(404).json({ success: false, error: 'Subscription not found.' });
    if (Number(sub.customer_id) !== userId) {
      return res.status(403).json({ success: false, error: 'Forbidden.' });
    }

    const result = await cancelLifecycleSubscription({
      subscriptionId: sub.subscription_id,
      actorJob: `customer:${userId}`,
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// 4a. Create REAL Stripe PaymentIntent for Overdue Lifecycle OR Portal Subscription Reactivation
router.post('/subscriptions/:id/create-payment-intent', async (req, res) => {
  try {
    await ensureBillingLifecycleSchema();
    const userId = Number(req.user.userId || req.user.id);
    const isPortalSub = req.body?.source === 'portal';
    const isVmSource = req.body?.source === 'vm';
    const user = await prisma.user.findUnique({ where: { userId } });
    if (!user) return res.status(404).json({ success: false, error: 'User not found.' });

    let amountDue = 0;
    let planName = 'Cloud VPS Subscription';
    let lifecycleSubId = null;
    let portalSubId = null;

    if (isVmSource) {
      const vm = await prisma.virtualMachine.findFirst({
        where: { vmId: Number(req.params.id), userId },
        include: { subscription: { include: { plan: true } } },
      });
      if (!vm) return res.status(404).json({ success: false, error: 'VM not found.' });
      portalSubId = vm.subscriptionId || null;
      planName = vm.subscription?.plan?.name || vm.vmName || 'Cloud VPS';

      const linkedLc = await prisma.$queryRawUnsafe(
        `SELECT TOP 1 subscription_id, outstanding_balance FROM [dbo].[Billing_Subscriptions]
         WHERE customer_id = @P1 AND (vps_id = @P2 OR plan_id = @P3) AND outstanding_balance > 0
         ORDER BY updated_at DESC`,
        userId,
        Number(vm.vmId),
        Number(vm.subscription?.planId || 0)
      );
      if (linkedLc?.[0]?.outstanding_balance > 0) {
        lifecycleSubId = Number(linkedLc[0].subscription_id);
        amountDue = roundHalfUp2(Number(linkedLc[0].outstanding_balance));
      } else {
        amountDue = roundHalfUp2(Number(vm.subscription?.monthlyPrice || vm.subscription?.plan?.monthlyPrice || 6.99));
      }
    } else if (isPortalSub) {
      const pSub = await prisma.subscription.findFirst({
        where: { subscriptionId: Number(req.params.id), userId },
        include: { plan: true },
      });
      if (!pSub) return res.status(404).json({ success: false, error: 'Subscription not found.' });
      portalSubId = pSub.subscriptionId;
      planName = pSub.plan?.name || 'Cloud VPS Subscription';

      // Check if a linked Billing_Subscriptions overdue balance exists (with 10% penalty)
      const linkedLc = await prisma.$queryRawUnsafe(
        `SELECT TOP 1 subscription_id, outstanding_balance FROM [dbo].[Billing_Subscriptions]
         WHERE customer_id = @P1 AND plan_id = @P2 AND outstanding_balance > 0
         ORDER BY updated_at DESC`,
        userId,
        Number(pSub.planId)
      );
      if (linkedLc?.[0]?.outstanding_balance > 0) {
        lifecycleSubId = Number(linkedLc[0].subscription_id);
        amountDue = roundHalfUp2(Number(linkedLc[0].outstanding_balance));
      } else {
        amountDue = roundHalfUp2(Number(pSub.monthlyPrice || pSub.plan?.monthlyPrice || 6.99));
      }
    } else {
      const sub = await getLifecycleSubscription(req.params.id);
      if (!sub) return res.status(404).json({ success: false, error: 'Subscription not found.' });
      if (Number(sub.customer_id) !== userId) return res.status(403).json({ success: false, error: 'Forbidden.' });
      lifecycleSubId = Number(sub.subscription_id);
      planName = sub.plan_name || 'Cloud VPS Subscription';
      amountDue = roundHalfUp2(Number(sub.outstanding_balance) > 0 ? Number(sub.outstanding_balance) : Number(sub.package_price));

      // Mark mid-payment lock so Day 90 deletion can NEVER execute mid-checkout
      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Billing_Subscriptions] SET payment_in_progress = 1 WHERE subscription_id = @P1`,
        lifecycleSubId
      );
    }

    const stripeCustomer = await getOrCreateStripeCustomer({
      email: user.email,
      name: user.fullName || user.email,
      userId,
    });

    const intent = await createPaymentIntent({
      amount: amountDue,
      currency: 'usd',
      customerId: stripeCustomer.id,
      customerEmail: user.email,
      customerName: user.fullName || user.email,
      setupFutureUsage: 'off_session',
      metadata: {
        userId: String(userId),
        lifecycleSubscriptionId: lifecycleSubId ? String(lifecycleSubId) : '',
        portalSubscriptionId: portalSubId ? String(portalSubId) : '',
        planName,
        type: 'REAL_STRIPE_OVERDUE_SETTLEMENT',
      },
    });

    return res.json({
      success: true,
      clientSecret: intent.clientSecret,
      paymentIntentId: intent.paymentIntentId,
      amount: amountDue,
      currency: 'USD',
      planName,
      lifecycleSubscriptionId: lifecycleSubId,
      portalSubscriptionId: portalSubId,
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// 4b. Verify REAL Stripe PaymentIntent & Settle Outstanding Balance + Restore VMs
router.post('/subscriptions/:id/settle', async (req, res) => {
  try {
    await ensureBillingLifecycleSchema();
    const userId = Number(req.user.userId || req.user.id);
    const paymentIntentId = String(req.body?.paymentIntentId || '').trim();
    const isPortalSub = req.body?.source === 'portal';
    const isVmSource = req.body?.source === 'vm';

    if (!paymentIntentId || !paymentIntentId.startsWith('pi_')) {
      return res.status(400).json({
        success: false,
        error: 'A verified Stripe PaymentIntent (pi_...) is required to settle this balance.',
      });
    }

    // Server-side verification directly against Stripe API
    const pi = await retrievePaymentIntent(paymentIntentId);
    if (!pi || pi.status !== 'succeeded') {
      return res.status(402).json({
        success: false,
        error: `Stripe payment has not succeeded (status: ${pi?.status || 'unknown'}).`,
      });
    }

    const paidUsd = roundHalfUp2(Number(pi.amount_received || pi.amount || 0) / 100);

    // Save/update tokenized Stripe PaymentMethod on file (encrypted expiry, masked plain columns)
    const pm = pi.payment_method;
    if (pm && typeof pm === 'object' && pm.id && pi.customer) {
      const stripeCustomerId = typeof pi.customer === 'string' ? pi.customer : pi.customer.id;
      const encryptedRef = encodeStripePaymentMethodRef({
        stripeCustomerId,
        stripePaymentMethodId: pm.id,
        expMonth: pm.card?.exp_month || null,
        expYear: pm.card?.exp_year || null,
      });
      const brand = formatCardBrand(pm.card?.brand || 'card');
      const last4 = pm.card?.last4 || '0000';
      const holderName = pm.billing_details?.name || req.user?.fullName || 'Cardholder';

      await prisma.userPaymentMethod.updateMany({ where: { userId }, data: { isDefault: false } });
      await prisma.userPaymentMethod.create({
        data: {
          userId,
          cardBrand: brand,
          last4,
          expMonth: '**',
          expYear: '****',
          cardholderName: holderName,
          encryptedCardNumber: encryptedRef,
          encryptedCvc: '',
          isDefault: true,
        },
      });
    }

    let lifecycleResult = null;
    const targetLifecycleId = req.body?.lifecycleSubscriptionId
      ? Number(req.body.lifecycleSubscriptionId)
      : !isPortalSub && !isVmSource
      ? Number(req.params.id)
      : null;

    if (targetLifecycleId) {
      const sub = await getLifecycleSubscription(targetLifecycleId);
      if (!sub) return res.status(404).json({ success: false, error: 'Subscription not found.' });
      if (Number(sub.customer_id) !== userId) return res.status(403).json({ success: false, error: 'Forbidden.' });

      lifecycleResult = await settleLifecycleBalance({
        subscriptionId: sub.subscription_id,
        paidAmount: paidUsd,
        providerIntentId: pi.id,
        actorJob: `stripe-elements:${userId}`,
      });

      // Also restore any matching portal [Subscriptions] & [VirtualMachines] for this customer/VPS
      await prisma.subscription.updateMany({
        where: { userId, planId: Number(sub.plan_id), status: 'SUSPENDED' },
        data: {
          status: 'ACTIVE',
          nextBillingDate: new Date(Date.now() + 30 * 86400000),
          endDate: new Date(Date.now() + 30 * 86400000),
        },
      });
      if (Number(sub.vps_id) > 0) {
        await prisma.virtualMachine.updateMany({
          where: { userId, vmId: Number(sub.vps_id), status: 'SUSPENDED' },
          data: { status: 'STOPPED' },
        });
      }
    }

    if (isVmSource) {
      const targetVmId = Number(req.params.id);
      const vm = await prisma.virtualMachine.findFirst({ where: { vmId: targetVmId, userId } });
      if (vm?.subscriptionId) {
        await prisma.subscription.updateMany({
          where: { subscriptionId: vm.subscriptionId, userId },
          data: {
            status: 'ACTIVE',
            nextBillingDate: new Date(Date.now() + 30 * 86400000),
            endDate: new Date(Date.now() + 30 * 86400000),
          },
        });
      }
      await prisma.virtualMachine.updateMany({
        where: { userId, vmId: targetVmId, status: 'SUSPENDED' },
        data: { status: 'STOPPED' },
      });
    }

    if (isPortalSub) {
      const portalId = Number(req.params.id);
      await prisma.subscription.updateMany({
        where: { subscriptionId: portalId, userId },
        data: {
          status: 'ACTIVE',
          nextBillingDate: new Date(Date.now() + 30 * 86400000),
          endDate: new Date(Date.now() + 30 * 86400000),
        },
      });
      await prisma.virtualMachine.updateMany({
        where: { userId, subscriptionId: portalId, status: 'SUSPENDED' },
        data: { status: 'STOPPED' },
      });
    }

    return res.json({
      success: true,
      paymentIntentId: pi.id,
      paid: paidUsd,
      ...(lifecycleResult || { status: 'ACTIVE', dataRestorable: true }),
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// 5. Admin-Only Policy Configuration & Legal Hold & RBAC Audit Logs
router.get('/policy', requireAdmin, async (req, res) => {
  try {
    const policy = await getBillingPolicy(true);
    return res.json({ success: true, policy });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch('/policy', requireAdmin, async (req, res) => {
  try {
    const { key, value, description } = req.body || {};
    if (!key || value === undefined) {
      return res.status(400).json({ success: false, error: 'key and value are required.' });
    }
    const policy = await updateBillingPolicy(key, value, description);
    return res.json({ success: true, policy });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/subscriptions/:id/legal-hold', requireAdmin, async (req, res) => {
  try {
    await ensureBillingLifecycleSchema();
    const hold = Boolean(req.body?.legalHold);
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Billing_Subscriptions] SET legal_hold = @P2, updated_at = SYSUTCDATETIME() WHERE subscription_id = @P1`,
      Number(req.params.id),
      hold ? 1 : 0
    );
    return res.json({ success: true, subscriptionId: Number(req.params.id), legalHold: hold });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/audit', requireAdmin, async (req, res) => {
  try {
    await ensureBillingLifecycleSchema();
    const [auditLogs, deletionRecords, notifications, termsAcceptances, bannerViews] = await Promise.all([
      prisma.$queryRawUnsafe(`SELECT TOP 100 * FROM [dbo].[Billing_Audit_Log] ORDER BY audit_id DESC`),
      prisma.$queryRawUnsafe(`SELECT TOP 100 * FROM [dbo].[Billing_Deletion_Records] ORDER BY deletion_id DESC`),
      prisma.$queryRawUnsafe(`SELECT TOP 100 * FROM [dbo].[Billing_Notifications] ORDER BY id DESC`),
      prisma.$queryRawUnsafe(`SELECT TOP 100 * FROM [dbo].[Terms_Acceptance_Logs] ORDER BY acceptance_id DESC`),
      prisma.$queryRawUnsafe(`SELECT TOP 100 * FROM [dbo].[Billing_Banner_Views] ORDER BY view_id DESC`),
    ]);
    return res.json({ success: true, auditLogs, deletionRecords, notifications, termsAcceptances, bannerViews });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
