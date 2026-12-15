// ==============================================================================
// Middleware: middleware/requireActiveVpsAccess.js
// Purpose: Server-Side Suspension & Expiry Enforcement
//          Blocks VM controls, Storage/Volumes, and SSH/API actions with HTTP 402
//          "Payment overdue" while keeping Billing, Invoices & Payment open.
// ==============================================================================

import prisma from '../lib/prisma.js';
import { ensureBillingLifecycleSchema } from '../services/billingPolicyService.js';

export const BLOCKED_BILLING_STATUSES = [
  'SUSPENDED',
  'OVERDUE_60',
  'CANCELLED_OVERDUE',
  'EXPIRED',
  'DELETION_WARNING',
  'TERMINATED_DEFAULTER',
  'DELETED',
];

/**
 * Checks whether the targeted VPS (or the customer's account for storage/SSH)
 * is locked due to overdue payment or expired term.
 */
export async function requireActiveVpsAccess(req, res, next) {
  try {
    const userId = Number(req.user?.userId || req.user?.id);
    if (!userId) return next();

    await ensureBillingLifecycleSchema();

    const targetVpsId = Number(req.params?.id || req.params?.vmId || req.params?.vpsId || req.body?.vmId || 0);
    const includeTest = req.headers['x-billing-test-lock'] === '1' || req.query?.enforceTestLock === '1';

    let rows;
    if (targetVpsId > 0) {
      // Exact VPS lock check (covers both real VMs and targeted test scenario VPS IDs)
      rows = await prisma.$queryRawUnsafe(
        `SELECT TOP 1 subscription_id, vps_id, status, outstanding_balance, deletion_scheduled_at, is_test_scenario
         FROM [dbo].[Billing_Subscriptions]
         WHERE customer_id = @P1
           AND vps_id = @P2
           AND status IN ('SUSPENDED','OVERDUE_60','CANCELLED_OVERDUE','EXPIRED','DELETION_WARNING','TERMINATED_DEFAULTER','DELETED')
         ORDER BY updated_at DESC`,
        userId,
        targetVpsId
      );
    } else {
      // Account-level lock check (Storage browse/upload/attach, SSH keys, new VM deploy)
      rows = await prisma.$queryRawUnsafe(
        `SELECT TOP 1 subscription_id, vps_id, status, outstanding_balance, deletion_scheduled_at, is_test_scenario
         FROM [dbo].[Billing_Subscriptions]
         WHERE customer_id = @P1
           AND (${includeTest ? '1 = 1' : 'is_test_scenario = 0'})
           AND status IN ('SUSPENDED','OVERDUE_60','CANCELLED_OVERDUE','EXPIRED','DELETION_WARNING','TERMINATED_DEFAULTER','DELETED')
         ORDER BY updated_at DESC`,
        userId
      );
    }

    if (Array.isArray(rows) && rows.length > 0) {
      const locked = rows[0];
      const isExpiredPathB = locked.status === 'EXPIRED' || locked.status === 'DELETED';
      return res.status(402).json({
        success: false,
        code: isExpiredPathB ? 'SUBSCRIPTION_EXPIRED_LOCKED' : 'PAYMENT_OVERDUE_LOCKED',
        error: isExpiredPathB
          ? 'Subscription expired. VPS controls, storage, and API actions are locked until you resubscribe.'
          : 'Payment overdue. VPS controls, storage, and API/SSH actions are locked until the outstanding balance is paid.',
        subscriptionId: Number(locked.subscription_id),
        vpsId: Number(locked.vps_id),
        subscriptionStatus: locked.status,
        outstandingBalance: Number(locked.outstanding_balance || 0),
        deletionScheduledAt: locked.deletion_scheduled_at || null,
        billingUrl: '/dashboard?tab=billing',
      });
    }

    return next();
  } catch (err) {
    // SECURITY: fail CLOSED. If the billing lock state cannot be verified, the protected
    // VM / storage / SSH action is refused instead of silently allowed.
    console.error('[requireActiveVpsAccess] Error (failing closed):', err.message);
    return res.status(503).json({
      success: false,
      code: 'BILLING_STATUS_UNAVAILABLE',
      error: 'Unable to verify your subscription status right now. Please try again in a moment.',
    });
  }
}

export default requireActiveVpsAccess;
