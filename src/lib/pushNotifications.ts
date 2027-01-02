import { extractFirebaseMetadata } from './packageSync.ts';

export type PushTargetType = 'all_users' | 'topic' | 'token';
export type PushPayloadMode = 'notification_and_data' | 'data_only';

export const CANDY_PUSH_CHANNEL_IDS = [
  'candy_mind_match_alerts',
  'candy_mind_match_general',
] as const;

export const CANDY_NAVIGATION_SCREENS = [
  'notifications',
  'daily_rewards',
  'events',
  'levels',
  'settings',
  'home',
  'play',
] as const;

export interface StoredPushFcmConfig {
  type: 'service_account';
  projectId: string;
  clientEmail: string;
  privateKey: string;
  privateKeyId: string;
  tokenUri: string;
  defaultTopic: string;
  updatedAt: string;
}

export interface StoredPushDeviceToken {
  token: string;
  tokenHash?: string;
  tokenPreview?: string;
  externalUserId?: string;
  platform?: string;
  appVersion?: string;
  deviceModel?: string;
  fcmTopic?: string;
  notificationsGranted?: boolean;
  trigger?: string;
  topics?: string[];
  updatedAt: string;
}

export interface PublicPushConfig {
  configured: boolean;
  provider: 'firebase-fcm-v1' | 'unconfigured';
  projectId: string;
  firebaseProjectId: string;
  firebaseProjectNumber: string;
  firebaseAppId: string;
  clientEmailMasked: string;
  privateKeyId: string;
  defaultTopic: string;
  updatedAt: string | null;
  registeredDevicesCount: number;
}

export interface PushDispatchInput {
  title: string;
  body: string;
  targetType: PushTargetType;
  topic?: string;
  token?: string;
  imageUrl?: string;
  deepLink?: string;
  channelId?: string;
  screen?: string;
  level?: string;
  externalUrl?: string;
  payloadMode?: PushPayloadMode;
  alsoPublishAnnouncement?: boolean;
  isTest?: boolean;
  warnings?: string[];
}

export interface FcmSendResult {
  ok: boolean;
  stage: 'oauth' | 'fcm' | 'validation';
  httpStatus: number;
  messageId: string;
  errorCode: string;
  errorMessage: string;
  targetType: PushTargetType;
  targetValue: string;
}

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const PROJECT_ID_RE = /^[a-z0-9-]{4,80}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOPIC_RE = /^[a-zA-Z0-9-_.~%]{1,120}$/;

function asRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function cleanStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

export function maskServiceAccountEmail(email: string): string {
  const trimmed = cleanStr(email, 160);
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return '';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visible = local.slice(0, Math.min(4, local.length));
  return `${visible}***@${domain}`;
}

export function sanitizeTopicName(raw: unknown, fallback = 'all_users'): string {
  const cleaned = cleanStr(raw, 120).replace(/^\/topics\//, '');
  if (!cleaned) return fallback;
  const safe = cleaned.replace(/[^a-zA-Z0-9-_.~%]+/g, '_').replace(/^_+|_+$/g, '');
  if (!safe || !TOPIC_RE.test(safe)) return fallback;
  return safe;
}

function isDisallowedPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.startsWith('169.254.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  );
}

export function validateOptionalHttpsImageUrl(
  raw: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = cleanStr(raw, 600);
  if (!trimmed) return { ok: true, value: '' };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Image URL must use https://.' };
    }
    if (isDisallowedPrivateHost(parsed.hostname)) {
      return { ok: false, error: 'Image URL hostname cannot point to a local or private network address.' };
    }
    return { ok: true, value: parsed.toString() };
  } catch {
    return { ok: false, error: 'Image URL must be a valid https:// URL.' };
  }
}

export function sanitizeChannelId(
  raw: unknown,
  fallback = 'candy_mind_match_alerts'
): string {
  const cleaned = cleanStr(raw, 64);
  if (!cleaned) return fallback;
  if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(cleaned)) return fallback;
  return cleaned;
}

export function validateOptionalScreen(
  raw: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  const cleaned = cleanStr(raw, 60).toLowerCase();
  if (!cleaned || cleaned === 'none') return { ok: true, value: '' };
  if (!/^[a-z0-9_-]{1,60}$/.test(cleaned)) {
    return {
      ok: false,
      error:
        'Screen key must be lowercase alphanumeric/underscores (e.g. notifications, daily_rewards, levels, settings, home, play).',
    };
  }
  return { ok: true, value: cleaned };
}

export function validateOptionalLevel(
  raw: unknown
): { ok: true; value: string; warning?: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: true, value: '' };
  }
  const n = Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 1 || n > 200) {
    return { ok: false, error: 'Level must be a whole number between 1 and 200.' };
  }
  if (n > 30) {
    return {
      ok: true,
      value: String(n),
      warning: `Level ${n} exceeds the v1.2.0 APK level cap (30 levels). Confirm the live APK supports 200 levels before sending broadly.`,
    };
  }
  return { ok: true, value: String(n) };
}

export function validateOptionalExternalHttpsUrl(
  raw: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = cleanStr(raw, 600);
  if (!trimmed) return { ok: true, value: '' };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'External URL must use https://.' };
    }
    if (isDisallowedPrivateHost(parsed.hostname)) {
      return {
        ok: false,
        error: 'External URL hostname cannot point to a local or private network address.',
      };
    }
    return { ok: true, value: parsed.toString() };
  } catch {
    return { ok: false, error: 'External URL must be a valid https:// URL.' };
  }
}

export function validateOptionalDeepLink(
  raw: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = cleanStr(raw, 500);
  if (!trimmed) return { ok: true, value: '' };
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
    return { ok: false, error: 'Deep link contains a disallowed URI scheme.' };
  }
  if (trimmed.startsWith('/')) {
    return { ok: true, value: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
    if (!['https', 'http'].includes(scheme) && !/^[a-z][a-z0-9+.-]{1,30}$/.test(scheme)) {
      return { ok: false, error: 'Deep link URI scheme is invalid.' };
    }
    return { ok: true, value: trimmed };
  } catch {
    // Allow simple in-app route names like "store" or "daily_rewards"
    if (/^[a-zA-Z0-9_/?=&.-]{1,200}$/.test(trimmed)) {
      return { ok: true, value: trimmed };
    }
    return {
      ok: false,
      error: 'Deep link must be an https:// URL, an app scheme (e.g. candymindmatch://daily_rewards), or an in-app route.',
    };
  }
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = pem
    .replace(/\\n/g, '\n')
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s+/g, '');
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function parseAndValidateServiceAccountJson(
  rawInput: unknown,
  defaultTopicInput?: unknown
): { ok: true; config: StoredPushFcmConfig } | { ok: false; error: string } {
  let obj: Record<string, unknown>;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { ok: false, error: 'Firebase Service Account JSON cannot be empty.' };
    }
    try {
      const parsed = JSON.parse(trimmed);
      obj = asRecord(parsed);
    } catch {
      return { ok: false, error: 'Invalid JSON syntax in Firebase Service Account JSON.' };
    }
  } else {
    obj = asRecord(rawInput);
  }

  const type = cleanStr(obj.type, 40);
  if (type && type !== 'service_account') {
    return { ok: false, error: 'JSON "type" must be "service_account".' };
  }

  const projectId = cleanStr(obj.project_id ?? obj.projectId, 80).toLowerCase();
  if (!projectId || !PROJECT_ID_RE.test(projectId)) {
    return {
      ok: false,
      error: 'Firebase Service Account JSON is missing a valid "project_id" (lowercase letters, numbers, hyphens).',
    };
  }

  const clientEmail = cleanStr(obj.client_email ?? obj.clientEmail, 180);
  if (!clientEmail || !EMAIL_RE.test(clientEmail)) {
    return {
      ok: false,
      error: 'Firebase Service Account JSON is missing a valid "client_email".',
    };
  }

  const rawPrivateKey =
    typeof (obj.private_key ?? obj.privateKey) === 'string'
      ? String(obj.private_key ?? obj.privateKey).replace(/\\n/g, '\n').trim()
      : '';
  if (
    !rawPrivateKey.includes('-----BEGIN PRIVATE KEY-----') ||
    !rawPrivateKey.includes('-----END PRIVATE KEY-----')
  ) {
    return {
      ok: false,
      error: 'Firebase Service Account JSON must include a valid PKCS#8 "private_key".',
    };
  }

  try {
    const keyBytes = pemToArrayBuffer(rawPrivateKey);
    if (keyBytes.byteLength < 64) {
      return { ok: false, error: 'Firebase Service Account "private_key" is malformed or truncated.' };
    }
  } catch {
    return { ok: false, error: 'Firebase Service Account "private_key" contains invalid base64 content.' };
  }

  const tokenUri = cleanStr(obj.token_uri ?? obj.tokenUri, 200) || GOOGLE_OAUTH_TOKEN_URL;
  if (tokenUri !== GOOGLE_OAUTH_TOKEN_URL) {
    return {
      ok: false,
      error: `Unsupported Firebase Service Account token_uri. Expected ${GOOGLE_OAUTH_TOKEN_URL}.`,
    };
  }

  return {
    ok: true,
    config: {
      type: 'service_account',
      projectId,
      clientEmail,
      privateKey: rawPrivateKey,
      privateKeyId: cleanStr(obj.private_key_id ?? obj.privateKeyId, 80),
      tokenUri,
      defaultTopic: sanitizeTopicName(defaultTopicInput, 'all_users'),
      updatedAt: new Date().toISOString(),
    },
  };
}

export function extractStoredPushFcmConfig(settingsJson: unknown): StoredPushFcmConfig | null {
  const settings = asRecord(settingsJson);
  const vault = asRecord(settings.firebaseVault);
  if (vault.status === 'disabled' || vault.status === 'revoked') {
    return null;
  }
  const raw = asRecord(settings.pushFcmConfig);
  const projectId = cleanStr(raw.projectId, 80).toLowerCase();
  const clientEmail = cleanStr(raw.clientEmail, 180);
  const privateKey = typeof raw.privateKey === 'string' ? raw.privateKey.trim() : '';
  if (!projectId || !PROJECT_ID_RE.test(projectId) || !clientEmail || !privateKey) {
    return null;
  }
  return {
    type: 'service_account',
    projectId,
    clientEmail,
    privateKey,
    privateKeyId: cleanStr(raw.privateKeyId, 80),
    tokenUri: GOOGLE_OAUTH_TOKEN_URL,
    defaultTopic: sanitizeTopicName(raw.defaultTopic, 'all_users'),
    updatedAt: cleanStr(raw.updatedAt, 60) || '',
  };
}

export function extractRegisteredPushTokens(settingsJson: unknown): StoredPushDeviceToken[] {
  const settings = asRecord(settingsJson);
  const rawList = settings.pushDeviceTokens;
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map((entry): StoredPushDeviceToken | null => {
      const r = asRecord(entry);
      const token = cleanStr(r.token, 500);
      if (token.length < 20) return null;
      const fcmTopic = sanitizeTopicName(r.fcmTopic ?? r.fcm_topic, '');
      return {
        token,
        tokenHash: cleanStr(r.tokenHash, 64) || undefined,
        tokenPreview: cleanStr(r.tokenPreview, 48) || undefined,
        externalUserId: cleanStr(r.externalUserId, 120) || undefined,
        platform: cleanStr(r.platform, 30) || undefined,
        appVersion: cleanStr(r.appVersion, 40) || undefined,
        deviceModel: cleanStr(r.deviceModel, 80) || undefined,
        fcmTopic: fcmTopic || undefined,
        notificationsGranted:
          typeof r.notificationsGranted === 'boolean' ? r.notificationsGranted : undefined,
        trigger: cleanStr(r.trigger, 80) || undefined,
        topics: Array.isArray(r.topics)
          ? r.topics.map((t) => sanitizeTopicName(t, '')).filter(Boolean).slice(0, 12)
          : undefined,
        updatedAt: cleanStr(r.updatedAt, 60) || new Date().toISOString(),
      };
    })
    .filter((item): item is StoredPushDeviceToken => item !== null)
    .slice(0, 50);
}

export function withUpsertedPushDeviceToken(
  settingsJson: unknown,
  entry: StoredPushDeviceToken
): Record<string, unknown> {
  const current = { ...asRecord(settingsJson) };
  const allEntries = extractRegisteredPushTokens(current);
  const matchesEntry = (item: StoredPushDeviceToken) =>
    Boolean(entry.tokenHash && item.tokenHash && item.tokenHash === entry.tokenHash) ||
    item.token === entry.token;
  const prevEntry = allEntries.find(matchesEntry);
  const existing = allEntries.filter((item) => !matchesEntry(item));
  const mergedTopics = Array.from(
    new Set([
      ...(entry.topics || []),
      ...(entry.fcmTopic ? [entry.fcmTopic] : []),
      ...(prevEntry?.topics || []),
    ].filter(Boolean))
  ).slice(0, 12);
  const mergedEntry: StoredPushDeviceToken = {
    token: entry.token,
    tokenHash: entry.tokenHash ?? prevEntry?.tokenHash,
    tokenPreview: entry.tokenPreview ?? prevEntry?.tokenPreview,
    externalUserId: entry.externalUserId ?? prevEntry?.externalUserId,
    platform: entry.platform ?? prevEntry?.platform,
    appVersion: entry.appVersion ?? prevEntry?.appVersion,
    deviceModel: entry.deviceModel ?? prevEntry?.deviceModel,
    fcmTopic: entry.fcmTopic ?? prevEntry?.fcmTopic,
    notificationsGranted:
      entry.notificationsGranted !== undefined
        ? entry.notificationsGranted
        : prevEntry?.notificationsGranted,
    trigger: entry.trigger ?? prevEntry?.trigger,
    topics: mergedTopics.length > 0 ? mergedTopics : undefined,
    updatedAt: entry.updatedAt,
  };
  const nextList = [mergedEntry, ...existing].slice(0, 50);
  return {
    ...current,
    pushDeviceTokens: nextList,
  };
}

export function extractPublicPushConfig(settingsJson: unknown): PublicPushConfig {
  const fb = extractFirebaseMetadata(settingsJson);
  const stored = extractStoredPushFcmConfig(settingsJson);
  const tokens = extractRegisteredPushTokens(settingsJson);
  const settings = asRecord(settingsJson);
  const rawCfg = asRecord(settings.pushFcmConfig);
  const defaultTopic = sanitizeTopicName(
    stored?.defaultTopic ?? rawCfg.defaultTopic,
    'all_users'
  );

  return {
    configured: Boolean(stored),
    provider: stored ? 'firebase-fcm-v1' : 'unconfigured',
    projectId: stored?.projectId || fb.firebase_project_id || '',
    firebaseProjectId: fb.firebase_project_id || stored?.projectId || '',
    firebaseProjectNumber: fb.firebase_project_number || '',
    firebaseAppId: fb.firebase_app_id || '',
    clientEmailMasked: stored ? maskServiceAccountEmail(stored.clientEmail) : '',
    privateKeyId: stored?.privateKeyId || '',
    defaultTopic,
    updatedAt: stored?.updatedAt || null,
    registeredDevicesCount: tokens.length,
  };
}

/**
 * Ensures sensitive FCM Service Account private keys, offer signing secrets, and raw
 * FCM device tokens stored inside `connectedApps.settingsJson` are NEVER leaked in
 * Admin workspace/overview payloads, Multi-App routes, Master Control routes, or SDK responses.
 */
export function redactPushSecretsFromSettingsJson(settingsJson: unknown): Record<string, unknown> {
  const current = { ...asRecord(settingsJson) };
  delete current.offerClaimSecret;
  delete current.pushDeviceTokens;
  if ('pushFcmConfig' in current) {
    const publicCfg = extractPublicPushConfig(current);
    current.pushFcmConfig = {
      configured: publicCfg.configured,
      projectId: publicCfg.projectId,
      clientEmailMasked: publicCfg.clientEmailMasked,
      defaultTopic: publicCfg.defaultTopic,
      updatedAt: publicCfg.updatedAt,
    };
  }
  if ('firebaseVault' in current) {
    const vault = { ...asRecord(current.firebaseVault) };
    const hasBackup = Boolean(asRecord(asRecord(vault.previousCredentialBackup).pushFcmConfig).privateKey);
    delete vault.encryptedFullCredential;
    delete vault.previousCredentialBackup;
    vault.hasPreviousBackup = hasBackup;
    current.firebaseVault = vault;
  }
  return current;
}

export function validatePushDispatchInput(
  raw: Record<string, unknown>,
  defaultTopic = 'all_users'
): { ok: true; value: PushDispatchInput & { resolvedTargetValue: string } } | { ok: false; error: string } {
  const titleFull = cleanStr(raw.title, 200);
  const bodyFull = cleanStr(raw.body ?? raw.message ?? raw.text, 1200);
  if (!titleFull) {
    return { ok: false, error: 'Notification title is required.' };
  }
  if (titleFull.length > 100) {
    return { ok: false, error: 'Notification title must be 100 characters or fewer.' };
  }
  if (!bodyFull) {
    return { ok: false, error: 'Notification text/message is required.' };
  }
  if (bodyFull.length > 500) {
    return { ok: false, error: 'Notification text must be 500 characters or fewer.' };
  }

  const rawTargetType = cleanStr(raw.targetType ?? raw.target_type ?? 'all_users', 30).toLowerCase();
  const targetType: PushTargetType =
    rawTargetType === 'topic' || rawTargetType === 'token' || rawTargetType === 'all_users'
      ? rawTargetType
      : 'all_users';

  let resolvedTargetValue: string;
  let topic = '';
  let token = '';

  if (targetType === 'all_users') {
    const rawTopic = cleanStr(raw.topic ?? raw.targetValue, 120);
    topic = sanitizeTopicName(rawTopic || defaultTopic, 'all_users');
    resolvedTargetValue = topic;
  } else if (targetType === 'topic') {
    const rawTopic = cleanStr(raw.topic ?? raw.targetValue, 120);
    const cleaned = rawTopic.replace(/^\/topics\//, '');
    if (!cleaned || !TOPIC_RE.test(cleaned)) {
      return {
        ok: false,
        error: 'Valid FCM Topic name is required (letters, numbers, -, _, ., ~).',
      };
    }
    topic = cleaned;
    resolvedTargetValue = cleaned;
  } else {
    const rawToken = cleanStr(raw.token ?? raw.targetValue, 500);
    if (!rawToken || rawToken.length < 20 || /\s/.test(rawToken)) {
      return { ok: false, error: 'A valid FCM device registration token is required.' };
    }
    token = rawToken;
    resolvedTargetValue = rawToken;
  }

  const imgCheck = validateOptionalHttpsImageUrl(raw.imageUrl ?? raw.image_url);
  if (!imgCheck.ok) {
    return { ok: false, error: imgCheck.error };
  }

  const linkCheck = validateOptionalDeepLink(raw.deepLink ?? raw.deep_link);
  if (!linkCheck.ok) {
    return { ok: false, error: linkCheck.error };
  }

  const screenCheck = validateOptionalScreen(
    raw.screen ?? raw.destination ?? raw.route ?? raw.action_type ?? raw.actionType
  );
  if (!screenCheck.ok) {
    return { ok: false, error: screenCheck.error };
  }

  const levelCheck = validateOptionalLevel(raw.level ?? raw.target_level ?? raw.targetLevel);
  if (!levelCheck.ok) {
    return { ok: false, error: levelCheck.error };
  }

  const extUrlCheck = validateOptionalExternalHttpsUrl(
    raw.url ?? raw.externalUrl ?? raw.external_url
  );
  if (!extUrlCheck.ok) {
    return { ok: false, error: extUrlCheck.error };
  }

  const channelId = sanitizeChannelId(
    raw.channelId ?? raw.channel_id,
    'candy_mind_match_alerts'
  );
  const rawMode = cleanStr(raw.payloadMode ?? raw.payload_mode, 40).toLowerCase();
  const payloadMode: PushPayloadMode =
    rawMode === 'data_only' || rawMode === 'data-only' ? 'data_only' : 'notification_and_data';

  const warnings: string[] = [];
  if (levelCheck.warning) {
    warnings.push(levelCheck.warning);
  }

  return {
    ok: true,
    value: {
      title: titleFull,
      body: bodyFull,
      targetType,
      topic: topic || undefined,
      token: token || undefined,
      imageUrl: imgCheck.value || undefined,
      deepLink: linkCheck.value || undefined,
      channelId,
      screen: screenCheck.value || undefined,
      level: levelCheck.value || undefined,
      externalUrl: extUrlCheck.value || undefined,
      payloadMode,
      alsoPublishAnnouncement: Boolean(
        raw.alsoPublishAnnouncement ??
          raw.also_publish_announcement ??
          raw.syncToAnnouncements ??
          raw.sync_to_announcements
      ),
      isTest: Boolean(raw.isTest ?? raw.is_test),
      ...(warnings.length > 0 ? { warnings } : {}),
      resolvedTargetValue,
    },
  };
}

export function buildFcmV1MessagePayload(params: {
  packageName: string;
  title: string;
  body: string;
  targetType: PushTargetType;
  targetValue: string;
  imageUrl?: string;
  deepLink?: string;
  channelId?: string;
  screen?: string;
  level?: string;
  externalUrl?: string;
  campaignId?: number | string;
  notificationId?: number | string;
  category?: string;
  payloadMode?: PushPayloadMode;
  isTest?: boolean;
}): Record<string, unknown> {
  const channelId = sanitizeChannelId(params.channelId, 'candy_mind_match_alerts');
  const payloadMode: PushPayloadMode = params.payloadMode === 'data_only' ? 'data_only' : 'notification_and_data';

  const data: Record<string, string> = {
    title: params.title,
    body: params.body,
    channel_id: channelId,
    package_name: params.packageName,
    source: 'aegis_admin',
    is_test: params.isTest ? 'true' : 'false',
  };
  if (params.campaignId !== undefined && params.campaignId !== null && String(params.campaignId).trim() !== '') {
    data.campaign_id = String(params.campaignId).trim();
  }
  if (
    params.notificationId !== undefined &&
    params.notificationId !== null &&
    String(params.notificationId).trim() !== ''
  ) {
    data.notification_id = String(params.notificationId).trim();
  }
  if (params.category) {
    data.category = String(params.category).trim();
  }
  if (params.imageUrl) {
    data.image_url = params.imageUrl;
  }
  if (params.screen) {
    data.screen = params.screen;
  }
  if (params.level) {
    data.level = params.level;
  }
  if (params.deepLink) {
    data.deep_link = params.deepLink;
  }
  if (params.externalUrl) {
    data.url = params.externalUrl;
    data.external_url = params.externalUrl;
  }

  const message: Record<string, unknown> =
    payloadMode === 'data_only'
      ? {
          android: {
            priority: 'HIGH',
          },
          data,
        }
      : {
          notification: {
            title: params.title,
            body: params.body,
            ...(params.imageUrl ? { image: params.imageUrl } : {}),
          },
          android: {
            priority: 'HIGH',
            notification: {
              title: params.title,
              body: params.body,
              channel_id: channelId,
              sound: 'default',
              ...(params.imageUrl ? { image: params.imageUrl } : {}),
            },
          },
          data,
        };

  if (params.targetType === 'token') {
    message.token = params.targetValue;
  } else {
    message.topic = params.targetValue;
  }

  return { message };
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeJson(value: unknown): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(value)));
}

export async function signGoogleServiceAccountJwt(params: {
  clientEmail: string;
  privateKeyPem: string;
  scope?: string;
  nowSeconds?: number;
}): Promise<string> {
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const headerB64 = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const payloadB64 = base64UrlEncodeJson({
    iss: params.clientEmail,
    scope: params.scope || FCM_SCOPE,
    aud: GOOGLE_OAUTH_TOKEN_URL,
    iat: now,
    exp: now + 3600,
  });
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(params.privateKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signingInput)
  );
  const sigB64 = base64UrlEncodeBytes(new Uint8Array(sig));
  return `${signingInput}.${sigB64}`;
}

export async function sendFcmV1Notification(params: {
  serviceAccount: StoredPushFcmConfig;
  packageName: string;
  input: PushDispatchInput & { resolvedTargetValue: string };
  fetchFn?: typeof fetch;
}): Promise<FcmSendResult> {
  const fetchImpl = params.fetchFn || globalThis.fetch;
  const { serviceAccount, input } = params;

  if (!PROJECT_ID_RE.test(serviceAccount.projectId)) {
    return {
      ok: false,
      stage: 'validation',
      httpStatus: 400,
      messageId: '',
      errorCode: 'INVALID_PROJECT_ID',
      errorMessage: 'Stored Firebase project_id is invalid.',
      targetType: input.targetType,
      targetValue: input.resolvedTargetValue,
    };
  }

  let jwtAssertion: string;
  try {
    jwtAssertion = await signGoogleServiceAccountJwt({
      clientEmail: serviceAccount.clientEmail,
      privateKeyPem: serviceAccount.privateKey,
    });
  } catch (err) {
    return {
      ok: false,
      stage: 'oauth',
      httpStatus: 400,
      messageId: '',
      errorCode: 'PRIVATE_KEY_SIGN_FAILED',
      errorMessage:
        err instanceof Error
          ? `Could not sign OAuth JWT with private_key: ${err.message}`
          : 'Could not sign OAuth JWT with stored private_key.',
      targetType: input.targetType,
      targetValue: input.resolvedTargetValue,
    };
  }

  let accessToken: string;
  try {
    const tokenRes = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwtAssertion,
      }).toString(),
      signal: AbortSignal.timeout(8000),
    });
    const tokenJson = (await tokenRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (!tokenRes.ok || typeof tokenJson.access_token !== 'string' || !tokenJson.access_token) {
      return {
        ok: false,
        stage: 'oauth',
        httpStatus: tokenRes.status,
        messageId: '',
        errorCode: cleanStr(tokenJson.error, 80) || `OAUTH_HTTP_${tokenRes.status}`,
        errorMessage:
          cleanStr(tokenJson.error_description ?? tokenJson.error, 300) ||
          `Google OAuth token exchange failed with HTTP ${tokenRes.status}.`,
        targetType: input.targetType,
        targetValue: input.resolvedTargetValue,
      };
    }
    accessToken = tokenJson.access_token;
  } catch (err) {
    return {
      ok: false,
      stage: 'oauth',
      httpStatus: 0,
      messageId: '',
      errorCode: 'OAUTH_NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'OAuth2 token request failed.',
      targetType: input.targetType,
      targetValue: input.resolvedTargetValue,
    };
  }

  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.projectId)}/messages:send`;
  const messagePayload = buildFcmV1MessagePayload({
    packageName: params.packageName,
    title: input.title,
    body: input.body,
    targetType: input.targetType,
    targetValue: input.resolvedTargetValue,
    imageUrl: input.imageUrl,
    deepLink: input.deepLink,
    channelId: input.channelId,
    screen: input.screen,
    level: input.level,
    externalUrl: input.externalUrl,
    payloadMode: input.payloadMode,
    isTest: input.isTest,
  });

  try {
    const fcmRes = await fetchImpl(fcmUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(messagePayload),
      signal: AbortSignal.timeout(10000),
    });
    const fcmJson = (await fcmRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (fcmRes.ok && typeof fcmJson.name === 'string' && fcmJson.name) {
      return {
        ok: true,
        stage: 'fcm',
        httpStatus: fcmRes.status,
        messageId: fcmJson.name,
        errorCode: '',
        errorMessage: '',
        targetType: input.targetType,
        targetValue: input.resolvedTargetValue,
      };
    }

    const errObj = asRecord(fcmJson.error);
    const details = Array.isArray(errObj.details) ? errObj.details : [];
    const fcmErrorDetail = details.map((d) => asRecord(d)).find((d) => typeof d.errorCode === 'string');
    const errorCode =
      cleanStr(fcmErrorDetail?.errorCode ?? errObj.status, 80) || `FCM_HTTP_${fcmRes.status}`;
    const errorMessage =
      cleanStr(errObj.message, 400) || `FCM returned HTTP ${fcmRes.status}.`;

    return {
      ok: false,
      stage: 'fcm',
      httpStatus: fcmRes.status,
      messageId: '',
      errorCode,
      errorMessage,
      targetType: input.targetType,
      targetValue: input.resolvedTargetValue,
    };
  } catch (err) {
    return {
      ok: false,
      stage: 'fcm',
      httpStatus: 0,
      messageId: '',
      errorCode: 'FCM_NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'FCM request failed.',
      targetType: input.targetType,
      targetValue: input.resolvedTargetValue,
    };
  }
}
