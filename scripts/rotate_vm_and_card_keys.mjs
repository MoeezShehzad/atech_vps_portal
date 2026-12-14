// ==============================================================================
// Script: scripts/rotate_vm_and_card_keys.mjs
// Purpose: Zero-downtime 1-shot re-encryption of:
//          1) [VirtualMachines].admin_password ($enc$gcm$v1$...) -> NEW_VM_ENCRYPTION_SECRET
//          2) [User_Payment_Methods].encrypted_card_number (stripe_pm:...) -> NEW_PAYMENT_ENCRYPTION_KEY
//          3) Wipes any legacy [User_Payment_Methods].encrypted_cvc to '' (PCI-DSS Req 3.3)
//
// Usage:
//   OLD_SECRET="super_secret_atech_vps_key_2026" \
//   NEW_VM_ENCRYPTION_SECRET="<64-char-hex>" \
//   NEW_PAYMENT_ENCRYPTION_KEY="<64-char-hex>" \
//   node scripts/rotate_vm_and_card_keys.mjs --dry-run
//
//   (Remove --dry-run to apply changes)
// ==============================================================================

import dotenv from 'dotenv';
dotenv.config();

import crypto from 'crypto';
import prisma from '../lib/prisma.js';

const DRY_RUN = process.argv.includes('--dry-run');
const OLD_SECRET = process.env.OLD_SECRET || '';
const NEW_VM_SECRET = process.env.NEW_VM_ENCRYPTION_SECRET || process.env.VM_ENCRYPTION_SECRET || '';
const NEW_PAY_SECRET = process.env.NEW_PAYMENT_ENCRYPTION_KEY || process.env.PAYMENT_ENCRYPTION_KEY || '';

if (!OLD_SECRET || !NEW_VM_SECRET || !NEW_PAY_SECRET) {
  console.error('ERROR: OLD_SECRET, NEW_VM_ENCRYPTION_SECRET, and NEW_PAYMENT_ENCRYPTION_KEY are required.');
  process.exit(1);
}
if (OLD_SECRET === NEW_VM_SECRET || OLD_SECRET === NEW_PAY_SECRET) {
  console.error('ERROR: New secrets must be different from OLD_SECRET.');
  process.exit(1);
}

// --- AES-256-GCM helpers (matches services/cryptoService.js) ---
const GCM_PREFIX = '$enc$gcm$v1$';
function gcmKey(seed) {
  return crypto.createHash('sha256').update(seed).digest();
}
function decryptGcm(str, seed) {
  if (!str || !String(str).startsWith(GCM_PREFIX)) return null;
  const parts = String(str).slice(GCM_PREFIX.length).split('$');
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, encHex] = parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', gcmKey(seed), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  let out = decipher.update(encHex, 'hex', 'utf8');
  out += decipher.final('utf8');
  return out;
}
function encryptGcm(plain, seed) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', gcmKey(seed), iv);
  let enc = cipher.update(String(plain), 'utf8', 'hex');
  enc += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  return `${GCM_PREFIX}${iv.toString('hex')}$${tag}$${enc}`;
}

// --- AES-256-CBC helpers (matches services/stripeService.js) ---
function cbcKey(seed) {
  return crypto.createHash('sha256').update(seed).digest();
}
function decryptCbc(ciphertext, seed) {
  const parts = String(ciphertext || '').split(':');
  if (parts.length !== 2) return null;
  const iv = Buffer.from(parts[0], 'hex');
  const decipher = crypto.createDecipheriv('aes-256-cbc', cbcKey(seed), iv);
  let out = decipher.update(parts[1], 'hex', 'utf8');
  out += decipher.final('utf8');
  return out;
}
function encryptCbc(plain, seed) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', cbcKey(seed), iv);
  let enc = cipher.update(String(plain), 'utf8', 'hex');
  enc += cipher.final('hex');
  return `${iv.toString('hex')}:${enc}`;
}

async function main() {
  console.log(`\n=== Key Rotation (${DRY_RUN ? 'DRY-RUN — NO DB WRITES' : 'LIVE COMMIT'}) ===\n`);

  // 1. Re-encrypt VirtualMachines.admin_password
  const vms = await prisma.virtualMachine.findMany({
    select: { vmId: true, vmName: true, adminPassword: true },
  });

  let vmRotated = 0;
  let vmAlreadyNew = 0;
  let vmSkipped = 0;

  for (const vm of vms) {
    if (!vm.adminPassword || !vm.adminPassword.startsWith(GCM_PREFIX)) {
      vmSkipped++;
      continue;
    }
    // Check if already encrypted with NEW_VM_SECRET
    try {
      const checkNew = decryptGcm(vm.adminPassword, NEW_VM_SECRET);
      if (checkNew !== null) {
        vmAlreadyNew++;
        continue;
      }
    } catch {
      // Expected if still using OLD_SECRET
    }

    try {
      const plain = decryptGcm(vm.adminPassword, OLD_SECRET);
      if (plain === null) {
        vmSkipped++;
        continue;
      }
      const reEncrypted = encryptGcm(plain, NEW_VM_SECRET);
      if (!DRY_RUN) {
        await prisma.virtualMachine.update({
          where: { vmId: vm.vmId },
          data: { adminPassword: reEncrypted },
        });
      }
      vmRotated++;
      console.log(`  ✓ VM #${vm.vmId} (${vm.vmName}): password re-encrypted`);
    } catch (err) {
      console.warn(`  ! VM #${vm.vmId} (${vm.vmName}): could not decrypt with OLD_SECRET (${err.message})`);
    }
  }

  // 2. Re-encrypt User_Payment_Methods Stripe tokens & wipe legacy raw CVC
  const methods = await prisma.userPaymentMethod.findMany();
  let pmRotated = 0;
  let pmAlreadyNew = 0;
  let cvcWiped = 0;

  for (const pm of methods) {
    let nextEncrypted = pm.encryptedCardNumber;
    if (pm.encryptedCardNumber && pm.encryptedCardNumber.includes(':')) {
      let alreadyNew = false;
      try {
        const testNew = decryptCbc(pm.encryptedCardNumber, NEW_PAY_SECRET);
        if (testNew && testNew.startsWith('stripe_pm:')) alreadyNew = true;
      } catch {
        // Still encrypted with OLD_SECRET
      }

      if (alreadyNew) {
        pmAlreadyNew++;
      } else {
        try {
          const plain = decryptCbc(pm.encryptedCardNumber, OLD_SECRET);
          if (plain && plain.startsWith('stripe_pm:')) {
            nextEncrypted = encryptCbc(plain, NEW_PAY_SECRET);
            pmRotated++;
            console.log(`  ✓ PaymentMethod #${pm.methodId} (userId=${pm.userId}): Stripe token re-encrypted`);
          }
        } catch (err) {
          console.warn(`  ! PaymentMethod #${pm.methodId}: skipped (${err.message})`);
        }
      }
    }

    const needsCvcWipe = Boolean(pm.encryptedCvc && pm.encryptedCvc.length > 0);
    if (needsCvcWipe) cvcWiped++;

    if (!DRY_RUN && (nextEncrypted !== pm.encryptedCardNumber || needsCvcWipe)) {
      await prisma.userPaymentMethod.update({
        where: { methodId: pm.methodId },
        data: {
          encryptedCardNumber: nextEncrypted,
          encryptedCvc: '',
        },
      });
    }
  }

  console.log('\n=== SUMMARY ===');
  console.log({ DRY_RUN, vmRotated, vmAlreadyNew, vmSkipped, pmRotated, pmAlreadyNew, cvcWiped });
  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error('ROTATION ERROR:', err);
  await prisma.$disconnect();
  process.exit(1);
});
