// ==============================================================================
// Service: services/billingLifecycleEmailService.js
// Purpose: All 11 Automated Billing Lifecycle Email Templates with ATC Branding,
//          UTC + US Central Timestamps, Signed Short-Lived Payment Links,
//          Terms of Contract Link, and Itemized PDF Attachments.
// ==============================================================================

import { transporterBilling } from './emailService.js';
import { formatBillingTimestamps } from '../lib/billingPenaltyEngine.js';

const FROM_BILLING = `"Analytical Technical Consulting" <${process.env.SMTP_BILLING_USER || 'billing@atechconsult.com'}>`;
const ATC_LOGO_URL = 'https://www.atechconsult.com/ATC_Logo.png';
const TERMS_URL = 'https://www.atechconsult.com/Terms&Conditions';

function renderLayout({ badgeText, badgeColor = '#2563eb', title, greeting, bodyHtml, ctaLabel, ctaUrl, footerNote }) {
  return `
<!doctype html>
<html>
<body style="margin:0;padding:0;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:28px 12px;">
    <tr>
      <td align="center">
        <table width="620" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="background:#eef3f9;border-top:4px solid #2563eb;border-bottom:1px solid #dbe4f0;padding:18px 26px;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <table cellpadding="0" cellspacing="0">
                      <tr>
                        <td style="vertical-align:middle;padding-right:12px;">
                          <img src="${ATC_LOGO_URL}" alt="Analytical Technical Consulting" height="38" style="display:block;" />
                        </td>
                        <td style="vertical-align:middle;">
                          <div style="font-size:15px;font-weight:700;color:#0f172a;line-height:1.2;">Analytical Technical Consulting</div>
                          <div style="font-size:11px;color:#475569;margin-top:2px;">ATC Cloud Infrastructure &amp; Billing</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;background:${badgeColor};color:#ffffff;font-size:10.5px;font-weight:700;padding:5px 10px;border-radius:999px;letter-spacing:0.4px;white-space:nowrap;">
                      ${badgeText}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h2 style="margin:0 0 12px;font-size:20px;color:#0f172a;">${title}</h2>
              <p style="margin:0 0 16px;font-size:14px;color:#334155;">Hello ${greeting || 'Valued Customer'},</p>
              <div style="font-size:14px;line-height:1.65;color:#334155;">${bodyHtml}</div>
              ${
                ctaUrl && ctaLabel
                  ? `<div style="margin:24px 0 8px;">
                       <a href="${ctaUrl}" style="display:inline-block;background:${badgeColor};color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:12px 22px;border-radius:8px;">
                         ${ctaLabel}
                       </a>
                     </div>`
                  : ''
              }
              ${
                footerNote
                  ? `<p style="margin:18px 0 0;font-size:12px;color:#64748b;background:#f8fafc;padding:12px;border-radius:8px;border:1px solid #e2e8f0;">${footerNote}</p>`
                  : ''
              }
            </td>
          </tr>
          <tr>
            <td style="background:#f1f5f9;padding:16px 28px;font-size:11px;color:#64748b;line-height:1.6;">
              <strong>Analytical Technical Consulting (ATC Cloud)</strong> · Illinois, United States<br/>
              Billing Desk: <a href="mailto:billing@atechconsult.com" style="color:#2563eb;">billing@atechconsult.com</a> ·
              Link to Terms of Contract: <a href="${TERMS_URL}" style="color:#2563eb;">${TERMS_URL}</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderLedgerBox({ previousBalance = 0, newCharge = 0, subtotal = 0, penalty = 0, totalDue = 0 }) {
  return `
    <table width="100%" cellpadding="8" cellspacing="0" style="margin:16px 0;border:1px solid #e2e8f0;border-radius:8px;border-collapse:collapse;font-size:13px;">
      ${Number(previousBalance) > 0 ? `<tr style="border-bottom:1px solid #e2e8f0;"><td style="color:#64748b;">Previous Outstanding Balance</td><td align="right" style="font-weight:600;">$${Number(previousBalance).toFixed(2)}</td></tr>` : ''}
      ${Number(newCharge) > 0 ? `<tr style="border-bottom:1px solid #e2e8f0;"><td style="color:#64748b;">Renewal Cycle Charge (30 Days)</td><td align="right" style="font-weight:600;">$${Number(newCharge).toFixed(2)}</td></tr>` : ''}
      ${Number(subtotal) > 0 ? `<tr style="border-bottom:1px solid #e2e8f0;"><td style="color:#334155;font-weight:600;">Subtotal</td><td align="right" style="font-weight:600;">$${Number(subtotal).toFixed(2)}</td></tr>` : ''}
      ${Number(penalty) > 0 ? `<tr style="border-bottom:1px solid #e2e8f0;"><td style="color:#b91c1c;">Late Payment Penalty (10%)</td><td align="right" style="color:#b91c1c;font-weight:700;">+$${Number(penalty).toFixed(2)}</td></tr>` : ''}
      <tr style="background:#2e528f;color:#ffffff;"><td style="font-weight:700;">Total Amount Due (USD)</td><td align="right" style="font-weight:700;font-size:15px;">$${Number(totalDue).toFixed(2)}</td></tr>
    </table>`;
}

export const LIFECYCLE_TEMPLATES = {
  RENEWAL_REMINDER(p) {
    const ren = formatBillingTimestamps(p.renewalAt);
    return {
      subject: `Upcoming Renewal Notice: ${p.planName} renews on ${ren.utc}`,
      html: renderLayout({
        badgeText: 'RENEWAL REMINDER · DAY 23',
        badgeColor: '#2563eb',
        title: 'Your VPS Subscription Renews in 7 Days',
        greeting: p.customerName,
        bodyHtml: `
          <p>This is an automated reminder that your <strong>${p.planName}</strong> subscription (VPS #${p.vpsId}) is scheduled to auto-renew in 7 days.</p>
          <ul>
            <li><strong>Amount:</strong> $${Number(p.amount).toFixed(2)} USD</li>
            <li><strong>Exact Renewal Time (UTC):</strong> ${ren.utc}</li>
            <li><strong>US Central Time:</strong> ${ren.usCentral}</li>
            <li><strong>Saved Payment Method:</strong> ${p.cardSummary || 'Default saved card on file'}</li>
          </ul>
          <p>No action is needed if your card on file is up to date. You may update your payment method at any time prior to renewal.</p>`,
        ctaLabel: 'Manage Payment Method',
        ctaUrl: p.actionUrl,
        footerNote: 'Auto-renew is enabled. Your card will be charged at the exact UTC timestamp shown above.',
      }),
    };
  },

  PAYMENT_SUCCESS(p) {
    const nextRen = formatBillingTimestamps(p.nextRenewalAt);
    return {
      subject: `Payment Receipt — Invoice #${p.invoiceNumber} Paid ($${Number(p.amount).toFixed(2)})`,
      html: renderLayout({
        badgeText: 'PAYMENT SUCCEEDED',
        badgeColor: '#059669',
        title: 'Automatic Renewal Payment Confirmed',
        greeting: p.customerName,
        bodyHtml: `
          <p>Thank you! Your automatic renewal payment of <strong>$${Number(p.amount).toFixed(2)} USD</strong> for <strong>${p.planName}</strong> (VPS #${p.vpsId}) succeeded.</p>
          <ul>
            <li><strong>Invoice Number:</strong> #${p.invoiceNumber}</li>
            <li><strong>Next Scheduled Renewal (UTC):</strong> ${nextRen.utc}</li>
            <li><strong>US Central Time:</strong> ${nextRen.usCentral}</li>
          </ul>
          <p>Your itemized PDF receipt is attached to this email and archived in your Billing Portal.</p>`,
        ctaLabel: 'View Billing & Invoices',
        ctaUrl: p.actionUrl,
      }),
    };
  },

  PAYMENT_FAILED(p) {
    const grace = formatBillingTimestamps(p.graceEndsAt);
    return {
      subject: `Action Required: Renewal Payment Failed — 3-Day Grace Period (${p.planName})`,
      html: renderLayout({
        badgeText: 'PAYMENT FAILED · GRACE PERIOD',
        badgeColor: '#d97706',
        title: 'Renewal Payment Failed — Please Pay Within 3 Days',
        greeting: p.customerName,
        bodyHtml: `
          <p>We were unable to process your automatic renewal charge of <strong>$${Number(p.amount).toFixed(2)} USD</strong> for <strong>${p.planName}</strong> (VPS #${p.vpsId}).</p>
          <ul>
            <li><strong>Reason:</strong> ${p.failureReason || 'Payment method declined'}</li>
            <li><strong>Grace Period Ends (UTC):</strong> ${grace.utc} (${grace.usCentral})</li>
          </ul>
          <p><strong>Your account and VMs remain fully active with ZERO penalty during the 3-day grace window.</strong> We will automatically retry on Days 31 and 32. If unpaid after the grace deadline, VMs will be powered off and a 10% late penalty will apply.</p>`,
        ctaLabel: 'Pay Now (No Penalty)',
        ctaUrl: p.actionUrl,
      }),
    };
  },

  OVERDUE_D33(p) {
    const del = formatBillingTimestamps(p.deletionDate);
    return {
      subject: `Service Suspended & 10% Penalty Applied — Invoice #${p.invoiceNumber} ($${Number(p.totalDue).toFixed(2)})`,
      html: renderLayout({
        badgeText: 'SUSPENDED · DAY 33 OVERDUE',
        badgeColor: '#dc2626',
        title: 'Grace Period Expired — VMs Powered Off & 10% Penalty Applied',
        greeting: p.customerName,
        bodyHtml: `
          <p>Your 3-day grace period for <strong>${p.planName}</strong> (VPS #${p.vpsId}) has expired. Your VMs have been <strong>powered OFF</strong> and VPS/storage/API actions are locked until payment is received. Your portal login remains open for billing & invoices.</p>
          ${renderLedgerBox(p)}
          <p style="color:#b91c1c;font-weight:700;">Permanent Deletion Date (Day 90 Policy): ${del.utc} (${del.usCentral})</p>
          <p>Your data is safely preserved (read-locked) until the deletion date above. Your itemized PDF invoice is attached.</p>`,
        ctaLabel: `Pay $${Number(p.totalDue).toFixed(2)} & Restore Service`,
        ctaUrl: p.actionUrl,
      }),
    };
  },

  OVERDUE_D60(p) {
    const del = formatBillingTimestamps(p.deletionDate);
    return {
      subject: `Second Overdue Notice (Day 60) — Invoice #${p.invoiceNumber} ($${Number(p.totalDue).toFixed(2)})`,
      html: renderLayout({
        badgeText: 'OVERDUE · DAY 60',
        badgeColor: '#dc2626',
        title: 'Day 60 Overdue Notice — New Cycle & 10% Compounding Penalty',
        greeting: p.customerName,
        bodyHtml: `
          <p>Your subscribed account for <strong>${p.planName}</strong> (VPS #${p.vpsId}) remains unpaid at Day 60. Per our billing policy, a new 30-day cycle charge and 10% penalty on the total outstanding balance have been applied. Your VMs remain powered OFF.</p>
          ${renderLedgerBox(p)}
          <p style="color:#b91c1c;font-weight:700;">Permanent Deletion Date (Day 90): ${del.utc} (${del.usCentral})</p>
          <p>Itemized PDF invoice is attached.</p>`,
        ctaLabel: `Pay $${Number(p.totalDue).toFixed(2)} Now`,
        ctaUrl: p.actionUrl,
      }),
    };
  },

  DELETION_WARNING_D83(p) {
    const del = formatBillingTimestamps(p.deletionDate);
    return {
      subject: `FINAL WARNING: Permanent VM & Data Deletion in 7 Days (VPS #${p.vpsId})`,
      html: renderLayout({
        badgeText: '7-DAY DELETION WARNING · DAY 83',
        badgeColor: '#991b1b',
        title: 'VMs and All Data Will Be Permanently Deleted in 7 Days',
        greeting: p.customerName,
        bodyHtml: `
          <p style="color:#991b1b;font-weight:700;">VMs and all data for ${p.planName} (VPS #${p.vpsId}) will be PERMANENTLY DELETED in 7 days on ${del.utc} (${del.usCentral}) unless the full outstanding balance is paid.</p>
          ${Number(p.totalDue) > 0 ? renderLedgerBox(p) : `<p>Resubscribe and settle your plan before ${del.utc} to restore access and prevent permanent data loss.</p>`}
          <p><strong>Once permanently deleted at Day 90, data, disks, and backups cannot be recovered under any circumstances.</strong></p>`,
        ctaLabel: Number(p.totalDue) > 0 ? `Pay $${Number(p.totalDue).toFixed(2)} Before Deletion` : 'Resubscribe Before Deletion',
        ctaUrl: p.actionUrl,
      }),
    };
  },

  FINAL_DEFAULTER_D90(p) {
    const del = formatBillingTimestamps(p.deletedAt || new Date());
    return {
      subject: `FINAL NOTICE: Account Marked Defaulter — VMs Permanently Deleted (Invoice #${p.invoiceNumber})`,
      html: renderLayout({
        badgeText: 'TERMINATED / DEFAULTER · DAY 90',
        badgeColor: '#7f1d1d',
        title: 'Day 90 Reached — Permanent Deletion Executed & Account Marked Defaulter',
        greeting: p.customerName,
        bodyHtml: `
          <p>Your account for <strong>${p.planName}</strong> (VPS #${p.vpsId}) remained unpaid through Day 90 (${del.utc} / ${del.usCentral}).</p>
          ${renderLedgerBox(p)}
          <p>Per company policy, all virtual machines, attached storage data, and backups/snapshots have been permanently scheduled/purged${p.dryRun ? ' <em>(DRY-RUN VERIFICATION MODE)</em>' : ''}, and your account status has been marked <strong>TERMINATED / DEFAULTER</strong>.</p>
          <p>Your billing login and invoice history remain accessible. Payment after deletion cannot restore deleted data; a new VPS must be provisioned.</p>`,
        ctaLabel: 'View Final Invoice History',
        ctaUrl: p.actionUrl,
      }),
    };
  },

  SERVICE_ENDING_D23(p) {
    const end = formatBillingTimestamps(p.renewalAt);
    return {
      subject: `Service Ending Notice: ${p.planName} ends on ${end.utc}`,
      html: renderLayout({
        badgeText: 'SERVICE ENDING · PATH B',
        badgeColor: '#475569',
        title: 'Your Unsubscribed VPS Term Ends in 7 Days',
        greeting: p.customerName,
        bodyHtml: `
          <p>Because auto-renew is turned OFF for <strong>${p.planName}</strong> (VPS #${p.vpsId}), no automatic charge will be made.</p>
          <ul>
            <li><strong>Service End Time (UTC):</strong> ${end.utc} (${end.usCentral})</li>
            <li><strong>Data Preservation:</strong> Preserved read-locked for 90 days after term end before permanent deletion.</li>
          </ul>
          <p>Want to keep your server running without interruption? Resubscribe in one click below.</p>`,
        ctaLabel: 'One-Click Resubscribe',
        ctaUrl: p.actionUrl,
      }),
    };
  },

  EXPIRED_D30(p) {
    const del = formatBillingTimestamps(p.deletionDate);
    return {
      subject: `Service Expired — VMs Powered Off (Data Held Until ${del.utc})`,
      html: renderLayout({
        badgeText: 'TERM EXPIRED · PATH B',
        badgeColor: '#475569',
        title: 'Your Paid Term Has Ended — No Charge Was Made',
        greeting: p.customerName,
        bodyHtml: `
          <p>Your paid term for <strong>${p.planName}</strong> (VPS #${p.vpsId}) has ended. No renewal charge and no penalty were created.</p>
          <p>Your VMs have been powered OFF and VPS/storage actions are restricted. Your account login stays active, and your data is preserved until <strong>${del.utc} (${del.usCentral})</strong>, after which it will be permanently deleted.</p>`,
        ctaLabel: 'Resubscribe & Restore Access',
        ctaUrl: p.actionUrl,
      }),
    };
  },

  CANCEL_CONFIRM(p) {
    const del = p.deletionDate ? formatBillingTimestamps(p.deletionDate) : null;
    const owed = Number(p.outstandingBalance || 0);
    return {
      subject: `Subscription Cancellation Confirmed — ${p.planName}`,
      html: renderLayout({
        badgeText: 'CANCELLATION CONFIRMED',
        badgeColor: '#334155',
        title: 'Your Subscription Auto-Renewal Has Been Cancelled',
        greeting: p.customerName,
        bodyHtml: `
          <p>We have confirmed cancellation of auto-renewal for <strong>${p.planName}</strong> (VPS #${p.vpsId}). <strong>No future cycle charges and no new penalties will be created after this cancellation timestamp.</strong></p>
          ${
            owed > 0
              ? `<p style="color:#b91c1c;"><strong>Amount Still Owed:</strong> $${owed.toFixed(2)} USD (previously invoiced balance remains payable). Your VMs remain powered OFF, and your Day 90 permanent deletion date is NOT paused or extended: <strong>${del ? `${del.utc} (${del.usCentral})` : 'Day 90'}</strong>.</p>`
              : `<p>Your service will remain active until the end of the current paid period, with no further charges.</p>`
          }`,
        ctaLabel: owed > 0 ? `Pay Frozen Balance ($${owed.toFixed(2)})` : 'View Subscription Status',
        ctaUrl: p.actionUrl,
      }),
    };
  },

  REACTIVATION_RECEIPT(p) {
    const nextRen = formatBillingTimestamps(p.nextRenewalAt);
    return {
      subject: `Service Restored — Payment Received for Invoice #${p.invoiceNumber}`,
      html: renderLayout({
        badgeText: 'SERVICE RESTORED · PAID',
        badgeColor: '#059669',
        title: 'Full Balance Paid — Your VPS Access Is Restored',
        greeting: p.customerName,
        bodyHtml: `
          <p>We have received your full payment of <strong>$${Number(p.amount).toFixed(2)} USD</strong> for <strong>${p.planName}</strong> (VPS #${p.vpsId}).</p>
          <ul>
            <li><strong>Penalty Cycle:</strong> Closed ($0.00 balance remaining)</li>
            <li><strong>VM & Storage Access:</strong> Restored & unlocked</li>
            <li><strong>Billing Clock Reset:</strong> Day 0 — next renewal on ${nextRen.utc} (${nextRen.usCentral})</li>
          </ul>
          <p>Your official paid PDF receipt is attached.</p>`,
        ctaLabel: 'Open VPS Dashboard',
        ctaUrl: p.actionUrl,
      }),
    };
  },
};

/**
 * Dispatches one of the 11 billing lifecycle emails via billing@atechconsult.com.
 */
export async function sendBillingLifecycleEmail({
  to,
  templateKey,
  params = {},
  pdfAttachment = null, // { filename, buffer }
  skipSmtp = false,
}) {
  const builder = LIFECYCLE_TEMPLATES[templateKey];
  if (!builder) {
    throw new Error(`Unknown billing lifecycle email template: ${templateKey}`);
  }
  const { subject, html } = builder(params);

  if (skipSmtp) {
    return {
      status: 'SENT',
      messageId: `<simulated-${templateKey.toLowerCase()}-${Date.now()}@atechconsult.com>`,
      subject,
    };
  }

  const mailOptions = {
    from: FROM_BILLING,
    to,
    subject,
    html,
    headers: {
      'X-ATC-Billing-Template': templateKey,
    },
    ...(pdfAttachment?.buffer
      ? {
          attachments: [
            {
              filename: pdfAttachment.filename || 'ATC_Invoice.pdf',
              content: pdfAttachment.buffer,
              contentType: 'application/pdf',
            },
          ],
        }
      : {}),
  };

  const info = await transporterBilling.sendMail(mailOptions);
  return {
    status: 'SENT',
    messageId: info?.messageId || null,
    subject,
  };
}
