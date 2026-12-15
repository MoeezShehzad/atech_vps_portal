/**
 * Shared phone number normalization & duplicate ownership checks
 * Used by authController (check-phone, register) and userController (updateMe).
 */

export const normalizePhoneDigits = (rawPhone) => {
  if (!rawPhone || typeof rawPhone !== 'string') return '';
  let digits = rawPhone.replace(/\D/g, '');
  // Strip international exit prefix '00' (e.g. 00923169755745 -> 923169755745)
  if (digits.startsWith('00') && digits.length > 9) {
    digits = digits.slice(2);
  }
  return digits;
};

export const isValidInternationalPhone = (rawPhone) => {
  const digits = normalizePhoneDigits(rawPhone);
  return digits.length >= 7 && digits.length <= 15;
};

/**
 * Compares two normalized phone numbers so legacy DB values stored without
 * a country code (e.g. "03169755745" or "3169755745" or "555-123-4567")
 * match new international values (e.g. "+92 316 975 5745" or "+1 (555) 123-4567").
 */
export const phonesMatch = (rawA, rawB) => {
  const a = normalizePhoneDigits(rawA);
  const b = normalizePhoneDigits(rawB);
  if (!a || !b || a.length < 7 || b.length < 7) return false;

  // 1. Exact normalized match
  if (a === b) return true;

  // 2. Strip leading trunk '0's (e.g. 03169755745 -> 3169755745, 0501234567 -> 501234567)
  const aNoZero = a.replace(/^0+/, '');
  const bNoZero = b.replace(/^0+/, '');
  if (aNoZero.length >= 7 && aNoZero === bNoZero) return true;

  // 3. One includes country code and the other is the local subscriber number
  //    e.g. "923169755745" endsWith "3169755745" (len >= 9)
  //    or   "15551234567"  endsWith "5551234567" (len >= 9)
  const shorter = aNoZero.length <= bNoZero.length ? aNoZero : bNoZero;
  const longer = aNoZero.length <= bNoZero.length ? bNoZero : aNoZero;
  if (shorter.length >= 9 && longer.length <= shorter.length + 4 && longer.endsWith(shorter)) {
    return true;
  }

  // 4. Both >= 10 digits and share the exact same last 10 subscriber digits
  //    (handles "+92 03169755745" vs "+92 3169755745" or "+1 555..." vs "0555...")
  if (aNoZero.length >= 10 && bNoZero.length >= 10) {
    if (aNoZero.slice(-10) === bNoZero.slice(-10)) return true;
  }

  return false;
};

/**
 * Checks whether any OTHER user in [Users] already owns the same phone number.
 * Matches across formatting differences, missing country codes, and leading zeros.
 *
 * @param {import('@prisma/client').PrismaClient} prisma
 * @param {string} rawPhone
 * @param {number|null} excludeUserId - Optional current user's ID to exclude
 * @returns {Promise<{ exists: boolean, ownerUserId: number | null }>}
 */
export const findDuplicatePhoneOwner = async (prisma, rawPhone, excludeUserId = null) => {
  const digits = normalizePhoneDigits(rawPhone);
  if (!digits || digits.length < 7) {
    return { exists: false, ownerUserId: null };
  }

  let rows;
  if (excludeUserId && !Number.isNaN(Number(excludeUserId))) {
    rows = await prisma.$queryRawUnsafe(
      `SELECT user_id AS userId, phone
       FROM [Users]
       WHERE phone IS NOT NULL
         AND LTRIM(RTRIM(phone)) <> ''
         AND user_id <> @P1`,
      Number(excludeUserId)
    );
  } else {
    rows = await prisma.$queryRawUnsafe(
      `SELECT user_id AS userId, phone
       FROM [Users]
       WHERE phone IS NOT NULL
         AND LTRIM(RTRIM(phone)) <> ''`
    );
  }

  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (phonesMatch(rawPhone, row.phone)) {
        return { exists: true, ownerUserId: Number(row.userId) };
      }
    }
  }

  return { exists: false, ownerUserId: null };
};
