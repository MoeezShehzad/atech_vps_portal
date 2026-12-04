// ==============================================================================
// Service: services/deviceGeoService.js
// Purpose: Zero-Dependency Device/Browser Parser + Cached Geo-IP Resolver
//          + New-Device / New-Location Detection for Customer Security Logs
// ==============================================================================

import prisma from '../lib/prisma.js';
import { extractClientIp } from './auditLogService.js';
import { buildTimestamps } from '../lib/vmLogger.js';

const PRIVATE_IP_RE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|localhost$|fc00:|fe80:)/i;

// 24-hour in-memory Geo-IP cache so repeated lookups take 0ms
const geoCache = new Map();
const GEO_TTL_MS = 24 * 60 * 60 * 1000;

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

  // 1. Device Type
  let deviceType = 'Desktop';
  if (/bot|crawl|spider|curl|wget|postman|insomnia|python-requests/i.test(ua)) {
    deviceType = 'API / CLI';
  } else if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) {
    deviceType = 'Tablet';
  } else if (/mobile|iphone|ipod|android.*mobile|blackberry|iemobile|opera mini/i.test(ua)) {
    deviceType = 'Mobile';
  }

  // 2. Operating System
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

  // 3. Browser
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

  return {
    browser,
    os,
    deviceType,
    deviceLabel,
    fingerprint,
  };
}

/**
 * Resolve an IP address to City, Country, and ISP with 24h caching and a fast 1.2s timeout.
 * Never throws or blocks user logins.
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
  } catch (_) {
    // Non-fatal fallback
  }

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
      const parsed = JSON.parse(raw);
      return {
        ...fallback,
        ...parsed,
      };
    } catch (_) {}
  }

  // Legacy plain-text rows like "Successful web authentication session initialized (Mozilla/5.0 ...)"
  const uaMatch = raw.match(/\((Mozilla\/5\.0[^)]+|[^)]+)\)\s*$/);
  if (uaMatch) {
    const dev = parseUserAgent(uaMatch[1]);
    return { ...fallback, ...dev, message: raw };
  }
  return fallback;
}

/**
 * Record an enriched login event (SUCCESS or FAILED) into Security_Logs,
 * and on SUCCESS detect if this is a brand-new device/IP -> send branded email alert asynchronously.
 */
export function recordLoginActivityAsync({
  req,
  user,
  method = 'Password', // 'Password' | 'Google OAuth' | 'OTP'
  sessionId = null,
  success = true,
  failureReason = null,
}) {
  // Run entirely in background so login response time stays instant!
  setImmediate(async () => {
    try {
      const publicIp = extractClientIp(req) || 'unknown';
      const userAgent = String(req?.headers?.['user-agent'] || '');
      const device = parseUserAgent(userAgent);
      const geo = await resolveGeoLocation(publicIp);
      const ts = buildTimestamps(new Date());

      let isNewDevice = false;

      if (success && user?.userId) {
        // Check user's recent successful logins (last 90 days) to detect unrecognized device/IP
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

      // Dispatch New-Device / New-Location Security Alert Email if unrecognized
      if (success && isNewDevice && user?.email) {
        try {
          const { sendNewDeviceLoginEmail } = await import('./emailService.js');
          await sendNewDeviceLoginEmail({
            email: user.email,
            fullName: user.fullName || 'Customer',
            deviceLabel: device.deviceLabel,
            deviceType: device.deviceType,
            location: geo.location,
            ipAddress: publicIp,
            method,
            date: ts.date,
            time: ts.time,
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
};
