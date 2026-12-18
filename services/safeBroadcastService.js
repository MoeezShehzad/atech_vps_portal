// ==============================================================================
// Service: safeBroadcastService.js
// Purpose: Enterprise Targeted Notification & Safe Broadcast Engine
//
//   Targeting   Country -> State, audience segments, or hand-picked users
//   Scheduling  Immediate / scheduled date-time, active duration, repeat cadence
//   Delivery    DURABLE MS SQL QUEUE (survives restarts) drained by one throttled
//               worker. Built to send to 100,000+ customers without getting the
//               mail server IP blocklisted:
//                 - per-minute / per-hour / per-day caps (admin editable)
//                 - per-recipient-domain cap (Gmail, Outlook, Yahoo ... separately)
//                 - optional IP warm-up ramp (daily cap grows a % each day)
//                 - optional sending window (e.g. 08:00 - 20:00 US Central)
//                 - human-like pacing (send slots spread evenly + random jitter)
//                 - retries with back-off for temporary (4xx) errors
//                 - hard bounces (550 user unknown ...) auto-added to suppression list
//                 - CIRCUIT BREAKER: provider throttling / blocklist responses pause
//                   the engine immediately (auto cool-down, then manual if repeated)
//                 - AUTO-PAUSE when failure rate over the last N sends is too high
//                 - periodic DNSBL check of the mail server IP; pauses if listed
//                 - RFC 8058 one-click List-Unsubscribe + suppression list honoured
//                 - plain-text part, List-Id, Feedback-ID (Gmail postmaster)
//   Audit       Every attempt persisted 8 months in [Email_Notification_Logs]
// ==============================================================================

import crypto from 'crypto';
import dns from 'dns';
import {
  transporterAlerts,
  transporterBilling,
  transporterSupport,
  transporterNoReply,
  escapeHtml,
} from './emailService.js';
import {
  EMAIL_AUDIT_RETENTION_MONTHS,
  ensureEmailAuditTables,
  logCustomerEmail,
  purgeExpiredEmailAuditRecords,
  getSpoolPendingCount,
} from './emailAuditService.js';
import prisma from '../lib/prisma.js';
import { renderEmailLayout, emailDetailBox } from './emailLayout.js';

const TERMS_CONTRACT_URL = 'https://www.atechconsult.com/Terms&Conditions';
const TICK_MS = 5000;

// ------------------------------------------------------------------------------
// Public URL used in unsubscribe links (must be reachable from the internet)
// ------------------------------------------------------------------------------
function getPublicBaseUrl() {
  const candidates = [process.env.PUBLIC_BASE_URL, process.env.FRONTEND_URL, process.env.BACKEND_URL];
  for (const c of candidates) {
    if (c && !/localhost|127\.0\.0\.1|0\.0\.0\.0/i.test(c)) return String(c).replace(/\/$/, '');
  }
  return 'https://www.atechconsult.com';
}

// ==============================================================================
// 1. LOVs
// ==============================================================================
export function getBroadcastLovs() {
  return {
    categories: [
      { id: 'GENERAL', label: 'General Announcement' },
      { id: 'MAINTENANCE', label: 'Scheduled Maintenance' },
      { id: 'SECURITY', label: 'Security Advisory' },
      { id: 'BILLING_PROMO', label: 'Billing & Promotions' },
      { id: 'FEATURE_RELEASE', label: 'New Feature Release' },
      { id: 'REGIONAL_NOTICE', label: 'Regional / Local Notice' },
    ],
    priorities: [
      { id: 'normal', label: 'Normal' },
      { id: 'high', label: 'High priority' },
      { id: 'urgent', label: 'Critical / urgent' },
    ],
    senderMailboxes: [
      { id: 'alerts@atechconsult.com', label: 'ATC Alerts — alerts@atechconsult.com' },
      { id: 'billing@atechconsult.com', label: 'ATC Billing — billing@atechconsult.com' },
      { id: 'customer-support@atechconsult.com', label: 'ATC Support — customer-support@atechconsult.com' },
      { id: 'no-reply@atechconsult.com', label: 'ATC No-Reply — no-reply@atechconsult.com' },
    ],
    audiences: [
      { id: 'ALL_USERS', label: 'All users', desc: 'Every active portal account' },
      { id: 'ACTIVE_VPS_USERS', label: 'Active VPS owners', desc: 'Customers with a running VM' },
      { id: 'SERVICE_PROVIDERS', label: 'Service providers', desc: 'Resellers and B2B partners' },
      { id: 'UNPAID_INVOICES', label: 'Pending invoices', desc: 'Customers with unpaid invoices' },
    ],
    repeatCadences: [
      { id: 'ONCE', label: 'Send once' },
      { id: 'DAILY', label: 'Daily during the active period' },
      { id: 'EVERY_2_DAYS', label: 'Every 2 days during the active period' },
      { id: 'WEEKLY', label: 'Weekly during the active period' },
    ],
    durationPresets: [1, 3, 7, 14, 30],
    retentionMonths: EMAIL_AUDIT_RETENTION_MONTHS,
  };
}

function getTransporterForMailbox(mailbox) {
  const m = String(mailbox || '').toLowerCase();
  if (m.includes('billing')) return { transporter: transporterBilling, from: `"ATC Cloud Billing" <billing@atechconsult.com>`, address: 'billing@atechconsult.com' };
  if (m.includes('support')) return { transporter: transporterSupport, from: `"ATC Customer Support" <customer-support@atechconsult.com>`, address: 'customer-support@atechconsult.com' };
  if (m.includes('no-reply')) return { transporter: transporterNoReply, from: `"ATC Cloud" <no-reply@atechconsult.com>`, address: 'no-reply@atechconsult.com' };
  return { transporter: transporterAlerts, from: `"ATC Cloud Platform" <alerts@atechconsult.com>`, address: 'alerts@atechconsult.com' };
}

function computeNextRunAt(fromDate, repeatCadence) {
  const base = new Date(fromDate);
  const cad = String(repeatCadence || 'ONCE').toUpperCase();
  if (cad === 'DAILY') return new Date(base.getTime() + 24 * 60 * 60 * 1000);
  if (cad === 'EVERY_2_DAYS') return new Date(base.getTime() + 2 * 24 * 60 * 60 * 1000);
  if (cad === 'WEEKLY') return new Date(base.getTime() + 7 * 24 * 60 * 60 * 1000);
  return null;
}

const EMAIL_RE = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[a-z]{2,}$/i;
function normalizeEmail(e) {
  return String(e || '').trim().toLowerCase();
}
function emailDomain(e) {
  const at = String(e || '').lastIndexOf('@');
  return at > 0 ? String(e).slice(at + 1).toLowerCase() : '';
}

// ==============================================================================
// 2. SETTINGS (throttle + engine state) — persisted in [Email_Broadcast_Settings]
// ==============================================================================
export const DEFAULT_THROTTLE_SETTINGS = Object.freeze({
  perMinute: 60, // max emails per minute (whole broadcast engine)
  perHour: 1500, // keep BELOW your mail server's own hourly limit (cPanel/Exim)
  perDay: 20000,
  perDomainPerMinute: 20, // max per minute to one provider (gmail.com, outlook.com ...)
  concurrency: 2, // parallel SMTP sends
  jitterMs: 600, // random pause between sends (0 - jitterMs)
  maxAttempts: 3,
  retryDelayMinutes: 15,
  warmupEnabled: false,
  warmupStartDate: null,
  warmupStartVolume: 500,
  warmupGrowthPct: 50,
  autoPauseEnabled: true,
  autoPauseFailureRatePct: 10,
  autoPauseWindow: 50,
  blockCooldownMinutes: 30,
  blacklistCheckEnabled: true,
  sendWindowEnabled: false,
  sendWindowStart: '08:00',
  sendWindowEnd: '20:00',
  sendWindowTimezone: 'America/Chicago',
});

const LIMITS = {
  perMinute: [1, 2000],
  perHour: [1, 100000],
  perDay: [1, 2000000],
  perDomainPerMinute: [1, 1000],
  concurrency: [1, 10],
  jitterMs: [0, 10000],
  maxAttempts: [1, 10],
  retryDelayMinutes: [1, 1440],
  warmupStartVolume: [50, 100000],
  warmupGrowthPct: [5, 200],
  autoPauseFailureRatePct: [1, 100],
  autoPauseWindow: [10, 1000],
  blockCooldownMinutes: [5, 1440],
};

let settingsCache = null;
let settingsCacheAt = 0;
let engineStateCache = null;

async function readSettingRow(key) {
  await ensureEmailAuditTables();
  const rows = await prisma.$queryRawUnsafe(
    `SELECT setting_value AS v, updated_by AS updatedBy, updated_at AS updatedAt FROM [dbo].[Email_Broadcast_Settings] WHERE setting_key = @P1`,
    key
  );
  if (!rows?.[0]) return null;
  try {
    return { value: JSON.parse(rows[0].v), updatedBy: rows[0].updatedBy, updatedAt: rows[0].updatedAt };
  } catch {
    return null;
  }
}

async function writeSettingRow(key, value, updatedBy = 'system') {
  await ensureEmailAuditTables();
  await prisma.$executeRawUnsafe(
    `
    MERGE [dbo].[Email_Broadcast_Settings] AS t
    USING (SELECT @P1 AS setting_key) AS s ON t.setting_key = s.setting_key
    WHEN MATCHED THEN UPDATE SET setting_value = @P2, updated_by = @P3, updated_at = SYSUTCDATETIME()
    WHEN NOT MATCHED THEN INSERT (setting_key, setting_value, updated_by) VALUES (@P1, @P2, @P3);
    `,
    key,
    JSON.stringify(value),
    String(updatedBy || 'system').slice(0, 150)
  );
}

export async function getThrottleSettings({ fresh = false } = {}) {
  if (!fresh && settingsCache && Date.now() - settingsCacheAt < 10000) return settingsCache;
  try {
    const row = await readSettingRow('throttle');
    settingsCache = { ...DEFAULT_THROTTLE_SETTINGS, ...(row?.value || {}) };
    settingsCache._updatedBy = row?.updatedBy || null;
    settingsCache._updatedAt = row?.updatedAt || null;
  } catch {
    settingsCache = { ...DEFAULT_THROTTLE_SETTINGS };
  }
  settingsCacheAt = Date.now();
  return settingsCache;
}

function clampInt(v, [min, max], fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export async function updateThrottleSettings(input = {}, adminEmail = 'admin') {
  const current = await getThrottleSettings({ fresh: true });
  const next = { ...DEFAULT_THROTTLE_SETTINGS };
  for (const key of Object.keys(DEFAULT_THROTTLE_SETTINGS)) {
    const incoming = input[key] !== undefined ? input[key] : current[key];
    if (LIMITS[key]) next[key] = clampInt(incoming, LIMITS[key], DEFAULT_THROTTLE_SETTINGS[key]);
    else if (typeof DEFAULT_THROTTLE_SETTINGS[key] === 'boolean') next[key] = Boolean(incoming);
    else next[key] = incoming ?? DEFAULT_THROTTLE_SETTINGS[key];
  }
  // Consistency rules
  next.perHour = Math.max(next.perHour, 1);
  next.perDay = Math.max(next.perDay, 1);
  if (!/^\d{2}:\d{2}$/.test(String(next.sendWindowStart))) next.sendWindowStart = '08:00';
  if (!/^\d{2}:\d{2}$/.test(String(next.sendWindowEnd))) next.sendWindowEnd = '20:00';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: next.sendWindowTimezone });
  } catch {
    next.sendWindowTimezone = 'America/Chicago';
  }
  if (!next.warmupEnabled) next.warmupStartDate = null;
  else if (!current.warmupEnabled || !next.warmupStartDate || input.restartWarmup) next.warmupStartDate = new Date().toISOString();

  await writeSettingRow('throttle', next, adminEmail);
  settingsCache = null;
  return getThrottleSettings({ fresh: true });
}

export async function getEngineState({ fresh = false } = {}) {
  if (!fresh && engineStateCache && Date.now() - engineStateCache._readAt < 5000) return engineStateCache;
  let value = { state: 'RUNNING', reason: null, pausedAt: null, pausedBy: null, cooldownUntil: null };
  try {
    const row = await readSettingRow('engine');
    if (row?.value) value = { ...value, ...row.value };
  } catch {}
  engineStateCache = { ...value, _readAt: Date.now() };
  return engineStateCache;
}

async function setEngineState(value, by = 'system') {
  const clean = {
    state: value.state === 'PAUSED' ? 'PAUSED' : 'RUNNING',
    reason: value.reason || null,
    pausedAt: value.state === 'PAUSED' ? value.pausedAt || new Date().toISOString() : null,
    pausedBy: value.state === 'PAUSED' ? by : null,
    cooldownUntil: value.cooldownUntil || null,
    autoResume: Boolean(value.autoResume),
  };
  await writeSettingRow('engine', clean, by);
  engineStateCache = { ...clean, _readAt: Date.now() };
  return engineStateCache;
}

export async function pauseEngine(reason, by = 'admin') {
  console.warn(`[SafeBroadcast] Engine PAUSED by ${by}: ${reason}`);
  return setEngineState({ state: 'PAUSED', reason }, by);
}

export async function resumeEngine(by = 'admin') {
  outcomeWindow.length = 0;
  console.log(`[SafeBroadcast] Engine RESUMED by ${by}`);
  return setEngineState({ state: 'RUNNING', reason: null }, by);
}

// ------------------------------------------------------------------------------
// Warm-up + send window helpers
// ------------------------------------------------------------------------------
function effectiveDailyCap(settings, at = new Date()) {
  if (!settings.warmupEnabled || !settings.warmupStartDate) return { cap: settings.perDay, warmupDay: null };
  const start = new Date(settings.warmupStartDate);
  if (isNaN(start.getTime())) return { cap: settings.perDay, warmupDay: null };
  const day = Math.max(0, Math.floor((at.getTime() - start.getTime()) / 86400000));
  const ramp = Math.round(settings.warmupStartVolume * Math.pow(1 + settings.warmupGrowthPct / 100, day));
  return { cap: Math.min(settings.perDay, ramp), warmupDay: day + 1, warmupComplete: ramp >= settings.perDay };
}

function minutesInTz(date, tz) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return h * 60 + m;
}
function hhmmToMin(s) {
  const [h, m] = String(s || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}
function isWithinSendWindow(settings, at = new Date()) {
  if (!settings.sendWindowEnabled) return true;
  const now = minutesInTz(at, settings.sendWindowTimezone || 'America/Chicago');
  const s = hhmmToMin(settings.sendWindowStart);
  const e = hhmmToMin(settings.sendWindowEnd);
  if (s === e) return true;
  return s < e ? now >= s && now < e : now >= s || now < e;
}
function windowHoursPerDay(settings) {
  if (!settings.sendWindowEnabled) return 24;
  const s = hhmmToMin(settings.sendWindowStart);
  const e = hhmmToMin(settings.sendWindowEnd);
  const mins = s === e ? 1440 : s < e ? e - s : 1440 - s + e;
  return mins / 60;
}

/**
 * Rough delivery-time estimate for N new emails given current limits + backlog
 */
export function estimateDelivery(count, settings, backlog = 0) {
  const total = Math.max(0, Number(count) || 0) + Math.max(0, Number(backlog) || 0);
  const perHourEff = Math.max(1, Math.min(settings.perHour, settings.perMinute * 60));
  const hoursPerDay = windowHoursPerDay(settings);
  let remaining = total;
  let minutes = 0;
  let day = 0;
  const now = new Date();
  while (remaining > 0 && day < 3650) {
    const { cap } = effectiveDailyCap(settings, new Date(now.getTime() + day * 86400000));
    const dayCapacity = Math.min(cap, Math.floor(perHourEff * hoursPerDay));
    if (remaining <= dayCapacity) {
      minutes += Math.ceil((remaining / perHourEff) * 60);
      remaining = 0;
    } else {
      remaining -= dayCapacity;
      minutes += 1440;
    }
    day += 1;
  }
  const dailyEff = Math.min(effectiveDailyCap(settings).cap, Math.floor(perHourEff * hoursPerDay));
  return {
    totalQueued: total,
    perHourEffective: perHourEff,
    perDayEffective: dailyEff,
    etaMinutes: minutes,
    finishesAt: new Date(now.getTime() + minutes * 60000).toISOString(),
    days: Math.max(1, day),
  };
}

// ==============================================================================
// 3. SUPPRESSION LIST (unsubscribed / hard bounce / complaint / manual)
// ==============================================================================
let suppressionCache = null;
let suppressionCacheAt = 0;

export async function getSuppressionSet({ fresh = false } = {}) {
  if (!fresh && suppressionCache && Date.now() - suppressionCacheAt < 60000) return suppressionCache;
  await ensureEmailAuditTables();
  const rows = await prisma.$queryRawUnsafe(`SELECT email FROM [dbo].[Email_Suppression_List]`);
  suppressionCache = new Set((rows || []).map((r) => normalizeEmail(r.email)));
  suppressionCacheAt = Date.now();
  return suppressionCache;
}

export async function addSuppression({ email, reason = 'MANUAL', source = 'ADMIN', note = null, userId = null, createdBy = 'system' }) {
  const e = normalizeEmail(email);
  if (!EMAIL_RE.test(e)) throw new Error('Invalid email address');
  const r = ['UNSUBSCRIBED', 'HARD_BOUNCE', 'COMPLAINT', 'MANUAL'].includes(String(reason).toUpperCase())
    ? String(reason).toUpperCase()
    : 'MANUAL';
  await ensureEmailAuditTables();
  await prisma.$executeRawUnsafe(
    `
    IF NOT EXISTS (SELECT 1 FROM [dbo].[Email_Suppression_List] WHERE email = @P1)
      INSERT INTO [dbo].[Email_Suppression_List] (email, reason, source, note, user_id, created_by) VALUES (@P1, @P2, @P3, @P4, @P5, @P6)
    `,
    e,
    r,
    source ? String(source).slice(0, 60) : null,
    note ? String(note).slice(0, 500) : null,
    userId ? Number(userId) : null,
    String(createdBy || 'system').slice(0, 150)
  );
  // Drop any still-pending broadcast emails to this address
  await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Email_Broadcast_Queue] SET status = 'SKIPPED', last_error = @P2 WHERE recipient_email = @P1 AND status = 'PENDING'`,
    e,
    `Suppressed: ${r}`
  );
  if (suppressionCache) suppressionCache.add(e);
  previewCache.clear();
  return { email: e, reason: r };
}

export async function removeSuppression(email) {
  const e = normalizeEmail(email);
  await ensureEmailAuditTables();
  const n = await prisma.$executeRawUnsafe(`DELETE FROM [dbo].[Email_Suppression_List] WHERE email = @P1`, e);
  if (suppressionCache) suppressionCache.delete(e);
  previewCache.clear();
  return n > 0;
}

export async function listSuppressions({ search = '', reason = '', limit = 50, offset = 0 } = {}) {
  await ensureEmailAuditTables();
  const conds = ['1=1'];
  const params = [];
  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    conds.push(`email LIKE @P${params.length}`);
  }
  if (reason && reason !== 'ALL') {
    params.push(String(reason).toUpperCase());
    conds.push(`reason = @P${params.length}`);
  }
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 500));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const where = conds.join(' AND ');
  const rows = await prisma.$queryRawUnsafe(
    `SELECT email, reason, source, note, user_id AS userId, created_by AS createdBy, created_at AS createdAt
     FROM [dbo].[Email_Suppression_List] WHERE ${where}
     ORDER BY created_at DESC OFFSET ${safeOffset} ROWS FETCH NEXT ${safeLimit} ROWS ONLY`,
    ...params
  );
  const counts = await prisma.$queryRawUnsafe(
    `SELECT COUNT(*) AS total FROM [dbo].[Email_Suppression_List] WHERE ${where}`,
    ...params
  );
  const byReason = await prisma.$queryRawUnsafe(
    `SELECT reason, COUNT(*) AS n FROM [dbo].[Email_Suppression_List] GROUP BY reason`
  );
  return {
    items: rows || [],
    total: Number(counts?.[0]?.total || 0),
    byReason: Object.fromEntries((byReason || []).map((r) => [r.reason, Number(r.n)])),
  };
}

// Signed unsubscribe tokens (no login needed, cannot be forged for other addresses)
function unsubscribeSecret() {
  return process.env.UNSUBSCRIBE_SECRET || process.env.JWT_SECRET || process.env.SESSION_SECRET || 'atc-unsubscribe';
}
export function createUnsubscribeToken(email) {
  return crypto.createHmac('sha256', unsubscribeSecret()).update(normalizeEmail(email)).digest('base64url').slice(0, 32);
}
export function verifyUnsubscribeToken(email, token) {
  const expected = createUnsubscribeToken(email);
  const a = Buffer.from(String(token || ''));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export function buildUnsubscribeUrl(email) {
  const e = Buffer.from(normalizeEmail(email)).toString('base64url');
  return `${getPublicBaseUrl()}/api/email/unsubscribe?e=${e}&t=${createUnsubscribeToken(email)}`;
}
export function decodeUnsubscribeEmail(encoded) {
  try {
    return normalizeEmail(Buffer.from(String(encoded || ''), 'base64url').toString('utf8'));
  } catch {
    return '';
  }
}

// ==============================================================================
// 4. RECIPIENT RESOLUTION
// ==============================================================================
function buildUserWhere({ targetMode, targetAudience, country, state, specificUserIds, search, ignoreGeoOnSearch }) {
  const where = { isActive: true };
  const hasSearch = Boolean(search && String(search).trim());
  const cleanIds = Array.isArray(specificUserIds)
    ? specificUserIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0)
    : [];

  if (String(targetMode).toUpperCase() === 'SPECIFIC_USERS') {
    where.userId = { in: cleanIds.length ? cleanIds : [-1] };
  } else {
    if (!(ignoreGeoOnSearch && hasSearch)) {
      const c = String(country || '').trim();
      const s = String(state || '').trim();
      if (c && c.toUpperCase() !== 'ALL' && !c.toLowerCase().startsWith('all countries')) where.country = { equals: c };
      if (s && s.toUpperCase() !== 'ALL' && !s.toLowerCase().startsWith('all states')) where.state = { equals: s };
    }
    const aud = String(targetAudience || 'ALL_USERS').toUpperCase();
    if (aud === 'ACTIVE_VPS_USERS' || aud === 'VPS_OWNERS') {
      where.virtualMachines = { some: { status: { not: 'TERMINATED' } } };
    } else if (aud === 'SERVICE_PROVIDERS') {
      where.userRoles = { some: { role: { roleName: 'Service_Provider' } } };
    } else if (aud === 'UNPAID_INVOICES' || aud === 'UNPAID') {
      where.invoices = { some: { status: { in: ['PENDING', 'UNPAID', 'OVERDUE'] } } };
    }
  }

  if (hasSearch) {
    const q = String(search).trim();
    where.OR = [
      { email: { contains: q } },
      { fullName: { contains: q } },
      { city: { contains: q } },
      { state: { contains: q } },
      { country: { contains: q } },
    ];
  }
  return where;
}

const USER_SELECT = { userId: true, email: true, fullName: true, country: true, state: true, city: true };

/**
 * Resolve the full recipient list (used when queueing a campaign)
 */
export async function resolveBroadcastRecipients(opts = {}) {
  const where = buildUserWhere(opts);
  return prisma.user.findMany({ where, select: USER_SELECT, orderBy: { userId: 'asc' } });
}

/**
 * Audience preview for the composer (segment mode). Returns COUNTS ONLY — it never
 * loads user rows — and caches each filter combination for 30s, because the
 * composer re-asks on every click. Safe for 100k+ user bases.
 */
const previewCache = new Map(); // key -> { at, value }
const PREVIEW_TTL_MS = 30000;

export async function previewRecipients(opts = {}) {
  const key = JSON.stringify({
    a: String(opts.targetAudience || 'ALL_USERS').toUpperCase(),
    c: String(opts.country || '').trim(),
    s: String(opts.state || '').trim(),
  });
  const hit = previewCache.get(key);
  let counts = hit && Date.now() - hit.at < PREVIEW_TTL_MS ? hit.value : null;

  if (!counts) {
    const where = buildUserWhere({ ...opts, targetMode: 'ALL_MATCHING', search: '' });
    const count = await prisma.user.count({ where });
    let suppressedCount = 0;
    try {
      const supp = Array.from(await getSuppressionSet());
      // SQL Server allows ~2100 parameters per statement, so check in chunks
      for (let i = 0; i < supp.length; i += 1500) {
        suppressedCount += await prisma.user.count({ where: { AND: [where, { email: { in: supp.slice(i, i + 1500) } }] } });
      }
    } catch {}
    counts = { count, suppressedCount };
    previewCache.set(key, { at: Date.now(), value: counts });
    if (previewCache.size > 500) previewCache.delete(previewCache.keys().next().value);
  }

  const settings = await getThrottleSettings();
  const backlog = await getQueueBacklog();
  const deliverableCount = Math.max(0, counts.count - counts.suppressedCount);
  return {
    count: counts.count,
    suppressedCount: counts.suppressedCount,
    deliverableCount,
    users: [],
    estimate: estimateDelivery(deliverableCount, settings, backlog),
    backlog,
    cachedAt: previewCache.get(key)?.at || Date.now(),
  };
}

/**
 * "Specific users" picker. Never lists the whole user table:
 *   - no search   -> the 5 most recently created active accounts
 *   - < 2 chars   -> nothing (ask the admin to type more)
 *   - search      -> up to 20 matches on email / name (indexed email prefix first)
 */
export const PICKER_RECENT_LIMIT = 5;
export const PICKER_SEARCH_LIMIT = 20;

export async function searchRecipientsForPicker({ search = '' } = {}) {
  const q = String(search || '').trim();
  if (!q) {
    const users = await prisma.user.findMany({
      where: { isActive: true },
      select: USER_SELECT,
      orderBy: { userId: 'desc' }, // primary key: newest accounts, no sort cost
      take: PICKER_RECENT_LIMIT,
    });
    return { users, mode: 'recent', hasMore: false };
  }
  if (q.length < 2) return { users: [], mode: 'too_short', hasMore: false };

  const take = PICKER_SEARCH_LIMIT + 1;
  // 1) Email prefix — uses the unique index on email
  const prefix = await prisma.user.findMany({
    where: { isActive: true, email: { startsWith: q } },
    select: USER_SELECT,
    orderBy: { email: 'asc' },
    take,
  });
  let users = prefix;
  // 2) Fill up with name / anywhere-in-email matches
  if (users.length < take) {
    const more = await prisma.user.findMany({
      where: {
        isActive: true,
        userId: { notIn: users.map((u) => u.userId).concat(-1) },
        OR: [{ fullName: { contains: q } }, { email: { contains: q } }],
      },
      select: USER_SELECT,
      orderBy: { fullName: 'asc' },
      take: take - users.length,
    });
    users = users.concat(more);
  }
  return { users: users.slice(0, PICKER_SEARCH_LIMIT), mode: 'search', hasMore: users.length > PICKER_SEARCH_LIMIT };
}

/** Drop cached preview counts (e.g. after the suppression list changes). */
export function clearPreviewCache() {
  previewCache.clear();
}

async function getQueueBacklog() {
  try {
    await ensureEmailAuditTables();
    const r = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS n FROM [dbo].[Email_Broadcast_Queue] q
       INNER JOIN [dbo].[Email_Broadcast_Campaigns] c ON c.campaign_id = q.campaign_id
       WHERE q.status IN ('PENDING','SENDING') AND c.status IN ('PROCESSING','PAUSED')`
    );
    return Number(r?.[0]?.n || 0);
  } catch {
    return 0;
  }
}

// ==============================================================================
// 5. CAMPAIGN PERSISTENCE
// ==============================================================================
async function saveCampaignToDb(job) {
  await ensureEmailAuditTables();
  await prisma.$executeRawUnsafe(
    `
    INSERT INTO [dbo].[Email_Broadcast_Campaigns]
      (campaign_id, title, message, category, priority, sender_mailbox, target_mode, target_audience, target_country, target_state, specific_user_ids, channels_json, schedule_mode, scheduled_at, duration_days, repeat_cadence, next_run_at, expires_at, total_recipients, sent_count, failed_count, status, created_by, created_at, retain_until)
    VALUES
      (@P1, @P2, @P3, @P4, @P5, @P6, @P7, @P8, @P9, @P10, @P11, @P12, @P13, COALESCE(TRY_CAST(NULLIF(@P14, '') AS DATETIME2), SYSUTCDATETIME()), @P15, @P16, TRY_CAST(NULLIF(@P17, '') AS DATETIME2), TRY_CAST(NULLIF(@P18, '') AS DATETIME2), 0, 0, 0, @P19, @P20, SYSUTCDATETIME(), DATEADD(MONTH, ${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME()))
    `,
    job.jobId,
    String(job.title).slice(0, 255),
    String(job.message),
    String(job.category || 'GENERAL').slice(0, 60),
    String(job.priority || 'normal').slice(0, 30),
    String(job.senderMailbox || 'alerts@atechconsult.com').slice(0, 120),
    String(job.targetMode || 'ALL_MATCHING').slice(0, 30),
    String(job.targetAudience || 'ALL_USERS').slice(0, 60),
    job.country || null,
    job.state || null,
    job.specificUserIds?.length ? JSON.stringify(job.specificUserIds) : null,
    JSON.stringify(job.channels || { inApp: true, email: true }),
    String(job.scheduleMode || 'IMMEDIATE').slice(0, 30),
    job.scheduledAt ? new Date(job.scheduledAt).toISOString() : '',
    Number(job.durationDays) || 1,
    String(job.repeatCadence || 'ONCE').slice(0, 30),
    job.nextRunAt ? new Date(job.nextRunAt).toISOString() : '',
    job.expiresAt ? new Date(job.expiresAt).toISOString() : '',
    String(job.status || 'QUEUED').slice(0, 30),
    String(job.createdBy || 'admin@atechconsult.com').slice(0, 150)
  );
}

async function setCampaignStatus(campaignId, status, reason = null, extraSql = '') {
  await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Email_Broadcast_Campaigns]
     SET status = @P1, status_reason = @P2, last_activity_at = SYSUTCDATETIME() ${extraSql}
     WHERE campaign_id = @P3`,
    status,
    reason ? String(reason).slice(0, 500) : null,
    campaignId
  );
}

/**
 * Recompute campaign counters from the queue (accurate & restart-safe)
 */
async function refreshCampaignCounters(campaignId) {
  await prisma.$executeRawUnsafe(
    `
    UPDATE c SET
      total_recipients = ISNULL(a.total, 0),
      sent_count       = ISNULL(a.sent, 0),
      failed_count     = ISNULL(a.failed, 0),
      bounced_count    = ISNULL(a.bounced, 0),
      skipped_count    = ISNULL(a.skipped, 0),
      pending_count    = ISNULL(a.pending, 0),
      last_activity_at = SYSUTCDATETIME()
    FROM [dbo].[Email_Broadcast_Campaigns] c
    OUTER APPLY (
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'SENT' THEN 1 ELSE 0 END) AS sent,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN status = 'BOUNCED' THEN 1 ELSE 0 END) AS bounced,
        SUM(CASE WHEN status IN ('SKIPPED','CANCELLED') THEN 1 ELSE 0 END) AS skipped,
        SUM(CASE WHEN status IN ('PENDING','SENDING') THEN 1 ELSE 0 END) AS pending
      FROM [dbo].[Email_Broadcast_Queue] q WHERE q.campaign_id = c.campaign_id
    ) a
    WHERE c.campaign_id = @P1
    `,
    campaignId
  );
}

const CAMPAIGN_SELECT = `
  campaign_id AS id,
  campaign_id AS jobId,
  title, message, category, priority,
  sender_mailbox AS senderMailbox,
  target_mode AS targetMode,
  target_audience AS targetAudience,
  target_country AS country,
  target_state AS state,
  specific_user_ids AS specificUserIdsJson,
  channels_json AS channelsJson,
  schedule_mode AS scheduleMode,
  scheduled_at AS scheduledAt,
  duration_days AS durationDays,
  repeat_cadence AS repeatCadence,
  next_run_at AS nextRunAt,
  expires_at AS expiresAt,
  total_recipients AS totalRecipients,
  sent_count AS sentCount,
  failed_count AS failedCount,
  bounced_count AS bouncedCount,
  skipped_count AS skippedCount,
  pending_count AS pendingCount,
  run_count AS runCount,
  status,
  status_reason AS statusReason,
  created_by AS createdBy,
  created_at AS createdAt,
  started_at AS startedAt,
  completed_at AS completedAt,
  last_activity_at AS lastActivityAt,
  retain_until AS retainUntil`;

function shapeCampaign(row) {
  if (!row) return null;
  let channels = { inApp: true, email: true };
  try {
    if (row.channelsJson) channels = JSON.parse(row.channelsJson);
  } catch {}
  const { channelsJson, specificUserIdsJson, ...rest } = row;
  return {
    ...rest,
    channels,
    totalRecipients: Number(row.totalRecipients || 0),
    sentCount: Number(row.sentCount || 0),
    failedCount: Number(row.failedCount || 0),
    bouncedCount: Number(row.bouncedCount || 0),
    skippedCount: Number(row.skippedCount || 0),
    pendingCount: Number(row.pendingCount || 0),
    runCount: Number(row.runCount || 0),
  };
}

export async function getCampaign(campaignId) {
  await ensureEmailAuditTables();
  const rows = await prisma.$queryRawUnsafe(
    `SELECT ${CAMPAIGN_SELECT} FROM [dbo].[Email_Broadcast_Campaigns] WHERE campaign_id = @P1`,
    campaignId
  );
  return shapeCampaign(rows?.[0]);
}

/**
 * Backwards-compatible job status lookup (now read from MS SQL, not memory)
 */
export async function getBroadcastJobStatus(jobId) {
  return getCampaign(jobId);
}

export async function listRecentBroadcasts({ limit = 50, offset = 0, status = '', search = '' } = {}) {
  await ensureEmailAuditTables();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const conds = [`created_at >= DATEADD(MONTH, -${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME())`];
  const params = [];
  if (status && status !== 'ALL') {
    if (status === 'ACTIVE') conds.push(`status IN ('QUEUED','PROCESSING','PAUSED','SCHEDULED','ACTIVE_RECURRING')`);
    else {
      params.push(String(status).toUpperCase());
      conds.push(`status = @P${params.length}`);
    }
  }
  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    conds.push(`(title LIKE @P${params.length} OR campaign_id LIKE @P${params.length})`);
  }
  const where = conds.join(' AND ');
  const rows = await prisma.$queryRawUnsafe(
    `SELECT ${CAMPAIGN_SELECT} FROM [dbo].[Email_Broadcast_Campaigns] WHERE ${where}
     ORDER BY created_at DESC OFFSET ${safeOffset} ROWS FETCH NEXT ${safeLimit} ROWS ONLY`,
    ...params
  );
  const total = await prisma.$queryRawUnsafe(
    `SELECT COUNT(*) AS n FROM [dbo].[Email_Broadcast_Campaigns] WHERE ${where}`,
    ...params
  );
  return { items: (rows || []).map(shapeCampaign), total: Number(total?.[0]?.n || 0) };
}

// ==============================================================================
// 6. CREATE / QUEUE CAMPAIGNS
// ==============================================================================

/**
 * Insert one run's recipients into the durable queue (bulk, de-duplicated,
 * invalid + suppressed addresses recorded as SKIPPED).
 */
async function enqueueCampaignRun(campaign, recipients, runNo) {
  const suppressed = await getSuppressionSet({ fresh: true });
  const seen = new Set();
  const rows = [];
  for (const r of recipients) {
    const email = normalizeEmail(r.email);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    let status = 'PENDING';
    let reason = null;
    if (!EMAIL_RE.test(email)) {
      status = 'SKIPPED';
      reason = 'Invalid email address';
    } else if (suppressed.has(email)) {
      status = 'SKIPPED';
      reason = 'On suppression list (unsubscribed / bounced / blocked)';
    }
    rows.push([
      campaign.jobId,
      runNo,
      r.userId || null,
      email,
      r.fullName ? String(r.fullName).slice(0, 150) : null,
      emailDomain(email).slice(0, 150),
      r.country ? String(r.country).slice(0, 120) : null,
      r.state ? String(r.state).slice(0, 120) : null,
      status,
      reason,
    ]);
  }

  const COLS = 10;
  const CHUNK = 180; // 1800 params < SQL Server's 2100 limit
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const values = chunk
      .map((_, idx) => {
        const b = idx * COLS;
        return `(${Array.from({ length: COLS }, (__, k) => `@P${b + k + 1}`).join(', ')})`;
      })
      .join(', ');
    await prisma.$executeRawUnsafe(
      `INSERT INTO [dbo].[Email_Broadcast_Queue]
        (campaign_id, run_no, user_id, recipient_email, recipient_name, recipient_domain, country, state, status, last_error)
       VALUES ${values}`,
      ...chunk.flat()
    );
  }

  return { queued: rows.filter((r) => r[8] === 'PENDING').length, skipped: rows.filter((r) => r[8] === 'SKIPPED').length };
}

/**
 * Executes one run of a campaign: in-app banner + queue emails.
 */
async function runCampaign(campaign, { nextRunAt = null } = {}) {
  await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Email_Broadcast_Campaigns]
     SET run_count = run_count + 1, started_at = COALESCE(started_at, SYSUTCDATETIME()),
         next_run_at = TRY_CAST(NULLIF(@P2, '') AS DATETIME2), last_activity_at = SYSUTCDATETIME()
     WHERE campaign_id = @P1`,
    campaign.jobId,
    nextRunAt ? new Date(nextRunAt).toISOString() : ''
  );
  const runRows = await prisma.$queryRawUnsafe(
    `SELECT run_count AS runNo FROM [dbo].[Email_Broadcast_Campaigns] WHERE campaign_id = @P1`,
    campaign.jobId
  );
  const runNo = Number(runRows?.[0]?.runNo || 1);

  const channels = campaign.channels || { inApp: true, email: true };
  if (channels.inApp) await publishInAppAnnouncement(campaign);

  let queued = 0;
  let skipped = 0;
  if (channels.email) {
    const recipients = await resolveBroadcastRecipients({
      targetMode: campaign.targetMode,
      targetAudience: campaign.targetAudience,
      country: campaign.country || '',
      state: campaign.state || '',
      specificUserIds: campaign.specificUserIds || [],
    });
    ({ queued, skipped } = await enqueueCampaignRun(campaign, recipients, runNo));
  }

  if (queued > 0) {
    await setCampaignStatus(campaign.jobId, 'PROCESSING');
  } else {
    await setCampaignStatus(
      campaign.jobId,
      nextRunAt ? 'ACTIVE_RECURRING' : 'COMPLETED',
      channels.email ? 'No deliverable recipients in this run' : null,
      ', completed_at = SYSUTCDATETIME()'
    );
  }
  await refreshCampaignCounters(campaign.jobId);
  console.log(`[SafeBroadcast] Campaign ${campaign.jobId} run #${runNo}: ${queued} queued, ${skipped} skipped`);
  return { runNo, queued, skipped };
}

/**
 * Creates and starts (or schedules) a targeted notification campaign.
 * Emails are queued — the throttled worker delivers them safely over time.
 */
export async function startBroadcastCampaign({
  title,
  message,
  category = 'GENERAL',
  priority = 'normal',
  senderMailbox = 'alerts@atechconsult.com',
  targetMode = 'ALL_MATCHING',
  targetAudience = 'ALL_USERS',
  country = '',
  state = '',
  specificUserIds = [],
  channels = { inApp: true, email: true },
  scheduleMode = 'IMMEDIATE',
  scheduledAt = null,
  durationDays = 1,
  repeatCadence = 'ONCE',
  adminEmail = 'admin@atechconsult.com',
}) {
  await ensureEmailAuditTables();
  const jobId = `bcast_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const cleanDurationDays = Math.max(1, Math.min(Number(durationDays) || 1, 365));
  const cleanCountry = String(country || '').trim() === 'ALL' ? '' : String(country || '').trim();
  const cleanState = String(state || '').trim() === 'ALL' ? '' : String(state || '').trim();
  const cadence = String(repeatCadence || 'ONCE').toUpperCase();

  const now = new Date();
  const isScheduledFuture =
    String(scheduleMode).toUpperCase() === 'SCHEDULED' &&
    scheduledAt &&
    !isNaN(new Date(scheduledAt).getTime()) &&
    new Date(scheduledAt).getTime() > now.getTime() + 15000;
  const effectiveStart = isScheduledFuture ? new Date(scheduledAt) : now;
  const expiresAt = new Date(effectiveStart.getTime() + cleanDurationDays * 86400000);

  const campaign = {
    id: jobId,
    jobId,
    title: String(title || '').trim(),
    message: String(message || '').trim(),
    category: String(category || 'GENERAL').toUpperCase(),
    priority: ['normal', 'high', 'urgent'].includes(String(priority).toLowerCase()) ? String(priority).toLowerCase() : 'normal',
    senderMailbox: senderMailbox || 'alerts@atechconsult.com',
    targetMode: String(targetMode || 'ALL_MATCHING').toUpperCase(),
    targetAudience: String(targetAudience || 'ALL_USERS').toUpperCase(),
    country: cleanCountry || null,
    state: cleanState || null,
    specificUserIds: Array.isArray(specificUserIds) ? specificUserIds.map(Number).filter(Boolean) : [],
    channels: { inApp: Boolean(channels?.inApp), email: Boolean(channels?.email) },
    scheduleMode: isScheduledFuture ? 'SCHEDULED' : 'IMMEDIATE',
    scheduledAt: effectiveStart.toISOString(),
    durationDays: cleanDurationDays,
    repeatCadence: cadence,
    nextRunAt: isScheduledFuture ? effectiveStart.toISOString() : null,
    expiresAt: expiresAt.toISOString(),
    createdBy: adminEmail,
    status: isScheduledFuture ? 'SCHEDULED' : 'QUEUED',
  };

  await saveCampaignToDb(campaign);

  if (isScheduledFuture) {
    const preview = campaign.targetMode === 'SPECIFIC_USERS' ? { deliverableCount: 0 } : await previewRecipients({
      targetMode: campaign.targetMode,
      targetAudience: campaign.targetAudience,
      country: cleanCountry,
      state: cleanState,
      specificUserIds: campaign.specificUserIds,
    });
    const expected = campaign.targetMode === 'SPECIFIC_USERS' ? campaign.specificUserIds.length : preview.deliverableCount;
    return {
      success: true,
      ...(await getCampaign(jobId)),
      totalRecipients: expected,
      message: `Campaign scheduled for ${effectiveStart.toLocaleString('en-US', { timeZone: 'America/Chicago', timeZoneName: 'short' })} — about ${expected} recipient(s).`,
    };
  }

  const next = cadence !== 'ONCE' ? computeNextRunAt(effectiveStart, cadence) : null;
  const validNext = next && next <= expiresAt ? next : null;
  const { queued, skipped } = await runCampaign(campaign, { nextRunAt: validNext });
  kickWorker();

  const settings = await getThrottleSettings();
  const est = estimateDelivery(0, settings, await getQueueBacklog());
  return {
    success: true,
    ...(await getCampaign(jobId)),
    estimate: est,
    message:
      queued > 0
        ? `Campaign queued: ${queued} email(s) will be delivered safely (~${formatDuration(est.etaMinutes)} at current limits)${skipped ? `, ${skipped} skipped (suppressed/invalid)` : ''}.`
        : `Campaign published${skipped ? ` — ${skipped} recipient(s) skipped (suppressed/invalid)` : ''}.`,
  };
}

function formatDuration(mins) {
  if (mins < 60) return `${Math.max(1, mins)} min`;
  if (mins < 1440) return `${Math.round(mins / 6) / 10} h`;
  return `${Math.round(mins / 144) / 10} days`;
}

async function publishInAppAnnouncement(job) {
  try {
    const annType = job.priority === 'urgent' ? 'critical' : job.priority === 'high' ? 'warning' : 'info';
    const geoTag = job.country ? ` [${job.country}${job.state ? `, ${job.state}` : ''}]` : '';
    await prisma.systemAnnouncement.create({
      data: {
        title: `${job.title}${geoTag}`,
        message: `${job.message} (Active for ${job.durationDays} day${job.durationDays > 1 ? 's' : ''})`,
        type: annType,
        isActive: true,
        createdBy: job.createdBy,
      },
    });
    try {
      const { apiCache } = await import('./cacheService.js');
      apiCache.del('announcements:public');
    } catch (_) {}
  } catch (err) {
    console.warn('[Broadcast In-App Announcement Error]:', err.message);
  }
}

// ==============================================================================
// 7. CAMPAIGN CONTROLS
// ==============================================================================
export async function pauseCampaign(campaignId, by = 'admin') {
  const c = await getCampaign(campaignId);
  if (!c) throw new Error('Campaign not found');
  if (!['PROCESSING', 'QUEUED'].includes(c.status)) throw new Error(`Cannot pause a ${c.status.toLowerCase()} campaign`);
  await setCampaignStatus(campaignId, 'PAUSED', `Paused by ${by}`);
  return getCampaign(campaignId);
}

export async function resumeCampaign(campaignId, by = 'admin') {
  const c = await getCampaign(campaignId);
  if (!c) throw new Error('Campaign not found');
  if (c.status !== 'PAUSED') throw new Error('Only paused campaigns can be resumed');
  await setCampaignStatus(campaignId, 'PROCESSING', `Resumed by ${by}`);
  kickWorker();
  return getCampaign(campaignId);
}

export async function cancelCampaign(campaignId, by = 'admin') {
  const c = await getCampaign(campaignId);
  if (!c) throw new Error('Campaign not found');
  if (['COMPLETED', 'CANCELLED'].includes(c.status)) throw new Error(`Campaign is already ${c.status.toLowerCase()}`);
  await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Email_Broadcast_Queue] SET status = 'CANCELLED', last_error = @P2 WHERE campaign_id = @P1 AND status = 'PENDING'`,
    campaignId,
    `Cancelled by ${by}`
  );
  await setCampaignStatus(campaignId, 'CANCELLED', `Cancelled by ${by}`, ', next_run_at = NULL, completed_at = SYSUTCDATETIME()');
  await refreshCampaignCounters(campaignId);
  return getCampaign(campaignId);
}

export async function retryFailedRecipients(campaignId, by = 'admin') {
  const c = await getCampaign(campaignId);
  if (!c) throw new Error('Campaign not found');
  if (c.status === 'CANCELLED') throw new Error('Campaign is cancelled');
  const n = await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Email_Broadcast_Queue]
     SET status = 'PENDING', attempts = 0, next_attempt_at = SYSUTCDATETIME(), last_error = NULL
     WHERE campaign_id = @P1 AND status = 'FAILED'`,
    campaignId
  );
  if (n > 0) {
    await setCampaignStatus(campaignId, 'PROCESSING', `${n} failed email(s) re-queued by ${by}`, ', completed_at = NULL');
    await refreshCampaignCounters(campaignId);
    kickWorker();
  }
  return { requeued: n, campaign: await getCampaign(campaignId) };
}

export async function listCampaignRecipients(campaignId, { status = '', search = '', limit = 50, offset = 0 } = {}) {
  await ensureEmailAuditTables();
  const conds = ['campaign_id = @P1'];
  const params = [campaignId];
  if (status && status !== 'ALL') {
    params.push(String(status).toUpperCase());
    conds.push(`status = @P${params.length}`);
  }
  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    conds.push(`(recipient_email LIKE @P${params.length} OR recipient_name LIKE @P${params.length})`);
  }
  const where = conds.join(' AND ');
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 500));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const items = await prisma.$queryRawUnsafe(
    `SELECT CAST(queue_id AS VARCHAR(30)) AS queueId, run_no AS runNo, user_id AS userId, recipient_email AS email,
            recipient_name AS name, country, state, status, attempts, next_attempt_at AS nextAttemptAt,
            last_error AS lastError, message_id AS messageId, sent_at AS sentAt
     FROM [dbo].[Email_Broadcast_Queue] WHERE ${where}
     ORDER BY queue_id ASC OFFSET ${safeOffset} ROWS FETCH NEXT ${safeLimit} ROWS ONLY`,
    ...params
  );
  const total = await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS n FROM [dbo].[Email_Broadcast_Queue] WHERE ${where}`, ...params);
  return { items: items || [], total: Number(total?.[0]?.n || 0) };
}

// ==============================================================================
// 8. EMAIL RENDERING
// ==============================================================================
function renderBroadcastEmail(campaign, recipient, { isTest = false } = {}) {
  const lovs = getBroadcastLovs();
  const categoryLabel = lovs.categories.find((c) => c.id === campaign.category)?.label || campaign.category || 'Notification';
  const priorityColor = campaign.priority === 'urgent' ? '#dc2626' : campaign.priority === 'high' ? '#d97706' : '#2563eb';
  const dashboardUrl = `${getPublicBaseUrl()}/dashboard`;
  const unsubscribeUrl = buildUnsubscribeUrl(recipient.email);
  const sentTimeUS = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(new Date());

  const subject = `${isTest ? '[TEST] ' : ''}[${categoryLabel}] ${campaign.title}`;
  const greetingName = recipient.fullName || 'Valued Customer';

  const html = renderEmailLayout({
    title: campaign.title,
    subtitle: `Hello ${greetingName}, here is an update from ATC Cloud.`,
    categoryBadge: categoryLabel,
    accentColor: priorityColor,
    preheader: String(campaign.message || '').replace(/\s+/g, ' ').slice(0, 120),
    contentHtml: `
      ${emailDetailBox(`
        <div style="font-size:16px;font-weight:700;color:#0f172a;margin:0 0 8px 0;">${escapeHtml(campaign.title)}</div>
        <div style="font-size:14px;line-height:1.7;color:#334155;white-space:pre-line;">${escapeHtml(campaign.message)}</div>
      `, { accent: priorityColor })}
      <p style="font-size:12px;color:#64748b;line-height:1.7;margin:0 0 8px 0;">
        <strong style="color:#334155;">Sent (US Central):</strong> ${escapeHtml(sentTimeUS)}
        ${campaign.durationDays > 1 ? ` &nbsp;&middot;&nbsp; <strong style="color:#334155;">Notice valid for:</strong> ${campaign.durationDays} days` : ''}
        ${campaign.country ? ` &nbsp;&middot;&nbsp; <strong style="color:#334155;">Region:</strong> ${escapeHtml(campaign.country)}${campaign.state ? `, ${escapeHtml(campaign.state)}` : ''}` : ''}
      </p>
      <p style="font-size:12px;color:#334155;margin:0;">
        <strong>Terms of contract:</strong> <a href="${TERMS_CONTRACT_URL}" style="color:#2e75b5;text-decoration:underline;">${TERMS_CONTRACT_URL}</a>
      </p>
    `,
    ctaText: 'Open ATC Cloud Dashboard',
    ctaUrl: dashboardUrl,
    footerNote: 'You are receiving this announcement because you have an ATC Cloud account.',
    recipientNote: `Sent to ${escapeHtml(recipient.email)} &nbsp;&middot;&nbsp; <a href="${unsubscribeUrl}" style="color:#64748b;text-decoration:underline;">Unsubscribe from announcements</a>`,
  });

  const text = [
    `Hello ${greetingName},`,
    '',
    campaign.title,
    '',
    campaign.message,
    '',
    `Sent (US Central): ${sentTimeUS}`,
    campaign.country ? `Region: ${campaign.country}${campaign.state ? `, ${campaign.state}` : ''}` : null,
    '',
    `Open your dashboard: ${dashboardUrl}`,
    `Terms of contract: ${TERMS_CONTRACT_URL}`,
    '',
    '— ATC Cloud (Analytical Technical Consulting)',
    `Unsubscribe from announcements: ${unsubscribeUrl}`,
  ]
    .filter((l) => l !== null)
    .join('\n');

  const headers = {
    'List-Unsubscribe': `<${unsubscribeUrl}>, <mailto:customer-support@atechconsult.com?subject=unsubscribe>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    'List-Id': 'ATC Cloud Announcements <announcements.atechconsult.com>',
    'Feedback-ID': `${String(campaign.jobId || 'test').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)}:${campaign.category}:broadcast:atechconsult`,
    Precedence: 'bulk',
    'Auto-Submitted': 'auto-generated',
    'X-Auto-Response-Suppress': 'All',
    'X-ATC-Audit-Logged': '1',
  };

  return { subject, html, text, headers };
}

/**
 * Send a single preview copy to the admin (not throttled, logged as TEST)
 */
export async function sendBroadcastTestEmail({ title, message, category = 'GENERAL', priority = 'normal', senderMailbox, to, adminName = 'Admin' }) {
  const email = normalizeEmail(to);
  if (!EMAIL_RE.test(email)) throw new Error('Invalid test recipient');
  const campaign = {
    jobId: 'test',
    title: String(title || '').trim() || '(No subject)',
    message: String(message || '').trim() || '(Empty message)',
    category: String(category || 'GENERAL').toUpperCase(),
    priority: String(priority || 'normal').toLowerCase(),
    durationDays: 1,
  };
  const { transporter, from, address } = getTransporterForMailbox(senderMailbox);
  const mail = renderBroadcastEmail(campaign, { email, fullName: adminName }, { isTest: true });
  try {
    const info = await transporter.sendMail({ from, to: email, ...mail });
    await logCustomerEmail({
      recipientEmail: email,
      recipientName: adminName,
      subject: mail.subject,
      bodyText: campaign.message,
      category: 'TEST',
      emailType: 'BROADCAST_TEST',
      priority: campaign.priority,
      senderMailbox: address,
      status: 'SENT',
      messageId: info?.messageId,
      smtpResponse: info?.response,
      sentBy: email,
      attempts: 1,
    });
    return { messageId: info?.messageId, response: info?.response };
  } catch (err) {
    await logCustomerEmail({
      recipientEmail: email,
      subject: mail.subject,
      category: 'TEST',
      emailType: 'BROADCAST_TEST',
      senderMailbox: address,
      status: 'FAILED',
      errorMessage: err.message,
      smtpResponse: err.response,
      sentBy: email,
      attempts: 1,
    });
    throw err;
  }
}

// ==============================================================================
// 9. SMTP ERROR CLASSIFICATION
// ==============================================================================
const BLOCK_SIGNALS =
  /(spamhaus|spamcop|barracuda|blacklist|blocklist|block list|\brbl\b|dnsbl|poor reputation|ip reputation|sender reputation|rate limit|rate-limit|ratelimit|too many (messages|emails|mails|connections|recipients)|sending limit|max(imum)? (defers|emails|messages)|exceeded the max|per hour|throttl|temporarily (deferred|rate)|unusual rate|spam detected|suspected spam|messages? (has|have) been blocked|access denied.*(ip|sender))/i;
const HARD_BOUNCE_SIGNALS =
  /(user unknown|unknown user|does not exist|doesn't exist|no such user|no such (mailbox|recipient)|mailbox (unavailable|not found|disabled)|invalid (recipient|mailbox|address)|recipient (address )?rejected|address rejected|account (has been )?disabled|5\.1\.1|5\.1\.10|5\.2\.1)/i;

export function classifySmtpError(err) {
  const code = Number(err?.responseCode || 0);
  const msg = `${err?.response || ''} ${err?.message || ''}`;
  if (BLOCK_SIGNALS.test(msg) || code === 421) return 'BLOCK';
  if (code >= 500 && HARD_BOUNCE_SIGNALS.test(msg)) return 'HARD_BOUNCE';
  if (code >= 400 && code < 500) return 'TEMPORARY';
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNRESET', 'EDNS', 'ECONNREFUSED', 'EAUTH'].includes(err?.code)) {
    return err.code === 'EAUTH' ? 'BLOCK' : 'TEMPORARY';
  }
  if (code >= 500) return 'PERMANENT';
  return 'TEMPORARY';
}

// ==============================================================================
// 10. THROTTLED WORKER
// ==============================================================================
const outcomeWindow = []; // rolling list of booleans (true = failed) for auto-pause
const domainSends = new Map(); // domain -> [timestamps] in last 60s
let workerBusy = false;
let lastBlockAt = 0;
let lastTick = { at: null, sent: 0, note: null };

function recordOutcome(failed, settings) {
  outcomeWindow.push(Boolean(failed));
  while (outcomeWindow.length > settings.autoPauseWindow) outcomeWindow.shift();
}

function domainAllowance(domain, settings) {
  const now = Date.now();
  const arr = (domainSends.get(domain) || []).filter((t) => now - t < 60000);
  domainSends.set(domain, arr);
  return settings.perDomainPerMinute - arr.length;
}
function noteDomainSend(domain) {
  const arr = domainSends.get(domain) || [];
  arr.push(Date.now());
  domainSends.set(domain, arr);
}

async function getSendCounters() {
  const r = await prisma.$queryRawUnsafe(`
    SELECT
      SUM(CASE WHEN sent_at >= DATEADD(SECOND, -60, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS lastMinute,
      SUM(CASE WHEN sent_at >= DATEADD(HOUR, -1, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS lastHour,
      COUNT(*) AS lastDay
    FROM [dbo].[Email_Broadcast_Queue]
    WHERE sent_at >= DATEADD(HOUR, -24, SYSUTCDATETIME())
      AND status IN ('SENT','FAILED','BOUNCED')
  `);
  return {
    lastMinute: Number(r?.[0]?.lastMinute || 0),
    lastHour: Number(r?.[0]?.lastHour || 0),
    lastDay: Number(r?.[0]?.lastDay || 0),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function deliverQueueItem(item, campaign, settings) {
  const { transporter, from, address } = getTransporterForMailbox(campaign.senderMailbox);
  const recipient = { email: item.email, fullName: item.name, userId: item.userId };
  const mail = renderBroadcastEmail(campaign, recipient);
  const attempts = Number(item.attempts || 0) + 1;
  const baseLog = {
    campaignId: campaign.jobId,
    userId: item.userId,
    recipientEmail: item.email,
    recipientName: item.name,
    country: item.country || campaign.country,
    state: item.state || campaign.state,
    subject: mail.subject,
    bodyText: campaign.message,
    targetMode: campaign.targetMode,
    targetAudience: campaign.targetMode === 'SPECIFIC_USERS' ? 'SPECIFIC_USERS' : campaign.targetAudience,
    category: campaign.category,
    priority: campaign.priority,
    senderMailbox: address,
    channel: 'EMAIL',
    durationDays: campaign.durationDays,
    sentBy: campaign.createdBy,
    emailType: 'BROADCAST',
    attempts,
  };

  try {
    const info = await transporter.sendMail({ from, to: item.email, ...mail });
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Email_Broadcast_Queue] SET status = 'SENT', attempts = @P2, sent_at = SYSUTCDATETIME(), message_id = @P3, last_error = NULL WHERE queue_id = @P1`,
      item.queueId,
      attempts,
      info?.messageId ? String(info.messageId).slice(0, 255) : null
    );
    await logCustomerEmail({ ...baseLog, status: 'SENT', messageId: info?.messageId, smtpResponse: info?.response });
    recordOutcome(false, settings);
    return 'SENT';
  } catch (err) {
    const kind = classifySmtpError(err);
    const errText = `${err?.responseCode ? `[${err.responseCode}] ` : ''}${err?.response || err?.message || 'Unknown error'}`.slice(0, 1000);

    if (kind === 'BLOCK') {
      // Put the email back, do not burn an attempt, and trip the circuit breaker
      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Email_Broadcast_Queue] SET status = 'PENDING', next_attempt_at = DATEADD(MINUTE, @P2, SYSUTCDATETIME()), last_error = @P3 WHERE queue_id = @P1`,
        item.queueId,
        settings.blockCooldownMinutes,
        errText
      );
      await tripCircuitBreaker(errText, settings);
      return 'BLOCK';
    }

    if (kind === 'TEMPORARY' && attempts < settings.maxAttempts) {
      const delay = settings.retryDelayMinutes * Math.pow(2, attempts - 1);
      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Email_Broadcast_Queue] SET status = 'PENDING', attempts = @P2, next_attempt_at = DATEADD(MINUTE, @P3, SYSUTCDATETIME()), last_error = @P4 WHERE queue_id = @P1`,
        item.queueId,
        attempts,
        delay,
        errText
      );
      recordOutcome(true, settings);
      return 'RETRY';
    }

    const finalStatus = kind === 'HARD_BOUNCE' ? 'BOUNCED' : 'FAILED';
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Email_Broadcast_Queue] SET status = @P2, attempts = @P3, sent_at = SYSUTCDATETIME(), last_error = @P4 WHERE queue_id = @P1`,
      item.queueId,
      finalStatus,
      attempts,
      errText
    );
    await logCustomerEmail({ ...baseLog, status: finalStatus, errorMessage: errText, smtpResponse: err?.response });
    if (kind === 'HARD_BOUNCE') {
      await addSuppression({
        email: item.email,
        reason: 'HARD_BOUNCE',
        source: 'SMTP',
        note: errText.slice(0, 300),
        userId: item.userId,
        createdBy: 'system',
      }).catch(() => {});
    }
    recordOutcome(true, settings);
    return finalStatus;
  }
}

async function tripCircuitBreaker(reason, settings) {
  const now = Date.now();
  const repeated = lastBlockAt && now - lastBlockAt < 2 * 3600 * 1000;
  lastBlockAt = now;
  if (repeated) {
    await pauseEngine(
      `Mail provider throttling/blocklist signal received again within 2 hours. Sending stopped until you review and resume. Last response: ${reason}`,
      'circuit-breaker'
    );
  } else {
    const until = new Date(now + settings.blockCooldownMinutes * 60000).toISOString();
    await setEngineState(
      {
        state: 'PAUSED',
        reason: `Mail provider signalled throttling/blocklisting — cooling down for ${settings.blockCooldownMinutes} min, then resuming automatically. Response: ${reason}`,
        cooldownUntil: until,
        autoResume: true,
      },
      'circuit-breaker'
    );
    console.warn(`[SafeBroadcast] Circuit breaker tripped. Cooling down until ${until}`);
  }
}

async function checkFailureRate(settings) {
  if (!settings.autoPauseEnabled) return;
  if (outcomeWindow.length < Math.min(settings.autoPauseWindow, 20)) return;
  const failed = outcomeWindow.filter(Boolean).length;
  const rate = (failed / outcomeWindow.length) * 100;
  if (rate >= settings.autoPauseFailureRatePct) {
    await pauseEngine(
      `Auto-paused: ${failed} of the last ${outcomeWindow.length} sends failed (${rate.toFixed(1)}%, limit ${settings.autoPauseFailureRatePct}%). Check the Email Logs for the SMTP errors, then resume.`,
      'auto-pause'
    );
  }
}

async function finalizeFinishedCampaigns(touched) {
  const rows = await prisma.$queryRawUnsafe(`
    SELECT c.campaign_id AS id, c.next_run_at AS nextRunAt
    FROM [dbo].[Email_Broadcast_Campaigns] c
    WHERE c.status = 'PROCESSING'
      AND NOT EXISTS (
        SELECT 1 FROM [dbo].[Email_Broadcast_Queue] q
        WHERE q.campaign_id = c.campaign_id AND q.status IN ('PENDING','SENDING')
      )
  `);
  for (const r of rows || []) {
    await refreshCampaignCounters(r.id);
    await setCampaignStatus(r.id, r.nextRunAt ? 'ACTIVE_RECURRING' : 'COMPLETED', null, ', completed_at = SYSUTCDATETIME()');
    touched.delete(r.id);
    console.log(`[SafeBroadcast] Campaign ${r.id} finished`);
  }
  for (const id of touched) await refreshCampaignCounters(id);
}

const campaignCache = new Map();
async function getCampaignCached(id) {
  const hit = campaignCache.get(id);
  if (hit && Date.now() - hit.at < 15000) return hit.c;
  const c = await getCampaign(id);
  campaignCache.set(id, { c, at: Date.now() });
  return c;
}

async function workerTick() {
  if (workerBusy) return;
  workerBusy = true;
  const touched = new Set();
  try {
    await ensureEmailAuditTables();
    const settings = await getThrottleSettings();
    let engine = await getEngineState();

    if (engine.state === 'PAUSED') {
      if (engine.autoResume && engine.cooldownUntil && new Date(engine.cooldownUntil).getTime() <= Date.now()) {
        engine = await setEngineState({ state: 'RUNNING' }, 'circuit-breaker');
        outcomeWindow.length = 0;
        console.log('[SafeBroadcast] Cool-down finished, engine resumed automatically');
      } else {
        lastTick = { at: new Date().toISOString(), sent: 0, note: 'Engine paused' };
        return;
      }
    }
    if (!isWithinSendWindow(settings)) {
      lastTick = { at: new Date().toISOString(), sent: 0, note: 'Outside sending window' };
      return;
    }

    const counters = await getSendCounters();
    const { cap: dailyCap } = effectiveDailyCap(settings);
    const perTickSlots = Math.max(1, Math.ceil(settings.perMinute / (60000 / TICK_MS)));
    const allowance = Math.min(
      perTickSlots,
      settings.perMinute - counters.lastMinute,
      settings.perHour - counters.lastHour,
      dailyCap - counters.lastDay
    );
    if (allowance <= 0) {
      lastTick = {
        at: new Date().toISOString(),
        sent: 0,
        note:
          counters.lastDay >= dailyCap
            ? 'Daily cap reached'
            : counters.lastHour >= settings.perHour
            ? 'Hourly cap reached'
            : 'Minute cap reached',
      };
      return;
    }

    const candidates = await prisma.$queryRawUnsafe(`
      SELECT TOP (${Math.min(500, allowance * 10)})
        CAST(q.queue_id AS VARCHAR(30)) AS queueId, q.campaign_id AS campaignId, q.user_id AS userId,
        q.recipient_email AS email, q.recipient_name AS name, q.recipient_domain AS domain,
        q.country, q.state, q.attempts
      FROM [dbo].[Email_Broadcast_Queue] q
      INNER JOIN [dbo].[Email_Broadcast_Campaigns] c ON c.campaign_id = q.campaign_id
      WHERE q.status = 'PENDING' AND q.next_attempt_at <= SYSUTCDATETIME() AND c.status = 'PROCESSING'
      ORDER BY CASE c.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, q.queue_id ASC
    `);
    if (!candidates?.length) {
      lastTick = { at: new Date().toISOString(), sent: 0, note: 'Queue empty' };
      await finalizeFinishedCampaigns(touched);
      return;
    }

    // Pick respecting per-domain caps
    const picked = [];
    const domainBudget = new Map();
    for (const c of candidates) {
      if (picked.length >= allowance) break;
      const d = c.domain || emailDomain(c.email);
      if (!domainBudget.has(d)) domainBudget.set(d, domainAllowance(d, settings));
      if (domainBudget.get(d) <= 0) continue;
      domainBudget.set(d, domainBudget.get(d) - 1);
      picked.push(c);
    }
    if (!picked.length) {
      lastTick = { at: new Date().toISOString(), sent: 0, note: 'Per-domain caps reached' };
      return;
    }

    // Claim rows
    const ids = picked.map((p) => p.queueId).join(',');
    await prisma.$executeRawUnsafe(
      `UPDATE [dbo].[Email_Broadcast_Queue] SET status = 'SENDING' WHERE status = 'PENDING' AND queue_id IN (${ids})`
    );

    let sentThisTick = 0;
    let stop = false;
    const queue = [...picked];
    const workers = Array.from({ length: Math.min(settings.concurrency, queue.length) }, async () => {
      while (queue.length && !stop) {
        const item = queue.shift();
        const campaign = await getCampaignCached(item.campaignId);
        if (!campaign) {
          await prisma.$executeRawUnsafe(
            `UPDATE [dbo].[Email_Broadcast_Queue] SET status = 'PENDING' WHERE queue_id = @P1 AND status = 'SENDING'`,
            item.queueId
          );
          continue;
        }
        noteDomainSend(item.domain || emailDomain(item.email));
        const result = await deliverQueueItem(item, campaign, settings);
        touched.add(item.campaignId);
        if (result === 'SENT') sentThisTick += 1;
        if (result === 'BLOCK') stop = true;
        if (settings.jitterMs > 0) await sleep(Math.floor(Math.random() * settings.jitterMs));
      }
    });
    await Promise.all(workers);

    // Anything not processed because we stopped goes back to PENDING
    if (queue.length) {
      await prisma.$executeRawUnsafe(
        `UPDATE [dbo].[Email_Broadcast_Queue] SET status = 'PENDING' WHERE status = 'SENDING' AND queue_id IN (${queue.map((q) => q.queueId).join(',')})`
      );
    }

    await checkFailureRate(settings);
    await finalizeFinishedCampaigns(touched);
    lastTick = { at: new Date().toISOString(), sent: sentThisTick, note: stop ? 'Circuit breaker tripped' : 'Sending' };
  } catch (err) {
    console.warn('[SafeBroadcast Worker]', err.message);
    lastTick = { at: new Date().toISOString(), sent: 0, note: `Worker error: ${err.message}` };
  } finally {
    workerBusy = false;
  }
}

let kickTimer = null;
function kickWorker() {
  if (kickTimer) return;
  kickTimer = setTimeout(() => {
    kickTimer = null;
    workerTick();
  }, 500);
}

// ==============================================================================
// 11. DELIVERABILITY HEALTH (DNS + blocklists)
// ==============================================================================
const resolver = dns.promises;
let lastHealth = null;

async function safeResolve(fn, ...args) {
  try {
    return await fn(...args);
  } catch {
    return null;
  }
}

const DNSBLS = [
  { zone: 'zen.spamhaus.org', name: 'Spamhaus ZEN' },
  { zone: 'bl.spamcop.net', name: 'SpamCop' },
  { zone: 'b.barracudacentral.org', name: 'Barracuda' },
  { zone: 'psbl.surriel.com', name: 'PSBL' },
  { zone: 'dnsbl-1.uceprotect.net', name: 'UCEPROTECT L1' },
];

async function checkBlocklists(ip) {
  const rev = ip.split('.').reverse().join('.');
  return Promise.all(
    DNSBLS.map(async (bl) => {
      const res = await safeResolve(resolver.resolve4, `${rev}.${bl.zone}`);
      if (!res || !res.length) return { ...bl, listed: false, status: 'clean' };
      // Spamhaus returns 127.255.255.x when the query is refused (public resolver) — not a listing
      if (res.some((a) => a.startsWith('127.255.255.'))) return { ...bl, listed: false, status: 'unknown', detail: 'Query refused by list (public DNS resolver)' };
      return { ...bl, listed: true, status: 'listed', detail: res.join(', ') };
    })
  );
}

export async function runDeliverabilityHealthCheck({ domain = 'atechconsult.com' } = {}) {
  const smtpHost = process.env.SMTP_HOST || 'mail.atechconsult.com';
  const checks = [];

  const mx = await safeResolve(resolver.resolveMx, domain);
  checks.push({
    id: 'mx',
    label: 'MX record',
    status: mx?.length ? 'pass' : 'fail',
    detail: mx?.length ? mx.map((m) => `${m.exchange} (${m.priority})`).join(', ') : 'No MX record found',
  });

  const txt = (await safeResolve(resolver.resolveTxt, domain)) || [];
  const spf = txt.map((t) => t.join('')).find((t) => t.toLowerCase().startsWith('v=spf1'));
  checks.push({
    id: 'spf',
    label: 'SPF record',
    status: spf ? (/[-~]all/.test(spf) ? 'pass' : 'warn') : 'fail',
    detail: spf || 'Missing — add a TXT record like "v=spf1 a mx ip4:<mail-ip> -all"',
  });

  const dmarcTxt = (await safeResolve(resolver.resolveTxt, `_dmarc.${domain}`)) || [];
  const dmarc = dmarcTxt.map((t) => t.join('')).find((t) => t.toLowerCase().startsWith('v=dmarc1'));
  const policy = dmarc?.match(/;\s*p=(\w+)/i)?.[1]?.toLowerCase();
  checks.push({
    id: 'dmarc',
    label: 'DMARC policy',
    status: dmarc ? (policy === 'none' ? 'warn' : 'pass') : 'fail',
    detail: dmarc
      ? `${dmarc}${policy === 'none' ? ' — p=none only monitors; move to quarantine once reports are clean' : ''}`
      : 'Missing — Gmail/Yahoo require DMARC for bulk senders (e.g. "v=DMARC1; p=quarantine; rua=mailto:dmarc@' + domain + '")',
  });

  let dkimFound = null;
  for (const sel of ['default', 'dkim', 'mail', 'selector1', 'selector2', 'google', 's1', 'k1']) {
    const r = await safeResolve(resolver.resolveTxt, `${sel}._domainkey.${domain}`);
    const rec = r?.map((t) => t.join('')).find((t) => /v=DKIM1|k=rsa|p=/i.test(t));
    if (rec) {
      dkimFound = sel;
      break;
    }
  }
  checks.push({
    id: 'dkim',
    label: 'DKIM signing key',
    status: dkimFound ? 'pass' : 'warn',
    detail: dkimFound ? `Found selector "${dkimFound}._domainkey"` : 'No key found on common selectors — confirm DKIM is enabled in your mail server (cPanel → Email Deliverability)',
  });

  const ips = (await safeResolve(resolver.resolve4, smtpHost)) || [];
  const ip = ips[0] || null;
  let ptr = null;
  if (ip) ptr = await safeResolve(resolver.reverse, ip);
  checks.push({
    id: 'ptr',
    label: 'Reverse DNS (PTR)',
    status: ip && ptr?.length ? 'pass' : 'warn',
    detail: ip ? (ptr?.length ? `${ip} → ${ptr.join(', ')}` : `${ip} has no PTR record — ask your host to set it to ${smtpHost}`) : `Could not resolve ${smtpHost}`,
  });

  let blocklists = [];
  if (ip) blocklists = await checkBlocklists(ip);
  const listed = blocklists.filter((b) => b.listed);
  checks.push({
    id: 'dnsbl',
    label: 'IP blocklists',
    status: !ip ? 'warn' : listed.length ? 'fail' : 'pass',
    detail: !ip ? 'Mail server IP unknown' : listed.length ? `Listed on: ${listed.map((l) => l.name).join(', ')}` : `Not listed on ${blocklists.filter((b) => b.status === 'clean').length} checked lists`,
  });

  lastHealth = { checkedAt: new Date().toISOString(), domain, smtpHost, ip, checks, blocklists };
  return lastHealth;
}

async function periodicBlocklistGuard() {
  try {
    const settings = await getThrottleSettings();
    if (!settings.blacklistCheckEnabled) return;
    const h = await runDeliverabilityHealthCheck();
    const listed = (h.blocklists || []).filter((b) => b.listed);
    if (listed.length) {
      const engine = await getEngineState({ fresh: true });
      if (engine.state !== 'PAUSED') {
        await pauseEngine(
          `Mail server IP ${h.ip} is listed on ${listed.map((l) => l.name).join(', ')}. Broadcast sending stopped to protect reputation — request delisting, then resume.`,
          'blocklist-monitor'
        );
      }
    }
  } catch (err) {
    console.warn('[SafeBroadcast Blocklist Guard]', err.message);
  }
}

export function getLastHealth() {
  return lastHealth;
}

// ==============================================================================
// 12. ENGINE STATUS (for the admin dashboard)
// ==============================================================================
export async function getEngineStatus() {
  await ensureEmailAuditTables();
  const [settings, engine, counters] = await Promise.all([getThrottleSettings(), getEngineState(), getSendCounters()]);
  const queueRows = await prisma.$queryRawUnsafe(`
    SELECT
      SUM(CASE WHEN q.status = 'PENDING' AND c.status = 'PROCESSING' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN q.status = 'PENDING' AND c.status = 'PAUSED' THEN 1 ELSE 0 END) AS pendingPaused,
      SUM(CASE WHEN q.status = 'SENDING' THEN 1 ELSE 0 END) AS sending,
      SUM(CASE WHEN q.status = 'PENDING' AND q.attempts > 0 THEN 1 ELSE 0 END) AS retrying
    FROM [dbo].[Email_Broadcast_Queue] q
    INNER JOIN [dbo].[Email_Broadcast_Campaigns] c ON c.campaign_id = q.campaign_id
    WHERE q.status IN ('PENDING','SENDING')
  `);
  const campaigns = await prisma.$queryRawUnsafe(`
    SELECT
      SUM(CASE WHEN status = 'PROCESSING' THEN 1 ELSE 0 END) AS processing,
      SUM(CASE WHEN status = 'PAUSED' THEN 1 ELSE 0 END) AS paused,
      SUM(CASE WHEN status IN ('SCHEDULED','ACTIVE_RECURRING') THEN 1 ELSE 0 END) AS scheduled
    FROM [dbo].[Email_Broadcast_Campaigns]
  `);
  const supp = await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS n FROM [dbo].[Email_Suppression_List]`);
  const daily = effectiveDailyCap(settings);
  const q = queueRows?.[0] || {};
  const pending = Number(q.pending || 0);

  const { _updatedBy, _updatedAt, ...cleanSettings } = settings;
  return {
    engine: { state: engine.state, reason: engine.reason, pausedAt: engine.pausedAt, pausedBy: engine.pausedBy, cooldownUntil: engine.cooldownUntil },
    settings: cleanSettings,
    settingsUpdatedBy: _updatedBy,
    settingsUpdatedAt: _updatedAt,
    usage: {
      lastMinute: counters.lastMinute,
      lastHour: counters.lastHour,
      last24h: counters.lastDay,
      perMinute: settings.perMinute,
      perHour: settings.perHour,
      dailyCap: daily.cap,
      warmupDay: daily.warmupDay,
      warmupComplete: daily.warmupComplete || false,
    },
    queue: {
      pending,
      pendingPaused: Number(q.pendingPaused || 0),
      sending: Number(q.sending || 0),
      retrying: Number(q.retrying || 0),
    },
    campaigns: {
      processing: Number(campaigns?.[0]?.processing || 0),
      paused: Number(campaigns?.[0]?.paused || 0),
      scheduled: Number(campaigns?.[0]?.scheduled || 0),
    },
    suppressedCount: Number(supp?.[0]?.n || 0),
    sendWindowOpen: isWithinSendWindow(settings),
    logSpoolPending: getSpoolPendingCount(),
    estimateForBacklog: estimateDelivery(0, settings, pending),
    recentFailureRate: outcomeWindow.length ? (outcomeWindow.filter(Boolean).length / outcomeWindow.length) * 100 : 0,
    lastTick,
    health: lastHealth ? { checkedAt: lastHealth.checkedAt, failing: lastHealth.checks.filter((c) => c.status === 'fail').map((c) => c.label) } : null,
  };
}

// ==============================================================================
// 13. SCHEDULER (scheduled + recurring runs) & BOOT
// ==============================================================================
async function processDueBroadcastCampaigns() {
  try {
    await ensureEmailAuditTables();
    const dueRows = await prisma.$queryRawUnsafe(`
      SELECT TOP (10) ${CAMPAIGN_SELECT}
      FROM [dbo].[Email_Broadcast_Campaigns]
      WHERE status IN ('SCHEDULED', 'ACTIVE_RECURRING')
        AND next_run_at IS NOT NULL
        AND next_run_at <= SYSUTCDATETIME()
    `);

    for (const row of dueRows || []) {
      const now = new Date();
      const expiresAt = row.expiresAt ? new Date(row.expiresAt) : null;
      if (expiresAt && now > expiresAt) {
        await setCampaignStatus(row.jobId, 'COMPLETED', 'Active period ended', ', next_run_at = NULL, completed_at = SYSUTCDATETIME()');
        continue;
      }
      let specificUserIds = [];
      try {
        specificUserIds = row.specificUserIdsJson ? JSON.parse(row.specificUserIdsJson) : [];
      } catch {}
      const campaign = shapeCampaign(row);
      campaign.specificUserIds = specificUserIds;
      const next = computeNextRunAt(now, row.repeatCadence);
      const validNext = next && (!expiresAt || next <= expiresAt) ? next : null;
      await runCampaign(campaign, { nextRunAt: validNext });
      kickWorker();
    }
  } catch (err) {
    console.warn('[SafeBroadcast Scheduler Notice]:', err.message);
  }
}

async function recoverAfterRestart() {
  try {
    await ensureEmailAuditTables();
    // Any row claimed by a previous process that died mid-send goes back to the queue
    const n = await prisma.$executeRawUnsafe(`UPDATE [dbo].[Email_Broadcast_Queue] SET status = 'PENDING' WHERE status = 'SENDING'`);
    // Legacy campaigns from the old in-memory engine that never finished
    await prisma.$executeRawUnsafe(`
      UPDATE c SET status = 'COMPLETED', status_reason = 'Closed after engine upgrade', completed_at = COALESCE(completed_at, SYSUTCDATETIME())
      FROM [dbo].[Email_Broadcast_Campaigns] c
      WHERE c.status IN ('QUEUED','PROCESSING')
        AND NOT EXISTS (SELECT 1 FROM [dbo].[Email_Broadcast_Queue] q WHERE q.campaign_id = c.campaign_id)
        AND c.created_at < DATEADD(MINUTE, -5, SYSUTCDATETIME())
    `);
    if (n > 0) console.log(`[SafeBroadcast] Recovered ${n} in-flight email(s) after restart`);
  } catch (err) {
    console.warn('[SafeBroadcast Recovery]', err.message);
  }
}

let schedulerStarted = false;
export function startBroadcastSchedulerWorker() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  ensureEmailAuditTables()
    .then(() => recoverAfterRestart())
    .then(() => purgeExpiredEmailAuditRecords())
    .catch(() => {});
  setInterval(workerTick, TICK_MS);
  setInterval(processDueBroadcastCampaigns, 60 * 1000);
  setInterval(purgeExpiredEmailAuditRecords, 24 * 60 * 60 * 1000);
  setTimeout(periodicBlocklistGuard, 60 * 1000);
  setInterval(periodicBlocklistGuard, 6 * 60 * 60 * 1000);
}

// Auto-initialize on module load
startBroadcastSchedulerWorker();
