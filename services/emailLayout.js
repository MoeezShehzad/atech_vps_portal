// ==============================================================================
// emailLayout.js — shared visual layout for every ATC email.
//
// Presentation only: no sending, no data access. It matches the website's
// look (navy hero, gold + brand-blue accent, clean white card) and uses
// table-based markup with inline styles so it renders consistently in Gmail,
// Outlook, Apple Mail and mobile clients.
// ==============================================================================

const APP_URL = process.env.FRONTEND_URL || process.env.BACKEND_URL || 'https://www.atechconsult.com';
const SUPPORT_EMAIL = process.env.SMTP_SUPPORT_USER || 'customer-support@atechconsult.com';
const ATC_LOGO_URL = 'https://www.atechconsult.com/ATC_Logo.png';
const TERMS_URL = 'https://www.atechconsult.com/Terms&Conditions';
const PRIVACY_URL = 'https://www.atechconsult.com/privacy';

/** Brand tokens, also handy for building content blocks. */
export const EMAIL_BRAND = {
  navy: '#0b1a3d',
  navyMid: '#0d2150',
  blue: '#2e75b5',
  blueDark: '#245f96',
  blueTint: '#eef5fc',
  gold: '#f6d407',
  ink: '#0f172a',
  body: '#334155',
  muted: '#64748b',
  line: '#e2e8f0',
  canvas: '#eef2f7',
  soft: '#f6f8fb',
  font: "'Poppins','Segoe UI',-apple-system,BlinkMacSystemFont,Roboto,Helvetica,Arial,sans-serif",
};

function esc(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/** A bulletproof button (a table cell with a background works in Outlook too). */
export function emailButton(text, url, { color = EMAIL_BRAND.blue, textColor = '#ffffff' } = {}) {
  const B = EMAIL_BRAND;
  return `
  <table role="presentation" border="0" cellspacing="0" cellpadding="0" style="margin:0;">
    <tr>
      <td align="center" bgcolor="${color}" style="border-radius:8px;background-color:${color};">
        <a href="${url}" target="_blank" style="display:inline-block;padding:14px 30px;font-family:${B.font};font-size:15px;font-weight:600;line-height:20px;color:${textColor};text-decoration:none;border-radius:8px;">
          ${esc(text)}&nbsp;&rarr;
        </a>
      </td>
    </tr>
  </table>`;
}

/** A light "label: value" summary box, for ticket subjects and similar details. */
export function emailDetailBox(rowsHtml, { accent = EMAIL_BRAND.blue } = {}) {
  const B = EMAIL_BRAND;
  return `
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="margin:22px 0;border-collapse:separate;">
    <tr>
      <td style="background-color:${B.soft};border:1px solid ${B.line};border-left:4px solid ${accent};border-radius:10px;padding:16px 18px;font-family:${B.font};font-size:14px;line-height:1.6;color:${B.body};">
        ${rowsHtml}
      </td>
    </tr>
  </table>`;
}

/**
 * Renders a complete email.
 *
 * @param {object} o
 * @param {string} o.title           Headline (plain text, escaped here)
 * @param {string} [o.subtitle]      Line under the headline (plain text, escaped here)
 * @param {string} o.contentHtml     Body HTML (already safe)
 * @param {string} [o.ctaText]       Button label
 * @param {string} [o.ctaUrl]        Button link
 * @param {string} [o.categoryBadge] Small label in the header, e.g. "Billing"
 * @param {string} [o.footerNote]    Extra line in the footer (HTML allowed, as before)
 * @param {string} [o.preheader]     Inbox preview text; defaults to the subtitle
 * @param {string} [o.accentColor]   Colour of the thin bar under the hero (defaults to gold)
 * @param {string} [o.recipientNote] Optional "sent to …" line in the footer (HTML allowed)
 */
export function renderEmailLayout({
  title,
  subtitle,
  contentHtml = '',
  ctaText,
  ctaUrl,
  categoryBadge,
  footerNote,
  preheader,
  accentColor,
  recipientNote,
}) {
  const B = EMAIL_BRAND;
  const year = new Date().getFullYear();
  const previewText = preheader || subtitle || title || '';
  const accent = accentColor || B.gold;

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${esc(title)}</title>
  <!--[if mso]><style>table,td,a,p,div,span,h1{font-family:Segoe UI,Arial,sans-serif !important;}</style><![endif]-->
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap');
    body { margin:0 !important; padding:0 !important; width:100% !important; -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
    table { border-collapse:collapse; mso-table-lspace:0pt; mso-table-rspace:0pt; }
    img { border:0; outline:none; text-decoration:none; -ms-interpolation-mode:bicubic; }
    a[x-apple-data-detectors] { color:inherit !important; text-decoration:none !important; }
    .atc-content p { margin:0 0 16px 0; }
    @media screen and (max-width:620px) {
      .atc-container { width:100% !important; }
      .atc-px { padding-left:22px !important; padding-right:22px !important; }
      .atc-hero-title { font-size:22px !important; line-height:30px !important; }
      .atc-hide-sm { display:none !important; }
      .atc-block { display:block !important; width:100% !important; }
      .atc-stack { display:block !important; width:100% !important; text-align:left !important; padding:10px 0 0 0 !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:${B.canvas};font-family:${B.font};-webkit-font-smoothing:antialiased;color:${B.body};">
  <!-- inbox preview text -->
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
    ${esc(previewText)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;
  </div>

  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" bgcolor="${B.canvas}" style="background-color:${B.canvas};">
    <tr>
      <td align="center" style="padding:32px 12px 40px 12px;">

        <table role="presentation" class="atc-container" width="600" border="0" cellspacing="0" cellpadding="0" style="width:600px;max-width:600px;">

          <!-- Brand bar -->
          <tr>
            <td class="atc-px" bgcolor="#ffffff" style="background-color:#ffffff;border-radius:14px 14px 0 0;padding:22px 34px;">
              <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0">
                <tr>
                  <td class="atc-block" style="vertical-align:middle;">
                    <table role="presentation" border="0" cellspacing="0" cellpadding="0">
                      <tr>
                        <td style="vertical-align:middle;padding-right:12px;">
                          <img src="${ATC_LOGO_URL}" alt="ATC" width="52" style="display:block;width:52px;height:auto;max-height:38px;" />
                        </td>
                        <td style="vertical-align:middle;font-family:${B.font};">
                          <div style="font-size:15px;font-weight:700;color:${B.navy};line-height:20px;">Analytical Technical Consulting</div>
                          <div style="font-size:11px;font-weight:500;color:${B.muted};line-height:16px;letter-spacing:0.2px;">ATC Cloud &middot; Infrastructure &amp; Hosting</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  ${categoryBadge ? `
                  <td class="atc-stack" align="right" style="vertical-align:middle;padding-left:12px;">
                    <span style="display:inline-block;background-color:${B.blueTint};border-radius:999px;padding:6px 12px;font-family:${B.font};font-size:11px;font-weight:600;color:${B.blueDark};letter-spacing:0.3px;">
                      ${esc(categoryBadge)}
                    </span>
                  </td>` : ''}
                </tr>
              </table>
            </td>
          </tr>

          <!-- Hero -->
          <tr>
            <td class="atc-px" bgcolor="${B.navy}" style="background-color:${B.navy};background-image:linear-gradient(160deg,#0a1633 0%,${B.navyMid} 55%,${B.navy} 100%);padding:38px 34px 36px 34px;">
              <div style="width:28px;height:3px;line-height:3px;font-size:0;background-color:${B.gold};border-radius:2px;margin:0 0 18px 0;">&nbsp;</div>
              <h1 class="atc-hero-title" style="margin:0;font-family:${B.font};font-size:26px;line-height:34px;font-weight:700;color:#ffffff;letter-spacing:-0.3px;">
                ${esc(title)}
              </h1>
              ${subtitle ? `
              <p style="margin:12px 0 0 0;font-family:${B.font};font-size:15px;line-height:24px;color:#c3d3ec;">
                ${esc(subtitle)}
              </p>` : ''}
            </td>
          </tr>

          <!-- Accent bar: the logo's gold into brand blue -->
          <tr>
            <td style="padding:0;font-size:0;line-height:0;">
              <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0">
                <tr>
                  <td width="32%" height="4" bgcolor="${accent}" style="background-color:${accent};height:4px;font-size:0;line-height:0;">&nbsp;</td>
                  <td width="68%" height="4" bgcolor="${B.blue}" style="background-color:${B.blue};height:4px;font-size:0;line-height:0;">&nbsp;</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td class="atc-px atc-content" bgcolor="#ffffff" style="background-color:#ffffff;padding:34px 34px 30px 34px;font-family:${B.font};font-size:15px;line-height:1.7;color:${B.body};">
              ${contentHtml}

              ${ctaText && ctaUrl ? `
              <div style="margin:30px 0 8px 0;">
                ${emailButton(ctaText, ctaUrl)}
              </div>
              <p style="margin:16px 0 0 0;font-size:12px;line-height:18px;color:#94a3b8;">
                Button not working? Copy this link into your browser:<br />
                <a href="${ctaUrl}" style="color:${B.blue};word-break:break-all;text-decoration:underline;">${ctaUrl}</a>
              </p>` : ''}
            </td>
          </tr>

          <!-- Help strip -->
          <tr>
            <td class="atc-px" bgcolor="${B.soft}" style="background-color:${B.soft};border-top:1px solid ${B.line};padding:20px 34px;font-family:${B.font};">
              <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0">
                <tr>
                  <td class="atc-block" style="vertical-align:middle;font-size:13px;line-height:20px;color:${B.body};">
                    <strong style="color:${B.ink};">Need a hand?</strong> Our engineers are one email away.
                  </td>
                  <td class="atc-stack" align="right" style="vertical-align:middle;padding-left:12px;font-size:13px;line-height:20px;white-space:nowrap;">
                    <a href="mailto:${SUPPORT_EMAIL}" style="color:${B.blue};font-weight:600;text-decoration:none;">Contact support</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td class="atc-px" bgcolor="#ffffff" style="background-color:#ffffff;border-top:1px solid ${B.line};border-radius:0 0 14px 14px;padding:24px 34px 28px 34px;font-family:${B.font};font-size:12px;line-height:19px;color:${B.muted};">
              <p style="margin:0 0 12px 0;">
                <a href="${APP_URL}/dashboard" style="color:${B.body};font-weight:600;text-decoration:none;">Dashboard</a>
                 <span style="color:#cbd5e1;">&nbsp;|&nbsp;</span> 
                <a href="${APP_URL}/support" style="color:${B.body};font-weight:600;text-decoration:none;">Support</a>
                 <span style="color:#cbd5e1;">&nbsp;|&nbsp;</span> 
                <a href="${TERMS_URL}" style="color:${B.body};font-weight:600;text-decoration:none;">Terms</a>
                 <span style="color:#cbd5e1;">&nbsp;|&nbsp;</span> 
                <a href="${PRIVACY_URL}" style="color:${B.body};font-weight:600;text-decoration:none;">Privacy</a>
              </p>
              <p style="margin:0 0 6px 0;">
                ${footerNote || 'This is an automated notification regarding your ATC Cloud account.'}
              </p>
              ${recipientNote ? `<p style="margin:0 0 6px 0;">${recipientNote}</p>` : ''}
              <p style="margin:0;color:#94a3b8;">
                &copy; ${year} Analytical Technical Consulting (ATC) &middot; Illinois, United States &middot;
                <a href="mailto:${SUPPORT_EMAIL}" style="color:#94a3b8;text-decoration:underline;">${SUPPORT_EMAIL}</a>
              </p>
            </td>
          </tr>

        </table>

      </td>
    </tr>
  </table>
</body>
</html>`;
}

export default renderEmailLayout;
