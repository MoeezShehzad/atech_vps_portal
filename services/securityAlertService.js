// ==============================================================================
// Service: securityAlertService.js
// Purpose: Instant Security & Support Ticket Alerts via Email + Telegram Bot
//   1. Admin / Support Staff login alerts (IP, country, user-agent, timestamp)
//   2. 5+ failed admin login attempts brute-force alert (15-min sliding window)
//   3. New customer support ticket alert with direct admin link
// ==============================================================================

import { sendSystemAlertEmail } from './emailService.js';

const FAILED_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const FAILED_THRESHOLD = 5;
const ALERT_COOLDOWN_MS = 15 * 60 * 1000; // Prevent spam per IP

// In-memory tracker: ip -> { attempts: number[], lastAlertAt: number, emails: Set<string> }
const failedAdminAttempts = new Map();

function getClientIp(req) {
  const cfIp = req?.headers?.['cf-connecting-ip'];
  if (cfIp) return String(cfIp).trim();
  const xff = req?.headers?.['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return req?.ip || req?.socket?.remoteAddress || 'Unknown';
}

function getClientCountry(req) {
  return (
    req?.headers?.['cf-ipcountry'] ||
    req?.headers?.['x-vercel-ip-country'] ||
    'Unknown'
  );
}

function getUserAgent(req) {
  return String(req?.headers?.['user-agent'] || 'Unknown').slice(0, 180);
}

function getAdminPortalUrl() {
  return (process.env.ADMIN_URL || 'https://admin.atechconsult.com').replace(/\/$/, '');
}

function getSupportPortalUrl() {
  return (process.env.SUPPORT_URL || 'https://support.atechconsult.com').replace(/\/$/, '');
}

function getAlertTargetEmail() {
  return (
    process.env.ADMIN_ALERT_EMAIL ||
    process.env.ADMIN_EMAIL ||
    process.env.SUPPORT_EMAIL ||
    process.env.SMTP_USER ||
    null
  );
}

async function sendTelegramAlert(text) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) return;

  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.warn(`[SecurityAlert] Telegram API returned ${res.status}: ${body.slice(0, 200)}`);
    }
  } catch (err) {
    console.warn('[SecurityAlert] Telegram dispatch failed:', err.message);
  }
}

async function dispatchAlert({ subject, alertLevel = 'INFO', emailDetails, telegramText }) {
  const tasks = [];

  const targetEmail = getAlertTargetEmail();
  if (targetEmail) {
    tasks.push(
      sendSystemAlertEmail({
        subject,
        alertLevel,
        details: emailDetails,
        targetEmail,
        fromAdmin: true,
        ctaText: 'Open Admin Control Center',
        ctaUrl: getAdminPortalUrl(),
      }).catch((err) => {
        console.warn('[SecurityAlert] Email dispatch failed:', err.message);
      })
    );
  }

  tasks.push(sendTelegramAlert(telegramText));
  await Promise.allSettled(tasks);
}

/**
 * 1. Instant Alert on Admin / Staff Login
 */
export function notifyAdminLogin({ req, user, roles = [], surface = 'admin' }) {
  const ip = getClientIp(req);
  const country = getClientCountry(req);
  const ua = getUserAgent(req);
  const ts = new Date().toISOString();
  const roleLabel = roles.join(', ') || 'Staff';

  const portalLabel = surface === 'support' ? 'Support Desk' : 'Admin Control Center';
  const subject = `${portalLabel} Login: ${user.email} (${ip})`;
  const emailDetails = [
    `Event: ${portalLabel} Login`,
    `User: ${user.fullName || user.email} <${user.email}>`,
    `Roles: ${roleLabel}`,
    `IP Address: ${ip}`,
    `Country: ${country}`,
    `Device/UA: ${ua}`,
    `Timestamp (UTC): ${ts}`,
  ].join('\n');

  const telegramText =
    `🔐 <b>ATC Admin Login</b>\n` +
    `<b>User:</b> ${user.email} (${roleLabel})\n` +
    `<b>IP:</b> <code>${ip}</code> (${country})\n` +
    `<b>Time:</b> ${ts}`;

  dispatchAlert({ subject, alertLevel: 'INFO', emailDetails, telegramText }).catch(() => {});
}

/**
 * 2. Track Failed Admin Login Attempts & Alert at 5+ within 15 minutes
 */
export function recordFailedAdminLogin({ req, email, reason = 'Invalid credentials' }) {
  const ip = getClientIp(req);
  const country = getClientCountry(req);
  const ua = getUserAgent(req);
  const now = Date.now();

  let entry = failedAdminAttempts.get(ip);
  if (!entry) {
    entry = { attempts: [], lastAlertAt: 0, emails: new Set() };
    failedAdminAttempts.set(ip, entry);
  }

  // Prune attempts outside the 15-minute window
  entry.attempts = entry.attempts.filter((t) => now - t <= FAILED_WINDOW_MS);
  entry.attempts.push(now);
  if (email) entry.emails.add(String(email).toLowerCase().trim());

  // Periodic cleanup if map grows large
  if (failedAdminAttempts.size > 500) {
    for (const [k, v] of failedAdminAttempts.entries()) {
      if (v.attempts.every((t) => now - t > FAILED_WINDOW_MS)) {
        failedAdminAttempts.delete(k);
      }
    }
  }

  if (entry.attempts.length >= FAILED_THRESHOLD && now - entry.lastAlertAt >= ALERT_COOLDOWN_MS) {
    entry.lastAlertAt = now;
    const count = entry.attempts.length;
    const triedEmails = Array.from(entry.emails).slice(0, 10).join(', ') || 'Unknown';
    const ts = new Date(now).toISOString();

    const subject = `SECURITY ALERT: ${count} Failed Admin Logins from ${ip}`;
    const emailDetails = [
      `Event: Multiple Failed Admin Portal Login Attempts`,
      `Attempts (last 15 min): ${count}`,
      `Source IP: ${ip}`,
      `Country: ${country}`,
      `Targeted Email(s): ${triedEmails}`,
      `Last Reason: ${reason}`,
      `Device/UA: ${ua}`,
      `Timestamp (UTC): ${ts}`,
    ].join('\n');

    const telegramText =
      `🚨 <b>CRITICAL: ${count} Failed Admin Logins</b>\n` +
      `<b>IP:</b> <code>${ip}</code> (${country})\n` +
      `<b>Email(s):</b> ${triedEmails}\n` +
      `<b>Reason:</b> ${reason}\n` +
      `<b>Time:</b> ${ts}`;

    dispatchAlert({ subject, alertLevel: 'CRITICAL', emailDetails, telegramText }).catch(() => {});
  }
}

/**
 * 3. Instant Alert on New Customer Support Ticket
 */
export function notifyNewSupportTicket({ ticket, customerName, customerEmail }) {
  const supportUrl = getSupportPortalUrl();
  const ts = new Date().toISOString();

  const subject = `New Support Ticket #${ticket.id} [${ticket.priority}]: ${ticket.subject}`;
  const emailDetails = [
    `Event: New Customer Support Ticket Submitted`,
    `Ticket ID: #${ticket.id}`,
    `Priority: ${ticket.priority}`,
    `Customer: ${customerName || 'Customer'} <${customerEmail || 'Unknown'}>`,
    `Subject: ${ticket.subject}`,
    `Message Preview: ${String(ticket.message || '').slice(0, 300)}`,
    `Open in Support Desk: ${supportUrl}`,
    `Timestamp (UTC): ${ts}`,
  ].join('\n');

  const telegramText =
    `🎫 <b>New Support Ticket #${ticket.id}</b> [${ticket.priority}]\n` +
    `<b>From:</b> ${customerName || 'Customer'} (${customerEmail || 'N/A'})\n` +
    `<b>Subject:</b> ${ticket.subject}\n` +
    `<b>Support Desk:</b> ${supportUrl}`;

  // Note: emailService.sendTicketCreatedNotification already sends email to support;
  // we dispatch Telegram + alert email (if ADMIN_ALERT_EMAIL is configured separately)
  const tasks = [sendTelegramAlert(telegramText)];
  if (process.env.ADMIN_ALERT_EMAIL) {
    tasks.push(
      sendSystemAlertEmail({
        subject,
        alertLevel: ticket.priority === 'URGENT' || ticket.priority === 'HIGH' ? 'WARNING' : 'INFO',
        details: emailDetails,
        targetEmail: process.env.ADMIN_ALERT_EMAIL,
        fromAdmin: true,
        ctaText: 'Open Support Desk',
        ctaUrl: supportUrl,
      }).catch((err) => {
        console.warn('[SecurityAlert] Ticket alert email failed:', err.message);
      })
    );
  }
  Promise.allSettled(tasks).catch(() => {});
}

export default {
  notifyAdminLogin,
  recordFailedAdminLogin,
  notifyNewSupportTicket,
};
