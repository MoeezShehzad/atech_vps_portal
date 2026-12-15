// ==============================================================================
// Routes: adminRoutes.js
// Purpose: Administrator suite routes protected by authentication & requireAdmin
// ==============================================================================

import express from 'express';
import { authenticateToken, requireAdmin, blockImpersonation } from '../middleware/auth.js';
import {
  getAdminOverview,
  getAdminUsers,
  toggleUserStatus,
  updateUserRole,
  getFleetVMs,
  adminPowerControl,
  getAdminAuditLogs,
  impersonateUser,
  getAnnouncements,
  createAnnouncement,
  deleteAnnouncement,
  getAdminPlans,
  createAdminPlan,
  updatePlan,
  deletePlan,
  getAdminCoupons,
  createAdminCoupon,
  deleteAdminCoupon,
  getIpamPool,
  addIpToPool,
  releaseIpFromPool,
  deleteIpFromPool,
  getSecurityThreats,
  banThreatIp,
  getAdminTickets,
  getAdminTicketDetails,
  replyAdminTicket,
  getUserFullProfile,
  getAdminBillingOverview,
  getAdminInvoices,
  getAdminInvoiceDetails,
  processAdminRefund,
  markInvoiceAsPaid,
  voidAdminInvoice,
  adminUpdateSubscription,
  getBroadcastMetadataLovs,
  previewBroadcastRecipients,
  getCustomerEmailAuditLogs,
  dispatchBroadcastNotification,
  getBroadcastJobStatus,
  getBroadcastHistory,
  getAdminReports,
  exportAdminReportCSV,
  getAdminVmLogs,
  getAdminLogDiskHealth,
  lookupIpAuditTrail,
} from '../controllers/adminController.js';

const router = express.Router();

// All routes here strictly require valid JWT and Admin role in database
router.use(authenticateToken);
router.use(requireAdmin);
// SECURITY: an impersonation session can never use the admin suite
router.use(blockImpersonation);

// 1. Host Telemetry & Fleet Overview
router.get('/overview', getAdminOverview);

// 2. User & Account Management
router.get('/users', getAdminUsers);
router.get('/users/:userId/profile', getUserFullProfile);
router.patch('/users/:userId/status', toggleUserStatus);
router.patch('/users/:userId/role', updateUserRole);

// Option 1: Customer Impersonation
router.post('/impersonate/:userId', impersonateUser);

// 3. Fleet VMs & Emergency Power Control
router.get('/fleet/vms', getFleetVMs);
router.post('/fleet/vms/:vmId/power', adminPowerControl);

// 4. Cluster Audit Trail & Per-VM Forensic Logs
router.get('/audit-logs', getAdminAuditLogs);
router.get('/vms/:vmName/logs', getAdminVmLogs);
router.get('/logs/disk-health', getAdminLogDiskHealth);
router.get('/logs/ip-lookup', lookupIpAuditTrail);

// 5. Complete Financial & Payments Management
router.get('/billing/overview', getAdminBillingOverview);
router.get('/billing/invoices', getAdminInvoices);
router.get('/billing/invoices/:id', getAdminInvoiceDetails);
router.post('/billing/refund', processAdminRefund);
router.post('/billing/mark-paid', markInvoiceAsPaid);
router.post('/billing/void-invoice', voidAdminInvoice);
router.post('/billing/subscription-control', adminUpdateSubscription);

// Route aliases for frontend client compatibility
router.get('/invoices', getAdminInvoices);
router.get('/invoices/overview', getAdminBillingOverview);
router.get('/invoices/:id', getAdminInvoiceDetails);
router.post('/invoices/:id/refund', processAdminRefund);
router.post('/invoices/:id/mark-paid', markInvoiceAsPaid);
router.post('/invoices/:id/void', voidAdminInvoice);
router.patch('/subscriptions/:id', adminUpdateSubscription);

// 6. Safe Broadcast Notifications (Mail Server IP Protected)
router.get('/announcements', getAnnouncements);
router.post('/announcements', createAnnouncement);
router.delete('/announcements/:id', deleteAnnouncement);
router.get('/broadcasts/lovs', getBroadcastMetadataLovs);
router.post('/broadcasts/preview-recipients', previewBroadcastRecipients);
router.get('/broadcasts/email-logs', getCustomerEmailAuditLogs);
router.post('/broadcasts/dispatch', dispatchBroadcastNotification);
router.get('/broadcasts/job/:jobId', getBroadcastJobStatus);
router.get('/broadcasts/history', getBroadcastHistory);

// Broadcast aliases
router.post('/broadcast', dispatchBroadcastNotification);
router.get('/broadcast-status/:jobId', getBroadcastJobStatus);
router.get('/broadcast-history', getBroadcastHistory);

// 7. Executive Reports & Intelligence Engine
router.get('/reports', getAdminReports);
router.get('/reports/export', exportAdminReportCSV);

// Option 2: Dynamic VPS Plans & Coupons
router.get('/plans', getAdminPlans);
router.post('/plans', createAdminPlan);
router.patch('/plans/:planId', updatePlan);
router.delete('/plans/:planId', deletePlan);
router.get('/coupons', getAdminCoupons);
router.post('/coupons', createAdminCoupon);
router.delete('/coupons/:id', deleteAdminCoupon);

// Option 3: IP Address Pool & Subnet Manager (IPAM)
router.get('/ipam', getIpamPool);
router.post('/ipam', addIpToPool);
router.patch('/ipam/:ipId/release', releaseIpFromPool);
router.delete('/ipam/:ipId', deleteIpFromPool);

// Option 5: Security Threats & Cluster IP Bans
router.get('/security/threats', getSecurityThreats);
router.post('/security/ban-ip', banThreatIp);

// Option 6: Support Tickets Helpdesk
router.get('/tickets', getAdminTickets);
router.get('/tickets/:ticketId', getAdminTicketDetails);
router.post('/tickets/:ticketId/reply', replyAdminTicket);

export default router;
