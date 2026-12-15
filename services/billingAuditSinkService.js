// ==============================================================================
// Service: services/billingAuditSinkService.js
// Purpose: Tamper-Evident 3-Sink Notification & Audit Writer
//   Sink 1: MS SQL [Billing_Notifications]
//   Sink 2: MS SQL [Billing_Audit_Log] (SHA-256 hash chain + PII masking)
//   Sink 3: Provider-side append-only per-VPS JSON file:
//           <BACKEND_LOG_ROOT>/vps/<vps_id>/notifications/<utc_ts>_<type>.json
//           (plus central deletion archive that outlives deleted VPS folders)
// ==============================================================================

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import prisma from '../lib/prisma.js';
import { ensureBillingLifecycleSchema } from './billingPolicyService.js';

const BACKEND_LOG_ROOT =
  process.env.BILLING_VPS_LOG_DIR || path.resolve(process.cwd(), 'backend_logs');

const SENSITIVE_KEYS = /card|cvc|cvv|pan|password|secret|token|authorization|cookie/i;

/**
 * Scrubs any accidental secret/card fields and masks emails for audit compliance.
 */
export function sanitizeAuditPayload(input) {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return input.slice(0, 1000);
  if (Array.isArray(input)) return input.map(sanitizeAuditPayload);
  if (typeof input === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(input)) {
      if (SENSITIVE_KEYS.test(k)) {
        clean[k] = '[REDACTED]';
      } else if (k.toLowerCase().includes('email') && typeof v === 'string' && v.includes('@')) {
        const [local, domain] = v.split('@');
        clean[k] = `${local.slice(0, 2)}***@${domain}`;
      } else {
        clean[k] = sanitizeAuditPayload(v);
      }
    }
    return clean;
  }
  return input;
}

/**
 * Writes an append-only, tamper-evident JSON artifact to the provider-side per-VPS folder.
 * Uses exclusive flag 'wx' so existing logs can NEVER be overwritten.
 */
function writePerVpsNotificationFile({ vpsId, eventType, record, isDeletionArchive = false }) {
  const safeTs = new Date().toISOString().replace(/[:.]/g, '-');
  const safeType = String(eventType || 'EVENT').replace(/[^A-Za-z0-9_-]/g, '_');
  const suffix = crypto.randomBytes(3).toString('hex');

  const targets = [];
  if (vpsId !== null && vpsId !== undefined) {
    const vpsDir = path.join(BACKEND_LOG_ROOT, 'vps', String(vpsId), 'notifications');
    targets.push({ dir: vpsDir, file: `${safeTs}_${safeType}_${suffix}.json` });
  }
  if (isDeletionArchive) {
    const archiveDir = path.join(BACKEND_LOG_ROOT, 'audit', 'deletions');
    targets.push({ dir: archiveDir, file: `${safeTs}_vps_${vpsId}_${suffix}.json` });
  }

  const writtenPaths = [];
  for (const t of targets) {
    try {
      fs.mkdirSync(t.dir, { recursive: true });
      const fullPath = path.join(t.dir, t.file);
      const serialized = JSON.stringify(record, null, 2) + '\n';
      fs.writeFileSync(fullPath, serialized, { encoding: 'utf8', flag: 'wx', mode: 0o440 });
      try {
        fs.chmodSync(fullPath, 0o440);
      } catch {
        // Ignore chmod on Windows NTFS
      }
      writtenPaths.push(fullPath);
    } catch (err) {
      console.error(`[BillingAuditSink] Failed writing per-VPS log (${t.dir}):`, err.message);
    }
  }
  return writtenPaths;
}

/**
 * Records a billing lifecycle event across ALL THREE required sinks:
 *   1. DB [Billing_Notifications] (when notification metadata is provided)
 *   2. DB [Billing_Audit_Log] (SHA-256 hash-chained customer activity log)
 *   3. Provider-side per-VPS append-only JSON file
 */
export async function recordBillingLifecycleEvent({
  customerId,
  vpsId = null,
  subscriptionId = null,
  eventType,
  template = null,
  notificationStatus = null, // 'SENT' | 'FAILED' | 'SKIPPED' | null
  invoiceId = null,
  messageId = null,
  actorJob = 'billing-lifecycle-worker',
  idempotencyKey = null,
  payload = {},
  isDeletionArchive = false,
}) {
  await ensureBillingLifecycleSchema();

  const nowIso = new Date().toISOString();
  const safePayload = sanitizeAuditPayload(payload);
  const payloadJson = JSON.stringify(safePayload);

  // Sink 1: DB [Billing_Notifications] (idempotent)
  let notificationId = null;
  if (template && notificationStatus) {
    const notifKey =
      idempotencyKey || `notif:${customerId}:${vpsId ?? 0}:${eventType}:${nowIso}:${crypto.randomBytes(3).toString('hex')}`;
    try {
      const existing = await prisma.$queryRawUnsafe(
        `SELECT TOP 1 id FROM [dbo].[Billing_Notifications] WHERE idempotency_key = @P1`,
        notifKey
      );
      if (Array.isArray(existing) && existing.length > 0) {
        notificationId = Number(existing[0].id);
      } else {
        const inserted = await prisma.$queryRawUnsafe(
          `INSERT INTO [dbo].[Billing_Notifications]
             (customer_id, vps_id, subscription_id, type, template, status, sent_at, invoice_id, message_id, job_name, idempotency_key)
           OUTPUT INSERTED.id
           VALUES (@P1, @P2, @P3, @P4, @P5, @P6, SYSUTCDATETIME(), @P7, @P8, @P9, @P10)`,
          Number(customerId),
          vpsId !== null && vpsId !== undefined ? Number(vpsId) : null,
          subscriptionId !== null && subscriptionId !== undefined ? Number(subscriptionId) : null,
          String(eventType),
          String(template),
          String(notificationStatus),
          invoiceId !== null && invoiceId !== undefined ? Number(invoiceId) : null,
          messageId ? String(messageId).slice(0, 255) : null,
          String(actorJob).slice(0, 64),
          notifKey.slice(0, 128)
        );
        notificationId = inserted?.[0]?.id ? Number(inserted[0].id) : null;
      }
    } catch (err) {
      console.error('[BillingAuditSink] Sink 1 (Billing_Notifications) error:', err.message);
    }
  }

  // Sink 2: DB [Billing_Audit_Log] with SHA-256 hash chain
  let auditId = null;
  let recordHash = '';
  let prevHash = null;
  try {
    const prevRows = await prisma.$queryRawUnsafe(
      `SELECT TOP 1 record_hash FROM [dbo].[Billing_Audit_Log] ORDER BY audit_id DESC`
    );
    prevHash = prevRows?.[0]?.record_hash || '0'.repeat(64);
    recordHash = crypto
      .createHash('sha256')
      .update(`${prevHash}|${customerId}|${vpsId ?? ''}|${eventType}|${actorJob}|${payloadJson}|${nowIso}`)
      .digest('hex');

    const insertedAudit = await prisma.$queryRawUnsafe(
      `INSERT INTO [dbo].[Billing_Audit_Log]
         (customer_id, vps_id, subscription_id, event_type, actor_job, payload_json, prev_hash, record_hash, created_at)
       OUTPUT INSERTED.audit_id
       VALUES (@P1, @P2, @P3, @P4, @P5, @P6, @P7, @P8, SYSUTCDATETIME())`,
      Number(customerId),
      vpsId !== null && vpsId !== undefined ? Number(vpsId) : null,
      subscriptionId !== null && subscriptionId !== undefined ? Number(subscriptionId) : null,
      String(eventType),
      String(actorJob).slice(0, 64),
      payloadJson,
      prevHash,
      recordHash
    );
    auditId = insertedAudit?.[0]?.audit_id ? Number(insertedAudit[0].audit_id) : null;
  } catch (err) {
    console.error('[BillingAuditSink] Sink 2 (Billing_Audit_Log) error:', err.message);
  }

  // Sink 3: Provider-side append-only per-VPS file (and central deletion archive if applicable)
  const fileRecord = {
    schemaVersion: '1.0',
    timestampUtc: nowIso,
    auditId,
    notificationId,
    customerId: Number(customerId),
    vpsId: vpsId !== null && vpsId !== undefined ? Number(vpsId) : null,
    subscriptionId: subscriptionId !== null && subscriptionId !== undefined ? Number(subscriptionId) : null,
    eventType,
    template,
    notificationStatus,
    invoiceId,
    messageId,
    actorJob,
    hashChain: { prevHash, recordHash },
    payload: safePayload,
  };

  const writtenFiles = writePerVpsNotificationFile({
    vpsId,
    eventType,
    record: fileRecord,
    isDeletionArchive,
  });

  return { notificationId, auditId, recordHash, writtenFiles };
}
