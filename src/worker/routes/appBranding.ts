import { eq } from 'drizzle-orm';
import { appRemoteConfigs, connectedApps, files } from '../../db/schema.ts';
import {
  extractAppBranding,
  formatBrandingForAdmin,
  formatBrandingForSdk,
  sanitizeBrandingInput,
  withAppBrandingSettings,
} from '../../lib/appBranding.ts';
import { buildSdkMediaPath } from '../../lib/products.ts';
import { validateHttpsUrlInput } from '../../lib/packageSync.ts';
import { writeAuditLog } from '../audit.ts';
import { requireAppAccess } from '../auth.ts';
import { errorResponse, jsonResponse, readJsonBody } from '../http.ts';
import type { WorkerRouter } from '../router.ts';
import type { WorkerContext } from '../types.ts';
import { dispatchWebhooksForEvent } from './multiAppAndSdk.ts';
import { resolveSdkAppForPackageRead } from './packageSync.ts';

function parseOptionalPositiveInt(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

async function resolveAndPromoteBrandingMediaFile(
  ctx: WorkerContext,
  appId: number,
  rawFileId: number | null,
  fieldLabel: string
): Promise<
  | { ok: true; fileId: number | null; mediaPath: string }
  | { ok: false; response: Response }
> {
  if (!rawFileId) {
    return { ok: true, fileId: null, mediaPath: '' };
  }

  const fileRows = await ctx.db
    .select()
    .from(files)
    .where(eq(files.id, rawFileId))
    .limit(1);
  const fileRow = fileRows[0];
  if (!fileRow || fileRow.deletedAt) {
    return { ok: false, response: errorResponse(404, `Referenced ${fieldLabel} image asset was not found.`) };
  }
  if (fileRow.appId !== null && fileRow.appId !== appId) {
    return {
      ok: false,
      response: errorResponse(
        403,
        `Cross-app isolation violation: Referenced ${fieldLabel} image belongs to a different application.`
      ),
    };
  }
  if (!fileRow.mimeType.startsWith('image/')) {
    return {
      ok: false,
      response: errorResponse(
        400,
        `Referenced ${fieldLabel} file must be an image (PNG, JPEG, WEBP, or SVG).`
      ),
    };
  }

  await ctx.db
    .update(files)
    .set({
      isPublic: true,
      usageCount: Number(fileRow.usageCount || 0) + 1,
    })
    .where(eq(files.id, fileRow.id));

  return {
    ok: true,
    fileId: fileRow.id,
    mediaPath: buildSdkMediaPath(fileRow.id, fileRow.originalName),
  };
}

async function handleSaveAppBranding(ctx: WorkerContext): Promise<Response> {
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
  const rawNameProvided =
    body.appName !== undefined ||
    body.app_name !== undefined ||
    body.name !== undefined ||
    (body.branding &&
      typeof body.branding === 'object' &&
      !Array.isArray(body.branding) &&
      ('appName' in body.branding || 'app_name' in body.branding));

  const linksObj =
    body.links && typeof body.links === 'object' && !Array.isArray(body.links)
      ? (body.links as Record<string, unknown>)
      : {};
  const urlChecks: Array<[unknown, string]> = [
    [body.websiteUrl ?? body.website_url ?? linksObj.websiteUrl ?? linksObj.website_url, 'Website URL'],
    [
      body.privacyPolicyUrl ??
        body.privacy_policy_url ??
        linksObj.privacyPolicyUrl ??
        linksObj.privacy_policy_url,
      'Privacy Policy URL',
    ],
    [body.termsUrl ?? body.terms_url ?? linksObj.termsUrl ?? linksObj.terms_url, 'Terms URL'],
    [
      body.playStoreUrl ??
        body.play_store_url ??
        linksObj.playStoreUrl ??
        linksObj.play_store_url,
      'Play Store URL',
    ],
    [
      body.appStoreUrl ?? body.app_store_url ?? linksObj.appStoreUrl ?? linksObj.app_store_url,
      'App Store URL',
    ],
  ];
  for (const [val, label] of urlChecks) {
    if (val !== undefined) {
      const check = validateHttpsUrlInput(val, label);
      if (check.error) return errorResponse(400, check.error);
    }
  }

  const existingBranding = extractAppBranding(app.settingsJson);
  const sanitized = sanitizeBrandingInput(body, existingBranding, { bumpRevision: true });

  if (rawNameProvided && !sanitized.appName) {
    return errorResponse(400, 'App name cannot be empty.');
  }

  // Promote and verify any uploaded media file IDs for Logo, Home Screen, and Splash Screen
  const logoFileRequested =
    body.logoFileId !== undefined ||
    body.logo_file_id !== undefined ||
    (sanitized.branding.logoFileId !== null &&
      sanitized.branding.logoFileId !== existingBranding.logoFileId);
  if (logoFileRequested && sanitized.branding.logoFileId) {
    const resolved = await resolveAndPromoteBrandingMediaFile(
      ctx,
      appId,
      sanitized.branding.logoFileId,
      'app logo'
    );
    if (!resolved.ok) return resolved.response;
    sanitized.branding.logoFileId = resolved.fileId;
    if (!sanitized.branding.logoUrl || body.logoUrl === undefined && body.logo_url === undefined) {
      sanitized.branding.logoUrl = resolved.mediaPath;
    } else if (resolved.mediaPath && sanitized.branding.logoUrl.startsWith('/api/v1/sdk/media/')) {
      sanitized.branding.logoUrl = resolved.mediaPath;
    }
  } else if (
    (body.logoFileId !== undefined || body.logo_file_id !== undefined) &&
    parseOptionalPositiveInt(body.logoFileId ?? body.logo_file_id) === null
  ) {
    sanitized.branding.logoFileId = null;
  }

  const homeObj =
    (body.homeScreen as Record<string, unknown> | undefined) ??
    (body.home_screen as Record<string, unknown> | undefined);
  const homeFileRequested =
    body.homeImageFileId !== undefined ||
    body.home_image_file_id !== undefined ||
    (homeObj && (homeObj.imageFileId !== undefined || homeObj.image_file_id !== undefined)) ||
    (sanitized.branding.homeImageFileId !== null &&
      sanitized.branding.homeImageFileId !== existingBranding.homeImageFileId);
  if (homeFileRequested && sanitized.branding.homeImageFileId) {
    const resolved = await resolveAndPromoteBrandingMediaFile(
      ctx,
      appId,
      sanitized.branding.homeImageFileId,
      'home screen photo'
    );
    if (!resolved.ok) return resolved.response;
    sanitized.branding.homeImageFileId = resolved.fileId;
    if (
      !sanitized.branding.homeImageUrl ||
      (body.homeImageUrl === undefined && body.home_image_url === undefined)
    ) {
      sanitized.branding.homeImageUrl = resolved.mediaPath;
    } else if (
      resolved.mediaPath &&
      sanitized.branding.homeImageUrl.startsWith('/api/v1/sdk/media/')
    ) {
      sanitized.branding.homeImageUrl = resolved.mediaPath;
    }
  }

  const splashObj = body.splash as Record<string, unknown> | undefined;
  const splashFileRequested =
    body.splashImageFileId !== undefined ||
    body.splash_image_file_id !== undefined ||
    (splashObj && (splashObj.imageFileId !== undefined || splashObj.image_file_id !== undefined)) ||
    (sanitized.branding.splashImageFileId !== null &&
      sanitized.branding.splashImageFileId !== existingBranding.splashImageFileId);
  if (splashFileRequested && sanitized.branding.splashImageFileId) {
    const resolved = await resolveAndPromoteBrandingMediaFile(
      ctx,
      appId,
      sanitized.branding.splashImageFileId,
      'loading/splash screen'
    );
    if (!resolved.ok) return resolved.response;
    sanitized.branding.splashImageFileId = resolved.fileId;
    if (
      !sanitized.branding.splashImageUrl ||
      (body.splashImageUrl === undefined && body.splash_image_url === undefined)
    ) {
      sanitized.branding.splashImageUrl = resolved.mediaPath;
    } else if (
      resolved.mediaPath &&
      sanitized.branding.splashImageUrl.startsWith('/api/v1/sdk/media/')
    ) {
      sanitized.branding.splashImageUrl = resolved.mediaPath;
    }
  }

  const now = new Date();
  sanitized.branding.updatedAt = now.toISOString();

  const nextAppName = sanitized.appName || app.name;
  const nextSettingsJson = withAppBrandingSettings(app.settingsJson, sanitized.branding);

  const updatedRows = await ctx.db
    .update(connectedApps)
    .set({
      name: nextAppName,
      settingsJson: nextSettingsJson,
      updatedAt: now,
    })
    .where(eq(connectedApps.id, appId))
    .returning();
  const updatedApp = updatedRows[0] || {
    ...app,
    name: nextAppName,
    settingsJson: nextSettingsJson,
    updatedAt: now,
  };

  await ctx.db
    .update(appRemoteConfigs)
    .set({ updatedAt: now })
    .where(eq(appRemoteConfigs.appId, appId))
    .catch(() => {});

  const origin = new URL(ctx.request.url).origin;
  const adminPayload = formatBrandingForAdmin(updatedApp, origin);
  const sdkPayload = formatBrandingForSdk(updatedApp, origin);

  await writeAuditLog(ctx.db, {
    actorId: ctx.adminUser!.id,
    actorEmail: ctx.adminUser!.email,
    action: 'apps.branding.updated',
    module: 'apps',
    targetType: 'connected_app',
    targetId: appId,
    details: {
      appId,
      package_name: updatedApp.packageName || updatedApp.packageOrDomain,
      app_name: updatedApp.name,
      theme_mode: sdkPayload.theme_mode,
      revision: sdkPayload.revision,
      has_logo: Boolean(sdkPayload.logo_url),
      has_home_image: Boolean(sdkPayload.home_image_url),
      has_splash_image: Boolean(sdkPayload.splash_image_url),
    },
    ipAddress: ctx.clientIp,
    userAgent: ctx.userAgent,
  });

  await dispatchWebhooksForEvent(
    ctx,
    appId,
    'app.branding_updated',
    sdkPayload,
    updatedApp.appUid
  ).catch(() => {});

  return jsonResponse({
    ok: true,
    branding: adminPayload,
    sdkBranding: sdkPayload,
    synced_at: now.toISOString(),
  });
}

export function registerAppBrandingRoutes(router: WorkerRouter): void {
  router.get('/api/apps/:id/branding', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const rows = await ctx.db
      .select()
      .from(connectedApps)
      .where(eq(connectedApps.id, appId))
      .limit(1);
    const app = rows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const origin = new URL(ctx.request.url).origin;
    return jsonResponse({
      branding: formatBrandingForAdmin(app, origin),
    });
  });

  router.put('/api/apps/:id/branding', handleSaveAppBranding);
  router.patch('/api/apps/:id/branding', handleSaveAppBranding);

  // Connected App -> Public / Key-verified Live Branding & Theme Sync Endpoint
  router.get('/api/v1/sdk/branding', async (ctx: WorkerContext) => {
    const resolved = await resolveSdkAppForPackageRead(ctx);
    if (!resolved.ok) return resolved.response;

    const { app, packageName } = resolved;
    const origin = new URL(ctx.request.url).origin;
    const payload = formatBrandingForSdk(
      { ...app, packageName: packageName || app.packageName },
      origin
    );

    return jsonResponse({
      ok: true,
      ...payload,
      branding: payload,
      data: payload,
      synced_at: new Date().toISOString(),
    });
  });
}
