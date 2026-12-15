// ==============================================================================
// Service: hypervService.js
// Purpose: Hyper-V Orchestrator - Connects Ubuntu backend to Windows Host Agent
//          to execute real PowerShell cmdlets in Hyper-V on Windows.
// ==============================================================================

import fs from 'fs';
import prisma from '../lib/prisma.js';

// Dynamically determine the Windows Host default gateway from Linux routing table
function getLinuxDefaultGateway() {
  try {
    if (process.platform === 'linux' && fs.existsSync('/proc/net/route')) {
      const routeData = fs.readFileSync('/proc/net/route', 'utf8');
      const lines = routeData.trim().split('\n');
      for (const line of lines) {
        const fields = line.split('\t');
        if (fields[1] === '00000000' && fields[2]) {
          const hex = fields[2];
          const parts = [
            parseInt(hex.substring(6, 8), 16),
            parseInt(hex.substring(4, 6), 16),
            parseInt(hex.substring(2, 4), 16),
            parseInt(hex.substring(0, 2), 16),
          ];
          return parts.join('.');
        }
      }
    }
  } catch (_) {}
  return null;
}

const detectedGw = getLinuxDefaultGateway();
const gwHost = detectedGw ? `http://${detectedGw}:5050` : null;

// Host agent candidates (prioritize direct Windows host gateway on Hyper-V Default Switch)

// SECURITY: Shared secret sent on every request to the Windows Hyper-V host agent.
// Must match HYPERV_AGENT_SECRET configured on the agent host.
const HYPERV_AGENT_SECRET = String(process.env.HYPERV_AGENT_SECRET || '');
if (!HYPERV_AGENT_SECRET) {
  console.warn('[HYPER-V] WARNING: HYPERV_AGENT_SECRET is not set. The Hyper-V agent will reject all requests (401).');
}
export function hypervAgentHeaders(extra = {}) {
  return {
    ...extra,
    ...(HYPERV_AGENT_SECRET ? { 'X-HyperV-Agent-Secret': HYPERV_AGENT_SECRET } : {}),
  };
}

const PRIMARY_HOST = process.env.HYPERV_HOST_URL || process.env.HYPERV_AGENT_URL || gwHost || 'http://172.18.240.1:5050';
const HOST_CANDIDATES = [
  PRIMARY_HOST,
  gwHost,
  'http://172.18.240.1:5050',
  'http://172.27.32.1:5050',
  'http://localhost:5050',
  'http://127.0.0.1:5050',
].filter((v, i, a) => v && a.indexOf(v) === i);

const DEFAULT_TEMPLATE = 'D:\\00_Master_Template\\Ubuntu Server 24.04 LTS.vhdx';

class HyperVService {
  constructor() {
    this.activeHost = PRIMARY_HOST;
    this.lastHostCheck = 0;
    this.lastOfflineCheck = 0;
  }

  /**
   * Fast parallel pre-flight check to verify which host agent is reachable.
   * Uses parallel Promise.any + 5s offline backoff so dashboard NEVER hangs if agent restarts.
   */
  async findReachableHost(forceCheck = false) {
    const now = Date.now();
    if (!forceCheck && this.activeHost && now - this.lastHostCheck < 15000) {
      return this.activeHost;
    }
    if (!forceCheck && this.lastOfflineCheck && now - this.lastOfflineCheck < 5000) {
      return null;
    }

    const dynGw = getLinuxDefaultGateway();
    const dynGwUrl = dynGw ? `http://${dynGw}:5050` : null;

    const candidates = [
      this.activeHost,
      dynGwUrl,
      ...HOST_CANDIDATES.filter((h) => h !== this.activeHost)
    ].filter((v, i, a) => v && a.indexOf(v) === i);

    try {
      const winner = await Promise.any(
        candidates.map(async (host) => {
          const ping = await fetch(`${host}/health`, {
            method: 'GET',
            headers: hypervAgentHeaders(),
            signal: AbortSignal.timeout(1000),
          });
          if (!ping.ok) throw new Error('not ok');
          return host;
        })
      );
      this.activeHost = winner;
      this.lastHostCheck = Date.now();
      this.lastOfflineCheck = 0;
      return winner;
    } catch (_) {
      this.lastOfflineCheck = Date.now();
      return null;
    }
  }

  async isHostReachable(forceCheck = false) {
    const host = await this.findReachableHost(forceCheck);
    return Boolean(host);
  }

  /**
   * Helper to dispatch commands to the Windows Host Hyper-V Agent via HTTP.
   * Uses cached active host for fast execution and dynamic timeouts.
   */
  async dispatchToHost(endpoint, method = 'POST', body = null) {
    const isLongOp = endpoint.includes('/create') || endpoint.includes('/rebuild');
    const isMediumOp = endpoint.includes('/destroy') || endpoint.includes('/power') || endpoint.includes('/resize') || endpoint.includes('/volumes/');
    const timeoutMs = isLongOp ? 180000 : (isMediumOp ? 60000 : 25000);

    const host = await this.findReachableHost();
    if (!host) {
      console.error(`[HYPER-V HOST UNREACHABLE] Could not connect to Windows Host Agent on ${PRIMARY_HOST}`);
      throw new Error(`Windows Hyper-V Host Agent is offline or unreachable at 172.27.32.1:5050. Please ensure hyperv_agent.js is running on the Windows host.`);
    }

    const url = `${host}${endpoint}`;
    try {
      console.log(`[HYPER-V DISPATCH] -> ${method} ${url}`);

      const response = await fetch(url, {
        method,
        headers: hypervAgentHeaders({ 'Content-Type': 'application/json' }),
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        const errMsg = data.error || data.stderr || `Host Agent returned HTTP ${response.status}`;
        if (errMsg.includes('permission') || errMsg.includes('authorization policy') || errMsg.includes('Access is denied')) {
          throw new Error(`Hyper-V Permission Denied on Windows: Host Agent requires Administrator privileges.`);
        }
        throw new Error(errMsg);
      }

      this.lastHostCheck = Date.now();
      return data;
    } catch (err) {
      this.lastHostCheck = 0; // force re-probe on next request
      console.warn(`[HYPER-V DISPATCH NOTICE] ${url}: ${err.message}`);
      if (err.message.includes('Hyper-V Permission Denied')) {
        throw err;
      }
      throw err;
    }
  }

  /**
   * Provision a new Virtual Machine on Windows Hyper-V.
   */
  async createVM({ vmId = null, vmName, cpuCores, ramGb, storageGb, templatePath, switchName = process.env.HYPERV_SWITCH_NAME || 'External_vSwitch', adminUsername = 'ubuntu', adminPassword = '', sshPublicKey = '', osFamily = 'Linux', appId = '' }) {
    const ramMb = ramGb * 1024;
    console.log(`[HYPER-V] Provisioning VM: ${vmName} (${cpuCores} vCPU, ${ramGb}GB RAM, ${storageGb}GB Disk, user: ${adminUsername}, app: ${appId || 'none'})`);

    let job = null;
    if (vmId) {
      job = await prisma.provisioningJob.create({
        data: {
          vmId: Number(vmId),
          jobType: 'CREATE',
          status: 'RUNNING',
          currentStep: 'Sending command to Windows Hyper-V Host',
          startedAt: new Date(),
        },
      }).catch(() => null);
    }

    try {
      // Dispatch to Windows Host Agent
      const result = await this.dispatchToHost('/api/hyperv/create', 'POST', {
        vmName,
        ramMb,
        cpuCount: cpuCores,
        diskGb: storageGb,
        templatePath: templatePath || DEFAULT_TEMPLATE,
        switchName,
        adminUsername,
        adminPassword,
        sshPublicKey,
        osFamily,
        appId,
      });

      let extractedVmId = result?.VMId || result?.vmId || (result?.output && typeof result.output === 'object' && result.output.VMId);
      if (!extractedVmId && typeof result?.output === 'string') {
        const idMatch = result.output.match(/"VMId"\s*:\s*"([a-f0-9-]+)"/i);
        if (idMatch) extractedVmId = idMatch[1];
      }
      if (!extractedVmId) extractedVmId = `hyp-${Date.now()}`;

      if (job) {
        await prisma.provisioningJob.update({
          where: { jobId: job.jobId },
          data: {
            status: 'COMPLETED',
            currentStep: 'Provisioned in Hyper-V and started',
            completedAt: new Date(),
          },
        }).catch(() => null);
      }

      if (vmId) {
        await prisma.virtualMachine.update({
          where: { vmId: Number(vmId) },
          data: {
            status: 'RUNNING',
            provisioningStatus: 'COMPLETED',
            hypervVmId: extractedVmId,
            startedAt: new Date(),
          },
        }).catch(() => null);
      }

      return {
        ...result,
        VMId: extractedVmId,
        hypervVmId: extractedVmId,
      };
    } catch (err) {
      console.error(`[HYPER-V PROVISIONING FAILED] VM ${vmName}:`, err.message);

      if (job) {
        await prisma.provisioningJob.update({
          where: { jobId: job.jobId },
          data: {
            status: 'FAILED',
            errorMessage: err.message,
            completedAt: new Date(),
          },
        }).catch(() => null);
      }

      if (vmId) {
        await prisma.virtualMachine.update({
          where: { vmId: Number(vmId) },
          data: {
            status: 'TERMINATED',
            provisioningStatus: 'FAILED',
            provisioningError: err.message,
            terminatedAt: new Date(),
          },
        }).catch(() => null);
      }

      throw err;
    }
  }

  /**
   * Power action: START, STOP, RESTART, FORCE_STOP
   */
  async executePowerAction(vmName, action) {
    console.log(`[HYPER-V] Executing power action '${action}' on VM: ${vmName}`);
    return await this.dispatchToHost('/api/hyperv/power', 'POST', {
      vmName,
      action: action.toUpperCase(),
    });
  }

  // Alias for compatibility
  async controlPower(vmName, action) {
    return await this.executePowerAction(vmName, action);
  }

  /**
   * Resize VM hardware specs (CPU cores and RAM)
   */
  async resizeVM({ vmName, cpuCores, ramGb, storageGb }) {
    const ramMb = ramGb * 1024;
    console.log(`[HYPER-V] Resizing VM ${vmName} -> ${cpuCores} vCPU, ${ramGb}GB RAM`);
    return await this.dispatchToHost('/api/hyperv/resize', 'POST', {
      vmName,
      ramMb,
      cpuCount: cpuCores,
      diskGb: storageGb || 0,
    });
  }

  /**
   * Terminate and destroy VM and its disks on Windows Host.
   */
  async destroyVM(vmName) {
    console.log(`[HYPER-V] Terminating and destroying VM on host: ${vmName}`);
    try {
      return await this.dispatchToHost('/api/hyperv/destroy', 'POST', {
        vmName,
      });
    } catch (err) {
      console.warn(`[HYPER-V DESTROY NOTICE] Host dispatch returned: ${err.message}. Proceeding with DB cleanup.`);
      return { status: 'NOTICE', warning: err.message };
    }
  }

  /**
   * Query live telemetry from Hyper-V (specific VM or all host VMs)
   */
  async getStatus(vmName = '') {
    const qs = vmName ? `?vmName=${encodeURIComponent(vmName)}` : '';
    return await this.dispatchToHost(`/api/hyperv/status${qs}`, 'GET');
  }

  /**
   * Query live detailed resource metrics (CPU, RAM, Disk, IO) from Hyper-V
   */
  async getMetrics(vmName) {
    if (!vmName) throw new Error('vmName is required to query metrics');
    const qs = `?vmName=${encodeURIComponent(vmName)}`;
    return await this.dispatchToHost(`/api/hyperv/metrics${qs}`, 'GET');
  }

  /**
   * Manage Checkpoints/Snapshots: CREATE, LIST, RESTORE, DELETE
   */
  async snapshotAction(vmName, action, snapshotName = '') {
    if (action.toUpperCase() === 'LIST') {
      const qs = `?vmName=${encodeURIComponent(vmName)}`;
      return await this.dispatchToHost(`/api/hyperv/snapshot${qs}`, 'GET');
    }
    return await this.dispatchToHost('/api/hyperv/snapshot', 'POST', {
      vmName,
      action: action.toUpperCase(),
      snapshotName,
    });
  }

  /**
   * Reset Guest OS Admin / Root password
   */
  async resetPassword({ vmName, adminUsername, newPassword }) {
    return await this.dispatchToHost('/api/hyperv/reset-password', 'POST', {
      vmName,
      adminUsername,
      newPassword,
    });
  }

  /**
   * Rebuild VM with clean OS image
   */
  async rebuildVM({ vmName, ramMb, cpuCount, diskGb, templatePath, adminUsername, adminPassword, sshPublicKey }) {

    return await this.dispatchToHost('/api/hyperv/rebuild', 'POST', {
      vmName,
      ramMb,
      cpuCount,
      diskGb,
      templatePath,
      adminUsername,
      adminPassword,
      sshPublicKey,
    });
  }

  /**
   * Create a secondary Synology NAS volume (E:\STORAGE-VOLUMES) and optionally attach it to a VM
   */
  async createVolume({ volumeName, userId, sizeGb, vmName = '', volumesRoot }) {
    console.log(`[HYPER-V] Creating secondary NAS volume '${volumeName}' (${sizeGb} GB) for user #${userId}`);
    return await this.dispatchToHost('/api/hyperv/volumes/create', 'POST', {
      volumeName,
      userId,
      sizeGb,
      vmName,
      volumesRoot,
    });
  }

  /**
   * Hot-attach a secondary NAS volume to a VM
   */
  async attachVolume({ vmName, vhdxPath }) {
    console.log(`[HYPER-V] Attaching secondary volume '${vhdxPath}' to VM '${vmName}'`);
    return await this.dispatchToHost('/api/hyperv/volumes/attach', 'POST', {
      vmName,
      vhdxPath,
    });
  }

  /**
   * Safely detach a secondary NAS volume from a VM (preserves VHDX file)
   */
  async detachVolume({ vmName, vhdxPath }) {
    console.log(`[HYPER-V] Detaching secondary volume '${vhdxPath}' from VM '${vmName}'`);
    return await this.dispatchToHost('/api/hyperv/volumes/detach', 'POST', {
      vmName,
      vhdxPath,
    });
  }

  /**
   * Expand a secondary NAS volume
   */
  async resizeVolume({ vhdxPath, sizeGb }) {
    console.log(`[HYPER-V] Expanding secondary volume '${vhdxPath}' to ${sizeGb} GB`);
    return await this.dispatchToHost('/api/hyperv/volumes/resize', 'POST', {
      vhdxPath,
      sizeGb,
    });
  }

  /**
   * Permanently delete a secondary NAS volume from E:\STORAGE-VOLUMES
   */
  async deleteVolume({ vhdxPath, vmName = '' }) {
    console.log(`[HYPER-V] Permanently deleting secondary volume '${vhdxPath}'`);
    return await this.dispatchToHost('/api/hyperv/volumes/delete', 'POST', {
      vhdxPath,
      vmName,
    });
  }

  /**
   * Clone / Snapshot a secondary NAS volume on E:\STORAGE-VOLUMES
   */
  async cloneVolume({ sourceVhdxPath, newVolumeName, userId, volumesRoot }) {
    console.log(`[HYPER-V] Cloning secondary volume '${sourceVhdxPath}' -> '${newVolumeName}'`);
    return await this.dispatchToHost('/api/hyperv/volumes/clone', 'POST', {
      sourceVhdxPath,
      newVolumeName,
      userId,
      volumesRoot,
    });
  }

  /**
   * Fetch fast VHDX physical usage stats from host
   */
  async getVolumeStats(paths = []) {
    return await this.dispatchToHost('/api/hyperv/volumes/stats', 'POST', { paths });
  }

  /**
   * Ship a sanitized structured log entry to D:\CUSTOMER-VMS\<vmName>\Logs\<category>.jsonl
   * Non-throwing best-effort helper so logging never interrupts user workflows.
   */
  async appendVmLog(payload) {
    try {
      if (!payload || !payload.vmName) return { status: 'SKIPPED' };
      const host = await this.findReachableHost();
      if (!host) return { status: 'OFFLINE_SKIPPED' };
      const res = await fetch(`${host}/api/hyperv/logs/append`, {
        method: 'POST',
        headers: hypervAgentHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(1500),
      });
      return res.ok ? await res.json().catch(() => ({ status: 'SUCCESS' })) : { status: 'SKIPPED' };
    } catch (_) {
      return { status: 'OFFLINE_SKIPPED' };
    }
  }

  /**
   * Read per-VM structured JSONL logs from the Windows Hyper-V host.
   */
  async getVmLogs(vmName, { category = 'all', level = '', search = '', limit = 100, includeArchived = false } = {}) {
    const qs = new URLSearchParams({
      vmName: String(vmName || ''),
      category: String(category || 'all'),
      level: String(level || ''),
      search: String(search || ''),
      limit: String(limit || 100),
      includeArchived: includeArchived ? 'true' : 'false',
    });
    return await this.dispatchToHost(`/api/hyperv/logs?${qs.toString()}`, 'GET');
  }

  /**
   * Fetch Windows Event Log entries (VMMS-Admin / Worker-Admin) for a VM.
   */
  async getVmHostEvents(vmName = '', { hours = 24, limit = 100 } = {}) {
    const qs = new URLSearchParams({
      vmName: String(vmName || ''),
      hours: String(hours || 24),
      limit: String(limit || 100),
    });
    return await this.dispatchToHost(`/api/hyperv/logs/host-events?${qs.toString()}`, 'GET');
  }

  /**
   * Fetch Disk Guard & storage health for D:\ (VMs/Logs) and E:\ (NAS Archive).
   */
  async getLogDiskHealth(fresh = false) {
    return await this.dispatchToHost(`/api/hyperv/logs/disk-health?fresh=${fresh ? 'true' : 'false'}`, 'GET');
  }
}

export default new HyperVService();
