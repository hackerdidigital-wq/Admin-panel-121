import { sanitizeText } from './security.ts';

export const STUDIO_EVENT_CATEGORIES = [
  'indian_festival',
  'national_day',
  'international_day',
  'regional_event',
  'seasonal_weather',
  'custom_event',
] as const;

export type StudioEventCategory = (typeof STUDIO_EVENT_CATEGORIES)[number];

export const STUDIO_EVENT_STATUSES = ['draft', 'scheduled', 'active', 'paused', 'ended'] as const;
export type StudioEventStatus = (typeof STUDIO_EVENT_STATUSES)[number];

export const STUDIO_ASSET_TYPES = [
  'background',
  'logo',
  'candy_skin',
  'banner',
  'thumbnail',
  'event_artwork',
] as const;

export type StudioAssetType = (typeof STUDIO_ASSET_TYPES)[number];

export const STUDIO_REVISION_STATUSES = ['draft', 'validated', 'published', 'rolled_back'] as const;
export type StudioRevisionStatus = (typeof STUDIO_REVISION_STATUSES)[number];

export const VALID_ACTION_TYPES = ['PLAY', 'LEVELS', 'RULES', 'URL', 'NONE'] as const;
export type StudioActionType = (typeof VALID_ACTION_TYPES)[number];

const HEX_COLOR_RE = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;
const PLACEHOLDER_HOSTS = new Set([
  'your-domain.com',
  'example.com',
  'www.example.com',
  'placeholder.com',
  'via.placeholder.com',
  'localhost',
  '127.0.0.1',
]);

export const MAX_FCM_BANNER_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_STUDIO_ASSET_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_ASSET_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
] as const;

export const STUDIO_BRAND_IDENTITY = {
  studioName: 'Zytrocore Digital Studio',
  creatorIdentity: 'Digital Hacker',
  gameName: 'Candy Mind Match',
  packageName: 'com.cyberking.candymindmatch',
  aegisNamespace: 'ns_atlas_android_app_a252cf',
  workerBaseUrl: 'https://aegis-enterprise-console.deepakdeepakbamniya92.workers.dev',
  supportEmail: 'support@digitalhacker.com',
  defaultPrimaryHex: '#FF4081',
  defaultAccentHex: '#FFD54F',
} as const;

export interface SpecConflictItem {
  id: string;
  field: string;
  severity: 'critical' | 'warning' | 'info';
  existingCodeValue: string;
  royal200SpecValue: string;
  syncPromptV12Value: string;
  resolutionStatus: 'unverified_conflict' | 'aligned' | 'needs_apk_check';
  verificationGuidance: string;
}

/**
 * Strictly factual comparison across the three authoritative sources in this workspace:
 * 1) Existing backend defaults (`src/lib/packageSync.ts`)
 * 2) Prior uploaded spec (`Candy_Mind_Match_Admin_Integration_Specification.md` — Royal 200)
 * 3) Newly uploaded spec (`ADMIN_PANEL_SYNC_PROMPT__1__5313c755.md` — v1.2.0)
 *
 * Conflicts are intentionally surfaced rather than silently overwritten.
 */
export const CANDY_SPEC_CONFLICTS: SpecConflictItem[] = [
  {
    id: 'firebase_project_id',
    field: 'Firebase Project ID & App ID',
    severity: 'critical',
    existingCodeValue: 'psychic-advantage-nsmzh (663704095886 / ...:51917d3b7fb6839b798ddf)',
    royal200SpecValue: 'candy-mind-match (278005296030 / ...:aa4e2e200de0eb49dc048f)',
    syncPromptV12Value: 'candy-mind-match (278005296030 / ...:aa4e2e200de0eb49dc048f)',
    resolutionStatus: 'unverified_conflict',
    verificationGuidance:
      'Inspect live Play Store APK app/google-services.json or resources.arsc before switching push credentials.',
  },
  {
    id: 'version_and_build',
    field: 'Production Version Name & Build Code',
    severity: 'critical',
    existingCodeValue: 'v1.2.0 (versionCode 11)',
    royal200SpecValue: 'v2.1.0-royal-200 (versionCode 15)',
    syncPromptV12Value: 'v1.2.0 (versionCode 11)',
    resolutionStatus: 'needs_apk_check',
    verificationGuidance:
      'Keep min_supported_version_code <= 11 and force_update = false until Google Play Console confirms the live versionCode.',
  },
  {
    id: 'level_count',
    field: 'Total Bundled Levels',
    severity: 'warning',
    existingCodeValue: 'Not hardcoded in backend',
    royal200SpecValue: '200 handcrafted levels (assets/levels_royal_200.json)',
    syncPromptV12Value: '30 handcrafted levels',
    resolutionStatus: 'needs_apk_check',
    verificationGuidance:
      'Verify which APK track (30-level v1.2.0 vs 200-level Royal 200) is live before editing level-count copy in banners or share messages.',
  },
  {
    id: 'branding_colors_live',
    field: 'Remote Branding Hex & Headline Overrides',
    severity: 'warning',
    existingCodeValue: 'GET /api/v1/sdk/branding implemented & served',
    royal200SpecValue: 'Marked Parsed Only (Unwired on v2.1.0 UI screens)',
    syncPromptV12Value: 'Described as styling Home headline, Play CTA, badge & offer border',
    resolutionStatus: 'needs_apk_check',
    verificationGuidance:
      'Test a harmless badge_text or accent_color change on a real debug/test device before promising instant visual restyling on production builds.',
  },
  {
    id: 'economy_block',
    field: 'Remote Config economy{} Block',
    severity: 'info',
    existingCodeValue: 'Served in GET /api/v1/sdk/remote-config (clamped)',
    royal200SpecValue: 'Documented (hearts, booster prices, coinPackages)',
    syncPromptV12Value: 'Not listed in v1.2.0 schema (booster shop fixed 80/100/75)',
    resolutionStatus: 'aligned',
    verificationGuidance:
      'Safe to include in remote-config JSON; v1.2.0 clients ignore unknown fields while Royal 200 builds consume them.',
  },
  {
    id: 'admob_ids',
    field: 'AdMob Publisher, App, Banner & Interstitial IDs',
    severity: 'info',
    existingCodeValue: 'pub-7063091077618207 (~5069274987, /1182321667, /2422930347)',
    royal200SpecValue: 'Same IDs (rewarded_ad_unit_id empty)',
    syncPromptV12Value: 'Same IDs (rewarded_ad_unit_id empty, show_banner_on_home=false)',
    resolutionStatus: 'aligned',
    verificationGuidance:
      'Never inject Google sample test unit IDs (ca-app-pub-3940256099942544/*) into release configs.',
  },
  {
    id: 'remote_visual_assets',
    field: 'Remote Backgrounds, Logos, Candy Skins & Festivals',
    severity: 'warning',
    existingCodeValue: 'Stored in D1 studio_assets / studio_events (previewable in Admin)',
    royal200SpecValue: 'Category C — Requires new APK (no coil-compose / compiled R.drawable)',
    syncPromptV12Value: 'Not included in v1.2.0 SDK endpoints',
    resolutionStatus: 'needs_apk_check',
    verificationGuidance:
      'Text banners, announcements, 24h offers, links, ads, and flags sync remotely today. Swapping PNG skins/backgrounds inside the game requires a future APK update.',
  },
];

export interface StudioValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function sanitizeStudioHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return fallback;
  return trimmed.toUpperCase();
}

export function validateStrictHttpsUrl(
  raw: unknown,
  options: { allowEmpty?: boolean; rejectPlaceholders?: boolean } = {}
): { ok: boolean; url: string; error?: string } {
  const { allowEmpty = true, rejectPlaceholders = true } = options;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return allowEmpty
      ? { ok: true, url: '' }
      : { ok: false, url: '', error: 'A valid HTTPS URL is required.' };
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('file:') ||
    lower.startsWith('intent:') ||
    lower.startsWith('vbscript:')
  ) {
    return {
      ok: false,
      url: '',
      error: 'Blocked unsafe URL scheme. Only https:// URLs are allowed.',
    };
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !parsed.hostname) {
      return { ok: false, url: '', error: 'URL must start with https:// and include a valid host.' };
    }
    if (rejectPlaceholders && PLACEHOLDER_HOSTS.has(parsed.hostname.toLowerCase())) {
      return {
        ok: false,
        url: '',
        error: `Placeholder host "${parsed.hostname}" is rejected by client security rules.`,
      };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, url: '', error: 'Malformed URL. Provide a complete https:// address.' };
  }
}

export function clampShareRewards(input: {
  reward_coins?: unknown;
  reward_boosters?: unknown;
  cooldown_seconds?: unknown;
  max_rewards_per_day?: unknown;
}): {
  reward_coins: number;
  reward_boosters: number;
  cooldown_seconds: number;
  max_rewards_per_day: number;
} {
  const clamp = (val: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  return {
    reward_coins: clamp(input.reward_coins, 0, 500, 50),
    reward_boosters: clamp(input.reward_boosters, 0, 5, 1),
    cooldown_seconds: clamp(input.cooldown_seconds, 60, 604800, 86400),
    max_rewards_per_day: clamp(input.max_rewards_per_day, 1, 5, 1),
  };
}

export function clampPeriodicAdSeconds(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 180;
  return Math.max(120, Math.min(300, Math.round(n)));
}

export function resolveEventEffectiveStatus(params: {
  status: string;
  schedulingMode: string;
  manualOverride: boolean;
  startsAtMs: number | null;
  endsAtMs: number | null;
  nowMs?: number;
}): StudioEventStatus {
  const nowMs = params.nowMs ?? Date.now();
  const baseStatus = STUDIO_EVENT_STATUSES.includes(params.status as StudioEventStatus)
    ? (params.status as StudioEventStatus)
    : 'draft';

  if (params.manualOverride || params.schedulingMode === 'manual') {
    return baseStatus;
  }
  if (baseStatus === 'draft' || baseStatus === 'paused') {
    return baseStatus;
  }
  if (params.endsAtMs && nowMs > params.endsAtMs) {
    return 'ended';
  }
  if (params.startsAtMs && nowMs < params.startsAtMs) {
    return 'scheduled';
  }
  if (params.startsAtMs && nowMs >= params.startsAtMs && (!params.endsAtMs || nowMs <= params.endsAtMs)) {
    return 'active';
  }
  return baseStatus;
}

export function assetClientSupportForType(assetType: StudioAssetType): string {
  if (assetType === 'banner') {
    return 'fcm_push_only_v12';
  }
  return 'requires_apk_update';
}

export function validateRevisionSnapshot(snapshot: Record<string, unknown>): StudioValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const vg = (snapshot.version_gate && typeof snapshot.version_gate === 'object'
    ? snapshot.version_gate
    : {}) as Record<string, unknown>;
  const ads = (snapshot.ads && typeof snapshot.ads === 'object'
    ? snapshot.ads
    : {}) as Record<string, unknown>;
  const links = (snapshot.links && typeof snapshot.links === 'object'
    ? snapshot.links
    : {}) as Record<string, unknown>;
  const branding = (snapshot.branding && typeof snapshot.branding === 'object'
    ? snapshot.branding
    : {}) as Record<string, unknown>;

  const minCode = Number(vg.min_supported_version_code ?? 1);
  const latestCode = Number(vg.latest_version_code ?? 11);
  if (Number.isFinite(minCode) && minCode > 11) {
    warnings.push(
      `min_supported_version_code (${minCode}) is above v1.2.0 Build 11. Users on Build 11 will be locked out if force_update is enabled.`
    );
  }
  if (Number.isFinite(minCode) && Number.isFinite(latestCode) && minCode > latestCode) {
    errors.push('min_supported_version_code cannot exceed latest_version_code.');
  }

  const storeUrlCheck = validateStrictHttpsUrl(vg.storeUrl ?? links.play_store_url, {
    allowEmpty: true,
    rejectPlaceholders: true,
  });
  if (Boolean(vg.force_update) && !storeUrlCheck.url) {
    errors.push('force_update requires a valid HTTPS Play Store URL.');
  }
  if (!storeUrlCheck.ok) {
    errors.push(`storeUrl: ${storeUrlCheck.error}`);
  }

  const rewardedId = String(ads.rewarded_ad_unit_id || '').trim();
  if (rewardedId.includes('3940256099942544')) {
    errors.push('Sample Google test ad unit ID (ca-app-pub-3940256099942544/*) is forbidden in release config.');
  }
  const bannerId = String(ads.banner_ad_unit_id || '').trim();
  if (bannerId.includes('3940256099942544')) {
    errors.push('Sample Google test banner ID is forbidden in release config.');
  }
  const interId = String(ads.interstitial_ad_unit_id || '').trim();
  if (interId.includes('3940256099942544')) {
    errors.push('Sample Google test interstitial ID is forbidden in release config.');
  }

  const periodicSec = Number(ads.periodic_ad_interval_seconds ?? 180);
  if (Number.isFinite(periodicSec) && (periodicSec < 120 || periodicSec > 300)) {
    warnings.push(`periodic_ad_interval_seconds (${periodicSec}) will be clamped to 120..300 by the app.`);
  }

  for (const key of ['privacy_policy_url', 'terms_url', 'website_url', 'support_url']) {
    const val = links[key];
    if (typeof val === 'string' && val.trim()) {
      const check = validateStrictHttpsUrl(val, { allowEmpty: true, rejectPlaceholders: true });
      if (!check.ok) {
        errors.push(`links.${key}: ${check.error}`);
      }
    }
  }

  if (branding.primary_color && !HEX_COLOR_RE.test(String(branding.primary_color).trim())) {
    warnings.push('branding.primary_color is invalid hex; client falls back to #FF4081.');
  }
  if (branding.accent_color && !HEX_COLOR_RE.test(String(branding.accent_color).trim())) {
    warnings.push('branding.accent_color is invalid hex; client falls back to #FFD54F.');
  }

  return { valid: errors.length === 0, errors, warnings };
}

export interface StudioEventPreset {
  eventUid: string;
  title: string;
  description: string;
  category: StudioEventCategory;
  startsAtIso: string;
  endsAtIso: string;
  themeKey: string;
  primaryColor: string;
  accentColor: string;
  badgeText: string;
  bannerTitle: string;
  bannerMessage: string;
  regionTag: string;
  rewardCoins: number;
  rewardMixers: number;
}

export const STUDIO_EVENT_PRESETS: StudioEventPreset[] = [
  {
    eventUid: 'evt_republic_day_2027',
    title: 'Republic Day Celebration',
    description: 'National Day themed banner, announcements, and daily booster gift pack.',
    category: 'national_day',
    startsAtIso: '2027-01-25T00:00:00.000Z',
    endsAtIso: '2027-01-27T23:59:59.000Z',
    themeKey: 'tricolor_pride',
    primaryColor: '#FF6F00',
    accentColor: '#16A34A',
    badgeText: 'NATIONAL DAY',
    bannerTitle: 'Happy Republic Day',
    bannerMessage: 'Claim a free celebratory booster bundle inside Daily Rewards.',
    regionTag: 'india',
    rewardCoins: 150,
    rewardMixers: 1,
  },
  {
    eventUid: 'evt_holi_2027',
    title: 'Holi Color Cascade',
    description: 'Vibrant Indian festival season banner and rainbow candy theme preset.',
    category: 'indian_festival',
    startsAtIso: '2027-03-21T00:00:00.000Z',
    endsAtIso: '2027-03-24T23:59:59.000Z',
    themeKey: 'holi_colors',
    primaryColor: '#EC4899',
    accentColor: '#FACC15',
    badgeText: 'FESTIVAL',
    bannerTitle: 'Holi Color Cascade',
    bannerMessage: 'Celebrate the festival of colors with bonus moves and mixers.',
    regionTag: 'india',
    rewardCoins: 200,
    rewardMixers: 2,
  },
  {
    eventUid: 'evt_independence_day_2027',
    title: 'Independence Day Special',
    description: '15 August national observance campaign with curated push & inbox notice.',
    category: 'national_day',
    startsAtIso: '2027-08-14T00:00:00.000Z',
    endsAtIso: '2027-08-16T23:59:59.000Z',
    themeKey: 'independence_gold',
    primaryColor: '#EA580C',
    accentColor: '#15803D',
    badgeText: '15 AUGUST',
    bannerTitle: 'Happy Independence Day',
    bannerMessage: 'Play special freedom weekend challenges and collect 3-star bonuses.',
    regionTag: 'india',
    rewardCoins: 150,
    rewardMixers: 1,
  },
  {
    eventUid: 'evt_diwali_2027',
    title: 'Diwali Sweet Lights',
    description: 'Flagship Diwali celebration preset for banners, offers, and notifications.',
    category: 'indian_festival',
    startsAtIso: '2027-10-28T00:00:00.000Z',
    endsAtIso: '2027-11-02T23:59:59.000Z',
    themeKey: 'diwali_gold',
    primaryColor: '#D97706',
    accentColor: '#FDE047',
    badgeText: 'DIWALI LIVE',
    bannerTitle: 'Diwali Sweet Lights',
    bannerMessage: 'Light up the board and claim your festive 24H booster kit.',
    regionTag: 'india',
    rewardCoins: 250,
    rewardMixers: 2,
  },
  {
    eventUid: 'evt_world_environment_day',
    title: 'World Environment Day',
    description: 'International observance preset highlighting clean play and fresh green accents.',
    category: 'international_day',
    startsAtIso: '2027-06-05T00:00:00.000Z',
    endsAtIso: '2027-06-06T23:59:59.000Z',
    themeKey: 'eco_fresh',
    primaryColor: '#059669',
    accentColor: '#34D399',
    badgeText: 'GLOBAL DAY',
    bannerTitle: 'World Environment Day',
    bannerMessage: 'Relax with fresh green candy combos and daily rewards.',
    regionTag: 'global',
    rewardCoins: 75,
    rewardMixers: 1,
  },
  {
    eventUid: 'evt_onam_pongal_regional',
    title: 'Pongal & Harvest Festival',
    description: 'Regional South India harvest celebration preset with customizable state targeting.',
    category: 'regional_event',
    startsAtIso: '2027-01-13T00:00:00.000Z',
    endsAtIso: '2027-01-16T23:59:59.000Z',
    themeKey: 'harvest_amber',
    primaryColor: '#CA8A04',
    accentColor: '#FDE68A',
    badgeText: 'REGIONAL',
    bannerTitle: 'Happy Pongal',
    bannerMessage: 'Celebrate the harvest season with a special 24H sweet offer.',
    regionTag: 'south_india',
    rewardCoins: 120,
    rewardMixers: 1,
  },
  {
    eventUid: 'evt_monsoon_splash_2027',
    title: 'Monsoon Splash Season',
    description: 'Seasonal rain-themed palette preset (Summer / Monsoon / Winter / Spring / Autumn).',
    category: 'seasonal_weather',
    startsAtIso: '2027-07-01T00:00:00.000Z',
    endsAtIso: '2027-08-31T23:59:59.000Z',
    themeKey: 'monsoon_teal',
    primaryColor: '#0284C7',
    accentColor: '#38BDF8',
    badgeText: 'MONSOON',
    bannerTitle: 'Monsoon Splash Season',
    bannerMessage: 'Enjoy cozy rainy-day match-3 puzzles and booster packs.',
    regionTag: 'global',
    rewardCoins: 100,
    rewardMixers: 1,
  },
  {
    eventUid: 'evt_winter_wonderland_2027',
    title: 'Winter Wonderland Season',
    description: 'Winter seasonal theme preset matching frosty candy artwork for future APK themes.',
    category: 'seasonal_weather',
    startsAtIso: '2027-12-01T00:00:00.000Z',
    endsAtIso: '2027-12-31T23:59:59.000Z',
    themeKey: 'winter_frost',
    primaryColor: '#2563EB',
    accentColor: '#93C5FD',
    badgeText: 'WINTER',
    bannerTitle: 'Winter Wonderland',
    bannerMessage: 'Warm up with 3-star winter puzzle runs and daily streak gifts.',
    regionTag: 'global',
    rewardCoins: 100,
    rewardMixers: 1,
  },
];

export function computeConfigDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): Array<{ path: string; before: unknown; after: unknown }> {
  const diffs: Array<{ path: string; before: unknown; after: unknown }> = [];
  const walk = (a: unknown, b: unknown, prefix: string) => {
    if (Object.is(a, b)) return;
    if (
      a &&
      b &&
      typeof a === 'object' &&
      typeof b === 'object' &&
      !Array.isArray(a) &&
      !Array.isArray(b)
    ) {
      const aRec = a as Record<string, unknown>;
      const bRec = b as Record<string, unknown>;
      const keys = new Set([...Object.keys(aRec), ...Object.keys(bRec)]);
      for (const k of keys) {
        walk(aRec[k], bRec[k], prefix ? `${prefix}.${k}` : k);
      }
      return;
    }
    const aStr = JSON.stringify(a);
    const bStr = JSON.stringify(b);
    if (aStr !== bStr) {
      diffs.push({ path: sanitizeText(prefix, 120), before: a ?? null, after: b ?? null });
    }
  };
  walk(before, after, '');
  return diffs.slice(0, 120);
}
