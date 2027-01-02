import { and, desc, eq, gt, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { createDb, type AegisDatabase } from '../../db/index.ts';
import {
  connectedApps,
  inAppNotificationReads,
  inAppNotifications,
  pushCampaigns,
  pushDeliveryLogs,
  pushDevices,
  studioEvents,
} from '../../db/schema.ts';
import {
  CANDY_MIND_MATCH_PACKAGE,
  isValidPackageNameFormat,
  normalizePackageName,
} from '../../lib/packageSync.ts';
import {
  extractPublicPushConfig,
  extractRegisteredPushTokens,
  extractStoredPushFcmConfig,
  sanitizeTopicName,
} from '../../lib/pushNotifications.ts';
import {
  decryptPushSecret,
  encryptPushSecret,
  hasPushEncryptionKey,
  isEncryptedPushSecret,
  needsPushReEncryption,
  type PushEncryptionEnvLike,
} from '../../lib/pushCrypto.ts';
import { isSdkUserTokenFormat, verifySdkUserToken } from '../../lib/offerAuth.ts';
import {
  ANDROID_AAB_CHECKLIST,
  checkDeviceEligibility,
  fetchGoogleOAuthAccessToken,
  hashFcmToken,
  maskFcmToken,
  normalizeUserKey,
  sanitizeSegmentFilter,
  sendFcmBatchToDevices,
  sendFcmV1WithAccessToken,
  validateCampaignInput,
  type PushCategory,
  type PushSegmentFilter,
} from '../../lib/pushSystem.ts';
import { generateUid, sanitizeText } from '../../lib/security.ts';
import { CANDY_SPEC_CONFLICTS } from '../../lib/zytrocoreStudio.ts';
import { writeAuditLog } from '../audit.ts';
import { requireAppAccess } from '../auth.ts';
import { errorResponse, jsonResponse, queryRecord, readJsonBody } from '../http.ts';
import type { WorkerRouter } from '../router.ts';
import type { WorkerContext, WorkerEnv } from '../types.ts';
import { authenticateSdkRequest, ensureAppOfferClaimSecret } from './multiAppAndSdk.ts';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

function noStoreJson(data: unknown, status = 200): Response {
  return jsonResponse(data, status, NO_STORE_HEADERS);
}

function parseAppId(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '' || raw === 'all') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

function asObj(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function isUniqueIdempotencyError(err: unknown): boolean {
  const parts: string[] = [];
  if (err instanceof Error) {
    parts.push(err.message);
    const cause = (err as { cause?: unknown }).cause;
    if (cause instanceof Error) parts.push(cause.message);
    else if (typeof cause === 'string') parts.push(cause);
  } else if (typeof err === 'string') {
    parts.push(err);
  }
  const combined = parts.join(' ');
  return (
    combined.includes('UNIQUE constraint failed') &&
    (combined.includes('idempotency_key') || combined.includes('push_campaigns'))
  );
}

function extractCandidateUserToken(request: Request): string {
  const headerToken = (request.headers.get('x-user-token') || '').trim();
  if (headerToken) return headerToken;
  const authHeader = (request.headers.get('authorization') || '').trim();
  if (authHeader.startsWith('Bearer ')) {
    const candidate = authHeader.slice(7).trim();
    if (isSdkUserTokenFormat(candidate)) return candidate;
  }
  return '';
}

async function resolveAndCheckAppForRead(
  ctx: WorkerContext,
  rawAppId: unknown
): Promise<{ ok: true; app: typeof connectedApps.$inferSelect } | { ok: false; response: Response }> {
  const explicitAppId = parseAppId(rawAppId);
  if (explicitAppId) {
    const permFail = await requireAppAccess(ctx, explicitAppId, 'apps.read');
    if (permFail) return { ok: false, response: permFail };
  }
  const app = await resolveTargetApp(ctx.db, explicitAppId);
  if (!app) {
    return {
      ok: false,
      response: errorResponse(404, 'No connected application found for Candy Mind Match Studio.'),
    };
  }
  if (!explicitAppId) {
    const permFail = await requireAppAccess(ctx, app.id, 'apps.read');
    if (permFail) return { ok: false, response: permFail };
  }
  return { ok: true, app };
}

const DEFAULT_MAX_DEVICES_PER_INVOCATION = 35;
const DEFAULT_MAX_SUBREQUESTS_PER_INVOCATION = 40;

async function resolveTargetApp(db: AegisDatabase, explicitAppId?: number | null) {
  if (explicitAppId) {
    const rows = await db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, explicitAppId))
      .limit(1);
    return rows[0] ?? null;
  }
  const allApps = await db.select().from(connectedApps).orderBy(connectedApps.id);
  return (
    allApps.find(
      (a) =>
        normalizePackageName(a.packageName || a.packageOrDomain) ===
        normalizePackageName(CANDY_MIND_MATCH_PACKAGE)
    ) ??
    allApps[0] ??
    null
  );
}

async function resolveSdkApp(
  ctx: WorkerContext,
  rawPkgHint: string,
  requiredScope: 'events:write' | 'config:read' = 'events:write'
): Promise<{ ok: true; app: typeof connectedApps.$inferSelect } | { ok: false; response: Response }> {
  const authHeader = (ctx.request.headers.get('authorization') || '').trim();
  const bearerCandidate = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const hasApiKey = Boolean(
    (ctx.request.headers.get('x-api-key') || '').trim() ||
      (bearerCandidate && !isSdkUserTokenFormat(bearerCandidate))
  );
  const q = queryRecord(ctx);
  const hasAppId = Boolean((ctx.request.headers.get('x-app-id') || q.appId || '').trim());

  if (hasApiKey || hasAppId) {
    return authenticateSdkRequest(ctx, requiredScope, rawPkgHint);
  }

  const pkgCandidate = sanitizeText(
    rawPkgHint ||
      ctx.request.headers.get('x-package-name') ||
      q.package_name ||
      q.packageName ||
      '',
    180
  );
  if (!pkgCandidate) {
    return {
      ok: false,
      response: errorResponse(401, 'Unauthorized: X-API-Key or package_name is required.'),
    };
  }
  if (!isValidPackageNameFormat(pkgCandidate)) {
    return {
      ok: false,
      response: errorResponse(400, 'Invalid package_name format.'),
    };
  }

  const normalizedPkg = normalizePackageName(pkgCandidate);
  const rows = await ctx.db
    .select()
    .from(connectedApps)
    .where(
      sql`(lower(${connectedApps.packageName}) = ${normalizedPkg} OR lower(trim(${connectedApps.packageOrDomain})) = ${normalizedPkg})`
    )
    .limit(1);
  const app = rows[0];
  if (!app) {
    return {
      ok: false,
      response: errorResponse(404, 'No connected application found for this package_name.'),
    };
  }
  ctx.sdkAppId = app.id;
  const settings = asObj(app.settingsJson);
  if (settings.requireSdkKeyForPackageSync) {
    return {
      ok: false,
      response: errorResponse(401, 'Unauthorized: X-API-Key is required for this application.'),
    };
  }
  if (app.status === 'disconnected') {
    return {
      ok: false,
      response: errorResponse(403, 'Application connection is disconnected.'),
    };
  }
  return { ok: true, app };
}

function serializeMaskedDevice(row: typeof pushDevices.$inferSelect) {
  return {
    id: row.id,
    deviceUid: row.deviceUid,
    appId: row.appId,
    tokenPreview:
      row.tokenPreview ||
      (isEncryptedPushSecret(row.tokenValue) ? 'enc:masked' : maskFcmToken(row.tokenValue)),
    tokenHashPrefix: row.tokenHash.slice(0, 12),
    externalUserId: row.externalUserId,
    platform: row.platform,
    appVersion: row.appVersion,
    versionCode: row.versionCode,
    deviceModel: row.deviceModel,
    locale: row.locale,
    topics: row.topicsJson || [],
    notificationsGranted: row.notificationsGranted,
    optInSystem: Boolean(row.optInSystem),
    optInEvents: Boolean(row.optInEvents),
    optInPromotions: Boolean(row.optInPromotions),
    isAdminTestDevice: Boolean(row.isAdminTestDevice),
    status: row.status,
    lastErrorCode: row.lastErrorCode,
    lastErrorAt: row.lastErrorAt ? row.lastErrorAt.toISOString() : null,
    lastSeenAt: row.lastSeenAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeCampaign(row: typeof pushCampaigns.$inferSelect) {
  return {
    id: row.id,
    campaignUid: row.campaignUid,
    appId: row.appId,
    eventId: row.eventId,
    idempotencyKey: row.idempotencyKey,
    title: row.title,
    body: row.body,
    imageUrl: row.imageUrl,
    deepLink: row.deepLink,
    screen: row.screen,
    level: row.level,
    externalUrl: row.externalUrl,
    channelId: row.channelId,
    category: row.category,
    sendPush: Boolean(row.sendPush),
    sendInApp: Boolean(row.sendInApp),
    targetMode: row.targetMode,
    targetDeviceId: row.targetDeviceId,
    targetTopic: row.targetTopic,
    segmentFilter: row.segmentFilterJson || {},
    status: row.status,
    scheduledAt: row.scheduledAt ? row.scheduledAt.toISOString() : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    autoEventEnabled: Boolean(row.autoEventEnabled),
    eventTriggerType: row.eventTriggerType,
    cursorDeviceId: row.cursorDeviceId,
    eligibleCount: row.eligibleCount,
    acceptedCount: row.acceptedCount,
    failedCount: row.failedCount,
    invalidTokenCount: row.invalidTokenCount,
    permissionDeniedCount: row.permissionDeniedCount,
    optedOutCount: row.optedOutCount,
    inAppNotificationId: row.inAppNotificationId,
    errorSummary: row.errorSummary,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function computeEligibilityStats(
  db: AegisDatabase,
  appId: number,
  category: PushCategory,
  segmentFilter?: PushSegmentFilter
) {
  const devices = await db.select().from(pushDevices).where(eq(pushDevices.appId, appId));
  let totalRegistered = 0;
  let eligibleCount = 0;
  let adminTestCount = 0;
  let permissionDeniedCount = 0;
  let optedOutCount = 0;
  let invalidOrExpiredCount = 0;
  let unregisteredCount = 0;
  let segmentExcludedCount = 0;

  for (const d of devices) {
    totalRegistered++;
    if (d.status === 'invalid' || d.status === 'expired') {
      invalidOrExpiredCount++;
      continue;
    }
    if (d.status === 'unregistered') {
      unregisteredCount++;
      continue;
    }
    if (d.isAdminTestDevice && d.status === 'active') {
      adminTestCount++;
    }
    const reason = checkDeviceEligibility(
      {
        status: d.status,
        notificationsGranted: d.notificationsGranted,
        optInSystem: Boolean(d.optInSystem),
        optInEvents: Boolean(d.optInEvents),
        optInPromotions: Boolean(d.optInPromotions),
        platform: d.platform,
        appVersion: d.appVersion,
        versionCode: d.versionCode,
        locale: d.locale,
        topicsJson: d.topicsJson || [],
        isAdminTestDevice: Boolean(d.isAdminTestDevice),
      },
      category,
      segmentFilter
    );
    if (reason === 'eligible') eligibleCount++;
    else if (reason === 'permission_denied') permissionDeniedCount++;
    else if (reason === 'opted_out') optedOutCount++;
    else if (reason === 'segment_mismatch') segmentExcludedCount++;
  }

  return {
    totalRegistered,
    eligibleCount,
    adminTestCount,
    permissionDeniedCount,
    optedOutCount,
    invalidOrExpiredCount,
    unregisteredCount,
    segmentExcludedCount,
  };
}

async function ensureInAppInboxRow(
  db: AegisDatabase,
  campaign: typeof pushCampaigns.$inferSelect,
  createdBy: number | null
): Promise<number | null> {
  if (!campaign.sendInApp) return null;
  if (campaign.inAppNotificationId) return campaign.inAppNotificationId;

  const existing = await db
    .select({ id: inAppNotifications.id })
    .from(inAppNotifications)
    .where(eq(inAppNotifications.campaignId, campaign.id))
    .limit(1);
  if (existing[0]) return existing[0].id;

  const now = new Date();
  const inserted = await db
    .insert(inAppNotifications)
    .values({
      notificationUid: generateUid('inapp'),
      appId: campaign.appId,
      campaignId: campaign.id,
      eventId: campaign.eventId,
      title: campaign.title,
      body: campaign.body,
      imageUrl: campaign.imageUrl,
      category: campaign.category,
      deepLink: campaign.deepLink,
      screen: campaign.screen,
      level: campaign.level,
      externalUrl: campaign.externalUrl,
      active: true,
      priority: campaign.category === 'system' ? 50 : campaign.category === 'event' ? 30 : 10,
      expiresAt: campaign.expiresAt,
      publishedAt: now,
      createdBy,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return inserted[0]?.id ?? null;
}

export interface ExecuteCampaignOptions {
  env?: PushEncryptionEnvLike;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  maxDevicesPerRun?: number;
  maxSubrequests?: number;
  pageSize?: number;
}

export async function executePushCampaign(
  db: AegisDatabase,
  campaignId: number,
  options?: ExecuteCampaignOptions
): Promise<typeof pushCampaigns.$inferSelect | null> {
  const rows = await db
    .select()
    .from(pushCampaigns)
    .where(eq(pushCampaigns.id, campaignId))
    .limit(1);
  const campaign = rows[0];
  if (!campaign) return null;

  const appRows = await db
    .select()
    .from(connectedApps)
    .where(eq(connectedApps.id, campaign.appId))
    .limit(1);
  const app = appRows[0];
  if (!app) {
    const failed = await db
      .update(pushCampaigns)
      .set({
        status: 'failed',
        errorSummary: 'Connected app no longer exists.',
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(pushCampaigns.id, campaign.id))
      .returning();
    return failed[0] ?? null;
  }

  const now = new Date();
  const inAppNotificationId = await ensureInAppInboxRow(db, campaign, campaign.createdBy);

  // In-app-only campaign finishes immediately with zero FCM requests
  if (!campaign.sendPush) {
    const completed = await db
      .update(pushCampaigns)
      .set({
        status: 'completed',
        inAppNotificationId,
        errorSummary: '',
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(pushCampaigns.id, campaign.id))
      .returning();
    return completed[0] ?? null;
  }

  const storedServiceAccount = extractStoredPushFcmConfig(app.settingsJson);
  if (!storedServiceAccount) {
    const status = inAppNotificationId ? 'partial' : 'failed';
    const updated = await db
      .update(pushCampaigns)
      .set({
        status,
        inAppNotificationId,
        errorSummary:
          'Firebase Service Account JSON is not configured for this app. Upload credentials before sending external Android push.',
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(pushCampaigns.id, campaign.id))
      .returning();
    return updated[0] ?? null;
  }

  const decryptedPrivateKey = await decryptPushSecret(storedServiceAccount.privateKey, options?.env);
  if (!decryptedPrivateKey.ok) {
    const status = inAppNotificationId ? 'partial' : 'failed';
    const updated = await db
      .update(pushCampaigns)
      .set({
        status,
        inAppNotificationId,
        errorSummary: decryptedPrivateKey.error.slice(0, 300),
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(pushCampaigns.id, campaign.id))
      .returning();
    return updated[0] ?? null;
  }

  const serviceAccount = {
    ...storedServiceAccount,
    privateKey: decryptedPrivateKey.value,
  };

  const packageName = app.packageName || app.packageOrDomain;
  const fetchFn = options?.fetchFn || globalThis.fetch;

  // Topic-mode send (single FCM topic message)
  if (campaign.targetMode === 'topic') {
    const oauth = await fetchGoogleOAuthAccessToken(serviceAccount, fetchFn);
    if (!oauth.ok) {
      const updated = await db
        .update(pushCampaigns)
        .set({
          status: inAppNotificationId ? 'partial' : 'failed',
          failedCount: campaign.failedCount + 1,
          inAppNotificationId,
          errorSummary: `${oauth.errorCode}: ${oauth.errorMessage}`.slice(0, 300),
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(pushCampaigns.id, campaign.id))
        .returning();
      return updated[0] ?? null;
    }

    const topicName = sanitizeTopicName(campaign.targetTopic, 'all_users');
    const topicRes = await sendFcmV1WithAccessToken({
      projectId: serviceAccount.projectId,
      accessToken: oauth.accessToken,
      packageName,
      title: campaign.title,
      body: campaign.body,
      targetType: 'topic',
      targetValue: topicName,
      imageUrl: campaign.imageUrl || undefined,
      deepLink: campaign.deepLink || undefined,
      channelId: campaign.channelId,
      screen: campaign.screen || undefined,
      level: campaign.level || undefined,
      externalUrl: campaign.externalUrl || undefined,
      campaignId: campaign.id,
      notificationId: inAppNotificationId ?? undefined,
      category: campaign.category || 'announcement',
      fetchFn,
    });

    await db.insert(pushDeliveryLogs).values({
      campaignId: campaign.id,
      deviceId: null,
      tokenPreview: `topic:${topicName}`,
      status: topicRes.ok ? 'accepted' : 'failed',
      httpStatus: topicRes.httpStatus,
      fcmMessageId: topicRes.messageId,
      errorCode: topicRes.errorCode,
      errorMessage: topicRes.errorMessage,
      attemptCount: 1,
      createdAt: new Date(),
    });

    const updated = await db
      .update(pushCampaigns)
      .set({
        status: topicRes.ok ? 'completed' : inAppNotificationId ? 'partial' : 'failed',
        eligibleCount: 1,
        acceptedCount: topicRes.ok ? 1 : 0,
        failedCount: topicRes.ok ? 0 : 1,
        inAppNotificationId,
        errorSummary: topicRes.ok ? '' : `${topicRes.errorCode}: ${topicRes.errorMessage}`.slice(0, 300),
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(pushCampaigns.id, campaign.id))
      .returning();
    return updated[0] ?? null;
  }

  // Bounded, checkpoint-resumable direct-token fan-out safely under Cloudflare Workers subrequest limits
  const category = (campaign.category || 'announcement') as PushCategory;
  const baseSegmentFilter = sanitizeSegmentFilter(campaign.segmentFilterJson);
  const effectiveSegmentFilter: PushSegmentFilter =
    campaign.targetMode === 'admin_test'
      ? { ...baseSegmentFilter, adminTestOnly: true }
      : baseSegmentFilter;

  const maxDevicesPerRun = Math.min(
    Math.max(options?.maxDevicesPerRun ?? DEFAULT_MAX_DEVICES_PER_INVOCATION, 1),
    200
  );
  const maxSubrequests = Math.min(
    Math.max(options?.maxSubrequests ?? DEFAULT_MAX_SUBREQUESTS_PER_INVOCATION, 2),
    45
  );
  const pageSize = Math.min(Math.max(options?.pageSize ?? maxDevicesPerRun, 1), 200);

  let cursor = campaign.cursorDeviceId || 0;
  let eligibleTotal = campaign.eligibleCount || 0;
  let acceptedTotal = campaign.acceptedCount || 0;
  let failedTotal = campaign.failedCount || 0;
  let invalidTotal = campaign.invalidTokenCount || 0;
  let permDeniedTotal = campaign.permissionDeniedCount || 0;
  let optedOutTotal = campaign.optedOutCount || 0;
  let processedInRun = 0;
  let errorSummary = '';
  let hitBatchCap = false;
  let stoppedForBudget = false;
  let decryptFailuresInRun = 0;

  const eligibleBatch: Array<{
    id: number;
    tokenValue: string;
    tokenPreview: string;
    cursorAfter: number;
  }> = [];
  const decryptFailedLogs: Array<{
    deviceId: number;
    tokenPreview: string;
    errorMessage: string;
  }> = [];
  const cursorBeforeEligible = new Map<number, number>();
  let lastNonEligibleCursor = cursor;

  while (true) {
    const conditions = [eq(pushDevices.appId, campaign.appId), gt(pushDevices.id, cursor)];
    if (campaign.targetMode === 'device' && campaign.targetDeviceId) {
      conditions.push(eq(pushDevices.id, campaign.targetDeviceId));
    }
    const pageRows = await db
      .select()
      .from(pushDevices)
      .where(and(...conditions))
      .orderBy(pushDevices.id)
      .limit(pageSize);

    if (pageRows.length === 0) break;

    for (let idx = 0; idx < pageRows.length; idx++) {
      const dev = pageRows[idx];
      const prevCursor = cursor;
      cursor = dev.id;
      const reason = checkDeviceEligibility(
        {
          status: dev.status,
          notificationsGranted: dev.notificationsGranted,
          optInSystem: Boolean(dev.optInSystem),
          optInEvents: Boolean(dev.optInEvents),
          optInPromotions: Boolean(dev.optInPromotions),
          platform: dev.platform,
          appVersion: dev.appVersion,
          versionCode: dev.versionCode,
          locale: dev.locale,
          topicsJson: dev.topicsJson || [],
          isAdminTestDevice: Boolean(dev.isAdminTestDevice),
        },
        category,
        campaign.targetMode === 'device' ? undefined : effectiveSegmentFilter
      );
      if (reason === 'eligible') {
        eligibleTotal++;
        const safePreview =
          dev.tokenPreview ||
          (isEncryptedPushSecret(dev.tokenValue) ? 'enc:masked' : maskFcmToken(dev.tokenValue));
        const decryptedTok = await decryptPushSecret(dev.tokenValue, options?.env);
        if (!decryptedTok.ok) {
          decryptFailuresInRun++;
          failedTotal++;
          decryptFailedLogs.push({
            deviceId: dev.id,
            tokenPreview: safePreview,
            errorMessage: decryptedTok.error.slice(0, 300),
          });
          lastNonEligibleCursor = dev.id;
          continue;
        }
        cursorBeforeEligible.set(dev.id, prevCursor);
        eligibleBatch.push({
          id: dev.id,
          tokenValue: decryptedTok.value,
          tokenPreview: safePreview,
          cursorAfter: dev.id,
        });
        processedInRun++;
        if (processedInRun >= maxDevicesPerRun) {
          const hasMoreInPage = idx < pageRows.length - 1;
          hitBatchCap = hasMoreInPage || pageRows.length === pageSize;
          break;
        }
      } else {
        lastNonEligibleCursor = dev.id;
        if (reason === 'permission_denied') {
          permDeniedTotal++;
        } else if (reason === 'opted_out') {
          optedOutTotal++;
        }
      }
    }

    if (hitBatchCap || pageRows.length < pageSize || campaign.targetMode === 'device') {
      break;
    }
  }

  // Persist decrypt failure logs without ever storing raw tokens or ciphertext
  if (decryptFailedLogs.length > 0) {
    const logTime = new Date();
    for (let i = 0; i < decryptFailedLogs.length; i += 25) {
      const chunk = decryptFailedLogs.slice(i, i + 25);
      await db.insert(pushDeliveryLogs).values(
        chunk.map((item) => ({
          campaignId: campaign.id,
          deviceId: item.deviceId,
          tokenPreview: item.tokenPreview,
          status: 'failed',
          httpStatus: 0,
          fcmMessageId: '',
          errorCode: 'DECRYPT_FAILED',
          errorMessage: item.errorMessage,
          attemptCount: 1,
          createdAt: logTime,
        }))
      );
    }
    errorSummary = `${decryptFailuresInRun} device token(s) could not be decrypted with the current PUSH_ENCRYPTION_KEY.`;
  }

  if (eligibleBatch.length > 0) {
    const batchResult = await sendFcmBatchToDevices({
      serviceAccount,
      packageName,
      title: campaign.title,
      body: campaign.body,
      imageUrl: campaign.imageUrl || undefined,
      deepLink: campaign.deepLink || undefined,
      channelId: campaign.channelId,
      screen: campaign.screen || undefined,
      level: campaign.level || undefined,
      externalUrl: campaign.externalUrl || undefined,
      campaignId: campaign.id,
      notificationId: inAppNotificationId ?? undefined,
      category: campaign.category || 'announcement',
      isTest: campaign.targetMode === 'admin_test',
      devices: eligibleBatch.map((d) => ({
        id: d.id,
        tokenValue: d.tokenValue,
        tokenPreview: d.tokenPreview,
      })),
      maxSubrequests,
      fetchFn,
      sleepFn: options?.sleepFn,
    });

    acceptedTotal += batchResult.acceptedCount;
    failedTotal += batchResult.failedCount;
    invalidTotal += batchResult.invalidTokenCount;
    stoppedForBudget = Boolean(batchResult.stoppedForBudget);

    // Exact checkpoint rewind when subrequest budget stops mid-batch:
    // keep cursor strictly at the last attempted device so unattempted devices
    // resume cleanly on the next invocation with zero skips and zero duplicate sends.
    if (stoppedForBudget) {
      const attemptedIds = new Set(batchResult.outcomes.map((o) => o.deviceId));
      let resumedCursor = lastNonEligibleCursor;
      let firstUnattemptedIdx = -1;
      for (let i = 0; i < eligibleBatch.length; i++) {
        if (attemptedIds.has(eligibleBatch[i].id)) {
          resumedCursor = eligibleBatch[i].cursorAfter;
        } else if (firstUnattemptedIdx === -1) {
          firstUnattemptedIdx = i;
          break;
        }
      }
      if (firstUnattemptedIdx === 0) {
        const beforeFirst = cursorBeforeEligible.get(eligibleBatch[0].id);
        resumedCursor = beforeFirst !== undefined ? beforeFirst : lastNonEligibleCursor;
      }
      const unattemptedCount = Math.max(0, eligibleBatch.length - batchResult.outcomes.length);
      eligibleTotal = Math.max(0, eligibleTotal - unattemptedCount);
      cursor = resumedCursor;
    }

    if (!batchResult.oauthOk) {
      errorSummary = `${batchResult.oauthErrorCode}: ${batchResult.oauthErrorMessage}`.slice(0, 300);
    }

    // Persist delivery logs (masked previews only — never raw tokens)
    const logTime = new Date();
    for (let i = 0; i < batchResult.outcomes.length; i += 25) {
      const chunk = batchResult.outcomes.slice(i, i + 25);
      await db.insert(pushDeliveryLogs).values(
        chunk.map((o) => ({
          campaignId: campaign.id,
          deviceId: o.deviceId,
          tokenPreview: o.tokenPreview,
          status: o.status,
          httpStatus: o.httpStatus,
          fcmMessageId: o.fcmMessageId,
          errorCode: o.errorCode,
          errorMessage: o.errorMessage.slice(0, 300),
          attemptCount: o.attemptCount,
          createdAt: logTime,
        }))
      );
    }

    // Automatically prune invalid/expired/UNREGISTERED tokens so future campaigns stay clean
    if (batchResult.invalidDeviceIds.length > 0) {
      await db
        .update(pushDevices)
        .set({
          status: 'invalid',
          lastErrorCode: 'UNREGISTERED',
          lastErrorAt: logTime,
          updatedAt: logTime,
        })
        .where(inArray(pushDevices.id, batchResult.invalidDeviceIds));
    }
  } else if (
    decryptFailuresInRun === 0 &&
    acceptedTotal === 0 &&
    failedTotal === 0 &&
    invalidTotal === 0
  ) {
    errorSummary = 'No eligible registered devices matched this audience and opt-in criteria.';
  }

  const needsResume = hitBatchCap || stoppedForBudget;
  let finalStatus: string;
  if (needsResume) {
    // Re-queue for next cron tick to resume seamlessly from persistent cursorDeviceId
    finalStatus = 'scheduled';
  } else if (acceptedTotal > 0 && failedTotal === 0 && invalidTotal === 0) {
    finalStatus = 'completed';
  } else if (acceptedTotal > 0 || (inAppNotificationId && eligibleBatch.length === 0 && decryptFailuresInRun === 0)) {
    finalStatus = 'partial';
  } else if (failedTotal > 0 || invalidTotal > 0) {
    finalStatus = 'failed';
  } else {
    finalStatus = inAppNotificationId ? 'completed' : 'failed';
  }

  const nowEnd = new Date();
  const completedAt = needsResume ? null : nowEnd;
  const nextScheduledAt = needsResume ? nowEnd : campaign.scheduledAt;
  const updatedRows = await db
    .update(pushCampaigns)
    .set({
      status: finalStatus,
      scheduledAt: nextScheduledAt,
      cursorDeviceId: cursor,
      eligibleCount: eligibleTotal,
      acceptedCount: acceptedTotal,
      failedCount: failedTotal,
      invalidTokenCount: invalidTotal,
      permissionDeniedCount: permDeniedTotal,
      optedOutCount: optedOutTotal,
      inAppNotificationId,
      errorSummary,
      completedAt,
      updatedAt: nowEnd,
    })
    .where(eq(pushCampaigns.id, campaign.id))
    .returning();

  return updatedRows[0] ?? null;
}

/**
 * Cloudflare Worker Cron Trigger handler: finds due scheduled campaigns,
 * atomically claims each one (`WHERE status = 'scheduled'`), and executes batch delivery.
 */
export async function processDuePushCampaigns(
  env: WorkerEnv,
  options?: ExecuteCampaignOptions & { nowMs?: number; limit?: number }
): Promise<{ checked: number; claimed: number; processedIds: number[] }> {
  if (!env?.DB) return { checked: 0, claimed: 0, processedIds: [] };
  const db = createDb(env.DB);
  const nowDate = new Date(options?.nowMs ?? Date.now());
  const limit = Math.min(Math.max(options?.limit ?? 10, 1), 50);

  const dueRows = await db
    .select({ id: pushCampaigns.id })
    .from(pushCampaigns)
    .where(and(eq(pushCampaigns.status, 'scheduled'), lte(pushCampaigns.scheduledAt, nowDate)))
    .orderBy(pushCampaigns.scheduledAt, pushCampaigns.id)
    .limit(limit);

  const processedIds: number[] = [];
  let claimed = 0;

  for (const row of dueRows) {
    // Atomic claim lock prevents concurrent cron ticks from double-sending the same campaign
    const claimedRows = await db
      .update(pushCampaigns)
      .set({
        status: 'processing',
        startedAt: nowDate,
        updatedAt: nowDate,
      })
      .where(and(eq(pushCampaigns.id, row.id), eq(pushCampaigns.status, 'scheduled')))
      .returning({ id: pushCampaigns.id });

    if (claimedRows.length === 0) continue;
    claimed++;
    await executePushCampaign(db, row.id, { ...options, env });
    processedIds.push(row.id);
  }

  return { checked: dueRows.length, claimed, processedIds };
}

export function registerPushSystemRoutes(router: WorkerRouter): void {
  // 1. Studio Push Summary — honest eligibility breakdown & credential status (zero secrets)
  router.get('/api/studio/push/summary', async (ctx: WorkerContext) => {
    const q = queryRecord(ctx);
    const resolved = await resolveAndCheckAppForRead(ctx, q.appId);
    if (!resolved.ok) return resolved.response;
    const { app } = resolved;

    const categoryRaw = String(q.category || 'announcement').toLowerCase();
    const category: PushCategory =
      categoryRaw === 'system' ||
      categoryRaw === 'event' ||
      categoryRaw === 'promotion' ||
      categoryRaw === 'announcement'
        ? categoryRaw
        : 'announcement';

    const [stats, campaigns, inboxRows, events] = await Promise.all([
      computeEligibilityStats(ctx.db, app.id, category),
      ctx.db
        .select({ status: pushCampaigns.status })
        .from(pushCampaigns)
        .where(eq(pushCampaigns.appId, app.id)),
      ctx.db
        .select({ id: inAppNotifications.id, active: inAppNotifications.active })
        .from(inAppNotifications)
        .where(eq(inAppNotifications.appId, app.id)),
      ctx.db
        .select({
          id: studioEvents.id,
          title: studioEvents.title,
          category: studioEvents.category,
          status: studioEvents.status,
          startsAt: studioEvents.startsAt,
          notificationTitle: studioEvents.notificationTitle,
          notificationBody: studioEvents.notificationBody,
        })
        .from(studioEvents)
        .where(eq(studioEvents.appId, app.id))
        .orderBy(desc(studioEvents.priority), desc(studioEvents.createdAt))
        .limit(50),
    ]);

    const publicCfg = extractPublicPushConfig(app.settingsJson);
    const campaignCounts = {
      total: campaigns.length,
      draft: campaigns.filter((c) => c.status === 'draft').length,
      scheduled: campaigns.filter((c) => c.status === 'scheduled').length,
      completed: campaigns.filter((c) => c.status === 'completed').length,
      partial: campaigns.filter((c) => c.status === 'partial').length,
      failed: campaigns.filter((c) => c.status === 'failed').length,
      cancelled: campaigns.filter((c) => c.status === 'cancelled').length,
    };

    const firebaseConflict = CANDY_SPEC_CONFLICTS.find((c) =>
      c.field.toLowerCase().includes('firebase')
    );

    return jsonResponse({
      app: {
        id: app.id,
        name: app.name,
        packageName: app.packageName || app.packageOrDomain,
        currentVersion: app.currentVersion,
      },
      credentials: {
        configured: publicCfg.configured,
        projectId: publicCfg.projectId,
        firebaseProjectId: publicCfg.firebaseProjectId,
        clientEmailMasked: publicCfg.clientEmailMasked,
        defaultTopic: publicCfg.defaultTopic,
        updatedAt: publicCfg.updatedAt,
      },
      firebaseConflictWarning: firebaseConflict
        ? {
            field: firebaseConflict.field,
            sourceA: firebaseConflict.existingCodeValue,
            sourceB: firebaseConflict.royal200SpecValue,
            status: firebaseConflict.resolutionStatus,
            note: firebaseConflict.verificationGuidance,
          }
        : null,
      eligibility: stats,
      campaigns: campaignCounts,
      inbox: {
        total: inboxRows.length,
        active: inboxRows.filter((i) => i.active).length,
      },
      availableEvents: events.map((e) => ({
        id: e.id,
        title: e.title,
        category: e.category,
        status: e.status,
        startsAt: e.startsAt ? e.startsAt.toISOString() : null,
        notificationTitle: e.notificationTitle,
        notificationBody: e.notificationBody,
      })),
      security: {
        encryptionConfigured: hasPushEncryptionKey(ctx.env),
        sdkAuthMode: asObj(app.settingsJson).requireSdkKeyForPackageSync
          ? 'api_key_enforced'
          : 'legacy_compatible_token_bound',
        subrequestBudgetDefault: DEFAULT_MAX_SUBREQUESTS_PER_INVOCATION,
        maxDevicesPerInvocation: DEFAULT_MAX_DEVICES_PER_INVOCATION,
      },
      checklist: ANDROID_AAB_CHECKLIST,
    });
  });

  // 2. Device Registry (paginated, strictly MASKED — ZERO raw FCM tokens returned)
  router.get('/api/studio/push/devices', async (ctx: WorkerContext) => {
    const q = queryRecord(ctx);
    const resolved = await resolveAndCheckAppForRead(ctx, q.appId);
    if (!resolved.ok) return resolved.response;
    const { app } = resolved;

    const statusFilter = sanitizeText(String(q.status || ''), 30).toLowerCase();
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
    const offset = Math.max(Number(q.offset) || 0, 0);

    const conditions = [eq(pushDevices.appId, app.id)];
    if (statusFilter && statusFilter !== 'all') {
      conditions.push(eq(pushDevices.status, statusFilter));
    }
    if (q.adminTestOnly === 'true' || q.adminTestOnly === '1') {
      conditions.push(eq(pushDevices.isAdminTestDevice, true));
    }

    const rows = await ctx.db
      .select()
      .from(pushDevices)
      .where(and(...conditions))
      .orderBy(desc(pushDevices.lastSeenAt), desc(pushDevices.id))
      .limit(limit)
      .offset(offset);

    const totalRows = await ctx.db
      .select({ count: sql<number>`count(*)` })
      .from(pushDevices)
      .where(and(...conditions));

    return jsonResponse({
      devices: rows.map(serializeMaskedDevice),
      total: Number(totalRows[0]?.count || 0),
      limit,
      offset,
    });
  });

  // 3. Toggle admin test device flag or device status
  router.patch('/api/studio/push/devices/:deviceId', async (ctx: WorkerContext) => {
    const deviceId = Number(ctx.params.deviceId);
    if (!Number.isInteger(deviceId) || deviceId <= 0) {
      return errorResponse(400, 'Invalid device ID.');
    }

    const rows = await ctx.db
      .select()
      .from(pushDevices)
      .where(eq(pushDevices.id, deviceId))
      .limit(1);
    const device = rows[0];
    if (!device) return errorResponse(404, 'Registered device not found.');

    const permFail = await requireAppAccess(ctx, device.appId, 'apps.manage');
    if (permFail) return permFail;

    const body = await readJsonBody<{
      isAdminTestDevice?: boolean;
      status?: string;
    }>(ctx.request);

    const patch: Partial<typeof pushDevices.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (typeof body.isAdminTestDevice === 'boolean') {
      patch.isAdminTestDevice = body.isAdminTestDevice;
    }
    if (
      body.status &&
      ['active', 'invalid', 'expired', 'unregistered'].includes(body.status)
    ) {
      patch.status = body.status;
    }

    const updated = await ctx.db
      .update(pushDevices)
      .set(patch)
      .where(eq(pushDevices.id, deviceId))
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.push_device_updated',
      module: 'notifications',
      targetType: 'push_device',
      targetId: deviceId,
      details: {
        tokenPreview: device.tokenPreview,
        isAdminTestDevice: patch.isAdminTestDevice,
        status: patch.status,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ device: serializeMaskedDevice(updated[0]) });
  });

  // 4. Delete registered device
  router.delete('/api/studio/push/devices/:deviceId', async (ctx: WorkerContext) => {
    const deviceId = Number(ctx.params.deviceId);
    if (!Number.isInteger(deviceId) || deviceId <= 0) {
      return errorResponse(400, 'Invalid device ID.');
    }

    const rows = await ctx.db
      .select()
      .from(pushDevices)
      .where(eq(pushDevices.id, deviceId))
      .limit(1);
    const device = rows[0];
    if (!device) return errorResponse(404, 'Registered device not found.');

    const permFail = await requireAppAccess(ctx, device.appId, 'apps.manage');
    if (permFail) return permFail;

    await ctx.db.delete(pushDevices).where(eq(pushDevices.id, deviceId));
    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.push_device_deleted',
      module: 'notifications',
      targetType: 'push_device',
      targetId: deviceId,
      details: { tokenPreview: device.tokenPreview },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ ok: true, deletedId: deviceId });
  });

  // 5. List campaigns
  router.get('/api/studio/push/campaigns', async (ctx: WorkerContext) => {
    const q = queryRecord(ctx);
    const resolved = await resolveAndCheckAppForRead(ctx, q.appId);
    if (!resolved.ok) return resolved.response;
    const { app } = resolved;

    const statusFilter = sanitizeText(String(q.status || ''), 30).toLowerCase();
    const conditions = [eq(pushCampaigns.appId, app.id)];
    if (statusFilter && statusFilter !== 'all') {
      conditions.push(eq(pushCampaigns.status, statusFilter));
    }

    const rows = await ctx.db
      .select()
      .from(pushCampaigns)
      .where(and(...conditions))
      .orderBy(desc(pushCampaigns.createdAt), desc(pushCampaigns.id))
      .limit(100);

    return jsonResponse({
      campaigns: rows.map(serializeCampaign),
    });
  });

  // 6. Campaign detail + paginated delivery logs (masked previews only)
  router.get('/api/studio/push/campaigns/:campaignId', async (ctx: WorkerContext) => {
    const campaignId = Number(ctx.params.campaignId);
    if (!Number.isInteger(campaignId) || campaignId <= 0) {
      return errorResponse(400, 'Invalid campaign ID.');
    }

    const rows = await ctx.db
      .select()
      .from(pushCampaigns)
      .where(eq(pushCampaigns.id, campaignId))
      .limit(1);
    const campaign = rows[0];
    if (!campaign) return errorResponse(404, 'Campaign not found.');

    const permFail = await requireAppAccess(ctx, campaign.appId, 'apps.read');
    if (permFail) return permFail;

    const q = queryRecord(ctx);
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
    const offset = Math.max(Number(q.offset) || 0, 0);

    const logs = await ctx.db
      .select()
      .from(pushDeliveryLogs)
      .where(eq(pushDeliveryLogs.campaignId, campaignId))
      .orderBy(desc(pushDeliveryLogs.id))
      .limit(limit)
      .offset(offset);

    const totalLogs = await ctx.db
      .select({ count: sql<number>`count(*)` })
      .from(pushDeliveryLogs)
      .where(eq(pushDeliveryLogs.campaignId, campaignId));

    return jsonResponse({
      campaign: serializeCampaign(campaign),
      logs: logs.map((l) => ({
        id: l.id,
        deviceId: l.deviceId,
        tokenPreview: l.tokenPreview,
        status: l.status,
        httpStatus: l.httpStatus,
        fcmMessageId: l.fcmMessageId,
        errorCode: l.errorCode,
        errorMessage: l.errorMessage,
        attemptCount: l.attemptCount,
        createdAt: l.createdAt.toISOString(),
      })),
      totalLogs: Number(totalLogs[0]?.count || 0),
    });
  });

  // 7. Create campaign (draft | schedule | send_now) with idempotency & event dedup
  router.post('/api/studio/push/campaigns', async (ctx: WorkerContext) => {
    const body = await readJsonBody<Record<string, unknown>>(ctx.request);
    const app = await resolveTargetApp(ctx.db, parseAppId(body.appId));
    if (!app) return errorResponse(404, 'Connected app not found.');

    const permFail = await requireAppAccess(
      ctx,
      app.id,
      String(body.action || 'draft') === 'send_now' ? 'notifications.send' : 'apps.manage'
    );
    if (permFail) return permFail;

    const publicCfg = extractPublicPushConfig(app.settingsJson);
    const validated = validateCampaignInput(body, publicCfg.defaultTopic);
    if (!validated.ok) return errorResponse(400, validated.error);

    const v = validated.value;
    const actionRaw = String(body.action || 'draft').toLowerCase();
    const action: 'draft' | 'schedule' | 'send_now' =
      actionRaw === 'schedule' || actionRaw === 'send_now' ? actionRaw : 'draft';

    if (action === 'schedule' && (!v.scheduledAtMs || v.scheduledAtMs <= Date.now() - 5000)) {
      return errorResponse(400, 'Please pick a future scheduled send date and time.');
    }

    // Duplicate-send idempotency check
    if (v.idempotencyKey) {
      const dup = await ctx.db
        .select()
        .from(pushCampaigns)
        .where(
          and(
            eq(pushCampaigns.appId, app.id),
            eq(pushCampaigns.idempotencyKey, v.idempotencyKey),
            ne(pushCampaigns.status, 'cancelled')
          )
        )
        .limit(1);
      if (dup[0]) {
        return jsonResponse(
          {
            ok: true,
            deduplicated: true,
            campaign: serializeCampaign(dup[0]),
            warnings: v.warnings,
            message: 'Duplicate request ignored (idempotency key already processed).',
          },
          409
        );
      }
    }

    // Event trigger dedup so festival notifications are never sent twice for the same trigger
    if (v.eventId && v.eventTriggerType) {
      const dupEvent = await ctx.db
        .select()
        .from(pushCampaigns)
        .where(
          and(
            eq(pushCampaigns.appId, app.id),
            eq(pushCampaigns.eventId, v.eventId),
            eq(pushCampaigns.eventTriggerType, v.eventTriggerType),
            ne(pushCampaigns.status, 'cancelled')
          )
        )
        .limit(1);
      if (dupEvent[0]) {
        return errorResponse(
          409,
          `A notification for this event trigger (${v.eventTriggerType}) already exists.`,
          { existingCampaignId: dupEvent[0].id }
        );
      }
    }

    const now = new Date();
    const initialStatus =
      action === 'schedule' ? 'scheduled' : action === 'send_now' ? 'processing' : 'draft';

    let insertedRows: Array<typeof pushCampaigns.$inferSelect>;
    try {
      insertedRows = await ctx.db
        .insert(pushCampaigns)
        .values({
          campaignUid: generateUid('pcamp'),
          appId: app.id,
          eventId: v.eventId,
          idempotencyKey: v.idempotencyKey,
          title: v.title,
          body: v.body,
          imageUrl: v.imageUrl,
          deepLink: v.deepLink,
          screen: v.screen,
          level: v.level,
          externalUrl: v.externalUrl,
          channelId: v.channelId,
          category: v.category,
          sendPush: v.sendPush,
          sendInApp: v.sendInApp,
          targetMode: v.targetMode,
          targetDeviceId: v.targetDeviceId,
          targetTopic: v.targetTopic,
          segmentFilterJson: v.segmentFilter as Record<string, unknown>,
          status: initialStatus,
          scheduledAt: v.scheduledAtMs ? new Date(v.scheduledAtMs) : null,
          expiresAt: v.expiresAtMs ? new Date(v.expiresAtMs) : null,
          autoEventEnabled: v.autoEventEnabled,
          eventTriggerType: v.eventTriggerType,
          createdBy: ctx.adminUser!.id,
          startedAt: action === 'send_now' ? now : null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
    } catch (err) {
      if (v.idempotencyKey && isUniqueIdempotencyError(err)) {
        const existingDup = await ctx.db
          .select()
          .from(pushCampaigns)
          .where(
            and(
              eq(pushCampaigns.appId, app.id),
              eq(pushCampaigns.idempotencyKey, v.idempotencyKey)
            )
          )
          .limit(1);
        return jsonResponse(
          {
            ok: true,
            deduplicated: true,
            campaign: existingDup[0] ? serializeCampaign(existingDup[0]) : null,
            warnings: v.warnings,
            message: 'Duplicate request ignored (idempotency key already exists).',
          },
          409
        );
      }
      throw err;
    }

    let finalCampaign = insertedRows[0];
    if (action === 'send_now') {
      const executed = await executePushCampaign(ctx.db, finalCampaign.id, { env: ctx.env });
      if (executed) finalCampaign = executed;
    }

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action:
        action === 'send_now'
          ? 'studio.push_campaign_sent'
          : action === 'schedule'
            ? 'studio.push_campaign_scheduled'
            : 'studio.push_campaign_draft_created',
      module: 'notifications',
      targetType: 'push_campaign',
      targetId: finalCampaign.id,
      details: {
        title: finalCampaign.title,
        targetMode: finalCampaign.targetMode,
        sendPush: finalCampaign.sendPush,
        sendInApp: finalCampaign.sendInApp,
        status: finalCampaign.status,
        eligibleCount: finalCampaign.eligibleCount,
        acceptedCount: finalCampaign.acceptedCount,
        failedCount: finalCampaign.failedCount,
        invalidTokenCount: finalCampaign.invalidTokenCount,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse(
      {
        ok: true,
        deduplicated: false,
        campaign: serializeCampaign(finalCampaign),
        warnings: v.warnings,
      },
      201
    );
  });

  // 8. Update draft or scheduled campaign
  router.patch('/api/studio/push/campaigns/:campaignId', async (ctx: WorkerContext) => {
    const campaignId = Number(ctx.params.campaignId);
    const rows = await ctx.db
      .select()
      .from(pushCampaigns)
      .where(eq(pushCampaigns.id, campaignId))
      .limit(1);
    const existing = rows[0];
    if (!existing) return errorResponse(404, 'Campaign not found.');

    const permFail = await requireAppAccess(ctx, existing.appId, 'apps.manage');
    if (permFail) return permFail;

    if (existing.status !== 'draft' && existing.status !== 'scheduled') {
      return errorResponse(409, 'Only draft or scheduled campaigns can be edited.');
    }

    const body = await readJsonBody<Record<string, unknown>>(ctx.request);
    const merged = {
      title: body.title ?? existing.title,
      body: body.body ?? existing.body,
      imageUrl: body.imageUrl ?? existing.imageUrl,
      deepLink: body.deepLink ?? existing.deepLink,
      screen: body.screen ?? existing.screen,
      level: body.level ?? existing.level,
      externalUrl: body.externalUrl ?? existing.externalUrl,
      channelId: body.channelId ?? existing.channelId,
      category: body.category ?? existing.category,
      sendPush: body.sendPush ?? existing.sendPush,
      sendInApp: body.sendInApp ?? existing.sendInApp,
      targetMode: body.targetMode ?? existing.targetMode,
      targetDeviceId: body.targetDeviceId ?? existing.targetDeviceId,
      targetTopic: body.targetTopic ?? existing.targetTopic,
      segmentFilter: body.segmentFilter ?? existing.segmentFilterJson,
      scheduledAt: body.scheduledAt ?? (existing.scheduledAt ? existing.scheduledAt.toISOString() : null),
      expiresAt: body.expiresAt ?? (existing.expiresAt ? existing.expiresAt.toISOString() : null),
      eventId: body.eventId ?? existing.eventId,
      eventTriggerType: body.eventTriggerType ?? existing.eventTriggerType,
      autoEventEnabled: body.autoEventEnabled ?? existing.autoEventEnabled,
      idempotencyKey: body.idempotencyKey ?? existing.idempotencyKey,
    };

    const validated = validateCampaignInput(merged, existing.targetTopic);
    if (!validated.ok) return errorResponse(400, validated.error);
    const v = validated.value;

    let updated: Array<typeof pushCampaigns.$inferSelect>;
    try {
      updated = await ctx.db
        .update(pushCampaigns)
        .set({
          title: v.title,
          body: v.body,
          imageUrl: v.imageUrl,
          deepLink: v.deepLink,
          screen: v.screen,
          level: v.level,
          externalUrl: v.externalUrl,
          channelId: v.channelId,
          category: v.category,
          sendPush: v.sendPush,
          sendInApp: v.sendInApp,
          targetMode: v.targetMode,
          targetDeviceId: v.targetDeviceId,
          targetTopic: v.targetTopic,
          segmentFilterJson: v.segmentFilter as Record<string, unknown>,
          scheduledAt: v.scheduledAtMs ? new Date(v.scheduledAtMs) : null,
          expiresAt: v.expiresAtMs ? new Date(v.expiresAtMs) : null,
          eventId: v.eventId,
          eventTriggerType: v.eventTriggerType,
          autoEventEnabled: v.autoEventEnabled,
          updatedAt: new Date(),
        })
        .where(eq(pushCampaigns.id, campaignId))
        .returning();
    } catch (err) {
      if (isUniqueIdempotencyError(err)) {
        return errorResponse(409, 'A campaign with this idempotency key already exists.');
      }
      throw err;
    }

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.push_campaign_updated',
      module: 'notifications',
      targetType: 'push_campaign',
      targetId: campaignId,
      details: {
        title: updated[0].title,
        status: updated[0].status,
        targetMode: updated[0].targetMode,
        sendPush: updated[0].sendPush,
        sendInApp: updated[0].sendInApp,
        scheduledAt: updated[0].scheduledAt ? updated[0].scheduledAt.toISOString() : null,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({
      campaign: serializeCampaign(updated[0]),
      warnings: v.warnings,
    });
  });

  // 9. Send a draft or scheduled campaign immediately
  router.post('/api/studio/push/campaigns/:campaignId/send-now', async (ctx: WorkerContext) => {
    const campaignId = Number(ctx.params.campaignId);
    const rows = await ctx.db
      .select()
      .from(pushCampaigns)
      .where(eq(pushCampaigns.id, campaignId))
      .limit(1);
    const existing = rows[0];
    if (!existing) return errorResponse(404, 'Campaign not found.');

    const permFail = await requireAppAccess(ctx, existing.appId, 'notifications.send');
    if (permFail) return permFail;

    // Atomic transition from draft/scheduled -> processing
    const claimed = await ctx.db
      .update(pushCampaigns)
      .set({ status: 'processing', startedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(pushCampaigns.id, campaignId),
          or(eq(pushCampaigns.status, 'draft'), eq(pushCampaigns.status, 'scheduled'))
        )
      )
      .returning();

    if (claimed.length === 0) {
      return errorResponse(409, 'Campaign cannot be dispatched in its current status.');
    }

    const finished = await executePushCampaign(ctx.db, campaignId, { env: ctx.env });
    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.push_campaign_sent_now',
      module: 'notifications',
      targetType: 'push_campaign',
      targetId: campaignId,
      details: {
        status: finished?.status,
        acceptedCount: finished?.acceptedCount,
        failedCount: finished?.failedCount,
        invalidTokenCount: finished?.invalidTokenCount,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ ok: true, campaign: finished ? serializeCampaign(finished) : null });
  });

  // 10. Cancel a scheduled or draft campaign
  router.post('/api/studio/push/campaigns/:campaignId/cancel', async (ctx: WorkerContext) => {
    const campaignId = Number(ctx.params.campaignId);
    const rows = await ctx.db
      .select()
      .from(pushCampaigns)
      .where(eq(pushCampaigns.id, campaignId))
      .limit(1);
    const existing = rows[0];
    if (!existing) return errorResponse(404, 'Campaign not found.');

    const permFail = await requireAppAccess(ctx, existing.appId, 'apps.manage');
    if (permFail) return permFail;

    const updated = await ctx.db
      .update(pushCampaigns)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(
        and(
          eq(pushCampaigns.id, campaignId),
          or(eq(pushCampaigns.status, 'draft'), eq(pushCampaigns.status, 'scheduled'))
        )
      )
      .returning();

    if (updated.length === 0) {
      return errorResponse(409, 'Only draft or scheduled campaigns can be cancelled.');
    }

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.push_campaign_cancelled',
      module: 'notifications',
      targetType: 'push_campaign',
      targetId: campaignId,
      details: { title: existing.title },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ ok: true, campaign: serializeCampaign(updated[0]) });
  });

  // 11. Delete draft or cancelled campaign
  router.delete('/api/studio/push/campaigns/:campaignId', async (ctx: WorkerContext) => {
    const campaignId = Number(ctx.params.campaignId);
    const rows = await ctx.db
      .select()
      .from(pushCampaigns)
      .where(eq(pushCampaigns.id, campaignId))
      .limit(1);
    const existing = rows[0];
    if (!existing) return errorResponse(404, 'Campaign not found.');

    const permFail = await requireAppAccess(ctx, existing.appId, 'apps.manage');
    if (permFail) return permFail;

    if (existing.status !== 'draft' && existing.status !== 'cancelled') {
      return errorResponse(409, 'Only draft or cancelled campaigns can be deleted.');
    }

    await ctx.db.delete(pushCampaigns).where(eq(pushCampaigns.id, campaignId));
    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.push_campaign_deleted',
      module: 'notifications',
      targetType: 'push_campaign',
      targetId: campaignId,
      details: {
        title: existing.title,
        status: existing.status,
        targetMode: existing.targetMode,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });
    return jsonResponse({ ok: true, deletedId: campaignId });
  });

  // 12. Admin In-App Notification Inbox list & delete
  router.get('/api/studio/push/inbox', async (ctx: WorkerContext) => {
    const q = queryRecord(ctx);
    const resolved = await resolveAndCheckAppForRead(ctx, q.appId);
    if (!resolved.ok) return resolved.response;
    const { app } = resolved;

    const items = await ctx.db
      .select()
      .from(inAppNotifications)
      .where(eq(inAppNotifications.appId, app.id))
      .orderBy(desc(inAppNotifications.publishedAt), desc(inAppNotifications.id))
      .limit(100);

    return jsonResponse({
      items: items.map((i) => ({
        id: i.id,
        notificationUid: i.notificationUid,
        campaignId: i.campaignId,
        eventId: i.eventId,
        title: i.title,
        body: i.body,
        imageUrl: i.imageUrl,
        category: i.category,
        deepLink: i.deepLink,
        screen: i.screen,
        level: i.level,
        externalUrl: i.externalUrl,
        active: Boolean(i.active),
        priority: i.priority,
        expiresAt: i.expiresAt ? i.expiresAt.toISOString() : null,
        publishedAt: i.publishedAt.toISOString(),
      })),
    });
  });

  router.delete('/api/studio/push/inbox/:notifId', async (ctx: WorkerContext) => {
    const notifId = Number(ctx.params.notifId);
    const rows = await ctx.db
      .select()
      .from(inAppNotifications)
      .where(eq(inAppNotifications.id, notifId))
      .limit(1);
    if (!rows[0]) return errorResponse(404, 'Inbox notification not found.');

    const permFail = await requireAppAccess(ctx, rows[0].appId, 'apps.manage');
    if (permFail) return permFail;

    await ctx.db.delete(inAppNotifications).where(eq(inAppNotifications.id, notifId));
    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.push_inbox_deleted',
      module: 'notifications',
      targetType: 'in_app_notification',
      targetId: notifId,
      details: {
        title: rows[0].title,
        category: rows[0].category,
        campaignId: rows[0].campaignId,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });
    return jsonResponse({ ok: true, deletedId: notifId });
  });

  // 12b. Re-encrypt / rotate stored FCM private keys and device tokens to the current primary PUSH_ENCRYPTION_KEY
  router.post('/api/studio/push/rotate-keys', async (ctx: WorkerContext) => {
    const body = await readJsonBody<{ appId?: number }>(ctx.request);
    const app = await resolveTargetApp(ctx.db, parseAppId(body.appId));
    if (!app) return errorResponse(404, 'Connected app not found.');

    const permFail = await requireAppAccess(ctx, app.id, 'apps.manage');
    if (permFail) return permFail;

    if (!hasPushEncryptionKey(ctx.env)) {
      return errorResponse(
        400,
        'PUSH_ENCRYPTION_KEY is not configured (minimum 16 characters). Configure the key before encrypting or rotating secrets.'
      );
    }

    let reencryptedPrivateKey = false;
    let reencryptedLegacyTokens = 0;
    let reencryptedDevices = 0;
    let skippedAlreadyCurrent = 0;
    let failedCount = 0;

    const nextSettings: Record<string, unknown> = { ...asObj(app.settingsJson) };
    let settingsChanged = false;

    const storedCfg = extractStoredPushFcmConfig(nextSettings);
    if (storedCfg?.privateKey) {
      if (await needsPushReEncryption(storedCfg.privateKey, ctx.env)) {
        const dec = await decryptPushSecret(storedCfg.privateKey, ctx.env);
        if (!dec.ok) {
          failedCount++;
        } else {
          const enc = await encryptPushSecret(dec.value, ctx.env);
          nextSettings.pushFcmConfig = {
            ...asObj(nextSettings.pushFcmConfig),
            privateKey: enc,
            updatedAt: new Date().toISOString(),
          };
          reencryptedPrivateKey = true;
          settingsChanged = true;
        }
      } else {
        skippedAlreadyCurrent++;
      }
    }

    const legacyTokens = extractRegisteredPushTokens(nextSettings);
    if (legacyTokens.length > 0) {
      const updatedLegacy = [];
      for (const entry of legacyTokens) {
        if (await needsPushReEncryption(entry.token, ctx.env)) {
          const dec = await decryptPushSecret(entry.token, ctx.env);
          if (!dec.ok) {
            failedCount++;
            updatedLegacy.push(entry);
          } else {
            const safePreview =
              entry.tokenPreview ||
              (isEncryptedPushSecret(entry.token) ? 'enc:masked' : maskFcmToken(dec.value));
            const enc = await encryptPushSecret(dec.value, ctx.env);
            updatedLegacy.push({ ...entry, token: enc, tokenPreview: safePreview });
            reencryptedLegacyTokens++;
            settingsChanged = true;
          }
        } else {
          skippedAlreadyCurrent++;
          updatedLegacy.push(entry);
        }
      }
      if (reencryptedLegacyTokens > 0) {
        nextSettings.pushDeviceTokens = updatedLegacy;
      }
    }

    if (settingsChanged) {
      await ctx.db
        .update(connectedApps)
        .set({ settingsJson: nextSettings, updatedAt: new Date() })
        .where(eq(connectedApps.id, app.id));
    }

    const deviceRows = await ctx.db
      .select()
      .from(pushDevices)
      .where(eq(pushDevices.appId, app.id));
    for (const dev of deviceRows) {
      if (await needsPushReEncryption(dev.tokenValue, ctx.env)) {
        const dec = await decryptPushSecret(dev.tokenValue, ctx.env);
        if (!dec.ok) {
          failedCount++;
          continue;
        }
        const enc = await encryptPushSecret(dec.value, ctx.env);
        const safePreview =
          dev.tokenPreview ||
          (isEncryptedPushSecret(dev.tokenValue) ? 'enc:masked' : maskFcmToken(dec.value));
        await ctx.db
          .update(pushDevices)
          .set({ tokenValue: enc, tokenPreview: safePreview, updatedAt: new Date() })
          .where(eq(pushDevices.id, dev.id));
        reencryptedDevices++;
      } else {
        skippedAlreadyCurrent++;
      }
    }

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.push_secrets_reencrypted',
      module: 'notifications',
      targetType: 'connected_app',
      targetId: app.id,
      details: {
        reencryptedPrivateKey,
        reencryptedDevices,
        reencryptedLegacyTokens,
        skippedAlreadyCurrent,
        failedCount,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({
      ok: failedCount === 0,
      reencryptedPrivateKey,
      reencryptedDevices,
      reencryptedLegacyTokens,
      skippedAlreadyCurrent,
      failedCount,
    });
  });

  // ── Public SDK Endpoints (Cache-Control: no-store) ─────────────────────────

  // 13. Unregister a device FCM token (logout / uninstall / disable push)
  router.post('/api/v1/sdk/push/unregister', async (ctx: WorkerContext) => {
    const body = await readJsonBody<{
      package_name?: string;
      fcm_token?: string;
      token?: string;
    }>(ctx.request);
    const resolved = await resolveSdkApp(ctx, String(body.package_name || ''));
    if (!resolved.ok) return resolved.response;

    const token = sanitizeText(body.fcm_token || body.token || '', 512);
    if (!token || token.length < 20) {
      return errorResponse(400, 'A valid fcm_token is required.');
    }

    const tokenHash = await hashFcmToken(token);
    await ctx.db
      .update(pushDevices)
      .set({ status: 'unregistered', updatedAt: new Date() })
      .where(and(eq(pushDevices.appId, resolved.app.id), eq(pushDevices.tokenHash, tokenHash)));

    // Keep legacy connectedApps.settingsJson.pushDeviceTokens synchronized on unregister
    const legacyTokens = extractRegisteredPushTokens(resolved.app.settingsJson);
    if (legacyTokens.length > 0) {
      const remainingLegacyTokens: typeof legacyTokens = [];
      let removedLegacyCount = 0;
      for (const entry of legacyTokens) {
        let matches =
          Boolean(entry.tokenHash && entry.tokenHash === tokenHash) || entry.token === token;
        if (!matches) {
          const decrypted = await decryptPushSecret(entry.token, ctx.env);
          if (decrypted.ok && decrypted.value) {
            const entryHash = await hashFcmToken(decrypted.value);
            matches = entryHash === tokenHash;
          }
        }
        if (matches) {
          removedLegacyCount++;
        } else {
          remainingLegacyTokens.push(entry);
        }
      }
      if (removedLegacyCount > 0) {
        const nextSettings = {
          ...asObj(resolved.app.settingsJson),
          pushDeviceTokens: remainingLegacyTokens,
        };
        await ctx.db
          .update(connectedApps)
          .set({ settingsJson: nextSettings, updatedAt: new Date() })
          .where(eq(connectedApps.id, resolved.app.id));
      }
    }

    return noStoreJson({ ok: true, unregistered: true, token_preview: maskFcmToken(token) });
  });

  // 14. Update per-device notification permission & category opt-in preferences
  router.put('/api/v1/sdk/push/preferences', async (ctx: WorkerContext) => {
    const body = await readJsonBody<{
      package_name?: string;
      fcm_token?: string;
      token?: string;
      notifications_granted?: boolean;
      opt_in_system?: boolean;
      opt_in_events?: boolean;
      opt_in_promotions?: boolean;
    }>(ctx.request);
    const resolved = await resolveSdkApp(ctx, String(body.package_name || ''));
    if (!resolved.ok) return resolved.response;

    const token = sanitizeText(body.fcm_token || body.token || '', 512);
    if (!token || token.length < 20) {
      return errorResponse(400, 'A valid fcm_token is required.');
    }
    const tokenHash = await hashFcmToken(token);
    const existing = await ctx.db
      .select()
      .from(pushDevices)
      .where(and(eq(pushDevices.appId, resolved.app.id), eq(pushDevices.tokenHash, tokenHash)))
      .limit(1);

    if (!existing[0]) {
      return errorResponse(404, 'Device token is not registered yet.');
    }

    const updated = await ctx.db
      .update(pushDevices)
      .set({
        notificationsGranted:
          typeof body.notifications_granted === 'boolean'
            ? body.notifications_granted
            : existing[0].notificationsGranted,
        optInSystem:
          typeof body.opt_in_system === 'boolean'
            ? body.opt_in_system
            : existing[0].optInSystem,
        optInEvents:
          typeof body.opt_in_events === 'boolean'
            ? body.opt_in_events
            : existing[0].optInEvents,
        optInPromotions:
          typeof body.opt_in_promotions === 'boolean'
            ? body.opt_in_promotions
            : existing[0].optInPromotions,
        updatedAt: new Date(),
      })
      .where(eq(pushDevices.id, existing[0].id))
      .returning();

    const d = updated[0];
    return noStoreJson({
      ok: true,
      token_preview: d.tokenPreview,
      notifications_granted: d.notificationsGranted,
      opt_in_system: Boolean(d.optInSystem),
      opt_in_events: Boolean(d.optInEvents),
      opt_in_promotions: Boolean(d.optInPromotions),
    });
  });

  // 15. Synced In-Game Notification Inbox (verified player identity for read state; anonymous public read for legacy APKs)
  router.get('/api/v1/sdk/inbox', async (ctx: WorkerContext) => {
    const q = queryRecord(ctx);
    const resolved = await resolveSdkApp(
      ctx,
      String(q.package_name || q.packageName || ''),
      'config:read'
    );
    if (!resolved.ok) return resolved.response;

    const requestedUserId = sanitizeText(String(q.user_id ?? q.external_user_id ?? ''), 120);
    const candidateToken = extractCandidateUserToken(ctx.request);
    let verifiedUserKey: string | null = null;

    if (requestedUserId || candidateToken) {
      if (!requestedUserId || !candidateToken) {
        return errorResponse(
          401,
          'Player inbox read state requires both user_id and a valid X-User-Token.',
          { code: 'USER_TOKEN_REQUIRED' }
        );
      }
      const { secret } = await ensureAppOfferClaimSecret(ctx, resolved.app);
      const valid = await verifySdkUserToken(secret, resolved.app.id, requestedUserId, candidateToken);
      if (!valid) {
        return errorResponse(401, 'Invalid player user token for this user_id.', {
          code: 'INVALID_USER_TOKEN',
        });
      }
      verifiedUserKey = normalizeUserKey(requestedUserId);
    }

    const sinceMs = Number(q.since_ms || 0);
    const nowMs = Date.now();

    const rows = await ctx.db
      .select()
      .from(inAppNotifications)
      .where(and(eq(inAppNotifications.appId, resolved.app.id), eq(inAppNotifications.active, true)))
      .orderBy(desc(inAppNotifications.publishedAt), desc(inAppNotifications.id))
      .limit(100);

    const activeRows = rows.filter((r) => !r.expiresAt || r.expiresAt.getTime() > nowMs);

    const readIds = new Set<number>();
    if (verifiedUserKey) {
      const reads = await ctx.db
        .select()
        .from(inAppNotificationReads)
        .where(eq(inAppNotificationReads.userKey, verifiedUserKey));
      for (const r of reads) readIds.add(r.notificationId);
    }

    const unreadCount = verifiedUserKey
      ? activeRows.filter((r) => !readIds.has(r.id)).length
      : null;
    const filtered =
      Number.isFinite(sinceMs) && sinceMs > 0
        ? activeRows.filter(
            (r) => r.updatedAt.getTime() > sinceMs || r.publishedAt.getTime() > sinceMs
          )
        : activeRows;

    return noStoreJson({
      ok: true,
      server_time_ms: nowMs,
      auth_mode: verifiedUserKey ? 'verified_player' : 'anonymous_public',
      user_key: verifiedUserKey,
      unread_count: unreadCount,
      items: filtered.map((r) => ({
        id: r.id,
        uid: r.notificationUid,
        title: r.title,
        body: r.body,
        image_url: r.imageUrl || null,
        category: r.category,
        deep_link: r.deepLink || null,
        screen: r.screen || null,
        level: r.level ? Number(r.level) : null,
        external_url: r.externalUrl || null,
        priority: r.priority,
        is_read: verifiedUserKey ? readIds.has(r.id) : false,
        published_at_ms: r.publishedAt.getTime(),
        expires_at_ms: r.expiresAt ? r.expiresAt.getTime() : null,
      })),
    });
  });

  // 16. Mark single inbox notification as read (requires verified player X-User-Token)
  router.post('/api/v1/sdk/inbox/read', async (ctx: WorkerContext) => {
    const body = await readJsonBody<{
      package_name?: string;
      user_id?: string;
      external_user_id?: string;
      notification_id?: number;
      notificationId?: number;
    }>(ctx.request);
    const resolved = await resolveSdkApp(ctx, String(body.package_name || ''));
    if (!resolved.ok) return resolved.response;

    const requestedUserId = sanitizeText(String(body.user_id ?? body.external_user_id ?? ''), 120);
    const candidateToken = extractCandidateUserToken(ctx.request);
    if (!requestedUserId || !candidateToken) {
      return errorResponse(
        401,
        'Marking inbox notifications as read requires user_id and a valid X-User-Token.',
        { code: 'USER_TOKEN_REQUIRED' }
      );
    }
    const { secret } = await ensureAppOfferClaimSecret(ctx, resolved.app);
    const valid = await verifySdkUserToken(secret, resolved.app.id, requestedUserId, candidateToken);
    if (!valid) {
      return errorResponse(401, 'Invalid player user token for this user_id.', {
        code: 'INVALID_USER_TOKEN',
      });
    }

    const notifId = Number(body.notification_id ?? body.notificationId);
    if (!Number.isInteger(notifId) || notifId <= 0) {
      return errorResponse(400, 'A valid notification_id is required.');
    }
    const userKey = normalizeUserKey(requestedUserId);

    const exists = await ctx.db
      .select({ id: inAppNotifications.id })
      .from(inAppNotifications)
      .where(and(eq(inAppNotifications.id, notifId), eq(inAppNotifications.appId, resolved.app.id)))
      .limit(1);
    if (!exists[0]) return errorResponse(404, 'Notification not found.');

    const existingRead = await ctx.db
      .select({ id: inAppNotificationReads.id })
      .from(inAppNotificationReads)
      .where(
        and(
          eq(inAppNotificationReads.notificationId, notifId),
          eq(inAppNotificationReads.userKey, userKey)
        )
      )
      .limit(1);
    if (!existingRead[0]) {
      await ctx.db.insert(inAppNotificationReads).values({
        notificationId: notifId,
        userKey,
        readAt: new Date(),
      });
    }

    return noStoreJson({ ok: true, notification_id: notifId, user_key: userKey, is_read: true });
  });

  // 17. Mark all active inbox notifications as read (requires verified player X-User-Token)
  router.post('/api/v1/sdk/inbox/read-all', async (ctx: WorkerContext) => {
    const body = await readJsonBody<{
      package_name?: string;
      user_id?: string;
      external_user_id?: string;
    }>(ctx.request);
    const resolved = await resolveSdkApp(ctx, String(body.package_name || ''));
    if (!resolved.ok) return resolved.response;

    const requestedUserId = sanitizeText(String(body.user_id ?? body.external_user_id ?? ''), 120);
    const candidateToken = extractCandidateUserToken(ctx.request);
    if (!requestedUserId || !candidateToken) {
      return errorResponse(
        401,
        'Marking all inbox notifications as read requires user_id and a valid X-User-Token.',
        { code: 'USER_TOKEN_REQUIRED' }
      );
    }
    const { secret } = await ensureAppOfferClaimSecret(ctx, resolved.app);
    const valid = await verifySdkUserToken(secret, resolved.app.id, requestedUserId, candidateToken);
    if (!valid) {
      return errorResponse(401, 'Invalid player user token for this user_id.', {
        code: 'INVALID_USER_TOKEN',
      });
    }

    const userKey = normalizeUserKey(requestedUserId);
    const activeItems = await ctx.db
      .select({ id: inAppNotifications.id })
      .from(inAppNotifications)
      .where(and(eq(inAppNotifications.appId, resolved.app.id), eq(inAppNotifications.active, true)));

    const existingReads = await ctx.db
      .select({ notificationId: inAppNotificationReads.notificationId })
      .from(inAppNotificationReads)
      .where(eq(inAppNotificationReads.userKey, userKey));
    const readSet = new Set(existingReads.map((r) => r.notificationId));

    const toInsert = activeItems.filter((i) => !readSet.has(i.id));
    const now = new Date();
    for (let i = 0; i < toInsert.length; i += 25) {
      const chunk = toInsert.slice(i, i + 25);
      await ctx.db.insert(inAppNotificationReads).values(
        chunk.map((item) => ({
          notificationId: item.id,
          userKey,
          readAt: now,
        }))
      );
    }

    return noStoreJson({
      ok: true,
      user_key: userKey,
      marked_count: toInsert.length,
      unread_count: 0,
    });
  });
}
