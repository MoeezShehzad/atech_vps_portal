import prisma from '../lib/prisma.js';
import { parseSecurityLogMeta, parseUserAgent, computePasswordAgeWarning } from '../services/deviceGeoService.js';
import { extractClientIp } from '../services/auditLogService.js';

/**
 * 1. GET /api/security/overview
 * Returns current user's security posture, active keys, last login, and risk summary.
 */
export async function getSecurityOverview(req, res) {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const [user, sshKeysCount, vmsCount, recentAlerts, activeTokensCount] = await Promise.all([
      prisma.user.findUnique({
        where: { userId },
        select: {
          userId: true,
          email: true,
          fullName: true,
          emailVerified: true,
          provider: true,
          passwordHash: true,
          lastLoginAt: true,
          createdAt: true,
        },
      }),
      prisma.sSHKey.count({ where: { userId } }),
      prisma.virtualMachine.count({ where: { userId, status: { not: 'TERMINATED' } } }),
      prisma.securityLog.count({
        where: {
          userId,
          result: 'FAILED',
          timestamp: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        },
      }),
      prisma.refreshToken.count({
        where: {
          userId,
          isRevoked: false,
          expiresAt: { gt: new Date() },
        },
      }),
    ]);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Calculate dynamic security health score (0-100)
    let score = 50;
    if (user.emailVerified) score += 20;
    if (sshKeysCount > 0) score += 15;
    if (user.provider === 'GOOGLE' || user.emailVerified) score += 10;
    if (recentAlerts === 0) score += 5;

    const passwordAgeWarning = await computePasswordAgeWarning(user);

    return res.json({
      success: true,
      securityScore: score,
      passwordAgeWarning,
      account: {
        email: user.email,
        emailVerified: user.emailVerified,
        authProvider: user.provider,
        memberSince: user.createdAt,
        lastLoginAt: user.lastLoginAt,
      },
      stats: {
        activeSSHKeys: sshKeysCount,
        activeVMs: vmsCount,
        failedAttemptsLast24h: recentAlerts,
        activeSessionsCount: Math.max(1, activeTokensCount),
      },
    });
  } catch (err) {
    console.error('[getSecurityOverview Error]:', err);
    return res.status(500).json({ error: 'Failed to query security posture.' });
  }
}

/**
 * Sanitizes and formats audit log details into human-friendly text,
 * preventing any raw JSON, gateway internals, or transaction ID leakage.
 */
export function sanitizeAuditDetails(action, rawDetails) {
  if (!rawDetails) return '—';
  let clean = String(rawDetails).trim();

  if (clean.startsWith('{') && clean.endsWith('}')) {
    try {
      const parsed = JSON.parse(clean);
      if (action === 'PAYMENT_RECEIVED') {
        const amt = parsed.amount || '';
        const brand = parsed.brand || 'Card';
        const card = parsed.maskedCard || (parsed.last4 ? `•••• ${parsed.last4}` : '');
        const inv = parsed.invoiceNumber ? ` • ${parsed.invoiceNumber}` : '';
        return `Payment of ${amt} processed via ${brand} ${card ? `(${card})` : ''}${inv}`.trim();
      }
      if (action === 'INVOICE_GENERATED') {
        const inv = parsed.invoiceNumber || 'Invoice';
        const amt = parsed.amount ? ` for ${parsed.amount}` : '';
        return `${inv} generated${amt}`;
      }
      // General JSON sanitizer: strip sensitive keys
      const sensitiveKeys = ['transactionid', 'secret', 'token', 'key', 'password', 'gateway', 'sortcode', 'bankaccount', 'accountnumber', 'clientsecret'];
      const safeEntries = Object.entries(parsed)
        .filter(([k]) => !sensitiveKeys.some((sk) => k.toLowerCase().includes(sk)))
        .map(([k, v]) => `${k}: ${v}`);
      return safeEntries.join(' • ') || 'Operation completed successfully';
    } catch {
      // not JSON, fallback
    }
  }

  // Scrub any transaction IDs or keys in raw text
  clean = clean.replace(/pi_[a-zA-Z0-9]{15,}/g, '[REDACTED_TX]');
  clean = clean.replace(/ch_[a-zA-Z0-9]{15,}/g, '[REDACTED_TX]');
  clean = clean.replace(/sk_[a-zA-Z0-9]{15,}/g, '[REDACTED_KEY]');

  return clean;
}

/**
 * 2. GET /api/security/logs
 * Returns unified chronological timeline of Security Logs & Activity Logs
 */
export async function getAuditLogs(req, res) {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const category = req.query.category || 'ALL'; // ALL, AUTH, VMS, SECURITY
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const search = (req.query.search || '').trim().toLowerCase();

    // Query Security Logs
    let securityLogs = [];
    if (category === 'ALL' || category === 'AUTH' || category === 'SECURITY') {
      securityLogs = await prisma.securityLog.findMany({
        where: { userId },
        orderBy: { timestamp: 'desc' },
        take: limit,
      });
    }

    // Query Activity Logs
    let activityLogs = [];
    if (category === 'ALL' || category === 'VMS') {
      activityLogs = await prisma.activityLog.findMany({
        where: { userId },
        include: {
          vm: {
            select: { vmName: true, hostname: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });
    }

    // Format & unify events
    const unifiedEvents = [];

    securityLogs.forEach((log) => {
      unifiedEvents.push({
        id: `sec-${log.logId.toString()}`,
        type: 'SECURITY',
        action: log.action,
        status: log.result, // SUCCESS or FAILED
        details: sanitizeAuditDetails(log.action, log.details),
        ipAddress: log.ipAddress || 'Internal Network',
        vmName: null,
        timestamp: log.timestamp,
      });
    });

    activityLogs.forEach((act) => {
      unifiedEvents.push({
        id: `act-${act.activityId.toString()}`,
        type: 'VM_OPERATION',
        action: act.action,
        status: act.status, // SUCCESS, PENDING, FAILED
        details: sanitizeAuditDetails(act.action, act.details),
        ipAddress: 'Hyper-V Host Agent',
        vmName: act.vm?.vmName || (act.vmId ? `VM #${act.vmId}` : null),
        timestamp: act.createdAt,
      });
    });

    // Sort descending by timestamp
    unifiedEvents.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    // Apply text search filter if provided
    let filtered = unifiedEvents;
    if (search) {
      filtered = unifiedEvents.filter((item) =>
        item.action.toLowerCase().includes(search) ||
        item.details.toLowerCase().includes(search) ||
        (item.ipAddress && item.ipAddress.toLowerCase().includes(search)) ||
        (item.vmName && item.vmName.toLowerCase().includes(search))
      );
    }

    return res.json({
      success: true,
      totalCount: filtered.length,
      logs: filtered.slice(0, limit),
    });
  } catch (err) {
    console.error('[getAuditLogs Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve audit trail.' });
  }
}

/**
 * 3. POST /api/security/revoke-sessions
 * Invalidates all active refresh tokens for the user
 */
export async function revokeAllSessions(req, res) {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const result = await prisma.refreshToken.updateMany({
      where: { userId, isRevoked: false },
      data: { isRevoked: true },
    });

    // Record audit event
    await prisma.securityLog.create({
      data: {
        userId,
        action: 'SESSIONS_REVOKED',
        ipAddress: req.ip || req.socket.remoteAddress,
        result: 'SUCCESS',
        details: `User manually terminated all active refresh sessions (${result.count} revoked).`,
      },
    }).catch(() => {});

    return res.json({
      success: true,
      message: 'All other active sessions have been terminated.',
      revokedCount: result.count,
    });
  } catch (err) {
    console.error('[revokeAllSessions Error]:', err);
    return res.status(500).json({ error: 'Failed to revoke active sessions.' });
  }
}

/**
 * 4. GET /api/security/sessions
 * Returns all currently active device sessions ("Where You're Logged In")
 * enriched with Device, Browser, OS, Geo-IP Location, Public IP, and isCurrent badge.
 */
export async function getActiveSessions(req, res) {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const currentCookieToken = req.cookies?.refreshToken || '';

    const [tokens, loginLogs] = await Promise.all([
      prisma.refreshToken.findMany({
        where: {
          userId,
          isRevoked: false,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
      prisma.securityLog.findMany({
        where: {
          userId,
          result: 'SUCCESS',
          action: { in: ['USER_LOGIN', 'GOOGLE_OAUTH_LOGIN', 'OTP_LOGIN'] },
        },
        orderBy: { timestamp: 'desc' },
        take: 60,
      }),
    ]);

    const parsedLogs = loginLogs.map((l) => ({
      log: l,
      meta: parseSecurityLogMeta(l),
    }));

    const currentDeviceFallback = parseUserAgent(req.headers?.['user-agent'] || '');
    const currentIpFallback = extractClientIp(req) || 'Unknown';

    const sessions = tokens.map((tok) => {
      const isCurrent = Boolean(currentCookieToken && tok.token === currentCookieToken);

      // Match by exact sessionId first, otherwise closest login within 30 seconds
      let matched = parsedLogs.find((p) => p.meta.sessionId && p.meta.sessionId === tok.id);
      if (!matched) {
        const tokMs = tok.createdAt.getTime();
        matched = parsedLogs.find((p) => Math.abs(p.log.timestamp.getTime() - tokMs) < 30000);
      }

      const meta = matched?.meta;
      return {
        sessionId: tok.id,
        isCurrent,
        createdAt: tok.createdAt,
        expiresAt: tok.expiresAt,
        ipAddress: matched?.log?.ipAddress || (isCurrent ? currentIpFallback : 'Unknown'),
        deviceType: meta?.deviceType || (isCurrent ? currentDeviceFallback.deviceType : 'Desktop'),
        browser: meta?.browser || (isCurrent ? currentDeviceFallback.browser : 'Web Browser'),
        os: meta?.os || (isCurrent ? currentDeviceFallback.os : 'Unknown OS'),
        deviceLabel: meta?.deviceLabel || (isCurrent ? currentDeviceFallback.deviceLabel : 'Web Session'),
        location: meta?.location || 'Unknown Location',
        isp: meta?.isp || null,
        method: meta?.method || 'Password',
        isNewDevice: Boolean(meta?.isNewDevice),
      };
    });

    return res.json({
      success: true,
      total: sessions.length,
      sessions,
    });
  } catch (err) {
    console.error('[getActiveSessions Error]:', err);
    return res.status(500).json({ error: 'Failed to load active device sessions.' });
  }
}

/**
 * 5. DELETE /api/security/sessions/:sessionId
 * Revokes a single device session owned by the authenticated user.
 */
export async function revokeSingleSession(req, res) {
  try {
    const userId = req.user?.userId;
    const sessionId = String(req.params.sessionId || '').trim();
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });

    const existing = await prisma.refreshToken.findFirst({
      where: { id: sessionId, userId },
    });
    if (!existing) {
      return res.status(404).json({ error: 'Session not found or already signed out.' });
    }

    await prisma.refreshToken.update({
      where: { id: sessionId },
      data: { isRevoked: true },
    });

    await prisma.securityLog.create({
      data: {
        userId,
        action: 'SESSION_REVOKED',
        ipAddress: extractClientIp(req) || 'unknown',
        result: 'SUCCESS',
        details: JSON.stringify({
          sessionId,
          message: `Signed out individual device session (${sessionId.slice(0, 8)}...)`,
        }),
      },
    }).catch(() => {});

    return res.json({
      success: true,
      message: 'Device session has been signed out.',
      sessionId,
    });
  } catch (err) {
    console.error('[revokeSingleSession Error]:', err);
    return res.status(500).json({ error: 'Failed to revoke session.' });
  }
}

/**
 * 6. GET /api/security/login-history
 * Returns chronological login attempts (SUCCESS & FAILED) with Device, Browser, OS, City/Country, IP, and Method.
 */
export async function getLoginHistory(req, res) {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const limit = Math.min(Math.max(Number(req.query.limit || 50), 1), 100);
    const filter = String(req.query.filter || 'ALL').toUpperCase(); // ALL | SUCCESS | FAILED

    const where = {
      userId,
      action: { in: ['USER_LOGIN', 'GOOGLE_OAUTH_LOGIN', 'OTP_LOGIN', 'FAILED_LOGIN_ATTEMPT'] },
      ...(filter === 'SUCCESS' || filter === 'FAILED' ? { result: filter } : {}),
    };

    const rows = await prisma.securityLog.findMany({
      where,
      orderBy: { timestamp: 'desc' },
      take: limit,
    });

    const history = rows.map((row) => {
      const meta = parseSecurityLogMeta(row);
      const d = new Date(row.timestamp);
      const pad = (n) => String(n).padStart(2, '0');
      return {
        id: row.logId.toString(),
        date: meta.date || `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        time: meta.time || `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
        timestamp: row.timestamp,
        action: row.action,
        result: row.result,
        method: meta.method,
        deviceType: meta.deviceType,
        browser: meta.browser,
        os: meta.os,
        deviceLabel: meta.deviceLabel,
        location: meta.location,
        isp: meta.isp || null,
        ipAddress: row.ipAddress || 'Unknown',
        isNewDevice: Boolean(meta.isNewDevice),
      };
    });

    return res.json({
      success: true,
      total: history.length,
      history,
    });
  } catch (err) {
    console.error('[getLoginHistory Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve login history.' });
  }
}
