import { sanitizeText } from './security.ts';

const PACKAGE_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_-]+)+$/;
const RESERVED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const CANDY_MIND_MATCH_PACKAGE = 'com.cyberking.candymindmatch';

export const CANDY_MIND_MATCH_DEFAULTS = {
  appName: 'Candy Mind Match',
  packageName: CANDY_MIND_MATCH_PACKAGE,
  namespace: 'ns_atlas_android_app_a252cf',
  versionName: '1.2.0',
  versionCode: 11,
  minSupportedVersion: '1.2.0',
  minSupportedVersionCode: 11,
  forceUpdate: false,
  publisherId: 'pub-7063091077618207',
  admobAppId: 'ca-app-pub-7063091077618207~5069274987',
  bannerAdUnitId: 'ca-app-pub-7063091077618207/1182321667',
  interstitialAdUnitId: 'ca-app-pub-7063091077618207/2422930347',
  playStoreUrl: 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
  firebaseProjectId: 'psychic-advantage-nsmzh',
  firebaseAppId: '1:663704095886:android:51917d3b7fb6839b798ddf',
  firebaseProjectNumber: '663704095886',
} as const;

export function resolveSafeForceUpdate(rawForceUpdate: boolean, storeUrl: string): boolean {
  if (!rawForceUpdate) return false;
  const trimmed = typeof storeUrl === 'string' ? storeUrl.trim() : '';
  if (!trimmed.startsWith('https://')) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export interface RemoteBannerConfig {
  id?: string;
  enabled: boolean;
  title: string;
  message: string;
  badge?: string;
  cta_label: string;
  cta_url: string;
  image_url: string;
  actionType?: RemoteBannerActionType;
  actionTarget?: string;
  priority?: number;
}

export type RemoteBannerActionType = 'PLAY' | 'LEVELS' | 'RULES' | 'URL' | 'NONE';
export const VALID_BANNER_ACTION_TYPES = ['PLAY', 'LEVELS', 'RULES', 'URL', 'NONE'] as const;

export function normalizeBannerActionType(
  raw: unknown,
  fallback: RemoteBannerActionType = 'NONE'
): RemoteBannerActionType {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return (VALID_BANNER_ACTION_TYPES as readonly string[]).includes(s)
    ? (s as RemoteBannerActionType)
    : fallback;
}

export function normalizePackageName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  return trimmed.slice(0, 180);
}

export function isValidPackageNameFormat(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 3 || trimmed.length > 180) return false;
  if (trimmed.includes('..')) return false;
  return PACKAGE_NAME_REGEX.test(trimmed);
}

export function derivePackageNameFromInput(
  packageNameRaw: unknown,
  packageOrDomainRaw: unknown
): {
  packageName: string;
  packageOrDomain: string;
  error?: string;
} {
  const pkgDomainClean = sanitizeText(packageOrDomainRaw, 200);

  if (packageNameRaw !== undefined) {
    const rawStr = typeof packageNameRaw === 'string' ? packageNameRaw.trim() : '';
    if (!rawStr) {
      return {
        packageName: '',
        packageOrDomain: pkgDomainClean,
      };
    }
    if (!isValidPackageNameFormat(rawStr)) {
      return {
        packageName: '',
        packageOrDomain: pkgDomainClean,
        error: 'Invalid package_name format. Expected reverse-DNS package like com.company.myapp.',
      };
    }
    const normalized = normalizePackageName(rawStr);
    return {
      packageName: normalized,
      packageOrDomain: pkgDomainClean || normalized,
    };
  }

  if (
    pkgDomainClean &&
    !pkgDomainClean.includes('://') &&
    isValidPackageNameFormat(pkgDomainClean)
  ) {
    const normalized = normalizePackageName(pkgDomainClean);
    return {
      packageName: normalized,
      packageOrDomain: pkgDomainClean,
    };
  }

  return {
    packageName: '',
    packageOrDomain: pkgDomainClean,
  };
}

export function deriveAppNameFromPackage(packageName: string): string {
  const normalized = normalizePackageName(packageName);
  if (!normalized) return 'Connected App';
  const lastSeg = normalized.split('.').filter(Boolean).pop() || normalized;
  const spaced = lastSeg
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
  return spaced || normalized;
}

export function parseFlexibleTimestampMs(raw: unknown, fallbackMs = Date.now()): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1_000_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const num = Number(raw.trim());
    if (Number.isFinite(num) && num > 0) {
      return num < 1_000_000_000_000 ? Math.round(num * 1000) : Math.round(num);
    }
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed);
    }
  }
  return fallbackMs;
}

export function toActiveBinary(raw: unknown, defaultVal: 0 | 1 = 1): 0 | 1 {
  if (raw === 1 || raw === '1' || raw === true || raw === 'true') return 1;
  if (raw === 0 || raw === '0' || raw === false || raw === 'false') return 0;
  return defaultVal;
}

export function sanitizeBannerUrl(raw: unknown): string {
  const cleaned = sanitizeText(raw, 400);
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Reject non-HTTP(S) schemes
  }
  return '';
}

export function sanitizeHttpsUrl(raw: unknown): string {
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

export function validateHttpsUrlInput(
  raw: unknown,
  fieldLabel = 'URL'
): { value: string; error?: string } {
  if (raw === undefined || raw === null) return { value: '' };
  const cleaned = sanitizeText(raw, 600);
  if (!cleaned) return { value: '' };
  const safe = sanitizeHttpsUrl(cleaned);
  if (!safe) {
    return {
      value: '',
      error: `${fieldLabel} must be a valid https:// URL (insecure http:// or javascript: URLs are not allowed).`,
    };
  }
  return { value: safe };
}

export function sanitizeRemoteBanner(raw: unknown): RemoteBannerConfig {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const ctaUrl = sanitizeHttpsUrl(r.cta_url ?? r.ctaUrl);
  const rawActionType = normalizeBannerActionType(
    r.actionType ?? r.action_type,
    ctaUrl ? 'URL' : 'NONE'
  );
  const rawTarget = sanitizeText(r.actionTarget ?? r.action_target, 600);
  const actionTarget =
    rawActionType === 'URL' ? sanitizeHttpsUrl(rawTarget || ctaUrl) : rawTarget;
  const rawPriority = Number(r.priority ?? 0);
  return {
    id: sanitizeText(r.id, 60) || undefined,
    enabled: Boolean(r.enabled ?? r.isActive ?? r.is_active),
    title: sanitizeText(r.title, 120),
    message: sanitizeText(r.message ?? r.subtitle, 500),
    badge: sanitizeText(r.badge, 40) || undefined,
    cta_label: sanitizeText(r.cta_label ?? r.ctaLabel ?? r.ctaText ?? r.cta_text, 40),
    cta_url: ctaUrl,
    image_url: sanitizeBannerUrl(r.image_url ?? r.imageUrl),
    actionType: rawActionType,
    actionTarget,
    priority: Number.isFinite(rawPriority) ? Math.max(-999, Math.min(999, Math.round(rawPriority))) : 0,
  };
}

export type RemoteFlagScalar = string | number | boolean;

export function sanitizeRemoteFlags(raw: unknown): Record<string, RemoteFlagScalar> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, RemoteFlagScalar> = {};
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 100);
  for (const [rawKey, val] of entries) {
    const key = rawKey.trim().replace(/[^a-zA-Z0-9_.-]+/g, '_').slice(0, 80);
    if (!key || RESERVED_PROTO_KEYS.has(key)) continue;
    if (typeof val === 'boolean') {
      out[key] = val;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      out[key] = val;
    } else if (typeof val === 'string') {
      out[key] = sanitizeText(val, 500);
    } else if (val !== null && val !== undefined) {
      out[key] = sanitizeText(JSON.stringify(val), 500);
    }
  }
  return out;
}

const FIREBASE_PROJECT_ID_REGEX = /^[a-z][a-z0-9-]{2,78}[a-z0-9]$/i;
const FIREBASE_APP_ID_REGEX = /^[0-9]+:[0-9]+:(android|ios|web):[a-zA-Z0-9._-]+$/;
const FIREBASE_PROJECT_NUMBER_REGEX = /^[0-9]{4,24}$/;
const FIREBASE_STORAGE_BUCKET_REGEX = /^[a-z0-9][a-z0-9._-]{2,140}$/i;

export interface AppFirebaseMetadata {
  firebase_project_id: string;
  firebase_app_id: string;
  firebase_project_number: string;
  firebase_storage_bucket: string;
}

export function validateFirebaseProjectId(raw: unknown): { value: string; error?: string } {
  if (raw === undefined || raw === null) return { value: '' };
  const cleaned = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!cleaned) return { value: '' };
  if (cleaned.length > 80 || !FIREBASE_PROJECT_ID_REGEX.test(cleaned)) {
    return {
      value: '',
      error: 'Invalid firebase_project_id format (expected lowercase letters, numbers, and hyphens, e.g. my-firebase-project).',
    };
  }
  return { value: cleaned };
}

export function validateFirebaseAppId(raw: unknown): { value: string; error?: string } {
  if (raw === undefined || raw === null) return { value: '' };
  const cleaned = typeof raw === 'string' ? raw.trim() : '';
  if (!cleaned) return { value: '' };
  if (cleaned.length > 120 || !FIREBASE_APP_ID_REGEX.test(cleaned)) {
    return {
      value: '',
      error:
        'Invalid firebase_app_id format (expected <project_number>:<client>:<platform>:<hash>, e.g. 1:123456789012:android:abc123def456).',
    };
  }
  return { value: cleaned };
}

export function validateFirebaseProjectNumber(raw: unknown): { value: string; error?: string } {
  if (raw === undefined || raw === null) return { value: '' };
  const cleaned =
    typeof raw === 'number' && Number.isFinite(raw)
      ? String(Math.floor(raw))
      : typeof raw === 'string'
        ? raw.trim()
        : '';
  if (!cleaned) return { value: '' };
  if (!FIREBASE_PROJECT_NUMBER_REGEX.test(cleaned)) {
    return {
      value: '',
      error: 'Invalid firebase_project_number format (expected numeric project number, e.g. 123456789012).',
    };
  }
  return { value: cleaned };
}

export function validateFirebaseStorageBucket(raw: unknown): { value: string; error?: string } {
  if (raw === undefined || raw === null) return { value: '' };
  const cleaned = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!cleaned) return { value: '' };
  if (!FIREBASE_STORAGE_BUCKET_REGEX.test(cleaned) || cleaned.includes('..')) {
    return {
      value: '',
      error: 'Invalid firebase_storage_bucket format (e.g. my-firebase-project.firebasestorage.app).',
    };
  }
  return { value: cleaned };
}

export function extractFirebaseMetadata(settingsJson: unknown): AppFirebaseMetadata {
  const rec =
    settingsJson && typeof settingsJson === 'object' && !Array.isArray(settingsJson)
      ? (settingsJson as Record<string, unknown>)
      : {};
  const projectRaw = rec.firebaseProjectId ?? rec.firebase_project_id ?? '';
  const appIdRaw = rec.firebaseAppId ?? rec.firebase_app_id ?? '';
  const projectNumRaw = rec.firebaseProjectNumber ?? rec.firebase_project_number ?? '';
  const bucketRaw = rec.firebaseStorageBucket ?? rec.firebase_storage_bucket ?? '';
  return {
    firebase_project_id: sanitizeText(projectRaw, 80),
    firebase_app_id: sanitizeText(appIdRaw, 120),
    firebase_project_number: sanitizeText(projectNumRaw, 24),
    firebase_storage_bucket: sanitizeText(bucketRaw, 140),
  };
}

export function withFirebaseSettings(
  currentSettings: unknown,
  updates: {
    firebaseProjectId?: string;
    firebaseAppId?: string;
    firebaseProjectNumber?: string;
    firebaseStorageBucket?: string;
  }
): Record<string, unknown> {
  const base =
    currentSettings && typeof currentSettings === 'object' && !Array.isArray(currentSettings)
      ? { ...(currentSettings as Record<string, unknown>) }
      : {};
  if (updates.firebaseProjectId !== undefined) {
    if (updates.firebaseProjectId) {
      base.firebaseProjectId = updates.firebaseProjectId;
    } else {
      delete base.firebaseProjectId;
    }
    delete base.firebase_project_id;
  }
  if (updates.firebaseAppId !== undefined) {
    if (updates.firebaseAppId) {
      base.firebaseAppId = updates.firebaseAppId;
    } else {
      delete base.firebaseAppId;
    }
    delete base.firebase_app_id;
  }
  if (updates.firebaseProjectNumber !== undefined) {
    if (updates.firebaseProjectNumber) {
      base.firebaseProjectNumber = updates.firebaseProjectNumber;
    } else {
      delete base.firebaseProjectNumber;
    }
    delete base.firebase_project_number;
  }
  if (updates.firebaseStorageBucket !== undefined) {
    if (updates.firebaseStorageBucket) {
      base.firebaseStorageBucket = updates.firebaseStorageBucket;
    } else {
      delete base.firebaseStorageBucket;
    }
    delete base.firebase_storage_bucket;
  }
  return base;
}

export interface HeartbeatDeviceInfo {
  device_model: string;
  os_version: string;
  manufacturer: string;
}

export function extractHeartbeatDeviceInfo(
  payloadJson: unknown,
  userAgent = ''
): HeartbeatDeviceInfo {
  const rec =
    payloadJson && typeof payloadJson === 'object' && !Array.isArray(payloadJson)
      ? (payloadJson as Record<string, unknown>)
      : {};
  const deviceModel =
    sanitizeText(rec.device_model ?? rec.deviceModel ?? rec.device ?? rec.device_name, 100) ||
    '';
  const osVersion =
    sanitizeText(rec.os_version ?? rec.osVersion ?? rec.android_version ?? rec.sdk_int, 60) ||
    '';
  const manufacturer = sanitizeText(rec.manufacturer ?? rec.brand, 60) || '';
  if (!deviceModel && userAgent) {
    return {
      device_model: sanitizeText(userAgent, 100),
      os_version: osVersion,
      manufacturer,
    };
  }
  return {
    device_model: deviceModel,
    os_version: osVersion,
    manufacturer,
  };
}

export interface ParsedGoogleServicesConfig {
  project_id: string;
  project_number: string;
  storage_bucket: string;
  clients: Array<{
    package_name: string;
    mobilesdk_app_id: string;
    app_name_suggestion: string;
  }>;
}

export function parseGoogleServicesJson(rawText: string): {
  config?: ParsedGoogleServicesConfig;
  error?: string;
} {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) {
    return { error: 'Paste valid google-services.json content.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { error: 'Invalid JSON syntax in google-services.json.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: 'google-services.json root must be a JSON object.' };
  }
  const root = parsed as Record<string, unknown>;
  const projectInfo =
    root.project_info && typeof root.project_info === 'object' && !Array.isArray(root.project_info)
      ? (root.project_info as Record<string, unknown>)
      : {};

  const projIdCheck = validateFirebaseProjectId(projectInfo.project_id ?? '');
  if (projIdCheck.error) return { error: projIdCheck.error };
  const projNumCheck = validateFirebaseProjectNumber(projectInfo.project_number ?? '');
  if (projNumCheck.error) return { error: projNumCheck.error };
  const bucketCheck = validateFirebaseStorageBucket(projectInfo.storage_bucket ?? '');
  if (bucketCheck.error) return { error: bucketCheck.error };

  const rawClients = Array.isArray(root.client) ? root.client : [];
  const clients: ParsedGoogleServicesConfig['clients'] = [];
  for (const item of rawClients.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const cInfo = (item as Record<string, unknown>).client_info;
    if (!cInfo || typeof cInfo !== 'object') continue;
    const cRec = cInfo as Record<string, unknown>;
    const androidInfo =
      cRec.android_client_info && typeof cRec.android_client_info === 'object'
        ? (cRec.android_client_info as Record<string, unknown>)
        : {};
    const pkg = normalizePackageName(androidInfo.package_name);
    const appIdCheck = validateFirebaseAppId(cRec.mobilesdk_app_id ?? '');
    if (!pkg || !isValidPackageNameFormat(pkg)) continue;
    clients.push({
      package_name: pkg,
      mobilesdk_app_id: appIdCheck.error ? '' : appIdCheck.value,
      app_name_suggestion: deriveAppNameFromPackage(pkg),
    });
  }

  if (!projIdCheck.value && clients.length === 0) {
    return { error: 'No Firebase project_info or Android client package_name found in JSON.' };
  }

  return {
    config: {
      project_id: projIdCheck.value,
      project_number: projNumCheck.value,
      storage_bucket: bucketCheck.value,
      clients,
    },
  };
}

export interface AppConnectionConfig {
  firebase_project_id: string;
  firebase_app_id: string;
  firebase_project_number: string;
  firebase_storage_bucket: string;
  require_sdk_key: boolean;
  auth_mode: 'package_name' | 'api_key' | 'firebase';
  sync_mode: 'aegis_managed' | 'hybrid' | 'external_backend';
  sync_url: string;
}

export function parseVersionCode(raw: unknown, fallback = 1): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.min(2_147_483_647, Math.floor(raw));
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.min(2_147_483_647, Math.floor(parsed));
    }
  }
  return fallback;
}

export function extractAppVersionCode(settingsJson: unknown): number {
  const rec =
    settingsJson && typeof settingsJson === 'object' && !Array.isArray(settingsJson)
      ? (settingsJson as Record<string, unknown>)
      : {};
  if (rec.versionCode !== undefined) {
    return parseVersionCode(rec.versionCode, 1);
  }
  if (rec.lastClientVersionCode !== undefined) {
    return parseVersionCode(rec.lastClientVersionCode, 1);
  }
  return 1;
}

export function sanitizeConnectionConfig(raw: unknown): {
  value: Partial<AppConnectionConfig>;
  error?: string;
} {
  let obj: Record<string, unknown>;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { value: {} };
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { value: {}, error: 'connection_config JSON must be an object.' };
      }
      obj = parsed as Record<string, unknown>;
    } catch {
      return { value: {}, error: 'Invalid JSON syntax in connection_config.' };
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  } else if (raw === undefined || raw === null) {
    return { value: {} };
  } else {
    return { value: {}, error: 'connection_config must be a JSON object.' };
  }

  const out: Partial<AppConnectionConfig> = {};

  const fbProjRaw = obj.firebase_project_id ?? obj.firebaseProjectId ?? obj.project_id;
  if (fbProjRaw !== undefined) {
    const check = validateFirebaseProjectId(fbProjRaw);
    if (check.error) return { value: {}, error: check.error };
    out.firebase_project_id = check.value;
  }

  const fbAppRaw = obj.firebase_app_id ?? obj.firebaseAppId ?? obj.mobilesdk_app_id;
  if (fbAppRaw !== undefined) {
    const check = validateFirebaseAppId(fbAppRaw);
    if (check.error) return { value: {}, error: check.error };
    out.firebase_app_id = check.value;
  }

  const fbNumRaw = obj.firebase_project_number ?? obj.firebaseProjectNumber ?? obj.project_number;
  if (fbNumRaw !== undefined) {
    const check = validateFirebaseProjectNumber(fbNumRaw);
    if (check.error) return { value: {}, error: check.error };
    out.firebase_project_number = check.value;
  }

  const fbBucketRaw = obj.firebase_storage_bucket ?? obj.firebaseStorageBucket ?? obj.storage_bucket;
  if (fbBucketRaw !== undefined) {
    const check = validateFirebaseStorageBucket(fbBucketRaw);
    if (check.error) return { value: {}, error: check.error };
    out.firebase_storage_bucket = check.value;
  }

  const reqKeyRaw = obj.require_sdk_key ?? obj.requireSdkKey;
  if (reqKeyRaw !== undefined) {
    out.require_sdk_key = Boolean(reqKeyRaw);
  }

  const authModeRaw = typeof (obj.auth_mode ?? obj.authMode) === 'string'
    ? String(obj.auth_mode ?? obj.authMode).trim().toLowerCase()
    : '';
  if (authModeRaw === 'package_name' || authModeRaw === 'api_key' || authModeRaw === 'firebase') {
    out.auth_mode = authModeRaw;
  }

  const syncModeRaw = typeof (obj.sync_mode ?? obj.syncMode) === 'string'
    ? String(obj.sync_mode ?? obj.syncMode).trim().toLowerCase()
    : '';
  if (syncModeRaw === 'aegis_managed' || syncModeRaw === 'hybrid' || syncModeRaw === 'external_backend') {
    out.sync_mode = syncModeRaw;
  }

  const syncUrlRaw = obj.sync_url ?? obj.syncUrl ?? obj.backend_base_url;
  if (syncUrlRaw !== undefined) {
    out.sync_url = sanitizeBannerUrl(syncUrlRaw);
  }

  return { value: out };
}

export function extractConnectionConfig(
  settingsJson: unknown,
  fallback?: { integrationMode?: string; backendBaseUrl?: string }
): AppConnectionConfig {
  const rec =
    settingsJson && typeof settingsJson === 'object' && !Array.isArray(settingsJson)
      ? (settingsJson as Record<string, unknown>)
      : {};
  const fb = extractFirebaseMetadata(rec);
  const rawSyncMode = String(rec.syncMode ?? fallback?.integrationMode ?? 'aegis_managed').toLowerCase();
  const sync_mode: AppConnectionConfig['sync_mode'] =
    rawSyncMode === 'hybrid' || rawSyncMode === 'external_backend' ? rawSyncMode : 'aegis_managed';
  const rawAuthMode = String(rec.authMode ?? '').toLowerCase();
  const auth_mode: AppConnectionConfig['auth_mode'] =
    rawAuthMode === 'api_key' || rawAuthMode === 'firebase' || rawAuthMode === 'package_name'
      ? rawAuthMode
      : rec.requireSdkKeyForPackageSync
        ? 'api_key'
        : fb.firebase_project_id || fb.firebase_app_id
          ? 'firebase'
          : 'package_name';

  return {
    firebase_project_id: fb.firebase_project_id,
    firebase_app_id: fb.firebase_app_id,
    firebase_project_number: fb.firebase_project_number,
    firebase_storage_bucket: fb.firebase_storage_bucket,
    require_sdk_key: Boolean(rec.requireSdkKeyForPackageSync),
    auth_mode,
    sync_mode,
    sync_url: sanitizeBannerUrl(rec.syncUrl ?? fallback?.backendBaseUrl ?? ''),
  };
}

export function withConnectionSettings(
  currentSettings: unknown,
  updates: {
    versionCode?: number;
    connectionConfig?: Partial<AppConnectionConfig>;
  }
): Record<string, unknown> {
  const cfg = updates.connectionConfig || {};
  let base = withFirebaseSettings(currentSettings, {
    firebaseProjectId: cfg.firebase_project_id,
    firebaseAppId: cfg.firebase_app_id,
    firebaseProjectNumber: cfg.firebase_project_number,
    firebaseStorageBucket: cfg.firebase_storage_bucket,
  });

  if (updates.versionCode !== undefined) {
    base.versionCode = parseVersionCode(updates.versionCode, 1);
  }
  if (cfg.require_sdk_key !== undefined) {
    base.requireSdkKeyForPackageSync = Boolean(cfg.require_sdk_key);
  }
  if (cfg.auth_mode !== undefined) {
    base.authMode = cfg.auth_mode;
  }
  if (cfg.sync_mode !== undefined) {
    base.syncMode = cfg.sync_mode;
  }
  if (cfg.sync_url !== undefined) {
    if (cfg.sync_url) base.syncUrl = cfg.sync_url;
    else delete base.syncUrl;
  }
  return base;
}

export interface QuickConnectAppCandidate {
  app_name: string;
  package_name: string;
  version_name: string;
  version_code: number;
  platform: 'android' | 'unity' | 'game' | 'website' | 'ios' | 'api';
  connection_config: Partial<AppConnectionConfig>;
}

export function parseQuickConnectJson(rawText: string): {
  apps?: QuickConnectAppCandidate[];
  sourceFormat?: 'connection_json' | 'google_services_json';
  error?: string;
} {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) {
    return { error: 'Paste a Connection JSON or Android google-services.json payload.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { error: 'Invalid JSON syntax.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { error: 'Quick Connect JSON must be a JSON object or array.' };
  }

  // 1. Detect Android google-services.json structure cleanly
  if (
    !Array.isArray(parsed) &&
    (('project_info' in parsed && typeof (parsed as Record<string, unknown>).project_info === 'object') ||
      Array.isArray((parsed as Record<string, unknown>).client))
  ) {
    const gs = parseGoogleServicesJson(trimmed);
    if (gs.error || !gs.config) {
      return { error: gs.error || 'Could not parse google-services.json.' };
    }
    if (gs.config.clients.length === 0) {
      return { error: 'No valid Android client package_name found inside google-services.json.' };
    }
    return {
      sourceFormat: 'google_services_json',
      apps: gs.config.clients.map((cl) => ({
        app_name: cl.app_name_suggestion,
        package_name: cl.package_name,
        version_name: '1.0.0',
        version_code: 1,
        platform: 'android',
        connection_config: {
          firebase_project_id: gs.config!.project_id,
          firebase_app_id: cl.mobilesdk_app_id,
          firebase_project_number: gs.config!.project_number,
          firebase_storage_bucket: gs.config!.storage_bucket,
          auth_mode: gs.config!.project_id || cl.mobilesdk_app_id ? 'firebase' : 'package_name',
        },
      })),
    };
  }

  // 2. Focused Aegis Connection JSON (single object, array, or { apps: [...] })
  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).apps)
      ? ((parsed as Record<string, unknown>).apps as unknown[])
      : [parsed];

  const candidates: QuickConnectAppCandidate[] = [];
  for (const item of rawList.slice(0, 50)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawPkg = rec.package_name ?? rec.packageName ?? rec.package_or_domain ?? '';
    const pkg = normalizePackageName(rawPkg);
    if (!pkg || !isValidPackageNameFormat(pkg)) {
      return {
        error: `Invalid or missing package_name "${sanitizeText(String(rawPkg || ''), 80)}". Expected reverse-DNS package like com.company.myapp.`,
      };
    }

    const nestedCfgRaw =
      rec.connection_config ?? rec.connectionConfig ?? rec.config ?? rec.connection;
    const flatCfgRaw: Record<string, unknown> = {
      firebase_project_id: rec.firebase_project_id ?? rec.firebaseProjectId,
      firebase_app_id: rec.firebase_app_id ?? rec.firebaseAppId,
      firebase_project_number: rec.firebase_project_number ?? rec.firebaseProjectNumber,
      firebase_storage_bucket: rec.firebase_storage_bucket ?? rec.firebaseStorageBucket,
      require_sdk_key: rec.require_sdk_key ?? rec.requireSdkKey,
      auth_mode: rec.auth_mode ?? rec.authMode,
      sync_mode: rec.sync_mode ?? rec.syncMode,
      sync_url: rec.sync_url ?? rec.syncUrl,
    };

    const nestedCheck = sanitizeConnectionConfig(nestedCfgRaw);
    if (nestedCheck.error) return { error: nestedCheck.error };
    const flatCheck = sanitizeConnectionConfig(flatCfgRaw);
    if (flatCheck.error) return { error: flatCheck.error };

    const mergedCfg: Partial<AppConnectionConfig> = {
      ...flatCheck.value,
      ...nestedCheck.value,
    };

    const rawPlat = sanitizeText(rec.platform || 'android', 20).toLowerCase();
    const platform: QuickConnectAppCandidate['platform'] =
      rawPlat === 'unity' ||
      rawPlat === 'game' ||
      rawPlat === 'website' ||
      rawPlat === 'ios' ||
      rawPlat === 'api'
        ? rawPlat
        : 'android';

    const appName =
      sanitizeText(rec.app_name ?? rec.appName ?? rec.name, 120) ||
      deriveAppNameFromPackage(pkg);
    const versionName =
      sanitizeText(rec.version_name ?? rec.versionName ?? rec.currentVersion, 40) || '1.0.0';
    const versionCode = parseVersionCode(rec.version_code ?? rec.versionCode, 1);

    candidates.push({
      app_name: appName,
      package_name: pkg,
      version_name: versionName,
      version_code: versionCode,
      platform,
      connection_config: mergedCfg,
    });
  }

  if (candidates.length === 0) {
    return { error: 'No valid app entries found in Connection JSON.' };
  }

  return {
    sourceFormat: 'connection_json',
    apps: candidates,
  };
}

export interface AppAdControlsConfig {
  ads_enabled: boolean;
  banner_ads_enabled: boolean;
  interstitial_ads_enabled: boolean;
  rewarded_ads_enabled: boolean;
  use_test_ads: boolean;
  admob_app_id: string;
  banner_ad_unit_id: string;
  interstitial_ad_unit_id: string;
  rewarded_ad_unit_id: string;
  interstitial_interval: number;
  periodic_ad_interval_seconds: number;
  ad_on_three_stars_enabled: boolean;
  ad_on_level_unlock_enabled: boolean;
  show_banner_on_home: boolean;
  show_banner_on_map: boolean;
  show_banner_on_game: boolean;
  daily_bonus_enabled: boolean;
}

export const DEDICATED_AD_CONTROL_KEYS = [
  'ads_enabled',
  'banner_ads_enabled',
  'interstitial_ads_enabled',
  'rewarded_ads_enabled',
  'use_test_ads',
  'admob_app_id',
  'banner_ad_unit_id',
  'interstitial_ad_unit_id',
  'rewarded_ad_unit_id',
  'interstitial_interval',
  'periodic_ad_interval_seconds',
  'ad_on_three_stars_enabled',
  'ad_on_level_unlock_enabled',
  'show_banner_on_home',
  'show_banner_on_map',
  'show_banner_on_game',
  'daily_bonus_enabled',
] as const;

export const DEDICATED_AD_CONTROL_KEY_SET = new Set<string>(DEDICATED_AD_CONTROL_KEYS);

const AD_UNIT_SAFE_RE = /^[a-zA-Z0-9~/_.-]+$/;

export function sanitizeAdUnitId(raw: unknown): string {
  const cleaned = sanitizeText(raw, 120).replace(/\s+/g, '');
  if (!cleaned) return '';
  if (!AD_UNIT_SAFE_RE.test(cleaned)) return '';
  return cleaned;
}

export function clampPeriodicAdIntervalSeconds(raw: unknown, fallback = 180): number {
  const safeFallback =
    Number.isFinite(fallback) ? Math.max(120, Math.min(300, Math.round(fallback))) : 180;
  if (raw === undefined || raw === null || raw === '') return safeFallback;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num)) return safeFallback;
  return Math.max(120, Math.min(300, Math.round(num)));
}

export function clampInterstitialInterval(raw: unknown, fallback = 3): number {
  const safeFallback =
    Number.isFinite(fallback) ? Math.max(1, Math.min(10, Math.round(fallback))) : 3;
  if (raw === undefined || raw === null || raw === '') return safeFallback;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num)) return safeFallback;
  return Math.max(1, Math.min(10, Math.round(num)));
}

function parseOptionalBoolFlag(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (raw === 1 || raw === '1' || raw === 'true') return true;
  if (raw === 0 || raw === '0' || raw === 'false') return false;
  return undefined;
}

export function extractAdControls(
  settingsJson: unknown,
  fallback?: {
    adsEnabled?: boolean;
    admobAppId?: string;
    flagsJson?: unknown;
    packageName?: string;
  }
): AppAdControlsConfig {
  const settings =
    settingsJson && typeof settingsJson === 'object' && !Array.isArray(settingsJson)
      ? (settingsJson as Record<string, unknown>)
      : {};
  const stored =
    settings.adControls && typeof settings.adControls === 'object' && !Array.isArray(settings.adControls)
      ? (settings.adControls as Record<string, unknown>)
      : {};
  const flagsRec =
    fallback?.flagsJson && typeof fallback.flagsJson === 'object' && !Array.isArray(fallback.flagsJson)
      ? (fallback.flagsJson as Record<string, unknown>)
      : {};
  const isCandy = normalizePackageName(fallback?.packageName) === CANDY_MIND_MATCH_PACKAGE;

  const pickBool = (key: string, camelKey: string, defaultVal: boolean): boolean => {
    const fromStored = parseOptionalBoolFlag(stored[key] ?? stored[camelKey]);
    if (fromStored !== undefined) return fromStored;
    const fromFlags = parseOptionalBoolFlag(flagsRec[key] ?? flagsRec[camelKey]);
    if (fromFlags !== undefined) return fromFlags;
    return defaultVal;
  };

  const adsEnabled =
    fallback?.adsEnabled !== undefined
      ? Boolean(fallback.adsEnabled)
      : pickBool('ads_enabled', 'adsEnabled', true);

  const rawAdmobAppId = sanitizeAdUnitId(
    fallback?.admobAppId !== undefined && String(fallback.admobAppId).trim() !== ''
      ? fallback.admobAppId
      : stored.admob_app_id ?? stored.admobAppId ?? flagsRec.admob_app_id
  );
  const admobAppId = rawAdmobAppId || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.admobAppId : '');

  const rawBannerUnit = sanitizeAdUnitId(
    stored.banner_ad_unit_id ?? stored.bannerAdUnitId ?? flagsRec.banner_ad_unit_id
  );
  const rawInterUnit = sanitizeAdUnitId(
    stored.interstitial_ad_unit_id ?? stored.interstitialAdUnitId ?? flagsRec.interstitial_ad_unit_id
  );

  return {
    ads_enabled: adsEnabled,
    banner_ads_enabled: pickBool('banner_ads_enabled', 'bannerAdsEnabled', true),
    interstitial_ads_enabled: pickBool('interstitial_ads_enabled', 'interstitialAdsEnabled', true),
    rewarded_ads_enabled: pickBool('rewarded_ads_enabled', 'rewardedAdsEnabled', true),
    use_test_ads: pickBool('use_test_ads', 'useTestAds', false),
    admob_app_id: admobAppId,
    banner_ad_unit_id: rawBannerUnit || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.bannerAdUnitId : ''),
    interstitial_ad_unit_id:
      rawInterUnit || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.interstitialAdUnitId : ''),
    rewarded_ad_unit_id: sanitizeAdUnitId(
      stored.rewarded_ad_unit_id ?? stored.rewardedAdUnitId ?? flagsRec.rewarded_ad_unit_id
    ),
    interstitial_interval: clampInterstitialInterval(
      stored.interstitial_interval ?? stored.interstitialInterval ?? flagsRec.interstitial_interval,
      3
    ),
    periodic_ad_interval_seconds: clampPeriodicAdIntervalSeconds(
      stored.periodic_ad_interval_seconds ??
        stored.periodicAdIntervalSeconds ??
        flagsRec.periodic_ad_interval_seconds,
      180
    ),
    ad_on_three_stars_enabled: pickBool('ad_on_three_stars_enabled', 'adOnThreeStarsEnabled', true),
    ad_on_level_unlock_enabled: pickBool(
      'ad_on_level_unlock_enabled',
      'adOnLevelUnlockEnabled',
      true
    ),
    show_banner_on_home: pickBool('show_banner_on_home', 'showBannerOnHome', true),
    show_banner_on_map: pickBool('show_banner_on_map', 'showBannerOnMap', true),
    show_banner_on_game: pickBool('show_banner_on_game', 'showBannerOnGame', true),
    daily_bonus_enabled: pickBool('daily_bonus_enabled', 'dailyBonusEnabled', true),
  };
}

export function sanitizeAdControlsPatch(
  rawBody: unknown,
  current: AppAdControlsConfig
): AppAdControlsConfig {
  const root =
    rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};
  const nestedAds =
    root.ads && typeof root.ads === 'object' && !Array.isArray(root.ads)
      ? (root.ads as Record<string, unknown>)
      : root.ad_controls && typeof root.ad_controls === 'object' && !Array.isArray(root.ad_controls)
        ? (root.ad_controls as Record<string, unknown>)
        : root.adControls && typeof root.adControls === 'object' && !Array.isArray(root.adControls)
          ? (root.adControls as Record<string, unknown>)
          : {};
  const nestedFlags =
    root.flags && typeof root.flags === 'object' && !Array.isArray(root.flags)
      ? (root.flags as Record<string, unknown>)
      : {};
  const nestedFeatureFlags =
    root.feature_flags && typeof root.feature_flags === 'object' && !Array.isArray(root.feature_flags)
      ? (root.feature_flags as Record<string, unknown>)
      : {};

  const pickVal = (snake: string, camel: string) => {
    for (const src of [root, nestedAds, nestedFlags, nestedFeatureFlags]) {
      if (src[snake] !== undefined) return src[snake];
      if (src[camel] !== undefined) return src[camel];
    }
    return undefined;
  };

  const resolveBool = (snake: string, camel: string, prev: boolean, altSnake?: string): boolean => {
    const raw = pickVal(snake, camel) ?? (altSnake ? pickVal(altSnake, camel) : undefined);
    const parsed = parseOptionalBoolFlag(raw);
    return parsed !== undefined ? parsed : prev;
  };

  const rawAdmob = pickVal('admob_app_id', 'admobAppId');
  const rawBannerUnit = pickVal('banner_ad_unit_id', 'bannerAdUnitId');
  const rawInterUnit = pickVal('interstitial_ad_unit_id', 'interstitialAdUnitId');
  const rawRewardedUnit = pickVal('rewarded_ad_unit_id', 'rewardedAdUnitId');
  const rawInterInterval = pickVal('interstitial_interval', 'interstitialInterval');
  const rawInterval = pickVal('periodic_ad_interval_seconds', 'periodicAdIntervalSeconds');

  return {
    ads_enabled: resolveBool('ads_enabled', 'adsEnabled', current.ads_enabled, 'enabled'),
    banner_ads_enabled: resolveBool(
      'banner_ads_enabled',
      'bannerAdsEnabled',
      current.banner_ads_enabled
    ),
    interstitial_ads_enabled: resolveBool(
      'interstitial_ads_enabled',
      'interstitialAdsEnabled',
      current.interstitial_ads_enabled
    ),
    rewarded_ads_enabled: resolveBool(
      'rewarded_ads_enabled',
      'rewardedAdsEnabled',
      current.rewarded_ads_enabled
    ),
    use_test_ads: resolveBool('use_test_ads', 'useTestAds', current.use_test_ads),
    admob_app_id: rawAdmob !== undefined ? sanitizeAdUnitId(rawAdmob) : current.admob_app_id,
    banner_ad_unit_id:
      rawBannerUnit !== undefined ? sanitizeAdUnitId(rawBannerUnit) : current.banner_ad_unit_id,
    interstitial_ad_unit_id:
      rawInterUnit !== undefined
        ? sanitizeAdUnitId(rawInterUnit)
        : current.interstitial_ad_unit_id,
    rewarded_ad_unit_id:
      rawRewardedUnit !== undefined
        ? sanitizeAdUnitId(rawRewardedUnit)
        : current.rewarded_ad_unit_id,
    interstitial_interval:
      rawInterInterval !== undefined
        ? clampInterstitialInterval(rawInterInterval, current.interstitial_interval)
        : current.interstitial_interval,
    periodic_ad_interval_seconds:
      rawInterval !== undefined
        ? clampPeriodicAdIntervalSeconds(rawInterval, current.periodic_ad_interval_seconds)
        : current.periodic_ad_interval_seconds,
    ad_on_three_stars_enabled: resolveBool(
      'ad_on_three_stars_enabled',
      'adOnThreeStarsEnabled',
      current.ad_on_three_stars_enabled
    ),
    ad_on_level_unlock_enabled: resolveBool(
      'ad_on_level_unlock_enabled',
      'adOnLevelUnlockEnabled',
      current.ad_on_level_unlock_enabled
    ),
    show_banner_on_home: resolveBool(
      'show_banner_on_home',
      'showBannerOnHome',
      current.show_banner_on_home
    ),
    show_banner_on_map: resolveBool(
      'show_banner_on_map',
      'showBannerOnMap',
      current.show_banner_on_map
    ),
    show_banner_on_game: resolveBool(
      'show_banner_on_game',
      'showBannerOnGame',
      current.show_banner_on_game
    ),
    daily_bonus_enabled: resolveBool(
      'daily_bonus_enabled',
      'dailyBonusEnabled',
      current.daily_bonus_enabled
    ),
  };
}

export function withAdControlsSettings(
  currentSettings: unknown,
  adControls: AppAdControlsConfig
): Record<string, unknown> {
  const base =
    currentSettings && typeof currentSettings === 'object' && !Array.isArray(currentSettings)
      ? { ...(currentSettings as Record<string, unknown>) }
      : {};
  base.adControls = adControls;
  return base;
}

export interface AppLinksConfig {
  play_store_url: string;
  privacy_policy_url: string;
  terms_url: string;
  website_url: string;
  support_url: string;
  support_email: string;
}

export interface AppShareConfig {
  enabled: boolean;
  title: string;
  message: string;
  share_url: string;
  reward_coins: number;
  reward_boosters: number;
  cooldown_seconds: number;
  max_rewards_per_day: number;
}

export interface PrivacyPolicySection {
  title: string;
  body: string;
}

export interface AppPrivacyPolicyConfig {
  last_updated: string;
  intro_text: string;
  policy_url: string;
  sections: PrivacyPolicySection[];
}

export interface AppRemoteBannerItem {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  ctaText: string;
  ctaUrl: string;
  imageUrl: string;
  actionType: RemoteBannerActionType;
  actionTarget: string;
  priority: number;
  isActive: boolean;
}

export interface AppMaintenanceDetailsConfig {
  title: string;
  retry_after_seconds: number;
}

export interface AppVersionGateExtraConfig {
  min_supported_version_code: number | null;
  updateTitle: string;
  updateMessage: string;
  storeUrl: string;
}

export interface GameFeatureFlagsConfig {
  share_reward_enabled: boolean;
  hints_enabled: boolean;
  shuffle_enabled: boolean;
  daily_bonus_enabled: boolean;
  live_banners_enabled: boolean;
  online_prompt_enabled: boolean;
  streak_multiplier_enabled: boolean;
  early_finish_allowed: boolean;
}

export interface AnnouncementExtraMeta {
  recordUid: string;
  badge: string;
  ctaText: string;
  actionType: RemoteBannerActionType;
  actionTarget: string;
  isPinned: boolean;
}

function asObjRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function sanitizeEmailSimple(raw: unknown): string {
  const cleaned = sanitizeText(raw, 160).toLowerCase();
  if (!cleaned) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned) ? cleaned : '';
}

function clampIntRange(raw: unknown, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function extractAppLinksConfig(settingsJson: unknown, packageName?: string): AppLinksConfig {
  const settings = asObjRecord(settingsJson);
  const links = asObjRecord(settings.linksConfig);
  const branding = asObjRecord(settings.branding);
  const isCandy = normalizePackageName(packageName) === CANDY_MIND_MATCH_PACKAGE;
  const rawPlayStore = sanitizeHttpsUrl(
    links.play_store_url ?? links.playStoreUrl ?? branding.playStoreUrl ?? branding.play_store_url
  );
  return {
    play_store_url: rawPlayStore || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.playStoreUrl : ''),
    privacy_policy_url: sanitizeHttpsUrl(
      links.privacy_policy_url ??
        links.privacyPolicyUrl ??
        branding.privacyPolicyUrl ??
        branding.privacy_policy_url
    ),
    terms_url: sanitizeHttpsUrl(links.terms_url ?? links.termsUrl ?? branding.termsUrl ?? branding.terms_url),
    website_url: sanitizeHttpsUrl(
      links.website_url ?? links.websiteUrl ?? branding.websiteUrl ?? branding.website_url
    ),
    support_url: sanitizeHttpsUrl(links.support_url ?? links.supportUrl),
    support_email: sanitizeEmailSimple(
      links.support_email ?? links.supportEmail ?? branding.supportEmail ?? branding.support_email
    ),
  };
}

export function validateAndSanitizeLinksPatch(
  rawLinks: unknown,
  current: AppLinksConfig
): { value: AppLinksConfig; error?: string } {
  const rec = asObjRecord(rawLinks);
  const fields: Array<{
    key: keyof Omit<AppLinksConfig, 'support_email'>;
    camel: string;
    label: string;
  }> = [
    { key: 'play_store_url', camel: 'playStoreUrl', label: 'Play Store URL' },
    { key: 'privacy_policy_url', camel: 'privacyPolicyUrl', label: 'Privacy Policy URL' },
    { key: 'terms_url', camel: 'termsUrl', label: 'Terms URL' },
    { key: 'website_url', camel: 'websiteUrl', label: 'Website URL' },
    { key: 'support_url', camel: 'supportUrl', label: 'Support URL' },
  ];

  const next: AppLinksConfig = { ...current };
  for (const f of fields) {
    if (rec[f.key] !== undefined || rec[f.camel] !== undefined) {
      const check = validateHttpsUrlInput(rec[f.key] ?? rec[f.camel], f.label);
      if (check.error) return { value: current, error: check.error };
      next[f.key] = check.value;
    }
  }
  if (rec.support_email !== undefined || rec.supportEmail !== undefined) {
    const rawEmail = sanitizeText(rec.support_email ?? rec.supportEmail, 160).toLowerCase();
    if (rawEmail && !sanitizeEmailSimple(rawEmail)) {
      return { value: current, error: 'Support email must be a valid email address.' };
    }
    next.support_email = rawEmail;
  }
  return { value: next };
}

export function extractAppShareConfig(settingsJson: unknown, packageName?: string): AppShareConfig {
  const settings = asObjRecord(settingsJson);
  const share = asObjRecord(settings.shareConfig);
  const branding = asObjRecord(settings.branding);
  const links = extractAppLinksConfig(settingsJson, packageName);
  return {
    enabled:
      typeof share.enabled === 'boolean'
        ? share.enabled
        : true,
    title: sanitizeText(share.title ?? branding.shareTitle ?? branding.share_title, 160) || 'Share & Earn Rewards',
    message:
      sanitizeText(share.message ?? branding.shareMessage ?? branding.share_message, 500) ||
      'Play Candy Mind Match with me and challenge my high score!',
    share_url: sanitizeHttpsUrl(share.share_url ?? share.shareUrl) || links.play_store_url,
    reward_coins: clampIntRange(share.reward_coins ?? share.rewardCoins, 0, 100_000, 50),
    reward_boosters: clampIntRange(share.reward_boosters ?? share.rewardBoosters, 0, 100, 1),
    cooldown_seconds: clampIntRange(share.cooldown_seconds ?? share.cooldownSeconds, 0, 86_400, 3600),
    max_rewards_per_day: clampIntRange(
      share.max_rewards_per_day ?? share.maxRewardsPerDay,
      0,
      100,
      3
    ),
  };
}

export function validateAndSanitizeSharePatch(
  rawShare: unknown,
  current: AppShareConfig
): { value: AppShareConfig; error?: string } {
  const rec = asObjRecord(rawShare);
  const next: AppShareConfig = { ...current };

  if (rec.enabled !== undefined) {
    const b = parseOptionalBoolFlag(rec.enabled);
    if (b !== undefined) next.enabled = b;
  }
  if (rec.title !== undefined) {
    next.title = sanitizeText(rec.title, 160);
  }
  if (rec.message !== undefined) {
    next.message = sanitizeText(rec.message, 500);
  }
  if (rec.share_url !== undefined || rec.shareUrl !== undefined) {
    const urlCheck = validateHttpsUrlInput(rec.share_url ?? rec.shareUrl, 'Share URL');
    if (urlCheck.error) return { value: current, error: urlCheck.error };
    next.share_url = urlCheck.value;
  }
  if (rec.reward_coins !== undefined || rec.rewardCoins !== undefined) {
    next.reward_coins = clampIntRange(rec.reward_coins ?? rec.rewardCoins, 0, 100_000, current.reward_coins);
  }
  if (rec.reward_boosters !== undefined || rec.rewardBoosters !== undefined) {
    next.reward_boosters = clampIntRange(
      rec.reward_boosters ?? rec.rewardBoosters,
      0,
      100,
      current.reward_boosters
    );
  }
  if (rec.cooldown_seconds !== undefined || rec.cooldownSeconds !== undefined) {
    next.cooldown_seconds = clampIntRange(
      rec.cooldown_seconds ?? rec.cooldownSeconds,
      0,
      86_400,
      current.cooldown_seconds
    );
  }
  if (rec.max_rewards_per_day !== undefined || rec.maxRewardsPerDay !== undefined) {
    next.max_rewards_per_day = clampIntRange(
      rec.max_rewards_per_day ?? rec.maxRewardsPerDay,
      0,
      100,
      current.max_rewards_per_day
    );
  }
  return { value: next };
}

export function extractAppPrivacyPolicyConfig(
  settingsJson: unknown,
  packageName?: string
): AppPrivacyPolicyConfig {
  const settings = asObjRecord(settingsJson);
  const pp = asObjRecord(settings.privacyPolicyConfig);
  const links = extractAppLinksConfig(settingsJson, packageName);

  const rawSections = Array.isArray(pp.sections) ? pp.sections : [];
  const sections: PrivacyPolicySection[] = rawSections
    .slice(0, 30)
    .map((item) => {
      const r = asObjRecord(item);
      const title = sanitizeText(r.title, 140);
      const body = sanitizeText(r.body, 4000);
      return title || body ? { title, body } : null;
    })
    .filter((x): x is PrivacyPolicySection => x !== null);

  return {
    last_updated: sanitizeText(pp.last_updated ?? pp.lastUpdated, 40) || new Date().toISOString().slice(0, 10),
    intro_text:
      sanitizeText(pp.intro_text ?? pp.introText, 2000) ||
      'We respect your privacy and only process minimal technical telemetry required for game progression, remote config, and rewarded ads.',
    policy_url: sanitizeHttpsUrl(pp.policy_url ?? pp.policyUrl) || links.privacy_policy_url,
    sections:
      sections.length > 0
        ? sections
        : [
            {
              title: 'Data & Gameplay Storage',
              body: 'Game progress, high scores, and booster balances are stored locally on your device and synchronized only when connected to live services.',
            },
            {
              title: 'Advertising & Consent',
              body: 'Banner, interstitial, and rewarded video ads are served responsibly via Google AdMob according to your regional consent settings.',
            },
          ],
  };
}

export function validateAndSanitizePrivacyPolicyPatch(
  rawPolicy: unknown,
  current: AppPrivacyPolicyConfig
): { value: AppPrivacyPolicyConfig; error?: string } {
  const rec = asObjRecord(rawPolicy);
  const next: AppPrivacyPolicyConfig = { ...current, sections: [...current.sections] };

  if (rec.last_updated !== undefined || rec.lastUpdated !== undefined) {
    next.last_updated = sanitizeText(rec.last_updated ?? rec.lastUpdated, 40) || current.last_updated;
  }
  if (rec.intro_text !== undefined || rec.introText !== undefined) {
    next.intro_text = sanitizeText(rec.intro_text ?? rec.introText, 2000);
  }
  if (rec.policy_url !== undefined || rec.policyUrl !== undefined) {
    const check = validateHttpsUrlInput(rec.policy_url ?? rec.policyUrl, 'Privacy Policy URL');
    if (check.error) return { value: current, error: check.error };
    next.policy_url = check.value;
  }
  if (Array.isArray(rec.sections)) {
    next.sections = rec.sections
      .slice(0, 30)
      .map((item) => {
        const s = asObjRecord(item);
        const title = sanitizeText(s.title, 140);
        const body = sanitizeText(s.body, 4000);
        return title || body ? { title, body } : null;
      })
      .filter((x): x is PrivacyPolicySection => x !== null);
  }
  return { value: next };
}

export function extractAppBannersConfig(
  settingsJson: unknown,
  primaryBanner?: RemoteBannerConfig
): AppRemoteBannerItem[] {
  const settings = asObjRecord(settingsJson);
  const rawList = Array.isArray(settings.bannersConfig) ? settings.bannersConfig : [];
  if (rawList.length > 0) {
    return rawList
      .slice(0, 20)
      .map((item, idx) => {
        const r = asObjRecord(item);
        const ctaUrl = sanitizeHttpsUrl(r.ctaUrl ?? r.cta_url);
        const actionType = normalizeBannerActionType(
          r.actionType ?? r.action_type,
          ctaUrl ? 'URL' : 'PLAY'
        );
        const rawTarget = sanitizeText(r.actionTarget ?? r.action_target, 600);
        const actionTarget =
          actionType === 'URL' ? sanitizeHttpsUrl(rawTarget || ctaUrl) : rawTarget;
        const prio = Number(r.priority ?? (20 - idx));
        return {
          id: sanitizeText(r.id, 60) || `banner_${idx + 1}`,
          title: sanitizeText(r.title, 120),
          subtitle: sanitizeText(r.subtitle ?? r.message, 500),
          badge: sanitizeText(r.badge, 40),
          ctaText: sanitizeText(r.ctaText ?? r.cta_label ?? r.ctaLabel, 40),
          ctaUrl,
          imageUrl: sanitizeBannerUrl(r.imageUrl ?? r.image_url),
          actionType,
          actionTarget,
          priority: Number.isFinite(prio) ? Math.max(-999, Math.min(999, Math.round(prio))) : 0,
          isActive:
            typeof r.isActive === 'boolean'
              ? r.isActive
              : typeof r.is_active === 'boolean'
                ? r.is_active
                : Boolean(r.enabled ?? true),
        };
      })
      .sort((a, b) => b.priority - a.priority);
  }

  if (primaryBanner && (primaryBanner.enabled || primaryBanner.title || primaryBanner.message)) {
    const actionType = normalizeBannerActionType(
      primaryBanner.actionType,
      primaryBanner.cta_url ? 'URL' : 'PLAY'
    );
    return [
      {
        id: primaryBanner.id || 'primary_banner',
        title: primaryBanner.title,
        subtitle: primaryBanner.message,
        badge: primaryBanner.badge || '',
        ctaText: primaryBanner.cta_label,
        ctaUrl: primaryBanner.cta_url,
        imageUrl: primaryBanner.image_url,
        actionType,
        actionTarget:
          actionType === 'URL'
            ? sanitizeHttpsUrl(primaryBanner.actionTarget || primaryBanner.cta_url)
            : sanitizeText(primaryBanner.actionTarget || '', 200),
        priority: primaryBanner.priority ?? 10,
        isActive: primaryBanner.enabled,
      },
    ];
  }

  return [];
}

export function validateAndSanitizeBannersPatch(
  rawBanners: unknown
): { value: AppRemoteBannerItem[]; error?: string } {
  if (!Array.isArray(rawBanners)) {
    return { value: [], error: 'banners must be an array.' };
  }
  const out: AppRemoteBannerItem[] = [];
  for (let idx = 0; idx < Math.min(rawBanners.length, 20); idx++) {
    const r = asObjRecord(rawBanners[idx]);
    const actionType = normalizeBannerActionType(
      r.actionType ?? r.action_type,
      r.ctaUrl || r.cta_url ? 'URL' : 'PLAY'
    );
    const ctaRaw = r.ctaUrl ?? r.cta_url;
    const ctaCheck = validateHttpsUrlInput(ctaRaw, `Banner #${idx + 1} CTA URL`);
    if (ctaCheck.error) return { value: [], error: ctaCheck.error };

    const rawTarget = sanitizeText(r.actionTarget ?? r.action_target, 600);
    let actionTarget = rawTarget;
    if (actionType === 'URL' && rawTarget) {
      const targetCheck = validateHttpsUrlInput(rawTarget, `Banner #${idx + 1} actionTarget`);
      if (targetCheck.error) return { value: [], error: targetCheck.error };
      actionTarget = targetCheck.value;
    }

    const prio = Number(r.priority ?? (20 - idx));
    out.push({
      id: sanitizeText(r.id, 60) || `banner_${idx + 1}`,
      title: sanitizeText(r.title, 120),
      subtitle: sanitizeText(r.subtitle ?? r.message, 500),
      badge: sanitizeText(r.badge, 40),
      ctaText: sanitizeText(r.ctaText ?? r.cta_label ?? r.ctaLabel, 40),
      ctaUrl: ctaCheck.value,
      imageUrl: sanitizeBannerUrl(r.imageUrl ?? r.image_url),
      actionType,
      actionTarget: actionType === 'URL' ? actionTarget || ctaCheck.value : actionTarget,
      priority: Number.isFinite(prio) ? Math.max(-999, Math.min(999, Math.round(prio))) : 0,
      isActive:
        typeof r.isActive === 'boolean'
          ? r.isActive
          : typeof r.is_active === 'boolean'
            ? r.is_active
            : Boolean(r.enabled ?? true),
    });
  }
  return { value: out };
}

export function extractMaintenanceDetailsConfig(settingsJson: unknown): AppMaintenanceDetailsConfig {
  const settings = asObjRecord(settingsJson);
  const md = asObjRecord(settings.maintenanceDetails);
  return {
    title: sanitizeText(md.title, 120) || 'Scheduled Maintenance',
    retry_after_seconds: clampIntRange(md.retry_after_seconds ?? md.retryAfterSeconds, 10, 86_400, 300),
  };
}

export function extractVersionGateExtraConfig(
  settingsJson: unknown,
  packageName?: string
): AppVersionGateExtraConfig {
  const settings = asObjRecord(settingsJson);
  const vg = asObjRecord(settings.versionGate);
  const rawMin = vg.min_supported_version_code ?? vg.minSupportedVersionCode;
  const parsedMin =
    rawMin !== undefined && rawMin !== null && rawMin !== ''
      ? parseVersionCode(rawMin, 1)
      : null;
  const links = extractAppLinksConfig(settingsJson, packageName);
  return {
    min_supported_version_code: parsedMin,
    updateTitle: sanitizeText(vg.updateTitle ?? vg.update_title, 120) || 'Update Available',
    updateMessage:
      sanitizeText(vg.updateMessage ?? vg.update_message, 400) ||
      'A newer version with performance improvements and live rewards is ready.',
    storeUrl: sanitizeHttpsUrl(vg.storeUrl ?? vg.store_url) || links.play_store_url,
  };
}

export function extractGameFeatureFlags(
  settingsJson: unknown,
  adControls: AppAdControlsConfig,
  customFlags: Record<string, RemoteFlagScalar>,
  dbFlags: Array<{ key: string; isEnabled: boolean; appId: number | null }>
): GameFeatureFlagsConfig {
  const settings = asObjRecord(settingsJson);
  const stored = asObjRecord(settings.gameFeatureFlags);
  const dbMap = new Map<string, boolean>();
  for (const f of dbFlags) {
    const publicKey = f.appId ? f.key.replace(new RegExp(`@app${f.appId}$`), '') : f.key;
    if (!dbMap.has(publicKey) || f.appId !== null) {
      dbMap.set(publicKey, Boolean(f.isEnabled));
    }
  }

  const pickBool = (key: keyof GameFeatureFlagsConfig, defaultVal: boolean): boolean => {
    const fromCustom = parseOptionalBoolFlag(customFlags[key]);
    if (fromCustom !== undefined) return fromCustom;
    const fromStored = parseOptionalBoolFlag(stored[key]);
    if (fromStored !== undefined) return fromStored;
    if (dbMap.has(key)) return Boolean(dbMap.get(key));
    return defaultVal;
  };

  return {
    share_reward_enabled: pickBool('share_reward_enabled', true),
    hints_enabled: pickBool('hints_enabled', true),
    shuffle_enabled: pickBool('shuffle_enabled', true),
    daily_bonus_enabled:
      parseOptionalBoolFlag(customFlags.daily_bonus_enabled) ?? adControls.daily_bonus_enabled,
    live_banners_enabled: pickBool('live_banners_enabled', true),
    online_prompt_enabled: pickBool('online_prompt_enabled', true),
    streak_multiplier_enabled: pickBool('streak_multiplier_enabled', true),
    early_finish_allowed: pickBool('early_finish_allowed', true),
  };
}

export function extractAnnouncementMetaMap(
  settingsJson: unknown
): Record<string, AnnouncementExtraMeta> {
  const settings = asObjRecord(settingsJson);
  const rawMap = asObjRecord(settings.announcementMeta);
  const out: Record<string, AnnouncementExtraMeta> = {};
  for (const [id, val] of Object.entries(rawMap)) {
    const r = asObjRecord(val);
    const actionType = normalizeBannerActionType(
      r.actionType ?? r.action_type,
      r.actionTarget || r.action_target ? 'URL' : 'NONE'
    );
    const rawTarget = sanitizeText(r.actionTarget ?? r.action_target, 600);
    out[id] = {
      recordUid: sanitizeText(r.recordUid ?? r.record_uid, 60) || `ann_${id}`,
      badge: sanitizeText(r.badge, 40),
      ctaText: sanitizeText(r.ctaText ?? r.cta_text, 40),
      actionType,
      actionTarget: actionType === 'URL' ? sanitizeHttpsUrl(rawTarget) : rawTarget,
      isPinned: Boolean(r.isPinned ?? r.is_pinned),
    };
  }
  return out;
}

export function withAnnouncementMetaEntry(
  currentSettings: unknown,
  annId: number,
  meta: Partial<AnnouncementExtraMeta>
): Record<string, unknown> {
  const base = { ...asObjRecord(currentSettings) };
  const map = { ...extractAnnouncementMetaMap(base) };
  const key = String(annId);
  const prev = map[key] || {
    recordUid: `ann_${annId}`,
    badge: '',
    ctaText: '',
    actionType: 'NONE' as RemoteBannerActionType,
    actionTarget: '',
    isPinned: false,
  };
  map[key] = {
    ...prev,
    ...meta,
    recordUid: meta.recordUid || prev.recordUid || `ann_${annId}`,
  };
  base.announcementMeta = map;
  return base;
}

export function removeAnnouncementMetaEntry(
  currentSettings: unknown,
  annId: number
): Record<string, unknown> {
  const base = { ...asObjRecord(currentSettings) };
  const map = { ...extractAnnouncementMetaMap(base) };
  delete map[String(annId)];
  base.announcementMeta = map;
  return base;
}

export function buildCandyMindMatchSyncedSettings(
  currentSettings: unknown,
  options?: { overrideExistingAdIds?: boolean }
): Record<string, unknown> {
  const override = Boolean(options?.overrideExistingAdIds);
  const base = { ...asObjRecord(currentSettings) };
  const currentAdControls = extractAdControls(base, {
    adsEnabled: true,
    admobAppId: override ? CANDY_MIND_MATCH_DEFAULTS.admobAppId : undefined,
    packageName: CANDY_MIND_MATCH_PACKAGE,
  });

  const nextAdControls: AppAdControlsConfig = {
    ...currentAdControls,
    ads_enabled: true,
    use_test_ads: false,
    banner_ads_enabled: true,
    interstitial_ads_enabled: true,
    show_banner_on_home: true,
    show_banner_on_map: true,
    show_banner_on_game: true,
    admob_app_id: override
      ? CANDY_MIND_MATCH_DEFAULTS.admobAppId
      : currentAdControls.admob_app_id || CANDY_MIND_MATCH_DEFAULTS.admobAppId,
    banner_ad_unit_id: override
      ? CANDY_MIND_MATCH_DEFAULTS.bannerAdUnitId
      : currentAdControls.banner_ad_unit_id || CANDY_MIND_MATCH_DEFAULTS.bannerAdUnitId,
    interstitial_ad_unit_id: override
      ? CANDY_MIND_MATCH_DEFAULTS.interstitialAdUnitId
      : currentAdControls.interstitial_ad_unit_id || CANDY_MIND_MATCH_DEFAULTS.interstitialAdUnitId,
  };

  const currentLinks = extractAppLinksConfig(base, CANDY_MIND_MATCH_PACKAGE);
  const nextLinks: AppLinksConfig = {
    ...currentLinks,
    play_store_url: currentLinks.play_store_url || CANDY_MIND_MATCH_DEFAULTS.playStoreUrl,
  };

  const currentVg = extractVersionGateExtraConfig(base, CANDY_MIND_MATCH_PACKAGE);
  const nextVg: AppVersionGateExtraConfig = {
    ...currentVg,
    min_supported_version_code:
      currentVg.min_supported_version_code !== null
        ? Math.min(currentVg.min_supported_version_code, CANDY_MIND_MATCH_DEFAULTS.versionCode)
        : CANDY_MIND_MATCH_DEFAULTS.minSupportedVersionCode,
    storeUrl: nextLinks.play_store_url,
  };

  const currentBranding = asObjRecord(base.branding);
  const nextBranding = {
    ...currentBranding,
    playStoreUrl: sanitizeHttpsUrl(currentBranding.playStoreUrl) || nextLinks.play_store_url,
  };

  const nextSettings = withConnectionSettings(
    withAdControlsSettings(
      {
        ...base,
        linksConfig: nextLinks,
        versionGate: nextVg,
        branding: nextBranding,
      },
      nextAdControls
    ),
    {
      versionCode: CANDY_MIND_MATCH_DEFAULTS.versionCode,
      connectionConfig: {
        firebase_project_id:
          typeof base.firebaseProjectId === 'string' && base.firebaseProjectId
            ? base.firebaseProjectId
            : CANDY_MIND_MATCH_DEFAULTS.firebaseProjectId,
        firebase_app_id:
          typeof base.firebaseAppId === 'string' && base.firebaseAppId
            ? base.firebaseAppId
            : CANDY_MIND_MATCH_DEFAULTS.firebaseAppId,
        firebase_project_number:
          typeof base.firebaseProjectNumber === 'string' && base.firebaseProjectNumber
            ? base.firebaseProjectNumber
            : CANDY_MIND_MATCH_DEFAULTS.firebaseProjectNumber,
      },
    }
  );

  return nextSettings;
}




