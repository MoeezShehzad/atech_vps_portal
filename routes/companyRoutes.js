import express from 'express';
import { authenticateToken, blockImpersonation } from '../middleware/auth.js';
import { handleLogoUpload } from '../middleware/uploadMiddleware.js';
import {
  getCompanyProfile,
  updateCompanyProfile,
  uploadCompanyLogo,
  deleteCompanyLogo,
  getCompanyMembers,
  inviteCompanyMember,
  updateMemberRole,
  removeCompanyMember,
  getMyOrganizations,
  getInviteDetails,
  acceptCompanyInvite,
  activateInvitedUser,
  getCompanyAuditLogs,
  exportCompanyAuditCsv,
} from '../controllers/companyController.js';

const router = express.Router();

// Public invitation token inspection route
router.get('/invite/:token', getInviteDetails);

// Public invitation account activation route (new user registers and activates via invite)
router.post('/invite/activate', activateInvitedUser);

// All following company routes require authenticated user session
router.use(authenticateToken);

// Accept invitation (for existing/logged-in users)
router.post('/invite/accept', acceptCompanyInvite);

router.get('/my-organizations', getMyOrganizations);
router.get('/profile', getCompanyProfile);
router.patch('/profile', updateCompanyProfile);
router.post('/logo', handleLogoUpload, uploadCompanyLogo);
router.delete('/logo', deleteCompanyLogo);
router.get('/members', getCompanyMembers);
router.post('/members/invite', inviteCompanyMember);
router.patch('/members/:memberId/role', blockImpersonation, updateMemberRole);
router.delete('/members/:memberId', removeCompanyMember);
router.get('/audit-logs', getCompanyAuditLogs);
router.get('/audit-logs/export', exportCompanyAuditCsv);

export default router;
