// ==============================================================================
// Middleware: middleware/httpSecurityLogger.js
// Purpose: SOC / SIEM-Ready Async HTTP Access & Attack-Detection Logger
//          - Writes non-blocking JSONL to /var/log/atechconsult/ on Linux
//            (http-access.jsonl, security.jsonl, security.log)
//          - Ready for Splunk Universal Forwarder, Wazuh Agent, and Fail2Ban
//          - Real-time detection of:
//              * Login/OTP Brute Force (8+ 401/403/429 in 5 min from 1 IP)
//              * HTTP Flood / DDoS spikes (120+ reqs / 10s from 1 IP)
//              * Web Attack Probes (SQLi, XSS, LFI/Path Traversal, Scanners)
//          - Zero-blocking (fs.promises.appendFile) so dashboard stays <15ms
// ==============================================================================

import fs from 'fs';
import path from 'path';
import { extractClientIp, logSecurityEvent } from '../services/auditLogService.js';
import { buildTimestamps, redactSensitive } from '../lib/vmLogger.js';

const LOG_DIR =
  process.env.PORTAL_LOG_DIR ||
  (process.platform === 'linux' ? '/var/log/atechconsult' : 'D:\\SYSTEM-LOGS\\portal');

const ACCESS_LOG_FILE = path.join(LOG_DIR, 'http-access.jsonl');
const SECURITY_JSONL_FILE = path.join(LOG_DIR, 'security.jsonl');
const SECURITY_TABLE_FILE = path.join(LOG_DIR, 'security.log');

// Ensure log directory exists (best-effort; falls back to ./logs if permission denied)
let activeLogDir = LOG_DIR;
try {
  if (!fs.existsSync(activeLogDir)) {
    fs.mkdirSync(activeLogDir, { recursive: true });
  }
  fs.accessSync(activeLogDir, fs.constants.W_OK);
} catch (_) {
  activeLogDir = path.join(process.cwd(), 'logs');
  try {
    if (!fs.existsSync(activeLogDir)) fs.mkdirSync(activeLogDir, { recursive: true });
  } catch (__) {}
}

const resolvedAccessFile = path.join(activeLogDir, 'http-access.jsonl');
const resolvedSecJsonl = path.join(activeLogDir, 'security.jsonl');
const resolvedSecTable = path.join(activeLogDir, 'security.log');

// Static asset extensions to skip from access logs (high signal-to-noise for SIEM)
const STATIC_EXT_RE = /\.(js|css|map|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|webp)$/i;

// Web attack signatures (SQLi, XSS, Path Traversal, Common Recon Scanners)
const ATTACK_URL_PATTERNS = [
  { type: 'SQLI_PROBE', re: /(\bunion\b.*\bselect\b|\bor\b\s+1\s*=\s*1|'--|\bsleep\s*\(|\bbenchmark\s*\(|information_schema)/i },
  { type: 'XSS_PROBE', re: /(<script|javascript:|onerror\s*=|onload\s*=|%3cscript)/i },
  { type: 'LFI_TRAVERSAL', re: /(\.\.\/|\.\.\\|%2e%2e%2f|\/etc\/passwd|win\.ini|boot\.ini)/i },
  { type: 'RECON_SCANNER', re: /(\/\.env|\/\.git|\/wp-admin|\/wp-login|\/xmlrpc\.php|\/phpmyadmin|\/admin\.php|\/shell\.php|\/config\.php|\/actuator)/i },
];

const SCANNER_UA_RE = /(sqlmap|nikto|nmap|masscan|dirbuster|gobuster|wpscan|acunetix|nessus|openvas|zgrab|hydra|burpsuite)/i;

// In-memory sliding windows (auto-pruned every 5 minutes to prevent memory growth)
const authFailuresByIp = new Map(); // ip -> number[] timestamps
const reqWindowByIp = new Map();    // ip -> number[] timestamps
const alertCooldownByKey = new Map(); // "type:ip" -> lastAlertMs

const BRUTE_FORCE_WINDOW_MS = 5 * 60 * 1000;
const BRUTE_FORCE_THRESHOLD = 8;
const FLOOD_WINDOW_MS = 10 * 1000;
const FLOOD_THRESHOLD = 120;
const ALERT_COOLDOWN_MS = 30 * 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [ip, arr] of authFailuresByIp.entries()) {
    const fresh = arr.filter((t) => now - t < BRUTE_FORCE_WINDOW_MS);
    if (fresh.length === 0) authFailuresByIp.delete(ip);
    else authFailuresByIp.set(ip, fresh);
  }
  for (const [ip, arr] of reqWindowByIp.entries()) {
    const fresh = arr.filter((t) => now - t < FLOOD_WINDOW_MS);
    if (fresh.length === 0) reqWindowByIp.delete(ip);
    else reqWindowByIp.set(ip, fresh);
  }
  for (const [k, t] of alertCooldownByKey.entries()) {
    if (now - t > ALERT_COOLDOWN_MS) alertCooldownByKey.delete(k);
  }
}, 5 * 60 * 1000).unref();

function padCol(val, width) {
  const s = String(val ?? '-').replace(/\r?\n/g, ' ');
  return s.length > width ? `${s.slice(0, Math.max(1, width - 3))}...` : s.padEnd(width, ' ');
}

function appendAsync(filePath, line) {
  fs.promises.appendFile(filePath, line, 'utf8').catch(() => {});
}

let tableHeaderWritten = false;
function writeSecurityEventToDisk(record) {
  appendAsync(resolvedSecJsonl, `${JSON.stringify(record)}\n`);

  if (!tableHeaderWritten) {
    tableHeaderWritten = true;
    try {
      if (!fs.existsSync(resolvedSecTable) || fs.statSync(resolvedSecTable).size === 0) {
        const bar = '='.repeat(150);
        const sep = '-'.repeat(150);
        const hdr = [
          padCol('DATE', 10),
          padCol('TIME', 8),
          padCol('LEVEL', 8),
          padCol('PUBLIC IP', 16),
          padCol('METHOD', 7),
          padCol('STATUS', 6),
          padCol('EVENT', 22),
          'DETAILS',
        ].join(' | ');
        appendAsync(resolvedSecTable, `${bar}\n  ATECH CONSULT PORTAL - LINUX SOC SECURITY & ATTACK LOG\n${bar}\n${hdr}\n${sep}\n`);
      }
    } catch (_) {}
  }

  const row =
    [
      padCol(record.date, 10),
      padCol(record.time, 8),
      padCol(record.level, 8),
      padCol(record.publicIp, 16),
      padCol(record.method, 7),
      padCol(record.statusCode, 6),
      padCol(record.event, 22),
      `${record.path} | ${record.reason || ''}`,
    ].join(' | ') + '\n';

  appendAsync(resolvedSecTable, row);
}

async function maybeSendSecurityAlert(type, ip, summary) {
  const key = `${type}:${ip}`;
  const now = Date.now();
  if (now - (alertCooldownByKey.get(key) || 0) < ALERT_COOLDOWN_MS) return;
  alertCooldownByKey.set(key, now);

  logSecurityEvent({
    action: type,
    ipAddress: ip,
    result: 'ALERT',
    actorRole: 'SYSTEM',
    details: { summary, logDir: activeLogDir },
  }).catch(() => {});

  try {
    const { sendVmFailureAlertToSupport } = await import('../services/emailService.js');
    await sendVmFailureAlertToSupport({
      vmName: 'PORTAL-WAF-SOC',
      vmId: 0,
      customerEmail: process.env.SMTP_ALERTS_USER || 'alerts@atechconsult.com',
      customerName: 'Atech Portal SOC Monitor',
      action: type,
      error: `${summary} (Source IP: ${ip})`,
      scriptName: 'httpSecurityLogger',
      hostStatus: 'Online',
    });
  } catch (_) {}
}

function detectAttackSignature(rawUrl, userAgent) {
  let decoded = rawUrl;
  try {
    decoded = decodeURIComponent(rawUrl);
  } catch (_) {}

  for (const pat of ATTACK_URL_PATTERNS) {
    if (pat.re.test(decoded) || pat.re.test(rawUrl)) {
      return pat.type;
    }
  }
  if (userAgent && SCANNER_UA_RE.test(userAgent)) {
    return 'SCANNER_USER_AGENT';
  }
  return null;
}

export function httpSecurityLogger(req, res, next) {
  const rawUrl = req.originalUrl || req.url || '/';
  const cleanPath = rawUrl.split('?')[0];

  // Skip static asset noise
  if (STATIC_EXT_RE.test(cleanPath) || cleanPath === '/api/health') {
    return next();
  }

  const startedAt = Date.now();
  const publicIp = extractClientIp(req) || 'unknown';
  const userAgent = String(req.headers?.['user-agent'] || '').slice(0, 200);

  // 1. Sliding window HTTP flood / DDoS spike detection
  const now = startedAt;
  const reqTimes = (reqWindowByIp.get(publicIp) || []).filter((t) => now - t < FLOOD_WINDOW_MS);
  reqTimes.push(now);
  reqWindowByIp.set(publicIp, reqTimes);

  const isFlood = reqTimes.length === FLOOD_THRESHOLD;

  // 2. Attack signature detection on URL & User-Agent
  const attackType = detectAttackSignature(rawUrl, userAgent);

  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    const statusCode = res.statusCode;
    const ts = buildTimestamps(new Date());
    const safeUrl = redactSensitive(rawUrl);

    const user = req.user || req.adminUser || null;
    const actorEmail = user?.email || null;
    const actorRole = user?.role ? String(user.role).toUpperCase() : (user ? 'USER' : 'ANON');

    // A. Standard HTTP Access Log (Splunk / Wazuh ready)
    const accessRecord = {
      date: ts.date,
      time: ts.time,
      timestamp: ts.timestamp,
      method: req.method,
      path: safeUrl,
      statusCode,
      durationMs,
      publicIp,
      actorRole,
      actor: actorEmail,
      userAgent,
    };
    appendAsync(resolvedAccessFile, `${JSON.stringify(accessRecord)}\n`);

    // B. Security / Attack Log triggers
    if (attackType) {
      writeSecurityEventToDisk({
        ...accessRecord,
        level: 'WARN',
        event: attackType,
        reason: `Matched ${attackType} signature`,
      });
      logSecurityEvent({
        userId: user?.userId || null,
        action: attackType,
        ipAddress: publicIp,
        result: 'BLOCKED_OR_LOGGED',
        actorRole,
        details: { method: req.method, path: safeUrl, statusCode, userAgent },
      }).catch(() => {});
    }

    if (isFlood) {
      const msg = `HTTP flood spike detected: ${FLOOD_THRESHOLD}+ requests in ${FLOOD_WINDOW_MS / 1000}s`;
      writeSecurityEventToDisk({
        ...accessRecord,
        level: 'CRITICAL',
        event: 'HTTP_FLOOD_DETECTED',
        reason: msg,
      });
      maybeSendSecurityAlert('HTTP_FLOOD_DETECTED', publicIp, msg);
    }

    // C. Brute-Force / Rate-Limit Tracking on Auth & Sensitive Endpoints
    const isAuthEndpoint = cleanPath.startsWith('/api/auth') || cleanPath.includes('login') || cleanPath.includes('otp');
    if (statusCode === 429 || (isAuthEndpoint && (statusCode === 401 || statusCode === 403))) {
      writeSecurityEventToDisk({
        ...accessRecord,
        level: statusCode === 429 ? 'WARN' : 'INFO',
        event: statusCode === 429 ? 'RATE_LIMIT_HIT' : 'AUTH_FAILURE',
        reason: statusCode === 429 ? 'Exceeded rate limit threshold' : 'Authentication rejected',
      });

      const failTimes = (authFailuresByIp.get(publicIp) || []).filter((t) => now - t < BRUTE_FORCE_WINDOW_MS);
      failTimes.push(now);
      authFailuresByIp.set(publicIp, failTimes);

      if (failTimes.length >= BRUTE_FORCE_THRESHOLD) {
        const msg = `Possible brute-force attack: ${failTimes.length} auth/rate-limit failures in 5 minutes`;
        writeSecurityEventToDisk({
          ...accessRecord,
          level: 'CRITICAL',
          event: 'BRUTE_FORCE_DETECTED',
          reason: msg,
        });
        maybeSendSecurityAlert('BRUTE_FORCE_DETECTED', publicIp, msg);
      }
    }
  });

  next();
}

export default httpSecurityLogger;
