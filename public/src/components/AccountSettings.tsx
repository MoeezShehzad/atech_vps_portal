import { Link } from 'react-router-dom';
import React, { useState, useEffect } from 'react';
import { User, Phone, Lock, Building2, CheckCircle, AlertCircle, Loader2, Camera, MapPin, ShieldCheck, Key, Plus, Trash2, Copy, Check, Download, Terminal, Mail, Eye, EyeOff, CreditCard, Power, Clock, AlertTriangle, Zap, Shield } from 'lucide-react';
import { apiCall } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../utils/dateFormatter';
import {
  ModernFloatingInput,
  ModernFloatingTextarea,
  ModernCountrySelect,
  ModernStateSelect,
  ModernCitySelect,
  ModernPhoneInput,
  validateFormattedPhone,
  type CountryOption,
  type GeoItem,
} from './ModernFormControls';
import MediaActionModal, {
  INITIAL_MEDIA_MODAL_STATE,
  waitMinimumDuration,
  type MediaModalState,
} from './MediaActionModal';
import ImageLightboxModal from './ImageLightboxModal';
import StripePaymentModal from './StripePaymentModal';

interface SSHKeyItem {
  keyId: number;
  name: string;
  fingerprint: string;
  keyType: string;
  publicKey: string;
  createdAt: string;
}

interface UserProfile {
  id?: string | number;
  userId?: string | number;
  fullName?: string;
  name?: string;
  email: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  postal_code?: string;
  zip?: string;
  country?: string;
  role?: string;
  accountType?: string;
  companyName?: string;
  companySize?: string;
  avatarUrl?: string;
  companyLogoUrl?: string;
  hasPassword?: boolean;
  authProvider?: string;
}

interface FeedbackMessage {
  type: 'success' | 'error';
  text: string;
}

export default function AccountSettings() {
  const { isAuthenticated, user: authUser, updateUser } = useAuth();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [organizations, setOrganizations] = useState<any[]>([]);
  const isCompanyAccount = profile?.accountType === 'company' || authUser?.accountType === 'company' || Boolean(profile?.companyName) || organizations.some((o: any) => o.isOwner);

  // Profile details state
  const [fullName, setFullName] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [isCheckingPhone, setIsCheckingPhone] = useState<boolean>(false);
  const [phoneStatus, setPhoneStatus] = useState<'idle' | 'available' | 'taken' | 'invalid'>('idle');
  const [phoneError, setPhoneError] = useState<string>('');
  const [address, setAddress] = useState<string>('');
  const [city, setCity] = useState<string>('');
  const [stateName, setStateName] = useState<string>('');
  const [postalCode, setPostalCode] = useState<string>('');
  const [country, setCountry] = useState<string>('');
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [companyLogoPreview, setCompanyLogoPreview] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState<boolean>(false);
  const [uploadingLogo, setUploadingLogo] = useState<boolean>(false);
  const [mediaModal, setMediaModal] = useState<MediaModalState>(INITIAL_MEDIA_MODAL_STATE);
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string; caption?: string } | null>(null);

  // Geo SQL Tables State
  const [countriesList, setCountriesList] = useState<CountryOption[]>([]);
  const [loadingCountries, setLoadingCountries] = useState<boolean>(false);
  const [selectedCountryCode, setSelectedCountryCode] = useState<string>('PK');
  const [provincesList, setProvincesList] = useState<GeoItem[]>([]);
  const [loadingProvinces, setLoadingProvinces] = useState<boolean>(false);
  const [citiesList, setCitiesList] = useState<GeoItem[]>([]);
  const [loadingCities, setLoadingCities] = useState<boolean>(false);

  // Password state & visibility toggles
  const [currentPassword, setCurrentPassword] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showCurrentPassword, setShowCurrentPassword] = useState<boolean>(false);
  const [showNewPassword, setShowNewPassword] = useState<boolean>(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState<boolean>(false);

  // SSH Key management state
  const [sshKeys, setSshKeys] = useState<SSHKeyItem[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [showAddKeyModal, setShowAddKeyModal] = useState(false);
  const [showGenKeyModal, setShowGenKeyModal] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newPublicKey, setNewPublicKey] = useState('');
  const [genKeyName, setGenKeyName] = useState('');
  const [generatedKey, setGeneratedKey] = useState<{ name: string; publicKey: string; privateKey: string; fingerprint: string } | null>(null);
  const [copiedKeyId, setCopiedKeyId] = useState<number | null>(null);
  const [copiedGenPriv, setCopiedGenPriv] = useState(false);
  const [sshActionLoading, setSshActionLoading] = useState(false);

  // Status states
  const [loading, setLoading] = useState<boolean>(true);
  const [savingProfile, setSavingProfile] = useState<boolean>(false);
  const [savingPassword, setSavingPassword] = useState<boolean>(false);
  const [message, setMessage] = useState<FeedbackMessage | null>(null);

  const fetchCountries = async () => {
    try {
      setLoadingCountries(true);
      const res = await apiCall('/geo/countries');
      if (res && res.countries) {
        setCountriesList(res.countries);
      }
    } catch (err) {
      console.warn('Failed to load countries:', err);
    } finally {
      setLoadingCountries(false);
    }
  };

  const fetchProvinces = async (codeOrId: string | number) => {
    try {
      setLoadingProvinces(true);
      const param = typeof codeOrId === 'number' ? `countryId=${codeOrId}` : `countryCode=${codeOrId}`;
      const res = await apiCall(`/geo/provinces?${param}`);
      if (res && res.provinces) {
        setProvincesList(res.provinces);
      } else {
        setProvincesList([]);
      }
    } catch (err) {
      console.warn('Failed to load provinces:', err);
      setProvincesList([]);
    } finally {
      setLoadingProvinces(false);
    }
  };

  const fetchCities = async (provinceId: number | string, countryCode?: string, stateCode?: string) => {
    try {
      setLoadingCities(true);
      let url = `/geo/cities?provinceId=${encodeURIComponent(String(provinceId))}`;
      if (countryCode) url += `&countryCode=${encodeURIComponent(countryCode)}`;
      if (stateCode) url += `&stateCode=${encodeURIComponent(stateCode)}`;
      const res = await apiCall(url);
      if (res && res.cities) {
        setCitiesList(res.cities);
      } else {
        setCitiesList([]);
      }
    } catch (err) {
      console.warn('Failed to load cities:', err);
      setCitiesList([]);
    } finally {
      setLoadingCities(false);
    }
  };

  useEffect(() => {
    async function loadOrgs() {
      try {
        const res = await apiCall('/company/my-organizations');
        if (res?.success && res?.organizations) {
          setOrganizations(res.organizations);
        }
      } catch (err) {}
    }
    loadOrgs();
  }, []);

  const populateUserData = (data: UserProfile) => {
    setProfile(data);
    setFullName(data.fullName || data.name || '');
    setPhone(data.phone ?? '');
    setAddress(data.address || '');
    setCity(data.city || '');
    const userState = (data as any).state || '';
    setStateName(userState);
    setPostalCode(data.postalCode || (data as any).postal_code || (data as any).zip || '');
    const userCountry = data.country || 'Pakistan';
    setCountry(userCountry);
    setAvatarPreview(data.avatarUrl || null);
    setCompanyLogoPreview(data.companyLogoUrl || (data as any).organization?.logoUrl || null);
  };

  const fetchProfile = async () => {
    try {
      setLoading(true);

      // Check endpoints in order of standard NestJS/Express route structure
      let data: UserProfile;
      try {
        data = await apiCall('/users/me');
      } catch {
        // Fallback endpoint check if apiCall doesn't strip global prefix
        data = await apiCall('/auth/me');
      }

      populateUserData(data);

      // Keep cache synced
      const storedUser = localStorage.getItem('user');
      if (storedUser) {
        const parsed = JSON.parse(storedUser);
        localStorage.setItem('user', JSON.stringify({ ...parsed, ...data }));
      }
    } catch (err: any) {
      console.error("Profile fetch error:", err);
      // Fallback to AuthContext or localStorage if API endpoint fails
      if (authUser) {
        populateUserData(authUser as UserProfile);
      } else {
        const storedUser = localStorage.getItem('user');
        if (storedUser) populateUserData(JSON.parse(storedUser));
        else setMessage({ type: 'error', text: 'Could not load account details from backend.' });
      }
    } finally {
      setLoading(false);
    }
  };

  const fetchSSHKeys = async () => {
    try {
      setLoadingKeys(true);
      const data = await apiCall('/ssh-keys');
      if (data && data.keys) {
        setSshKeys(data.keys);
      }
    } catch (err: any) {
      console.warn('Failed to load SSH keys:', err);
    } finally {
      setLoadingKeys(false);
    }
  };


  // Subscription & Deactivation State
  interface SubscriptionInfo {
    subscriptionId: number;
    planName: string;
    monthlyPrice: number;
    currency: string;
    status: string;
    isSuspended: boolean;
    retentionDaysRemaining?: number | null;
    retentionExpiresAt?: string | null;
    startDate?: string;
    nextBillingDate?: string;
  }
  const [subInfo, setSubInfo] = useState<SubscriptionInfo | null>(null);
  const [loadingSub, setLoadingSub] = useState(false);
  const [subActionLoading, setSubActionLoading] = useState(false);
  const [showDeactivateModal, setShowDeactivateModal] = useState(false);

  const fetchSubscriptionInfo = async () => {
    try {
      setLoadingSub(true);
      const res = await apiCall('/billing/overview');
      if (res && res.subscriptions && res.subscriptions.length > 0) {
        const primary = res.subscriptions.find((s: any) => ['ACTIVE', 'TRIAL', 'SUSPENDED'].includes(s.status?.toUpperCase())) || res.subscriptions[0];
        setSubInfo(primary);
      } else {
        setSubInfo(null);
      }
    } catch (err) {
      console.warn('Failed to load subscription info:', err);
    } finally {
      setLoadingSub(false);
    }
  };

  const handleDeactivateSubscription = async () => {
    if (!subInfo) return;
    try {
      setSubActionLoading(true);
      const res = await apiCall('/billing/deactivate-subscription', {
        method: 'POST',
        body: JSON.stringify({ subscriptionId: subInfo.subscriptionId }),
      });
      setMessage({
        type: 'success',
        text: res.message || 'Subscription successfully deactivated. Recurring billing has been stopped.',
      });
      setShowDeactivateModal(false);
      await fetchSubscriptionInfo();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to deactivate subscription.' });
    } finally {
      setSubActionLoading(false);
    }
  };

  const [showStripeReactivateModal, setShowStripeReactivateModal] = useState(false);

  const handleReactivateSubscription = async () => {
    if (!subInfo) return;
    // Always open real Stripe Elements modal so customer pays via Stripe
    setShowStripeReactivateModal(true);
  };

  useEffect(() => {
    fetchProfile();
    fetchSSHKeys();
    fetchCountries();
    fetchSubscriptionInfo();
  }, [isAuthenticated]);

  // When country or countries list updates, find matching country code and load provinces
  useEffect(() => {
    if (countriesList.length > 0 && country) {
      const match = countriesList.find(
        (c) => c.name.toLowerCase() === country.toLowerCase() || c.code.toLowerCase() === country.toLowerCase()
      );
      if (match) {
        setSelectedCountryCode(match.code);
        fetchProvinces(match.code);
      } else {
        fetchProvinces(selectedCountryCode);
      }
    }
  }, [country, countriesList.length]);

  // When province list is loaded, if stateName exists, fetch its cities
  useEffect(() => {
    if (provincesList.length > 0 && stateName) {
      const match = provincesList.find(
        (p) => p.name.toLowerCase() === stateName.toLowerCase() || (p.code && p.code.toLowerCase() === stateName.toLowerCase())
      );
      if (match && match.id) {
        fetchCities(match.id, match.countryCode || selectedCountryCode, match.code);
      }
    }
  }, [stateName, provincesList.length]);

    // 1. Direct Webserver Multipart Upload for Profile Avatar
  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      setMessage({ type: 'error', text: 'Avatar image is too large. Please select an image under 10 MB.' });
      e.target.value = '';
      return;
    }

    const startTime = Date.now();
    try {
      setUploadingAvatar(true);
      setMessage(null);
      setMediaModal({
        open: true,
        phase: 'processing',
        action: 'upload',
        title: 'Uploading Profile Picture...',
        subtitle: 'Saving and syncing your photo across your workspace.',
      });

      const formData = new FormData();
      formData.append('avatar', file);

      const res = await apiCall('/users/me/avatar', {
        method: 'POST',
        body: formData,
      });

      await waitMinimumDuration(startTime, 950);

      if (res?.success && res.avatarUrl) {
        setAvatarPreview(res.avatarUrl);
        updateUser({ avatarUrl: res.avatarUrl });
        setMediaModal({
          open: true,
          phase: 'success',
          action: 'upload',
          title: 'Profile Picture Updated',
          subtitle: 'Your new profile photo is now live.',
        });
        setMessage({ type: 'success', text: 'Profile picture uploaded and saved to webserver.' });
        setTimeout(() => setMediaModal(INITIAL_MEDIA_MODAL_STATE), 750);
      } else {
        const errMsg = res?.error || 'Failed to upload profile picture.';
        setMediaModal({
          open: true,
          phase: 'error',
          action: 'upload',
          title: 'Upload Failed',
          subtitle: errMsg,
        });
        setMessage({ type: 'error', text: errMsg });
      }
    } catch (err: any) {
      await waitMinimumDuration(startTime, 600);
      const errMsg = err?.message || 'Failed to upload avatar.';
      setMediaModal({
        open: true,
        phase: 'error',
        action: 'upload',
        title: 'Upload Failed',
        subtitle: errMsg,
      });
      setMessage({ type: 'error', text: errMsg });
    } finally {
      setUploadingAvatar(false);
      e.target.value = '';
    }
  };

  const handleRemoveAvatar = async () => {
    const startTime = Date.now();
    try {
      setUploadingAvatar(true);
      setMessage(null);
      setMediaModal({
        open: true,
        phase: 'processing',
        action: 'delete',
        title: 'Removing Profile Picture...',
        subtitle: 'Cleaning up image and updating your profile.',
      });

      const res = await apiCall('/users/me/avatar', { method: 'DELETE' });
      await waitMinimumDuration(startTime, 800);

      if (res?.success) {
        setAvatarPreview(null);
        updateUser({ avatarUrl: null });
        setMediaModal({
          open: true,
          phase: 'success',
          action: 'delete',
          title: 'Profile Picture Removed',
          subtitle: 'Your profile has been reverted to default.',
        });
        setMessage({ type: 'success', text: 'Profile picture removed.' });
        setTimeout(() => setMediaModal(INITIAL_MEDIA_MODAL_STATE), 700);
      } else {
        setMediaModal(INITIAL_MEDIA_MODAL_STATE);
      }
    } catch (err: any) {
      await waitMinimumDuration(startTime, 500);
      const errMsg = err?.message || 'Failed to remove profile picture.';
      setMediaModal({
        open: true,
        phase: 'error',
        action: 'delete',
        title: 'Removal Failed',
        subtitle: errMsg,
      });
      setMessage({ type: 'error', text: errMsg });
    } finally {
      setUploadingAvatar(false);
    }
  };

  // 2. Direct Webserver Multipart Upload for Company / Organization Logo
  const handleCompanyLogoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      setMessage({ type: 'error', text: 'Company logo is too large. Please select an image under 10 MB.' });
      e.target.value = '';
      return;
    }

    const startTime = Date.now();
    try {
      setUploadingLogo(true);
      setMessage(null);
      setMediaModal({
        open: true,
        phase: 'processing',
        action: 'upload',
        title: 'Uploading Company Logo...',
        subtitle: 'Optimizing and updating your organization branding.',
      });

      const formData = new FormData();
      formData.append('logo', file);

      const res = await apiCall('/company/logo', {
        method: 'POST',
        body: formData,
      });

      await waitMinimumDuration(startTime, 950);

      if (res?.success && res.logoUrl) {
        setCompanyLogoPreview(res.logoUrl);
        updateUser({
          companyLogoUrl: res.logoUrl,
          ...(authUser?.organization
            ? { organization: { ...authUser.organization, logoUrl: res.logoUrl } }
            : {}),
        });
        setMediaModal({
          open: true,
          phase: 'success',
          action: 'upload',
          title: 'Company Logo Updated',
          subtitle: 'Your new brand logo is now live across the portal.',
        });
        setMessage({ type: 'success', text: 'Company logo uploaded and saved to webserver.' });
        setTimeout(() => setMediaModal(INITIAL_MEDIA_MODAL_STATE), 750);
      } else {
        const errMsg = res?.error || 'Failed to upload company logo.';
        setMediaModal({
          open: true,
          phase: 'error',
          action: 'upload',
          title: 'Upload Failed',
          subtitle: errMsg,
        });
        setMessage({ type: 'error', text: errMsg });
      }
    } catch (err: any) {
      await waitMinimumDuration(startTime, 600);
      const errMsg = err?.message || 'Failed to upload company logo.';
      setMediaModal({
        open: true,
        phase: 'error',
        action: 'upload',
        title: 'Upload Failed',
        subtitle: errMsg,
      });
      setMessage({ type: 'error', text: errMsg });
    } finally {
      setUploadingLogo(false);
      e.target.value = '';
    }
  };

  const handleRemoveCompanyLogo = async () => {
    const startTime = Date.now();
    try {
      setUploadingLogo(true);
      setMessage(null);
      setMediaModal({
        open: true,
        phase: 'processing',
        action: 'delete',
        title: 'Removing Company Logo...',
        subtitle: 'Clearing organization branding from storage.',
      });

      const res = await apiCall('/company/logo', { method: 'DELETE' });
      await waitMinimumDuration(startTime, 800);

      if (res?.success) {
        setCompanyLogoPreview(null);
        updateUser({
          companyLogoUrl: null,
          ...(authUser?.organization
            ? { organization: { ...authUser.organization, logoUrl: null } }
            : {}),
        });
        setMediaModal({
          open: true,
          phase: 'success',
          action: 'delete',
          title: 'Company Logo Removed',
          subtitle: 'Workspace branding has been reset to default.',
        });
        setMessage({ type: 'success', text: 'Company logo removed.' });
        setTimeout(() => setMediaModal(INITIAL_MEDIA_MODAL_STATE), 700);
      } else {
        setMediaModal(INITIAL_MEDIA_MODAL_STATE);
      }
    } catch (err: any) {
      await waitMinimumDuration(startTime, 500);
      const errMsg = err?.message || 'Failed to remove company logo.';
      setMediaModal({
        open: true,
        phase: 'error',
        action: 'delete',
        title: 'Removal Failed',
        subtitle: errMsg,
      });
      setMessage({ type: 'error', text: errMsg });
    } finally {
      setUploadingLogo(false);
    }
  };
      
  const handleCheckPhoneAvailability = async (rawPhone: string): Promise<boolean> => {
    const trimmed = rawPhone.trim();
    if (!trimmed) {
      setPhoneStatus('idle');
      setPhoneError('');
      return true;
    }

    const fmt = validateFormattedPhone(trimmed, countriesList, selectedCountryCode);
    if (!fmt.valid) {
      setPhoneStatus('invalid');
      setPhoneError(fmt.error || 'Enter a valid phone number.');
      return false;
    }

    setIsCheckingPhone(true);
    try {
      const res = await apiCall('/auth/check-phone', {
        method: 'POST',
        body: JSON.stringify({
          phone: trimmed,
          excludeUserId: profile?.userId || profile?.id,
        }),
      });
      if (res?.exists) {
        setPhoneStatus('taken');
        setPhoneError(res.message || 'This phone number is already registered to another account.');
        return false;
      }
      setPhoneStatus('available');
      setPhoneError('');
      return true;
    } catch (err: any) {
      if (err?.message && /already registered/i.test(err.message)) {
        setPhoneStatus('taken');
        setPhoneError(err.message);
        return false;
      }
      return true;
    } finally {
      setIsCheckingPhone(false);
    }
  };

  // Live debounced duplicate phone check while typing in Account Settings
  useEffect(() => {
    const trimmed = phone.trim();
    if (!trimmed) {
      setPhoneStatus('idle');
      setPhoneError('');
      return;
    }
    const fmt = validateFormattedPhone(trimmed, countriesList, selectedCountryCode);
    if (!fmt.valid) return;

    const timer = setTimeout(() => {
      handleCheckPhoneAvailability(trimmed);
    }, 350);
    return () => clearTimeout(timer);
  }, [phone, selectedCountryCode, countriesList.length, profile?.userId]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSavingProfile(true);
      setMessage(null);

      if (phone.trim()) {
        const phoneOk = await handleCheckPhoneAvailability(phone);
        if (!phoneOk) {
          setMessage({ type: 'error', text: 'Please enter a valid, unique phone number before saving.' });
          return;
        }
      }

      // Send both postalCode and postal_code to ensure full compatibility with Express/Prisma
      const payload = {
        fullName,
        phone,
        address,
        city,
        state: stateName,
        postalCode,
        postal_code: postalCode,
        country,
        avatarUrl: avatarPreview,
      };

      // Try PATCH first, fallback to PUT if route demands full replacement
      let responseData;
      try {
        responseData = await apiCall('/users/me', {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } catch {
        responseData = await apiCall('/users/me', {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      }

      const updatedUser: UserProfile = responseData.user || responseData;
      
      // Update local component state
      setProfile((prev) => (prev ? { ...prev, ...updatedUser } : updatedUser));

      // Update global AuthContext state so memory context stays synced
      if (updateUser) {
        updateUser(updatedUser as any);
      }

      // Update localStorage cache
      const storedUser = localStorage.getItem('user');
      if (storedUser) {
        const parsed = JSON.parse(storedUser);
        localStorage.setItem('user', JSON.stringify({ ...parsed, ...payload }));
      }

      setMessage({ type: 'success', text: 'Profile details updated successfully!' });
    } catch (err: any) {
      console.error("Profile update error:", err);
      setMessage({ type: 'error', text: err.message || 'Failed to update profile details in database.' });
    } finally {
      setSavingProfile(false);
    }
  };

  // Password detector: Check explicit flag or fallback to authProvider
  const userHasPassword = profile?.hasPassword !== undefined 
    ? profile.hasPassword 
    : profile?.authProvider !== 'google';

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();

    if (userHasPassword && !currentPassword) {
      setMessage({ type: 'error', text: 'Please enter your current password.' });
      return;
    }
    if (!newPassword || newPassword.length < 8) {
      setMessage({ type: 'error', text: 'New password must be at least 8 characters long.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setMessage({ type: 'error', text: 'New password and confirm password do not match.' });
      return;
    }

    try {
      setSavingPassword(true);
      setMessage(null);

      await apiCall('/users/me/password', {
        method: 'PATCH',
        body: JSON.stringify({
          ...(userHasPassword && { currentPassword }),
          newPassword,
        }),
      });

      setProfile((prev) => (prev ? { ...prev, hasPassword: true } : prev));
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setMessage({
        type: 'success',
        text: userHasPassword ? 'Password updated successfully!' : 'Password set successfully!',
      });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to update password. Please try again.' });
    } finally {
      setSavingPassword(false);
    }
  };

  const handleAddSSHKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim() || !newPublicKey.trim()) return;
    try {
      setSshActionLoading(true);
      await apiCall('/ssh-keys', {
        method: 'POST',
        body: JSON.stringify({ name: newKeyName.trim(), publicKey: newPublicKey.trim() }),
      });
      setNewKeyName('');
      setNewPublicKey('');
      setShowAddKeyModal(false);
      setMessage({ type: 'success', text: 'SSH public key registered successfully!' });
      await fetchSSHKeys();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to add SSH key.' });
    } finally {
      setSshActionLoading(false);
    }
  };

  const handleGenerateSSHKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!genKeyName.trim()) return;
    try {
      setSshActionLoading(true);
      const data = await apiCall('/ssh-keys/generate', {
        method: 'POST',
        body: JSON.stringify({ name: genKeyName.trim() }),
      });
      setGeneratedKey({
        name: genKeyName.trim(),
        publicKey: data.key.publicKey,
        privateKey: data.privateKey,
        fingerprint: data.key.fingerprint,
      });
      setMessage({ type: 'success', text: 'Ed25519 SSH key pair generated! Download the private key now.' });
      await fetchSSHKeys();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to generate SSH key pair.' });
    } finally {
      setSshActionLoading(false);
    }
  };

  const handleDeleteSSHKey = async (keyId: number) => {
    if (!confirm('Are you sure you want to delete this SSH key? Virtual machines configured with it will not be affected.')) return;
    try {
      await apiCall(`/ssh-keys/${keyId}`, { method: 'DELETE' });
      setSshKeys((prev) => prev.filter((k) => k.keyId !== keyId));
      setMessage({ type: 'success', text: 'SSH key deleted successfully.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to delete SSH key.' });
    }
  };

  const handleDownloadPrivateKey = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'application/x-pem-file' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${filename.replace(/\s+/g, '_').toLowerCase()}.pem`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopyText = (text: string, id?: number) => {
    navigator.clipboard.writeText(text);
    if (id !== undefined) {
      setCopiedKeyId(id);
      setTimeout(() => setCopiedKeyId(null), 2000);
    } else {
      setCopiedGenPriv(true);
      setTimeout(() => setCopiedGenPriv(false), 2000);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px] text-slate-500 gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
        <span className="text-sm font-medium">Loading user account...</span>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900 dark:text-white font-poppins">Account Settings</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Manage your profile information, location details, and security.</p>
      </div>

      {message && (
        <div
          className={`p-4 rounded-xl border flex items-center gap-3 text-xs font-medium ${
            message.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
              : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
          }`}
        >
          {message.type === 'success' ? (
            <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{message.text}</span>
        </div>
      )}


      {/* Main Profile & Personal Details */}
      <form onSubmit={handleSaveProfile} className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2">
            <User className="w-4 h-4 text-slate-500 dark:text-slate-400" /> {isCompanyAccount ? 'Company Administrator Profile' : 'Personal Details'}
          </h3>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-400 rounded-full text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            {isCompanyAccount ? 'COMPANY' : (profile?.role?.toUpperCase() || 'USER ACCOUNT')}
          </span>
        </div>

        {/* Images & Branding Upload Section (Stored directly on webserver) */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 p-4 rounded-2xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800">
          {/* User Profile Avatar Card */}
          <div className="flex items-start gap-4">
            <div className="relative shrink-0">
              <div
                onClick={() => {
                  if (avatarPreview && !uploadingAvatar) {
                    setPreviewImage({
                      src: avatarPreview,
                      alt: fullName || 'Profile Picture',
                      caption: fullName || 'Profile Picture',
                    });
                  }
                }}
                title={avatarPreview ? 'Click to view full image' : undefined}
                className={`w-18 h-18 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden text-slate-400 dark:text-slate-500 font-bold text-xl shadow-xs transition-all ${avatarPreview ? 'cursor-zoom-in hover:ring-2 hover:ring-blue-500/50' : ''}`}
              >
                {uploadingAvatar ? (
                  <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                ) : avatarPreview ? (
                  <img src={avatarPreview} alt="Avatar" className="w-full h-full object-cover" />
                ) : (
                  (fullName || 'U').charAt(0).toUpperCase()
                )}
              </div>
              <label 
                title="Upload profile picture"
                className="absolute -bottom-1 -right-1 p-1.5 bg-blue-600 text-white rounded-xl cursor-pointer hover:bg-blue-700 transition-all shadow-sm flex items-center justify-center"
              >
                <Camera className="w-3.5 h-3.5" />
                <input 
                  type="file" 
                  accept="image/jpeg,image/png,image/webp,image/gif" 
                  className="hidden" 
                  disabled={uploadingAvatar}
                  onChange={handleAvatarChange} 
                />
              </label>
            </div>
            <div className="space-y-1">
              <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-blue-600" />
                Personal Profile Picture
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Stored on webserver. PNG, JPG, or WEBP up to 10MB.
              </p>
              {avatarPreview && (
                <button
                  type="button"
                  onClick={handleRemoveAvatar}
                  disabled={uploadingAvatar}
                  className="text-[11px] font-semibold text-rose-600 hover:text-rose-700 dark:text-rose-400 hover:underline pt-0.5 inline-block cursor-pointer"
                >
                  Remove picture
                </button>
              )}
            </div>
          </div>

          {/* Company / Organization Logo Card (Shown for Company Accounts / Workspaces) */}
          {isCompanyAccount && (
            <div className="flex items-start gap-4 border-t md:border-t-0 md:border-l border-slate-200/80 dark:border-slate-700/80 pt-4 md:pt-0 md:pl-5">
              <div className="relative shrink-0">
                <div
                  onClick={() => {
                    if (companyLogoPreview && !uploadingLogo) {
                      setPreviewImage({
                        src: companyLogoPreview,
                        alt: 'Company Logo',
                        caption: profile?.companyName || authUser?.companyName || 'Company Logo',
                      });
                    }
                  }}
                  title={companyLogoPreview ? 'Click to view full logo' : undefined}
                  className={`w-40 sm:w-48 h-20 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2 flex items-center justify-center overflow-hidden text-slate-400 dark:text-slate-500 font-bold shadow-xs transition-all ${companyLogoPreview ? 'cursor-zoom-in hover:ring-2 hover:ring-blue-500/50' : ''}`}
                >
                  {uploadingLogo ? (
                    <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                  ) : companyLogoPreview ? (
                    <img src={companyLogoPreview} alt="Company Logo" className="max-w-full max-h-full object-contain" />
                  ) : (
                    <div className="flex flex-col items-center justify-center text-slate-400 gap-1">
                      <Building2 className="w-6 h-6 text-blue-600/70" />
                      <span className="text-[10px] font-medium">No Logo</span>
                    </div>
                  )}
                </div>
                <label 
                  title="Upload company logo"
                  className="absolute -bottom-1 -right-1 p-1.5 bg-blue-600 text-white rounded-xl cursor-pointer hover:bg-blue-700 transition-all shadow-sm flex items-center justify-center"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <input 
                    type="file" 
                    accept="image/jpeg,image/png,image/webp,image/svg+xml" 
                    className="hidden" 
                    disabled={uploadingLogo}
                    onChange={handleCompanyLogoChange} 
                  />
                </label>
              </div>
              <div className="space-y-1">
                <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-blue-600" />
                  Company / Brand Logo
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Displayed in sidebar and team workspace. Up to 10MB.
                </p>
                {companyLogoPreview && (
                  <button
                    type="button"
                    onClick={handleRemoveCompanyLogo}
                    disabled={uploadingLogo}
                    className="text-[11px] font-semibold text-rose-600 hover:text-rose-700 dark:text-rose-400 hover:underline pt-0.5 inline-block cursor-pointer"
                  >
                    Remove logo
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <ModernFloatingInput
            label={isCompanyAccount ? 'Company / Administrator Name' : 'Full Legal Name'}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            icon={<User className="w-4 h-4" />}
            placeholder="e.g. Alex Morgan"
          />

          <ModernFloatingInput
            label="Email Address (Read-only)"
            type="email"
            value={profile?.email || ''}
            disabled
            icon={<Mail className="w-4 h-4" />}
            placeholder="name@company.com"
          />

          <div className="sm:col-span-2">
            <ModernPhoneInput
              label="Phone Number (Optional)"
              countries={countriesList}
              loadingCountries={loadingCountries}
              defaultCountryCode={selectedCountryCode}
              value={phone}
              onChange={(val) => {
                setPhone(val);
                setPhoneStatus('idle');
                setPhoneError('');
              }}
              onBlur={() => {
                if (phone.trim()) {
                  handleCheckPhoneAvailability(phone);
                }
              }}
              checking={isCheckingPhone}
              availabilityStatus={phoneStatus}
              error={phoneError}
            />
          </div>
        </div>

        {/* Location Section */}
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-4">
          <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" /> Location Details
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Country / Region */}
            <ModernCountrySelect
              label="Country / Region"
              countries={countriesList}
              selectedCode={selectedCountryCode}
              loading={loadingCountries}
              onSelect={(c) => {
                setSelectedCountryCode(c.code);
                setCountry(c.name);
                setStateName('');
                setCity('');
                setCitiesList([]);
                fetchProvinces(c.code);
              }}
            />

            {/* State / Province */}
            <ModernStateSelect
              label="State / Province"
              states={provincesList}
              selectedState={stateName}
              loading={loadingProvinces}
              placeholder="Select State / Province..."
              onSelect={(name, obj) => {
                setStateName(name);
                setCity('');
                setCitiesList([]);
                if (obj?.id) {
                  fetchCities(obj.id, obj.countryCode || selectedCountryCode, obj.code);
                }
              }}
            />

            {/* City */}
            <ModernCitySelect
              label="City"
              cities={citiesList}
              selectedCity={city}
              loading={loadingCities}
              placeholder="Select or enter city..."
              onSelect={(name) => setCity(name)}
            />

            {/* Postal / ZIP Code */}
            <ModernFloatingInput
              label="Postal / ZIP Code"
              value={postalCode}
              onChange={(e) => setPostalCode(e.target.value)}
              icon={<MapPin className="w-4 h-4" />}
              placeholder="e.g. 10001 or 60490"
            />

            {/* Street Address (comes after City) */}
            <div className="sm:col-span-2">
              <ModernFloatingInput
                label="Street Address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                icon={<MapPin className="w-4 h-4" />}
                placeholder="123 Cloud Avenue, Suite 400"
              />
            </div>
          </div>
        </div>

        <button
          type="submit"
          disabled={savingProfile}
          className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
        >
          {savingProfile && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          Save Profile Changes
        </button>
      </form>

      {/* Password & Security Credentials */}
      <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2">
            <Lock className="w-4 h-4 text-slate-500 dark:text-slate-400" /> Security Credentials
          </h3>
          {!userHasPassword && (
            <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1 rounded-lg border border-amber-200 dark:border-amber-800/60">
              Signed in with Google
            </span>
          )}
        </div>

        <form onSubmit={handleSavePassword} className="space-y-4 max-w-md">
          {userHasPassword && (
            <ModernFloatingInput
              label="Current Password"
              type={showCurrentPassword ? "text" : "password"}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              icon={<Lock className="w-4 h-4" />}
              placeholder="••••••••••••"
              rightElement={
                <button
                  type="button"
                  onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                  className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 focus:outline-none"
                >
                  {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              }
            />
          )}

          <ModernFloatingInput
            label={userHasPassword ? 'New Password' : 'Create Account Password'}
            type={showNewPassword ? "text" : "password"}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            icon={<Lock className="w-4 h-4" />}
            placeholder="••••••••••••"
            rightElement={
              <button
                type="button"
                onClick={() => setShowNewPassword(!showNewPassword)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 focus:outline-none"
              >
                {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            }
          />

          <ModernFloatingInput
            label="Confirm Password"
            type={showConfirmPassword ? "text" : "password"}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            icon={<Lock className="w-4 h-4" />}
            placeholder="••••••••••••"
            rightElement={
              <button
                type="button"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 focus:outline-none"
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            }
          />

          <button
            type="submit"
            disabled={savingPassword}
            className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            {savingPassword && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {userHasPassword ? 'Update Password' : 'Set Password'}
          </button>
        </form>
      </div>

      {/* SSH Public Keys Management Card */}
      <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2">
              <Key className="w-4 h-4 text-blue-600 dark:text-blue-400" /> SSH Public Keys
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Manage public SSH keys for secure, password-less terminal authentication to your virtual machines.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                setGenKeyName(`key-${new Date().toISOString().slice(0, 10)}`);
                setGeneratedKey(null);
                setShowGenKeyModal(true);
              }}
              className="px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Generate Key Pair</span>
            </button>
            <button
              onClick={() => setShowAddKeyModal(true)}
              className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add SSH Key</span>
            </button>
          </div>
        </div>

        {/* SSH Keys List */}
        {loadingKeys ? (
          <div className="py-8 flex items-center justify-center text-slate-400 dark:text-slate-500 gap-2 text-xs">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            <span>Loading SSH keys...</span>
          </div>
        ) : sshKeys.length === 0 ? (
          <div className="py-8 px-4 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30">
            <Key className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300">No SSH Keys Registered</h4>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-sm mx-auto mt-1">
              Add your existing public SSH key or generate a high-security key pair to deploy VPS instances with passwordless authentication.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {sshKeys.map((k) => (
              <div key={k.keyId} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-900 dark:text-white">{k.name}</span>
                    <span className="text-[10px] font-mono px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-md border border-slate-200 dark:border-slate-700">
                      {k.keyType}
                    </span>
                    <span className="text-[10px] text-slate-400 dark:text-slate-500">
                      Added {formatDate(k.createdAt)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="text-[11px] font-mono text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 select-all">
                      {k.fingerprint}
                    </code>
                  </div>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-center">
                  <button
                    onClick={() => handleCopyText(k.publicKey, k.keyId)}
                    title="Copy Public Key"
                    className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-all flex items-center gap-1 text-xs cursor-pointer"
                  >
                    {copiedKeyId === k.keyId ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        <span className="text-emerald-600 font-semibold text-[11px]">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span className="text-[11px]">Copy</span>
                      </>
                    )}
                  </button>
                  <button
                    onClick={() => handleDeleteSSHKey(k.keyId)}
                    title="Delete SSH Key"
                    className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition-all cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Subscription & Data Preservation Section */}
      <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-slate-500 dark:text-slate-400" /> Subscription & Plan Management
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Manage your active compute plan, auto-renewal settings, and 90-day data preservation.
            </p>
          </div>
          {subInfo && (
            <div>
              {subInfo.status?.toUpperCase() === 'SUSPENDED' ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800">
                  <Clock className="w-3 h-3" /> Suspended
                </span>
              ) : subInfo.status?.toUpperCase() === 'TRIAL' ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-400 border border-purple-200 dark:border-purple-800">
                  <Zap className="w-3 h-3" /> 30-Day Free Trial
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
                  <CheckCircle className="w-3 h-3" /> Active Plan
                </span>
              )}
            </div>
          )}
        </div>

        {loadingSub ? (
          <div className="py-6 flex items-center justify-center text-slate-400 gap-2 text-xs">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            <span>Loading subscription status...</span>
          </div>
        ) : subInfo ? (
          <div className="space-y-4">
            {/* Plan Details Card */}
            <div className="p-4 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-slate-900 dark:text-white">{subInfo.planName}</span>
                  <span className="text-xs font-semibold text-blue-600 dark:text-blue-400">
                    ${subInfo.monthlyPrice?.toFixed(2)} {subInfo.currency || 'USD'}/mo
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {subInfo.status?.toUpperCase() === 'SUSPENDED'
                    ? `Suspended. ${subInfo.retentionDaysRemaining ?? 90} days remaining.`
                    : `Renews on ${subInfo.nextBillingDate ? formatDate(subInfo.nextBillingDate) : 'End of Cycle'}`}
                </p>
              </div>

              {subInfo.status?.toUpperCase() === 'SUSPENDED' ? (
                <button
                  type="button"
                  onClick={handleReactivateSubscription}
                  disabled={subActionLoading}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {subActionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Reactivate
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowDeactivateModal(true)}
                  disabled={subActionLoading}
                  className="px-4 py-2 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Power className="w-3.5 h-3.5 text-rose-600" />
                  Deactivate
                </button>
              )}
            </div>

            <p className="text-[11px] text-slate-400 dark:text-slate-500 pt-1">
              Cancellation and retention terms are governed by our{' '}
              <Link to="/Terms&Conditions" className="text-blue-600 dark:text-blue-400 underline underline-offset-2">
                Terms and Conditions
              </Link>.
            </p>
          </div>
        ) : (
          <div className="py-6 px-4 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30">
            <CreditCard className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300">No Active Subscription</h4>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-sm mx-auto mt-1">
              You do not currently have an active compute subscription. Deploy an instance from the dashboard to get started.
            </p>
          </div>
        )}
      </div>

      {/* Deactivate Subscription Confirmation Modal */}
      {showDeactivateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full border border-slate-200 dark:border-slate-800 shadow-2xl p-6 relative animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400 font-bold text-base mb-2">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h3>Deactivate Subscription</h3>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-5">
              Are you sure you want to deactivate your <strong>{subInfo?.planName || 'Cloud VPS'}</strong> subscription? Recurring billing will stop immediately.
            </p>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowDeactivateModal(false)}
                disabled={subActionLoading}
                className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-xl transition-all cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeactivateSubscription}
                disabled={subActionLoading}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {subActionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Deactivate
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add SSH Key Modal */}
      {showAddKeyModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full border border-slate-200 dark:border-slate-800 shadow-2xl p-6 relative animate-in fade-in zoom-in-95 duration-200">
            <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1">Add Public SSH Key</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
              Paste your OpenSSH public key (typically found in <code className="bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded text-slate-700 dark:text-slate-300">~/.ssh/id_rsa.pub</code> or <code className="bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded text-slate-700 dark:text-slate-300">~/.ssh/id_ed25519.pub</code>).
            </p>

            <form onSubmit={handleAddSSHKey} className="space-y-4 pt-1">
              <ModernFloatingInput
                label="Key Name / Identifier"
                required
                placeholder="e.g. Work MacBook Pro, Office Desktop"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                icon={<Key className="w-4 h-4" />}
              />

              <ModernFloatingTextarea
                label="Public Key Content"
                required
                rows={4}
                placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI... user@example.com"
                value={newPublicKey}
                onChange={(e) => setNewPublicKey(e.target.value)}
                className="font-mono text-xs"
              />

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAddKeyModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sshActionLoading}
                  className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  {sshActionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Save Public Key
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Generate SSH Key Pair Modal */}
      {showGenKeyModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full border border-slate-200 dark:border-slate-800 shadow-2xl p-6 relative animate-in fade-in zoom-in-95 duration-200">
            <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1">Generate Ed25519 SSH Key Pair</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
              Create an elliptic-curve SSH key pair. The public key is saved to your account, and you receive the private key.
            </p>

            {!generatedKey ? (
              <form onSubmit={handleGenerateSSHKey} className="space-y-4 pt-1">
                <ModernFloatingInput
                  label="Key Label"
                  required
                  placeholder="e.g. My Laptop Key Pair"
                  value={genKeyName}
                  onChange={(e) => setGenKeyName(e.target.value)}
                  icon={<Key className="w-4 h-4" />}
                />

                <div className="p-3 bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800/60 rounded-xl text-xs text-blue-800 dark:text-blue-300 space-y-1">
                  <span className="font-bold flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" /> High Security Ed25519
                  </span>
                  <p className="text-[11px] text-blue-700 dark:text-blue-400">
                    Modern Ed25519 keys provide the strongest security and fastest authentication speed available in OpenSSH.
                  </p>
                </div>

                <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setShowGenKeyModal(false)}
                    className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={sshActionLoading}
                    className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    {sshActionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Generate Key Pair
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <div className="p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl text-xs text-amber-900 dark:text-amber-200 space-y-1">
                  <span className="font-bold flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
                    <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" /> Download Private Key Immediately
                  </span>
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed">
                    This private key will <strong>never be shown again</strong>. For strict security, private keys are never stored on our servers. Download it now to retain access.
                  </p>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Key Fingerprint</label>
                  <code className="block text-[11px] font-mono text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 p-2 rounded-lg border border-slate-200 dark:border-slate-700">
                    {generatedKey.fingerprint}
                  </code>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    onClick={() => handleDownloadPrivateKey(generatedKey.name, generatedKey.privateKey)}
                    className="flex-1 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Download className="w-4 h-4" /> Download Private Key (.pem)
                  </button>
                  <button
                    onClick={() => handleCopyText(generatedKey.privateKey)}
                    className="px-4 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {copiedGenPriv ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                    <span>{copiedGenPriv ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                <div className="flex justify-end pt-3 border-t border-slate-100 dark:border-slate-800">
                  <button
                    onClick={() => {
                      setShowGenKeyModal(false);
                      setGeneratedKey(null);
                    }}
                    className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-700 text-white rounded-xl text-xs font-semibold transition-all cursor-pointer"
                  >
                    Done & Close
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Smooth Upload / Delete Processing Popup */}
      <MediaActionModal
        state={mediaModal}
        onClose={() => setMediaModal(INITIAL_MEDIA_MODAL_STATE)}
      />

      {/* Full-Size Image Lightbox Preview */}
      <ImageLightboxModal
        src={previewImage?.src || null}
        alt={previewImage?.alt || 'Preview'}
        caption={previewImage?.caption}
        onClose={() => setPreviewImage(null)}
      />

      {subInfo && (
        <StripePaymentModal
          open={showStripeReactivateModal}
          onClose={() => setShowStripeReactivateModal(false)}
          onSuccess={async () => {
            setShowStripeReactivateModal(false);
            setMessage({
              type: 'success',
              text: 'Payment verified via Stripe! Subscription reactivated and all VM controls unlocked.',
            });
            await fetchSubscriptionInfo();
          }}
          subscriptionId={subInfo.subscriptionId}
          source="portal"
          planName={subInfo.planName}
          amountUsd={Number(subInfo.monthlyPrice || 0)}
          customerEmail={profile?.email}
          customerName={profile?.fullName}
          title="Reactivate Subscription via Stripe"
          subtitle={`${subInfo.planName} · Real Stripe Card Charge`}
        />
      )}
    </div>
  );
}
