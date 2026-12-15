import express from 'express';
import { 
  checkEmailAvailability,
  checkPhoneAvailability,
  register, 
  login, 
  getProfile, 
  refreshTokenHandler, 
  logoutHandler,
  googleAuth,
  googleAuthCallback,
  verifyEmailHandler,
  resendVerificationHandler,
  forgotPasswordHandler,
  resetPasswordHandler,
  sendOtpHandler,
  verifyOtpHandler,
  resetPasswordOtpHandler,
  requestSudoOtpHandler,
  verifySudoOtpHandler,
  securityActionHandler,
} from '../controllers/authController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';

const router = express.Router();

// --- PUBLIC AUTHENTICATION ROUTES ---
router.post('/check-email', checkEmailAvailability);
router.post('/check-phone', checkPhoneAvailability);
router.post('/register', register);
router.post('/login', login);
router.post('/resend-verification', resendVerificationHandler);
router.post('/forgot-password', forgotPasswordHandler);
router.post('/reset-password', resetPasswordHandler);
router.get('/security-action', securityActionHandler);

// --- OTP AUTHENTICATION & VERIFICATION ROUTES ---
router.post('/send-otp', sendOtpHandler);
router.post('/verify-otp', verifyOtpHandler);
router.post('/resend-otp', sendOtpHandler);
router.post('/reset-password-otp', resetPasswordOtpHandler);

// --- PRIVILEGED STEP-UP (SUDO) AUTHENTICATION ROUTES ---
router.post('/sudo/request-otp', authenticateToken, requestSudoOtpHandler);
router.post('/sudo/verify-otp', authenticateToken, verifySudoOtpHandler);

// --- SESSION MANAGEMENT ROUTES ---
router.post('/refresh', refreshTokenHandler);
router.post('/refresh-token', refreshTokenHandler); // Alias for compatibility
router.post('/logout', logoutHandler);

// --- GOOGLE OAUTH ROUTES ---
router.get('/google', googleAuth);
router.get('/google/callback', googleAuthCallback);

// --- PROTECTED USER ROUTES ---
router.get('/me', authenticateToken, getProfile);
router.get('/verify-email', verifyEmailHandler);

export default router;
