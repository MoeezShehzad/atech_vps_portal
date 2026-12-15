// ==============================================================================
// Routes: vmRoutes.js
// Purpose: API endpoints for VM operations, specs resize, power actions & catalog
// ==============================================================================

import express from 'express';
import authenticateToken, { blockImpersonation } from '../middleware/authMiddleware.js';
import requireActiveVpsAccess from '../middleware/requireActiveVpsAccess.js';
import {
  getUserVMs,
  getPlansAndImages,
  deployVM,
  powerAction,
  reactivateVMInstance,
  previewResize,
  resizeVM,
  destroyVM,
  getVMMetrics,
  getConsoleSession,
  getVMSnapshots,
  createVMSnapshot,
  restoreVMSnapshot,
  deleteVMSnapshot,
  resetVMPassword,
  rebuildVMInstance,
  getVMBackups,
  createVMBackup,
  restoreVMBackup,
  deleteVMBackup,
  toggleVMBackups,
  getVMFirewall,
  addVMFirewallRule,
  deleteVMFirewallRule,
  getVMLogs,
} from '../controllers/vmController.js';

const router = express.Router();

// Public / Authenticated catalog endpoint
router.get('/catalog', getPlansAndImages);

// All subsequent routes require user authentication
router.use(authenticateToken);

// 1. List user VMs
router.get('/', getUserVMs);

// 2. Deploy new VM
router.post('/deploy', requireActiveVpsAccess, deployVM);

// 3. Power management (START, STOP, RESTART, FORCE_STOP)
router.post('/:id/power', requireActiveVpsAccess, powerAction);

// 3b. One-Click Reactivate (90-Day Data Preservation)
router.post('/:id/reactivate', reactivateVMInstance);

// 4. Preview price calculation for resize
router.post('/:id/preview-resize', requireActiveVpsAccess, previewResize);

// 5. Apply hardware specs resize (RAM / vCPU)
router.patch('/:id/resize', requireActiveVpsAccess, resizeVM);

// 6. Terminate & destroy VM
router.delete('/:id', blockImpersonation, destroyVM);

// 7. Live resource telemetry & metrics
router.get('/:id/metrics', getVMMetrics);

// 8. Dynamic Web Console session ticket
router.post('/:vmId/console-session', requireActiveVpsAccess, getConsoleSession);
router.get('/:vmId/console-session', requireActiveVpsAccess, getConsoleSession);

// 9. Checkpoints / Snapshots
router.get('/:id/snapshots', requireActiveVpsAccess, getVMSnapshots);
router.post('/:id/snapshots', requireActiveVpsAccess, createVMSnapshot);
router.post('/:id/snapshots/:snapshotId/restore', requireActiveVpsAccess, restoreVMSnapshot);
router.delete('/:id/snapshots/:snapshotId', requireActiveVpsAccess, deleteVMSnapshot);

// 10. Reset Guest Admin Password
router.post('/:id/reset-password', blockImpersonation, requireActiveVpsAccess, resetVMPassword);

// 11. Rebuild VM instance
router.post('/:id/rebuild', requireActiveVpsAccess, rebuildVMInstance);

// 12. Automated Scheduled Backups ($2/mo add-on)
router.get('/:id/backups', requireActiveVpsAccess, getVMBackups);
router.post('/:id/backups', requireActiveVpsAccess, createVMBackup);
router.post('/:id/backups/:backupId/restore', requireActiveVpsAccess, restoreVMBackup);
router.delete('/:id/backups/:backupId', requireActiveVpsAccess, deleteVMBackup);
router.patch('/:id/toggle-backups', requireActiveVpsAccess, toggleVMBackups);

// 13. Cloud Firewall (Security Groups)
router.get('/:id/firewall', requireActiveVpsAccess, getVMFirewall);
router.post('/:id/firewall/rules', requireActiveVpsAccess, addVMFirewallRule);
router.delete('/:id/firewall/rules/:ruleId', requireActiveVpsAccess, deleteVMFirewallRule);

// 14. Unified VM Activity, Provisioning, Lifecycle & Console Logs
router.get('/:id/logs', getVMLogs);

export default router;
