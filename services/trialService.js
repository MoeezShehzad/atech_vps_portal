// ==============================================================================
// Service: trialService.js
// Purpose: 30-Day Free Trial Engine, Encrypted Card Storage & Automated Conversions
// ==============================================================================

import prisma from '../lib/prisma.js';
import hypervService from './hypervService.js';
import {
  getStripe,
  getOrCreateStripeCustomer,
  formatCardBrand,
  chargeSavedPaymentMethod,
  encodeStripePaymentMethodRef,
  decodeStripePaymentMethodRef,
} from './stripeService.js';
import {
  sendTrialStartedEmail,
  sendTrialWarningEmail,
  sendTrialConvertedPaidEmail,
  sendTrialCancelledEmail,
  sendInvoiceReceiptEmail,
} from './emailService.js';

/**
 * 1. Setup a 30-Day Free Trial for a Newly Registered User
 * Stores credit card in AES-256-GCM encrypted format (or reuses saved card),
 * allocates VPS Basic package, provisions real Hyper-V VM on Windows,
 * creates $0.00 trial invoice, and sets countdown.
 */
export async function setupUserTrial({ userId, cardData, ipAddress = '' }) {
  if (!userId) throw new Error('Valid User ID is required to initialize trial.');

  // Prevent duplicate active or historical free trials per account
  const existingSub = await prisma.subscription.findFirst({
    where: {
      userId,
      OR: [
        { status: { in: ['ACTIVE', 'TRIAL'] }, endDate: { gt: new Date() } },
        { status: 'TRIAL' },
      ],
    },
    include: { virtualMachines: true },
  });

  const priorTrialLog = await prisma.activityLog.findFirst({
    where: { userId, action: 'TRIAL_STARTED' },
  });

  if (existingSub || priorTrialLog) {
    throw new Error('A free trial or active subscription has already been used on this account.');
  }

  // Check if user already has a saved payment method on file
  const existingPm = await prisma.userPaymentMethod.findFirst({
    where: { userId, isDefault: true },
    orderBy: { createdAt: 'desc' },
  });

  const existingRef = existingPm ? decodeStripePaymentMethodRef(existingPm.encryptedCardNumber) : null;
  const isReusingSaved = Boolean(
    (cardData?.useSavedMethod || (!cardData?.stripePaymentMethodId && !cardData?.paymentMethodId)) &&
      existingPm &&
      existingRef?.stripePaymentMethodId
  );

  let detectedBrand = 'Card';
  let last4 = '****';
  let expMonth = '**';
  let expYear = '****';
  let finalHolder = 'Authorized Customer';

  if (isReusingSaved) {
    detectedBrand = existingPm.cardBrand;
    last4 = existingPm.last4;
    expMonth = existingPm.expMonth;
    expYear = existingPm.expYear;
    finalHolder = existingPm.cardholderName || 'Authorized Customer';
    console.log(`[TRIAL SETUP] Reusing existing Stripe-tokenized payment method: ${detectedBrand} (•••• ${last4}) for user #${userId}`);
  } else {
    const stripePmId = String(cardData?.stripePaymentMethodId || cardData?.paymentMethodId || '').trim();
    if (!stripePmId || !stripePmId.startsWith('pm_')) {
      throw new Error(
        'A Stripe-verified card (PaymentMethod token via SetupIntent / Stripe Elements) is required to start a free trial. Raw card numbers and CVVs are never accepted or stored.'
      );
    }

    const stripeClient = getStripe();
    if (!stripeClient) {
      throw new Error('Stripe payment gateway is not configured on the server.');
    }

    const userRecord = await prisma.user.findUnique({
      where: { userId },
      select: { email: true, fullName: true },
    });
    if (!userRecord) {
      throw new Error('User account not found.');
    }

    // Retrieve PaymentMethod directly from Stripe (PCI-DSS compliant: never handle raw PAN/CVV)
    const pm = await stripeClient.paymentMethods.retrieve(stripePmId);
    if (!pm || pm.type !== 'card' || !pm.card) {
      throw new Error('Only Stripe-verified credit or debit cards can be used to start a free trial.');
    }

    // Anti-abuse: block repeat free trials using the same card fingerprint across accounts
    const fingerprint = pm.card.fingerprint || null;
    if (fingerprint) {
      await prisma.$executeRawUnsafe(`
        IF OBJECT_ID(N'[dbo].[Trial_Card_Fingerprints]', N'U') IS NULL
        BEGIN
          CREATE TABLE [dbo].[Trial_Card_Fingerprints] (
            [fingerprint] NVARCHAR(128) NOT NULL PRIMARY KEY,
            [user_id] INT NOT NULL,
            [created_at] DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
          );
        END
      `);
      const existingFp = await prisma.$queryRawUnsafe(
        `SELECT TOP 1 [user_id] FROM [dbo].[Trial_Card_Fingerprints] WHERE [fingerprint] = @P1`,
        fingerprint
      );
      if (Array.isArray(existingFp) && existingFp.length > 0 && Number(existingFp[0].user_id) !== Number(userId)) {
        throw new Error('This card has already been used for a free trial on another account.');
      }
    }

    // Ensure PaymentMethod is attached to the user's Stripe Customer for off-session conversion
    const customer = await getOrCreateStripeCustomer({
      email: userRecord.email,
      name: userRecord.fullName,
      userId,
    });
    const stripeCustomerId = customer.id;
    if (!pm.customer) {
      await stripeClient.paymentMethods.attach(stripePmId, { customer: stripeCustomerId });
    } else if (pm.customer !== stripeCustomerId) {
      throw new Error('This payment method belongs to a different billing profile.');
    }

    detectedBrand = formatCardBrand(pm.card.brand);
    last4 = String(pm.card.last4 || '****').slice(-4);
    const realExpMonth = pm.card.exp_month ? String(pm.card.exp_month).padStart(2, '0') : null;
    const realExpYear = pm.card.exp_year ? String(pm.card.exp_year) : null;
    finalHolder = cardData?.cardholderName || pm.billing_details?.name || userRecord.fullName || 'Authorized Customer';

    const encryptedTokenRef = encodeStripePaymentMethodRef({
      stripeCustomerId,
      stripePaymentMethodId: stripePmId,
      expMonth: realExpMonth,
      expYear: realExpYear,
    });

    await prisma.userPaymentMethod.updateMany({
      where: { userId, isDefault: true },
      data: { isDefault: false },
    }).catch(() => {});

    // Save ONLY the encrypted Stripe token reference — zero raw PAN, zero CVV, masked expiry
    await prisma.userPaymentMethod.create({
      data: {
        userId,
        cardBrand: detectedBrand,
        last4,
        expMonth: '**',
        expYear: '****',
        cardholderName: finalHolder,
        encryptedCardNumber: encryptedTokenRef,
        encryptedCvc: '',
        isDefault: true,
      },
    });

    if (fingerprint) {
      await prisma.$executeRawUnsafe(
        `IF NOT EXISTS (SELECT 1 FROM [dbo].[Trial_Card_Fingerprints] WHERE [fingerprint] = @P1)
         INSERT INTO [dbo].[Trial_Card_Fingerprints] ([fingerprint], [user_id]) VALUES (@P1, @P2)`,
        fingerprint,
        userId
      ).catch(() => {});
    }
  }

  // 2. Find VPS Basic Plan (2 vCPU Cores, 2 GB RAM, 120 GB SSD)
  let basicPlan = await prisma.vPSPlan.findFirst({
    where: { planId: 1 },
  });

  if (!basicPlan) {
    basicPlan = await prisma.vPSPlan.findFirst({
      where: { isActive: true },
      orderBy: { monthlyPrice: 'asc' },
    });
  }

  const planId = basicPlan ? basicPlan.planId : 1;
  const planName = basicPlan ? basicPlan.name : 'VPS Basic (2 vCPU, 2 GB RAM)';
  const monthlyPrice = basicPlan ? Number(basicPlan.monthlyPrice) : 4.99;

  // 3. Create 30-Day Free Trial Subscription
  const now = new Date();
  const trialEndsAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  const subscription = await prisma.subscription.create({
    data: {
      userId,
      planId,
      status: 'TRIAL',
      startDate: now,
      nextBillingDate: trialEndsAt,
      endDate: trialEndsAt,
      monthlyPrice,
      currency: 'USD',
      trialWarningSent: false,
    },
  });

  // 4. Automatically Provision the Virtual Machine for the 30-Day Free Trial
  const user = await prisma.user.findUnique({ where: { userId } });
  const safeNamePrefix = user?.fullName
    ? user.fullName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8)
    : 'client';
  const vmRand = Math.floor(100 + Math.random() * 900);
  const vmName = `vps-${safeNamePrefix || 'trial'}-${vmRand}`;

  const host = (await prisma.hyperVHost.findFirst({ where: { status: 'ONLINE' } })) || (await prisma.hyperVHost.findFirst()) || { hostId: 1 };
  const image = (await prisma.oSImage.findFirst({ where: { isActive: true } })) || (await prisma.oSImage.findFirst()) || { imageId: 2 };

  // Allocate IP
  let ipRecord = await prisma.iPPool.findFirst({
    where: { status: 'AVAILABLE' },
  });
  if (!ipRecord) {
    ipRecord = await prisma.iPPool.create({
      data: {
        ipAddress: `172.27.45.${Math.floor(110 + Math.random() * 40)}`,
        subnetMask: '255.255.240.0',
        gateway: '172.27.32.1',
        ipType: 'PUBLIC_IPV4',
        status: 'AVAILABLE',
      },
    });
  }

  const trialVm = await prisma.virtualMachine.create({
    data: {
      userId,
      subscriptionId: subscription.subscriptionId,
      planId,
      imageId: image.imageId,
      hostId: host.hostId,
      vmName,
      hostname: `${vmName}.atc-cloud.net`,
      cpuCores: basicPlan?.cpuCores || 2,
      ramGb: basicPlan?.ramGb || 2,
      storageGb: basicPlan?.storageGb || 120,
      status: 'PROVISIONING',
      provisioningStatus: 'IN_PROGRESS',
      adminUser: 'ubuntu',
      adminPassword: 'AtcSecure2026!',
      startedAt: now,
    },
  });

  if (ipRecord) {
    await prisma.iPPool.update({
      where: { ipId: ipRecord.ipId },
      data: { status: 'ASSIGNED', assignedVmId: trialVm.vmId },
    }).catch(() => {});
  }

  // Trigger real VM creation on Windows Hyper-V Host
  try {
    await hypervService.createVM({
      vmId: trialVm.vmId,
      vmName,
      cpuCores: basicPlan?.cpuCores || 2,
      ramGb: basicPlan?.ramGb || 2,
      storageGb: basicPlan?.storageGb || 120,
      templatePath: image.templatePath || 'D:\\00_Master_Template\\Ubuntu Server 24.04 LTS.vhdx',
      adminUsername: 'ubuntu',
      adminPassword: 'AtcSecure2026!',
    });
  } catch (hvErr) {
    console.error(`[Trial Hyper-V Error] Failed to create physical VM '${vmName}':`, hvErr.message);
    await prisma.virtualMachine.update({
      where: { vmId: trialVm.vmId },
      data: { status: 'FAILED', provisioningStatus: 'FAILED', provisioningError: hvErr.message },
    }).catch(() => {});
    throw new Error(`Failed to provision virtual server on host: ${hvErr.message}`);
  }

  // 5. Generate $0.00 Official Trial Activation Invoice
  const invoiceNumber = `INV-TRIAL-${now.getFullYear()}-${String(subscription.subscriptionId).padStart(4, '0')}`;
  const inv = await prisma.invoice.create({
    data: {
      userId,
      subscriptionId: subscription.subscriptionId,
      invoiceNumber,
      subtotal: 0.00,
      tax: 0.00,
      discount: monthlyPrice,
      total: 0.00,
      currency: 'USD',
      status: 'PAID',
      issueDate: now,
      paidDate: now,
      dueDate: now,
    },
  });

  // 6. Record Initial $0.00 Card/Account Verification Payment
  await prisma.payment.create({
    data: {
      userId,
      invoiceId: inv.invoiceId,
      paymentGateway: 'CARD_TRIAL_VERIFY',
      transactionId: `auth_trial_${Date.now()}_${userId}`,
      amount: 0.00,
      currency: 'USD',
      status: 'COMPLETED',
      paymentDate: now,
    },
  });

  // 7. Log Security & Activity
  await prisma.activityLog.create({
    data: {
      userId,
      vmId: trialVm.vmId,
      action: 'TRIAL_STARTED',
      status: 'SUCCESS',
      details: `30-Day Free Trial started on ${planName}. Provisioned ${vmName} (${basicPlan?.cpuCores || 2} vCPU / ${basicPlan?.ramGb || 2} GB RAM). Zero charge ($0.00). ${detectedBrand} ending in ${last4} stored in encrypted vault.`,
    },
  }).catch(() => {});

  // 8. Send welcome email dispatch
  if (user) {
    sendTrialStartedEmail({
      email: user.email,
      fullName: user.fullName,
      planName,
      trialEndsDate: trialEndsAt,
      cardLast4: last4,
    }).catch((mailErr) => console.warn('[Trial Welcome Email Warning]:', mailErr.message));
  }

  return {
    success: true,
    subscriptionId: subscription.subscriptionId,
    vm: trialVm,
    trialEndsAt,
    daysRemaining: 30,
    planName,
    last4,
    brand: detectedBrand,
  };
}

/**
 * 2. Automated Job: Check Expiring Trials & Auto-Convert / Notify
 * - When ~7 days remaining (around day 23-25): Dispatches rating & trial expiry warning email.
 * - When 30 days are up: Charges user's encrypted card and converts to active subscription.
 */
export async function checkExpiringTrials() {
  const now = new Date();

  try {
    const trialSubs = await prisma.subscription.findMany({
      where: {
        status: 'TRIAL',
      },
      include: {
        user: {
          include: {
            paymentMethods: {
              where: { isDefault: true },
            },
          },
        },
        plan: true,
      },
    });

    for (const sub of trialSubs) {
      if (!sub.user || !sub.user.isActive) continue;

      const endDate = sub.nextBillingDate || sub.endDate;
      if (!endDate) continue;

      const diffMs = new Date(endDate).getTime() - now.getTime();
      const daysRemaining = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

      // CASE A: 7 Days or Less Remaining (Day 23-25 Milestone) -> Send Warning & Service Review Email
      if (daysRemaining <= 7 && daysRemaining > 0 && !sub.trialWarningSent) {
        console.log(`[Trial Engine] User ${sub.user.email} has ${daysRemaining} days remaining in trial. Sending reminder...`);

        try {
          await sendTrialWarningEmail({
            email: sub.user.email,
            fullName: sub.user.fullName,
            daysRemaining,
            trialEndsDate: endDate,
            planName: sub.plan?.name || 'VPS Basic',
            monthlyPrice: Number(sub.monthlyPrice),
          });

          await prisma.subscription.update({
            where: { subscriptionId: sub.subscriptionId },
            data: { trialWarningSent: true },
          });

          await prisma.activityLog.create({
            data: {
              userId: sub.userId,
              action: 'TRIAL_EXPIRATION_WARNING_SENT',
              status: 'INFO',
              details: `Sent trial expiration notice to ${sub.user.email}. ${daysRemaining} days remaining before auto-renewal.`,
            },
          }).catch(() => {});
        } catch (warnErr) {
          console.warn(`[Trial Warning Dispatch Error] for user ${sub.user.email}:`, warnErr.message);
        }
      }

      // CASE B: 30 Days Expired (Trial Ended) -> Auto-charge Card & Convert to Active Subscription
      if (diffMs <= 0) {
        console.log(`[Trial Engine] User ${sub.user.email} trial has completed. Auto-converting to paid subscription...`);

        const defaultCard = sub.user.paymentMethods?.[0];
        const chargeAmount = Number(sub.monthlyPrice || 4.99);

        try {
          // SECURITY: Trial conversion MUST succeed via real Stripe off-session charge.
          // Never fall back to marking an invoice PAID when Stripe fails or no token exists.
          const stripeRef = defaultCard ? decodeStripePaymentMethodRef(defaultCard.encryptedCardNumber) : null;
          if (!defaultCard || !stripeRef?.stripePaymentMethodId || !stripeRef?.stripeCustomerId) {
            throw new Error('No Stripe-tokenized payment method available for trial auto-conversion.');
          }

          const stripeRes = await chargeSavedPaymentMethod({
            amount: chargeAmount,
            currency: 'usd',
            customerId: stripeRef.stripeCustomerId,
            paymentMethodId: stripeRef.stripePaymentMethodId,
            customerEmail: sub.user.email,
            customerName: sub.user.fullName,
            offSession: true,
            metadata: {
              userId: String(sub.userId),
              subscriptionId: String(sub.subscriptionId),
              type: 'TRIAL_AUTO_CONVERSION',
            },
          });

          if (!stripeRes || stripeRes.status !== 'succeeded' || !stripeRes.transactionId) {
            throw new Error(`Stripe trial conversion charge did not succeed (status: ${stripeRes?.status || 'unknown'}).`);
          }

          const txnId = stripeRes.transactionId;

          // 1. Generate Official Paid Invoice
          const invoiceNumber = `INV-${now.getFullYear()}-${String(sub.subscriptionId).padStart(4, '0')}`;
          const invoice = await prisma.invoice.create({
            data: {
              userId: sub.userId,
              subscriptionId: sub.subscriptionId,
              invoiceNumber,
              subtotal: chargeAmount,
              tax: 0.00,
              discount: 0.00,
              total: chargeAmount,
              currency: 'USD',
              status: 'PAID',
              issueDate: now,
              paidDate: now,
              dueDate: now,
            },
          });

          // 2. Record Completed Payment
          await prisma.payment.create({
            data: {
              userId: sub.userId,
              invoiceId: invoice.invoiceId,
              paymentGateway: 'STRIPE_CARD',
              transactionId: txnId,
              amount: chargeAmount,
              currency: 'USD',
              status: 'COMPLETED',
              paymentDate: now,
            },
          });

          // 3. Convert Subscription to ACTIVE and extend billing date by 30 days
          const newRenewalDate = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
          await prisma.subscription.update({
            where: { subscriptionId: sub.subscriptionId },
            data: {
              status: 'ACTIVE',
              startDate: now,
              nextBillingDate: newRenewalDate,
              endDate: newRenewalDate,
              trialConvertedAt: now,
              trialWarningSent: false,
            },
          });

          // 4. Dispatch Email Notifications
          sendTrialConvertedPaidEmail({
            email: sub.user.email,
            fullName: sub.user.fullName,
            invoiceNumber,
            amount: chargeAmount,
            cardLast4: defaultCard?.last4 || '4242',
            nextRenewalDate: newRenewalDate,
            planName: sub.plan?.name || 'VPS Basic',
          }).catch((e) => console.warn('[Conversion Email Warning]:', e.message));

          // 5. Audit Log
          await prisma.activityLog.create({
            data: {
              userId: sub.userId,
              action: 'TRIAL_CONVERTED_TO_PAID',
              status: 'SUCCESS',
              details: `30-day free trial concluded. Converted to paid monthly plan ($${chargeAmount.toFixed(2)} USD). Charged to card •••• ${defaultCard?.last4 || '4242'}.`,
            },
          }).catch(() => {});
        } catch (convErr) {
          console.error(`[Trial Conversion Payment Failed] for user ${sub.user.email}:`, convErr.message);
          // Suspend trial subscription instead of granting free active service
          await prisma.subscription.update({
            where: { subscriptionId: sub.subscriptionId },
            data: { status: 'SUSPENDED', suspendedAt: now },
          }).catch(() => {});
          await prisma.activityLog.create({
            data: {
              userId: sub.userId,
              action: 'TRIAL_CONVERSION_PAYMENT_FAILED',
              status: 'FAILED',
              details: `Trial auto-conversion charge ($${chargeAmount.toFixed(2)} USD) failed and subscription #${sub.subscriptionId} was suspended: ${convErr.message}`,
            },
          }).catch(() => {});
        }
      }
    }
  } catch (err) {
    console.error('[checkExpiringTrials Error]:', err.message);
  }
}

/**
 * 3. Cancel User Trial
 * Shuts down trial VM, cancels subscription, guarantees zero card charges.
 */
export async function cancelUserTrial(userId, subscriptionId) {
  const sub = await prisma.subscription.findFirst({
    where: {
      userId,
      subscriptionId: Number(subscriptionId),
    },
    include: {
      user: true,
      virtualMachines: true,
      plan: true,
    },
  });

  if (!sub) {
    throw new Error('Trial subscription not found.');
  }

  if (sub.status !== 'TRIAL') {
    throw new Error('This subscription is not in an active free trial state.');
  }

  // Cancel subscription
  await prisma.subscription.update({
    where: { subscriptionId: sub.subscriptionId },
    data: {
      status: 'CANCELLED',
      endDate: new Date(),
    },
  });

  // Suspend/Stop associated virtual machines on Hyper-V and in DB
  for (const vm of sub.virtualMachines) {
    try {
      await hypervService.powerAction(vm.vmName, 'stop');
    } catch (_) {}
    await prisma.virtualMachine.update({
      where: { vmId: vm.vmId },
      data: {
        status: 'STOPPED',
      },
    }).catch(() => {});
  }

  // Audit log
  await prisma.activityLog.create({
    data: {
      userId,
      action: 'TRIAL_CANCELLED_BY_USER',
      status: 'SUCCESS',
      details: `User successfully cancelled 30-day free trial for ${sub.plan?.name || 'VPS Basic'}. Zero charges applied to card on file.`,
    },
  }).catch(() => {});

  // Dispatch cancellation confirmation email
  sendTrialCancelledEmail({
    email: sub.user.email,
    fullName: sub.user.fullName,
    planName: sub.plan?.name || 'VPS Basic',
  }).catch((e) => console.warn('[Trial Cancel Email Warning]:', e.message));

  return {
    success: true,
    message: 'Your free trial has been cancelled. Your card on file will not be charged.',
  };
}

/**
 * 4. Background Trial Monitor Worker
 * Runs every 6 hours to check expiring trials and send notifications.
 */
export function startTrialAutomationWorker() {
  console.log('[Trial Engine] Initializing Automated 30-Day Free Trial Monitor...');
  
  // Run check 15 seconds after server start
  setTimeout(() => {
    checkExpiringTrials();
  }, 15000);

  // Run periodic check every 6 hours
  setInterval(() => {
    checkExpiringTrials();
  }, 6 * 60 * 60 * 1000);
}

export default {
  setupUserTrial,
  checkExpiringTrials,
  cancelUserTrial,
  startTrialAutomationWorker,
};
