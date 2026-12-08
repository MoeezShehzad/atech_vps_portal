/**
 * Shared phone number normalization & duplicate ownership checks
 * Used by authController (check-phone, register) and userController (updateMe).
 */

export const normalizePhoneDigits = (rawPhone) => {
  if (!rawPhone || typeof rawPhone !== 'string') return '';
  return rawPhone.replace(/\D/g, '');
};

export const isValidInternationalPhone = (rawPhone) => {
  const digits = normalizePhoneDigits(rawPhone);
  return digits.length >= 7 && digits.length <= 15;
};

/**
 * Checks whether any OTHER user in [Users] already owns the same normalized phone digits.
 * Ignores whitespace, +, -, (, ), and dots when comparing.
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

  const normalizedSqlExpr = `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(ISNULL(phone, ''), '+', ''), ' ', ''), '-', ''), '(', ''), ')', ''), '.', '')`;

  let rows;
  if (excludeUserId && !Number.isNaN(Number(excludeUserId))) {
    rows = await prisma.$queryRawUnsafe(
      `SELECT TOP 1 user_id AS userId
       FROM [Users]
       WHERE phone IS NOT NULL
         AND LTRIM(RTRIM(phone)) <> ''
         AND user_id <> @P1
         AND ${normalizedSqlExpr} = @P2`,
      Number(excludeUserId),
      digits
    );
  } else {
    rows = await prisma.$queryRawUnsafe(
      `SELECT TOP 1 user_id AS userId
       FROM [Users]
       WHERE phone IS NOT NULL
         AND LTRIM(RTRIM(phone)) <> ''
         AND ${normalizedSqlExpr} = @P1`,
      digits
    );
  }

  if (Array.isArray(rows) && rows.length > 0) {
    return { exists: true, ownerUserId: Number(rows[0].userId) };
  }
  return { exists: false, ownerUserId: null };
};
