import { buildSdkMediaPath, resolveAbsoluteMediaUrl, sanitizeProductImageUrl } from './products.ts';
import { sanitizeText } from './security.ts';

export const VALID_THEME_MODES = ['light', 'dark', 'system'] as const;
export type AppThemeMode = (typeof VALID_THEME_MODES)[number];

export const DEFAULT_LIGHT_COLORS = {
  primaryColor: '#2563eb',
  secondaryColor: '#0f172a',
  accentColor: '#10b981',
  backgroundColor: '#ffffff',
  surfaceColor: '#f8fafc',
  textColor: '#0f172a',
} as const;

export const DEFAULT_DARK_COLORS = {
  primaryColor: '#3b82f6',
  secondaryColor: '#e2e8f0',
  accentColor: '#34d399',
  backgroundColor: '#0b1120',
  surfaceColor: '#111827',
  textColor: '#f8fafc',
} as const;

export const DEFAULT_SPLASH_BG_COLOR = '#0f172a';
export const DEFAULT_SPLASH_DURATION_MS = 2000;

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type CustomBrandingScalar = string | number | boolean;

export interface AppBrandingStored {
  tagline: string;
  shortDescription: string;
  headline: string;
  subheadline: string;
  badgeText: string;
  logoUrl: string;
  logoFileId: number | null;
  homeImageUrl: string;
  homeImageFileId: number | null;
  homeTitle: string;
  homeSubtitle: string;
  splashImageUrl: string;
  splashImageFileId: number | null;
  splashTitle: string;
  splashSubtitle: string;
  splashBgColor: string;
  splashDurationMs: number;
  splashShowLoader: boolean;
  themeMode: AppThemeMode;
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
  customFields: Record<string, CustomBrandingScalar>;
  revision: number;
  updatedAt: string;
}

export interface BrandingAppRecordLike {
  id: number;
  appUid: string;
  name: string;
  packageName?: string | null;
  packageOrDomain?: string | null;
  platform?: string | null;
  status?: string | null;
  currentVersion?: string | null;
  settingsJson?: unknown;
  updatedAt?: Date | string | number | null;
}

export function normalizeThemeMode(raw: unknown, fallback: AppThemeMode = 'system'): AppThemeMode {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === 'light' || cleaned === 'day') return 'light';
  if (cleaned === 'dark' || cleaned === 'night') return 'dark';
  if (cleaned === 'system' || cleaned === 'auto') return 'system';
  return fallback;
}

export function sanitizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return fallback;
  if (trimmed.length === 4) {
    const [, r, g, b] = trimmed.toLowerCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return trimmed.toLowerCase();
}

export function sanitizeBrandingAssetUrl(raw: unknown): string {
  return sanitizeProductImageUrl(raw);
}

export function sanitizePublicWebUrl(raw: unknown): string {
  const cleaned = sanitizeText(raw, 600);
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'https:' && parsed.hostname) {
      return parsed.toString();
    }
  } catch {
    // Strictly require valid https:// URL
  }
  return '';
}

export function sanitizeEmailField(raw: unknown): string {
  const cleaned = sanitizeText(raw, 160).toLowerCase();
  if (!cleaned) return '';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
    return cleaned;
  }
  return '';
}

export function clampSplashDurationMs(raw: unknown, fallback = DEFAULT_SPLASH_DURATION_MS): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num)) return fallback;
  return Math.max(500, Math.min(15000, Math.round(num)));
}

function parseOptionalPositiveInt(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num);
}

export function sanitizeCustomBrandingFields(
  raw: unknown
): Record<string, CustomBrandingScalar> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, CustomBrandingScalar> = {};
  for (const [rawKey, val] of Object.entries(raw as Record<string, unknown>).slice(0, 60)) {
    const key = rawKey.trim().replace(/[^a-zA-Z0-9_.-]+/g, '_').slice(0, 64);
    if (!key || RESERVED_KEYS.has(key)) continue;
    if (typeof val === 'boolean') {
      out[key] = val;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      out[key] = val;
    } else if (typeof val === 'string') {
      out[key] = sanitizeText(val, 600);
    } else if (val !== null && val !== undefined) {
      out[key] = sanitizeText(JSON.stringify(val), 600);
    }
  }
  return out;
}

export function getDefaultAppBranding(): AppBrandingStored {
  return {
    tagline: '',
    shortDescription: '',
    headline: '',
    subheadline: '',
    badgeText: '',
    logoUrl: '',
    logoFileId: null,
    homeImageUrl: '',
    homeImageFileId: null,
    homeTitle: '',
    homeSubtitle: '',
    splashImageUrl: '',
    splashImageFileId: null,
    splashTitle: '',
    splashSubtitle: '',
    splashBgColor: DEFAULT_SPLASH_BG_COLOR,
    splashDurationMs: DEFAULT_SPLASH_DURATION_MS,
    splashShowLoader: true,
    themeMode: 'system',
    primaryColor: DEFAULT_LIGHT_COLORS.primaryColor,
    secondaryColor: DEFAULT_LIGHT_COLORS.secondaryColor,
    accentColor: DEFAULT_LIGHT_COLORS.accentColor,
    backgroundColor: DEFAULT_LIGHT_COLORS.backgroundColor,
    surfaceColor: DEFAULT_LIGHT_COLORS.surfaceColor,
    textColor: DEFAULT_LIGHT_COLORS.textColor,
    supportEmail: '',
    supportPhone: '',
    websiteUrl: '',
    privacyPolicyUrl: '',
    termsUrl: '',
    playStoreUrl: '',
    appStoreUrl: '',
    shareTitle: '',
    shareMessage: '',
    copyrightText: '',
    customFields: {},
    revision: 1,
    updatedAt: '',
  };
}

function asRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

export function extractAppBranding(settingsJson: unknown): AppBrandingStored {
  const settings = asRecord(settingsJson);
  const raw = asRecord(settings.branding);
  const defaults = getDefaultAppBranding();

  const logoFileId = parseOptionalPositiveInt(raw.logoFileId ?? raw.logo_file_id);
  const homeImageFileId = parseOptionalPositiveInt(raw.homeImageFileId ?? raw.home_image_file_id);
  const splashImageFileId = parseOptionalPositiveInt(raw.splashImageFileId ?? raw.splash_image_file_id);

  const logoUrl =
    sanitizeBrandingAssetUrl(raw.logoUrl ?? raw.logo_url) ||
    (logoFileId ? buildSdkMediaPath(logoFileId, `logo-${logoFileId}.png`) : '');
  const homeImageUrl =
    sanitizeBrandingAssetUrl(raw.homeImageUrl ?? raw.home_image_url) ||
    (homeImageFileId ? buildSdkMediaPath(homeImageFileId, `home-${homeImageFileId}.png`) : '');
  const splashImageUrl =
    sanitizeBrandingAssetUrl(raw.splashImageUrl ?? raw.splash_image_url) ||
    (splashImageFileId ? buildSdkMediaPath(splashImageFileId, `splash-${splashImageFileId}.png`) : '');

  const revRaw = Number(raw.revision);
  const revision = Number.isFinite(revRaw) && revRaw >= 1 ? Math.floor(revRaw) : defaults.revision;

  return {
    tagline: sanitizeText(raw.tagline, 180),
    shortDescription: sanitizeText(raw.shortDescription ?? raw.short_description, 500),
    headline: sanitizeText(raw.headline ?? raw.homeTitle ?? raw.home_title, 140),
    subheadline: sanitizeText(raw.subheadline ?? raw.homeSubtitle ?? raw.home_subtitle ?? raw.tagline, 240),
    badgeText: sanitizeText(raw.badgeText ?? raw.badge_text, 60),
    logoUrl,
    logoFileId,
    homeImageUrl,
    homeImageFileId,
    homeTitle: sanitizeText(raw.homeTitle ?? raw.home_title, 140),
    homeSubtitle: sanitizeText(raw.homeSubtitle ?? raw.home_subtitle, 240),
    splashImageUrl,
    splashImageFileId,
    splashTitle: sanitizeText(raw.splashTitle ?? raw.splash_title, 140),
    splashSubtitle: sanitizeText(raw.splashSubtitle ?? raw.splash_subtitle, 240),
    splashBgColor: sanitizeHexColor(raw.splashBgColor ?? raw.splash_bg_color, defaults.splashBgColor),
    splashDurationMs: clampSplashDurationMs(
      raw.splashDurationMs ?? raw.splash_duration_ms,
      defaults.splashDurationMs
    ),
    splashShowLoader:
      typeof raw.splashShowLoader === 'boolean'
        ? raw.splashShowLoader
        : typeof raw.splash_show_loader === 'boolean'
          ? raw.splash_show_loader
          : defaults.splashShowLoader,
    themeMode: normalizeThemeMode(raw.themeMode ?? raw.theme_mode, defaults.themeMode),
    primaryColor: sanitizeHexColor(raw.primaryColor ?? raw.primary_color, defaults.primaryColor),
    secondaryColor: sanitizeHexColor(
      raw.secondaryColor ?? raw.secondary_color,
      defaults.secondaryColor
    ),
    accentColor: sanitizeHexColor(raw.accentColor ?? raw.accent_color, defaults.accentColor),
    backgroundColor: sanitizeHexColor(
      raw.backgroundColor ?? raw.background_color,
      defaults.backgroundColor
    ),
    surfaceColor: sanitizeHexColor(raw.surfaceColor ?? raw.surface_color, defaults.surfaceColor),
    textColor: sanitizeHexColor(raw.textColor ?? raw.text_color, defaults.textColor),
    supportEmail: sanitizeEmailField(raw.supportEmail ?? raw.support_email),
    supportPhone: sanitizeText(raw.supportPhone ?? raw.support_phone, 40),
    websiteUrl: sanitizePublicWebUrl(raw.websiteUrl ?? raw.website_url),
    privacyPolicyUrl: sanitizePublicWebUrl(raw.privacyPolicyUrl ?? raw.privacy_policy_url),
    termsUrl: sanitizePublicWebUrl(raw.termsUrl ?? raw.terms_url),
    playStoreUrl: sanitizePublicWebUrl(raw.playStoreUrl ?? raw.play_store_url),
    appStoreUrl: sanitizePublicWebUrl(raw.appStoreUrl ?? raw.app_store_url),
    shareTitle: sanitizeText(raw.shareTitle ?? raw.share_title, 160),
    shareMessage: sanitizeText(raw.shareMessage ?? raw.share_message, 500),
    copyrightText: sanitizeText(raw.copyrightText ?? raw.copyright_text, 200),
    customFields: sanitizeCustomBrandingFields(raw.customFields ?? raw.custom),
    revision,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

export function sanitizeBrandingInput(
  rawBody: unknown,
  existing: AppBrandingStored,
  options: { bumpRevision?: boolean } = {}
): {
  appName?: string;
  branding: AppBrandingStored;
} {
  const root = asRecord(rawBody);
  const nestedBranding = asRecord(root.branding);
  const body =
    Object.keys(nestedBranding).length > 0 &&
    !('primaryColor' in root || 'primary_color' in root || 'themeMode' in root || 'theme_mode' in root)
      ? { ...nestedBranding, appName: root.appName ?? root.app_name ?? nestedBranding.appName ?? nestedBranding.app_name }
      : root;

  const colors = asRecord(body.colors);
  const splash = asRecord(body.splash);
  const homeScreen = asRecord(body.homeScreen ?? body.home_screen);
  const links = asRecord(body.links);
  const share = asRecord(body.share);

  const rawAppName = body.appName ?? body.app_name ?? body.name;
  const appName =
    rawAppName !== undefined ? sanitizeText(rawAppName, 120) : undefined;

  const pick = (...keys: unknown[]) => {
    for (const v of keys) {
      if (v !== undefined) return v;
    }
    return undefined;
  };

  // Logo URL + fileId
  const rawLogoFileId = pick(body.logoFileId, body.logo_file_id);
  const rawLogoUrl = pick(body.logoUrl, body.logo_url);
  let logoFileId = existing.logoFileId;
  let logoUrl = existing.logoUrl;
  if (rawLogoFileId !== undefined) {
    logoFileId = parseOptionalPositiveInt(rawLogoFileId);
    if (!logoFileId && rawLogoUrl === undefined) {
      logoUrl = '';
    }
  }
  if (rawLogoUrl !== undefined) {
    const cleaned = sanitizeBrandingAssetUrl(rawLogoUrl);
    logoUrl = cleaned;
    if (!cleaned && rawLogoFileId === undefined) {
      logoFileId = null;
    }
  }

  // Home screen photo URL + fileId
  const rawHomeFileId = pick(
    body.homeImageFileId,
    body.home_image_file_id,
    homeScreen.imageFileId,
    homeScreen.image_file_id
  );
  const rawHomeUrl = pick(
    body.homeImageUrl,
    body.home_image_url,
    homeScreen.imageUrl,
    homeScreen.image_url
  );
  let homeImageFileId = existing.homeImageFileId;
  let homeImageUrl = existing.homeImageUrl;
  if (rawHomeFileId !== undefined) {
    homeImageFileId = parseOptionalPositiveInt(rawHomeFileId);
    if (!homeImageFileId && rawHomeUrl === undefined) {
      homeImageUrl = '';
    }
  }
  if (rawHomeUrl !== undefined) {
    const cleaned = sanitizeBrandingAssetUrl(rawHomeUrl);
    homeImageUrl = cleaned;
    if (!cleaned && rawHomeFileId === undefined) {
      homeImageFileId = null;
    }
  }

  // Splash screen photo URL + fileId
  const rawSplashFileId = pick(
    body.splashImageFileId,
    body.splash_image_file_id,
    splash.imageFileId,
    splash.image_file_id
  );
  const rawSplashUrl = pick(
    body.splashImageUrl,
    body.splash_image_url,
    splash.imageUrl,
    splash.image_url
  );
  let splashImageFileId = existing.splashImageFileId;
  let splashImageUrl = existing.splashImageUrl;
  if (rawSplashFileId !== undefined) {
    splashImageFileId = parseOptionalPositiveInt(rawSplashFileId);
    if (!splashImageFileId && rawSplashUrl === undefined) {
      splashImageUrl = '';
    }
  }
  if (rawSplashUrl !== undefined) {
    const cleaned = sanitizeBrandingAssetUrl(rawSplashUrl);
    splashImageUrl = cleaned;
    if (!cleaned && rawSplashFileId === undefined) {
      splashImageFileId = null;
    }
  }

  const rawTagline = pick(body.tagline);
  const rawShortDesc = pick(body.shortDescription, body.short_description);
  const rawHeadline = pick(body.headline);
  const rawSubheadline = pick(body.subheadline);
  const rawBadgeText = pick(body.badgeText, body.badge_text);
  const rawHomeTitle = pick(body.homeTitle, body.home_title, homeScreen.title);
  const rawHomeSubtitle = pick(body.homeSubtitle, body.home_subtitle, homeScreen.subtitle);
  const rawSplashTitle = pick(body.splashTitle, body.splash_title, splash.title);
  const rawSplashSubtitle = pick(body.splashSubtitle, body.splash_subtitle, splash.subtitle);
  const rawSplashBg = pick(body.splashBgColor, body.splash_bg_color, splash.bgColor, splash.bg_color);
  const rawSplashDuration = pick(
    body.splashDurationMs,
    body.splash_duration_ms,
    splash.durationMs,
    splash.duration_ms
  );
  const rawSplashLoader = pick(
    body.splashShowLoader,
    body.splash_show_loader,
    splash.showLoader,
    splash.show_loader
  );

  const rawThemeMode = pick(body.themeMode, body.theme_mode);
  const rawPrimary = pick(
    body.primaryColor,
    body.primary_color,
    body.primaryColorHex,
    body.primary_color_hex,
    colors.primary,
    colors.primary_color_hex
  );
  const rawSecondary = pick(
    body.secondaryColor,
    body.secondary_color,
    body.secondaryColorHex,
    body.secondary_color_hex,
    colors.secondary,
    colors.secondary_color_hex
  );
  const rawAccent = pick(
    body.accentColor,
    body.accent_color,
    body.accentColorHex,
    body.accent_color_hex,
    colors.accent,
    colors.accent_color_hex
  );
  const rawBackground = pick(
    body.backgroundColor,
    body.background_color,
    body.backgroundColorHex,
    body.background_color_hex,
    colors.background
  );
  const rawSurface = pick(
    body.surfaceColor,
    body.surface_color,
    body.surfaceColorHex,
    body.surface_color_hex,
    colors.surface
  );
  const rawText = pick(
    body.textColor,
    body.text_color,
    body.textColorHex,
    body.text_color_hex,
    colors.text
  );

  const rawSupportEmail = pick(body.supportEmail, body.support_email, links.supportEmail, links.support_email);
  const rawSupportPhone = pick(body.supportPhone, body.support_phone, links.supportPhone, links.support_phone);
  const rawWebsite = pick(body.websiteUrl, body.website_url, links.websiteUrl, links.website_url);
  const rawPrivacy = pick(
    body.privacyPolicyUrl,
    body.privacy_policy_url,
    links.privacyPolicyUrl,
    links.privacy_policy_url
  );
  const rawTerms = pick(body.termsUrl, body.terms_url, links.termsUrl, links.terms_url);
  const rawPlayStore = pick(body.playStoreUrl, body.play_store_url, links.playStoreUrl, links.play_store_url);
  const rawAppStore = pick(body.appStoreUrl, body.app_store_url, links.appStoreUrl, links.app_store_url);
  const rawShareTitle = pick(body.shareTitle, body.share_title, share.title);
  const rawShareMessage = pick(body.shareMessage, body.share_message, share.message);
  const rawCopyright = pick(body.copyrightText, body.copyright_text);
  const rawCustom = pick(body.customFields, body.custom_fields, body.custom);

  const bump = options.bumpRevision ?? true;
  const nowIso = new Date().toISOString();

  const nextBranding: AppBrandingStored = {
    tagline: rawTagline !== undefined ? sanitizeText(rawTagline, 180) : existing.tagline,
    shortDescription:
      rawShortDesc !== undefined ? sanitizeText(rawShortDesc, 500) : existing.shortDescription,
    headline: rawHeadline !== undefined ? sanitizeText(rawHeadline, 140) : existing.headline,
    subheadline:
      rawSubheadline !== undefined ? sanitizeText(rawSubheadline, 240) : existing.subheadline,
    badgeText: rawBadgeText !== undefined ? sanitizeText(rawBadgeText, 60) : existing.badgeText,
    logoUrl,
    logoFileId,
    homeImageUrl,
    homeImageFileId,
    homeTitle: rawHomeTitle !== undefined ? sanitizeText(rawHomeTitle, 140) : existing.homeTitle,
    homeSubtitle:
      rawHomeSubtitle !== undefined ? sanitizeText(rawHomeSubtitle, 240) : existing.homeSubtitle,
    splashImageUrl,
    splashImageFileId,
    splashTitle:
      rawSplashTitle !== undefined ? sanitizeText(rawSplashTitle, 140) : existing.splashTitle,
    splashSubtitle:
      rawSplashSubtitle !== undefined
        ? sanitizeText(rawSplashSubtitle, 240)
        : existing.splashSubtitle,
    splashBgColor:
      rawSplashBg !== undefined
        ? sanitizeHexColor(rawSplashBg, existing.splashBgColor)
        : existing.splashBgColor,
    splashDurationMs:
      rawSplashDuration !== undefined
        ? clampSplashDurationMs(rawSplashDuration, existing.splashDurationMs)
        : existing.splashDurationMs,
    splashShowLoader:
      typeof rawSplashLoader === 'boolean' ? rawSplashLoader : existing.splashShowLoader,
    themeMode:
      rawThemeMode !== undefined
        ? normalizeThemeMode(rawThemeMode, existing.themeMode)
        : existing.themeMode,
    primaryColor:
      rawPrimary !== undefined ? sanitizeHexColor(rawPrimary, existing.primaryColor) : existing.primaryColor,
    secondaryColor:
      rawSecondary !== undefined
        ? sanitizeHexColor(rawSecondary, existing.secondaryColor)
        : existing.secondaryColor,
    accentColor:
      rawAccent !== undefined ? sanitizeHexColor(rawAccent, existing.accentColor) : existing.accentColor,
    backgroundColor:
      rawBackground !== undefined
        ? sanitizeHexColor(rawBackground, existing.backgroundColor)
        : existing.backgroundColor,
    surfaceColor:
      rawSurface !== undefined
        ? sanitizeHexColor(rawSurface, existing.surfaceColor)
        : existing.surfaceColor,
    textColor:
      rawText !== undefined ? sanitizeHexColor(rawText, existing.textColor) : existing.textColor,
    supportEmail:
      rawSupportEmail !== undefined
        ? rawSupportEmail === '' || rawSupportEmail === null
          ? ''
          : sanitizeEmailField(rawSupportEmail)
        : existing.supportEmail,
    supportPhone:
      rawSupportPhone !== undefined ? sanitizeText(rawSupportPhone, 40) : existing.supportPhone,
    websiteUrl:
      rawWebsite !== undefined
        ? rawWebsite === '' || rawWebsite === null
          ? ''
          : sanitizePublicWebUrl(rawWebsite)
        : existing.websiteUrl,
    privacyPolicyUrl:
      rawPrivacy !== undefined
        ? rawPrivacy === '' || rawPrivacy === null
          ? ''
          : sanitizePublicWebUrl(rawPrivacy)
        : existing.privacyPolicyUrl,
    termsUrl:
      rawTerms !== undefined
        ? rawTerms === '' || rawTerms === null
          ? ''
          : sanitizePublicWebUrl(rawTerms)
        : existing.termsUrl,
    playStoreUrl:
      rawPlayStore !== undefined
        ? rawPlayStore === '' || rawPlayStore === null
          ? ''
          : sanitizePublicWebUrl(rawPlayStore)
        : existing.playStoreUrl,
    appStoreUrl:
      rawAppStore !== undefined
        ? rawAppStore === '' || rawAppStore === null
          ? ''
          : sanitizePublicWebUrl(rawAppStore)
        : existing.appStoreUrl,
    shareTitle:
      rawShareTitle !== undefined ? sanitizeText(rawShareTitle, 160) : existing.shareTitle,
    shareMessage:
      rawShareMessage !== undefined ? sanitizeText(rawShareMessage, 500) : existing.shareMessage,
    copyrightText:
      rawCopyright !== undefined ? sanitizeText(rawCopyright, 200) : existing.copyrightText,
    customFields:
      rawCustom !== undefined ? sanitizeCustomBrandingFields(rawCustom) : existing.customFields,
    revision: bump ? existing.revision + 1 : existing.revision,
    updatedAt: nowIso,
  };

  return {
    appName: appName || undefined,
    branding: nextBranding,
  };
}

export function withAppBrandingSettings(
  currentSettings: unknown,
  branding: AppBrandingStored
): Record<string, unknown> {
  const existing = asRecord(currentSettings);
  return {
    ...existing,
    branding,
  };
}

function toIsoTimestamp(val: Date | string | number | null | undefined, fallback = ''): string {
  if (!val) return fallback;
  const d = val instanceof Date ? val : new Date(val);
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

export function formatBrandingForSdk(app: BrandingAppRecordLike, origin?: string) {
  const stored = extractAppBranding(app.settingsJson);
  const canonicalPkg = app.packageName || app.packageOrDomain || '';
  const logoPath = stored.logoUrl;
  const homePath = stored.homeImageUrl;
  const splashPath = stored.splashImageUrl;
  const logoUrl = resolveAbsoluteMediaUrl(logoPath, origin);
  const homeImageUrl = resolveAbsoluteMediaUrl(homePath, origin);
  const splashImageUrl = resolveAbsoluteMediaUrl(splashPath, origin);
  const updatedAt = stored.updatedAt || toIsoTimestamp(app.updatedAt, new Date().toISOString());

  const effectiveHeadline = stored.headline || stored.homeTitle;
  const effectiveSubheadline = stored.subheadline || stored.homeSubtitle || stored.tagline;

  return {
    appId: app.id,
    app_uid: app.appUid,
    package_name: canonicalPkg,
    app_name: app.name,
    tagline: stored.tagline,
    short_description: stored.shortDescription,
    headline: effectiveHeadline,
    subheadline: effectiveSubheadline,
    badge_text: stored.badgeText,
    logo_url: logoUrl,
    logo_path: logoPath,
    logo_file_id: stored.logoFileId,
    home_image_url: homeImageUrl,
    home_image_path: homePath,
    home_image_file_id: stored.homeImageFileId,
    splash_image_url: splashImageUrl,
    splash_image_path: splashPath,
    splash_image_file_id: stored.splashImageFileId,
    theme_mode: stored.themeMode,
    primary_color: stored.primaryColor,
    accent_color: stored.accentColor,
    primary_color_hex: stored.primaryColor,
    secondary_color_hex: stored.secondaryColor,
    accent_color_hex: stored.accentColor,
    background_color_hex: stored.backgroundColor,
    surface_color_hex: stored.surfaceColor,
    text_color_hex: stored.textColor,
    colors: {
      primary: stored.primaryColor,
      primary_color_hex: stored.primaryColor,
      secondary: stored.secondaryColor,
      secondary_color_hex: stored.secondaryColor,
      accent: stored.accentColor,
      accent_color_hex: stored.accentColor,
      background: stored.backgroundColor,
      surface: stored.surfaceColor,
      text: stored.textColor,
    },
    home_screen: {
      image_url: homeImageUrl,
      image_path: homePath,
      image_file_id: stored.homeImageFileId,
      title: stored.homeTitle,
      subtitle: stored.homeSubtitle,
    },
    splash: {
      image_url: splashImageUrl,
      image_path: splashPath,
      image_file_id: stored.splashImageFileId,
      title: stored.splashTitle,
      subtitle: stored.splashSubtitle,
      bg_color: stored.splashBgColor,
      duration_ms: stored.splashDurationMs,
      show_loader: stored.splashShowLoader,
    },
    links: {
      support_email: stored.supportEmail,
      support_phone: stored.supportPhone,
      website_url: stored.websiteUrl,
      privacy_policy_url: stored.privacyPolicyUrl,
      terms_url: stored.termsUrl,
      play_store_url: stored.playStoreUrl,
      app_store_url: stored.appStoreUrl,
    },
    share: {
      title: stored.shareTitle,
      message: stored.shareMessage,
    },
    copyright_text: stored.copyrightText,
    custom: stored.customFields,
    revision: stored.revision,
    updated_at: updatedAt,
  };
}

export function formatBrandingForAdmin(app: BrandingAppRecordLike, origin?: string) {
  const stored = extractAppBranding(app.settingsJson);
  const sdk = formatBrandingForSdk(app, origin);

  return {
    ...sdk,
    appName: app.name,
    packageName: sdk.package_name,
    shortDescription: stored.shortDescription,
    headline: stored.headline,
    subheadline: stored.subheadline,
    badgeText: stored.badgeText,
    logoUrl: sdk.logo_url,
    logoPath: sdk.logo_path,
    logoFileId: stored.logoFileId,
    homeImageUrl: sdk.home_image_url,
    homeImagePath: sdk.home_image_path,
    homeImageFileId: stored.homeImageFileId,
    homeTitle: stored.homeTitle,
    homeSubtitle: stored.homeSubtitle,
    splashImageUrl: sdk.splash_image_url,
    splashImagePath: sdk.splash_image_path,
    splashImageFileId: stored.splashImageFileId,
    splashTitle: stored.splashTitle,
    splashSubtitle: stored.splashSubtitle,
    splashBgColor: stored.splashBgColor,
    splashDurationMs: stored.splashDurationMs,
    splashShowLoader: stored.splashShowLoader,
    themeMode: stored.themeMode,
    primaryColor: stored.primaryColor,
    secondaryColor: stored.secondaryColor,
    accentColor: stored.accentColor,
    backgroundColor: stored.backgroundColor,
    surfaceColor: stored.surfaceColor,
    textColor: stored.textColor,
    supportEmail: stored.supportEmail,
    supportPhone: stored.supportPhone,
    websiteUrl: stored.websiteUrl,
    privacyPolicyUrl: stored.privacyPolicyUrl,
    termsUrl: stored.termsUrl,
    playStoreUrl: stored.playStoreUrl,
    appStoreUrl: stored.appStoreUrl,
    shareTitle: stored.shareTitle,
    shareMessage: stored.shareMessage,
    copyrightText: stored.copyrightText,
    customFields: stored.customFields,
  };
}
