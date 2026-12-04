// ==============================================================================
// Service: safeBroadcastService.js
// Purpose: Enterprise Targeted Notification & Broadcast Engine
//          - Geo targeting: Country -> State/Province cascading filters
//          - Audience targeting: All Matching Users OR Specific Selected Users
//          - Scheduling: Immediate OR Date/Time scheduled + Duration (for N days) + Repeat Cadence
//          - Full LOVs: Categories, Priorities, Sender Mailboxes, Audiences, Cadences
//          - Persistent 8-Month Customer Email Audit Log in MS SQL Server
//          - Anti-Spam Throttled Dispatch (20 emails/batch with 2.5s jitter)
// ==============================================================================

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
} from './emailAuditService.js';
import prisma from '../lib/prisma.js';

const ATC_LOGO_URL = 'https://www.atechconsult.com/ATC_Logo.png';
const TERMS_CONTRACT_URL = 'https://www.atechconsult.com/Terms&Conditions';

// In-memory cache for active real-time progress polling
const broadcastJobs = new Map();

/**
 * Standard LOVs (List of Values) for Notification Email Composer
 */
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
      { id: 'normal', label: 'Normal (Standard Notification)' },
      { id: 'high', label: 'High Priority (Urgent Notice)' },
      { id: 'urgent', label: 'Critical / Urgent Advisory' },
    ],
    senderMailboxes: [
      { id: 'alerts@atechconsult.com', label: 'ATC Alerts (alerts@atechconsult.com)' },
      { id: 'billing@atechconsult.com', label: 'ATC Billing (billing@atechconsult.com)' },
      { id: 'customer-support@atechconsult.com', label: 'ATC Support (customer-support@atechconsult.com)' },
      { id: 'no-reply@atechconsult.com', label: 'ATC No-Reply (no-reply@atechconsult.com)' },
    ],
    audiences: [
      { id: 'ALL_USERS', label: 'All Users', desc: 'All active portal accounts' },
      { id: 'ACTIVE_VPS_USERS', label: 'Active VPS Owners', desc: 'Tenants with deployed VMs' },
      { id: 'SERVICE_PROVIDERS', label: 'Service Providers', desc: 'Resellers and B2B partners' },
      { id: 'UNPAID_INVOICES', label: 'Pending Invoices', desc: 'Customers with unpaid invoices' },
    ],
    repeatCadences: [
      { id: 'ONCE', label: 'One-Time Send' },
      { id: 'DAILY', label: 'Daily Reminder (for duration days)' },
      { id: 'EVERY_2_DAYS', label: 'Every 2 Days (for duration days)' },
      { id: 'WEEKLY', label: 'Weekly Reminder (for duration days)' },
    ],
    durationPresets: [1, 3, 7, 14, 30],
    retentionMonths: EMAIL_AUDIT_RETENTION_MONTHS,
  };
}

function getTransporterForMailbox(mailbox) {
  const m = String(mailbox || '').toLowerCase();
  if (m.includes('billing')) return { transporter: transporterBilling, from: `"ATC Cloud Billing" <billing@atechconsult.com>` };
  if (m.includes('support')) return { transporter: transporterSupport, from: `"ATC Customer Support" <customer-support@atechconsult.com>` };
  if (m.includes('no-reply')) return { transporter: transporterNoReply, from: `"ATC Cloud" <no-reply@atechconsult.com>` };
  return { transporter: transporterAlerts, from: `"ATC Cloud Platform" <alerts@atechconsult.com>` };
}

function computeNextRunAt(fromDate, repeatCadence) {
  const base = new Date(fromDate);
  const cad = String(repeatCadence || 'ONCE').toUpperCase();
  if (cad === 'DAILY') return new Date(base.getTime() + 24 * 60 * 60 * 1000);
  if (cad === 'EVERY_2_DAYS') return new Date(base.getTime() + 2 * 24 * 60 * 60 * 1000);
  if (cad === 'WEEKLY') return new Date(base.getTime() + 7 * 24 * 60 * 60 * 1000);
  return null;
}

/**
 * Resolve matching recipients by Country, State/Province, Audience Segment, or Specific User IDs
 */
export async function resolveBroadcastRecipients({
  targetMode = 'ALL_MATCHING', // ALL_MATCHING | SPECIFIC_USERS
  targetAudience = 'ALL_USERS',
  country = '',
  state = '',
  specificUserIds = [],
  search = '',
  ignoreGeoOnSearch = false,
} = {}) {
  const userQuery = { isActive: true };
  const hasSearch = Boolean(search && String(search).trim());

  // Specific Users mode vs Audience Segment
  const cleanIds = Array.isArray(specificUserIds)
    ? specificUserIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0)
    : [];

  if (String(targetMode).toUpperCase() === 'SPECIFIC_USERS') {
    if (cleanIds.length === 0) {
      return [];
    }
    // Always honor explicitly selected specific users regardless of geo filter
    userQuery.userId = { in: cleanIds };
  } else {
    // Geo filters (Country & State/Province) — bypassed only when admin is explicitly searching by email/name
    if (!(ignoreGeoOnSearch && hasSearch)) {
      const cleanCountry = String(country || '').trim();
      const cleanState = String(state || '').trim();

      if (cleanCountry && cleanCountry.toUpperCase() !== 'ALL' && !cleanCountry.toLowerCase().startsWith('all countries')) {
        userQuery.country = { equals: cleanCountry };
      }
      if (cleanState && cleanState.toUpperCase() !== 'ALL' && !cleanState.toLowerCase().startsWith('all states')) {
        userQuery.state = { equals: cleanState };
      }
    }

    const audKey = String(targetAudience || 'ALL_USERS').toUpperCase();
    if (audKey === 'ACTIVE_VPS_USERS' || audKey === 'VPS_OWNERS') {
      userQuery.virtualMachines = {
        some: { status: { not: 'TERMINATED' } },
      };
    } else if (audKey === 'SERVICE_PROVIDERS') {
      userQuery.userRoles = {
        some: { role: { roleName: 'Service_Provider' } },
      };
    } else if (audKey === 'UNPAID_INVOICES' || audKey === 'UNPAID') {
      userQuery.invoices = {
        some: { status: { in: ['PENDING', 'UNPAID', 'OVERDUE'] } },
      };
    }
  }

  const users = await prisma.user.findMany({
    where: userQuery,
    select: {
      userId: true,
      email: true,
      fullName: true,
      country: true,
      state: true,
      city: true,
    },
    orderBy: { fullName: 'asc' },
  });

  if (hasSearch) {
    const q = String(search).trim().toLowerCase();
    return users.filter(
      (u) =>
        (u.email || '').toLowerCase().includes(q) ||
        (u.fullName || '').toLowerCase().includes(q) ||
        (u.city || '').toLowerCase().includes(q) ||
        (u.state || '').toLowerCase().includes(q) ||
        (u.country || '').toLowerCase().includes(q)
    );
  }

  return users;
}

/**
 * Persist campaign record in MS SQL (retained 8 months)
 */
async function saveCampaignToDb(job) {
  try {
    await ensureEmailAuditTables();
    await prisma.$executeRawUnsafe(
      `
      INSERT INTO [dbo].[Email_Broadcast_Campaigns]
        (campaign_id, title, message, category, priority, sender_mailbox, target_mode, target_audience, target_country, target_state, specific_user_ids, channels_json, schedule_mode, scheduled_at, duration_days, repeat_cadence, next_run_at, expires_at, total_recipients, sent_count, failed_count, status, created_by, created_at, retain_until)
      VALUES
        (@P1, @P2, @P3, @P4, @P5, @P6, @P7, @P8, @P9, @P10, @P11, @P12, @P13, COALESCE(TRY_CAST(NULLIF(@P14, '') AS DATETIME2), SYSUTCDATETIME()), @P15, @P16, TRY_CAST(NULLIF(@P17, '') AS DATETIME2), TRY_CAST(NULLIF(@P18, '') AS DATETIME2), @P19, @P20, @P21, @P22, @P23, SYSUTCDATETIME(), DATEADD(MONTH, ${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME()))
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
      Number(job.totalRecipients) || 0,
      Number(job.sentCount) || 0,
      Number(job.failedCount) || 0,
      String(job.status || 'QUEUED').slice(0, 30),
      String(job.createdBy || 'admin@atechconsult.com').slice(0, 150)
    );
  } catch (err) {
    console.warn('[SafeBroadcast] Failed to persist campaign to DB:', err.message);
  }
}

async function updateCampaignInDb(job) {
  try {
    await ensureEmailAuditTables();
    await prisma.$executeRawUnsafe(
      `
      UPDATE [dbo].[Email_Broadcast_Campaigns]
      SET sent_count = @P1,
          failed_count = @P2,
          status = @P3,
          next_run_at = TRY_CAST(NULLIF(@P4, '') AS DATETIME2),
          completed_at = TRY_CAST(NULLIF(@P5, '') AS DATETIME2)
      WHERE campaign_id = @P6
      `,
      Number(job.sentCount) || 0,
      Number(job.failedCount) || 0,
      String(job.status || 'COMPLETED').slice(0, 30),
      job.nextRunAt ? new Date(job.nextRunAt).toISOString() : '',
      job.completedAt ? new Date(job.completedAt).toISOString() : '',
      job.jobId
    );
  } catch (err) {
    console.warn('[SafeBroadcast] Failed to update campaign in DB:', err.message);
  }
}

/**
 * Creates and starts (or schedules) a targeted notification broadcast campaign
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
  scheduleMode = 'IMMEDIATE', // IMMEDIATE | SCHEDULED
  scheduledAt = null,
  durationDays = 1,
  repeatCadence = 'ONCE', // ONCE | DAILY | EVERY_2_DAYS | WEEKLY
  adminEmail = 'admin@atechconsult.com',
}) {
  const jobId = `bcast_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const cleanDurationDays = Math.max(1, Math.min(Number(durationDays) || 1, 365));
  const cleanCountry = String(country || '').trim() === 'ALL' ? '' : String(country || '').trim();
  const cleanState = String(state || '').trim() === 'ALL' ? '' : String(state || '').trim();

  const now = new Date();
  let effectiveStart = now;
  const isScheduledFuture =
    String(scheduleMode).toUpperCase() === 'SCHEDULED' &&
    scheduledAt &&
    !isNaN(new Date(scheduledAt).getTime()) &&
    new Date(scheduledAt).getTime() > now.getTime() + 15000;

  if (isScheduledFuture) {
    effectiveStart = new Date(scheduledAt);
  }

  const expiresAt = new Date(effectiveStart.getTime() + cleanDurationDays * 24 * 60 * 60 * 1000);
  const nextRecurring = !isScheduledFuture && String(repeatCadence).toUpperCase() !== 'ONCE'
    ? computeNextRunAt(effectiveStart, repeatCadence)
    : (isScheduledFuture ? effectiveStart : null);

  // 1. Resolve target recipients
  const recipients = await resolveBroadcastRecipients({
    targetMode,
    targetAudience,
    country: cleanCountry,
    state: cleanState,
    specificUserIds,
  });

  const jobRecord = {
    id: jobId,
    jobId,
    title,
    message,
    category: String(category || 'GENERAL').toUpperCase(),
    priority: String(priority || 'normal').toLowerCase(),
    senderMailbox: senderMailbox || 'alerts@atechconsult.com',
    targetMode: String(targetMode || 'ALL_MATCHING').toUpperCase(),
    targetAudience: String(targetAudience || 'ALL_USERS').toUpperCase(),
    country: cleanCountry || null,
    state: cleanState || null,
    specificUserIds: Array.isArray(specificUserIds) ? specificUserIds.map(Number).filter(Boolean) : [],
    channels,
    scheduleMode: isScheduledFuture ? 'SCHEDULED' : 'IMMEDIATE',
    scheduledAt: effectiveStart.toISOString(),
    durationDays: cleanDurationDays,
    repeatCadence: String(repeatCadence || 'ONCE').toUpperCase(),
    nextRunAt: nextRecurring && nextRecurring <= expiresAt ? nextRecurring.toISOString() : null,
    expiresAt: expiresAt.toISOString(),
    createdBy: adminEmail,
    totalRecipients: recipients.length,
    sentCount: 0,
    failedCount: 0,
    status: isScheduledFuture ? 'SCHEDULED' : 'QUEUED',
    startedAt: now.toISOString(),
    completedAt: null,
    errors: [],
  };

  broadcastJobs.set(jobId, jobRecord);
  await saveCampaignToDb(jobRecord);

  // 2. If scheduled for future date/time, let background scheduler dispatch it on time
  if (isScheduledFuture) {
    return {
      success: true,
      ...jobRecord,
      message: `Campaign scheduled for ${effectiveStart.toLocaleString('en-US', { timeZone: 'America/Chicago', timeZoneName: 'short' })} (${recipients.length} recipients, active ${cleanDurationDays} day${cleanDurationDays > 1 ? 's' : ''}).`,
    };
  }

  // 3. Publish In-App System Announcement immediately if requested
  if (channels.inApp) {
    await publishInAppAnnouncement(jobRecord);
  }

  // 4. If Email is enabled, trigger asynchronous throttled queue
  if (channels.email && recipients.length > 0) {
    executeThrottledEmailDispatch(jobId, recipients, jobRecord);
  } else {
    jobRecord.status = jobRecord.nextRunAt ? 'ACTIVE_RECURRING' : 'COMPLETED';
    jobRecord.completedAt = new Date().toISOString();
    await updateCampaignInDb(jobRecord);
  }

  return {
    success: true,
    ...jobRecord,
    message: `Broadcast initialized for ${recipients.length} user(s) (logged for 8-month audit retention).`,
  };
}

async function publishInAppAnnouncement(job) {
  try {
    const annType = job.priority === 'urgent' ? 'critical' : (job.priority === 'high' ? 'warning' : 'info');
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

/**
 * Throttled batch processor with ATC Logo HTML template + 8-month per-recipient audit logging
 */
async function executeThrottledEmailDispatch(jobId, recipients, job) {
  const activeJob = broadcastJobs.get(jobId) || job;
  activeJob.status = 'PROCESSING';
  await updateCampaignInDb(activeJob);

  const BATCH_SIZE = 20;
  const DELAY_MS = 2500;
  const { transporter, from } = getTransporterForMailbox(activeJob.senderMailbox);
  const categoryLabel =
    getBroadcastLovs().categories.find((c) => c.id === activeJob.category)?.label || activeJob.category || 'Notification';
  const priorityColor =
    activeJob.priority === 'urgent' ? '#dc2626' : (activeJob.priority === 'high' ? '#d97706' : '#2563eb');
  const dashboardUrl = `${(process.env.FRONTEND_URL || 'https://www.atechconsult.com').replace(/\/$/, '')}/dashboard`;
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

  console.log(`[SafeBroadcast] Dispatching job ${jobId} (${activeJob.category}): ${recipients.length} recipients`);

  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    const batch = recipients.slice(i, i + BATCH_SIZE);

    await Promise.allSettled(
      batch.map(async (recipient) => {
        const subject = `[${categoryLabel}] ${activeJob.title}`;
        try {
          const htmlContent = `
            <!DOCTYPE html>
            <html>
            <head>
              <meta charset="utf-8">
              <meta name="viewport" content="width=device-width, initial-scale=1.0">
            </head>
            <body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
              <div style="background-color:#f8fafc;width:100%;padding:28px 16px;box-sizing:border-box;">
                <div style="max-width:620px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #e2e8f0;padding:28px 30px;box-sizing:border-box;">
                  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="padding-bottom:18px;border-bottom:1px solid #e2e8f0;">
                    <tr>
                      <td align="left" style="vertical-align:middle;">
                        <table border="0" cellspacing="0" cellpadding="0">
                          <tr>
                            <td style="padding-right:12px;vertical-align:middle;">
                              <img src="${ATC_LOGO_URL}" alt="ATC Logo" width="50" style="display:block;height:auto;max-height:36px;width:auto;border:0;" />
                            </td>
                            <td style="vertical-align:middle;">
                              <div style="font-size:15px;font-weight:800;color:#0f172a;">Analytical Technical Consulting <span style="color:#2563eb;">(ATC)</span></div>
                              <div style="font-size:11px;color:#64748b;font-weight:600;">Cloud Infrastructure &amp; Enterprise Hosting</div>
                            </td>
                          </tr>
                        </table>
                      </td>
                      <td align="right" style="vertical-align:middle;">
                        <span style="display:inline-block;background-color:#f1f5f9;border:1px solid ${priorityColor};border-radius:999px;padding:4px 10px;font-size:10px;font-weight:700;color:${priorityColor};text-transform:uppercase;letter-spacing:0.5px;">
                          ${escapeHtml(categoryLabel)}
                        </span>
                      </td>
                    </tr>
                  </table>

                  <div style="padding-top:22px;">
                    <p style="margin:0 0 14px 0;font-size:15px;color:#1e293b;">Hello <strong>${escapeHtml(recipient.fullName || 'Valued Customer')}</strong>,</p>
                    <div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-left:4px solid ${priorityColor};border-radius:10px;padding:18px;margin:16px 0;">
                      <h2 style="margin:0 0 8px 0;font-size:17px;font-weight:800;color:#0f172a;">${escapeHtml(activeJob.title)}</h2>
                      <p style="margin:0;font-size:14px;line-height:1.65;color:#334155;white-space:pre-line;">${escapeHtml(activeJob.message)}</p>
                    </div>

                    <div style="font-size:12px;color:#64748b;margin:14px 0 20px 0;line-height:1.6;">
                      <strong>Sent (US Central):</strong> ${escapeHtml(sentTimeUS)}
                      ${activeJob.durationDays > 1 ? ` • <strong>Notice Valid For:</strong> ${activeJob.durationDays} Days` : ''}
                      ${activeJob.country ? ` • <strong>Region:</strong> ${escapeHtml(activeJob.country)}${activeJob.state ? `, ${escapeHtml(activeJob.state)}` : ''}` : ''}
                    </div>

                    <div style="margin:22px 0;">
                      <a href="${dashboardUrl}" style="background-color:#2563eb;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:11px 22px;border-radius:8px;display:inline-block;">
                        Open ATC Cloud Dashboard &rarr;
                      </a>
                    </div>

                    <p style="font-size:12px;color:#334155;margin:16px 0 0 0;">
                      <strong>Link to Terms of Contract:</strong> <a href="${TERMS_CONTRACT_URL}" style="color:#2563eb;text-decoration:underline;">${TERMS_CONTRACT_URL}</a>
                    </p>
                  </div>

                  <div style="margin-top:26px;padding-top:16px;border-top:1px solid #e2e8f0;font-size:11px;color:#94a3b8;line-height:1.6;">
                    <p style="margin:0;">© ${new Date().getFullYear()} Analytical Technical Consulting (ATC) • Automated Administrative Notification sent to ${escapeHtml(recipient.email)}</p>
                  </div>
                </div>
              </div>
            </body>
            </html>
          `;

          const info = await transporter.sendMail({
            from,
            to: recipient.email,
            subject,
            html: htmlContent,
            headers: {
              'Precedence': 'bulk',
              'List-Unsubscribe': '<mailto:customer-support@atechconsult.com?subject=unsubscribe>',
              'X-Auto-Response-Suppress': 'All',
              'X-Mailer': 'ATC Cloud Safe Broadcaster Engine',
              'X-ATC-Audit-Logged': '1',
            },
          });

          activeJob.sentCount += 1;

          // Record in 8-month persistent customer email audit ledger (with full body, target option, and US Central timezone)
          await logCustomerEmail({
            campaignId: activeJob.jobId,
            userId: recipient.userId,
            recipientEmail: recipient.email,
            recipientName: recipient.fullName,
            country: recipient.country || activeJob.country,
            state: recipient.state || activeJob.state,
            subject,
            bodyText: activeJob.message,
            targetMode: activeJob.targetMode,
            targetAudience: activeJob.targetMode === 'SPECIFIC_USERS' ? 'SPECIFIC_USERS' : activeJob.targetAudience,
            category: activeJob.category,
            priority: activeJob.priority,
            senderMailbox: activeJob.senderMailbox,
            channel: 'EMAIL',
            status: 'SENT',
            messageId: info?.messageId || null,
            durationDays: activeJob.durationDays,
            sentBy: activeJob.createdBy,
            timezoneLabel: 'America/Chicago (US Central)',
          });
        } catch (err) {
          activeJob.failedCount += 1;
          activeJob.errors.push({ email: recipient.email, error: err.message });
          console.warn(`[SafeBroadcast Error] Failed to send to ${recipient.email}:`, err.message);

          await logCustomerEmail({
            campaignId: activeJob.jobId,
            userId: recipient.userId,
            recipientEmail: recipient.email,
            recipientName: recipient.fullName,
            country: recipient.country || activeJob.country,
            state: recipient.state || activeJob.state,
            subject,
            bodyText: activeJob.message,
            targetMode: activeJob.targetMode,
            targetAudience: activeJob.targetMode === 'SPECIFIC_USERS' ? 'SPECIFIC_USERS' : activeJob.targetAudience,
            category: activeJob.category,
            priority: activeJob.priority,
            senderMailbox: activeJob.senderMailbox,
            channel: 'EMAIL',
            status: 'FAILED',
            errorMessage: err.message,
            durationDays: activeJob.durationDays,
            sentBy: activeJob.createdBy,
            timezoneLabel: 'America/Chicago (US Central)',
          });
        }
      })
    );

    if (i + BATCH_SIZE < recipients.length) {
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
    }
  }

  activeJob.status = activeJob.nextRunAt ? 'ACTIVE_RECURRING' : 'COMPLETED';
  activeJob.completedAt = new Date().toISOString();
  await updateCampaignInDb(activeJob);
  console.log(`[SafeBroadcast] Completed dispatch for job ${jobId}. Sent: ${activeJob.sentCount}, Failed: ${activeJob.failedCount}`);
}

/**
 * Retrieve status of a specific broadcast job
 */
export function getBroadcastJobStatus(jobId) {
  return broadcastJobs.get(jobId) || null;
}

/**
 * List all broadcast campaigns from persistent MS SQL storage (up to 8 months)
 */
export async function listRecentBroadcasts(limit = 50) {
  try {
    await ensureEmailAuditTables();
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
    const rows = await prisma.$queryRawUnsafe(`
      SELECT TOP (${safeLimit})
        campaign_id AS id,
        campaign_id AS jobId,
        title,
        message,
        category,
        priority,
        sender_mailbox AS senderMailbox,
        target_mode AS targetMode,
        target_audience AS targetAudience,
        target_country AS country,
        target_state AS state,
        schedule_mode AS scheduleMode,
        scheduled_at AS scheduledAt,
        duration_days AS durationDays,
        repeat_cadence AS repeatCadence,
        next_run_at AS nextRunAt,
        expires_at AS expiresAt,
        total_recipients AS totalRecipients,
        sent_count AS sentCount,
        failed_count AS failedCount,
        status,
        created_by AS createdBy,
        created_at AS startedAt,
        completed_at AS completedAt,
        retain_until AS retainUntil
      FROM [dbo].[Email_Broadcast_Campaigns]
      WHERE created_at >= DATEADD(MONTH, -${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME())
      ORDER BY created_at DESC
    `);

    if (rows && rows.length > 0) {
      return rows;
    }
  } catch (err) {
    console.warn('[SafeBroadcast] DB history fallback to memory:', err.message);
  }

  return Array.from(broadcastJobs.values()).sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );
}

/**
 * Background Worker: Executes scheduled & recurring campaigns and enforces 8-month retention
 */
async function processDueBroadcastCampaigns() {
  try {
    await ensureEmailAuditTables();
    const dueRows = await prisma.$queryRawUnsafe(`
      SELECT TOP (10)
        campaign_id AS jobId,
        title,
        message,
        category,
        priority,
        sender_mailbox AS senderMailbox,
        target_mode AS targetMode,
        target_audience AS targetAudience,
        target_country AS country,
        target_state AS state,
        specific_user_ids AS specificUserIdsJson,
        channels_json AS channelsJson,
        duration_days AS durationDays,
        repeat_cadence AS repeatCadence,
        expires_at AS expiresAt,
        sent_count AS sentCount,
        failed_count AS failedCount,
        created_by AS createdBy
      FROM [dbo].[Email_Broadcast_Campaigns]
      WHERE status IN ('SCHEDULED', 'ACTIVE_RECURRING')
        AND next_run_at IS NOT NULL
        AND next_run_at <= SYSUTCDATETIME()
    `);

    for (const row of dueRows || []) {
      const now = new Date();
      const expiresAt = row.expiresAt ? new Date(row.expiresAt) : null;
      if (expiresAt && now > expiresAt) {
        await prisma.$executeRawUnsafe(
          `UPDATE [dbo].[Email_Broadcast_Campaigns] SET status = 'COMPLETED', next_run_at = NULL, completed_at = SYSUTCDATETIME() WHERE campaign_id = @P1`,
          row.jobId
        );
        continue;
      }

      const specificUserIds = row.specificUserIdsJson ? JSON.parse(row.specificUserIdsJson) : [];
      const channels = row.channelsJson ? JSON.parse(row.channelsJson) : { inApp: true, email: true };
      const nextRun = computeNextRunAt(now, row.repeatCadence);
      const validNextRun = nextRun && (!expiresAt || nextRun <= expiresAt) ? nextRun.toISOString() : null;

      const job = {
        ...row,
        id: row.jobId,
        specificUserIds,
        channels,
        nextRunAt: validNextRun,
        errors: [],
      };
      broadcastJobs.set(job.jobId, job);

      const recipients = await resolveBroadcastRecipients({
        targetMode: job.targetMode,
        targetAudience: job.targetAudience,
        country: job.country || '',
        state: job.state || '',
        specificUserIds,
      });

      if (channels.inApp) {
        await publishInAppAnnouncement(job);
      }
      if (channels.email && recipients.length > 0) {
        await executeThrottledEmailDispatch(job.jobId, recipients, job);
      } else {
        job.status = validNextRun ? 'ACTIVE_RECURRING' : 'COMPLETED';
        job.completedAt = now.toISOString();
        await updateCampaignInDb(job);
      }
    }
  } catch (err) {
    console.warn('[SafeBroadcast Scheduler Notice]:', err.message);
  }
}

// Start lightweight background scheduler & daily 8-month retention cleanup
let schedulerStarted = false;
export function startBroadcastSchedulerWorker() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  ensureEmailAuditTables().then(() => purgeExpiredEmailAuditRecords()).catch(() => {});
  setInterval(processDueBroadcastCampaigns, 60 * 1000);
  setInterval(purgeExpiredEmailAuditRecords, 24 * 60 * 60 * 1000);
}

// Auto-initialize on module load
startBroadcastSchedulerWorker();
