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

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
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

      // Indexes that keep the log screen fast at millions of rows (created once, if missing)
      await prisma.$executeRawUnsafe(`
        IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_EmailLogs_SentAt_LogId' AND object_id = OBJECT_ID('[dbo].[Email_Notification_Logs]'))
          CREATE INDEX IX_EmailLogs_SentAt_LogId ON [dbo].[Email_Notification_Logs]([sent_at] DESC, [log_id] DESC);
        IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_EmailLogs_Status_SentAt' AND object_id = OBJECT_ID('[dbo].[Email_Notification_Logs]'))
          CREATE INDEX IX_EmailLogs_Status_SentAt ON [dbo].[Email_Notification_Logs]([status], [sent_at] DESC);
        IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_EmailLogs_Category_SentAt' AND object_id = OBJECT_ID('[dbo].[Email_Notification_Logs]'))
          CREATE INDEX IX_EmailLogs_Category_SentAt ON [dbo].[Email_Notification_Logs]([category], [sent_at] DESC);
        IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_EmailLogs_Campaign_SentAt' AND object_id = OBJECT_ID('[dbo].[Email_Notification_Logs]'))
          CREATE INDEX IX_EmailLogs_Campaign_SentAt ON [dbo].[Email_Notification_Logs]([campaign_id], [sent_at] DESC);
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

// ------------------------------------------------------------------------------
// Durable logging: if the database is unavailable when an email is sent, the log
// row is written to a local spool file and moved into SQL Server automatically
// (every minute and at startup) with its ORIGINAL timestamp. Nothing is lost.
// ------------------------------------------------------------------------------
const SPOOL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data');
const SPOOL_FILE = path.join(SPOOL_DIR, 'email_log_spool.jsonl');
let spoolFlushing = false;

function buildLogRecord(input) {
  const {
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
    sentAt = null,
  } = input || {};
  return {
    campaignId: campaignId ? String(campaignId).slice(0, 80) : null,
    userId: userId ? Number(userId) : null,
    recipientEmail: String(recipientEmail || '').slice(0, 255),
    recipientName: recipientName ? String(recipientName).slice(0, 150) : null,
    country: country ? String(country).slice(0, 120) : null,
    state: state ? String(state).slice(0, 120) : null,
    subject: String(subject || '(No Subject)').slice(0, 300),
    bodyText: bodyText ? String(bodyText) : null,
    targetMode: targetMode ? String(targetMode).slice(0, 30) : null,
    targetAudience: targetAudience ? String(targetAudience).slice(0, 60) : null,
    category: String(category || 'GENERAL').slice(0, 60),
    priority: String(priority || 'normal').slice(0, 30),
    senderMailbox: String(senderMailbox || 'alerts@atechconsult.com').slice(0, 120),
    channel: String(channel || 'EMAIL').slice(0, 30),
    status: String(status || 'SENT').slice(0, 20),
    messageId: messageId ? String(messageId).slice(0, 255) : null,
    errorMessage: errorMessage ? String(errorMessage).slice(0, 2000) : null,
    durationDays: durationDays ? Number(durationDays) : null,
    sentBy: sentBy ? String(sentBy).slice(0, 150) : 'system',
    timezoneLabel: String(timezoneLabel || 'America/Chicago (US Central)').slice(0, 60),
    emailType: emailType ? String(emailType).slice(0, 60) : null,
    smtpResponse: smtpResponse ? String(smtpResponse).slice(0, 500) : null,
    attempts: attempts != null ? Number(attempts) : null,
    sentAt: sentAt || new Date().toISOString(), // captured at send time, kept through retries
  };
}

async function insertLogRecord(r) {
  await ensureEmailAuditTables();
  await prisma.$executeRawUnsafe(
    `
    INSERT INTO [dbo].[Email_Notification_Logs]
      (campaign_id, user_id, recipient_email, recipient_name, country, state, subject, body_text, target_mode, target_audience, category, priority, sender_mailbox, channel, status, message_id, error_message, duration_days, sent_by, timezone_label, email_type, smtp_response, attempts, sent_at, retain_until)
    VALUES
      (@P1, @P2, @P3, @P4, @P5, @P6, @P7, @P8, @P9, @P10, @P11, @P12, @P13, @P14, @P15, @P16, @P17, @P18, @P19, @P20, @P21, @P22, @P23,
       COALESCE(TRY_CAST(@P24 AS DATETIME2), SYSUTCDATETIME()),
       DATEADD(MONTH, ${EMAIL_AUDIT_RETENTION_MONTHS}, COALESCE(TRY_CAST(@P24 AS DATETIME2), SYSUTCDATETIME())))
    `,
    r.campaignId,
    r.userId,
    r.recipientEmail,
    r.recipientName,
    r.country,
    r.state,
    r.subject,
    r.bodyText,
    r.targetMode,
    r.targetAudience,
    r.category,
    r.priority,
    r.senderMailbox,
    r.channel,
    r.status,
    r.messageId,
    r.errorMessage,
    r.durationDays,
    r.sentBy,
    r.timezoneLabel,
    r.emailType,
    r.smtpResponse,
    r.attempts,
    String(r.sentAt).replace('Z', '')
  );
}

function appendToSpool(records) {
  try {
    fs.mkdirSync(SPOOL_DIR, { recursive: true });
    fs.appendFileSync(SPOOL_FILE, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  } catch (err) {
    // Last resort: the process log still has the full record
    console.error('[EmailAudit] Could not write log spool file — record:', JSON.stringify(records), err.message);
  }
}

/**
 * Record an individual customer email send attempt (retained for 8 months).
 * Never throws: on a database error the record is spooled to disk and retried.
 */
export async function logCustomerEmail(input) {
  const record = buildLogRecord(input);
  try {
    await insertLogRecord(record);
  } catch (err) {
    console.warn(`[EmailAudit] Database write failed (${err.message}) — saved to spool, will retry.`);
    appendToSpool([record]);
  }
}

/**
 * Move spooled log rows into SQL Server. Safe to call repeatedly; rows that still
 * fail go back into the spool for the next attempt.
 */
export async function flushEmailLogSpool() {
  if (spoolFlushing || !fs.existsSync(SPOOL_FILE)) return { flushed: 0, pending: 0 };
  spoolFlushing = true;
  const working = `${SPOOL_FILE}.${Date.now()}.processing`;
  let flushed = 0;
  const failed = [];
  try {
    fs.renameSync(SPOOL_FILE, working); // new failures keep appending to a fresh spool file
    const lines = fs.readFileSync(working, 'utf8').split('\n').filter(Boolean);
    let dbDown = false;
    for (const line of lines) {
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue; // corrupt line, skip
      }
      if (dbDown) {
        failed.push(rec);
        continue;
      }
      try {
        await insertLogRecord(rec);
        flushed += 1;
      } catch {
        dbDown = true; // database still unavailable: keep the rest for later
        failed.push(rec);
      }
    }
    if (failed.length) appendToSpool(failed);
    fs.unlinkSync(working);
    if (flushed) console.log(`[EmailAudit] Recovered ${flushed} spooled email log(s) into the database.`);
  } catch (err) {
    console.warn('[EmailAudit] Spool flush error:', err.message);
  } finally {
    spoolFlushing = false;
  }
  return { flushed, pending: failed.length };
}

/** Number of log rows waiting in the spool (shown on the dashboard if > 0). */
export function getSpoolPendingCount() {
  try {
    if (!fs.existsSync(SPOOL_FILE)) return 0;
    return fs.readFileSync(SPOOL_FILE, 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
}

// Pick up any leftover ".processing" files from a crash mid-flush, then flush on a timer
function recoverProcessingFiles() {
  try {
    if (!fs.existsSync(SPOOL_DIR)) return;
    for (const f of fs.readdirSync(SPOOL_DIR)) {
      if (f.startsWith('email_log_spool.jsonl.') && f.endsWith('.processing')) {
        const full = path.join(SPOOL_DIR, f);
        fs.appendFileSync(SPOOL_FILE, fs.readFileSync(full, 'utf8'), 'utf8');
        fs.unlinkSync(full);
      }
    }
  } catch (err) {
    console.warn('[EmailAudit] Spool recovery error:', err.message);
  }
}
recoverProcessingFiles();
setTimeout(() => flushEmailLogSpool(), 15000);
setInterval(() => flushEmailLogSpool(), 60000);

function buildLogWhere({ search, country, state, category, status, campaignId, dateFrom, dateTo, emailType }) {
  const conditions = [`sent_at >= DATEADD(MONTH, -${EMAIL_AUDIT_RETENTION_MONTHS}, SYSUTCDATETIME())`];
  const params = [];

  const q = String(search || '').trim();
  if (q) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q)) {
      // Full email address -> exact match (index seek on recipient_email)
      params.push(q.toLowerCase());
      conditions.push(`recipient_email = @P${params.length}`);
    } else if (q.startsWith('<') && q.includes('@')) {
      // SMTP message id pasted from a mail header
      params.push(q);
      conditions.push(`message_id = @P${params.length}`);
    } else {
      // Email prefix (index range) OR name/subject contains (only scans rows inside the date range)
      const esc = q.replace(/[[\]%_]/g, (m) => `[${m}]`);
      params.push(`${esc}%`);
      const pIdx = params.length;
      params.push(`%${esc}%`);
      const cIdx = params.length;
      conditions.push(`(recipient_email LIKE @P${pIdx} OR recipient_name LIKE @P${cIdx} OR subject LIKE @P${cIdx})`);
    }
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

export const LOG_COUNT_CAP = 10000;

function encodeCursor(row) {
  return Buffer.from(`${row.sentAtKey}|${row.logId}`).toString('base64url');
}
function decodeCursor(cursor) {
  try {
    const [at, id] = Buffer.from(String(cursor), 'base64url').toString('utf8').split('|');
    if (!at || !/^\d+$/.test(id || '')) return null;
    return { at, id };
  } catch {
    return null;
  }
}

/**
 * Query the 8-month customer email audit log.
 * Built for millions of rows:
 *   - KEYSET paging (cursor = sent_at + log_id): page 1 and page 10,000 cost the same,
 *     unlike OFFSET which reads and throws away every earlier row
 *   - reads only `limit` + 1 rows (to know whether there is a next page)
 *   - the total is counted only when asked (first page) and stops at 10,000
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
  limit = 25,
  cursor = '',
  withCount = true,
} = {}) {
  await ensureEmailAuditTables();
  const safeLimit = Math.max(1, Math.min(Number(limit) || 25, 100));
  const { whereSql, params } = buildLogWhere({ search, country, state, category, status, campaignId, dateFrom, dateTo, emailType });

  const pageParams = [...params];
  let pageWhere = whereSql;
  const c = cursor ? decodeCursor(cursor) : null;
  if (c) {
    pageParams.push(c.at);
    const atIdx = pageParams.length;
    pageParams.push(c.id);
    const idIdx = pageParams.length;
    pageWhere += ` AND (sent_at < TRY_CAST(@P${atIdx} AS DATETIME2) OR (sent_at = TRY_CAST(@P${atIdx} AS DATETIME2) AND log_id < CAST(@P${idIdx} AS BIGINT)))`;
  }

  const rows = await prisma.$queryRawUnsafe(
    `
    SELECT TOP (${safeLimit + 1}) ${LOG_SELECT_COLUMNS},
      CONVERT(VARCHAR(33), sent_at, 126) AS sentAtKey
    FROM [dbo].[Email_Notification_Logs]
    WHERE ${pageWhere}
    ORDER BY sent_at DESC, log_id DESC
    `,
    ...pageParams
  );

  const list = rows || [];
  const hasMore = list.length > safeLimit;
  const page = hasMore ? list.slice(0, safeLimit) : list;
  const nextCursor = hasMore && page.length ? encodeCursor(page[page.length - 1]) : null;

  let total = null;
  let totalCapped = false;
  if (String(withCount) !== 'false' && String(withCount) !== '0') {
    const countRows = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS total FROM (SELECT TOP (${LOG_COUNT_CAP + 1}) 1 AS x FROM [dbo].[Email_Notification_Logs] WHERE ${whereSql}) t`,
      ...params
    );
    total = Number(countRows?.[0]?.total || 0);
    if (total > LOG_COUNT_CAP) {
      total = LOG_COUNT_CAP;
      totalCapped = true;
    }
  }

  return {
    logs: page.map(({ sentAtKey, ...r }) => r),
    nextCursor,
    hasMore,
    limit: safeLimit,
    total,
    totalCapped,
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
 * Aggregate delivery statistics for the dashboard tiles + 24h hourly chart.
 * Only scans the last 7 days (index range on sent_at). The all-time total comes
 * from SQL Server's row-count metadata, so it costs nothing even at millions of rows.
 */
export async function getEmailAuditStats() {
  await ensureEmailAuditTables();
  const summary = await prisma.$queryRawUnsafe(`
    SELECT
      SUM(CASE WHEN sent_at >= DATEADD(HOUR, -24, SYSUTCDATETIME()) AND status = 'SENT' THEN 1 ELSE 0 END) AS sent24h,
      SUM(CASE WHEN sent_at >= DATEADD(HOUR, -24, SYSUTCDATETIME()) AND status IN ('FAILED','BOUNCED') THEN 1 ELSE 0 END) AS failed24h,
      SUM(CASE WHEN status = 'SENT' THEN 1 ELSE 0 END) AS sent7d,
      SUM(CASE WHEN status IN ('FAILED','BOUNCED') THEN 1 ELSE 0 END) AS failed7d,
      SUM(CASE WHEN status = 'BOUNCED' THEN 1 ELSE 0 END) AS bounced7d
    FROM [dbo].[Email_Notification_Logs]
    WHERE sent_at >= DATEADD(DAY, -7, SYSUTCDATETIME())
  `);

  let totalRetained = 0;
  try {
    const meta = await prisma.$queryRawUnsafe(`
      SELECT SUM(p.rows) AS n FROM sys.partitions p
      WHERE p.object_id = OBJECT_ID('[dbo].[Email_Notification_Logs]') AND p.index_id IN (0, 1)
    `);
    totalRetained = Number(meta?.[0]?.n || 0);
  } catch {
    totalRetained = 0;
  }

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
    bouncedTotal: Number(s.bounced7d || 0),
    totalRetained,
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
  flushEmailLogSpool,
  getSpoolPendingCount,
  queryEmailAuditLogs,
  exportEmailAuditLogsCsv,
  getEmailAuditStats,
  purgeExpiredEmailAuditRecords,
};
