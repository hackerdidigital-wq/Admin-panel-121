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

export const OFFER_TYPES = [
  'standard',
  'timed_offer',
  'flash_offer',
  'daily_offer',
  'one_time_offer',
  'recurring_offer',
] as const;
export type OfferType = (typeof OFFER_TYPES)[number];

export const ON_CLAIM_BEHAVIORS = [
  'hide_and_cooldown',
  'hide_permanently',
  'keep_visible_claimed',
  'expire_immediately',
] as const;
export type OnClaimBehavior = (typeof ON_CLAIM_BEHAVIORS)[number];

export const ON_UNCLAIMED_EXPIRY_BEHAVIORS = [
  'rotate_after_delay',
  'hide',
  'restart_immediately',
] as const;
export type OnUnclaimedExpiryBehavior = (typeof ON_UNCLAIMED_EXPIRY_BEHAVIORS)[number];

export const CANONICAL_OFFER_METADATA_KEYS = [
  'on_claim',
  'on_unclaimed_expiry',
  'booster_qty',
  'cooldown_hours',
  'unclaimed_duration_hours',
  'next_offer_delay_hours',
  'bonus_coins',
  'color_bomb',
  'crystal_smash',
] as const;

export const ALLOWED_LIFECYCLE_METADATA_KEYS = [
  'offer_type',
  'max_claims',
  'post_claim_hide',
  'cooldown_seconds',
  'rotation_delay_seconds',
  'starts_at_ms',
  'expires_at_ms',
  'expires_at',
  'duration_hours',
] as const;

export const ALLOWED_LEGACY_METADATA_KEYS = [
  'cta_label',
  'bonus_moves',
  'bonus_mixers',
  'score_surge',
  'coins',
  'vip_days',
  'badge',
] as const;

const ALLOWED_METADATA_KEY_SET = new Set<string>([
  ...CANONICAL_OFFER_METADATA_KEYS,
  ...ALLOWED_LIFECYCLE_METADATA_KEYS,
  ...ALLOWED_LEGACY_METADATA_KEYS,
]);

const SUGGESTABLE_METADATA_KEYS = Array.from(ALLOWED_METADATA_KEY_SET);

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

function suggestMetadataKey(unknownKey: string): string | null {
  const target = unknownKey.toLowerCase();
  let bestKey: string | null = null;
  let bestDist = 4;
  for (const candidate of SUGGESTABLE_METADATA_KEYS) {
    const dist = levenshteinDistance(target, candidate.toLowerCase());
    if (dist < bestDist) {
      bestDist = dist;
      bestKey = candidate;
    }
  }
  return bestKey;
}

function parseStrictNonNegativeInt(raw: unknown): number | null {
  if (typeof raw === 'boolean' || raw === null || raw === '') return null;
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > 10_000_000) return null;
  return num;
}

function parseStrictNonNegativeFloat(raw: unknown, max = 8760): number | null {
  if (typeof raw === 'boolean' || raw === null || raw === '') return null;
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(num) || num < 0 || num > max) return null;
  return Math.round(num * 1000) / 1000;
}

function parseStrictPositiveFloat(raw: unknown, max = 8760): number | null {
  const val = parseStrictNonNegativeFloat(raw, max);
  if (val === null || val <= 0) return null;
  return val;
}

export interface OfferClaimStateLike {
  claimCount: number;
  claimedAtMs: number;
  cooldownUntilMs: number | null;
  nextOfferAtMs: number | null;
}

export function validateStrictProductMetadata(
  raw: unknown,
  context: {
    body?: Record<string, unknown>;
    existingMetadata?: Record<string, unknown>;
    requireCanonicalOnly?: boolean;
  } = {}
): {
  value: Record<string, unknown>;
  error?: string;
} {
  const out: Record<string, unknown> = {};
  if (raw !== undefined && raw !== null && raw !== '') {
    let obj: unknown = raw;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed) {
        try {
          obj = JSON.parse(trimmed);
        } catch {
          return { value: {}, error: 'Custom metadata must be valid JSON.' };
        }
      } else {
        obj = null;
      }
    }
    if (obj !== null) {
      if (typeof obj !== 'object' || Array.isArray(obj)) {
        return { value: {}, error: 'Custom metadata must be a JSON object.' };
      }

      const entries = Object.entries(obj as Record<string, unknown>);
      if (entries.length > 60) {
        return { value: {}, error: 'Metadata cannot contain more than 60 keys.' };
      }

      for (const [rawKey, val] of entries) {
    const key = rawKey.trim();
    if (!key || RESERVED_PROTO_KEYS.has(key)) continue;

    if (!ALLOWED_METADATA_KEY_SET.has(key)) {
      const hint = suggestMetadataKey(key);
      return {
        value: {},
        error: hint
          ? `Unknown metadata key "${key}". Did you mean "${hint}"? Allowed canonical keys: ${CANONICAL_OFFER_METADATA_KEYS.join(', ')}.`
          : `Unknown metadata key "${key}". Allowed canonical keys: ${CANONICAL_OFFER_METADATA_KEYS.join(', ')}.`,
      };
    }

    switch (key) {
      case 'on_claim': {
        if (typeof val !== 'string' || !(ON_CLAIM_BEHAVIORS as readonly string[]).includes(val.trim())) {
          return {
            value: {},
            error: `Invalid on_claim value. Allowed: ${ON_CLAIM_BEHAVIORS.join(', ')}.`,
          };
        }
        out.on_claim = val.trim();
        break;
      }
      case 'on_unclaimed_expiry': {
        if (
          typeof val !== 'string' ||
          !(ON_UNCLAIMED_EXPIRY_BEHAVIORS as readonly string[]).includes(val.trim())
        ) {
          return {
            value: {},
            error: `Invalid on_unclaimed_expiry value. Allowed: ${ON_UNCLAIMED_EXPIRY_BEHAVIORS.join(', ')}.`,
          };
        }
        out.on_unclaimed_expiry = val.trim();
        break;
      }
      case 'offer_type': {
        if (typeof val !== 'string' || !(OFFER_TYPES as readonly string[]).includes(val.trim())) {
          return {
            value: {},
            error: `Invalid offer_type value. Allowed: ${OFFER_TYPES.join(', ')}.`,
          };
        }
        out.offer_type = val.trim();
        break;
      }
      case 'booster_qty':
      case 'bonus_coins':
      case 'color_bomb':
      case 'crystal_smash':
      case 'bonus_moves':
      case 'bonus_mixers':
      case 'coins':
      case 'vip_days': {
        const parsed = parseStrictNonNegativeInt(val);
        if (parsed === null) {
          return { value: {}, error: `Metadata "${key}" must be a non-negative integer.` };
        }
        out[key] = parsed;
        break;
      }
      case 'max_claims': {
        const parsed = parseStrictNonNegativeInt(val);
        if (parsed === null || parsed < 1) {
          return { value: {}, error: 'Metadata "max_claims" must be an integer >= 1.' };
        }
        out.max_claims = parsed;
        break;
      }
      case 'post_claim_hide': {
        if (typeof val !== 'boolean') {
          return { value: {}, error: 'Metadata "post_claim_hide" must be a boolean.' };
        }
        out.post_claim_hide = val;
        break;
      }
      case 'cooldown_hours': {
        const parsed = parseStrictNonNegativeFloat(val, 8760);
        if (parsed === null) {
          return { value: {}, error: 'Metadata "cooldown_hours" must be a number between 0 and 8760.' };
        }
        out.cooldown_hours = parsed;
        break;
      }
      case 'cooldown_seconds': {
        const parsed = parseStrictNonNegativeInt(val);
        if (parsed === null || parsed > 8760 * 3600) {
          return {
            value: {},
            error: `Metadata "cooldown_seconds" must be an integer between 0 and ${8760 * 3600}.`,
          };
        }
        out.cooldown_seconds = parsed;
        break;
      }
      case 'unclaimed_duration_hours':
      case 'duration_hours': {
        const parsed = parseStrictPositiveFloat(val, 8760);
        if (parsed === null) {
          return { value: {}, error: `Metadata "${key}" must be a number > 0 and <= 8760.` };
        }
        out[key] = parsed;
        break;
      }
      case 'next_offer_delay_hours': {
        const parsed = parseStrictNonNegativeFloat(val, 8760);
        if (parsed === null) {
          return {
            value: {},
            error: 'Metadata "next_offer_delay_hours" must be a number between 0 and 8760.',
          };
        }
        out.next_offer_delay_hours = parsed;
        break;
      }
      case 'rotation_delay_seconds': {
        const parsed = parseStrictNonNegativeInt(val);
        if (parsed === null || parsed > 8760 * 3600) {
          return {
            value: {},
            error: `Metadata "rotation_delay_seconds" must be an integer between 0 and ${8760 * 3600}.`,
          };
        }
        out.rotation_delay_seconds = parsed;
        break;
      }
      case 'starts_at_ms':
      case 'expires_at_ms': {
        if (val === null) {
          out[key] = null;
        } else {
          const parsed = parseOfferExpiresAtMs(val);
          if (parsed === null) {
            return { value: {}, error: `Metadata "${key}" must be a valid timestamp in milliseconds.` };
          }
          out[key] = parsed;
        }
        break;
      }
      case 'expires_at': {
        if (val === null || val === '') {
          out.expires_at = null;
        } else {
          const parsed = parseOfferExpiresAtMs(val);
          if (parsed === null) {
            return { value: {}, error: 'Metadata "expires_at" must be a valid ISO-8601 date string.' };
          }
          out.expires_at = new Date(parsed).toISOString();
        }
        break;
      }
      case 'score_surge': {
        if (typeof val === 'boolean') {
          out.score_surge = val;
        } else {
          const parsed = parseStrictNonNegativeFloat(val, 1000);
          if (parsed === null) {
            return { value: {}, error: 'Metadata "score_surge" must be a boolean or non-negative number.' };
          }
          out.score_surge = parsed;
        }
        break;
      }
      case 'cta_label':
      case 'badge': {
        if (typeof val !== 'string') {
          return { value: {}, error: `Metadata "${key}" must be a string.` };
        }
        out[key] = val.trim().slice(0, 60);
        break;
      }
    }
      }
    }
  }

  // Merge top-level lifecycle hints for conflict detection
  const body = context.body ?? {};
  const mergedCheck: Record<string, unknown> = { ...(context.existingMetadata ?? {}), ...out };

  if (body.cooldown_seconds !== undefined && body.cooldown_seconds !== null && body.cooldown_seconds !== '') {
    const parsed = parseStrictNonNegativeInt(body.cooldown_seconds);
    if (parsed === null) {
      return { value: {}, error: 'cooldown_seconds must be a non-negative integer.' };
    }
    mergedCheck.cooldown_seconds = parsed;
  }
  if (body.unclaimed_duration_hours !== undefined && body.unclaimed_duration_hours !== null && body.unclaimed_duration_hours !== '') {
    const parsed = parseStrictPositiveFloat(body.unclaimed_duration_hours, 8760);
    if (parsed === null) {
      return { value: {}, error: 'unclaimed_duration_hours must be > 0 and <= 8760.' };
    }
    mergedCheck.unclaimed_duration_hours = parsed;
  }
  if (body.duration_hours !== undefined && body.duration_hours !== null && body.duration_hours !== '') {
    const parsed = parseStrictPositiveFloat(body.duration_hours, 8760);
    if (parsed === null) {
      return { value: {}, error: 'duration_hours must be > 0 and <= 8760.' };
    }
    mergedCheck.duration_hours = parsed;
  }
  if (body.rotation_delay_seconds !== undefined && body.rotation_delay_seconds !== null && body.rotation_delay_seconds !== '') {
    const parsed = parseStrictNonNegativeInt(body.rotation_delay_seconds);
    if (parsed === null) {
      return { value: {}, error: 'rotation_delay_seconds must be a non-negative integer.' };
    }
    mergedCheck.rotation_delay_seconds = parsed;
  }
  if (body.max_claims !== undefined && body.max_claims !== null && body.max_claims !== '') {
    const parsed = parseStrictNonNegativeInt(body.max_claims);
    if (parsed === null || parsed < 1) {
      return { value: {}, error: 'max_claims must be an integer >= 1.' };
    }
    mergedCheck.max_claims = parsed;
  }
  if (body.post_claim_hide !== undefined) {
    if (typeof body.post_claim_hide !== 'boolean') {
      return { value: {}, error: 'post_claim_hide must be a boolean.' };
    }
    mergedCheck.post_claim_hide = body.post_claim_hide;
  }
  if (body.offer_type !== undefined && body.offer_type !== '') {
    if (typeof body.offer_type !== 'string' || !(OFFER_TYPES as readonly string[]).includes(body.offer_type.trim())) {
      return { value: {}, error: `Invalid offer_type. Allowed: ${OFFER_TYPES.join(', ')}.` };
    }
    mergedCheck.offer_type = body.offer_type.trim();
  }
  if (body.starts_at_ms !== undefined && body.starts_at_ms !== null && body.starts_at_ms !== '') {
    const parsed = parseOfferExpiresAtMs(body.starts_at_ms);
    if (parsed === null) {
      return { value: {}, error: 'starts_at_ms must be a valid timestamp in milliseconds.' };
    }
    mergedCheck.starts_at_ms = parsed;
  }
  if (body.expires_at_ms !== undefined && body.expires_at_ms !== null && body.expires_at_ms !== '') {
    const parsed = parseOfferExpiresAtMs(body.expires_at_ms);
    if (parsed === null) {
      return { value: {}, error: 'expires_at_ms must be a valid timestamp in milliseconds.' };
    }
    mergedCheck.expires_at_ms = parsed;
  }
  if (body.expires_at !== undefined && body.expires_at !== null && body.expires_at !== '') {
    const parsed = parseOfferExpiresAtMs(body.expires_at);
    if (parsed === null) {
      return { value: {}, error: 'expires_at must be a valid ISO-8601 date string.' };
    }
    mergedCheck.expires_at = new Date(parsed).toISOString();
    if (body.expires_at_ms === undefined) mergedCheck.expires_at_ms = parsed;
  }

  // Conflict check 1: cooldown_hours vs cooldown_seconds (only when both explicitly set in current request/metadata)
  const hasCooldownHoursInInput =
    out.cooldown_hours !== undefined ||
    (body.cooldown_hours !== undefined && body.cooldown_hours !== null && body.cooldown_hours !== '');
  const hasCooldownSecondsInInput =
    out.cooldown_seconds !== undefined ||
    (body.cooldown_seconds !== undefined && body.cooldown_seconds !== null && body.cooldown_seconds !== '');
  if (hasCooldownHoursInInput && hasCooldownSecondsInInput) {
    const ch = Number(out.cooldown_hours ?? body.cooldown_hours);
    const cs = Number(out.cooldown_seconds ?? body.cooldown_seconds);
    if (Math.abs(Math.round(ch * 3600) - Math.round(cs)) > 60) {
      return {
        value: {},
        error: `Conflicting cooldown values: cooldown_hours (${ch}h = ${Math.round(ch * 3600)}s) does not match cooldown_seconds (${cs}s).`,
      };
    }
  }

  // Conflict check 2: unclaimed_duration_hours vs duration_hours
  const hasUnclaimedDurInInput =
    out.unclaimed_duration_hours !== undefined ||
    (body.unclaimed_duration_hours !== undefined &&
      body.unclaimed_duration_hours !== null &&
      body.unclaimed_duration_hours !== '');
  const hasDurHoursInInput =
    out.duration_hours !== undefined ||
    (body.duration_hours !== undefined && body.duration_hours !== null && body.duration_hours !== '');
  if (hasUnclaimedDurInInput && hasDurHoursInInput) {
    const udh = Number(out.unclaimed_duration_hours ?? body.unclaimed_duration_hours);
    const dh = Number(out.duration_hours ?? body.duration_hours);
    if (Math.abs(udh - dh) > 0.01) {
      return {
        value: {},
        error: `Conflicting expiry duration: unclaimed_duration_hours (${udh}h) does not match duration_hours (${dh}h).`,
      };
    }
  }

  // Conflict check 3: next_offer_delay_hours vs rotation_delay_seconds
  const hasDelayHoursInInput =
    out.next_offer_delay_hours !== undefined ||
    (body.next_offer_delay_hours !== undefined &&
      body.next_offer_delay_hours !== null &&
      body.next_offer_delay_hours !== '');
  const hasRotSecsInInput =
    out.rotation_delay_seconds !== undefined ||
    (body.rotation_delay_seconds !== undefined &&
      body.rotation_delay_seconds !== null &&
      body.rotation_delay_seconds !== '');
  if (hasDelayHoursInInput && hasRotSecsInInput) {
    const nh = Number(out.next_offer_delay_hours ?? body.next_offer_delay_hours);
    const rs = Number(out.rotation_delay_seconds ?? body.rotation_delay_seconds);
    if (Math.abs(Math.round(nh * 3600) - Math.round(rs)) > 60) {
      return {
        value: {},
        error: `Conflicting rotation delay: next_offer_delay_hours (${nh}h = ${Math.round(nh * 3600)}s) does not match rotation_delay_seconds (${rs}s).`,
      };
    }
  }

  // Conflict check 4: starts_at_ms must be strictly before expires_at_ms (skip when resetting timer or force-expiring without touching starts_at_ms)
  const resetTimerRequested = Boolean(
    body.reset_offer_timer ?? body.resetOfferTimer ?? body.start_offer_now ?? body.startOfferNow
  );
  const hasStartsInInput =
    out.starts_at_ms !== undefined ||
    (body.starts_at_ms !== undefined && body.starts_at_ms !== null && body.starts_at_ms !== '');
  const hasExpiresInInput =
    out.expires_at_ms !== undefined ||
    out.expires_at !== undefined ||
    (body.expires_at_ms !== undefined && body.expires_at_ms !== null && body.expires_at_ms !== '') ||
    (body.expires_at !== undefined && body.expires_at !== null && body.expires_at !== '');
  const startsMs =
    typeof mergedCheck.starts_at_ms === 'number'
      ? mergedCheck.starts_at_ms
      : parseOfferExpiresAtMs(mergedCheck.starts_at_ms);
  const expiresMs =
    typeof mergedCheck.expires_at_ms === 'number'
      ? mergedCheck.expires_at_ms
      : parseOfferExpiresAtMs(mergedCheck.expires_at_ms ?? mergedCheck.expires_at);
  if (
    !resetTimerRequested &&
    startsMs !== null &&
    expiresMs !== null &&
    startsMs >= expiresMs &&
    (hasStartsInInput || !hasExpiresInInput || !context.existingMetadata)
  ) {
    return {
      value: {},
      error: `Conflicting schedule: starts_at_ms (${startsMs}) must be earlier than expires_at_ms (${expiresMs}).`,
    };
  }

  // Conflict check 5: on_claim vs post_claim_hide
  if (mergedCheck.on_claim === 'hide_permanently' && mergedCheck.post_claim_hide === false) {
    return {
      value: {},
      error: 'Conflicting claim rule: on_claim="hide_permanently" cannot be combined with post_claim_hide=false.',
    };
  }
  if (mergedCheck.on_claim === 'keep_visible_claimed' && mergedCheck.post_claim_hide === true) {
    return {
      value: {},
      error: 'Conflicting claim rule: on_claim="keep_visible_claimed" cannot be combined with post_claim_hide=true.',
    };
  }

  // Conflict check 6: on_claim="hide_permanently" cannot have positive cooldown unless changed
  if (
    mergedCheck.on_claim === 'hide_permanently' &&
    ((typeof mergedCheck.cooldown_hours === 'number' && mergedCheck.cooldown_hours > 0) ||
      (typeof mergedCheck.cooldown_seconds === 'number' && mergedCheck.cooldown_seconds > 0))
  ) {
    return {
      value: {},
      error: 'Conflicting claim rule: on_claim="hide_permanently" cannot have a positive cooldown.',
    };
  }

  return { value: out };
}

export function sanitizeProductMetadata(raw: unknown): {
  value: Record<string, unknown>;
  error?: string;
} {
  return validateStrictProductMetadata(raw);
}

export function isProductVisibleToSdk(status: string, deletedAt: Date | number | null | undefined): boolean {
  const normalized = normalizeProductStatus(status);
  return normalized === 'published' && (deletedAt === null || deletedAt === undefined);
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
  itemType?: ProductItemType;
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

  // Canonical lifecycle fields
  if (body.offer_type !== undefined && typeof body.offer_type === 'string' && body.offer_type.trim()) {
    out.offer_type = body.offer_type.trim();
  }
  if (body.max_claims !== undefined && body.max_claims !== null && body.max_claims !== '') {
    const mc = parseStrictNonNegativeInt(body.max_claims);
    if (mc !== null && mc >= 1) out.max_claims = mc;
  }
  if (typeof body.post_claim_hide === 'boolean') {
    out.post_claim_hide = body.post_claim_hide;
  }

  // Sync cooldown_seconds <-> cooldown_hours
  if (body.cooldown_seconds !== undefined && body.cooldown_seconds !== null && body.cooldown_seconds !== '') {
    const cs = parseStrictNonNegativeInt(body.cooldown_seconds);
    if (cs !== null) {
      out.cooldown_seconds = cs;
      out.cooldown_hours = Math.round((cs / 3600) * 1000) / 1000;
    }
  } else if (body.cooldown_hours !== undefined && body.cooldown_hours !== null && body.cooldown_hours !== '') {
    const ch = parseStrictNonNegativeFloat(body.cooldown_hours, 8760);
    if (ch !== null) {
      out.cooldown_hours = ch;
      out.cooldown_seconds = Math.round(ch * 3600);
    }
  } else if (out.cooldown_hours !== undefined && out.cooldown_seconds === undefined) {
    const ch = Number(out.cooldown_hours);
    if (Number.isFinite(ch) && ch >= 0) out.cooldown_seconds = Math.round(ch * 3600);
  } else if (out.cooldown_seconds !== undefined && out.cooldown_hours === undefined) {
    const cs = Number(out.cooldown_seconds);
    if (Number.isFinite(cs) && cs >= 0) out.cooldown_hours = Math.round((cs / 3600) * 1000) / 1000;
  }

  // Sync rotation_delay_seconds <-> next_offer_delay_hours
  if (
    body.rotation_delay_seconds !== undefined &&
    body.rotation_delay_seconds !== null &&
    body.rotation_delay_seconds !== ''
  ) {
    const rs = parseStrictNonNegativeInt(body.rotation_delay_seconds);
    if (rs !== null) {
      out.rotation_delay_seconds = rs;
      out.next_offer_delay_hours = Math.round((rs / 3600) * 1000) / 1000;
    }
  } else if (
    body.next_offer_delay_hours !== undefined &&
    body.next_offer_delay_hours !== null &&
    body.next_offer_delay_hours !== ''
  ) {
    const nh = parseStrictNonNegativeFloat(body.next_offer_delay_hours, 8760);
    if (nh !== null) {
      out.next_offer_delay_hours = nh;
      out.rotation_delay_seconds = Math.round(nh * 3600);
    }
  } else if (out.next_offer_delay_hours !== undefined && out.rotation_delay_seconds === undefined) {
    const nh = Number(out.next_offer_delay_hours);
    if (Number.isFinite(nh) && nh >= 0) out.rotation_delay_seconds = Math.round(nh * 3600);
  } else if (out.rotation_delay_seconds !== undefined && out.next_offer_delay_hours === undefined) {
    const rs = Number(out.rotation_delay_seconds);
    if (Number.isFinite(rs) && rs >= 0) out.next_offer_delay_hours = Math.round((rs / 3600) * 1000) / 1000;
  }

  // Sync starts_at_ms
  if (body.starts_at_ms !== undefined) {
    if (body.starts_at_ms === null || body.starts_at_ms === '') {
      delete out.starts_at_ms;
    } else {
      const sMs = parseOfferExpiresAtMs(body.starts_at_ms);
      if (sMs !== null) out.starts_at_ms = sMs;
    }
  }

  const prevDuration = parseOfferDurationHours(
    existingMetadata.unclaimed_duration_hours ??
      existingMetadata.duration_hours ??
      existingMetadata.durationHours
  );
  const rawDuration =
    body.unclaimed_duration_hours ?? body.duration_hours ?? body.durationHours;
  const nextDuration =
    rawDuration !== undefined
      ? parseOfferDurationHours(rawDuration)
      : parseOfferDurationHours(
          out.unclaimed_duration_hours ?? out.duration_hours ?? out.durationHours
        );

  if (rawDuration !== undefined) {
    if (nextDuration !== null) {
      out.duration_hours = nextDuration;
      out.unclaimed_duration_hours = nextDuration;
    } else {
      delete out.duration_hours;
      delete out.unclaimed_duration_hours;
    }
  } else if (nextDuration !== null) {
    out.duration_hours = nextDuration;
    out.unclaimed_duration_hours = nextDuration;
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
        out.starts_at_ms = nowMs;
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
    out.starts_at_ms = nowMs;
    out.expires_at_ms = expMs;
    out.expires_at = new Date(expMs).toISOString();
  } else if (nextDuration !== null && nextStatus === 'published') {
    const existingExpMs = parseOfferExpiresAtMs(
      out.expires_at_ms ?? out.expiresAtMs ?? out.expires_at ?? out.expiresAt
    );
    const durationChanged = rawDuration !== undefined && nextDuration !== prevDuration;
    if (existingExpMs === null || durationChanged) {
      const expMs = nowMs + Math.round(nextDuration * 3_600_000);
      if (out.starts_at_ms === undefined) out.starts_at_ms = nowMs;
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
  nowMs = Date.now(),
  userClaim: OfferClaimStateLike | null = null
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

  const isOfferLike =
    row.itemType === 'offer' ||
    discountPercent > 0 ||
    meta.duration_hours !== undefined ||
    meta.unclaimed_duration_hours !== undefined;

  const durationHours = parseOfferDurationHours(
    meta.unclaimed_duration_hours ?? meta.duration_hours ?? meta.durationHours
  );
  const unclaimedDurationHours = durationHours ?? (isOfferLike ? 24 : null);

  const rawOfferType = typeof meta.offer_type === 'string' ? meta.offer_type : '';
  const offerType: OfferType = (OFFER_TYPES as readonly string[]).includes(rawOfferType)
    ? (rawOfferType as OfferType)
    : isOfferLike
      ? 'timed_offer'
      : 'standard';

  const maxClaims =
    typeof meta.max_claims === 'number' && Number.isInteger(meta.max_claims) && meta.max_claims >= 1
      ? meta.max_claims
      : 1;

  const postClaimHide =
    typeof meta.post_claim_hide === 'boolean'
      ? meta.post_claim_hide
      : meta.on_claim === 'keep_visible_claimed'
        ? false
        : true;

  const cooldownSeconds =
    typeof meta.cooldown_seconds === 'number' && Number.isFinite(meta.cooldown_seconds) && meta.cooldown_seconds >= 0
      ? Math.round(meta.cooldown_seconds)
      : typeof meta.cooldown_hours === 'number' && Number.isFinite(meta.cooldown_hours) && meta.cooldown_hours >= 0
        ? Math.round(meta.cooldown_hours * 3600)
        : 0;

  const rotationDelaySeconds =
    typeof meta.rotation_delay_seconds === 'number' &&
    Number.isFinite(meta.rotation_delay_seconds) &&
    meta.rotation_delay_seconds >= 0
      ? Math.round(meta.rotation_delay_seconds)
      : typeof meta.next_offer_delay_hours === 'number' &&
          Number.isFinite(meta.next_offer_delay_hours) &&
          meta.next_offer_delay_hours >= 0
        ? Math.round(meta.next_offer_delay_hours * 3600)
        : 0;

  const startsAtMs = parseOfferExpiresAtMs(meta.starts_at_ms);
  const expiresAtMs = parseOfferExpiresAtMs(
    meta.expires_at_ms ?? meta.expiresAtMs ?? meta.expires_at ?? meta.expiresAt
  );
  const expiresAtIso = expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null;

  // Per-user claim state evaluation
  const claimCount = userClaim?.claimCount ?? 0;
  const claimedAtMs = userClaim?.claimedAtMs ?? null;
  const cooldownActive =
    userClaim !== null &&
    userClaim.cooldownUntilMs !== null &&
    userClaim.cooldownUntilMs > nowMs;
  const maxClaimsReached = userClaim !== null && claimCount >= maxClaims;
  const permanentlyExhausted =
    maxClaimsReached &&
    (meta.on_claim === 'hide_permanently' ||
      (cooldownSeconds === 0 && userClaim.cooldownUntilMs === null));
  const alreadyClaimed = Boolean(cooldownActive || permanentlyExhausted);

  const nextOfferAtMs: number | null =
    alreadyClaimed && userClaim?.nextOfferAtMs !== null && userClaim?.nextOfferAtMs !== undefined
      ? userClaim.nextOfferAtMs
      : expiresAtMs !== null && expiresAtMs <= nowMs && rotationDelaySeconds > 0
        ? expiresAtMs + rotationDelaySeconds * 1000
        : null;

  const hiddenForUser = Boolean(alreadyClaimed && postClaimHide);
  const withinWindow =
    (startsAtMs === null || startsAtMs <= nowMs) &&
    (expiresAtMs === null || expiresAtMs > nowMs);

  const normalizedStatus = normalizeProductStatus(row.status);
  const isActive =
    normalizedStatus === 'published' &&
    (row.deletedAt === null || row.deletedAt === undefined) &&
    withinWindow &&
    !alreadyClaimed;

  const bonusScoreSurgesNumeric =
    typeof scoreSurge === 'boolean' ? (scoreSurge ? 1 : 0) : scoreSurge;

  return {
    id: row.id,
    product_id: row.productUid,
    slug: row.slug,
    app_id: row.appId,
    package_name: row.packageName || fallbackPackageName,
    item_type: row.itemType,
    offer_type: offerType,
    max_claims: maxClaims,
    post_claim_hide: postClaimHide,
    cooldown_seconds: cooldownSeconds,
    unclaimed_duration_hours: unclaimedDurationHours,
    rotation_delay_seconds: rotationDelaySeconds,
    starts_at_ms: startsAtMs,
    expires_at_ms: expiresAtMs,
    claimed_at_ms: claimedAtMs,
    next_offer_at_ms: nextOfferAtMs,
    claim_count: claimCount,
    already_claimed: alreadyClaimed,
    hidden_for_user: hiddenForUser,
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
    status: normalizedStatus,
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
  nowMs = Date.now(),
  userClaim: OfferClaimStateLike | null = null
) {
  const sdkShape = formatProductForSdk(row, origin, fallbackPackageName, nowMs, userClaim);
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

