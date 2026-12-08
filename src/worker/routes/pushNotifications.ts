import { and, desc, eq, sql } from 'drizzle-orm';
import { appAnnouncements, appEvents, appUsers, connectedApps, notifications } from '../../db/schema.ts';
import {
  isValidPackageNameFormat,
  normalizePackageName,
  validateFirebaseAppId,
  validateFirebaseProjectId,
  validateFirebaseProjectNumber,
  withAnnouncementMetaEntry,
  withConnectionSettings,
} from '../../lib/packageSync.ts';
import {
  extractPublicPushConfig,
  extractRegisteredPushTokens,
  extractStoredPushFcmConfig,
  parseAndValidateServiceAccountJson,
  sanitizeTopicName,
  sendFcmV1Notification,
  validatePushDispatchInput,
  withUpsertedPushDeviceToken,
  type FcmSendResult,
} from '../../lib/pushNotifications.ts';
import { sanitizeText } from '../../lib/security.ts';
import { writeAuditLog } from '../audit.ts';
import { requireAppAccess } from '../auth.ts';
import { errorResponse, jsonResponse, queryRecord, readJsonBody } from '../http.ts';
import type { WorkerRouter } from '../router.ts';
import type { WorkerContext } from '../types.ts';
import { authenticateSdkRequest, dispatchWebhooksForEvent } from './multiAppAndSdk.ts';

export interface PushHistoryEntry {
  id: number;
  title: string;
  body: string;
  imageUrl: string;
  deepLink: string;
  channelId: string;
  screen: string;
  level: string;
  externalUrl: string;
  payloadMode: 'notification_and_data' | 'data_only';
  announcementId: number | null;
  targetType: 'all_users' | 'topic' | 'token';
  targetValue: string;
  isTest: boolean;
  status: 'delivered' | 'failed';
  stage: string;
  httpStatus: number;
  fcmMessageId: string;
  errorCode: string;
  errorMessage: string;
  sentByEmail: string;
  createdAt: string;
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function formatPushEventRow(row: typeof appEvents.$inferSelect): PushHistoryEntry {
  const payload = asObj(row.payload);
  const rawTargetType = String(payload.targetType || 'all_users');
  const targetType: PushHistoryEntry['targetType'] =
    rawTargetType === 'topic' || rawTargetType === 'token' ? rawTargetType : 'all_users';
  const rawStatus = String(payload.status || (row.severity === 'error' ? 'failed' : 'delivered'));
  const rawMode = String(payload.payloadMode || 'notification_and_data');
  const announcementIdNum = Number(payload.announcementId);
  return {
    id: row.id,
    title: String(payload.title || ''),
    body: String(payload.body || ''),
    imageUrl: String(payload.imageUrl || ''),
    deepLink: String(payload.deepLink || ''),
    channelId: String(payload.channelId || 'candy_mind_match_alerts'),
    screen: String(payload.screen || ''),
    level: String(payload.level || ''),
    externalUrl: String(payload.externalUrl || ''),
    payloadMode: rawMode === 'data_only' ? 'data_only' : 'notification_and_data',
    announcementId:
      Number.isFinite(announcementIdNum) && announcementIdNum > 0 ? announcementIdNum : null,
    targetType,
    targetValue: String(payload.targetValue || ''),
    isTest: Boolean(payload.isTest),
    status: rawStatus === 'delivered' ? 'delivered' : 'failed',
    stage: String(payload.stage || 'fcm'),
    httpStatus: Number(payload.httpStatus || 0),
    fcmMessageId: String(payload.fcmMessageId || ''),
    errorCode: String(payload.errorCode || ''),
    errorMessage: String(payload.errorMessage || ''),
    sentByEmail: String(payload.sentByEmail || ''),
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : new Date(row.createdAt).toISOString(),
  };
}

function formatMaskedRegisteredDevices(settingsJson: unknown) {
  return extractRegisteredPushTokens(settingsJson).map((item) => ({
    token: item.token,
    tokenPreview:
      item.token.length > 22
        ? `${item.token.slice(0, 12)}...${item.token.slice(-6)}`
        : item.token,
    externalUserId: item.externalUserId || '',
    platform: item.platform || 'android',
    appVersion: item.appVersion || '',
    deviceModel: item.deviceModel || '',
    fcmTopic: item.fcmTopic || '',
    notificationsGranted:
      typeof item.notificationsGranted === 'boolean' ? item.notificationsGranted : null,
    trigger: item.trigger || '',
    topics: item.topics || [],
    updatedAt: item.updatedAt,
  }));
}

async function resolveSdkAppForPushRegister(
  ctx: WorkerContext,
  rawPkgHint: string
): Promise<{ ok: true; app: typeof connectedApps.$inferSelect } | { ok: false; response: Response }> {
  const authHeader = ctx.request.headers.get('authorization') || '';
  const hasApiKey = Boolean(
    (ctx.request.headers.get('x-api-key') || '').trim() || authHeader.startsWith('Bearer ')
  );
  const q = queryRecord(ctx);
  const hasAppId = Boolean((ctx.request.headers.get('x-app-id') || q.appId || '').trim());

  if (hasApiKey || hasAppId) {
    return authenticateSdkRequest(ctx, 'events:write', rawPkgHint);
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
      response: errorResponse(
        401,
        'Unauthorized: X-API-Key with X-App-Id or package_name is required.'
      ),
    };
  }
  if (!isValidPackageNameFormat(pkgCandidate)) {
    return {
      ok: false,
      response: errorResponse(
        400,
        'Invalid package_name format. Expected reverse-DNS package like com.company.myapp.'
      ),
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
      response: errorResponse(404, 'No connected application found for this package_name.', {
        code: 'APP_NOT_FOUND',
        package_name: normalizedPkg,
      }),
    };
  }
  ctx.sdkAppId = app.id;
  const settings = asObj(app.settingsJson);
  if (settings.requireSdkKeyForPackageSync) {
    return {
      ok: false,
      response: errorResponse(401, 'Unauthorized: X-API-Key is required for this application.', {
        code: 'API_KEY_REQUIRED',
        package_name: normalizedPkg,
      }),
    };
  }
  if (app.status === 'disconnected') {
    return {
      ok: false,
      response: errorResponse(403, 'Application connection is currently disabled (disconnected).', {
        code: 'APP_DISCONNECTED',
        appUid: app.appUid,
        package_name: normalizedPkg,
      }),
    };
  }
  return { ok: true, app };
}

async function handleAdminPushSend(
  ctx: WorkerContext,
  appId: number,
  forceTestDefaults: boolean
): Promise<Response> {
  const permFail = await requireAppAccess(ctx, appId, 'notifications.send');
  if (permFail) return permFail;

  const appRows = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
  const app = appRows[0];
  if (!app) return errorResponse(404, 'Connected app not found.');

  const rawBody = await readJsonBody<Record<string, unknown>>(ctx.request);
  const storedConfig = extractStoredPushFcmConfig(app.settingsJson);
  const publicConfig = extractPublicPushConfig(app.settingsJson);

  const effectiveInput: Record<string, unknown> = forceTestDefaults
    ? {
        ...rawBody,
        title:
          sanitizeText(String(rawBody.title ?? ''), 100) ||
          sanitizeText(`Test Push · ${app.name}`, 100),
        body:
          sanitizeText(String(rawBody.body ?? rawBody.message ?? rawBody.text ?? ''), 500) ||
          sanitizeText(
            `Firebase FCM HTTP v1 connection verified for ${app.name} (${app.packageName || app.packageOrDomain}).`,
            500
          ),
        targetType:
          rawBody.targetType ??
          rawBody.target_type ??
          (rawBody.token ? 'token' : rawBody.topic ? 'topic' : 'all_users'),
        isTest: true,
      }
    : rawBody;

  const validated = validatePushDispatchInput(effectiveInput, publicConfig.defaultTopic);
  if (!validated.ok) {
    return errorResponse(400, validated.error);
  }

  if (!storedConfig) {
    return errorResponse(
      400,
      'Firebase Service Account JSON is not configured for this app yet. Save your Firebase Service Account JSON before sending push notifications.',
      { code: 'FIREBASE_CREDENTIALS_MISSING' }
    );
  }

  const effectivePkg = app.packageName || app.packageOrDomain;
  const result: FcmSendResult = await sendFcmV1Notification({
    serviceAccount: storedConfig,
    packageName: effectivePkg,
    input: validated.value,
  });

  const deliveryStatus: 'delivered' | 'failed' = result.ok ? 'delivered' : 'failed';
  const providerStatus = result.ok
    ? `fcm_v1:${result.messageId}`
    : `${result.errorCode}: ${result.errorMessage}`.slice(0, 240);
  const now = new Date();

  let createdAnnouncementId: number | null = null;
  if (result.ok && validated.value.alsoPublishAnnouncement) {
    const annActionUrl = validated.value.externalUrl || '';
    const annActionType = annActionUrl
      ? 'URL'
      : validated.value.screen === 'play'
        ? 'PLAY'
        : validated.value.screen === 'levels'
          ? 'LEVELS'
          : 'NONE';
    const annActionTarget = annActionUrl
      ? annActionUrl
      : validated.value.screen === 'play' && validated.value.level
        ? validated.value.level
        : '';

    const insertedAnn = await ctx.db
      .insert(appAnnouncements)
      .values({
        appId: app.id,
        packageName: effectivePkg,
        title: validated.value.title,
        body: validated.value.body,
        active: 1,
        priority: validated.value.channelId === 'candy_mind_match_alerts' ? 50 : 10,
        actionUrl: annActionUrl,
        expiresAt: null,
        createdBy: ctx.adminUser!.id,
      })
      .returning()
      .catch(() => []);

    if (insertedAnn[0]) {
      createdAnnouncementId = insertedAnn[0].id;
      const nextSettings = withAnnouncementMetaEntry(app.settingsJson, insertedAnn[0].id, {
        recordUid: `ann_${insertedAnn[0].id}`,
        badge: validated.value.channelId === 'candy_mind_match_alerts' ? 'ALERT' : 'NEWS',
        ctaText: annActionUrl ? 'Open' : validated.value.screen === 'play' ? 'Play Now' : '',
        actionType: annActionType,
        actionTarget: annActionTarget,
        isPinned: validated.value.channelId === 'candy_mind_match_alerts',
      });
      await ctx.db
        .update(connectedApps)
        .set({ settingsJson: nextSettings, updatedAt: now })
        .where(eq(connectedApps.id, app.id))
        .catch(() => {});
    }
  }

  const [createdNotifRows, createdEventRows] = await Promise.all([
    ctx.db
      .insert(notifications)
      .values({
        appId: app.id,
        title: validated.value.title,
        message: validated.value.body,
        channel: 'push',
        targetType: validated.value.targetType === 'all_users' ? 'app' : validated.value.targetType,
        status: deliveryStatus,
        deliveryProviderStatus: providerStatus,
        sentAt: result.ok ? now : null,
        createdBy: ctx.adminUser!.id,
      })
      .returning(),
    ctx.db
      .insert(appEvents)
      .values({
        appId: app.id,
        eventType: 'push_notification',
        eventName: validated.value.isTest ? 'push.test_dispatched' : 'push.dispatched',
        severity: result.ok ? 'info' : 'error',
        payload: {
          title: validated.value.title,
          body: validated.value.body,
          imageUrl: validated.value.imageUrl || '',
          deepLink: validated.value.deepLink || '',
          channelId: validated.value.channelId || 'candy_mind_match_alerts',
          screen: validated.value.screen || '',
          level: validated.value.level || '',
          externalUrl: validated.value.externalUrl || '',
          payloadMode: validated.value.payloadMode || 'notification_and_data',
          announcementId: createdAnnouncementId,
          targetType: validated.value.targetType,
          targetValue: validated.value.resolvedTargetValue,
          isTest: Boolean(validated.value.isTest),
          status: deliveryStatus,
          stage: result.stage,
          httpStatus: result.httpStatus,
          fcmMessageId: result.messageId,
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
          sentByEmail: ctx.adminUser!.email,
        },
      })
      .returning(),
  ]);

  await writeAuditLog(ctx.db, {
    actorId: ctx.adminUser!.id,
    actorEmail: ctx.adminUser!.email,
    action: validated.value.isTest ? 'app.push_test_sent' : 'app.push_sent',
    module: 'notifications',
    targetType: 'connected_app',
    targetId: app.id,
    details: {
      package_name: effectivePkg,
      channelId: validated.value.channelId,
      screen: validated.value.screen || undefined,
      level: validated.value.level || undefined,
      targetType: validated.value.targetType,
      targetValue:
        validated.value.targetType === 'token'
          ? `${validated.value.resolvedTargetValue.slice(0, 10)}...`
          : validated.value.resolvedTargetValue,
      isTest: Boolean(validated.value.isTest),
      announcementId: createdAnnouncementId ?? undefined,
      status: deliveryStatus,
      httpStatus: result.httpStatus,
      fcmMessageId: result.messageId || undefined,
      errorCode: result.errorCode || undefined,
    },
    status: result.ok ? 'success' : 'failure',
    ipAddress: ctx.clientIp,
    userAgent: ctx.userAgent,
  });

  if (result.ok) {
    await dispatchWebhooksForEvent(
      ctx,
      app.id,
      'app.push_notification_sent',
      {
        package_name: effectivePkg,
        title: validated.value.title,
        channel_id: validated.value.channelId,
        screen: validated.value.screen || '',
        level: validated.value.level || '',
        targetType: validated.value.targetType,
        targetValue:
          validated.value.targetType === 'token'
            ? `${validated.value.resolvedTargetValue.slice(0, 10)}...`
            : validated.value.resolvedTargetValue,
        fcmMessageId: result.messageId,
      },
      app.appUid
    );
  }

  return jsonResponse({
    ok: result.ok,
    status: deliveryStatus,
    result,
    announcementId: createdAnnouncementId,
    notification: createdNotifRows[0] ?? null,
    historyEntry: createdEventRows[0] ? formatPushEventRow(createdEventRows[0]) : null,
  });
}

export function registerPushNotificationRoutes(router: WorkerRouter): void {
  // 1. Get app Firebase Push / FCM v1 configuration status (secrets redacted)
  router.get('/api/apps/:id/push/config', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const appRows = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    return jsonResponse({
      config: extractPublicPushConfig(app.settingsJson),
      registeredDevices: formatMaskedRegisteredDevices(app.settingsJson),
    });
  });

  // 2. Save or update Firebase Service Account JSON & default FCM topic for this app
  router.put('/api/apps/:id/push/config', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const appRows = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const body = await readJsonBody<{
      action?: string;
      serviceAccountJson?: unknown;
      service_account_json?: unknown;
      defaultTopic?: string;
      default_topic?: string;
      firebaseProjectId?: string;
      firebase_project_id?: string;
      firebaseProjectNumber?: string;
      firebase_project_number?: string;
      firebaseAppId?: string;
      firebase_app_id?: string;
    }>(ctx.request);

    const currentSettings = { ...asObj(app.settingsJson) };
    const defaultTopicRaw = body.defaultTopic ?? body.default_topic;
    const fbProjIdInput = body.firebaseProjectId ?? body.firebase_project_id;
    const fbProjNumInput = body.firebaseProjectNumber ?? body.firebase_project_number;
    const fbAppInput = body.firebaseAppId ?? body.firebase_app_id;

    let validatedFbProjId: string | undefined;
    if (fbProjIdInput !== undefined && String(fbProjIdInput).trim() !== '') {
      const fbProjCheck = validateFirebaseProjectId(fbProjIdInput);
      if (fbProjCheck.error) {
        return errorResponse(400, fbProjCheck.error);
      }
      validatedFbProjId = fbProjCheck.value;
    }

    let validatedFbProjNum: string | undefined;
    if (fbProjNumInput !== undefined && String(fbProjNumInput).trim() !== '') {
      const fbNumCheck = validateFirebaseProjectNumber(fbProjNumInput);
      if (fbNumCheck.error) {
        return errorResponse(400, fbNumCheck.error);
      }
      validatedFbProjNum = fbNumCheck.value;
    }

    let validatedFbAppId: string | undefined;
    if (fbAppInput !== undefined && String(fbAppInput).trim() !== '') {
      const fbCheck = validateFirebaseAppId(fbAppInput);
      if (fbCheck.error) {
        return errorResponse(400, fbCheck.error);
      }
      validatedFbAppId = fbCheck.value;
    }

    if (body.action === 'clear') {
      delete currentSettings.pushFcmConfig;
      const updated = await ctx.db
        .update(connectedApps)
        .set({
          settingsJson: currentSettings,
          updatedAt: new Date(),
        })
        .where(eq(connectedApps.id, appId))
        .returning();

      await writeAuditLog(ctx.db, {
        actorId: ctx.adminUser!.id,
        actorEmail: ctx.adminUser!.email,
        action: 'app.push_config_cleared',
        module: 'apps',
        targetType: 'connected_app',
        targetId: appId,
        details: { package_name: app.packageName || app.packageOrDomain },
        ipAddress: ctx.clientIp,
        userAgent: ctx.userAgent,
      });

      return jsonResponse({
        ok: true,
        config: extractPublicPushConfig(updated[0].settingsJson),
        registeredDevices: formatMaskedRegisteredDevices(updated[0].settingsJson),
      });
    }

    const saInput = body.serviceAccountJson ?? body.service_account_json;
    let nextSettings: Record<string, unknown>;

    if (saInput !== undefined && String(typeof saInput === 'string' ? saInput.trim() : 'obj') !== '') {
      const parsed = parseAndValidateServiceAccountJson(saInput, defaultTopicRaw);
      if (!parsed.ok) {
        return errorResponse(400, parsed.error);
      }
      const existingPub = extractPublicPushConfig(currentSettings);
      const nextDefaultTopic = sanitizeTopicName(
        defaultTopicRaw ?? existingPub.defaultTopic,
        'all_users'
      );
      nextSettings = withConnectionSettings(
        {
          ...currentSettings,
          pushFcmConfig: {
            ...parsed.config,
            defaultTopic: nextDefaultTopic,
          },
        },
        {
          connectionConfig: {
            firebase_project_id: parsed.config.projectId,
            firebase_project_number: validatedFbProjNum,
            firebase_app_id: validatedFbAppId,
          },
        }
      );
    } else {
      // Update defaultTopic / firebase metadata without overwriting stored private key
      const existingStored = extractStoredPushFcmConfig(currentSettings);
      const nextDefaultTopic = sanitizeTopicName(
        defaultTopicRaw ?? existingStored?.defaultTopic,
        'all_users'
      );
      if (existingStored) {
        nextSettings = {
          ...currentSettings,
          pushFcmConfig: {
            ...existingStored,
            defaultTopic: nextDefaultTopic,
            updatedAt: new Date().toISOString(),
          },
        };
      } else {
        nextSettings = {
          ...currentSettings,
          pushFcmConfig: {
            ...asObj(currentSettings.pushFcmConfig),
            defaultTopic: nextDefaultTopic,
          },
        };
      }
      if (validatedFbProjId || validatedFbProjNum || validatedFbAppId) {
        nextSettings = withConnectionSettings(nextSettings, {
          connectionConfig: {
            firebase_project_id: validatedFbProjId,
            firebase_project_number: validatedFbProjNum,
            firebase_app_id: validatedFbAppId,
          },
        });
      }
    }

    const updated = await ctx.db
      .update(connectedApps)
      .set({
        settingsJson: nextSettings,
        updatedAt: new Date(),
      })
      .where(eq(connectedApps.id, appId))
      .returning();

    const publicCfg = extractPublicPushConfig(updated[0].settingsJson);
    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'app.push_config_updated',
      module: 'apps',
      targetType: 'connected_app',
      targetId: appId,
      details: {
        package_name: app.packageName || app.packageOrDomain,
        configured: publicCfg.configured,
        projectId: publicCfg.projectId,
        defaultTopic: publicCfg.defaultTopic,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({
      ok: true,
      config: publicCfg,
      registeredDevices: formatMaskedRegisteredDevices(updated[0].settingsJson),
    });
  });

  // 3. Get app push notification delivery history
  router.get('/api/apps/:id/push/history', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const rows = await ctx.db
      .select()
      .from(appEvents)
      .where(and(eq(appEvents.appId, appId), eq(appEvents.eventType, 'push_notification')))
      .orderBy(desc(appEvents.createdAt), desc(appEvents.id))
      .limit(50);

    return jsonResponse({
      history: rows.map(formatPushEventRow),
    });
  });

  // 4. Send Push Notification via Firebase FCM HTTP v1
  router.post('/api/apps/:id/push/send', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    return handleAdminPushSend(ctx, appId, false);
  });

  // 5. Send Test Push Notification using saved Firebase credentials
  router.post('/api/apps/:id/push/test', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    return handleAdminPushSend(ctx, appId, true);
  });

  // 6. SDK Device FCM Token Registration Endpoint (optional Android SDK sync)
  router.post('/api/v1/sdk/push/register', async (ctx: WorkerContext) => {
    const body = await readJsonBody<{
      package_name?: string;
      packageName?: string;
      fcm_token?: string;
      fcmToken?: string;
      token?: string;
      fcm_topic?: string;
      fcmTopic?: string;
      notifications_granted?: boolean;
      notificationsGranted?: boolean;
      trigger?: string;
      external_user_id?: string;
      externalUserId?: string;
      user_id?: string;
      platform?: string;
      app_version?: string;
      version_name?: string;
      device_model?: string;
      topics?: string[];
    }>(ctx.request);

    const rawPkg = sanitizeText(body.package_name || body.packageName || '', 180);
    const resolved = await resolveSdkAppForPushRegister(ctx, rawPkg);
    if (!resolved.ok) return resolved.response;
    const { app } = resolved;

    const token = sanitizeText(body.fcm_token || body.fcmToken || body.token || '', 500);
    if (!token || token.length < 20 || /\s/.test(token)) {
      return errorResponse(400, 'A valid fcm_token is required.');
    }

    const externalUserId = sanitizeText(
      body.external_user_id || body.externalUserId || body.user_id || '',
      120
    );
    const appVersion = sanitizeText(body.app_version || body.version_name || '', 40);
    const deviceModel = sanitizeText(body.device_model || '', 80);
    const platform = sanitizeText(body.platform || app.platform || 'android', 30);
    const fcmTopic = sanitizeTopicName(body.fcm_topic ?? body.fcmTopic, '');
    const rawGranted = body.notifications_granted ?? body.notificationsGranted;
    const notificationsGranted = typeof rawGranted === 'boolean' ? rawGranted : undefined;
    const trigger = sanitizeText(body.trigger || 'push_register', 80);
    const topics = Array.isArray(body.topics)
      ? body.topics.map((t) => sanitizeTopicName(t, '')).filter(Boolean).slice(0, 12)
      : fcmTopic
        ? [fcmTopic]
        : undefined;

    const nowIso = new Date().toISOString();
    const nextSettings = withUpsertedPushDeviceToken(app.settingsJson, {
      token,
      externalUserId: externalUserId || undefined,
      platform,
      appVersion: appVersion || undefined,
      deviceModel: deviceModel || undefined,
      fcmTopic: fcmTopic || undefined,
      notificationsGranted,
      trigger,
      topics,
      updatedAt: nowIso,
    });

    await ctx.db
      .update(connectedApps)
      .set({
        settingsJson: nextSettings,
        updatedAt: new Date(),
      })
      .where(eq(connectedApps.id, app.id));

    if (externalUserId) {
      const existingUsers = await ctx.db
        .select()
        .from(appUsers)
        .where(and(eq(appUsers.appId, app.id), eq(appUsers.externalUserId, externalUserId)))
        .limit(1);
      if (existingUsers[0]) {
        await ctx.db
          .update(appUsers)
          .set({
            metadata: {
              ...asObj(existingUsers[0].metadata),
              fcmToken: token,
              fcmTopic: fcmTopic || 'all_users',
              notificationsGranted,
              fcmUpdatedAt: nowIso,
            },
            updatedAt: new Date(),
          })
          .where(eq(appUsers.id, existingUsers[0].id))
          .catch(() => {});
      }
    }

    const publicCfg = extractPublicPushConfig(nextSettings);
    return jsonResponse({
      ok: true,
      registered: true,
      package_name: app.packageName || app.packageOrDomain,
      default_topic: publicCfg.defaultTopic,
      registered_devices_count: publicCfg.registeredDevicesCount,
    });
  });
}
