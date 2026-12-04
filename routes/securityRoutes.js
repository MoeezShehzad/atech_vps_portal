import express from 'express';
import authenticateToken from '../middleware/authMiddleware.js';
import {
  getSecurityOverview,
  getAuditLogs,
  revokeAllSessions,
  getActiveSessions,
  revokeSingleSession,
  getLoginHistory,
} from '../controllers/securityController.js';

const router = express.Router();

// All security routes require user authentication
router.use(authenticateToken);

router.get('/overview', getSecurityOverview);
router.get('/logs', getAuditLogs);
router.post('/revoke-sessions', revokeAllSessions);
router.get('/sessions', getActiveSessions);
router.delete('/sessions/:sessionId', revokeSingleSession);
router.get('/login-history', getLoginHistory);

export default router;
