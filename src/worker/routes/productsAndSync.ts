import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import {
  appAnnouncements,
  appOfferClaims,
  appProducts,
  appReleases,
  appRemoteConfigs,
  appUsers,
  categories,
  connectedApps,
  contentItems,
  featureFlags,
  files,
} from '../../db/schema.ts';
import { ensureSystemSeeded } from '../../db/seed.ts';
import { formatBrandingForSdk } from '../../lib/appBranding.ts';
import {
  extractDailyRewardsConfig,
  validateAndNormalizeDailyRewardsInput,
  withDailyRewardsSettings,
} from '../../lib/dailyRewards.ts';
import { isSdkUserTokenFormat, verifySdkUserToken } from '../../lib/offerAuth.ts';
import { extractAnnouncementMetaMap } from '../../lib/packageSync.ts';
import {
  buildSdkMediaPath,
  formatProductForAdmin,
  formatProductForSdk,
  normalizeCurrency,
  normalizeItemType,
  normalizeProductStatus,
  parseOfferDurationHours,
  parseOfferExpiresAtMs,
  parseProductStock,
  resolveAbsoluteMediaUrl,
  resolveOfferMetadataPatch,
  resolveProductPricingInput,
  sanitizeGalleryUrls,
  sanitizeProductImageUrl,
  sanitizeProductSlug,
  sanitizeProductUid,
  validateStrictProductMetadata,
  type OfferClaimStateLike,
  type ProductRowLike,
} from '../../lib/products.ts';
import { hasPermission } from '../../lib/rbac.ts';
import { sanitizeText } from '../../lib/security.ts';
import { writeAuditLog } from '../audit.ts';
import { loadAuthenticatedAdmin, requireAppAccess, requirePermission } from '../auth.ts';
import { errorResponse, jsonResponse, queryRecord, readJsonBody } from '../http.ts';
import type { WorkerRouter } from '../router.ts';
import type { WorkerContext } from '../types.ts';
import {
  authenticateSdkRequest,
  dispatchWebhooksForEvent,
  ensureAppOfferClaimSecret,
} from './multiAppAndSdk.ts';
import {
  buildRemoteConfigPayload,
  formatAnnouncementRow,
  resolveSdkAppForPackageRead,
} from './packageSync.ts';

function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function asProductRowLike(row: typeof appProducts.$inferSelect): ProductRowLike {
  return {
    id: row.id,
    appId: row.appId,
    packageName: row.packageName,
    productUid: row.productUid,
    slug: row.slug,
    itemType: row.itemType,
    name: row.name,
    description: row.description,
    category: row.category,
    priceCents: row.priceCents,
    offerPriceCents: row.offerPriceCents,
    offerLabel: row.offerLabel,
    currency: row.currency,
    stock: row.stock,
    status: row.status,
    imageUrl: row.imageUrl,
    imageFileId: row.imageFileId,
    galleryUrls: Array.isArray(row.galleryUrls) ? row.galleryUrls : [],
    isFeatured: Boolean(row.isFeatured),
    sortOrder: row.sortOrder,
    metadata:
      row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? row.metadata
        : {},
    publishedAt: row.publishedAt,
    deletedAt: row.deletedAt,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseOptionalPositiveInt(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

async function resolveAndPromoteImageFile(
  ctx: WorkerContext,
  appId: number,
  rawImageFileId: unknown
): Promise<
  | { ok: true; fileId: number | null; mediaPath: string }
  | { ok: false; response: Response }
> {
  if (rawImageFileId === undefined) {
    return { ok: true, fileId: null, mediaPath: '' };
  }
  if (rawImageFileId === null || rawImageFileId === '') {
    return { ok: true, fileId: null, mediaPath: '' };
  }
  const fileId = parseOptionalPositiveInt(rawImageFileId);
  if (!fileId) {
    return { ok: false, response: errorResponse(400, 'Invalid imageFileId.') };
  }

  const fileRows = await ctx.db.select().from(files).where(eq(files.id, fileId)).limit(1);
  const fileRow = fileRows[0];
  if (!fileRow || fileRow.deletedAt) {
    return { ok: false, response: errorResponse(404, 'Referenced image asset was not found.') };
  }
  if (fileRow.appId !== null && fileRow.appId !== appId) {
    return {
      ok: false,
      response: errorResponse(
        403,
        'Cross-app isolation violation: Referenced image belongs to a different application.'
      ),
    };
  }
  if (!fileRow.mimeType.startsWith('image/')) {
    return {
      ok: false,
      response: errorResponse(400, 'Referenced file must be an image (PNG, JPEG, WEBP, or SVG).'),
    };
  }

  // Ensure product images are publicly readable by Connected Apps over CORS
  if (!fileRow.isPublic) {
    await ctx.db
      .update(files)
      .set({ isPublic: true, usageCount: Number(fileRow.usageCount || 0) + 1 })
      .where(eq(files.id, fileRow.id));
  } else {
    await ctx.db
      .update(files)
      .set({ usageCount: Number(fileRow.usageCount || 0) + 1 })
      .where(eq(files.id, fileRow.id));
  }

  return {
    ok: true,
    fileId: fileRow.id,
    mediaPath: buildSdkMediaPath(fileRow.id, fileRow.originalName),
  };
}

async function emitProductSyncEvents(
  ctx: WorkerContext,
  app: typeof connectedApps.$inferSelect,
  eventName:
    | 'product.created'
    | 'product.updated'
    | 'product.published'
    | 'product.unpublished'
    | 'product.deleted',
  product: ReturnType<typeof formatProductForSdk>
): Promise<void> {
  await dispatchWebhooksForEvent(
    ctx,
    app.id,
    eventName,
    {
      package_name: app.packageName || app.packageOrDomain,
      app_uid: app.appUid,
      product,
    },
    app.appUid
  ).catch(() => {});
}

async function handleSdkMediaServing(ctx: WorkerContext): Promise<Response> {
  await ensureSystemSeeded(ctx.env.DB, ctx.env.GITHUB_DEFAULT_REPO || '');
  const id = Number(ctx.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return errorResponse(400, 'Invalid media ID.');
  }

  const rows = await ctx.db.select().from(files).where(eq(files.id, Math.floor(id))).limit(1);
  const row = rows[0];
  if (!row || row.deletedAt || !row.contentBase64) {
    return errorResponse(404, 'Media asset not found.');
  }

  if (!row.isPublic) {
    const hasSdkHeaders = Boolean(
      (ctx.request.headers.get('x-api-key') || '').trim() ||
        (ctx.request.headers.get('authorization') || '').startsWith('Bearer ')
    );
    let authorized = false;

    if (hasSdkHeaders) {
      const sdkAuth = await authenticateSdkRequest(ctx, 'data:read');
      if (sdkAuth.ok && (row.appId === null || sdkAuth.app.id === row.appId)) {
        authorized = true;
      }
    }

    if (!authorized) {
      try {
        const admin = await loadAuthenticatedAdmin(ctx);
        if (hasPermission(admin.permissions, 'files.read')) {
          authorized = true;
        }
      } catch {
        // Not authenticated as admin
      }
    }

    if (!authorized) {
      return errorResponse(
        403,
        'Media asset is private. Upload with isPublic=true or pass an authorized X-API-Key.'
      );
    }
  }

  if (row.appId) {
    ctx.sdkAppId = row.appId;
  }

  const bytes = decodeBase64Bytes(row.contentBase64);
  const bodyBuf = new Uint8Array(bytes.byteLength);
  bodyBuf.set(bytes);

  const safeFilename = row.originalName.replace(/"/g, '');
  return new Response(bodyBuf.buffer, {
    status: 200,
    headers: {
      'Content-Type': row.mimeType,
      'Content-Disposition': `inline; filename="${safeFilename}"`,
      ETag: `"${row.checksumSha256}"`,
    },
  });
}

export function registerProductsAndSyncRoutes(router: WorkerRouter): void {
  // =========================================================================
  // 1. PUBLIC / CORS-ENABLED MEDIA ASSET SERVING FOR CONNECTED APPS
  // =========================================================================
  router.get('/api/v1/sdk/media/:id', handleSdkMediaServing);
  router.get('/api/v1/sdk/media/:id/:filename', handleSdkMediaServing);

  // =========================================================================
  // 2. ADMIN PANEL: PORTFOLIO-WIDE & PER-APP PRODUCT CRUD / PUBLISH LIFECYCLE
  // =========================================================================
  router.get('/api/products', async (ctx: WorkerContext) => {
    const q = queryRecord(ctx);
    const appIdParam = parseOptionalPositiveInt(q.appId);
    const permFail = appIdParam
      ? await requireAppAccess(ctx, appIdParam, 'apps.read')
      : await requirePermission(ctx, 'apps.read');
    if (permFail) return permFail;

    const statusFilter = sanitizeText(q.status || 'all', 24).toLowerCase();
    const categoryFilter = sanitizeText(q.category || 'all', 80).toLowerCase();
    const itemTypeFilter = sanitizeText(q.itemType || q.item_type || 'all', 24).toLowerCase();
    const search = sanitizeText(q.search || q.q || '', 120).toLowerCase();

    const conditions: SQL[] = [];
    if (appIdParam) {
      conditions.push(eq(appProducts.appId, appIdParam));
    }
    if (statusFilter === 'deleted') {
      conditions.push(eq(appProducts.status, 'deleted'));
    } else if (statusFilter !== 'all') {
      conditions.push(eq(appProducts.status, normalizeProductStatus(statusFilter, 'published')));
      conditions.push(sql`${appProducts.deletedAt} IS NULL`);
    } else {
      conditions.push(sql`${appProducts.status} != 'deleted'`);
      conditions.push(sql`${appProducts.deletedAt} IS NULL`);
    }

    if (categoryFilter && categoryFilter !== 'all') {
      conditions.push(sql`lower(${appProducts.category}) = ${categoryFilter}`);
    }
    if (itemTypeFilter && itemTypeFilter !== 'all') {
      conditions.push(eq(appProducts.itemType, normalizeItemType(itemTypeFilter)));
    }
    if (search) {
      const pattern = `%${search}%`;
      conditions.push(
        sql`(lower(${appProducts.name}) LIKE ${pattern} OR lower(${appProducts.productUid}) LIKE ${pattern} OR lower(${appProducts.category}) LIKE ${pattern} OR lower(${appProducts.slug}) LIKE ${pattern})`
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const [rows, appsList] = await Promise.all([
      ctx.db
        .select()
        .from(appProducts)
        .where(whereClause)
        .orderBy(desc(appProducts.isFeatured), asc(appProducts.sortOrder), desc(appProducts.updatedAt))
        .limit(200),
      ctx.db
        .select({
          id: connectedApps.id,
          name: connectedApps.name,
          appUid: connectedApps.appUid,
          packageName: connectedApps.packageName,
          packageOrDomain: connectedApps.packageOrDomain,
          platform: connectedApps.platform,
        })
        .from(connectedApps),
    ]);

    const appById = new Map(appsList.map((a) => [a.id, a]));
    const origin = new URL(ctx.request.url).origin;

    return jsonResponse({
      data: rows.map((row) => {
        const appInfo = appById.get(row.appId);
        return {
          ...formatProductForAdmin(
            asProductRowLike(row),
            origin,
            appInfo?.packageName || appInfo?.packageOrDomain || ''
          ),
          appName: appInfo?.name || `App #${row.appId}`,
          appUid: appInfo?.appUid || '',
          platform: appInfo?.platform || '',
        };
      }),
      apps: appsList,
      total: rows.length,
    });
  });

  router.get('/api/apps/:id/products', async (ctx: WorkerContext) => {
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
    const statusFilter = sanitizeText(q.status || 'all', 24).toLowerCase();
    const categoryFilter = sanitizeText(q.category || 'all', 80).toLowerCase();
    const search = sanitizeText(q.search || q.q || '', 120).toLowerCase();

    const allRows = await ctx.db
      .select()
      .from(appProducts)
      .where(eq(appProducts.appId, appId))
      .orderBy(desc(appProducts.isFeatured), asc(appProducts.sortOrder), desc(appProducts.updatedAt))
      .limit(300);

    const summary = {
      total: 0,
      published: 0,
      draft: 0,
      unpublished: 0,
      deleted: 0,
    };
    const categoriesSet = new Set<string>();
    for (const r of allRows) {
      if (r.status === 'deleted' || r.deletedAt) {
        summary.deleted += 1;
        continue;
      }
      summary.total += 1;
      const normStatus = normalizeProductStatus(r.status);
      if (normStatus === 'published') summary.published += 1;
      else if (normStatus === 'unpublished') summary.unpublished += 1;
      else summary.draft += 1;
      if (r.category) categoriesSet.add(r.category);
    }

    const filtered = allRows.filter((r) => {
      if (statusFilter === 'deleted') {
        if (r.status !== 'deleted' && !r.deletedAt) return false;
      } else {
        if (r.status === 'deleted' || r.deletedAt) return false;
        const normStatus = normalizeProductStatus(r.status);
        if (statusFilter !== 'all' && normStatus !== normalizeProductStatus(statusFilter, 'published')) {
          return false;
        }
      }
      if (categoryFilter && categoryFilter !== 'all' && r.category.toLowerCase() !== categoryFilter) {
        return false;
      }
      if (search) {
        const hay = `${r.name} ${r.productUid} ${r.slug} ${r.category} ${r.description}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const origin = new URL(ctx.request.url).origin;
    const pkg = app.packageName || app.packageOrDomain;
    const nowMs = Date.now();

    return jsonResponse({
      appId: app.id,
      package_name: pkg,
      server_time_ms: nowMs,
      published_count: summary.published,
      summary,
      categories: Array.from(categoriesSet).sort(),
      data: filtered.map((r) => formatProductForAdmin(asProductRowLike(r), origin, pkg, nowMs)),
    });
  });

  // =========================================================================
  // 2B. ADMIN PANEL: DEDICATED DAILY REWARDS REMOTE CONTROL (SEPARATE FROM OFFERS)
  // =========================================================================
  router.get('/api/apps/:id/daily-rewards', async (ctx: WorkerContext) => {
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

    const pkg = app.packageName || app.packageOrDomain;
    const dailyRewards = extractDailyRewardsConfig(app.settingsJson);
    return jsonResponse({
      ok: true,
      appId: app.id,
      package_name: pkg,
      daily_rewards: dailyRewards,
      server_time_ms: Date.now(),
    });
  });

  router.put('/api/apps/:id/daily-rewards', async (ctx: WorkerContext) => {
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
    const candidate =
      body.daily_rewards && typeof body.daily_rewards === 'object' && !Array.isArray(body.daily_rewards)
        ? body.daily_rewards
        : body;

    const current = extractDailyRewardsConfig(app.settingsJson);
    const validation = validateAndNormalizeDailyRewardsInput(candidate, current);
    if (!validation.ok) {
      return errorResponse(400, validation.error);
    }

    const now = new Date();
    const nextSettings = withDailyRewardsSettings(app.settingsJson, validation.value);
    await ctx.db
      .update(connectedApps)
      .set({
        settingsJson: nextSettings,
        updatedAt: now,
      })
      .where(eq(connectedApps.id, appId));

    const pkg = app.packageName || app.packageOrDomain;
    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'daily_rewards.updated',
      module: 'apps',
      targetType: 'connected_app',
      targetId: appId,
      details: {
        package_name: pkg,
        daily_bonus_enabled: validation.value.daily_bonus_enabled,
        '2x_ad_multiplier_enabled': validation.value['2x_ad_multiplier_enabled'],
        reset_timezone: validation.value.reset_timezone,
        rollover_hour: validation.value.rollover_hour,
        missed_streak_rule: validation.value.missed_streak_rule,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    return jsonResponse({
      ok: true,
      appId: app.id,
      package_name: pkg,
      daily_rewards: validation.value,
      server_time_ms: now.getTime(),
    });
  });

  router.post('/api/apps/:id/products', async (ctx: WorkerContext) => {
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
    const name = sanitizeText(body.name ?? body.title, 160);
    if (!name) {
      return errorResponse(400, 'Product name is required.');
    }

    const pricing = resolveProductPricingInput(
      {
        price: body.price,
        priceCents: body.priceCents,
        price_cents: body.price_cents,
        offerPrice: body.offerPrice ?? body.discountPrice ?? body.discount_price,
        offer_price: body.offer_price,
        offerPriceCents: body.offerPriceCents,
        offer_price_cents: body.offer_price_cents,
        salePrice: body.salePrice,
        sale_price: body.sale_price,
      },
      0
    );
    if (pricing.error) {
      return errorResponse(400, pricing.error);
    }

    const metaCheck = validateStrictProductMetadata(body.metadata, { body });
    if (metaCheck.error) {
      return errorResponse(400, metaCheck.error);
    }

    const rawFileId = body.imageFileId ?? body.image_file_id;
    const imageFileCheck = await resolveAndPromoteImageFile(ctx, appId, rawFileId);
    if (!imageFileCheck.ok) return imageFileCheck.response;

    const explicitImageUrl = sanitizeProductImageUrl(body.imageUrl ?? body.image_url);
    const finalImageUrl = explicitImageUrl || imageFileCheck.mediaPath;
    if ((body.imageUrl || body.image_url) && !explicitImageUrl) {
      return errorResponse(
        400,
        'Image URL must be a valid https://, http://, or Aegis media path (/api/v1/sdk/media/...).'
      );
    }

    const galleryUrls = sanitizeGalleryUrls(body.galleryUrls ?? body.gallery_urls);
    const itemType = normalizeItemType(body.itemType ?? body.item_type);
    const status = normalizeProductStatus(body.status, 'draft');
    const currency = normalizeCurrency(body.currency, 'USD');
    const stock = parseProductStock(body.stock);
    const category = sanitizeText(body.category || 'general', 80) || 'general';
    const description =
      typeof body.description === 'string' ? body.description.trim().slice(0, 8000) : '';
    const offerLabel = sanitizeText(body.offerLabel ?? body.offer_label ?? body.badge, 60);
    const isFeatured = Boolean(body.isFeatured ?? body.is_featured);
    const sortOrderRaw = Number(body.sortOrder ?? body.sort_order ?? 0);
    const sortOrder = Number.isFinite(sortOrderRaw) ? Math.floor(sortOrderRaw) : 0;

    const explicitUidRaw = body.productUid ?? body.product_id ?? body.sku;
    const productUid = sanitizeProductUid(explicitUidRaw, name);
    const baseSlug = sanitizeProductSlug(body.slug, name);

    // Prevent explicit duplicate product_uid per app cleanly
    if (explicitUidRaw) {
      const dupUid = await ctx.db
        .select({ id: appProducts.id })
        .from(appProducts)
        .where(and(eq(appProducts.appId, appId), eq(appProducts.productUid, productUid)))
        .limit(1);
      if (dupUid[0]) {
        return errorResponse(
          409,
          `Product ID "${productUid}" already exists in this application.`
        );
      }
    }

    const existingSlug = await ctx.db
      .select({ id: appProducts.id })
      .from(appProducts)
      .where(and(eq(appProducts.appId, appId), eq(appProducts.slug, baseSlug)))
      .limit(1);
    const finalSlug = existingSlug[0]
      ? `${baseSlug}-${Date.now().toString(36).slice(-4)}`
      : baseSlug;

    const pkg = app.packageName || app.packageOrDomain || '';
    const now = new Date();
    const nowMs = now.getTime();
    const finalMetadata = resolveOfferMetadataPatch({
      body,
      baseMetadata: metaCheck.value,
      nextStatus: status,
      nowMs,
    });

    const createdRows = await ctx.db
      .insert(appProducts)
      .values({
        appId,
        packageName: pkg,
        productUid,
        slug: finalSlug,
        itemType,
        name,
        description,
        category,
        priceCents: pricing.priceCents,
        offerPriceCents: pricing.offerPriceCents,
        offerLabel,
        currency,
        stock,
        status,
        imageUrl: finalImageUrl,
        imageFileId: imageFileCheck.fileId,
        galleryUrls,
        isFeatured,
        sortOrder,
        metadata: finalMetadata,
        publishedAt: status === 'published' ? now : null,
        deletedAt: null,
        createdBy: ctx.adminUser!.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const created = createdRows[0];
    const origin = new URL(ctx.request.url).origin;
    const sdkPayload = formatProductForSdk(asProductRowLike(created), origin, pkg, nowMs);

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'products.created',
      module: 'apps',
      targetType: 'app_product',
      targetId: created.id,
      details: {
        appId,
        package_name: pkg,
        productUid: created.productUid,
        name: created.name,
        status: created.status,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    await emitProductSyncEvents(
      ctx,
      app,
      created.status === 'published' ? 'product.published' : 'product.created',
      sdkPayload
    );

    return jsonResponse(
      {
        product: formatProductForAdmin(asProductRowLike(created), origin, pkg, nowMs),
      },
      201
    );
  });

  router.patch('/api/apps/:id/products/:productId', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const productId = Number(ctx.params.productId);
    const [appRows, existingRows] = await Promise.all([
      ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1),
      ctx.db
        .select()
        .from(appProducts)
        .where(and(eq(appProducts.id, productId), eq(appProducts.appId, appId)))
        .limit(1),
    ]);
    const app = appRows[0];
    const existing = existingRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');
    if (!existing) return errorResponse(404, 'Product not found for this application.');

    const body = await readJsonBody<Record<string, unknown>>(ctx.request);

    const nextName =
      body.name !== undefined || body.title !== undefined
        ? sanitizeText(body.name ?? body.title, 160)
        : existing.name;
    if (!nextName) {
      return errorResponse(400, 'Product name cannot be empty.');
    }

    const pricing = resolveProductPricingInput(
      {
        price: body.price,
        priceCents: body.priceCents,
        price_cents: body.price_cents,
        offerPrice:
          body.offerPrice !== undefined ||
          body.discountPrice !== undefined ||
          body.discount_price !== undefined ||
          body.offer_price !== undefined ||
          body.salePrice !== undefined ||
          body.sale_price !== undefined ||
          body.offerPriceCents !== undefined ||
          body.offer_price_cents !== undefined
            ? (body.offerPrice ?? body.discountPrice ?? body.discount_price)
            : existing.offerPriceCents !== null
              ? existing.offerPriceCents / 100
              : null,
        offer_price: body.offer_price,
        offerPriceCents: body.offerPriceCents,
        offer_price_cents: body.offer_price_cents,
        salePrice: body.salePrice,
        sale_price: body.sale_price,
      },
      existing.priceCents
    );
    if (pricing.error) {
      return errorResponse(400, pricing.error);
    }

    const existingMetaObjForCheck =
      existing.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata)
        ? (existing.metadata as Record<string, unknown>)
        : {};
    const metaCheck = validateStrictProductMetadata(body.metadata, {
      body,
      existingMetadata: existingMetaObjForCheck,
    });
    if (metaCheck.error) {
      return errorResponse(400, metaCheck.error);
    }
    const baseMetadataForPatch =
      body.metadata !== undefined ? metaCheck.value : existingMetaObjForCheck;

    let nextImageFileId = existing.imageFileId;
    let promotedMediaPath = '';
    if (body.imageFileId !== undefined || body.image_file_id !== undefined) {
      const check = await resolveAndPromoteImageFile(
        ctx,
        appId,
        body.imageFileId ?? body.image_file_id
      );
      if (!check.ok) return check.response;
      nextImageFileId = check.fileId;
      promotedMediaPath = check.mediaPath;
    }

    let nextImageUrl = existing.imageUrl;
    if (body.imageUrl !== undefined || body.image_url !== undefined) {
      const rawUrl = body.imageUrl ?? body.image_url;
      if (rawUrl === '' || rawUrl === null) {
        nextImageUrl = promotedMediaPath || '';
      } else {
        const sanitized = sanitizeProductImageUrl(rawUrl);
        if (!sanitized) {
          return errorResponse(
            400,
            'Image URL must be a valid https://, http://, or Aegis media path (/api/v1/sdk/media/...).'
          );
        }
        nextImageUrl = sanitized;
      }
    } else if (promotedMediaPath) {
      nextImageUrl = promotedMediaPath;
    }

    const nextStatus =
      body.status !== undefined
        ? normalizeProductStatus(body.status, normalizeProductStatus(existing.status))
        : normalizeProductStatus(existing.status);

    let nextProductUid = existing.productUid;
    if (body.productUid !== undefined || body.product_id !== undefined || body.sku !== undefined) {
      const candidateUid = sanitizeProductUid(
        body.productUid ?? body.product_id ?? body.sku,
        nextName
      );
      if (candidateUid !== existing.productUid) {
        const dup = await ctx.db
          .select({ id: appProducts.id })
          .from(appProducts)
          .where(and(eq(appProducts.appId, appId), eq(appProducts.productUid, candidateUid)))
          .limit(1);
        if (dup[0] && dup[0].id !== existing.id) {
          return errorResponse(409, `Product ID "${candidateUid}" already exists in this app.`);
        }
        nextProductUid = candidateUid;
      }
    }

    let nextSlug = existing.slug;
    if (body.slug !== undefined) {
      const candidateSlug = sanitizeProductSlug(body.slug, nextName);
      if (candidateSlug !== existing.slug) {
        const dup = await ctx.db
          .select({ id: appProducts.id })
          .from(appProducts)
          .where(and(eq(appProducts.appId, appId), eq(appProducts.slug, candidateSlug)))
          .limit(1);
        nextSlug = dup[0] && dup[0].id !== existing.id
          ? `${candidateSlug}-${Date.now().toString(36).slice(-4)}`
          : candidateSlug;
      }
    }

    const pkg = app.packageName || app.packageOrDomain || existing.packageName;
    const now = new Date();
    const nowMs = now.getTime();
    const nextPublishedAt =
      nextStatus === 'published'
        ? existing.publishedAt ?? now
        : existing.publishedAt;
    const nextDeletedAt = nextStatus === 'deleted' ? existing.deletedAt ?? now : null;
    const existingMetaObj =
      existing.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata)
        ? (existing.metadata as Record<string, unknown>)
        : {};
    const finalMetadata = resolveOfferMetadataPatch({
      body,
      baseMetadata: baseMetadataForPatch,
      existingMetadata: existingMetaObj,
      nextStatus,
      nowMs,
    });

    const updatedRows = await ctx.db
      .update(appProducts)
      .set({
        packageName: pkg,
        productUid: nextProductUid,
        slug: nextSlug,
        itemType:
          body.itemType !== undefined || body.item_type !== undefined
            ? normalizeItemType(body.itemType ?? body.item_type)
            : existing.itemType,
        name: nextName,
        description:
          body.description !== undefined
            ? String(body.description ?? '').trim().slice(0, 8000)
            : existing.description,
        category:
          body.category !== undefined
            ? sanitizeText(body.category || 'general', 80) || 'general'
            : existing.category,
        priceCents: pricing.priceCents,
        offerPriceCents: pricing.offerPriceCents,
        offerLabel:
          body.offerLabel !== undefined || body.offer_label !== undefined || body.badge !== undefined
            ? sanitizeText(body.offerLabel ?? body.offer_label ?? body.badge, 60)
            : existing.offerLabel,
        currency:
          body.currency !== undefined
            ? normalizeCurrency(body.currency, existing.currency)
            : existing.currency,
        stock:
          body.stock !== undefined ? parseProductStock(body.stock) : existing.stock,
        status: nextStatus,
        imageUrl: nextImageUrl,
        imageFileId: nextImageFileId,
        galleryUrls:
          body.galleryUrls !== undefined || body.gallery_urls !== undefined
            ? sanitizeGalleryUrls(body.galleryUrls ?? body.gallery_urls)
            : existing.galleryUrls,
        isFeatured:
          body.isFeatured !== undefined || body.is_featured !== undefined
            ? Boolean(body.isFeatured ?? body.is_featured)
            : existing.isFeatured,
        sortOrder:
          body.sortOrder !== undefined || body.sort_order !== undefined
            ? Math.floor(Number(body.sortOrder ?? body.sort_order) || 0)
            : existing.sortOrder,
        metadata: finalMetadata,
        publishedAt: nextPublishedAt,
        deletedAt: nextDeletedAt,
        updatedAt: now,
      })
      .where(and(eq(appProducts.id, existing.id), eq(appProducts.appId, appId)))
      .returning();

    const updated = updatedRows[0];
    const origin = new URL(ctx.request.url).origin;
    const sdkPayload = formatProductForSdk(asProductRowLike(updated), origin, pkg, nowMs);

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'products.updated',
      module: 'apps',
      targetType: 'app_product',
      targetId: updated.id,
      details: {
        appId,
        package_name: pkg,
        productUid: updated.productUid,
        status: updated.status,
      },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    const eventName =
      updated.status === 'published' && existing.status !== 'published'
        ? 'product.published'
        : updated.status === 'unpublished' && existing.status === 'published'
          ? 'product.unpublished'
          : updated.status === 'deleted'
            ? 'product.deleted'
            : 'product.updated';
    await emitProductSyncEvents(ctx, app, eventName, sdkPayload);

    return jsonResponse({
      product: formatProductForAdmin(asProductRowLike(updated), origin, pkg, nowMs),
    });
  });

  router.post('/api/apps/:id/products/:productId/publish', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const productId = Number(ctx.params.productId);
    const [appRows, existingRows] = await Promise.all([
      ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1),
      ctx.db
        .select()
        .from(appProducts)
        .where(and(eq(appProducts.id, productId), eq(appProducts.appId, appId)))
        .limit(1),
    ]);
    const app = appRows[0];
    const existing = existingRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');
    if (!existing) return errorResponse(404, 'Product not found for this application.');

    if (existing.imageFileId) {
      await ctx.db
        .update(files)
        .set({ isPublic: true })
        .where(and(eq(files.id, existing.imageFileId), eq(files.appId, appId)));
    }

    const body = await readJsonBody<Record<string, unknown>>(ctx.request);
    const now = new Date();
    const nowMs = now.getTime();
    const pkg = app.packageName || app.packageOrDomain || existing.packageName;
    const existingMetaObj =
      existing.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata)
        ? (existing.metadata as Record<string, unknown>)
        : {};
    const publishMetaCheck = validateStrictProductMetadata(existingMetaObj, {
      body,
      existingMetadata: existingMetaObj,
    });
    if (publishMetaCheck.error) {
      return errorResponse(400, publishMetaCheck.error);
    }
    const existingDur = parseOfferDurationHours(
      body.unclaimed_duration_hours ??
        body.duration_hours ??
        body.durationHours ??
        existingMetaObj.unclaimed_duration_hours ??
        existingMetaObj.duration_hours ??
        existingMetaObj.durationHours
    );
    const existingExpMs = parseOfferExpiresAtMs(
      existingMetaObj.expires_at_ms ??
        existingMetaObj.expiresAtMs ??
        existingMetaObj.expires_at ??
        existingMetaObj.expiresAt
    );
    const shouldRefreshTimer =
      Boolean(body.reset_offer_timer ?? body.resetOfferTimer ?? body.start_offer_now ?? body.startOfferNow) ||
      (existingDur !== null && (existingExpMs === null || existingExpMs <= nowMs));
    const finalMetadata = resolveOfferMetadataPatch({
      body: shouldRefreshTimer ? { ...body, reset_offer_timer: true } : body,
      baseMetadata: publishMetaCheck.value,
      existingMetadata: existingMetaObj,
      nextStatus: 'published',
      nowMs,
    });

    const updatedRows = await ctx.db
      .update(appProducts)
      .set({
        packageName: pkg,
        status: 'published',
        metadata: finalMetadata,
        publishedAt: existing.publishedAt ?? now,
        deletedAt: null,
        updatedAt: now,
      })
      .where(and(eq(appProducts.id, productId), eq(appProducts.appId, appId)))
      .returning();

    const updated = updatedRows[0];
    const origin = new URL(ctx.request.url).origin;
    const sdkPayload = formatProductForSdk(asProductRowLike(updated), origin, pkg, nowMs);

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'products.published',
      module: 'apps',
      targetType: 'app_product',
      targetId: updated.id,
      details: { appId, package_name: pkg, productUid: updated.productUid },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    await emitProductSyncEvents(ctx, app, 'product.published', sdkPayload);

    return jsonResponse({
      product: formatProductForAdmin(asProductRowLike(updated), origin, pkg, nowMs),
    });
  });

  router.post('/api/apps/:id/products/:productId/unpublish', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const productId = Number(ctx.params.productId);
    const [appRows, existingRows] = await Promise.all([
      ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1),
      ctx.db
        .select()
        .from(appProducts)
        .where(and(eq(appProducts.id, productId), eq(appProducts.appId, appId)))
        .limit(1),
    ]);
    const app = appRows[0];
    const existing = existingRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');
    if (!existing) return errorResponse(404, 'Product not found for this application.');

    const now = new Date();
    const pkg = app.packageName || app.packageOrDomain || existing.packageName;
    const updatedRows = await ctx.db
      .update(appProducts)
      .set({
        packageName: pkg,
        status: 'unpublished',
        updatedAt: now,
      })
      .where(and(eq(appProducts.id, productId), eq(appProducts.appId, appId)))
      .returning();

    const updated = updatedRows[0];
    const origin = new URL(ctx.request.url).origin;
    const sdkPayload = formatProductForSdk(asProductRowLike(updated), origin, pkg);

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: 'products.unpublished',
      module: 'apps',
      targetType: 'app_product',
      targetId: updated.id,
      details: { appId, package_name: pkg, productUid: updated.productUid },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    await emitProductSyncEvents(ctx, app, 'product.unpublished', sdkPayload);

    return jsonResponse({
      product: formatProductForAdmin(asProductRowLike(updated), origin, pkg),
    });
  });

  router.delete('/api/apps/:id/products/:productId', async (ctx: WorkerContext) => {
    const appId = Number(ctx.params.id);
    const permFail = await requireAppAccess(ctx, appId, 'apps.manage');
    if (permFail) return permFail;

    const productId = Number(ctx.params.productId);
    const [appRows, existingRows] = await Promise.all([
      ctx.db.select().from(connectedApps).where(eq(connectedApps.id, appId)).limit(1),
      ctx.db
        .select()
        .from(appProducts)
        .where(and(eq(appProducts.id, productId), eq(appProducts.appId, appId)))
        .limit(1),
    ]);
    const app = appRows[0];
    const existing = existingRows[0];
    if (!app) return errorResponse(404, 'Connected app not found.');
    if (!existing) return errorResponse(404, 'Product not found for this application.');

    const hardDelete = ctx.url.searchParams.get('hard') === 'true';
    const pkg = app.packageName || app.packageOrDomain || existing.packageName;
    const origin = new URL(ctx.request.url).origin;
    const now = new Date();

    if (hardDelete) {
      await ctx.db
        .delete(appProducts)
        .where(and(eq(appProducts.id, productId), eq(appProducts.appId, appId)));
    } else {
      await ctx.db
        .update(appProducts)
        .set({
          status: 'deleted',
          deletedAt: now,
          updatedAt: now,
        })
        .where(and(eq(appProducts.id, productId), eq(appProducts.appId, appId)));
    }

    await writeAuditLog(ctx.db, {
      actorId: ctx.adminUser!.id,
      actorEmail: ctx.adminUser!.email,
      action: hardDelete ? 'products.hard_deleted' : 'products.deleted',
      module: 'apps',
      targetType: 'app_product',
      targetId: productId,
      details: { appId, package_name: pkg, productUid: existing.productUid },
      ipAddress: ctx.clientIp,
      userAgent: ctx.userAgent,
    });

    await emitProductSyncEvents(
      ctx,
      app,
      'product.deleted',
      formatProductForSdk(
        {
          ...asProductRowLike(existing),
          status: 'deleted',
          deletedAt: now,
          updatedAt: now,
        },
        origin,
        pkg
      )
    );

    return jsonResponse({ deleted: true, hardDeleted: hardDelete, id: productId });
  });

  // =========================================================================
  // 3. CONNECTED APP -> LIVE STOREFRONT / PRODUCTS / CONTENT SYNC ENDPOINTS
  // =========================================================================
  router.get('/api/v1/sdk/products', async (ctx: WorkerContext) => {
    const resolved = await resolveSdkAppForPackageRead(ctx);
    if (!resolved.ok) return resolved.response;

    const { app, packageName } = resolved;
    const q = queryRecord(ctx);
    const categoryFilter = sanitizeText(q.category || '', 80).toLowerCase();
    const itemTypeFilter = sanitizeText(q.item_type || q.itemType || '', 30).toLowerCase();
    const featuredOnly = q.featured === '1' || q.featured === 'true';
    const search = sanitizeText(q.q || q.search || '', 100).toLowerCase();
    const limitRaw = Number(q.limit);
    const limit =
      Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.floor(limitRaw)) : 100;

    const publishedRows = await ctx.db
      .select()
      .from(appProducts)
      .where(
        and(
          eq(appProducts.appId, app.id),
          sql`lower(${appProducts.status}) IN ('published', 'active', 'live')`,
          sql`${appProducts.deletedAt} IS NULL`
        )
      )
      .orderBy(desc(appProducts.isFeatured), asc(appProducts.sortOrder), desc(appProducts.updatedAt))
      .limit(200);

    const categorySet = new Set<string>();
    for (const r of publishedRows) {
      if (r.category) categorySet.add(r.category);
    }

    const filtered = publishedRows.filter((r) => {
      if (categoryFilter && categoryFilter !== 'all' && r.category.toLowerCase() !== categoryFilter) {
        return false;
      }
      if (itemTypeFilter && itemTypeFilter !== 'all' && r.itemType.toLowerCase() !== itemTypeFilter) {
        return false;
      }
      if (featuredOnly && !r.isFeatured) {
        return false;
      }
      if (search) {
        const hay = `${r.name} ${r.productUid} ${r.slug} ${r.category} ${r.description}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const origin = new URL(ctx.request.url).origin;
    const nowMs = Date.now();
    const formatted = filtered
      .slice(0, limit)
      .map((r) => formatProductForSdk(asProductRowLike(r), origin, packageName, nowMs));

    return jsonResponse({
      ok: true,
      appId: app.id,
      app_uid: app.appUid,
      app_name: app.name,
      package_name: packageName,
      server_time_ms: nowMs,
      count: formatted.length,
      total_published: publishedRows.length,
      published_count: publishedRows.length,
      categories: Array.from(categorySet).sort(),
      products: formatted,
      synced_at: new Date(nowMs).toISOString(),
    });
  });

  router.get('/api/v1/sdk/products/:identifier', async (ctx: WorkerContext) => {
    const resolved = await resolveSdkAppForPackageRead(ctx);
    if (!resolved.ok) return resolved.response;

    const { app, packageName } = resolved;
    const identifier = sanitizeText(ctx.params.identifier || '', 100);
    if (!identifier) {
      return errorResponse(400, 'Product identifier is required.');
    }

    const numericId = /^\d+$/.test(identifier) ? Number(identifier) : -1;
    const rows = await ctx.db
      .select()
      .from(appProducts)
      .where(
        and(
          eq(appProducts.appId, app.id),
          sql`lower(${appProducts.status}) IN ('published', 'active', 'live')`,
          sql`${appProducts.deletedAt} IS NULL`,
          sql`(${appProducts.id} = ${numericId} OR ${appProducts.productUid} = ${identifier} OR ${appProducts.slug} = ${identifier})`
        )
      )
      .limit(1);

    const row = rows[0];
    if (!row) {
      return errorResponse(404, 'Published product not found for this application.', {
        code: 'PRODUCT_NOT_FOUND',
        package_name: packageName,
      });
    }

    const origin = new URL(ctx.request.url).origin;
    const nowMs = Date.now();
    return jsonResponse({
      ok: true,
      appId: app.id,
      app_uid: app.appUid,
      package_name: packageName,
      server_time_ms: nowMs,
      product: formatProductForSdk(asProductRowLike(row), origin, packageName, nowMs),
      synced_at: new Date(nowMs).toISOString(),
    });
  });

  const handleResolveVerifiedOfferUser = async (
    ctx: WorkerContext,
    app: typeof connectedApps.$inferSelect,
    rawUserId: string,
    options: { required: boolean }
  ): Promise<{ ok: true; userId: string | null } | { ok: false; response: Response }> => {
    const userId = sanitizeText(rawUserId, 120);
    const headerToken = (ctx.request.headers.get('x-user-token') || '').trim();
    const authHeader = (ctx.request.headers.get('authorization') || '').trim();
    const bearerCandidate = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const userToken = headerToken || (isSdkUserTokenFormat(bearerCandidate) ? bearerCandidate : '');

    if (!userId && !userToken) {
      if (options.required) {
        return {
          ok: false,
          response: errorResponse(401, 'user_id and valid X-User-Token are required.', {
            code: 'USER_AUTH_REQUIRED',
          }),
        };
      }
      return { ok: true, userId: null };
    }

    if (!userId || !userToken) {
      return {
        ok: false,
        response: errorResponse(401, 'Both user_id and matching X-User-Token are required.', {
          code: 'USER_AUTH_REQUIRED',
        }),
      };
    }

    const { secret } = await ensureAppOfferClaimSecret(ctx, app);
    const valid = await verifySdkUserToken(secret, app.id, userId, userToken);
    if (!valid) {
      return {
        ok: false,
        response: errorResponse(401, 'Invalid or mismatched user auth token for user_id.', {
          code: 'INVALID_USER_TOKEN',
        }),
      };
    }

    const userRows = await ctx.db
      .select({ id: appUsers.id, status: appUsers.status })
      .from(appUsers)
      .where(and(eq(appUsers.appId, app.id), eq(appUsers.externalUserId, userId)))
      .limit(1);
    if (!userRows[0]) {
      return {
        ok: false,
        response: errorResponse(401, 'User account not registered for this application.', {
          code: 'USER_NOT_FOUND',
        }),
      };
    }
    if (userRows[0].status === 'banned') {
      return {
        ok: false,
        response: errorResponse(403, 'User access is banned for this application.', {
          code: 'USER_BANNED',
        }),
      };
    }

    return { ok: true, userId };
  };

  router.get('/api/v1/sdk/store', async (ctx: WorkerContext) => {
    const resolved = await resolveSdkAppForPackageRead(ctx);
    if (!resolved.ok) return resolved.response;

    const { app, packageName } = resolved;
    const q = queryRecord(ctx);
    const requestedUserId = sanitizeText(
      ctx.request.headers.get('x-user-id') || q.user_id || q.userId || '',
      120
    );
    const verifiedUser = await handleResolveVerifiedOfferUser(ctx, app, requestedUserId, {
      required: false,
    });
    if (!verifiedUser.ok) return verifiedUser.response;

    const nowMs = Date.now();
    const origin = new URL(ctx.request.url).origin;

    const [productRows, announcementsRows, rcRows, flagsList, releasesList, userClaimsRows] =
      await Promise.all([
        ctx.db
          .select()
          .from(appProducts)
          .where(
            and(
              eq(appProducts.appId, app.id),
              sql`lower(${appProducts.status}) IN ('published', 'active', 'live')`,
              sql`${appProducts.deletedAt} IS NULL`
            )
          )
          .orderBy(desc(appProducts.isFeatured), asc(appProducts.sortOrder), desc(appProducts.updatedAt))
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
          .limit(20),
        ctx.db.select().from(appRemoteConfigs).where(eq(appRemoteConfigs.appId, app.id)).limit(1),
        ctx.db
          .select()
          .from(featureFlags)
          .where(sql`(${featureFlags.appId} = ${app.id} OR ${featureFlags.appId} IS NULL)`),
        ctx.db
          .select()
          .from(appReleases)
          .where(and(eq(appReleases.appId, app.id), eq(appReleases.status, 'active')))
          .orderBy(desc(appReleases.createdAt))
          .limit(1),
        verifiedUser.userId
          ? ctx.db
              .select()
              .from(appOfferClaims)
              .where(
                and(
                  eq(appOfferClaims.appId, app.id),
                  eq(appOfferClaims.userId, verifiedUser.userId)
                )
              )
          : Promise.resolve([]),
      ]);

    const claimsByProductId = new Map<number, OfferClaimStateLike>();
    for (const c of userClaimsRows) {
      claimsByProductId.set(c.productId, {
        claimCount: c.claimCount,
        claimedAtMs: c.claimedAtMs,
        cooldownUntilMs: c.cooldownUntilMs,
        nextOfferAtMs: c.nextOfferAtMs,
      });
    }

    const allFormatted = productRows.map((r) =>
      formatProductForSdk(
        asProductRowLike(r),
        origin,
        packageName,
        nowMs,
        claimsByProductId.get(r.id) ?? null
      )
    );
    const hiddenClaimedOffers = allFormatted
      .filter((p) => p.hidden_for_user)
      .map((p) => ({
        id: p.id,
        product_id: p.product_id,
        claim_count: p.claim_count,
        claimed_at_ms: p.claimed_at_ms,
        next_offer_at_ms: p.next_offer_at_ms,
        cooldown_seconds: p.cooldown_seconds,
        hidden: true,
      }));
    const products = allFormatted.filter((p) => !p.hidden_for_user);
    const offers = products.filter(
      (p) =>
        p.item_type === 'offer' ||
        p.is_on_sale ||
        (p.duration_hours !== null && p.duration_hours > 0)
    );
    const featuredOffer =
      offers.find((o) => o.is_active && o.is_featured) ??
      offers.find((o) => o.is_active) ??
      null;
    const featured_offer_id = featuredOffer ? featuredOffer.id : null;
    const packages = products.filter((p) => p.item_type === 'package');
    const categoriesList = Array.from(new Set(products.map((p) => p.category).filter(Boolean))).sort();

    const annMetaMap = extractAnnouncementMetaMap(app.settingsJson);
    const sdkBranding = formatBrandingForSdk(
      { ...app, packageName: packageName || app.packageName },
      origin
    );
    const dailyRewards = extractDailyRewardsConfig(app.settingsJson);

    return jsonResponse({
      ok: true,
      server_time_ms: nowMs,
      app: {
        id: app.id,
        app_uid: app.appUid,
        name: app.name,
        package_name: packageName,
        platform: app.platform,
        status: app.status,
        logo_url: sdkBranding.logo_url,
      },
      count: products.length,
      published_count: allFormatted.length,
      active_count: products.filter((p) => p.is_active).length,
      hidden_claimed_count: hiddenClaimedOffers.length,
      categories: categoriesList,
      featured_offer_id,
      products,
      offers,
      claimed_offers: hiddenClaimedOffers,
      packages,
      daily_rewards: dailyRewards,
      announcements: announcementsRows.map((a) => formatAnnouncementRow(a, packageName, annMetaMap)),
      branding: sdkBranding,
      remote_config: buildRemoteConfigPayload({
        app,
        remoteConfig: rcRows[0] ?? null,
        flags: flagsList,
        latestRelease: releasesList[0] ?? null,
        origin,
      }),
      synced_at: new Date(nowMs).toISOString(),
    });
  });

  // Server-side per-user Offer Claim Endpoint (atomic claim-to-expire & cooldown enforcement)
  const handleClaimOffer = async (ctx: WorkerContext): Promise<Response> => {
    const auth = await authenticateSdkRequest(ctx, 'commerce:write');
    if (!auth.ok) return auth.response;
    const { app } = auth;
    const packageName = app.packageName || app.packageOrDomain;

    const body = await readJsonBody<Record<string, unknown>>(ctx.request);
    const rawUserId = sanitizeText(
      String(body.user_id ?? body.userId ?? ctx.request.headers.get('x-user-id') ?? ''),
      120
    );
    const verifiedUser = await handleResolveVerifiedOfferUser(ctx, app, rawUserId, {
      required: true,
    });
    if (!verifiedUser.ok) return verifiedUser.response;
    const userId = verifiedUser.userId!;

    const offerIdentifier = sanitizeText(ctx.params.offerId || '', 100);
    if (!offerIdentifier) {
      return errorResponse(400, 'Offer identifier is required.');
    }

    const numericId = /^\d+$/.test(offerIdentifier) ? Number(offerIdentifier) : -1;
    const productRows = await ctx.db
      .select()
      .from(appProducts)
      .where(
        and(
          eq(appProducts.appId, app.id),
          sql`lower(${appProducts.status}) IN ('published', 'active', 'live')`,
          sql`${appProducts.deletedAt} IS NULL`,
          sql`(${appProducts.id} = ${numericId} OR ${appProducts.productUid} = ${offerIdentifier} OR ${appProducts.slug} = ${offerIdentifier})`
        )
      )
      .limit(1);

    const product = productRows[0];
    if (!product) {
      return errorResponse(404, 'Published offer not found for this application.', {
        code: 'OFFER_NOT_FOUND',
      });
    }

    const now = new Date();
    const nowMs = now.getTime();
    const origin = new URL(ctx.request.url).origin;
    const baseFormatted = formatProductForSdk(asProductRowLike(product), origin, packageName, nowMs);

    if (baseFormatted.starts_at_ms !== null && nowMs < baseFormatted.starts_at_ms) {
      return errorResponse(409, 'Offer has not started yet.', {
        code: 'OFFER_NOT_STARTED',
        server_time_ms: nowMs,
        starts_at_ms: baseFormatted.starts_at_ms,
      });
    }
    if (baseFormatted.expires_at_ms !== null && nowMs >= baseFormatted.expires_at_ms) {
      return errorResponse(409, 'Offer has expired.', {
        code: 'OFFER_EXPIRED',
        server_time_ms: nowMs,
        expires_at_ms: baseFormatted.expires_at_ms,
        next_offer_at_ms: baseFormatted.next_offer_at_ms,
      });
    }

    const existingClaimRows = await ctx.db
      .select()
      .from(appOfferClaims)
      .where(
        and(
          eq(appOfferClaims.appId, app.id),
          eq(appOfferClaims.productId, product.id),
          eq(appOfferClaims.userId, userId)
        )
      )
      .limit(1);
    const existingClaim = existingClaimRows[0];

    const cooldownMs = baseFormatted.cooldown_seconds * 1000;
    const maxClaims = baseFormatted.max_claims;
    const onClaimRule = String(
      (product.metadata && typeof product.metadata === 'object'
        ? (product.metadata as Record<string, unknown>).on_claim
        : '') || ''
    );

    if (existingClaim) {
      const stillOnCooldown =
        existingClaim.cooldownUntilMs !== null && existingClaim.cooldownUntilMs > nowMs;
      const reachedLimit = existingClaim.claimCount >= maxClaims;
      if (reachedLimit && stillOnCooldown) {
        return errorResponse(409, 'Offer already claimed and currently on cooldown for this user.', {
          code: 'OFFER_ON_COOLDOWN',
          server_time_ms: nowMs,
          claimed_at_ms: existingClaim.claimedAtMs,
          next_offer_at_ms: existingClaim.nextOfferAtMs,
        });
      }
      if (
        reachedLimit &&
        (onClaimRule === 'hide_permanently' ||
          (cooldownMs === 0 && existingClaim.cooldownUntilMs === null))
      ) {
        return errorResponse(409, 'Offer has already reached max claims for this user.', {
          code: 'OFFER_ALREADY_CLAIMED',
          server_time_ms: nowMs,
          claimed_at_ms: existingClaim.claimedAtMs,
          next_offer_at_ms: null,
        });
      }
    }

    const cooldownElapsed =
      existingClaim !== undefined &&
      existingClaim.cooldownUntilMs !== null &&
      existingClaim.cooldownUntilMs <= nowMs;
    const nextClaimCount = !existingClaim || cooldownElapsed ? 1 : existingClaim.claimCount + 1;
    const reachesLimitNow = nextClaimCount >= maxClaims;
    const cooldownUntilMs =
      reachesLimitNow && onClaimRule !== 'hide_permanently' && cooldownMs > 0
        ? nowMs + cooldownMs
        : null;
    const nextOfferAtMs = cooldownUntilMs;

    if (existingClaim) {
      await ctx.db
        .update(appOfferClaims)
        .set({
          claimCount: nextClaimCount,
          claimedAtMs: nowMs,
          cooldownUntilMs,
          nextOfferAtMs,
          updatedAt: now,
        })
        .where(eq(appOfferClaims.id, existingClaim.id));
    } else {
      await ctx.db.insert(appOfferClaims).values({
        appId: app.id,
        productId: product.id,
        userId,
        claimCount: nextClaimCount,
        claimedAtMs: nowMs,
        cooldownUntilMs,
        nextOfferAtMs,
        createdAt: now,
        updatedAt: now,
      });
    }

    const updatedOffer = formatProductForSdk(
      asProductRowLike(product),
      origin,
      packageName,
      nowMs,
      {
        claimCount: nextClaimCount,
        claimedAtMs: nowMs,
        cooldownUntilMs,
        nextOfferAtMs,
      }
    );

    return jsonResponse({
      ok: true,
      server_time_ms: nowMs,
      user_id: userId,
      offer_id: product.id,
      product_id: product.productUid,
      claim_count: nextClaimCount,
      claimed_at_ms: nowMs,
      next_offer_at_ms: nextOfferAtMs,
      hidden: updatedOffer.hidden_for_user,
      offer: updatedOffer,
    });
  };

  router.post('/api/v1/sdk/store/offers/:offerId/claim', handleClaimOffer);
  router.post('/api/v1/sdk/offers/:offerId/claim', handleClaimOffer);

  // Dedicated Connected App Published CMS Content Feed (strictly isolated by appId/package_name)
  router.get('/api/v1/sdk/content', async (ctx: WorkerContext) => {
    const resolved = await resolveSdkAppForPackageRead(ctx);
    if (!resolved.ok) return resolved.response;

    const { app, packageName } = resolved;
    const q = queryRecord(ctx);
    const categorySlug = sanitizeText(q.category || '', 80).toLowerCase();
    const limitRaw = Number(q.limit);
    const limit =
      Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 50;

    const [rows, catRows] = await Promise.all([
      ctx.db
        .select()
        .from(contentItems)
        .where(
          and(
            eq(contentItems.appId, app.id),
            eq(contentItems.status, 'published'),
            sql`${contentItems.deletedAt} IS NULL`
          )
        )
        .orderBy(desc(contentItems.publishedAt), desc(contentItems.updatedAt))
        .limit(100),
      ctx.db.select().from(categories),
    ]);

    const catMap = new Map(catRows.map((c) => [c.id, c]));
    const filtered = rows.filter((r) => {
      if (!categorySlug) return true;
      const cat = r.categoryId ? catMap.get(r.categoryId) : null;
      return cat?.slug.toLowerCase() === categorySlug || cat?.name.toLowerCase() === categorySlug;
    });

    return jsonResponse({
      ok: true,
      appId: app.id,
      app_uid: app.appUid,
      package_name: packageName,
      count: Math.min(limit, filtered.length),
      items: filtered.slice(0, limit).map((r) => {
        const cat = r.categoryId ? catMap.get(r.categoryId) : null;
        return {
          id: r.id,
          app_id: r.appId,
          title: r.title,
          slug: r.slug,
          excerpt: r.excerpt,
          body: r.body,
          category: cat ? { id: cat.id, slug: cat.slug, name: cat.name } : null,
          tags: Array.isArray(r.tags) ? r.tags : [],
          version: r.version,
          published_at: r.publishedAt ? new Date(r.publishedAt).toISOString() : null,
          updated_at: new Date(r.updatedAt).toISOString(),
        };
      }),
      synced_at: new Date().toISOString(),
    });
  });
}

export function resolveSdkProductPreviewUrl(rawUrl: string, origin: string): string {
  return resolveAbsoluteMediaUrl(rawUrl, origin);
}
