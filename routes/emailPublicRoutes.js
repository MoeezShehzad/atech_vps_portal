// ==============================================================================
// Routes: emailPublicRoutes.js
// Purpose: Public (no login) email endpoints
//   GET  /api/email/unsubscribe  -> confirmation page (link in email footer)
//   POST /api/email/unsubscribe  -> performs unsubscribe. Also handles RFC 8058
//                                   one-click requests sent by Gmail / Yahoo /
//                                   Outlook ("List-Unsubscribe=One-Click").
// Links are HMAC-signed per address so nobody can unsubscribe someone else.
// ==============================================================================

import express from 'express';
import prisma from '../lib/prisma.js';
import {
  addSuppression,
  decodeUnsubscribeEmail,
  verifyUnsubscribeToken,
} from '../services/safeBroadcastService.js';
import { escapeHtml } from '../services/emailService.js';

const router = express.Router();
router.use(express.urlencoded({ extended: false, limit: '10kb' }));

function page(title, bodyHtml, status = 200) {
  return {
    status,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)} — ATC Cloud</title>
<style>
  body{margin:0;background:#f1f5f9;font-family:Segoe UI,Arial,sans-serif;color:#0f172a;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
  .card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;max-width:460px;width:100%;padding:32px;box-shadow:0 1px 3px rgba(15,23,42,.06)}
  h1{font-size:20px;margin:0 0 8px} p{font-size:14px;line-height:1.6;color:#475569;margin:0 0 16px}
  .email{font-family:Consolas,monospace;background:#f1f5f9;padding:2px 6px;border-radius:6px;color:#0f172a}
  button{background:#2563eb;color:#fff;border:0;border-radius:10px;padding:11px 18px;font-size:14px;font-weight:600;cursor:pointer}
  button:hover{background:#1d4ed8} .muted{font-size:12px;color:#94a3b8;margin-top:20px}
</style></head><body><div class="card">${bodyHtml}<p class="muted">ATC Cloud · Analytical Technical Consulting</p></div></body></html>`,
  };
}

function readParams(req) {
  const e = req.query.e || req.body?.e;
  const t = req.query.t || req.body?.t;
  const email = decodeUnsubscribeEmail(e);
  const valid = email && verifyUnsubscribeToken(email, t);
  return { e, t, email, valid };
}

router.get('/unsubscribe', (req, res) => {
  const { e, t, email, valid } = readParams(req);
  if (!valid) {
    const p = page('Invalid link', `<h1>This link is not valid</h1><p>The unsubscribe link is incomplete or has been altered. Please use the link from the latest email, or contact customer-support@atechconsult.com.</p>`, 400);
    return res.status(p.status).type('html').send(p.html);
  }
  const p = page(
    'Unsubscribe',
    `<h1>Unsubscribe from announcements?</h1>
     <p>You will stop receiving ATC Cloud announcement emails at <span class="email">${escapeHtml(email)}</span>.
     Important account emails such as invoices, security alerts and password resets will still be sent.</p>
     <form method="POST" action="/api/email/unsubscribe">
       <input type="hidden" name="e" value="${escapeHtml(String(e))}">
       <input type="hidden" name="t" value="${escapeHtml(String(t))}">
       <input type="hidden" name="confirm" value="1">
       <button type="submit">Unsubscribe</button>
     </form>`
  );
  return res.type('html').send(p.html);
});

router.post('/unsubscribe', async (req, res) => {
  const { email, valid } = readParams(req);
  const oneClick = String(req.body?.['List-Unsubscribe'] || '') === 'One-Click';
  if (!valid) {
    if (oneClick) return res.status(400).send('Invalid unsubscribe token');
    const p = page('Invalid link', `<h1>This link is not valid</h1><p>Please use the link from the latest email.</p>`, 400);
    return res.status(p.status).type('html').send(p.html);
  }
  try {
    let userId = null;
    try {
      const u = await prisma.user.findUnique({ where: { email }, select: { userId: true } });
      userId = u?.userId || null;
    } catch (_) {}
    await addSuppression({
      email,
      reason: 'UNSUBSCRIBED',
      source: oneClick ? 'ONE_CLICK_HEADER' : 'EMAIL_LINK',
      userId,
      createdBy: email,
    });
    if (oneClick) return res.status(200).send('Unsubscribed');
    const p = page(
      'Unsubscribed',
      `<h1>You're unsubscribed</h1><p><span class="email">${escapeHtml(email)}</span> will no longer receive ATC Cloud announcement emails. If this was a mistake, contact customer-support@atechconsult.com and we'll restore them.</p>`
    );
    return res.type('html').send(p.html);
  } catch (err) {
    console.error('[Unsubscribe] error:', err.message);
    if (oneClick) return res.status(500).send('Error');
    const p = page('Something went wrong', `<h1>Something went wrong</h1><p>Please try again in a moment.</p>`, 500);
    return res.status(p.status).type('html').send(p.html);
  }
});

export default router;
