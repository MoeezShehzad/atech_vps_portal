import jwt from 'jsonwebtoken';
import prisma from '../lib/prisma.js';

export const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Extract 'Bearer <TOKEN>'

  if (!token) {
    return res.status(401).json({ message: 'Access token required' });
  }

  const secret = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET; if (!secret) return res.status(500).json({ message: 'Server authentication secret is not configured.' });

  jwt.verify(token, secret, (err, decoded) => {
    if (err) {
      return res.status(401).json({ message: 'Invalid or expired token' });
    }

    // SECURITY: only genuine access tokens may authenticate API requests.
    // Refresh, sudo, password-reset and email-verification tokens are rejected.
    if (!decoded || decoded.typ !== 'access') {
      return res.status(401).json({ message: 'Invalid token type' });
    }

    const rolesArray = Array.isArray(decoded.roles)
      ? decoded.roles
      : decoded.role
      ? [decoded.role]
      : ['Customer'];

    req.user = {
      ...decoded,
      userId: decoded.userId || decoded.id || decoded.sub,
      isImpersonated: decoded.isImpersonated === true,
      roles: rolesArray,
      role: rolesArray.some((r) => String(r).toLowerCase() === 'admin' || String(r).toLowerCase() === 'superuser')
        ? 'Admin'
        : rolesArray[0] || 'Customer',
    };
    next();
  });
};

/**
 * Strict Admin Guard: verifies user's active role directly against database
 * to prevent token spoofing or revoked privileges.
 */
export const requireAdmin = async (req, res, next) => {
  try {
    const userId = Number(req.user?.userId || req.user?.id);
    if (!userId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const user = await prisma.user.findUnique({
      where: { userId },
      include: {
        userRoles: {
          include: { role: true },
        },
      },
    });

    if (!user || !user.isActive) {
      return res.status(403).json({ error: 'Account inactive or suspended' });
    }

    const hasAdminRole = user.userRoles?.some(
      (ur) => ur.role?.roleName?.toLowerCase() === 'admin' || ur.role?.roleName?.toLowerCase() === 'superuser'
    );

    if (!hasAdminRole) {
      return res.status(403).json({ error: 'Access denied: Administrator privileges required.' });
    }

    req.adminUser = user;
    next();
  } catch (error) {
    console.error('requireAdmin error:', error);
    return res.status(500).json({ error: 'Internal privilege verification error' });
  }
};
export const requireStaff = (req, res, next) => {
  const roles = Array.isArray(req.user?.roles) ? req.user.roles : [req.user?.role].filter(Boolean);
  const ok = roles.some((r) => ['admin', 'superadmin', 'super_admin', 'staff', 'support'].includes(String(r).toLowerCase()));
  if (!ok) return res.status(403).json({ message: 'Staff privileges required' });
  next();
};

// ==============================================================================
// SECURITY: Impersonation (ghost-mode) guard.
// Blocks sensitive / irreversible actions when the session is an admin impersonation.
// ==============================================================================
export const blockImpersonation = (req, res, next) => {
  if (req.user?.isImpersonated === true) {
    return res.status(403).json({
      error: 'This action is not available during an impersonation session.',
      code: 'IMPERSONATION_FORBIDDEN',
    });
  }
  return next();
};

// ==============================================================================
// SECURITY: Exact, database-backed role checks (no substring matching, no JWT trust).
// ==============================================================================
export const ADMIN_ROLE_NAMES = Object.freeze(['admin', 'superuser']);
export const PRIVILEGED_ROLE_NAMES = Object.freeze(['admin', 'superuser', 'support_staff']);

export const normalizeRoleName = (name) => String(name || '').trim().toLowerCase();

export async function getDbRoleNames(userId) {
  const id = Number(userId);
  if (!id) return [];
  const user = await prisma.user.findUnique({
    where: { userId: id },
    select: { isActive: true, userRoles: { select: { role: { select: { roleName: true } } } } },
  });
  if (!user || !user.isActive) return [];
  return user.userRoles.map((ur) => normalizeRoleName(ur.role?.roleName)).filter(Boolean);
}

export async function userHasAdminRole(userId) {
  const roles = await getDbRoleNames(userId);
  return roles.some((r) => ADMIN_ROLE_NAMES.includes(r));
}
