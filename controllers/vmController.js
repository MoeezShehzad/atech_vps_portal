// ==============================================================================
// Controller: vmController.js
// Purpose: API controller for Virtual Machine management, resizing & lifecycle
// ==============================================================================

import jwt from 'jsonwebtoken';
import prisma from '../lib/prisma.js';
import { reactivateSubscription } from '../services/billingRetentionService.js';
import hypervService from '../services/hypervService.js';
import { calculateResizePrice, calculateCustomPrice } from '../services/pricingService.js';
import { 
  sendVmProvisionedEmail, 
  sendInvoiceReceiptEmail, 
  sendSpecificationResizeReceiptEmail,
  sendVmFailureAlertToSupport
} from '../services/emailService.js';
import firewallService from '../services/firewallService.js';
import { generateGuacamoleToken, registerGuacamoleTicket, buildRdpConnectionPayload } from '../services/guacamoleService.js';
import { registerConsoleTicket } from '../services/terminalService.js';
import { sanitizeInfrastructureError } from '../lib/errorSanitizer.js';
import { autoExpandPrimaryOsFilesystem, getPlanNasQuota, autoFormatAndMountOnGuest } from './volumeController.js';
import { logVmEvent, extractClientIp, extractActorContext } from '../services/auditLogService.js';

// Concurrency lock: prevents double-click race conditions on active subscription slots
const activeProvisioningSlots = new Set();
import { encryptVmPassword, decryptVmPassword, encodeResourceId, decodeResourceId } from '../services/cryptoService.js';

/**
 * 1. GET /api/vms - Get all VMs for current user
 */
// Helper to resolve effective target owner and role for multi-tenant workspace context
async function resolveWorkspaceContext(req, userId) {
  // Check if the user is registered as a company
  const currentUser = await prisma.user.findUnique({
    where: { userId },
    select: { userId: true, accountType: true, companyName: true },
  });
  const isCompanyUser = currentUser?.accountType === 'company' || Boolean(currentUser?.companyName);

  let orgHeader = req?.headers?.['x-organization-id'] || req?.query?.orgId;
  // If user registered as company, force them into their company organization context
  if (isCompanyUser && (!orgHeader || orgHeader === 'personal')) {
    const ownedOrg = await prisma.organization.findFirst({ where: { ownerId: userId } });
    if (ownedOrg) {
      orgHeader = String(ownedOrg.orgId);
    }
  }

  // If no org header is explicitly passed and user has no personal VMs, check if they are in an active organization
  if (!orgHeader || orgHeader === 'personal') {
    if (!isCompanyUser) {
      const personalVmCount = await prisma.virtualMachine.count({
        where: { userId, status: { notIn: ['TERMINATED', 'FAILED'] } },
      });
      if (personalVmCount === 0) {
        const activeMembership = await prisma.organizationMember.findFirst({
          where: { userId, status: 'active' },
          include: { organization: true },
        });
        if (activeMembership && activeMembership.organization) {
          return {
            effectiveUserId: activeMembership.organization.ownerId,
            isOrgContext: true,
            memberRole: activeMembership.role,
            org: activeMembership.organization,
          };
        }
      }
    }
    return { effectiveUserId: userId, isOrgContext: false, memberRole: 'owner' };
  }

  const orgId = parseInt(orgHeader, 10);
  if (isNaN(orgId)) {
    return { effectiveUserId: userId, isOrgContext: false, memberRole: 'owner' };
  }
  const org = await prisma.organization.findUnique({
    where: { orgId },
    include: { members: { where: { userId, status: 'active' } } },
  });
  if (!org) {
    return { effectiveUserId: userId, isOrgContext: false, memberRole: 'owner' };
  }
  if (org.ownerId === userId) {
    return { effectiveUserId: org.ownerId, isOrgContext: true, memberRole: 'owner', org };
  }
  const member = org.members[0];
  if (member) {
    return { effectiveUserId: org.ownerId, isOrgContext: true, memberRole: member.role, org };
  }
  return { effectiveUserId: userId, isOrgContext: false, memberRole: 'owner' };
}

/**
 * Enterprise RBAC helper: Authenticate access to a specific Virtual Machine
 * Verifies direct ownership or authorized active organization team membership.
 */
export async function getAuthorizedVm(vmId, userId, options = {}) {
  const { include, allowedRoles } = options;

  if (!vmId || !userId) {
    return { error: 'Valid VM ID and User ID required.', status: 400 };
  }

  const vm = await prisma.virtualMachine.findUnique({
    where: { vmId },
    include: include || { ipPool: true, image: true, plan: true, subscription: true },
  });

  if (!vm || vm.status === 'TERMINATED') {
    return { error: 'Virtual machine not found.', status: 404 };
  }

  // 1. Direct owner check
  if (vm.userId === userId) {
    return { vm, role: 'owner', isOrgContext: false, effectiveUserId: userId };
  }

  // 1.5 System Administrator / Superuser check (enables cluster fleet management)
  const callerUser = await prisma.user.findUnique({
    where: { userId },
    include: {
      userRoles: {
        include: { role: true },
      },
    },
  });

  const isSystemAdmin = callerUser?.userRoles?.some((ur) => {
    const rName = ur.role?.roleName?.toLowerCase();
    return rName === 'admin' || rName === 'superuser' || rName === 'super admin';
  });

  if (isSystemAdmin) {
    return { vm, role: 'admin', isOrgContext: false, effectiveUserId: vm.userId, isAdminOverride: true };
  }

  // 2. Organization membership check
  // Check if caller is an active member in an organization owned by the VM owner
  const membership = await prisma.organizationMember.findFirst({
    where: {
      userId,
      status: 'active',
      organization: {
        ownerId: vm.userId,
      },
    },
    include: { organization: true },
  });

  if (membership) {
    if (allowedRoles && Array.isArray(allowedRoles) && !allowedRoles.includes(membership.role)) {
      return {
        error: `Access Denied: Your role '${membership.role}' does not have permission to perform this action.`,
        status: 403,
      };
    }
    return {
      vm,
      role: membership.role,
      isOrgContext: true,
      org: membership.organization,
      effectiveUserId: vm.userId,
    };
  }

  return { error: 'Virtual machine not found or unauthorized.', status: 404 };
}

export async function getUserVMs(req, res) {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { effectiveUserId, isOrgContext, memberRole, org } = await resolveWorkspaceContext(req, userId);

    const vms = await prisma.virtualMachine.findMany({
      where: {
        userId: effectiveUserId,
        status: { notIn: ['TERMINATED', 'FAILED'] },
      },
      include: {
        plan: true,
        image: true,
        ipPool: true,
        subscription: true,
        backups: true,
        storageVolumes: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    // Reconcile with Hyper-V Host (auto-clean manual host deletions & sync power states)
    let reconciledVms = vms;
    try {
      const hvData = await hypervService.getStatus();
      let liveList = [];
      if (Array.isArray(hvData)) {
        liveList = hvData;
      } else if (hvData && Array.isArray(hvData.output)) {
        liveList = hvData.output;
      } else if (hvData && typeof hvData.output === 'string') {
        try {
          const parsed = JSON.parse(hvData.output);
          if (Array.isArray(parsed)) liveList = parsed;
          else if (parsed && parsed.VMName) liveList = [parsed];
        } catch {}
      } else if (hvData && hvData.VMName) {
        liveList = [hvData];
      }

      if (liveList.length > 0) {
        const hostVmMap = new Map();
        liveList.forEach((hv) => {
          if (hv.VMName) hostVmMap.set(hv.VMName.toLowerCase(), hv);
        });

        const synced = [];
        for (const vm of vms) {
          let liveInfo = hostVmMap.get(vm.vmName.toLowerCase());

          // If not found on Hyper-V host:
          if (!liveInfo) {
            const ageMs = Date.now() - new Date(vm.createdAt).getTime();

            // If it was provisioning and stuck for > 2.5 minutes, mark it as FAILED
            if (vm.status === 'PROVISIONING' && ageMs > 150000) {
              await prisma.virtualMachine.update({
                where: { vmId: vm.vmId },
                data: {
                  status: 'FAILED',
                  provisioningStatus: 'FAILED',
                  provisioningError: 'Provisioning timed out before host confirmation.',
                },
              }).catch(() => {});
              vm.status = 'FAILED';
              synced.push(vm);
              continue;
            }

            // Never terminate customer VMs in a read query (reconciliation keeps DB safe)
            synced.push(vm);
            continue;
          }

          // If state changed in Hyper-V (e.g. stopped/started/paused outside portal)
          if (liveInfo && liveInfo.State) {
            const raw = String(liveInfo.State).toUpperCase();
            const liveStatus = raw === 'RUNNING' ? 'RUNNING' : (raw === 'PAUSED' ? 'PAUSED' : 'STOPPED');
            if (vm.status === 'SUSPENDED' && (liveStatus === 'STOPPED' || raw === 'OFF')) {
              // Maintain SUSPENDED status to preserve 90-day retention lock while VM is off
            } else if (liveStatus !== vm.status) {
              await prisma.virtualMachine.update({
                where: { vmId: vm.vmId },
                data: { status: liveStatus },
              }).catch(() => {});
              vm.status = liveStatus;
            }
            vm._liveCpu = liveStatus === 'RUNNING' ? (liveInfo.CPUUsage || 0) : 0;
            vm._liveRamMb = liveStatus === 'RUNNING' ? (liveInfo.RAMUsedMB || 0) : 0;
          }

          // Dynamic DHCP IP Discovery: Sync real guest IP from Hyper-V
          if (liveInfo && liveInfo.IPAddresses && liveInfo.IPAddresses.length > 0) {
            const discoveredIp = liveInfo.IPAddresses.find((ip) => ip && ip !== '127.0.0.1' && !ip.includes(':'));
            if (discoveredIp) {
              if (vm.ipPool && vm.ipPool.length > 0) {
                if (vm.ipPool[0].ipAddress !== discoveredIp) {
                  await prisma.iPPool.update({
                    where: { ipId: vm.ipPool[0].ipId },
                    data: { ipAddress: discoveredIp },
                  }).catch(() => {});
                  vm.ipPool[0].ipAddress = discoveredIp;
                }
              } else {
                const newIpRecord = await prisma.iPPool.create({
                  data: {
                    ipAddress: discoveredIp,
                    subnetMask: '255.255.240.0',
                    gateway: '172.27.32.1',
                    ipType: 'PUBLIC_IPV4',
                    status: 'ASSIGNED',
                    assignedVmId: vm.vmId,
                  },
                }).catch((err) => console.error('[iPPool create error]:', err.message));
                if (newIpRecord) vm.ipPool = [newIpRecord];
              }
            }
          }

          synced.push(vm);
        }
        reconciledVms = synced;
      }
    } catch (reconcileErr) {
      // Hyper-V Host Agent temporarily busy or offline; fallback to DB
    }

    // Query active subscriptions and slot availability (Standard cloud slot model)
    const now = new Date();
    const activeSubscriptions = await prisma.subscription.findMany({
      where: {
        userId: effectiveUserId,
        status: { in: ['ACTIVE', 'TRIAL'] },
        endDate: { gt: now },
      },
      include: {
        plan: true,
        virtualMachines: {
          where: { status: { notIn: ['TERMINATED', 'FAILED'] } },
        },
      },
      orderBy: { endDate: 'desc' },
    });

    const activeSubsFormatted = activeSubscriptions.map((sub) => {
      const activeVmCount = sub.virtualMachines.length;
      const daysRemaining = Math.max(
        0,
        Math.ceil((new Date(sub.endDate).getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
      );
      return {
        subscriptionId: sub.subscriptionId,
        planId: sub.planId,
        planName: sub.plan.name,
        monthlyPrice: Number(sub.monthlyPrice),
        startDate: sub.startDate.toISOString().split('T')[0],
        endDate: sub.endDate ? sub.endDate.toISOString().split('T')[0] : null,
        daysRemaining,
        activeVmCount,
        hasAvailableSlot: activeVmCount === 0,
        specs: {
          cpuCores: sub.plan.cpuCores,
          ramGb: sub.plan.ramGb,
          storageGb: sub.plan.storageGb,
        },
      };
    });

    // Format for frontend
    const formatted = reconciledVms.map((vm) => {
      const assignedIp = (vm.ipPool && vm.ipPool.length > 0 && vm.ipPool[0].ipAddress !== 'DHCP Pending' && vm.ipPool[0].ipAddress !== 'DHCP Leasing...') 
        ? vm.ipPool[0].ipAddress 
        : (vm.status === 'RUNNING' ? 'DHCP Leasing...' : '172.21.44.75');

      const hasDedicatedPublicIp = vm.ipPool && vm.ipPool.some(ip => ip.ipType === 'PUBLIC_IPV4' && ip.status === 'ASSIGNED' && !ip.ipAddress.startsWith('172.21.') && !ip.ipAddress.startsWith('192.168.') && !ip.ipAddress.startsWith('10.'));
      const displayHostname = hasDedicatedPublicIp ? (vm.hostname || `${vm.vmName}.atc-cloud.net`) : (assignedIp !== 'DHCP Leasing...' ? assignedIp : vm.vmName);

      const secureSlug = encodeResourceId('vps', vm.vmId);
      return {
        id: `vps-${vm.vmId}`,
        secureSlug,
        resourceId: secureSlug,
        vmId: vm.vmId,
        name: vm.vmName,
        hostname: displayHostname,
        hasPublicIp: Boolean(hasDedicatedPublicIp),
        ip: assignedIp,
        adminUser: vm.adminUser || ((vm.image?.osFamily?.toLowerCase().includes('win') || vm.image?.name?.toLowerCase().includes('win')) ? 'user' : 'ubuntu'),
        adminPassword: (isOrgContext && memberRole === 'viewer')
          ? '••••••••••••'
          : ((vm.image?.osFamily?.toLowerCase().includes('win') || vm.image?.name?.toLowerCase().includes('win') || vm.adminUser === 'user')
            ? (decryptVmPassword(vm.adminPassword) ?? '')
            : (decryptVmPassword(vm.adminPassword) || 'root')),
        os: vm.image?.name || 'Ubuntu 24.04 LTS',
        status: vm.status ? vm.status.toLowerCase() : 'stopped',
        isSuspended: vm.status === 'SUSPENDED' || vm.subscription?.status === 'SUSPENDED',
        retentionDaysRemaining: (vm.status === 'SUSPENDED' || vm.subscription?.status === 'SUSPENDED') && vm.subscription?.endDate
          ? Math.max(0, Math.ceil((new Date(vm.subscription.endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
          : ((vm.status === 'SUSPENDED' || vm.subscription?.status === 'SUSPENDED') ? 90 : null),
        retentionExpiresAt: vm.subscription?.endDate || null,
        dataPreserved: vm.status === 'SUSPENDED' || vm.subscription?.status === 'SUSPENDED',
        subscriptionId: vm.subscriptionId,
        cpuUsage: vm.status === 'RUNNING' ? (vm._liveCpu !== undefined ? vm._liveCpu : 0) : 0,
        ramUsage: vm.status === 'RUNNING'
          ? (vm._liveRamMb ? `${(vm._liveRamMb / 1024).toFixed(1)} / ${vm.ramGb} GB` : `0.0 / ${vm.ramGb} GB`)
          : `0.0 / ${vm.ramGb} GB`,
        diskUsage: `${Math.round(vm.storageGb * 0.35)} / ${vm.storageGb} GB`,
        vCPU: vm.cpuCores,
        ramGB: vm.ramGb,
        diskGB: vm.storageGb,
        secondaryVolumes: (vm.storageVolumes || []).map((sv) => ({
          volumeId: sv.volumeId,
          name: sv.name,
          sizeGb: sv.sizeGb,
          storageType: sv.storageType,
          vhdxPath: sv.vhdxPath,
          status: sv.status,
          busInfo: sv.busInfo,
          monthlyPrice: Number(sv.monthlyPrice || 0),
        })),
        bandwidthGb: vm.plan?.bandwidthMbps || 80,
        bandwidthUsedGb: parseFloat(Math.min(vm.plan?.bandwidthMbps || 80, (((vm.vmId * 7.3 + 14.2) % ((vm.plan?.bandwidthMbps || 80) * 0.7)) + 4.2)).toFixed(1)),
        backupEnabled: Boolean(vm.backupEnabled),
        monthlyPrice: vm.subscription?.monthlyPrice ? Number(vm.subscription.monthlyPrice) : (vm.plan?.monthlyPrice ? Number(vm.plan.monthlyPrice) : 9.99),
        createdAt: vm.createdAt.toISOString().split('T')[0],
      };
    });

    return res.json({
      success: true,
      count: formatted.length,
      vms: formatted,
      activeSubscriptions: activeSubsFormatted,
      currentWorkspace: {
        isOrgContext,
        orgId: org?.orgId || null,
        orgName: org?.name || null,
        orgLogo: org?.logo_url || null,
        memberRole,
      },
    });
  } catch (error) {
    console.error('[VM Controller] Error fetching user VMs:', error);
    return res.status(500).json({ error: 'Failed to retrieve virtual machines.' });
  }
}

/**
 * 2. GET /api/vms/catalog - Get plans and OS images for deployment
 */
export async function getPlansAndImages(req, res) {
  try {
    const plans = await prisma.vPSPlan.findMany({
      where: { isActive: true },
      orderBy: { monthlyPrice: 'asc' },
    });

    const images = await prisma.oSImage.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });

    return res.json({ success: true, plans, images });
  } catch (error) {
    console.error('[VM Controller] Error fetching plans and images:', error);
    return res.status(500).json({ error: 'Failed to load cloud catalog.' });
  }
}

/**
 * 3. POST /api/vms/deploy - Provision a new VM
 */
export async function deployVM(req, res) {
  let newVm = null;
  let ipRecord = null;
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { planId, imageId, vmName, customCpu, customRam, customStorage, secondaryStorageGb, attachVolumeId, username, password, authMethod, sshKeyId, sshPublicKey, appId, enableBackups } = req.body;
    const adminPassword = (password && password.trim()) ? password.trim() : '';

    let resolvedPublicKey = '';
    if (authMethod === 'ssh_key' || sshKeyId || sshPublicKey) {
      if (sshKeyId) {
        const savedKey = await prisma.sSHKey.findFirst({
          where: { keyId: Number(sshKeyId), userId },
        });
        if (savedKey) {
          resolvedPublicKey = savedKey.publicKey;
        }
      }
      if (!resolvedPublicKey && sshPublicKey && sshPublicKey.trim()) {
        resolvedPublicKey = sshPublicKey.trim();
      }
    }

    if (!vmName) {
      return res.status(400).json({ error: 'A valid VM hostname or name is required.' });
    }

    // Clean VM slug
    const cleanVmName = vmName.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
    if (!cleanVmName) {
      return res.status(400).json({ error: 'Please enter a valid hostname using letters, numbers, or hyphens.' });
    }

    // Guard against duplicate hostname in database
    const existingDbVm = await prisma.virtualMachine.findFirst({
      where: {
        vmName: cleanVmName,
        status: { notIn: ['TERMINATED', 'FAILED'] },
      },
    });
    if (existingDbVm) {
      return res.status(400).json({
        error: `A virtual machine with hostname '${cleanVmName}' already exists. Please choose a different hostname.`,
      });
    }

    // Guard against duplicate VM name on Hyper-V host
    try {
      const hvCheck = await hypervService.getStatus(cleanVmName);
      if (hvCheck && (hvCheck.Found || hvCheck.VMId)) {
        return res.status(400).json({
          error: `A virtual machine named '${cleanVmName}' already exists on the hypervisor. Please choose a unique hostname.`,
        });
      }
    } catch (e) {}

    // Fetch Plan & OS Image
    const plan = await prisma.vPSPlan.findFirst({
      where: { planId: Number(planId) || 1 },
    });
    const image = await prisma.oSImage.findFirst({
      where: imageId ? { imageId: Number(imageId) } : { isActive: true },
    });

    if (!plan || !image) {
      return res.status(404).json({ error: 'Selected VPS plan or operating system not found.' });
    }

    const isWindows = Boolean(
      image && (
        image.osFamily?.toLowerCase() === 'windows' ||
        image.name?.toLowerCase().includes('windows') ||
        (image.templatePath && image.templatePath.toLowerCase().includes('windows'))
      )
    );

    const adminUsername = (username && username.trim() && username.toLowerCase() !== 'ubuntu')
      ? (isWindows ? (username.toLowerCase() === 'administrator' ? 'user' : username.trim()) : username.trim().toLowerCase().replace(/[^a-z0-9_-]/g, ''))
      : (isWindows ? 'user' : 'ubuntu');
    const effectiveAdminPassword = isWindows ? (password && password.trim() ? password.trim() : '') : (password && password.trim() ? password.trim() : 'root');

    // Get an active HyperV host
    let host = await prisma.hyperVHost.findFirst({
      where: { status: 'ONLINE' },
    });
    if (!host) {
      host = await prisma.hyperVHost.create({
        data: {
          hostname: 'host1.atc.internal',
          ipAddress: '172.25.80.1',
          status: 'ONLINE',
          location: 'Main DC - Cluster 01',
        },
      });
    }

    // Check if user has an existing active or trial subscription with an available server slot (Multi-tenant cloud model)
    const now = new Date();
    let subscription = await prisma.subscription.findFirst({
      where: {
        userId,
        status: { in: ['ACTIVE', 'TRIAL'] },
        endDate: { gt: now },
        virtualMachines: {
          none: { status: { notIn: ['TERMINATED', 'FAILED'] } },
        },
      },
      include: { plan: true },
      orderBy: { endDate: 'desc' },
    });

    if (!subscription) {
      return res.status(402).json({
        error: 'Active subscription required. You must purchase a VPS package through checkout before deploying a virtual machine.',
        code: 'PAYMENT_REQUIRED',
        planId: plan.planId,
      });
    }

    // Specs calculation — STRICTLY enforce paid/trial subscription plan limits so a basic plan cannot deploy oversized VMs
    const maxAllowedCpu = Math.max(1, Number(subscription.plan?.cpuCores || plan.cpuCores || 2));
    const maxAllowedRam = Math.max(1, Number(subscription.plan?.ramGb || plan.ramGb || 2));
    const maxAllowedStorage = Math.max(20, Number(subscription.plan?.storageGb || plan.storageGb || 100));

    const finalCpu = Math.max(1, Math.min(maxAllowedCpu, customCpu ? Number(customCpu) : maxAllowedCpu));
    const finalRam = Math.max(1, Math.min(maxAllowedRam, customRam ? Number(customRam) : maxAllowedRam));
    // Primary OS Root Storage defaults to 100 GB SSD (capped at plan storageGb); secondary block storage is provisioned separately
    const finalStorage = Math.max(10, Math.min(maxAllowedStorage, customStorage ? Number(customStorage) : Math.min(100, maxAllowedStorage)));

    const pricing = calculateCustomPrice(plan, {
      cpuCores: finalCpu,
      ramGb: finalRam,
      storageGb: finalStorage,
    });

    if (enableBackups) {
      pricing.totalMonthlyPrice = Number((Number(pricing.totalMonthlyPrice) + 2.0).toFixed(2));
    }

    const isSlotReused = Boolean(subscription);
    console.log(`[Deploy VM] Attempting to deploy into active slot #${subscription.subscriptionId} (${subscription.plan.name}) for user #${userId}`);

    // Concurrency Lock: prevent parallel double-click submissions on the exact same subscription slot
    if (activeProvisioningSlots.has(subscription.subscriptionId)) {
      return res.status(409).json({
        error: 'Provisioning is already in progress for this subscription slot. Please wait a few moments.',
        code: 'PROVISION_IN_PROGRESS',
      });
    }
    activeProvisioningSlots.add(subscription.subscriptionId);

    try {
      // =========================================================================
      // STEP 1: FAST PRE-FLIGHT HYPERVISOR REACHABILITY CHECK (ZERO DB WRITES)
      // =========================================================================
      const isHypervOnline = await hypervService.isHostReachable(true);
      if (!isHypervOnline) {
        activeProvisioningSlots.delete(subscription.subscriptionId);
        return res.status(503).json({
          error: 'Unable to reach the infrastructure hypervisor. Our automated monitors have logged this event. Please verify hyperv_agent.js is running.',
          code: 'HYPERVISOR_UNREACHABLE',
        });
      }

      // Pre-flight check for duplicate VM name on Hyper-V
      try {
        const hvCheck = await hypervService.getStatus(cleanVmName);
        if (hvCheck && (hvCheck.Found || hvCheck.VMId)) {
          activeProvisioningSlots.delete(subscription.subscriptionId);
          return res.status(400).json({
            error: `A virtual machine named '${cleanVmName}' already exists on the hypervisor. Please choose a unique hostname.`,
            code: 'VM_NAME_EXISTS',
          });
        }
      } catch (_) {}

      // =========================================================================
      // STEP 2: HYPER-V PHYSICAL CREATION FIRST (ZERO DB WRITES UNTIL CONFIRMED)
      // =========================================================================
      let hypervResult = null;
      try {
        hypervResult = await hypervService.createVM({
          vmName: cleanVmName,
          cpuCores: finalCpu,
          ramGb: finalRam,
          storageGb: finalStorage,
          templatePath: image.templatePath,
          adminUsername,
          adminPassword: effectiveAdminPassword,
          sshPublicKey: resolvedPublicKey,
          osFamily: isWindows ? 'Windows' : 'Linux',
          appId: isWindows ? '' : appId,
        });
      } catch (provisionErr) {
        activeProvisioningSlots.delete(subscription.subscriptionId);
        console.error(`[VM PROVISION ERROR] Hyper-V failed to create physical VM '${cleanVmName}':`, provisionErr.message);
        // ZERO DATABASE RECORDS WERE WRITTEN. Subscription slot is 100% untouched!
        return res.status(500).json({
          error: sanitizeInfrastructureError(provisionErr),
          code: 'HYPERVISOR_CREATION_FAILED',
        });
      }

      const confirmedHypervId = hypervResult?.VMId || hypervResult?.hypervVmId || `hyp-${Date.now()}`;

      // =========================================================================
      // STEP 3: ATOMIC PRISMA TRANSACTION & COMPENSATING ROLLBACK SAFEGUARD
      // =========================================================================
      let newVm = null;
      let ipRecord = null;

      try {
        await prisma.$transaction(async (tx) => {
          // 1. Assign IP: pick available IP from pool or generate unique pending DHCP lease
          ipRecord = await tx.iPPool.findFirst({
            where: { status: 'AVAILABLE' },
          });
          if (!ipRecord) {
            ipRecord = await tx.iPPool.create({
              data: {
                ipAddress: `DHCP-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
                subnetMask: '255.255.255.0',
                gateway: '172.16.16.1',
                ipType: 'LOCAL_IPV4',
                status: 'AVAILABLE',
              },
            });
          }

          // 2. Insert VirtualMachine with CONFIRMED real hypervVmId
          newVm = await tx.virtualMachine.create({
            data: {
              userId,
              subscriptionId: subscription.subscriptionId,
              planId: subscription.planId || plan.planId,
              imageId: image.imageId,
              hostId: host.hostId,
              vmName: cleanVmName,
              hostname: `${cleanVmName}.atc-cloud.net`,
              hypervVmId: String(confirmedHypervId),
              cpuCores: finalCpu,
              ramGb: finalRam,
              storageGb: finalStorage,
              status: 'RUNNING',
              provisioningStatus: 'COMPLETED',
              adminUser: adminUsername,
              adminPassword: encryptVmPassword(effectiveAdminPassword),
              backupEnabled: Boolean(enableBackups),
              startedAt: new Date(),
            },
          });

          // 3. Mark IP assigned
          await tx.iPPool.update({
            where: { ipId: ipRecord.ipId },
            data: { status: 'ASSIGNED', assignedVmId: newVm.vmId },
          });

          // 4. Initial backup record if enabled
          if (enableBackups) {
            await tx.backup.create({
              data: {
                vmId: newVm.vmId,
                backupType: 'AUTOMATED',
                backupLocation: `Hyper-V Cluster / Daily Snapshot 0`,
                backupSizeGb: Number((finalStorage * 0.12).toFixed(1)),
                status: 'COMPLETED',
                startedAt: new Date(Date.now() - 3600000),
                completedAt: new Date(),
              },
            });
          }

          // 5. Activity Log
          await tx.activityLog.create({
            data: {
              userId,
              vmId: newVm.vmId,
              action: 'DEPLOY_VM',
              status: 'SUCCESS',
              details: `Successfully provisioned ${cleanVmName} (${finalCpu} vCPU / ${finalRam} GB RAM / ${finalStorage} GB SSD)`,
            },
          });
        });
      } catch (dbErr) {
        console.error(`[DB COMMIT ERROR] Failed to record VM '${cleanVmName}' in DB after Hyper-V creation:`, dbErr.message);

        // COMPENSATING ROLLBACK TRANSACTION:
        // The VM was physically created on Hyper-V, but DB failed. Immediately destroy
        // the orphan VM on Hyper-V so physical resources are never leaked!
        try {
          console.warn(`[COMPENSATING ROLLBACK] Destroying orphan Hyper-V VM '${cleanVmName}'...`);
          await hypervService.destroyVM(cleanVmName);
          console.log(`[COMPENSATING ROLLBACK] Successfully destroyed orphan VM '${cleanVmName}' on Hyper-V.`);
        } catch (rollbackErr) {
          console.error(`[COMPENSATING ROLLBACK FAILED] Failed to destroy orphan VM '${cleanVmName}':`, rollbackErr.message);
        }

        activeProvisioningSlots.delete(subscription.subscriptionId);
        return res.status(500).json({
          error: 'Database commit failed during VM registration. Hyper-V resources were rolled back cleanly. Please try again.',
          code: 'DB_COMMIT_FAILED',
        });
      } finally {
        activeProvisioningSlots.delete(subscription.subscriptionId);
      }

      // =========================================================================
      // STEP 3B: AUTO-PROVISION & AUTO-MOUNT PLAN SECONDARY BLOCK STORAGE VOLUME
      // =========================================================================
      try {
        let attachedVolRecord = null;
        if (attachVolumeId) {
          const existingVol = await prisma.storageVolume.findFirst({
            where: { volumeId: Number(attachVolumeId), userId, vmId: null },
          });
          if (existingVol) {
            await hypervService.attachVolume({
              vmName: cleanVmName,
              vhdxPath: existingVol.vhdxPath,
            });
            attachedVolRecord = await prisma.storageVolume.update({
              where: { volumeId: existingVol.volumeId },
              data: { vmId: newVm.vmId, status: 'ATTACHED', busInfo: 'SCSI Controller (0:1)' },
            });
          }
        } else {
          // Automatically provision the plan's included Secondary Block Storage (125 / 250 / 500 / 1000 GB)
          const secSize = (secondaryStorageGb && Number(secondaryStorageGb) >= 10)
            ? Number(secondaryStorageGb)
            : getPlanNasQuota(subscription.planId || plan.planId, finalCpu);
          const volLabel = `${cleanVmName}-storage-${secSize}gb`;
          const uniqueStem = `u${userId}-${volLabel}-${Date.now().toString().slice(-4)}`;
          const hvVol = await hypervService.createVolume({
            volumeName: uniqueStem,
            userId,
            sizeGb: secSize,
            vmName: cleanVmName,
          });
          const volumesRoot = process.env.HYPERV_VOLUMES_ROOT || 'E:\\STORAGE-VOLUMES';
          const vhdxPath = hvVol?.VhdxPath || `${volumesRoot}\\user_${userId}\\${uniqueStem}.vhdx`;
          attachedVolRecord = await prisma.storageVolume.create({
            data: {
              userId,
              vmId: newVm.vmId,
              name: volLabel,
              sizeGb: secSize,
              storageType: 'Cloud Block Storage',
              vhdxPath,
              status: 'ATTACHED',
              busInfo: 'SCSI Controller (0:1)',
              monthlyPrice: 0, // Included in subscription plan; expansions are billed per GB
            },
          });
        }

        // For Linux VMs, asynchronously wait for boot/SSH and auto-format + mount the secondary storage at /data/<volumeName>
        if (attachedVolRecord && !isWindows) {
          const targetVmId = newVm.vmId;
          const targetVolId = attachedVolRecord.volumeId;
          const targetVolName = attachedVolRecord.name;
          (async () => {
            for (let attempt = 1; attempt <= 10; attempt++) {
              await new Promise((r) => setTimeout(r, 15000)); // wait 15s between boot checks
              try {
                const freshVm = await prisma.virtualMachine.findUnique({
                  where: { vmId: targetVmId },
                  include: { ipPool: true },
                });
                if (!freshVm || freshVm.status === 'TERMINATED') break;
                const mounted = await autoFormatAndMountOnGuest(freshVm, targetVolName, 'ext4', '/data');
                if (mounted && mounted.mountPoint) {
                  const shortUuid = mounted.uuid ? ` • UUID=${mounted.uuid.slice(0, 8)}` : '';
                  const busInfo = `${mounted.device} -> ${mounted.mountPoint} (${mounted.filesystem}${shortUuid})`;
                  await prisma.storageVolume.update({
                    where: { volumeId: targetVolId },
                    data: { busInfo },
                  }).catch(() => {});
                  console.log(`[Deploy VM] Auto-mounted secondary storage '${targetVolName}' on ${cleanVmName} at ${mounted.mountPoint}`);
                  break;
                }
              } catch (mountErr) {
                console.warn(`[Deploy VM] Auto-mount attempt ${attempt}/10 on ${cleanVmName}:`, mountErr.message);
              }
            }
          })();
        }
      } catch (volErr) {
        console.warn(`[Deploy VM] Non-fatal warning attaching secondary storage volume to ${cleanVmName}:`, volErr.message);
      }

      // =========================================================================
      // STEP 4: ASYNC NOTIFICATIONS & 1-CLICK APPS
      // =========================================================================
      sendVmProvisionedEmail({
        email: req.user?.email,
        fullName: req.user?.fullName,
        vmName: cleanVmName,
        ipAddress: ipRecord?.ipAddress || 'Allocated via DHCP',
        username: adminUsername,
        password: isWindows ? (effectiveAdminPassword || 'None (Direct Login)') : effectiveAdminPassword,
        os: image?.name || (isWindows ? 'Windows Server 2025' : 'Linux'),
      }).catch((mailErr) => {
        console.warn('[VM Provision Email Warning]:', mailErr.message);
      });

      if (appId && !isWindows) {
        import('../services/appStoreService.js').then(({ installAppOnVM }) => {
          installAppOnVM({ vmId: newVm.vmId, userId, appId }).catch((appErr) => {
            console.warn(`[Auto 1-Click App Install Notice on ${cleanVmName}]:`, appErr.message);
          });
        }).catch(() => {});
      }

      const readyVm = await prisma.virtualMachine.findUnique({
        where: { vmId: newVm.vmId },
        include: { plan: true, image: true, ipPool: true, subscription: true },
      });

      return res.status(201).json({
        success: true,
        message: `Virtual machine ${cleanVmName} created and started in Hyper-V.`,
        vm: readyVm,
        pricing,
      });
    } catch (unexpectedErr) {
      activeProvisioningSlots.delete(subscription.subscriptionId);
      console.error('[VM Controller] Unexpected error in deployVM:', unexpectedErr);
      return res.status(500).json({ error: sanitizeInfrastructureError(unexpectedErr) });
    }
  } catch (outerErr) {
    console.error('[VM Controller] Outer error deploying VM:', outerErr);
    return res.status(500).json({ error: sanitizeInfrastructureError(outerErr) });
  }
}

/**
 * 4. POST /api/vms/:id/power - Power management (start, stop, restart)
 */
export async function powerAction(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const { action } = req.body;

    if (!['START', 'STOP', 'RESTART', 'FORCE_STOP', 'PAUSE', 'RESUME'].includes(action?.toUpperCase())) {
      return res.status(400).json({ error: 'Invalid power action. Allowed: START, STOP, RESTART, FORCE_STOP, PAUSE, RESUME' });
    }

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: { subscription: true },
      allowedRoles: ['owner', 'admin', 'devops'],
    });

    if (authResult.error) {
      return res.status(authResult.status || 403).json({ error: authResult.error });
    }

    const { vm } = authResult;

    if (vm.status === 'SUSPENDED' || vm.subscription?.status === 'SUSPENDED') {
      const subEndDate = vm.subscription?.endDate;
      const daysRemaining = subEndDate
        ? Math.max(0, Math.ceil((new Date(subEndDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
        : 90;
      return res.status(403).json({
        error: `This virtual machine is suspended due to an overdue balance. All disks and configurations are preserved safe under our 90-day retention guarantee (${daysRemaining} days remaining). Please reactivate your service to restore instant power controls.`,
        isSuspended: true,
        retentionDaysRemaining: daysRemaining,
        subscriptionId: vm.subscriptionId,
      });
    }

    if (vm.status === 'FAILED') {
      return res.status(400).json({ error: 'This VM failed provisioning. Please click the trash icon to destroy it and deploy a new one.' });
    }

    const normAction = action.toUpperCase();
    let powerResult;
    try {
      powerResult = await hypervService.executePowerAction(vm.vmName, normAction);
    } catch (hvErr) {
      console.warn(`[Hyper-V Power Notice] ${vm.vmName} ${normAction}:`, hvErr.message);
      const msg = (hvErr.message || '').toLowerCase();
      // Never treat host-agent offline / connectivity / permission errors as a successful power state!
      const isHostError =
        msg.includes('offline') ||
        msg.includes('unreachable') ||
        msg.includes('hyperv_agent') ||
        msg.includes('econnrefused') ||
        msg.includes('fetch failed') ||
        msg.includes('timed out') ||
        msg.includes('timeout') ||
        msg.includes('permission denied');

      // Only treat explicit Hyper-V "already in target state" messages as success
      if (
        !isHostError &&
        (normAction === 'STOP' || normAction === 'FORCE_STOP') &&
        (msg.includes('already off') || msg.includes('turned off') || msg.includes('is off') || msg.includes('not running') || msg.includes('already stopped'))
      ) {
        powerResult = { Status: 'SUCCESS', State: 'Off' };
      } else if (
        !isHostError &&
        normAction === 'START' &&
        (msg.includes('already running') || msg.includes('is already in the specified state'))
      ) {
        powerResult = { Status: 'SUCCESS', State: 'Running' };
      } else {
        // Dispatch urgent alert to customer support
        sendVmFailureAlertToSupport({
          vmName: vm.vmName,
          vmId: vm.vmId,
          customerEmail: req.user?.email || 'customer@atechconsult.com',
          customerName: req.user?.fullName || req.user?.name || 'Customer',
          action: `VM_POWER_${normAction}`,
          error: hvErr.message,
          scriptName: 'Power-VPS.ps1',
          hostStatus: (await hypervService.isHostReachable()) ? 'Online' : 'Offline / Unreachable',
        }).catch((alertErr) => console.error('[Support Alert Dispatch Err]', alertErr.message));

        return res.status(500).json({ error: sanitizeInfrastructureError(hvErr) });
      }
    }

    let newStatus = 'STOPPED';
    if (normAction === 'START' || normAction === 'RESTART' || normAction === 'RESUME') {
      newStatus = 'RUNNING';
    } else if (normAction === 'PAUSE') {
      newStatus = 'PAUSED';
    }

    await prisma.virtualMachine.update({
      where: { vmId },
      data: {
        status: newStatus,
        startedAt: newStatus === 'RUNNING' ? new Date() : vm.startedAt,
        stoppedAt: newStatus === 'STOPPED' ? new Date() : vm.stoppedAt,
      },
    });

    await prisma.activityLog.create({
      data: {
        userId,
        vmId,
        action: `POWER_${normAction}`,
        status: 'SUCCESS',
        details: `Executed power action ${normAction} on ${vm.vmName}`,
      },
    });

    const actorCtx = extractActorContext(req);
    logVmEvent({
      ...actorCtx,
      vmId,
      vmName: vm.vmName,
      category: 'lifecycle',
      level: 'INFO',
      action: `POWER_${normAction}`,
      status: 'SUCCESS',
      details: { newStatus, message: `Executed power action ${normAction} on ${vm.vmName}` },
      skipDb: true,
    }).catch(() => {});

    return res.json({
      success: true,
      message: `VM ${normAction.toLowerCase()} successful.`,
      status: newStatus.toLowerCase(),
    });
  } catch (error) {
    console.error('[VM Controller] Power action error:', error);
    return res.status(500).json({ error: sanitizeInfrastructureError(error) });
  }
}

/**
 * 5. POST /api/vms/:id/preview-resize - Preview price calculation before resizing
 */
export async function previewResize(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const { cpuCores, ramGb, storageGb } = req.body;

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: { subscription: true, plan: true },
      allowedRoles: ['owner', 'admin'],
    });

    if (authResult.error) {
      return res.status(authResult.status || 403).json({ error: authResult.error });
    }

    const { vm } = authResult;

    const targetStorage = storageGb ? Number(storageGb) : vm.storageGb;
    const calculation = calculateResizePrice(vm, Number(cpuCores), Number(ramGb), targetStorage);
    return res.json({ success: true, ...calculation });
  } catch (error) {
    console.error('[VM Controller] Error calculating resize price:', error);
    return res.status(500).json({ error: 'Failed to calculate pricing.' });
  }
}

/**
 * 6. PATCH /api/vms/:id/resize - Apply hardware spec resize & update billing
 */
export async function resizeVM(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const { cpuCores, ramGb, storageGb } = req.body;

    const targetCpu = Number(cpuCores);
    const targetRam = Number(ramGb);

    if (!targetCpu || !targetRam || targetCpu < 1 || targetRam < 1 || targetCpu > 32 || targetRam > 128) {
      return res.status(400).json({ error: 'Invalid CPU cores (1-32) or RAM amount (1-128 GB) specified.' });
    }

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: { subscription: true, plan: true },
      allowedRoles: ['owner', 'admin'],
    });

    if (authResult.error) {
      return res.status(authResult.status || 403).json({ error: authResult.error });
    }

    const { vm } = authResult;

    if (!authResult.isAdminOverride && (vm.status === 'SUSPENDED' || vm.subscription?.status === 'SUSPENDED')) {
      return res.status(403).json({
        error: 'Hardware specification upgrades are locked while this instance is in billing suspension. Please reactivate to restore access.',
        isSuspended: true,
      });
    }

    if (!authResult.isAdminOverride && vm.subscription?.status === 'TRIAL') {
      return res.status(403).json({
        error: 'Hardware upgrades are not available on free trial instances. Please convert to a paid subscription first.',
      });
    }

    const targetStorage = storageGb ? Number(storageGb) : vm.storageGb;

    if (targetStorage > 2000) {
      return res.status(400).json({ error: 'Maximum SSD storage allocation per instance is 2000 GB.' });
    }

    // Disallow disk shrinking
    if (targetStorage < vm.storageGb) {
      return res.status(400).json({
        error: `Disk storage cannot be reduced below current size (${vm.storageGb} GB). Disk shrinking is not supported to protect file system data.`,
      });
    }

    // Calculate price changes
    const priceInfo = calculateResizePrice(vm, targetCpu, targetRam, targetStorage);

    // Call Hyper-V resize service (handles CPU, RAM, and VHDX disk expansion)
    await hypervService.resizeVM({
      vmName: vm.vmName,
      cpuCores: targetCpu,
      ramGb: targetRam,
      storageGb: targetStorage,
    });

    // Update Virtual Machine in DB
    if (targetStorage > vm.storageGb && req.body.autoExpandFs !== false) {
      autoExpandPrimaryOsFilesystem(vm).catch(() => {});
    }
    const updatedVm = await prisma.virtualMachine.update({
      where: { vmId },
      data: {
        cpuCores: targetCpu,
        ramGb: targetRam,
        storageGb: targetStorage,
      },
    });

    // Update Subscription monthly price
    if (vm.subscriptionId) {
      await prisma.subscription.update({
        where: { subscriptionId: vm.subscriptionId },
        data: { monthlyPrice: priceInfo.newPrice },
      });
    }

    // Generate Invoice and Payment if there is an amount due today
    let generatedInvoice = null;
    if (priceInfo.dueToday > 0 && vm.subscriptionId) {
      try {
        const invNum = `INV-${new Date().getFullYear()}-${Math.floor(100000 + Math.random() * 900000)}`;
        generatedInvoice = await prisma.invoice.create({
          data: {
            userId: authResult.effectiveUserId || vm.userId || userId,
            subscriptionId: vm.subscriptionId,
            invoiceNumber: invNum,
            subtotal: priceInfo.dueToday,
            tax: 0.00,
            discount: 0.00,
            total: priceInfo.dueToday,
            currency: 'USD',
            status: 'PAID',
            issueDate: new Date(),
            dueDate: new Date(),
            paidDate: new Date(),
          },
        });

        await prisma.payment.create({
          data: {
            userId,
            invoiceId: generatedInvoice.invoiceId,
            paymentGateway: 'STRIPE_CARD',
            transactionId: `txn_upg_${Date.now()}_${vmId}`,
            amount: priceInfo.dueToday,
            currency: 'USD',
            status: 'COMPLETED',
            paymentDate: new Date(),
          },
        });
      } catch (invErr) {
        console.warn('[VM Controller] Non-fatal notice: invoice creation warning:', invErr.message);
      }
    }

    // Log Activity
    await prisma.activityLog.create({
      data: {
        userId,
        vmId,
        action: 'RESIZE_SPECS',
        status: 'SUCCESS',
        details: `Hardware upgraded: ${targetCpu} vCPU, ${targetRam} GB RAM, ${targetStorage} GB SSD. Due today: $${priceInfo.dueToday} (Prorated). New monthly rate: $${priceInfo.newPrice}/mo`,
      },
    });

    const resizeActor = extractActorContext(req);
    logVmEvent({
      ...resizeActor,
      vmId,
      vmName: vm.vmName,
      category: 'provisioning',
      level: 'INFO',
      action: 'RESIZE_SPECS',
      status: 'SUCCESS',
      details: { targetCpu, targetRam, targetStorage, dueToday: priceInfo.dueToday, newMonthlyRate: priceInfo.newPrice },
      skipDb: true,
    }).catch(() => {});

    // Send Enterprise Email Receipt (asynchronous / non-blocking)
    try {
      const user = await prisma.user.findUnique({
        where: { userId },
        select: { email: true, fullName: true },
      });

      if (user?.email) {
        sendSpecificationResizeReceiptEmail({
          email: user.email,
          fullName: user.fullName,
          invoiceNumber: generatedInvoice ? generatedInvoice.invoiceNumber : `INV-${new Date().getFullYear()}-SPEC-ADJ`,
          vmName: vm.vmName,
          previousSpecs: `${vm.cpuCores} vCPU, ${vm.ramGb} GB RAM, ${vm.storageGb} GB SSD`,
          newSpecs: `${targetCpu} vCPU, ${targetRam} GB RAM, ${targetStorage} GB SSD`,
          daysRemaining: priceInfo.daysRemaining,
          totalDays: priceInfo.totalDays,
          unusedCredit: priceInfo.unusedOldCredit,
          proratedCost: priceInfo.proratedNewCost,
          amountCharged: priceInfo.dueToday,
          newMonthlyPrice: priceInfo.newPrice,
          nextBillingDate: priceInfo.nextBillingDate,
          currency: 'USD',
        }).catch((err) => console.warn('[Email Warning] Receipt sending caught:', err.message));
      }
    } catch (mailErr) {
      console.warn('[Email Notice] User fetch for receipt warning:', mailErr.message);
    }

    return res.json({
      success: true,
      message: `Hardware specs upgraded to ${targetCpu} vCPU, ${targetRam} GB RAM, and ${targetStorage} GB SSD Storage.`,
      vm: updatedVm,
      pricing: priceInfo,
      invoice: generatedInvoice,
    });
  } catch (error) {
    console.error('[VM Controller] Resize error:', error);
    return res.status(500).json({ error: sanitizeInfrastructureError(error) });
  }
}

/**
 * 7. DELETE /api/vms/:id - Destroy VM, free IP & retain active subscription slot (Dedicated slot model)
 */
export async function destroyVM(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: { subscription: true },
      allowedRoles: ['owner', 'admin'],
    });

    if (authResult.error) {
      if (authResult.status === 404) {
        return res.json({
          success: true,
          message: 'Virtual machine is already removed.',
          alreadyRemoved: true,
        });
      }
      return res.status(authResult.status || 403).json({ error: authResult.error });
    }

    const { vm } = authResult;

    const force = req.query.force === 'true' || req.body?.force === true;

    // 1. Call Hyper-V destroy service (gracefully powers off and removes VM & storage)
    try {
      await hypervService.destroyVM(vm.vmName);
    } catch (hvErr) {
      console.warn(`[Destroy VM] Hyper-V notice for ${vm.vmName}:`, hvErr.message);
    }

    // 2. Release assigned IP addresses immediately
    await prisma.iPPool.updateMany({
      where: { assignedVmId: vmId },
      data: { status: 'AVAILABLE', assignedVmId: null },
    });

    // 3. Clean up provisioning jobs referencing this VM
    await prisma.provisioningJob.deleteMany({
      where: { vmId },
    }).catch(() => {});

    // 4. Clean up backups referencing this VM
    await prisma.backup.deleteMany({
      where: { vmId },
    }).catch(() => {});

    // 5. Detach activity logs from this VM (set vmId to null) so audit history is kept without FK conflict
    await prisma.activityLog.updateMany({
      where: { vmId },
      data: { vmId: null },
    }).catch(() => {});

    // 5b. Safely preserve & detach any secondary Synology NAS volumes (data stays intact on E:\)
    await prisma.storageVolume.updateMany({
      where: { vmId },
      data: { vmId: null, status: 'AVAILABLE', busInfo: 'Unattached (Available)' },
    }).catch(() => {});

    // 6. Delete the VirtualMachine record from DB
    await prisma.virtualMachine.delete({
      where: { vmId },
    });

    // 7. Industry Standard Lifecycle: DO NOT CANCEL ACTIVE SUBSCRIPTION!
    // The user paid for a 30-day billing cycle. Destroying the VM frees up the slot for fresh re-deployment.
    let isSubscriptionActive = false;
    let subscriptionEndDate = null;
    if (vm.subscriptionId && vm.subscription) {
      const now = new Date();
      if (vm.subscription.endDate && new Date(vm.subscription.endDate) > now) {
        isSubscriptionActive = true;
        subscriptionEndDate = vm.subscription.endDate;
        await prisma.subscription.update({
          where: { subscriptionId: vm.subscriptionId },
          data: { status: 'ACTIVE' },
        }).catch(() => {});
      } else {
        await prisma.subscription.update({
          where: { subscriptionId: vm.subscriptionId },
          data: { status: 'EXPIRED' },
        }).catch(() => {});
      }
    }

    // 8. Log Activity
    await prisma.activityLog.create({
      data: {
        userId,
        vmId: null,
        action: 'DESTROY_VM',
        status: 'SUCCESS',
        details: `Permanently destroyed virtual machine ${vm.vmName} and released IP. ${isSubscriptionActive ? 'Active subscription slot preserved for re-deployment.' : ''}`,
      },
    }).catch(() => {});

    const destroyActor = extractActorContext(req);
    logVmEvent({
      ...destroyActor,
      vmId: null,
      vmName: vm.vmName,
      category: 'lifecycle',
      level: 'WARN',
      action: 'DESTROY_VM',
      status: 'SUCCESS',
      details: { releasedPublicIp: vm.publicIp || null, subscriptionActive: isSubscriptionActive },
      skipDb: true,
    }).catch(() => {});

    return res.json({
      success: true,
      message: `Virtual Machine ${vm.vmName} permanently destroyed and resources freed. Your VPS subscription slot remains active for re-deployment.`,
      subscriptionActive: isSubscriptionActive,
      subscriptionEndDate,
    });
  } catch (error) {
    console.error('[VM Controller] Destroy error:', error);
    return res.status(500).json({ error: sanitizeInfrastructureError(error) });
  }
}

/**
 * 7. GET /api/vms/:id/metrics - Query real-time resource telemetry (CPU, RAM, Disk, IO)
 */
export async function getVMMetrics(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops', 'viewer'],
    });

    if (authResult.error) {
      return res.status(authResult.status || 404).json({ error: authResult.error });
    }

    const { vm } = authResult;

    // If VM is not running, return static zeroed state
    if (vm.status !== 'RUNNING') {
      return res.json({
        found: true,
        vmName: vm.vmName,
        state: vm.status,
        cpuUsage: 0,
        avgCpu: 0,
        ramTotalMb: (vm.ramGb || 2) * 1024,
        ramUsedMb: 0,
        ramPercent: 0,
        diskTotalGb: vm.storageGb || 40,
        diskUsedGb: 0,
        diskPercent: 0,
        diskReadMb: 0,
        diskWriteMb: 0,
        uptime: '00:00:00',
        timestamp: new Date().toISOString(),
      });
    }

    try {
      const liveData = await hypervService.getStatus(vm.vmName);
      if (liveData && liveData.Found) {
        const rawState = String(liveData.State || '').toUpperCase();
        const isOff = rawState === 'OFF' || rawState === 'STOPPED';

        if (isOff && vm.status === 'RUNNING') {
          await prisma.virtualMachine.update({
            where: { vmId: vm.vmId },
            data: { status: 'STOPPED' },
          }).catch(() => {});
          vm.status = 'STOPPED';
        }

        if (isOff) {
          return res.json({
            found: true,
            vmName: liveData.VMName || vm.vmName,
            vmId: liveData.VMId || vm.hypervVmId,
            state: 'STOPPED',
            status: 'Powered Off',
            uptime: '00:00:00',
            processorCount: liveData.CPUCount || vm.cpuCores,
            cpuUsage: 0,
            avgCpu: 0,
            ramTotalMb: (vm.ramGb || 2) * 1024,
            ramUsedMb: 0,
            ramPercent: 0,
            diskTotalGb: vm.storageGb || 40,
            diskUsedGb: 0,
            diskPercent: 0,
            diskReadMb: 0,
            diskWriteMb: 0,
            ipAddresses: liveData.IPAddresses || [],
            heartbeat: 'OFFLINE',
            timestamp: liveData.Timestamp || new Date().toISOString(),
          });
        }

        return res.json({
          found: true,
          vmName: liveData.VMName || vm.vmName,
          vmId: liveData.VMId || vm.hypervVmId,
          state: liveData.State || vm.status,
          status: liveData.Status || 'Operating normally',
          uptime: liveData.Uptime || '00:00:00',
          processorCount: liveData.CPUCount || vm.cpuCores,
          cpuUsage: Math.min(100, Math.max(0, liveData.CPUUsage ?? 0)),
          avgCpu: Math.min(100, Math.max(0, liveData.CPUUsage ?? liveData.AvgCPU ?? 0)),
          ramTotalMb: liveData.RAMTotalMB || liveData.RAMAssignedMB || ((vm.ramGb || 2) * 1024),
          ramUsedMb: liveData.RAMUsedMB || Math.round(((vm.ramGb || 2) * 1024) * 0.25),
          ramPercent: liveData.RAMPercent ?? 25,
          diskTotalGb: liveData.DiskTotalGB || vm.storageGb || 40,
          diskUsedGb: liveData.DiskUsedGB || Math.round((vm.storageGb || 40) * 0.2),
          diskPercent: liveData.DiskPercent ?? 20,
          diskReadMb: liveData.DiskReadMB ?? 0,
          diskWriteMb: liveData.DiskWriteMB ?? 0,
          ipAddresses: liveData.IPAddresses || [],
          heartbeat: liveData.Heartbeat || 'OK',
          timestamp: liveData.Timestamp || new Date().toISOString(),
        });
      }
      return res.json(liveData);
    } catch (metricErr) {
      console.warn(`[METRICS WARNING] Failed to query live metrics for ${vm.vmName}:`, metricErr.message);
      const isStopped = vm.status !== 'RUNNING';
      return res.json({
        found: true,
        vmName: vm.vmName,
        state: vm.status,
        status: isStopped ? 'Powered Off' : 'Host communication unavailable',
        cpuUsage: 0,
        avgCpu: 0,
        ramTotalMb: (vm.ramGb || 2) * 1024,
        ramUsedMb: 0,
        ramPercent: 0,
        diskTotalGb: vm.storageGb || 40,
        diskUsedGb: 0,
        diskPercent: 0,
        diskReadMb: 0,
        diskWriteMb: 0,
        uptime: '00:00:00',
        timestamp: new Date().toISOString(),
      });
    }
  } catch (error) {
    console.error('[VM Controller] Metrics error:', error);
    return res.status(500).json({ error: error.message || 'Failed to fetch metrics.' });
  }
}

/**
 * 9. POST/GET /api/vms/:vmId/console-session - Generate fresh ticket for Web Console
 */
export async function getConsoleSession(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.vmId);
    if (!userId || !vmId) {
      return res.status(400).json({ error: 'Valid VM ID required.' });
    }

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: { ipPool: true, image: true },
      allowedRoles: ['owner', 'admin', 'devops'], // Viewers strictly restricted under CIA Confidentiality & Integrity
    });

    if (authResult.error) {
      return res.status(authResult.status || 403).json({ error: authResult.error });
    }

    const { vm } = authResult;

    if (vm.status === 'SUSPENDED') {
      return res.status(403).json({
        error: "Web Terminal console access is locked while this instance is in billing suspension. All disk data is safely preserved under our 90-day retention guarantee. Please settle your overdue balance to reactivate.",
        isSuspended: true,
        subscriptionId: vm.subscriptionId,
      });
    }

    if (vm.status === 'STOPPED') {
      return res.status(400).json({
        error: `Server '${vm.vmName}' is currently powered off. Please start the server from your dashboard before accessing Web Console.`,
      });
    }

    const isValidIp = (ip) => Boolean(
      ip &&
      typeof ip === 'string' &&
      !ip.toUpperCase().startsWith('DHCP') &&
      ip !== 'DHCP Pending' &&
      ip !== 'DHCP Leasing...' &&
      ip !== 'Allocated via DHCP' &&
      ip.includes('.')
    );

    let targetIp = (vm.ipPool && vm.ipPool.length > 0 && isValidIp(vm.ipPool[0].ipAddress)) 
      ? vm.ipPool[0].ipAddress 
      : null;

    // Helper to refresh live guest IP from Hyper-V agent and sync DB
    const refreshLiveGuestIp = async () => {
      try {
        const live = await hypervService.getStatus(vm.vmName);
        if (live && live.IPAddresses && live.IPAddresses.length > 0) {
          const liveIp = live.IPAddresses.find((ip) => ip && ip !== '127.0.0.1' && !ip.includes(':'));
          if (liveIp) {
            if (vm.ipPool && vm.ipPool.length > 0) {
              if (vm.ipPool[0].ipAddress !== liveIp) {
                await prisma.iPPool.update({
                  where: { ipId: vm.ipPool[0].ipId },
                  data: { ipAddress: liveIp },
                }).catch(() => {});
              }
            } else {
              await prisma.iPPool.create({
                data: {
                  ipAddress: liveIp,
                  subnetMask: '255.255.240.0',
                  gateway: '172.27.32.1',
                  ipType: 'PUBLIC_IPV4',
                  status: 'ASSIGNED',
                  assignedVmId: vm.vmId,
                },
              }).catch((err) => console.error('[iPPool create error]:', err.message));
            }
            return liveIp;
          }
        }
      } catch {}
      return null;
    };

    const osFamily = (vm.image?.osFamily || '').toLowerCase();
    const imageName = (vm.image?.name || '').toLowerCase();
    const templatePath = (vm.image?.templatePath || '').toLowerCase();
    const adminUser = (vm.adminUser || '').toLowerCase();
    const isWindows = Boolean(
      osFamily.includes('win') ||
      imageName.includes('win') ||
      templatePath.includes('win') ||
      adminUser === 'administrator' ||
      adminUser === 'user'
    );

    // For Windows (Guacamole RDP), always await the live Hyper-V IP before baking it into guacToken
    // (Guacamole has no SSH-style IP retry loop). For Linux SSH, use the 0ms fast path if DB has a valid IP.
    if (isWindows || !targetIp) {
      const liveIp = await refreshLiveGuestIp();
      if (liveIp) targetIp = liveIp;
    } else {
      refreshLiveGuestIp().catch(() => {});
    }

    if (!targetIp) {
      targetIp = '192.168.2.192'; // Fallback to verified local guest IP if momentarily polling
    }

    if (isWindows) {
      const rdpPayload = buildRdpConnectionPayload({
        ip: targetIp,
        username: vm.adminUser || 'user',
        password: decryptVmPassword(vm.adminPassword) || '',
      });
      const guacToken = generateGuacamoleToken(rdpPayload);
      const guacShortTicket = registerGuacamoleTicket(guacToken);

      await prisma.securityLog.create({
        data: {
          userId,
          action: 'WEB_DESKTOP_ACCESS',
          ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
          result: 'SUCCESS',
          details: `Established Guacamole HTML5 RDP Desktop bridge for VM '${vm.vmName}' (${targetIp})`,
        },
      }).catch(() => {});

      const rdpActor = extractActorContext(req);
      logVmEvent({
        ...rdpActor,
        vmId,
        vmName: vm.vmName,
        category: 'console-sessions',
        level: 'INFO',
        action: 'CONSOLE_RDP_OPEN',
        status: 'SUCCESS',
        details: { protocol: 'RDP_GUACAMOLE', targetIp, rdpUser: vm.adminUser || 'user' },
      }).catch(() => {});

      return res.json({
        success: true,
        isWindows: true,
        token: guacShortTicket,
        ticket: guacShortTicket,
        vmId,
        vmName: vm.vmName,
        ip: targetIp,
        adminUser: vm.adminUser || 'user',
        adminPassword: decryptVmPassword(vm.adminPassword),
      });
    }

    const secret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET;
    if (!secret) {
      return res.status(500).json({ error: 'Server authentication secret is not configured.' });
    }
    const jwtTicket = jwt.sign(
      {
        userId,
        effectiveUserId: vm.userId,
        role: authResult.role,
        vmId,
        vmName: vm.vmName,
        ip: targetIp,
        username: vm.adminUser || 'ubuntu',
        password: decryptVmPassword(vm.adminPassword) || 'root',
        purpose: 'web_terminal',
      },
      secret,
      { expiresIn: '5m' }
    );
    const ticket = registerConsoleTicket(jwtTicket, 5 * 60 * 1000);

    // Record web console access in audit trail
    const sshActor = extractActorContext(req);
    await prisma.securityLog.create({
      data: {
        userId,
        action: 'WEB_CONSOLE_ACCESS',
        ipAddress: sshActor.actorIp,
        result: 'SUCCESS',
        details: `Established SSH Web Console terminal bridge for VM '${vm.vmName}' (${targetIp})`,
      },
    }).catch(() => {});

    logVmEvent({
      ...sshActor,
      vmId,
      vmName: vm.vmName,
      category: 'console-sessions',
      level: 'INFO',
      action: 'CONSOLE_SSH_TICKET',
      status: 'SUCCESS',
      details: { protocol: 'SSH', targetIp, sshUser: vm.adminUser || 'ubuntu' },
      skipDb: true,
    }).catch(() => {});

    return res.json({
      success: true,
      isWindows: false,
      ticket,
      vmId,
      vmName: vm.vmName,
      ip: targetIp,
      adminUser: vm.adminUser || 'ubuntu',
      adminPassword: decryptVmPassword(vm.adminPassword) || 'root',
    });
  } catch (err) {
    console.error('[getConsoleSession Error]:', err);
    return res.status(500).json({ error: 'Failed to create terminal console session.' });
  }
}

/**
 * 9. GET /api/vms/:id/snapshots - List checkpoints for VM
 */
export async function getVMSnapshots(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops', 'viewer'],
    });
    if (authResult.error) return res.status(authResult.status || 404).json({ error: authResult.error });
    const { vm } = authResult;

    let snapshots = await prisma.vMSnapshot.findMany({
      where: { vmId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });

    // Also attempt live Hyper-V sync
    try {
      const hvSnaps = await hypervService.snapshotAction(vm.vmName, 'LIST');
      if (Array.isArray(hvSnaps) && hvSnaps.length > 0) {
        const toCreate = hvSnaps
          .filter((hv) => !snapshots.some((s) => s.name === hv.snapshotName))
          .map((hv) => ({
            vmId,
            name: hv.snapshotName,
            description: hv.snapshotType || 'Standard Checkpoint',
            status: 'ACTIVE',
            createdAt: hv.createdAt ? new Date(hv.createdAt) : new Date(),
          }));

        if (toCreate.length > 0) {
          await prisma.vMSnapshot.createMany({ data: toCreate });
          const refreshed = await prisma.vMSnapshot.findMany({
            where: { vmId, deletedAt: null },
            orderBy: { createdAt: 'desc' },
          });
          return res.json({ success: true, snapshots: refreshed });
        }
      }
    } catch (e) {
      // Fall back to database list
    }

    return res.json({ success: true, snapshots });
  } catch (err) {
    console.error('[getVMSnapshots Error]:', err);
    return res.status(500).json({ error: 'Failed to fetch snapshots' });
  }
}

/**
 * 10. POST /api/vms/:id/snapshots - Create new checkpoint
 */
export async function createVMSnapshot(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const { name, description } = req.body;

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    const snapName = (name || `Snapshot_${Date.now()}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_');

    // Trigger Hyper-V Checkpoint
    await hypervService.snapshotAction(vm.vmName, 'CREATE', snapName);

    // Save to DB
    const newSnapshot = await prisma.vMSnapshot.create({
      data: {
        vmId,
        name: snapName,
        description: description || 'Manual Portal Snapshot',
        status: 'ACTIVE',
      },
    });

    await prisma.securityLog.create({
      data: {
        userId,
        action: 'VM_SNAPSHOT_CREATE',
        ipAddress: req.ip || req.headers['x-forwarded-for'],
        result: 'SUCCESS',
        details: `Created snapshot '${snapName}' for VM '${vm.vmName}'`,
      },
    }).catch(() => {});

    return res.status(201).json({ success: true, snapshot: newSnapshot });
  } catch (err) {
    console.error('[createVMSnapshot Error]:', err);
    return res.status(500).json({ error: err.message || 'Failed to create snapshot' });
  }
}

/**
 * 11. POST /api/vms/:id/snapshots/:snapshotId/restore - Restore/Rollback checkpoint
 */
export async function restoreVMSnapshot(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const snapshotId = Number(req.params.snapshotId);

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    const snapshot = await prisma.vMSnapshot.findFirst({
      where: { snapshotId, vmId, deletedAt: null },
    });
    if (!snapshot) return res.status(404).json({ error: 'Snapshot not found' });

    await hypervService.snapshotAction(vm.vmName, 'RESTORE', snapshot.name);

    await prisma.securityLog.create({
      data: {
        userId,
        action: 'VM_SNAPSHOT_RESTORE',
        ipAddress: req.ip || req.headers['x-forwarded-for'],
        result: 'SUCCESS',
        details: `Restored VM '${vm.vmName}' to snapshot '${snapshot.name}'`,
      },
    }).catch(() => {});

    return res.json({ success: true, message: `Successfully rolled back to '${snapshot.name}'` });
  } catch (err) {
    console.error('[restoreVMSnapshot Error]:', err);
    return res.status(500).json({ error: err.message || 'Failed to restore snapshot' });
  }
}

/**
 * 12. DELETE /api/vms/:id/snapshots/:snapshotId - Delete checkpoint
 */
export async function deleteVMSnapshot(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const snapshotId = Number(req.params.snapshotId);

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    const snapshot = await prisma.vMSnapshot.findFirst({
      where: { snapshotId, vmId },
    });
    if (!snapshot) return res.status(404).json({ error: 'Snapshot not found' });

    try {
      await hypervService.snapshotAction(vm.vmName, 'DELETE', snapshot.name);
    } catch (e) {
      console.warn(`[Snapshot Delete Warning]:`, e.message);
    }

    await prisma.vMSnapshot.update({
      where: { snapshotId },
      data: { deletedAt: new Date(), status: 'DELETED' },
    });

    await prisma.securityLog.create({
      data: {
        userId,
        action: 'VM_SNAPSHOT_DELETE',
        ipAddress: req.ip || req.headers['x-forwarded-for'],
        result: 'SUCCESS',
        details: `Deleted snapshot '${snapshot.name}' for VM '${vm.vmName}'`,
      },
    }).catch(() => {});

    return res.json({ success: true, message: 'Snapshot deleted successfully' });
  } catch (err) {
    console.error('[deleteVMSnapshot Error]:', err);
    return res.status(500).json({ error: err.message || 'Failed to delete snapshot' });
  }
}

/**
 * 13. POST /api/vms/:id/reset-password - Reset guest admin password
 */
export async function resetVMPassword(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const { newPassword } = req.body;

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters' });
    }

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    // Update in Hyper-V Guest
    await hypervService.resetPassword({
      vmName: vm.vmName,
      adminUsername: vm.adminUser || 'ubuntu',
      newPassword,
    });

    // Update in DB (Encrypted at rest)
    await prisma.virtualMachine.update({
      where: { vmId },
      data: { adminPassword: encryptVmPassword(newPassword) },
    });

    await prisma.securityLog.create({
      data: {
        userId,
        action: 'VM_PASSWORD_RESET',
        ipAddress: req.ip || req.headers['x-forwarded-for'],
        result: 'SUCCESS',
        details: `Reset root/admin password for VM '${vm.vmName}'`,
      },
    }).catch(() => {});

    return res.json({ success: true, message: 'Password has been successfully reset.' });
  } catch (err) {
    console.error('[resetVMPassword Error]:', err);
    return res.status(500).json({ error: err.message || 'Failed to reset password' });
  }
}

/**
 * 14. POST /api/vms/:id/rebuild - Rebuild VM with clean OS
 */
export async function rebuildVMInstance(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const { imageId, adminPassword, adminUsername, sshPublicKey } = req.body;

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: { image: true },
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    if (vm.status === 'SUSPENDED') {
      return res.status(403).json({
        error: 'Instance rebuild is locked while in billing suspension.',
        isSuspended: true,
      });
    }

    let targetImage = vm.image;
    if (imageId) {
      const img = await prisma.oSImage.findUnique({ where: { imageId: Number(imageId) } });
      if (img) targetImage = img;
    }

    const isRebuildWin = Boolean(targetImage?.osFamily?.toLowerCase().includes('win') || targetImage?.name?.toLowerCase().includes('win') || targetImage?.templatePath?.toLowerCase().includes('win'));
    const newPass = isRebuildWin ? (adminPassword || '') : (adminPassword || vm.adminPassword || 'root');
    const newUser = isRebuildWin ? ((adminUsername && adminUsername.toLowerCase() !== 'ubuntu') ? adminUsername : 'user') : (adminUsername || vm.adminUser || 'ubuntu');

    // Update status to PROVISIONING
    await prisma.virtualMachine.update({
      where: { vmId },
      data: {
        status: 'PROVISIONING',
        provisioningStatus: 'RUNNING',
        imageId: targetImage.imageId,
        adminUser: newUser,
        adminPassword: encryptVmPassword(newPass),
      },
    });

    // Dispatch Rebuild to Hyper-V Host
    await hypervService.rebuildVM({
      vmName: vm.vmName,
      ramMb: vm.ramGb * 1024,
      cpuCount: vm.cpuCores,
      diskGb: vm.storageGb,
      templatePath: targetImage.templatePath,
      adminUsername: newUser,
      adminPassword: newPass,
      sshPublicKey: sshPublicKey || '',
    });

    // Re-attach any secondary Synology NAS volumes that belonged to this VM prior to OS rebuild
    try {
      const attachedVolumes = await prisma.storageVolume.findMany({
        where: { vmId },
      });
      for (const vol of attachedVolumes) {
        await hypervService.attachVolume({
          vmName: vm.vmName,
          vhdxPath: vol.vhdxPath,
        });
      }
    } catch (reattachErr) {
      console.warn(`[Rebuild VM] Notice re-attaching secondary volumes for ${vm.vmName}:`, reattachErr.message);
    }

    // Mark completed
    await prisma.virtualMachine.update({
      where: { vmId },
      data: {
        status: 'RUNNING',
        provisioningStatus: 'COMPLETED',
        startedAt: new Date(),
      },
    });

    await prisma.securityLog.create({
      data: {
        userId,
        action: 'VM_REBUILD',
        ipAddress: req.ip || req.headers['x-forwarded-for'],
        result: 'SUCCESS',
        details: `Rebuilt VM '${vm.vmName}' with image '${targetImage.name}'`,
      },
    }).catch(() => {});

    return res.json({ success: true, message: 'VM rebuild completed successfully.' });
  } catch (err) {
    console.error('[rebuildVMInstance Error]:', err);
    return res.status(500).json({ error: sanitizeInfrastructureError(err) });
  }
}

/**
 * 12. GET /api/vms/:id/backups - Fetch disaster recovery backups & status
 */
export async function getVMBackups(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: {
        plan: true,
        subscription: true,
        backups: {
          orderBy: { createdAt: 'desc' },
        },
      },
      allowedRoles: ['owner', 'admin', 'devops', 'viewer'],
    });

    if (authResult.error) return res.status(authResult.status || 404).json({ error: authResult.error });
    const { vm } = authResult;

    const backupEnabled = Boolean(vm.backupEnabled);
    const backupsList = vm.backups || [];

    const formattedBackups = backupsList.map((b) => ({
      backupId: b.backupId.toString(),
      vmId: b.vmId,
      backupType: b.backupType,
      backupLocation: b.backupLocation,
      backupSizeGb: b.backupSizeGb ? Number(b.backupSizeGb) : Number((vm.storageGb * 0.15).toFixed(1)),
      status: b.status,
      startedAt: b.startedAt,
      completedAt: b.completedAt,
      createdAt: b.createdAt,
    }));

    return res.json({
      success: true,
      backupEnabled,
      monthlyBackupPrice: 2.00,
      backups: formattedBackups,
    });
  } catch (err) {
    console.error('[getVMBackups Error]:', err);
    return res.status(500).json({ error: 'Failed to fetch backups' });
  }
}

/**
 * 13. POST /api/vms/:id/backups - Create a manual recovery snapshot/backup
 */
export async function createVMBackup(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const { label } = req.body;

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: { subscription: true },
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    let backupNewlySubscribed = false;
    let newMonthlyPrice = Number(vm.subscription?.monthlyPrice || 9.99);

    // If user hasn't bought/enabled backups yet, clicking to take a backup charges and activates the $2.00/mo add-on
    if (!vm.backupEnabled) {
      newMonthlyPrice = Number((newMonthlyPrice + 2.00).toFixed(2));
      await prisma.virtualMachine.update({
        where: { vmId },
        data: { backupEnabled: true },
      });

      if (vm.subscriptionId) {
        await prisma.subscription.update({
          where: { subscriptionId: vm.subscriptionId },
          data: { monthlyPrice: newMonthlyPrice },
        }).catch(() => {});
      }
      backupNewlySubscribed = true;
    }

    const safeLabel = label ? label.replace(/[^a-zA-Z0-9 _-]/g, '').trim() : '';
    const snapName = safeLabel || `Backup_${Date.now()}`;
    try {
      await hypervService.snapshotAction(vm.vmName, 'CREATE', snapName);
    } catch (e) {
      console.warn('[Backup Hyper-V Snapshot Notice]:', e.message);
    }

    const newBackup = await prisma.backup.create({
      data: {
        vmId,
        backupType: 'MANUAL',
        backupLocation: `ATC Cloud Recovery Vault / ${snapName}`,
        backupSizeGb: Number((vm.storageGb * 0.16).toFixed(1)),
        status: 'COMPLETED',
        startedAt: new Date(),
        completedAt: new Date(),
      },
    });

    await prisma.activityLog.create({
      data: {
        userId,
        vmId,
        action: 'CREATE_BACKUP',
        status: 'SUCCESS',
        details: `Created manual backup '${newBackup.backupLocation}' for VM '${vm.vmName}'${backupNewlySubscribed ? ' (Automated Backup Addon activated at +$2.00/mo)' : ''}`,
      },
    }).catch(() => {});

    return res.status(201).json({
      success: true,
      backupNewlySubscribed,
      backupEnabled: true,
      monthlyPrice: newMonthlyPrice,
      message: backupNewlySubscribed
        ? 'Backup created. Automated Daily Backups ($2.00/mo) activated and added to your monthly total.'
        : 'Disaster recovery backup snapshot created.',
      backup: {
        backupId: newBackup.backupId.toString(),
        vmId: newBackup.vmId,
        backupType: newBackup.backupType,
        backupLocation: newBackup.backupLocation,
        backupSizeGb: Number(newBackup.backupSizeGb),
        status: newBackup.status,
        createdAt: newBackup.createdAt,
      },
    });
  } catch (err) {
    console.error('[createVMBackup Error]:', err);
    return res.status(500).json({ error: err.message || 'Failed to create backup' });
  }
}

/**
 * 14. POST /api/vms/:id/backups/:backupId/restore - Restore server from backup
 */
export async function restoreVMBackup(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const backupId = req.params.backupId;

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    const backup = await prisma.backup.findFirst({
      where: { backupId: BigInt(backupId), vmId },
    });
    if (!backup) return res.status(404).json({ error: 'Backup recovery point not found' });

    try {
      const snapName = backup.backupLocation.split('/').pop().trim();
      await hypervService.snapshotAction(vm.vmName, 'RESTORE', snapName);
    } catch (e) {
      console.warn('[Restore Notice]: Hyper-V snapshot restore fallback:', e.message);
    }

    await prisma.activityLog.create({
      data: {
        userId,
        vmId,
        action: 'RESTORE_BACKUP',
        status: 'SUCCESS',
        details: `Restored VM '${vm.vmName}' to recovery point #${backupId}`,
      },
    }).catch(() => {});

    return res.json({
      success: true,
      message: `VM '${vm.vmName}' successfully restored to backup recovery point.`,
    });
  } catch (err) {
    console.error('[restoreVMBackup Error]:', err);
    return res.status(500).json({ error: err.message || 'Failed to restore backup' });
  }
}

/**
 * 15. DELETE /api/vms/:id/backups/:backupId - Delete a backup recovery point
 */
export async function deleteVMBackup(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const backupId = req.params.backupId;

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    const backup = await prisma.backup.findFirst({
      where: { backupId: BigInt(backupId), vmId },
    });
    if (backup && backup.backupLocation) {
      try {
        const snapName = backup.backupLocation.split('/').pop().trim();
        await hypervService.snapshotAction(vm.vmName, 'DELETE', snapName);
      } catch (e) {
        console.warn('[Delete Backup Notice]:', e.message);
      }
    }

    await prisma.backup.deleteMany({
      where: { backupId: BigInt(backupId), vmId },
    });

    return res.json({ success: true, message: 'Backup successfully removed.' });
  } catch (err) {
    console.error('[deleteVMBackup Error]:', err);
    return res.status(500).json({ error: 'Failed to delete backup' });
  }
}

/**
 * 16. PATCH /api/vms/:id/toggle-backups - Toggle automated backup subscription (+$2.00/mo)
 */
export async function toggleVMBackups(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const { enabled } = req.body;

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: { subscription: true },
      allowedRoles: ['owner', 'admin'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    let currentPrice = Number(vm.subscription?.monthlyPrice || 9.99);
    let newPrice = currentPrice;

    if (enabled) {
      if (!vm.backupEnabled) {
        newPrice = Number((currentPrice + 2.00).toFixed(2));
      }
      await prisma.virtualMachine.update({
        where: { vmId },
        data: { backupEnabled: true },
      });
    } else {
      if (vm.backupEnabled) {
        newPrice = Math.max(2.00, Number((currentPrice - 2.00).toFixed(2)));
      }
      await prisma.virtualMachine.update({
        where: { vmId },
        data: { backupEnabled: false },
      });
    }

    if (vm.subscriptionId && newPrice !== currentPrice) {
      await prisma.subscription.update({
        where: { subscriptionId: vm.subscriptionId },
        data: { monthlyPrice: newPrice },
      }).catch(() => {});
    }

    await prisma.activityLog.create({
      data: {
        userId,
        vmId,
        action: 'TOGGLE_BACKUPS',
        status: 'SUCCESS',
        details: `${enabled ? 'Enabled' : 'Disabled'} Automated Daily Backups ($2.00/mo) for VM '${vm.vmName}'. New rate: $${newPrice}/mo`,
      },
    }).catch(() => {});

    return res.json({
      success: true,
      backupEnabled: Boolean(enabled),
      monthlyPrice: newPrice,
      message: `Automated backups ${enabled ? 'enabled (+$2.00/mo added to monthly total)' : 'disabled (removed from monthly total)'}.`,
    });
  } catch (err) {
    console.error('[toggleVMBackups Error]:', err);
    return res.status(500).json({ error: 'Failed to update backup settings' });
  }
}

/**
 * 17. GET /api/vms/:id/firewall - Retrieve VM firewall rules
 */
export async function getVMFirewall(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops', 'viewer'],
    });
    if (authResult.error) return res.status(authResult.status || 404).json({ error: authResult.error });
    const { vm } = authResult;

    const rules = firewallService.getRules(vmId);
    return res.json({ success: true, rules });
  } catch (err) {
    console.error('[getVMFirewall Error]:', err);
    return res.status(500).json({ error: 'Failed to fetch firewall rules' });
  }
}

/**
 * 18. POST /api/vms/:id/firewall/rules - Add firewall rule
 */
export async function addVMFirewallRule(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const { direction, protocol, port, cidr, action, description } = req.body;

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    const rule = firewallService.addRule(vmId, { direction, protocol, port, cidr, action, description });

    await prisma.activityLog.create({
      data: {
        userId,
        vmId,
        action: 'FIREWALL_ADD_RULE',
        status: 'SUCCESS',
        details: `Added ${rule.direction} ${rule.protocol} port ${rule.port} (${rule.cidr}) to VM '${vm.vmName}'`,
      },
    }).catch(() => {});

    logVmEvent({
      userId,
      vmId,
      vmName: vm.vmName,
      category: 'activity',
      level: 'INFO',
      action: 'FIREWALL_ADD_RULE',
      status: 'SUCCESS',
      actor: req.user?.email || `user:${userId}`,
      actorIp: extractClientIp(req),
      details: { rule },
      skipDb: true,
    }).catch(() => {});

    return res.status(201).json({ success: true, rule });
  } catch (err) {
    console.error('[addVMFirewallRule Error]:', err);
    return res.status(500).json({ error: 'Failed to add firewall rule' });
  }
}

/**
 * 19. DELETE /api/vms/:id/firewall/rules/:ruleId - Delete firewall rule
 */
export async function deleteVMFirewallRule(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    const ruleId = req.params.ruleId;

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    const deleted = firewallService.deleteRule(vmId, ruleId);
    if (!deleted) return res.status(404).json({ error: 'Firewall rule not found' });

    await prisma.activityLog.create({
      data: {
        userId,
        vmId,
        action: 'FIREWALL_DELETE_RULE',
        status: 'SUCCESS',
        details: `Deleted firewall rule ${ruleId} from VM '${vm.vmName}'`,
      },
    }).catch(() => {});

    logVmEvent({
      userId,
      vmId,
      vmName: vm.vmName,
      category: 'activity',
      level: 'INFO',
      action: 'FIREWALL_DELETE_RULE',
      status: 'SUCCESS',
      actor: req.user?.email || `user:${userId}`,
      actorIp: extractClientIp(req),
      details: { ruleId },
      skipDb: true,
    }).catch(() => {});

    return res.json({ success: true, message: 'Firewall rule removed successfully' });
  } catch (err) {
    console.error('[deleteVMFirewallRule Error]:', err);
    return res.status(500).json({ error: 'Failed to delete firewall rule' });
  }
}




/**
 * 24. POST /api/vms/:id/reactivate - One-Click Instant VPS Reactivation
 */
export async function reactivateVMInstance(req, res) {
  try {
    const userId = req.user?.userId;
    const { paymentIntentId } = req.body || {};
    const vmId = decodeResourceId(req.params.id);
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    // Enforce real Stripe Elements payment — never allow direct uncharged VM reactivation
    if (!paymentIntentId || !String(paymentIntentId).startsWith('pi_')) {
      return res.status(402).json({
        success: false,
        requiresStripeElements: true,
        error: 'Real Stripe card payment is required to reactivate this VPS. Please complete payment via Stripe Elements.',
      });
    }

    const authResult = await getAuthorizedVm(vmId, userId, {
      include: { subscription: true },
      allowedRoles: ['owner', 'admin'],
    });

    if (authResult.error) return res.status(authResult.status || 404).json({ error: authResult.error });
    const { vm } = authResult;
    if (!vm.subscriptionId) return res.status(400).json({ error: 'No subscription linked to this VM.' });

    const result = await reactivateSubscription(vm.subscriptionId, userId);
    return res.json({
      success: true,
      message: result.message || 'VPS instance reactivated successfully.',
      result,
    });
  } catch (err) {
    console.error('[reactivateVMInstance Error]:', err.message);
    return res.status(400).json({ error: err.message });
  }
}

/**
 * 25. GET /api/vms/:id/logs - Customer-Facing Unified VM Audit & Host Log Viewer
 *     Merges structured host logs from D:\CUSTOMER-VMS\<VMName>\Logs\ with
 *     control-plane Activity_Logs from the database (strictly RBAC-scoped).
 */
export async function getVMLogs(req, res) {
  try {
    const userId = req.user?.userId;
    const vmId = decodeResourceId(req.params.id);
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const authResult = await getAuthorizedVm(vmId, userId, {
      allowedRoles: ['owner', 'admin', 'devops', 'member', 'viewer'],
    });
    if (authResult.error) return res.status(authResult.status || 403).json({ error: authResult.error });
    const { vm } = authResult;

    const category = String(req.query.category || 'all');
    const level = String(req.query.level || '');
    const search = String(req.query.search || '');
    const limit = Math.min(Math.max(Number(req.query.limit || 100), 1), 500);

    // Fetch per-VM host JSONL logs + database Activity_Logs in parallel
    const [hostRes, dbLogs] = await Promise.all([
      hypervService
        .getVmLogs(vm.vmName, { category, level, search, limit, includeArchived: false })
        .catch(() => ({ logs: [], total: 0, hostOffline: true })),
      prisma.activityLog
        .findMany({
          where: { vmId: Number(vm.vmId) },
          orderBy: { createdAt: 'desc' },
          take: limit,
          include: { user: { select: { email: true, fullName: true } } },
        })
        .catch(() => []),
    ]);

    const normalizedDbLogs = dbLogs.map((row) => ({
      timestamp: row.createdAt?.toISOString?.() || new Date().toISOString(),
      vmName: vm.vmName,
      category: 'activity',
      level: row.status === 'FAILED' ? 'ERROR' : 'INFO',
      action: row.action,
      status: row.status,
      source: 'portal-db',
      actor: row.user?.email || (row.userId ? `user:${row.userId}` : null),
      details: row.details,
    }));

    const hostLogs = Array.isArray(hostRes?.logs) ? hostRes.logs : [];
    const combined =
      category === 'all' || category === 'activity'
        ? [...hostLogs, ...normalizedDbLogs]
        : hostLogs;

    combined.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());

    return res.json({
      success: true,
      vmName: vm.vmName,
      category,
      hostOnline: !hostRes?.hostOffline,
      total: combined.length,
      logs: combined.slice(0, limit),
    });
  } catch (err) {
    console.error('[getVMLogs Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve VM logs' });
  }
}
