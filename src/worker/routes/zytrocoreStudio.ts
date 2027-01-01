import { and, desc, eq } from 'drizzle-orm';
import {
  appHeartbeats,
  appRemoteConfigs,
  connectedApps,
  featureFlags,
  files,
  studioAssets,
  studioConfigRevisions,
  studioEvents,
} from '../../db/schema.ts';
import {
  extractAppBranding,
  formatBrandingForSdk,
  sanitizeBrandingInput,
  withAppBrandingSettings,
} from '../../lib/appBranding.ts';
import { extractEconomyConfig, sanitizeEconomyPatch } from '../../lib/economyConfig.ts';
import {
  CANDY_MIND_MATCH_PACKAGE,
  extractAdControls,
  extractAppLinksConfig,
  extractAppPrivacyPolicyConfig,
  extractAppShareConfig,
  extractGameFeatureFlags,
  extractMaintenanceDetailsConfig,
  extractVersionGateExtraConfig,
  normalizePackageName,
  resolveSafeForceUpdate,
  sanitizeRemoteBanner,
} from '../../lib/packageSync.ts';
import { computeSha256, generateUid, sanitizeText } from '../../lib/security.ts';
import {
  ALLOWED_ASSET_MIME_TYPES,
  CANDY_SPEC_CONFLICTS,
  MAX_FCM_BANNER_BYTES,
  MAX_STUDIO_ASSET_BYTES,
  STUDIO_ASSET_TYPES,
  STUDIO_BRAND_IDENTITY,
  STUDIO_EVENT_CATEGORIES,
  STUDIO_EVENT_PRESETS,
  STUDIO_EVENT_STATUSES,
  VALID_ACTION_TYPES,
  assetClientSupportForType,
  clampPeriodicAdSeconds,
  clampShareRewards,
  computeConfigDiff,
  resolveEventEffectiveStatus,
  sanitizeStudioHexColor,
  validateRevisionSnapshot,
  validateStrictHttpsUrl,
  type StudioAssetType,
  type StudioEventCategory,
  type StudioEventStatus,
} from '../../lib/zytrocoreStudio.ts';
import { writeAuditLog } from '../audit.ts';
import { requireAppAccess, requirePermission } from '../auth.ts';
import { errorResponse, jsonResponse, readJsonBody } from '../http.ts';
import type { WorkerRouter } from '../router.ts';
import type { WorkerContext } from '../types.ts';
import { buildRemoteConfigPayload } from './packageSync.ts';

function parseAppId(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '' || raw === 'all') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

function parseOptionalDateMs(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 0 ? Math.round(raw) : null;
  }
  const d = new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

async function resolveDefaultCandyApp(ctx: WorkerContext, explicitAppId?: number | null) {
  if (explicitAppId) {
    const rows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, explicitAppId))
      .limit(1);
    return rows[0] ?? null;
  }
  const allApps = await ctx.db.select().from(connectedApps).orderBy(connectedApps.id);
  return (
    allApps.find(
      (a) => normalizePackageName(a.packageName || a.packageOrDomain || '') === CANDY_MIND_MATCH_PACKAGE
    ) ??
    allApps[0] ??
    null
  );
}

async function buildLiveSnapshotForApp(
  ctx: WorkerContext,
  app: typeof connectedApps.$inferSelect
): Promise<Record<string, unknown>> {
  const [rcRows, flagRows] = await Promise.all([
    ctx.db.select().from(appRemoteConfigs).where(eq(appRemoteConfigs.appId, app.id)).limit(1),
    ctx.db
      .select({
        key: featureFlags.key,
        isEnabled: featureFlags.isEnabled,
        rolloutPercentage: featureFlags.rolloutPercentage,
        appId: featureFlags.appId,
      })
      .from(featureFlags),
  ]);
  const scopedFlags = flagRows.filter((f) => f.appId === app.id || f.appId === null);
  const rc = rcRows[0] ?? null;
  const canonicalPkg = app.packageName || app.packageOrDomain || CANDY_MIND_MATCH_PACKAGE;
  const ads = extractAdControls(app.settingsJson, {
    adsEnabled: app.adsEnabled,
    admobAppId: app.admobAppId,
    flagsJson: rc?.flagsJson,
    packageName: canonicalPkg,
  });
  const gameFlags = extractGameFeatureFlags(app.settingsJson, ads, {}, scopedFlags);
  const vgExtra = extractVersionGateExtraConfig(app.settingsJson, canonicalPkg);
  const links = extractAppLinksConfig(app.settingsJson, canonicalPkg);
  const share = extractAppShareConfig(app.settingsJson, canonicalPkg);
  const privacy = extractAppPrivacyPolicyConfig(app.settingsJson, canonicalPkg);
  const maint = extractMaintenanceDetailsConfig(app.settingsJson);
  const branding = extractAppBranding(app.settingsJson);
  const banner = sanitizeRemoteBanner(rc?.bannerJson);
  const rawSettings = (app.settingsJson && typeof app.settingsJson === 'object'
    ? app.settingsJson
    : {}) as Record<string, unknown>;
  const latestVersionCode = Number(rawSettings.version_code ?? 11);

  return {
    app_name: app.name,
    package_name: canonicalPkg,
    maintenance: {
      is_maintenance: Boolean(app.status === 'maintenance' || rc?.maintenance),
      title: maint.title,
      message: rc?.maintenanceMessage || app.maintenanceMessage || 'Scheduled maintenance is in progress.',
      retryAfterSeconds: maint.retry_after_seconds,
    },
    kill_switch: Boolean(rc?.killSwitch || app.status === 'disconnected'),
    version_gate: {
      latest_version_code: Number.isFinite(latestVersionCode) && latestVersionCode > 0 ? latestVersionCode : 11,
      current_version: app.currentVersion,
      min_supported_version_code: Math.min(vgExtra.min_supported_version_code ?? 1, latestVersionCode || 11),
      min_supported_version: app.minSupportedVersion,
      force_update: Boolean(app.forceUpdate),
      updateTitle: vgExtra.updateTitle,
      updateMessage: vgExtra.updateMessage,
      storeUrl: vgExtra.storeUrl || links.play_store_url,
    },
    ads: {
      ...ads,
      periodic_ad_interval_seconds: clampPeriodicAdSeconds(ads.periodic_ad_interval_seconds),
    },
    feature_flags: gameFlags,
    links,
    share: {
      ...share,
      ...clampShareRewards(share),
    },
    privacy_policy: privacy,
    banner,
    branding: {
      headline: branding.headline,
      subheadline: branding.subheadline,
      tagline: branding.tagline,
      badge_text: branding.badgeText,
      primary_color: branding.primaryColor,
      accent_color: branding.accentColor,
      support_email: branding.supportEmail,
    },
    economy: rawSettings.economyConfig ?? {},
  };
}

async function applySnapshotToApp(
  ctx: WorkerContext,
  app: typeof connectedApps.$inferSelect,
  snapshot: Record<string, unknown>
): Promise<void> {
  const prevSettings = (
    app.settingsJson && typeof app.settingsJson === 'object' && !Array.isArray(app.settingsJson)
      ? app.settingsJson
      : {}
  ) as Record<string, unknown>;
  const nextSettings: Record<string, unknown> = { ...prevSettings };

  const maintObj = (snapshot.maintenance && typeof snapshot.maintenance === 'object'
    ? snapshot.maintenance
    : {}) as Record<string, unknown>;
  const vgObj = (snapshot.version_gate && typeof snapshot.version_gate === 'object'
    ? snapshot.version_gate
    : {}) as Record<string, unknown>;
  const adsObj = (snapshot.ads && typeof snapshot.ads === 'object'
    ? snapshot.ads
    : {}) as Record<string, unknown>;
  const flagsObj = (snapshot.feature_flags && typeof snapshot.feature_flags === 'object'
    ? snapshot.feature_flags
    : {}) as Record<string, unknown>;
  const linksObj = (snapshot.links && typeof snapshot.links === 'object'
    ? snapshot.links
    : {}) as Record<string, unknown>;
  const shareObj = (snapshot.share && typeof snapshot.share === 'object'
    ? snapshot.share
    : {}) as Record<string, unknown>;
  const privacyObj = (snapshot.privacy_policy && typeof snapshot.privacy_policy === 'object'
    ? snapshot.privacy_policy
    : {}) as Record<string, unknown>;
  const brandingObj = (snapshot.branding && typeof snapshot.branding === 'object'
    ? snapshot.branding
    : {}) as Record<string, unknown>;

  const isMaintenance = Boolean(maintObj.is_maintenance);
  const killSwitch = Boolean(snapshot.kill_switch);
  const maintenanceMessage = sanitizeText(
    maintObj.message || app.maintenanceMessage || 'Scheduled maintenance is in progress.',
    500
  );

  nextSettings.maintenanceDetails = {
    title: sanitizeText(maintObj.title || 'Quick Sweet Tune-Up', 120),
    retry_after_seconds: Math.max(15, Math.min(3600, Math.round(Number(maintObj.retryAfterSeconds ?? 60)))),
  };

  if (Object.keys(vgObj).length > 0) {
    const prevVg = (prevSettings.versionGate && typeof prevSettings.versionGate === 'object'
      ? prevSettings.versionGate
      : {}) as Record<string, unknown>;
    const latestCode = Math.max(1, Math.round(Number(vgObj.latest_version_code ?? prevSettings.version_code ?? 11)));
    const minCode = Math.max(
      1,
      Math.min(latestCode, Math.round(Number(vgObj.min_supported_version_code ?? prevVg.min_supported_version_code ?? 1)))
    );
    nextSettings.version_code = latestCode;
    nextSettings.versionGate = {
      ...prevVg,
      min_supported_version_code: minCode,
      updateTitle: sanitizeText(vgObj.updateTitle || prevVg.updateTitle || 'New Update Available', 120),
      updateMessage: sanitizeText(vgObj.updateMessage || prevVg.updateMessage || '', 400),
      storeUrl: validateStrictHttpsUrl(vgObj.storeUrl ?? prevVg.storeUrl).url,
    };
  }

  if (Object.keys(adsObj).length > 0) {
    const prevAds = (prevSettings.adControls && typeof prevSettings.adControls === 'object'
      ? prevSettings.adControls
      : {}) as Record<string, unknown>;
    nextSettings.adControls = {
      ...prevAds,
      ...adsObj,
      periodic_ad_interval_seconds: clampPeriodicAdSeconds(
        adsObj.periodic_ad_interval_seconds ?? prevAds.periodic_ad_interval_seconds
      ),
    };
  }

  if (Object.keys(flagsObj).length > 0) {
    const prevFlags = (prevSettings.gameFeatureFlags && typeof prevSettings.gameFeatureFlags === 'object'
      ? prevSettings.gameFeatureFlags
      : {}) as Record<string, unknown>;
    nextSettings.gameFeatureFlags = {
      ...prevFlags,
      ...flagsObj,
    };
  }

  if (Object.keys(linksObj).length > 0) {
    const prevLinks = (prevSettings.links && typeof prevSettings.links === 'object'
      ? prevSettings.links
      : {}) as Record<string, unknown>;
    nextSettings.links = {
      ...prevLinks,
      play_store_url: validateStrictHttpsUrl(linksObj.play_store_url ?? prevLinks.play_store_url).url,
      privacy_policy_url: validateStrictHttpsUrl(linksObj.privacy_policy_url ?? prevLinks.privacy_policy_url).url,
      terms_url: validateStrictHttpsUrl(linksObj.terms_url ?? prevLinks.terms_url).url,
      website_url: validateStrictHttpsUrl(linksObj.website_url ?? prevLinks.website_url).url,
      support_url: validateStrictHttpsUrl(linksObj.support_url ?? prevLinks.support_url).url,
      support_email: sanitizeText(linksObj.support_email ?? prevLinks.support_email ?? STUDIO_BRAND_IDENTITY.supportEmail, 160),
    };
  }

  if (Object.keys(shareObj).length > 0) {
    const prevShare = (prevSettings.share && typeof prevSettings.share === 'object'
      ? prevSettings.share
      : {}) as Record<string, unknown>;
    const clamped = clampShareRewards(shareObj);
    nextSettings.share = {
      ...prevShare,
      ...shareObj,
      share_url: validateStrictHttpsUrl(shareObj.share_url ?? prevShare.share_url).url,
      ...clamped,
    };
  }

  if (Object.keys(privacyObj).length > 0) {
    const sections = Array.isArray(privacyObj.sections)
      ? privacyObj.sections
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
          .slice(0, 20)
          .map((s) => ({
            title: sanitizeText(s.title, 160),
            body: sanitizeText(s.body, 4000),
          }))
      : [];
    nextSettings.privacyPolicy = {
      last_updated: sanitizeText(privacyObj.last_updated || new Date().toISOString().slice(0, 10), 60),
      intro_text: sanitizeText(privacyObj.intro_text || '', 1500),
      policy_url: validateStrictHttpsUrl(privacyObj.policy_url).url,
      sections,
    };
  }

  if (Object.keys(brandingObj).length > 0) {
    const existingBrand = extractAppBranding(nextSettings);
    const sanitized = sanitizeBrandingInput(
      {
        headline: brandingObj.headline,
        subheadline: brandingObj.subheadline,
        tagline: brandingObj.tagline,
        badgeText: brandingObj.badge_text,
        primaryColor: sanitizeStudioHexColor(brandingObj.primary_color, STUDIO_BRAND_IDENTITY.defaultPrimaryHex),
        accentColor: sanitizeStudioHexColor(brandingObj.accent_color, STUDIO_BRAND_IDENTITY.defaultAccentHex),
        supportEmail: brandingObj.support_email,
      },
      existingBrand
    );
    Object.assign(nextSettings, withAppBrandingSettings(nextSettings, sanitized.branding));
  }

  if (snapshot.economy && typeof snapshot.economy === 'object' && Object.keys(snapshot.economy as object).length > 0) {
    const currentEconomy = extractEconomyConfig(nextSettings);
    const sanitizedEconomy = sanitizeEconomyPatch(
      snapshot.economy as Record<string, unknown>,
      currentEconomy
    );
    nextSettings.economyConfig = sanitizedEconomy;
  }

  const resolvedStoreUrl = validateStrictHttpsUrl(
    vgObj.storeUrl ?? (nextSettings.links as Record<string, unknown> | undefined)?.play_store_url
  ).url;
  const safeForceUpdate = resolveSafeForceUpdate(Boolean(vgObj.force_update), resolvedStoreUrl);
  const nextStatus = isMaintenance ? 'maintenance' : killSwitch ? 'disconnected' : 'active';
  const nextAdsEnabled =
    typeof adsObj.ads_enabled === 'boolean' ? adsObj.ads_enabled : app.adsEnabled;
  const now = new Date();

  await ctx.db
    .update(connectedApps)
    .set({
      status: nextStatus,
      currentVersion: sanitizeText(vgObj.current_version || app.currentVersion, 40),
      minSupportedVersion: sanitizeText(vgObj.min_supported_version || app.minSupportedVersion, 40),
      forceUpdate: safeForceUpdate,
      maintenanceMessage,
      adsEnabled: nextAdsEnabled,
      admobAppId: sanitizeText(adsObj.admob_app_id || app.admobAppId, 120),
      settingsJson: nextSettings,
      updatedAt: now,
    })
    .where(eq(connectedApps.id, app.id));

  const bannerObj = sanitizeRemoteBanner(
    snapshot.banner && typeof snapshot.banner === 'object'
      ? (snapshot.banner as Record<string, unknown>)
      : undefined
  );
  const existingRc = await ctx.db
    .select()
    .from(appRemoteConfigs)
    .where(eq(appRemoteConfigs.appId, app.id))
    .limit(1);

  if (existingRc[0]) {
    await ctx.db
      .update(appRemoteConfigs)
      .set({
        maintenance: isMaintenance,
        killSwitch,
        maintenanceMessage,
        bannerJson: bannerObj,
        flagsJson: flagsObj as Record<string, string | number | boolean>,
        updatedBy: ctx.adminUser?.id ?? null,
        updatedAt: now,
      })
      .where(eq(appRemoteConfigs.appId, app.id));
  } else {
    await ctx.db.insert(appRemoteConfigs).values({
      appId: app.id,
      maintenance: isMaintenance,
      killSwitch,
      maintenanceMessage,
      bannerJson: bannerObj,
      flagsJson: flagsObj as Record<string, string | number | boolean>,
      updatedBy: ctx.adminUser?.id ?? null,
      updatedAt: now,
    });
  }
}

export function registerZytrocoreStudioRoutes(router: WorkerRouter): void {
  // ── Studio Overview & Spec Conflict Audit ──────────────────────────────────
  router.get('/api/studio/overview', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const appIdParam = parseAppId(ctx.url.searchParams.get('appId'));
    const targetApp = await resolveDefaultCandyApp(ctx, appIdParam);

    const [eventRows, assetRows, revRows, hbRows] = await Promise.all([
      targetApp
        ? ctx.db.select().from(studioEvents).where(eq(studioEvents.appId, targetApp.id))
        : ctx.db.select().from(studioEvents),
      targetApp
        ? ctx.db.select().from(studioAssets).where(eq(studioAssets.appId, targetApp.id))
        : ctx.db.select().from(studioAssets),
      targetApp
        ? ctx.db
            .select()
            .from(studioConfigRevisions)
            .where(eq(studioConfigRevisions.appId, targetApp.id))
            .orderBy(desc(studioConfigRevisions.revisionNumber))
            .limit(10)
        : ctx.db
            .select()
            .from(studioConfigRevisions)
            .orderBy(desc(studioConfigRevisions.revisionNumber))
            .limit(10),
      targetApp
        ? ctx.db
            .select()
            .from(appHeartbeats)
            .where(eq(appHeartbeats.appId, targetApp.id))
            .orderBy(desc(appHeartbeats.createdAt))
            .limit(5)
        : Promise.resolve([]),
    ]);

    const nowMs = Date.now();
    const effectiveEvents = eventRows.map((e) => ({
      ...e,
      effectiveStatus: resolveEventEffectiveStatus({
        status: e.status,
        schedulingMode: e.schedulingMode,
        manualOverride: e.manualOverride,
        startsAtMs: e.startsAt ? new Date(e.startsAt).getTime() : null,
        endsAtMs: e.endsAt ? new Date(e.endsAt).getTime() : null,
        nowMs,
      }),
    }));

    const liveSnapshot = targetApp ? await buildLiveSnapshotForApp(ctx, targetApp) : null;
    const latestPublished = revRows.find((r) => r.status === 'published') ?? null;

    return jsonResponse({
      identity: STUDIO_BRAND_IDENTITY,
      targetApp: targetApp
        ? {
            id: targetApp.id,
            appUid: targetApp.appUid,
            name: targetApp.name,
            packageName: targetApp.packageName || targetApp.packageOrDomain,
            status: targetApp.status,
            currentVersion: targetApp.currentVersion,
            lastHeartbeatAt: targetApp.lastHeartbeatAt,
            healthStatus: targetApp.healthStatus,
          }
        : null,
      counts: {
        eventsTotal: effectiveEvents.length,
        eventsActive: effectiveEvents.filter((e) => e.effectiveStatus === 'active').length,
        eventsScheduled: effectiveEvents.filter((e) => e.effectiveStatus === 'scheduled').length,
        eventsDraft: effectiveEvents.filter((e) => e.effectiveStatus === 'draft').length,
        assetsTotal: assetRows.length,
        assetsApkPending: assetRows.filter((a) => a.clientSupport !== 'live_v12').length,
        revisionsTotal: revRows.length,
        revisionsDraft: revRows.filter((r) => r.status === 'draft' || r.status === 'validated').length,
        heartbeatsRecorded: hbRows.length,
        specConflictsOpen: CANDY_SPEC_CONFLICTS.filter((c) => c.resolutionStatus !== 'aligned').length,
      },
      latestPublished: latestPublished
        ? {
            id: latestPublished.id,
            revisionNumber: latestPublished.revisionNumber,
            label: latestPublished.label,
            verifyStatus: latestPublished.verifyStatus,
            verifySha256: latestPublished.verifySha256,
            publishedAt: latestPublished.publishedAt,
          }
        : null,
      recentHeartbeats: hbRows.map((h) => ({
        id: h.id,
        status: h.status,
        version: h.versionName,
        createdAt: h.createdAt,
      })),
      liveSnapshot,
      conflicts: CANDY_SPEC_CONFLICTS,
      endpoints: [
        { path: '/api/v1/sdk/remote-config', method: 'GET', clientStatus: 'Primary v1.2.0 / Royal 200', cachePolicy: 'no-store' },
        { path: '/api/v1/sdk/config', method: 'GET', clientStatus: 'Fallback alias', cachePolicy: 'no-store' },
        { path: '/api/v1/sdk/bootstrap', method: 'GET', clientStatus: 'Bootstrap bundle', cachePolicy: 'no-store' },
        { path: '/api/v1/sdk/branding', method: 'GET', clientStatus: 'Live hex & copy (verify on device)', cachePolicy: 'no-store' },
        { path: '/api/v1/sdk/store', method: 'GET', clientStatus: '24H booster offers', cachePolicy: 'no-store' },
        { path: '/api/v1/sdk/announcements', method: 'GET', clientStatus: 'Notification inbox', cachePolicy: 'no-store' },
        { path: '/api/v1/sdk/privacy-policy', method: 'GET', clientStatus: 'Dynamic privacy policy', cachePolicy: 'no-store' },
        { path: '/api/v1/sdk/heartbeat', method: 'POST', clientStatus: 'Connected app status & FCM token', cachePolicy: 'no-store' },
        { path: '/api/v1/sdk/events', method: 'POST', clientStatus: 'Gameplay & ad telemetry', cachePolicy: 'no-store' },
        { path: '/api/v1/errors/report', method: 'POST', clientStatus: 'Non-fatal error reports', cachePolicy: 'no-store' },
        { path: '/api/v1/sdk/studio-events', method: 'GET', clientStatus: 'Ready for future APK (not polled by v1.2.0)', cachePolicy: 'no-store' },
      ],
    });
  });

  router.get('/api/studio/spec-audit', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;
    return jsonResponse({
      identity: STUDIO_BRAND_IDENTITY,
      conflicts: CANDY_SPEC_CONFLICTS,
    });
  });

  // ── Festival & Event Calendar CRUD ─────────────────────────────────────────
  router.get('/api/studio/events', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const appIdParam = parseAppId(ctx.url.searchParams.get('appId'));
    const category = ctx.url.searchParams.get('category') || '';
    const statusFilter = ctx.url.searchParams.get('status') || '';
    const search = (ctx.url.searchParams.get('search') || '').trim().toLowerCase();

    const conditions = [];
    if (appIdParam) conditions.push(eq(studioEvents.appId, appIdParam));
    if (category && STUDIO_EVENT_CATEGORIES.includes(category as StudioEventCategory)) {
      conditions.push(eq(studioEvents.category, category));
    }

    const rows = await ctx.db
      .select()
      .from(studioEvents)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(studioEvents.priority), desc(studioEvents.updatedAt));

    const nowMs = Date.now();
    const mapped = rows
      .map((r) => ({
        ...r,
        effectiveStatus: resolveEventEffectiveStatus({
          status: r.status,
          schedulingMode: r.schedulingMode,
          manualOverride: r.manualOverride,
          startsAtMs: r.startsAt ? new Date(r.startsAt).getTime() : null,
          endsAtMs: r.endsAt ? new Date(r.endsAt).getTime() : null,
          nowMs,
        }),
      }))
      .filter((r) => {
        if (statusFilter && r.effectiveStatus !== statusFilter && r.status !== statusFilter) return false;
        if (search) {
          const hay = `${r.title} ${r.description} ${r.badgeText} ${r.regionTag} ${r.themeKey}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      });

    return jsonResponse({ data: mapped, presets: STUDIO_EVENT_PRESETS });
  });

  router.post('/api/studio/events/seed-presets', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const body = await readJsonBody<{ appId?: number | null }>(ctx.request);
    const targetApp = await resolveDefaultCandyApp(ctx, parseAppId(body.appId));

    let inserted = 0;
    for (const p of STUDIO_EVENT_PRESETS) {
      const existing = await ctx.db
        .select({ id: studioEvents.id })
        .from(studioEvents)
        .where(eq(studioEvents.eventUid, p.eventUid))
        .limit(1);
      if (existing.length > 0) continue;

      await ctx.db.insert(studioEvents).values({
        eventUid: p.eventUid,
        appId: targetApp?.id ?? null,
        title: p.title,
        description: p.description,
        category: p.category,
        status: 'draft',
        schedulingMode: 'auto',
        manualOverride: false,
        startsAt: new Date(p.startsAtIso),
        endsAt: new Date(p.endsAtIso),
        priority: 10,
        themeKey: p.themeKey,
        primaryColor: p.primaryColor,
        accentColor: p.accentColor,
        badgeText: p.badgeText,
        bannerTitle: p.bannerTitle,
        bannerMessage: p.bannerMessage,
        ctaLabel: 'Play Now',
        actionType: 'PLAY',
        rewardJson: { bonus_coins: p.rewardCoins, bonus_mixers: p.rewardMixers },
        regionTag: p.regionTag,
        createdBy: ctx.adminUser?.id ?? null,
      });
      inserted += 1;
    }

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.events.presets_loaded',
      module: 'zytrocore_studio',
      targetType: 'studio_event',
      details: { appId: targetApp?.id ?? null, inserted },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ inserted, totalPresets: STUDIO_EVENT_PRESETS.length });
  });

  router.post('/api/studio/events', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const body = await readJsonBody<Record<string, unknown>>(ctx.request);
    const title = sanitizeText(body.title, 120);
    if (!title) return errorResponse(400, 'Event title is required.');

    const appId = parseAppId(body.appId);
    if (appId) {
      const accessFail = await requireAppAccess(ctx, appId, 'apps.manage');
      if (accessFail) return accessFail;
    }
    const targetApp = appId ? await resolveDefaultCandyApp(ctx, appId) : await resolveDefaultCandyApp(ctx, null);

    const category = STUDIO_EVENT_CATEGORIES.includes(body.category as StudioEventCategory)
      ? (body.category as StudioEventCategory)
      : 'custom_event';
    const status = STUDIO_EVENT_STATUSES.includes(body.status as StudioEventStatus)
      ? (body.status as StudioEventStatus)
      : 'draft';
    const actionType = VALID_ACTION_TYPES.includes(body.actionType as (typeof VALID_ACTION_TYPES)[number])
      ? String(body.actionType)
      : 'PLAY';
    const actionTarget = sanitizeText(body.actionTarget, 400);
    if (actionType === 'URL' && actionTarget) {
      const urlCheck = validateStrictHttpsUrl(actionTarget, { allowEmpty: false, rejectPlaceholders: true });
      if (!urlCheck.ok) return errorResponse(400, `actionTarget: ${urlCheck.error}`);
    }

    const startsAtMs = parseOptionalDateMs(body.startsAt);
    const endsAtMs = parseOptionalDateMs(body.endsAt);
    if (startsAtMs && endsAtMs && endsAtMs < startsAtMs) {
      return errorResponse(400, 'Event end date must be after start date.');
    }

    const rewardInput = (body.rewardJson && typeof body.rewardJson === 'object'
      ? body.rewardJson
      : {}) as Record<string, unknown>;
    const clampedCoins = Math.max(0, Math.min(500, Math.round(Number(rewardInput.bonus_coins ?? 0) || 0)));
    const clampedMixers = Math.max(0, Math.min(5, Math.round(Number(rewardInput.bonus_mixers ?? 0) || 0)));

    const inserted = await ctx.db
      .insert(studioEvents)
      .values({
        eventUid: generateUid('evt'),
        appId: targetApp?.id ?? null,
        title,
        description: sanitizeText(body.description, 1000),
        category,
        status,
        schedulingMode: body.schedulingMode === 'manual' ? 'manual' : 'auto',
        manualOverride: Boolean(body.manualOverride),
        startsAt: startsAtMs ? new Date(startsAtMs) : null,
        endsAt: endsAtMs ? new Date(endsAtMs) : null,
        priority: Math.max(0, Math.min(100, Math.round(Number(body.priority ?? 10) || 10))),
        themeKey: sanitizeText(body.themeKey, 60),
        primaryColor: sanitizeStudioHexColor(body.primaryColor, STUDIO_BRAND_IDENTITY.defaultPrimaryHex),
        accentColor: sanitizeStudioHexColor(body.accentColor, STUDIO_BRAND_IDENTITY.defaultAccentHex),
        badgeText: sanitizeText(body.badgeText || 'EVENT', 32),
        bannerTitle: sanitizeText(body.bannerTitle || title, 120),
        bannerMessage: sanitizeText(body.bannerMessage, 320),
        ctaLabel: sanitizeText(body.ctaLabel || 'Play Now', 40),
        actionType,
        actionTarget,
        rewardJson: { bonus_coins: clampedCoins, bonus_mixers: clampedMixers },
        notificationTitle: sanitizeText(body.notificationTitle, 100),
        notificationBody: sanitizeText(body.notificationBody, 500),
        regionTag: sanitizeText(body.regionTag || 'global', 60),
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.event.created',
      module: 'zytrocore_studio',
      targetType: 'studio_event',
      targetId: inserted[0].id,
      details: { title, category, status, appId: targetApp?.id ?? null },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ data: inserted[0] }, 201);
  });

  router.patch('/api/studio/events/:eventId', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const eventId = Number(ctx.params.eventId);
    const existingRows = await ctx.db
      .select()
      .from(studioEvents)
      .where(eq(studioEvents.id, eventId))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) return errorResponse(404, 'Event not found.');

    const body = await readJsonBody<Record<string, unknown>>(ctx.request);
    const updates: Partial<typeof studioEvents.$inferInsert> = { updatedAt: new Date() };

    if (body.title !== undefined) {
      const t = sanitizeText(body.title, 120);
      if (!t) return errorResponse(400, 'Event title cannot be empty.');
      updates.title = t;
    }
    if (body.description !== undefined) updates.description = sanitizeText(body.description, 1000);
    if (body.category !== undefined && STUDIO_EVENT_CATEGORIES.includes(body.category as StudioEventCategory)) {
      updates.category = body.category as StudioEventCategory;
    }
    if (body.status !== undefined && STUDIO_EVENT_STATUSES.includes(body.status as StudioEventStatus)) {
      updates.status = body.status as StudioEventStatus;
    }
    if (body.schedulingMode !== undefined) {
      updates.schedulingMode = body.schedulingMode === 'manual' ? 'manual' : 'auto';
    }
    if (typeof body.manualOverride === 'boolean') updates.manualOverride = body.manualOverride;
    if (body.startsAt !== undefined) {
      const ms = parseOptionalDateMs(body.startsAt);
      updates.startsAt = ms ? new Date(ms) : null;
    }
    if (body.endsAt !== undefined) {
      const ms = parseOptionalDateMs(body.endsAt);
      updates.endsAt = ms ? new Date(ms) : null;
    }
    if (body.priority !== undefined) {
      updates.priority = Math.max(0, Math.min(100, Math.round(Number(body.priority) || 0)));
    }
    if (body.primaryColor !== undefined) {
      updates.primaryColor = sanitizeStudioHexColor(body.primaryColor, existing.primaryColor);
    }
    if (body.accentColor !== undefined) {
      updates.accentColor = sanitizeStudioHexColor(body.accentColor, existing.accentColor);
    }
    if (body.badgeText !== undefined) updates.badgeText = sanitizeText(body.badgeText, 32);
    if (body.bannerTitle !== undefined) updates.bannerTitle = sanitizeText(body.bannerTitle, 120);
    if (body.bannerMessage !== undefined) updates.bannerMessage = sanitizeText(body.bannerMessage, 320);
    if (body.regionTag !== undefined) updates.regionTag = sanitizeText(body.regionTag, 60);
    if (body.themeKey !== undefined) updates.themeKey = sanitizeText(body.themeKey, 60);

    const updated = await ctx.db
      .update(studioEvents)
      .set(updates)
      .where(eq(studioEvents.id, eventId))
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.event.updated',
      module: 'zytrocore_studio',
      targetType: 'studio_event',
      targetId: eventId,
      details: { fields: Object.keys(updates) },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ data: updated[0] });
  });

  router.delete('/api/studio/events/:eventId', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const eventId = Number(ctx.params.eventId);
    const existingRows = await ctx.db
      .select()
      .from(studioEvents)
      .where(eq(studioEvents.id, eventId))
      .limit(1);
    if (!existingRows[0]) return errorResponse(404, 'Event not found.');

    await ctx.db.delete(studioEvents).where(eq(studioEvents.id, eventId));
    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.event.deleted',
      module: 'zytrocore_studio',
      targetType: 'studio_event',
      targetId: eventId,
      details: { title: existingRows[0].title },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ deleted: true });
  });

  // ── Game Asset Registry CRUD (Strict HTTPS & MIME/Size Validation) ─────────
  router.get('/api/studio/assets', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const appIdParam = parseAppId(ctx.url.searchParams.get('appId'));
    const assetType = ctx.url.searchParams.get('assetType') || '';
    const search = (ctx.url.searchParams.get('search') || '').trim().toLowerCase();

    const conditions = [];
    if (appIdParam) conditions.push(eq(studioAssets.appId, appIdParam));
    if (assetType && STUDIO_ASSET_TYPES.includes(assetType as StudioAssetType)) {
      conditions.push(eq(studioAssets.assetType, assetType));
    }

    const rows = await ctx.db
      .select()
      .from(studioAssets)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(studioAssets.updatedAt));

    const filtered = search
      ? rows.filter((r) => `${r.name} ${r.assetType} ${r.versionTag} ${r.altText}`.toLowerCase().includes(search))
      : rows;

    return jsonResponse({ data: filtered });
  });

  router.post('/api/studio/assets', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const body = await readJsonBody<Record<string, unknown>>(ctx.request);
    const name = sanitizeText(body.name, 120);
    if (!name) return errorResponse(400, 'Asset name is required.');

    const assetType = STUDIO_ASSET_TYPES.includes(body.assetType as StudioAssetType)
      ? (body.assetType as StudioAssetType)
      : 'banner';
    const urlCheck = validateStrictHttpsUrl(body.url, { allowEmpty: false, rejectPlaceholders: true });
    if (!urlCheck.ok) return errorResponse(400, `url: ${urlCheck.error}`);

    const mimeType = sanitizeText(body.mimeType || 'image/png', 60).toLowerCase();
    if (!ALLOWED_ASSET_MIME_TYPES.includes(mimeType as (typeof ALLOWED_ASSET_MIME_TYPES)[number])) {
      return errorResponse(400, 'Only PNG, JPEG, WEBP, or SVG image MIME types are allowed.');
    }

    const sizeBytes = Math.max(0, Math.round(Number(body.sizeBytes ?? 0) || 0));
    const maxAllowed = assetType === 'banner' ? MAX_FCM_BANNER_BYTES : MAX_STUDIO_ASSET_BYTES;
    if (sizeBytes > maxAllowed) {
      return errorResponse(
        400,
        `Asset size exceeds limit (${Math.round(maxAllowed / (1024 * 1024))} MB max for ${assetType}).`
      );
    }

    const appId = parseAppId(body.appId);
    if (appId) {
      const accessFail = await requireAppAccess(ctx, appId, 'apps.manage');
      if (accessFail) return accessFail;
    }
    const targetApp = appId ? await resolveDefaultCandyApp(ctx, appId) : await resolveDefaultCandyApp(ctx, null);

    let fileId: number | null = null;
    if (body.fileId !== undefined && body.fileId !== null && body.fileId !== '') {
      const candidateFileId = Number(body.fileId);
      const fileRows = await ctx.db.select().from(files).where(eq(files.id, candidateFileId)).limit(1);
      const f = fileRows[0];
      if (!f || f.deletedAt) return errorResponse(404, 'Referenced file was not found.');
      if (targetApp && f.appId !== null && f.appId !== targetApp.id) {
        return errorResponse(403, 'Cross-app isolation violation: referenced file belongs to another app.');
      }
      fileId = f.id;
    }

    const inserted = await ctx.db
      .insert(studioAssets)
      .values({
        assetUid: generateUid('ast'),
        appId: targetApp?.id ?? null,
        fileId,
        name,
        assetType,
        url: urlCheck.url,
        mimeType,
        sizeBytes,
        widthPx: body.widthPx ? Math.max(1, Math.round(Number(body.widthPx))) : null,
        heightPx: body.heightPx ? Math.max(1, Math.round(Number(body.heightPx))) : null,
        altText: sanitizeText(body.altText || name, 180),
        clientSupport: assetClientSupportForType(assetType),
        versionTag: sanitizeText(body.versionTag || 'v1', 32),
        status: 'active',
        replacesAssetId: body.replacesAssetId ? Number(body.replacesAssetId) : null,
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.asset.created',
      module: 'zytrocore_studio',
      targetType: 'studio_asset',
      targetId: inserted[0].id,
      details: { name, assetType, mimeType, sizeBytes, appId: targetApp?.id ?? null },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ data: inserted[0] }, 201);
  });

  router.delete('/api/studio/assets/:assetId', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const assetId = Number(ctx.params.assetId);
    const existingRows = await ctx.db
      .select()
      .from(studioAssets)
      .where(eq(studioAssets.id, assetId))
      .limit(1);
    if (!existingRows[0]) return errorResponse(404, 'Asset not found.');

    await ctx.db.delete(studioAssets).where(eq(studioAssets.id, assetId));
    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.asset.deleted',
      module: 'zytrocore_studio',
      targetType: 'studio_asset',
      targetId: assetId,
      details: { name: existingRows[0].name, assetType: existingRows[0].assetType },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ deleted: true });
  });

  // ── Draft -> Validate -> Preview -> Confirm -> Publish -> Verify -> Rollback ─
  router.get('/api/studio/revisions', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const appIdParam = parseAppId(ctx.url.searchParams.get('appId'));
    const targetApp = await resolveDefaultCandyApp(ctx, appIdParam);

    const rows = await ctx.db
      .select()
      .from(studioConfigRevisions)
      .where(targetApp ? eq(studioConfigRevisions.appId, targetApp.id) : undefined)
      .orderBy(desc(studioConfigRevisions.revisionNumber), desc(studioConfigRevisions.id))
      .limit(50);

    return jsonResponse({ data: rows });
  });

  router.post('/api/studio/revisions/draft', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const body = await readJsonBody<{
      appId?: number | null;
      label?: string;
      changeSummary?: string;
      snapshot?: Record<string, unknown>;
    }>(ctx.request);

    const targetApp = await resolveDefaultCandyApp(ctx, parseAppId(body.appId));
    if (!targetApp) {
      return errorResponse(404, 'No connected application found. Connect Candy Mind Match first.');
    }
    const accessFail = await requireAppAccess(ctx, targetApp.id, 'apps.manage');
    if (accessFail) return accessFail;

    const liveBefore = await buildLiveSnapshotForApp(ctx, targetApp);
    const snapshot = body.snapshot && typeof body.snapshot === 'object'
      ? { ...liveBefore, ...body.snapshot }
      : liveBefore;
    const diff = computeConfigDiff(liveBefore, snapshot);

    const latestRows = await ctx.db
      .select({ revisionNumber: studioConfigRevisions.revisionNumber })
      .from(studioConfigRevisions)
      .where(eq(studioConfigRevisions.appId, targetApp.id))
      .orderBy(desc(studioConfigRevisions.revisionNumber))
      .limit(1);
    const nextNumber = (latestRows[0]?.revisionNumber ?? 0) + 1;

    const inserted = await ctx.db
      .insert(studioConfigRevisions)
      .values({
        revisionUid: generateUid('rev'),
        appId: targetApp.id,
        revisionNumber: nextNumber,
        label: sanitizeText(body.label || `Revision #${nextNumber}`, 120),
        changeSummary: sanitizeText(body.changeSummary || `${diff.length} field(s) modified`, 400),
        status: 'draft',
        snapshotJson: snapshot,
        diffJson: diff,
        validationJson: {},
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.revision.draft_created',
      module: 'zytrocore_studio',
      targetType: 'studio_config_revision',
      targetId: inserted[0].id,
      details: { appId: targetApp.id, revisionNumber: nextNumber, diffCount: diff.length },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ data: inserted[0] }, 201);
  });

  router.post('/api/studio/revisions/:revId/validate', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const revId = Number(ctx.params.revId);
    const rows = await ctx.db
      .select()
      .from(studioConfigRevisions)
      .where(eq(studioConfigRevisions.id, revId))
      .limit(1);
    const rev = rows[0];
    if (!rev) return errorResponse(404, 'Revision not found.');

    const validation = validateRevisionSnapshot(rev.snapshotJson || {});
    const nextStatus = validation.valid && rev.status === 'draft' ? 'validated' : rev.status;

    const updated = await ctx.db
      .update(studioConfigRevisions)
      .set({
        status: nextStatus,
        validationJson: {
          ...validation,
          checkedAt: new Date().toISOString(),
        },
        updatedAt: new Date(),
      })
      .where(eq(studioConfigRevisions.id, revId))
      .returning();

    return jsonResponse({ data: updated[0], validation });
  });

  router.post('/api/studio/revisions/:revId/publish', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const revId = Number(ctx.params.revId);
    const rows = await ctx.db
      .select()
      .from(studioConfigRevisions)
      .where(eq(studioConfigRevisions.id, revId))
      .limit(1);
    const rev = rows[0];
    if (!rev || !rev.appId) return errorResponse(404, 'Revision not found.');

    const accessFail = await requireAppAccess(ctx, rev.appId, 'apps.manage');
    if (accessFail) return accessFail;

    const validation = validateRevisionSnapshot(rev.snapshotJson || {});
    if (!validation.valid) {
      return errorResponse(400, `Cannot publish invalid revision: ${validation.errors.join(' ')}`);
    }

    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, rev.appId))
      .limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Target app not found.');

    await applySnapshotToApp(ctx, app, rev.snapshotJson || {});

    const updated = await ctx.db
      .update(studioConfigRevisions)
      .set({
        status: 'published',
        validationJson: { ...validation, checkedAt: new Date().toISOString() },
        publishedBy: ctx.adminUser!.id,
        publishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(studioConfigRevisions.id, revId))
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.revision.published',
      module: 'zytrocore_studio',
      targetType: 'studio_config_revision',
      targetId: revId,
      details: { appId: rev.appId, revisionNumber: rev.revisionNumber, warnings: validation.warnings },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ data: updated[0], validation });
  });

  router.post('/api/studio/revisions/:revId/verify', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const revId = Number(ctx.params.revId);
    const rows = await ctx.db
      .select()
      .from(studioConfigRevisions)
      .where(eq(studioConfigRevisions.id, revId))
      .limit(1);
    const rev = rows[0];
    if (!rev || !rev.appId) return errorResponse(404, 'Revision not found.');

    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, rev.appId))
      .limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Target app not found.');

    const [rcRows, flagRows] = await Promise.all([
      ctx.db.select().from(appRemoteConfigs).where(eq(appRemoteConfigs.appId, app.id)).limit(1),
      ctx.db
        .select({
          key: featureFlags.key,
          isEnabled: featureFlags.isEnabled,
          rolloutPercentage: featureFlags.rolloutPercentage,
          appId: featureFlags.appId,
        })
        .from(featureFlags),
    ]);
    const payload = buildRemoteConfigPayload({
      app,
      remoteConfig: rcRows[0] ?? null,
      flags: flagRows.filter((f) => f.appId === app.id || f.appId === null),
      origin: ctx.url.origin,
    });
    const brandingPayload = formatBrandingForSdk(
      { ...app, packageName: app.packageName || app.packageOrDomain || '' },
      ctx.url.origin
    );
    const serialized = JSON.stringify(payload);
    const hash = await computeSha256(serialized);
    const now = new Date();

    const updated = await ctx.db
      .update(studioConfigRevisions)
      .set({
        verifyStatus: 'backend_verified',
        verifySha256: hash,
        verifyAt: now,
        verifyDetailsJson: {
          endpoint: '/api/v1/sdk/remote-config',
          cacheControl: 'no-store, no-cache, must-revalidate, max-age=0',
          payloadBytes: serialized.length,
          brandingHeadline: brandingPayload.headline,
          liveDeviceVerified: false,
          note: 'Backend payload hash verified locally. Live Android receipt requires device sync check.',
        },
        updatedAt: now,
      })
      .where(eq(studioConfigRevisions.id, revId))
      .returning();

    return jsonResponse({ data: updated[0], verifySha256: hash, payload });
  });

  router.post('/api/studio/revisions/:revId/rollback', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const revId = Number(ctx.params.revId);
    const rows = await ctx.db
      .select()
      .from(studioConfigRevisions)
      .where(eq(studioConfigRevisions.id, revId))
      .limit(1);
    const targetRev = rows[0];
    if (!targetRev || !targetRev.appId) return errorResponse(404, 'Revision not found.');

    const accessFail = await requireAppAccess(ctx, targetRev.appId, 'apps.manage');
    if (accessFail) return accessFail;

    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, targetRev.appId))
      .limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Target app not found.');

    const liveBefore = await buildLiveSnapshotForApp(ctx, app);
    await applySnapshotToApp(ctx, app, targetRev.snapshotJson || {});

    const latestRows = await ctx.db
      .select({ revisionNumber: studioConfigRevisions.revisionNumber })
      .from(studioConfigRevisions)
      .where(eq(studioConfigRevisions.appId, targetRev.appId))
      .orderBy(desc(studioConfigRevisions.revisionNumber))
      .limit(1);
    const nextNumber = (latestRows[0]?.revisionNumber ?? 0) + 1;

    await ctx.db
      .update(studioConfigRevisions)
      .set({ status: 'rolled_back', updatedAt: new Date() })
      .where(eq(studioConfigRevisions.id, revId));

    const rollbackEntry = await ctx.db
      .insert(studioConfigRevisions)
      .values({
        revisionUid: generateUid('rev'),
        appId: targetRev.appId,
        revisionNumber: nextNumber,
        label: `Rollback to Rev #${targetRev.revisionNumber}`,
        changeSummary: `Restored configuration from "${targetRev.label}"`,
        status: 'published',
        snapshotJson: targetRev.snapshotJson || {},
        diffJson: computeConfigDiff(liveBefore, targetRev.snapshotJson || {}),
        validationJson: { valid: true, errors: [], warnings: [], rollback: true },
        rollbackOfId: targetRev.id,
        createdBy: ctx.adminUser!.id,
        publishedBy: ctx.adminUser!.id,
        publishedAt: new Date(),
      })
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'studio.revision.rolled_back',
      module: 'zytrocore_studio',
      targetType: 'studio_config_revision',
      targetId: rollbackEntry[0].id,
      details: { appId: targetRev.appId, restoredFromRevisionId: revId },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ data: rollbackEntry[0] });
  });

  // ── Public SDK Feed for Future APK Builds (no-store) ───────────────────────
  router.get('/api/v1/sdk/studio-events', async (ctx: WorkerContext) => {
    const pkg = normalizePackageName(
      ctx.url.searchParams.get('package_name') || ctx.request.headers.get('x-package-name') || ''
    );
    const appRows = pkg
      ? await ctx.db
          .select()
          .from(connectedApps)
          .where(eq(connectedApps.packageName, pkg))
          .limit(1)
      : [];
    const targetApp = appRows[0] ?? null;

    const rows = await ctx.db
      .select()
      .from(studioEvents)
      .where(targetApp ? eq(studioEvents.appId, targetApp.id) : undefined)
      .orderBy(desc(studioEvents.priority));

    const nowMs = Date.now();
    const events = rows
      .map((e) => ({
        event_uid: e.eventUid,
        title: e.title,
        category: e.category,
        badge_text: e.badgeText,
        banner_title: e.bannerTitle,
        banner_message: e.bannerMessage,
        cta_label: e.ctaLabel,
        action_type: e.actionType,
        action_target: e.actionTarget,
        primary_color: e.primaryColor,
        accent_color: e.accentColor,
        theme_key: e.themeKey,
        region_tag: e.regionTag,
        starts_at_ms: e.startsAt ? new Date(e.startsAt).getTime() : null,
        ends_at_ms: e.endsAt ? new Date(e.endsAt).getTime() : null,
        effective_status: resolveEventEffectiveStatus({
          status: e.status,
          schedulingMode: e.schedulingMode,
          manualOverride: e.manualOverride,
          startsAtMs: e.startsAt ? new Date(e.startsAt).getTime() : null,
          endsAtMs: e.endsAt ? new Date(e.endsAt).getTime() : null,
          nowMs,
        }),
      }))
      .filter((e) => e.effective_status === 'active' || e.effective_status === 'scheduled');

    return jsonResponse({
      success: true,
      server_time_ms: nowMs,
      client_note: 'Optional live-ops events feed for future APK updates. Not currently polled by Candy Mind Match v1.2.0.',
      events,
    });
  });
}
