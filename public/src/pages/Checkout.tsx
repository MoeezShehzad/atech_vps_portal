import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { User, Mail, Phone, MapPin, Lock, Eye, EyeOff, CreditCard, Building2 } from 'lucide-react';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import {
  Elements,
  CardNumberElement,
  CardExpiryElement,
  CardCvcElement,
  useStripe,
  useElements,
} from '@stripe/react-stripe-js';
import { useAuth } from '../context/AuthContext';
import { apiCall } from '../services/api';
import {
  ModernFloatingInput,
  ModernCountrySelect,
  ModernStateSelect,
  ModernCitySelect,
  ModernPhoneInput,
  validateFormattedPhone,
  type CountryOption,
  type GeoItem,
} from '../components/ModernFormControls';

const STRIPE_ELEMENT_OPTIONS = {
  style: {
    base: {
      fontSize: '13px',
      color: '#0f172a',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontWeight: '600',
      '::placeholder': {
        color: '#94a3b8',
        fontWeight: '500',
      },
    },
    invalid: {
      color: '#dc2626',
    },
  },
};

type StepId = 'details' | 'review' | 'payment';

interface Step {
  id: StepId;
  label: string;
  stepNumber: number;
}

const STEPS: Step[] = [
  { id: 'details', label: 'Customer Details', stepNumber: 1 },
  { id: 'review', label: 'Order Review', stepNumber: 2 },
  { id: 'payment', label: 'Payment', stepNumber: 3 },
];

export default function Checkout() {
  const [stripePromise, setStripePromise] = useState<Promise<Stripe | null> | null>(null);
  const [stripeConfigError, setStripeConfigError] = useState('');

  useEffect(() => {
    let active = true;
    apiCall('/payments/config')
      .then((res) => {
        if (!active) return;
        if (res?.publishableKey) {
          setStripePromise(loadStripe(res.publishableKey));
        } else {
          setStripeConfigError('Stripe publishable key is not configured on the server.');
        }
      })
      .catch(() => {
        if (active) {
          setStripeConfigError('Unable to load Stripe payment configuration.');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <Elements stripe={stripePromise}>
      <CheckoutContent stripeConfigError={stripeConfigError} />
    </Elements>
  );
}

function CheckoutContent({ stripeConfigError }: { stripeConfigError: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const stripe = useStripe();
  const elements = useElements();

  // 1. Connect real AuthContext state
  const { user, isAuthenticated, loading, login } = useAuth();

  // Retrieve incoming server configuration or fallback defaults
  const orderData = location.state?.configurationOrder || {
    plan: {
      name: 'VPS Basic',
      monthlyPrice: 6.99,
      cpuCores: 2,
      ramGb: 4,
      storageGb: 120,
      storageType: 'SSD',
    },
    os: { name: 'Ubuntu 22.04 LTS', fee: 0 },
    location: { name: 'Illinois, United States (US Central)', flag: '🇺🇸' },
    term: { label: '1 Month', id: '1m' },
    addons: [],
    monthlyTotal: 6.99,
  };

  const isYearly = orderData.isYearly || orderData.term?.id === '12m';
  const isMultiYear = orderData.term?.id === '24m';
  const orderSubtotal = Number(orderData.totalDueToday ?? orderData.monthlyTotal ?? 11);
  const effectiveAmount = orderSubtotal; // Backwards compatibility alias

  // State Management
  const [currentStep, setCurrentStep] = useState<StepId>('details');
  const [errors, setErrors] = useState<{ [key: string]: string }>({});
  const [guestAuthMode, setGuestAuthMode] = useState<'register' | 'existing_login' | 'verify_otp'>('register');
  const [existingAccountInfo, setExistingAccountInfo] = useState<{ email: string; provider?: string; emailVerified?: boolean } | null>(null);
  const [inlineLoginPassword, setInlineLoginPassword] = useState('');
  const [inlineOtpCode, setInlineOtpCode] = useState('');
  const [inlineOtpSessionToken, setInlineOtpSessionToken] = useState<string | null>(null);
  const [isCheckingEmail, setIsCheckingEmail] = useState(false);
  const [isSubmittingAuth, setIsSubmittingAuth] = useState(false);
  const [authStepError, setAuthStepError] = useState('');
  const [authStepInfo, setAuthStepInfo] = useState('');

  const clearFieldError = (field: string) => {
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  // Form state for logged-in or guest users
  const [customerInfo, setCustomerInfo] = useState({
    firstName: '',
    lastName: '',
    phone: '',
    email: '',
    password: '',
    confirmPassword: '',
    address: '',
    city: '',
    state: '',
    zip: '',
    country: 'United States',
    termsAccepted: false,
  });
  const [showGuestPassword, setShowGuestPassword] = useState(false);

  // Live Geo Dropdowns (Country / State / City) matching AccountSettings
  const [countriesList, setCountriesList] = useState<CountryOption[]>([]);
  const [loadingCountries, setLoadingCountries] = useState(true);
  const [selectedCountryCode, setSelectedCountryCode] = useState('US');
  const [provincesList, setProvincesList] = useState<GeoItem[]>([]);
  const [loadingProvinces, setLoadingProvinces] = useState(false);
  const [citiesList, setCitiesList] = useState<GeoItem[]>([]);
  const [loadingCities, setLoadingCities] = useState(false);

  const fetchProvinces = async (countryCode: string) => {
    if (!countryCode) return;
    setLoadingProvinces(true);
    try {
      const res = await apiCall(`/geo/provinces?countryCode=${encodeURIComponent(countryCode)}`);
      if (res && res.provinces) {
        setProvincesList(res.provinces);
      } else {
        setProvincesList([]);
      }
    } catch {
      setProvincesList([]);
    } finally {
      setLoadingProvinces(false);
    }
  };

  const fetchCities = async (provinceId: string | number, countryCode?: string, stateCode?: string) => {
    if (!provinceId) return;
    setLoadingCities(true);
    try {
      const qs = new URLSearchParams({ provinceId: String(provinceId) });
      if (countryCode) qs.set('countryCode', countryCode);
      if (stateCode) qs.set('stateCode', stateCode);
      const res = await apiCall(`/geo/cities?${qs.toString()}`);
      if (res && res.cities) {
        setCitiesList(res.cities);
      } else {
        setCitiesList([]);
      }
    } catch {
      setCitiesList([]);
    } finally {
      setLoadingCities(false);
    }
  };

  useEffect(() => {
    let active = true;
    setLoadingCountries(true);
    apiCall('/geo/countries')
      .then((res) => {
        if (!active) return;
        if (res && res.countries) {
          setCountriesList(res.countries);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingCountries(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (countriesList.length > 0 && customerInfo.country) {
      const match = countriesList.find(
        (c) =>
          c.name.toLowerCase() === customerInfo.country.toLowerCase() ||
          c.code.toLowerCase() === customerInfo.country.toLowerCase()
      );
      if (match) {
        setSelectedCountryCode(match.code);
        fetchProvinces(match.code);
      } else {
        fetchProvinces(selectedCountryCode || 'US');
      }
    }
  }, [customerInfo.country, countriesList.length]);

  // Auto-load cities for a pre-filled State / Province once provincesList is available
  useEffect(() => {
    if (provincesList.length > 0 && customerInfo.state) {
      const matchedProvince = provincesList.find(
        (p) =>
          p.name.toLowerCase() === customerInfo.state.trim().toLowerCase() ||
          (p.code && p.code.toLowerCase() === customerInfo.state.trim().toLowerCase())
      );
      if (matchedProvince?.id) {
        fetchCities(
          matchedProvince.id,
          matchedProvince.countryCode || selectedCountryCode,
          matchedProvince.code
        );
      }
    }
  }, [provincesList, customerInfo.state, selectedCountryCode]);

  // Pre-fill fields whenever the authenticated user is loaded
  useEffect(() => {
    if (user) {
      const u = user as any; // Cast user to bypass strict type checking
      const nameParts = u.fullName ? u.fullName.split(' ') : ['', ''];
      setCustomerInfo((prev) => ({
        ...prev,
        firstName: nameParts[0] || '',
        lastName: nameParts.slice(1).join(' ') || '',
        email: u.email || '',
        phone: u.phone || '',
        address: u.address || '',
        city: u.city || '',
        state: u.state || prev.state || '',
        zip: u.postalCode || '',
        country: u.country || 'United States',
      }));
    }
  }, [user]);

  // Fetch freshest profile from /users/me on mount so State / Province & location details are always in sync
  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    apiCall('/users/me', { method: 'GET' })
      .then((profile) => {
        if (!active || !profile) return;
        const p = profile.user || profile;
        const nameParts = p.fullName ? String(p.fullName).split(' ') : ['', ''];
        setCustomerInfo((prev) => ({
          ...prev,
          firstName: nameParts[0] || prev.firstName,
          lastName: nameParts.slice(1).join(' ') || prev.lastName,
          email: p.email || prev.email,
          phone: p.phone ?? prev.phone,
          address: p.address ?? prev.address,
          city: p.city ?? prev.city,
          state: p.state ?? prev.state,
          zip: p.postalCode ?? prev.zip,
          country: p.country || prev.country || 'United States',
        }));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

  const [savedPaymentMethod, setSavedPaymentMethod] = useState<{
    methodId: number;
    brand: string;
    last4: string;
    expMonth: string;
    expYear: string;
    holderName?: string;
    isStripeBacked?: boolean;
  } | null>(null);
  const [useSavedCard, setUseSavedCard] = useState(false);

  useEffect(() => {
    if (isAuthenticated) {
      apiCall('/payments/saved-method')
        .then((res) => {
          if (res && res.hasSavedMethod && res.method) {
            setSavedPaymentMethod(res.method);
            setUseSavedCard(Boolean(res.method.isStripeBacked));
          }
        })
        .catch(() => {});
    }
  }, [isAuthenticated]);

  const [paymentMethod, setPaymentMethod] = useState<'card' | 'bank_transfer'>('card');
  const [selectedCardBrand, setSelectedCardBrand] = useState<'Visa' | 'Mastercard' | 'American Express' | 'Discover' | ''>('');
  const [cardDetails, setCardDetails] = useState({ name: '' });
  const [stripeCardState, setStripeCardState] = useState({
    numberComplete: false,
    expiryComplete: false,
    cvcComplete: false,
    numberError: '',
    expiryError: '',
    cvcError: '',
  });
  const [bankDetails, setBankDetails] = useState({
    bankName: '',
    sortCode: '',
    accountNumber: '',
    dueDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
    poNumber: '',
  });
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [paymentError, setPaymentError] = useState('');
  const [deployPreference, setDeployPreference] = useState<'immediate' | 'later'>(
    orderData?.deployPreference || 'immediate'
  );

  // Adjustment #4: When customer pays with Credit Card, charge 3.5% fee on whole amount, TAX is 0%.
  const isCardPayment = paymentMethod === 'card';
  const cardFee = isCardPayment ? Number((orderSubtotal * 0.035).toFixed(2)) : 0;
  const taxAmount = 0.00;
  const finalPayableAmount = Number((orderSubtotal + cardFee + taxAmount).toFixed(2));

  const [paymentSuccessData, setPaymentSuccessData] = useState<{
    transactionId: string;
    invoiceNumber: string;
    amount: string | number;
    subtotal?: string | number;
    processingFee?: string | number;
    tax?: string | number;
    method: string;
    dueDate?: string;
    isDeployLater?: boolean;
  } | null>(null);

  const stepOrder: StepId[] = ['details', 'review', 'payment'];
  const currentIndex = stepOrder.indexOf(currentStep);

  const handleSortCodeChange = (rawVal: string) => {
    let clean = rawVal.replace(/[^0-9]/g, '').slice(0, 6);
    if (clean.length > 4) {
      clean = `${clean.slice(0, 2)}-${clean.slice(2, 4)}-${clean.slice(4)}`;
    } else if (clean.length > 2) {
      clean = `${clean.slice(0, 2)}-${clean.slice(2)}`;
    }
    setBankDetails((prev) => ({ ...prev, sortCode: clean }));
  };

  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*(),.?":{}|<>_+\-=[\]\\/]).{8,}$/;

  const handleCheckEmailExists = async (rawEmail?: string): Promise<boolean> => {
    if (isAuthenticated) return false;
    const normalized = (rawEmail ?? customerInfo.email).trim().toLowerCase();
    if (!normalized || !EMAIL_REGEX.test(normalized)) return false;

    setIsCheckingEmail(true);
    try {
      const res = await apiCall('/auth/check-email', {
        method: 'POST',
        body: JSON.stringify({ email: normalized }),
      });
      if (res?.exists) {
        setExistingAccountInfo({
          email: normalized,
          provider: res.provider || 'LOCAL',
          emailVerified: res.emailVerified,
        });
        setGuestAuthMode('existing_login');
        setAuthStepError('');
        setAuthStepInfo('');
        clearFieldError('email');
        return true;
      }
      if (guestAuthMode === 'existing_login') {
        setExistingAccountInfo(null);
        setGuestAuthMode('register');
      }
      return false;
    } catch {
      return false;
    } finally {
      setIsCheckingEmail(false);
    }
  };

  const [isCheckingPhone, setIsCheckingPhone] = useState(false);
  const [phoneStatus, setPhoneStatus] = useState<'idle' | 'available' | 'taken' | 'invalid'>('idle');

  const handleCheckPhoneAvailability = async (rawPhone: string): Promise<boolean> => {
    const trimmed = rawPhone.trim();
    if (!trimmed) {
      setPhoneStatus('idle');
      return true;
    }

    const fmt = validateFormattedPhone(trimmed, countriesList, selectedCountryCode);
    if (!fmt.valid) {
      setPhoneStatus('invalid');
      setErrors((prev) => ({ ...prev, phone: fmt.error || 'Enter a valid phone number.' }));
      return false;
    }

    setIsCheckingPhone(true);
    try {
      const res = await apiCall('/auth/check-phone', {
        method: 'POST',
        body: JSON.stringify({
          phone: trimmed,
          excludeUserId: isAuthenticated && user?.userId ? user.userId : undefined,
        }),
      });
      if (res?.exists) {
        setPhoneStatus('taken');
        setErrors((prev) => ({
          ...prev,
          phone: res.message || 'This phone number is already registered to another account.',
        }));
        return false;
      }
      setPhoneStatus('available');
      clearFieldError('phone');
      return true;
    } catch (err: any) {
      if (err?.message && /already registered/i.test(err.message)) {
        setPhoneStatus('taken');
        setErrors((prev) => ({ ...prev, phone: err.message }));
        return false;
      }
      return true;
    } finally {
      setIsCheckingPhone(false);
    }
  };

  // Live debounced duplicate phone check as soon as user finishes entering a valid phone number
  useEffect(() => {
    const trimmed = customerInfo.phone.trim();
    if (!trimmed) {
      setPhoneStatus('idle');
      return;
    }
    const fmt = validateFormattedPhone(trimmed, countriesList, selectedCountryCode);
    if (!fmt.valid) return;

    const timer = setTimeout(() => {
      handleCheckPhoneAvailability(trimmed);
    }, 350);
    return () => clearTimeout(timer);
  }, [customerInfo.phone, selectedCountryCode, countriesList.length, isAuthenticated, user?.userId]);

  const handleInlineLogin = async () => {
    const emailToUse = (existingAccountInfo?.email || customerInfo.email).trim().toLowerCase();
    if (!inlineLoginPassword) {
      setAuthStepError('Please enter your account password to sign in.');
      return;
    }

    setIsSubmittingAuth(true);
    setAuthStepError('');
    try {
      const res = await apiCall('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: emailToUse, password: inlineLoginPassword }),
      });
      if (!res?.accessToken || !res?.user) {
        throw new Error(res?.error || 'Unable to sign in. Please check your password.');
      }
      login(res.accessToken, res.user);
      setInlineLoginPassword('');
      setGuestAuthMode('register');
      setExistingAccountInfo(null);

      // If the user's profile already has billing address (or they already typed it), proceed to Step 2
      const hasAddress = Boolean((res.user.address || customerInfo.address).trim());
      const hasCity = Boolean((res.user.city || customerInfo.city).trim());
      const hasZip = Boolean((res.user.postalCode || customerInfo.zip).trim());
      if (hasAddress && hasCity && hasZip) {
        setCurrentStep('review');
      } else {
        setAuthStepInfo('Signed in! Please confirm your billing address below to continue.');
      }
    } catch (err: any) {
      setAuthStepError(err.message || 'Invalid email or password.');
    } finally {
      setIsSubmittingAuth(false);
    }
  };

  const handleInlineVerifyOtp = async () => {
    const cleanOtp = inlineOtpCode.replace(/\D/g, '').trim();
    if (cleanOtp.length !== 6) {
      setAuthStepError('Please enter the 6-digit verification code sent to your email.');
      return;
    }

    setIsSubmittingAuth(true);
    setAuthStepError('');
    try {
      const res = await apiCall('/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({
          email: customerInfo.email.trim().toLowerCase(),
          otp: cleanOtp,
          purpose: 'VERIFY_EMAIL',
          sessionToken: inlineOtpSessionToken,
        }),
      });
      if (!res?.accessToken || !res?.user) {
        throw new Error(res?.error || 'Verification failed. Please check the code and try again.');
      }
      login(res.accessToken, res.user);
      setGuestAuthMode('register');
      setInlineOtpCode('');
      setAuthStepInfo('');
      setCurrentStep('review');
    } catch (err: any) {
      setAuthStepError(err.message || 'Invalid or expired verification code.');
    } finally {
      setIsSubmittingAuth(false);
    }
  };

  const handleResendInlineOtp = async () => {
    setIsSubmittingAuth(true);
    setAuthStepError('');
    try {
      const res = await apiCall('/auth/send-otp', {
        method: 'POST',
        body: JSON.stringify({
          email: customerInfo.email.trim().toLowerCase(),
          purpose: 'VERIFY_EMAIL',
        }),
      });
      if (res?.sessionToken) {
        setInlineOtpSessionToken(res.sessionToken);
      }
      setAuthStepInfo('A new 6-digit verification code has been sent to your email.');
    } catch (err: any) {
      setAuthStepError(err.message || 'Failed to resend verification code.');
    } finally {
      setIsSubmittingAuth(false);
    }
  };

  // FORM VALIDATION GUARD
  const validateStep = (): boolean => {
    const newErrors: { [key: string]: string } = {};

    if (currentStep === 'details') {
      if (isAuthenticated) {
        if (customerInfo.phone.trim()) {
          const phoneFmt = validateFormattedPhone(customerInfo.phone, countriesList, selectedCountryCode);
          if (!phoneFmt.valid) newErrors.phone = phoneFmt.error || 'Enter a valid phone number';
          else if (phoneStatus === 'taken') newErrors.phone = 'This phone number is already registered to another account.';
        }
        if (!customerInfo.address.trim()) newErrors.address = 'Street address is required';
        if (!customerInfo.city.trim()) newErrors.city = 'City is required';
        if (!customerInfo.zip.trim()) newErrors.zip = 'Postal code is required';
      } else {
        if (!customerInfo.firstName.trim()) newErrors.firstName = 'First name is required';
        if (!customerInfo.lastName.trim()) newErrors.lastName = 'Last name is required';
        const trimmedEmail = customerInfo.email.trim();
        if (!trimmedEmail) newErrors.email = 'Email address is required';
        else if (!EMAIL_REGEX.test(trimmedEmail)) newErrors.email = 'Enter a valid email address (e.g. name@company.com)';

        if (!customerInfo.phone.trim()) {
          newErrors.phone = 'Phone number is required';
        } else {
          const phoneFmt = validateFormattedPhone(customerInfo.phone, countriesList, selectedCountryCode);
          if (!phoneFmt.valid) newErrors.phone = phoneFmt.error || 'Enter a valid phone number (7–15 digits)';
          else if (phoneStatus === 'taken') newErrors.phone = 'This phone number is already registered to another account.';
        }

        if (!customerInfo.password) newErrors.password = 'Password is required';
        else if (!PASSWORD_COMPLEXITY_REGEX.test(customerInfo.password)) {
          newErrors.password = 'Min 8 chars with uppercase, lowercase, number & special character';
        }
        if (customerInfo.password !== customerInfo.confirmPassword) {
          newErrors.confirmPassword = 'Passwords do not match';
        }
        if (!customerInfo.address.trim()) newErrors.address = 'Street address is required';
        if (!customerInfo.city.trim()) newErrors.city = 'City is required';
        if (!customerInfo.zip.trim()) newErrors.zip = 'Postal code is required';
        if (!customerInfo.termsAccepted) newErrors.termsAccepted = 'You must accept terms & conditions';
      }
    }

    if (currentStep === 'payment' && paymentMethod === 'card') {
      if (savedPaymentMethod?.isStripeBacked && useSavedCard) {
        setErrors({});
        return true;
      }
      if (!cardDetails.name.trim()) newErrors.cardName = 'Cardholder name is required';
      if (stripeCardState.numberError) newErrors.cardNumber = stripeCardState.numberError;
      else if (!stripeCardState.numberComplete) newErrors.cardNumber = 'Valid card number is required';
      if (stripeCardState.expiryError) newErrors.cardExpiry = stripeCardState.expiryError;
      else if (!stripeCardState.expiryComplete) newErrors.cardExpiry = 'Valid expiration (MM/YY) is required';
      if (stripeCardState.cvcError) newErrors.cardCvc = stripeCardState.cvcError;
      else if (!stripeCardState.cvcComplete) newErrors.cardCvc = 'Valid CVC code is required';
    }

    if (currentStep === 'payment' && paymentMethod === 'bank_transfer') {
      if (!bankDetails.bankName.trim()) newErrors.bankName = 'Bank name is required';
      const cleanSort = bankDetails.sortCode.replace(/[^0-9]/g, '');
      if (cleanSort.length !== 6) newErrors.sortCode = 'Sort code must be 6 digits (e.g. 20-04-15)';
      const cleanAcc = bankDetails.accountNumber.replace(/[^0-9]/g, '');
      if (!cleanAcc || cleanAcc.length < 6) newErrors.accountNumber = 'Account number must be at least 6 digits';
      if (!bankDetails.dueDate) newErrors.dueDate = 'Payment last end date is required';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const nextStep = async () => {
    if (currentStep === 'details' && !isAuthenticated) {
      if (guestAuthMode === 'existing_login') {
        await handleInlineLogin();
        return;
      }
      if (guestAuthMode === 'verify_otp') {
        await handleInlineVerifyOtp();
        return;
      }
    }

    if (!validateStep()) return;

    // Verify phone number uniqueness against existing accounts before leaving Billing Details
    if (currentStep === 'details' && customerInfo.phone.trim()) {
      const phoneOk = await handleCheckPhoneAvailability(customerInfo.phone);
      if (!phoneOk) return;
    }

    if (currentStep === 'details' && !isAuthenticated) {
      setIsSubmittingAuth(true);
      setAuthStepError('');
      setAuthStepInfo('');
      try {
        const normalizedEmail = customerInfo.email.trim().toLowerCase();

        // 1. Check if email is already registered so we never try to create a duplicate account
        const alreadyExists = await handleCheckEmailExists(normalizedEmail);
        if (alreadyExists) {
          return;
        }

        // 2. Actually create the customer account in the database
        const regRes = await apiCall('/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            fullName: `${customerInfo.firstName.trim()} ${customerInfo.lastName.trim()}`.trim(),
            email: normalizedEmail,
            password: customerInfo.password,
            phone: customerInfo.phone.trim(),
            address: customerInfo.address.trim(),
            city: customerInfo.city.trim(),
            state: customerInfo.state.trim() || undefined,
            postalCode: customerInfo.zip.trim(),
            country: customerInfo.country || 'United States',
            accountType: 'individual',
          }),
        });

        if (regRes?.accessToken && regRes?.user) {
          login(regRes.accessToken, regRes.user);
          setCurrentStep('review');
          return;
        }

        if (regRes?.requiresOtp) {
          setInlineOtpSessionToken(regRes.sessionToken || null);
          setGuestAuthMode('verify_otp');
          setAuthStepInfo(`Account created! Enter the 6-digit verification code we just emailed to ${normalizedEmail} to continue to payment.`);
          return;
        }

        // Auto-verified fallback (e.g. mail offline) -> sign in immediately
        const loginRes = await apiCall('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email: normalizedEmail, password: customerInfo.password }),
        });
        if (loginRes?.accessToken && loginRes?.user) {
          login(loginRes.accessToken, loginRes.user);
          setCurrentStep('review');
          return;
        }

        throw new Error('Account created, but automatic sign-in failed. Please sign in to continue.');
      } catch (err: any) {
        const msg = String(err?.message || 'Account creation failed. Please review your details.');
        if (msg.toLowerCase().includes('already exists') || msg.toLowerCase().includes('already registered')) {
          setExistingAccountInfo({ email: customerInfo.email.trim().toLowerCase(), provider: 'LOCAL' });
          setGuestAuthMode('existing_login');
          setAuthStepError('');
        } else {
          setAuthStepError(msg);
        }
        return;
      } finally {
        setIsSubmittingAuth(false);
      }
    }

    if (currentStep === 'details' && isAuthenticated) {
      try {
        await apiCall('/users/me', {
          method: 'PATCH',
          body: JSON.stringify({
            address: customerInfo.address,
            city: customerInfo.city,
            state: customerInfo.state,
            postalCode: customerInfo.zip,
            country: customerInfo.country,
            phone: customerInfo.phone,
          }),
        });
      } catch (err) {
        console.error('Failed to sync billing address:', err);
      }
    }

    if (currentIndex < stepOrder.length - 1) {
      setCurrentStep(stepOrder[currentIndex + 1]);
    }
  };

  const prevStep = () => {
    setErrors({});
    if (currentIndex > 0) {
      setCurrentStep(stepOrder[currentIndex - 1]);
    } else {
      navigate('/configure', { state: { selectedPlan: orderData.plan } });
    }
  };

  const handleCompleteAndDeploy = async () => {
    if (!validateStep()) return;

    if (!isAuthenticated) {
      alert('Please log in or register before finalizing your payment.');
      navigate('/login?redirect=/checkout', { state: { returnTo: '/checkout', configurationOrder: orderData } });
      return;
    }

    setIsProcessingPayment(true);
    setPaymentError('');

    try {
      if (paymentMethod === 'card') {
        if (stripeConfigError) {
          throw new Error(stripeConfigError);
        }
        if (!stripe || !elements) {
          throw new Error('Stripe secure payment form is still initializing. Please wait a moment and try again.');
        }

        const isUsingSavedStripeCard = Boolean(savedPaymentMethod?.isStripeBacked && useSavedCard);

        // Step 1: Create (or confirm for saved card) a real Stripe PaymentIntent on the backend
        const intentRes = await apiCall('/payments/create-intent', {
          method: 'POST',
          body: JSON.stringify({
            planId: orderData.plan?.planId || 1,
            planName: orderData.plan?.name || 'VPS Plan',
            amount: finalPayableAmount,
            currency: 'USD',
            term: orderData.term?.id || '1m',
            couponCode: orderData.appliedCoupon?.code,
            useSavedMethod: isUsingSavedStripeCard,
          }),
        });

        if (!intentRes?.success || !intentRes?.paymentIntentId) {
          if (intentRes?.requiresNewCard) {
            setUseSavedCard(false);
          }
          throw new Error(intentRes?.error || 'Failed to initialize Stripe payment.');
        }

        let confirmedPaymentIntentId = intentRes.paymentIntentId as string;

        // Step 2: Confirm payment client-side with Stripe.js (handles tokenization & 3D Secure / SCA)
        if (isUsingSavedStripeCard) {
          if (intentRes.requiresAction || intentRes.status === 'requires_action') {
            const scaResult = await stripe.confirmCardPayment(intentRes.clientSecret);
            if (scaResult.error) {
              throw new Error(scaResult.error.message || 'Card authentication failed.');
            }
            if (scaResult.paymentIntent?.status !== 'succeeded') {
              throw new Error(`Card payment was not completed (status: ${scaResult.paymentIntent?.status || 'unknown'}).`);
            }
            confirmedPaymentIntentId = scaResult.paymentIntent.id;
          } else if (intentRes.status !== 'succeeded') {
            throw new Error(`Saved card charge did not succeed (status: ${intentRes.status || 'unknown'}).`);
          }
        } else {
          const cardNumberElement = elements.getElement(CardNumberElement);
          if (!cardNumberElement) {
            throw new Error('Card input element is not ready. Please try again.');
          }

          const cardholderName = cardDetails.name.trim() || `${customerInfo.firstName} ${customerInfo.lastName}`.trim() || user?.fullName || '';

          const confirmResult = await stripe.confirmCardPayment(intentRes.clientSecret, {
            payment_method: {
              card: cardNumberElement,
              billing_details: {
                name: cardholderName || undefined,
                email: (isAuthenticated ? user?.email : customerInfo.email) || undefined,
                phone: customerInfo.phone || undefined,
                address: {
                  line1: customerInfo.address || undefined,
                  city: customerInfo.city || undefined,
                  postal_code: customerInfo.zip || undefined,
                },
              },
            },
          });

          if (confirmResult.error) {
            throw new Error(confirmResult.error.message || 'Card authorization failed. Please check your card details.');
          }

          if (confirmResult.paymentIntent?.status !== 'succeeded') {
            throw new Error(`Payment did not complete (status: ${confirmResult.paymentIntent?.status || 'unknown'}).`);
          }

          confirmedPaymentIntentId = confirmResult.paymentIntent.id;
        }

        // Step 3: Verify PaymentIntent on backend and finalize Subscription, Invoice, & Receipt
        const res = await apiCall('/payments/process-card', {
          method: 'POST',
          body: JSON.stringify({
            paymentIntentId: confirmedPaymentIntentId,
            planId: orderData.plan?.planId || 1,
            amount: finalPayableAmount,
            subtotal: orderSubtotal,
            processingFee: cardFee,
            term: orderData.term?.id || '1m',
            couponCode: orderData.appliedCoupon?.code,
            cardName: cardDetails.name.trim() || `${customerInfo.firstName} ${customerInfo.lastName}`.trim(),
            customerInfo,
          }),
        });

        if (res.success) {
          if (deployPreference === 'immediate') {
            try {
              const deployPayload = {
                vmName: orderData.hostname?.trim() || `srv-vps-${Math.floor(1000 + Math.random() * 9000)}`,
                planId: orderData.plan?.planId || 1,
                imageId: orderData.os?.imageId || 2,
                customCpu: orderData.plan?.cpuCores,
                customRam: orderData.plan?.ramGb,
                customStorage: orderData.plan?.storageGb,
                username: orderData.adminUsername || 'ubuntu',
                password: orderData.rootPassword || 'root',
                authMethod: 'password',
                enableBackups: orderData.addons?.some((a: any) => a.name?.toLowerCase().includes('backup')),
                appId: orderData.appId || undefined,
              };
              await apiCall('/vms/deploy', {
                method: 'POST',
                body: JSON.stringify(deployPayload),
              });
            } catch (deployErr) {
              console.warn('[Auto-deploy during checkout notice]:', deployErr);
            }
          }

          setPaymentSuccessData({
            transactionId: res.transactionId,
            invoiceNumber: res.invoiceNumber,
            amount: res.amount || finalPayableAmount,
            subtotal: res.subtotal || orderSubtotal,
            processingFee: res.processingFee !== undefined ? res.processingFee : cardFee,
            tax: 0,
            method: `${res.cardBrand} •••• ${res.last4}`,
            isDeployLater: deployPreference === 'later',
          });
        }
      } else if (paymentMethod === 'bank_transfer') {
        const res = await apiCall('/payments/process-bank-transfer', {
          method: 'POST',
          body: JSON.stringify({
            planId: orderData.plan?.planId || 1,
            amount: orderSubtotal,
            subtotal: orderSubtotal,
            processingFee: 0,
            term: orderData.term?.id || '1m',
            couponCode: orderData.appliedCoupon?.code,
            bankName: bankDetails.bankName,
            sortCode: bankDetails.sortCode,
            accountNumber: bankDetails.accountNumber,
            paymentDueDate: bankDetails.dueDate,
            poNumber: bankDetails.poNumber,
            customerInfo,
          }),
        });

        if (res.success) {
          setPaymentSuccessData({
            transactionId: res.transactionId,
            invoiceNumber: res.invoiceNumber,
            amount: res.amount || orderSubtotal,
            subtotal: res.subtotal || orderSubtotal,
            processingFee: 0,
            tax: 0,
            method: `Bank Wire (Sort: ${res.sortCode} / A/C: ${res.maskedAccount})`,
            dueDate: res.dueDate,
            isDeployLater: true,
          });
        }
      }
    } catch (err: any) {
      setPaymentError(err.message || 'Payment processing failed. Please check your credentials or payment limits.');
    } finally {
      setIsProcessingPayment(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans pb-24">
      {/* SUB-HEADER STEP BAR */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30 shadow-sm">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
          <button
            onClick={prevStep}
            className="flex items-center gap-2 text-xs font-bold text-slate-600 hover:text-slate-900 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" />
            </svg>
            {currentStep === 'details' ? 'Back to Configuration' : 'Back'}
          </button>

          <span className="text-xs font-black uppercase tracking-widest text-slate-400">
            Checkout & Deployment
          </span>

          <div className="text-xs text-slate-500 font-bold">Step {currentIndex + 1} of 3</div>
        </div>
      </header>

      {/* STEP PROGRESS TRACKER */}
      <div className="max-w-7xl mx-auto px-6 pt-8">
        <div className="flex items-center justify-center gap-2 sm:gap-4 max-w-xl mx-auto">
          {STEPS.map((step, idx) => {
            const isCompleted = idx < currentIndex;
            const isCurrent = step.id === currentStep;

            return (
              <React.Fragment key={step.id}>
                {idx > 0 && (
                  <div className={`h-[2px] flex-1 transition-colors ${idx <= currentIndex ? 'bg-blue-600' : 'bg-slate-200'}`} />
                )}
                <button
                  onClick={() => idx <= currentIndex && setCurrentStep(step.id)}
                  disabled={idx > currentIndex}
                  className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
                    isCurrent
                      ? 'bg-blue-50 text-blue-600 border border-blue-200 shadow-sm'
                      : isCompleted
                      ? 'text-slate-700 hover:text-slate-950'
                      : 'text-slate-400 cursor-not-allowed'
                  }`}
                >
                  <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black ${
                    isCurrent
                      ? 'bg-blue-600 text-white'
                      : isCompleted
                      ? 'bg-emerald-100 text-emerald-700 border border-emerald-300'
                      : 'bg-slate-200 text-slate-500'
                  }`}>
                    {isCompleted ? '✓' : step.stepNumber}
                  </span>
                  <span>{step.label}</span>
                </button>
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* MAIN CONTENT CONTAINER */}
      <main className="max-w-7xl mx-auto px-6 pt-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">

          {/* MAIN DYNAMIC FORM SECTION */}
          <div className="lg:col-span-8 space-y-8">
            
            {/* STEP 1: CUSTOMER DETAILS */}
            {currentStep === 'details' && (
              <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-sm space-y-6">
                
                {/* CASE 1: LOGGED-IN USER */}
                {isAuthenticated ? (
                  <div className="space-y-6">
                    <div className="flex justify-between items-center border-b border-slate-100 pb-4">
                      <div>
                        <h2 className="text-xl font-extrabold text-slate-950 tracking-tight">1. Billing Details</h2>
                        <p className="text-xs text-slate-500 mt-1">Logged in as <span className="font-bold text-slate-900">{user?.email}</span></p>
                      </div>
                      <div className="flex items-center gap-2">
                        {(user?.accountType === 'company' || Boolean(user?.companyName)) && (
                          <span className="text-[10px] font-black uppercase tracking-wider bg-blue-50 text-blue-700 border border-blue-200 px-3 py-1 rounded-full flex items-center gap-1">
                            <Building2 className="w-3 h-3" />
                            {user?.companyName || 'Enterprise'}
                          </span>
                        )}
                        <span className="text-[10px] font-black uppercase tracking-wider bg-emerald-50 text-emerald-600 border border-emerald-200 px-3 py-1 rounded-full">
                          Authenticated User
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs pt-1">
                      {(user?.accountType === 'company' || Boolean(user?.companyName)) && (
                        <div className="sm:col-span-2">
                          <ModernFloatingInput
                            label="Company / Organization Name"
                            disabled
                            value={user?.companyName || ''}
                            icon={<Building2 className="w-4 h-4" />}
                            placeholder="Acme Corporation Ltd."
                          />
                        </div>
                      )}
                      <ModernFloatingInput
                        label="Full Legal Name"
                        disabled
                        value={user?.fullName || ''}
                        icon={<User className="w-4 h-4" />}
                        placeholder="John Doe"
                      />

                      <ModernFloatingInput
                        label="Email Address"
                        type="email"
                        disabled
                        value={user?.email || ''}
                        icon={<Mail className="w-4 h-4" />}
                        placeholder="name@company.com"
                      />

                      <ModernPhoneInput
                        label="Phone Number"
                        countries={countriesList}
                        loadingCountries={loadingCountries}
                        defaultCountryCode={selectedCountryCode}
                        value={customerInfo.phone}
                        onChange={(val) => {
                          setCustomerInfo((prev) => ({ ...prev, phone: val }));
                          setPhoneStatus('idle');
                          clearFieldError('phone');
                        }}
                        onBlur={() => {
                          if (customerInfo.phone.trim()) {
                            handleCheckPhoneAvailability(customerInfo.phone);
                          }
                        }}
                        checking={isCheckingPhone}
                        availabilityStatus={phoneStatus}
                        error={errors.phone}
                      />

                      <div className="sm:col-span-2 pt-3 border-t border-slate-100">
                        <h4 className="text-xs font-bold text-slate-800 flex items-center gap-1.5 mb-3">
                          <MapPin className="w-3.5 h-3.5 text-slate-500" /> Location Details
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <ModernCountrySelect
                            label="Country / Region"
                            countries={countriesList}
                            selectedCode={selectedCountryCode}
                            loading={loadingCountries}
                            onSelect={(c) => {
                              setSelectedCountryCode(c.code);
                              setCustomerInfo((prev) => ({ ...prev, country: c.name, state: '', city: '' }));
                              setCitiesList([]);
                              fetchProvinces(c.code);
                            }}
                          />

                          <ModernStateSelect
                            label="State / Province"
                            states={provincesList}
                            selectedState={customerInfo.state}
                            loading={loadingProvinces}
                            placeholder="Select State / Province..."
                            onSelect={(name, obj) => {
                              setCustomerInfo((prev) => ({ ...prev, state: name, city: '' }));
                              setCitiesList([]);
                              if (obj?.id) {
                                fetchCities(obj.id, obj.countryCode || selectedCountryCode, obj.code);
                              }
                            }}
                          />

                          <div>
                            <ModernCitySelect
                              label="City *"
                              cities={citiesList}
                              selectedCity={customerInfo.city}
                              loading={loadingCities}
                              placeholder="Select or enter city..."
                              onSelect={(name) => {
                                setCustomerInfo((prev) => ({ ...prev, city: name }));
                                clearFieldError('city');
                              }}
                            />
                            {errors.city && <p className="text-red-500 text-[10px] font-bold mt-1">{errors.city}</p>}
                          </div>

                          <ModernFloatingInput
                            label="Postal / ZIP Code"
                            required
                            value={customerInfo.zip}
                            onChange={(e) => {
                              setCustomerInfo({ ...customerInfo, zip: e.target.value });
                              clearFieldError('zip');
                            }}
                            icon={<MapPin className="w-4 h-4" />}
                            error={errors.zip}
                            placeholder="e.g. 10001 or 25000"
                          />

                          <div className="sm:col-span-2">
                            <ModernFloatingInput
                              label="Street Address"
                              required
                              value={customerInfo.address}
                              onChange={(e) => {
                                setCustomerInfo({ ...customerInfo, address: e.target.value });
                                clearFieldError('address');
                              }}
                              icon={<MapPin className="w-4 h-4" />}
                              error={errors.address}
                              placeholder="123 Cloud Avenue, Suite 400"
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="pt-6 flex justify-between items-center border-t border-slate-100">
                      <button onClick={prevStep} className="text-xs font-bold text-slate-500 hover:text-slate-900 transition-colors">
                        ← Back to Configuration
                      </button>
                      <button
                        onClick={nextStep}
                        className="px-6 py-3.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs uppercase tracking-wider shadow-lg shadow-blue-500/20 transition-all"
                      >
                        Continue to Order Review
                      </button>
                    </div>
                  </div>
                ) : (
                  
                  /* CASE 2: GUEST USER */
                  <div className="space-y-6">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-100 pb-4">
                      <div>
                        <h2 className="text-xl font-extrabold text-slate-950 tracking-tight">
                          {guestAuthMode === 'existing_login'
                            ? '1. Sign In to Your Existing Account'
                            : guestAuthMode === 'verify_otp'
                            ? '1. Verify Your Email Address'
                            : '1. Create Account & Billing Details'}
                        </h2>
                        <p className="text-xs text-slate-500 mt-1">
                          {guestAuthMode === 'existing_login'
                            ? 'This email is already registered on ATC Cloud. Sign in below to continue checkout without losing your cart.'
                            : guestAuthMode === 'verify_otp'
                            ? 'Enter the 6-digit verification code sent to your inbox to activate your account and proceed to review.'
                            : 'Set up your credentials to manage your server dashboard after payment.'}
                        </p>
                      </div>
                      {guestAuthMode === 'register' ? (
                        <button
                          type="button"
                          onClick={() => {
                            setExistingAccountInfo({ email: customerInfo.email.trim().toLowerCase(), provider: 'LOCAL' });
                            setGuestAuthMode('existing_login');
                            setAuthStepError('');
                            setAuthStepInfo('');
                          }}
                          className="text-xs font-bold text-blue-600 hover:text-blue-700 transition-colors self-start sm:self-auto cursor-pointer"
                        >
                          Already have an account? Log in
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setGuestAuthMode('register');
                            setExistingAccountInfo(null);
                            setAuthStepError('');
                            setAuthStepInfo('');
                          }}
                          className="text-xs font-bold text-blue-600 hover:text-blue-700 transition-colors self-start sm:self-auto cursor-pointer"
                        >
                          Use a different email
                        </button>
                      )}
                    </div>

                    {authStepError && (
                      <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
                        {authStepError}
                      </div>
                    )}

                    {authStepInfo && (
                      <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-800 text-xs font-medium">
                        {authStepInfo}
                      </div>
                    )}

                    {guestAuthMode === 'existing_login' ? (
                      <div className="space-y-4">
                        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs leading-relaxed">
                          <p className="font-bold">Account already registered</p>
                          <p className="mt-1">
                            An ATC Cloud account already exists for <strong>{existingAccountInfo?.email || customerInfo.email}</strong>. You don&apos;t need to create a new account — sign in below and your VPS configuration will stay right here.
                          </p>
                        </div>

                        {existingAccountInfo?.provider === 'GOOGLE' ? (
                          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-3">
                            <p className="text-slate-700 font-medium">
                              This account uses <strong>Google Sign-In</strong>. Continue with Google to sign in and return to checkout.
                            </p>
                            <button
                              type="button"
                              onClick={() => navigate('/login?redirect=/checkout', { state: { returnTo: '/checkout', configurationOrder: orderData } })}
                              className="px-5 py-2.5 rounded-full bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs transition-all cursor-pointer"
                            >
                              Continue to Google Sign-In →
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-4">
                            <ModernFloatingInput
                              label="Email Address"
                              type="email"
                              required
                              value={existingAccountInfo?.email || customerInfo.email}
                              onChange={(e) => {
                                const val = e.target.value;
                                setCustomerInfo({ ...customerInfo, email: val });
                                setExistingAccountInfo((prev) => ({ ...(prev || {}), email: val }));
                                setAuthStepError('');
                              }}
                              icon={<Mail className="w-4 h-4" />}
                              placeholder="name@company.com"
                            />

                            <ModernFloatingInput
                              label="Account Password"
                              type={showGuestPassword ? 'text' : 'password'}
                              required
                              value={inlineLoginPassword}
                              onChange={(e) => {
                                setInlineLoginPassword(e.target.value);
                                setAuthStepError('');
                              }}
                              icon={<Lock className="w-4 h-4" />}
                              rightElement={
                                <button
                                  type="button"
                                  onClick={() => setShowGuestPassword(!showGuestPassword)}
                                  className="text-slate-400 hover:text-slate-600 focus:outline-none"
                                >
                                  {showGuestPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              }
                              placeholder="Enter your password"
                            />

                            <div className="flex items-center justify-between text-[11px]">
                              <a href="/forgot-password" target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline font-semibold">
                                Forgot password?
                              </a>
                            </div>
                          </div>
                        )}

                        <div className="pt-6 flex justify-between items-center border-t border-slate-100">
                          <button type="button" onClick={prevStep} className="text-xs font-bold text-slate-500 hover:text-slate-900 transition-colors">
                            ← Back to Configuration
                          </button>
                          {existingAccountInfo?.provider !== 'GOOGLE' && (
                            <button
                              type="button"
                              onClick={handleInlineLogin}
                              disabled={isSubmittingAuth}
                              className="px-6 py-3.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs uppercase tracking-wider shadow-lg shadow-blue-500/20 transition-all disabled:opacity-60 flex items-center gap-2 cursor-pointer"
                            >
                              {isSubmittingAuth ? (
                                <>
                                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                  <span>Signing In...</span>
                                </>
                              ) : (
                                <span>Sign In &amp; Continue</span>
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    ) : guestAuthMode === 'verify_otp' ? (
                      <div className="space-y-4">
                        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs leading-relaxed">
                          <p className="font-bold">Verification code sent!</p>
                          <p className="mt-1">
                            We sent a 6-digit security code to <strong>{customerInfo.email.trim().toLowerCase()}</strong>. Enter it below to verify your account and proceed to Order Review.
                          </p>
                        </div>

                        <ModernFloatingInput
                          label="6-Digit Verification Code"
                          required
                          value={inlineOtpCode}
                          onChange={(e) => {
                            setInlineOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                            setAuthStepError('');
                          }}
                          maxLength={6}
                          icon={<Lock className="w-4 h-4" />}
                          placeholder="123456"
                          className="font-mono tracking-[0.35em] text-center"
                        />

                        <div className="flex items-center justify-between text-xs">
                          <button
                            type="button"
                            onClick={handleResendInlineOtp}
                            disabled={isSubmittingAuth}
                            className="text-blue-600 hover:underline font-semibold disabled:opacity-50 cursor-pointer"
                          >
                            Didn&apos;t receive a code? Resend code
                          </button>
                        </div>

                        <div className="pt-6 flex justify-between items-center border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => {
                              setGuestAuthMode('register');
                              setAuthStepError('');
                            }}
                            className="text-xs font-bold text-slate-500 hover:text-slate-900 transition-colors"
                          >
                            ← Back to Details
                          </button>
                          <button
                            type="button"
                            onClick={handleInlineVerifyOtp}
                            disabled={isSubmittingAuth || inlineOtpCode.length !== 6}
                            className="px-6 py-3.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs uppercase tracking-wider shadow-lg shadow-blue-500/20 transition-all disabled:opacity-60 flex items-center gap-2 cursor-pointer"
                          >
                            {isSubmittingAuth ? (
                              <>
                                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                <span>Verifying...</span>
                              </>
                            ) : (
                              <span>Verify &amp; Continue to Order Review</span>
                            )}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {/* Account Setup Fields */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs pt-1">
                          <ModernFloatingInput
                            label="First Name"
                            required
                            value={customerInfo.firstName}
                            onChange={(e) => {
                              setCustomerInfo({ ...customerInfo, firstName: e.target.value });
                              clearFieldError('firstName');
                            }}
                            icon={<User className="w-4 h-4" />}
                            error={errors.firstName}
                            placeholder="Alex"
                          />

                          <ModernFloatingInput
                            label="Last Name"
                            required
                            value={customerInfo.lastName}
                            onChange={(e) => {
                              setCustomerInfo({ ...customerInfo, lastName: e.target.value });
                              clearFieldError('lastName');
                            }}
                            icon={<User className="w-4 h-4" />}
                            error={errors.lastName}
                            placeholder="Morgan"
                          />

                          <div
                            onBlur={() => {
                              if (customerInfo.email.trim() && EMAIL_REGEX.test(customerInfo.email.trim())) {
                                handleCheckEmailExists(customerInfo.email);
                              }
                            }}
                          >
                            <ModernFloatingInput
                              label="Email Address (Username)"
                              type="email"
                              required
                              value={customerInfo.email}
                              onChange={(e) => {
                                setCustomerInfo({ ...customerInfo, email: e.target.value });
                                clearFieldError('email');
                                setAuthStepError('');
                              }}
                              icon={<Mail className="w-4 h-4" />}
                              error={errors.email}
                              placeholder="alex.morgan@company.com"
                            />
                            {isCheckingEmail && (
                              <p className="text-[10px] text-slate-400 font-medium mt-1">Checking email availability...</p>
                            )}
                          </div>

                          <ModernPhoneInput
                            label="Phone Number"
                            required
                            countries={countriesList}
                            loadingCountries={loadingCountries}
                            defaultCountryCode={selectedCountryCode}
                            value={customerInfo.phone}
                            onChange={(val) => {
                              setCustomerInfo((prev) => ({ ...prev, phone: val }));
                              setPhoneStatus('idle');
                              clearFieldError('phone');
                            }}
                            onBlur={() => {
                              if (customerInfo.phone.trim()) {
                                handleCheckPhoneAvailability(customerInfo.phone);
                              }
                            }}
                            checking={isCheckingPhone}
                            availabilityStatus={phoneStatus}
                            error={errors.phone}
                          />

                          <div>
                            <ModernFloatingInput
                              label="Create Password"
                              type={showGuestPassword ? "text" : "password"}
                              required
                              value={customerInfo.password}
                              onChange={(e) => {
                                setCustomerInfo({ ...customerInfo, password: e.target.value });
                                clearFieldError('password');
                              }}
                              icon={<Lock className="w-4 h-4" />}
                              rightElement={
                                <button
                                  type="button"
                                  onClick={() => setShowGuestPassword(!showGuestPassword)}
                                  className="text-slate-400 hover:text-slate-600 focus:outline-none"
                                >
                                  {showGuestPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              }
                              error={errors.password}
                              placeholder="••••••••••••"
                            />
                            {!errors.password && (
                              <p className="text-[10px] text-slate-400 mt-1">
                                Min 8 chars: uppercase, lowercase, number &amp; special character (e.g. Pass@123)
                              </p>
                            )}
                          </div>

                          <ModernFloatingInput
                            label="Confirm Password"
                            type={showGuestPassword ? "text" : "password"}
                            required
                            value={customerInfo.confirmPassword}
                            onChange={(e) => {
                              setCustomerInfo({ ...customerInfo, confirmPassword: e.target.value });
                              clearFieldError('confirmPassword');
                            }}
                            icon={<Lock className="w-4 h-4" />}
                            error={errors.confirmPassword}
                            placeholder="••••••••••••"
                          />

                          <div className="sm:col-span-2 pt-3 border-t border-slate-100">
                            <h4 className="text-xs font-bold text-slate-800 flex items-center gap-1.5 mb-3">
                              <MapPin className="w-3.5 h-3.5 text-slate-500" /> Location Details
                            </h4>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <ModernCountrySelect
                                label="Country / Region"
                                countries={countriesList}
                                selectedCode={selectedCountryCode}
                                loading={loadingCountries}
                                onSelect={(c) => {
                                  setSelectedCountryCode(c.code);
                                  setCustomerInfo((prev) => ({ ...prev, country: c.name, state: '', city: '' }));
                                  setCitiesList([]);
                                  fetchProvinces(c.code);
                                }}
                              />

                              <ModernStateSelect
                                label="State / Province"
                                states={provincesList}
                                selectedState={customerInfo.state}
                                loading={loadingProvinces}
                                placeholder="Select State / Province..."
                                onSelect={(name, obj) => {
                                  setCustomerInfo((prev) => ({ ...prev, state: name, city: '' }));
                                  setCitiesList([]);
                                  if (obj?.id) {
                                    fetchCities(obj.id, obj.countryCode || selectedCountryCode, obj.code);
                                  }
                                }}
                              />

                              <div>
                                <ModernCitySelect
                                  label="City *"
                                  cities={citiesList}
                                  selectedCity={customerInfo.city}
                                  loading={loadingCities}
                                  placeholder="Select or enter city..."
                                  onSelect={(name) => {
                                    setCustomerInfo((prev) => ({ ...prev, city: name }));
                                    clearFieldError('city');
                                  }}
                                />
                                {errors.city && <p className="text-red-500 text-[10px] font-bold mt-1">{errors.city}</p>}
                              </div>

                              <ModernFloatingInput
                                label="Postal / ZIP Code"
                                required
                                value={customerInfo.zip}
                                onChange={(e) => {
                                  setCustomerInfo({ ...customerInfo, zip: e.target.value });
                                  clearFieldError('zip');
                                }}
                                icon={<MapPin className="w-4 h-4" />}
                                error={errors.zip}
                                placeholder="60007"
                              />

                              <div className="sm:col-span-2">
                                <ModernFloatingInput
                                  label="Street Address"
                                  required
                                  value={customerInfo.address}
                                  onChange={(e) => {
                                    setCustomerInfo({ ...customerInfo, address: e.target.value });
                                    clearFieldError('address');
                                  }}
                                  icon={<MapPin className="w-4 h-4" />}
                                  error={errors.address}
                                  placeholder="123 Main St, Suite 100"
                                />
                              </div>
                            </div>
                          </div>

                          <div className="sm:col-span-2 pt-2">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={customerInfo.termsAccepted}
                                onChange={(e) => {
                                  setCustomerInfo({ ...customerInfo, termsAccepted: e.target.checked });
                                  clearFieldError('termsAccepted');
                                }}
                                className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
                              />
                              <span className="text-slate-600 text-xs font-medium">
                                I agree to the <a href="/Terms&Conditions" target="_blank" rel="noopener noreferrer" className="text-blue-600 underline font-semibold">Terms and Conditions</a>, <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-blue-600 underline font-semibold">Privacy Policy</a>, and <a href="/refund-policy" target="_blank" rel="noopener noreferrer" className="text-blue-600 underline font-semibold">Refund Policy</a>
                              </span>
                            </label>
                            {errors.termsAccepted && <p className="text-red-500 text-[10px] font-bold mt-1">{errors.termsAccepted}</p>}
                          </div>
                        </div>

                        <div className="pt-6 flex justify-between items-center border-t border-slate-100">
                          <button type="button" onClick={prevStep} className="text-xs font-bold text-slate-500 hover:text-slate-900 transition-colors">
                            ← Back to Configuration
                          </button>
                          <button
                            type="button"
                            onClick={nextStep}
                            disabled={isSubmittingAuth || isCheckingEmail}
                            className="px-6 py-3.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs uppercase tracking-wider shadow-lg shadow-blue-500/20 transition-all disabled:opacity-60 flex items-center gap-2 cursor-pointer"
                          >
                            {isSubmittingAuth ? (
                              <>
                                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                <span>Creating Account...</span>
                              </>
                            ) : (
                              <span>Continue to Order Review</span>
                            )}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}

              </div>
            )}

            {/* STEP 2: ORDER REVIEW */}
            {currentStep === 'review' && (
              <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-sm space-y-6">
                <div>
                  <h2 className="text-xl font-extrabold text-slate-950 tracking-tight">2. Review Your Order</h2>
                  <p className="text-xs text-slate-500 mt-1">Confirm your deployment details before payment.</p>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
                  <div className="bg-slate-50 p-4 border-b border-slate-200 font-bold text-slate-800 flex justify-between items-center">
                    <span>Server & Package Specifications</span>
                    <button
                      onClick={() => navigate('/configure', { state: { selectedPlan: orderData.plan } })}
                      className="text-blue-600 hover:text-blue-700 text-[11px] font-bold transition-colors"
                    >
                      Edit Package
                    </button>
                  </div>

                  <div className="p-4 space-y-3">
                    <div className="flex justify-between border-b border-slate-100 pb-2">
                      <span className="text-slate-500">Instance Base</span>
                      <span className="font-bold text-slate-900">{orderData.plan.name}</span>
                    </div>
                    <div className="flex justify-between border-b border-slate-100 pb-2">
                      <span className="text-slate-500">Operating System</span>
                      <span className="font-bold text-slate-900">{orderData.os?.name || 'Ubuntu 22.04 LTS'}</span>
                    </div>
                    {(orderData.app || orderData.appId) && (
                      <div className="flex justify-between items-center border-b border-slate-100 pb-2 bg-blue-50/70 p-2.5 rounded-lg border border-blue-100">
                        <div className="flex items-center gap-2">
                          <span className="text-blue-950 font-bold">1-Click App</span>
                          <span className="text-[9px] bg-blue-600 text-white font-extrabold px-2 py-0.5 rounded-full uppercase tracking-wider">
                            Auto-Provisioning
                          </span>
                        </div>
                        <span className="font-extrabold text-blue-900">
                          {orderData.app?.name || orderData.appId} (Pre-installed on boot)
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between border-b border-slate-100 pb-2">
                      <span className="text-slate-500">Datacenter Location</span>
                      <span className="font-bold text-slate-900">{orderData.location?.name || 'Illinois, United States (US Central)'}</span>
                    </div>
                    <div className="flex justify-between border-b border-slate-100 pb-2">
                      <span className="text-slate-500">Billing Term</span>
                      <div className="text-right">
                        <span className="font-bold text-slate-900 block">{orderData.term?.label || '1 Month'}</span>
                        <span className="text-[10px] font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200 inline-block mt-0.5">
                          Final Sale Upon Provisioning
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-xl p-4 text-xs space-y-2 bg-slate-50">
                  <div className="flex justify-between font-bold text-slate-800 border-b border-slate-200 pb-2">
                    <span>Account & Billing Contact</span>
                    <button onClick={() => setCurrentStep('details')} className="text-blue-600 hover:text-blue-700 text-[11px] font-bold transition-colors">
                      Edit
                    </button>
                  </div>
                  <p className="text-slate-900 font-bold">
                    {isAuthenticated ? (
                      <>
                        {user?.fullName}
                        {(user?.accountType === 'company' || Boolean(user?.companyName)) && user?.companyName && (
                          <span className="text-blue-600 font-semibold ml-1.5">({user.companyName})</span>
                        )}
                      </>
                    ) : (
                      `${customerInfo.firstName} ${customerInfo.lastName}`
                    )} ({isAuthenticated ? user?.email : customerInfo.email})
                  </p>
                  <p className="text-slate-600 font-medium">
                    Phone: {customerInfo.phone || 'N/A'}
                  </p>
                  <p className="text-slate-500 font-medium">
                    {customerInfo.address}, {customerInfo.city}, {customerInfo.zip}
                  </p>
                </div>

                <div className="pt-6 flex justify-between items-center border-t border-slate-100">
                  <button onClick={prevStep} className="text-xs font-bold text-slate-500 hover:text-slate-900 transition-colors">
                    ← Back
                  </button>
                  <button
                    onClick={nextStep}
                    className="px-6 py-3.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs uppercase tracking-wider shadow-lg shadow-blue-500/20 transition-all"
                  >
                    Proceed to Payment
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3: PAYMENT */}
            {currentStep === 'payment' && (
              <div className="bg-white rounded-2xl p-6 sm:p-8 border border-slate-200 shadow-sm space-y-6">
                <div>
                  <h2 className="text-xl font-extrabold text-slate-950 tracking-tight">3. Select Payment Method</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Choose your preferred payment method. Transactions are secured with AES-256-GCM encryption & PCI-DSS compliance.
                  </p>
                </div>

                {/* Error Banner */}
                {paymentError && (
                  <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-start gap-3">
                    <span className="text-base">⚠️</span>
                    <div className="flex-1">
                      <p className="font-bold">Payment Transaction Failed</p>
                      <p className="mt-0.5">{paymentError}</p>
                    </div>
                  </div>
                )}

                {/* Payment Method Selector Tabs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('card')}
                    className={`p-4 rounded-xl border font-bold flex flex-col items-center justify-center gap-1.5 transition-all ${
                      paymentMethod === 'card'
                        ? 'border-blue-600 bg-blue-50/60 text-blue-700 ring-2 ring-blue-500/20 shadow-sm'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                    }`}
                  >
                    <span className="text-lg">💳</span>
                    <span className="font-extrabold">Credit / Debit Card</span>
                    <span className="text-[10px] text-slate-400 font-medium">Visa / Mastercard / Amex (3.5% Fee)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPaymentMethod('bank_transfer')}
                    className={`p-4 rounded-xl border font-bold flex flex-col items-center justify-center gap-1.5 transition-all ${
                      paymentMethod === 'bank_transfer'
                        ? 'border-blue-600 bg-blue-50/60 text-blue-700 ring-2 ring-blue-500/20 shadow-sm'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                    }`}
                  >
                    <span className="text-lg">🏦</span>
                    <span className="font-extrabold">Direct Bank Wire</span>
                    <span className="text-[10px] text-slate-400 font-medium">Sorting A/C & Net Terms (0% Fee)</span>
                  </button>
                </div>

                {/* 1. CREDIT / DEBIT CARD PANEL */}
                {paymentMethod === 'card' && (
                  <div className="space-y-4 text-xs pt-2">
                    {stripeConfigError && (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium">
                        {stripeConfigError}
                      </div>
                    )}
                    {savedPaymentMethod?.isStripeBacked && useSavedCard ? (
                      /* Saved Card on File Banner */
                      <div className="p-4 rounded-2xl bg-gradient-to-r from-blue-50/90 to-indigo-50/90 border-2 border-blue-600 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold text-sm shadow-sm">
                              💳
                            </div>
                            <div>
                              <p className="text-xs font-bold text-slate-900">
                                {savedPaymentMethod.brand} on File (•••• {savedPaymentMethod.last4})
                              </p>
                              <p className="text-[11px] text-slate-500">
                                Expires {savedPaymentMethod.expMonth}/{savedPaymentMethod.expYear} • {savedPaymentMethod.holderName || `${customerInfo.firstName} ${customerInfo.lastName}`.trim()}
                              </p>
                            </div>
                          </div>
                          <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                            Verified
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600">
                          Your saved Stripe card on file will be charged securely for this cloud instance order.
                        </p>
                        <button
                          type="button"
                          onClick={() => setUseSavedCard(false)}
                          className="text-[11px] text-blue-600 font-semibold hover:underline cursor-pointer flex items-center gap-1"
                        >
                          + Enter a different credit or debit card
                        </button>
                      </div>
                    ) : (
                      <>
                        {savedPaymentMethod?.isStripeBacked && (
                          <div className="flex items-center justify-between pb-1">
                            <button
                              type="button"
                              onClick={() => setUseSavedCard(true)}
                              className="text-xs text-blue-600 font-semibold hover:underline cursor-pointer flex items-center gap-1"
                            >
                              ← Use saved payment method ({savedPaymentMethod.brand} •••• {savedPaymentMethod.last4})
                            </button>
                          </div>
                        )}
                        <div className="space-y-4">
                          <ModernFloatingInput
                            label="Cardholder Name"
                            required
                            value={cardDetails.name}
                            onChange={(e) => {
                              setCardDetails({ ...cardDetails, name: e.target.value });
                              clearFieldError('cardName');
                            }}
                            icon={<User className="w-4 h-4" />}
                            error={errors.cardName}
                            placeholder="e.g. Alex Morgan"
                          />

                          {/* Row 1: Stripe CardNumberElement (6 cols), CardExpiryElement (3 cols), CardCvcElement (3 cols) */}
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                            {/* Card Number */}
                            <div className="md:col-span-6">
                              <label className="block text-[11px] font-bold text-slate-700 mb-1.5">
                                Card Number <span className="text-red-500">*</span>
                              </label>
                              <div
                                className={`relative flex items-center rounded-xl border bg-white px-3.5 py-3 transition-all focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-600 ${
                                  errors.cardNumber ? 'border-red-400' : 'border-slate-200'
                                }`}
                              >
                                <CreditCard className="w-4 h-4 text-slate-400 mr-2.5 shrink-0" />
                                <div className="flex-1 min-w-0 pr-24">
                                  <CardNumberElement
                                    options={{ ...STRIPE_ELEMENT_OPTIONS, showIcon: false }}
                                    onChange={(e) => {
                                      const brandMap: Record<string, 'Visa' | 'Mastercard' | 'American Express' | 'Discover' | ''> = {
                                        visa: 'Visa',
                                        mastercard: 'Mastercard',
                                        amex: 'American Express',
                                        discover: 'Discover',
                                      };
                                      setSelectedCardBrand(brandMap[e.brand] || '');
                                      setStripeCardState((prev) => ({
                                        ...prev,
                                        numberComplete: e.complete,
                                        numberError: e.error?.message || '',
                                      }));
                                      if (e.error?.message) {
                                        setErrors((prev) => ({ ...prev, cardNumber: e.error!.message }));
                                      } else {
                                        setErrors((prev) => {
                                          const next = { ...prev };
                                          delete next.cardNumber;
                                          return next;
                                        });
                                      }
                                    }}
                                  />
                                </div>
                                <div className="absolute right-2.5 flex items-center gap-1 select-none pointer-events-none">
                                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-black tracking-tight border transition-all ${
                                    selectedCardBrand === 'Visa'
                                      ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                                      : 'bg-slate-100 text-slate-400 border-slate-200 opacity-60'
                                  }`}>
                                    VISA
                                  </span>
                                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-black tracking-tight border transition-all ${
                                    selectedCardBrand === 'Mastercard'
                                      ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                                      : 'bg-slate-100 text-slate-400 border-slate-200 opacity-60'
                                  }`}>
                                    MC
                                  </span>
                                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-black tracking-tight border transition-all ${
                                    selectedCardBrand === 'American Express'
                                      ? 'bg-sky-500 text-white border-sky-500 shadow-xs'
                                      : 'bg-slate-100 text-slate-400 border-slate-200 opacity-60'
                                  }`}>
                                    AMEX
                                  </span>
                                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-black tracking-tight border transition-all ${
                                    selectedCardBrand === 'Discover'
                                      ? 'bg-orange-500 text-white border-orange-500 shadow-xs'
                                      : 'bg-slate-100 text-slate-400 border-slate-200 opacity-60'
                                  }`}>
                                    DISC
                                  </span>
                                </div>
                              </div>
                              {errors.cardNumber && (
                                <p className="text-red-500 text-[10px] font-bold mt-1">{errors.cardNumber}</p>
                              )}
                            </div>

                            {/* Expiration Date */}
                            <div className="md:col-span-3">
                              <label className="block text-[11px] font-bold text-slate-700 mb-1.5">
                                Expiration Date <span className="text-red-500">*</span>
                              </label>
                              <div
                                className={`rounded-xl border bg-white px-3.5 py-3 transition-all focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-600 ${
                                  errors.cardExpiry ? 'border-red-400' : 'border-slate-200'
                                }`}
                              >
                                <CardExpiryElement
                                  options={STRIPE_ELEMENT_OPTIONS}
                                  onChange={(e) => {
                                    setStripeCardState((prev) => ({
                                      ...prev,
                                      expiryComplete: e.complete,
                                      expiryError: e.error?.message || '',
                                    }));
                                    if (e.error?.message) {
                                      setErrors((prev) => ({ ...prev, cardExpiry: e.error!.message }));
                                    } else {
                                      setErrors((prev) => {
                                        const next = { ...prev };
                                        delete next.cardExpiry;
                                        return next;
                                      });
                                    }
                                  }}
                                />
                              </div>
                              {errors.cardExpiry && (
                                <p className="text-red-500 text-[10px] font-bold mt-1">{errors.cardExpiry}</p>
                              )}
                            </div>

                            {/* Security code */}
                            <div className="md:col-span-3">
                              <label className="block text-[11px] font-bold text-slate-700 mb-1.5">
                                Security Code <span className="text-red-500">*</span>
                              </label>
                              <div
                                className={`relative rounded-xl border bg-white px-3.5 py-3 transition-all focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-600 ${
                                  errors.cardCvc ? 'border-red-400' : 'border-slate-200'
                                }`}
                              >
                                <div className="pr-8">
                                  <CardCvcElement
                                    options={STRIPE_ELEMENT_OPTIONS}
                                    onChange={(e) => {
                                      setStripeCardState((prev) => ({
                                        ...prev,
                                        cvcComplete: e.complete,
                                        cvcError: e.error?.message || '',
                                      }));
                                      if (e.error?.message) {
                                        setErrors((prev) => ({ ...prev, cardCvc: e.error!.message }));
                                      } else {
                                        setErrors((prev) => {
                                          const next = { ...prev };
                                          delete next.cardCvc;
                                          return next;
                                        });
                                      }
                                    }}
                                  />
                                </div>
                                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[11px] pointer-events-none select-none font-mono font-bold">
                                  CVC
                                </span>
                              </div>
                              {errors.cardCvc && (
                                <p className="text-red-500 text-[10px] font-bold mt-1">{errors.cardCvc}</p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 text-[11px] text-slate-500 pt-0.5">
                            <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span>Secured by Stripe PCI-DSS Level 1 tokenization. Your raw card details never touch our servers.</span>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* 2. DIRECT BANK WIRE TRANSFER (Sorting A/C, Net Terms) */}
                {paymentMethod === 'bank_transfer' && (
                  <div className="space-y-4 text-xs pt-2">
                    <div className="p-3.5 bg-blue-50/70 border border-blue-200 rounded-xl text-blue-900">
                      <p className="font-extrabold flex items-center gap-2">
                        <span>🏛️</span> Direct Corporate Wire / Sorting A/C Payment
                      </p>
                      <p className="text-[11px] text-blue-700 mt-1 leading-relaxed">
                        For enterprise and corporate accounts. Provide your banking coordinates below. An official invoice with Net-30 payment instructions will be dispatched to your billing contact. All account details are AES-256-GCM encrypted.
                      </p>
                    </div>

                    <div className="space-y-4">
                      <ModernFloatingInput
                        label="Bank Name"
                        required
                        value={bankDetails.bankName}
                        onChange={(e) => setBankDetails({ ...bankDetails, bankName: e.target.value })}
                        error={errors.bankName}
                        placeholder="e.g. Corporate Commercial Bank"
                      />

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <ModernFloatingInput
                          label="Sorting A/C (Sort Code / Routing)"
                          required
                          value={bankDetails.sortCode}
                          onChange={(e) => handleSortCodeChange(e.target.value)}
                          maxLength={8}
                          error={errors.sortCode}
                          placeholder="e.g. 20-04-15"
                          className="font-mono"
                        />

                        <ModernFloatingInput
                          label="Bank Account Number"
                          required
                          value={bankDetails.accountNumber}
                          onChange={(e) => setBankDetails({ ...bankDetails, accountNumber: e.target.value.replace(/[^0-9]/g, '').slice(0, 16) })}
                          maxLength={16}
                          error={errors.accountNumber}
                          placeholder="e.g. 88392019"
                          className="font-mono"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <ModernFloatingInput
                          label="Payment Due Date"
                          type="date"
                          required
                          value={bankDetails.dueDate}
                          onChange={(e) => setBankDetails({ ...bankDetails, dueDate: e.target.value })}
                          error={errors.dueDate}
                        />

                        <ModernFloatingInput
                          label="PO / Reference Number (Optional)"
                          value={bankDetails.poNumber}
                          onChange={(e) => setBankDetails({ ...bankDetails, poNumber: e.target.value })}
                          placeholder="e.g. PO-2026-9901"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* DEPLOYMENT TIMING / SCHEDULE PREFERENCE */}
                <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                      <span>⏱️</span> When would you like to deploy your server?
                    </span>
                    <span className="text-[10px] text-blue-600 font-bold bg-blue-50 px-2 py-0.5 rounded-full border border-blue-200">
                      User Flexibility
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => setDeployPreference('immediate')}
                      className={`p-3.5 rounded-xl border text-left transition-all ${
                        deployPreference === 'immediate'
                          ? 'border-blue-600 bg-white text-blue-900 font-bold shadow-xs ring-2 ring-blue-500/20'
                          : 'border-slate-200 bg-white/60 text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      <div className="font-extrabold flex items-center gap-1.5 text-slate-900">
                        <span>⚡ Deploy Immediately</span>
                      </div>
                      <p className="text-[11px] text-slate-500 font-normal mt-1 leading-relaxed">
                        Spin up your VM instance automatically on the cluster right after payment confirmation.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setDeployPreference('later')}
                      className={`p-3.5 rounded-xl border text-left transition-all ${
                        deployPreference === 'later'
                          ? 'border-blue-600 bg-white text-blue-900 font-bold shadow-xs ring-2 ring-blue-500/20'
                          : 'border-slate-200 bg-white/60 text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      <div className="font-extrabold flex items-center gap-1.5 text-slate-900">
                        <span>⏳ Purchase Now & Deploy Later</span>
                      </div>
                      <p className="text-[11px] text-slate-500 font-normal mt-1 leading-relaxed">
                        Reserve your package slot now. Configure your OS and spin up anytime from your dashboard when you get free.
                      </p>
                    </button>
                  </div>
                </div>

                <div className="pt-6 flex justify-between items-center border-t border-slate-100">
                  <button
                    type="button"
                    onClick={prevStep}
                    disabled={isProcessingPayment}
                    className="text-xs font-bold text-slate-500 hover:text-slate-900 transition-colors disabled:opacity-50"
                  >
                    ← Back to Review
                  </button>

                  <button
                    type="button"
                    onClick={handleCompleteAndDeploy}
                    disabled={isProcessingPayment}
                    className="px-8 py-3.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs uppercase tracking-wider shadow-lg shadow-emerald-500/20 transition-all disabled:opacity-60 flex items-center gap-2"
                  >
                    {isProcessingPayment ? (
                      <>
                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                        <span>{deployPreference === 'later' ? 'Processing Order...' : 'Processing & Deploying...'}</span>
                      </>
                    ) : (
                      <span>
                        {deployPreference === 'later'
                          ? `Purchase & Reserve Slot ($${finalPayableAmount.toFixed(2)}${isYearly ? ' Full Year Upfront' : isMultiYear ? ' 2-Year Term Upfront' : '/mo'})`
                          : `Complete & Deploy ($${finalPayableAmount.toFixed(2)}${isYearly ? ' Full Year Upfront' : isMultiYear ? ' 2-Year Term Upfront' : '/mo'})`}
                      </span>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* SUCCESS CONFIRMATION MODAL */}
            {paymentSuccessData && (
              <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                <div className="bg-white rounded-3xl max-w-lg w-full p-8 border border-slate-100 shadow-2xl space-y-6 animate-in fade-in zoom-in duration-200">
                  <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto text-3xl">
                    ✓
                  </div>

                  <div className="text-center space-y-2">
                    <h3 className="text-2xl font-black text-slate-950 tracking-tight">
                      {paymentSuccessData.isDeployLater
                        ? 'Package Purchased & Slot Reserved!'
                        : 'Order Confirmed & Provisioning Initialized!'}
                    </h3>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      {paymentSuccessData.isDeployLater
                        ? 'Your subscription is now active! Your VPS package slot has been reserved. Whenever you get free, you can configure your OS, credentials, or 1-click apps and launch your machine from your dashboard.'
                        : 'Your payment has been successfully recorded and your cloud VPS is now spinning up.'}
                    </p>
                  </div>

                  <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 text-xs space-y-3 font-medium">
                    <div className="flex justify-between border-b border-slate-200/60 pb-2">
                      <span className="text-slate-500">Invoice Number</span>
                      <span className="font-bold font-mono text-slate-900">{paymentSuccessData.invoiceNumber}</span>
                    </div>
                    <div className="flex justify-between border-b border-slate-200/60 pb-2">
                      <span className="text-slate-500">Transaction ID</span>
                      <span className="font-bold font-mono text-slate-900 text-[11px]">{paymentSuccessData.transactionId}</span>
                    </div>
                    <div className="flex justify-between border-b border-slate-200/60 pb-2">
                      <span className="text-slate-500">Order Subtotal</span>
                      <span className="font-bold text-slate-900">${Number(paymentSuccessData.subtotal || orderSubtotal).toFixed(2)} USD</span>
                    </div>
                    <div className="flex justify-between border-b border-slate-200/60 pb-2">
                      <span className="text-slate-500">Taxes</span>
                      <span className="font-bold text-slate-900">$0.00 USD</span>
                    </div>
                    {Number(paymentSuccessData.processingFee || 0) > 0 && (
                      <div className="flex justify-between border-b border-slate-200/60 pb-2">
                        <span className="text-slate-500">Credit Card Fee (3.5%)</span>
                        <span className="font-bold text-slate-900">+${Number(paymentSuccessData.processingFee).toFixed(2)} USD</span>
                      </div>
                    )}
                    <div className="flex justify-between border-b border-slate-200/60 pb-2">
                      <span className="text-slate-500">Total Charged</span>
                      <span className="font-bold text-emerald-600">${Number(paymentSuccessData.amount).toFixed(2)} USD</span>
                    </div>
                    <div className="flex justify-between border-b border-slate-200/60 pb-2">
                      <span className="text-slate-500">Payment Channel</span>
                      <span className="font-bold text-slate-900">{paymentSuccessData.method}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Status</span>
                      <span className="font-bold text-emerald-600">
                        {paymentSuccessData.isDeployLater ? 'Subscription Active (Ready to Deploy)' : 'Active & Provisioning'}
                      </span>
                    </div>
                    {paymentSuccessData.dueDate && (
                      <div className="flex justify-between pt-1 border-t border-slate-200/40">
                        <span className="text-slate-500">Payment Last End Date</span>
                        <span className="font-bold text-amber-600">{paymentSuccessData.dueDate}</span>
                      </div>
                    )}
                  </div>

                  <div className="p-3 bg-blue-50 border border-blue-200/70 rounded-xl text-blue-900 text-[11px] leading-relaxed space-y-1">
                    <div>📧 An official VAT invoice and payment confirmation has been dispatched to your email address.</div>
                    <div>
                      <span className="font-semibold">Link to Terms of Contract: </span>
                      <a
                        href="https://www.atechconsult.com/Terms&Conditions"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-700 underline font-semibold break-all"
                      >
                        https://www.atechconsult.com/Terms&Conditions
                      </a>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 pt-2">
                    <button
                      onClick={() => navigate('/dashboard?tab=billing')}
                      className="py-3 px-4 rounded-xl border border-slate-300 font-extrabold text-xs text-slate-700 hover:bg-slate-50 transition-colors"
                    >
                      View Invoices
                    </button>
                    <button
                      onClick={() => navigate('/dashboard')}
                      className="py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs shadow-lg shadow-blue-500/20 transition-all"
                    >
                      {paymentSuccessData.isDeployLater ? 'Go to Dashboard (Deploy Later) →' : 'Go to VPS Dashboard →'}
                    </button>
                  </div>
                </div>
              </div>
            )}

          </div>

          {/* RIGHT SIDEBAR ORDER SUMMARY */}
          <div className="lg:col-span-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xl sticky top-28 space-y-6">
              <div className="flex justify-between items-center border-b border-slate-100 pb-3">
                <h3 className="text-base font-bold text-slate-950">Order Summary</h3>
                <button
                  onClick={() => navigate('/configure', { state: { selectedPlan: orderData.plan } })}
                  className="text-blue-600 hover:text-blue-700 text-xs font-bold transition-colors"
                >
                  Edit Cart
                </button>
              </div>

              {/* Item Details */}
              <div className="space-y-3 text-xs">
                <div className="flex justify-between text-slate-600 font-medium">
                  <span>{orderData.plan.name} ({orderData.term?.label || '1 Month'})</span>
                  <span className="font-bold text-slate-900">${(Number(orderData.plan.monthlyPrice ?? orderData.plan.price ?? 0)).toFixed(2)}/mo</span>
                </div>

                <div className="flex justify-between text-slate-600">
                  <span>OS: {orderData.os?.name || 'Ubuntu 22.04'}</span>
                  <span className="font-bold text-slate-900">
                    {orderData.os?.fee ? `+$${Number(orderData.os.fee).toFixed(2)}/mo` : 'Included'}
                  </span>
                </div>

                {(orderData.app || orderData.appId) && (
                  <div className="flex justify-between text-slate-600 bg-blue-50/70 p-2 rounded-lg border border-blue-100">
                    <div>
                      <span className="font-bold text-blue-950 block">App: {orderData.app?.name || orderData.appId}</span>
                      <span className="text-[10px] text-blue-600 font-medium">Auto-installs on boot</span>
                    </div>
                    <span className="font-extrabold text-emerald-600">Free 1-Click</span>
                  </div>
                )}

                <div className="flex justify-between text-slate-600">
                  <span>Location: {orderData.location?.name || 'Illinois, United States (US Central)'}</span>
                  <span className="font-bold text-slate-900">Included</span>
                </div>

                {orderData.addons?.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Add-ons</span>
                    {orderData.addons.map((addon: any, idx: number) => (
                      <div key={idx} className="flex justify-between text-slate-600">
                        <span>{addon.name}</span>
                        <span className="font-bold text-slate-900">+${Number(addon.price || 0).toFixed(2)}/mo</span>
                      </div>
                    ))}
                  </div>
                )}

                {orderData.appliedCoupon && (
                  <div className="pt-2 border-t border-slate-100 space-y-1">
                    <div className="flex justify-between items-center text-xs text-emerald-600 font-bold">
                      <span>Promo ({orderData.appliedCoupon.code}):</span>
                      <span>-${Number(orderData.discountAmount || 0).toFixed(2)}</span>
                    </div>
                    <p className="text-[10px] text-emerald-700">
                      {isYearly || isMultiYear ? '★ Promo discount applied to Month 1 only.' : '★ Promo discount applied to Month 1.'}
                    </p>
                  </div>
                )}
              </div>

              {/* Subtotal & Taxes & Fees Breakdown */}
              <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Order Subtotal:</span>
                  <span className="font-semibold text-slate-900">${orderSubtotal.toFixed(2)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Taxes (0%):</span>
                  <span className="font-semibold text-slate-900">$0.00</span>
                </div>
                {isCardPayment && (
                  <div className="flex justify-between text-slate-600">
                    <span className="flex items-center gap-1 text-slate-700 font-medium">
                      Credit Card Fee (3.5%):
                    </span>
                    <span className="font-semibold text-slate-900">+${cardFee.toFixed(2)}</span>
                  </div>
                )}
              </div>

              {/* Total Calculation */}
              <div className="pt-3 border-t border-slate-200 space-y-1">
                <div className="flex justify-between items-baseline">
                  <div>
                    <span className="text-xs font-bold text-slate-700 block">
                      {isYearly ? 'Total Charged Today' : (isMultiYear ? 'Total Charged Today' : 'Total Due Monthly')}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {isYearly ? 'Full 1-year payment upfront' : (isMultiYear ? 'Full 2-year payment upfront' : 'Monthly billing cycle')}
                    </span>
                  </div>
                  <div className="text-right">
                    {orderData.discountAmount > 0 && (
                      <span className="text-xs line-through text-slate-400 font-semibold mr-2 block">
                        ${(Number(orderData.fullTermSubtotal || orderSubtotal) + Number(orderData.discountAmount)).toFixed(2)}
                      </span>
                    )}
                    <span className="text-3xl font-black text-slate-950 tracking-tight">
                      ${finalPayableAmount.toFixed(2)}
                    </span>
                  </div>
                </div>
                <p className="text-[10px] text-slate-400">
                  {isYearly ? 'Renews annually at standard rate.' : 'Includes full root access & automated provisioning'}
                </p>
              </div>


            </div>
          </div>

        </div>
      </main>
    </div>
  );
}