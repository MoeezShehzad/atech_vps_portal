// ==============================================================================
// Service: emailAuditService.js
// Purpose: Persistent 8-Month Customer Email Audit & Broadcast Campaign Ledger
//          - Auto-provisions MS SQL tables [dbo].[Email_Broadcast_Campaigns]
//            and [dbo].[Email_Notification_Logs] safely with IF NOT EXISTS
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
}) {
  try {
    await ensureEmailAuditTables();
    await prisma.$executeRawUnsafe(
      `
      INSERT INTO [dbo].[Email_Notification_Logs]
        (campaign_id, user_id, recipient_email, recipient_name, country, state, subject, body_text, target_mode, target_audience, category, priority, sender_mailbox, channel, status, message_id, error_message, duration_days, sent_by, timezone_label, sent_at, retain_until)
      VALUES
        (@P1, @P2, @P3, @P4, @P5, @P6, @P7, @P8, @P9, @P10, @P11, @P12, @P13, @P14, @P15, @P16, @P17, @P18, @P19, @P20, SYSUTCDATETIME(), DATEADD(MONTH, ${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME()))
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
      String(timezoneLabel || 'America/Chicago (US Central)').slice(0, 60)
    );
  } catch (err) {
    console.warn('[EmailAudit] Failed to log customer email:', err.message);
  }
}

/**
 * Query 8-month customer email audit log with search and LOV filters
 */
export async function queryEmailAuditLogs({
  search = '',
  country = '',
  state = '',
  category = '',
  status = '',
  campaignId = '',
  limit = 100,
  offset = 0,
} = {}) {
  await ensureEmailAuditTables();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 500));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const conditions = [`sent_at >= DATEADD(MONTH, -${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME())`];
  const params = [];

  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    const idx = params.length;
    conditions.push(`(recipient_email LIKE @P${idx} OR recipient_name LIKE @P${idx} OR subject LIKE @P${idx})`);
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
    params.push(String(category).trim());
    conditions.push(`category = @P${params.length}`);
  }
  if (status && String(status).trim() && status !== 'ALL') {
    params.push(String(status).trim().toUpperCase());
    conditions.push(`status = @P${params.length}`);
  }
  if (campaignId && String(campaignId).trim()) {
    params.push(String(campaignId).trim());
    conditions.push(`campaign_id = @P${params.length}`);
  }

  const whereSql = conditions.join(' AND ');

  const rows = await prisma.$queryRawUnsafe(
    `
    SELECT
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
      duration_days AS durationDays,
      sent_by AS sentBy,
      timezone_label AS timezoneLabel,
      sent_at AS sentAt,
      retain_until AS retainUntil
    FROM [dbo].[Email_Notification_Logs]
    WHERE ${whereSql}
    ORDER BY sent_at DESC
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
    retentionMonths: EMAIL_AUDIT_RETENTION_MONTHS,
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
    const deletedCampaigns = await prisma.$executeRawUnsafe(`
      DELETE FROM [dbo].[Email_Broadcast_Campaigns]
      WHERE retain_until < SYSUTCDATETIME()
    `);
    if (deletedLogs > 0 || deletedCampaigns > 0) {
      console.log(`[EmailAudit Retention] Purged ${deletedLogs} email logs & ${deletedCampaigns} campaigns older than ${EMAIL_AUDIT_RETENTION_MONTHS} months.`);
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
  purgeExpiredEmailAuditRecords,
};
