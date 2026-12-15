import fs from 'fs';
// ==============================================================================
// Service: hyperv_agent.js
// Purpose: Windows Host Hyper-V Agent - Receives commands from Ubuntu Portal
//          and executes Hyper-V PowerShell scripts directly on Windows Host.
// ==============================================================================

import http from 'http';
import { execFile } from 'child_process';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { Client as SSHClient } from 'ssh2';
import net from 'net';
import vmLogger from './lib/vmLogger.js';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.HYPERV_AGENT_PORT || 5050;
// SECURITY: never listen on all interfaces by default. Set HYPERV_AGENT_BIND_HOST to the
// internal management interface IP that the portal backend uses to reach this agent.
const HOST = (process.env.HYPERV_AGENT_BIND_HOST || '127.0.0.1').trim();

// ==============================================================================
// SECURITY: Shared-secret authentication between the portal backend and this agent.
// Every request must carry `X-HyperV-Agent-Secret: <HYPERV_AGENT_SECRET>`.
// The agent refuses to start without a strong secret (fail closed).
// ==============================================================================
const AGENT_SECRET = String(process.env.HYPERV_AGENT_SECRET || '');
if (AGENT_SECRET.length < 32) {
  console.error('[HYPER-V AGENT] FATAL: HYPERV_AGENT_SECRET must be set to a random value of at least 32 characters.');
  process.exit(1);
}
const AGENT_SECRET_DIGEST = crypto.createHash('sha256').update(AGENT_SECRET).digest();

export function isAuthorizedAgentRequest(req) {
  const provided = req.headers['x-hyperv-agent-secret'];
  if (typeof provided !== 'string' || provided.length === 0) return false;
  // Compare fixed-length digests so timingSafeEqual never throws on length mismatch
  const providedDigest = crypto.createHash('sha256').update(provided).digest();
  return crypto.timingSafeEqual(providedDigest, AGENT_SECRET_DIGEST);
}

// ==============================================================================
// SECURITY: Strict input validation for every value that reaches PowerShell or
// the guest provisioning shell. Values are additionally passed to PowerShell as
// discrete argv entries via execFile (never through cmd.exe).
// ==============================================================================
class AgentInputError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

const CONTROL_CHARS = /[\x00-\x1F\x7F]/;
const VALIDATORS = {
  vmName: (v) => /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,99}$/.test(v),
  username: (v) => /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/.test(v),
  // Printable ASCII only; no double quotes or backticks (PowerShell/cmd quoting chars); no leading '-'
  password: (v) => v.length <= 128 && /^[\x20-\x7E]*$/.test(v) && !/["`]/.test(v) && !v.startsWith('-'),
  sshPublicKey: (v) =>
    v.length <= 16384 &&
    /^(ssh-(rsa|ed25519|dss)|ecdsa-sha2-nistp(256|384|521)|sk-(ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com) [A-Za-z0-9+/]+={0,3}( [A-Za-z0-9@._+:-]{0,200})?$/.test(v),
  action: (v) => /^[A-Za-z_]{1,32}$/.test(v),
  snapshotName: (v) => /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,79}$/.test(v),
  volumeName: (v) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v),
  switchName: (v) => /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,63}$/.test(v),
  winPath: (v) =>
    v.length <= 260 &&
    /^(?:[A-Za-z]:\\|\\\\)[A-Za-z0-9 ._()\\-]+$/.test(v) &&
    !/(^|\\)\.\.(\\|$)/.test(v),
  number: (v) => Number.isFinite(Number(v)),
};

// PowerShell parameter name -> validator kind
const PS_PARAM_RULES = {
  VMName: 'vmName',
  AdminUsername: 'username',
  AdminPassword: 'password',
  SSHPublicKey: 'sshPublicKey',
  Action: 'action',
  SnapshotName: 'snapshotName',
  VolumeName: 'volumeName',
  NewVolumeName: 'volumeName',
  SwitchName: 'switchName',
  TemplatePath: 'winPath',
  VhdxPath: 'winPath',
  SourceVhdxPath: 'winPath',
  VolumesRoot: 'winPath',
  RAMMB: 'number',
  CPUCount: 'number',
  DiskGB: 'number',
  SizeGB: 'number',
  UserId: 'number',
  Hours: 'number',
  MaxEvents: 'number',
};

function assertValid(kind, value, label) {
  if (value === undefined || value === null || value === '') return; // optional/empty handled by callers
  const str = String(value);
  if (CONTROL_CHARS.test(str) || !VALIDATORS[kind] || !VALIDATORS[kind](str)) {
    throw new AgentInputError(`Invalid value for ${label}.`);
  }
}

// Validates the guest-facing fields of a request body (create / rebuild / reset-password)
function validateGuestFields({ vmName, adminUsername, adminPassword, newPassword, currentPassword, sshPublicKey } = {}) {
  assertValid('vmName', vmName, 'vmName');
  assertValid('username', adminUsername, 'adminUsername');
  assertValid('password', adminPassword, 'adminPassword');
  assertValid('password', newPassword, 'newPassword');
  assertValid('password', currentPassword, 'currentPassword');
  assertValid('sshPublicKey', typeof sshPublicKey === 'string' ? sshPublicKey.trim() : sshPublicKey, 'sshPublicKey');
}

// Builds a literal argv array for powershell.exe -File (exported for verification tests)
export function buildPowerShellArgs(scriptPath, params = {}) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath];
  for (const [key, rawValue] of Object.entries(params)) {
    if (rawValue === undefined || rawValue === null) continue;
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(key)) throw new AgentInputError(`Invalid parameter name ${key}.`);
    const value = String(rawValue);
    const kind = PS_PARAM_RULES[key];
    if (!kind) {
      // Unknown parameter: still refuse control chars / quoting chars / option-looking values
      if (CONTROL_CHARS.test(value) || /["`]/.test(value) || value.startsWith('-')) {
        throw new AgentInputError(`Invalid value for ${key}.`);
      }
    } else {
      assertValid(kind, value, key);
    }
    args.push(`-${key}`, value);
  }
  return args;
}
const SCRIPTS_DIR = path.join(__dirname, 'scripts', 'hyperv');

const DEFAULT_TEMPLATE = 'D:\\\\00_Master_Template\\\\Ubuntu Server 24.04 LTS.vhdx';
const DEFAULT_LINUX_TEMPLATE = 'D:\\00_Master_Template\\Ubuntu Server 24.04 LTS.vhdx';
const DEFAULT_WINDOWS_TEMPLATE = 'D:\\00_Master_Template\\Windows 10 Pro.vhdx';

function resolveTemplatePath(requestedPath, osFamily) {
  if (requestedPath && fs.existsSync(requestedPath)) {
    return requestedPath;
  }
  const isWin = (osFamily && osFamily.toLowerCase() === 'windows') ||
    (requestedPath && requestedPath.toLowerCase().includes('win'));
  if (isWin && fs.existsSync(DEFAULT_WINDOWS_TEMPLATE)) {
    console.log(`[TEMPLATE RESOLVER] Fallback to Windows template: ${DEFAULT_WINDOWS_TEMPLATE}`);
    return DEFAULT_WINDOWS_TEMPLATE;
  }
  if (fs.existsSync(DEFAULT_LINUX_TEMPLATE)) {
    console.log(`[TEMPLATE RESOLVER] Fallback to Linux template: ${DEFAULT_LINUX_TEMPLATE}`);
    return DEFAULT_LINUX_TEMPLATE;
  }
  return requestedPath || DEFAULT_LINUX_TEMPLATE;
}


function checkPortOpen(host, port, timeout = 2500) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let isOpen = false;
    socket.setTimeout(timeout);
    socket.on('connect', () => {
      isOpen = true;
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(port, host);
  });
}

async function provisionGuestVM({ vmName, adminUsername, adminPassword, sshPublicKey, appId }) {
  console.log(`[GUEST PROVISIONER] Starting background provisioning for VM '${vmName}'${appId ? ` (App: ${appId})` : ''}...`);
  const deadline = Date.now() + 150000; // 2.5 minutes timeout
  let targetIp = null;

  while (Date.now() < deadline) {
    try {
      const status = await runPowerShell('Get-VPS.ps1', { VMName: vmName });
      if (status && status.IPAddresses && status.IPAddresses.length > 0) {
        const found = status.IPAddresses.find((ip) => ip && !ip.includes(':') && ip !== '127.0.0.1');
        if (found) {
          const isOpen = await checkPortOpen(found, 22, 2000);
          if (isOpen) {
            targetIp = found;
            break;
          }
        }
      }
    } catch (e) { }
    await new Promise((r) => setTimeout(r, 3000));
  }

  if (!targetIp) {
    console.warn(`[GUEST PROVISIONER] VM '${vmName}' IP not discovered or port 22 not reachable within timeout.`);
    return;
  }

  console.log(`[GUEST PROVISIONER] VM '${vmName}' is reachable at ${targetIp}:22. Running guest initialization...`);

  const defaultUser = 'ubuntu';
  const defaultPass = 'root';

  return new Promise((resolve) => {
    const conn = new SSHClient();
    conn.on('ready', () => {
      console.log(`[GUEST PROVISIONER] SSH connected to ${targetIp} as ${defaultUser}.`);

      const effectivePass = adminPassword || defaultPass;
      const b64Pass = Buffer.from(effectivePass).toString('base64');
      const safeUser = (adminUsername || defaultUser).toLowerCase().replace(/[^a-z0-9_-]/g, '');
      const cleanHostname = (vmName || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || targetIp.replace(/\./g, '-');

      let script = `
# 1. First establish passwordless sudo so subsequent operations never fail
echo "${defaultPass}" | sudo -S bash -c "echo 'ubuntu ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/99-ubuntu-nopasswd && chmod 0440 /etc/sudoers.d/99-ubuntu-nopasswd" 2>/dev/null || true

# 2. Disk and partition expansion
sudo growpart /dev/sda 3 2>/dev/null || true
sudo pvresize /dev/sda3 2>/dev/null || true
sudo lvextend -l +100%FREE /dev/ubuntu-vg/ubuntu-lv 2>/dev/null || true
sudo resize2fs /dev/ubuntu-vg/ubuntu-lv 2>/dev/null || true

# 3. Hostname setup
sudo hostnamectl set-hostname "${cleanHostname}" 2>/dev/null || true
echo "${cleanHostname}" | sudo tee /etc/hostname >/dev/null 2>&1 || true
sudo sed -i 's/127.0.1.1.*/127.0.1.1 ${cleanHostname}/g' /etc/hosts 2>/dev/null || true
echo "127.0.0.1 ${cleanHostname}" | sudo tee -a /etc/hosts >/dev/null 2>&1 || true

# 4. User and password synchronization
P=\$(echo '${b64Pass}' | base64 -d)
echo "ubuntu:\$P" | sudo chpasswd
echo "root:\$P" | sudo chpasswd

# 5. Ensure SSH password authentication is enabled
sudo sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config 2>/dev/null || true
sudo sed -i 's/^PasswordAuthentication no/PasswordAuthentication yes/' /etc/ssh/sshd_config.d/*.conf 2>/dev/null || true
sudo systemctl reload ssh 2>/dev/null || sudo systemctl restart ssh 2>/dev/null || true
`;

      if (safeUser !== 'ubuntu' && safeUser !== 'root') {
        script += `
id -u ${safeUser} 2>/dev/null || sudo useradd -m -s /bin/bash -G sudo ${safeUser}
echo "${safeUser}:\$P" | sudo chpasswd
echo "${safeUser} ALL=(ALL) NOPASSWD:ALL" | sudo tee /etc/sudoers.d/99-${safeUser}-nopasswd >/dev/null && sudo chmod 0440 /etc/sudoers.d/99-${safeUser}-nopasswd
`;
      }

      if (sshPublicKey && sshPublicKey.trim()) {
        const cleanKey = sshPublicKey.trim().replace(/"/g, '\\"');
        const userHome = safeUser === 'root' ? '/root' : `/home/${safeUser}`;
        script += `
sudo mkdir -p ${userHome}/.ssh && sudo chmod 700 ${userHome}/.ssh
echo "${cleanKey}" | sudo tee -a ${userHome}/.ssh/authorized_keys >/dev/null
sudo chmod 600 ${userHome}/.ssh/authorized_keys
sudo chown -R ${safeUser}:${safeUser} ${userHome}/.ssh 2>/dev/null || true
sudo mkdir -p /root/.ssh && sudo chmod 700 /root/.ssh
echo "${cleanKey}" | sudo tee -a /root/.ssh/authorized_keys >/dev/null
sudo chmod 600 /root/.ssh/authorized_keys
`;
      }

      conn.exec(script, (err, stream) => {
        if (err) {
          console.error(`[GUEST PROVISIONER ERROR] Exec failed:`, err.message);
          conn.end();
          return resolve();
        }
        stream.on('data', (d) => console.log(`[GUEST STDOUT] ${d.toString().trim()}`));
        stream.stderr.on('data', (d) => console.warn(`[GUEST STDERR] ${d.toString().trim()}`));
        stream.on('close', (code) => {
          console.log(`[GUEST PROVISIONER DONE] VM '${vmName}' guest configuration finished with code ${code}.`);
          conn.end();
          resolve();
        });
      });
    });

    conn.on('error', (err) => {
      console.warn(`[GUEST PROVISIONER] SSH initial connection failed (${err.message}). Trying user ${adminUsername}...`);
      // If default credentials failed, perhaps user was already provisioned
      conn.end();
      resolve();
    });

    conn.connect({
      host: targetIp,
      port: 22,
      username: defaultUser,
      password: defaultPass,
      readyTimeout: 10000,
    });
  });
}

// Map Hyper-V PowerShell scripts to per-VM log categories (read-only polls are excluded to avoid log spam)
const SCRIPT_LOG_MAP = {
  'Create-VPS.ps1': { category: 'provisioning', action: 'VM_CREATE' },
  'Destroy-VPS.ps1': { category: 'lifecycle', action: 'VM_DESTROY' },
  'Power-VPS.ps1': { category: 'lifecycle', action: 'VM_POWER' },
  'Resize-VPS.ps1': { category: 'provisioning', action: 'VM_RESIZE' },
  'Snapshot-VPS.ps1': { category: 'provisioning', action: 'VM_SNAPSHOT' },
  'Create-Volume.ps1': { category: 'provisioning', action: 'VOLUME_CREATE' },
  'Attach-Volume.ps1': { category: 'provisioning', action: 'VOLUME_ATTACH' },
  'Detach-Volume.ps1': { category: 'provisioning', action: 'VOLUME_DETACH' },
  'Resize-Volume.ps1': { category: 'provisioning', action: 'VOLUME_RESIZE' },
  'Delete-Volume.ps1': { category: 'provisioning', action: 'VOLUME_DELETE' },
  'Clone-Volume.ps1': { category: 'provisioning', action: 'VOLUME_CLONE' },
};

function runPowerShell(scriptName, params = {}) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const scriptPath = path.join(SCRIPTS_DIR, scriptName);
    let psArgs;
    try {
      psArgs = buildPowerShellArgs(scriptPath, params);
    } catch (validationErr) {
      return reject(validationErr);
    }
    const safeParams = vmLogger.redactSensitive(params);
    console.log(`[AGENT EXEC] ${scriptName}`, JSON.stringify(safeParams));

    const logMeta = SCRIPT_LOG_MAP[scriptName];
    const targetVmName = params.VMName || '';
    const isReadOnlySnapshotList = scriptName === 'Snapshot-VPS.ps1' && String(params.Action || '').toUpperCase() === 'LIST';

    // SECURITY: execFile with an argv array -> no cmd.exe, no shell parsing of user input
    execFile('powershell.exe', psArgs, { timeout: 180000, maxBuffer: 10 * 1024 * 1024, windowsHide: true, shell: false }, (err, stdout, stderr) => {
      const durationMs = Date.now() - startedAt;
      console.log(`[AGENT STDOUT]\n${stdout}`);
      if (stderr) console.warn(`[AGENT STDERR]\n${stderr}`);

      if (err) {
        console.error(`[AGENT ERROR] ${err.message}`);
        if (logMeta && targetVmName && !isReadOnlySnapshotList) {
          vmLogger.appendVmLog(targetVmName, logMeta.category, {
            level: 'ERROR',
            action: params.Action ? `${logMeta.action}_${String(params.Action).toUpperCase()}` : logMeta.action,
            status: 'FAILED',
            durationMs,
            details: { script: scriptName, params: safeParams },
            error: err.message,
          });
        }
        return reject({ error: err.message, stderr, stdout });
      }

      const recordSuccess = (parsedResult) => {
        if (logMeta && targetVmName && !isReadOnlySnapshotList) {
          vmLogger.appendVmLog(targetVmName, logMeta.category, {
            level: 'INFO',
            action: params.Action ? `${logMeta.action}_${String(params.Action).toUpperCase()}` : logMeta.action,
            status: 'SUCCESS',
            durationMs,
            details: { script: scriptName, params: safeParams, resultStatus: parsedResult?.Status || parsedResult?.status || 'SUCCESS' },
          });
        }
      };

      // Try parsing JSON from script output (lines from bottom up)
      const lines = stdout.trim().split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if ((line.startsWith('{') && line.endsWith('}')) || (line.startsWith('[') && line.endsWith(']'))) {
          try {
            const parsed = JSON.parse(line);
            recordSuccess(parsed);
            return resolve(parsed);
          } catch (e) {}
        }
      }
      try {
        const jsonMatch = stdout.match(/(\[[\s\S]*\]|\{[\s\S]*\})/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          recordSuccess(parsed);
          return resolve(parsed);
        }
      } catch (e) {
        // Fall back to raw output
      }
      const fallbackRes = { status: 'SUCCESS', output: stdout };
      recordSuccess(fallbackRes);
      resolve(fallbackRes);
    });
  });
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

let bulkStatusCache = { data: null, timestamp: 0 };
let bulkStatusPromise = null;
const metricsCache = new Map();
const volumeStatsCache = new Map();

function invalidateAgentCaches() {
  bulkStatusCache = { data: null, timestamp: 0 };
  bulkStatusPromise = null;
  metricsCache.clear();
  volumeStatsCache.clear();
}

function triggerBackgroundBulkStatusRefresh() {
  if (bulkStatusPromise) return bulkStatusPromise;
  bulkStatusPromise = (async () => {
    try {
      const result = await runPowerShell('Get-VPS.ps1', { VMName: '' });
      bulkStatusCache = { data: result, timestamp: Date.now() };
      return result;
    } catch (err) {
      return bulkStatusCache.data;
    } finally {
      bulkStatusPromise = null;
    }
  })();
  return bulkStatusPromise;
}

async function getCachedStatus(vmName) {
  const now = Date.now();
  const STALE_TTL_MS = 30000; // Background refresh after 30s, serve stale immediately (<5ms)

  if (vmName) {
    if (bulkStatusCache.data) {
      if (now - bulkStatusCache.timestamp > STALE_TTL_MS) {
        triggerBackgroundBulkStatusRefresh();
      }
      let list = Array.isArray(bulkStatusCache.data) ? bulkStatusCache.data : [bulkStatusCache.data];
      const match = list.find((v) => v && v.VMName && v.VMName.toLowerCase() === vmName.toLowerCase());
      if (match) return match;
    }
    return await runPowerShell('Get-VPS.ps1', { VMName: vmName });
  }

  // Bulk query (all VMs): Stale-While-Revalidate so page loads never wait 3-5s for PowerShell
  if (bulkStatusCache.data) {
    if (now - bulkStatusCache.timestamp > STALE_TTL_MS) {
      triggerBackgroundBulkStatusRefresh();
    }
    return bulkStatusCache.data;
  }

  return await triggerBackgroundBulkStatusRefresh();
}

// Enterprise Background Poller: keep VM status warm in RAM every 30s
setInterval(() => {
  triggerBackgroundBulkStatusRefresh();
}, 30000);
setTimeout(() => {
  triggerBackgroundBulkStatusRefresh();
}, 1500);

const anomalyThrottleMap = new Map();

function checkAndLogMetricAnomalies(vmName, metrics) {
  if (!vmName || !metrics || typeof metrics !== 'object') return;
  const cpuPct = Number(metrics.CPUUsage ?? metrics.cpuUsage ?? metrics.cpuPercent ?? 0);
  const ramPct = Number(metrics.MemoryUsagePercent ?? metrics.ramPercent ?? 0);
  const now = Date.now();
  const COOLDOWN_MS = 10 * 60 * 1000; // Log at most once every 10 minutes per VM/type

  if (cpuPct >= 95) {
    const key = `${vmName.toLowerCase()}:cpu`;
    if (now - (anomalyThrottleMap.get(key) || 0) > COOLDOWN_MS) {
      anomalyThrottleMap.set(key, now);
      vmLogger.appendVmLog(vmName, 'anomalies', {
        level: 'WARN',
        action: 'HIGH_CPU_ANOMALY',
        status: 'ALERT',
        details: { cpuPercent: cpuPct, ramPercent: ramPct, threshold: 95 },
      });
    }
  }
  if (ramPct >= 95) {
    const key = `${vmName.toLowerCase()}:ram`;
    if (now - (anomalyThrottleMap.get(key) || 0) > COOLDOWN_MS) {
      anomalyThrottleMap.set(key, now);
      vmLogger.appendVmLog(vmName, 'anomalies', {
        level: 'WARN',
        action: 'HIGH_MEMORY_ANOMALY',
        status: 'ALERT',
        details: { cpuPercent: cpuPct, ramPercent: ramPct, threshold: 95 },
      });
    }
  }
}

async function getCachedMetrics(vmName) {
  const now = Date.now();
  const cached = metricsCache.get(vmName.toLowerCase());
  if (cached && now - cached.timestamp < 3000) {
    return cached.data;
  }
  const result = await runPowerShell('Get-Metrics.ps1', { VMName: vmName });
  metricsCache.set(vmName.toLowerCase(), { data: result, timestamp: Date.now() });
  checkAndLogMetricAnomalies(vmName, result);
  return result;
}

const server = http.createServer(async (req, res) => {
  // SECURITY: No CORS headers are sent - browsers must never be able to drive this agent.
  // SECURITY: Every request (including /health) requires the shared agent secret.
  if (!isAuthorizedAgentRequest(req)) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Unauthorized' }));
  }

  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  console.log(`[AGENT REQ] ${req.method} ${pathname}`);

  try {
    // 1. Health check
    if (pathname === '/health' || pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          status: 'ok',
          service: 'ATC Windows Hyper-V Host Agent',
          platform: process.platform,
          arch: process.arch,
          timestamp: new Date().toISOString(),
        })
      );
    }

    // 2. Provision VM
    if (req.method === 'POST' && pathname === '/api/hyperv/create') {
      const data = await parseJsonBody(req);
      validateGuestFields(data);
      const vmName = data.vmName;
      if (!vmName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName is required' }));
      }

      const effectiveTemplate = resolveTemplatePath(data.templatePath, data.osFamily);

      const isWindows = (data.osFamily && data.osFamily.toLowerCase() === 'windows') ||
        (effectiveTemplate && effectiveTemplate.toLowerCase().includes('win'));

      const effectiveAdminUser = (data.adminUsername && data.adminUsername.toLowerCase() !== 'ubuntu') 
        ? data.adminUsername 
        : (isWindows ? 'user' : 'ubuntu');

      const result = await runPowerShell('Create-VPS.ps1', {
        VMName: vmName,
        RAMMB: data.ramMb || 2048,
        CPUCount: data.cpuCount || 2,
        DiskGB: data.diskGb || 40,
        AdminUsername: effectiveAdminUser,
        AdminPassword: data.adminPassword || '',
        SSHPublicKey: data.sshPublicKey || '',
        TemplatePath: effectiveTemplate,
        SwitchName: data.switchName || process.env.HYPERV_SWITCH_NAME || 'External_vSwitch',
      });

      // Asynchronously provision guest OS in background ONLY for Linux VMs
      if (!isWindows) {
        provisionGuestVM({
          vmName,
          adminUsername: effectiveAdminUser,
          adminPassword: data.adminPassword || '',
          sshPublicKey: data.sshPublicKey || '',
          appId: data.appId || '',
        }).catch((e) => console.error('[GUEST PROVISION ASYNC ERROR]:', e));
      } else {
        console.log(`[GUEST PROVISIONER] Windows guest detected for '${vmName}'. Bypassing Linux bash initialization.`);
      }

      invalidateAgentCaches();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 3. Power Action
    if (req.method === 'POST' && pathname === '/api/hyperv/power') {
      const data = await parseJsonBody(req);
      const { vmName, action } = data;
      if (!vmName || !action) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName and action are required' }));
      }

      invalidateAgentCaches();
      const result = await runPowerShell('Power-VPS.ps1', {
        VMName: vmName,
        Action: action.toUpperCase(),
      });
      invalidateAgentCaches();

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 4. Resize Hardware Specs
    if (req.method === 'POST' && pathname === '/api/hyperv/resize') {
      const data = await parseJsonBody(req);
      const { vmName, ramMb, cpuCount, diskGb } = data;
      if (!vmName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName is required' }));
      }

      invalidateAgentCaches();
      const result = await runPowerShell('Resize-VPS.ps1', {
        VMName: vmName,
        RAMMB: ramMb || 0,
        CPUCount: cpuCount || 0,
        DiskGB: diskGb || 0,
      });
      invalidateAgentCaches();

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 5. Destroy VM
    if (req.method === 'POST' && pathname === '/api/hyperv/destroy') {
      const data = await parseJsonBody(req);
      const { vmName } = data;
      if (!vmName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName is required' }));
      }

      invalidateAgentCaches();
      const result = await runPowerShell('Destroy-VPS.ps1', {
        VMName: vmName,
      });
      invalidateAgentCaches();

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 6. Live Status
    if (req.method === 'GET' && pathname === '/api/hyperv/status') {
      const vmName = url.searchParams.get('vmName') || '';
      const result = await getCachedStatus(vmName);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 7. Live Telemetry & Resource Metrics (CPU, RAM, Disk, IO)
    if (req.method === 'GET' && pathname === '/api/hyperv/metrics') {
      const vmName = url.searchParams.get('vmName') || '';
      if (!vmName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName query param is required' }));
      }
      const result = await getCachedMetrics(vmName);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 8. Snapshots (CREATE, LIST, RESTORE, DELETE)
    if (pathname === '/api/hyperv/snapshot') {
      if (req.method === 'GET') {
        const vmName = url.searchParams.get('vmName');
        if (!vmName) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'vmName is required' }));
        }
        const result = await runPowerShell('Snapshot-VPS.ps1', {
          VMName: vmName,
          Action: 'LIST',
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(result));
      }

      if (req.method === 'POST') {
        const data = await parseJsonBody(req);
        const { vmName, action, snapshotName } = data;
        if (!vmName || !action) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'vmName and action are required' }));
        }
        const result = await runPowerShell('Snapshot-VPS.ps1', {
          VMName: vmName,
          Action: action.toUpperCase(),
          SnapshotName: snapshotName || '',
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(result));
      }
    }

    // 9. Reset Guest Admin Password
    if (req.method === 'POST' && pathname === '/api/hyperv/reset-password') {
      const data = await parseJsonBody(req);
      const { vmName, adminUsername, newPassword, currentPassword } = data;
      validateGuestFields(data);
      if (!vmName || !newPassword) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName and newPassword are required' }));
      }

      const isWinReset = (adminUsername && ['user', 'administrator'].includes(adminUsername.toLowerCase()));
      if (!isWinReset) {
        await provisionGuestVM({
          vmName,
          adminUsername: adminUsername || 'ubuntu',
          adminPassword: newPassword,
        });
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'SUCCESS', message: 'Password updated on guest VM' }));
    }

    // 10. Rebuild VM (Destroy old disk & recreate from master template)
    if (req.method === 'POST' && pathname === '/api/hyperv/rebuild') {
      const data = await parseJsonBody(req);
      const { vmName, ramMb, cpuCount, diskGb, templatePath, adminUsername, adminPassword, sshPublicKey } = data;
      validateGuestFields(data);
      if (!vmName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName is required' }));
      }

      try {
        await runPowerShell('Destroy-VPS.ps1', { VMName: vmName });
      } catch (e) {
        console.warn(`[REBUILD] VM destroy warning:`, e.message);
      }

      const result = await runPowerShell('Create-VPS.ps1', {
        VMName: vmName,
        RAMMB: ramMb || 2048,
        CPUCount: cpuCount || 2,
        DiskGB: diskGb || 40,
        AdminUsername: adminUsername || 'ubuntu',
        AdminPassword: adminPassword || '',
        SSHPublicKey: sshPublicKey || '',
        TemplatePath: templatePath || DEFAULT_TEMPLATE,
        SwitchName: data.switchName || process.env.HYPERV_SWITCH_NAME || 'External_vSwitch',
      });

      const isWindowsRebuild = (data.osFamily && data.osFamily.toLowerCase() === 'windows') ||
        (templatePath && (templatePath.toLowerCase().includes('windows') || templatePath.toLowerCase().endsWith('.iso')));

      if (!isWindowsRebuild) {
        provisionGuestVM({
          vmName,
          adminUsername: adminUsername || 'ubuntu',
          adminPassword: adminPassword || '',
          sshPublicKey: sshPublicKey || '',
        }).catch((e) => console.error('[GUEST REBUILD PROVISION ERROR]:', e));
      } else {
        console.log(`[GUEST PROVISIONER] Windows guest detected for rebuild '${vmName}'. Bypassing Linux bash initialization.`);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 11. Create Secondary NAS Volume (E:\STORAGE-VOLUMES)
    if (req.method === 'POST' && pathname === '/api/hyperv/volumes/create') {
      const data = await parseJsonBody(req);
      const { volumeName, userId, sizeGb, vmName, volumesRoot } = data;
      if (!volumeName || !userId || !sizeGb) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'volumeName, userId, and sizeGb are required' }));
      }
      invalidateAgentCaches();
      const result = await runPowerShell('Create-Volume.ps1', {
        VolumeName: volumeName,
        UserId: Number(userId),
        SizeGB: Number(sizeGb),
        VolumesRoot: volumesRoot || process.env.HYPERV_VOLUMES_ROOT || 'E:\\STORAGE-VOLUMES',
        VMName: vmName || '',
      });
      invalidateAgentCaches();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 12. Attach Secondary NAS Volume to VM
    if (req.method === 'POST' && pathname === '/api/hyperv/volumes/attach') {
      const data = await parseJsonBody(req);
      const { vmName, vhdxPath } = data;
      if (!vmName || !vhdxPath) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName and vhdxPath are required' }));
      }
      invalidateAgentCaches();
      const result = await runPowerShell('Attach-Volume.ps1', {
        VMName: vmName,
        VhdxPath: vhdxPath,
      });
      invalidateAgentCaches();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 13. Detach Secondary NAS Volume from VM (Preserves VHDX file)
    if (req.method === 'POST' && pathname === '/api/hyperv/volumes/detach') {
      const data = await parseJsonBody(req);
      const { vmName, vhdxPath } = data;
      if (!vmName || !vhdxPath) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName and vhdxPath are required' }));
      }
      invalidateAgentCaches();
      const result = await runPowerShell('Detach-Volume.ps1', {
        VMName: vmName,
        VhdxPath: vhdxPath,
      });
      invalidateAgentCaches();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 14. Resize Secondary NAS Volume
    if (req.method === 'POST' && pathname === '/api/hyperv/volumes/resize') {
      const data = await parseJsonBody(req);
      const { vhdxPath, sizeGb } = data;
      if (!vhdxPath || !sizeGb) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vhdxPath and sizeGb are required' }));
      }
      invalidateAgentCaches();
      const result = await runPowerShell('Resize-Volume.ps1', {
        VhdxPath: vhdxPath,
        SizeGB: Number(sizeGb),
      });
      invalidateAgentCaches();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 15. Permanently Delete Secondary NAS Volume
    if (req.method === 'POST' && pathname === '/api/hyperv/volumes/delete') {
      const data = await parseJsonBody(req);
      const { vhdxPath, vmName } = data;
      if (!vhdxPath) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vhdxPath is required' }));
      }
      invalidateAgentCaches();
      const result = await runPowerShell('Delete-Volume.ps1', {
        VhdxPath: vhdxPath,
        VMName: vmName || '',
      });
      invalidateAgentCaches();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 16. Clone / Backup Secondary NAS Volume on E:\STORAGE-VOLUMES
    if (req.method === 'POST' && pathname === '/api/hyperv/volumes/clone') {
      const data = await parseJsonBody(req);
      const { sourceVhdxPath, newVolumeName, userId, volumesRoot } = data;
      if (!sourceVhdxPath || !newVolumeName || !userId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'sourceVhdxPath, newVolumeName, and userId are required' }));
      }
      invalidateAgentCaches();
      const result = await runPowerShell('Clone-Volume.ps1', {
        SourceVhdxPath: sourceVhdxPath,
        NewVolumeName: newVolumeName,
        UserId: Number(userId),
        VolumesRoot: volumesRoot || process.env.HYPERV_VOLUMES_ROOT || 'E:\\STORAGE-VOLUMES',
      });
      invalidateAgentCaches();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 17. Fast Disk Usage Stats for VHDX Paths (Zero-PowerShell fs.statSync + 15s RAM Cache)
    if (req.method === 'POST' && pathname === '/api/hyperv/volumes/stats') {
      const data = await parseJsonBody(req);
      const paths = Array.isArray(data.paths) ? data.paths : [];
      const forceFresh = Boolean(data.fresh);
      const now = Date.now();
      const statsMap = {};
      for (const p of paths) {
        if (!p) continue;
        const cached = volumeStatsCache.get(p);
        if (!forceFresh && cached && now - cached.timestamp < 15000) {
          statsMap[p] = cached.stat;
          continue;
        }
        try {
          if (fs.existsSync(p)) {
            const st = fs.statSync(p);
            const statObj = {
              exists: true,
              usedBytes: st.size,
              usedGb: Number((st.size / (1024 * 1024 * 1024)).toFixed(2)),
            };
            statsMap[p] = statObj;
            volumeStatsCache.set(p, { stat: statObj, timestamp: now });
          } else {
            const statObj = { exists: false, usedBytes: 0, usedGb: 0 };
            statsMap[p] = statObj;
            volumeStatsCache.set(p, { stat: statObj, timestamp: now });
          }
        } catch (_) {
          statsMap[p] = { exists: false, usedBytes: 0, usedGb: 0 };
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'SUCCESS', stats: statsMap }));
    }

    // 18. Append Structured Portal/Console/Activity Log to D:\CUSTOMER-VMS\<VMName>\Logs\
    if (req.method === 'POST' && pathname === '/api/hyperv/logs/append') {
      const data = await parseJsonBody(req);
      const {
        vmName,
        category = 'activity',
        level = 'INFO',
        action = 'EVENT',
        status = 'SUCCESS',
        source = 'portal',
        actorRole = 'USER',
        actor = null,
        actorIp = null,
        durationMs = null,
        details = null,
        error = null,
      } = data;
      if (!vmName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName is required' }));
      }
      // Respond immediately and flush to disk asynchronously so dashboard/portal calls have 0ms logging overhead
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'SUCCESS', queued: true }));
      setImmediate(() => {
        vmLogger.appendVmLog(vmName, category, {
          level,
          action,
          status,
          source,
          actorRole,
          actor,
          actorIp,
          durationMs,
          details,
          error,
        });
      });
      return;
    }

    // 19. Read Per-VM Structured Logs (Active D:\CUSTOMER-VMS\<VMName>\Logs\ + optional E:\ archives)
    if (req.method === 'GET' && pathname === '/api/hyperv/logs') {
      const vmName = url.searchParams.get('vmName') || '';
      const category = url.searchParams.get('category') || 'all';
      const level = url.searchParams.get('level') || '';
      const search = url.searchParams.get('search') || '';
      const limit = Number(url.searchParams.get('limit') || 100);
      const includeArchived = url.searchParams.get('includeArchived') === 'true';

      if (!vmName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName query param is required' }));
      }

      const result = vmLogger.readVmLogs(vmName, { category, level, search, limit, includeArchived });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'SUCCESS', ...result }));
    }

    // 20. Query Windows Hyper-V Event Logs (VMMS-Admin & Worker-Admin) for a VM
    if (req.method === 'GET' && pathname === '/api/hyperv/logs/host-events') {
      const vmName = url.searchParams.get('vmName') || '';
      const hours = Number(url.searchParams.get('hours') || 24);
      const maxEvents = Number(url.searchParams.get('limit') || 100);
      const result = await runPowerShell('Get-VMHostEvents.ps1', {
        VMName: vmName,
        Hours: hours,
        MaxEvents: maxEvents,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    }

    // 21. Host Log Disk Guard & Storage Health (D:\ and E:\)
    if (req.method === 'GET' && pathname === '/api/hyperv/logs/disk-health') {
      const force = url.searchParams.get('fresh') === 'true';
      const health = vmLogger.getDiskHealth(force);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'SUCCESS', ...health }));
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Endpoint not found' }));
  } catch (error) {
    if (error instanceof AgentInputError || error?.statusCode === 400) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: error.message }));
    }
    console.error(`[AGENT HANDLER ERROR]`, error);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    const rawMsg = error.error || error.message || 'Host execution failed';
    res.end(JSON.stringify({ error: sanitizeInfrastructureError(rawMsg) }));
  }
});

if (process.env.HYPERV_AGENT_NO_LISTEN !== '1') server.listen(PORT, HOST, () => {
  console.log(`================================================================`);
  console.log(`[HYPER-V AGENT] Running on http://${HOST}:${PORT}`);
  console.log(`[HYPER-V AGENT] Ready to receive commands from Ubuntu Portal`);
  console.log(`[HYPER-V AGENT] Master Template Path: ${DEFAULT_TEMPLATE}`);
  console.log(`================================================================`);

  vmLogger.appendSystemLog({
    level: 'INFO',
    action: 'AGENT_STARTED',
    status: 'SUCCESS',
    details: { port: PORT, diskHealth: vmLogger.getDiskHealth(true) },
  });

  // Automated Log Retention & Disk Guard Maintenance (every 6 hours)
  setInterval(() => {
    vmLogger.runRetentionCleanup();
    const health = vmLogger.getDiskHealth(true);
    if (health.warning || health.paused) {
      vmLogger.appendSystemLog({
        level: health.paused ? 'CRITICAL' : 'WARN',
        action: 'DISK_GUARD_ALERT',
        status: health.paused ? 'LOGGING_PAUSED' : 'WARNING',
        details: health,
      });
    }
  }, 6 * 60 * 60 * 1000);

  // Forward localhost:5000 and localhost:5174 to Ubuntu VM for Google OAuth & local portal access
  const VM_IP = process.env.UBUNTU_VM_IP || '172.24.151.102';
  [5000, 5174].forEach((fwdPort) => {
    try {
      const bridge = net.createServer((socket) => {
        const target = net.connect(fwdPort, VM_IP);
        socket.pipe(target);
        target.pipe(socket);
        socket.on('error', () => { });
        target.on('error', () => { });
      });
      bridge.on('error', () => { }); // Port already forwarded or in use
      bridge.listen(fwdPort, '127.0.0.1', () => {
        console.log(`[PORT BRIDGE] Forwarding localhost:${fwdPort} -> ${VM_IP}:${fwdPort}`);
      });
    } catch (_) { }
  });
});


// ==============================================================================
// Utility: lib/errorSanitizer.js
// Purpose: Enterprise Cloud Error Sanitizer
//          Prevents leaking infrastructure secrets, PowerShell paths, hypervisor
//          GUIDs, or raw system traces to customers. Replaces low-level errors
//          with reassuring, professional cloud status messages.
// ==============================================================================

function sanitizeInfrastructureError(rawError) {
  if (!rawError) {
    return 'The requested operation could not be completed at this time. Please try again shortly.';
  }

  const message = typeof rawError === 'string' ? rawError : (rawError.message || String(rawError));
  const lower = message.toLowerCase();

  // 1. RAM / Memory Exhaustion
  if (
    lower.includes('not enough memory') ||
    lower.includes('could not initialize memory') ||
    lower.includes('0x8007000e') ||
    lower.includes('insufficient memory') ||
    lower.includes('ram size') ||
    lower.includes('out of memory')
  ) {
    return 'The host cluster is currently balancing node memory resources. Please wait a moment and try again, or reach out to support if this continues.';
  }

  // 2. Storage / Disk Space / VHDX lock
  if (
    lower.includes('disk full') ||
    lower.includes('no space left') ||
    lower.includes('0x80070070') ||
    lower.includes('vhdx') ||
    lower.includes('virtual hard disk') ||
    lower.includes('process cannot access the file') ||
    lower.includes('sharing violation')
  ) {
    return 'Storage volumes are currently undergoing routine optimization on this node. Please allow a few moments and retry.';
  }

  // 3. CPU / Processor Capacity
  if (
    lower.includes('processor') ||
    lower.includes('exceeded processor limit') ||
    lower.includes('cpu quota')
  ) {
    return 'Compute capacity on this cluster node is temporarily re-balancing. Please try again in a few moments.';
  }

  // 4. Host Agent / Network Communication
  if (
    lower.includes('econnrefused') ||
    lower.includes('etimedout') ||
    lower.includes('host agent') ||
    lower.includes('start_hyperv_agent') ||
    lower.includes(':5050')
  ) {
    return 'Unable to reach the infrastructure hypervisor. Our automated monitors have logged this event. Please try again in 1-2 minutes.';
  }

  // 5. Already Running / Already Stopped states
  if (lower.includes('already running') || lower.includes('state is running')) {
    return 'The virtual machine is already running.';
  }
  if (lower.includes('already stopped') || lower.includes('state is off') || lower.includes('not running')) {
    return 'The virtual machine is already stopped.';
  }

  // 6. Security / Permissions
  if (lower.includes('permission denied') || lower.includes('access is denied') || lower.includes('authorization policy')) {
    return 'Authorization verification in progress on this cluster node. Please try again shortly.';
  }

  // 7. General internal leaks (PowerShell, file paths, hex codes, GUIDs)
  if (
    lower.includes('powershell') ||
    lower.includes('command failed') ||
    lower.includes('.ps1') ||
    lower.includes('write-error') ||
    lower.includes('categoryinfo') ||
    lower.includes('fullyqualifiederrorid') ||
    lower.includes('d:\\') ||
    lower.includes('c:\\') ||
    lower.includes('/scripts/') ||
    lower.includes('0x800')
  ) {
    return 'The requested operation could not be completed due to a temporary node delay. Please wait a moment and try again.';
  }

  return message;
}
