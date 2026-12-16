// ==============================================================================
// Service: emailAuditService.js
// Purpose: Persistent 8-Month Customer Email Audit & Broadcast Campaign Ledger
//          - Auto-provisions MS SQL tables (IF NOT EXISTS, zero manual migration):
//              [dbo].[Email_Broadcast_Campaigns]  campaign header + counters
//              [dbo].[Email_Broadcast_Queue]      durable per-recipient send queue
//              [dbo].[Email_Notification_Logs]    per-email audit ledger (8 months)
//              [dbo].[Email_Suppression_List]     unsubscribes / hard bounces / manual blocks
//              [dbo].[Email_Broadcast_Settings]   throttle + engine settings (key/value JSON)
//          - Retains every individual customer email record for 8 full months
//          - Runs scheduled daily retention cleanup for records past 8 months
// ==============================================================================

import prisma from '../lib/prisma.js';

export const EMAIL_AUDIT_RETENTION_MONTHS = 8;

let tablesInitialized = false;
let initPromise = null;

/**
 * Ensure persistent MS SQL tables & indexes exist (zero manual migration needed)
 */
export async function ensureEmailAuditTables() {
  if (tablesInitialized) return true;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      // ---------------------------------------------------------------- Campaigns
      await prisma.$executeRawUnsafe(`
        IF OBJECT_ID('[dbo].[Email_Broadcast_Campaigns]', 'U') IS NULL
        BEGIN
          CREATE TABLE [dbo].[Email_Broadcast_Campaigns] (
            [campaign_id]      NVARCHAR(80)  NOT NULL PRIMARY KEY,
            [title]            NVARCHAR(255) NOT NULL,
            [message]          NVARCHAR(MAX) NOT NULL,
            [category]         NVARCHAR(60)  NOT NULL DEFAULT 'GENERAL',
            [priority]         NVARCHAR(30)  NOT NULL DEFAULT 'normal',
            [sender_mailbox]   NVARCHAR(120) NOT NULL DEFAULT 'alerts@atechconsult.com',
            [target_mode]      NVARCHAR(30)  NOT NULL DEFAULT 'ALL_MATCHING',
            [target_audience]  NVARCHAR(60)  NOT NULL DEFAULT 'ALL_USERS',
            [target_country]   NVARCHAR(120) NULL,
            [target_state]     NVARCHAR(120) NULL,
            [specific_user_ids] NVARCHAR(MAX) NULL,
            [channels_json]    NVARCHAR(200) NULL,
            [schedule_mode]    NVARCHAR(30)  NOT NULL DEFAULT 'IMMEDIATE',
            [scheduled_at]     DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
            [duration_days]    INT           NOT NULL DEFAULT 1,
            [repeat_cadence]   NVARCHAR(30)  NOT NULL DEFAULT 'ONCE',
            [next_run_at]      DATETIME2     NULL,
            [expires_at]       DATETIME2     NULL,
            [total_recipients] INT           NOT NULL DEFAULT 0,
            [sent_count]       INT           NOT NULL DEFAULT 0,
            [failed_count]     INT           NOT NULL DEFAULT 0,
            [status]           NVARCHAR(30)  NOT NULL DEFAULT 'QUEUED',
            [created_by]       NVARCHAR(150) NULL,
            [created_at]       DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
            [completed_at]     DATETIME2     NULL,
            [retain_until]     DATETIME2     NOT NULL DEFAULT DATEADD(MONTH, 8, SYSUTCDATETIME())
          );
          CREATE INDEX IX_EmailBroadcast_Status_NextRun ON [dbo].[Email_Broadcast_Campaigns]([status], [next_run_at]);
          CREATE INDEX IX_EmailBroadcast_CreatedAt ON [dbo].[Email_Broadcast_Campaigns]([created_at] DESC);
        END
      `);

      await prisma.$executeRawUnsafe(`
        IF COL_LENGTH('[dbo].[Email_Broadcast_Campaigns]', 'skipped_count') IS NULL
          ALTER TABLE [dbo].[Email_Broadcast_Campaigns] ADD [skipped_count] INT NOT NULL CONSTRAINT DF_EmailBroadcast_Skipped DEFAULT 0;
        IF COL_LENGTH('[dbo].[Email_Broadcast_Campaigns]', 'bounced_count') IS NULL
          ALTER TABLE [dbo].[Email_Broadcast_Campaigns] ADD [bounced_count] INT NOT NULL CONSTRAINT DF_EmailBroadcast_Bounced DEFAULT 0;
        IF COL_LENGTH('[dbo].[Email_Broadcast_Campaigns]', 'pending_count') IS NULL
          ALTER TABLE [dbo].[Email_Broadcast_Campaigns] ADD [pending_count] INT NOT NULL CONSTRAINT DF_EmailBroadcast_Pending DEFAULT 0;
        IF COL_LENGTH('[dbo].[Email_Broadcast_Campaigns]', 'run_count') IS NULL
          ALTER TABLE [dbo].[Email_Broadcast_Campaigns] ADD [run_count] INT NOT NULL CONSTRAINT DF_EmailBroadcast_RunCount DEFAULT 0;
        IF COL_LENGTH('[dbo].[Email_Broadcast_Campaigns]', 'status_reason') IS NULL
          ALTER TABLE [dbo].[Email_Broadcast_Campaigns] ADD [status_reason] NVARCHAR(500) NULL;
        IF COL_LENGTH('[dbo].[Email_Broadcast_Campaigns]', 'started_at') IS NULL
          ALTER TABLE [dbo].[Email_Broadcast_Campaigns] ADD [started_at] DATETIME2 NULL;
        IF COL_LENGTH('[dbo].[Email_Broadcast_Campaigns]', 'last_activity_at') IS NULL
          ALTER TABLE [dbo].[Email_Broadcast_Campaigns] ADD [last_activity_at] DATETIME2 NULL;
      `);

      // ---------------------------------------------------------------- Durable send queue
      await prisma.$executeRawUnsafe(`
        IF OBJECT_ID('[dbo].[Email_Broadcast_Queue]', 'U') IS NULL
        BEGIN
          CREATE TABLE [dbo].[Email_Broadcast_Queue] (
            [queue_id]        BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
            [campaign_id]     NVARCHAR(80)  NOT NULL,
            [run_no]          INT           NOT NULL DEFAULT 1,
            [user_id]         INT           NULL,
            [recipient_email] NVARCHAR(255) NOT NULL,
            [recipient_name]  NVARCHAR(150) NULL,
            [recipient_domain] NVARCHAR(150) NULL,
            [country]         NVARCHAR(120) NULL,
            [state]           NVARCHAR(120) NULL,
            [status]          NVARCHAR(20)  NOT NULL DEFAULT 'PENDING',
            [attempts]        INT           NOT NULL DEFAULT 0,
            [next_attempt_at] DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
            [last_error]      NVARCHAR(1000) NULL,
            [message_id]      NVARCHAR(255) NULL,
            [created_at]      DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
            [sent_at]         DATETIME2     NULL
          );
          CREATE INDEX IX_EmailQueue_Status_Next ON [dbo].[Email_Broadcast_Queue]([status], [next_attempt_at]) INCLUDE ([campaign_id], [recipient_domain]);
          CREATE INDEX IX_EmailQueue_Campaign ON [dbo].[Email_Broadcast_Queue]([campaign_id], [status]);
          CREATE INDEX IX_EmailQueue_SentAt ON [dbo].[Email_Broadcast_Queue]([sent_at]) INCLUDE ([status]);
        END
      `);

      // ---------------------------------------------------------------- Suppression list
      await prisma.$executeRawUnsafe(`
        IF OBJECT_ID('[dbo].[Email_Suppression_List]', 'U') IS NULL
        BEGIN
          CREATE TABLE [dbo].[Email_Suppression_List] (
            [email]       NVARCHAR(255) NOT NULL PRIMARY KEY,
            [reason]      NVARCHAR(30)  NOT NULL DEFAULT 'MANUAL',
            [source]      NVARCHAR(60)  NULL,
            [note]        NVARCHAR(500) NULL,
            [user_id]     INT           NULL,
            [created_by]  NVARCHAR(150) NULL,
            [created_at]  DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME()
          );
          CREATE INDEX IX_EmailSuppression_Reason ON [dbo].[Email_Suppression_List]([reason]);
        END
      `);

      // ---------------------------------------------------------------- Settings (key/value JSON)
      await prisma.$executeRawUnsafe(`
        IF OBJECT_ID('[dbo].[Email_Broadcast_Settings]', 'U') IS NULL
        BEGIN
          CREATE TABLE [dbo].[Email_Broadcast_Settings] (
            [setting_key]   NVARCHAR(60)  NOT NULL PRIMARY KEY,
            [setting_value] NVARCHAR(MAX) NOT NULL,
            [updated_by]    NVARCHAR(150) NULL,
            [updated_at]    DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME()
          );
        END
      `);

      // ---------------------------------------------------------------- Per-email audit ledger
      await prisma.$executeRawUnsafe(`
        IF OBJECT_ID('[dbo].[Email_Notification_Logs]', 'U') IS NULL
        BEGIN
          CREATE TABLE [dbo].[Email_Notification_Logs] (
            [log_id]          BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
            [campaign_id]     NVARCHAR(80)  NULL,
            [user_id]         INT           NULL,
            [recipient_email] NVARCHAR(255) NOT NULL,
            [recipient_name]  NVARCHAR(150) NULL,
            [country]         NVARCHAR(120) NULL,
            [state]           NVARCHAR(120) NULL,
            [subject]         NVARCHAR(300) NOT NULL,
            [body_text]       NVARCHAR(MAX) NULL,
            [target_mode]     NVARCHAR(30)  NULL,
            [target_audience] NVARCHAR(60)  NULL,
            [category]        NVARCHAR(60)  NOT NULL DEFAULT 'GENERAL',
            [priority]        NVARCHAR(30)  NOT NULL DEFAULT 'normal',
            [sender_mailbox]  NVARCHAR(120) NOT NULL DEFAULT 'alerts@atechconsult.com',
            [channel]         NVARCHAR(30)  NOT NULL DEFAULT 'EMAIL',
            [status]          NVARCHAR(20)  NOT NULL DEFAULT 'SENT',
            [message_id]      NVARCHAR(255) NULL,
            [error_message]   NVARCHAR(MAX) NULL,
            [duration_days]   INT           NULL,
            [sent_by]         NVARCHAR(150) NULL,
            [timezone_label]  NVARCHAR(60)  NOT NULL DEFAULT 'America/Chicago (US Central)',
            [sent_at]         DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
            [retain_until]    DATETIME2     NOT NULL DEFAULT DATEADD(MONTH, 8, SYSUTCDATETIME())
          );
          CREATE INDEX IX_EmailLogs_SentAt ON [dbo].[Email_Notification_Logs]([sent_at] DESC);
          CREATE INDEX IX_EmailLogs_Recipient ON [dbo].[Email_Notification_Logs]([recipient_email]);
          CREATE INDEX IX_EmailLogs_Campaign ON [dbo].[Email_Notification_Logs]([campaign_id]);
          CREATE INDEX IX_EmailLogs_RetainUntil ON [dbo].[Email_Notification_Logs]([retain_until]);
        END
        ELSE
        BEGIN
          IF COL_LENGTH('[dbo].[Email_Notification_Logs]', 'body_text') IS NULL
            ALTER TABLE [dbo].[Email_Notification_Logs] ADD [body_text] NVARCHAR(MAX) NULL;
          IF COL_LENGTH('[dbo].[Email_Notification_Logs]', 'target_mode') IS NULL
            ALTER TABLE [dbo].[Email_Notification_Logs] ADD [target_mode] NVARCHAR(30) NULL;
          IF COL_LENGTH('[dbo].[Email_Notification_Logs]', 'target_audience') IS NULL
            ALTER TABLE [dbo].[Email_Notification_Logs] ADD [target_audience] NVARCHAR(60) NULL;
          IF COL_LENGTH('[dbo].[Email_Notification_Logs]', 'timezone_label') IS NULL
            ALTER TABLE [dbo].[Email_Notification_Logs] ADD [timezone_label] NVARCHAR(60) NOT NULL DEFAULT 'America/Chicago (US Central)';
        END
      `);

      await prisma.$executeRawUnsafe(`
        IF COL_LENGTH('[dbo].[Email_Notification_Logs]', 'email_type') IS NULL
          ALTER TABLE [dbo].[Email_Notification_Logs] ADD [email_type] NVARCHAR(60) NULL;
        IF COL_LENGTH('[dbo].[Email_Notification_Logs]', 'smtp_response') IS NULL
          ALTER TABLE [dbo].[Email_Notification_Logs] ADD [smtp_response] NVARCHAR(500) NULL;
        IF COL_LENGTH('[dbo].[Email_Notification_Logs]', 'attempts') IS NULL
          ALTER TABLE [dbo].[Email_Notification_Logs] ADD [attempts] INT NULL;
      `);

      tablesInitialized = true;
      return true;
    } catch (err) {
      console.error('[EmailAudit] Table initialization error:', err.message);
      initPromise = null;
      return false;
    }
  })();

  return initPromise;
}

/**
 * Record an individual customer email send attempt (retained for 8 months)
 */
export async function logCustomerEmail({
  campaignId = null,
  userId = null,
  recipientEmail,
  recipientName = null,
  country = null,
  state = null,
  subject,
  bodyText = null,
  targetMode = null,
  targetAudience = null,
  category = 'GENERAL',
  priority = 'normal',
  senderMailbox = 'alerts@atechconsult.com',
  channel = 'EMAIL',
  status = 'SENT',
  messageId = null,
  errorMessage = null,
  durationDays = null,
  sentBy = 'system',
  timezoneLabel = 'America/Chicago (US Central)',
  emailType = null,
  smtpResponse = null,
  attempts = null,
}) {
  try {
    await ensureEmailAuditTables();
    await prisma.$executeRawUnsafe(
      `
      INSERT INTO [dbo].[Email_Notification_Logs]
        (campaign_id, user_id, recipient_email, recipient_name, country, state, subject, body_text, target_mode, target_audience, category, priority, sender_mailbox, channel, status, message_id, error_message, duration_days, sent_by, timezone_label, email_type, smtp_response, attempts, sent_at, retain_until)
      VALUES
        (@P1, @P2, @P3, @P4, @P5, @P6, @P7, @P8, @P9, @P10, @P11, @P12, @P13, @P14, @P15, @P16, @P17, @P18, @P19, @P20, @P21, @P22, @P23, SYSUTCDATETIME(), DATEADD(MONTH, ${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME()))
      `,
      campaignId,
      userId ? Number(userId) : null,
      String(recipientEmail || '').slice(0, 255),
      recipientName ? String(recipientName).slice(0, 150) : null,
      country ? String(country).slice(0, 120) : null,
      state ? String(state).slice(0, 120) : null,
      String(subject || '(No Subject)').slice(0, 300),
      bodyText ? String(bodyText) : null,
      targetMode ? String(targetMode).slice(0, 30) : null,
      targetAudience ? String(targetAudience).slice(0, 60) : null,
      String(category || 'GENERAL').slice(0, 60),
      String(priority || 'normal').slice(0, 30),
      String(senderMailbox || 'alerts@atechconsult.com').slice(0, 120),
      String(channel || 'EMAIL').slice(0, 30),
      String(status || 'SENT').slice(0, 20),
      messageId ? String(messageId).slice(0, 255) : null,
      errorMessage ? String(errorMessage).slice(0, 2000) : null,
      durationDays ? Number(durationDays) : null,
      sentBy ? String(sentBy).slice(0, 150) : 'system',
      String(timezoneLabel || 'America/Chicago (US Central)').slice(0, 60),
      emailType ? String(emailType).slice(0, 60) : null,
      smtpResponse ? String(smtpResponse).slice(0, 500) : null,
      attempts != null ? Number(attempts) : null
    );
  } catch (err) {
    console.warn('[EmailAudit] Failed to log customer email:', err.message);
  }
}

function buildLogWhere({ search, country, state, category, status, campaignId, dateFrom, dateTo, emailType }) {
  const conditions = [`sent_at >= DATEADD(MONTH, -${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME())`];
  const params = [];

  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    const idx = params.length;
    conditions.push(`(recipient_email LIKE @P${idx} OR recipient_name LIKE @P${idx} OR subject LIKE @P${idx} OR message_id LIKE @P${idx})`);
  }
  if (country && String(country).trim() && country !== 'ALL') {
    params.push(String(country).trim());
    conditions.push(`country = @P${params.length}`);
  }
  if (state && String(state).trim() && state !== 'ALL') {
    params.push(String(state).trim());
    conditions.push(`state = @P${params.length}`);
  }
  if (category && String(category).trim() && category !== 'ALL') {
    if (category === 'BROADCAST') {
      conditions.push(`campaign_id IS NOT NULL`);
    } else {
      params.push(String(category).trim());
      conditions.push(`category = @P${params.length}`);
    }
  }
  if (emailType && String(emailType).trim() && emailType !== 'ALL') {
    params.push(String(emailType).trim());
    conditions.push(`email_type = @P${params.length}`);
  }
  if (status && String(status).trim() && status !== 'ALL') {
    const st = String(status).trim().toUpperCase();
    if (st === 'PROBLEMS') {
      conditions.push(`status IN ('FAILED','BOUNCED')`);
    } else {
      params.push(st);
      conditions.push(`status = @P${params.length}`);
    }
  }
  if (campaignId && String(campaignId).trim()) {
    params.push(String(campaignId).trim());
    conditions.push(`campaign_id = @P${params.length}`);
  }
  const from = dateFrom ? new Date(dateFrom) : null;
  if (from && !isNaN(from.getTime())) {
    params.push(from.toISOString());
    conditions.push(`sent_at >= TRY_CAST(@P${params.length} AS DATETIME2)`);
  }
  const to = dateTo ? new Date(dateTo) : null;
  if (to && !isNaN(to.getTime())) {
    params.push(to.toISOString());
    conditions.push(`sent_at <= TRY_CAST(@P${params.length} AS DATETIME2)`);
  }

  return { whereSql: conditions.join(' AND '), params };
}

const LOG_SELECT_COLUMNS = `
      CAST(log_id AS VARCHAR(30)) AS logId,
      campaign_id AS campaignId,
      user_id AS userId,
      recipient_email AS recipientEmail,
      recipient_name AS recipientName,
      country,
      state,
      subject,
      body_text AS bodyText,
      target_mode AS targetMode,
      target_audience AS targetAudience,
      category,
      priority,
      sender_mailbox AS senderMailbox,
      channel,
      status,
      message_id AS messageId,
      error_message AS errorMessage,
      smtp_response AS smtpResponse,
      attempts,
      email_type AS emailType,
      duration_days AS durationDays,
      sent_by AS sentBy,
      timezone_label AS timezoneLabel,
      sent_at AS sentAt,
      retain_until AS retainUntil`;

/**
 * Query 8-month customer email audit log with search, LOV filters, date range and paging
 */
export async function queryEmailAuditLogs({
  search = '',
  country = '',
  state = '',
  category = '',
  status = '',
  campaignId = '',
  dateFrom = '',
  dateTo = '',
  emailType = '',
  limit = 50,
  offset = 0,
} = {}) {
  await ensureEmailAuditTables();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 500));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const { whereSql, params } = buildLogWhere({ search, country, state, category, status, campaignId, dateFrom, dateTo, emailType });

  const rows = await prisma.$queryRawUnsafe(
    `
    SELECT ${LOG_SELECT_COLUMNS}
    FROM [dbo].[Email_Notification_Logs]
    WHERE ${whereSql}
    ORDER BY sent_at DESC, log_id DESC
    OFFSET ${safeOffset} ROWS FETCH NEXT ${safeLimit} ROWS ONLY
    `,
    ...params
  );

  const countRows = await prisma.$queryRawUnsafe(
    `SELECT COUNT(*) AS total FROM [dbo].[Email_Notification_Logs] WHERE ${whereSql}`,
    ...params
  );

  return {
    logs: rows || [],
    total: Number(countRows?.[0]?.total || 0),
    limit: safeLimit,
    offset: safeOffset,
    retentionMonths: EMAIL_AUDIT_RETENTION_MONTHS,
  };
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  // Neutralise spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * Export filtered audit log rows as CSV text (max 50,000 rows per export)
 */
export async function exportEmailAuditLogsCsv(filters = {}) {
  await ensureEmailAuditTables();
  const { whereSql, params } = buildLogWhere(filters);
  const rows = await prisma.$queryRawUnsafe(
    `
    SELECT TOP (50000) ${LOG_SELECT_COLUMNS}
    FROM [dbo].[Email_Notification_Logs]
    WHERE ${whereSql}
    ORDER BY sent_at DESC, log_id DESC
    `,
    ...params
  );
  const cols = [
    ['logId', 'Log ID'],
    ['sentAt', 'Sent At (UTC)'],
    ['status', 'Status'],
    ['recipientEmail', 'Recipient Email'],
    ['recipientName', 'Recipient Name'],
    ['userId', 'User ID'],
    ['country', 'Country'],
    ['state', 'State'],
    ['subject', 'Subject'],
    ['category', 'Category'],
    ['emailType', 'Email Type'],
    ['priority', 'Priority'],
    ['senderMailbox', 'From Mailbox'],
    ['campaignId', 'Campaign ID'],
    ['sentBy', 'Sent By'],
    ['attempts', 'Attempts'],
    ['messageId', 'SMTP Message ID'],
    ['smtpResponse', 'SMTP Response'],
    ['errorMessage', 'Error'],
  ];
  const lines = [cols.map((c) => c[1]).join(',')];
  for (const r of rows || []) {
    lines.push(cols.map(([k]) => csvCell(r[k])).join(','));
  }
  return { csv: lines.join('\r\n'), count: (rows || []).length };
}

/**
 * Aggregate delivery statistics for the dashboard tiles + 24h hourly chart
 */
export async function getEmailAuditStats() {
  await ensureEmailAuditTables();
  const summary = await prisma.$queryRawUnsafe(`
    SELECT
      SUM(CASE WHEN sent_at >= DATEADD(HOUR, -24, SYSUTCDATETIME()) AND status = 'SENT' THEN 1 ELSE 0 END) AS sent24h,
      SUM(CASE WHEN sent_at >= DATEADD(HOUR, -24, SYSUTCDATETIME()) AND status IN ('FAILED','BOUNCED') THEN 1 ELSE 0 END) AS failed24h,
      SUM(CASE WHEN sent_at >= DATEADD(DAY, -7, SYSUTCDATETIME()) AND status = 'SENT' THEN 1 ELSE 0 END) AS sent7d,
      SUM(CASE WHEN sent_at >= DATEADD(DAY, -7, SYSUTCDATETIME()) AND status IN ('FAILED','BOUNCED') THEN 1 ELSE 0 END) AS failed7d,
      SUM(CASE WHEN status = 'BOUNCED' THEN 1 ELSE 0 END) AS bouncedTotal,
      COUNT(*) AS totalRetained
    FROM [dbo].[Email_Notification_Logs]
    WHERE sent_at >= DATEADD(MONTH, -${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME())
  `);

  const hourly = await prisma.$queryRawUnsafe(`
    SELECT
      DATEADD(HOUR, DATEDIFF(HOUR, 0, sent_at), 0) AS bucket,
      SUM(CASE WHEN status = 'SENT' THEN 1 ELSE 0 END) AS sent,
      SUM(CASE WHEN status IN ('FAILED','BOUNCED') THEN 1 ELSE 0 END) AS failed
    FROM [dbo].[Email_Notification_Logs]
    WHERE sent_at >= DATEADD(HOUR, -24, SYSUTCDATETIME())
    GROUP BY DATEADD(HOUR, DATEDIFF(HOUR, 0, sent_at), 0)
    ORDER BY bucket ASC
  `);

  const s = summary?.[0] || {};
  return {
    sent24h: Number(s.sent24h || 0),
    failed24h: Number(s.failed24h || 0),
    sent7d: Number(s.sent7d || 0),
    failed7d: Number(s.failed7d || 0),
    bouncedTotal: Number(s.bouncedTotal || 0),
    totalRetained: Number(s.totalRetained || 0),
    hourly: (hourly || []).map((h) => ({
      bucket: h.bucket,
      sent: Number(h.sent || 0),
      failed: Number(h.failed || 0),
    })),
  };
}

/**
 * Daily retention cleanup: purge only records older than 8 months
 */
export async function purgeExpiredEmailAuditRecords() {
  try {
    await ensureEmailAuditTables();
    const deletedLogs = await prisma.$executeRawUnsafe(`
      DELETE FROM [dbo].[Email_Notification_Logs]
      WHERE retain_until < SYSUTCDATETIME()
    `);
    const deletedQueue = await prisma.$executeRawUnsafe(`
      DELETE q FROM [dbo].[Email_Broadcast_Queue] q
      INNER JOIN [dbo].[Email_Broadcast_Campaigns] c ON c.campaign_id = q.campaign_id
      WHERE c.retain_until < SYSUTCDATETIME()
    `);
    const deletedCampaigns = await prisma.$executeRawUnsafe(`
      DELETE FROM [dbo].[Email_Broadcast_Campaigns]
      WHERE retain_until < SYSUTCDATETIME()
    `);
    if (deletedLogs > 0 || deletedCampaigns > 0 || deletedQueue > 0) {
      console.log(`[EmailAudit Retention] Purged ${deletedLogs} email logs, ${deletedQueue} queue rows & ${deletedCampaigns} campaigns older than ${EMAIL_AUDIT_RETENTION_MONTHS} months.`);
    }
  } catch (err) {
    console.warn('[EmailAudit Retention Warning]:', err.message);
  }
}

export default {
  EMAIL_AUDIT_RETENTION_MONTHS,
  ensureEmailAuditTables,
  logCustomerEmail,
  queryEmailAuditLogs,
  exportEmailAuditLogsCsv,
  getEmailAuditStats,
  purgeExpiredEmailAuditRecords,
};
