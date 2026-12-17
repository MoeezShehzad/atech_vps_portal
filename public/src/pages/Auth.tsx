import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { ArrowLeft, AlertCircle, CheckCircle2, RefreshCw, ChevronDown, MailCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiCall, setAccessToken, API_BASE_URL } from '../services/api';
import OtpInput from '../components/OtpInput';
import AuthShell from '../components/auth/AuthShell';
import {
  GoogleIcon, Tick, PasswordInput, SubmitButton, PasswordStrength, ConfirmHint, CountryPicker, AuthPhoneInput,
} from '../components/auth/AuthControls';
import { validateFormattedPhone, parseInternationalPhone, getPhoneFormatRule, type CountryOption } from '../components/ModernFormControls';
import { passwordProblem } from '../utils/passwordPolicy';

interface AuthProps {
  initialMode?: 'login' | 'signup';
}

type AccountType = 'individual' | 'company' | 'developer' | 'student';

const ACCOUNT_TYPES: { value: AccountType; label: string }[] = [
  { value: 'individual', label: 'Individual' },
  { value: 'company', label: 'Business' },
  { value: 'developer', label: 'Developer' },
  { value: 'student', label: 'Student' },
];

const COMPANY_SIZES = [
  { value: '1', label: 'Just me' },
  { value: '2-9', label: '2 to 9 people' },
  { value: '10-49', label: '10 to 49 people' },
  { value: '50-249', label: '50 to 249 people' },
  { value: '250-999', label: '250 to 999 people' },
  { value: '1000+', label: '1,000 or more' },
];

const isTouch = () => typeof window !== 'undefined' && 'ontouchstart' in window;

export default function Auth({ initialMode }: AuthProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { login, isAuthenticated, user } = useAuth();

  const routeMode = location.pathname.includes('signup') ? 'signup' : 'login';
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode || routeMode);
  const [pulseKey, setPulseKey] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);

  // Sync mode when browser back/forward buttons are used
  useEffect(() => {
    if (location.pathname.includes('signup')) {
      setMode('signup');
    } else if (location.pathname.includes('login')) {
      setMode('login');
    }
  }, [location.pathname]);

  useEffect(() => {
    const onPop = () => setMode(window.location.pathname.includes('signup') ? 'signup' : 'login');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    document.title = (mode === 'signup' ? 'Create account' : 'Sign in') + ' | ATC Cloud';
  }, [mode]);

  const searchParams = new URLSearchParams(location.search);
  const emailParam = searchParams.get('email') || '';
  const inviteParam = searchParams.get('invite') || '';
  const redirectParam = searchParams.get('redirect') || searchParams.get('returnTo');

  // If already authenticated, redirect smoothly
  useEffect(() => {
    if (isAuthenticated && user) {
      if (inviteParam) {
        navigate(`/invite?token=${inviteParam}`);
      } else {
        const dest = redirectParam || '/dashboard';
        navigate(dest, { replace: true });
      }
    }
  }, [isAuthenticated, user, inviteParam, redirectParam, navigate]);
  const locState = location.state as {
    from?: { pathname: string };
    returnTo?: string;
    selectedPlan?: unknown;
    config?: unknown;
  } | null;
  const from = redirectParam || locState?.returnTo || locState?.from?.pathname || '/dashboard';
  const forwardState = locState?.selectedPlan
    ? { selectedPlan: locState.selectedPlan, config: locState.config }
    : undefined;
  const googleUrl = `${API_BASE_URL}/auth/google?returnTo=${encodeURIComponent(from)}`;

  // -------------------------------------------------------------
  // Sign In States
  // -------------------------------------------------------------
  const [loginEmail, setLoginEmail] = useState(emailParam);
  const [loginPassword, setLoginPassword] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState('');

  // -------------------------------------------------------------
  // Sign Up States
  // -------------------------------------------------------------
  const [fullName, setFullName] = useState('');
  const [accountType, setAccountType] = useState<AccountType>('individual');
  const [companyName, setCompanyName] = useState('');
  const [companySize, setCompanySize] = useState('10-49');
  const [signupEmail, setSignupEmail] = useState(emailParam);
  const [signupPassword, setSignupPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneStatus, setPhoneStatus] = useState<'idle' | 'available' | 'taken' | 'invalid'>('idle');
  const [phoneError, setPhoneError] = useState('');
  const [isCheckingPhone, setIsCheckingPhone] = useState(false);
  const [agreeTerms, setAgreeTerms] = useState(false);
  const [signupLoading, setSignupLoading] = useState(false);
  const [signupError, setSignupError] = useState('');
  const [verificationSent, setVerificationSent] = useState(false);
  const [targetOtpEmail, setTargetOtpEmail] = useState('');
  const [otpSessionToken, setOtpSessionToken] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpError, setOtpError] = useState('');
  const [otpSuccess, setOtpSuccess] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);

  // Geo Countries list from MS SQL table
  const [countriesList, setCountriesList] = useState<CountryOption[]>([]);
  const [selectedCountryCode, setSelectedCountryCode] = useState('US');
  const [loadingGeo, setLoadingGeo] = useState<boolean>(true);

  // Fetch live countries on mount
  useEffect(() => {
    let isMounted = true;
    async function loadLiveCountries() {
      try {
        setLoadingGeo(true);
        const res = await apiCall('/geo/countries');
        if (res && res.countries && res.countries.length > 0 && isMounted) {
          setCountriesList(res.countries);
          const defaultC = res.countries.find((c: CountryOption) => c.code === 'US') || res.countries[0];
          setSelectedCountryCode(defaultC.code);
        }
      } catch (err) {
        console.warn('[Live Geo Error] Failed to load countries:', err);
      } finally {
        if (isMounted) setLoadingGeo(false);
      }
    }
    loadLiveCountries();
    return () => { isMounted = false; };
  }, []);

  // Cooldown timer for resending verification email
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => setResendCooldown((prev) => prev - 1), 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const currentCountry = useMemo(() => {
    return countriesList.find((c) => c.code.toLowerCase() === selectedCountryCode.toLowerCase()) || countriesList[0] || {
      code: 'US',
      name: 'United States',
      flag: '🇺🇸',
      dialCode: '+1',
    };
  }, [countriesList, selectedCountryCode]);

  // Phone: same format check and duplicate check as Account Settings (POST /auth/check-phone), debounced while typing
  useEffect(() => {
    const trimmed = phone.trim();
    // Status is reset to 'idle' by the input's onChange; only a complete, well-formed number is checked.
    if (!trimmed) return;
    const fmt = validateFormattedPhone(trimmed, countriesList, selectedCountryCode);
    if (!fmt.valid) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      setIsCheckingPhone(true);
      try {
        const res = await apiCall('/auth/check-phone', { method: 'POST', body: JSON.stringify({ phone: trimmed }) });
        if (cancelled) return;
        if (res?.exists) {
          setPhoneStatus('taken');
          setPhoneError(res.message || 'This phone number is already registered to another account.');
        } else {
          setPhoneStatus('available');
          setPhoneError('');
        }
      } catch (err: unknown) {
        if (!cancelled && err instanceof Error && /already registered/i.test(err.message)) {
          setPhoneStatus('taken');
          setPhoneError(err.message);
        }
      } finally {
        if (!cancelled) setIsCheckingPhone(false);
      }
    }, 600);
    return () => { cancelled = true; clearTimeout(t); };
  }, [phone, countriesList, selectedCountryCode]);

  // Country drives the phone's dial code. A number that was following the old country moves to the new code;
  // a code the person picked by hand for a different country is left alone.
  const handleCountrySelect = (c: CountryOption) => {
    const prev = selectedCountryCode;
    setSelectedCountryCode(c.code);
    if (!phone.trim()) return;
    const parsed = parseInternationalPhone(phone, countriesList, prev);
    if (parsed.country?.code !== prev || !parsed.localDigits) return;
    const rule = getPhoneFormatRule(c.code);
    let digits = parsed.localDigits;
    if (rule.stripLeadingZero) digits = digits.replace(/^0+/, '');
    digits = digits.slice(0, rule.maxDigits);
    setPhone(digits ? `${c.dialCode || '+1'} ${rule.format(digits)}` : '');
    setPhoneStatus('idle');
    setPhoneError('');
  };

  const passwordCtx = useMemo(() => ({ name: fullName, email: signupEmail }), [fullName, signupEmail]);

  // Mode switcher: the segmented switch slides, the card content swaps, the URL follows
  const switchMode = (newMode: 'login' | 'signup') => {
    if (newMode === mode) return;
    setMode(newMode);
    setLoginError('');
    setSignupError('');
    setPulseKey((k) => k + 1);
    // { atcLocal: true }: a same-page switch, so the page-change bar ignores it
    window.history.pushState({ atcLocal: true }, '', (newMode === 'signup' ? '/signup' : '/login') + location.search);
    if (!isTouch()) {
      window.setTimeout(() => {
        cardRef.current?.querySelector<HTMLInputElement>('form input:not([type=checkbox])')?.focus({ preventScroll: true });
      }, 60);
    }
  };

  // Handle Login Submission
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoginLoading(true);

    try {
      const data = await apiCall('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });

      const token = data.accessToken || data.token;
      if (token) {
        setAccessToken(token);
        localStorage.setItem('token', token);
      }
      if (data.user) {
        localStorage.setItem('user', JSON.stringify(data.user));
      }
      login(token, data.user);
      navigate(from, { replace: true, state: forwardState });
    } catch (err: unknown) {
      if (err instanceof Error) {
        setLoginError(err.message);
      } else {
        setLoginError('Server authentication failed. Please try again.');
      }
    } finally {
      setLoginLoading(false);
    }
  };

  // Handle Signup Submission
  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSignupError('');

    const pwProblem = passwordProblem(signupPassword, passwordCtx);
    if (pwProblem) {
      setSignupError(pwProblem);
      return;
    }
    if (signupPassword !== confirmPassword) {
      setSignupError('The two passwords do not match.');
      return;
    }
    const trimmedPhone = phone.trim();
    if (trimmedPhone) {
      const fmt = validateFormattedPhone(trimmedPhone, countriesList, selectedCountryCode);
      if (!fmt.valid) {
        setSignupError(fmt.error || 'Enter a valid phone number, or leave it empty.');
        return;
      }
      if (phoneStatus === 'taken') {
        setSignupError(phoneError || 'This phone number is already registered to another account.');
        return;
      }
    }
    if (!agreeTerms) {
      setSignupError('You must review and agree to the Terms and Conditions & Privacy Policy.');
      return;
    }

    setSignupLoading(true);
    try {
      const normalized = signupEmail.trim().toLowerCase();
      if (accountType === 'company') {
        if (!companyName.trim()) {
          setSignupError('Please enter your Company / Organization name.');
          setSignupLoading(false);
          return;
        }
        if (!companySize) {
          setSignupError('Please select your organization size.');
          setSignupLoading(false);
          return;
        }
      }
      const res = await apiCall('/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName.trim(),
          email: normalized,
          password: signupPassword,
          phone: trimmedPhone || undefined,
          country: currentCountry.name,
          countryCode: currentCountry.code,
          accountType,
          companyName: accountType === 'company' ? companyName.trim() : undefined,
          companySize: accountType === 'company' ? companySize : undefined,
        }),
      });

      if (res?.sessionToken) {
        setOtpSessionToken(res.sessionToken);
      }
      setTargetOtpEmail(normalized);
      setVerificationSent(true);
      setOtpCode('');
      setOtpError('');
      setOtpSuccess(res?.message || 'A 6-digit verification code has been sent to your email.');
      setResendCooldown(60);
    } catch (err: unknown) {
      if (err instanceof Error) {
        setSignupError(err.message);
      } else {
        setSignupError('Account registration failed. Please try again.');
      }
    } finally {
      setSignupLoading(false);
    }
  };

  // Verify 6-digit OTP and complete session
  const handleVerifyOtp = async (codeToVerify?: string) => {
    const code = (codeToVerify || otpCode).trim();
    const emailToVerify = targetOtpEmail || signupEmail.trim().toLowerCase();

    if (!code || code.length !== 6) {
      setOtpError('Please enter all 6 digits of your verification code.');
      return;
    }

    setOtpError('');
    setOtpLoading(true);

    try {
      const customHeaders: Record<string, string> = {};
      if (otpSessionToken) {
        customHeaders['X-OTP-Session'] = otpSessionToken;
      }
      const data = await apiCall('/auth/verify-otp', {
        method: 'POST',
        headers: customHeaders,
        body: JSON.stringify({
          email: emailToVerify,
          otp: code,
          purpose: 'VERIFY_EMAIL',
          sessionToken: otpSessionToken || undefined,
        }),
      });

      const token = data.accessToken || data.token;
      if (token) {
        setAccessToken(token);
        localStorage.setItem('token', token);
      }
      if (data.user) {
        localStorage.setItem('user', JSON.stringify(data.user));
      }
      login(token, data.user);
      setOtpSuccess('Email verified. Opening your cloud console.');
      setTimeout(() => {
        navigate(from, { replace: true, state: forwardState });
      }, 700);
    } catch (err: unknown) {
      if (err instanceof Error) {
        setOtpError(err.message);
      } else {
        setOtpError('Failed to verify code. Please try again.');
      }
    } finally {
      setOtpLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0) return;
    const emailToResend = targetOtpEmail || signupEmail.trim().toLowerCase();
    if (!emailToResend) return;

    setOtpError('');
    setOtpSuccess('');
    try {
      const res = await apiCall('/auth/send-otp', {
        method: 'POST',
        body: JSON.stringify({
          email: emailToResend,
          purpose: 'VERIFY_EMAIL',
        }),
      });
      if (res?.sessionToken) {
        setOtpSessionToken(res.sessionToken);
      }
      setResendCooldown(60);
      setOtpSuccess('We sent a new 6-digit code to your email.');
    } catch (e: unknown) {
      if (e instanceof Error) setOtpError(e.message);
      else setOtpError('Failed to resend verification code.');
    }
  };

  const handleResendFromLogin = async () => {
    if (resendCooldown > 0 || !loginEmail.trim()) return;
    try {
      const res = await apiCall('/auth/send-otp', {
        method: 'POST',
        body: JSON.stringify({
          email: loginEmail.trim().toLowerCase(),
          purpose: 'VERIFY_EMAIL',
        }),
      });
      if (res?.sessionToken) {
        setOtpSessionToken(res.sessionToken);
      }
      setResendCooldown(60);
      setLoginError('Verification code sent. Check your inbox.');
    } catch (e: unknown) {
      console.warn('Resend error:', e);
    }
  };

  const st = (i: number) => ({ 'data-st': '', style: { '--i': i } as React.CSSProperties });
  const showOtp = mode === 'signup' && verificationSent;
  const confirmMismatch = confirmPassword.length > 0 && confirmPassword !== signupPassword;
  const phoneFormat = useMemo(() => validateFormattedPhone(phone.trim(), countriesList, selectedCountryCode), [phone, countriesList, selectedCountryCode]);

  return (
    <AuthShell pulseKey={pulseKey}>
      <div ref={cardRef}>
        {showOtp ? (
          /* ============ Verify email (one-time code) ============ */
          <div className="atc-view atc-appear" key="otp">
            <div className="atc-icon" {...st(0)}><MailCheck size={24} /></div>
            <h1 className="atc-title" {...st(1)}>Check your email</h1>
            <p className="atc-lede" {...st(2)}>
              Enter the 6-digit code we sent to <b>{targetOtpEmail || signupEmail}</b>.
            </p>

            {otpError && (
              <div className="atc-alert" role="alert" key={otpError}><AlertCircle size={17} /><b>{otpError}</b></div>
            )}
            {otpSuccess && !otpError && (
              <div className="atc-alert atc-alert--ok" role="status" key={otpSuccess}><CheckCircle2 size={17} /><b>{otpSuccess}</b></div>
            )}

            <div className="atc-otp" {...st(3)}>
              <OtpInput
                length={6}
                value={otpCode}
                onChange={(val) => { setOtpCode(val); setOtpError(''); }}
                onComplete={(code) => handleVerifyOtp(code)}
                disabled={otpLoading}
                autoFocus={true}
                hasError={Boolean(otpError)}
              />
            </div>

            <form onSubmit={(e) => { e.preventDefault(); handleVerifyOtp(); }} {...st(4)}>
              <SubmitButton loading={otpLoading} disabled={otpCode.length !== 6} idle="Verify and open console" busy="Checking code" />
            </form>

            <div className="atc-between" {...st(5)}>
              <span>No code yet?</span>
              <button type="button" className="atc-linkbtn" onClick={handleResendOtp} disabled={resendCooldown > 0 || otpLoading}>
                <RefreshCw size={14} />
                {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
              </button>
            </div>
            <p className="atc-small" {...st(6)}>The code expires in 5 minutes. You can try it up to 5 times.</p>

            <div className="atc-foot-link" {...st(7)}>
              <button type="button" className="atc-linkbtn" onClick={() => { setVerificationSent(false); setOtpCode(''); setOtpError(''); }}>
                <ArrowLeft size={14} /> Use a different email
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="atc-seg" role="tablist" aria-label="Account" data-active={mode}>
              <span className="ind" />
              <button type="button" role="tab" aria-selected={mode === 'login'} onClick={() => switchMode('login')}>Sign in</button>
              <button type="button" role="tab" aria-selected={mode === 'signup'} onClick={() => switchMode('signup')}>Create account</button>
            </div>

            {mode === 'login' ? (
              /* ============ Sign in ============ */
              <div className="atc-view atc-view--login" key="login" role="tabpanel">
                <h1 className="atc-title" {...st(0)}>Welcome back</h1>
                <p className="atc-lede" {...st(1)}>Sign in to manage your machines.</p>

                <div {...st(2)}>
                  <button type="button" className="atc-google" onClick={() => { window.location.href = googleUrl; }}>
                    <GoogleIcon /> Continue with Google
                  </button>
                </div>
                <div className="atc-div" {...st(3)}>or use email</div>

                {loginError && (
                  <div className="atc-alert" role="alert" key={loginError}>
                    <AlertCircle size={17} />
                    <div>
                      <b>{loginError}</b>
                      {loginError.toLowerCase().includes('invalid email') && (
                        <div className="atc-alert-actions">
                          <span>Check the spelling, or</span>
                          <button type="button" onClick={() => switchMode('signup')}>create a new account</button>
                        </div>
                      )}
                      {loginError.toLowerCase().includes('verify') && (
                        <div className="atc-alert-actions">
                          <button
                            type="button"
                            onClick={async () => {
                              const emailNorm = loginEmail.trim().toLowerCase();
                              setTargetOtpEmail(emailNorm);
                              setVerificationSent(true);
                              switchMode('signup');
                              if (!otpSessionToken && resendCooldown <= 0) {
                                await handleResendFromLogin();
                              }
                            }}
                          >
                            Enter 6-digit code
                          </button>
                          <button type="button" onClick={handleResendFromLogin} disabled={resendCooldown > 0}>
                            {resendCooldown > 0 ? `Resend code (${resendCooldown}s)` : 'Resend code'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <form onSubmit={handleLoginSubmit}>
                  <div className="atc-field" {...st(4)}>
                    <label className="atc-label" htmlFor="login-email">Email</label>
                    <div className="atc-ctl">
                      <input
                        id="login-email" name="username" type="email" required className="atc-input"
                        value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)}
                        placeholder="name@company.com" autoComplete="username"
                      />
                    </div>
                  </div>
                  <div className="atc-field" {...st(5)}>
                    <label className="atc-label" htmlFor="current-password">
                      Password <Link to="/forgot-password">Forgot password?</Link>
                    </label>
                    <PasswordInput id="current-password" name="password" value={loginPassword} onChange={setLoginPassword} autoComplete="current-password" />
                  </div>
                  <div {...st(6)}>
                    <SubmitButton loading={loginLoading} idle="Sign in to console" busy="Signing in" />
                  </div>
                </form>
              </div>
            ) : (
              /* ============ Create account ============ */
              <div className="atc-view atc-view--signup" key="signup" role="tabpanel">
                <h1 className="atc-title" {...st(0)}>Create your account</h1>
                <p className="atc-lede" {...st(1)}>Deploy your first machine in minutes.</p>

                <div {...st(2)}>
                  <a className="atc-google" href={googleUrl}><GoogleIcon /> Sign up with Google</a>
                </div>
                <div className="atc-div" {...st(3)}>or use email</div>

                {signupError && (
                  <div className="atc-alert" role="alert" key={signupError}><AlertCircle size={17} /><b>{signupError}</b></div>
                )}

                <form onSubmit={handleSignupSubmit} noValidate={false}>
                  <div className="atc-field" {...st(4)}>
                    <label className="atc-label" htmlFor="signup-fullname">Full Name</label>
                    <div className="atc-ctl">
                      <input
                        id="signup-fullname" name="name" type="text" required className="atc-input"
                        value={fullName} onChange={(e) => setFullName(e.target.value)}
                        placeholder="Jane Doe" autoComplete="name"
                      />
                    </div>
                  </div>

                  <div className="atc-field" {...st(5)}>
                    <label className="atc-label" htmlFor="signup-email">Email</label>
                    <div className="atc-ctl">
                      <input
                        id="signup-email" name="username" type="email" required className="atc-input"
                        value={signupEmail} onChange={(e) => setSignupEmail(e.target.value)}
                        placeholder="name@company.com" autoComplete="username"
                      />
                    </div>
                  </div>

                  <div className="atc-row" {...st(6)}>
                    <div className="atc-field">
                      <label className="atc-label" htmlFor="signup-country">Country</label>
                      <CountryPicker
                        id="signup-country" countries={countriesList} selectedCode={selectedCountryCode}
                        onSelect={handleCountrySelect} loading={loadingGeo}
                      />
                    </div>
                    <div className="atc-field">
                      <label className="atc-label" htmlFor="signup-type">Account type</label>
                      <div className="atc-ctl">
                        <select
                          id="signup-type" name="accountType" className="atc-input atc-native-select"
                          value={accountType} onChange={(e) => setAccountType(e.target.value as AccountType)}
                        >
                          {ACCOUNT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                        </select>
                        <ChevronDown className="atc-chev" size={16} />
                      </div>
                    </div>
                  </div>

                  {accountType === 'company' && (
                    <div className="atc-row atc-appear">
                      <div className="atc-field">
                        <label className="atc-label" htmlFor="signup-company">Company name</label>
                        <div className="atc-ctl">
                          <input
                            id="signup-company" name="company" type="text" required className="atc-input"
                            value={companyName} onChange={(e) => setCompanyName(e.target.value)}
                            placeholder="Acme Ltd" autoComplete="organization"
                          />
                        </div>
                      </div>
                      <div className="atc-field">
                        <label className="atc-label" htmlFor="signup-size">Company size</label>
                        <div className="atc-ctl">
                          <select id="signup-size" className="atc-input atc-native-select" value={companySize} onChange={(e) => setCompanySize(e.target.value)} required>
                            {COMPANY_SIZES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                          </select>
                          <ChevronDown className="atc-chev" size={16} />
                        </div>
                      </div>
                    </div>
                  )}

                  <div
                    className={`atc-field${phoneStatus === 'taken' ? ' is-invalid' : phoneStatus === 'available' ? ' is-valid' : ''}`}
                    {...st(7)}
                  >
                    <label className="atc-label" htmlFor="signup-phone">Phone number <small>Optional</small></label>
                    <AuthPhoneInput
                      id="signup-phone" countries={countriesList} value={phone}
                      onChange={(v) => { setPhone(v); setPhoneStatus('idle'); setPhoneError(''); }}
                      defaultCountryCode={selectedCountryCode} status={phoneStatus} checking={isCheckingPhone}
                    />
                    {phoneError && <p className="atc-msg err" role="alert">{phoneError}</p>}
                    {!phoneError && phone.trim() && !phoneFormat.valid && <p className="atc-msg">{phoneFormat.error}</p>}
                  </div>

                  <div className="atc-field" {...st(8)}>
                    <label className="atc-label" htmlFor="new-password">Password</label>
                    <PasswordInput
                      id="new-password" name="new-password" value={signupPassword} onChange={setSignupPassword}
                      autoComplete="new-password" describedBy="atc-pw-strength"
                    />
                    <PasswordStrength id="atc-pw-strength" password={signupPassword} ctx={passwordCtx} />
                  </div>

                  <div className={`atc-field${confirmMismatch ? ' is-invalid' : ''}`} {...st(9)}>
                    <label className="atc-label" htmlFor="confirm-password">Confirm password</label>
                    <PasswordInput
                      id="confirm-password" name="confirm-password" value={confirmPassword} onChange={setConfirmPassword}
                      autoComplete="new-password" invalid={confirmMismatch}
                    />
                    <ConfirmHint password={signupPassword} confirm={confirmPassword} />
                  </div>

                  <label className="atc-check" htmlFor="agree-terms" {...st(10)}>
                    <input id="agree-terms" type="checkbox" checked={agreeTerms} onChange={(e) => setAgreeTerms(e.target.checked)} />
                    <span className="atc-box"><Tick size={12} /></span>
                    <span>
                      I agree to the ATC <Link to="/Terms&Conditions">Terms and Conditions</Link>,{' '}
                      <Link to="/privacy">Privacy Policy</Link> and <Link to="/refund-policy">Refund Policy</Link>.
                    </span>
                  </label>

                  <div {...st(11)}>
                    <SubmitButton loading={signupLoading} disabled={!agreeTerms} idle="Create account" busy="Creating account" />
                    {!agreeTerms && <p className="atc-hint">Tick the box above to create your account.</p>}
                  </div>
                </form>
              </div>
            )}
          </>
        )}
      </div>
    </AuthShell>
  );
}
