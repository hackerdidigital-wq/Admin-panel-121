import { and, desc, eq, gte, inArray, sql, type SQL } from 'drizzle-orm';
import {
  adConfigs,
  apiLogs,
  appAnnouncements,
  appApiKeys,
  appCollections,
  appEvents,
  appHeartbeats,
  appModules,
  appProducts,
  appReleases,
  appRemoteConfigs,
  appUsers,
  connectedApps,
  contentItems,
  featureFlags,
  notifications,
  roles,
  supportTickets,
  transactions,
  userAppPermissions,
  users,
  webhookDeliveries,
  webhooks,
} from '../../db/schema.ts';
import { ensureSystemSeeded } from '../../db/seed.ts';
import {
  buildBackendNamespace,
  generateCollectionMigrationSql,
  inspectAppSpecification,
  type CollectionFieldSpec,
  type IntegrationMode,
} from '../../lib/appDiscovery.ts';
import { formatBrandingForAdmin, formatBrandingForSdk } from '../../lib/appBranding.ts';
import { toCsv } from '../../lib/csv.ts';
import {
  CANDY_MIND_MATCH_DEFAULTS,
  CANDY_MIND_MATCH_PACKAGE,
  buildCandyMindMatchSyncedSettings,
  derivePackageNameFromInput,
  extractAdControls,
  extractAnnouncementMetaMap,
  extractAppLinksConfig,
  extractAppVersionCode,
  extractConnectionConfig,
  extractFirebaseMetadata,
  extractVersionGateExtraConfig,
  isValidPackageNameFormat,
  normalizePackageName,
  parseQuickConnectJson,
  parseVersionCode,
  resolveSafeForceUpdate,
  sanitizeAdControlsPatch,
  sanitizeConnectionConfig,
  sanitizeHttpsUrl,
  validateFirebaseAppId,
  validateFirebaseProjectId,
  validateFirebaseProjectNumber,
  validateFirebaseStorageBucket,
  withAdControlsSettings,
  withConnectionSettings,
} from '../../lib/packageSync.ts';
import {
  extractPublicPushConfig,
  redactPushSecretsFromSettingsJson,
  withUpsertedPushDeviceToken,
} from '../../lib/pushNotifications.ts';
import { encryptPushSecret } from '../../lib/pushCrypto.ts';
import { hashFcmToken, maskFcmToken } from '../../lib/pushSystem.ts';
import { signSdkUserToken } from '../../lib/offerAuth.ts';
import { computeSha256, generateSessionToken, generateUid, sanitizeText } from '../../lib/security.ts';
import { parsePaginationQuery, slugify } from '../../lib/validation.ts';
import {
  buildRemoteConfigPayload,
  formatAnnouncementRow,
} from './packageSync.ts';
import { writeAuditLog } from '../audit.ts';
import { requireAppAccess, requirePermission } from '../auth.ts';
import { errorResponse, jsonResponse, queryRecord, readJsonBody } from '../http.ts';
import type { WorkerRouter } from '../router.ts';
import type { WorkerContext } from '../types.ts';

export const VALID_PLATFORMS = ['android', 'unity', 'game', 'website', 'ios', 'api'] as const;
const VALID_APP_STATUSES = ['connected', 'disconnected', 'maintenance'] as const;
export const VALID_KEY_SCOPES = [
  'config:read',
  'users:write',
  'events:write',
  'commerce:write',
  'data:read',
  'data:write',
  'storage:write',
  'admin:sync',
  '*',
] as const;
export const DEFAULT_KEY_SCOPES = [
  'config:read',
  'users:write',
  'events:write',
  'commerce:write',
  'data:read',
  'data:write',
  'storage:write',
] as const;
const VALID_APP_USER_STATUSES = ['active', 'banned', 'suspended'] as const;
const VALID_ROLE_SCOPES = ['owner', 'admin', 'editor', 'viewer'] as const;

async function computeHmacSha256(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isValidWebhookUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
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
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function deliverSingleWebhook(
  ctx: WorkerContext,
  hook: typeof webhooks.$inferSelect,
  eventType: string,
  payload: Record<string, unknown>,
  appUid = 'global'
): Promise<{
  success: boolean;
  statusCode: number;
  durationMs: number;
  responseBody: string;
  errorMessage: string;
}> {
  const started = Date.now();
  const bodyStr = JSON.stringify({
    event: eventType,
    appId: hook.appId,
    appUid,
    timestamp: new Date().toISOString(),
    data: payload,
  });

  let statusCode = 0;
  let responseBody = '';
  let success = false;
  let errorMessage = '';

  if (!isValidWebhookUrl(hook.targetUrl)) {
    return {
      success: false,
      statusCode: 0,
      durationMs: 0,
      responseBody: '',
      errorMessage: 'Blocked non-public or invalid webhook target URL.',
    };
  }

  try {
    const signature = await computeHmacSha256(hook.signingSecret, bodyStr);
    const res = await fetch(hook.targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Aegis-Webhook-Dispatcher/1.0',
        'X-Aegis-Event': eventType,
        'X-Aegis-App-Id': appUid,
        'X-Aegis-Signature': `sha256=${signature}`,
      },
      body: bodyStr,
      signal: AbortSignal.timeout(8000),
    });
    statusCode = res.status;
    success = res.ok;
    responseBody = (await res.text()).slice(0, 500);
    if (!res.ok) {
      errorMessage = `HTTP ${res.status}`;
    }
  } catch (err) {
    errorMessage = err instanceof Error ? err.message.slice(0, 300) : 'Webhook request failed';
  }

  const durationMs = Date.now() - started;
  const now = new Date();

  await ctx.db
    .insert(webhookDeliveries)
    .values({
      webhookId: hook.id,
      appId: hook.appId,
      eventType,
      payload,
      statusCode,
      responseBody,
      durationMs,
      success,
      errorMessage,
    })
    .catch(() => {});

  await ctx.db
    .update(webhooks)
    .set({
      lastStatusCode: statusCode,
      lastTriggeredAt: now,
      updatedAt: now,
    })
    .where(eq(webhooks.id, hook.id))
    .catch(() => {});

  return { success, statusCode, durationMs, responseBody, errorMessage };
}

export async function dispatchWebhooksForEvent(
  ctx: WorkerContext,
  appId: number | null,
  eventType: string,
  payload: Record<string, unknown>,
  appUid = 'global'
): Promise<void> {
  const candidates = await ctx.db
    .select()
    .from(webhooks)
    .where(
      appId !== null
        ? and(eq(webhooks.isActive, true), sql`(${webhooks.appId} = ${appId} OR ${webhooks.appId} IS NULL)`)
        : and(eq(webhooks.isActive, true), sql`${webhooks.appId} IS NULL`)
    );

  const matched = candidates.filter((hook) => {
    const events = Array.isArray(hook.events) ? hook.events : ['*'];
    return events.includes('*') || events.includes(eventType);
  });

  if (matched.length === 0) return;

  const job = Promise.all(
    matched.map((hook) => deliverSingleWebhook(ctx, hook, eventType, payload, appUid))
  ).catch(() => {});

  if (ctx.executionCtx && typeof ctx.executionCtx.waitUntil === 'function') {
    ctx.executionCtx.waitUntil(job);
  } else {
    await job;
  }
}

function generateLiveApiKey(): string {
  return `aegis_live_${generateSessionToken().slice(0, 40)}`;
}

export async function ensureAppOfferClaimSecret(
  ctx: WorkerContext,
  app: typeof connectedApps.$inferSelect
): Promise<{ secret: string; settingsJson: Record<string, unknown> }> {
  const existingSettings =
    app.settingsJson && typeof app.settingsJson === 'object' && !Array.isArray(app.settingsJson)
      ? { ...(app.settingsJson as Record<string, unknown>) }
      : {};
  const existingSecret =
    typeof existingSettings.offerClaimSecret === 'string' && existingSettings.offerClaimSecret.length >= 32
      ? existingSettings.offerClaimSecret
      : '';
  if (existingSecret) {
    return { secret: existingSecret, settingsJson: existingSettings };
  }
  const secret = generateSessionToken();
  const nextSettings = { ...existingSettings, offerClaimSecret: secret };
  await ctx.db
    .update(connectedApps)
    .set({ settingsJson: nextSettings, updatedAt: new Date() })
    .where(eq(connectedApps.id, app.id));
  app.settingsJson = nextSettings;
  return { secret, settingsJson: nextSettings };
}

export async function authenticateSdkRequest(
  ctx: WorkerContext,
  requiredScope: (typeof VALID_KEY_SCOPES)[number],
  packageNameHint = ''
): Promise<
  | { ok: true; app: typeof connectedApps.$inferSelect; apiKeyRow: typeof appApiKeys.$inferSelect }
  | { ok: false; response: Response }
> {
  await ensureSystemSeeded(ctx.env.DB, ctx.env.GITHUB_DEFAULT_REPO || '');

  const rawAppUid = sanitizeText(
    ctx.request.headers.get('x-app-id') || ctx.url.searchParams.get('appId') || '',
    100
  );
  const rawPkgHeaderOrQuery = sanitizeText(
    packageNameHint ||
      ctx.request.headers.get('x-package-name') ||
      ctx.url.searchParams.get('package_name') ||
      ctx.url.searchParams.get('packageName') ||
      '',
    180
  );
  const normalizedPkg = normalizePackageName(rawPkgHeaderOrQuery);
  const authHeader = ctx.request.headers.get('authorization') || '';
  const bearerKey = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const rawApiKey = (ctx.request.headers.get('x-api-key') || bearerKey).trim();

  if ((!rawAppUid && !normalizedPkg) || !rawApiKey) {
    return {
      ok: false,
      response: errorResponse(
        401,
        'Unauthorized: X-App-Id (or X-Package-Name) header and API key (X-API-Key or Authorization: Bearer) are required.',
        { code: 'MISSING_CREDENTIALS', requiredScope }
      ),
    };
  }

  let app: typeof connectedApps.$inferSelect | undefined;
  if (rawAppUid) {
    const appRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(
        sql`(${connectedApps.appUid} = ${rawAppUid} OR ${connectedApps.slug} = ${rawAppUid} OR lower(${connectedApps.packageName}) = ${rawAppUid.toLowerCase()})`
      )
      .limit(1);
    app = appRows[0];
  } else if (normalizedPkg) {
    const pkgRows = await ctx.db
      .select()
      .from(connectedApps)
      .where(
        sql`(lower(${connectedApps.packageName}) = ${normalizedPkg} OR lower(trim(${connectedApps.packageOrDomain})) = ${normalizedPkg})`
      )
      .limit(1);
    app = pkgRows[0];
  }

  if (!app) {
    return {
      ok: false,
      response: errorResponse(404, 'Application not found for supplied X-App-Id or package_name.', {
        code: 'APP_NOT_FOUND',
        appUid: rawAppUid || undefined,
        package_name: normalizedPkg || undefined,
      }),
    };
  }

  if (rawAppUid && normalizedPkg) {
    const appPkg = normalizePackageName(app.packageName || app.packageOrDomain);
    if (appPkg && appPkg !== normalizedPkg) {
      return {
        ok: false,
        response: errorResponse(403, 'Forbidden: Supplied package_name does not match X-App-Id.', {
          code: 'APP_PACKAGE_MISMATCH',
          appUid: app.appUid,
          package_name: normalizedPkg,
        }),
      };
    }
  }

  ctx.sdkAppId = app.id;

  const keyHash = await computeSha256(rawApiKey);
  const keyRows = await ctx.db
    .select()
    .from(appApiKeys)
    .where(and(eq(appApiKeys.appId, app.id), eq(appApiKeys.keyHash, keyHash)))
    .limit(1);
  const apiKeyRow = keyRows[0];

  if (!apiKeyRow || !apiKeyRow.isActive || apiKeyRow.revokedAt) {
    return {
      ok: false,
      response: errorResponse(401, 'Invalid or revoked API key for this application.', {
        code: 'INVALID_OR_REVOKED_KEY',
        appUid: app.appUid,
      }),
    };
  }
  if (apiKeyRow.expiresAt && new Date(apiKeyRow.expiresAt).getTime() <= Date.now()) {
    return {
      ok: false,
      response: errorResponse(401, 'API key has expired.', {
        code: 'KEY_EXPIRED',
        appUid: app.appUid,
      }),
    };
  }

  const scopes = Array.isArray(apiKeyRow.scopes) ? apiKeyRow.scopes : [];
  if (!scopes.includes(requiredScope) && !scopes.includes('*')) {
    return {
      ok: false,
      response: errorResponse(403, `Forbidden: API key is missing required scope "${requiredScope}".`, {
        code: 'MISSING_SCOPE',
        requiredScope,
        availableScopes: scopes,
        appUid: app.appUid,
      }),
    };
  }

  if (app.status === 'disconnected') {
    return {
      ok: false,
      response: errorResponse(403, 'Application connection is currently disabled (disconnected).', {
        code: 'APP_DISCONNECTED',
        appUid: app.appUid,
      }),
    };
  }

  const now = new Date();
  await ctx.db
    .update(appApiKeys)
    .set({ lastUsedAt: now })
    .where(eq(appApiKeys.id, apiKeyRow.id))
    .catch(() => {});

  return { ok: true, app, apiKeyRow };
}

function formatAppRecord(app: typeof connectedApps.$inferSelect, origin?: string) {
  const fb = extractFirebaseMetadata(app.settingsJson);
  const connectionConfig = extractConnectionConfig(app.settingsJson, {
    integrationMode: app.integrationMode,
    backendBaseUrl: app.backendBaseUrl,
  });
  const versionCode = extractAppVersionCode(app.settingsJson);
  const branding = formatBrandingForAdmin(app, origin);
  const adControls = extractAdControls(app.settingsJson, {
    adsEnabled: app.adsEnabled,
    admobAppId: app.admobAppId,
  });
  return {
    ...app,
    settingsJson: redactPushSecretsFromSettingsJson(app.settingsJson),
    webhookSecret: undefined,
    hasWebhookSecret: Boolean(app.webhookSecret),
    logoUrl: branding.logoUrl,
    branding,
    pushConfig: extractPublicPushConfig(app.settingsJson),
    adControls,
    versionCode,
    connectionConfig,
    firebaseProjectId: fb.firebase_project_id,
    firebaseAppId: fb.firebase_app_id,
    firebaseProjectNumber: fb.firebase_project_number,
    firebaseStorageBucket: fb.firebase_storage_bucket,
  };
}

function buildAppsFilterConditions(q: Record<string, string>): SQL[] {
  const platform = sanitizeText(q.platform || 'all', 30);
  const status = sanitizeText(q.status || 'all', 30);
  const search = sanitizeText(q.search || '', 100).toLowerCase();
  const pkgFilter = normalizePackageName(q.package_name || q.packageName || '');

  const conditions: SQL[] = [];
  if (platform !== 'all' && VALID_PLATFORMS.includes(platform as (typeof VALID_PLATFORMS)[number])) {
    conditions.push(eq(connectedApps.platform, platform));
  }
  if (status !== 'all' && VALID_APP_STATUSES.includes(status as (typeof VALID_APP_STATUSES)[number])) {
    conditions.push(eq(connectedApps.status, status));
  }
  if (pkgFilter) {
    conditions.push(
      sql`(lower(${connectedApps.packageName}) = ${pkgFilter} OR lower(trim(${connectedApps.packageOrDomain})) = ${pkgFilter})`
    );
  }
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      sql`(lower(${connectedApps.name}) LIKE ${pattern} OR lower(${connectedApps.appUid}) LIKE ${pattern} OR lower(${connectedApps.packageName}) LIKE ${pattern} OR lower(${connectedApps.packageOrDomain}) LIKE ${pattern})`
    );
  }
  return conditions;
}

export function registerMultiAppAndSdkRoutes(router: WorkerRouter): void {
  // ---- COMBINED MULTI-APP OVERVIEW (SQL-PAGINATED FOR UNLIMITED APPS) ----
  router.get('/api/apps/overview', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const q = queryRecord(ctx);
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    const offset = (page - 1) * limit;
    const conditions = buildAppsFilterConditions(q);
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const cutoff24h = new Date(Date.now() - 86_400_000);
    const [apps, filteredCountRows, appStatusTotals, userTotals, txTotalRow, adTotalRow, errTotalRow] =
      await Promise.all([
        ctx.db
          .select()
          .from(connectedApps)
          .where(whereClause)
          .orderBy(desc(connectedApps.updatedAt))
          .limit(limit)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`cast(count(*) as integer)` })
          .from(connectedApps)
          .where(whereClause),
        ctx.db
          .select({
            status: connectedApps.status,
            count: sql<number>`cast(count(*) as integer)`,
          })
          .from(connectedApps)
          .groupBy(connectedApps.status),
        ctx.db
          .select({
            status: appUsers.status,
            count: sql<number>`cast(count(*) as integer)`,
          })
          .from(appUsers)
          .groupBy(appUsers.status),
        ctx.db
          .select({
            totalCents: sql<number>`cast(coalesce(sum(${transactions.amountCents}), 0) as integer)`,
          })
          .from(transactions)
          .where(and(eq(transactions.status, 'succeeded'), eq(transactions.type, 'payment'))),
        ctx.db
          .select({
            totalCents: sql<number>`cast(coalesce(sum(${adConfigs.revenueCents}), 0) as integer)`,
          })
          .from(adConfigs),
        ctx.db
          .select({ count: sql<number>`cast(count(*) as integer)` })
          .from(appEvents)
          .where(and(gte(appEvents.createdAt, cutoff24h), sql`${appEvents.severity} IN ('error', 'critical')`)),
      ]);

    const pageAppIds = apps.map((a) => a.id);
    const [userGroupRows, txGroupRows, adGroupRows, ticketGroupRows, keyGroupRows, errGroupRows] =
      pageAppIds.length > 0
        ? await Promise.all([
            ctx.db
              .select({
                appId: appUsers.appId,
                status: appUsers.status,
                count: sql<number>`cast(count(*) as integer)`,
              })
              .from(appUsers)
              .where(inArray(appUsers.appId, pageAppIds))
              .groupBy(appUsers.appId, appUsers.status),
            ctx.db
              .select({
                appId: transactions.appId,
                totalCents: sql<number>`cast(coalesce(sum(${transactions.amountCents}), 0) as integer)`,
              })
              .from(transactions)
              .where(
                and(
                  inArray(transactions.appId, pageAppIds),
                  eq(transactions.status, 'succeeded'),
                  eq(transactions.type, 'payment')
                )
              )
              .groupBy(transactions.appId),
            ctx.db
              .select({
                appId: adConfigs.appId,
                totalCents: sql<number>`cast(coalesce(sum(${adConfigs.revenueCents}), 0) as integer)`,
              })
              .from(adConfigs)
              .where(inArray(adConfigs.appId, pageAppIds))
              .groupBy(adConfigs.appId),
            ctx.db
              .select({
                appId: supportTickets.appId,
                count: sql<number>`cast(count(*) as integer)`,
              })
              .from(supportTickets)
              .where(
                and(
                  inArray(supportTickets.appId, pageAppIds),
                  sql`${supportTickets.status} IN ('open', 'pending')`
                )
              )
              .groupBy(supportTickets.appId),
            ctx.db
              .select({
                appId: appApiKeys.appId,
                count: sql<number>`cast(count(*) as integer)`,
              })
              .from(appApiKeys)
              .where(and(inArray(appApiKeys.appId, pageAppIds), eq(appApiKeys.isActive, true)))
              .groupBy(appApiKeys.appId),
            ctx.db
              .select({
                appId: appEvents.appId,
                count: sql<number>`cast(count(*) as integer)`,
              })
              .from(appEvents)
              .where(
                and(
                  inArray(appEvents.appId, pageAppIds),
                  gte(appEvents.createdAt, cutoff24h),
                  sql`${appEvents.severity} IN ('error', 'critical')`
                )
              )
              .groupBy(appEvents.appId),
          ])
        : [[], [], [], [], [], []];

    const txByApp = new Map(txGroupRows.map((r) => [r.appId, Number(r.totalCents)]));
    const adByApp = new Map(adGroupRows.map((r) => [r.appId, Number(r.totalCents)]));
    const ticketsByApp = new Map(ticketGroupRows.map((r) => [r.appId, Number(r.count)]));
    const keysByApp = new Map(keyGroupRows.map((r) => [r.appId, Number(r.count)]));
    const errByApp = new Map(errGroupRows.map((r) => [r.appId, Number(r.count)]));

    const perApp = apps.map((app) => {
      let totalUsers = 0;
      let activeUsers = 0;
      let bannedUsers = 0;
      for (const u of userGroupRows) {
        if (u.appId === app.id) {
          const c = Number(u.count);
          totalUsers += c;
          if (u.status === 'active') activeUsers += c;
          if (u.status === 'banned') bannedUsers += c;
        }
      }
      const reqOrigin = new URL(ctx.request.url).origin;
      return {
        ...formatAppRecord(app, reqOrigin),
        stats: {
          totalUsers,
          activeUsers,
          bannedUsers,
          revenueCents: txByApp.get(app.id) ?? 0,
          adRevenueCents: adByApp.get(app.id) ?? 0,
          openTickets: ticketsByApp.get(app.id) ?? 0,
          activeKeysCount: keysByApp.get(app.id) ?? 0,
          errors24h: errByApp.get(app.id) ?? 0,
        },
      };
    });

    let totalApps = 0;
    let connectedCount = 0;
    let maintenanceCount = 0;
    let disconnectedCount = 0;
    for (const row of appStatusTotals) {
      const c = Number(row.count);
      totalApps += c;
      if (row.status === 'connected') connectedCount += c;
      else if (row.status === 'maintenance') maintenanceCount += c;
      else if (row.status === 'disconnected') disconnectedCount += c;
    }

    let totalEndUsers = 0;
    let activeEndUsers = 0;
    let bannedEndUsers = 0;
    for (const row of userTotals) {
      const c = Number(row.count);
      totalEndUsers += c;
      if (row.status === 'active') activeEndUsers += c;
      else if (row.status === 'banned') bannedEndUsers += c;
    }

    const totalFiltered = Number(filteredCountRows[0]?.count ?? 0);
    const summary = {
      totalApps,
      connectedApps: connectedCount,
      maintenanceApps: maintenanceCount,
      disconnectedApps: disconnectedCount,
      totalEndUsers,
      activeEndUsers,
      bannedEndUsers,
      totalRevenueCents: Number(txTotalRow[0]?.totalCents ?? 0),
      totalAdRevenueCents: Number(adTotalRow[0]?.totalCents ?? 0),
      errors24h: Number(errTotalRow[0]?.count ?? 0),
    };

    return jsonResponse({
      summary,
      apps: perApp,
      pagination: {
        page,
        limit,
        total: totalFiltered,
        totalPages: Math.max(1, Math.ceil(totalFiltered / limit)),
      },
    });
  });

  // ---- CONNECTED APPS DIRECTORY & CRUD ----
  router.get('/api/apps', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const q = queryRecord(ctx);
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    const offset = (page - 1) * limit;
    const conditions = buildAppsFilterConditions(q);
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [apps, totalRows] = await Promise.all([
      ctx.db
        .select()
        .from(connectedApps)
        .where(whereClause)
        .orderBy(desc(connectedApps.updatedAt))
        .limit(limit)
        .offset(offset),
      ctx.db
        .select({ count: sql<number>`cast(count(*) as integer)` })
        .from(connectedApps)
        .where(whereClause),
    ]);

    const pageAppIds = apps.map((a) => a.id);
    const [userCounts, keyCounts] =
      pageAppIds.length > 0
        ? await Promise.all([
            ctx.db
              .select({
                appId: appUsers.appId,
                count: sql<number>`cast(count(*) as integer)`,
              })
              .from(appUsers)
              .where(inArray(appUsers.appId, pageAppIds))
              .groupBy(appUsers.appId),
            ctx.db
              .select({
                appId: appApiKeys.appId,
                count: sql<number>`cast(count(*) as integer)`,
              })
              .from(appApiKeys)
              .where(and(inArray(appApiKeys.appId, pageAppIds), eq(appApiKeys.isActive, true)))
              .groupBy(appApiKeys.appId),
          ])
        : [[], []];

    const userCountMap = new Map(userCounts.map((r) => [r.appId, Number(r.count)]));
    const keyCountMap = new Map(keyCounts.map((r) => [r.appId, Number(r.count)]));
    const total = Number(totalRows[0]?.count ?? 0);

    const reqOrigin = new URL(ctx.request.url).origin;
    return jsonResponse({
      data: apps.map((a) => ({
        ...formatAppRecord(a, reqOrigin),
        endUsersCount: userCountMap.get(a.id) ?? 0,
        activeKeysCount: keyCountMap.get(a.id) ?? 0,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  });

  async function createAndProvisionConnectedApp(
    ctx: WorkerContext,
    body: {
      name?: string;
      app_name?: string;
      appName?: string;
      platform?: string;
      packageName?: string;
      package_name?: string;
      packageOrDomain?: string;
      description?: string;
      currentVersion?: string;
      version_name?: string;
      versionName?: string;
      version_code?: number | string;
      versionCode?: number | string;
      minSupportedVersion?: string;
      forceUpdate?: boolean;
      admobAppId?: string;
      adsEnabled?: boolean;
      firebase_project_id?: string;
      firebaseProjectId?: string;
      firebase_app_id?: string;
      firebaseAppId?: string;
      firebase_project_number?: string;
      firebaseProjectNumber?: string;
      firebase_storage_bucket?: string;
      firebaseStorageBucket?: string;
      connection_config?: string | Record<string, unknown>;
      connectionConfig?: string | Record<string, unknown>;
      maintenanceMessage?: string;
      createInitialKey?: boolean;
      initialKeyName?: string;
      scopes?: string[];
      integrationMode?: string;
      backendBaseUrl?: string;
      manifestUrl?: string;
      modelsText?: string;
      enabledModules?: string[];
      discoveredCapabilities?: Record<string, unknown>;
      proposedCollections?: Array<{
        slug: string;
        name: string;
        description?: string;
        fields?: CollectionFieldSpec[];
      }>;
    }
  ): Promise<
    | {
        ok: true;
        status: 201;
        payload: {
          app: ReturnType<typeof formatAppRecord>;
          initialApiKey: string | null;
          initialKeyRecord: Record<string, unknown> | null;
          provisionedCollections: Array<{ id: number; slug: string; name: string }>;
        };
      }
    | { ok: false; response: Response; conflictPkg?: string }
  > {
    const connCheck = sanitizeConnectionConfig(body.connection_config ?? body.connectionConfig);
    if (connCheck.error) {
      return { ok: false, response: errorResponse(400, connCheck.error) };
    }

    const fbProjCheck = validateFirebaseProjectId(
      body.firebase_project_id ?? body.firebaseProjectId ?? connCheck.value.firebase_project_id
    );
    if (fbProjCheck.error) {
      return { ok: false, response: errorResponse(400, fbProjCheck.error) };
    }
    const fbAppCheck = validateFirebaseAppId(
      body.firebase_app_id ?? body.firebaseAppId ?? connCheck.value.firebase_app_id
    );
    if (fbAppCheck.error) {
      return { ok: false, response: errorResponse(400, fbAppCheck.error) };
    }
    const fbNumCheck = validateFirebaseProjectNumber(
      body.firebase_project_number ?? body.firebaseProjectNumber ?? connCheck.value.firebase_project_number
    );
    if (fbNumCheck.error) {
      return { ok: false, response: errorResponse(400, fbNumCheck.error) };
    }
    const fbBucketCheck = validateFirebaseStorageBucket(
      body.firebase_storage_bucket ?? body.firebaseStorageBucket ?? connCheck.value.firebase_storage_bucket
    );
    if (fbBucketCheck.error) {
      return { ok: false, response: errorResponse(400, fbBucketCheck.error) };
    }

    const name = sanitizeText(body.app_name ?? body.appName ?? body.name, 120);
    if (!name) {
      return { ok: false, response: errorResponse(400, 'Application name (app_name) is required.') };
    }

    const pkgResolved = derivePackageNameFromInput(
      body.package_name ?? body.packageName,
      body.packageOrDomain
    );
    if (pkgResolved.error) {
      return { ok: false, response: errorResponse(400, pkgResolved.error) };
    }

    const platform = VALID_PLATFORMS.includes((body.platform || '') as (typeof VALID_PLATFORMS)[number])
      ? (body.platform as string)
      : 'android';

    if (platform === 'android' && !pkgResolved.packageName) {
      return {
        ok: false,
        response: errorResponse(
          400,
          'Valid reverse-DNS package_name (e.g. com.company.myapp) is required for Android apps.'
        ),
      };
    }

    if (pkgResolved.packageName) {
      const dupPkg = await ctx.db
        .select({ id: connectedApps.id, appUid: connectedApps.appUid })
        .from(connectedApps)
        .where(sql`lower(${connectedApps.packageName}) = ${pkgResolved.packageName}`)
        .limit(1);
      if (dupPkg[0]) {
        return {
          ok: false,
          conflictPkg: pkgResolved.packageName,
          response: errorResponse(
            409,
            `An application with package_name "${pkgResolved.packageName}" already exists.`,
            {
              code: 'PACKAGE_NAME_CONFLICT',
              package_name: pkgResolved.packageName,
              existingAppId: dupPkg[0].id,
            }
          ),
        };
      }
    }

    const isCandy = pkgResolved.packageName === CANDY_MIND_MATCH_PACKAGE;
    const rawVerInput = body.version_name ?? body.versionName ?? body.currentVersion;
    const versionName =
      sanitizeText(rawVerInput ?? (isCandy ? CANDY_MIND_MATCH_DEFAULTS.versionName : '1.0.0'), 40) ||
      (isCandy ? CANDY_MIND_MATCH_DEFAULTS.versionName : '1.0.0');
    const rawVerCodeInput = body.version_code ?? body.versionCode;
    const versionCode =
      rawVerCodeInput !== undefined && rawVerCodeInput !== null && String(rawVerCodeInput).trim() !== ''
        ? parseVersionCode(rawVerCodeInput, isCandy ? CANDY_MIND_MATCH_DEFAULTS.versionCode : 1)
        : isCandy
          ? CANDY_MIND_MATCH_DEFAULTS.versionCode
          : 1;

    const baseSlug = slugify(name) || `app-${Date.now()}`;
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

    const effectiveBackendUrl = sanitizeText(
      body.backendBaseUrl || connCheck.value.sync_url || '',
      300
    );
    const requestedSyncMode = body.integrationMode || connCheck.value.sync_mode;
    const integrationMode: IntegrationMode =
      requestedSyncMode === 'external_backend' || requestedSyncMode === 'hybrid'
        ? requestedSyncMode
        : effectiveBackendUrl
          ? 'hybrid'
          : 'aegis_managed';

    const discovery = inspectAppSpecification({
      name,
      platform,
      packageOrDomain: pkgResolved.packageOrDomain,
      integrationMode,
      backendBaseUrl: effectiveBackendUrl,
      manifestUrl: sanitizeText(body.manifestUrl, 300),
      modelsText: typeof body.modelsText === 'string' ? body.modelsText.slice(0, 6000) : '',
    });

    const finalCapabilities =
      body.discoveredCapabilities && typeof body.discoveredCapabilities === 'object'
        ? body.discoveredCapabilities
        : (discovery as unknown as Record<string, unknown>);

    const finalEnabledModules =
      Array.isArray(body.enabledModules) && body.enabledModules.length > 0
        ? body.enabledModules.map((m) => sanitizeText(m, 50)).filter(Boolean)
        : discovery.recommendedModules;

    const fullCtrl =
      typeof (finalCapabilities as { fullControlAvailable?: unknown }).fullControlAvailable === 'boolean'
        ? Boolean((finalCapabilities as { fullControlAvailable?: boolean }).fullControlAvailable)
        : discovery.fullControlAvailable;

    const syncStatus =
      integrationMode === 'aegis_managed'
        ? 'verified'
        : fullCtrl
          ? 'verified'
          : 'partial';

    const baseSettingsJson = withConnectionSettings(
      {},
      {
        versionCode,
        connectionConfig: {
          ...connCheck.value,
          firebase_project_id:
            fbProjCheck.value || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.firebaseProjectId : undefined),
          firebase_app_id:
            fbAppCheck.value || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.firebaseAppId : undefined),
          firebase_project_number:
            fbNumCheck.value || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.firebaseProjectNumber : undefined),
          firebase_storage_bucket: fbBucketCheck.value || undefined,
          sync_mode: integrationMode,
          sync_url: effectiveBackendUrl || connCheck.value.sync_url,
        },
      }
    );
    const settingsJson = isCandy
      ? {
          ...buildCandyMindMatchSyncedSettings(baseSettingsJson, {
            overrideExistingAdIds: !body.admobAppId,
          }),
          ...(rawVerCodeInput !== undefined ? { versionCode } : {}),
        }
      : baseSettingsJson;

    const effectiveCreateStoreUrl = sanitizeHttpsUrl(
      extractVersionGateExtraConfig(settingsJson, pkgResolved.packageName).storeUrl ||
        extractAppLinksConfig(settingsJson, pkgResolved.packageName).play_store_url
    );
    if (body.forceUpdate === true && !resolveSafeForceUpdate(true, effectiveCreateStoreUrl)) {
      return {
        ok: false,
        response: errorResponse(
          400,
          'Cannot enable forceUpdate without a valid https:// Play Store / storeUrl.'
        ),
      };
    }

    const effectiveAdmobAppId =
      sanitizeText(body.admobAppId, 120) || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.admobAppId : '');

    const created = await ctx.db
      .insert(connectedApps)
      .values({
        appUid,
        slug,
        name,
        platform,
        packageName: pkgResolved.packageName,
        packageOrDomain: pkgResolved.packageOrDomain,
        description: sanitizeText(body.description, 500),
        status: 'connected',
        currentVersion: versionName,
        minSupportedVersion:
          sanitizeText(
            body.minSupportedVersion || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.minSupportedVersion : '1.0.0'),
            40
          ) || (isCandy ? CANDY_MIND_MATCH_DEFAULTS.minSupportedVersion : '1.0.0'),
        forceUpdate: resolveSafeForceUpdate(Boolean(body.forceUpdate), effectiveCreateStoreUrl),
        maintenanceMessage:
          sanitizeText(body.maintenanceMessage, 300) || 'Scheduled maintenance is in progress.',
        admobAppId: effectiveAdmobAppId,
        adsEnabled: body.adsEnabled !== undefined ? Boolean(body.adsEnabled) : true,
        webhookSecret,
        healthStatus: 'healthy',
        backendNamespace,
        integrationMode,
        backendBaseUrl: effectiveBackendUrl,
        manifestUrl: sanitizeText(body.manifestUrl, 300),
        discoveredCapabilities: finalCapabilities,
        enabledModules: finalEnabledModules,
        syncStatus,
        settingsJson,
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    const app = created[0];

    await ctx.db
      .insert(appRemoteConfigs)
      .values({
        appId: app.id,
        packageName: app.packageName || app.packageOrDomain,
        maintenance: false,
        killSwitch: false,
        maintenanceMessage: app.maintenanceMessage,
        bannerJson: {},
        flagsJson: {},
        updatedBy: ctx.adminUser!.id,
      })
      .onConflictDoNothing()
      .catch(() => {});

    const collectionsToProvision =
      Array.isArray(body.proposedCollections) && body.proposedCollections.length > 0
        ? body.proposedCollections
        : discovery.proposedCollections;

    const provisionedCollections: Array<{ id: number; slug: string; name: string }> = [];
    for (const col of collectionsToProvision.slice(0, 12)) {
      const colSlug = sanitizeText(col.slug, 50).toLowerCase().replace(/[^a-z0-9_]+/g, '_');
      if (!colSlug) continue;
      const fields = Array.isArray(col.fields) ? col.fields : [];
      const migrationSql = generateCollectionMigrationSql(backendNamespace, colSlug, fields);
      const insertedCol = await ctx.db
        .insert(appCollections)
        .values({
          appId: app.id,
          slug: colSlug,
          name: sanitizeText(col.name, 100) || colSlug,
          description: sanitizeText(col.description || '', 300),
          fieldsJson: fields,
          permissionsJson: { read: 'sdk', write: 'sdk' },
          migrationSql,
          createdBy: ctx.adminUser!.id,
        })
        .onConflictDoNothing()
        .returning({ id: appCollections.id, slug: appCollections.slug, name: appCollections.name });
      if (insertedCol[0]) {
        provisionedCollections.push(insertedCol[0]);
        await ctx.db
          .insert(appModules)
          .values({
            appId: app.id,
            moduleKey: `col_${colSlug}`,
            name: insertedCol[0].name,
            category: 'collection',
            status: 'active',
            configJson: { collectionSlug: colSlug },
            migrationSql,
            apiEndpoints: [
              { method: 'GET', path: `/api/v1/sdk/data/${colSlug}`, scope: 'data:read' },
              { method: 'POST', path: `/api/v1/sdk/data/${colSlug}`, scope: 'data:write' },
            ],
            uiSchema: { fields },
            createdBy: ctx.adminUser!.id,
          })
          .onConflictDoNothing()
          .catch(() => {});
      }
    }

    let initialApiKey: string | null = null;
    let initialKeyRecord: Record<string, unknown> | null = null;

    if (body.createInitialKey !== false && ctx.adminUser!.permissions.has('apps.keys')) {
      initialApiKey = generateLiveApiKey();
      const keyHash = await computeSha256(initialApiKey);
      const requestedScopes = Array.isArray(body.scopes)
        ? body.scopes.filter((s) => VALID_KEY_SCOPES.includes(s as (typeof VALID_KEY_SCOPES)[number]))
        : [...DEFAULT_KEY_SCOPES];
      const scopes = requestedScopes.length > 0 ? requestedScopes : [...DEFAULT_KEY_SCOPES];
      const keyRows = await ctx.db
        .insert(appApiKeys)
        .values({
          appId: app.id,
          name: sanitizeText(body.initialKeyName, 80) || 'Primary Production Key',
          keyPrefix: initialApiKey.slice(0, 18),
          keyHash,
          scopes,
          isActive: true,
          createdBy: ctx.adminUser!.id,
        })
        .returning({
          id: appApiKeys.id,
          appId: appApiKeys.appId,
          name: appApiKeys.name,
          keyPrefix: appApiKeys.keyPrefix,
          scopes: appApiKeys.scopes,
          isActive: appApiKeys.isActive,
          createdAt: appApiKeys.createdAt,
        });
      initialKeyRecord = keyRows[0];
    }

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.connected',
      module: 'apps',
      targetType: 'connected_app',
      targetId: app.id,
      details: {
        appUid: app.appUid,
        name: app.name,
        package_name: app.packageName,
        version_name: app.currentVersion,
        version_code: versionCode,
        platform: app.platform,
        backendNamespace,
        integrationMode,
        collectionsProvisioned: provisionedCollections.length,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    const reqOrigin = new URL(ctx.request.url).origin;
    return {
      ok: true,
      status: 201,
      payload: {
        app: formatAppRecord(app, reqOrigin),
        initialApiKey,
        initialKeyRecord,
        provisionedCollections,
      },
    };
  }

  router.post('/api/apps', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const body = await readJsonBody<Record<string, unknown>>(ctx.request);
    const result = await createAndProvisionConnectedApp(ctx, body as never);
    if (!result.ok) return result.response;
    return jsonResponse(result.payload, result.status);
  });

  // Reusable Quick JSON Connect endpoint (accepts Connection JSON or google-services.json)
  router.post('/api/apps/quick-connect', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.manage');
    if (permFail) return permFail;

    const rawBody = await readJsonBody<Record<string, unknown>>(ctx.request);
    const payloadInput =
      typeof rawBody.json === 'string'
        ? rawBody.json
        : rawBody.json && typeof rawBody.json === 'object'
          ? JSON.stringify(rawBody.json)
          : JSON.stringify(rawBody);

    const parsed = parseQuickConnectJson(payloadInput);
    if (parsed.error || !parsed.apps) {
      return errorResponse(400, parsed.error || 'Could not parse Quick Connect JSON.');
    }

    const connected: Array<{
      app: ReturnType<typeof formatAppRecord>;
      initialApiKey: string | null;
      provisionedCollections: Array<{ id: number; slug: string; name: string }>;
    }> = [];
    const conflicts: Array<{ package_name: string; error: string }> = [];

    for (const candidate of parsed.apps) {
      const res = await createAndProvisionConnectedApp(ctx, {
        app_name: candidate.app_name,
        package_name: candidate.package_name,
        version_name: candidate.version_name,
        version_code: candidate.version_code,
        platform: candidate.platform,
        connection_config: candidate.connection_config,
      });
      if (res.ok) {
        connected.push({
          app: res.payload.app,
          initialApiKey: res.payload.initialApiKey,
          provisionedCollections: res.payload.provisionedCollections,
        });
      } else if (res.conflictPkg) {
        conflicts.push({
          package_name: res.conflictPkg,
          error: `package_name "${res.conflictPkg}" is already registered.`,
        });
      } else {
        return res.response;
      }
    }

    if (connected.length === 0 && conflicts.length > 0) {
      return errorResponse(409, conflicts[0].error, {
        code: 'PACKAGE_NAME_CONFLICT',
        conflicts,
      });
    }

    return jsonResponse(
      {
        sourceFormat: parsed.sourceFormat,
        connectedCount: connected.length,
        connected,
        conflicts,
      },
      201
    );
  });

  router.get('/api/apps/:id', async (ctx: WorkerContext) => {
    const id = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, id, 'apps.read');
    if (permFail) return permFail;

    const rows = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, id)).limit(1);
    const app = rows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const [keys, recentEvents, endUsersCount, activeUsersCount, bannedUsersCount, flags, releases, ads] =
      await Promise.all([
        ctx.db
          .select({
            id: appApiKeys.id,
            name: appApiKeys.name,
            keyPrefix: appApiKeys.keyPrefix,
            scopes: appApiKeys.scopes,
            isActive: appApiKeys.isActive,
            lastUsedAt: appApiKeys.lastUsedAt,
            expiresAt: appApiKeys.expiresAt,
            createdAt: appApiKeys.createdAt,
          })
          .from(appApiKeys)
          .where(eq(appApiKeys.appId, id))
          .orderBy(desc(appApiKeys.createdAt)),
        ctx.db
          .select()
          .from(appEvents)
          .where(eq(appEvents.appId, id))
          .orderBy(desc(appEvents.createdAt))
          .limit(30),
        ctx.db
          .select({ c: sql<number>`cast(count(*) as integer)` })
          .from(appUsers)
          .where(eq(appUsers.appId, id)),
        ctx.db
          .select({ c: sql<number>`cast(count(*) as integer)` })
          .from(appUsers)
          .where(and(eq(appUsers.appId, id), eq(appUsers.status, 'active'))),
        ctx.db
          .select({ c: sql<number>`cast(count(*) as integer)` })
          .from(appUsers)
          .where(and(eq(appUsers.appId, id), eq(appUsers.status, 'banned'))),
        ctx.db.select().from(featureFlags).where(eq(featureFlags.appId, id)),
        ctx.db.select().from(appReleases).where(eq(appReleases.appId, id)).orderBy(desc(appReleases.createdAt)),
        ctx.db.select().from(adConfigs).where(eq(adConfigs.appId, id)),
      ]);

    return jsonResponse({
      app: formatAppRecord(app, new URL(ctx.request.url).origin),
      stats: {
        endUsersCount: Number(endUsersCount[0]?.c ?? 0),
        activeUsersCount: Number(activeUsersCount[0]?.c ?? 0),
        bannedUsersCount: Number(bannedUsersCount[0]?.c ?? 0),
      },
      keys,
      recentEvents,
      flags,
      releases,
      ads,
    });
  });

  router.patch('/api/apps/:id', async (ctx: WorkerContext) => {
    const id = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, id, 'apps.manage');
    if (permFail) return permFail;

    const existingRows = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, id)).limit(1);
    const existing = existingRows[0];
    if (!existing) return errorResponse(404, 'Connected app not found.');

    const body = await readJsonBody<
      Record<string, unknown> & {
        name?: string;
        app_name?: string;
        appName?: string;
        platform?: string;
        packageName?: string;
        package_name?: string;
        packageOrDomain?: string;
        description?: string;
        status?: string;
        currentVersion?: string;
        version_name?: string;
        versionName?: string;
        version_code?: number | string;
        versionCode?: number | string;
        minSupportedVersion?: string;
        forceUpdate?: boolean;
        maintenanceMessage?: string;
        admobAppId?: string;
        adsEnabled?: boolean;
        firebase_project_id?: string;
        firebaseProjectId?: string;
        firebase_app_id?: string;
        firebaseAppId?: string;
        firebase_project_number?: string;
        firebaseProjectNumber?: string;
        firebase_storage_bucket?: string;
        firebaseStorageBucket?: string;
        connection_config?: string | Record<string, unknown>;
        connectionConfig?: string | Record<string, unknown>;
        healthStatus?: string;
        integrationMode?: string;
        backendBaseUrl?: string;
        manifestUrl?: string;
        enabledModules?: string[];
        settingsJson?: Record<string, unknown>;
        rotateWebhookSecret?: boolean;
      }
    >(ctx.request);

    const patchConnCheck = sanitizeConnectionConfig(body.connection_config ?? body.connectionConfig);
    if (patchConnCheck.error) {
      return errorResponse(400, patchConnCheck.error);
    }

    const patchFbProjectRaw =
      body.firebase_project_id ?? body.firebaseProjectId ?? patchConnCheck.value.firebase_project_id;
    const patchFbAppRaw =
      body.firebase_app_id ?? body.firebaseAppId ?? patchConnCheck.value.firebase_app_id;
    const patchFbNumRaw =
      body.firebase_project_number ??
      body.firebaseProjectNumber ??
      patchConnCheck.value.firebase_project_number;
    const patchFbBucketRaw =
      body.firebase_storage_bucket ??
      body.firebaseStorageBucket ??
      patchConnCheck.value.firebase_storage_bucket;
    const patchFbProject =
      patchFbProjectRaw !== undefined ? validateFirebaseProjectId(patchFbProjectRaw) : null;
    if (patchFbProject?.error) {
      return errorResponse(400, patchFbProject.error);
    }
    const patchFbApp =
      patchFbAppRaw !== undefined ? validateFirebaseAppId(patchFbAppRaw) : null;
    if (patchFbApp?.error) {
      return errorResponse(400, patchFbApp.error);
    }
    const patchFbNum =
      patchFbNumRaw !== undefined ? validateFirebaseProjectNumber(patchFbNumRaw) : null;
    if (patchFbNum?.error) {
      return errorResponse(400, patchFbNum.error);
    }
    const patchFbBucket =
      patchFbBucketRaw !== undefined ? validateFirebaseStorageBucket(patchFbBucketRaw) : null;
    if (patchFbBucket?.error) {
      return errorResponse(400, patchFbBucket.error);
    }

    let nextPackageName = existing.packageName;
    let nextPackageOrDomain =
      body.packageOrDomain !== undefined
        ? sanitizeText(body.packageOrDomain, 200)
        : existing.packageOrDomain;

    const suppliedPkgRaw = body.package_name ?? body.packageName;
    if (suppliedPkgRaw !== undefined || body.packageOrDomain !== undefined) {
      const resolvedPkg = derivePackageNameFromInput(
        suppliedPkgRaw !== undefined ? suppliedPkgRaw : undefined,
        nextPackageOrDomain
      );
      if (resolvedPkg.error) {
        return errorResponse(400, resolvedPkg.error);
      }
      if (suppliedPkgRaw !== undefined) {
        nextPackageName = resolvedPkg.packageName;
        if (!nextPackageOrDomain && nextPackageName) {
          nextPackageOrDomain = nextPackageName;
        }
      } else if (resolvedPkg.packageName) {
        nextPackageName = resolvedPkg.packageName;
      }
      if (nextPackageName) {
        const dup = await ctx.db
          .select({ id: connectedApps.id })
          .from(connectedApps)
          .where(sql`lower(${connectedApps.packageName}) = ${nextPackageName} AND ${connectedApps.id} != ${id}`)
          .limit(1);
        if (dup[0]) {
          return errorResponse(409, `Another application already owns package_name "${nextPackageName}".`, {
            code: 'PACKAGE_NAME_CONFLICT',
            package_name: nextPackageName,
          });
        }
      }
    }

    const nextStatus = VALID_APP_STATUSES.includes((body.status || '') as (typeof VALID_APP_STATUSES)[number])
      ? (body.status as string)
      : existing.status;

    const nextPlatform = VALID_PLATFORMS.includes((body.platform || '') as (typeof VALID_PLATFORMS)[number])
      ? (body.platform as string)
      : existing.platform;

    const requestedMode = body.integrationMode || patchConnCheck.value.sync_mode;
    const nextIntegrationMode = ['aegis_managed', 'external_backend', 'hybrid'].includes(requestedMode || '')
      ? (requestedMode as string)
      : existing.integrationMode;

    const nextMaintenanceMessage =
      body.maintenanceMessage !== undefined
        ? sanitizeText(body.maintenanceMessage, 300)
        : existing.maintenanceMessage;

    const nextName =
      body.app_name !== undefined || body.appName !== undefined || body.name !== undefined
        ? sanitizeText(body.app_name ?? body.appName ?? body.name, 120) || existing.name
        : existing.name;

    const nextVersionRaw = body.version_name ?? body.versionName ?? body.currentVersion;
    const nextVersionCodeRaw = body.version_code ?? body.versionCode;
    const effectivePkgForPatch = nextPackageName || nextPackageOrDomain;
    const currentAdControls = extractAdControls(existing.settingsJson, {
      adsEnabled: existing.adsEnabled,
      admobAppId: existing.admobAppId,
      packageName: effectivePkgForPatch,
    });
    const nextAdControls = sanitizeAdControlsPatch(body, currentAdControls);
    const adControlsChanged = JSON.stringify(nextAdControls) !== JSON.stringify(currentAdControls);

    const mergedSettings = withAdControlsSettings(
      withConnectionSettings(
        body.settingsJson && typeof body.settingsJson === 'object'
          ? {
              ...((existing.settingsJson as Record<string, unknown>) || {}),
              ...(body.settingsJson as Record<string, unknown>),
            }
          : existing.settingsJson,
        {
          versionCode:
            nextVersionCodeRaw !== undefined
              ? parseVersionCode(nextVersionCodeRaw, extractAppVersionCode(existing.settingsJson))
              : undefined,
          connectionConfig: {
            ...patchConnCheck.value,
            firebase_project_id: patchFbProject ? patchFbProject.value : undefined,
            firebase_app_id: patchFbApp ? patchFbApp.value : undefined,
            firebase_project_number: patchFbNum ? patchFbNum.value : undefined,
            firebase_storage_bucket: patchFbBucket ? patchFbBucket.value : undefined,
          },
        }
      ),
      nextAdControls
    );

    const effectivePatchStoreUrl = sanitizeHttpsUrl(
      extractVersionGateExtraConfig(mergedSettings, effectivePkgForPatch).storeUrl ||
        extractAppLinksConfig(mergedSettings, effectivePkgForPatch).play_store_url
    );
    if (body.forceUpdate === true && !resolveSafeForceUpdate(true, effectivePatchStoreUrl)) {
      return errorResponse(
        400,
        'Cannot enable forceUpdate without a valid https:// Play Store / storeUrl.'
      );
    }

    const safeNextForceUpdate = resolveSafeForceUpdate(
      typeof body.forceUpdate === 'boolean' ? body.forceUpdate : existing.forceUpdate,
      effectivePatchStoreUrl
    );

    const updated = await ctx.db
      .update(connectedApps)
      .set({
        name: nextName,
        platform: nextPlatform,
        packageName: nextPackageName,
        packageOrDomain: nextPackageOrDomain,
        description:
          body.description !== undefined ? sanitizeText(body.description, 500) : existing.description,
        status: nextStatus,
        currentVersion:
          nextVersionRaw !== undefined
            ? sanitizeText(nextVersionRaw, 40) || existing.currentVersion
            : existing.currentVersion,
        minSupportedVersion:
          body.minSupportedVersion !== undefined
            ? sanitizeText(body.minSupportedVersion, 40) || existing.minSupportedVersion
            : existing.minSupportedVersion,
        forceUpdate: safeNextForceUpdate,
        maintenanceMessage: nextMaintenanceMessage,
        admobAppId: nextAdControls.admob_app_id,
        adsEnabled: nextAdControls.ads_enabled,
        healthStatus: ['healthy', 'degraded', 'offline'].includes(body.healthStatus || '')
          ? (body.healthStatus as string)
          : existing.healthStatus,
        integrationMode: nextIntegrationMode,
        backendBaseUrl:
          body.backendBaseUrl !== undefined
            ? sanitizeText(body.backendBaseUrl, 300)
            : patchConnCheck.value.sync_url !== undefined
              ? patchConnCheck.value.sync_url
              : existing.backendBaseUrl,
        manifestUrl:
          body.manifestUrl !== undefined ? sanitizeText(body.manifestUrl, 300) : existing.manifestUrl,
        enabledModules: Array.isArray(body.enabledModules)
          ? body.enabledModules.map((m) => sanitizeText(m, 50)).filter(Boolean)
          : existing.enabledModules,
        settingsJson: mergedSettings,
        webhookSecret: body.rotateWebhookSecret
          ? `whsec_${generateSessionToken().slice(0, 32)}`
          : existing.webhookSecret,
        updatedAt: new Date(),
      })
      .where(eq(connectedApps.id, id))
      .returning();

    // Cascade package_name & maintenance sync cleanly to per-app sync tables
    const effectivePkg = nextPackageName || nextPackageOrDomain;
    if (nextPackageName !== existing.packageName) {
      await Promise.all([
        ctx.db
          .update(appAnnouncements)
          .set({ packageName: effectivePkg })
          .where(eq(appAnnouncements.appId, id))
          .catch(() => {}),
        ctx.db
          .update(appRemoteConfigs)
          .set({ packageName: effectivePkg })
          .where(eq(appRemoteConfigs.appId, id))
          .catch(() => {}),
        ctx.db
          .update(appHeartbeats)
          .set({ packageName: effectivePkg })
          .where(eq(appHeartbeats.appId, id))
          .catch(() => {}),
        ctx.db
          .update(appProducts)
          .set({ packageName: effectivePkg })
          .where(eq(appProducts.appId, id))
          .catch(() => {}),
      ]);
    }

    const configChanged =
      nextStatus !== existing.status ||
      nextMaintenanceMessage !== existing.maintenanceMessage ||
      nextVersionRaw !== undefined ||
      nextVersionCodeRaw !== undefined ||
      body.minSupportedVersion !== undefined ||
      typeof body.forceUpdate === 'boolean' ||
      adControlsChanged ||
      typeof body.adsEnabled === 'boolean' ||
      body.admobAppId !== undefined ||
      Boolean(
        body.connection_config ??
          body.connectionConfig ??
          body.firebase_project_id ??
          body.firebase_app_id ??
          body.firebaseProjectId ??
          body.firebaseAppId
      );

    if (configChanged) {
      await ctx.db
        .update(appRemoteConfigs)
        .set({
          maintenance: nextStatus === 'maintenance',
          maintenanceMessage: nextMaintenanceMessage,
          updatedAt: new Date(),
        })
        .where(eq(appRemoteConfigs.appId, id))
        .catch(() => {});
    }

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.updated',
      module: 'apps',
      targetType: 'connected_app',
      targetId: id,
      details: {
        name: updated[0].name,
        package_name: updated[0].packageName,
        status: updated[0].status,
        version: updated[0].currentVersion,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    if (nextStatus !== existing.status) {
      await dispatchWebhooksForEvent(
        ctx,
        id,
        'app.status_changed',
        { previousStatus: existing.status, status: nextStatus, appName: updated[0].name },
        updated[0].appUid
      );
    }

    if (configChanged) {
      await dispatchWebhooksForEvent(
        ctx,
        id,
        'app.remote_config_updated',
        {
          package_name: effectivePkg,
          version_name: updated[0].currentVersion,
          version_code: extractAppVersionCode(updated[0].settingsJson),
          status: updated[0].status,
          ads_enabled: updated[0].adsEnabled,
        },
        updated[0].appUid
      );
    }

    return jsonResponse({
      app: formatAppRecord(updated[0], new URL(ctx.request.url).origin),
    });
  });

  router.delete('/api/apps/:id', async (ctx: WorkerContext) => {
    const id = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, id, 'apps.manage');
    if (permFail) return permFail;

    const existing = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, id)).limit(1);
    if (!existing[0]) return errorResponse(404, 'Connected app not found.');

    await ctx.db.delete(connectedApps).where(eq(connectedApps.id, id));

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.deleted',
      module: 'apps',
      targetType: 'connected_app',
      targetId: id,
      details: { appUid: existing[0].appUid, name: existing[0].name },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ deleted: true });
  });

  // ---- APP API KEYS MANAGEMENT ----
  router.get('/api/apps/:id/keys', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, ['apps.keys', 'apps.read']);
    if (permFail) return permFail;

    const keys = await ctx.db
      .select({
        id: appApiKeys.id,
        appId: appApiKeys.appId,
        name: appApiKeys.name,
        keyPrefix: appApiKeys.keyPrefix,
        scopes: appApiKeys.scopes,
        isActive: appApiKeys.isActive,
        lastUsedAt: appApiKeys.lastUsedAt,
        expiresAt: appApiKeys.expiresAt,
        revokedAt: appApiKeys.revokedAt,
        createdAt: appApiKeys.createdAt,
      })
      .from(appApiKeys)
      .where(eq(appApiKeys.appId, appId))
      .orderBy(desc(appApiKeys.createdAt));

    return jsonResponse({ data: keys });
  });

  router.post('/api/apps/:id/keys', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.keys');
    if (permFail) return permFail;

    const appRows = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    if (!appRows[0]) return errorResponse(404, 'Connected app not found.');

    const body = await readJsonBody<{
      name?: string;
      scopes?: string[];
      expiresInDays?: number;
    }>(ctx.request);

    const name = sanitizeText(body.name, 80) || `API Key ${new Date().toISOString().slice(0, 10)}`;
    const requestedScopes = Array.isArray(body.scopes)
      ? body.scopes.filter((s) => VALID_KEY_SCOPES.includes(s as (typeof VALID_KEY_SCOPES)[number]))
      : [...DEFAULT_KEY_SCOPES];
    const scopes = requestedScopes.length > 0 ? requestedScopes : [...DEFAULT_KEY_SCOPES];

    const expiresInDays = Number(body.expiresInDays);
    const expiresAt =
      Number.isFinite(expiresInDays) && expiresInDays > 0
        ? new Date(Date.now() + Math.min(3650, expiresInDays) * 86_400_000)
        : null;

    const rawApiKey = generateLiveApiKey();
    const keyHash = await computeSha256(rawApiKey);

    const inserted = await ctx.db
      .insert(appApiKeys)
      .values({
        appId,
        name,
        keyPrefix: rawApiKey.slice(0, 18),
        keyHash,
        scopes,
        isActive: true,
        expiresAt,
        createdBy: ctx.adminUser!.id,
      })
      .returning({
        id: appApiKeys.id,
        appId: appApiKeys.appId,
        name: appApiKeys.name,
        keyPrefix: appApiKeys.keyPrefix,
        scopes: appApiKeys.scopes,
        isActive: appApiKeys.isActive,
        expiresAt: appApiKeys.expiresAt,
        createdAt: appApiKeys.createdAt,
      });

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.api_key_created',
      module: 'apps',
      targetType: 'app_api_key',
      targetId: inserted[0].id,
      details: { appId, appUid: appRows[0].appUid, scopes },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ apiKey: rawApiKey, key: inserted[0] }, 201);
  });

  router.post('/api/apps/:id/keys/:keyId/rotate', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.keys');
    if (permFail) return permFail;

    const keyId = Number(ctx.params.keyId);
    const existingRows = await ctx.db
      .select()
      .from(appApiKeys)
      .where(and(eq(appApiKeys.id, keyId), eq(appApiKeys.appId, appId)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) return errorResponse(404, 'API key not found for this application.');

    await ctx.db
      .update(appApiKeys)
      .set({ isActive: false, revokedAt: new Date() })
      .where(eq(appApiKeys.id, keyId));

    const rawApiKey = generateLiveApiKey();
    const keyHash = await computeSha256(rawApiKey);
    const inserted = await ctx.db
      .insert(appApiKeys)
      .values({
        appId,
        name: `${existing.name} (Rotated)`,
        keyPrefix: rawApiKey.slice(0, 18),
        keyHash,
        scopes: existing.scopes,
        isActive: true,
        expiresAt: existing.expiresAt,
        createdBy: ctx.adminUser!.id,
      })
      .returning({
        id: appApiKeys.id,
        appId: appApiKeys.appId,
        name: appApiKeys.name,
        keyPrefix: appApiKeys.keyPrefix,
        scopes: appApiKeys.scopes,
        isActive: appApiKeys.isActive,
        expiresAt: appApiKeys.expiresAt,
        createdAt: appApiKeys.createdAt,
      });

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.api_key_rotated',
      module: 'apps',
      targetType: 'app_api_key',
      targetId: inserted[0].id,
      details: { appId, rotatedFromId: keyId },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ apiKey: rawApiKey, key: inserted[0] });
  });

  router.delete('/api/apps/:id/keys/:keyId', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.keys');
    if (permFail) return permFail;

    const keyId = Number(ctx.params.keyId);
    const existingRows = await ctx.db
      .select()
      .from(appApiKeys)
      .where(and(eq(appApiKeys.id, keyId), eq(appApiKeys.appId, appId)))
      .limit(1);
    if (!existingRows[0]) return errorResponse(404, 'API key not found.');

    await ctx.db
      .update(appApiKeys)
      .set({ isActive: false, revokedAt: new Date() })
      .where(eq(appApiKeys.id, keyId));

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.api_key_revoked',
      module: 'apps',
      targetType: 'app_api_key',
      targetId: keyId,
      details: { appId },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ revoked: true });
  });

  // ---- PER-APP & COMBINED END-USER MANAGEMENT ----
  const listAppUsersHandler = async (ctx: WorkerContext, forcedAppId?: number) => {
    const appIdScope =
      forcedAppId ??
      (ctx.url.searchParams.get('appId') && ctx.url.searchParams.get('appId') !== 'all'
        ? Number(ctx.url.searchParams.get('appId'))
        : null);
    const permFail =
      appIdScope && Number.isFinite(appIdScope)
        ? await requireAppAccess(ctx, appIdScope, 'apps.read')
        : await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const q = queryRecord(ctx);
    const params = parsePaginationQuery(q, ['lastActiveAt', 'createdAt', 'displayName', 'status'], 'lastActiveAt');
    const appIdParam = forcedAppId ?? (q.appId && q.appId !== 'all' ? Number(q.appId) : null);
    const statusFilter = sanitizeText(q.status || 'all', 20);

    const conditions: SQL[] = [];
    if (appIdParam && Number.isFinite(appIdParam)) {
      conditions.push(eq(appUsers.appId, appIdParam));
    }
    if (statusFilter !== 'all' && VALID_APP_USER_STATUSES.includes(statusFilter as (typeof VALID_APP_USER_STATUSES)[number])) {
      conditions.push(eq(appUsers.status, statusFilter));
    }
    if (params.search) {
      const pattern = `%${params.search.toLowerCase()}%`;
      conditions.push(
        sql`(lower(${appUsers.externalUserId}) LIKE ${pattern} OR lower(${appUsers.email}) LIKE ${pattern} OR lower(${appUsers.displayName}) LIKE ${pattern})`
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const [totalRows, rows] = await Promise.all([
      ctx.db
        .select({ total: sql<number>`cast(count(*) as integer)` })
        .from(appUsers)
        .where(whereClause),
      ctx.db
        .select({
          id: appUsers.id,
          appId: appUsers.appId,
          appName: connectedApps.name,
          appUid: connectedApps.appUid,
          platform: connectedApps.platform,
          externalUserId: appUsers.externalUserId,
          email: appUsers.email,
          displayName: appUsers.displayName,
          status: appUsers.status,
          appVersion: appUsers.appVersion,
          deviceModel: appUsers.deviceModel,
          osVersion: appUsers.osVersion,
          country: appUsers.country,
          ipAddress: appUsers.ipAddress,
          totalSessions: appUsers.totalSessions,
          lastActiveAt: appUsers.lastActiveAt,
          createdAt: appUsers.createdAt,
        })
        .from(appUsers)
        .innerJoin(connectedApps, eq(appUsers.appId, connectedApps.id))
        .where(whereClause)
        .orderBy(desc(appUsers.lastActiveAt))
        .limit(params.pageSize)
        .offset((params.page - 1) * params.pageSize),
    ]);

    return jsonResponse({
      data: rows,
      total: Number(totalRows[0]?.total ?? 0),
      page: params.page,
      pageSize: params.pageSize,
    });
  };

  router.get('/api/app-users', (ctx) => listAppUsersHandler(ctx));
  router.get('/api/apps/:id/users', (ctx) => listAppUsersHandler(ctx, Number(ctx.params.id)));

  router.post('/api/apps/:id/users', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const appRows = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    if (!appRows[0]) return errorResponse(404, 'Connected app not found.');

    const body = await readJsonBody<{
      externalUserId?: string;
      email?: string;
      displayName?: string;
      appVersion?: string;
      deviceModel?: string;
      osVersion?: string;
      country?: string;
    }>(ctx.request);

    const externalUserId = sanitizeText(body.externalUserId, 120) || generateUid('endusr');
    const now = new Date();

    const upserted = await ctx.db
      .insert(appUsers)
      .values({
        appId,
        externalUserId,
        email: sanitizeText(body.email, 160).toLowerCase(),
        displayName: sanitizeText(body.displayName, 120),
        status: 'active',
        appVersion: sanitizeText(body.appVersion, 40),
        deviceModel: sanitizeText(body.deviceModel, 80),
        osVersion: sanitizeText(body.osVersion, 60),
        country: sanitizeText(body.country, 40),
        ipAddress: ctx.clientIp,
        lastActiveAt: now,
      })
      .onConflictDoUpdate({
        target: [appUsers.appId, appUsers.externalUserId],
        set: {
          email: sanitizeText(body.email, 160).toLowerCase(),
          displayName: sanitizeText(body.displayName, 120),
          appVersion: sanitizeText(body.appVersion, 40),
          lastActiveAt: now,
          updatedAt: now,
        },
      })
      .returning();

    return jsonResponse({ appUser: upserted[0] }, 201);
  });

  router.patch('/api/app-users/:userId', async (ctx: WorkerContext) => {
    const userId = Number(ctx.params.userId);
    const existingRows = await ctx.db.select().from(appUsers).where(eq(appUsers.id, userId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      const permFail = await requirePermission(ctx, 'apps.manage');
      if (permFail) return permFail;
      return errorResponse(404, 'App user not found.');
    }
    const permFail = await requireAppAccess(ctx, existing.appId, 'apps.manage');
    if (permFail) return permFail;

    const body = await readJsonBody<{
      status?: string;
      displayName?: string;
      email?: string;
      appVersion?: string;
    }>(ctx.request);

    const nextStatus = VALID_APP_USER_STATUSES.includes(
      (body.status || '') as (typeof VALID_APP_USER_STATUSES)[number]
    )
      ? (body.status as string)
      : existing.status;

    const updated = await ctx.db
      .update(appUsers)
      .set({
        status: nextStatus,
        displayName:
          body.displayName !== undefined ? sanitizeText(body.displayName, 120) : existing.displayName,
        email: body.email !== undefined ? sanitizeText(body.email, 160).toLowerCase() : existing.email,
        appVersion:
          body.appVersion !== undefined ? sanitizeText(body.appVersion, 40) : existing.appVersion,
        updatedAt: new Date(),
      })
      .where(eq(appUsers.id, userId))
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.end_user_updated',
      module: 'apps',
      targetType: 'app_user',
      targetId: userId,
      details: { appId: existing.appId, externalUserId: existing.externalUserId, status: nextStatus },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    if (nextStatus !== existing.status) {
      const appRow = await ctx.db
        .select({ appUid: connectedApps.appUid })
        .from(connectedApps)
        .where(eq(connectedApps.id, existing.appId))
        .limit(1);
      await dispatchWebhooksForEvent(
        ctx,
        existing.appId,
        nextStatus === 'banned' ? 'app_user.banned' : 'app_user.status_changed',
        { externalUserId: existing.externalUserId, status: nextStatus },
        appRow[0]?.appUid || String(existing.appId)
      );
    }

    return jsonResponse({ appUser: updated[0] });
  });

  router.delete('/api/app-users/:userId', async (ctx: WorkerContext) => {
    const userId = Number(ctx.params.userId);
    const existingRows = await ctx.db.select().from(appUsers).where(eq(appUsers.id, userId)).limit(1);
    if (!existingRows[0]) {
      const permFail = await requirePermission(ctx, 'apps.manage');
      if (permFail) return permFail;
      return errorResponse(404, 'App user not found.');
    }
    const permFail = await requireAppAccess(ctx, existingRows[0].appId, 'apps.manage');
    if (permFail) return permFail;

    await ctx.db.delete(appUsers).where(eq(appUsers.id, userId));
    return jsonResponse({ deleted: true });
  });

  router.get('/api/app-users/:userId/activity', async (ctx: WorkerContext) => {
    const userId = Number(ctx.params.userId);
    const existingRows = await ctx.db.select().from(appUsers).where(eq(appUsers.id, userId)).limit(1);
    if (!existingRows[0]) {
      const permFail = await requirePermission(ctx, 'apps.read');
      if (permFail) return permFail;
      return errorResponse(404, 'App user not found.');
    }
    const permFail = await requireAppAccess(ctx, existingRows[0].appId, 'apps.read');
    if (permFail) return permFail;

    const events = await ctx.db
      .select()
      .from(appEvents)
      .where(eq(appEvents.appUserId, userId))
      .orderBy(desc(appEvents.createdAt))
      .limit(50);

    return jsonResponse({ data: events });
  });

  // ---- APP EVENTS, HEALTH & ERROR MONITORING ----
  router.get('/api/apps/:id/events', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const severity = sanitizeText(ctx.url.searchParams.get('severity') || 'all', 20);
    const conditions: SQL[] = [eq(appEvents.appId, appId)];
    if (severity !== 'all') {
      conditions.push(eq(appEvents.severity, severity));
    }

    const rows = await ctx.db
      .select()
      .from(appEvents)
      .where(and(...conditions))
      .orderBy(desc(appEvents.createdAt))
      .limit(100);

    return jsonResponse({ data: rows });
  });

  router.get('/api/errors', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const appIdParam = ctx.url.searchParams.get('appId');
    const parsedAppId = appIdParam && appIdParam !== 'all' ? Number(appIdParam) : null;

    const eventConds: SQL[] = [sql`${appEvents.severity} IN ('warn', 'error', 'critical')`];
    const logConds: SQL[] = [sql`${apiLogs.statusCode} >= 400`];
    if (parsedAppId && Number.isFinite(parsedAppId)) {
      eventConds.push(eq(appEvents.appId, parsedAppId));
      logConds.push(eq(apiLogs.appId, parsedAppId));
    }

    const [sdkErrors, httpErrors, apps] = await Promise.all([
      ctx.db
        .select({
          id: appEvents.id,
          appId: appEvents.appId,
          appName: connectedApps.name,
          eventType: appEvents.eventType,
          eventName: appEvents.eventName,
          severity: appEvents.severity,
          latencyMs: appEvents.latencyMs,
          payload: appEvents.payload,
          createdAt: appEvents.createdAt,
        })
        .from(appEvents)
        .innerJoin(connectedApps, eq(appEvents.appId, connectedApps.id))
        .where(and(...eventConds))
        .orderBy(desc(appEvents.createdAt))
        .limit(60),
      ctx.db
        .select()
        .from(apiLogs)
        .where(and(...logConds))
        .orderBy(desc(apiLogs.createdAt))
        .limit(60),
      ctx.db
        .select({
          id: connectedApps.id,
          name: connectedApps.name,
          appUid: connectedApps.appUid,
          platform: connectedApps.platform,
          status: connectedApps.status,
          healthStatus: connectedApps.healthStatus,
          lastHeartbeatAt: connectedApps.lastHeartbeatAt,
          lastLatencyMs: connectedApps.lastLatencyMs,
          errorCount24h: connectedApps.errorCount24h,
        })
        .from(connectedApps)
        .orderBy(desc(connectedApps.updatedAt)),
    ]);

    return jsonResponse({ sdkErrors, httpErrors, apps });
  });

  // ---- ISOLATED PER-APP EXPORT (CSV OR JSON) ----
  router.get('/api/apps/:id/export', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.read');
    if (permFail) return permFail;

    const format = sanitizeText(ctx.url.searchParams.get('format') || 'json', 10).toLowerCase();

    const appRows = await ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1);
    const app = appRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');

    const [endUsers, events, flags, releases, ads, txs, notifs, tickets] = await Promise.all([
      ctx.db.select().from(appUsers).where(eq(appUsers.appId, appId)),
      ctx.db.select().from(appEvents).where(eq(appEvents.appId, appId)).orderBy(desc(appEvents.createdAt)).limit(500),
      ctx.db.select().from(featureFlags).where(eq(featureFlags.appId, appId)),
      ctx.db.select().from(appReleases).where(eq(appReleases.appId, appId)),
      ctx.db.select().from(adConfigs).where(eq(adConfigs.appId, appId)),
      ctx.db.select().from(transactions).where(eq(transactions.appId, appId)),
      ctx.db.select().from(notifications).where(eq(notifications.appId, appId)),
      ctx.db.select().from(supportTickets).where(eq(supportTickets.appId, appId)),
    ]);

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: `apps.exported_${format}`,
      module: 'apps',
      targetType: 'connected_app',
      targetId: appId,
      details: { appUid: app.appUid, format },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    if (format === 'csv') {
      const csv = toCsv(
        [
          'externalUserId',
          'email',
          'displayName',
          'status',
          'appVersion',
          'deviceModel',
          'country',
          'totalSessions',
          'lastActiveAt',
        ],
        endUsers.map((u) => ({
          externalUserId: u.externalUserId,
          email: u.email,
          displayName: u.displayName,
          status: u.status,
          appVersion: u.appVersion,
          deviceModel: u.deviceModel,
          country: u.country,
          totalSessions: u.totalSessions,
          lastActiveAt: new Date(u.lastActiveAt).toISOString(),
        }))
      );
      return new Response(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${app.slug}-users-export.csv"`,
        },
      });
    }

    const payload = {
      exportedAt: new Date().toISOString(),
      app: { ...app, webhookSecret: undefined },
      endUsers,
      events,
      flags,
      releases,
      ads,
      transactions: txs,
      notifications: notifs,
      supportTickets: tickets,
    };

    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${app.slug}-full-export.json"`,
      },
    });
  });

  // ---- WEBHOOKS & DELIVERY LOGS ----
  router.get('/api/webhooks', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, ['webhooks.manage', 'apps.read']);
    if (permFail) return permFail;

    const appIdParam = ctx.url.searchParams.get('appId');
    const parsedAppId = appIdParam && appIdParam !== 'all' ? Number(appIdParam) : null;

    const rows = await ctx.db
      .select({
        id: webhooks.id,
        appId: webhooks.appId,
        appName: connectedApps.name,
        name: webhooks.name,
        targetUrl: webhooks.targetUrl,
        events: webhooks.events,
        isActive: webhooks.isActive,
        lastStatusCode: webhooks.lastStatusCode,
        lastTriggeredAt: webhooks.lastTriggeredAt,
        createdAt: webhooks.createdAt,
      })
      .from(webhooks)
      .leftJoin(connectedApps, eq(webhooks.appId, connectedApps.id))
      .where(parsedAppId ? eq(webhooks.appId, parsedAppId) : undefined)
      .orderBy(desc(webhooks.createdAt));

    return jsonResponse({ data: rows });
  });

  router.post('/api/webhooks', async (ctx: WorkerContext) => {
    const body = await readJsonBody<{
      appId?: number | null;
      name?: string;
      targetUrl?: string;
      events?: string[];
    }>(ctx.request);

    const scopedAppId = body.appId ? Number(body.appId) : null;
    const permFail =
      scopedAppId && Number.isFinite(scopedAppId)
        ? await requireAppAccess(ctx, scopedAppId, ['webhooks.manage', 'apps.manage'])
        : await requirePermission(ctx, 'webhooks.manage');
    if (permFail) return permFail;

    const name = sanitizeText(body.name, 100);
    const targetUrl = sanitizeText(body.targetUrl, 400);
    if (!name || !isValidWebhookUrl(targetUrl)) {
      return errorResponse(400, 'Webhook name and a valid public http/https target URL are required.');
    }

    const events = Array.isArray(body.events) && body.events.length > 0
      ? body.events.map((e) => sanitizeText(e, 60)).filter(Boolean)
      : ['*'];
    const signingSecret = `whsec_${generateSessionToken().slice(0, 32)}`;

    const created = await ctx.db
      .insert(webhooks)
      .values({
        appId: scopedAppId,
        name,
        targetUrl,
        events,
        signingSecret,
        isActive: true,
        createdBy: ctx.adminUser!.id,
      })
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'webhooks.created',
      module: 'apps',
      targetType: 'webhook',
      targetId: created[0].id,
      details: { name, targetUrl, appId: created[0].appId },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ webhook: created[0], signingSecret }, 201);
  });

  router.patch('/api/webhooks/:id', async (ctx: WorkerContext) => {
    const id = Number(ctx.params.id);
    const existing = await ctx.db.select().from(webhooks).where(eq(webhooks.id, id)).limit(1);
    if (!existing[0]) {
      const permFail = await requirePermission(ctx, 'webhooks.manage');
      if (permFail) return permFail;
      return errorResponse(404, 'Webhook not found.');
    }
    const permFail = existing[0].appId
      ? await requireAppAccess(ctx, existing[0].appId, ['webhooks.manage', 'apps.manage'])
      : await requirePermission(ctx, 'webhooks.manage');
    if (permFail) return permFail;

    const body = await readJsonBody<{
      isActive?: boolean;
      targetUrl?: string;
      events?: string[];
    }>(ctx.request);

    if (body.targetUrl !== undefined && !isValidWebhookUrl(body.targetUrl)) {
      return errorResponse(400, 'Invalid or non-public target URL.');
    }

    const updated = await ctx.db
      .update(webhooks)
      .set({
        isActive: typeof body.isActive === 'boolean' ? body.isActive : existing[0].isActive,
        targetUrl: body.targetUrl !== undefined ? sanitizeText(body.targetUrl, 400) : existing[0].targetUrl,
        events:
          Array.isArray(body.events) && body.events.length > 0
            ? body.events.map((e) => sanitizeText(e, 60)).filter(Boolean)
            : existing[0].events,
        updatedAt: new Date(),
      })
      .where(eq(webhooks.id, id))
      .returning();

    return jsonResponse({ webhook: { ...updated[0], signingSecret: undefined } });
  });

  router.delete('/api/webhooks/:id', async (ctx: WorkerContext) => {
    const id = Number(ctx.params.id);
    const existing = await ctx.db.select().from(webhooks).where(eq(webhooks.id, id)).limit(1);
    if (!existing[0]) {
      const permFail = await requirePermission(ctx, 'webhooks.manage');
      if (permFail) return permFail;
      return errorResponse(404, 'Webhook not found.');
    }
    const permFail = existing[0].appId
      ? await requireAppAccess(ctx, existing[0].appId, ['webhooks.manage', 'apps.manage'])
      : await requirePermission(ctx, 'webhooks.manage');
    if (permFail) return permFail;

    await ctx.db.delete(webhooks).where(eq(webhooks.id, id));
    return jsonResponse({ deleted: true });
  });

  router.post('/api/webhooks/:id/test', async (ctx: WorkerContext) => {
    const id = Number(ctx.params.id);
    const rows = await ctx.db.select().from(webhooks).where(eq(webhooks.id, id)).limit(1);
    const hook = rows[0];
    if (!hook) {
      const permFail = await requirePermission(ctx, 'webhooks.manage');
      if (permFail) return permFail;
      return errorResponse(404, 'Webhook not found.');
    }
    const permFail = hook.appId
      ? await requireAppAccess(ctx, hook.appId, ['webhooks.manage', 'apps.manage'])
      : await requirePermission(ctx, 'webhooks.manage');
    if (permFail) return permFail;

    let appUid = 'global';
    if (hook.appId) {
      const appRows = await ctx.db
        .select({ appUid: connectedApps.appUid })
        .from(connectedApps)
        .where(eq(connectedApps.id, hook.appId))
        .limit(1);
      if (appRows[0]) appUid = appRows[0].appUid;
    }

    const delivery = await deliverSingleWebhook(
      ctx,
      hook,
      'aegis.webhook.test',
      { message: 'Test event dispatched from Aegis Enterprise Console', triggeredBy: ctx.adminUser!.email },
      appUid
    );

    return jsonResponse({ delivery });
  });

  router.get('/api/webhooks/:id/deliveries', async (ctx: WorkerContext) => {
    const id = Number(ctx.params.id);
    const rows = await ctx.db.select().from(webhooks).where(eq(webhooks.id, id)).limit(1);
    const permFail = rows[0]?.appId
      ? await requireAppAccess(ctx, rows[0].appId, ['webhooks.manage', 'apps.read'])
      : await requirePermission(ctx, ['webhooks.manage', 'apps.read']);
    if (permFail) return permFail;

    const deliveries = await ctx.db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, id))
      .orderBy(desc(webhookDeliveries.createdAt))
      .limit(30);

    return jsonResponse({ data: deliveries });
  });

  // ---- APP-WISE ADMIN TEAM PERMISSIONS ----
  router.get('/api/team/app-permissions', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, ['roles.read', 'apps.read']);
    if (permFail) return permFail;

    const [teamUsers, apps, grants] = await Promise.all([
      ctx.db
        .select({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          status: users.status,
          roleName: roles.name,
          roleSlug: roles.slug,
        })
        .from(users)
        .leftJoin(roles, eq(users.roleId, roles.id))
        .where(eq(users.isAdmin, true)),
      ctx.db
        .select({
          id: connectedApps.id,
          name: connectedApps.name,
          appUid: connectedApps.appUid,
          platform: connectedApps.platform,
        })
        .from(connectedApps)
        .orderBy(connectedApps.name),
      ctx.db.select().from(userAppPermissions).orderBy(desc(userAppPermissions.updatedAt)),
    ]);

    return jsonResponse({ users: teamUsers, apps, grants });
  });

  router.put('/api/apps/:id/permissions', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'roles.manage');
    if (permFail) return permFail;

    const appId = Number(ctx.params.id);
    const body = await readJsonBody<{
      userId?: number;
      roleScope?: string;
      permissions?: string[];
    }>(ctx.request);

    const targetUserId = Number(body.userId);
    if (!Number.isFinite(targetUserId) || targetUserId <= 0) {
      return errorResponse(400, 'Valid admin userId is required.');
    }

    const roleScope = VALID_ROLE_SCOPES.includes((body.roleScope || '') as (typeof VALID_ROLE_SCOPES)[number])
      ? (body.roleScope as string)
      : 'admin';
    const perms = Array.isArray(body.permissions)
      ? body.permissions.map((p) => sanitizeText(p, 60)).filter(Boolean)
      : ['apps.read'];

    const upserted = await ctx.db
      .insert(userAppPermissions)
      .values({
        userId: targetUserId,
        appId,
        roleScope,
        permissions: perms,
        grantedBy: ctx.adminUser!.id,
      })
      .onConflictDoUpdate({
        target: [userAppPermissions.userId, userAppPermissions.appId],
        set: {
          roleScope,
          permissions: perms,
          grantedBy: ctx.adminUser!.id,
          updatedAt: new Date(),
        },
      })
      .returning();

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'apps.team_permission_updated',
      module: 'roles',
      targetType: 'user_app_permission',
      targetId: `${appId}:${targetUserId}`,
      details: { appId, targetUserId, roleScope, permissions: perms },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({ grant: upserted[0] });
  });

  router.delete('/api/apps/:id/permissions/:userId', async (ctx: WorkerContext) => {
    const permFail = await requirePermission(ctx, 'roles.manage');
    if (permFail) return permFail;

    const appId = Number(ctx.params.id);
    const userId = Number(ctx.params.userId);
    await ctx.db
      .delete(userAppPermissions)
      .where(and(eq(userAppPermissions.appId, appId), eq(userAppPermissions.userId, userId)));

    return jsonResponse({ revoked: true });
  });

  // ---- PUBLIC APP SDK ENDPOINTS (/api/v1/sdk/*) ----
  router.get('/api/v1/sdk/config', async (ctx: WorkerContext) => {
    const auth = await authenticateSdkRequest(ctx, 'config:read');
    if (!auth.ok) return auth.response;
    const { app } = auth;

    const latencyStart = Date.now();
    const [flags, ads, latestRelease, publishedNotices, collections, activeAnnouncements, remoteConfigRows] =
      await Promise.all([
        ctx.db
          .select({
            key: featureFlags.key,
            name: featureFlags.name,
            isEnabled: featureFlags.isEnabled,
            rolloutPercentage: featureFlags.rolloutPercentage,
            appId: featureFlags.appId,
          })
          .from(featureFlags)
          .where(sql`(${featureFlags.appId} = ${app.id} OR ${featureFlags.appId} IS NULL)`),
        ctx.db
          .select({
            id: adConfigs.id,
            name: adConfigs.name,
            network: adConfigs.network,
            adFormat: adConfigs.adFormat,
            placement: adConfigs.placement,
            admobUnitId: adConfigs.admobUnitId,
            frequencyCap: adConfigs.frequencyCap,
            visibilityRule: adConfigs.visibilityRule,
            isEnabled: adConfigs.isEnabled,
          })
          .from(adConfigs)
          .where(and(eq(adConfigs.appId, app.id), eq(adConfigs.isEnabled, true))),
        ctx.db
          .select()
          .from(appReleases)
          .where(and(eq(appReleases.appId, app.id), eq(appReleases.status, 'active')))
          .orderBy(desc(appReleases.createdAt))
          .limit(1),
        ctx.db
          .select({
            id: contentItems.id,
            title: contentItems.title,
            slug: contentItems.slug,
            excerpt: contentItems.excerpt,
            publishedAt: contentItems.publishedAt,
          })
          .from(contentItems)
          .where(and(eq(contentItems.appId, app.id), eq(contentItems.status, 'published')))
          .orderBy(desc(contentItems.publishedAt))
          .limit(10),
        ctx.db
          .select({
            slug: appCollections.slug,
            name: appCollections.name,
          })
          .from(appCollections)
          .where(eq(appCollections.appId, app.id)),
        ctx.db
          .select()
          .from(appAnnouncements)
          .where(and(eq(appAnnouncements.appId, app.id), eq(appAnnouncements.active, 1)))
          .orderBy(desc(appAnnouncements.priority), desc(appAnnouncements.createdAt))
          .limit(20),
        ctx.db
          .select()
          .from(appRemoteConfigs)
          .where(eq(appRemoteConfigs.appId, app.id))
          .limit(1),
      ]);

    const heartbeatLatency = Math.max(1, Date.now() - latencyStart);
    await ctx.db
      .update(connectedApps)
      .set({
        lastHeartbeatAt: new Date(),
        lastLatencyMs: heartbeatLatency,
        healthStatus: app.status === 'maintenance' ? 'degraded' : 'healthy',
      })
      .where(eq(connectedApps.id, app.id))
      .catch(() => {});

    const cleanFlags: Record<string, { enabled: boolean; rolloutPercentage: number; scoped: boolean }> = {};
    for (const f of flags) {
      const publicKey = f.appId ? f.key.replace(new RegExp(`@app${f.appId}$`), '') : f.key;
      if (!(publicKey in cleanFlags) || f.appId === app.id) {
        cleanFlags[publicKey] = {
          enabled: f.isEnabled,
          rolloutPercentage: f.rolloutPercentage,
          scoped: f.appId !== null,
        };
      }
    }

    const pkg = app.packageName || app.packageOrDomain;
    const reqOrigin = new URL(ctx.request.url).origin;
    const sdkBranding = formatBrandingForSdk({ ...app, packageName: pkg }, reqOrigin);
    const remotePayload = buildRemoteConfigPayload({
      app,
      remoteConfig: remoteConfigRows[0] ?? null,
      flags,
      latestRelease: latestRelease[0] ?? null,
      origin: reqOrigin,
    });

    return jsonResponse({
      package_name: pkg,
      app: {
        appUid: app.appUid,
        slug: app.slug,
        name: app.name,
        platform: app.platform,
        packageName: app.packageName,
        package_name: pkg,
        logoUrl: sdkBranding.logo_url,
        logo_url: sdkBranding.logo_url,
        backendNamespace: app.backendNamespace,
        integrationMode: app.integrationMode,
        status: app.status,
        maintenanceMode: remotePayload.maintenance,
        killSwitch: remotePayload.kill_switch,
        maintenanceMessage: remotePayload.maintenance_message,
        currentVersion: remotePayload.version_gate.current_version,
        versionCode: remotePayload.version_gate.version_code,
        version_code: remotePayload.version_gate.version_code,
        minSupportedVersion: remotePayload.version_gate.min_supported_version,
        minSupportedVersionCode: remotePayload.version_gate.min_supported_version_code,
        min_supported_version_code: remotePayload.version_gate.min_supported_version_code,
        forceUpdate: remotePayload.version_gate.force_update,
        force_update: remotePayload.version_gate.force_update,
        storeUrl: remotePayload.version_gate.storeUrl,
        play_store_url: remotePayload.links.play_store_url,
      },
      version_gate: remotePayload.version_gate,
      branding: sdkBranding,
      ads: {
        ...remotePayload.ads,
        admobAppId: remotePayload.ads.admob_app_id,
        placements: remotePayload.ads.ads_enabled ? ads : [],
      },
      featureFlags: cleanFlags,
      collections,
      notices: publishedNotices,
      announcements: (() => {
        const annMetaMap = extractAnnouncementMetaMap(app.settingsJson);
        return activeAnnouncements.map((a) => formatAnnouncementRow(a, pkg, annMetaMap));
      })(),
      links: remotePayload.links,
      share: remotePayload.share,
      privacy_policy: remotePayload.privacy_policy,
      banners: remotePayload.banners,
      remote_config: remotePayload,
    });
  });

  router.post('/api/v1/sdk/users/sync', async (ctx: WorkerContext) => {
    const auth = await authenticateSdkRequest(ctx, 'users:write');
    if (!auth.ok) return auth.response;
    const { app } = auth;

    const body = await readJsonBody<{
      externalUserId?: string;
      email?: string;
      displayName?: string;
      appVersion?: string;
      deviceModel?: string;
      osVersion?: string;
      country?: string;
      fcm_token?: string;
      fcmToken?: string;
      metadata?: Record<string, unknown>;
    }>(ctx.request);

    const externalUserId = sanitizeText(body.externalUserId, 120);
    if (!externalUserId) {
      return errorResponse(400, 'externalUserId is required.');
    }

    const fcmToken = sanitizeText(body.fcm_token || body.fcmToken || '', 500);
    const validFcmToken = fcmToken.length >= 20 && !/\s/.test(fcmToken) ? fcmToken : '';

    const existingRows = await ctx.db
      .select()
      .from(appUsers)
      .where(and(eq(appUsers.appId, app.id), eq(appUsers.externalUserId, externalUserId)))
      .limit(1);
    const existing = existingRows[0];

    if (existing && existing.status === 'banned') {
      return errorResponse(403, 'User access is banned for this application.', { status: 'banned' });
    }

    const now = new Date();
    let appUser: typeof appUsers.$inferSelect;
    const isNew = !existing;
    const fcmTokenHash = validFcmToken ? await hashFcmToken(validFcmToken) : '';
    const fcmTokenPreview = validFcmToken ? maskFcmToken(validFcmToken) : '';
    const mergedUserMetadata = {
      ...(existing?.metadata && typeof existing.metadata === 'object' ? existing.metadata : {}),
      ...(body.metadata && typeof body.metadata === 'object' ? body.metadata : {}),
      ...(validFcmToken
        ? {
            fcmTokenHash,
            fcmTokenPreview,
            fcmUpdatedAt: now.toISOString(),
          }
        : {}),
    };

    if (existing) {
      const updated = await ctx.db
        .update(appUsers)
        .set({
          email: body.email !== undefined ? sanitizeText(body.email, 160).toLowerCase() : existing.email,
          displayName:
            body.displayName !== undefined ? sanitizeText(body.displayName, 120) : existing.displayName,
          appVersion:
            body.appVersion !== undefined ? sanitizeText(body.appVersion, 40) : existing.appVersion,
          deviceModel:
            body.deviceModel !== undefined ? sanitizeText(body.deviceModel, 80) : existing.deviceModel,
          osVersion:
            body.osVersion !== undefined ? sanitizeText(body.osVersion, 60) : existing.osVersion,
          country: body.country !== undefined ? sanitizeText(body.country, 40) : existing.country,
          ipAddress: ctx.clientIp,
          metadata: mergedUserMetadata,
          totalSessions: existing.totalSessions + 1,
          lastActiveAt: now,
          updatedAt: now,
        })
        .where(eq(appUsers.id, existing.id))
        .returning();
      appUser = updated[0];
    } else {
      const inserted = await ctx.db
        .insert(appUsers)
        .values({
          appId: app.id,
          externalUserId,
          email: sanitizeText(body.email, 160).toLowerCase(),
          displayName: sanitizeText(body.displayName, 120),
          status: 'active',
          appVersion: sanitizeText(body.appVersion, 40),
          deviceModel: sanitizeText(body.deviceModel, 80),
          osVersion: sanitizeText(body.osVersion, 60),
          country: sanitizeText(body.country, 40),
          ipAddress: ctx.clientIp,
          metadata: mergedUserMetadata,
          totalSessions: 1,
          lastActiveAt: now,
        })
        .returning();
      appUser = inserted[0];
    }

    let nextSettingsJson =
      app.settingsJson && typeof app.settingsJson === 'object' && !Array.isArray(app.settingsJson)
        ? { ...(app.settingsJson as Record<string, unknown>) }
        : {};

    if (validFcmToken) {
      const storedFcmToken = await encryptPushSecret(validFcmToken, ctx.env);
      nextSettingsJson = withUpsertedPushDeviceToken(nextSettingsJson, {
        token: storedFcmToken,
        tokenPreview: fcmTokenPreview,
        externalUserId,
        platform: app.platform,
        appVersion: appUser.appVersion || undefined,
        deviceModel: appUser.deviceModel || undefined,
        updatedAt: now.toISOString(),
      });
      await ctx.db
        .update(connectedApps)
        .set({
          settingsJson: nextSettingsJson,
          updatedAt: now,
        })
        .where(eq(connectedApps.id, app.id))
        .catch(() => {});
      app.settingsJson = nextSettingsJson;
    }

    const { secret: offerSecret } = await ensureAppOfferClaimSecret(ctx, app);
    const userToken = await signSdkUserToken(offerSecret, app.id, appUser.externalUserId);

    await ctx.db
      .insert(appEvents)
      .values({
        appId: app.id,
        appUserId: appUser.id,
        eventType: 'session',
        eventName: isNew ? 'user.registered' : 'user.session_started',
        severity: 'info',
        payload: { appVersion: appUser.appVersion, deviceModel: appUser.deviceModel },
      })
      .catch(() => {});

    if (isNew) {
      await dispatchWebhooksForEvent(
        ctx,
        app.id,
        'app_user.created',
        { externalUserId: appUser.externalUserId, email: appUser.email, platform: app.platform },
        app.appUid
      );
    }

    return jsonResponse({ user: appUser, isNew, user_token: userToken }, isNew ? 201 : 200);
  });

  const resolveSdkAppForTelemetryWrite = async (
    ctx: WorkerContext,
    rawPkgHint: string
  ): Promise<{ ok: true; app: typeof connectedApps.$inferSelect } | { ok: false; response: Response }> => {
    const authHeader = ctx.request.headers.get('authorization') || '';
    const hasApiKey = Boolean(
      (ctx.request.headers.get('x-api-key') || '').trim() || authHeader.startsWith('Bearer ')
    );
    const hasAppId = Boolean(
      (ctx.request.headers.get('x-app-id') || ctx.url.searchParams.get('appId') || '').trim()
    );

    if (hasApiKey || hasAppId) {
      return authenticateSdkRequest(ctx, 'events:write', rawPkgHint);
    }

    const pkgCandidate = sanitizeText(
      rawPkgHint ||
        ctx.request.headers.get('x-package-name') ||
        ctx.url.searchParams.get('package_name') ||
        ctx.url.searchParams.get('packageName') ||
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
    const settings = (app.settingsJson || {}) as Record<string, unknown>;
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
  };

  router.post('/api/v1/sdk/events', async (ctx: WorkerContext) => {
    interface SdkEventInput {
      package_name?: string;
      packageName?: string;
      namespace?: string;
      externalUserId?: string;
      eventType?: string;
      event_type?: string;
      eventName?: string;
      event?: string;
      name?: string;
      severity?: string;
      latencyMs?: number;
      adConfigId?: number;
      screen?: string;
      trigger?: string;
      version_name?: string;
      version_code?: number | string;
      timestamp_ms?: number | string;
      payload?: Record<string, unknown>;
      params?: Record<string, unknown>;
      properties?: Record<string, unknown>;
    }

    const body = await readJsonBody<
      SdkEventInput & {
        events?: SdkEventInput[];
      }
    >(ctx.request);

    const rawPkg = sanitizeText(body.package_name || body.packageName || '', 180);
    const resolved = await resolveSdkAppForTelemetryWrite(ctx, rawPkg);
    if (!resolved.ok) return resolved.response;
    const { app } = resolved;

    const batch: SdkEventInput[] =
      Array.isArray(body.events) && body.events.length > 0 ? body.events.slice(0, 50) : [body];

    const insertedRows: Array<typeof appEvents.$inferSelect> = [];
    let errorIncrement = 0;
    let maxLatencyMs = 0;
    let hasCritical = false;

    for (const item of batch) {
      const eventType =
        sanitizeText(item.eventType || item.event_type || body.eventType || 'analytics', 40) ||
        'analytics';
      const eventName = sanitizeText(item.eventName || item.event || item.name, 120);
      if (!eventName) {
        if (batch.length === 1) {
          return errorResponse(400, 'eventName (or event) is required.');
        }
        continue;
      }

      const rawSeverity = item.severity || body.severity || '';
      const severity = ['info', 'warn', 'error', 'critical'].includes(rawSeverity)
        ? rawSeverity
        : 'info';
      const latencyMs = Math.max(0, Math.round(Number(item.latencyMs ?? body.latencyMs) || 0));
      if (latencyMs > maxLatencyMs) maxLatencyMs = latencyMs;

      const extUserId = sanitizeText(item.externalUserId || body.externalUserId, 120);
      let appUserId: number | null = null;
      if (extUserId) {
        const u = await ctx.db
          .select({ id: appUsers.id })
          .from(appUsers)
          .where(and(eq(appUsers.appId, app.id), eq(appUsers.externalUserId, extUserId)))
          .limit(1);
        appUserId = u[0]?.id ?? null;
      }

      const basePayload =
        item.payload && typeof item.payload === 'object'
          ? item.payload
          : item.params && typeof item.params === 'object'
            ? item.params
            : item.properties && typeof item.properties === 'object'
              ? item.properties
              : {};
      const enrichedPayload: Record<string, unknown> = { ...basePayload };
      const ns = sanitizeText(
        item.namespace || body.namespace || ctx.request.headers.get('x-aegis-namespace') || '',
        100
      );
      const scr = sanitizeText(item.screen || body.screen || '', 80);
      const trg = sanitizeText(item.trigger || body.trigger || '', 80);
      const verName = sanitizeText(
        item.version_name || body.version_name || ctx.request.headers.get('x-app-version-name') || '',
        40
      );
      const verCodeNum = Number(
        item.version_code ?? body.version_code ?? ctx.request.headers.get('x-app-version-code') ?? 0
      );
      if (ns && enrichedPayload.namespace === undefined) enrichedPayload.namespace = ns;
      if (scr && enrichedPayload.screen === undefined) enrichedPayload.screen = scr;
      if (trg && enrichedPayload.trigger === undefined) enrichedPayload.trigger = trg;
      if (verName && enrichedPayload.version_name === undefined) enrichedPayload.version_name = verName;
      if (Number.isFinite(verCodeNum) && verCodeNum > 0 && enrichedPayload.version_code === undefined) {
        enrichedPayload.version_code = Math.floor(verCodeNum);
      }
      if (item.timestamp_ms !== undefined && enrichedPayload.timestamp_ms === undefined) {
        enrichedPayload.timestamp_ms = Number(item.timestamp_ms) || Date.now();
      }

      const inserted = await ctx.db
        .insert(appEvents)
        .values({
          appId: app.id,
          appUserId,
          eventType,
          eventName,
          severity,
          latencyMs,
          payload: enrichedPayload,
        })
        .returning();
      if (inserted[0]) insertedRows.push(inserted[0]);

      // Optional atomic AdMob impression/click tracking
      const targetAdConfigId = item.adConfigId ?? body.adConfigId;
      if (targetAdConfigId && (eventType === 'ad_impression' || eventType === 'ad_click')) {
        const adId = Number(targetAdConfigId);
        const adRows = await ctx.db
          .select()
          .from(adConfigs)
          .where(and(eq(adConfigs.id, adId), eq(adConfigs.appId, app.id)))
          .limit(1);
        if (adRows[0]) {
          const addedImpr = eventType === 'ad_impression' ? 1 : 0;
          const addedClicks = eventType === 'ad_click' ? 1 : 0;
          const addedRevCents =
            addedImpr > 0 && adRows[0].ecpmCents > 0
              ? Math.round(adRows[0].ecpmCents / 1000)
              : 0;
          await ctx.db
            .update(adConfigs)
            .set({
              impressions: sql`${adConfigs.impressions} + ${addedImpr}`,
              clicks: sql`${adConfigs.clicks} + ${addedClicks}`,
              revenueCents: sql`${adConfigs.revenueCents} + ${addedRevCents}`,
              updatedAt: new Date(),
            })
            .where(eq(adConfigs.id, adId));
        }
      }

      if (severity === 'error' || severity === 'critical') {
        errorIncrement += 1;
        if (severity === 'critical') hasCritical = true;
        await dispatchWebhooksForEvent(
          ctx,
          app.id,
          'app.error',
          { eventName, severity, payload: enrichedPayload },
          app.appUid
        );
      }
    }

    if (insertedRows.length === 0) {
      return errorResponse(400, 'At least one valid event with eventName (or event) is required.');
    }

    await ctx.db
      .update(connectedApps)
      .set({
        lastHeartbeatAt: new Date(),
        lastLatencyMs: maxLatencyMs > 0 ? maxLatencyMs : app.lastLatencyMs,
        errorCount24h:
          errorIncrement > 0 ? sql`${connectedApps.errorCount24h} + ${errorIncrement}` : app.errorCount24h,
        healthStatus: hasCritical ? 'degraded' : app.healthStatus,
      })
      .where(eq(connectedApps.id, app.id))
      .catch(() => {});

    return jsonResponse(
      {
        ok: true,
        recorded: insertedRows.length,
        event: insertedRows[0],
        events: insertedRows,
      },
      201
    );
  });

  router.post('/api/v1/errors/report', async (ctx: WorkerContext) => {
    interface ErrorReportItem {
      package_name?: string;
      packageName?: string;
      namespace?: string;
      severity?: string;
      error_type?: string;
      errorType?: string;
      type?: string;
      name?: string;
      message?: string;
      error_message?: string;
      errorMessage?: string;
      stack_trace?: string;
      stackTrace?: string;
      stack?: string;
      screen?: string;
      version_name?: string;
      versionName?: string;
      version_code?: number | string;
      versionCode?: number | string;
      timestamp_ms?: number | string;
      externalUserId?: string;
      context?: Record<string, unknown>;
      payload?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    }

    const body = await readJsonBody<
      ErrorReportItem & {
        errors?: ErrorReportItem[];
        reports?: ErrorReportItem[];
      }
    >(ctx.request);

    const rawPkg = sanitizeText(body.package_name || body.packageName || '', 180);
    const resolved = await resolveSdkAppForTelemetryWrite(ctx, rawPkg);
    if (!resolved.ok) return resolved.response;
    const { app } = resolved;

    const batch: ErrorReportItem[] = Array.isArray(body.errors) && body.errors.length > 0
      ? body.errors.slice(0, 30)
      : Array.isArray(body.reports) && body.reports.length > 0
        ? body.reports.slice(0, 30)
        : [body];

    const insertedRows: Array<typeof appEvents.$inferSelect> = [];
    let hasCritical = false;

    for (const item of batch) {
      const errorType = sanitizeText(
        item.error_type || item.errorType || item.type || item.name || body.error_type || '',
        120
      );
      const message = sanitizeText(
        item.message || item.error_message || item.errorMessage || body.message || '',
        1000
      );
      if (!message && !errorType) {
        if (batch.length === 1) {
          return errorResponse(400, 'error_type or message is required.');
        }
        continue;
      }

      const rawSeverity = String(item.severity || body.severity || 'error').toLowerCase();
      const severity = ['warn', 'error', 'critical'].includes(rawSeverity) ? rawSeverity : 'error';
      if (severity === 'critical') hasCritical = true;

      const stackTrace = sanitizeText(
        item.stack_trace || item.stackTrace || item.stack || '',
        4000
      );
      const screen = sanitizeText(item.screen || body.screen || '', 80);
      const versionName = sanitizeText(
        item.version_name ||
          item.versionName ||
          body.version_name ||
          ctx.request.headers.get('x-app-version-name') ||
          app.currentVersion,
        40
      );
      const versionCodeNum = Number(
        item.version_code ??
          item.versionCode ??
          body.version_code ??
          ctx.request.headers.get('x-app-version-code') ??
          0
      );
      const namespace = sanitizeText(
        item.namespace ||
          body.namespace ||
          ctx.request.headers.get('x-aegis-namespace') ||
          app.backendNamespace,
        100
      );
      const extraContext =
        item.context && typeof item.context === 'object'
          ? item.context
          : item.payload && typeof item.payload === 'object'
            ? item.payload
            : item.metadata && typeof item.metadata === 'object'
              ? item.metadata
              : {};

      const payload: Record<string, unknown> = {
        ...extraContext,
        error_type: errorType || 'client_error_report',
        message: message || errorType,
        ...(stackTrace ? { stack_trace: stackTrace } : {}),
        ...(screen ? { screen } : {}),
        ...(versionName ? { version_name: versionName } : {}),
        ...(Number.isFinite(versionCodeNum) && versionCodeNum > 0
          ? { version_code: Math.floor(versionCodeNum) }
          : {}),
        namespace,
        timestamp_ms: Number(item.timestamp_ms ?? body.timestamp_ms) || Date.now(),
      };

      const eventName = errorType || 'client_error_report';
      const inserted = await ctx.db
        .insert(appEvents)
        .values({
          appId: app.id,
          appUserId: null,
          eventType: 'error',
          eventName,
          severity,
          latencyMs: 0,
          payload,
        })
        .returning();
      if (inserted[0]) insertedRows.push(inserted[0]);

      await dispatchWebhooksForEvent(
        ctx,
        app.id,
        'app.error',
        { eventName, severity, payload },
        app.appUid
      );
    }

    if (insertedRows.length === 0) {
      return errorResponse(400, 'At least one valid error report with error_type or message is required.');
    }

    await ctx.db
      .update(connectedApps)
      .set({
        lastHeartbeatAt: new Date(),
        errorCount24h: sql`${connectedApps.errorCount24h} + ${insertedRows.length}`,
        healthStatus: hasCritical ? 'degraded' : app.healthStatus,
      })
      .where(eq(connectedApps.id, app.id))
      .catch(() => {});

    return jsonResponse(
      {
        ok: true,
        package_name: app.packageName || app.packageOrDomain,
        recorded: insertedRows.length,
        error: insertedRows[0],
        errors: insertedRows,
      },
      201
    );
  });

  router.post('/api/v1/sdk/transactions', async (ctx: WorkerContext) => {
    const auth = await authenticateSdkRequest(ctx, 'commerce:write');
    if (!auth.ok) return auth.response;
    const { app } = auth;

    const body = await readJsonBody<{
      reference?: string;
      amountCents?: number;
      currency?: string;
      type?: string;
      status?: string;
      paymentMethodLabel?: string;
      externalUserId?: string;
      metadata?: Record<string, unknown>;
    }>(ctx.request);

    const amountCents = Math.round(Number(body.amountCents));
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      return errorResponse(400, 'amountCents must be a positive integer.');
    }

    const reference =
      sanitizeText(body.reference, 80) ||
      `SDK-${app.id}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    const created = await ctx.db
      .insert(transactions)
      .values({
        appId: app.id,
        reference,
        amountCents,
        currency: sanitizeText(body.currency || 'USD', 8).toUpperCase(),
        type: ['payment', 'refund', 'payout'].includes(body.type || '') ? body.type! : 'payment',
        status: ['succeeded', 'pending', 'failed', 'refunded', 'flagged'].includes(body.status || '')
          ? body.status!
          : 'succeeded',
        paymentMethodLabel: sanitizeText(body.paymentMethodLabel || `${app.platform.toUpperCase()} SDK`, 64),
        metadata: {
          ...(body.metadata && typeof body.metadata === 'object' ? body.metadata : {}),
          externalUserId: body.externalUserId ? sanitizeText(body.externalUserId, 120) : undefined,
        },
      })
      .returning();

    await dispatchWebhooksForEvent(
      ctx,
      app.id,
      'transaction.recorded',
      { reference: created[0].reference, amountCents, currency: created[0].currency, status: created[0].status },
      app.appUid
    );

    return jsonResponse({ transaction: created[0] }, 201);
  });
}
