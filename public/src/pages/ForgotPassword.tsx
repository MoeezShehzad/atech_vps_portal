import React, { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, AlertCircle, RefreshCw, KeyRound, MailCheck, ShieldCheck } from 'lucide-react';
import OtpInput from '../components/OtpInput';
import AuthShell from '../components/auth/AuthShell';
import { PasswordInput, SubmitButton, PasswordStrength, ConfirmHint } from '../components/auth/AuthControls';
import { passwordProblem } from '../utils/passwordPolicy';

export default function ForgotPassword() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');

  // Step state: 'email' | 'otp' | 'token'
  const [step, setStep] = useState<'email' | 'otp' | 'token'>(token ? 'token' : 'email');

  // Inputs
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSessionToken, setOtpSessionToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Status
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [resetSuccess, setResetSuccess] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);

  // Cooldown timer
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const interval = setInterval(() => setResendCooldown((prev) => prev - 1), 1000);
    return () => clearInterval(interval);
  }, [resendCooldown]);

  // 1. Submit Email to request OTP
  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetEmail = email.trim().toLowerCase();
    if (!targetEmail) return;

    setIsSubmitting(true);
    setErrorMessage('');
    setSuccessMessage('');

    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: targetEmail }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to request password reset code.');
      }
      if (data.sessionToken) {
        setOtpSessionToken(data.sessionToken);
      }
      setStep('otp');
      setResendCooldown(60);
      setSuccessMessage(data.message || 'A 6-digit verification code has been dispatched to your email.');
    } catch (err: unknown) {
      if (err instanceof Error) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Something went wrong. Please try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // 2. Resend OTP handler
  const handleResendOtp = async () => {
    if (resendCooldown > 0 || isSubmitting) return;
    const targetEmail = email.trim().toLowerCase();
    if (!targetEmail) return;

    setIsSubmitting(true);
    setErrorMessage('');
    setSuccessMessage('');

    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: targetEmail }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to resend code.');
      }
      if (data.sessionToken) {
        setOtpSessionToken(data.sessionToken);
      }
      setResendCooldown(60);
      setSuccessMessage('A fresh 6-digit code has been sent to your email.');
    } catch (err: unknown) {
      if (err instanceof Error) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Failed to resend verification code.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // 3. Submit OTP + New Password
  const handleOtpResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');

    if (otpCode.trim().length !== 6) {
      setErrorMessage('Please enter all 6 digits of the verification code.');
      return;
    }

    const pwProblem = passwordProblem(newPassword, { email });
    if (pwProblem) {
      setErrorMessage(pwProblem);
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (otpSessionToken) {
        headers['X-OTP-Session'] = otpSessionToken;
      }
      const res = await fetch('/api/auth/reset-password-otp', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          otp: otpCode.trim(),
          newPassword,
          sessionToken: otpSessionToken || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to reset password.');
      }
      setResetSuccess(true);
    } catch (err: unknown) {
      if (err instanceof Error) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Failed to reset password. Please verify your code and try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // 4. Token-based fallback reset
  const handleTokenResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPassword || !confirmPassword) return;

    const pwProblem = passwordProblem(newPassword, { email });
    if (pwProblem) {
      setErrorMessage(pwProblem);
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage('');

    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to reset password.');
      }
      setResetSuccess(true);
    } catch (err: unknown) {
      if (err instanceof Error) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Failed to reset password. The link may have expired.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const st = (i: number) => ({ 'data-st': '', style: { '--i': i } as React.CSSProperties });
  const pwCtx = { email };
  const errorBox = errorMessage ? (
    <div className="atc-alert" role="alert" key={errorMessage}><AlertCircle size={17} /><b>{errorMessage}</b></div>
  ) : null;
  const backToSignIn = (
    <div className="atc-foot-link">
      <Link to="/login" className="atc-linkbtn"><ArrowLeft size={14} /> Back to sign in</Link>
    </div>
  );
  const newPasswordFields = (base: number) => (
    <>
      <div className="atc-field" {...st(base)}>
        <label className="atc-label" htmlFor="reset-new-password">New password</label>
        <PasswordInput id="reset-new-password" name="new-password" value={newPassword} onChange={setNewPassword} autoComplete="new-password" describedBy="atc-reset-strength" />
        <PasswordStrength id="atc-reset-strength" password={newPassword} ctx={pwCtx} />
      </div>
      <div className={`atc-field${confirmPassword && confirmPassword !== newPassword ? ' is-invalid' : ''}`} {...st(base + 1)}>
        <label className="atc-label" htmlFor="reset-confirm-password">Confirm new password</label>
        <PasswordInput id="reset-confirm-password" name="confirm-password" value={confirmPassword} onChange={setConfirmPassword} autoComplete="new-password" invalid={Boolean(confirmPassword) && confirmPassword !== newPassword} />
        <ConfirmHint password={newPassword} confirm={confirmPassword} />
      </div>
    </>
  );

  return (
    <AuthShell>
      {resetSuccess ? (
        /* ============ Done ============ */
        <div className="atc-view" key="done">
          <div className="atc-icon atc-icon--ok" {...st(0)}><CheckCircle2 size={24} /></div>
          <h1 className="atc-title" {...st(1)}>Password updated</h1>
          <p className="atc-lede" {...st(2)}>Your password has been reset. Sign in with your new password to open the console.</p>
          <div {...st(3)}>
            <Link to="/login" className="atc-submit" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none', color: '#fff' }}>
              Sign in with new password
            </Link>
          </div>
        </div>
      ) : step === 'token' ? (
        /* ============ Reset by emailed link ============ */
        <form className="atc-view" key="token" onSubmit={handleTokenResetSubmit}>
          <div className="atc-icon" {...st(0)}><ShieldCheck size={24} /></div>
          <h1 className="atc-title" {...st(1)}>Set a new password</h1>
          <p className="atc-lede" {...st(2)}>Choose a new password for your account.</p>
          {errorBox}
          {newPasswordFields(3)}
          <div {...st(5)}>
            <SubmitButton loading={isSubmitting} disabled={!newPassword || !confirmPassword} idle="Set new password" busy="Saving password" />
          </div>
          {backToSignIn}
        </form>
      ) : step === 'otp' ? (
        /* ============ Code + new password ============ */
        <form className="atc-view" key="otp" onSubmit={handleOtpResetSubmit}>
          <div className="atc-icon" {...st(0)}><MailCheck size={24} /></div>
          <h1 className="atc-title" {...st(1)}>Check your email</h1>
          <p className="atc-lede" {...st(2)}>Enter the 6-digit code we sent to <b>{email}</b>, then choose a new password.</p>
          {errorBox}
          {successMessage && !errorMessage && (
            <div className="atc-alert atc-alert--ok" role="status" key={successMessage}><CheckCircle2 size={17} /><b>{successMessage}</b></div>
          )}
          <div {...st(3)}>
            <div className="atc-otp-label">
              <span>Verification code</span>
              <button type="button" className="atc-linkbtn" style={{ padding: 0 }} onClick={() => { setStep('email'); setOtpCode(''); setErrorMessage(''); }}>
                Change email
              </button>
            </div>
            <div className="atc-otp">
              <OtpInput
                length={6}
                value={otpCode}
                onChange={(val) => { setOtpCode(val); setErrorMessage(''); }}
                disabled={isSubmitting}
                autoFocus={true}
                hasError={Boolean(errorMessage && otpCode.length < 6)}
              />
            </div>
            <div className="atc-between" style={{ marginTop: -6, marginBottom: 18 }}>
              <span>Valid for 5 minutes</span>
              <button type="button" className="atc-linkbtn" onClick={handleResendOtp} disabled={resendCooldown > 0 || isSubmitting}>
                <RefreshCw size={14} />
                {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
              </button>
            </div>
          </div>
          {newPasswordFields(4)}
          <div {...st(6)}>
            <SubmitButton
              loading={isSubmitting}
              disabled={otpCode.length !== 6 || !newPassword || !confirmPassword}
              idle="Reset password" busy="Resetting password"
            />
          </div>
          {backToSignIn}
        </form>
      ) : (
        /* ============ Ask for the email ============ */
        <form className="atc-view" key="email" onSubmit={handleRequestOtp}>
          <div className="atc-icon" {...st(0)}><KeyRound size={24} /></div>
          <h1 className="atc-title" {...st(1)}>Reset your password</h1>
          <p className="atc-lede" {...st(2)}>Enter your account email and we'll send you a 6-digit code.</p>
          {errorBox}
          <div className="atc-field" {...st(3)}>
            <label className="atc-label" htmlFor="reset-email">Email</label>
            <div className="atc-ctl">
              <input
                id="reset-email" type="email" required className="atc-input" autoComplete="email"
                value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com"
              />
            </div>
          </div>
          <div {...st(4)}>
            <SubmitButton loading={isSubmitting} disabled={!email.trim()} idle="Send code" busy="Sending code" />
          </div>
          {backToSignIn}
        </form>
      )}
    </AuthShell>
  );
}
