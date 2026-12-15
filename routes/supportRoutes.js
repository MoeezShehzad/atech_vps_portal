// ==============================================================================
// Routes: supportRoutes.js
// Purpose: Dedicated Support Helpdesk API (support.atechconsult.com)
//          Protected by supportHostGuard + JWT + requireStaff (Support_Staff or Admin)
// ==============================================================================

import express from 'express';
import { authenticateToken, requireStaff } from '../middleware/auth.js';
import {
  getAdminTickets,
  getAdminTicketDetails,
  replyAdminTicket,
} from '../controllers/adminController.js';

const router = express.Router();

router.use(authenticateToken);
router.use(requireStaff);

router.get('/tickets', getAdminTickets);
router.get('/tickets/:ticketId', getAdminTicketDetails);
router.post('/tickets/:ticketId/reply', replyAdminTicket);

export default router;
