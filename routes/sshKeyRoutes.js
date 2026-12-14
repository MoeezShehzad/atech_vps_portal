import express from 'express';
import authenticateToken from '../middleware/authMiddleware.js';
import requireActiveVpsAccess from '../middleware/requireActiveVpsAccess.js';
import {
  getSSHKeys,
  addSSHKey,
  deleteSSHKey,
  generateSSHKeyPair,
} from '../controllers/sshKeyController.js';

const router = express.Router();

router.use(authenticateToken);

router.get('/', getSSHKeys);
router.post('/', requireActiveVpsAccess, addSSHKey);
router.delete('/:keyId', requireActiveVpsAccess, deleteSSHKey);
router.post('/generate', requireActiveVpsAccess, generateSSHKeyPair);

export default router;
