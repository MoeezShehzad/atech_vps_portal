// ==============================================================================
// Middleware: adminHostGuard.js
// Purpose: Enforces strict 3-surface isolation across:
//   - Customer Portal:      atechconsult.com        (blocks /api/admin & /api/support)
//   - Admin Control Center: admin.atechconsult.com  (allows /api/admin, blocks /api/support)
//   - Support Helpdesk:     support.atechconsult.com (allows /api/support, blocks /api/admin)
// ==============================================================================

function checkConfiguredHost(req, envVarName) {
  const configured = (process.env[envVarName] || '').toLowerCase().trim();
  if (process.env.NODE_ENV !== 'production' || !configured) {
    return true;
  }

  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '');

  const allowedHosts = configured
    .split(',')
    .map((h) => h.trim().toLowerCase().replace(/:\d+$/, ''))
    .filter(Boolean);

  return !rawHost || allowedHosts.includes(rawHost);
}

export function adminHostGuard(req, res, next) {
  const surface = String(req.headers['x-portal-surface'] || '').toLowerCase().trim();

  // Reject any request originating from customer or support surfaces
  if (surface === 'customer' || surface === 'support') {
    return res.status(404).json({
      success: false,
      error: 'Not Found',
    });
  }

  if (!checkConfiguredHost(req, 'ADMIN_HOST')) {
    return res.status(404).json({
      success: false,
      error: 'Not Found',
    });
  }

  return next();
}

export function supportHostGuard(req, res, next) {
  const surface = String(req.headers['x-portal-surface'] || '').toLowerCase().trim();

  // Reject any request originating from customer or admin surfaces
  if (surface === 'customer' || surface === 'admin') {
    return res.status(404).json({
      success: false,
      error: 'Not Found',
    });
  }

  if (!checkConfiguredHost(req, 'SUPPORT_HOST')) {
    return res.status(404).json({
      success: false,
      error: 'Not Found',
    });
  }

  return next();
}

export default adminHostGuard;
