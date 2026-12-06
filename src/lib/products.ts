import { sanitizeText } from './security.ts';
import { slugify } from './validation.ts';

export const VALID_ITEM_TYPES = ['product', 'item', 'offer', 'package', 'digital'] as const;
export type ProductItemType = (typeof VALID_ITEM_TYPES)[number];

export const VALID_PRODUCT_STATUSES = ['draft', 'published', 'unpublished', 'deleted'] as const;
export type ProductStatus = (typeof VALID_PRODUCT_STATUSES)[number];

const RESERVED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function normalizeItemType(raw: unknown): ProductItemType {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return (VALID_ITEM_TYPES as readonly string[]).includes(s) ? (s as ProductItemType) : 'product';
}

export function normalizeProductStatus(
  raw: unknown,
  fallback: ProductStatus = 'draft'
): ProductStatus {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'active' || s === 'live') return 'published';
  if (s === 'inactive' || s === 'hidden') return 'unpublished';
  return (VALID_PRODUCT_STATUSES as readonly string[]).includes(s)
    ? (s as ProductStatus)
    : fallback;
}

export function normalizeCurrency(raw: unknown, fallback = 'USD'): string {
  const cleaned = typeof raw === 'string' ? raw.trim().toUpperCase().replace(/[^A-Z]/g, '') : '';
  if (cleaned.length === 3) return cleaned;
  return fallback;
}

/**
 * Converts a decimal currency amount (e.g. 19.99, "499", 0) or explicit cents
 * into non-negative integer cents.
 */
export function parseMoneyToCents(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, '').trim());
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.min(2_000_000_000, Math.round(num * 100));
}

export function parseIntegerCents(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.min(2_000_000_000, Math.round(num));
}

export function resolveProductPricingInput(
  input: {
    price?: unknown;
    priceCents?: unknown;
    price_cents?: unknown;
    offerPrice?: unknown;
    offer_price?: unknown;
    offerPriceCents?: unknown;
    offer_price_cents?: unknown;
    salePrice?: unknown;
    sale_price?: unknown;
  },
  fallbackPriceCents = 0
): { priceCents: number; offerPriceCents: number | null; error?: string } {
  let priceCents = fallbackPriceCents;
  const explicitCents = parseIntegerCents(input.priceCents ?? input.price_cents);
  if (explicitCents !== null) {
    priceCents = explicitCents;
  } else if (input.price !== undefined) {
    if (input.price === '' || input.price === null) {
      priceCents = 0;
    } else {
      const parsed = parseMoneyToCents(input.price);
      if (parsed === null) {
        return { priceCents: fallbackPriceCents, offerPriceCents: null, error: 'Price must be a valid non-negative number.' };
      }
      priceCents = parsed;
    }
  }

  let offerPriceCents: number | null = null;
  const rawOfferCents = input.offerPriceCents ?? input.offer_price_cents;
  const rawOfferAmount = input.offerPrice ?? input.offer_price ?? input.salePrice ?? input.sale_price;

  if (rawOfferCents !== undefined) {
    if (rawOfferCents === null || rawOfferCents === '') {
      offerPriceCents = null;
    } else {
      const parsed = parseIntegerCents(rawOfferCents);
      if (parsed === null) {
        return { priceCents, offerPriceCents: null, error: 'Offer price (cents) must be a valid non-negative integer.' };
      }
      offerPriceCents = parsed;
    }
  } else if (rawOfferAmount !== undefined) {
    if (rawOfferAmount === null || rawOfferAmount === '') {
      offerPriceCents = null;
    } else {
      const parsed = parseMoneyToCents(rawOfferAmount);
      if (parsed === null) {
        return { priceCents, offerPriceCents: null, error: 'Offer / discount price must be a valid non-negative number.' };
      }
      offerPriceCents = parsed;
    }
  }

  if (offerPriceCents !== null && priceCents > 0 && offerPriceCents > priceCents) {
    return {
      priceCents,
      offerPriceCents,
      error: 'Offer / discount price cannot be higher than the regular price.',
    };
  }

  return { priceCents, offerPriceCents };
}

export function centsToAmount(cents: number): number {
  return Math.round(cents) / 100;
}

export function computeProductDiscountPercent(
  priceCents: number,
  offerPriceCents: number | null
): number {
  if (offerPriceCents === null || offerPriceCents < 0 || priceCents <= 0) return 0;
  if (offerPriceCents >= priceCents) return 0;
  return Math.max(0, Math.min(99, Math.round(((priceCents - offerPriceCents) / priceCents) * 100)));
}

/**
 * Null means unlimited stock (e.g. digital items / offers).
 * Numbers >= 0 track exact inventory.
 */
export function parseProductStock(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num)) return null;
  if (num < 0) return null;
  return Math.min(1_000_000_000, Math.floor(num));
}

export function sanitizeProductUid(raw: unknown, fallbackName = ''): string {
  const input = typeof raw === 'string' ? raw.trim() : '';
  if (input) {
    const cleaned = input
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80);
    if (cleaned) return cleaned;
  }
  const baseSlug = slugify(fallbackName).replace(/-/g, '_').slice(0, 32) || 'item';
  return `prod_${baseSlug}_${Date.now().toString(36).slice(-5)}`;
}

export function sanitizeProductSlug(raw: unknown, fallbackName = ''): string {
  const candidate = typeof raw === 'string' && raw.trim() ? raw : fallbackName;
  const s = slugify(candidate).slice(0, 96);
  return s || `product-${Date.now().toString(36)}`;
}

/**
 * Allows public http(s) URLs or Aegis relative media/storage URLs (/api/v1/sdk/media/... or /api/files/...).
 * Rejects dangerous protocols such as javascript:, vbscript:, data:text/html.
 */
export function sanitizeProductImageUrl(raw: unknown): string {
  const cleaned = sanitizeText(raw, 800);
  if (!cleaned) return '';
  if (cleaned.startsWith('/api/v1/sdk/media/') || cleaned.startsWith('/api/files/')) {
    return cleaned.replace(/\s+/g, '');
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      if (
        parsed.pathname.startsWith('/api/v1/sdk/media/') ||
        parsed.pathname.startsWith('/api/files/')
      ) {
        return `${parsed.pathname}${parsed.search}`.replace(/\s+/g, '');
      }
      return parsed.toString();
    }
  } catch {
    // Reject invalid URLs
  }
  return '';
}

export function resolveAbsoluteMediaUrl(rawUrl: string, origin?: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    if (origin) {
      try {
        const parsed = new URL(rawUrl);
        if (
          parsed.pathname.startsWith('/api/v1/sdk/media/') ||
          parsed.pathname.startsWith('/api/files/')
        ) {
          return `${origin.replace(/\/+$/, '')}${parsed.pathname}${parsed.search}`;
        }
      } catch {
        // Keep original URL if parsing fails
      }
    }
    return rawUrl;
  }
  if (rawUrl.startsWith('/') && origin) {
    return `${origin.replace(/\/+$/, '')}${rawUrl}`;
  }
  return rawUrl;
}

export function sanitizeGalleryUrls(raw: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) list = parsed;
      else list = raw.split(/[\n,]+/);
    } catch {
      list = raw.split(/[\n,]+/);
    }
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list.slice(0, 12)) {
    const safe = sanitizeProductImageUrl(item);
    if (safe && !seen.has(safe)) {
      seen.add(safe);
      out.push(safe);
    }
  }
  return out;
}

export function sanitizeProductMetadata(raw: unknown): {
  value: Record<string, unknown>;
  error?: string;
} {
  if (raw === undefined || raw === null || raw === '') return { value: {} };
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return { value: {}, error: 'Custom metadata must be valid JSON.' };
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { value: {}, error: 'Custom metadata must be a JSON object.' };
  }

  const out: Record<string, unknown> = {};
  for (const [rawKey, val] of Object.entries(obj as Record<string, unknown>).slice(0, 60)) {
    const key = rawKey.trim().slice(0, 80);
    if (!key || RESERVED_PROTO_KEYS.has(key)) continue;
    if (val === null || typeof val === 'boolean' || (typeof val === 'number' && Number.isFinite(val))) {
      out[key] = val;
    } else if (typeof val === 'string') {
      out[key] = val.slice(0, 2000);
    } else if (Array.isArray(val) || typeof val === 'object') {
      out[key] = val;
    }
  }
  return { value: out };
}

export function isProductVisibleToSdk(status: string, deletedAt: Date | number | null | undefined): boolean {
  return status === 'published' && (deletedAt === null || deletedAt === undefined);
}

export function buildSdkMediaPath(fileId: number, originalName: string): string {
  const safeName = encodeURIComponent(originalName || `asset-${fileId}`);
  return `/api/v1/sdk/media/${fileId}/${safeName}`;
}

export interface ProductRowLike {
  id: number;
  appId: number;
  packageName: string;
  productUid: string;
  slug: string;
  itemType: string;
  name: string;
  description: string;
  category: string;
  priceCents: number;
  offerPriceCents: number | null;
  offerLabel: string;
  currency: string;
  stock: number | null;
  status: string;
  imageUrl: string;
  imageFileId: number | null;
  galleryUrls: string[];
  isFeatured: boolean;
  sortOrder: number;
  metadata: Record<string, unknown>;
  publishedAt: Date | number | null;
  deletedAt: Date | number | null;
  createdBy: number | null;
  createdAt: Date | number;
  updatedAt: Date | number;
}

function toIsoNullable(v: Date | number | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return new Date(v).toISOString();
}

export function parseOfferDurationHours(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(8760, Math.round(num * 100) / 100);
}

export function parseBonusMoves(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 0;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(100_000, Math.floor(num));
}

export function parseBonusMixers(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 0;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(100_000, Math.floor(num));
}

export function parseScoreSurge(raw: unknown): number | boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (!clean) return 0;
    if (clean === 'true' || clean === 'yes' || clean === 'on') return true;
    if (clean === 'false' || clean === 'no' || clean === 'off') return false;
    const n = Number(clean);
    if (Number.isFinite(n) && n >= 0) return Math.min(100_000, Math.round(n * 100) / 100);
    return 0;
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.min(100_000, Math.round(raw * 100) / 100);
  }
  return 0;
}

export function parseOfferExpiresAtMs(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1_000_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    const num = Number(trimmed);
    if (Number.isFinite(num) && num > 0) {
      return num < 1_000_000_000_000 ? Math.round(num * 1000) : Math.round(num);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed);
    }
  }
  return null;
}

export function resolveOfferMetadataPatch(params: {
  body: Record<string, unknown>;
  baseMetadata: Record<string, unknown>;
  existingMetadata?: Record<string, unknown>;
  nextStatus: ProductStatus;
  nowMs?: number;
}): Record<string, unknown> {
  const { body, baseMetadata, existingMetadata = {}, nextStatus, nowMs = Date.now() } = params;
  const out: Record<string, unknown> = { ...baseMetadata };

  const rawCta = body.cta_label ?? body.ctaLabel;
  if (rawCta !== undefined) {
    const cleanCta = sanitizeText(rawCta, 60);
    if (cleanCta) out.cta_label = cleanCta;
    else delete out.cta_label;
  }

  const rawBonusMoves =
    body.bonus_moves ?? body.bonusMoves ?? body.bonus_moves_boosters ?? body.bonusMovesBoosters;
  if (rawBonusMoves !== undefined) {
    out.bonus_moves = parseBonusMoves(rawBonusMoves);
  }

  const rawScoreSurge =
    body.score_surge ?? body.scoreSurge ?? body.bonus_score_surges ?? body.bonusScoreSurges;
  if (rawScoreSurge !== undefined) {
    out.score_surge = parseScoreSurge(rawScoreSurge);
  }

  const rawBonusMixers =
    body.bonus_mixers ?? body.bonusMixers ?? body.candy_mixer ?? body.candyMixer;
  if (rawBonusMixers !== undefined) {
    out.bonus_mixers = parseBonusMixers(rawBonusMixers);
  }

  const prevDuration = parseOfferDurationHours(
    existingMetadata.duration_hours ?? existingMetadata.durationHours
  );
  const rawDuration = body.duration_hours ?? body.durationHours;
  const nextDuration =
    rawDuration !== undefined
      ? parseOfferDurationHours(rawDuration)
      : parseOfferDurationHours(out.duration_hours ?? out.durationHours);

  if (rawDuration !== undefined) {
    if (nextDuration !== null) {
      out.duration_hours = nextDuration;
    } else {
      delete out.duration_hours;
    }
  }

  const resetTimer = Boolean(
    body.reset_offer_timer ?? body.resetOfferTimer ?? body.start_offer_now ?? body.startOfferNow
  );
  const hasExplicitExpires =
    body.expires_at_ms !== undefined ||
    body.expiresAtMs !== undefined ||
    body.expires_at !== undefined ||
    body.expiresAt !== undefined;

  if (hasExplicitExpires) {
    const rawExp = body.expires_at_ms ?? body.expiresAtMs ?? body.expires_at ?? body.expiresAt;
    if (rawExp === null || rawExp === '') {
      if (resetTimer && nextDuration !== null) {
        const expMs = nowMs + Math.round(nextDuration * 3_600_000);
        out.expires_at_ms = expMs;
        out.expires_at = new Date(expMs).toISOString();
      } else {
        delete out.expires_at_ms;
        delete out.expires_at;
      }
    } else {
      const parsedExp = parseOfferExpiresAtMs(rawExp);
      if (parsedExp !== null) {
        out.expires_at_ms = parsedExp;
        out.expires_at = new Date(parsedExp).toISOString();
      }
    }
  } else if (resetTimer && nextDuration !== null) {
    const expMs = nowMs + Math.round(nextDuration * 3_600_000);
    out.expires_at_ms = expMs;
    out.expires_at = new Date(expMs).toISOString();
  } else if (nextDuration !== null && nextStatus === 'published') {
    const existingExpMs = parseOfferExpiresAtMs(
      out.expires_at_ms ?? out.expiresAtMs ?? out.expires_at ?? out.expiresAt
    );
    const durationChanged = rawDuration !== undefined && nextDuration !== prevDuration;
    if (existingExpMs === null || durationChanged) {
      const expMs = nowMs + Math.round(nextDuration * 3_600_000);
      out.expires_at_ms = expMs;
      out.expires_at = new Date(expMs).toISOString();
    }
  }

  return out;
}

export function formatProductForSdk(
  row: ProductRowLike,
  origin: string,
  fallbackPackageName = '',
  nowMs = Date.now()
) {
  const effectiveCents =
    row.offerPriceCents !== null && row.offerPriceCents < row.priceCents
      ? row.offerPriceCents
      : row.priceCents;
  const discountPercent = computeProductDiscountPercent(row.priceCents, row.offerPriceCents);
  const rawImagePath =
    row.imageUrl || (row.imageFileId ? `/api/v1/sdk/media/${row.imageFileId}` : '');
  const resolvedImageUrl = resolveAbsoluteMediaUrl(rawImagePath, origin);
  const resolvedGallery = (row.galleryUrls || []).map((u) => resolveAbsoluteMediaUrl(u, origin));
  const meta =
    row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? row.metadata
      : {};
  const badge =
    row.offerLabel ||
    sanitizeText(meta.badge, 60) ||
    (discountPercent > 0 ? `${discountPercent}% OFF` : '');
  const ctaLabel = sanitizeText(meta.cta_label ?? meta.ctaLabel, 60);
  const bonusMoves = parseBonusMoves(
    meta.bonus_moves ?? meta.bonusMoves ?? meta.bonus_moves_boosters ?? meta.bonusMovesBoosters
  );
  const scoreSurge = parseScoreSurge(
    meta.score_surge ?? meta.scoreSurge ?? meta.bonus_score_surges ?? meta.bonusScoreSurges
  );
  const bonusMixers = parseBonusMixers(
    meta.bonus_mixers ?? meta.bonusMixers ?? meta.candy_mixer ?? meta.candyMixer
  );
  const durationHours = parseOfferDurationHours(meta.duration_hours ?? meta.durationHours);
  const expiresAtMs = parseOfferExpiresAtMs(
    meta.expires_at_ms ?? meta.expiresAtMs ?? meta.expires_at ?? meta.expiresAt
  );
  const expiresAtIso = expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null;
  const isActive =
    row.status === 'published' &&
    (row.deletedAt === null || row.deletedAt === undefined) &&
    (expiresAtMs === null || expiresAtMs > nowMs);

  const bonusScoreSurgesNumeric =
    typeof scoreSurge === 'boolean' ? (scoreSurge ? 1 : 0) : scoreSurge;

  return {
    id: row.id,
    product_id: row.productUid,
    slug: row.slug,
    app_id: row.appId,
    package_name: row.packageName || fallbackPackageName,
    item_type: row.itemType,
    title: row.name,
    name: row.name,
    description: row.description,
    badge,
    cta_label: ctaLabel,
    bonus_moves: bonusMoves,
    bonus_moves_boosters: bonusMoves,
    score_surge: scoreSurge,
    bonus_score_surges: bonusScoreSurgesNumeric,
    bonus_mixers: bonusMixers,
    duration_hours: durationHours,
    expires_at: expiresAtIso,
    expires_at_ms: expiresAtMs,
    active: isActive,
    is_active: isActive,
    category: row.category,
    price: centsToAmount(row.priceCents),
    price_cents: row.priceCents,
    offer_price: row.offerPriceCents !== null ? centsToAmount(row.offerPriceCents) : null,
    offer_price_cents: row.offerPriceCents,
    effective_price: centsToAmount(effectiveCents),
    effective_price_cents: effectiveCents,
    discount_percent: discountPercent,
    is_on_sale: discountPercent > 0,
    offer_label: badge,
    currency: row.currency,
    stock: row.stock,
    in_stock: row.stock === null || row.stock > 0,
    status: row.status,
    is_featured: Boolean(row.isFeatured),
    sort_order: row.sortOrder,
    image_url: resolvedImageUrl,
    image_path: rawImagePath,
    image_file_id: row.imageFileId,
    gallery_urls: resolvedGallery,
    metadata: meta,
    published_at: toIsoNullable(row.publishedAt),
    created_at: new Date(row.createdAt).toISOString(),
    updated_at: new Date(row.updatedAt).toISOString(),
  };
}

export function formatProductForAdmin(
  row: ProductRowLike,
  origin: string,
  fallbackPackageName = '',
  nowMs = Date.now()
) {
  const sdkShape = formatProductForSdk(row, origin, fallbackPackageName, nowMs);
  return {
    ...sdkShape,
    appId: row.appId,
    packageName: row.packageName || fallbackPackageName,
    productUid: row.productUid,
    itemType: row.itemType,
    priceCents: row.priceCents,
    offerPrice: sdkShape.offer_price,
    offerPriceCents: row.offerPriceCents,
    effectivePrice: sdkShape.effective_price,
    effectivePriceCents: sdkShape.effective_price_cents,
    discountPercent: sdkShape.discount_percent,
    isOnSale: sdkShape.is_on_sale,
    offerLabel: row.offerLabel || '',
    ctaLabel: sdkShape.cta_label,
    bonusMoves: sdkShape.bonus_moves,
    bonusMovesBoosters: sdkShape.bonus_moves_boosters,
    scoreSurge: sdkShape.score_surge,
    bonusScoreSurges: sdkShape.bonus_score_surges,
    bonusMixers: sdkShape.bonus_mixers,
    durationHours: sdkShape.duration_hours,
    expiresAt: sdkShape.expires_at,
    expiresAtMs: sdkShape.expires_at_ms,
    active: sdkShape.active,
    isActive: sdkShape.is_active,
    inStock: sdkShape.in_stock,
    isFeatured: Boolean(row.isFeatured),
    sortOrder: row.sortOrder,
    imageUrl: sdkShape.image_url,
    imagePath: sdkShape.image_path,
    imageFileId: row.imageFileId,
    galleryUrls: sdkShape.gallery_urls,
    publishedAt: sdkShape.published_at,
    deletedAt: toIsoNullable(row.deletedAt),
    createdBy: row.createdBy,
    createdAt: sdkShape.created_at,
    updatedAt: sdkShape.updated_at,
  };
}
