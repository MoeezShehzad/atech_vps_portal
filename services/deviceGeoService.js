// ==============================================================================
// Service: services/deviceGeoService.js
// Purpose: Zero-Dependency Device/Browser Parser + Cached Geo-IP Resolver
//          + Env-Configurable Failed-Login Alert Engine (Rolling 5-Min Window)
//          + Separate IP Throttling & Per-(Account+IP) Soft Lockout
//          + Signed "This Was Me / This Wasn't Me" Action Tokens
//          + 90-Day Password Age Nudge Helper
// ==============================================================================

import jwt from 'jsonwebtoken';
import prisma from '../lib/prisma.js';
import { extractClientIp } from './auditLogService.js';
import { buildTimestamps } from '../lib/vmLogger.js';

const PRIVATE_IP_RE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|localhost$|fc00:|fe80:)/i;

// --- ENV-CONFIGURABLE SECURITY THRESHOLDS & WINDOWS ---
const FAILED_WINDOW_MINUTES = Math.max(1, Number(process.env.FAILED_LOGIN_WINDOW_MINUTES || 5));
const FAILED_ALERT_THRESHOLD = Math.max(1, Number(process.env.FAILED_LOGIN_ALERT_THRESHOLD || 3));
const FAILED_LOCKOUT_THRESHOLD = Math.max(FAILED_ALERT_THRESHOLD, Number(process.env.FAILED_LOGIN_LOCKOUT_THRESHOLD || 5));
const FAILED_LOCKOUT_MINUTES = Math.max(1, Number(process.env.FAILED_LOGIN_LOCKOUT_MINUTES || 15));
const FAILED_ALERT_COOLDOWN_MINUTES = Math.max(1, Number(process.env.FAILED_LOGIN_ALERT_COOLDOWN_MINUTES || 30));
const IP_THROTTLE_THRESHOLD = Math.max(5, Number(process.env.IP_LOGIN_THROTTLE_THRESHOLD || 12));
const IP_THROTTLE_WINDOW_MINUTES = Math.max(1, Number(process.env.IP_LOGIN_THROTTLE_WINDOW_MINUTES || 5));
const PASSWORD_MAX_AGE_DAYS = Math.max(30, Number(process.env.PASSWORD_MAX_AGE_DAYS || 90));

const FAILED_WINDOW_MS = FAILED_WINDOW_MINUTES * 60 * 1000;
const FAILED_LOCKOUT_MS = FAILED_LOCKOUT_MINUTES * 60 * 1000;
const FAILED_ALERT_COOLDOWN_MS = FAILED_ALERT_COOLDOWN_MINUTES * 60 * 1000;
const IP_THROTTLE_WINDOW_MS = IP_THROTTLE_WINDOW_MINUTES * 60 * 1000;

const getActionJwtSecret = () => {
  const secret = process.env.SECURITY_ACTION_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('FATAL: SECURITY_ACTION_SECRET or JWT_SECRET must be configured.');
  return secret;
};

// 24-hour in-memory Geo-IP cache so repeated lookups take 0ms
const geoCache = new Map();
const GEO_TTL_MS = 24 * 60 * 60 * 1000;

// Anti-spam cooldown: max 1 alert email per account per 30 minutes (keyed by userId)
const accountAlertCooldown = new Map(); // userId -> lastAlertMs

// Per-(email + ip) soft lockout so an attacker at IP X cannot DoS-lock a victim at IP Y
const failedLockoutMap = new Map(); // "email|ip" -> { count, firstAt, lockedUntil }

// Separate per-IP login failure throttle (prevents credential stuffing across multiple accounts)
const ipThrottleMap = new Map(); // ip -> { timestamps: number[], throttledUntil: number }

setInterval(() => {
  const now = Date.now();
  for (const [k, ts] of accountAlertCooldown.entries()) {
    if (now - ts > FAILED_ALERT_COOLDOWN_MS) accountAlertCooldown.delete(k);
  }
  for (const [k, rec] of failedLockoutMap.entries()) {
    if (now - rec.firstAt > FAILED_WINDOW_MS && now > rec.lockedUntil) {
      failedLockoutMap.delete(k);
    }
  }
  for (const [ip, rec] of ipThrottleMap.entries()) {
    rec.timestamps = rec.timestamps.filter((t) => now - t < IP_THROTTLE_WINDOW_MS);
    if (rec.timestamps.length === 0 && now > rec.throttledUntil) {
      ipThrottleMap.delete(ip);
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * Separate IP-level login throttle: blocks abusive source IPs without locking victims' accounts.
 */
export function checkIpLoginThrottle(req) {
  const ip = extractClientIp(req) || 'unknown';
  const rec = ipThrottleMap.get(ip);
  if (!rec) return { throttled: false, retryAfterMinutes: 0, ip };
  const now = Date.now();
  if (rec.throttledUntil && now < rec.throttledUntil) {
    return {
      throttled: true,
      retryAfterMinutes: Math.max(1, Math.ceil((rec.throttledUntil - now) / 60000)),
      ip,
    };
  }
  return { throttled: false, retryAfterMinutes: 0, ip };
}

export function registerIpLoginFailure(req) {
  const ip = extractClientIp(req) || 'unknown';
  const now = Date.now();
  const rec = ipThrottleMap.get(ip) || { timestamps: [], throttledUntil: 0 };
  rec.timestamps = rec.timestamps.filter((t) => now - t < IP_THROTTLE_WINDOW_MS);
  rec.timestamps.push(now);
  if (rec.timestamps.length >= IP_THROTTLE_THRESHOLD) {
    rec.throttledUntil = now + FAILED_LOCKOUT_MS;
  }
  ipThrottleMap.set(ip, rec);
  return {
    ipCount: rec.timestamps.length,
    throttled: rec.timestamps.length >= IP_THROTTLE_THRESHOLD,
    ip,
  };
}

/**
 * Check whether an (email, ip) pair is currently soft-locked after repeated wrong password attempts.
 */
export function checkLoginSoftLockout(email, req) {
  const ip = extractClientIp(req) || 'unknown';
  const key = `${String(email || '').trim().toLowerCase()}|${ip}`;
  const rec = failedLockoutMap.get(key);
  if (!rec) return { locked: false, retryAfterMinutes: 0, count: 0, ip };
  const now = Date.now();
  if (rec.lockedUntil && now < rec.lockedUntil) {
    const mins = Math.max(1, Math.ceil((rec.lockedUntil - now) / 60000));
    return { locked: true, retryAfterMinutes: mins, count: rec.count, ip };
  }
  return { locked: false, retryAfterMinutes: 0, count: rec.count, ip };
}

/**
 * Record a failed attempt in the rolling window; soft-locks for ~15 min at 5+ wrong attempts.
 */
export function registerFailedAttemptLockout(email, req) {
  const ip = extractClientIp(req) || 'unknown';
  const key = `${String(email || '').trim().toLowerCase()}|${ip}`;
  const now = Date.now();
  const prev = failedLockoutMap.get(key);

  if (!prev || now - prev.firstAt > FAILED_WINDOW_MS) {
    const fresh = { count: 1, firstAt: now, lockedUntil: 0 };
    failedLockoutMap.set(key, fresh);
    return { count: 1, locked: false, lockedMinutes: 0 };
  }

  prev.count += 1;
  let lockedMinutes = 0;
  if (prev.count >= FAILED_LOCKOUT_THRESHOLD) {
    prev.lockedUntil = now + FAILED_LOCKOUT_MS;
    lockedMinutes = FAILED_LOCKOUT_MINUTES;
  }
  failedLockoutMap.set(key, prev);
  return { count: prev.count, locked: prev.count >= FAILED_LOCKOUT_THRESHOLD, lockedMinutes };
}

/**
 * Clear soft lockout state after a valid login or password reset.
 */
export function clearFailedAttemptLockout(email, req = null) {
  const lowerEmail = String(email || '').trim().toLowerCase();
  if (!lowerEmail) return;
  if (req) {
    const ip = extractClientIp(req) || 'unknown';
    failedLockoutMap.delete(`${lowerEmail}|${ip}`);
  } else {
    for (const k of failedLockoutMap.keys()) {
      if (k.startsWith(`${lowerEmail}|`)) failedLockoutMap.delete(k);
    }
  }
}

/**
 * Generate a 24h signed JWT for "This was me" / "This wasn't me" email action links.
 */
export function generateSecurityActionToken({ userId, email, ipAddress, alertType = 'FAILED_LOGIN' }) {
  return jwt.sign(
    {
      purpose: 'security_alert_action',
      userId,
      email,
      ipAddress,
      alertType,
    },
    getActionJwtSecret(),
    { expiresIn: '24h' }
  );
}

export function verifySecurityActionToken(token) {
  const decoded = jwt.verify(token, getActionJwtSecret());
  if (!decoded || decoded.purpose !== 'security_alert_action' || !decoded.userId) {
    throw new Error('Invalid security action token');
  }
  return decoded;
}

/**
 * Compute 90-day password-age nudge (non-blocking).
 * Checks latest PASSWORD_RESET / PASSWORD_CHANGED event in SecurityLog, falling back to user.createdAt.
 */
export async function computePasswordAgeWarning(user) {
  try {
    if (!user?.userId || !user.passwordHash) {
      return { shouldNudge: false, ageDays: 0, maxAgeDays: PASSWORD_MAX_AGE_DAYS };
    }
    const lastPwdEvent = await prisma.securityLog.findFirst({
      where: {
        userId: user.userId,
        action: { in: ['PASSWORD_RESET', 'PASSWORD_CHANGED'] },
        result: 'SUCCESS',
      },
      orderBy: { timestamp: 'desc' },
      select: { timestamp: true },
    });

    const referenceDate = lastPwdEvent?.timestamp || user.createdAt || new Date();
    const ageDays = Math.floor((Date.now() - new Date(referenceDate).getTime()) / (24 * 60 * 60 * 1000));
    return {
      shouldNudge: ageDays >= PASSWORD_MAX_AGE_DAYS,
      ageDays,
      maxAgeDays: PASSWORD_MAX_AGE_DAYS,
    };
  } catch (_) {
    return { shouldNudge: false, ageDays: 0, maxAgeDays: PASSWORD_MAX_AGE_DAYS };
  }
}

/**
 * Parse a raw User-Agent string into human-friendly Device, OS, and Browser fields.
 */
export function parseUserAgent(uaRaw = '') {
  const ua = String(uaRaw || '').trim();
  if (!ua) {
    return {
      browser: 'Unknown Browser',
      os: 'Unknown OS',
      deviceType: 'Desktop',
      deviceLabel: 'Unknown Device',
      fingerprint: 'unknown|unknown|desktop',
    };
  }

  let deviceType = 'Desktop';
  if (/bot|crawl|spider|curl|wget|postman|insomnia|python-requests/i.test(ua)) {
    deviceType = 'API / CLI';
  } else if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) {
    deviceType = 'Tablet';
  } else if (/mobile|iphone|ipod|android.*mobile|blackberry|iemobile|opera mini/i.test(ua)) {
    deviceType = 'Mobile';
  }

  let os = 'Unknown OS';
  if (/windows nt 10\.0/i.test(ua)) os = 'Windows 10/11';
  else if (/windows nt 6\.3/i.test(ua)) os = 'Windows 8.1';
  else if (/windows nt 6\.1/i.test(ua)) os = 'Windows 7';
  else if (/windows/i.test(ua)) os = 'Windows';
  else if (/iphone/i.test(ua)) os = 'iOS (iPhone)';
  else if (/ipad/i.test(ua)) os = 'iPadOS';
  else if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
  else if (/android\s*([0-9.]+)?/i.test(ua)) {
    const m = ua.match(/android\s*([0-9]+)/i);
    os = m ? `Android ${m[1]}` : 'Android';
  } else if (/cros/i.test(ua)) os = 'ChromeOS';
  else if (/ubuntu/i.test(ua)) os = 'Ubuntu Linux';
  else if (/linux/i.test(ua)) os = 'Linux';

  let browser = 'Web Browser';
  const matchVer = (re, name) => {
    const m = ua.match(re);
    if (!m) return null;
    return m[1] ? `${name} ${m[1].split('.')[0]}` : name;
  };

  browser =
    matchVer(/edg\/([0-9.]+)/i, 'Edge') ||
    matchVer(/opr\/([0-9.]+)/i, 'Opera') ||
    matchVer(/firefox\/([0-9.]+)/i, 'Firefox') ||
    matchVer(/chrome\/([0-9.]+)/i, 'Chrome') ||
    matchVer(/version\/([0-9.]+).*safari/i, 'Safari') ||
    (/safari/i.test(ua) ? 'Safari' : null) ||
    (/curl\/([0-9.]+)/i.test(ua) ? 'cURL CLI' : null) ||
    (/postman/i.test(ua) ? 'Postman' : null) ||
    'Web Browser';

  const deviceLabel = `${browser} on ${os}`;
  const fingerprint = `${browser.split(' ')[0].toLowerCase()}|${os.toLowerCase()}|${deviceType.toLowerCase()}`;

  return { browser, os, deviceType, deviceLabel, fingerprint };
}

/**
 * Resolve an IP address to City, Country, and ISP with 24h caching and a fast 1.2s timeout.
 */
export async function resolveGeoLocation(ipRaw) {
  const ip = String(ipRaw || '').trim().replace(/^::ffff:/i, '');
  if (!ip || ip === 'N/A' || ip === 'unknown') {
    return { location: 'Unknown Location', city: null, country: null, isp: null, isPrivate: false };
  }

  if (PRIVATE_IP_RE.test(ip)) {
    return { location: 'Local Network (LAN)', city: 'Local', country: 'Private Network', isp: 'Localhost / LAN', isPrivate: true };
  }

  const cached = geoCache.get(ip);
  if (cached && Date.now() - cached.ts < GEO_TTL_MS) {
    return cached.data;
  }

  try {
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, {
      method: 'GET',
      signal: AbortSignal.timeout(1200),
    });
    if (res.ok) {
      const json = await res.json();
      if (json && json.success !== false) {
        const city = json.city || null;
        const country = json.country || null;
        const isp = json.connection?.isp || json.connection?.org || null;
        const location = [city, country].filter(Boolean).join(', ') || 'Unknown Location';
        const data = { location, city, country, isp, isPrivate: false };
        geoCache.set(ip, { data, ts: Date.now() });
        return data;
      }
    }
  } catch (_) {}

  return { location: 'Unknown Location', city: null, country: null, isp: null, isPrivate: false };
}

/**
 * Parse details JSON safely from a Security_Logs row (backwards-compatible with older plain-text rows).
 */
export function parseSecurityLogMeta(row) {
  const fallback = {
    sessionId: null,
    method: row.action?.includes('GOOGLE') ? 'Google OAuth' : (row.action?.includes('OTP') ? 'OTP' : 'Password'),
    browser: 'Web Browser',
    os: 'Unknown OS',
    deviceType: 'Desktop',
    deviceLabel: 'Web Browser',
    location: PRIVATE_IP_RE.test(String(row.ipAddress || '')) ? 'Local Network (LAN)' : 'Unknown Location',
    city: null,
    country: null,
    isp: null,
    isNewDevice: false,
    message: row.details || '',
  };

  if (!row.details) return fallback;
  const raw = String(row.details).trim();
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      return { ...fallback, ...JSON.parse(raw) };
    } catch (_) {}
  }

  const uaMatch = raw.match(/\((Mozilla\/5\.0[^)]+|[^)]+)\)\s*$/);
  if (uaMatch) {
    const dev = parseUserAgent(uaMatch[1]);
    return { ...fallback, ...dev, message: raw };
  }
  return fallback;
}

/**
 * Record an enriched login event (SUCCESS or FAILED) into Security_Logs:
 * - On FAILED: counts attempts in rolling 5-minute window (since last valid login),
 *   applies per-account 30-min anti-spam cooldown, and sends branded alert email at >=3 attempts
 *   (including 15-min soft-lockout note at >=5 attempts and "This was me / This wasn't me" links).
 * - On SUCCESS: detects unrecognized device/IP and sends branded New-Device alert email.
 */
export function recordLoginActivityAsync({
  req,
  user,
  method = 'Password',
  sessionId = null,
  success = true,
  failureReason = null,
}) {
  setImmediate(async () => {
    try {
      const publicIp = extractClientIp(req) || 'unknown';
      const userAgent = String(req?.headers?.['user-agent'] || '');
      const device = parseUserAgent(userAgent);
      const geo = await resolveGeoLocation(publicIp);
      const nowDate = new Date();
      const ts = buildTimestamps(nowDate);
      const utcLabel = nowDate.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

      let isNewDevice = false;

      if (success && user?.userId) {
        const pastLogins = await prisma.securityLog.findMany({
          where: {
            userId: user.userId,
            result: 'SUCCESS',
            action: { in: ['USER_LOGIN', 'GOOGLE_OAUTH_LOGIN', 'OTP_LOGIN'] },
            timestamp: { gte: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) },
          },
          orderBy: { timestamp: 'desc' },
          take: 50,
        });

        if (pastLogins.length > 0) {
          const seenIp = pastLogins.some((l) => String(l.ipAddress || '').trim() === publicIp);
          const seenFp = pastLogins.some((l) => {
            const meta = parseSecurityLogMeta(l);
            return meta.fingerprint && meta.fingerprint === device.fingerprint;
          });
          isNewDevice = !seenIp || !seenFp;
        }
      }

      const actionName = !success
        ? 'FAILED_LOGIN_ATTEMPT'
        : method === 'Google OAuth'
          ? 'GOOGLE_OAUTH_LOGIN'
          : method === 'OTP'
            ? 'OTP_LOGIN'
            : 'USER_LOGIN';

      const detailsPayload = {
        sessionId: sessionId || null,
        date: ts.date,
        time: ts.time,
        utcLabel,
        method,
        browser: device.browser,
        os: device.os,
        deviceType: device.deviceType,
        deviceLabel: device.deviceLabel,
        fingerprint: device.fingerprint,
        location: geo.location,
        city: geo.city,
        country: geo.country,
        isp: geo.isp,
        isNewDevice,
        message: success
          ? `${method} sign-in from ${device.deviceLabel} (${geo.location})`
          : failureReason || `Failed ${method} login attempt from ${device.deviceLabel} (${geo.location})`,
      };

      await prisma.securityLog.create({
        data: {
          userId: user?.userId || null,
          action: actionName,
          ipAddress: publicIp.slice(0, 45),
          result: success ? 'SUCCESS' : 'FAILED',
          details: JSON.stringify(detailsPayload),
        },
      });

      // 1. FAILED LOGIN ALERT (Rolling 5-minute window, per-account 30-min anti-spam cooldown)
      if (!success && user?.userId && user?.email) {
        try {
          const rollingStart = new Date(Date.now() - FAILED_WINDOW_MS);
          // Respect reset-on-successful-login by counting only failures AFTER lastLoginAt
          const effectiveSince =
            user.lastLoginAt && new Date(user.lastLoginAt) > rollingStart
              ? new Date(user.lastLoginAt)
              : rollingStart;

          const recentFailedCount = await prisma.securityLog.count({
            where: {
              userId: user.userId,
              action: 'FAILED_LOGIN_ATTEMPT',
              result: 'FAILED',
              timestamp: { gte: effectiveSince },
            },
          });

          if (recentFailedCount >= FAILED_ALERT_THRESHOLD) {
            const nowMs = Date.now();
            const lastAlertMs = accountAlertCooldown.get(user.userId) || 0;

            if (nowMs - lastAlertMs >= FAILED_ALERT_COOLDOWN_MS) {
              accountAlertCooldown.set(user.userId, nowMs);

              const lockStatus = checkLoginSoftLockout(user.email, req);
              const severity = recentFailedCount >= FAILED_LOCKOUT_THRESHOLD ? 'CRITICAL' : 'WARNING';
              const actionToken = generateSecurityActionToken({
                userId: user.userId,
                email: user.email,
                ipAddress: publicIp,
                alertType: 'FAILED_LOGIN',
              });

              const { sendFailedLoginAlertEmail } = await import('./emailService.js');
              await sendFailedLoginAlertEmail({
                email: user.email,
                fullName: user.fullName || 'Customer',
                attemptCount: recentFailedCount,
                windowMinutes: FAILED_WINDOW_MINUTES,
                severity,
                deviceLabel: device.deviceLabel,
                deviceType: device.deviceType,
                location: geo.location,
                isp: geo.isp,
                ipAddress: publicIp,
                date: ts.date,
                time: ts.time,
                utcLabel,
                lockedMinutes: lockStatus.locked ? lockStatus.retryAfterMinutes : (recentFailedCount >= FAILED_LOCKOUT_THRESHOLD ? FAILED_LOCKOUT_MINUTES : 0),
                actionToken,
              });

              await prisma.securityLog.create({
                data: {
                  userId: user.userId,
                  action: 'FAILED_LOGIN_ALERT_SENT',
                  ipAddress: publicIp.slice(0, 45),
                  result: severity,
                  details: JSON.stringify({
                    attemptCount: recentFailedCount,
                    windowMinutes: FAILED_WINDOW_MINUTES,
                    severity,
                    location: geo.location,
                    deviceLabel: device.deviceLabel,
                    message: `Sent ${severity} failed-login alert email to ${user.email} (${recentFailedCount} attempts in ${FAILED_WINDOW_MINUTES}m from ${publicIp})`,
                  }),
                },
              }).catch(() => {});
            }
          }
        } catch (alertErr) {
          console.warn('[Failed Login Alert Email Warn]:', alertErr.message);
        }
      }

      // 2. SUCCESS FROM NEW DEVICE / NEW LOCATION ALERT
      if (success && isNewDevice && user?.email) {
        try {
          const actionToken = generateSecurityActionToken({
            userId: user.userId,
            email: user.email,
            ipAddress: publicIp,
            alertType: 'NEW_DEVICE_LOGIN',
          });
          const { sendNewDeviceLoginEmail } = await import('./emailService.js');
          await sendNewDeviceLoginEmail({
            email: user.email,
            fullName: user.fullName || 'Customer',
            deviceLabel: device.deviceLabel,
            deviceType: device.deviceType,
            location: geo.location,
            isp: geo.isp,
            ipAddress: publicIp,
            method,
            date: ts.date,
            time: ts.time,
            utcLabel,
            actionToken,
          });
        } catch (mailErr) {
          console.warn('[New Device Alert Email Warn]:', mailErr.message);
        }
      }
    } catch (err) {
      console.warn('[recordLoginActivityAsync Warn]:', err.message);
    }
  });
}

export default {
  parseUserAgent,
  resolveGeoLocation,
  parseSecurityLogMeta,
  recordLoginActivityAsync,
  checkIpLoginThrottle,
  registerIpLoginFailure,
  checkLoginSoftLockout,
  registerFailedAttemptLockout,
  clearFailedAttemptLockout,
  generateSecurityActionToken,
  verifySecurityActionToken,
  computePasswordAgeWarning,
};
