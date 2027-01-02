import {
  buildFcmV1MessagePayload,
  sanitizeChannelId,
  sanitizeTopicName,
  signGoogleServiceAccountJwt,
  validateOptionalDeepLink,
  validateOptionalExternalHttpsUrl,
  validateOptionalHttpsImageUrl,
  validateOptionalScreen,
  type StoredPushFcmConfig,
} from './pushNotifications.ts';
import { computeSha256 } from './security.ts';

export const PUSH_CATEGORIES = ['system', 'event', 'promotion', 'announcement'] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];

export const PUSH_TARGET_MODES = [
  'all_eligible',
  'admin_test',
  'topic',
  'segment',
  'device',
] as const;
export type PushTargetMode = (typeof PUSH_TARGET_MODES)[number];

export const PUSH_CAMPAIGN_STATUSES = [
  'draft',
  'scheduled',
  'processing',
  'completed',
  'partial',
  'failed',
  'cancelled',
] as const;
export type PushCampaignStatus = (typeof PUSH_CAMPAIGN_STATUSES)[number];

export type DeviceEligibilityReason =
  | 'eligible'
  | 'inactive'
  | 'permission_denied'
  | 'opted_out'
  | 'segment_mismatch';

export interface PushDeviceEligibilityInput {
  status: string;
  notificationsGranted: boolean | null;
  optInSystem: boolean;
  optInEvents: boolean;
  optInPromotions: boolean;
  platform: string;
  appVersion: string;
  versionCode: number;
  locale: string;
  topicsJson: string[];
  isAdminTestDevice: boolean;
}

export interface PushSegmentFilter {
  platform?: string;
  topic?: string;
  locale?: string;
  minVersionCode?: number;
  maxVersionCode?: number;
  adminTestOnly?: boolean;
}

export interface ValidatedCampaignInput {
  title: string;
  body: string;
  imageUrl: string;
  deepLink: string;
  screen: string;
  level: string;
  externalUrl: string;
  channelId: string;
  category: PushCategory;
  sendPush: boolean;
  sendInApp: boolean;
  targetMode: PushTargetMode;
  targetDeviceId: number | null;
  targetTopic: string;
  segmentFilter: PushSegmentFilter;
  scheduledAtMs: number | null;
  expiresAtMs: number | null;
  eventId: number | null;
  eventTriggerType: string;
  autoEventEnabled: boolean;
  idempotencyKey: string;
  warnings: string[];
}

export interface PushBatchDeviceTarget {
  id: number;
  tokenValue: string;
  tokenPreview: string;
}

export interface PushSingleDeliveryOutcome {
  deviceId: number;
  tokenPreview: string;
  status: 'accepted' | 'failed' | 'invalid_token';
  httpStatus: number;
  fcmMessageId: string;
  errorCode: string;
  errorMessage: string;
  attemptCount: number;
}

export interface PushBatchSendResult {
  oauthOk: boolean;
  oauthHttpStatus: number;
  oauthErrorCode: string;
  oauthErrorMessage: string;
  oauthCalls: number;
  subrequestsUsed: number;
  stoppedForBudget: boolean;
  acceptedCount: number;
  failedCount: number;
  invalidTokenCount: number;
  invalidDeviceIds: number[];
  outcomes: PushSingleDeliveryOutcome[];
}

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const PROJECT_ID_RE = /^[a-z0-9-]{4,80}$/;

function cleanStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function asObj(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

export function maskFcmToken(token: string): string {
  const cleaned = cleanStr(token, 512);
  if (!cleaned) return '';
  if (cleaned.length <= 16) {
    return `${cleaned.slice(0, 4)}...${cleaned.slice(-2)}`;
  }
  return `${cleaned.slice(0, 10)}...${cleaned.slice(-6)}`;
}

export async function hashFcmToken(token: string): Promise<string> {
  return computeSha256(cleanStr(token, 512));
}

export function normalizeUserKey(raw: unknown): string {
  const cleaned = cleanStr(raw, 160);
  if (!cleaned) return 'anonymous';
  return cleaned.replace(/[^a-zA-Z0-9_.:@-]/g, '_').slice(0, 120) || 'anonymous';
}

export function isInvalidTokenFcmError(
  errorCode: string,
  httpStatus: number,
  errorMessage = ''
): boolean {
  const code = errorCode.toUpperCase();
  const msg = errorMessage.toUpperCase();
  if (code === 'UNREGISTERED' || code === 'SENDER_ID_MISMATCH' || code === 'NOT_FOUND') {
    return true;
  }
  if (httpStatus === 404 && (code.includes('NOT_FOUND') || msg.includes('NOT REGISTERED') || msg.includes('UNREGISTERED'))) {
    return true;
  }
  if (
    code === 'INVALID_ARGUMENT' &&
    (msg.includes('REGISTRATION TOKEN') ||
      msg.includes('FCM TOKEN') ||
      msg.includes('NOT A VALID FCM') ||
      msg.includes('INVALID TOKEN'))
  ) {
    return true;
  }
  return false;
}

export function isRetryableFcmStatus(httpStatus: number): boolean {
  return (
    httpStatus === 0 ||
    httpStatus === 429 ||
    httpStatus === 500 ||
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504
  );
}

export function checkDeviceEligibility(
  device: PushDeviceEligibilityInput,
  category: PushCategory,
  segmentFilter?: PushSegmentFilter
): DeviceEligibilityReason {
  if (device.status !== 'active') {
    return 'inactive';
  }
  if (device.notificationsGranted === false) {
    return 'permission_denied';
  }
  if (category === 'system' && !device.optInSystem) {
    return 'opted_out';
  }
  if (category === 'event' && !device.optInEvents) {
    return 'opted_out';
  }
  if ((category === 'promotion' || category === 'announcement') && !device.optInPromotions) {
    return 'opted_out';
  }

  if (segmentFilter) {
    if (segmentFilter.adminTestOnly && !device.isAdminTestDevice) {
      return 'segment_mismatch';
    }
    if (
      segmentFilter.platform &&
      segmentFilter.platform.toLowerCase() !== 'all' &&
      device.platform.toLowerCase() !== segmentFilter.platform.toLowerCase()
    ) {
      return 'segment_mismatch';
    }
    if (
      segmentFilter.locale &&
      !device.locale.toLowerCase().startsWith(segmentFilter.locale.toLowerCase())
    ) {
      return 'segment_mismatch';
    }
    if (segmentFilter.topic) {
      const wanted = sanitizeTopicName(segmentFilter.topic, '');
      const hasTopic = (device.topicsJson || []).some(
        (t) => sanitizeTopicName(t, '').toLowerCase() === wanted.toLowerCase()
      );
      if (wanted && !hasTopic) {
        return 'segment_mismatch';
      }
    }
    if (
      typeof segmentFilter.minVersionCode === 'number' &&
      segmentFilter.minVersionCode > 0 &&
      device.versionCode < segmentFilter.minVersionCode
    ) {
      return 'segment_mismatch';
    }
    if (
      typeof segmentFilter.maxVersionCode === 'number' &&
      segmentFilter.maxVersionCode > 0 &&
      device.versionCode > segmentFilter.maxVersionCode
    ) {
      return 'segment_mismatch';
    }
  }

  return 'eligible';
}

function parseOptionalTimestampMs(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 0 ? Math.round(raw) : null;
  }
  const d = new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

export function sanitizeSegmentFilter(raw: unknown): PushSegmentFilter {
  const obj = asObj(raw);
  const out: PushSegmentFilter = {};
  const platform = cleanStr(obj.platform, 30).toLowerCase();
  if (platform && platform !== 'all') out.platform = platform;
  const topic = sanitizeTopicName(obj.topic, '');
  if (topic) out.topic = topic;
  const locale = cleanStr(obj.locale, 20);
  if (locale) out.locale = locale;
  const minVc = Number(obj.minVersionCode ?? obj.min_version_code);
  if (Number.isInteger(minVc) && minVc > 0) out.minVersionCode = minVc;
  const maxVc = Number(obj.maxVersionCode ?? obj.max_version_code);
  if (Number.isInteger(maxVc) && maxVc > 0) out.maxVersionCode = maxVc;
  if (obj.adminTestOnly === true || obj.admin_test_only === true) out.adminTestOnly = true;
  return out;
}

export function validateCampaignInput(
  raw: Record<string, unknown>,
  defaultTopic = 'all_users'
): { ok: true; value: ValidatedCampaignInput } | { ok: false; error: string } {
  const warnings: string[] = [];
  const title = cleanStr(raw.title, 200);
  const body = cleanStr(raw.body ?? raw.message, 1200);

  if (!title) return { ok: false, error: 'Notification title is required.' };
  if (title.length > 100) return { ok: false, error: 'Notification title must be 100 characters or fewer.' };
  if (!body) return { ok: false, error: 'Notification message body is required.' };
  if (body.length > 500) return { ok: false, error: 'Notification message must be 500 characters or fewer.' };

  const sendPush = raw.sendPush !== undefined
    ? Boolean(raw.sendPush)
    : raw.send_push !== undefined
      ? Boolean(raw.send_push)
      : true;
  const sendInApp = raw.sendInApp !== undefined
    ? Boolean(raw.sendInApp)
    : raw.send_in_app !== undefined
      ? Boolean(raw.send_in_app)
      : true;

  if (!sendPush && !sendInApp) {
    return {
      ok: false,
      error: 'Enable at least one delivery channel (External Android Push or In-Game Notification Inbox).',
    };
  }

  const imgCheck = validateOptionalHttpsImageUrl(raw.imageUrl ?? raw.image_url);
  if (!imgCheck.ok) return { ok: false, error: imgCheck.error };

  const extUrlCheck = validateOptionalExternalHttpsUrl(raw.externalUrl ?? raw.external_url);
  if (!extUrlCheck.ok) return { ok: false, error: extUrlCheck.error };

  const linkCheck = validateOptionalDeepLink(raw.deepLink ?? raw.deep_link);
  if (!linkCheck.ok) return { ok: false, error: linkCheck.error };

  const screenCheck = validateOptionalScreen(raw.screen ?? raw.destination);
  if (!screenCheck.ok) return { ok: false, error: screenCheck.error };

  let level = '';
  const rawLevel = raw.level ?? raw.target_level ?? raw.targetLevel;
  if (rawLevel !== undefined && rawLevel !== null && String(rawLevel).trim() !== '') {
    const n = Number(String(rawLevel).trim());
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      return { ok: false, error: 'Target level must be a whole number between 1 and 200.' };
    }
    level = String(n);
    if (n > 30) {
      warnings.push(
        `Level ${n} exceeds the v1.2.0 APK level cap (30 levels). Confirm the player APK supports 200 levels before sending broadly.`
      );
    }
  }

  const rawCategory = cleanStr(raw.category, 30).toLowerCase();
  const category: PushCategory = (PUSH_CATEGORIES as readonly string[]).includes(rawCategory)
    ? (rawCategory as PushCategory)
    : 'announcement';

  const rawTargetMode = cleanStr(raw.targetMode ?? raw.target_mode, 30).toLowerCase();
  const targetMode: PushTargetMode = (PUSH_TARGET_MODES as readonly string[]).includes(rawTargetMode)
    ? (rawTargetMode as PushTargetMode)
    : 'all_eligible';

  const targetTopic = sanitizeTopicName(raw.targetTopic ?? raw.target_topic ?? raw.topic, defaultTopic);
  const rawDeviceId = Number(raw.targetDeviceId ?? raw.target_device_id);
  const targetDeviceId =
    Number.isInteger(rawDeviceId) && rawDeviceId > 0 ? rawDeviceId : null;

  if (sendPush && targetMode === 'topic' && !targetTopic) {
    return { ok: false, error: 'A valid FCM topic is required for topic targeting.' };
  }
  if (sendPush && targetMode === 'device' && !targetDeviceId) {
    return { ok: false, error: 'Select a target device when targeting a specific device.' };
  }

  const channelId = sanitizeChannelId(
    raw.channelId ?? raw.channel_id,
    category === 'system' || category === 'event'
      ? 'candy_mind_match_alerts'
      : 'candy_mind_match_general'
  );

  const scheduledAtMs = parseOptionalTimestampMs(raw.scheduledAt ?? raw.scheduled_at);
  const expiresAtMs = parseOptionalTimestampMs(raw.expiresAt ?? raw.expires_at);
  if (scheduledAtMs && expiresAtMs && expiresAtMs <= scheduledAtMs) {
    return { ok: false, error: 'Expiry time must be after the scheduled send time.' };
  }

  const rawEventId = Number(raw.eventId ?? raw.event_id);
  const eventId = Number.isInteger(rawEventId) && rawEventId > 0 ? rawEventId : null;
  const eventTriggerType = cleanStr(raw.eventTriggerType ?? raw.event_trigger_type, 60);
  // Automatic event notifications remain OFF unless explicitly enabled
  const autoEventEnabled = Boolean(raw.autoEventEnabled ?? raw.auto_event_enabled ?? false);
  const idempotencyKey = cleanStr(raw.idempotencyKey ?? raw.idempotency_key, 120);

  return {
    ok: true,
    value: {
      title,
      body,
      imageUrl: imgCheck.value,
      deepLink: linkCheck.value,
      screen: screenCheck.value,
      level,
      externalUrl: extUrlCheck.value,
      channelId,
      category,
      sendPush,
      sendInApp,
      targetMode,
      targetDeviceId,
      targetTopic,
      segmentFilter: sanitizeSegmentFilter(raw.segmentFilter ?? raw.segment_filter),
      scheduledAtMs,
      expiresAtMs,
      eventId,
      eventTriggerType,
      autoEventEnabled,
      idempotencyKey,
      warnings,
    },
  };
}

export async function fetchGoogleOAuthAccessToken(
  serviceAccount: StoredPushFcmConfig,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<
  | { ok: true; accessToken: string }
  | { ok: false; httpStatus: number; errorCode: string; errorMessage: string }
> {
  if (!PROJECT_ID_RE.test(serviceAccount.projectId)) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_PROJECT_ID',
      errorMessage: 'Stored Firebase project_id is invalid.',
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
      httpStatus: 400,
      errorCode: 'PRIVATE_KEY_SIGN_FAILED',
      errorMessage:
        err instanceof Error
          ? `Could not sign OAuth JWT: ${err.message}`
          : 'Could not sign OAuth JWT with stored private_key.',
    };
  }

  try {
    const tokenRes = await fetchFn(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwtAssertion,
        scope: FCM_SCOPE,
      }).toString(),
      signal: AbortSignal.timeout(8000),
    });
    const tokenJson = asObj(await tokenRes.json().catch(() => ({})));
    if (!tokenRes.ok || typeof tokenJson.access_token !== 'string' || !tokenJson.access_token) {
      return {
        ok: false,
        httpStatus: tokenRes.status,
        errorCode: cleanStr(tokenJson.error, 80) || `OAUTH_HTTP_${tokenRes.status}`,
        errorMessage:
          cleanStr(tokenJson.error_description ?? tokenJson.error, 300) ||
          `Google OAuth token exchange failed with HTTP ${tokenRes.status}.`,
      };
    }
    return { ok: true, accessToken: tokenJson.access_token };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      errorCode: 'OAUTH_NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'OAuth2 token request failed.',
    };
  }
}

export async function sendFcmV1WithAccessToken(params: {
  projectId: string;
  accessToken: string;
  packageName: string;
  title: string;
  body: string;
  targetType: 'token' | 'topic';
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
  isTest?: boolean;
  fetchFn?: typeof fetch;
}): Promise<{
  ok: boolean;
  httpStatus: number;
  messageId: string;
  errorCode: string;
  errorMessage: string;
}> {
  const fetchImpl = params.fetchFn || globalThis.fetch;
  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(params.projectId)}/messages:send`;
  const payload = buildFcmV1MessagePayload({
    packageName: params.packageName,
    title: params.title,
    body: params.body,
    targetType: params.targetType,
    targetValue: params.targetValue,
    imageUrl: params.imageUrl,
    deepLink: params.deepLink,
    channelId: params.channelId,
    screen: params.screen,
    level: params.level,
    externalUrl: params.externalUrl,
    campaignId: params.campaignId,
    notificationId: params.notificationId,
    category: params.category,
    payloadMode: 'notification_and_data',
    isTest: params.isTest,
  });

  try {
    const res = await fetchImpl(fcmUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    const json = asObj(await res.json().catch(() => ({})));
    if (res.ok && typeof json.name === 'string' && json.name) {
      return {
        ok: true,
        httpStatus: res.status,
        messageId: json.name,
        errorCode: '',
        errorMessage: '',
      };
    }

    const errObj = asObj(json.error);
    const details = Array.isArray(errObj.details) ? errObj.details : [];
    const detail = details.map((d) => asObj(d)).find((d) => typeof d.errorCode === 'string');
    return {
      ok: false,
      httpStatus: res.status,
      messageId: '',
      errorCode: cleanStr(detail?.errorCode ?? errObj.status, 80) || `FCM_HTTP_${res.status}`,
      errorMessage: cleanStr(errObj.message, 400) || `FCM returned HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      messageId: '',
      errorCode: 'FCM_NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'FCM request failed.',
    };
  }
}

export async function sendFcmBatchToDevices(params: {
  serviceAccount: StoredPushFcmConfig;
  packageName: string;
  title: string;
  body: string;
  imageUrl?: string;
  deepLink?: string;
  channelId?: string;
  screen?: string;
  level?: string;
  externalUrl?: string;
  campaignId?: number | string;
  notificationId?: number | string;
  category?: string;
  isTest?: boolean;
  devices: PushBatchDeviceTarget[];
  maxAttempts?: number;
  concurrency?: number;
  maxSubrequests?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<PushBatchSendResult> {
  const fetchImpl = params.fetchFn || globalThis.fetch;
  const maxAttempts = Math.min(Math.max(params.maxAttempts ?? 2, 1), 3);
  const concurrency = Math.min(Math.max(params.concurrency ?? 5, 1), 10);
  // Safe default under Cloudflare Workers Free-tier 50 subrequests/invocation limit
  const maxSubrequests = Math.min(Math.max(params.maxSubrequests ?? 40, 2), 900);
  const sleep = params.sleepFn || ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  if (params.devices.length === 0) {
    return {
      oauthOk: true,
      oauthHttpStatus: 200,
      oauthErrorCode: '',
      oauthErrorMessage: '',
      oauthCalls: 0,
      subrequestsUsed: 0,
      stoppedForBudget: false,
      acceptedCount: 0,
      failedCount: 0,
      invalidTokenCount: 0,
      invalidDeviceIds: [],
      outcomes: [],
    };
  }

  let subrequestsUsed = 1; // 1 for Google OAuth2 token exchange
  const oauth = await fetchGoogleOAuthAccessToken(serviceAccountSafe(params.serviceAccount), fetchImpl);
  if (!oauth.ok) {
    return {
      oauthOk: false,
      oauthHttpStatus: oauth.httpStatus,
      oauthErrorCode: oauth.errorCode,
      oauthErrorMessage: oauth.errorMessage,
      oauthCalls: 1,
      subrequestsUsed,
      stoppedForBudget: false,
      acceptedCount: 0,
      failedCount: params.devices.length,
      invalidTokenCount: 0,
      invalidDeviceIds: [],
      outcomes: params.devices.map((d) => ({
        deviceId: d.id,
        tokenPreview: d.tokenPreview || maskFcmToken(d.tokenValue),
        status: 'failed',
        httpStatus: oauth.httpStatus,
        fcmMessageId: '',
        errorCode: oauth.errorCode,
        errorMessage: oauth.errorMessage,
        attemptCount: 1,
      })),
    };
  }

  const accessToken = oauth.accessToken;
  const outcomes: Array<PushSingleDeliveryOutcome | undefined> = new Array(params.devices.length);
  let nextIdx = 0;
  let stoppedForBudget = false;

  async function worker() {
    while (true) {
      if (subrequestsUsed >= maxSubrequests) {
        stoppedForBudget = true;
        return;
      }
      const current = nextIdx++;
      if (current >= params.devices.length) return;
      const device = params.devices[current];
      const preview = device.tokenPreview || maskFcmToken(device.tokenValue);

      let attempt = 0;
      let lastRes = {
        ok: false,
        httpStatus: 0,
        messageId: '',
        errorCode: 'FCM_UNKNOWN',
        errorMessage: 'Delivery not attempted.',
      };

      while (attempt < maxAttempts) {
        if (subrequestsUsed >= maxSubrequests) {
          stoppedForBudget = true;
          break;
        }
        attempt++;
        subrequestsUsed++;
        lastRes = await sendFcmV1WithAccessToken({
          projectId: params.serviceAccount.projectId,
          accessToken,
          packageName: params.packageName,
          title: params.title,
          body: params.body,
          targetType: 'token',
          targetValue: device.tokenValue,
          imageUrl: params.imageUrl,
          deepLink: params.deepLink,
          channelId: params.channelId,
          screen: params.screen,
          level: params.level,
          externalUrl: params.externalUrl,
          campaignId: params.campaignId,
          notificationId: params.notificationId,
          category: params.category,
          isTest: params.isTest,
          fetchFn: fetchImpl,
        });
        if (lastRes.ok) break;
        if (isInvalidTokenFcmError(lastRes.errorCode, lastRes.httpStatus, lastRes.errorMessage)) break;
        if (!isRetryableFcmStatus(lastRes.httpStatus) || attempt >= maxAttempts) break;
        if (subrequestsUsed >= maxSubrequests) {
          stoppedForBudget = true;
          break;
        }
        await sleep(150 * attempt);
      }

      if (attempt === 0) {
        // Budget hit before any attempt was made for this device; leave undefined so caller checkpoints before it
        stoppedForBudget = true;
        return;
      }

      if (lastRes.ok) {
        outcomes[current] = {
          deviceId: device.id,
          tokenPreview: preview,
          status: 'accepted',
          httpStatus: lastRes.httpStatus,
          fcmMessageId: lastRes.messageId,
          errorCode: '',
          errorMessage: '',
          attemptCount: attempt,
        };
      } else if (isInvalidTokenFcmError(lastRes.errorCode, lastRes.httpStatus, lastRes.errorMessage)) {
        outcomes[current] = {
          deviceId: device.id,
          tokenPreview: preview,
          status: 'invalid_token',
          httpStatus: lastRes.httpStatus,
          fcmMessageId: '',
          errorCode: lastRes.errorCode,
          errorMessage: lastRes.errorMessage,
          attemptCount: attempt,
        };
      } else {
        outcomes[current] = {
          deviceId: device.id,
          tokenPreview: preview,
          status: 'failed',
          httpStatus: lastRes.httpStatus,
          fcmMessageId: '',
          errorCode: lastRes.errorCode,
          errorMessage: lastRes.errorMessage,
          attemptCount: attempt,
        };
      }
    }
  }

  const workerCount = Math.min(concurrency, params.devices.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const completedOutcomes = outcomes.filter((o): o is PushSingleDeliveryOutcome => Boolean(o));
  if (completedOutcomes.length < params.devices.length) {
    stoppedForBudget = true;
  }

  let acceptedCount = 0;
  let failedCount = 0;
  let invalidTokenCount = 0;
  const invalidDeviceIds: number[] = [];

  for (const outcome of completedOutcomes) {
    if (outcome.status === 'accepted') acceptedCount++;
    else if (outcome.status === 'invalid_token') {
      invalidTokenCount++;
      invalidDeviceIds.push(outcome.deviceId);
    } else failedCount++;
  }

  return {
    oauthOk: true,
    oauthHttpStatus: 200,
    oauthErrorCode: '',
    oauthErrorMessage: '',
    oauthCalls: 1,
    subrequestsUsed,
    stoppedForBudget,
    acceptedCount,
    failedCount,
    invalidTokenCount,
    invalidDeviceIds,
    outcomes: completedOutcomes,
  };
}

function serviceAccountSafe(sa: StoredPushFcmConfig): StoredPushFcmConfig {
  return sa;
}

export interface AndroidChecklistItem {
  id: string;
  area: string;
  requirement: string;
  backendStatus: 'ready' | 'config_required';
  androidStatus: 'verify_in_apk' | 'requires_aab_update';
  notes: string;
}

export const ANDROID_AAB_CHECKLIST: AndroidChecklistItem[] = [
  {
    id: 'fcm-service-account',
    area: 'Firebase Credentials',
    requirement: 'Upload verified Service Account JSON matching the released APK google-services.json',
    backendStatus: 'config_required',
    androidStatus: 'verify_in_apk',
    notes: 'Resolve project ID conflict (psychic-advantage-nsmzh vs candy-mind-match) before sending broadly.',
  },
  {
    id: 'post-notifications-perm',
    area: 'Android 13+ Permission',
    requirement: 'POST_NOTIFICATIONS runtime prompt and passing notifications_granted boolean on register',
    backendStatus: 'ready',
    androidStatus: 'verify_in_apk',
    notes: 'Backend tracks permission_denied separately so refused players are never counted as delivered.',
  },
  {
    id: 'notification-channels',
    area: 'Notification Channels',
    requirement: 'Create candy_mind_match_alerts (HIGH) and candy_mind_match_general (DEFAULT) channels',
    backendStatus: 'ready',
    androidStatus: 'verify_in_apk',
    notes: 'Required for lock-screen/banner sound and heads-up display on Android 8.0+.',
  },
  {
    id: 'fcm-token-rotation',
    area: 'Token Lifecycle',
    requirement: 'Call POST /api/v1/sdk/push/register on startup, login, and FirebaseMessagingService.onNewToken()',
    backendStatus: 'ready',
    androidStatus: 'requires_aab_update',
    notes: 'Include version_code, locale, notifications_granted, and opt-in flags.',
  },
  {
    id: 'opt-out-prefs',
    area: 'Opt-Out Preferences',
    requirement: 'In-game settings toggles calling PUT /api/v1/sdk/push/preferences',
    backendStatus: 'ready',
    androidStatus: 'requires_aab_update',
    notes: 'Categories: opt_in_system, opt_in_events, opt_in_promotions.',
  },
  {
    id: 'in-app-inbox-sync',
    area: 'In-Game Notification Inbox',
    requirement: 'Poll GET /api/v1/sdk/inbox and post /read + /read-all for unread badge count',
    backendStatus: 'ready',
    androidStatus: 'requires_aab_update',
    notes: 'Supports offline delta sync via since_ms and returns server_time_ms.',
  },
  {
    id: 'background-tap-routing',
    area: 'Closed-App Tap Routing',
    requirement: 'Read Intent extras (screen, level, deep_link, url) on cold launch from system shade tap',
    backendStatus: 'ready',
    androidStatus: 'verify_in_apk',
    notes: 'Backend always includes notification + data payload with android.priority = HIGH.',
  },
];
