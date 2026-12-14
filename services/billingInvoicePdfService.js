// ==============================================================================
// Service: services/billingInvoicePdfService.js
// Purpose: Zero-Dependency Standards-Compliant PDF 1.4 Itemized Invoice Generator
//          Includes base charge, previous balance, 10% penalty, total due,
//          due date, Day-90 deletion date, and Terms of Service policy notice.
// ==============================================================================

import fs from 'fs';
import path from 'path';
import { formatBillingTimestamps } from '../lib/billingPenaltyEngine.js';

const INVOICE_PDF_DIR = path.resolve(
  process.env.BILLING_VPS_LOG_DIR || path.resolve(process.cwd(), 'backend_logs'),
  'invoices'
);

function escapePdfText(str) {
  return String(str ?? '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Generates a clean, valid single-page PDF 1.4 Buffer using standard Helvetica / Helvetica-Bold fonts.
 */
export function buildItemizedInvoicePdfBuffer({
  invoiceNumber,
  status = 'UNPAID',
  issuedAt = new Date(),
  dueAt = new Date(),
  deletionDate = null,
  customerName = 'Valued Customer',
  customerEmail = '',
  planName = 'VPS Plan',
  vpsId = '',
  vmName = '',
  checkpointLabel = '',
  lines = [],
  previousBalance = 0,
  newCharge = 0,
  subtotal = 0,
  penaltyAmount = 0,
  totalDue = 0,
  payUrl = '',
}) {
  const issuedFmt = formatBillingTimestamps(issuedAt);
  const dueFmt = formatBillingTimestamps(dueAt);
  const delFmt = deletionDate ? formatBillingTimestamps(deletionDate) : null;

  const ops = [];
  const text = (x, y, str, size = 10, bold = false, rgb = [0.06, 0.09, 0.16]) => {
    const font = bold ? '/F2' : '/F1';
    ops.push(`BT ${rgb[0]} ${rgb[1]} ${rgb[2]} rg ${font} ${size} Tf ${x} ${y} Td (${escapePdfText(str)}) Tj ET`);
  };
  const rect = (x, y, w, h, rgb) => {
    ops.push(`${rgb[0]} ${rgb[1]} ${rgb[2]} rg ${x} ${y} ${w} ${h} re f`);
  };
  const hline = (x1, x2, y, rgb = [0.85, 0.88, 0.92]) => {
    ops.push(`${rgb[0]} ${rgb[1]} ${rgb[2]} RG 0.7 w ${x1} ${y} m ${x2} ${y} l S`);
  };

  // Top Header Navy Banner (Letter page 612 x 792 pt)
  rect(0, 712, 612, 80, [0.06, 0.12, 0.25]);
  text(40, 756, 'ANALYTICAL TECHNICAL CONSULTING (ATC CLOUD)', 15, true, [1, 1, 1]);
  text(40, 738, 'Illinois, United States  |  billing@atechconsult.com  |  https://www.atechconsult.com', 8.5, false, [0.78, 0.85, 0.95]);
  text(420, 756, `INVOICE #${invoiceNumber}`, 12, true, [1, 1, 1]);
  text(420, 738, `STATUS: ${String(status).toUpperCase()}`, 9.5, true, status === 'PAID' ? [0.4, 0.92, 0.62] : [0.99, 0.75, 0.3]);

  // Billing Metadata Grid
  let y = 684;
  text(40, y, 'BILL TO', 8.5, true, [0.4, 0.46, 0.55]);
  text(320, y, 'INVOICE & SERVICE DETAILS', 8.5, true, [0.4, 0.46, 0.55]);
  y -= 16;
  text(40, y, customerName, 11, true);
  text(320, y, `Plan: ${planName}${vpsId ? ` (VPS #${vpsId})` : ''}`, 9.5, true);
  y -= 14;
  text(40, y, customerEmail, 9.5, false, [0.25, 0.32, 0.42]);
  text(320, y, `Issued: ${issuedFmt.utc}`, 9, false, [0.25, 0.32, 0.42]);
  y -= 14;
  text(40, y, vmName ? `Instance: ${vmName}` : 'Cloud VPS Subscription', 9, false, [0.25, 0.32, 0.42]);
  text(320, y, `US Central: ${issuedFmt.usCentral}`, 9, false, [0.25, 0.32, 0.42]);
  y -= 14;
  text(40, y, checkpointLabel ? `Billing Milestone: ${checkpointLabel}` : 'Automated Billing Cycle', 9, false, [0.25, 0.32, 0.42]);
  text(320, y, `Due Date: ${dueFmt.utc}`, 9, true, [0.1, 0.15, 0.25]);

  if (delFmt) {
    y -= 18;
    rect(40, y - 6, 532, 22, [0.99, 0.93, 0.93]);
    text(
      48,
      y + 1,
      `PERMANENT DATA DELETION DATE (DAY 90 POLICY): ${delFmt.utc} (${delFmt.usCentral})`,
      8.5,
      true,
      [0.75, 0.12, 0.16]
    );
  }

  // Line Items Table Header
  y -= 30;
  rect(40, y - 6, 532, 22, [0.94, 0.96, 0.98]);
  text(48, y + 1, 'DESCRIPTION', 9, true, [0.2, 0.27, 0.36]);
  text(490, y + 1, 'AMOUNT (USD)', 9, true, [0.2, 0.27, 0.36]);
  y -= 24;

  const resolvedLines =
    lines.length > 0
      ? lines
      : [
          ...(Number(previousBalance) > 0
            ? [{ description: 'Previous Outstanding Balance', amount: Number(previousBalance) }]
            : []),
          ...(Number(newCharge) > 0
            ? [{ description: `VPS Renewal Cycle Charge — ${planName} (30 Days)`, amount: Number(newCharge) }]
            : []),
          ...(Number(penaltyAmount) > 0
            ? [{ description: 'Late Payment Penalty (10% on Total Outstanding per Terms)', amount: Number(penaltyAmount) }]
            : []),
        ];

  for (const item of resolvedLines) {
    const desc = String(item.description || '').slice(0, 74);
    const amt = `$${Number(item.amount || 0).toFixed(2)}`;
    text(48, y, desc, 9.5, false);
    text(508, y, amt, 9.5, true);
    hline(40, 572, y - 7);
    y -= 22;
  }

  // Summary Totals Box
  y -= 10;
  text(350, y, 'Previous Balance:', 9.5, false, [0.35, 0.42, 0.5]);
  text(508, y, `$${Number(previousBalance).toFixed(2)}`, 9.5, false);
  y -= 16;
  text(350, y, 'New Cycle Charge:', 9.5, false, [0.35, 0.42, 0.5]);
  text(508, y, `$${Number(newCharge).toFixed(2)}`, 9.5, false);
  y -= 16;
  text(350, y, 'Subtotal:', 9.5, true, [0.2, 0.27, 0.36]);
  text(508, y, `$${Number(subtotal).toFixed(2)}`, 9.5, true);
  y -= 16;
  text(350, y, 'Late Payment Penalty (10%):', 9.5, false, [0.75, 0.12, 0.16]);
  text(508, y, `$${Number(penaltyAmount).toFixed(2)}`, 9.5, true, [0.75, 0.12, 0.16]);
  y -= 24;

  rect(340, y - 8, 232, 26, [0.06, 0.12, 0.25]);
  text(350, y + 1, 'TOTAL DUE (USD):', 10.5, true, [1, 1, 1]);
  text(500, y + 1, `$${Number(totalDue).toFixed(2)}`, 11, true, [1, 1, 1]);

  // Policy & Terms Footer
  y -= 44;
  hline(40, 572, y + 12);
  text(40, y, 'BILLING, PENALTY & DAY-90 DELETION POLICY NOTICE', 8.5, true, [0.15, 0.2, 0.3]);
  y -= 14;
  text(40, y, '1. Subscribed accounts receive a 3-day penalty-free grace window after renewal (Day 30 to Day 33).', 8, false, [0.35, 0.42, 0.5]);
  y -= 12;
  text(40, y, '2. At Day 33, unpaid VMs are powered off and a 10% compounding penalty applies at Day 33, Day 60, and Day 90.', 8, false, [0.35, 0.42, 0.5]);
  y -= 12;
  text(40, y, '3. Company Policy: All VMs, block storage, and snapshots are PERMANENTLY DELETED at Day 90 regardless of state.', 8, false, [0.35, 0.42, 0.5]);
  y -= 12;
  text(40, y, '4. Data cannot be recovered after Day 90 deletion. Full Terms: https://www.atechconsult.com/Terms&Conditions', 8, false, [0.35, 0.42, 0.5]);
  if (payUrl) {
    y -= 14;
    text(40, y, `Secure Billing Portal: ${String(payUrl).slice(0, 88)}`, 8, true, [0.1, 0.36, 0.78]);
  }

  const streamContent = ops.join('\n');
  const streamLen = Buffer.byteLength(streamContent, 'utf8');

  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >> endobj\n',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj\n',
    `6 0 obj << /Length ${streamLen} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

/**
 * Generates and persists the itemized PDF invoice to provider-side storage.
 */
export function generateAndStoreInvoicePdf(invoiceParams) {
  const buffer = buildItemizedInvoicePdfBuffer(invoiceParams);
  fs.mkdirSync(INVOICE_PDF_DIR, { recursive: true });
  const safeName = String(invoiceParams.invoiceNumber || `INV-${Date.now()}`).replace(/[^A-Za-z0-9_-]/g, '_');
  const filePath = path.join(INVOICE_PDF_DIR, `${safeName}.pdf`);
  fs.writeFileSync(filePath, buffer);
  return { buffer, filePath, filename: `${safeName}.pdf` };
}
