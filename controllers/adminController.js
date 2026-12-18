import { decodeResourceId, encodeResourceId } from '../services/cryptoService.js';
// ==============================================================================
// Controller: adminController.js
// Purpose: Enterprise Administrator Suite Controller
//          - Host & Fleet Telemetry (Windows Hyper-V Host CPU, RAM, VMs)
//          - User Management (List, Search, Update Roles, Suspend/Activate)
//          - Cluster Audit Trail & Activity Logs
// ==============================================================================

import os from 'os';
import jwt from 'jsonwebtoken';
import prisma from '../lib/prisma.js';
import hypervService from '../services/hypervService.js';
import { sendTicketReplyNotification, sendInvoiceReceiptEmail, sendRefundConfirmationEmail } from '../services/emailService.js';
import { calculateTicketMetrics } from '../services/ticketAutomationService.js';
import { sanitizeAuditDetails } from './securityController.js';
import { createStripeRefund } from '../services/stripeService.js';
import { gracefulSuspendSubscription, reactivateSubscription } from '../services/billingRetentionService.js';
import {
  startBroadcastCampaign,
  getBroadcastJobStatus as getJobStatus,
  listRecentBroadcasts,
  getBroadcastLovs,
  previewRecipients,
  searchRecipientsForPicker,
  getEngineStatus,
  pauseEngine,
  resumeEngine,
  getThrottleSettings,
  updateThrottleSettings,
  DEFAULT_THROTTLE_SETTINGS,
  runDeliverabilityHealthCheck,
  getLastHealth,
  sendBroadcastTestEmail,
  pauseCampaign,
  resumeCampaign,
  cancelCampaign,
  retryFailedRecipients,
  listCampaignRecipients,
  listSuppressions,
  addSuppression,
  removeSuppression,
} from '../services/safeBroadcastService.js';
import { queryEmailAuditLogs, exportEmailAuditLogsCsv, getEmailAuditStats } from '../services/emailAuditService.js';
import { sanitizeInfrastructureError } from '../lib/errorSanitizer.js';
import { apiCache } from '../services/cacheService.js';
import { logVmEvent, extractClientIp } from '../services/auditLogService.js';

/**
 * 1. GET /api/admin/overview
 * Returns physical host metrics (CPU, RAM, Disks) and aggregate platform totals.
 */
export async function getAdminOverview(req, res) {
  try {
    // 1. Database totals
    const [userCount, vmCount, activeVmCount, subscriptionCount] = await Promise.all([
      prisma.user.count(),
      prisma.virtualMachine.count(),
      prisma.virtualMachine.count({ where: { status: { in: ['RUNNING', 'running'] } } }),
      prisma.subscription.count({ where: { status: 'ACTIVE' } }),
    ]);

    // 2. Physical host telemetry
    const totalMemBytes = os.totalmem();
    const freeMemBytes = os.freemem();
    const usedMemBytes = totalMemBytes - freeMemBytes;

    const hostStats = {
      platform: os.platform(),
      hostname: os.hostname(),
      uptimeSeconds: os.uptime(),
      cpuCores: os.cpus().length,
      cpuModel: os.cpus()[0]?.model || 'Host Processor',
      totalRamGb: Number((totalMemBytes / (1024 ** 3)).toFixed(1)),
      usedRamGb: Number((usedMemBytes / (1024 ** 3)).toFixed(1)),
      freeRamGb: Number((freeMemBytes / (1024 ** 3)).toFixed(1)),
      ramUsagePercent: Math.round((usedMemBytes / totalMemBytes) * 100),
    };

    // 3. Query Hyper-V live host agent for VM fleet
    let hypervFleet = [];
    try {
      const hvData = await hypervService.getStatus('');
      if (Array.isArray(hvData)) {
        hypervFleet = hvData;
      } else if (hvData && Array.isArray(hvData.output)) {
        hypervFleet = hvData.output;
      } else if (hvData && hvData.VMName) {
        hypervFleet = [hvData];
      }
    } catch (e) {
      // Graceful fallback if agent is starting
    }

    res.json({
      success: true,
      stats: {
        totalUsers: userCount,
        totalVMs: vmCount,
        activeVMs: activeVmCount,
        activeSubscriptions: subscriptionCount,
      },
      host: hostStats,
      hypervFleetCount: hypervFleet.length,
    });
  } catch (error) {
    console.error('getAdminOverview error:', error);
    res.status(500).json({ error: 'Failed to retrieve admin overview statistics' });
  }
}

/**
 * 2. GET /api/admin/users
 * Returns paginated & searchable list of users with their roles and VM counts.
 */
export async function getAdminUsers(req, res) {
  try {
    const search = req.query.search ? String(req.query.search).trim() : '';
    const roleFilter = req.query.role ? String(req.query.role).trim() : '';

    const whereClause = {
      AND: [
        search
          ? {
              OR: [
                { fullName: { contains: search } },
                { email: { contains: search } },
              ],
            }
          : {},
      ],
    };

    const [users, availableRoles] = await Promise.all([
      prisma.user.findMany({
        where: whereClause,
        include: {
          userRoles: {
            include: { role: true },
          },
          virtualMachines: {
            select: { vmId: true, status: true },
          },
          subscriptions: {
            select: { subscriptionId: true, status: true },
          },
          payments: {
            where: { status: 'COMPLETED' },
            select: { amount: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 150,
      }),
      prisma.role.findMany({ select: { roleName: true, description: true } }),
    ]);

    const formattedUsers = users.map((u) => {
      const primaryRole = u.userRoles?.[0]?.role?.roleName || 'Customer';
      const allUserRoles = u.userRoles.map((ur) => ur.role.roleName);
      const activeVms = u.virtualMachines.filter((v) => v.status !== 'TERMINATED').length;
      const activeSubs = u.subscriptions.filter((s) => s.status === 'ACTIVE').length;
      const totalSpend = u.payments.reduce((acc, p) => acc + Number(p.amount || 0), 0);

      return {
        userId: u.userId,
        fullName: u.fullName,
        email: u.email,
        phone: u.phone,
        city: u.city,
        country: u.country,
        isActive: u.isActive,
        emailVerified: u.emailVerified,
        authProvider: u.provider,
        role: primaryRole,
        roles: allUserRoles,
        vmCount: activeVms,
        totalVmCount: u.virtualMachines.length,
        subscriptionCount: activeSubs,
        totalSpend,
        lastLoginAt: u.lastLoginAt,
        createdAt: u.createdAt,
      };
    });

    // Optional client-side role filtering if specified
    const filtered = roleFilter && roleFilter !== 'ALL'
      ? formattedUsers.filter((u) => u.roles.some((r) => r.toLowerCase() === roleFilter.toLowerCase()))
      : formattedUsers;

    res.json({
      success: true,
      users: filtered,
      totalCount: filtered.length,
      availableRoles: availableRoles.map((r) => r.roleName),
    });
  } catch (error) {
    console.error('getAdminUsers error:', error);
    res.status(500).json({ error: 'Failed to retrieve user directory' });
  }
}

/**
 * 3. PATCH /api/admin/users/:userId/status
 * Toggles user active / suspended status.
 */
export async function toggleUserStatus(req, res) {
  try {
    const targetUserId = Number(req.params.userId);
    const { isActive } = req.body;

    if (isNaN(targetUserId)) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }

    // Prevent admin from disabling their own account
    if (targetUserId === req.adminUser.userId) {
      return res.status(400).json({ error: 'Cannot deactivate your own administrator account' });
    }

    const updated = await prisma.user.update({
      where: { userId: targetUserId },
      data: { isActive: Boolean(isActive) },
    });

    // Immediately revoke all active refresh tokens when suspending a user
    if (!Boolean(isActive)) {
      await prisma.refreshToken.updateMany({
        where: { userId: targetUserId, isRevoked: false },
        data: { isRevoked: true },
      }).catch(() => {});
    }

    // Log this administrative action
    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: isActive ? 'ADMIN_ACTIVATE_USER' : 'ADMIN_SUSPEND_USER',
        status: 'SUCCESS',
        details: `Administrator ${req.adminUser.email} ${isActive ? 'activated' : 'suspended'} account for ${updated.email} (ID: ${targetUserId})`,
      },
    });

    res.json({
      success: true,
      message: `User ${updated.email} has been ${isActive ? 'activated' : 'suspended'}.`,
      user: {
        userId: updated.userId,
        isActive: updated.isActive,
      },
    });
  } catch (error) {
    console.error('toggleUserStatus error:', error);
    res.status(500).json({ error: 'Failed to update user status' });
  }
}

/**
 * 4. PATCH /api/admin/users/:userId/role
 * Updates a user's role (e.g. Admin, Customer, Support).
 */
export async function updateUserRole(req, res) {
  try {
    const targetUserId = Number(req.params.userId);
    let roleName = req.body.roleName || req.body.role;

    if (!roleName) {
      return res.status(400).json({ error: 'Role name is required' });
    }

    const lower = String(roleName).trim().toLowerCase();
    if (lower === 'admin' || lower === 'administrator') {
      roleName = 'Admin';
    } else if (lower === 'customer') {
      roleName = 'Customer';
    } else if (lower === 'service_provider' || lower === 'service provider') {
      roleName = 'Service_Provider';
    } else if (lower === 'support_staff' || lower === 'support staff' || lower === 'support') {
      roleName = 'Support_Staff';
    }

    const role = await prisma.role.findUnique({
      where: { roleName },
    });

    if (!role) {
      return res.status(404).json({ error: `Role '${roleName}' not found in system` });
    }

    // Delete existing roles and assign new role in a transaction
    await prisma.$transaction([
      prisma.userRole.deleteMany({ where: { userId: targetUserId } }),
      prisma.userRole.create({
        data: {
          userId: targetUserId,
          roleId: role.roleId,
        },
      }),
    ]);

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_CHANGE_USER_ROLE',
        status: 'SUCCESS',
        details: `Administrator changed role of user ID ${targetUserId} to '${roleName}'`,
      },
    });

    res.json({
      success: true,
      message: `User role updated to ${roleName}`,
    });
  } catch (error) {
    console.error('updateUserRole error:', error);
    res.status(500).json({ error: 'Failed to update user role' });
  }
}

/**
 * 5. GET /api/admin/fleet/vms
 * Returns all Virtual Machines across all users with live Hyper-V power state.
 */
export async function getFleetVMs(req, res) {
  try {
    const vms = await prisma.virtualMachine.findMany({
      include: {
        user: {
          select: {
            userId: true,
            fullName: true,
            email: true,
          },
        },
        plan: true,
        image: true,
        ipPool: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    // Cross-reference with live Hyper-V agent
    let hvMap = new Map();
    try {
      const hvData = await hypervService.getStatus('');
      let list = [];
      if (Array.isArray(hvData)) list = hvData;
      else if (hvData?.output && Array.isArray(hvData.output)) list = hvData.output;
      else if (hvData?.VMName) list = [hvData];

      list.forEach((h) => {
        if (h.VMName) hvMap.set(h.VMName.toLowerCase(), h);
      });
    } catch (_) {}

    const formattedVMs = vms.map((v) => {
      const vmDisplayName = v.vmName || v.name || `vm-${v.vmId}`;
      const hv = hvMap.get(vmDisplayName.toLowerCase());
      const assignedIp = (v.ipPool && v.ipPool.length > 0) ? v.ipPool[0].ipAddress : (v.ipAddress || '172.19.124.x');

      const osFamily = (v.image?.osFamily || '').toLowerCase();
      const imageName = (v.image?.name || '').toLowerCase();
      const templatePath = (v.image?.templatePath || '').toLowerCase();
      const adminUser = (v.adminUser || '').toLowerCase();
      const isWindows = Boolean(
        osFamily.includes('win') ||
        imageName.includes('win') ||
        templatePath.includes('win') ||
        adminUser === 'administrator' ||
        adminUser === 'user'
      );

      return {
        vmId: v.vmId,
        name: vmDisplayName,
        hostname: v.hostname || `${vmDisplayName}.atc-cloud.net`,
        os: v.image?.name || 'Ubuntu 24.04 LTS',
        osFamily: v.image?.osFamily || '',
        adminUser: v.adminUser || 'ubuntu',
        isWindows,
        status: hv?.State ? (hv.State === 'Running' ? 'running' : 'stopped') : (v.status ? v.status.toLowerCase() : 'stopped'),
        ip: assignedIp,
        cpuCores: v.cpuCores,
        ramGb: v.ramGb,
        storageGb: v.storageGb,
        vCPU: v.cpuCores,
        ramGB: v.ramGb,
        diskGB: v.storageGb,
        monthlyPrice: v.plan?.priceMonthly ? Number(v.plan.priceMonthly) : 20,
        owner: {
          userId: v.user?.userId,
          fullName: v.user?.fullName,
          email: v.user?.email,
        },
        createdAt: v.createdAt,
      };
    });

    res.json({
      success: true,
      vms: formattedVMs,
      totalCount: formattedVMs.length,
    });
  } catch (error) {
    console.error('getFleetVMs error:', error);
    res.status(500).json({ error: 'Failed to fetch global VM fleet' });
  }
}

/**
 * 6. POST /api/admin/fleet/vms/:vmId/power
 * Admin power control override (START, STOP, RESTART, FORCE_STOP).
 */
export async function adminPowerControl(req, res) {
  try {
    const vmId = decodeResourceId(req.params.vmId);
    const { action } = req.body;

    if (!['START', 'STOP', 'RESTART', 'FORCE_STOP'].includes(action)) {
      return res.status(400).json({ error: 'Invalid power action' });
    }

    const vm = await prisma.virtualMachine.findUnique({
      where: { vmId },
      include: { user: true },
    });

    if (!vm) {
      return res.status(404).json({ error: 'VM not found' });
    }

    const vmTargetName = vm.vmName || vm.name;
    const result = await hypervService.controlPower(vmTargetName, action);

    // Update DB status (standardized uppercase)
    const newStatus = (action === 'START' || action === 'RESTART') ? 'RUNNING' : 'STOPPED';
    await prisma.virtualMachine.update({
      where: { vmId },
      data: { status: newStatus },
    });

    // Record audit log (DB + Per-VM Excel CSV / Column Table with ADMIN role & Public IP)
    const adminIp = extractClientIp(req) || 'N/A';
    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        vmId: vm.vmId,
        action: `ADMIN_POWER_${action}`,
        status: 'SUCCESS',
        details: `Administrator ${req.adminUser.email} (${adminIp}) executed ${action} on VM '${vmTargetName}' owned by ${vm.user?.email || 'N/A'}`,
      },
    });

    logVmEvent({
      userId: req.adminUser.userId,
      vmId: vm.vmId,
      vmName: vmTargetName,
      category: 'lifecycle',
      level: 'WARN',
      action: `ADMIN_POWER_${action}`,
      status: 'SUCCESS',
      actorRole: 'ADMIN',
      actor: req.adminUser.email,
      actorIp: adminIp,
      details: { ownerEmail: vm.user?.email || 'N/A', newStatus },
      skipDb: true,
    }).catch(() => {});

    res.json({
      success: true,
      message: `Power action '${action}' successfully dispatched to VM ${vmTargetName}`,
      result,
    });
  } catch (error) {
    console.error('adminPowerControl error:', error);
    res.status(500).json({ error: sanitizeInfrastructureError(error) });
  }
}

/**
 * 7. GET /api/admin/audit-logs
 * Comprehensive cluster-wide activity and security audit trail.
 */
export async function getAdminAuditLogs(req, res) {
  try {
    const limit = Math.min(Number(req.query.limit) || 100, 250);

    const [activityLogs, securityLogs] = await Promise.all([
      prisma.activityLog.findMany({
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: { userId: true, fullName: true, email: true },
          },
          vm: {
            select: { vmId: true, vmName: true },
          },
        },
      }),
      prisma.securityLog.findMany({
        take: limit,
        orderBy: { timestamp: 'desc' },
        include: {
          user: {
            select: { userId: true, fullName: true, email: true },
          },
        },
      }),
    ]);

    // Unify both streams into chronological audit event records
    const unifiedLogs = [
      ...activityLogs.map((l) => ({
        id: `act-${l.activityId}`,
        type: 'ACTIVITY',
        action: l.action,
        status: l.status,
        details: sanitizeAuditDetails(l.action, l.details),
        actor: l.user ? { userId: l.user.userId, name: l.user.fullName, email: l.user.email } : { email: 'System' },
        targetVm: l.vm ? l.vm.vmName : null,
        timestamp: l.createdAt,
      })),
      ...securityLogs.map((s) => ({
        id: `sec-${s.logId}`,
        type: 'SECURITY',
        action: s.action,
        status: s.result,
        details: sanitizeAuditDetails(s.action, s.details),
        actor: s.user ? { userId: s.user.userId, name: s.user.fullName, email: s.user.email } : { email: 'System' },
        ipAddress: s.ipAddress,
        timestamp: s.timestamp,
      })),
    ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    res.json({
      success: true,
      logs: unifiedLogs.slice(0, limit),
      totalCount: unifiedLogs.length,
    });
  } catch (error) {
    console.error('getAdminAuditLogs error:', error);
    res.status(500).json({ error: 'Failed to retrieve cluster audit logs' });
  }
}

/**
 * ==============================================================================
 * ENTERPRISE INFRASTRUCTURE SUITE (OPTIONS 1 - 6)
 * ==============================================================================
 */

/**
 * OPTION 1: CUSTOMER IMPERSONATION ("Login as User" / Ghost Mode)
 * POST /api/admin/impersonate/:userId
 */
export async function impersonateUser(req, res) {
  try {
    const targetUserId = Number(req.params.userId);
    if (!targetUserId) {
      return res.status(400).json({ error: 'Valid userId required' });
    }

    const targetUser = await prisma.user.findUnique({
      where: { userId: targetUserId },
      include: {
        userRoles: { include: { role: true } },
      },
    });

    if (!targetUser) {
      return res.status(404).json({ error: 'Target user not found' });
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
      return res.status(500).json({ error: 'Server authentication secret is not configured.' });
    }
    const userRolesList = targetUser.userRoles?.map((ur) => ur.role?.roleName).filter(Boolean) || ['Customer'];
    const primaryRole = userRolesList[0] || 'Customer';

    // Scoped 2-hour impersonation access token
    const impersonationToken = jwt.sign(
      {
        userId: targetUser.userId,
        email: targetUser.email,
        role: primaryRole,
        roles: userRolesList,
        isImpersonated: true,
        impersonatedBy: req.adminUser.email,
      },
      secret,
      { expiresIn: '2h' }
    );

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_IMPERSONATE_USER',
        status: 'SUCCESS',
        details: `Administrator ${req.adminUser.email} initiated impersonation session for ${targetUser.email} (ID: ${targetUserId})`,
      },
    });

    res.json({
      success: true,
      message: `Impersonation session created for ${targetUser.email}`,
      accessToken: impersonationToken,
      user: {
        userId: targetUser.userId,
        fullName: targetUser.fullName,
        email: targetUser.email,
        role: primaryRole,
        isImpersonated: true,
        impersonatedBy: req.adminUser.email,
      },
    });
  } catch (error) {
    console.error('impersonateUser error:', error);
    res.status(500).json({ error: 'Failed to generate impersonation token' });
  }
}

/**
 * OPTION 4: SYSTEM ANNOUNCEMENTS & MAINTENANCE BANNERS
 * GET /api/admin/announcements
 * POST /api/admin/announcements
 * DELETE /api/admin/announcements/:id
 */
export async function getAnnouncements(req, res) {
  try {
    const list = await prisma.systemAnnouncement.findMany({
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, announcements: list });
  } catch (error) {
    console.error('getAnnouncements error:', error);
    res.status(500).json({ error: 'Failed to retrieve announcements' });
  }
}

export async function createAnnouncement(req, res) {
  try {
    const { title, message, type } = req.body;
    if (!title || !message) {
      return res.status(400).json({ error: 'Title and message required' });
    }

    const created = await prisma.systemAnnouncement.create({
      data: {
        title,
        message,
        type: type || 'info',
        createdBy: req.adminUser.email,
        isActive: true,
      },
    });

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_CREATE_ANNOUNCEMENT',
        status: 'SUCCESS',
        details: `Administrator broadcast announcement: "${title}" (${type})`,
      },
    });

    try { apiCache.del('announcements:public'); } catch (e) {}

    res.json({ success: true, announcement: created });
  } catch (error) {
    console.error('createAnnouncement error:', error);
    res.status(500).json({ error: 'Failed to broadcast announcement' });
  }
}

export async function deleteAnnouncement(req, res) {
  try {
    const id = Number(req.params.id);
    await prisma.systemAnnouncement.delete({ where: { id } });
    try { apiCache.del('announcements:public'); } catch (e) {}
    res.json({ success: true, message: 'Announcement removed' });
  } catch (error) {
    console.error('deleteAnnouncement error:', error);
    res.status(500).json({ error: 'Failed to delete announcement' });
  }
}

/**
 * OPTION 2: DYNAMIC VPS PLANS & PROMO CODE ENGINE
 * GET /api/admin/plans
 * POST /api/admin/plans
 * PATCH /api/admin/plans/:planId
 * GET /api/admin/coupons
 * POST /api/admin/coupons
 * DELETE /api/admin/coupons/:id
 */
export async function getAdminPlans(req, res) {
  try {
    const plans = await prisma.vPSPlan.findMany({
      orderBy: { planId: 'asc' },
    });
    res.json({ success: true, plans });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load plans' });
  }
}

export async function createAdminPlan(req, res) {
  try {
    const { name, description, cpuCores, ramGb, storageGb, storageType, bandwidthMbps, monthlyPrice } = req.body;
    if (!name || !monthlyPrice) {
      return res.status(400).json({ error: 'Plan name and monthly price are required' });
    }

    const created = await prisma.vPSPlan.create({
      data: {
        name: name.trim(),
        description: description || `Standard VPS hosting instance with ${cpuCores || 2} vCPUs and ${ramGb || 4} GB RAM`,
        cpuCores: Number(cpuCores) || 2,
        ramGb: Number(ramGb) || 4,
        storageGb: Number(storageGb) || 50,
        storageType: storageType || 'SSD',
        bandwidthMbps: Number(bandwidthMbps) || 1000,
        monthlyPrice: Number(monthlyPrice),
        isActive: true,
      },
    });

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_CREATE_PLAN',
        status: 'SUCCESS',
        details: `Administrator created new VPS plan '${created.name}' at $${created.monthlyPrice}/mo`,
      },
    });

    apiCache.del('pricing:plans');
    res.json({ success: true, plan: created });
  } catch (error) {
    console.error('createAdminPlan error:', error);
    res.status(500).json({ error: error.message || 'Failed to create plan' });
  }
}

export async function updatePlan(req, res) {
  try {
    const planId = Number(req.params.planId);
    const { name, description, cpuCores, ramGb, storageGb, storageType, bandwidthMbps, monthlyPrice, isActive } = req.body;

    const updated = await prisma.vPSPlan.update({
      where: { planId },
      data: {
        ...(name && { name: name.trim() }),
        ...(description !== undefined && { description }),
        ...(cpuCores && { cpuCores: Number(cpuCores) }),
        ...(ramGb && { ramGb: Number(ramGb) }),
        ...(storageGb && { storageGb: Number(storageGb) }),
        ...(storageType && { storageType }),
        ...(bandwidthMbps !== undefined && { bandwidthMbps: Number(bandwidthMbps) }),
        ...(monthlyPrice && { monthlyPrice: Number(monthlyPrice) }),
        ...(isActive !== undefined && { isActive: Boolean(isActive) }),
      },
    });

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_UPDATE_PLAN',
        status: 'SUCCESS',
        details: `Administrator updated VPS plan '${updated.name}' (ID: ${planId})`,
      },
    });

    apiCache.del('pricing:plans');
    res.json({ success: true, plan: updated });
  } catch (error) {
    console.error('updatePlan error:', error);
    res.status(500).json({ error: error.message || 'Failed to update plan' });
  }
}

export async function deletePlan(req, res) {
  try {
    const planId = Number(req.params.planId);
    if (!planId) return res.status(400).json({ error: 'Valid plan ID is required' });

    // Check if any subscriptions or VMs currently use this plan
    const [subCount, vmCount] = await Promise.all([
      prisma.subscription.count({ where: { planId } }),
      prisma.virtualMachine.count({ where: { planId } }),
    ]);

    if (subCount > 0 || vmCount > 0) {
      // Soft-delete / deactivate plan instead of breaking database constraints
      const deactivated = await prisma.vPSPlan.update({
        where: { planId },
        data: { isActive: false },
      });
      apiCache.del('pricing:plans');
      return res.json({
        success: true,
        message: `Plan has ${subCount + vmCount} active references. It has been deactivated so new users cannot purchase it.`,
        plan: deactivated,
      });
    }

    await prisma.vPSPlan.delete({ where: { planId } });
    apiCache.del('pricing:plans');

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_DELETE_PLAN',
        status: 'SUCCESS',
        details: `Administrator deleted VPS plan ID: ${planId}`,
      },
    });

    res.json({ success: true, message: 'Plan permanently removed from database' });
  } catch (error) {
    console.error('deletePlan error:', error);
    res.status(500).json({ error: error.message || 'Failed to delete plan' });
  }
}

export async function getAdminCoupons(req, res) {
  try {
    const coupons = await prisma.promoCode.findMany({
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, coupons });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load coupons' });
  }
}

export async function createAdminCoupon(req, res) {
  try {
    const { code, discountType, discountValue, maxUses, applicablePlanId, validFrom, expiresAt } = req.body;
    if (!code || !discountValue) {
      return res.status(400).json({ error: 'Code and discount value required' });
    }

    const created = await prisma.promoCode.create({
      data: {
        code: code.toUpperCase().trim(),
        discountType: discountType || 'PERCENT',
        discountValue: Number(discountValue),
        maxUses: Number(maxUses) || 100,
        applicablePlanId: applicablePlanId ? Number(applicablePlanId) : null,
        validFrom: validFrom ? new Date(validFrom) : null,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        isActive: true,
      },
    });

    res.json({ success: true, coupon: created });
  } catch (error) {
    console.error('createAdminCoupon error:', error);
    res.status(500).json({ error: error.message || 'Failed to create promo code' });
  }
}

export async function deleteAdminCoupon(req, res) {
  try {
    const id = Number(req.params.id);
    await prisma.promoCode.delete({ where: { id } });
    res.json({ success: true, message: 'Promo code deleted' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete promo code' });
  }
}

/**
 * OPTION 3: IP ADDRESS POOL & SUBNET MANAGER (IPAM)
 * GET /api/admin/ipam
 * POST /api/admin/ipam
 * PATCH /api/admin/ipam/:ipId/release
 */
export async function getIpamPool(req, res) {
  try {
    const ips = await prisma.iPPool.findMany({
      include: {
        assignedVm: {
          select: { vmId: true, vmName: true, user: { select: { email: true } } },
        },
      },
      orderBy: { ipId: 'asc' },
    });
    res.json({ success: true, ips });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load IP inventory' });
  }
}

export async function addIpToPool(req, res) {
  try {
    const { ipAddress, subnetMask, gateway, ipType } = req.body;
    const cleanIp = (ipAddress || '').trim();
    const ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    if (!cleanIp || !ipv4Regex.test(cleanIp)) {
      return res.status(400).json({ error: 'Please enter a valid IPv4 address (e.g. 198.51.100.14).' });
    }

    const existing = await prisma.iPPool.findUnique({
      where: { ipAddress: cleanIp },
    });
    if (existing) {
      return res.status(409).json({ error: `IP address ${cleanIp} already exists in the IP inventory.` });
    }

    const created = await prisma.iPPool.create({
      data: {
        ipAddress: cleanIp,
        subnetMask: (subnetMask || '255.255.255.0').trim(),
        gateway: (gateway || '198.51.100.1').trim(),
        ipType: ipType || 'PUBLIC_IPV4',
        status: 'AVAILABLE',
      },
    });

    res.json({ success: true, ip: created });
  } catch (error) {
    res.status(500).json({ error: 'Failed to add IP address to pool' });
  }
}

export async function releaseIpFromPool(req, res) {
  try {
    const ipId = Number(req.params.ipId);
    const updated = await prisma.iPPool.update({
      where: { ipId },
      data: {
        status: 'AVAILABLE',
        assignedVmId: null,
      },
    });
    res.json({ success: true, message: `IP ${updated.ipAddress} released back to pool` });
  } catch (error) {
    res.status(500).json({ error: 'Failed to release IP' });
  }
}

export async function deleteIpFromPool(req, res) {
  try {
    const ipId = Number(req.params.ipId);
    const ip = await prisma.iPPool.findUnique({ where: { ipId } });
    if (!ip) return res.status(404).json({ error: 'IP address not found in pool' });
    if (ip.status === 'ASSIGNED') {
      return res.status(400).json({ error: 'Cannot delete an active assigned IP. Please release or unassign it first.' });
    }
    await prisma.iPPool.delete({ where: { ipId } });
    return res.json({ success: true, message: `IP ${ip.ipAddress} removed from inventory.` });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete IP address' });
  }
}

/**
 * OPTION 5: CLUSTER FIREWALL BLACKLIST & ABUSE QUARANTINE
 * GET /api/admin/security/threats
 * POST /api/admin/security/ban-ip
 */
export async function getSecurityThreats(req, res) {
  try {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [failedLogins, alertEvents, bannedLogs] = await Promise.all([
      prisma.securityLog.findMany({
        where: { result: 'FAILED' },
        take: 100,
        orderBy: { timestamp: 'desc' },
        include: { user: { select: { email: true } } },
      }),
      prisma.securityLog.findMany({
        where: {
          action: {
            in: [
              'FAILED_LOGIN_ALERT_SENT',
              'SECURITY_ALERT_ESCALATED_REVOKE',
              'BRUTE_FORCE_DETECTED',
              'HTTP_FLOOD_DETECTED',
            ],
          },
        },
        take: 50,
        orderBy: { timestamp: 'desc' },
        include: { user: { select: { email: true } } },
      }),
      prisma.activityLog.findMany({
        where: { action: 'ADMIN_BAN_IP' },
        take: 50,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    // Group repeat offender IPs (>= 3 failures in last 24h)
    const offenderMap = new Map();
    for (const f of failedLogins) {
      if (new Date(f.timestamp) < since24h) continue;
      const ip = f.ipAddress || 'Unknown';
      const entry = offenderMap.get(ip) || { ipAddress: ip, attempts24h: 0, targetedAccounts: new Set(), lastSeen: f.timestamp };
      entry.attempts24h += 1;
      if (f.user?.email) entry.targetedAccounts.add(f.user.email);
      if (new Date(f.timestamp) > new Date(entry.lastSeen)) entry.lastSeen = f.timestamp;
      offenderMap.set(ip, entry);
    }

    const repeatOffenders = Array.from(offenderMap.values())
      .filter((o) => o.attempts24h >= 3)
      .map((o) => ({
        ipAddress: o.ipAddress,
        attempts24h: o.attempts24h,
        targetedAccounts: Array.from(o.targetedAccounts),
        lastSeen: o.lastSeen,
      }))
      .sort((a, b) => b.attempts24h - a.attempts24h);

    res.json({
      success: true,
      threats: failedLogins.slice(0, 50).map((f) => ({
        id: f.logId.toString(),
        action: f.action,
        ipAddress: f.ipAddress || 'Unknown',
        targetUser: f.user?.email || 'N/A',
        details: f.details || '',
        timestamp: f.timestamp,
      })),
      repeatOffenders,
      recentAlerts: alertEvents.map((a) => ({
        id: a.logId.toString(),
        action: a.action,
        severity: a.result,
        ipAddress: a.ipAddress || 'Unknown',
        targetUser: a.user?.email || 'N/A',
        details: a.details || '',
        timestamp: a.timestamp,
      })),
      bannedIps: bannedLogs.map((b) => ({
        id: b.activityId.toString(),
        details: b.details || '',
        createdAt: b.createdAt,
      })),
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load security threat events' });
  }
}

export async function banThreatIp(req, res) {
  try {
    const { ipAddress, reason } = req.body;
    if (!ipAddress) return res.status(400).json({ error: 'IP address required' });

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_BAN_IP',
        status: 'SUCCESS',
        details: `Administrator banned IP address ${ipAddress} across cluster. Reason: ${reason || 'Suspicious Activity'}`,
      },
    });

    res.json({
      success: true,
      message: `IP ${ipAddress} has been successfully banned cluster-wide.`,
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to ban IP address' });
  }
}

/**
 * OPTION 6: SUPPORT TICKET HELPDESK
 * GET /api/admin/tickets
 * POST /api/admin/tickets/:ticketId/reply
 */
export async function getAdminTickets(req, res) {
  try {
    const tickets = await prisma.supportTicket.findMany({
      orderBy: { createdAt: 'desc' },
    });

    const userIds = [...new Set(tickets.map((t) => t.userId))];
    const users = await prisma.user.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, fullName: true, email: true },
    });
    const userMap = new Map(users.map((u) => [u.userId, u]));

    const enriched = tickets.map((t) => {
      const user = userMap.get(t.userId) || { email: `User #${t.userId}`, fullName: 'Customer' };
      let chatHistory = [];
      if (t.chatHistory) {
        try {
          chatHistory = JSON.parse(t.chatHistory);
        } catch (_) {}
      }
      if (!Array.isArray(chatHistory) || chatHistory.length === 0) {
        if (t.message) {
          chatHistory.push({
            id: 'msg-init',
            sender: 'CUSTOMER',
            senderName: user.fullName || 'Customer',
            message: t.message,
            timestamp: t.createdAt,
          });
        }
        if (t.response) {
          chatHistory.push({
            id: 'msg-resp',
            sender: 'SUPPORT',
            senderName: t.assignedTo || 'Support Engineer',
            message: t.response,
            timestamp: t.updatedAt || t.createdAt,
          });
        }
      }
      return calculateTicketMetrics({
        ...t,
        user,
        chatHistory,
      });
    });

    res.json({ success: true, tickets: enriched });
  } catch (error) {
    console.error('getAdminTickets error:', error);
    res.status(500).json({ error: 'Failed to load support tickets' });
  }
}

export async function getAdminTicketDetails(req, res) {
  try {
    const id = Number(req.params.ticketId);
    const t = await prisma.supportTicket.findUnique({
      where: { id },
    });
    if (!t) return res.status(404).json({ error: 'Ticket not found' });
    const user = (await prisma.user.findUnique({
      where: { userId: t.userId },
      select: { userId: true, fullName: true, email: true },
    })) || { email: `User #${t.userId}`, fullName: 'Customer' };

    let chatHistory = [];
    if (t.chatHistory) {
      try {
        chatHistory = JSON.parse(t.chatHistory);
      } catch (_) {}
    }
    if (!Array.isArray(chatHistory) || chatHistory.length === 0) {
      if (t.message) {
        chatHistory.push({
          id: 'msg-init',
          sender: 'CUSTOMER',
          senderName: user.fullName || 'Customer',
          message: t.message,
          timestamp: t.createdAt,
        });
      }
      if (t.response) {
        chatHistory.push({
          id: 'msg-resp',
          sender: 'SUPPORT',
          senderName: t.assignedTo || 'Support Engineer',
          message: t.response,
          timestamp: t.updatedAt || t.createdAt,
        });
      }
    }

    res.json({
      success: true,
      ticket: calculateTicketMetrics({
        ...t,
        user,
        chatHistory,
      }),
    });
  } catch (error) {
    console.error('getAdminTicketDetails error:', error);
    res.status(500).json({ error: 'Failed to load ticket details' });
  }
}

export async function replyAdminTicket(req, res) {
  try {
    const id = Number(req.params.ticketId);
    const { response, status } = req.body;

    const existing = await prisma.supportTicket.findUnique({
      where: { id },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    let chatHistory = [];
    if (existing.chatHistory) {
      try {
        chatHistory = JSON.parse(existing.chatHistory);
      } catch (_) {}
    }
    if (!Array.isArray(chatHistory) || chatHistory.length === 0) {
      if (existing.message) {
        chatHistory.push({
          id: 'msg-init',
          sender: 'CUSTOMER',
          senderName: 'Customer',
          message: existing.message,
          timestamp: existing.createdAt,
        });
      }
    }

    if (response) {
      chatHistory.push({
        id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        sender: 'SUPPORT',
        senderName: req.adminUser.fullName || req.adminUser.email || 'Support Engineer',
        message: response.trim(),
        timestamp: new Date().toISOString(),
      });
    }

    const targetStatus = status || (existing.status === 'CLOSED' ? 'CLOSED' : existing.status === 'OPEN' ? 'AWAITING_USER_ACTION' : existing.status);

    // If transitioned to AWAITING_USER_ACTION, start the 10-day countdown clock
    let awaitingSince = existing.awaitingActionSince;
    let reminderLvl = existing.reminderLevel;
    let lastAutoAction = existing.lastAutomatedAction;

    if (targetStatus === 'AWAITING_USER_ACTION') {
      awaitingSince = new Date();
      reminderLvl = 0;
      lastAutoAction = 'Transitioned to Awaiting User Action - 10 day countdown started';
    } else if (targetStatus === 'RESOLVED' || targetStatus === 'CLOSED') {
      awaitingSince = null;
      lastAutoAction = `Ticket marked as ${targetStatus}`;
    }

    const updated = await prisma.supportTicket.update({
      where: { id },
      data: {
        ...(response && { response }),
        chatHistory: JSON.stringify(chatHistory),
        status: targetStatus,
        assignedTo: req.adminUser.email,
        awaitingActionSince: awaitingSince,
        reminderLevel: reminderLvl,
        lastAutomatedAction: lastAutoAction,
      },
    });

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_REPLY_TICKET',
        status: 'SUCCESS',
        details: `Administrator ${req.adminUser.email} replied to ticket #${id} and updated status to '${updated.status}'`,
      },
    });

    // Notify customer by email of the support team's reply
    if (response) {
      prisma.user.findUnique({
        where: { userId: existing.userId },
        select: { email: true, fullName: true },
      }).then((customer) => {
        if (customer && customer.email) {
          return sendTicketReplyNotification({
            ticket: updated,
            senderName: req.adminUser.fullName || req.adminUser.email || 'ATC Support Engineer',
            message: response.trim(),
            recipientEmail: customer.email,
            isCustomerRecipient: true,
          });
        }
      }).catch((mailErr) => {
        console.warn('[Admin Ticket Reply Email Warning]:', mailErr.message);
      });
    }

    res.json({
      success: true,
      ticket: calculateTicketMetrics({
        ...updated,
        chatHistory,
      }),
    });
  } catch (error) {
    console.error('replyAdminTicket error:', error);
    res.status(500).json({ error: 'Failed to update ticket response' });
  }
}

// ==============================================================================
// 1. ADVANCED USER & SERVICE PROVIDER PROFILE (360° DRAWER)
// ==============================================================================

/**
 * GET /api/admin/users/:userId/profile
 * Returns a 360-degree executive profile of the user
 */
export async function getUserFullProfile(req, res) {
  try {
    const targetUserId = Number(req.params.userId);
    if (!targetUserId) {
      return res.status(400).json({ error: 'Valid user ID is required' });
    }

    const [user, roles, vms, subscriptions, invoices, payments, activityLogs, securityLogs] = await Promise.all([
      prisma.user.findUnique({
        where: { userId: targetUserId },
        select: {
          userId: true,
          fullName: true,
          email: true,
          phone: true,
          address: true,
          city: true,
          country: true,
          postalCode: true,
          provider: true,
          isActive: true,
          emailVerified: true,
          lastLoginAt: true,
          createdAt: true,
        },
      }),
      prisma.userRole.findMany({
        where: { userId: targetUserId },
        include: { role: true },
      }),
      prisma.virtualMachine.findMany({
        where: { userId: targetUserId },
        include: { ipPool: true, plan: true },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.subscription.findMany({
        where: { userId: targetUserId },
        include: { plan: true },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.invoice.findMany({
        where: { userId: targetUserId },
        include: { payments: true, subscription: { include: { plan: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.payment.findMany({
        where: { userId: targetUserId },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.activityLog.findMany({
        where: { userId: targetUserId },
        orderBy: { createdAt: 'desc' },
        take: 15,
      }),
      prisma.securityLog.findMany({
        where: { userId: targetUserId },
        orderBy: { timestamp: 'desc' },
        take: 15,
      }),
    ]);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const totalSpend = payments
      .filter((p) => p.status === 'COMPLETED')
      .reduce((sum, p) => sum + Number(p.amount || 0), 0);

    const normalizedVms = vms.map((v) => ({
      ...v,
      id: v.vmId,
      name: v.vmName,
      ip: v.ipPool?.[0]?.ipAddress || '10.0.0.x',
      cpuCores: v.cpuCores,
      ramGb: v.ramGb,
      storageGb: v.storageGb,
    }));

    const normalizedSubs = subscriptions.map((s) => ({
      ...s,
      id: s.subscriptionId,
      currentPeriodEnd: s.nextBillingDate || s.endDate,
      isSuspended: s.status === 'SUSPENDED',
      retentionDaysRemaining: s.status === 'SUSPENDED' && s.endDate
        ? Math.max(0, Math.ceil((new Date(s.endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
        : null,
      dataPreserved: s.status === 'SUSPENDED',
    }));

    const normalizedInvoices = invoices.map((i) => ({
      ...i,
      id: Number(i.invoiceId),
      amount: Number(i.total || 0),
      paymentMethod: i.payments?.[0]?.paymentGateway || 'STRIPE',
      planName: i.subscription?.plan?.name || 'Cloud VPS Package',
    }));

    const sanitizedActivity = activityLogs.map((a) => ({
      ...a,
      activityId: a.activityId ? String(a.activityId) : undefined,
      details: sanitizeAuditDetails(a.action, a.details),
    }));

    const sanitizedSecurity = securityLogs.map((s) => ({
      ...s,
      logId: s.logId ? String(s.logId) : undefined,
    }));

    return res.json({
      success: true,
      profile: {
        ...user,
        phoneNumber: user.phone,
        addressLine1: user.address,
        roles: roles.map((r) => r.role.roleName),
        role: roles[0]?.role?.roleName || 'Customer',
        vms: normalizedVms,
        subscriptions: normalizedSubs,
        invoices: normalizedInvoices,
        payments,
        activityLogs: sanitizedActivity,
        securityLogs: sanitizedSecurity,
        metrics: {
          totalSpend,
          activeSubscriptions: subscriptions.filter((s) => s.status === 'ACTIVE').length,
          vmCount: vms.length,
        },
      },
    });
  } catch (error) {
    console.error('getUserFullProfile error:', error);
    res.status(500).json({ error: 'Failed to fetch user profile' });
  }
}

// ==============================================================================
// 2. COMPLETE PAYMENTS & FINANCIAL MANAGEMENT SUITE
// ==============================================================================

/**
 * GET /api/admin/billing/overview
 * Real-time financial indicators and transactional summary
 */
export async function getAdminBillingOverview(req, res) {
  try {
    const [payments, invoices, subscriptions] = await Promise.all([
      prisma.payment.findMany({
        select: { amount: true, paymentGateway: true, status: true },
      }),
      prisma.invoice.findMany({
        select: { total: true, status: true },
      }),
      prisma.subscription.findMany({
        select: { status: true, monthlyPrice: true, plan: { select: { monthlyPrice: true } } },
      }),
    ]);

    let grossRevenue = 0;
    let stripeVolume = 0;
    let bankVolume = 0;
    let refundedVolume = 0;
    let paidCount = 0;
    let refundedCount = 0;

    payments.forEach((p) => {
      const amt = Number(p.amount || 0);
      if (p.status === 'COMPLETED') {
        grossRevenue += amt;
        paidCount++;
        if (p.paymentGateway === 'STRIPE_CARD' || p.paymentGateway === 'STRIPE') stripeVolume += amt;
        if (p.paymentGateway === 'DIRECT_BANK_TRANSFER' || p.paymentGateway === 'BANK_WIRE') bankVolume += amt;
      } else if (p.status === 'REFUNDED') {
        refundedVolume += amt;
        refundedCount++;
      }
    });

    const pendingInvoices = invoices.filter((i) => i.status === 'PENDING');
    const pendingTotal = pendingInvoices.reduce((sum, i) => sum + Number(i.total || 0), 0);

    const activeSubscriptions = subscriptions.filter((s) => s.status === 'ACTIVE');
    const mrr = activeSubscriptions.reduce((sum, s) => sum + Number(s.plan?.monthlyPrice || s.monthlyPrice || 0), 0);

    return res.json({
      success: true,
      overview: {
        totalGrossVolume: grossRevenue,
        grossRevenue,
        stripeVolume,
        bankVolume,
        refundVolume: refundedVolume,
        refundedVolume,
        paidCount,
        refundedCount,
        pendingVolume: pendingTotal,
        pendingTotal,
        pendingCount: pendingInvoices.length,
        pendingInvoicesCount: pendingInvoices.length,
        mrr,
        estimatedArr: mrr * 12,
        arr: mrr * 12,
        totalInvoices: invoices.length,
        totalInvoicesCount: invoices.length,
        activeSubscriptionsCount: activeSubscriptions.length,
      },
    });
  } catch (error) {
    console.error('getAdminBillingOverview error:', error);
    res.status(500).json({ error: 'Failed to calculate billing overview' });
  }
}

/**
 * GET /api/admin/billing/invoices (and /api/admin/invoices)
 * Paginated, searchable, and Customer-grouped invoices ledger
 */
export async function getAdminInvoices(req, res) {
  try {
    const status = req.query.status || 'ALL';
    const search = (req.query.search || '').trim().toLowerCase();
    const targetUserId = req.query.userId ? Number(req.query.userId) : null;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(Number(req.query.limit) || 15, 100);
    const skip = (page - 1) * limit;

    let whereClause = {};
    if (status !== 'ALL') {
      whereClause.status = status;
    }

    if (targetUserId) {
      whereClause.userId = targetUserId;
    }

    if (search) {
      whereClause.OR = [
        { invoiceNumber: { contains: search } },
        { user: { email: { contains: search } } },
        { user: { fullName: { contains: search } } },
      ];
    }

    const [totalCount, rawInvoices, allInvoicesForAggregation] = await Promise.all([
      prisma.invoice.count({ where: whereClause }),
      prisma.invoice.findMany({
        where: whereClause,
        include: {
          user: { select: { userId: true, fullName: true, email: true } },
          payments: true,
          subscription: { include: { plan: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      // Aggregation for Customer-grouped ledger view
      prisma.invoice.findMany({
        select: {
          invoiceId: true,
          invoiceNumber: true,
          total: true,
          status: true,
          createdAt: true,
          userId: true,
          user: { select: { userId: true, fullName: true, email: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    // Build customer aggregation summary map
    const customerMap = new Map();
    allInvoicesForAggregation.forEach((inv) => {
      const u = inv.user;
      if (!u) return;
      if (!customerMap.has(u.userId)) {
        customerMap.set(u.userId, {
          userId: u.userId,
          fullName: u.fullName,
          email: u.email,
          totalInvoices: 0,
          totalSpent: 0,
          pendingCount: 0,
          latestInvoiceDate: inv.createdAt,
          latestInvoiceNumber: inv.invoiceNumber,
          latestStatus: inv.status,
        });
      }
      const c = customerMap.get(u.userId);
      c.totalInvoices += 1;
      if (inv.status === 'PAID') c.totalSpent += Number(inv.total || 0);
      if (inv.status === 'PENDING') c.pendingCount += 1;
    });

    const customersWithInvoices = Array.from(customerMap.values()).sort(
      (a, b) => new Date(b.latestInvoiceDate).getTime() - new Date(a.latestInvoiceDate).getTime()
    );

    const normalizedInvoices = rawInvoices.map((inv) => ({
      ...inv,
      id: Number(inv.invoiceId),
      invoiceId: Number(inv.invoiceId),
      amount: Number(inv.total || 0),
      total: Number(inv.total || 0),
      paymentMethod: inv.payments?.[0]?.paymentGateway || 'STRIPE',
      plan: inv.subscription?.plan || { name: 'Cloud VPS Service' },
      planName: inv.subscription?.plan?.name || 'Cloud VPS Service',
    }));

    return res.json({
      success: true,
      invoices: normalizedInvoices,
      customers: customersWithInvoices,
      pagination: {
        total: totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit) || 1,
      },
    });
  } catch (error) {
    console.error('getAdminInvoices error:', error);
    res.status(500).json({ error: 'Failed to retrieve invoices' });
  }
}

/**
 * GET /api/admin/billing/invoices/:id (and /api/admin/invoices/:id)
 * Detailed invoice for modal view and enterprise PDF printing
 */
export async function getAdminInvoiceDetails(req, res) {
  try {
    const rawId = req.params.id;
    const isNumeric = !isNaN(Number(rawId));

    const invoice = await prisma.invoice.findFirst({
      where: {
        OR: [
          { invoiceNumber: rawId },
          isNumeric ? { invoiceId: BigInt(rawId) } : undefined,
        ].filter(Boolean),
      },
      include: {
        user: true,
        payments: {
          orderBy: { createdAt: 'desc' },
        },
        subscription: {
          include: {
            plan: true,
            virtualMachines: true,
          },
        },
      },
    });

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    const plan = invoice.subscription?.plan;
    const vmSpecs = plan
      ? `${plan.cpuCores || 2} vCPU / ${plan.ramGb || 4} GB RAM / ${plan.storageGb || 40} GB Enterprise SSD`
      : 'Dedicated Cloud Virtual Machine Node';

    return res.json({
      success: true,
      invoice: {
        id: invoice.invoiceId.toString(),
        invoiceId: invoice.invoiceId.toString(),
        invoiceNumber: invoice.invoiceNumber,
        customer: {
          userId: invoice.user?.userId,
          name: invoice.user?.fullName || 'Valued Customer',
          email: invoice.user?.email || 'N/A',
          phone: invoice.user?.phone || 'N/A',
          address: invoice.user?.address || 'Cloud Client Headquarters',
          city: invoice.user?.city || 'Dallas',
          country: invoice.user?.country || 'United States',
          postalCode: invoice.user?.postalCode || '',
        },
        items: [
          {
            description: `Analytical Technical Consulting - ${plan?.name || 'High-Performance VPS'}`,
            specs: vmSpecs,
            period: 'Monthly Subscription',
            amount: Number(invoice.subtotal || invoice.total),
          },
        ],
        subtotal: Number(invoice.subtotal || invoice.total),
        tax: Number(invoice.tax || 0),
        discount: Number(invoice.discount || 0),
        total: Number(invoice.total),
        currency: invoice.currency || 'USD',
        status: invoice.status,
        issueDate: invoice.issueDate || invoice.createdAt,
        paidDate: invoice.paidDate,
        createdAt: invoice.createdAt,
        paymentMethod: invoice.payments?.[0]?.paymentGateway || 'STRIPE_CARD',
        transactionId: invoice.payments?.[0]?.transactionId || 'TXN-SETTLED',
      },
    });
  } catch (error) {
    console.error('getAdminInvoiceDetails error:', error);
    return res.status(500).json({ error: 'Failed to retrieve invoice details' });
  }
}

/**
 * POST /api/admin/billing/refund (and /api/admin/invoices/:id/refund)
 * Processes 1-Click refund via Stripe API and updates ledger
 */
export async function processAdminRefund(req, res) {
  try {
    const invoiceId = req.params.id ? Number(req.params.id) : req.body.invoiceId ? Number(req.body.invoiceId) : null;
    const paymentId = req.body.paymentId ? Number(req.body.paymentId) : null;
    const { amount, reason = 'requested_by_customer' } = req.body;
    const VALID_STRIPE_REFUND_REASONS = new Set(['duplicate', 'fraudulent', 'requested_by_customer']);
    const stripeRefundReason = VALID_STRIPE_REFUND_REASONS.has(String(reason))
      ? String(reason)
      : 'requested_by_customer';

    let targetInvoice = null;
    let targetPayment = null;

    if (invoiceId) {
      targetInvoice = await prisma.invoice.findUnique({
        where: { invoiceId },
        include: { payments: true, user: true, subscription: { include: { plan: true } } },
      });
      if (targetInvoice && targetInvoice.payments?.length > 0) {
        targetPayment = targetInvoice.payments[0];
      }
    } else if (paymentId) {
      targetPayment = await prisma.payment.findUnique({
        where: { paymentId },
        include: { invoice: { include: { subscription: { include: { plan: true } } } }, user: true },
      });
      if (targetPayment) targetInvoice = targetPayment.invoice;
    }

    if (!targetInvoice && !targetPayment) {
      return res.status(404).json({ error: 'Invoice or payment record not found' });
    }

    // SECURITY: Prevent double-refunding an already-refunded payment or invoice
    if (
      String(targetPayment?.status || '').toUpperCase() === 'REFUNDED' ||
      String(targetInvoice?.status || '').toUpperCase() === 'REFUNDED'
    ) {
      return res.status(409).json({
        error: 'This payment or invoice has already been refunded.',
        code: 'ALREADY_REFUNDED',
      });
    }

    const refundAmount = amount ? Number(amount) : Number(targetPayment?.amount || targetInvoice?.total || 0);
    if (!Number.isFinite(refundAmount) || refundAmount <= 0) {
      return res.status(400).json({ error: 'Refund amount must be a valid positive number.' });
    }

    // Call Stripe if there is a transaction ID
    let stripeRefundResult = null;
    if (targetPayment?.transactionId) {
      stripeRefundResult = await createStripeRefund({
        transactionId: targetPayment.transactionId,
        amount: refundAmount,
        reason: stripeRefundReason,
      });
    }

    let vmsToStop = [];
    await prisma.$transaction(async (tx) => {
      if (targetPayment) {
        await tx.payment.update({
          where: { paymentId: targetPayment.paymentId },
          data: { status: 'REFUNDED' },
        });
      }

      if (targetInvoice) {
        await tx.invoice.update({
          where: { invoiceId: targetInvoice.invoiceId },
          data: { status: 'REFUNDED' },
        });

        // Deactivate the specific subscription slot tied to this refunded invoice
        if (targetInvoice.subscriptionId) {
          await tx.subscription.update({
            where: { subscriptionId: targetInvoice.subscriptionId },
            data: { status: 'CANCELLED', endDate: new Date() },
          }).catch(() => {});

          vmsToStop = await tx.virtualMachine.findMany({
            where: {
              subscriptionId: targetInvoice.subscriptionId,
              status: { notIn: ['TERMINATED', 'terminated'] },
            },
          });
          if (vmsToStop.length > 0) {
            await tx.virtualMachine.updateMany({
              where: { subscriptionId: targetInvoice.subscriptionId, status: { notIn: ['TERMINATED', 'terminated'] } },
              data: { status: 'STOPPED' },
            });
          }
        } else {
          await tx.subscription.updateMany({
            where: {
              userId: targetInvoice.userId,
              status: 'ACTIVE',
            },
            data: { status: 'CANCELLED', endDate: new Date() },
          });
        }
      }

      await tx.activityLog.create({
        data: {
          userId: req.adminUser.userId,
          action: 'ADMIN_PAYMENT_REFUNDED',
          status: 'SUCCESS',
          details: `Admin refunded $${refundAmount} USD for invoice #${targetInvoice?.invoiceNumber || targetPayment?.paymentId}. Reason: ${reason}`,
        },
      });
    });

    // Power off any VMs tied to the refunded subscription in the background
    for (const vm of vmsToStop) {
      if (vm.vmName) {
        hypervService.powerAction(vm.vmName, 'stop').catch(() => {});
      }
    }

    // Dispatch Official Refund Confirmation Email to Customer (Non-blocking)
    const refundRecipient = targetInvoice?.user || targetPayment?.user;
    if (refundRecipient?.email) {
      sendRefundConfirmationEmail({
        email: refundRecipient.email,
        fullName: refundRecipient.fullName,
        invoiceNumber: targetInvoice?.invoiceNumber || '',
        refundAmount,
        currency: (targetPayment?.currency || targetInvoice?.currency || 'USD').trim().toUpperCase(),
        planName: targetInvoice?.subscription?.plan?.name || 'Cloud VPS Service',
        reason,
      }).catch((mailErr) => console.warn('[Refund Email Dispatch Warning]:', mailErr.message));
    }

    return res.json({
      success: true,
      message: `Refund of $${refundAmount.toFixed(2)} USD successfully processed.`,
      refund: stripeRefundResult,
    });
  } catch (error) {
    console.error('processAdminRefund error:', error);
    res.status(500).json({ error: error.message || 'Failed to process refund' });
  }
}

/**
 * POST /api/admin/billing/mark-paid (and /api/admin/invoices/:id/mark-paid)
 * Manually marks a pending invoice as PAID and activates customer slot
 */
export async function markInvoiceAsPaid(req, res) {
  try {
    const invoiceId = req.params.id ? Number(req.params.id) : req.body.invoiceId ? Number(req.body.invoiceId) : null;
    const { paymentMethod = 'DIRECT_BANK_TRANSFER', notes = 'Direct wire confirmed' } = req.body;

    if (!invoiceId) {
      return res.status(400).json({ error: 'Invoice ID is required' });
    }

    const invoice = await prisma.invoice.findUnique({
      where: { invoiceId },
      include: { user: true, subscription: { include: { plan: true } } },
    });

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    if (invoice.status === 'PAID') {
      return res.status(400).json({ error: 'Invoice is already marked as PAID' });
    }

    const now = new Date();
    const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    await prisma.$transaction(async (tx) => {
      // 1. Activate existing linked subscription or create & link a new active subscription slot
      let activeSubId = invoice.subscriptionId;
      if (activeSubId) {
        await tx.subscription.update({
          where: { subscriptionId: activeSubId },
          data: {
            status: 'ACTIVE',
            startDate: now,
            nextBillingDate: periodEnd,
            endDate: periodEnd,
          },
        }).catch(() => {});
      } else {
        const defaultPlan = await tx.vPSPlan.findFirst({ orderBy: { monthlyPrice: 'asc' } });
        const planPrice = invoice.subscription?.plan?.monthlyPrice || defaultPlan?.monthlyPrice || 9.99;

        const createdSub = await tx.subscription.create({
          data: {
            userId: invoice.userId,
            planId: invoice.subscription?.planId || defaultPlan?.planId || 1,
            status: 'ACTIVE',
            startDate: now,
            nextBillingDate: periodEnd,
            endDate: periodEnd,
            monthlyPrice: planPrice,
            currency: 'USD',
          },
        });
        activeSubId = createdSub.subscriptionId;
      }

      // 2. Update Invoice status and ensure subscriptionId is linked
      await tx.invoice.update({
        where: { invoiceId: invoice.invoiceId },
        data: {
          status: 'PAID',
          paidDate: now,
          ...(activeSubId && !invoice.subscriptionId ? { subscriptionId: activeSubId } : {}),
        },
      });

      // 3. Create Payment ledger entry
      await tx.payment.create({
        data: {
          userId: invoice.userId,
          invoiceId: invoice.invoiceId,
          paymentGateway: paymentMethod,
          transactionId: `TXN-WIRE-${Date.now()}`,
          amount: invoice.total,
          currency: 'USD',
          status: 'COMPLETED',
          paymentDate: now,
        },
      });

      // 4. Log admin audit action
      await tx.activityLog.create({
        data: {
          userId: req.adminUser.userId,
          action: 'ADMIN_MARK_INVOICE_PAID',
          status: 'SUCCESS',
          details: `Admin marked invoice ${invoice.invoiceNumber} as PAID. Provisioned 30-day VPS slot for ${invoice.user.email}. Method: ${paymentMethod}. Notes: ${notes}`,
        },
      });
    });

    // Send receipt email in background
    sendInvoiceReceiptEmail({
      email: invoice.user.email,
      fullName: invoice.user.fullName,
      invoiceNumber: invoice.invoiceNumber,
      amount: Number(invoice.total),
      planName: invoice.subscription?.plan?.name || 'Cloud VPS Package',
      currency: 'USD',
    }).catch((err) => console.warn('[Invoice Email Notice]:', err.message));

    return res.json({
      success: true,
      message: `Invoice ${invoice.invoiceNumber} marked as PAID. Active 30-day VPS runtime slot deposited.`,
    });
  } catch (error) {
    console.error('markInvoiceAsPaid error:', error);
    res.status(500).json({ error: error.message || 'Failed to mark invoice as paid' });
  }
}

/**
 * POST /api/admin/billing/void-invoice (and /api/admin/invoices/:id/void)
 * Voids an unpaid/pending invoice
 */
export async function voidAdminInvoice(req, res) {
  try {
    const invoiceId = req.params.id ? Number(req.params.id) : req.body.invoiceId ? Number(req.body.invoiceId) : null;
    const { reason = 'Cancelled by administrator' } = req.body;

    if (!invoiceId) {
      return res.status(400).json({ error: 'Invoice ID is required' });
    }

    const updated = await prisma.invoice.update({
      where: { invoiceId },
      data: { status: 'VOID' },
      include: { user: true },
    });

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_VOID_INVOICE',
        status: 'SUCCESS',
        details: `Admin voided invoice ${updated.invoiceNumber} for user ${updated.user.email}. Reason: ${reason}`,
      },
    });

    return res.json({
      success: true,
      message: `Invoice ${updated.invoiceNumber} has been successfully voided.`,
    });
  } catch (error) {
    console.error('voidAdminInvoice error:', error);
    res.status(500).json({ error: 'Failed to void invoice' });
  }
}

/**
 * PATCH /api/admin/subscriptions/:id (and POST /api/admin/billing/subscription-control)
 * Controls subscription status (extend 30 days, suspend, resume, cancel)
 */
export async function adminUpdateSubscription(req, res) {
  try {
    const subscriptionId = req.params.id ? Number(req.params.id) : req.body.subscriptionId ? Number(req.body.subscriptionId) : null;
    const { action } = req.body;

    if (!subscriptionId || !action) {
      return res.status(400).json({ error: 'Subscription ID and action required' });
    }

    const sub = await prisma.subscription.findUnique({
      where: { subscriptionId },
      include: { user: true, virtualMachines: true },
    });

    if (!sub) {
      return res.status(404).json({ error: 'Subscription not found' });
    }

    if (action === 'SUSPEND') {
      const result = await gracefulSuspendSubscription(sub.subscriptionId, {
        reason: 'ADMIN_OVERDUE_SUSPENSION',
        adminEmail: req.adminUser.email,
      });
      return res.json({
        success: true,
        message: 'Subscription suspended. 90-day data preservation initiated and VM gracefully stopped.',
        subscription: result.subscription,
        retentionDays: result.retentionDays,
      });
    }

    if (action === 'RESUME' || action === 'REACTIVATE') {
      const result = await reactivateSubscription(sub.subscriptionId, sub.userId);
      return res.json({
        success: true,
        message: 'Subscription reactivated successfully. All VM controls unlocked and data restored.',
        subscription: result.subscription,
      });
    }

    let updateData = {};
    if (action === 'EXTEND_30_DAYS') {
      const currentEnd = sub.nextBillingDate ? new Date(sub.nextBillingDate) : sub.endDate ? new Date(sub.endDate) : new Date();
      const extendedDate = new Date(currentEnd.getTime() + 30 * 24 * 60 * 60 * 1000);
      updateData.nextBillingDate = extendedDate;
      updateData.endDate = extendedDate;
      updateData.status = 'ACTIVE';
    } else if (action === 'CANCEL') {
      updateData.status = 'CANCELLED';
      updateData.endDate = new Date();
    } else {
      return res.status(400).json({ error: 'Invalid action specified' });
    }

    const updated = await prisma.subscription.update({
      where: { subscriptionId: sub.subscriptionId },
      data: updateData,
    });

    if (action === 'CANCEL' && sub.virtualMachines?.length > 0) {
      await prisma.virtualMachine.updateMany({
        where: { subscriptionId: sub.subscriptionId, status: { notIn: ['TERMINATED', 'terminated'] } },
        data: { status: 'STOPPED' },
      }).catch(() => {});
      for (const vm of sub.virtualMachines) {
        if (vm.vmName && !['TERMINATED', 'terminated'].includes(vm.status)) {
          hypervService.powerAction(vm.vmName, 'stop').catch(() => {});
        }
      }
    }

    await prisma.activityLog.create({
      data: {
        userId: req.adminUser.userId,
        action: 'ADMIN_SUBSCRIPTION_UPDATE',
        status: 'SUCCESS',
        details: `Admin performed '${action}' on subscription #${sub.subscriptionId} for user ${sub.user.email}`,
      },
    });

    return res.json({
      success: true,
      message: `Subscription #${sub.subscriptionId} updated successfully (${action}).`,
      subscription: updated,
    });
  } catch (error) {
    console.error('adminUpdateSubscription error:', error);
    res.status(500).json({ error: 'Failed to update subscription' });
  }
}

// ==============================================================================
// 3. SAFE BROADCAST NOTIFICATIONS (MAIL IP REPUTATION PROTECTED)
// ==============================================================================

function adminIdentity(req) {
  return req.adminUser?.email || req.user?.email || 'admin';
}

async function logBroadcastActivity(req, action, details) {
  try {
    await prisma.activityLog.create({
      data: {
        userId: req.adminUser?.userId,
        action,
        status: 'SUCCESS',
        details: String(details).slice(0, 1000),
      },
    });
  } catch (_) {}
}

/**
 * GET /api/admin/broadcasts/lovs - Returns dropdown LOVs for Notification Composer
 */
export function getBroadcastMetadataLovs(req, res) {
  return res.json({ success: true, lovs: getBroadcastLovs() });
}

/**
 * POST /api/admin/broadcasts/preview-recipients
 * Count + 100-row sample + suppression count + delivery estimate (safe for 100k+ users)
 */
export async function previewBroadcastRecipients(req, res) {
  try {
    const { mode = 'segment', targetAudience = 'ALL_USERS', country = '', state = '', search = '' } = req.body || {};

    // "Specific users" picker: 5 newest accounts, or up to 20 search matches. Never the whole table.
    if (mode === 'picker') {
      const result = await searchRecipientsForPicker({ search });
      return res.json({ success: true, ...result });
    }

    // Audience segment: counts only (cached 30s) + delivery estimate
    const preview = await previewRecipients({ targetAudience, country, state });
    return res.json({ success: true, ...preview });
  } catch (error) {
    console.error('previewBroadcastRecipients error:', error);
    return res.status(500).json({ error: 'Failed to load matching recipients' });
  }
}

/**
 * GET /api/admin/broadcasts/email-logs - Persistent 8-month per-customer email audit log (paged)
 */
export async function getCustomerEmailAuditLogs(req, res) {
  try {
    // Cursor-paged (no OFFSET): `cursor` comes from the previous page's nextCursor
    const { search, country, state, category, status, campaignId, dateFrom, dateTo, emailType, limit = 25, cursor = '', withCount = '1' } = req.query;
    const result = await queryEmailAuditLogs({ search, country, state, category, status, campaignId, dateFrom, dateTo, emailType, limit, cursor, withCount });
    return res.json({ success: true, ...result });
  } catch (error) {
    console.error('getCustomerEmailAuditLogs error:', error);
    return res.status(500).json({ error: 'Failed to load customer email audit logs' });
  }
}

/**
 * GET /api/admin/broadcasts/email-logs/export - CSV export of the filtered log (max 50k rows)
 */
export async function exportCustomerEmailAuditLogs(req, res) {
  try {
    const { search, country, state, category, status, campaignId, dateFrom, dateTo, emailType } = req.query;
    const { csv, count } = await exportEmailAuditLogsCsv({ search, country, state, category, status, campaignId, dateFrom, dateTo, emailType });
    await logBroadcastActivity(req, 'ADMIN_EMAIL_LOG_EXPORT', `Exported ${count} email audit log rows`);
    return res.json({ success: true, csv, count });
  } catch (error) {
    console.error('exportCustomerEmailAuditLogs error:', error);
    return res.status(500).json({ error: 'Failed to export email logs' });
  }
}

/**
 * GET /api/admin/broadcasts/stats - delivery KPIs + 24h hourly chart
 */
export async function getBroadcastStats(req, res) {
  try {
    const stats = await getEmailAuditStats();
    return res.json({ success: true, stats });
  } catch (error) {
    console.error('getBroadcastStats error:', error);
    return res.status(500).json({ error: 'Failed to load email statistics' });
  }
}

/**
 * GET /api/admin/broadcasts/engine - live engine state, rate usage, queue, limits
 */
export async function getBroadcastEngineStatus(req, res) {
  try {
    const status = await getEngineStatus();
    return res.json({ success: true, ...status });
  } catch (error) {
    console.error('getBroadcastEngineStatus error:', error);
    return res.status(500).json({ error: 'Failed to load sending engine status' });
  }
}

/**
 * POST /api/admin/broadcasts/engine/pause  |  /engine/resume
 */
export async function pauseBroadcastEngine(req, res) {
  try {
    const reason = String(req.body?.reason || '').trim() || `Paused manually by ${adminIdentity(req)}`;
    await pauseEngine(reason, adminIdentity(req));
    await logBroadcastActivity(req, 'ADMIN_BROADCAST_ENGINE_PAUSED', reason);
    return res.json({ success: true, ...(await getEngineStatus()) });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Failed to pause engine' });
  }
}

export async function resumeBroadcastEngine(req, res) {
  try {
    await resumeEngine(adminIdentity(req));
    await logBroadcastActivity(req, 'ADMIN_BROADCAST_ENGINE_RESUMED', `Resumed by ${adminIdentity(req)}`);
    return res.json({ success: true, ...(await getEngineStatus()) });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Failed to resume engine' });
  }
}

/**
 * GET/PUT /api/admin/broadcasts/settings - throttle & safety limits
 */
export async function getBroadcastSettings(req, res) {
  try {
    const settings = await getThrottleSettings({ fresh: true });
    const { _updatedBy, _updatedAt, ...clean } = settings;
    return res.json({ success: true, settings: clean, defaults: DEFAULT_THROTTLE_SETTINGS, updatedBy: _updatedBy, updatedAt: _updatedAt });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to load sending limits' });
  }
}

export async function updateBroadcastSettings(req, res) {
  try {
    const settings = await updateThrottleSettings(req.body || {}, adminIdentity(req));
    const { _updatedBy, _updatedAt, ...clean } = settings;
    await logBroadcastActivity(
      req,
      'ADMIN_BROADCAST_LIMITS_UPDATED',
      `Limits: ${clean.perMinute}/min, ${clean.perHour}/h, ${clean.perDay}/day, ${clean.perDomainPerMinute}/domain/min, warm-up ${clean.warmupEnabled ? 'on' : 'off'}`
    );
    return res.json({ success: true, settings: clean, updatedBy: _updatedBy, updatedAt: _updatedAt });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Failed to save sending limits' });
  }
}

/**
 * GET /api/admin/broadcasts/health - SPF / DKIM / DMARC / PTR / blocklist check
 */
export async function getDeliverabilityHealth(req, res) {
  try {
    const cached = getLastHealth();
    const fresh = req.query.refresh === '1' || !cached || Date.now() - new Date(cached.checkedAt).getTime() > 30 * 60 * 1000;
    const health = fresh ? await runDeliverabilityHealthCheck() : cached;
    return res.json({ success: true, health });
  } catch (error) {
    console.error('getDeliverabilityHealth error:', error);
    return res.status(500).json({ error: 'Failed to run deliverability check' });
  }
}

/**
 * POST /api/admin/broadcasts/test - send one preview email to the admin
 */
export async function sendBroadcastTest(req, res) {
  try {
    const { title, message, category, priority, senderMailbox, to } = req.body || {};
    if (!title || !message) return res.status(400).json({ error: 'Subject and message are required for a test email' });
    const recipient = to || adminIdentity(req);
    const result = await sendBroadcastTestEmail({
      title,
      message,
      category,
      priority,
      senderMailbox,
      to: recipient,
      adminName: req.adminUser?.fullName || 'Admin',
    });
    return res.json({ success: true, message: `Test email sent to ${recipient}`, ...result });
  } catch (error) {
    console.error('sendBroadcastTest error:', error);
    return res.status(500).json({ error: `Test email failed: ${error.message}` });
  }
}

/**
 * POST /api/admin/broadcasts/dispatch (and /api/admin/broadcast)
 */
export async function dispatchBroadcastNotification(req, res) {
  try {
    const {
      title,
      message,
      category = 'GENERAL',
      priority = 'normal',
      senderMailbox = 'alerts@atechconsult.com',
      targetMode = 'ALL_MATCHING',
      audience,
      targetAudience = 'ALL_USERS',
      country = '',
      state = '',
      specificUserIds = [],
      channels = { inApp: true, email: true },
      scheduleMode = 'IMMEDIATE',
      scheduledAt = null,
      durationDays = 1,
      repeatCadence = 'ONCE',
    } = req.body;

    if (!title || !String(title).trim() || !message || !String(message).trim()) {
      return res.status(400).json({ error: 'Subject and message are required' });
    }
    if (String(title).length > 200) {
      return res.status(400).json({ error: 'Subject must be 200 characters or less' });
    }
    if (!channels?.inApp && !channels?.email) {
      return res.status(400).json({ error: 'Select at least one delivery channel' });
    }
    if (String(targetMode).toUpperCase() === 'SPECIFIC_USERS' && (!Array.isArray(specificUserIds) || specificUserIds.length === 0)) {
      return res.status(400).json({ error: 'Please select at least one specific user to notify.' });
    }

    const aud = audience || targetAudience;
    const result = await startBroadcastCampaign({
      title,
      message,
      category,
      priority,
      senderMailbox,
      targetMode,
      targetAudience: aud,
      country,
      state,
      specificUserIds,
      channels,
      scheduleMode,
      scheduledAt,
      durationDays,
      repeatCadence,
      adminEmail: adminIdentity(req),
    });

    const geoLabel = country ? ` [${country}${state ? `, ${state}` : ''}]` : ' [All Countries]';
    await logBroadcastActivity(
      req,
      'ADMIN_BROADCAST_DISPATCHED',
      `Admin initiated ${category} notification '${title}' (${targetMode}/${aud}${geoLabel}, ${durationDays}d, ${scheduleMode}). Recipients: ${result.totalRecipients}`
    );

    return res.json({ success: true, message: result.message, job: result });
  } catch (error) {
    console.error('dispatchBroadcastNotification error:', error);
    res.status(500).json({ error: 'Failed to start broadcast campaign' });
  }
}

/**
 * GET /api/admin/broadcasts/job/:jobId (and /api/admin/broadcast-status/:jobId)
 */
export async function getBroadcastJobStatus(req, res) {
  try {
    const job = await getJobStatus(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Broadcast job not found' });
    return res.json({ success: true, job });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to load campaign' });
  }
}

/**
 * GET /api/admin/broadcasts/history (and /api/admin/broadcast-history)
 */
export async function getBroadcastHistory(req, res) {
  try {
    const { limit = 50, offset = 0, status = '', search = '' } = req.query;
    const { items, total } = await listRecentBroadcasts({ limit, offset, status, search });
    return res.json({ success: true, history: items, total });
  } catch (error) {
    console.error('getBroadcastHistory error:', error);
    return res.status(500).json({ error: 'Failed to load campaigns' });
  }
}

/**
 * Campaign controls: POST /broadcasts/:id/pause | resume | cancel | retry-failed
 */
export async function controlBroadcastCampaign(req, res) {
  const { id, action } = req.params;
  const by = adminIdentity(req);
  try {
    let result;
    if (action === 'pause') result = await pauseCampaign(id, by);
    else if (action === 'resume') result = await resumeCampaign(id, by);
    else if (action === 'cancel') result = await cancelCampaign(id, by);
    else if (action === 'retry-failed') result = await retryFailedRecipients(id, by);
    else return res.status(400).json({ error: 'Unknown action' });
    await logBroadcastActivity(req, `ADMIN_BROADCAST_${action.toUpperCase().replace('-', '_')}`, `${action} on campaign ${id} by ${by}`);
    return res.json({ success: true, result });
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Action failed' });
  }
}

/**
 * GET /broadcasts/:id/recipients - per-recipient delivery state for a campaign
 */
export async function getBroadcastCampaignRecipients(req, res) {
  try {
    const { status, search, limit = 50, offset = 0 } = req.query;
    const data = await listCampaignRecipients(req.params.id, { status, search, limit, offset });
    return res.json({ success: true, ...data });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to load campaign recipients' });
  }
}

/**
 * Suppression list: GET /broadcasts/suppressions, POST (add), DELETE /:email
 */
export async function getEmailSuppressions(req, res) {
  try {
    const { search, reason, limit = 50, offset = 0 } = req.query;
    const data = await listSuppressions({ search, reason, limit, offset });
    return res.json({ success: true, ...data });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to load suppression list' });
  }
}

export async function addEmailSuppression(req, res) {
  try {
    const { email, reason = 'MANUAL', note = '' } = req.body || {};
    const emails = String(email || '')
      .split(/[\s,;]+/)
      .map((e) => e.trim())
      .filter(Boolean)
      .slice(0, 500);
    if (!emails.length) return res.status(400).json({ error: 'Enter at least one email address' });
    const added = [];
    const invalid = [];
    for (const e of emails) {
      try {
        added.push((await addSuppression({ email: e, reason, source: 'ADMIN', note, createdBy: adminIdentity(req) })).email);
      } catch {
        invalid.push(e);
      }
    }
    await logBroadcastActivity(req, 'ADMIN_EMAIL_SUPPRESSION_ADDED', `Suppressed ${added.length} address(es) (${reason})`);
    return res.json({ success: true, added, invalid });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Failed to add to suppression list' });
  }
}

export async function removeEmailSuppression(req, res) {
  try {
    const email = decodeURIComponent(req.params.email || '');
    const removed = await removeSuppression(email);
    if (!removed) return res.status(404).json({ error: 'Address not on suppression list' });
    await logBroadcastActivity(req, 'ADMIN_EMAIL_SUPPRESSION_REMOVED', `Removed ${email} from suppression list`);
    return res.json({ success: true });
  } catch (error) {
    return res.status(500).json({ error: 'Failed to remove address' });
  }
}

// ==============================================================================
// 4. ENTERPRISE EXECUTIVE REPORTS & CAPACITY PLANNING
// ==============================================================================

/**
 * GET /api/admin/reports
 */
export async function getAdminReports(req, res) {
  try {
    const [payments, vms, subscriptions, users, tickets] = await Promise.all([
      prisma.payment.findMany({
        include: { invoice: true },
      }),
      prisma.virtualMachine.findMany(),
      prisma.subscription.findMany({ include: { plan: true } }),
      prisma.user.findMany({ include: { userRoles: { include: { role: true } } } }),
      prisma.supportTicket.findMany(),
    ]);

    const completedPayments = payments.filter((p) => p.status === 'COMPLETED');
    const grossVolume = completedPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const stripeVolume = completedPayments
      .filter((p) => p.paymentGateway === 'STRIPE_CARD' || p.paymentGateway === 'STRIPE')
      .reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const bankVolume = completedPayments
      .filter((p) => p.paymentGateway === 'DIRECT_BANK_TRANSFER' || p.paymentGateway === 'BANK_WIRE')
      .reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const refundVolume = payments
      .filter((p) => p.status === 'REFUNDED')
      .reduce((sum, p) => sum + Number(p.amount || 0), 0);

    const activeSubs = subscriptions.filter((s) => s.status === 'ACTIVE');
    const mrr = activeSubs.reduce((sum, s) => sum + Number(s.plan?.monthlyPrice || s.monthlyPrice || 0), 0);

    // Physical Host Compute & Capacity Baseline
    const totalHostCores = os.cpus()?.length || 8;
    const totalHostRamGb = Math.round(os.totalmem() / (1024 * 1024 * 1024)) || 16;
    const totalHostStorageGb = 500;

    const activeVms = vms.filter((v) => !['TERMINATED', 'terminated'].includes(v.status));
    const allocatedVcpus = activeVms.reduce((sum, v) => sum + Number(v.cpuCores || 0), 0);
    const allocatedRamGb = activeVms.reduce((sum, v) => sum + Number(v.ramGb || 0), 0);
    const allocatedDiskGb = activeVms.reduce((sum, v) => sum + Number(v.storageGb || 0), 0);

    const cpuOvercommitRatio = totalHostCores > 0 ? (allocatedVcpus / totalHostCores).toFixed(1) : '1.0';
    const ramAllocationPercent = totalHostRamGb > 0 ? Math.round((allocatedRamGb / totalHostRamGb) * 100) : 0;
    const diskAllocationPercent = totalHostStorageGb > 0 ? Math.round((allocatedDiskGb / totalHostStorageGb) * 100) : 0;

    const planStats = {};
    subscriptions.forEach((s) => {
      const p = s.plan;
      if (!p) return;
      if (!planStats[p.planId]) {
        planStats[p.planId] = {
          planId: p.planId,
          name: p.name,
          price: Number(p.monthlyPrice || 0),
          activeSubscriptions: 0,
          totalSubscriptions: 0,
          monthlyRevenue: 0,
        };
      }
      planStats[p.planId].totalSubscriptions += 1;
      if (s.status === 'ACTIVE') {
        planStats[p.planId].activeSubscriptions += 1;
        planStats[p.planId].monthlyRevenue += Number(p.monthlyPrice || 0);
      }
    });

    const openTickets = tickets.filter((t) => ['OPEN', 'AWAITING_USER_ACTION', 'REOPENED'].includes(t.status)).length;
    const resolvedTickets = tickets.filter((t) => ['RESOLVED', 'CLOSED', 'CLOSED_TIMEOUT'].includes(t.status)).length;

    const rolesMap = { Customer: 0, Service_Provider: 0, Support_Staff: 0, Admin: 0 };
    users.forEach((u) => {
      u.userRoles.forEach((ur) => {
        const rName = ur.role?.roleName || 'Customer';
        if (rolesMap[rName] !== undefined) rolesMap[rName]++;
        else rolesMap[rName] = 1;
      });
    });

    const userBreakdown = Object.entries(rolesMap).map(([role, count]) => ({ role, count }));

    // Monthly revenue trend for visual graphs (last 6 months)
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const now = new Date();
    const monthlyTrend = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const mIdx = d.getMonth();
      const mName = monthNames[mIdx];
      const mVol = completedPayments
        .filter((p) => {
          const pd = new Date(p.createdAt);
          return pd.getMonth() === mIdx && pd.getFullYear() === d.getFullYear();
        })
        .reduce((sum, p) => sum + Number(p.amount || 0), 0);

      monthlyTrend.push({
        month: mName,
        year: d.getFullYear(),
        revenue: mVol,
        vms: activeVms.length,
      });
    }

    return res.json({
      success: true,
      reports: {
        financial: {
          grossVolume,
          stripeVolume,
          bankVolume,
          refundVolume,
          mrr,
          arr: mrr * 12,
          monthlyTrend,
        },
        fleetCapacity: {
          totalHostCores,
          totalHostRamGb,
          totalHostStorageGb,
          allocatedVcpus,
          allocatedRamGb,
          allocatedDiskGb,
          cpuOvercommitRatio,
          ramAllocationPercent,
          diskAllocationPercent,
          totalVms: vms.length,
          runningVms: activeVms.filter((v) => ['RUNNING', 'running'].includes(v.status)).length,
          stoppedVms: activeVms.filter((v) => ['STOPPED', 'stopped'].includes(v.status)).length,
        },
        planPopularity: Object.values(planStats),
        userBreakdown,
        ticketSla: {
          total: tickets.length,
          open: openTickets,
          resolved: resolvedTickets,
          resolutionRate: tickets.length > 0 ? Math.round((resolvedTickets / tickets.length) * 100) : 100,
        },
      },
    });
  } catch (error) {
    console.error('getAdminReports error:', error);
    res.status(500).json({ error: 'Failed to generate executive report' });
  }
}

/**
 * GET /api/admin/reports/export
 */
export async function exportAdminReportCSV(req, res) {
  try {
    const dataset = req.query.dataset || 'finance';

    if (dataset === 'finance') {
      const invoices = await prisma.invoice.findMany({
        include: { user: true, payments: true },
        orderBy: { createdAt: 'desc' },
      });

      const csvLines = [
        'Invoice Number,Customer Name,Customer Email,Total (USD),Status,Gateway,Date',
        ...invoices.map((i) => {
          const gw = i.payments?.[0]?.paymentGateway || 'DIRECT_BANK_TRANSFER';
          return `"${i.invoiceNumber}","${i.user?.fullName || ''}","${i.user?.email || ''}",${i.total},"${i.status}","${gw}","${i.createdAt.toISOString()}"`;
        }),
      ];

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename=financial_report_${Date.now()}.csv`);
      return res.send(csvLines.join('\n'));
    }

    if (dataset === 'fleet') {
      const vms = await prisma.virtualMachine.findMany({
        include: { user: true, ipPool: true },
        orderBy: { createdAt: 'desc' },
      });

      const csvLines = [
        'VM Name,Owner Email,Status,IP Address,vCPU Cores,RAM (GB),Storage (GB),Created At',
        ...vms.map(
          (v) =>
            `"${v.vmName}","${v.user?.email || ''}","${v.status}","${v.ipPool?.[0]?.ipAddress || ''}",${v.cpuCores},${v.ramGb},${v.storageGb},"${v.createdAt.toISOString()}"`
        ),
      ];

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename=fleet_report_${Date.now()}.csv`);
      return res.send(csvLines.join('\n'));
    }

    return res.status(400).json({ error: 'Invalid dataset specified' });
  } catch (error) {
    console.error('exportAdminReportCSV error:', error);
    res.status(500).json({ error: 'Failed to export CSV report' });
  }
}

/**
 * GET /api/admin/vms/:vmName/logs
 * Forensic admin view of a VM's active D:\CUSTOMER-VMS\<VMName>\Logs\,
 * archived E:\SYNOLOGY-LOGS\archived\ logs, and Windows Hyper-V VMMS events.
 */
export async function getAdminVmLogs(req, res) {
  try {
    const vmName = String(req.params.vmName || '').trim();
    if (!vmName) return res.status(400).json({ error: 'vmName is required' });

    const category = String(req.query.category || 'all');
    const level = String(req.query.level || '');
    const search = String(req.query.search || '');
    const limit = Math.min(Math.max(Number(req.query.limit || 200), 1), 1000);
    const includeArchived = req.query.includeArchived !== 'false';
    const includeHostEvents = req.query.includeHostEvents === 'true';
    const hours = Number(req.query.hours || 24);

    const [fileLogs, hostEvents, dbVm] = await Promise.all([
      hypervService
        .getVmLogs(vmName, { category, level, search, limit, includeArchived })
        .catch((err) => ({ logs: [], total: 0, error: err.message })),
      includeHostEvents
        ? hypervService.getVmHostEvents(vmName, { hours, limit: 100 }).catch(() => ({ events: [] }))
        : Promise.resolve({ events: [] }),
      prisma.virtualMachine
        .findFirst({
          where: { vmName },
          select: { vmId: true, vmName: true, status: true, userId: true },
        })
        .catch(() => null),
    ]);

    return res.json({
      success: true,
      vmName,
      vmRecord: dbVm,
      total: fileLogs?.total || 0,
      logs: fileLogs?.logs || [],
      hostEvents: hostEvents?.events || [],
    });
  } catch (error) {
    console.error('getAdminVmLogs error:', error);
    return res.status(500).json({ error: 'Failed to fetch forensic VM logs' });
  }
}

/**
 * GET /api/admin/logs/disk-health
 * Monitor Host Disk Guard status for D:\ (VM storage/logs) and E:\ (NAS archives).
 */
export async function getAdminLogDiskHealth(req, res) {
  try {
    const fresh = req.query.fresh === 'true';
    const health = await hypervService.getLogDiskHealth(fresh);
    return res.json({ success: true, ...health });
  } catch (error) {
    console.error('getAdminLogDiskHealth error:', error);
    return res.status(500).json({ error: 'Failed to retrieve host log disk health' });
  }
}

/**
 * GET /api/admin/logs/ip-lookup?ip=x.x.x.x
 * Instant DMCA / Abuse / Law Enforcement IP attribution lookup across IPPool,
 * VirtualMachines, Security_Logs, and Activity_Logs.
 */
export async function lookupIpAuditTrail(req, res) {
  try {
    const ip = String(req.query.ip || '').trim();
    if (!ip) return res.status(400).json({ error: 'ip query parameter is required' });

    const [ipPoolMatches, vmMatches, securityMatches, activityMatches] = await Promise.all([
      prisma.iPPool.findMany({
        where: { ipAddress: ip },
        include: {
          assignedVm: {
            select: {
              vmId: true,
              vmName: true,
              status: true,
              createdAt: true,
              user: { select: { userId: true, email: true, fullName: true } },
            },
          },
        },
      }),
      prisma.virtualMachine.findMany({
        where: {
          ipPool: { some: { ipAddress: ip } },
        },
        select: {
          vmId: true,
          vmName: true,
          status: true,
          createdAt: true,
          user: { select: { userId: true, email: true, fullName: true } },
          ipPool: { select: { ipAddress: true, ipType: true, status: true } },
        },
      }),
      prisma.securityLog.findMany({
        where: { ipAddress: ip },
        orderBy: { timestamp: 'desc' },
        take: 100,
        include: { user: { select: { userId: true, email: true, fullName: true } } },
      }),
      prisma.activityLog.findMany({
        where: { details: { contains: ip } },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          user: { select: { userId: true, email: true, fullName: true } },
          vm: { select: { vmId: true, vmName: true, status: true } },
        },
      }),
    ]);

    return res.json({
      success: true,
      ip,
      ipPoolMatches,
      vmMatches,
      securityMatches,
      activityMatches,
    });
  } catch (error) {
    console.error('lookupIpAuditTrail error:', error);
    return res.status(500).json({ error: 'Failed to execute IP audit lookup' });
  }
}


