// ==============================================================================
// Routes: routes/billingLifecycleRoutes.js
// Purpose: Customer & Admin API endpoints for automated billing lifecycle,
//          PDF invoices, cancellation, settlement, policy config, legal hold,
//          and RBAC-protected audit logs.
// ==============================================================================

import express from 'express';
import fs from 'fs';
import authenticateToken from '../middleware/authMiddleware.js';
import prisma from '../lib/prisma.js';
import { ensureBillingLifecycleSchema, getBillingPolicy, updateBillingPolicy, recordTermsAcceptance } from '../services/billingPolicyService.js';
import { recordBillingLifecycleEvent } from '../services/billingAuditSinkService.js';
import {
  getLifecycleSubscription,
  cancelLifecycleSubscription,
  settleLifecycleBalance,
} from '../services/billingLifecycleScheduler.js';
import { generateAndStoreInvoicePdf } from '../services/billingInvoicePdfService.js';
import { verifyBillingActionToken } from '../lib/billingPenaltyEngine.js';

const router = express.Router();

function requireAdmin(req, res, next) {
  const roles = Array.isArray(req.user?.roles) ? req.user.roles : [req.user?.role].filter(Boolean);
  const isAdmin = roles.some((r) => String(r).toLowerCase().includes('admin'));
  if (!isAdmin) {
    return res.status(403).json({ success: false, error: 'Admin privileges required for billing policy & audit logs.' });
  }
  return next();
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
    const roles = Array.isArray(req.user?.roles) ? req.user.roles : [req.user?.role].filter(Boolean);
    const isAdmin = roles.some((r) => String(r).toLowerCase().includes('admin'));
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

// 4. Settle Outstanding Balance (Before or After Day 90)
router.post('/subscriptions/:id/settle', async (req, res) => {
  try {
    const userId = Number(req.user.userId || req.user.id);
    const sub = await getLifecycleSubscription(req.params.id);
    if (!sub) return res.status(404).json({ success: false, error: 'Subscription not found.' });
    if (Number(sub.customer_id) !== userId) {
      return res.status(403).json({ success: false, error: 'Forbidden.' });
    }

    const result = await settleLifecycleBalance({
      subscriptionId: sub.subscription_id,
      paidAmount: req.body?.amount,
      providerIntentId: req.body?.providerIntentId || null,
      actorJob: `customer:${userId}`,
    });
    return res.json({ success: true, ...result });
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
