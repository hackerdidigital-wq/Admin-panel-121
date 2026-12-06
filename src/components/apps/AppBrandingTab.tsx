import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Image as ImageIcon,
  Monitor,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  Save,
  Smartphone,
  Sun,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import { useToast } from '../common/Toast';
import { apiRequest } from '../../lib/api';

export interface AppBrandingPayload {
  appId: number;
  app_uid?: string;
  package_name?: string;
  app_name?: string;
  appName: string;
  tagline: string;
  headline?: string;
  subheadline?: string;
  badgeText?: string;
  shortDescription: string;
  logoUrl: string;
  logoPath?: string;
  logoFileId: number | null;
  homeImageUrl: string;
  homeImagePath?: string;
  homeImageFileId: number | null;
  homeTitle: string;
  homeSubtitle: string;
  splashImageUrl: string;
  splashImagePath?: string;
  splashImageFileId: number | null;
  splashTitle: string;
  splashSubtitle: string;
  splashBgColor: string;
  splashDurationMs: number;
  splashShowLoader: boolean;
  themeMode: 'light' | 'dark' | 'system';
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  backgroundColor: string;
  surfaceColor: string;
  textColor: string;
  supportEmail: string;
  supportPhone: string;
  websiteUrl: string;
  privacyPolicyUrl: string;
  termsUrl: string;
  playStoreUrl: string;
  appStoreUrl: string;
  shareTitle: string;
  shareMessage: string;
  copyrightText: string;
  customFields: Record<string, string | number | boolean>;
  revision: number;
  updated_at?: string;
}

interface CustomRow {
  key: string;
  value: string;
}

interface LiveSdkBrandingCheckResult {
  httpStatus: number;
  ok: boolean;
  remoteConfigStatus: number;
  remoteConfigMatches: boolean;
  syncedAt: string;
  endpointUrl: string;
  payload: {
    ok?: boolean;
    app_name?: string;
    package_name?: string;
    theme_mode?: string;
    primary_color_hex?: string;
    accent_color_hex?: string;
    logo_url?: string;
    home_image_url?: string;
    splash_image_url?: string;
    revision?: number;
    colors?: Record<string, string>;
    splash?: Record<string, unknown>;
    home_screen?: Record<string, unknown>;
    links?: Record<string, string>;
    custom?: Record<string, unknown>;
  };
}

const LIGHT_PRESET = {
  themeMode: 'light' as const,
  primaryColor: '#2563eb',
  secondaryColor: '#0f172a',
  accentColor: '#10b981',
  backgroundColor: '#ffffff',
  surfaceColor: '#f8fafc',
  textColor: '#0f172a',
};

const DARK_PRESET = {
  themeMode: 'dark' as const,
  primaryColor: '#3b82f6',
  secondaryColor: '#e2e8f0',
  accentColor: '#34d399',
  backgroundColor: '#0b1120',
  surfaceColor: '#111827',
  textColor: '#f8fafc',
};

function toColorPickerHex(raw: string, fallback: string): string {
  const s = (raw || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
  if (/^#[0-9a-fA-F]{8}$/.test(s)) return `#${s.slice(3)}`;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return fallback;
}

function toCssColor(raw: string, fallback: string): string {
  const s = (raw || '').trim();
  if (/^#[0-9a-fA-F]{8}$/.test(s)) {
    const a = parseInt(s.slice(1, 3), 16) / 255;
    const r = parseInt(s.slice(3, 5), 16);
    const g = parseInt(s.slice(5, 7), 16);
    const b = parseInt(s.slice(7, 9), 16);
    return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
  }
  return s || fallback;
}

export const AppBrandingTab: React.FC<{
  appId: number;
  appName: string;
  appUid: string;
  packageName: string;
  initialBranding?: AppBrandingPayload | null;
  canManage: boolean;
  canUploadFiles: boolean;
  onBrandingSaved?: () => Promise<void> | void;
}> = ({
  appId,
  appName: initialAppName,
  packageName,
  initialBranding,
  canManage,
  canUploadFiles,
  onBrandingSaved,
}) => {
  const { pushToast } = useToast();

  const [loading, setLoading] = useState(!initialBranding);
  const [saving, setSaving] = useState(false);
  const [uploadingSlot, setUploadingSlot] = useState<'logo' | 'home' | 'splash' | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [previewScreen, setPreviewScreen] = useState<'home' | 'splash'>('home');

  // Identity
  const [appName, setAppName] = useState(initialBranding?.appName || initialAppName || '');
  const [tagline, setTagline] = useState(initialBranding?.tagline || '');
  const [headline, setHeadline] = useState(initialBranding?.headline || '');
  const [subheadline, setSubheadline] = useState(initialBranding?.subheadline || '');
  const [badgeText, setBadgeText] = useState(initialBranding?.badgeText || '');
  const [shortDescription, setShortDescription] = useState(initialBranding?.shortDescription || '');
  const [copyrightText, setCopyrightText] = useState(initialBranding?.copyrightText || '');

  // Logo, Home Screen & Loading/Splash Screen
  const [logoUrl, setLogoUrl] = useState(initialBranding?.logoPath || initialBranding?.logoUrl || '');
  const [logoFileId, setLogoFileId] = useState<number | null>(initialBranding?.logoFileId ?? null);

  const [homeImageUrl, setHomeImageUrl] = useState(
    initialBranding?.homeImagePath || initialBranding?.homeImageUrl || ''
  );
  const [homeImageFileId, setHomeImageFileId] = useState<number | null>(
    initialBranding?.homeImageFileId ?? null
  );
  const [homeTitle, setHomeTitle] = useState(initialBranding?.homeTitle || '');
  const [homeSubtitle, setHomeSubtitle] = useState(initialBranding?.homeSubtitle || '');

  const [splashImageUrl, setSplashImageUrl] = useState(
    initialBranding?.splashImagePath || initialBranding?.splashImageUrl || ''
  );
  const [splashImageFileId, setSplashImageFileId] = useState<number | null>(
    initialBranding?.splashImageFileId ?? null
  );
  const [splashTitle, setSplashTitle] = useState(initialBranding?.splashTitle || '');
  const [splashSubtitle, setSplashSubtitle] = useState(initialBranding?.splashSubtitle || '');
  const [splashBgColor, setSplashBgColor] = useState(initialBranding?.splashBgColor || '#0f172a');
  const [splashDurationMs, setSplashDurationMs] = useState(
    String(initialBranding?.splashDurationMs ?? 2000)
  );
  const [splashShowLoader, setSplashShowLoader] = useState(
    initialBranding?.splashShowLoader ?? true
  );

  // Light / Dark Theme & Colors
  const [themeMode, setThemeMode] = useState<'light' | 'dark' | 'system'>(
    initialBranding?.themeMode || 'system'
  );
  const [primaryColor, setPrimaryColor] = useState(initialBranding?.primaryColor || '#2563eb');
  const [secondaryColor, setSecondaryColor] = useState(
    initialBranding?.secondaryColor || '#0f172a'
  );
  const [accentColor, setAccentColor] = useState(initialBranding?.accentColor || '#10b981');
  const [backgroundColor, setBackgroundColor] = useState(
    initialBranding?.backgroundColor || '#ffffff'
  );
  const [surfaceColor, setSurfaceColor] = useState(initialBranding?.surfaceColor || '#f8fafc');
  const [textColor, setTextColor] = useState(initialBranding?.textColor || '#0f172a');

  // Support, Store Links & Share
  const [supportEmail, setSupportEmail] = useState(initialBranding?.supportEmail || '');
  const [supportPhone, setSupportPhone] = useState(initialBranding?.supportPhone || '');
  const [websiteUrl, setWebsiteUrl] = useState(initialBranding?.websiteUrl || '');
  const [privacyPolicyUrl, setPrivacyPolicyUrl] = useState(initialBranding?.privacyPolicyUrl || '');
  const [termsUrl, setTermsUrl] = useState(initialBranding?.termsUrl || '');
  const [playStoreUrl, setPlayStoreUrl] = useState(initialBranding?.playStoreUrl || '');
  const [appStoreUrl, setAppStoreUrl] = useState(initialBranding?.appStoreUrl || '');
  const [shareTitle, setShareTitle] = useState(initialBranding?.shareTitle || '');
  const [shareMessage, setShareMessage] = useState(initialBranding?.shareMessage || '');

  // Custom fields
  const [customRows, setCustomRows] = useState<CustomRow[]>(() =>
    Object.entries(initialBranding?.customFields || {}).map(([key, val]) => ({
      key,
      value: String(val),
    }))
  );
  const [newCustomKey, setNewCustomKey] = useState('');
  const [newCustomValue, setNewCustomValue] = useState('');
  const [revision, setRevision] = useState<number>(initialBranding?.revision ?? 1);

  // Live SDK verification
  const [sdkChecking, setSdkChecking] = useState(false);
  const [sdkCheck, setSdkCheck] = useState<LiveSdkBrandingCheckResult | null>(null);
  const [showRawSdkJson, setShowRawSdkJson] = useState(false);

  const hydrateFromBranding = useCallback(
    (b: AppBrandingPayload) => {
      setAppName(b.appName || b.app_name || initialAppName || '');
      setTagline(b.tagline || '');
      setHeadline(b.headline || '');
      setSubheadline(b.subheadline || '');
      setBadgeText(b.badgeText || '');
      setShortDescription(b.shortDescription || '');
      setCopyrightText(b.copyrightText || '');
      setLogoUrl(b.logoPath || b.logoUrl || '');
      setLogoFileId(b.logoFileId ?? null);
      setHomeImageUrl(b.homeImagePath || b.homeImageUrl || '');
      setHomeImageFileId(b.homeImageFileId ?? null);
      setHomeTitle(b.homeTitle || '');
      setHomeSubtitle(b.homeSubtitle || '');
      setSplashImageUrl(b.splashImagePath || b.splashImageUrl || '');
      setSplashImageFileId(b.splashImageFileId ?? null);
      setSplashTitle(b.splashTitle || '');
      setSplashSubtitle(b.splashSubtitle || '');
      setSplashBgColor(b.splashBgColor || '#0f172a');
      setSplashDurationMs(String(b.splashDurationMs ?? 2000));
      setSplashShowLoader(b.splashShowLoader ?? true);
      setThemeMode(b.themeMode || 'system');
      setPrimaryColor(b.primaryColor || '#2563eb');
      setSecondaryColor(b.secondaryColor || '#0f172a');
      setAccentColor(b.accentColor || '#10b981');
      setBackgroundColor(b.backgroundColor || '#ffffff');
      setSurfaceColor(b.surfaceColor || '#f8fafc');
      setTextColor(b.textColor || '#0f172a');
      setSupportEmail(b.supportEmail || '');
      setSupportPhone(b.supportPhone || '');
      setWebsiteUrl(b.websiteUrl || '');
      setPrivacyPolicyUrl(b.privacyPolicyUrl || '');
      setTermsUrl(b.termsUrl || '');
      setPlayStoreUrl(b.playStoreUrl || '');
      setAppStoreUrl(b.appStoreUrl || '');
      setShareTitle(b.shareTitle || '');
      setShareMessage(b.shareMessage || '');
      setCustomRows(
        Object.entries(b.customFields || {}).map(([key, val]) => ({
          key,
          value: String(val),
        }))
      );
      setRevision(b.revision ?? 1);
    },
    [initialAppName]
  );

  const loadBranding = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ branding: AppBrandingPayload }>(`/apps/${appId}/branding`);
      if (res.branding) {
        hydrateFromBranding(res.branding);
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to load app branding',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [appId, hydrateFromBranding, pushToast]);

  useEffect(() => {
    if (initialBranding) {
      hydrateFromBranding(initialBranding);
      setLoading(false);
    } else {
      void loadBranding();
    }
  }, [initialBranding, hydrateFromBranding, loadBranding]);

  const runLiveSdkVerify = useCallback(
    async (silent = false) => {
      if (!packageName) return;
      setSdkChecking(true);
      try {
        const ts = Date.now();
        const brandingUrl = `/api/v1/sdk/branding?package_name=${encodeURIComponent(packageName)}&_ts=${ts}`;
        const rcUrl = `/api/v1/sdk/remote-config?package_name=${encodeURIComponent(packageName)}&_ts=${ts}`;
        const [brandingRes, rcRes] = await Promise.all([
          fetch(brandingUrl, { cache: 'no-store' }),
          fetch(rcUrl, { cache: 'no-store' }),
        ]);
        const brandingJson = (await brandingRes.json()) as LiveSdkBrandingCheckResult['payload'];
        const rcJson = (await rcRes.json()) as {
          app_name?: string;
          branding?: { revision?: number; theme_mode?: string };
        };
        const matches =
          rcRes.ok &&
          rcJson.app_name === brandingJson.app_name &&
          rcJson.branding?.revision === brandingJson.revision;

        setSdkCheck({
          httpStatus: brandingRes.status,
          ok: brandingRes.ok,
          remoteConfigStatus: rcRes.status,
          remoteConfigMatches: matches,
          syncedAt: new Date().toISOString(),
          endpointUrl: `${window.location.origin}/api/v1/sdk/branding?package_name=${encodeURIComponent(packageName)}`,
          payload: brandingJson,
        });
        if (!silent) {
          pushToast({
            type: brandingRes.ok ? 'success' : 'error',
            title: brandingRes.ok
              ? `Live SDK verified (${brandingJson.app_name} · rev ${brandingJson.revision})`
              : `SDK returned HTTP ${brandingRes.status}`,
          });
        }
      } catch (err) {
        if (!silent) {
          pushToast({
            type: 'error',
            title: 'Live SDK verification failed',
            description: err instanceof Error ? err.message : undefined,
          });
        }
      } finally {
        setSdkChecking(false);
      }
    },
    [packageName, pushToast]
  );

  const handleUploadAsset = async (
    slot: 'logo' | 'home' | 'splash',
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      pushToast({ type: 'error', title: 'Please select a PNG, JPEG, WEBP, or SVG image.' });
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      pushToast({ type: 'error', title: 'Image must be 4 MB or smaller.' });
      return;
    }

    setUploadingSlot(slot);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file'));
        reader.readAsDataURL(file);
      });

      const res = await apiRequest<{
        file: { id: number; sdkMediaUrl: string; absoluteUrl: string };
      }>('/files/upload', {
        method: 'POST',
        body: JSON.stringify({
          appId,
          filename: file.name,
          mimeType: file.type,
          base64Data: dataUrl,
          isPublic: true,
        }),
      });

      const resolvedUrl = res.file.sdkMediaUrl || res.file.absoluteUrl;
      if (slot === 'logo') {
        setLogoFileId(res.file.id);
        setLogoUrl(resolvedUrl);
      } else if (slot === 'home') {
        setHomeImageFileId(res.file.id);
        setHomeImageUrl(resolvedUrl);
      } else {
        setSplashImageFileId(res.file.id);
        setSplashImageUrl(resolvedUrl);
      }
      pushToast({
        type: 'success',
        title: `Uploaded ${file.name}`,
        description: 'Click "Save & Sync Branding" to push this change live to the app.',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Image upload failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setUploadingSlot(null);
    }
  };

  const handleApplyPreset = (preset: 'light' | 'dark') => {
    const p = preset === 'dark' ? DARK_PRESET : LIGHT_PRESET;
    setThemeMode(p.themeMode);
    setPrimaryColor(p.primaryColor);
    setSecondaryColor(p.secondaryColor);
    setAccentColor(p.accentColor);
    setBackgroundColor(p.backgroundColor);
    setSurfaceColor(p.surfaceColor);
    setTextColor(p.textColor);
  };

  const handleAddCustomField = () => {
    const cleanKey = newCustomKey.trim();
    if (!cleanKey) return;
    setCustomRows((prev) => [
      ...prev.filter((row) => row.key !== cleanKey),
      { key: cleanKey, value: newCustomValue.trim() },
    ]);
    setNewCustomKey('');
    setNewCustomValue('');
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appName.trim()) {
      pushToast({ type: 'error', title: 'App Name cannot be empty.' });
      return;
    }
    setSaving(true);
    try {
      const customObj: Record<string, string | number | boolean> = {};
      for (const row of customRows) {
        const k = row.key.trim();
        if (!k) continue;
        const v = row.value.trim();
        if (v === 'true') customObj[k] = true;
        else if (v === 'false') customObj[k] = false;
        else if (v !== '' && !Number.isNaN(Number(v)) && /^-?\d+(\.\d+)?$/.test(v)) {
          customObj[k] = Number(v);
        } else {
          customObj[k] = v;
        }
      }

      const res = await apiRequest<{ branding: AppBrandingPayload }>(`/apps/${appId}/branding`, {
        method: 'PUT',
        body: JSON.stringify({
          appName: appName.trim(),
          tagline: tagline.trim(),
          headline: headline.trim(),
          subheadline: subheadline.trim(),
          badgeText: badgeText.trim(),
          shortDescription: shortDescription.trim(),
          logoUrl: logoUrl.trim(),
          logoFileId,
          homeImageUrl: homeImageUrl.trim(),
          homeImageFileId,
          homeTitle: homeTitle.trim(),
          homeSubtitle: homeSubtitle.trim(),
          splashImageUrl: splashImageUrl.trim(),
          splashImageFileId,
          splashTitle: splashTitle.trim(),
          splashSubtitle: splashSubtitle.trim(),
          splashBgColor,
          splashDurationMs: Number(splashDurationMs) || 2000,
          splashShowLoader,
          themeMode,
          primaryColor,
          secondaryColor,
          accentColor,
          backgroundColor,
          surfaceColor,
          textColor,
          supportEmail: supportEmail.trim(),
          supportPhone: supportPhone.trim(),
          websiteUrl: websiteUrl.trim(),
          privacyPolicyUrl: privacyPolicyUrl.trim(),
          termsUrl: termsUrl.trim(),
          playStoreUrl: playStoreUrl.trim(),
          appStoreUrl: appStoreUrl.trim(),
          shareTitle: shareTitle.trim(),
          shareMessage: shareMessage.trim(),
          copyrightText: copyrightText.trim(),
          customFields: customObj,
        }),
      });

      if (res.branding) {
        hydrateFromBranding(res.branding);
      }
      pushToast({
        type: 'success',
        title: `Synced "${appName.trim()}" branding live (rev ${res.branding?.revision ?? revision + 1})`,
        description: 'Connected app SDK endpoints now serve the updated name, images, and theme.',
      });
      await onBrandingSaved?.();
      await runLiveSdkVerify(true);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to save app branding',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const copyUrl = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      pushToast({ type: 'success', title: `Copied ${label}` });
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      pushToast({ type: 'error', title: 'Clipboard permission denied' });
    }
  };

  const brandingEndpoint = `${window.location.origin}/api/v1/sdk/branding?package_name=${encodeURIComponent(packageName)}`;
  const effectivePreviewDark = themeMode === 'dark';
  const simBg = backgroundColor || (effectivePreviewDark ? '#0b1120' : '#ffffff');
  const simSurface = surfaceColor || (effectivePreviewDark ? '#111827' : '#f8fafc');
  const simText = textColor || (effectivePreviewDark ? '#f8fafc' : '#0f172a');

  if (loading) {
    return (
      <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-12 items-start">
      {/* Left 7 Columns: Editor Form */}
      <form onSubmit={handleSaveBranding} className="space-y-5 lg:col-span-7 min-w-0">
        {/* 1. App Name & Identity */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                App Identity &amp; Display Name
              </h2>
              <p className="text-slate-500">
                Rename the connected app and set its tagline shown on home &amp; about screens.
              </p>
            </div>
            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
              Revision #{revision}
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="brand-app-name" className="block font-medium text-slate-700 dark:text-slate-300">
                App Name *
              </label>
              <input
                id="brand-app-name"
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
                required
                placeholder="Candy Mind Match"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="brand-tagline" className="block font-medium text-slate-700 dark:text-slate-300">
                Tagline / Subtitle
              </label>
              <input
                id="brand-tagline"
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                placeholder="Play, Compete & Win"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="brand-headline" className="block font-medium text-slate-700 dark:text-slate-300">
                Hero Headline (<code className="font-mono">headline</code>)
              </label>
              <input
                id="brand-headline"
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                placeholder="Sweet Puzzle Adventures"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="brand-subheadline" className="block font-medium text-slate-700 dark:text-slate-300">
                Subheadline (<code className="font-mono">subheadline</code>)
              </label>
              <input
                id="brand-subheadline"
                value={subheadline}
                onChange={(e) => setSubheadline(e.target.value)}
                placeholder="Match, blast & climb the leaderboard"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="brand-badge-text" className="block font-medium text-slate-700 dark:text-slate-300">
                Badge Text (<code className="font-mono">badge_text</code>)
              </label>
              <input
                id="brand-badge-text"
                value={badgeText}
                onChange={(e) => setBadgeText(e.target.value)}
                placeholder="SEASON 2 LIVE"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="brand-short-desc" className="block font-medium text-slate-700 dark:text-slate-300">
                Short App Description
              </label>
              <textarea
                id="brand-short-desc"
                rows={2}
                value={shortDescription}
                onChange={(e) => setShortDescription(e.target.value)}
                placeholder="Description synced to connected app about page"
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="brand-copyright" className="block font-medium text-slate-700 dark:text-slate-300">
                Footer / Copyright Text
              </label>
              <input
                id="brand-copyright"
                value={copyrightText}
                onChange={(e) => setCopyrightText(e.target.value)}
                placeholder="© 2026 CyberKing Studio"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>
        </section>

        {/* 2. App Logo, Home Screen Photo & Loading / Splash Screen */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              App Logo, Home Screen Photo &amp; Loading Screen
            </h2>
            <p className="text-slate-500">
              Upload images directly (hosted publicly over CORS for your app) or paste an HTTPS image URL.
            </p>
          </div>

          {/* App Logo */}
          <div className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                1. App Logo / Icon
              </span>
              {logoUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setLogoUrl('');
                    setLogoFileId(null);
                  }}
                  className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                >
                  Remove Logo
                </button>
              )}
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950">
                {logoUrl ? (
                  <img src={logoUrl} alt="App logo preview" className="h-full w-full object-cover" />
                ) : (
                  <ImageIcon className="h-5 w-5 text-slate-400" />
                )}
              </div>
              <div className="min-w-0 w-full flex-1 flex flex-wrap items-center gap-2">
                <input
                  aria-label="App Logo URL"
                  value={logoUrl}
                  onChange={(e) => {
                    setLogoUrl(e.target.value);
                    if (!e.target.value.includes('/api/v1/sdk/media/')) setLogoFileId(null);
                  }}
                  placeholder="https://... or upload PNG/JPG/WEBP"
                  className="h-9 min-w-0 w-full sm:w-auto flex-1 rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                {canManage && canUploadFiles && (
                  <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0">
                    <Upload className="h-3.5 w-3.5" />
                    {uploadingSlot === 'logo' ? 'Uploading...' : 'Upload Logo'}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={uploadingSlot !== null}
                      onChange={(e) => void handleUploadAsset('logo', e)}
                    />
                  </label>
                )}
              </div>
            </div>
          </div>

          {/* Home Screen Photo */}
          <div className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                2. Home Screen Photo / Hero Image
              </span>
              {homeImageUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setHomeImageUrl('');
                    setHomeImageFileId(null);
                  }}
                  className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                >
                  Remove Home Photo
                </button>
              )}
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="flex h-16 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950">
                {homeImageUrl ? (
                  <img
                    src={homeImageUrl}
                    alt="Home screen photo preview"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <ImageIcon className="h-5 w-5 text-slate-400" />
                )}
              </div>
              <div className="min-w-0 w-full flex-1 flex flex-wrap items-center gap-2">
                <input
                  aria-label="Home Screen Photo URL"
                  value={homeImageUrl}
                  onChange={(e) => {
                    setHomeImageUrl(e.target.value);
                    if (!e.target.value.includes('/api/v1/sdk/media/')) setHomeImageFileId(null);
                  }}
                  placeholder="https://... or upload Home Screen image"
                  className="h-9 min-w-0 w-full sm:w-auto flex-1 rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                {canManage && canUploadFiles && (
                  <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0">
                    <Upload className="h-3.5 w-3.5" />
                    {uploadingSlot === 'home' ? 'Uploading...' : 'Upload Home Photo'}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={uploadingSlot !== null}
                      onChange={(e) => void handleUploadAsset('home', e)}
                    />
                  </label>
                )}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                value={homeTitle}
                onChange={(e) => setHomeTitle(e.target.value)}
                placeholder="Home Screen Headline (e.g. Welcome Back)"
                className="h-9 rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                value={homeSubtitle}
                onChange={(e) => setHomeSubtitle(e.target.value)}
                placeholder="Home Screen Subtext"
                className="h-9 rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          {/* Loading / Splash Screen */}
          <div className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                3. Loading / Splash Screen Photo &amp; Timing
              </span>
              {splashImageUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setSplashImageUrl('');
                    setSplashImageFileId(null);
                  }}
                  className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                >
                  Remove Loading Image
                </button>
              )}
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="flex h-16 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950">
                {splashImageUrl ? (
                  <img
                    src={splashImageUrl}
                    alt="Splash screen preview"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <ImageIcon className="h-5 w-5 text-slate-400" />
                )}
              </div>
              <div className="min-w-0 w-full flex-1 flex flex-wrap items-center gap-2">
                <input
                  aria-label="Loading Screen Photo URL"
                  value={splashImageUrl}
                  onChange={(e) => {
                    setSplashImageUrl(e.target.value);
                    if (!e.target.value.includes('/api/v1/sdk/media/')) setSplashImageFileId(null);
                  }}
                  placeholder="https://... or upload Loading / Splash image"
                  className="h-9 min-w-0 w-full sm:w-auto flex-1 rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                {canManage && canUploadFiles && (
                  <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0">
                    <Upload className="h-3.5 w-3.5" />
                    {uploadingSlot === 'splash' ? 'Uploading...' : 'Upload Splash Photo'}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={uploadingSlot !== null}
                      onChange={(e) => void handleUploadAsset('splash', e)}
                    />
                  </label>
                )}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <input
                value={splashTitle}
                onChange={(e) => setSplashTitle(e.target.value)}
                placeholder="Loading Screen Title"
                className="h-9 rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                value={splashSubtitle}
                onChange={(e) => setSplashSubtitle(e.target.value)}
                placeholder="Loading Text (e.g. Preparing resources...)"
                className="h-9 rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3 items-center">
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Splash Background Color"
                  value={toColorPickerHex(splashBgColor, '#0f172a')}
                  onChange={(e) => setSplashBgColor(e.target.value)}
                  className="h-9 w-10 cursor-pointer rounded border border-slate-200 bg-transparent p-0.5 dark:border-slate-700"
                />
                <input
                  value={splashBgColor}
                  onChange={(e) => setSplashBgColor(e.target.value)}
                  placeholder="#0f172a or #AARRGGBB"
                  className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <input
                  type="number"
                  min={500}
                  max={15000}
                  step={100}
                  aria-label="Splash Duration Milliseconds"
                  value={splashDurationMs}
                  onChange={(e) => setSplashDurationMs(e.target.value)}
                  placeholder="2000"
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={splashShowLoader}
                  onChange={(e) => setSplashShowLoader(e.target.checked)}
                />
                Show Loading Spinner
              </label>
            </div>
          </div>
        </section>

        {/* 3. Light / Dark Mode & Color Palette */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Light / Dark Mode &amp; App Colors
              </h2>
              <p className="text-slate-500">
                Switch connected app theme mode and brand palette in real time.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleApplyPreset('light')}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 font-medium hover:bg-slate-50 dark:border-slate-700"
              >
                <Sun className="h-3.5 w-3.5 text-amber-500" />
                Light Preset
              </button>
              <button
                type="button"
                onClick={() => handleApplyPreset('dark')}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 font-medium hover:bg-slate-50 dark:border-slate-700"
              >
                <Moon className="h-3.5 w-3.5 text-blue-500" />
                Dark Preset
              </button>
            </div>
          </div>

          <div className="inline-flex max-w-full flex-wrap gap-1 rounded-lg border border-slate-200 p-1 dark:border-slate-700">
            {[
              { id: 'light' as const, label: 'Light Mode', icon: Sun },
              { id: 'dark' as const, label: 'Dark Mode', icon: Moon },
              { id: 'system' as const, label: 'System Auto', icon: Monitor },
            ].map((mode) => {
              const Icon = mode.icon;
              const active = themeMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => setThemeMode(mode.id)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 font-medium whitespace-nowrap ${
                    active
                      ? 'bg-slate-900 text-white dark:bg-blue-600'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {mode.label}
                </button>
              );
            })}
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            {[
              {
                label: 'Primary Color (primary_color_hex)',
                aria: 'Primary Color',
                value: primaryColor,
                set: setPrimaryColor,
              },
              {
                label: 'Secondary Color (secondary_color_hex)',
                aria: 'Secondary Color',
                value: secondaryColor,
                set: setSecondaryColor,
              },
              {
                label: 'Accent Color (accent_color_hex)',
                aria: 'Accent Color',
                value: accentColor,
                set: setAccentColor,
              },
              {
                label: 'Background Color (background_color_hex)',
                aria: 'Background Color',
                value: backgroundColor,
                set: setBackgroundColor,
              },
              {
                label: 'Surface / Card (surface_color_hex)',
                aria: 'Surface / Card Color',
                value: surfaceColor,
                set: setSurfaceColor,
              },
              {
                label: 'Text Color (text_color_hex)',
                aria: 'Text Color',
                value: textColor,
                set: setTextColor,
              },
            ].map((c) => (
              <div key={c.aria}>
                <label className="block font-medium text-slate-700 dark:text-slate-300">
                  {c.label}
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={c.aria}
                    value={toColorPickerHex(c.value, '#2563eb')}
                    onChange={(e) => c.set(e.target.value)}
                    className="h-9 w-10 shrink-0 cursor-pointer rounded border border-slate-200 bg-transparent p-0.5 dark:border-slate-700"
                  />
                  <input
                    aria-label={`${c.aria} Hex`}
                    value={c.value}
                    onChange={(e) => c.set(e.target.value)}
                    placeholder="#RRGGBB or #AARRGGBB"
                    className="h-9 w-full rounded-lg border border-slate-200 px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 4. Support, Links, Share & Custom Branding Fields */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            Support, Store Links, Share Copy &amp; Custom Fields
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block font-medium">Support Email</label>
              <input
                type="email"
                value={supportEmail}
                onChange={(e) => setSupportEmail(e.target.value)}
                placeholder="support@yourapp.com"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block font-medium">Support Phone / WhatsApp</label>
              <input
                value={supportPhone}
                onChange={(e) => setSupportPhone(e.target.value)}
                placeholder="+91 9876543210"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block font-medium">Website URL</label>
              <input
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                placeholder="https://yourapp.com"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block font-medium">Privacy Policy URL</label>
              <input
                value={privacyPolicyUrl}
                onChange={(e) => setPrivacyPolicyUrl(e.target.value)}
                placeholder="https://yourapp.com/privacy"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block font-medium">Terms URL</label>
              <input
                value={termsUrl}
                onChange={(e) => setTermsUrl(e.target.value)}
                placeholder="https://yourapp.com/terms"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block font-medium">Play Store URL</label>
              <input
                value={playStoreUrl}
                onChange={(e) => setPlayStoreUrl(e.target.value)}
                placeholder="https://play.google.com/store/apps/details?id=..."
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block font-medium">App Store URL (iOS)</label>
              <input
                value={appStoreUrl}
                onChange={(e) => setAppStoreUrl(e.target.value)}
                placeholder="https://apps.apple.com/app/..."
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block font-medium">Share App Title</label>
              <input
                value={shareTitle}
                onChange={(e) => setShareTitle(e.target.value)}
                placeholder="Download our app"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium">Share App Message</label>
            <input
              value={shareMessage}
              onChange={(e) => setShareMessage(e.target.value)}
              placeholder="Try this app and earn rewards!"
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <div className="space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            <p className="font-medium text-slate-800 dark:text-slate-200">
              Custom App Settings (Key / Value)
            </p>
            {customRows.map((row, idx) => (
              <div key={`${row.key}-${idx}`} className="flex flex-wrap items-center gap-2">
                <input
                  value={row.key}
                  onChange={(e) => {
                    const next = [...customRows];
                    next[idx] = { ...row, key: e.target.value };
                    setCustomRows(next);
                  }}
                  className="h-8 w-full sm:w-44 min-w-0 rounded-md border border-slate-200 px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  value={row.value}
                  onChange={(e) => {
                    const next = [...customRows];
                    next[idx] = { ...row, value: e.target.value };
                    setCustomRows(next);
                  }}
                  className="h-8 flex-1 min-w-0 rounded-md border border-slate-200 px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
                <button
                  type="button"
                  onClick={() => setCustomRows((prev) => prev.filter((_, i) => i !== idx))}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 text-red-600 hover:bg-red-50 dark:border-slate-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={newCustomKey}
                onChange={(e) => setNewCustomKey(e.target.value)}
                placeholder="custom_key (e.g. show_banner_btn)"
                className="h-8 w-full sm:w-48 min-w-0 rounded-md border border-slate-200 px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                value={newCustomValue}
                onChange={(e) => setNewCustomValue(e.target.value)}
                placeholder="value (true / text / number)"
                className="h-8 flex-1 min-w-0 rounded-md border border-slate-200 px-2.5 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="button"
                onClick={handleAddCustomField}
                className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-200 px-2.5 font-medium hover:bg-slate-50 dark:border-slate-700 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Field
              </button>
            </div>
          </div>
        </section>

        {canManage && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs text-slate-500">
              Saves directly to D1 and updates <code className="font-mono">/api/v1/sdk/branding</code> &amp;{' '}
              <code className="font-mono">/api/v1/sdk/remote-config</code> immediately.
            </p>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-600 px-5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Save className="h-4 w-4" />
              {saving ? 'Saving & Syncing...' : 'Save & Sync Branding Live'}
            </button>
          </div>
        )}
      </form>

      {/* Right 5 Columns: Live Mobile App Preview + Live SDK Endpoint Verifier */}
      <div className="space-y-5 lg:col-span-5 lg:sticky lg:top-6 min-w-0">
        {/* Live App Preview Card */}
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Connected App Live Preview
              </h2>
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 p-0.5 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setPreviewScreen('home')}
                className={`h-7 rounded-md px-2.5 text-[11px] font-medium ${
                  previewScreen === 'home'
                    ? 'bg-slate-900 text-white dark:bg-blue-600'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Home Screen
              </button>
              <button
                type="button"
                onClick={() => setPreviewScreen('splash')}
                className={`h-7 rounded-md px-2.5 text-[11px] font-medium ${
                  previewScreen === 'splash'
                    ? 'bg-slate-900 text-white dark:bg-blue-600'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Loading Screen
              </button>
            </div>
          </div>

          <div className="mx-auto w-full max-w-[300px] overflow-hidden rounded-2xl border-2 border-slate-300 shadow-sm dark:border-slate-700">
            {previewScreen === 'splash' ? (
              <div
                className="flex min-h-[380px] flex-col items-center justify-center p-6 text-center transition-colors"
                style={{ backgroundColor: splashBgColor || '#0f172a', color: '#ffffff' }}
              >
                {splashImageUrl ? (
                  <img
                    src={splashImageUrl}
                    alt="Splash screen preview"
                    className="mb-4 max-h-40 w-full rounded-xl object-cover"
                  />
                ) : logoUrl ? (
                  <img
                    src={logoUrl}
                    alt="App logo preview"
                    className="mb-4 h-16 w-16 rounded-2xl object-cover"
                  />
                ) : (
                  <div
                    className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl font-display text-xl font-bold text-white"
                    style={{ backgroundColor: primaryColor }}
                  >
                    {(appName || 'A').slice(0, 1).toUpperCase()}
                  </div>
                )}
                <p className="font-display text-base font-semibold">
                  {splashTitle || appName || 'App Name'}
                </p>
                <p className="mt-1 text-[11px] opacity-80">
                  {splashSubtitle || tagline || 'Loading application...'}
                </p>
                {splashShowLoader && (
                  <div
                    className="mt-5 h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white"
                    aria-hidden="true"
                  />
                )}
                <span className="mt-3 font-mono text-[10px] opacity-60">
                  {Number(splashDurationMs) || 2000}ms · {themeMode}
                </span>
              </div>
            ) : (
              <div
                className="min-h-[380px] space-y-3 p-4 transition-colors"
                style={{ backgroundColor: simBg, color: simText }}
              >
                {/* App Top Bar */}
                <div
                  className="flex items-center justify-between rounded-xl border border-black/10 p-2.5"
                  style={{ backgroundColor: simSurface }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {logoUrl ? (
                      <img
                        src={logoUrl}
                        alt="App header logo"
                        className="h-8 w-8 shrink-0 rounded-lg object-cover"
                      />
                    ) : (
                      <div
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white"
                        style={{ backgroundColor: primaryColor }}
                      >
                        {(appName || 'A').slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="truncate font-display text-xs font-semibold">
                        {appName || 'App Name'}
                      </p>
                      {tagline && <p className="truncate text-[10px] opacity-70">{tagline}</p>}
                    </div>
                  </div>
                  <span
                    className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-white"
                    style={{ backgroundColor: accentColor }}
                  >
                    {themeMode}
                  </span>
                </div>

                {/* Hero / Home Photo */}
                <div
                  className="overflow-hidden rounded-xl border border-black/10"
                  style={{ backgroundColor: simSurface }}
                >
                  {homeImageUrl ? (
                    <img
                      src={homeImageUrl}
                      alt="Home hero banner"
                      className="h-32 w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-28 items-center justify-center opacity-50">
                      <Palette className="h-5 w-5 mr-1.5" />
                      <span className="text-[11px]">No Home Screen Photo</span>
                    </div>
                  )}
                  <div className="p-3">
                    {badgeText && (
                      <p
                        className="mb-1 inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-white"
                        style={{ backgroundColor: toCssColor(accentColor, '#10b981') }}
                      >
                        {badgeText}
                      </p>
                    )}
                    <p className="font-display text-xs font-semibold">
                      {headline || homeTitle || `Welcome to ${appName || 'your app'}`}
                    </p>
                    <p className="mt-0.5 text-[11px] opacity-75">
                      {subheadline || homeSubtitle || shortDescription || 'Synced live from Aegis Admin Panel'}
                    </p>
                  </div>
                </div>

                <div className="flex gap-2">
                  <div
                    className="flex-1 rounded-lg py-2 text-center text-[11px] font-semibold text-white"
                    style={{ backgroundColor: toCssColor(primaryColor, '#2563eb') }}
                  >
                    Primary CTA
                  </div>
                  <div
                    className="flex-1 rounded-lg py-2 text-center text-[11px] font-semibold text-white"
                    style={{ backgroundColor: toCssColor(accentColor, '#10b981') }}
                  >
                    Accent CTA
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Live Connected App Sync Verifier */}
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Verify Connected App Sync
              </h2>
              <p className="text-slate-500">
                Fetches live SDK response with <code className="font-mono">cache: no-store</code>.
              </p>
            </div>
            <button
              type="button"
              disabled={sdkChecking}
              onClick={() => void runLiveSdkVerify(false)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3 font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-500 whitespace-nowrap shrink-0"
            >
              {sdkChecking ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              {sdkChecking ? 'Checking...' : 'Test Live App Branding Sync'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950">
            <code className="truncate font-mono text-[11px] text-slate-700 dark:text-slate-300">
              {brandingEndpoint}
            </code>
            <button
              type="button"
              onClick={() => void copyUrl('sdk-branding-ep', brandingEndpoint, 'Branding SDK URL')}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded hover:bg-slate-200 dark:hover:bg-slate-800"
            >
              {copiedId === 'sdk-branding-ep' ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-slate-400" />
              )}
            </button>
          </div>

          {sdkCheck && (
            <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className={`font-mono font-semibold ${
                    sdkCheck.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600'
                  }`}
                >
                  HTTP {sdkCheck.httpStatus} · Live App Name: {sdkCheck.payload.app_name || '-'}
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  Mode: {sdkCheck.payload.theme_mode} · Rev {sdkCheck.payload.revision ?? 1}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="inline-block h-3 w-3 rounded border border-slate-300"
                    style={{
                      backgroundColor:
                        sdkCheck.payload.primary_color_hex ||
                        sdkCheck.payload.colors?.primary_color_hex ||
                        primaryColor,
                    }}
                  />
                  primary_color_hex:{' '}
                  {sdkCheck.payload.primary_color_hex ||
                    sdkCheck.payload.colors?.primary_color_hex ||
                    '-'}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="inline-block h-3 w-3 rounded border border-slate-300"
                    style={{
                      backgroundColor:
                        sdkCheck.payload.accent_color_hex ||
                        sdkCheck.payload.colors?.accent_color_hex ||
                        accentColor,
                    }}
                  />
                  accent_color_hex:{' '}
                  {sdkCheck.payload.accent_color_hex ||
                    sdkCheck.payload.colors?.accent_color_hex ||
                    '-'}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>
                  /remote-config HTTP {sdkCheck.remoteConfigStatus} (
                  {sdkCheck.remoteConfigMatches ? 'In sync' : 'Mismatch'})
                </span>
                <button
                  type="button"
                  onClick={() => setShowRawSdkJson((v) => !v)}
                  className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  {showRawSdkJson ? 'Hide Raw JSON' : 'Show Raw JSON'}
                </button>
              </div>
              {(sdkCheck.payload.logo_url ||
                sdkCheck.payload.home_image_url ||
                sdkCheck.payload.splash_image_url) && (
                <div className="grid grid-cols-3 gap-2 pt-1">
                  {sdkCheck.payload.logo_url && (
                    <div className="rounded border border-slate-200 p-1 text-center dark:border-slate-800">
                      <img
                        src={sdkCheck.payload.logo_url}
                        alt="Synced logo"
                        className="mx-auto h-10 w-10 rounded object-cover"
                      />
                      <span className="mt-1 block text-[10px] text-slate-500">Live Logo</span>
                    </div>
                  )}
                  {sdkCheck.payload.home_image_url && (
                    <div className="rounded border border-slate-200 p-1 text-center dark:border-slate-800">
                      <img
                        src={sdkCheck.payload.home_image_url}
                        alt="Synced home photo"
                        className="mx-auto h-10 w-full rounded object-cover"
                      />
                      <span className="mt-1 block text-[10px] text-slate-500">Live Home</span>
                    </div>
                  )}
                  {sdkCheck.payload.splash_image_url && (
                    <div className="rounded border border-slate-200 p-1 text-center dark:border-slate-800">
                      <img
                        src={sdkCheck.payload.splash_image_url}
                        alt="Synced splash photo"
                        className="mx-auto h-10 w-full rounded object-cover"
                      />
                      <span className="mt-1 block text-[10px] text-slate-500">Live Splash</span>
                    </div>
                  )}
                </div>
              )}
              {showRawSdkJson && (
                <pre className="max-h-52 overflow-auto rounded border border-slate-200 bg-slate-50 p-2.5 font-mono text-[10px] dark:border-slate-800 dark:bg-slate-950">
                  {JSON.stringify(sdkCheck.payload, null, 2)}
                </pre>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
