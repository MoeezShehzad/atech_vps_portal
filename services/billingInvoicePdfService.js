// ==============================================================================
// Service: services/billingInvoicePdfService.js
// Purpose: Zero-Dependency Standards-Compliant PDF 1.4 Itemized Invoice Generator
//          - Embeds real ATC_Logo.png (RGBA -> RGB + Alpha SMask FlateDecode XObject)
//          - Clean soft-slate header with ATC Blue accent (matches BillingAndInvoices.tsx)
//          - Strictly right-aligned metadata & amounts (zero text overlap)
//          - Shows original subscribed package + hardware specs, previous balance,
//            base renewal charge, 10% penalty, total due, due date & Day-90 date.
// ==============================================================================

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { formatBillingTimestamps } from '../lib/billingPenaltyEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const INVOICE_PDF_DIR = path.resolve(
  process.env.BILLING_VPS_LOG_DIR || path.resolve(process.cwd(), 'backend_logs'),
  'invoices'
);

const LOGO_CANDIDATE_PATHS = [
  path.resolve(__dirname, '..', 'public', 'public', 'ATC_Logo.png'),
  path.resolve(__dirname, '..', 'public', 'src', 'assets', 'ATC_Logo.png'),
  path.resolve(__dirname, '..', 'public', 'dist', 'ATC_Logo.png'),
  path.resolve(process.cwd(), 'public', 'public', 'ATC_Logo.png'),
  path.resolve(process.cwd(), 'public', 'src', 'assets', 'ATC_Logo.png'),
];

let cachedLogoData = undefined;

/**
 * Pure Node.js PNG (8-bit RGBA / RGB) decoder for embedding ATC_Logo.png
 * directly into PDF 1.4 without external native dependencies.
 */
function loadAtcLogoForPdf() {
  if (cachedLogoData !== undefined) return cachedLogoData;

  const logoPath = LOGO_CANDIDATE_PATHS.find((p) => fs.existsSync(p));
  if (!logoPath) {
    cachedLogoData = null;
    return null;
  }

  try {
    const buf = fs.readFileSync(logoPath);
    // Verify PNG signature
    if (buf.length < 33 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      cachedLogoData = null;
      return null;
    }

    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const bitDepth = buf[24];
    const colorType = buf[25]; // 6 = RGBA, 2 = RGB
    if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
      cachedLogoData = null;
      return null;
    }

    const bpp = colorType === 6 ? 4 : 3;
    const stride = width * bpp;

    // Collect all IDAT chunks
    const idatParts = [];
    let offset = 8;
    while (offset + 8 <= buf.length) {
      const len = buf.readUInt32BE(offset);
      const type = buf.toString('ascii', offset + 4, offset + 8);
      if (type === 'IDAT') {
        idatParts.push(buf.subarray(offset + 8, offset + 8 + len));
      } else if (type === 'IEND') {
        break;
      }
      offset += 12 + len;
    }

    const raw = zlib.inflateSync(Buffer.concat(idatParts));
    const recon = Buffer.alloc(height * stride);

    const paeth = (a, b, c) => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      if (pa <= pb && pa <= pc) return a;
      if (pb <= pc) return b;
      return c;
    };

    for (let y = 0; y < height; y++) {
      const rowStart = y * (stride + 1);
      const filter = raw[rowStart];
      const outStart = y * stride;
      for (let x = 0; x < stride; x++) {
        const val = raw[rowStart + 1 + x];
        const a = x >= bpp ? recon[outStart + x - bpp] : 0;
        const b = y > 0 ? recon[outStart - stride + x] : 0;
        const c = y > 0 && x >= bpp ? recon[outStart - stride + x - bpp] : 0;
        let rec = val;
        if (filter === 1) rec = (val + a) & 0xff;
        else if (filter === 2) rec = (val + b) & 0xff;
        else if (filter === 3) rec = (val + ((a + b) >> 1)) & 0xff;
        else if (filter === 4) rec = (val + paeth(a, b, c)) & 0xff;
        recon[outStart + x] = rec;
      }
    }

    const rgb = Buffer.alloc(width * height * 3);
    const alpha = colorType === 6 ? Buffer.alloc(width * height) : null;

    for (let i = 0, p = 0, q = 0; i < width * height; i++) {
      rgb[p++] = recon[q++];
      rgb[p++] = recon[q++];
      rgb[p++] = recon[q++];
      if (alpha) alpha[i] = recon[q++];
    }

    cachedLogoData = {
      width,
      height,
      rgbCompressed: zlib.deflateSync(rgb),
      alphaCompressed: alpha ? zlib.deflateSync(alpha) : null,
    };
    return cachedLogoData;
  } catch (err) {
    console.warn('[BillingInvoicePDF] Could not decode ATC_Logo.png:', err.message);
    cachedLogoData = null;
    return null;
  }
}

function escapePdfText(str) {
  return String(str ?? '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Estimates Helvetica text width in points for clean right-alignment inside Letter page (612pt).
 */
function estimateTextWidth(str, fontSize = 10, bold = false) {
  let units = 0;
  for (const ch of String(str ?? '')) {
    if ('ilI.,:;!| '.includes(ch)) units += 0.28;
    else if ('fjrt()[]'.includes(ch)) units += 0.34;
    else if ('mwMW@#%'.includes(ch)) units += 0.84;
    else if (/[A-Z0-9$]/.test(ch)) units += 0.62;
    else units += 0.52;
  }
  return units * fontSize * (bold ? 1.05 : 1.0);
}

/**
 * Generates a polished, publication-grade PDF 1.4 Buffer with embedded ATC Logo,
 * soft light-slate header, ATC Blue accents, zero text overlap, and original subscribed package.
 */
export function buildItemizedInvoicePdfBuffer({
  invoiceNumber,
  status = 'UNPAID',
  issuedAt = new Date(),
  dueAt = new Date(),
  deletionDate = null,
  customerName = 'Valued Customer',
  customerEmail = '',
  planName = 'VPS Basic',
  planSpecs = '',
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
  const logo = loadAtcLogoForPdf();

  // Original sleek dark-navy corporate header & total bar palette
  const C = {
    headerBg: [0.06, 0.12, 0.25],     // Original dark navy header #0f1f40
    headerSub: [0.78, 0.85, 0.95],    // Crisp light slate text on navy
    headerAccent: [0.58, 0.77, 0.99], // Sky blue invoice # on navy
    accentBlue: [0.15, 0.39, 0.92],   // ATC Brand Blue #2563eb
    totalBar: [0.06, 0.12, 0.25],     // Original dark navy total bar #0f1f40
    darkSlate: [0.12, 0.16, 0.23],    // Primary readable text #1e293b
    mutedSlate: [0.39, 0.45, 0.55],   // Secondary text #64748b
    cardBg: [0.97, 0.98, 0.99],       // Subtle card background #f8fafc
    border: [0.85, 0.89, 0.94],       // Crisp hairline border #d9e3f0
    tableHead: [0.93, 0.95, 0.98],    // Table header tint #edf2fa
    roseBg: [0.99, 0.94, 0.94],       // Soft rose alert bg #fef0f0
    roseText: [0.75, 0.13, 0.17],     // Crisp alert red #bf212b
    emeraldBg: [0.86, 0.98, 0.91],    // Soft paid pill #dcfce7
    emeraldText: [0.09, 0.45, 0.24],  // Crisp paid green #16733d
    amberBg: [0.99, 0.95, 0.82],      // Soft unpaid pill #fef3c7
    amberText: [0.68, 0.36, 0.04],    // Crisp unpaid amber #ad5c0a
  };

  const ops = [];
  const text = (x, y, str, size = 10, bold = false, rgb = C.darkSlate) => {
    const font = bold ? '/F2' : '/F1';
    ops.push(`BT ${rgb[0]} ${rgb[1]} ${rgb[2]} rg ${font} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${escapePdfText(str)}) Tj ET`);
  };
  const textRight = (rightX, y, str, size = 10, bold = false, rgb = C.darkSlate) => {
    const w = estimateTextWidth(str, size, bold);
    text(Math.max(40, rightX - w), y, str, size, bold, rgb);
  };
  const fillRect = (x, y, w, h, rgb) => {
    ops.push(`${rgb[0]} ${rgb[1]} ${rgb[2]} rg ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
  };
  const strokeRect = (x, y, w, h, rgb = C.border, lw = 0.7) => {
    ops.push(`${rgb[0]} ${rgb[1]} ${rgb[2]} RG ${lw} w ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`);
  };
  const hline = (x1, x2, y, rgb = C.border, lw = 0.7) => {
    ops.push(`${rgb[0]} ${rgb[1]} ${rgb[2]} RG ${lw} w ${x1.toFixed(1)} ${y.toFixed(1)} m ${x2.toFixed(1)} ${y.toFixed(1)} l S`);
  };

  // --------------------------------------------------------------------------
  // 1. TOP HEADER (Original dark navy banner + crisp white tile for ATC Logo)
  // --------------------------------------------------------------------------
  fillRect(0, 694, 612, 98, C.headerBg);

  let brandTextX = 40;
  if (logo) {
    const logoH = 40;
    const logoW = Math.min(74, (logo.width / logo.height) * logoH);
    // Crisp white backing tile so the dark-blue ATC Logo pops cleanly on navy
    fillRect(36, 718, logoW + 8, logoH + 8, [1, 1, 1]);
    ops.push(`q ${logoW.toFixed(1)} 0 0 ${logoH.toFixed(1)} 40 722 cm /Im1 Do Q`);
    brandTextX = 36 + logoW + 18;
  }

  text(brandTextX, 750, 'Analytical Technical Consulting', 13.5, true, [1, 1, 1]);
  text(brandTextX, 735, 'ATC Cloud Infrastructure & Enterprise VPS', 8.5, false, C.headerSub);
  text(brandTextX, 722, 'Illinois, United States  |  billing@atechconsult.com', 8, false, C.headerSub);

  // Right-aligned Invoice Number & Status Badge (strictly inside x = 572 — zero overlap!)
  const upperStatus = String(status || 'UNPAID').toUpperCase();
  const displayInvNo = String(invoiceNumber || '').length > 26
    ? `#${String(invoiceNumber).slice(0, 26)}`
    : `#${invoiceNumber}`;
  textRight(572, 754, 'INVOICE', 16, true, [1, 1, 1]);
  textRight(572, 738, displayInvNo, 9, true, C.headerAccent);

  const badgeLabel =
    upperStatus === 'PAID'
      ? 'PAID IN FULL'
      : upperStatus === 'DEFAULTER_FINAL'
      ? 'FINAL · DEFAULTER'
      : upperStatus === 'OVERDUE'
      ? 'OVERDUE'
      : upperStatus;
  const badgeBg =
    upperStatus === 'PAID'
      ? C.emeraldBg
      : upperStatus === 'UNPAID'
      ? C.amberBg
      : C.roseBg;
  const badgeFg =
    upperStatus === 'PAID'
      ? C.emeraldText
      : upperStatus === 'UNPAID'
      ? C.amberText
      : C.roseText;

  const pillW = Math.max(76, estimateTextWidth(badgeLabel, 8, true) + 18);
  const pillX = 572 - pillW;
  fillRect(pillX, 712, pillW, 17, badgeBg);
  text(pillX + 9, 717.5, badgeLabel, 8, true, badgeFg);

  // --------------------------------------------------------------------------
  // 2. SIDE-BY-SIDE INFO CARDS (Billed To + Original Subscribed Package)
  // --------------------------------------------------------------------------
  const cardTop = 678;
  const cardH = 82;
  const cardY = cardTop - cardH;

  // Left card: Billed To
  fillRect(40, cardY, 256, cardH, C.cardBg);
  strokeRect(40, cardY, 256, cardH, C.border);
  text(52, cardTop - 16, 'BILLED TO', 8, true, C.mutedSlate);
  text(52, cardTop - 32, String(customerName || 'Valued Customer').slice(0, 34), 11, true, C.darkSlate);
  text(52, cardTop - 46, String(customerEmail || '').slice(0, 38), 8.5, false, C.mutedSlate);
  text(52, cardTop - 59, vmName ? `Instance: ${String(vmName).slice(0, 30)}` : 'Cloud VPS Instance', 8.5, false, C.mutedSlate);
  text(52, cardTop - 72, checkpointLabel ? `Billing Event: ${String(checkpointLabel).replace(/_/g, ' ')}` : 'Automated Billing Cycle', 8, false, C.mutedSlate);

  // Right card: Original Subscribed Package & Timestamps
  fillRect(310, cardY, 262, cardH, C.cardBg);
  strokeRect(310, cardY, 262, cardH, C.border);
  text(322, cardTop - 16, 'SUBSCRIBED PACKAGE & DATES', 8, true, C.mutedSlate);
  text(322, cardTop - 32, `${planName}${vpsId ? ` (VPS #${vpsId})` : ''}`.slice(0, 36), 10.5, true, C.accentBlue);
  text(322, cardTop - 45, (planSpecs || 'Dedicated SSD Cloud Virtual Server').slice(0, 42), 8, false, C.darkSlate);
  text(322, cardTop - 58, `Issued: ${issuedFmt.usCentral}`, 8, false, C.mutedSlate);
  text(322, cardTop - 71, `Due: ${dueFmt.utc}`, 8, true, C.darkSlate);

  let y = cardY - 18;

  // Optional Day-90 Permanent Deletion Banner
  if (delFmt) {
    fillRect(40, y - 14, 532, 22, C.roseBg);
    strokeRect(40, y - 14, 532, 22, [0.95, 0.72, 0.72], 0.8);
    text(
      50,
      y - 6,
      `PERMANENT DATA DELETION DATE (DAY 90 POLICY): ${delFmt.utc}  (${delFmt.usCentral})`,
      8,
      true,
      C.roseText
    );
    y -= 30;
  } else {
    y -= 6;
  }

  // --------------------------------------------------------------------------
  // 3. ITEMIZED CHARGES TABLE
  // --------------------------------------------------------------------------
  fillRect(40, y - 16, 532, 22, C.tableHead);
  hline(40, 572, y - 16, C.border, 0.8);
  text(50, y - 8.5, 'SERVICE / ITEM DESCRIPTION', 8.5, true, C.mutedSlate);
  textRight(562, y - 8.5, 'AMOUNT (USD)', 8.5, true, C.mutedSlate);
  y -= 34;

  const resolvedLines =
    lines.length > 0
      ? lines
      : [
          ...(Number(previousBalance) > 0
            ? [{ description: 'Previous Outstanding Balance Carried Forward', amount: Number(previousBalance) }]
            : []),
          ...(Number(newCharge) > 0
            ? [{
                description: `${planName}${planSpecs ? ` (${planSpecs})` : ''} - 30-Day Renewal`,
                amount: Number(newCharge),
              }]
            : []),
          ...(Number(penaltyAmount) > 0
            ? [{ description: 'Late Payment Fee (10% Flat Monthly Fee — Non-Compounding)', amount: Number(penaltyAmount) }]
            : []),
        ];

  for (const item of resolvedLines) {
    const desc = String(item.description || '').slice(0, 74);
    const amt = `$${Number(item.amount || 0).toFixed(2)}`;
    text(50, y, desc, 9.5, false, C.darkSlate);
    textRight(562, y, amt, 9.5, true, C.darkSlate);
    hline(40, 572, y - 8, C.border, 0.5);
    y -= 24;
  }

  // --------------------------------------------------------------------------
  // 4. SUMMARY TOTALS BOX (Soft medium-blue Total bar, clean right alignment)
  // --------------------------------------------------------------------------
  y -= 8;
  text(350, y, 'Previous Balance:', 9.5, false, C.mutedSlate);
  textRight(562, y, `$${Number(previousBalance).toFixed(2)}`, 9.5, false, C.darkSlate);
  y -= 17;

  text(350, y, 'New Cycle Charge:', 9.5, false, C.mutedSlate);
  textRight(562, y, `$${Number(newCharge).toFixed(2)}`, 9.5, false, C.darkSlate);
  y -= 17;

  text(350, y, 'Subtotal:', 9.5, true, C.darkSlate);
  textRight(562, y, `$${Number(subtotal).toFixed(2)}`, 9.5, true, C.darkSlate);
  y -= 17;

  text(350, y, 'Late Payment Fee (10% Flat):', 9.5, false, Number(penaltyAmount) > 0 ? C.roseText : C.mutedSlate);
  textRight(562, y, `$${Number(penaltyAmount).toFixed(2)}`, 9.5, true, Number(penaltyAmount) > 0 ? C.roseText : C.darkSlate);
  y -= 26;

  fillRect(340, y - 8, 232, 28, C.totalBar);
  text(352, y + 2, upperStatus === 'PAID' ? 'TOTAL PAID (USD):' : 'TOTAL DUE (USD):', 10, true, [1, 1, 1]);
  textRight(562, y + 2, `$${Number(totalDue).toFixed(2)}`, 11.5, true, [1, 1, 1]);

  // --------------------------------------------------------------------------
  // 5. POLICY & TERMS OF CONTRACT FOOTER
  // --------------------------------------------------------------------------
  const footerY = Math.min(y - 44, 148);
  hline(40, 572, footerY + 14, C.border, 0.8);
  text(40, footerY, 'BILLING, LATE FEE & DAY-90 RETENTION POLICY NOTICE', 8.5, true, C.accentBlue);
  text(40, footerY - 14, '1. Automatic renewal is attempted up to 3 times (every 6 hours) while VMs stay online with $0 late fee.', 8, false, C.mutedSlate);
  text(40, footerY - 26, '2. If all 3 attempts fail, VMs are paused and a flat 10% non-compounding monthly late fee applies at Day 30, 60, and 90.', 8, false, C.mutedSlate);
  text(40, footerY - 38, '3. Retention Policy: Paused VMs, block storage, and snapshots are safely held until Day 90, then permanently removed.', 8, false, C.mutedSlate);
  text(40, footerY - 50, '4. Data cannot be recovered after Day 90 removal. Terms of Contract: https://www.atechconsult.com/Terms&Conditions', 8, false, C.mutedSlate);
  if (payUrl) {
    text(40, footerY - 64, `Billing Portal: ${String(payUrl).slice(0, 86)}`, 8, true, C.accentBlue);
  }

  // --------------------------------------------------------------------------
  // 6. ASSEMBLE BINARY-SAFE PDF 1.4 BUFFER WITH EMBEDDED IMAGE XOBJECTS
  // --------------------------------------------------------------------------
  const streamBuf = Buffer.from(ops.join('\n'), 'utf8');
  const objects = [];

  const xObjRes = logo ? '/XObject << /Im1 7 0 R >>' : '';
  objects.push(Buffer.from('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n', 'utf8'));
  objects.push(Buffer.from('2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n', 'utf8'));
  objects.push(
    Buffer.from(
      `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> ${xObjRes} >> /Contents 6 0 R >> endobj\n`,
      'utf8'
    )
  );
  objects.push(Buffer.from('4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n', 'utf8'));
  objects.push(Buffer.from('5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj\n', 'utf8'));
  objects.push(
    Buffer.concat([
      Buffer.from(`6 0 obj << /Length ${streamBuf.length} >>\nstream\n`, 'utf8'),
      streamBuf,
      Buffer.from('\nendstream\nendobj\n', 'utf8'),
    ])
  );

  if (logo) {
    const smaskRef = logo.alphaCompressed ? '/SMask 8 0 R' : '';
    objects.push(
      Buffer.concat([
        Buffer.from(
          `7 0 obj << /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode ${smaskRef} /Length ${logo.rgbCompressed.length} >>\nstream\n`,
          'utf8'
        ),
        logo.rgbCompressed,
        Buffer.from('\nendstream\nendobj\n', 'utf8'),
      ])
    );
    if (logo.alphaCompressed) {
      objects.push(
        Buffer.concat([
          Buffer.from(
            `8 0 obj << /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${logo.alphaCompressed.length} >>\nstream\n`,
            'utf8'
          ),
          logo.alphaCompressed,
          Buffer.from('\nendstream\nendobj\n', 'utf8'),
        ])
      );
    }
  }

  const headerBuf = Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'utf8');
  const chunks = [headerBuf];
  let byteOffset = headerBuf.length;
  const offsets = [0];

  for (const objBuf of objects) {
    offsets.push(byteOffset);
    chunks.push(objBuf);
    byteOffset += objBuf.length;
  }

  const xrefOffset = byteOffset;
  let xrefStr = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xrefStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xrefStr += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefStr, 'utf8'));

  return Buffer.concat(chunks);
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
