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
import { ensureBillingLifecycleSchema, getBillingPolicy, updateBillingPolicy } from '../services/billingPolicyService.js';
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
    const [auditLogs, deletionRecords, notifications] = await Promise.all([
      prisma.$queryRawUnsafe(`SELECT TOP 100 * FROM [dbo].[Billing_Audit_Log] ORDER BY audit_id DESC`),
      prisma.$queryRawUnsafe(`SELECT TOP 100 * FROM [dbo].[Billing_Deletion_Records] ORDER BY deletion_id DESC`),
      prisma.$queryRawUnsafe(`SELECT TOP 100 * FROM [dbo].[Billing_Notifications] ORDER BY id DESC`),
    ]);
    return res.json({ success: true, auditLogs, deletionRecords, notifications });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
