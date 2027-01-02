import { and, desc, eq, sql } from 'drizzle-orm';
import {
  appAnnouncements,
  appCollections,
  appEvents,
  appHeartbeats,
  appModules,
  appProducts,
  appReleases,
  appRemoteConfigs,
  connectedApps,
  featureFlags,
  pushDevices,
} from '../../db/schema.ts';
import { ensureSystemSeeded } from '../../db/seed.ts';
import {
  buildBackendNamespace,
  generateCollectionMigrationSql,
  inspectAppSpecification,
} from '../../lib/appDiscovery.ts';
import {
  extractAppBranding,
  formatBrandingForSdk,
  withAppBrandingSettings,
} from '../../lib/appBranding.ts';
import { extractDailyRewardsConfig } from '../../lib/dailyRewards.ts';
import { extractEconomyConfig, sanitizeEconomyPatch } from '../../lib/economyConfig.ts';
import {
  extractPublicPushConfig,
  extractRegisteredPushTokens,
  sanitizeTopicName,
  withUpsertedPushDeviceToken,
} from '../../lib/pushNotifications.ts';
import { isSdkUserTokenFormat, verifySdkUserToken } from '../../lib/offerAuth.ts';
import { encryptPushSecret } from '../../lib/pushCrypto.ts';
import { hashFcmToken, maskFcmToken } from '../../lib/pushSystem.ts';
import {
  CANDY_MIND_MATCH_DEFAULTS,
  CANDY_MIND_MATCH_PACKAGE,
  DEDICATED_AD_CONTROL_KEY_SET,
  buildCandyMindMatchSyncedSettings,
  deriveAppNameFromPackage,
  extractAdControls,
  extractAnnouncementMetaMap,
  extractAppBannersConfig,
  extractAppLinksConfig,
  extractAppPrivacyPolicyConfig,
  extractAppShareConfig,
  extractAppVersionCode,
  extractConnectionConfig,
  extractGameFeatureFlags,
  extractHeartbeatDeviceInfo,
  extractMaintenanceDetailsConfig,
  extractVersionGateExtraConfig,
  isValidPackageNameFormat,
  normalizeBannerActionType,
  normalizePackageName,
  parseFlexibleTimestampMs,
  parseVersionCode,
  removeAnnouncementMetaEntry,
  resolveSafeForceUpdate,
  sanitizeAdControlsPatch,
  sanitizeHttpsUrl,
  sanitizeRemoteBanner,
  sanitizeRemoteFlags,
  toActiveBinary,
  validateAndSanitizeBannersPatch,
  validateAndSanitizeLinksPatch,
  validateAndSanitizePrivacyPolicyPatch,
  validateAndSanitizeSharePatch,
  validateFirebaseAppId,
  validateFirebaseProjectId,
  validateFirebaseProjectNumber,
  validateFirebaseStorageBucket,
  validateHttpsUrlInput,
  withAdControlsSettings,
  withAnnouncementMetaEntry,
  withConnectionSettings,
  withFirebaseSettings,
  type AnnouncementExtraMeta,
  type GameFeatureFlagsConfig,
  type RemoteFlagScalar,
} from '../../lib/packageSync.ts';
import { formatProductForSdk, type ProductRowLike } from '../../lib/products.ts';
import { generateSessionToken, generateUid, sanitizeText } from '../../lib/security.ts';
import { slugify } from '../../lib/validation.ts';
import { writeAuditLog } from '../audit.ts';
import { requireAppAccess } from '../auth.ts';
import { errorResponse, jsonResponse, queryRecord, readJsonBody } from '../http.ts';
import type { WorkerRouter } from '../router.ts';
import type { WorkerContext } from '../types.ts';
import {
  authenticateSdkRequest,
  dispatchWebhooksForEvent,
  ensureAppOfferClaimSecret,
  VALID_PLATFORMS,
} from './multiAppAndSdk.ts';

export function formatAnnouncementRow(
  row: typeof appAnnouncements.$inferSelect,
  fallbackPackageName = '',
  extraMetaMap?: Record<string, AnnouncementExtraMeta>
) {
  const meta = extraMetaMap?.[String(row.id)];
  const rawActionUrl = row.actionUrl || '';
  const safeActionUrl = sanitizeHttpsUrl(rawActionUrl) || (rawActionUrl.startsWith('https://') ? rawActionUrl : '');
  const actionType =
    meta?.actionType ?? (safeActionUrl ? 'URL' : 'NONE');
  const actionTarget =
    actionType === 'URL'
      ? sanitizeHttpsUrl(meta?.actionTarget || safeActionUrl)
      : meta?.actionTarget || '';

  return {
    id: row.id,
    record_uid: meta?.recordUid || `ann_${row.id}`,
    appId: row.appId,
    package_name: row.packageName || fallbackPackageName,
    title: row.title,
    body: row.body,
    message: row.body,
    active: row.active === 1 ? 1 : 0,
    is_active: row.active === 1,
    priority: row.priority,
    badge: meta?.badge || '',
    ctaText: meta?.ctaText || '',
    cta_text: meta?.ctaText || '',
    actionType,
    action_type: actionType,
    actionTarget,
    action_target: actionTarget,
    action_url: actionType === 'URL' ? actionTarget || safeActionUrl : safeActionUrl,
    isPinned: Boolean(meta?.isPinned),
    is_pinned: Boolean(meta?.isPinned),
    expires_at: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    created_at: new Date(row.createdAt).toISOString(),
    updated_at: new Date(row.updatedAt).toISOString(),
    updated_at_ms: new Date(row.updatedAt).getTime(),
  };
}

export function buildRemoteConfigPayload(params: {
  app: typeof connectedApps.$inferSelect;
  remoteConfig: typeof appRemoteConfigs.$inferSelect | null;
  flags: Array<{
    key: string;
    isEnabled: boolean;
    rolloutPercentage: number;
    appId: number | null;
  }>;
  latestRelease?: typeof appReleases.$inferSelect | null;
  origin?: string;
}) {
  const { app, remoteConfig, flags, latestRelease, origin } = params;
  const canonicalPkg = app.packageName || app.packageOrDomain || '';

  const structuredFlags: Record<
    string,
    { enabled: boolean; rollout_percentage: number; scoped: boolean }
  > = {};
  const scalarFlags: Record<string, RemoteFlagScalar> = {};

  for (const f of flags) {
    const publicKey = f.appId ? f.key.replace(new RegExp(`@app${f.appId}$`), '') : f.key;
    if (!(publicKey in structuredFlags) || f.appId === app.id) {
      structuredFlags[publicKey] = {
        enabled: f.isEnabled,
        rollout_percentage: f.rolloutPercentage,
        scoped: f.appId !== null,
      };
      scalarFlags[publicKey] = f.isEnabled;
    }
  }

  const adControls = extractAdControls(app.settingsJson, {
    adsEnabled: app.adsEnabled,
    admobAppId: app.admobAppId,
    flagsJson: remoteConfig?.flagsJson,
    packageName: canonicalPkg,
  });

  const pubMatch = /^ca-app-(pub-\d+)~/.exec((adControls.admob_app_id || '').trim());
  const publisherId =
    pubMatch?.[1] ||
    (normalizePackageName(canonicalPkg) === CANDY_MIND_MATCH_PACKAGE
      ? CANDY_MIND_MATCH_DEFAULTS.publisherId
      : '');

  const customFlags = sanitizeRemoteFlags(remoteConfig?.flagsJson);
  const gameFlags = extractGameFeatureFlags(app.settingsJson, adControls, customFlags, flags);
  Object.assign(scalarFlags, gameFlags);
  for (const [k, v] of Object.entries(customFlags)) {
    scalarFlags[k] = v;
  }
  Object.assign(scalarFlags, adControls);

  const booleanFeatureFlags: Record<string, boolean> = { ...gameFlags };
  for (const [k, meta] of Object.entries(structuredFlags)) {
    booleanFeatureFlags[k] = meta.enabled;
  }
  for (const [k, val] of Object.entries(customFlags)) {
    if (typeof val === 'boolean') {
      booleanFeatureFlags[k] = val;
    }
  }

  const banner = sanitizeRemoteBanner(remoteConfig?.bannerJson);
  const banners = extractAppBannersConfig(app.settingsJson, banner);
  const links = extractAppLinksConfig(app.settingsJson, canonicalPkg);
  const share = extractAppShareConfig(app.settingsJson, canonicalPkg);
  const privacyPolicy = extractAppPrivacyPolicyConfig(app.settingsJson, canonicalPkg);
  const maintDetails = extractMaintenanceDetailsConfig(app.settingsJson);
  const vgExtra = extractVersionGateExtraConfig(app.settingsJson, canonicalPkg);

  const maintenance = Boolean(app.status === 'maintenance' || remoteConfig?.maintenance);
  const killSwitch = Boolean(remoteConfig?.killSwitch || app.status === 'disconnected');
  const maintenanceMessage =
    remoteConfig?.maintenanceMessage ||
    app.maintenanceMessage ||
    'Scheduled maintenance is in progress.';
  const requireSdkKey = Boolean(
    (app.settingsJson as Record<string, unknown> | undefined)?.requireSdkKeyForPackageSync
  );

  const conn = extractConnectionConfig(app.settingsJson, {
    integrationMode: app.integrationMode,
    backendBaseUrl: app.backendBaseUrl,
  });
  const versionCode = extractAppVersionCode(app.settingsJson);
  const updatedAtMs = Math.max(
    new Date(app.updatedAt).getTime(),
    remoteConfig ? new Date(remoteConfig.updatedAt).getTime() : 0
  );

  const useReleaseGate = Boolean(
    latestRelease &&
      new Date(latestRelease.createdAt).getTime() >= new Date(app.updatedAt).getTime()
  );

  const latestVersionCode = versionCode;
  const rawMinCode = vgExtra.min_supported_version_code ?? Math.min(latestVersionCode, 11);
  const minSupportedVersionCode = Math.max(1, Math.min(rawMinCode, latestVersionCode));
  const resolvedStoreUrl = sanitizeHttpsUrl(vgExtra.storeUrl || links.play_store_url);
  const rawForceUpdate = Boolean(useReleaseGate ? latestRelease!.forceUpdate : app.forceUpdate);
  const safeForceUpdate = resolveSafeForceUpdate(rawForceUpdate, resolvedStoreUrl);

  return {
    appId: app.id,
    package_name: canonicalPkg,
    app_uid: app.appUid,
    app_name: app.name,
    platform: app.platform,
    status: app.status,
    maintenance,
    kill_switch: killSwitch,
    maintenance_message: maintenanceMessage,
    maintenance_title: maintDetails.title,
    retry_after_seconds: maintDetails.retry_after_seconds,
    maintenance_details: {
      is_maintenance: maintenance,
      title: maintDetails.title,
      message: maintenanceMessage,
      retryAfterSeconds: maintDetails.retry_after_seconds,
    },
    require_sdk_key: requireSdkKey,
    version_gate: {
      current_version: useReleaseGate ? latestRelease!.version : app.currentVersion,
      version_code: versionCode,
      latest_version_code: latestVersionCode,
      min_supported_version: useReleaseGate
        ? latestRelease!.minSupportedVersion
        : app.minSupportedVersion,
      min_supported_version_code: minSupportedVersionCode,
      force_update: safeForceUpdate,
      updateTitle: vgExtra.updateTitle,
      updateMessage: vgExtra.updateMessage,
      storeUrl: resolvedStoreUrl,
    },
    banner,
    banners,
    ads: {
      enabled: adControls.ads_enabled,
      publisher_id: publisherId,
      ...adControls,
    },
    adConfig: {
      adsEnabled: adControls.ads_enabled,
      bannerAdsEnabled: adControls.banner_ads_enabled,
      interstitialAdsEnabled: adControls.interstitial_ads_enabled,
      rewardedAdsEnabled: adControls.rewarded_ads_enabled,
      network: 'admob',
      useTestAds: Boolean(adControls.use_test_ads),
      admobAppId: adControls.admob_app_id,
      bannerAdUnitId: adControls.banner_ad_unit_id,
      interstitialAdUnitId: adControls.interstitial_ad_unit_id,
      rewardedAdUnitId: adControls.rewarded_ad_unit_id,
      interstitialInterval: adControls.interstitial_interval,
      periodicAdIntervalSeconds: adControls.periodic_ad_interval_seconds,
      adOnThreeStarsEnabled: adControls.ad_on_three_stars_enabled,
      adOnLevelUnlockEnabled: adControls.ad_on_level_unlock_enabled,
      showBannerOnHome: adControls.show_banner_on_home,
      showBannerOnMap: adControls.show_banner_on_map,
      showBannerOnGame: adControls.show_banner_on_game,
    },
    applicationMgmt: {
      appInfo: {
        appName: app.name,
        packageName: canonicalPkg,
        supportEmail: links.support_email,
        privacyPolicyUrl: links.privacy_policy_url,
      },
      versionPolicy: {
        latestVersionCode,
        latestVersionName: useReleaseGate ? latestRelease!.version : app.currentVersion,
        minSupportedVersionCode,
        minSupportedVersionName: useReleaseGate
          ? latestRelease!.minSupportedVersion
          : app.minSupportedVersion,
        forceUpdate: safeForceUpdate,
        updateTitle: vgExtra.updateTitle,
        updateMessage: vgExtra.updateMessage,
        storeUrl: resolvedStoreUrl,
      },
      featureFlags: {
        hintsEnabled: Boolean(booleanFeatureFlags.hints_enabled ?? true),
        shuffleEnabled: Boolean(booleanFeatureFlags.shuffle_enabled ?? true),
        dailyBonusEnabled: Boolean(adControls.daily_bonus_enabled ?? booleanFeatureFlags.daily_bonus_enabled ?? true),
        liveBannersEnabled: Boolean(booleanFeatureFlags.live_banners_enabled ?? true),
        onlinePromptEnabled: Boolean(booleanFeatureFlags.online_prompt_enabled ?? true),
        streakMultiplierEnabled: Boolean(booleanFeatureFlags.streak_multiplier_enabled ?? true),
        earlyFinishAllowed: Boolean(booleanFeatureFlags.early_finish_allowed ?? true),
        shareRewardEnabled: Boolean(booleanFeatureFlags.share_reward_enabled ?? true),
      },
      maintenance: {
        isMaintenance: maintenance,
        title: maintDetails.title,
        message: maintenanceMessage,
        retryAfterSeconds: maintDetails.retry_after_seconds,
      },
    },
    economy: extractEconomyConfig(app.settingsJson),
    links,
    share,
    privacy_policy: privacyPolicy,
    daily_rewards: extractDailyRewardsConfig(app.settingsJson, adControls.daily_bonus_enabled),
    firebase: {
      configured: Boolean(conn.firebase_project_id || conn.firebase_app_id),
      project_id: conn.firebase_project_id,
      app_id: conn.firebase_app_id,
      project_number: conn.firebase_project_number,
      storage_bucket: conn.firebase_storage_bucket,
    },
    connection: {
      auth_mode: conn.auth_mode,
      sync_mode: conn.sync_mode,
      require_sdk_key: conn.require_sdk_key,
    },
    flags: scalarFlags,
    feature_flags: booleanFeatureFlags,
    feature_flags_meta: structuredFlags,
    branding: formatBrandingForSdk(
      { ...app, packageName: canonicalPkg },
      origin
    ),
    updated_at: new Date(updatedAtMs || Date.now()).toISOString(),
  };
}

async function resolveAppByPackageName(
  ctx: WorkerContext,
  rawPkg: string
): Promise<typeof connectedApps.$inferSelect | null> {
  const pkg = normalizePackageName(rawPkg);
  if (!pkg) return null;

  const exactRows = await ctx.db
    .select()
    .from(connectedApps)
    .where(sql`lower(${connectedApps.packageName}) = ${pkg}`)
    .limit(1);
  if (exactRows[0]) return exactRows[0];

  const legacyRows = await ctx.db
    .select()
    .from(connectedApps)
    .where(sql`lower(trim(${connectedApps.packageOrDomain})) = ${pkg}`)
    .limit(1);
  const legacy = legacyRows[0];
  if (!legacy) return null;

  // Auto-backfill legacy package_or_domain -> canonical package_name if not yet set
  if (!legacy.packageName && isValidPackageNameFormat(pkg)) {
    await ctx.db
      .update(connectedApps)
      .set({ packageName: pkg })
      .where(eq(connectedApps.id, legacy.id))
      .catch(() => {});
    return { ...legacy, packageName: pkg };
  }

  return legacy;
}

export async function resolveSdkAppForPackageRead(
  ctx: WorkerContext
): Promise<
  | { ok: true; app: typeof connectedApps.$inferSelect; packageName: string }
  | { ok: false; response: Response }
> {
  await ensureSystemSeeded(ctx.env.DB, ctx.env.GITHUB_DEFAULT_REPO || '');

  const q = queryRecord(ctx);
  const headerPkg = sanitizeText(ctx.request.headers.get('x-package-name') || '', 180);
  const queryPkg = sanitizeText(q.package_name || q.packageName || '', 180);
  const pkgCandidate = headerPkg || queryPkg;
  const authHeader = ctx.request.headers.get('authorization') || '';
  const hasApiKey = Boolean(
    (ctx.request.headers.get('x-api-key') || '').trim() || authHeader.startsWith('Bearer ')
  );
  const hasAppId = Boolean((ctx.request.headers.get('x-app-id') || q.appId || '').trim());

  if (hasApiKey || hasAppId) {
    const auth = await authenticateSdkRequest(ctx, 'config:read', pkgCandidate);
    if (!auth.ok) return auth;
    return {
      ok: true,
      app: auth.app,
      packageName: auth.app.packageName || normalizePackageName(pkgCandidate) || auth.app.packageOrDomain,
    };
  }

  if (!pkgCandidate) {
    return {
      ok: false,
      response: errorResponse(
        400,
        'package_name query parameter or X-Package-Name header is required (e.g. ?package_name=com.company.myapp).'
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

  const app = await resolveAppByPackageName(ctx, pkgCandidate);
  if (!app) {
    return {
      ok: false,
      response: errorResponse(404, 'No connected application found for this package_name.', {
        code: 'APP_NOT_FOUND',
        package_name: normalizePackageName(pkgCandidate),
      }),
    };
  }

  ctx.sdkAppId = app.id;

  const settings = (app.settingsJson || {}) as Record<string, unknown>;
  if (settings.requireSdkKeyForPackageSync) {
    return {
      ok: false,
      response: errorResponse(
        401,
        'Unauthorized: This application requires an X-API-Key (or Authorization: Bearer) header.',
        { code: 'API_KEY_REQUIRED', package_name: app.packageName || normalizePackageName(pkgCandidate) }
      ),
    };
  }

  if (app.status === 'disconnected') {
    return {
      ok: false,
      response: errorResponse(403, 'Application connection is currently disabled (disconnected).', {
        code: 'APP_DISCONNECTED',
        appUid: app.appUid,
        package_name: app.packageName || normalizePackageName(pkgCandidate),
      }),
    };
  }

  return {
    ok: true,
    app,
    packageName: app.packageName || normalizePackageName(pkgCandidate),
  };
}

export function registerPackageSyncRoutes(router: WorkerRouter): void {
  // =========================================================================
  // APP -> ADMIN PANEL: Two-way registration & heartbeat by package_name
  // =========================================================================
  router.post('/api/v1/sdk/heartbeat', async (ctx: WorkerContext) => {
    await ensureSystemSeeded(ctx.env.DB, ctx.env.GITHUB_DEFAULT_REPO || '');

    const body = await readJsonBody<{
      package_name?: string;
      packageName?: string;
      namespace?: string;
      version_name?: string;
      versionName?: string;
      app_version?: string;
      appVersion?: string;
      version_code?: number | string;
      versionCode?: number | string;
      platform?: string;
      last_seen_at?: number | string;
      lastSeenAt?: number | string;
      timestamp_ms?: number | string;
      is_online?: boolean;
      screen?: string;
      trigger?: string;
      event?: string;
      status?: string;
      app_name?: string;
      name?: string;
      firebase_project_id?: string;
      firebaseProjectId?: string;
      firebase_app_id?: string;
      firebaseAppId?: string;
      firebase_project_number?: string;
      firebaseProjectNumber?: string;
      firebase_storage_bucket?: string;
      firebaseStorageBucket?: string;
      device_model?: string;
      deviceModel?: string;
      device?: string;
      device_name?: string;
      os_version?: string;
      osVersion?: string;
      android_version?: string;
      manufacturer?: string;
      fcm_token?: string;
      fcmToken?: string;
      fcm_topic?: string;
      fcmTopic?: string;
      notifications_granted?: boolean;
      notificationsGranted?: boolean;
      external_user_id?: string;
      externalUserId?: string;
      user_id?: string;
      device_id?: string;
      metadata?: Record<string, unknown>;
      payload?: Record<string, unknown>;
    }>(ctx.request);

    const q = queryRecord(ctx);
    const rawPkg =
      sanitizeText(
        body.package_name ||
          body.packageName ||
          ctx.request.headers.get('x-package-name') ||
          q.package_name ||
          q.packageName ||
          '',
        180
      );

    const authHeader = (ctx.request.headers.get('authorization') || '').trim();
    const bearerCandidate = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const hasApiKey = Boolean(
      (ctx.request.headers.get('x-api-key') || '').trim() ||
        (bearerCandidate && !isSdkUserTokenFormat(bearerCandidate))
    );
    const hasAppId = Boolean((ctx.request.headers.get('x-app-id') || q.appId || '').trim());

    let app: typeof connectedApps.$inferSelect | null;
    let authenticatedWithKey = false;
    let registered = false;

    if (hasApiKey || hasAppId) {
      if (rawPkg && !isValidPackageNameFormat(rawPkg)) {
        return errorResponse(
          400,
          'Invalid package_name format. Expected reverse-DNS package like com.company.myapp.'
        );
      }
      const auth = await authenticateSdkRequest(ctx, 'events:write', rawPkg);
      if (!auth.ok) return auth.response;
      app = auth.app;
      authenticatedWithKey = true;
    } else {
      if (!rawPkg) {
        return errorResponse(
          400,
          'package_name is required (e.g. "com.company.myapp").'
        );
      }
      if (!isValidPackageNameFormat(rawPkg)) {
        return errorResponse(
          400,
          'Invalid package_name format. Expected reverse-DNS package like com.company.myapp.'
        );
      }
      app = await resolveAppByPackageName(ctx, rawPkg);

      if (app) {
        const settings = (app.settingsJson || {}) as Record<string, unknown>;
        if (settings.requireSdkKeyForPackageSync) {
          return errorResponse(
            401,
            'Unauthorized: X-API-Key is required for heartbeats on this application.',
            { code: 'API_KEY_REQUIRED', package_name: app.packageName || normalizePackageName(rawPkg) }
          );
        }
        if (app.status === 'disconnected') {
          return errorResponse(403, 'Application connection is currently disabled (disconnected).', {
            code: 'APP_DISCONNECTED',
            appUid: app.appUid,
            package_name: app.packageName || normalizePackageName(rawPkg),
          });
        }
      }
    }

    const versionName = sanitizeText(
      body.version_name ??
        body.versionName ??
        body.app_version ??
        body.appVersion ??
        ctx.request.headers.get('x-app-version-name') ??
        '',
      40
    );
    const rawVerCode = Number(
      body.version_code ?? body.versionCode ?? ctx.request.headers.get('x-app-version-code') ?? 0
    );
    const versionCode = Number.isFinite(rawVerCode) && rawVerCode >= 0 ? Math.floor(rawVerCode) : 0;
    const rawPlatform = sanitizeText(body.platform || app?.platform || 'android', 30).toLowerCase();
    const platform = VALID_PLATFORMS.includes(rawPlatform as (typeof VALID_PLATFORMS)[number])
      ? rawPlatform
      : 'android';
    const lastSeenAtMs = parseFlexibleTimestampMs(
      body.last_seen_at ?? body.lastSeenAt ?? body.timestamp_ms,
      Date.now()
    );
    const lastSeenDate = new Date(lastSeenAtMs);
    const heartbeatStatus =
      body.is_online === false
        ? 'offline'
        : sanitizeText(body.status || 'online', 40) || 'online';
    const heartbeatEvent = sanitizeText(body.event || body.trigger || 'heartbeat', 80) || 'heartbeat';
    const clientNamespace = sanitizeText(
      body.namespace || ctx.request.headers.get('x-aegis-namespace') || '',
      100
    );
    const clientScreen = sanitizeText(body.screen, 80);
    const clientTrigger = sanitizeText(body.trigger, 80);
    const metadataObj =
      body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
        ? body.metadata
        : {};
    const payloadObj =
      body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
        ? body.payload
        : {};

    const normalizedPkg =
      normalizePackageName(rawPkg) ||
      app?.packageName ||
      normalizePackageName(app?.packageOrDomain || '');

    // Auto-register first-time valid Android/client app by package_name safely
    if (!app) {
      const isCandy = normalizedPkg === CANDY_MIND_MATCH_PACKAGE;
      const displayName =
        sanitizeText(body.app_name || body.name || '', 120) ||
        (isCandy ? CANDY_MIND_MATCH_DEFAULTS.appName : deriveAppNameFromPackage(normalizedPkg));
      const baseSlug = slugify(normalizedPkg.replace(/\./g, '-')) || `app-${Date.now()}`;
      const existingSlug = await ctx.db
        .select({ id: connectedApps.id })
        .from(connectedApps)
        .where(eq(connectedApps.slug, baseSlug))
        .limit(1);
      const slug = existingSlug.length > 0 ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;
      const appUid = generateUid('app');
      const webhookSecret = `whsec_${generateSessionToken().slice(0, 32)}`;
      const backendNamespace = isCandy
        ? CANDY_MIND_MATCH_DEFAULTS.namespace
        : buildBackendNamespace(slug, appUid);

      const discovery = inspectAppSpecification({
        name: displayName,
        platform,
        packageOrDomain: normalizedPkg,
        integrationMode: 'aegis_managed',
      });

      const fbProjectRaw =
        body.firebase_project_id ??
        body.firebaseProjectId ??
        (isCandy ? CANDY_MIND_MATCH_DEFAULTS.firebaseProjectId : undefined);
      const fbAppRaw =
        body.firebase_app_id ??
        body.firebaseAppId ??
        (isCandy ? CANDY_MIND_MATCH_DEFAULTS.firebaseAppId : undefined);
      const fbNumRaw =
        body.firebase_project_number ??
        body.firebaseProjectNumber ??
        (isCandy ? CANDY_MIND_MATCH_DEFAULTS.firebaseProjectNumber : undefined);
      const fbBucketRaw = body.firebase_storage_bucket ?? body.firebaseStorageBucket;
      const fbProject = validateFirebaseProjectId(fbProjectRaw);
      const fbApp = validateFirebaseAppId(fbAppRaw);
      const fbNum = validateFirebaseProjectNumber(fbNumRaw);
      const fbBucket = validateFirebaseStorageBucket(fbBucketRaw);
      const baseSettings = withConnectionSettings(
        {
          lastClientVersionName: versionName || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.versionName : '1.0.0'),
          lastClientVersionCode: versionCode || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.versionCode : 1),
        },
        {
          versionCode: parseVersionCode(
            versionCode,
            isCandy ? CANDY_MIND_MATCH_DEFAULTS.versionCode : 1
          ),
          connectionConfig: {
            firebase_project_id: fbProject.error ? undefined : fbProject.value || undefined,
            firebase_app_id: fbApp.error ? undefined : fbApp.value || undefined,
            firebase_project_number: fbNum.error ? undefined : fbNum.value || undefined,
            firebase_storage_bucket: fbBucket.error ? undefined : fbBucket.value || undefined,
          },
        }
      );
      const initialSettings = isCandy
        ? buildCandyMindMatchSyncedSettings(baseSettings, { overrideExistingAdIds: true })
        : baseSettings;

      const insertedApps = await ctx.db
        .insert(connectedApps)
        .values({
          appUid,
          slug,
          name: displayName,
          platform,
          packageName: normalizedPkg,
          packageOrDomain: normalizedPkg,
          description: `Auto-registered via package_name heartbeat (${normalizedPkg}).`,
          status: 'connected',
          currentVersion: versionName || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.versionName : '1.0.0'),
          minSupportedVersion:
            versionName || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.minSupportedVersion : '1.0.0'),
          forceUpdate: false,
          maintenanceMessage: 'Scheduled maintenance is in progress.',
          admobAppId: isCandy ? CANDY_MIND_MATCH_DEFAULTS.admobAppId : '',
          adsEnabled: true,
          webhookSecret,
          healthStatus:
            heartbeatStatus === 'error' || heartbeatStatus === 'degraded' ? 'degraded' : 'healthy',
          lastHeartbeatAt: lastSeenDate,
          backendNamespace,
          integrationMode: 'aegis_managed',
          discoveredCapabilities: discovery as unknown as Record<string, unknown>,
          enabledModules: discovery.recommendedModules,
          syncStatus: 'verified',
          settingsJson: initialSettings,
        })
        .returning();

      app = insertedApps[0];
      registered = true;

      // Provision default announcements collection + remote config record
      for (const col of discovery.proposedCollections.slice(0, 4)) {
        const migrationSql = generateCollectionMigrationSql(backendNamespace, col.slug, col.fields);
        await ctx.db
          .insert(appCollections)
          .values({
            appId: app.id,
            slug: col.slug,
            name: col.name,
            description: col.description,
            fieldsJson: col.fields,
            permissionsJson: { read: 'sdk', write: 'sdk' },
            migrationSql,
          })
          .onConflictDoNothing()
          .catch(() => {});
        await ctx.db
          .insert(appModules)
          .values({
            appId: app.id,
            moduleKey: `col_${col.slug}`,
            name: col.name,
            category: 'collection',
            status: 'active',
            configJson: { collectionSlug: col.slug },
            migrationSql,
            apiEndpoints: [
              { method: 'GET', path: `/api/v1/sdk/data/${col.slug}`, scope: 'data:read' },
              { method: 'POST', path: `/api/v1/sdk/data/${col.slug}`, scope: 'data:write' },
            ],
            uiSchema: { fields: col.fields },
          })
          .onConflictDoNothing()
          .catch(() => {});
      }

      await ctx.db
        .insert(appRemoteConfigs)
        .values({
          appId: app.id,
          packageName: normalizedPkg,
          maintenance: false,
          killSwitch: false,
          maintenanceMessage: app.maintenanceMessage,
          bannerJson: {},
          flagsJson: {},
        })
        .onConflictDoNothing()
        .catch(() => {});
    }

    ctx.sdkAppId = app.id;
    const effectivePkg = normalizedPkg || app.packageName || app.packageOrDomain;

    const fcmToken = sanitizeText(
      metadataObj.fcm_token ??
        metadataObj.fcmToken ??
        body.fcm_token ??
        body.fcmToken ??
        payloadObj.fcm_token ??
        payloadObj.fcmToken ??
        '',
      500
    );
    const hasValidFcmToken = fcmToken.length >= 20 && !/\s/.test(fcmToken);
    const fcmTopic = sanitizeTopicName(
      metadataObj.fcm_topic ??
        metadataObj.fcmTopic ??
        body.fcm_topic ??
        body.fcmTopic ??
        payloadObj.fcm_topic ??
        payloadObj.fcmTopic,
      ''
    );
    const rawNotifGranted =
      metadataObj.notifications_granted ??
      metadataObj.notificationsGranted ??
      body.notifications_granted ??
      body.notificationsGranted ??
      payloadObj.notifications_granted ??
      payloadObj.notificationsGranted;
    const notificationsGranted =
      typeof rawNotifGranted === 'boolean'
        ? rawNotifGranted
        : rawNotifGranted === 'true' || rawNotifGranted === 1
          ? true
          : rawNotifGranted === 'false' || rawNotifGranted === 0
            ? false
            : undefined;
    const extUserId = sanitizeText(
      metadataObj.external_user_id ??
        metadataObj.user_id ??
        metadataObj.device_id ??
        body.external_user_id ??
        body.externalUserId ??
        body.user_id ??
        body.device_id ??
        payloadObj.external_user_id ??
        payloadObj.user_id ??
        payloadObj.device_id ??
        '',
      120
    );
    const headerUserToken = (ctx.request.headers.get('x-user-token') || '').trim();
    const candidateUserToken =
      headerUserToken || (isSdkUserTokenFormat(bearerCandidate) ? bearerCandidate : '');

    // Only persist player/device identity when verified by a valid HMAC player token.
    // Legacy APKs omitting X-User-Token can still send anonymous heartbeats cleanly.
    let verifiedExternalUserId = '';
    if (extUserId && candidateUserToken) {
      const { secret: offerSecret } = await ensureAppOfferClaimSecret(ctx, app);
      const validUserTok = await verifySdkUserToken(
        offerSecret,
        app.id,
        extUserId,
        candidateUserToken
      );
      if (!validUserTok) {
        return errorResponse(401, 'Invalid player user token for external_user_id.', {
          code: 'INVALID_USER_TOKEN',
        });
      }
      verifiedExternalUserId = extUserId;
    }

    const sanitizedMetadata: Record<string, unknown> = {};
    for (const [mk, mv] of Object.entries(metadataObj).slice(0, 30)) {
      const safeKey = mk.trim().slice(0, 64);
      if (!safeKey || safeKey === '__proto__' || safeKey === 'constructor' || safeKey === 'prototype') {
        continue;
      }
      if (
        !verifiedExternalUserId &&
        (safeKey === 'external_user_id' ||
          safeKey === 'externalUserId' ||
          safeKey === 'user_id' ||
          safeKey === 'device_id')
      ) {
        continue;
      }
      if (typeof mv === 'boolean' || (typeof mv === 'number' && Number.isFinite(mv))) {
        sanitizedMetadata[safeKey] = mv;
      } else if (typeof mv === 'string') {
        sanitizedMetadata[safeKey] = sanitizeText(mv, 500);
      }
    }
    const hbTokenHash = hasValidFcmToken ? await hashFcmToken(fcmToken) : '';
    const hbTokenPreview = hasValidFcmToken ? maskFcmToken(fcmToken) : '';
    if (hasValidFcmToken) {
      delete sanitizedMetadata.fcm_token;
      sanitizedMetadata.fcm_token_preview = hbTokenPreview;
      sanitizedMetadata.fcm_token_hash_prefix = hbTokenHash.slice(0, 12);
    }
    if (fcmTopic) sanitizedMetadata.fcm_topic = fcmTopic;
    if (notificationsGranted !== undefined) {
      sanitizedMetadata.notifications_granted = notificationsGranted;
    }

    const topDevice = sanitizeText(
      body.device_model ??
        body.deviceModel ??
        body.device ??
        body.device_name ??
        metadataObj.device_model ??
        metadataObj.deviceModel,
      100
    );
    const topOs = sanitizeText(
      body.os_version ?? body.osVersion ?? body.android_version ?? metadataObj.os_version,
      60
    );
    const topManufacturer = sanitizeText(body.manufacturer ?? metadataObj.manufacturer, 60);
    const mergedPayload: Record<string, unknown> = { ...payloadObj };
    if (!verifiedExternalUserId) {
      delete mergedPayload.external_user_id;
      delete mergedPayload.externalUserId;
      delete mergedPayload.user_id;
      delete mergedPayload.device_id;
    }
    if (Object.keys(sanitizedMetadata).length > 0) {
      mergedPayload.metadata = sanitizedMetadata;
    }
    if (topDevice && !mergedPayload.device_model && !mergedPayload.deviceModel) {
      mergedPayload.device_model = topDevice;
    }
    if (topOs && !mergedPayload.os_version && !mergedPayload.osVersion) {
      mergedPayload.os_version = topOs;
    }
    if (topManufacturer && !mergedPayload.manufacturer) {
      mergedPayload.manufacturer = topManufacturer;
    }
    if (clientNamespace) mergedPayload.namespace = clientNamespace;
    if (clientScreen) mergedPayload.screen = clientScreen;
    if (clientTrigger) mergedPayload.trigger = clientTrigger;
    if (typeof body.is_online === 'boolean') mergedPayload.is_online = body.is_online;
    if (hasValidFcmToken) {
      delete mergedPayload.fcm_token;
      mergedPayload.fcm_token_preview = hbTokenPreview;
      mergedPayload.fcm_token_hash_prefix = hbTokenHash.slice(0, 12);
    }
    if (fcmTopic) mergedPayload.fcm_topic = fcmTopic;
    if (notificationsGranted !== undefined) {
      mergedPayload.notifications_granted = notificationsGranted;
    }
    if (body.firebase_project_id ?? body.firebaseProjectId) {
      mergedPayload.firebase_project_id = sanitizeText(
        body.firebase_project_id ?? body.firebaseProjectId,
        80
      );
    }
    if (body.firebase_app_id ?? body.firebaseAppId) {
      mergedPayload.firebase_app_id = sanitizeText(body.firebase_app_id ?? body.firebaseAppId, 120);
    }
    const cleanUa = sanitizeText(ctx.userAgent, 250);
    const deviceInfo = extractHeartbeatDeviceInfo(mergedPayload, cleanUa);

    const insertedHb = await ctx.db
      .insert(appHeartbeats)
      .values({
        appId: app.id,
        packageName: effectivePkg,
        versionName: versionName || app.currentVersion,
        versionCode,
        platform,
        status: heartbeatStatus,
        event: heartbeatEvent,
        payloadJson: mergedPayload,
        ipAddress: ctx.clientIp,
        userAgent: cleanUa,
        lastSeenAt: lastSeenDate,
      })
      .returning();

    let finalSettings: Record<string, unknown> = {
      ...((app.settingsJson as Record<string, unknown>) || {}),
    };

    if (!registered) {
      finalSettings = {
        ...finalSettings,
        lastClientVersionName: versionName || app.currentVersion,
        lastClientVersionCode: versionCode,
        lastClientPlatform: platform,
        lastClientDeviceModel: deviceInfo.device_model,
        lastClientOsVersion: deviceInfo.os_version,
      };
    }

    if (notificationsGranted !== undefined) {
      finalSettings.lastNotificationsGranted = notificationsGranted;
    }
    if (fcmTopic) {
      finalSettings.lastFcmTopic = fcmTopic;
    }

    if (hasValidFcmToken) {
      const storedHbToken = await encryptPushSecret(fcmToken, ctx.env);
      finalSettings = withUpsertedPushDeviceToken(finalSettings, {
        token: storedHbToken,
        tokenHash: hbTokenHash,
        tokenPreview: hbTokenPreview,
        externalUserId: verifiedExternalUserId || undefined,
        platform,
        appVersion: versionName || app.currentVersion,
        deviceModel: deviceInfo.device_model || undefined,
        fcmTopic: fcmTopic || undefined,
        notificationsGranted,
        trigger: heartbeatEvent,
        topics: fcmTopic ? [fcmTopic] : undefined,
        updatedAt: lastSeenDate.toISOString(),
      });

      const hbVersionCode = parseVersionCode(body.version_code ?? body.versionCode ?? 0) ?? 0;
      const existingHbDev = await ctx.db
        .select()
        .from(pushDevices)
        .where(and(eq(pushDevices.appId, app.id), eq(pushDevices.tokenHash, hbTokenHash)))
        .limit(1)
        .catch(() => []);
      if (existingHbDev[0]) {
        const mergedTopics = Array.from(
          new Set([...(existingHbDev[0].topicsJson || []), ...(fcmTopic ? [fcmTopic] : [])].filter(Boolean))
        ).slice(0, 12);
        await ctx.db
          .update(pushDevices)
          .set({
            tokenValue: storedHbToken,
            tokenPreview: hbTokenPreview,
            externalUserId: verifiedExternalUserId || existingHbDev[0].externalUserId,
            platform: platform || existingHbDev[0].platform,
            appVersion: versionName || existingHbDev[0].appVersion,
            versionCode: hbVersionCode > 0 ? hbVersionCode : existingHbDev[0].versionCode,
            deviceModel: deviceInfo.device_model || existingHbDev[0].deviceModel,
            topicsJson: mergedTopics,
            notificationsGranted:
              notificationsGranted !== undefined
                ? notificationsGranted
                : existingHbDev[0].notificationsGranted,
            status: 'active',
            lastSeenAt: lastSeenDate,
            updatedAt: new Date(),
          })
          .where(eq(pushDevices.id, existingHbDev[0].id))
          .catch(() => {});
      } else {
        await ctx.db
          .insert(pushDevices)
          .values({
            deviceUid: generateUid('pdev'),
            appId: app.id,
            tokenHash: hbTokenHash,
            tokenValue: storedHbToken,
            tokenPreview: hbTokenPreview,
            externalUserId: verifiedExternalUserId || '',
            platform: platform || 'android',
            appVersion: versionName || app.currentVersion || '',
            versionCode: hbVersionCode > 0 ? hbVersionCode : 0,
            deviceModel: deviceInfo.device_model || '',
            topicsJson: fcmTopic ? [fcmTopic] : ['all_users'],
            notificationsGranted: notificationsGranted ?? null,
            optInSystem: true,
            optInEvents: true,
            optInPromotions: true,
            isAdminTestDevice: false,
            status: 'active',
            lastSeenAt: lastSeenDate,
            updatedAt: new Date(),
          })
          .catch(() => {});
      }
    }

    if (!registered || hasValidFcmToken || notificationsGranted !== undefined || fcmTopic) {
      const nextHealth =
        heartbeatStatus === 'error' || heartbeatStatus === 'degraded' || heartbeatStatus === 'critical'
          ? 'degraded'
          : app.status === 'maintenance'
            ? 'degraded'
            : 'healthy';

      await ctx.db
        .update(connectedApps)
        .set({
          packageName: app.packageName || effectivePkg,
          packageOrDomain: app.packageOrDomain || effectivePkg,
          // Only overwrite admin-managed currentVersion when request carries an authenticated API key
          currentVersion: authenticatedWithKey && versionName ? versionName : app.currentVersion,
          lastHeartbeatAt: lastSeenDate,
          healthStatus: nextHealth,
          syncStatus: 'verified',
          settingsJson: finalSettings,
          updatedAt: new Date(),
        })
        .where(eq(connectedApps.id, app.id))
        .catch(() => {});
    }

    await ctx.db
      .insert(appEvents)
      .values({
        appId: app.id,
        eventType: 'heartbeat',
        eventName: heartbeatEvent,
        severity: heartbeatStatus === 'error' || heartbeatStatus === 'critical' ? 'error' : 'info',
        payload: {
          package_name: effectivePkg,
          version_name: versionName || app.currentVersion,
          version_code: versionCode,
          platform,
          status: heartbeatStatus,
          ...mergedPayload,
        },
      })
      .catch(() => {});

    const hb = insertedHb[0];
    const publicPushCfg = extractPublicPushConfig(finalSettings);

    return jsonResponse(
      {
        ok: true,
        registered,
        appUid: app.appUid,
        package_name: effectivePkg,
        heartbeat: {
          id: hb.id,
          appId: hb.appId,
          package_name: hb.packageName,
          namespace: clientNamespace || app.backendNamespace || '',
          version_name: hb.versionName,
          version_code: hb.versionCode,
          platform: hb.platform,
          status: hb.status,
          event: hb.event,
          screen: clientScreen || '',
          trigger: clientTrigger || '',
          is_online: typeof body.is_online === 'boolean' ? body.is_online : hb.status !== 'offline',
          device_model: deviceInfo.device_model,
          os_version: deviceInfo.os_version,
          user_agent: cleanUa,
          last_seen_at: new Date(hb.lastSeenAt).getTime(),
          last_seen_iso: new Date(hb.lastSeenAt).toISOString(),
        },
        fcm: {
          token_saved: hasValidFcmToken,
          fcm_topic: fcmTopic || publicPushCfg.defaultTopic || 'all_users',
          notifications_granted: notificationsGranted ?? null,
          registered_devices_count: extractRegisteredPushTokens(finalSettings).length,
        },
        server_time: Date.now(),
      },
      registered ? 201 : 200
    );
  });

  // =========================================================================
  // ADMIN PANEL -> APP: Announcements filtered by package_name (& active=1)
  // =========================================================================
  router.get('/api/v1/sdk/announcements', async (ctx: WorkerContext) => {
    const resolved = await resolveSdkAppForPackageRead(ctx);
    if (!resolved.ok) return resolved.response;
    const { app, packageName } = resolved;

    const q = queryRecord(ctx);
    const activeParam = q.active;
    const activeFilter =
      activeParam === '1' || activeParam === 'true'
        ? 1
        : activeParam === '0' || activeParam === 'false'
          ? 0
          : null;

    const rows = await ctx.db
      .select()
      .from(appAnnouncements)
      .where(
        activeFilter !== null
          ? and(eq(appAnnouncements.appId, app.id), eq(appAnnouncements.active, activeFilter))
          : eq(appAnnouncements.appId, app.id)
      )
      .orderBy(desc(appAnnouncements.priority), desc(appAnnouncements.createdAt));

    const nowMs = Date.now();
    const filteredRows =
      activeFilter === 1
        ? rows.filter((r) => !r.expiresAt || new Date(r.expiresAt).getTime() > nowMs)
        : rows;

    const annMetaMap = extractAnnouncementMetaMap(app.settingsJson);
    const items = filteredRows.map((row) => formatAnnouncementRow(row, packageName, annMetaMap));

    return jsonResponse({
      ok: true,
      package_name: packageName,
      app_uid: app.appUid,
      active_filter: activeFilter,
      count: items.length,
      announcements: items,
      records: items,
      synced_at: new Date().toISOString(),
    });
  });

  // =========================================================================
  // ADMIN PANEL -> APP: Remote Config & Control Flags by package_name
  // =========================================================================
  router.get('/api/v1/sdk/remote-config', async (ctx: WorkerContext) => {
    const resolved = await resolveSdkAppForPackageRead(ctx);
    if (!resolved.ok) return resolved.response;
    const { app, packageName } = resolved;

    const [remoteRows, flagRows, releaseRows] = await Promise.all([
      ctx.db
        .select()
        .from(appRemoteConfigs)
        .where(eq(appRemoteConfigs.appId, app.id))
        .limit(1),
      ctx.db
        .select({
          key: featureFlags.key,
          isEnabled: featureFlags.isEnabled,
          rolloutPercentage: featureFlags.rolloutPercentage,
          appId: featureFlags.appId,
        })
        .from(featureFlags)
        .where(sql`(${featureFlags.appId} = ${app.id} OR ${featureFlags.appId} IS NULL)`),
      ctx.db
        .select()
        .from(appReleases)
        .where(and(eq(appReleases.appId, app.id), eq(appReleases.status, 'active')))
        .orderBy(desc(appReleases.createdAt))
        .limit(1),
    ]);

    const origin = new URL(ctx.request.url).origin;
    const payload = buildRemoteConfigPayload({
      app: { ...app, packageName: packageName || app.packageName },
      remoteConfig: remoteRows[0] ?? null,
      flags: flagRows,
      latestRelease: releaseRows[0] ?? null,
      origin,
    });

    return jsonResponse(payload);
  });

  // =========================================================================
  // ADMIN PANEL -> APP: Privacy Policy & Combined Bootstrap Snapshot
  // =========================================================================
  router.get('/api/v1/sdk/privacy-policy', async (ctx: WorkerContext) => {
    const resolved = await resolveSdkAppForPackageRead(ctx);
    if (!resolved.ok) return resolved.response;
    const { app, packageName } = resolved;

    const privacyPolicy = extractAppPrivacyPolicyConfig(app.settingsJson, packageName);
    return jsonResponse({
      ok: true,
      package_name: packageName,
      app_uid: app.appUid,
      ...privacyPolicy,
      data: privacyPolicy,
      privacy_policy: privacyPolicy,
      synced_at: new Date().toISOString(),
    });
  });

  router.get('/api/v1/sdk/bootstrap', async (ctx: WorkerContext) => {
    const resolved = await resolveSdkAppForPackageRead(ctx);
    if (!resolved.ok) return resolved.response;
    const { app, packageName } = resolved;
    const nowMs = Date.now();
    const origin = new URL(ctx.request.url).origin;

    const [remoteRows, flagRows, releaseRows, productRows, announcementRows] = await Promise.all([
      ctx.db.select().from(appRemoteConfigs).where(eq(appRemoteConfigs.appId, app.id)).limit(1),
      ctx.db
        .select({
          key: featureFlags.key,
          isEnabled: featureFlags.isEnabled,
          rolloutPercentage: featureFlags.rolloutPercentage,
          appId: featureFlags.appId,
        })
        .from(featureFlags)
        .where(sql`(${featureFlags.appId} = ${app.id} OR ${featureFlags.appId} IS NULL)`),
      ctx.db
        .select()
        .from(appReleases)
        .where(and(eq(appReleases.appId, app.id), eq(appReleases.status, 'active')))
        .orderBy(desc(appReleases.createdAt))
        .limit(1),
      ctx.db
        .select()
        .from(appProducts)
        .where(
          and(
            eq(appProducts.appId, app.id),
            eq(appProducts.status, 'published'),
            sql`${appProducts.deletedAt} IS NULL`
          )
        )
        .orderBy(desc(appProducts.isFeatured), appProducts.sortOrder, desc(appProducts.updatedAt))
        .limit(200),
      ctx.db
        .select()
        .from(appAnnouncements)
        .where(
          and(
            eq(appAnnouncements.appId, app.id),
            eq(appAnnouncements.active, 1),
            sql`(${appAnnouncements.expiresAt} IS NULL OR ${appAnnouncements.expiresAt} > ${nowMs})`
          )
        )
        .orderBy(desc(appAnnouncements.priority), desc(appAnnouncements.createdAt))
        .limit(30),
    ]);

    const appWithPkg = { ...app, packageName: packageName || app.packageName };
    const remoteConfig = buildRemoteConfigPayload({
      app: appWithPkg,
      remoteConfig: remoteRows[0] ?? null,
      flags: flagRows,
      latestRelease: releaseRows[0] ?? null,
      origin,
    });
    const branding = formatBrandingForSdk(appWithPkg, origin);
    const annMetaMap = extractAnnouncementMetaMap(app.settingsJson);
    const announcements = announcementRows.map((a) => formatAnnouncementRow(a, packageName, annMetaMap));
    const products = productRows.map((r) =>
      formatProductForSdk(
        {
          ...r,
          metadata:
            r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
              ? r.metadata
              : {},
          galleryUrls: Array.isArray(r.galleryUrls) ? r.galleryUrls : [],
          isFeatured: Boolean(r.isFeatured),
        } as unknown as ProductRowLike,
        origin,
        packageName,
        nowMs
      )
    );
    const offers = products.filter(
      (p) =>
        p.item_type === 'offer' ||
        p.is_on_sale ||
        (p.duration_hours !== null && p.duration_hours > 0)
    );
    const featuredOffer =
      offers.find((o) => o.is_active && o.is_featured) ?? offers.find((o) => o.is_active) ?? null;

    return jsonResponse({
      ok: true,
      app_uid: app.appUid,
      package_name: packageName,
      remote_config: remoteConfig,
      branding,
      privacy_policy: remoteConfig.privacy_policy,
      announcements,
      store: {
        count: products.length,
        featured_offer_id: featuredOffer ? featuredOffer.id : null,
        products,
        offers,
        packages: products.filter((p) => p.item_type === 'package'),
      },
      synced_at: new Date().toISOString(),
    });
  });

  // =========================================================================
  // ADMIN PANEL CRUD: Announcements, Remote Config, Privacy Policy, Heartbeats
  // =========================================================================
  router.get('/api/apps/:id/announcements', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, appId))
      .limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const rows = await ctx.db
      .select()
      .from(appAnnouncements)
      .where(eq(appAnnouncements.appId, appId))
      .orderBy(desc(appAnnouncements.priority), desc(appAnnouncements.createdAt));

    const pkg = app.packageName || app.packageOrDomain;
    const annMetaMap = extractAnnouncementMetaMap(app.settingsJson);
    return jsonResponse({
      package_name: pkg,
      data: rows.map((r) => formatAnnouncementRow(r, pkg, annMetaMap)),
    });
  });

  router.post('/api/apps/:id/announcements', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, appId))
      .limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const body = await readJsonBody<{
      title?: string;
      body?: string;
      active?: number | boolean | string;
      priority?: number | string;
      action_url?: string;
      actionUrl?: string;
      badge?: string;
      ctaText?: string;
      cta_text?: string;
      actionType?: string;
      action_type?: string;
      actionTarget?: string;
      action_target?: string;
      isPinned?: boolean;
      is_pinned?: boolean;
      expires_at?: string | number | null;
      expiresAt?: string | number | null;
    }>(ctx.request);

    const title = sanitizeText(body.title, 160);
    const msgBody = sanitizeText(body.body, 2000);
    if (!title || !msgBody) {
      return errorResponse(400, 'Announcement title and body are required.');
    }

    const rawUrlCandidate = body.action_url ?? body.actionUrl;
    const actionUrlCheck =
      rawUrlCandidate !== undefined ? validateHttpsUrlInput(rawUrlCandidate, 'Announcement Action URL') : { value: '' };
    if (actionUrlCheck.error) {
      return errorResponse(400, actionUrlCheck.error);
    }

    const actionType = normalizeBannerActionType(
      body.actionType ?? body.action_type,
      actionUrlCheck.value ? 'URL' : 'NONE'
    );
    const rawTarget = sanitizeText(body.actionTarget ?? body.action_target, 600);
    let actionTarget = rawTarget;
    if (actionType === 'URL' && rawTarget) {
      const targetCheck = validateHttpsUrlInput(rawTarget, 'Announcement actionTarget URL');
      if (targetCheck.error) return errorResponse(400, targetCheck.error);
      actionTarget = targetCheck.value;
    }

    const active = toActiveBinary(body.active, 1);
    const rawPriority = Number(body.priority ?? 0);
    const priority = Number.isFinite(rawPriority)
      ? Math.max(-999, Math.min(999, Math.round(rawPriority)))
      : 0;
    const actionUrl = actionUrlCheck.value || (actionType === 'URL' ? actionTarget : '');
    const rawExp = body.expires_at ?? body.expiresAt;
    const expiresAt =
      rawExp !== undefined && rawExp !== null && String(rawExp).trim() !== ''
        ? new Date(parseFlexibleTimestampMs(rawExp))
        : null;

    const pkg = app.packageName || normalizePackageName(app.packageOrDomain) || app.appUid;

    const inserted = await ctx.db
      .insert(appAnnouncements)
      .values({
        appId,
        packageName: pkg,
        title,
        body: msgBody,
        active,
        priority,
        actionUrl,
        expiresAt,
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    const nextSettings = withAnnouncementMetaEntry(app.settingsJson, inserted[0].id, {
      recordUid: `ann_${inserted[0].id}`,
      badge: sanitizeText(body.badge, 40),
      ctaText: sanitizeText(body.ctaText ?? body.cta_text, 40),
      actionType,
      actionTarget: actionType === 'URL' ? actionTarget || actionUrl : actionTarget,
      isPinned: Boolean(body.isPinned ?? body.is_pinned),
    });
    await ctx.db
      .update(connectedApps)
      .set({ settingsJson: nextSettings, updatedAt: new Date() })
      .where(eq(connectedApps.id, appId))
      .catch(() => {});

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.announcement.created',
      module: 'apps',
      targetType: 'app_announcement',
      targetId: inserted[0].id,
      details: { appId, package_name: pkg, title, active, priority },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    const formatted = formatAnnouncementRow(
      inserted[0],
      pkg,
      extractAnnouncementMetaMap(nextSettings)
    );
    if (active === 1) {
      await dispatchWebhooksForEvent(ctx, appId, 'app.announcement_published', formatted, app.appUid);
    }

    return jsonResponse({ announcement: formatted }, 201);
  });

  router.patch('/api/apps/:id/announcements/:annId', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const annId = Number(ctx.params.annId);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const [appRows, existingRows] = await Promise.all([
      ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1),
      ctx.db
        .select()
        .from(appAnnouncements)
        .where(and(eq(appAnnouncements.id, annId), eq(appAnnouncements.appId, appId)))
        .limit(1),
    ]);
    const app = appRows[0];
    const existing = existingRows[0];
    if (!app || !existing) {
      return errorResponse(404, 'Announcement not found for this application.');
    }

    const body = await readJsonBody<{
      title?: string;
      body?: string;
      active?: number | boolean | string;
      priority?: number | string;
      action_url?: string;
      actionUrl?: string;
      badge?: string;
      ctaText?: string;
      cta_text?: string;
      actionType?: string;
      action_type?: string;
      actionTarget?: string;
      action_target?: string;
      isPinned?: boolean;
      is_pinned?: boolean;
      expires_at?: string | number | null;
      expiresAt?: string | number | null;
    }>(ctx.request);

    const existingMetaMap = extractAnnouncementMetaMap(app.settingsJson);
    const prevMeta = existingMetaMap[String(annId)];

    let nextActionUrl = existing.actionUrl;
    if (body.action_url !== undefined || body.actionUrl !== undefined) {
      const check = validateHttpsUrlInput(
        body.action_url ?? body.actionUrl,
        'Announcement Action URL'
      );
      if (check.error) return errorResponse(400, check.error);
      nextActionUrl = check.value;
    }

    const nextActionType =
      body.actionType !== undefined || body.action_type !== undefined
        ? normalizeBannerActionType(body.actionType ?? body.action_type, 'NONE')
        : prevMeta?.actionType ?? (nextActionUrl ? 'URL' : 'NONE');

    let nextActionTarget = prevMeta?.actionTarget ?? '';
    if (body.actionTarget !== undefined || body.action_target !== undefined) {
      const rawT = sanitizeText(body.actionTarget ?? body.action_target, 600);
      if (nextActionType === 'URL' && rawT) {
        const targetCheck = validateHttpsUrlInput(rawT, 'Announcement actionTarget URL');
        if (targetCheck.error) return errorResponse(400, targetCheck.error);
        nextActionTarget = targetCheck.value;
      } else {
        nextActionTarget = rawT;
      }
    }
    if (nextActionType === 'URL' && !nextActionUrl && nextActionTarget) {
      nextActionUrl = nextActionTarget;
    }

    const nextTitle =
      body.title !== undefined ? sanitizeText(body.title, 160) || existing.title : existing.title;
    const nextBody =
      body.body !== undefined ? sanitizeText(body.body, 2000) || existing.body : existing.body;
    const nextActive =
      body.active !== undefined ? toActiveBinary(body.active, existing.active ? 1 : 0) : existing.active ? 1 : 0;
    const rawPriority = body.priority !== undefined ? Number(body.priority) : existing.priority;
    const nextPriority = Number.isFinite(rawPriority)
      ? Math.max(-999, Math.min(999, Math.round(rawPriority)))
      : existing.priority;
    const rawExp = body.expires_at ?? body.expiresAt;
    const nextExpiresAt =
      body.expires_at !== undefined || body.expiresAt !== undefined
        ? rawExp !== null && String(rawExp || '').trim() !== ''
          ? new Date(parseFlexibleTimestampMs(rawExp))
          : null
        : existing.expiresAt;

    const pkg = app.packageName || existing.packageName || app.packageOrDomain;

    const updated = await ctx.db
      .update(appAnnouncements)
      .set({
        packageName: pkg,
        title: nextTitle,
        body: nextBody,
        active: nextActive,
        priority: nextPriority,
        actionUrl: nextActionUrl,
        expiresAt: nextExpiresAt,
        updatedAt: new Date(),
      })
      .where(and(eq(appAnnouncements.id, annId), eq(appAnnouncements.appId, appId)))
      .returning();

    const nextSettings = withAnnouncementMetaEntry(app.settingsJson, annId, {
      badge: body.badge !== undefined ? sanitizeText(body.badge, 40) : prevMeta?.badge ?? '',
      ctaText:
        body.ctaText !== undefined || body.cta_text !== undefined
          ? sanitizeText(body.ctaText ?? body.cta_text, 40)
          : prevMeta?.ctaText ?? '',
      actionType: nextActionType,
      actionTarget: nextActionType === 'URL' ? nextActionTarget || nextActionUrl : nextActionTarget,
      isPinned:
        body.isPinned !== undefined || body.is_pinned !== undefined
          ? Boolean(body.isPinned ?? body.is_pinned)
          : prevMeta?.isPinned ?? false,
    });
    await ctx.db
      .update(connectedApps)
      .set({ settingsJson: nextSettings, updatedAt: new Date() })
      .where(eq(connectedApps.id, appId))
      .catch(() => {});

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.announcement.updated',
      module: 'apps',
      targetType: 'app_announcement',
      targetId: annId,
      details: { appId, package_name: pkg, active: nextActive, priority: nextPriority },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({
      announcement: formatAnnouncementRow(
        updated[0],
        pkg,
        extractAnnouncementMetaMap(nextSettings)
      ),
    });
  });

  router.delete('/api/apps/:id/announcements/:annId', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const annId = Number(ctx.params.annId);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const deleted = await ctx.db
      .delete(appAnnouncements)
      .where(and(eq(appAnnouncements.id, annId), eq(appAnnouncements.appId, appId)))
      .returning({ id: appAnnouncements.id, title: appAnnouncements.title });

    if (!deleted[0]) {
      return errorResponse(404, 'Announcement not found for this application.');
    }

    const appRows = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    if (appRows[0]) {
      await ctx.db
        .update(connectedApps)
        .set({
          settingsJson: removeAnnouncementMetaEntry(appRows[0].settingsJson, annId),
          updatedAt: new Date(),
        })
        .where(eq(connectedApps.id, appId))
        .catch(() => {});
    }

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.announcement.deleted',
      module: 'apps',
      targetType: 'app_announcement',
      targetId: annId,
      details: { appId, title: deleted[0].title },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ deleted: true, id: annId });
  });

  router.get('/api/apps/:id/remote-config', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, appId))
      .limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const [remoteRows, flagRows, releaseRows] = await Promise.all([
      ctx.db.select().from(appRemoteConfigs).where(eq(appRemoteConfigs.appId, appId)).limit(1),
      ctx.db
        .select({
          key: featureFlags.key,
          isEnabled: featureFlags.isEnabled,
          rolloutPercentage: featureFlags.rolloutPercentage,
          appId: featureFlags.appId,
        })
        .from(featureFlags)
        .where(sql`(${featureFlags.appId} = ${appId} OR ${featureFlags.appId} IS NULL)`),
      ctx.db
        .select()
        .from(appReleases)
        .where(and(eq(appReleases.appId, appId), eq(appReleases.status, 'active')))
        .orderBy(desc(appReleases.createdAt))
        .limit(1),
    ]);

    const origin = new URL(ctx.request.url).origin;
    return jsonResponse({
      remoteConfig: buildRemoteConfigPayload({
        app,
        remoteConfig: remoteRows[0] ?? null,
        flags: flagRows,
        latestRelease: releaseRows[0] ?? null,
        origin,
      }),
    });
  });

  router.put('/api/apps/:id/remote-config', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, appId))
      .limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const existingRemoteRows = await ctx.db
      .select()
      .from(appRemoteConfigs)
      .where(eq(appRemoteConfigs.appId, appId))
      .limit(1);
    const existingRemote = existingRemoteRows[0] ?? null;

    const body = await readJsonBody<
      Record<string, unknown> & {
        maintenance?: boolean;
        kill_switch?: boolean;
        killSwitch?: boolean;
        maintenance_message?: string;
        maintenanceMessage?: string;
        banner?: Record<string, unknown>;
        flags?: Record<string, unknown>;
        ads?: Record<string, unknown>;
        ad_controls?: Record<string, unknown>;
        adControls?: Record<string, unknown>;
        current_version?: string;
        currentVersion?: string;
        version_code?: number | string;
        versionCode?: number | string;
        min_supported_version?: string;
        minSupportedVersion?: string;
        force_update?: boolean;
        forceUpdate?: boolean;
        ads_enabled?: boolean;
        adsEnabled?: boolean;
        admob_app_id?: string;
        admobAppId?: string;
        firebase_project_id?: string;
        firebaseProjectId?: string;
        firebase_app_id?: string;
        firebaseAppId?: string;
        firebase_project_number?: string;
        firebaseProjectNumber?: string;
        firebase_storage_bucket?: string;
        firebaseStorageBucket?: string;
        require_sdk_key?: boolean;
        requireSdkKey?: boolean;
      }
    >(ctx.request);

    const fbProjectRaw = body.firebase_project_id ?? body.firebaseProjectId;
    const fbAppRaw = body.firebase_app_id ?? body.firebaseAppId;
    const fbNumRaw = body.firebase_project_number ?? body.firebaseProjectNumber;
    const fbBucketRaw = body.firebase_storage_bucket ?? body.firebaseStorageBucket;
    const fbProjectChecked =
      fbProjectRaw !== undefined ? validateFirebaseProjectId(fbProjectRaw) : null;
    if (fbProjectChecked?.error) {
      return errorResponse(400, fbProjectChecked.error);
    }
    const fbAppChecked = fbAppRaw !== undefined ? validateFirebaseAppId(fbAppRaw) : null;
    if (fbAppChecked?.error) {
      return errorResponse(400, fbAppChecked.error);
    }
    const fbNumChecked =
      fbNumRaw !== undefined ? validateFirebaseProjectNumber(fbNumRaw) : null;
    if (fbNumChecked?.error) {
      return errorResponse(400, fbNumChecked.error);
    }
    const fbBucketChecked =
      fbBucketRaw !== undefined ? validateFirebaseStorageBucket(fbBucketRaw) : null;
    if (fbBucketChecked?.error) {
      return errorResponse(400, fbBucketChecked.error);
    }

    const nextMaintenance =
      typeof body.maintenance === 'boolean'
        ? body.maintenance
        : existingRemote
          ? existingRemote.maintenance
          : app.status === 'maintenance';
    const nextKillSwitch =
      typeof (body.kill_switch ?? body.killSwitch) === 'boolean'
        ? Boolean(body.kill_switch ?? body.killSwitch)
        : existingRemote
          ? existingRemote.killSwitch
          : app.status === 'disconnected';
    const nextMaintenanceMessage =
      body.maintenance_message !== undefined || body.maintenanceMessage !== undefined
        ? sanitizeText(body.maintenance_message ?? body.maintenanceMessage, 300) ||
          'Scheduled maintenance is in progress.'
        : existingRemote?.maintenanceMessage || app.maintenanceMessage;

    const pkg = app.packageName || app.packageOrDomain || '';
    const currentAdControls = extractAdControls(app.settingsJson, {
      adsEnabled: app.adsEnabled,
      admobAppId: app.admobAppId,
      flagsJson: existingRemote?.flagsJson,
      packageName: pkg,
    });
    const nextAdControls = sanitizeAdControlsPatch(body, currentAdControls);

    // Strict HTTPS validation & sanitization for Banner CTA URL, Links, Share, Privacy Policy & Version Gate
    if (body.banner !== undefined) {
      const bObj =
        body.banner && typeof body.banner === 'object' && !Array.isArray(body.banner)
          ? (body.banner as Record<string, unknown>)
          : {};
      const ctaCheck = validateHttpsUrlInput(bObj.cta_url ?? bObj.ctaUrl, 'Banner CTA URL');
      if (ctaCheck.error) return errorResponse(400, ctaCheck.error);
      if (bObj.actionTarget !== undefined && String(bObj.actionType || '').toUpperCase() === 'URL') {
        const tCheck = validateHttpsUrlInput(bObj.actionTarget, 'Banner actionTarget URL');
        if (tCheck.error) return errorResponse(400, tCheck.error);
      }
    }

    const nextBanner =
      body.banner !== undefined
        ? sanitizeRemoteBanner(body.banner)
        : sanitizeRemoteBanner(existingRemote?.bannerJson);
    const rawNextFlags =
      body.flags !== undefined
        ? sanitizeRemoteFlags(body.flags)
        : sanitizeRemoteFlags(existingRemote?.flagsJson);
    const nextFlags: Record<string, RemoteFlagScalar> = {};
    for (const [k, v] of Object.entries(rawNextFlags)) {
      if (!DEDICATED_AD_CONTROL_KEY_SET.has(k)) {
        nextFlags[k] = v;
      }
    }

    let currentSettings = { ...((app.settingsJson as Record<string, unknown>) || {}) };

    // Links validation + update
    const currentLinks = extractAppLinksConfig(currentSettings, pkg);
    const incomingLinksRaw = body.links;
    if (incomingLinksRaw !== undefined) {
      const linksCheck = validateAndSanitizeLinksPatch(incomingLinksRaw, currentLinks);
      if (linksCheck.error) return errorResponse(400, linksCheck.error);
      currentSettings.linksConfig = linksCheck.value;
      // Keep branding.links synced
      const existingBranding = extractAppBranding(currentSettings);
      currentSettings = withAppBrandingSettings(currentSettings, {
        ...existingBranding,
        playStoreUrl: linksCheck.value.play_store_url || existingBranding.playStoreUrl,
        privacyPolicyUrl:
          linksCheck.value.privacy_policy_url || existingBranding.privacyPolicyUrl,
        termsUrl: linksCheck.value.terms_url || existingBranding.termsUrl,
        websiteUrl: linksCheck.value.website_url || existingBranding.websiteUrl,
        supportEmail: linksCheck.value.support_email || existingBranding.supportEmail,
      });
    }

    // Share config validation + update
    const currentShare = extractAppShareConfig(currentSettings, pkg);
    if (body.share !== undefined) {
      const shareCheck = validateAndSanitizeSharePatch(body.share, currentShare);
      if (shareCheck.error) return errorResponse(400, shareCheck.error);
      currentSettings.shareConfig = shareCheck.value;
    }

    // Privacy policy config validation + update
    const currentPrivacy = extractAppPrivacyPolicyConfig(currentSettings, pkg);
    const rawPolicy = body.privacy_policy ?? body.privacyPolicy;
    if (rawPolicy !== undefined) {
      const ppCheck = validateAndSanitizePrivacyPolicyPatch(rawPolicy, currentPrivacy);
      if (ppCheck.error) return errorResponse(400, ppCheck.error);
      currentSettings.privacyPolicyConfig = ppCheck.value;
    }

    // Multi-banners array update
    if (body.banners !== undefined) {
      const bannersCheck = validateAndSanitizeBannersPatch(body.banners);
      if (bannersCheck.error) return errorResponse(400, bannersCheck.error);
      currentSettings.bannersConfig = bannersCheck.value;
    }

    // Maintenance details update
    if (
      body.maintenance_details !== undefined ||
      body.maintenance_title !== undefined ||
      body.retry_after_seconds !== undefined
    ) {
      const mdRaw =
        body.maintenance_details && typeof body.maintenance_details === 'object'
          ? (body.maintenance_details as Record<string, unknown>)
          : {};
      const prevMd = extractMaintenanceDetailsConfig(currentSettings);
      const retryNum = Number(
        mdRaw.retryAfterSeconds ?? mdRaw.retry_after_seconds ?? body.retry_after_seconds
      );
      currentSettings.maintenanceDetails = {
        title:
          sanitizeText(mdRaw.title ?? body.maintenance_title, 120) || prevMd.title,
        retry_after_seconds:
          Number.isFinite(retryNum) && retryNum > 0
            ? Math.max(10, Math.min(86_400, Math.round(retryNum)))
            : prevMd.retry_after_seconds,
      };
    }

    // Version gate metadata update
    const vgRaw =
      body.version_gate && typeof body.version_gate === 'object'
        ? (body.version_gate as Record<string, unknown>)
        : {};
    if (body.version_gate !== undefined || body.min_supported_version_code !== undefined) {
      const prevVg = extractVersionGateExtraConfig(currentSettings, pkg);
      const rawStoreUrl = vgRaw.storeUrl ?? vgRaw.store_url ?? body.store_url;
      if (rawStoreUrl !== undefined) {
        const storeUrlCheck = validateHttpsUrlInput(rawStoreUrl, 'Version Gate Store URL');
        if (storeUrlCheck.error) return errorResponse(400, storeUrlCheck.error);
        prevVg.storeUrl = storeUrlCheck.value;
      }
      const rawMinCode =
        vgRaw.min_supported_version_code ??
        vgRaw.minSupportedVersionCode ??
        body.min_supported_version_code;
      if (rawMinCode !== undefined) {
        prevVg.min_supported_version_code =
          rawMinCode === null || rawMinCode === '' ? null : parseVersionCode(rawMinCode, 1);
      }
      if (vgRaw.updateTitle !== undefined || vgRaw.update_title !== undefined) {
        prevVg.updateTitle =
          sanitizeText(vgRaw.updateTitle ?? vgRaw.update_title, 120) || prevVg.updateTitle;
      }
      if (vgRaw.updateMessage !== undefined || vgRaw.update_message !== undefined) {
        prevVg.updateMessage =
          sanitizeText(vgRaw.updateMessage ?? vgRaw.update_message, 400) || prevVg.updateMessage;
      }
      currentSettings.versionGate = prevVg;
    }

    const effectiveStoreUrl = sanitizeHttpsUrl(
      extractVersionGateExtraConfig(currentSettings, pkg).storeUrl ||
        extractAppLinksConfig(currentSettings, pkg).play_store_url
    );
    const requestedForceUpdate = body.force_update ?? body.forceUpdate ?? vgRaw.force_update;
    if (requestedForceUpdate === true && !resolveSafeForceUpdate(true, effectiveStoreUrl)) {
      return errorResponse(
        400,
        'Cannot enable force_update without a valid https:// Play Store / storeUrl.'
      );
    }

    // Game feature flags persistence
    const rawGameFlags =
      (body.feature_flags && typeof body.feature_flags === 'object' && !Array.isArray(body.feature_flags)
        ? (body.feature_flags as Record<string, unknown>)
        : null) ||
      (body.game_feature_flags &&
      typeof body.game_feature_flags === 'object' &&
      !Array.isArray(body.game_feature_flags)
        ? (body.game_feature_flags as Record<string, unknown>)
        : null);
    if (rawGameFlags) {
      const prevGame = (currentSettings.gameFeatureFlags as Record<string, unknown>) || {};
      const gameKeys: Array<keyof GameFeatureFlagsConfig> = [
        'share_reward_enabled',
        'hints_enabled',
        'shuffle_enabled',
        'daily_bonus_enabled',
        'live_banners_enabled',
        'online_prompt_enabled',
        'streak_multiplier_enabled',
        'early_finish_allowed',
      ];
      const nextGame: Record<string, boolean> = { ...(prevGame as Record<string, boolean>) };
      for (const gk of gameKeys) {
        if (rawGameFlags[gk] !== undefined) {
          nextGame[gk] = Boolean(rawGameFlags[gk]);
        }
      }
      currentSettings.gameFeatureFlags = nextGame;
    }

    const now = new Date();

    const savedRemoteRows = await ctx.db
      .insert(appRemoteConfigs)
      .values({
        appId,
        packageName: pkg,
        maintenance: nextMaintenance,
        killSwitch: nextKillSwitch,
        maintenanceMessage: nextMaintenanceMessage,
        bannerJson: nextBanner,
        flagsJson: nextFlags,
        updatedBy: ctx.adminUser!.id,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [appRemoteConfigs.appId],
        set: {
          packageName: pkg,
          maintenance: nextMaintenance,
          killSwitch: nextKillSwitch,
          maintenanceMessage: nextMaintenanceMessage,
          bannerJson: nextBanner,
          flagsJson: nextFlags,
          updatedBy: ctx.adminUser!.id,
          updatedAt: now,
        },
      })
      .returning();

    if (body.require_sdk_key !== undefined || body.requireSdkKey !== undefined) {
      currentSettings.requireSdkKeyForPackageSync = Boolean(
        body.require_sdk_key ?? body.requireSdkKey
      );
    }
    const nextVersionCodeRaw = body.version_code ?? body.versionCode;
    if (nextVersionCodeRaw !== undefined) {
      currentSettings = withConnectionSettings(currentSettings, {
        versionCode: parseVersionCode(nextVersionCodeRaw, extractAppVersionCode(currentSettings)),
      });
    }
    if (fbProjectChecked || fbAppChecked || fbNumChecked || fbBucketChecked) {
      currentSettings = withFirebaseSettings(currentSettings, {
        firebaseProjectId: fbProjectChecked ? fbProjectChecked.value : undefined,
        firebaseAppId: fbAppChecked ? fbAppChecked.value : undefined,
        firebaseProjectNumber: fbNumChecked ? fbNumChecked.value : undefined,
        firebaseStorageBucket: fbBucketChecked ? fbBucketChecked.value : undefined,
      });
    }
    currentSettings = withAdControlsSettings(currentSettings, nextAdControls);
    if (body.economy && typeof body.economy === 'object' && !Array.isArray(body.economy)) {
      const currentEconomy = extractEconomyConfig(currentSettings);
      currentSettings.economyConfig = sanitizeEconomyPatch(
        body.economy as Record<string, unknown>,
        currentEconomy
      );
    }

    const nextAppStatus =
      app.status === 'disconnected'
        ? 'disconnected'
        : nextMaintenance
          ? 'maintenance'
          : 'connected';

    const nextCurrentVersion =
      sanitizeText(body.current_version ?? body.currentVersion, 40) || app.currentVersion;
    const nextMinVersion =
      sanitizeText(
        body.min_supported_version ?? body.minSupportedVersion ?? vgRaw.min_supported_version,
        40
      ) || app.minSupportedVersion;
    const nextForceUpdate = resolveSafeForceUpdate(
      typeof requestedForceUpdate === 'boolean' ? Boolean(requestedForceUpdate) : app.forceUpdate,
      effectiveStoreUrl
    );

    const updatedAppRows = await ctx.db
      .update(connectedApps)
      .set({
        status: nextAppStatus,
        maintenanceMessage: nextMaintenanceMessage,
        currentVersion: nextCurrentVersion,
        minSupportedVersion: nextMinVersion,
        forceUpdate: nextForceUpdate,
        adsEnabled: nextAdControls.ads_enabled,
        admobAppId: nextAdControls.admob_app_id,
        settingsJson: currentSettings,
        updatedAt: now,
      })
      .where(eq(connectedApps.id, appId))
      .returning();

    const updatedApp = updatedAppRows[0] || app;

    const [flagRows, releaseRows] = await Promise.all([
      ctx.db
        .select({
          key: featureFlags.key,
          isEnabled: featureFlags.isEnabled,
          rolloutPercentage: featureFlags.rolloutPercentage,
          appId: featureFlags.appId,
        })
        .from(featureFlags)
        .where(sql`(${featureFlags.appId} = ${appId} OR ${featureFlags.appId} IS NULL)`),
      ctx.db
        .select()
        .from(appReleases)
        .where(and(eq(appReleases.appId, appId), eq(appReleases.status, 'active')))
        .orderBy(desc(appReleases.createdAt))
        .limit(1),
    ]);

    const origin = new URL(ctx.request.url).origin;
    const payload = buildRemoteConfigPayload({
      app: updatedApp,
      remoteConfig: savedRemoteRows[0],
      flags: flagRows,
      latestRelease: releaseRows[0] ?? null,
      origin,
    });

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.remote_config.updated',
      module: 'apps',
      targetType: 'app_remote_config',
      targetId: appId,
      details: {
        package_name: pkg,
        maintenance: nextMaintenance,
        kill_switch: nextKillSwitch,
        ads_enabled: nextAdControls.ads_enabled,
        periodic_ad_interval_seconds: nextAdControls.periodic_ad_interval_seconds,
        flagsCount: Object.keys(nextFlags).length,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    await dispatchWebhooksForEvent(ctx, appId, 'app.remote_config_updated', payload, app.appUid);

    return jsonResponse({ remoteConfig: payload });
  });

  router.put('/api/apps/:id/privacy-policy', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, appId))
      .limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const body = await readJsonBody<Record<string, unknown>>(ctx.request);
    const currentPrivacy = extractAppPrivacyPolicyConfig(app.settingsJson);
    const check = validateAndSanitizePrivacyPolicyPatch(
      body.privacy_policy ?? body.privacyPolicy ?? body,
      currentPrivacy
    );
    if (check.error) return errorResponse(400, check.error);

    const nextSettings = {
      ...((app.settingsJson as Record<string, unknown>) || {}),
      privacyPolicyConfig: check.value,
    };
    const now = new Date();
    await ctx.db
      .update(connectedApps)
      .set({ settingsJson: nextSettings, updatedAt: now })
      .where(eq(connectedApps.id, appId));
    await ctx.db
      .update(appRemoteConfigs)
      .set({ updatedAt: now })
      .where(eq(appRemoteConfigs.appId, appId))
      .catch(() => {});

    return jsonResponse({ ok: true, privacy_policy: check.value });
  });

  router.get('/api/apps/:id/heartbeats', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, appId))
      .limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const q = queryRecord(ctx);
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));

    const [rows, countRows] = await Promise.all([
      ctx.db
        .select()
        .from(appHeartbeats)
        .where(eq(appHeartbeats.appId, appId))
        .orderBy(desc(appHeartbeats.lastSeenAt), desc(appHeartbeats.id))
        .limit(limit),
      ctx.db
        .select({ count: sql<number>`cast(count(*) as integer)` })
        .from(appHeartbeats)
        .where(eq(appHeartbeats.appId, appId)),
    ]);

    return jsonResponse({
      package_name: app.packageName || app.packageOrDomain,
      total: Number(countRows[0]?.count ?? 0),
      data: rows.map((r) => {
        const dev = extractHeartbeatDeviceInfo(r.payloadJson, r.userAgent);
        return {
          id: r.id,
          appId: r.appId,
          package_name: r.packageName,
          version_name: r.versionName,
          version_code: r.versionCode,
          platform: r.platform,
          status: r.status,
          event: r.event,
          device_model: dev.device_model,
          os_version: dev.os_version,
          user_agent: r.userAgent,
          payload: r.payloadJson,
          ip_address: r.ipAddress,
          last_seen_at: new Date(r.lastSeenAt).toISOString(),
          created_at: new Date(r.createdAt).toISOString(),
        };
      }),
    });
  });
}
