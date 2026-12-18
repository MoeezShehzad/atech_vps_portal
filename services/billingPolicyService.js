// ==============================================================================
// Service: services/billingPolicyService.js
// Purpose: Idempotent MS SQL Schema Bootstrap & Configurable Billing Policy Store
//          Stores all renewal, grace, penalty, retry & deletion parameters in DB
//          (never hardcoded in business logic).
// ==============================================================================

import prisma from '../lib/prisma.js';

export const DEFAULT_BILLING_POLICY = {
  billing_cycle_days: 30,
  pre_renewal_notice_days: 7,
  grace_period_days: 0,
  penalty_rate: 0.10,
  second_notice_day: 60,
  deletion_warning_day: 83,
  deletion_day: 90,
  retry_max_attempts: 3,
  retry_interval_hours: 6,
  retry_schedule_hours: [0, 6, 12],
  retry_schedule_days: [0, 1, 2],
  rounding_mode: 'HALF_UP_2',
  deletion_dry_run: true,
  billing_scheduler_enabled: true,
  signed_link_ttl_hours: 72,
};

let schemaInitialized = false;
let policyCache = null;
let policyCacheExpiresAt = 0;

/**
 * Ensures all 10 billing lifecycle tables & user columns exist in MS SQL Server.
 * Completely idempotent and safe to run on every server boot.
 */
export async function ensureBillingLifecycleSchema() {
  if (schemaInitialized) return;

  const statements = [
    `IF OBJECT_ID('dbo.Billing_Policy_Config', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Policy_Config] (
       policy_key   NVARCHAR(64)  PRIMARY KEY,
       policy_value NVARCHAR(255) NOT NULL,
       description  NVARCHAR(500) NULL,
       updated_at   DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME()
     );`,

    `IF COL_LENGTH('dbo.Users', 'billing_status') IS NULL
       ALTER TABLE [dbo].[Users] ADD billing_status NVARCHAR(30) NOT NULL CONSTRAINT DF_Users_BillingStatus DEFAULT 'GOOD_STANDING';`,
    `IF COL_LENGTH('dbo.Users', 'legal_hold') IS NULL
       ALTER TABLE [dbo].[Users] ADD legal_hold BIT NOT NULL CONSTRAINT DF_Users_LegalHold DEFAULT 0;`,
    `IF COL_LENGTH('dbo.Users', 'legal_hold_reason') IS NULL
       ALTER TABLE [dbo].[Users] ADD legal_hold_reason NVARCHAR(500) NULL;`,
    `IF COL_LENGTH('dbo.Users', 'terms_accepted_at') IS NULL
       ALTER TABLE [dbo].[Users] ADD terms_accepted_at DATETIME2(3) NULL;`,
    `IF COL_LENGTH('dbo.Users', 'terms_accepted_ip') IS NULL
       ALTER TABLE [dbo].[Users] ADD terms_accepted_ip NVARCHAR(64) NULL;`,
    `IF COL_LENGTH('dbo.Users', 'terms_version') IS NULL
       ALTER TABLE [dbo].[Users] ADD terms_version NVARCHAR(32) NULL;`,

    `IF OBJECT_ID('dbo.Terms_Acceptance_Logs', 'U') IS NULL
     CREATE TABLE [dbo].[Terms_Acceptance_Logs] (
       acceptance_id BIGINT IDENTITY(1,1) PRIMARY KEY,
       customer_id   INT           NOT NULL,
       email         NVARCHAR(255) NOT NULL,
       terms_version NVARCHAR(32)  NOT NULL DEFAULT 'v2026-04',
       terms_url     NVARCHAR(255) NOT NULL DEFAULT 'https://www.atechconsult.com/Terms&Conditions',
       source        NVARCHAR(48)  NOT NULL DEFAULT 'SIGNUP_OR_CHECKOUT',
       ip_address    NVARCHAR(64)  NULL,
       user_agent    NVARCHAR(500) NULL,
       accepted_at   DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME()
     );`,

    `IF OBJECT_ID('dbo.Billing_Banner_Views', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Banner_Views] (
       view_id               BIGINT IDENTITY(1,1) PRIMARY KEY,
       customer_id           INT           NOT NULL,
       subscription_id       INT           NOT NULL,
       banner_status         NVARCHAR(32)  NOT NULL,
       outstanding_balance   DECIMAL(12,2) NOT NULL DEFAULT 0.00,
       deletion_scheduled_at DATETIME2(3)  NULL,
       ip_address            NVARCHAR(64)  NULL,
       user_agent            NVARCHAR(500) NULL,
       viewed_at             DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
       acknowledged_at       DATETIME2(3)  NULL
     );`,

    `IF OBJECT_ID('dbo.Billing_Subscriptions', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Subscriptions] (
       subscription_id       INT IDENTITY(1,1) PRIMARY KEY,
       customer_id           INT           NOT NULL,
       vps_id                INT           NOT NULL,
       vm_name               NVARCHAR(128) NULL,
       plan_id               INT           NOT NULL,
       plan_name             NVARCHAR(128) NOT NULL,
       plan_specs            NVARCHAR(255) NULL,
       package_price         DECIMAL(12,2) NOT NULL,
       auto_renew            BIT           NOT NULL DEFAULT 1,
       status                NVARCHAR(32)  NOT NULL DEFAULT 'ACTIVE',
       cycle_started_at      DATETIME2(3)  NOT NULL,
       renewal_at            DATETIME2(3)  NOT NULL,
       grace_ends_at         DATETIME2(3)  NULL,
       deletion_scheduled_at DATETIME2(3)  NULL,
       cancelled_at          DATETIME2(3)  NULL,
       outstanding_balance   DECIMAL(12,2) NOT NULL DEFAULT 0.00,
       payment_in_progress   BIT           NOT NULL DEFAULT 0,
       legal_hold            BIT           NOT NULL DEFAULT 0,
       is_test_scenario      BIT           NOT NULL DEFAULT 0,
       scenario_tag          NVARCHAR(64)  NULL,
       version               INT           NOT NULL DEFAULT 1,
       created_at            DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
       updated_at            DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME()
     );`,

    `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_BillingSub_Due' AND object_id = OBJECT_ID('dbo.Billing_Subscriptions'))
     CREATE INDEX IX_BillingSub_Due ON [dbo].[Billing_Subscriptions](status, auto_renew, renewal_at, deletion_scheduled_at);`,

    `IF COL_LENGTH('dbo.Billing_Subscriptions', 'plan_specs') IS NULL
       ALTER TABLE [dbo].[Billing_Subscriptions] ADD plan_specs NVARCHAR(255) NULL;`,

    `IF COL_LENGTH('dbo.Billing_Subscriptions', 'source_subscription_id') IS NULL
       ALTER TABLE [dbo].[Billing_Subscriptions] ADD source_subscription_id INT NULL;`,

    `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_BillingSub_SourceSub' AND object_id = OBJECT_ID('dbo.Billing_Subscriptions'))
       CREATE UNIQUE INDEX UX_BillingSub_SourceSub ON [dbo].[Billing_Subscriptions](source_subscription_id) WHERE source_subscription_id IS NOT NULL;`,

    `IF OBJECT_ID('dbo.Billing_Invoices', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Invoices] (
       invoice_id       INT IDENTITY(1,1) PRIMARY KEY,
       invoice_number   NVARCHAR(40)  NOT NULL UNIQUE,
       customer_id      INT           NOT NULL,
       subscription_id  INT           NOT NULL,
       cycle_checkpoint NVARCHAR(32)  NOT NULL,
       previous_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
       new_charge       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
       subtotal         DECIMAL(12,2) NOT NULL DEFAULT 0.00,
       penalty_amount   DECIMAL(12,2) NOT NULL DEFAULT 0.00,
       total_due        DECIMAL(12,2) NOT NULL,
       status           NVARCHAR(24)  NOT NULL DEFAULT 'UNPAID',
       issued_at        DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
       due_at           DATETIME2(3)  NOT NULL,
       deletion_date    DATETIME2(3)  NULL,
       paid_at          DATETIME2(3)  NULL,
       pdf_storage_path NVARCHAR(500) NULL,
       idempotency_key  NVARCHAR(128) NOT NULL UNIQUE
     );`,

    `IF OBJECT_ID('dbo.Billing_Invoice_Lines', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Invoice_Lines] (
       line_id     INT IDENTITY(1,1) PRIMARY KEY,
       invoice_id  INT           NOT NULL,
       line_type   NVARCHAR(32)  NOT NULL,
       description NVARCHAR(255) NOT NULL,
       amount      DECIMAL(12,2) NOT NULL,
       sort_order  INT           NOT NULL DEFAULT 1
     );`,

    `IF OBJECT_ID('dbo.Billing_Payments', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Payments] (
       payment_id           INT IDENTITY(1,1) PRIMARY KEY,
       customer_id          INT           NOT NULL,
       invoice_id           INT           NOT NULL,
       subscription_id      INT           NOT NULL,
       attempt_number       INT           NOT NULL DEFAULT 1,
       idempotency_key      NVARCHAR(128) NOT NULL UNIQUE,
       provider             NVARCHAR(32)  NOT NULL DEFAULT 'STRIPE',
       provider_intent_id   NVARCHAR(128) NULL,
       payment_method_token NVARCHAR(128) NULL,
       amount               DECIMAL(12,2) NOT NULL,
       currency             NVARCHAR(8)   NOT NULL DEFAULT 'USD',
       status               NVARCHAR(24)  NOT NULL,
       failure_code         NVARCHAR(64)  NULL,
       failure_message      NVARCHAR(500) NULL,
       created_at           DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME()
     );`,

    `IF OBJECT_ID('dbo.Billing_Penalties', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Penalties] (
       penalty_id            INT IDENTITY(1,1) PRIMARY KEY,
       subscription_id       INT           NOT NULL,
       invoice_id            INT           NOT NULL,
       checkpoint_day        INT           NOT NULL,
       previous_outstanding  DECIMAL(12,2) NOT NULL,
       new_cycle_charge      DECIMAL(12,2) NOT NULL,
       subtotal              DECIMAL(12,2) NOT NULL,
       penalty_rate          DECIMAL(6,4)  NOT NULL,
       penalty_amount        DECIMAL(12,2) NOT NULL,
       resulting_outstanding DECIMAL(12,2) NOT NULL,
       applied_at            DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
       idempotency_key       NVARCHAR(128) NOT NULL UNIQUE
     );`,

    `IF OBJECT_ID('dbo.Billing_Notifications', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Notifications] (
       id              BIGINT IDENTITY(1,1) PRIMARY KEY,
       customer_id     INT           NOT NULL,
       vps_id          INT           NULL,
       subscription_id INT           NULL,
       type            NVARCHAR(64)  NOT NULL,
       template        NVARCHAR(64)  NOT NULL,
       status          NVARCHAR(24)  NOT NULL,
       sent_at         DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
       invoice_id      INT           NULL,
       message_id      NVARCHAR(255) NULL,
       job_name        NVARCHAR(64)  NOT NULL,
       idempotency_key NVARCHAR(128) NOT NULL UNIQUE
     );`,

    `IF OBJECT_ID('dbo.Billing_Audit_Log', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Audit_Log] (
       audit_id        BIGINT IDENTITY(1,1) PRIMARY KEY,
       customer_id     INT           NOT NULL,
       vps_id          INT           NULL,
       subscription_id INT           NULL,
       event_type      NVARCHAR(64)  NOT NULL,
       actor_job       NVARCHAR(64)  NOT NULL,
       payload_json    NVARCHAR(MAX) NOT NULL,
       prev_hash       CHAR(64)      NULL,
       record_hash     CHAR(64)      NOT NULL,
       created_at      DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME()
     );`,

    `IF OBJECT_ID('dbo.Billing_Deletion_Records', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Deletion_Records] (
       deletion_id            BIGINT IDENTITY(1,1) PRIMARY KEY,
       customer_id            INT           NOT NULL,
       subscription_id        INT           NOT NULL,
       vps_id                 INT           NOT NULL,
       vm_name                NVARCHAR(128) NOT NULL,
       path_type              NVARCHAR(32)  NOT NULL,
       final_outstanding      DECIMAL(12,2) NOT NULL,
       deleted_resources_json NVARCHAR(MAX) NOT NULL,
       dry_run                BIT           NOT NULL DEFAULT 1,
       executed_by_job        NVARCHAR(64)  NOT NULL,
       pre_delete_check_json  NVARCHAR(MAX) NOT NULL,
       deleted_at             DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME(),
       idempotency_key        NVARCHAR(128) NOT NULL UNIQUE
     );`,

    `IF OBJECT_ID('dbo.Billing_Scheduled_Jobs', 'U') IS NULL
     CREATE TABLE [dbo].[Billing_Scheduled_Jobs] (
       job_id          BIGINT IDENTITY(1,1) PRIMARY KEY,
       subscription_id INT            NOT NULL,
       job_type        NVARCHAR(48)   NOT NULL,
       run_at          DATETIME2(3)   NOT NULL,
       status          NVARCHAR(24)   NOT NULL DEFAULT 'PENDING',
       locked_by       NVARCHAR(64)   NULL,
       locked_until    DATETIME2(3)   NULL,
       attempts        INT            NOT NULL DEFAULT 0,
       last_error      NVARCHAR(1000) NULL,
       idempotency_key NVARCHAR(128)  NOT NULL UNIQUE,
       created_at      DATETIME2(3)   NOT NULL DEFAULT SYSUTCDATETIME()
     );`,

    `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_BillingJobs_Poll' AND object_id = OBJECT_ID('dbo.Billing_Scheduled_Jobs'))
     CREATE INDEX IX_BillingJobs_Poll ON [dbo].[Billing_Scheduled_Jobs](status, run_at);`,
  ];

  for (const sql of statements) {
    await prisma.$executeRawUnsafe(sql);
  }

  // Seed default configurable parameters (only inserts missing keys)
  const seedMeta = [
    ['billing_cycle_days', String(DEFAULT_BILLING_POLICY.billing_cycle_days), 'Exact UTC billing cycle duration in days'],
    ['pre_renewal_notice_days', String(DEFAULT_BILLING_POLICY.pre_renewal_notice_days), 'Days prior to renewal_at to send Day 23 reminder/ending email'],
    ['grace_period_days', String(DEFAULT_BILLING_POLICY.grace_period_days), 'Extra grace days after retries (0 = suspend immediately after 3 failed 6-hour retries)'],
    ['penalty_rate', String(DEFAULT_BILLING_POLICY.penalty_rate), 'Flat non-compounding monthly late fee rate (0.10 = 10% of monthly fee at Day 30/60/90)'],
    ['second_notice_day', String(DEFAULT_BILLING_POLICY.second_notice_day), 'Second monthly overdue checkpoint day'],
    ['deletion_warning_day', String(DEFAULT_BILLING_POLICY.deletion_warning_day), 'Friendly 7-day deletion reminder checkpoint day'],
    ['deletion_day', String(DEFAULT_BILLING_POLICY.deletion_day), 'Hard policy permanent VM & storage deletion day'],
    ['retry_max_attempts', String(DEFAULT_BILLING_POLICY.retry_max_attempts), 'Number of automatic renewal charge attempts before suspension & late fee'],
    ['retry_interval_hours', String(DEFAULT_BILLING_POLICY.retry_interval_hours), 'Hours between automatic renewal charge attempts (0h, +6h, +12h)'],
    ['retry_schedule_hours', JSON.stringify(DEFAULT_BILLING_POLICY.retry_schedule_hours), 'Exact hour offsets for renewal charge attempts'],
    ['retry_schedule_days', JSON.stringify(DEFAULT_BILLING_POLICY.retry_schedule_days), 'Legacy retry day offsets (superseded by retry_schedule_hours)'],
    ['rounding_mode', DEFAULT_BILLING_POLICY.rounding_mode, 'Half-up to 2 decimal places at every billing step'],
    ['deletion_dry_run', 'true', 'When true, Day 90 logs full deletion confirmation without destroying VMs'],
    ['billing_scheduler_enabled', 'true', 'Master switch for exact-UTC billing lifecycle scheduler'],
    ['signed_link_ttl_hours', String(DEFAULT_BILLING_POLICY.signed_link_ttl_hours), 'TTL in hours for signed payment/resubscribe links'],
  ];

  for (const [key, val, desc] of seedMeta) {
    await prisma.$executeRawUnsafe(
      `IF NOT EXISTS (SELECT 1 FROM [dbo].[Billing_Policy_Config] WHERE policy_key = @P1)
       INSERT INTO [dbo].[Billing_Policy_Config] (policy_key, policy_value, description) VALUES (@P1, @P2, @P3);`,
      key,
      val,
      desc
    );
  }

  schemaInitialized = true;
}

/**
 * Loads live configurable billing parameters from MS SQL (30s in-memory cache).
 */
export async function getBillingPolicy(forceRefresh = false) {
  await ensureBillingLifecycleSchema();

  if (!forceRefresh && policyCache && Date.now() < policyCacheExpiresAt) {
    return policyCache;
  }

  const rows = await prisma.$queryRawUnsafe(
    `SELECT policy_key, policy_value FROM [dbo].[Billing_Policy_Config]`
  );

  const map = new Map((rows || []).map((r) => [r.policy_key, r.policy_value]));

  const parseNum = (k, def) => {
    const v = Number(map.get(k));
    return Number.isFinite(v) ? v : def;
  };
  const parseBool = (k, def) => {
    const v = map.get(k);
    if (v === undefined || v === null) return def;
    return String(v).toLowerCase() === 'true' || v === '1';
  };
  const parseJson = (k, def) => {
    const v = map.get(k);
    if (!v) return def;
    try {
      return JSON.parse(v);
    } catch {
      return def;
    }
  };

  policyCache = {
    billing_cycle_days: parseNum('billing_cycle_days', DEFAULT_BILLING_POLICY.billing_cycle_days),
    pre_renewal_notice_days: parseNum('pre_renewal_notice_days', DEFAULT_BILLING_POLICY.pre_renewal_notice_days),
    grace_period_days: parseNum('grace_period_days', DEFAULT_BILLING_POLICY.grace_period_days),
    penalty_rate: parseNum('penalty_rate', DEFAULT_BILLING_POLICY.penalty_rate),
    second_notice_day: parseNum('second_notice_day', DEFAULT_BILLING_POLICY.second_notice_day),
    deletion_warning_day: parseNum('deletion_warning_day', DEFAULT_BILLING_POLICY.deletion_warning_day),
    deletion_day: parseNum('deletion_day', DEFAULT_BILLING_POLICY.deletion_day),
    retry_max_attempts: parseNum('retry_max_attempts', DEFAULT_BILLING_POLICY.retry_max_attempts),
    retry_interval_hours: parseNum('retry_interval_hours', DEFAULT_BILLING_POLICY.retry_interval_hours),
    retry_schedule_hours: parseJson('retry_schedule_hours', DEFAULT_BILLING_POLICY.retry_schedule_hours),
    retry_schedule_days: parseJson('retry_schedule_days', DEFAULT_BILLING_POLICY.retry_schedule_days),
    rounding_mode: map.get('rounding_mode') || DEFAULT_BILLING_POLICY.rounding_mode,
    deletion_dry_run: parseBool('deletion_dry_run', DEFAULT_BILLING_POLICY.deletion_dry_run),
    billing_scheduler_enabled: parseBool('billing_scheduler_enabled', DEFAULT_BILLING_POLICY.billing_scheduler_enabled),
    signed_link_ttl_hours: parseNum('signed_link_ttl_hours', DEFAULT_BILLING_POLICY.signed_link_ttl_hours),
  };
  policyCacheExpiresAt = Date.now() + 30_000;
  return policyCache;
}

export async function updateBillingPolicy(key, value, description = null) {
  await ensureBillingLifecycleSchema();
  const strVal = typeof value === 'object' ? JSON.stringify(value) : String(value);
  await prisma.$executeRawUnsafe(
    `IF EXISTS (SELECT 1 FROM [dbo].[Billing_Policy_Config] WHERE policy_key = @P1)
       UPDATE [dbo].[Billing_Policy_Config] SET policy_value = @P2, updated_at = SYSUTCDATETIME() WHERE policy_key = @P1
     ELSE
       INSERT INTO [dbo].[Billing_Policy_Config] (policy_key, policy_value, description) VALUES (@P1, @P2, @P3);`,
    String(key),
    strVal,
    description || ''
  );
  policyCache = null;
  return getBillingPolicy(true);
}

export const CURRENT_TERMS_VERSION = process.env.TERMS_VERSION || 'v2026-04';
export const CURRENT_TERMS_URL = 'https://www.atechconsult.com/Terms&Conditions';

/**
 * Persists legal proof of Terms of Contract acceptance (UTC timestamp + IP + User-Agent + version)
 * both in [Terms_Acceptance_Logs] and on [Users].
 */
export async function recordTermsAcceptance({
  customerId,
  email,
  source = 'SIGNUP_OR_CHECKOUT',
  ipAddress = '',
  userAgent = '',
  termsVersion = CURRENT_TERMS_VERSION,
}) {
  await ensureBillingLifecycleSchema();
  const cleanIp = String(ipAddress || '').split(',')[0].trim().slice(0, 64);
  const cleanUa = String(userAgent || '').trim().slice(0, 500);

  await prisma.$executeRawUnsafe(
    `INSERT INTO [dbo].[Terms_Acceptance_Logs]
       (customer_id, email, terms_version, terms_url, source, ip_address, user_agent, accepted_at)
     VALUES (@P1, @P2, @P3, @P4, @P5, @P6, @P7, SYSUTCDATETIME())`,
    Number(customerId),
    String(email || '').slice(0, 255),
    String(termsVersion).slice(0, 32),
    CURRENT_TERMS_URL,
    String(source).slice(0, 48),
    cleanIp || null,
    cleanUa || null
  );

  await prisma.$executeRawUnsafe(
    `UPDATE [dbo].[Users]
     SET terms_accepted_at = SYSUTCDATETIME(),
         terms_accepted_ip = @P2,
         terms_version = @P3
     WHERE user_id = @P1`,
    Number(customerId),
    cleanIp || null,
    String(termsVersion).slice(0, 32)
  );
}
