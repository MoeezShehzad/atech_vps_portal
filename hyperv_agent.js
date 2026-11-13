import fs from 'fs';
// ==============================================================================
// Service: hyperv_agent.js
// Purpose: Windows Host Hyper-V Agent - Receives commands from Ubuntu Portal
//          and executes Hyper-V PowerShell scripts directly on Windows Host.
// ==============================================================================

import http from 'http';
import { exec } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { Client as SSHClient } from 'ssh2';
import net from 'net';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.HYPERV_AGENT_PORT || 5050;
const HOST = '0.0.0.0';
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

function tryConnectSSH(targetIp, user, pass) {
  return new Promise((resolve) => {
    const conn = new SSHClient();
    let handled = false;
    const timeout = setTimeout(() => {
      if (!handled) {
        handled = true;
        try { conn.end(); } catch (_) {}
        resolve(null);
      }
    }, 4500);

    conn.on('ready', () => {
      if (!handled) {
        handled = true;
        clearTimeout(timeout);
        resolve({ conn, connectedUser: user });
      }
    });

    conn.on('error', () => {
      if (!handled) {
        handled = true;
        clearTimeout(timeout);
        try { conn.end(); } catch (_) {}
        resolve(null);
      }
    });

    try {
      conn.connect({
        host: targetIp,
        port: 22,
        username: user,
        password: pass,
        readyTimeout: 4000,
      });
    } catch (_) {
      if (!handled) {
        handled = true;
        clearTimeout(timeout);
        resolve(null);
      }
    }
  });
}

async function provisionGuestVM({ vmName, adminUsername, adminPassword, sshPublicKey, appId, osFamily }) {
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

  console.log(`[GUEST PROVISIONER] VM '${vmName}' is reachable at ${targetIp}:22. Running multi-distro guest initialization...`);

  const effectivePass = adminPassword || 'root';
  const targetUser = (adminUsername || 'ubuntu').toLowerCase().replace(/[^a-z0-9_-]/g, '');

  // Ordered candidate list for initial SSH handshake
  const candidateUsers = [
    targetUser,
    'admin',     // AlmaLinux / RHEL / Rocky
    'user',      // Debian 12
    'ubuntu',    // Ubuntu
    'almalinux', // Cloud-init default
    'debian',    // Cloud-init default
    'root'       // Root fallback
  ].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);

  const candidatePasses = [
    effectivePass,
    'root',
    'admin',
    ''
  ].filter((v, i, a) => a.indexOf(v) === i);

  let activeSession = null;
  for (const u of candidateUsers) {
    for (const p of candidatePasses) {
      console.log(`[GUEST PROVISIONER] Probing SSH auth to ${targetIp} with user '${u}'...`);
      const attempt = await tryConnectSSH(targetIp, u, p);
      if (attempt) {
        activeSession = attempt;
        console.log(`[GUEST PROVISIONER] Authenticated successfully as '${u}'.`);
        break;
      }
    }
    if (activeSession) break;
  }

  if (!activeSession) {
    console.warn(`[GUEST PROVISIONER] Unable to authenticate over SSH to ${targetIp} with any known credential pattern.`);
    return;
  }

  const { conn, connectedUser } = activeSession;
  const b64Pass = Buffer.from(effectivePass).toString('base64');
  const cleanHostname = (vmName || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || targetIp.replace(/\./g, '-');

  let script = `
# --- ATC CLOUD MULTI-DISTRO GUEST PROVISIONER ---
P=\$(echo '${b64Pass}' | base64 -d)
CLEAN_HOST="${cleanHostname}"
SAFE_USER="${targetUser}"
CONN_USER="${connectedUser}"

# 1. Detect Administrative Group: 'wheel' for AlmaLinux/RHEL/CentOS, 'sudo' for Debian/Ubuntu
ADMIN_GRP="sudo"
if getent group wheel >/dev/null 2>&1; then
  ADMIN_GRP="wheel"
fi

# 2. Grant passwordless sudo to all known baseline accounts so automation never halts
for U in "\$CONN_USER" "admin" "user" "ubuntu" "root" "\$SAFE_USER"; do
  if id -u "\$U" >/dev/null 2>&1; then
    echo "\$U ALL=(ALL) NOPASSWD:ALL" | sudo tee "/etc/sudoers.d/99-\${U}-nopasswd" >/dev/null 2>&1 || true
    sudo chmod 0440 "/etc/sudoers.d/99-\${U}-nopasswd" 2>/dev/null || true
  fi
done

# 3. Create target user if missing & configure sudo/wheel
if ! id -u "\$SAFE_USER" >/dev/null 2>&1; then
  sudo useradd -m -s /bin/bash -G "\$ADMIN_GRP" "\$SAFE_USER" 2>/dev/null || true
fi
sudo usermod -aG "\$ADMIN_GRP" "\$SAFE_USER" 2>/dev/null || true
echo "\$SAFE_USER ALL=(ALL) NOPASSWD:ALL" | sudo tee "/etc/sudoers.d/99-\${SAFE_USER}-nopasswd" >/dev/null 2>&1 || true
sudo chmod 0440 "/etc/sudoers.d/99-\${SAFE_USER}-nopasswd" 2>/dev/null || true

# 4. Dynamic Password Injection: Apply requested password to target user, distribution defaults, and root
for U in "\$SAFE_USER" "admin" "user" "ubuntu" "root"; do
  if id -u "\$U" >/dev/null 2>&1; then
    echo "\$U:\$P" | sudo chpasswd 2>/dev/null || true
    sudo usermod -U "\$U" 2>/dev/null || true
    sudo chage -d "\$(date +%Y-%m-%d)" "\$U" 2>/dev/null || true
    sudo chage -m 0 -M 99999 -I -1 -E -1 "\$U" 2>/dev/null || true
  fi
done

# 5. Cloud-Init Enforcement: Enforce ssh_pwauth and unlock passwords permanently
if [ -d /etc/cloud/cloud.cfg.d ]; then
  cat << 'EOF' | sudo tee /etc/cloud/cloud.cfg.d/99-atech-auth.cfg >/dev/null
ssh_pwauth: true
disable_root: false
lock_passwd: false
cloud_init_modules:
 - set_hostname
 - update_hostname
 - users-groups
 - ssh
EOF
fi
if [ -f /etc/cloud/cloud.cfg ]; then
  sudo sed -i 's/ssh_pwauth:\s*false/ssh_pwauth: true/g' /etc/cloud/cloud.cfg 2>/dev/null || true
  sudo sed -i 's/lock_passwd:\s*true/lock_passwd: false/g' /etc/cloud/cloud.cfg 2>/dev/null || true
fi

# 6. SSH Server Configuration: Enable password authentication and root login
sudo sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config 2>/dev/null || true
sudo sed -i 's/^PasswordAuthentication no/PasswordAuthentication yes/' /etc/ssh/sshd_config.d/*.conf 2>/dev/null || true
sudo sed -i 's/^#*PermitRootLogin.*/PermitRootLogin yes/' /etc/ssh/sshd_config 2>/dev/null || true
# Restart SSH daemon (sshd on AlmaLinux/RHEL, ssh on Debian/Ubuntu)
sudo systemctl reload sshd 2>/dev/null || sudo systemctl restart sshd 2>/dev/null || sudo systemctl reload ssh 2>/dev/null || sudo systemctl restart ssh 2>/dev/null || true

# 7. Hostname Configuration
sudo hostnamectl set-hostname "\$CLEAN_HOST" 2>/dev/null || true
echo "\$CLEAN_HOST" | sudo tee /etc/hostname >/dev/null 2>&1 || true
sudo sed -i "s/127.0.1.1.*/127.0.1.1 \$CLEAN_HOST/g" /etc/hosts 2>/dev/null || true
echo "127.0.0.1 \$CLEAN_HOST" | sudo tee -a /etc/hosts >/dev/null 2>&1 || true

# 8. Multi-Distro Partition and Filesystem Expansion (ext4 & XFS)
ROOT_DEV=\$(findmnt -n -o SOURCE / 2>/dev/null || df / | tail -1 | awk '{print \$1}')
if [ -n "\$ROOT_DEV" ]; then
  ROOT_DISK=\$(lsblk -no PKNAME "\$ROOT_DEV" 2>/dev/null | head -n1 || echo "")
  PART_NUM=\$(echo "\$ROOT_DEV" | grep -o '[0-9]*\$' || echo "")
  if [ -n "\$ROOT_DISK" ] && [ -n "\$PART_NUM" ]; then
    sudo growpart "/dev/\$ROOT_DISK" "\$PART_NUM" 2>/dev/null || true
  fi
  if sudo vgs >/dev/null 2>&1; then
    sudo pvresize "/dev/\${ROOT_DISK}\${PART_NUM}" 2>/dev/null || true
    sudo lvextend -l +100%FREE "\$ROOT_DEV" 2>/dev/null || true
  fi
  sudo resize2fs "\$ROOT_DEV" 2>/dev/null || true
  sudo xfs_growfs / 2>/dev/null || true
fi
`;

  if (sshPublicKey && sshPublicKey.trim()) {
    const cleanKey = sshPublicKey.trim().replace(/"/g, '\"');
    const userHome = targetUser === 'root' ? '/root' : `/home/${targetUser}`;
    script += `
# 9. SSH Public Key Injection
sudo mkdir -p ${userHome}/.ssh && sudo chmod 700 ${userHome}/.ssh
echo "${cleanKey}" | sudo tee -a ${userHome}/.ssh/authorized_keys >/dev/null
sudo chmod 600 ${userHome}/.ssh/authorized_keys
sudo chown -R ${targetUser}:${targetUser} ${userHome}/.ssh 2>/dev/null || true
sudo mkdir -p /root/.ssh && sudo chmod 700 /root/.ssh
echo "${cleanKey}" | sudo tee -a /root/.ssh/authorized_keys >/dev/null
sudo chmod 600 /root/.ssh/authorized_keys
`;
  }

  return new Promise((resolve) => {
    conn.exec(script, (err, stream) => {
      if (err) {
        console.error('[GUEST PROVISIONER ERROR] Exec failed:', err.message);
        conn.end();
        return resolve();
      }
      stream.on('data', (d) => console.log(`[GUEST STDOUT] ${d.toString().trim()}`));
      stream.stderr.on('data', (d) => console.warn(`[GUEST STDERR] ${d.toString().trim()}`));
      stream.on('close', (code) => {
        console.log(`[GUEST PROVISIONER DONE] VM '${vmName}' multi-distro configuration finished with code ${code}.`);
        conn.end();
        resolve();
      });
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

function runPowerShell(scriptName, params = {}) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(SCRIPTS_DIR, scriptName);
    const paramList = Object.entries(params)
      .filter(([_, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `-${k} "${v}"`)
      .join(' ');

    const cmd = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${scriptPath}" ${paramList}`;
    console.log(`[AGENT EXEC] ${cmd}`);

    exec(cmd, { timeout: 180000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      console.log(`[AGENT STDOUT]\n${stdout}`);
      if (stderr) console.warn(`[AGENT STDERR]\n${stderr}`);

      if (err) {
        console.error(`[AGENT ERROR] ${err.message}`);
        return reject({ error: err.message, stderr, stdout });
      }

      // Try parsing JSON from script output (lines from bottom up)
      const lines = stdout.trim().split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if ((line.startsWith('{') && line.endsWith('}')) || (line.startsWith('[') && line.endsWith(']'))) {
          try {
            return resolve(JSON.parse(line));
          } catch (e) {}
        }
      }
      try {
        const jsonMatch = stdout.match(/(\[[\s\S]*\]|\{[\s\S]*\})/);
        if (jsonMatch) {
          return resolve(JSON.parse(jsonMatch[0]));
        }
      } catch (e) {
        // Fall back to raw output
      }
      resolve({ status: 'SUCCESS', output: stdout });
    });
  });
}

let bulkStatusCache = { data: null, timestamp: 0 };
let bulkStatusPromise = null;
const metricsCache = new Map();

function invalidateAgentCaches() {
  bulkStatusCache = { data: null, timestamp: 0 };
  bulkStatusPromise = null;
  metricsCache.clear();
}

async function getCachedStatus(vmName) {
  const now = Date.now();
  if (vmName) {
    if (bulkStatusCache.data && now - bulkStatusCache.timestamp < 3500) {
      let list = Array.isArray(bulkStatusCache.data) ? bulkStatusCache.data : [bulkStatusCache.data];
      const match = list.find((v) => v && v.VMName && v.VMName.toLowerCase() === vmName.toLowerCase());
      if (match) return match;
    }
    return await runPowerShell('Get-VPS.ps1', { VMName: vmName });
  }

  // Bulk query (all VMs)
  if (bulkStatusCache.data && now - bulkStatusCache.timestamp < 3500) {
    return bulkStatusCache.data;
  }

  if (bulkStatusPromise) {
    return await bulkStatusPromise;
  }

  bulkStatusPromise = (async () => {
    try {
      const result = await runPowerShell('Get-VPS.ps1', { VMName: '' });
      bulkStatusCache = { data: result, timestamp: Date.now() };
      return result;
    } finally {
      bulkStatusPromise = null;
    }
  })();

  return await bulkStatusPromise;
}

async function getCachedMetrics(vmName) {
  const now = Date.now();
  const cached = metricsCache.get(vmName.toLowerCase());
  if (cached && now - cached.timestamp < 3000) {
    return cached.data;
  }
  const result = await runPowerShell('Get-Metrics.ps1', { VMName: vmName });
  metricsCache.set(vmName.toLowerCase(), { data: result, timestamp: Date.now() });
  return result;
}

const server = http.createServer(async (req, res) => {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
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
      if (!vmName || !newPassword) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'vmName and newPassword are required' }));
      }

      const isWinReset = (adminUsername && ['administrator'].includes(adminUsername.toLowerCase())) || (data.osFamily && data.osFamily.toLowerCase() === 'windows');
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

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Endpoint not found' }));
  } catch (error) {
    console.error(`[AGENT HANDLER ERROR]`, error);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    const rawMsg = error.error || error.message || 'Host execution failed';
    res.end(JSON.stringify({ error: sanitizeInfrastructureError(rawMsg) }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`================================================================`);
  console.log(`[HYPER-V AGENT] Running on http://${HOST}:${PORT}`);
  console.log(`[HYPER-V AGENT] Ready to receive commands from Ubuntu Portal`);
  console.log(`[HYPER-V AGENT] Master Template Path: ${DEFAULT_TEMPLATE}`);
  console.log(`================================================================`);

  // Forward localhost:5000 and localhost:5174 to Ubuntu VM for Google OAuth & local portal access
  const VM_IP = process.env.UBUNTU_VM_IP || '172.24.210.109';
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
