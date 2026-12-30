import type { SafeExtractedFile, SourceFileCategory } from './sourceArchive.ts';

export interface CitationEvidence {
  path: string;
  line: number;
  symbol: string;
  snippet: string;
}

export type FeatureStatus = 'enabled' | 'disabled' | 'hardcoded' | 'configurable';
export type HonestyStatus =
  | 'connected_verified'
  | 'backend_ready_app_update_needed'
  | 'proposal_only_not_wired';

export type TargetSystem =
  | 'announcements'
  | 'products'
  | 'daily_rewards'
  | 'flags'
  | 'branding'
  | 'push'
  | 'collection'
  | 'module';

export interface DetectedFeature {
  featureKey: string;
  category:
    | 'screen_ui'
    | 'control_setting'
    | 'currency_reward'
    | 'progression'
    | 'profile_vip_rank'
    | 'shop_offer'
    | 'event_banner'
    | 'asset'
    | 'api_backend'
    | 'database'
    | 'monetization';
  title: string;
  description: string;
  status: FeatureStatus;
  confidence: number; // 0-100
  evidence: CitationEvidence[];
  existingApiMatch: string;
  missingApiSpec: string;
  controlType: string;
}

export interface GeneratedControlProposal {
  featureKey: string;
  title: string;
  category: string;
  controlType: string;
  honestyStatus: HonestyStatus;
  targetSystem: TargetSystem;
  description: string;
  uiSchema: {
    fields: Array<{ key: string; label: string; type: 'text' | 'number' | 'boolean' | 'json' | 'date'; defaultValue?: unknown }>;
    collectionSlug?: string;
    collectionName?: string;
  };
  integrationBundle: {
    sqlMigration: string;
    workerRouteSnippet: string;
    androidKotlinSnippet: string;
    verificationNote: string;
  };
}

export interface DeterministicIndexResult {
  platform: 'android' | 'web' | 'flutter' | 'unity' | 'backend' | 'unknown';
  packageName: string;
  versionName: string;
  versionCode: number | null;
  dependencies: string[];
  permissions: string[];
  admobIds: string[];
  firebaseProjectIds: string[];
  discoveredEndpoints: Array<{ method: string; path: string; file: string; line: number }>;
  discoveredUrls: Array<{ url: string; file: string; line: number }>;
  screens: Array<{ name: string; kind: string; file: string; line: number }>;
  assetsSummary: { images: number; fonts: number; animations: number; totalFiles: number; textFiles: number };
  categoryCounts: Record<string, number>;
  features: DetectedFeature[];
  controlProposals: GeneratedControlProposal[];
  integrationAudit: {
    existingApisMatched: string[];
    missingApis: string[];
    reusableAegisSystems: string[];
    backendNotes: string[];
  };
  compactDigest: string;
}

export interface SnapshotDiffResult {
  addedFilesCount: number;
  modifiedFilesCount: number;
  removedFilesCount: number;
  addedFiles: string[];
  modifiedFiles: string[];
  removedFiles: string[];
  addedFeatures: Array<{ featureKey: string; title: string; category: string }>;
  modifiedFeatures: Array<{ featureKey: string; title: string; beforeStatus: string; afterStatus: string }>;
  removedFeatures: Array<{ featureKey: string; title: string; category: string }>;
  apiChanges: Array<{ change: 'added' | 'removed'; endpoint: string }>;
  breakingWarnings: Array<{ severity: 'high' | 'medium'; message: string }>;
  controlsToUpdate: Array<{ title: string; featureKey: string; reason: string }>;
}

const KNOWN_AEGIS_ENDPOINTS = [
  '/api/v1/sdk/remote-config',
  '/api/v1/sdk/config',
  '/api/v1/sdk/store',
  '/api/v1/sdk/offers',
  '/api/v1/sdk/store/offers',
  '/api/v1/sdk/announcements',
  '/api/v1/sdk/heartbeat',
  '/api/v1/sdk/users/sync',
  '/api/v1/sdk/events',
  '/api/v1/sdk/data',
  '/api/v1/sdk/bootstrap',
  '/api/v1/errors/report',
];

function findLineNumber(text: string, index: number): number {
  if (index <= 0) return 1;
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function getLineSnippet(text: string, lineNum: number): string {
  const lines = text.split(/\r?\n/);
  const raw = lines[Math.max(0, lineNum - 1)] || '';
  return raw.trim().slice(0, 140);
}

interface FeatureRule {
  featureKey: string;
  category: DetectedFeature['category'];
  title: string;
  description: string;
  pattern: RegExp;
  controlType: string;
  targetSystem: TargetSystem;
  existingApiMatch: string;
  missingApiSpec: string;
  honestyIfConfigured: HonestyStatus;
  fields: GeneratedControlProposal['uiSchema']['fields'];
  collectionSlug?: string;
}

const FEATURE_RULES: FeatureRule[] = [
  {
    featureKey: 'home_banner',
    category: 'event_banner',
    title: 'Home Banner & Live Promo',
    description: 'Home screen promotional banners, hero cards, or live announcement strips detected in UI code.',
    pattern: /\b(HomeBanner|BannerCard|PromoBanner|LiveBanner|hero_banner|banner_container|showBanner)\b/i,
    controlType: 'banner_manager',
    targetSystem: 'announcements',
    existingApiMatch: '/api/v1/sdk/remote-config (banner/banners) & /api/v1/sdk/announcements',
    missingApiSpec: '',
    honestyIfConfigured: 'connected_verified',
    fields: [
      { key: 'title', label: 'Banner Title', type: 'text' },
      { key: 'message', label: 'Banner Message', type: 'text' },
      { key: 'cta_label', label: 'CTA Button Label', type: 'text' },
      { key: 'image_url', label: 'Image URL (HTTPS)', type: 'text' },
      { key: 'enabled', label: 'Active', type: 'boolean', defaultValue: true },
    ],
  },
  {
    featureKey: 'events_seasonal',
    category: 'event_banner',
    title: 'Events & Seasonal Campaigns',
    description: 'Time-limited events, festival campaigns, or scheduled event views detected.',
    pattern: /\b(EventManager|SeasonalEvent|FestivalEvent|EventScreen|event_banner|MakarSankranti|RepublicDay|DiwaliEvent|LiveEvent)\b/i,
    controlType: 'event_manager',
    targetSystem: 'collection',
    collectionSlug: 'events',
    existingApiMatch: '/api/v1/sdk/data/events',
    missingApiSpec: 'Add GET /api/v1/sdk/data/events polling in app if not yet wired',
    honestyIfConfigured: 'backend_ready_app_update_needed',
    fields: [
      { key: 'event_title', label: 'Event Title', type: 'text' },
      { key: 'event_theme', label: 'Theme / Festival Key', type: 'text' },
      { key: 'starts_at', label: 'Start Date (ISO)', type: 'date' },
      { key: 'ends_at', label: 'End Date (ISO)', type: 'date' },
      { key: 'reward_coins', label: 'Bonus Coins', type: 'number', defaultValue: 100 },
      { key: 'active', label: 'Enabled', type: 'boolean', defaultValue: true },
    ],
  },
  {
    featureKey: 'announcements_inbox',
    category: 'event_banner',
    title: 'In-App Announcements & Alerts',
    description: 'Announcement feed, inbox dialogs, or server alert displays found in source.',
    pattern: /\b(Announcement|InboxScreen|NoticeDialog|announcements_list|fetchAnnouncements)\b/i,
    controlType: 'announcement_manager',
    targetSystem: 'announcements',
    existingApiMatch: '/api/v1/sdk/announcements',
    missingApiSpec: '',
    honestyIfConfigured: 'connected_verified',
    fields: [
      { key: 'title', label: 'Title', type: 'text' },
      { key: 'body', label: 'Body', type: 'text' },
      { key: 'priority', label: 'Priority', type: 'number', defaultValue: 1 },
    ],
  },
  {
    featureKey: 'vip_badges',
    category: 'profile_vip_rank',
    title: 'VIP Badges & Tiers',
    description: 'VIP membership tiers, badges, or crown/premium profile indicators detected.',
    pattern: /\b(VipBadge|VipTier|vip_badge|vipLevel|VIP_PASS|PremiumBadge|isVip)\b/i,
    controlType: 'vip_manager',
    targetSystem: 'collection',
    collectionSlug: 'vip_tiers',
    existingApiMatch: '/api/v1/sdk/data/vip_tiers',
    missingApiSpec: 'Bind app profile badge lookup to /api/v1/sdk/data/vip_tiers',
    honestyIfConfigured: 'backend_ready_app_update_needed',
    fields: [
      { key: 'tier_name', label: 'Tier Name', type: 'text' },
      { key: 'min_xp', label: 'Required XP', type: 'number', defaultValue: 0 },
      { key: 'badge_label', label: 'Badge Label', type: 'text' },
      { key: 'coin_multiplier', label: 'Coin Multiplier', type: 'number', defaultValue: 1 },
      { key: 'enabled', label: 'Active', type: 'boolean', defaultValue: true },
    ],
  },
  {
    featureKey: 'player_rankings',
    category: 'profile_vip_rank',
    title: 'Player Rankings & Leaderboard',
    description: 'Leaderboard, XP progression, rank tiers, or high-score tables detected.',
    pattern: /\b(Leaderboard|PlayerRank|RankTier|XpSystem|leaderboard_list|highScore|rankingScore)\b/i,
    controlType: 'ranking_manager',
    targetSystem: 'collection',
    collectionSlug: 'rankings',
    existingApiMatch: '/api/v1/sdk/data/rankings',
    missingApiSpec: 'Submit verified player scores to /api/v1/sdk/data/rankings',
    honestyIfConfigured: 'backend_ready_app_update_needed',
    fields: [
      { key: 'rank_name', label: 'Rank Title', type: 'text' },
      { key: 'min_score', label: 'Minimum Score / XP', type: 'number', defaultValue: 0 },
      { key: 'season_reward_coins', label: 'Season Reward Coins', type: 'number', defaultValue: 50 },
    ],
  },
  {
    featureKey: 'coins_rewards',
    category: 'currency_reward',
    title: 'Coins, Hearts & Daily Rewards',
    description: 'Virtual currency balances, hearts/lives, daily login bonuses, or reward multipliers detected.',
    pattern: /\b(DailyReward|DailyBonus|coinBalance|heartCount|livesCount|rewardCoins|streakBonus|2xReward)\b/i,
    controlType: 'reward_manager',
    targetSystem: 'daily_rewards',
    existingApiMatch: '/api/v1/sdk/remote-config (daily_rewards) & /api/v1/sdk/store',
    missingApiSpec: '',
    honestyIfConfigured: 'connected_verified',
    fields: [
      { key: 'daily_bonus_enabled', label: 'Daily Bonus Enabled', type: 'boolean', defaultValue: true },
      { key: '2x_ad_multiplier_enabled', label: '2x Ad Multiplier', type: 'boolean', defaultValue: true },
      { key: 'reset_timezone', label: 'Reset Timezone', type: 'text', defaultValue: 'UTC' },
    ],
  },
  {
    featureKey: 'shop_offers',
    category: 'shop_offer',
    title: 'Shop, Boosters, Gifts & Offers',
    description: 'In-app store screens, flash offers, booster bundles, or gift packs detected.',
    pattern: /\b(ShopScreen|StoreScreen|FlashOffer|BoosterPack|ColorBomb|CrystalSmash|CandyMixer|giftPack|offer_card)\b/i,
    controlType: 'shop_config',
    targetSystem: 'products',
    existingApiMatch: '/api/v1/sdk/store & /api/v1/sdk/store/offers/:offerId/claim',
    missingApiSpec: '',
    honestyIfConfigured: 'connected_verified',
    fields: [
      { key: 'name', label: 'Offer Name', type: 'text' },
      { key: 'bonus_coins', label: 'Bonus Coins', type: 'number', defaultValue: 100 },
      { key: 'cooldown_seconds', label: 'Cooldown (seconds)', type: 'number', defaultValue: 21600 },
      { key: 'post_claim_hide', label: 'Hide After Claim', type: 'boolean', defaultValue: true },
    ],
  },
  {
    featureKey: 'levels_progression',
    category: 'progression',
    title: 'Levels & Progression System',
    description: 'Game level maps, stage unlocks, or chapter progression logic detected.',
    pattern: /\b(LevelManager|LevelMap|LevelConfig|unlockLevel|totalLevels|currentLevel|StageScreen)\b/i,
    controlType: 'progression_config',
    targetSystem: 'collection',
    collectionSlug: 'levels_config',
    existingApiMatch: '/api/v1/sdk/data/levels_config',
    missingApiSpec: 'Replace hardcoded level constants with /api/v1/sdk/data/levels_config',
    honestyIfConfigured: 'proposal_only_not_wired',
    fields: [
      { key: 'level_number', label: 'Level #', type: 'number', defaultValue: 1 },
      { key: 'target_score', label: 'Target Score', type: 'number', defaultValue: 1000 },
      { key: 'move_limit', label: 'Move Limit', type: 'number', defaultValue: 25 },
      { key: 'reward_coins', label: 'Completion Coins', type: 'number', defaultValue: 50 },
    ],
  },
  {
    featureKey: 'admob_monetization',
    category: 'monetization',
    title: 'AdMob Monetization & Placements',
    description: 'Google Mobile Ads SDK integration (banner, interstitial, or rewarded ads) detected.',
    pattern: /\b(MobileAds|AdView|InterstitialAd|RewardedAd|ca-app-pub-\d+)\b/i,
    controlType: 'ads_manager',
    targetSystem: 'flags',
    existingApiMatch: '/api/v1/sdk/remote-config (ads)',
    missingApiSpec: '',
    honestyIfConfigured: 'connected_verified',
    fields: [
      { key: 'ads_enabled', label: 'Ads Enabled', type: 'boolean', defaultValue: true },
      { key: 'banner_ads_enabled', label: 'Banner Ads', type: 'boolean', defaultValue: true },
      { key: 'interstitial_ads_enabled', label: 'Interstitial Ads', type: 'boolean', defaultValue: true },
    ],
  },
  {
    featureKey: 'push_notifications',
    category: 'api_backend',
    title: 'Firebase Push Notifications (FCM)',
    description: 'Firebase Cloud Messaging service or topic subscription found in source.',
    pattern: /\b(FirebaseMessaging|FirebaseMessagingService|onMessageReceived|subscribeToTopic|fcm_token)\b/i,
    controlType: 'push_manager',
    targetSystem: 'push',
    existingApiMatch: '/api/v1/sdk/heartbeat (fcm_token_sync)',
    missingApiSpec: '',
    honestyIfConfigured: 'connected_verified',
    fields: [
      { key: 'title', label: 'Notification Title', type: 'text' },
      { key: 'body', label: 'Message Body', type: 'text' },
      { key: 'topic', label: 'Target Topic', type: 'text', defaultValue: 'all_users' },
    ],
  },
  {
    featureKey: 'shayari_content_feed',
    category: 'screen_ui',
    title: 'Shayari / Quotes Content Feed',
    description: 'Poetry, shayari, status, or categorized reading feed detected in source.',
    pattern: /\b(Shayari|Poetry|QuoteCard|StatusFeed|shayari_list|ShayariCategory|favoriteShayari)\b/i,
    controlType: 'content_manager',
    targetSystem: 'collection',
    collectionSlug: 'shayari_entries',
    existingApiMatch: '/api/v1/sdk/data/shayari_entries',
    missingApiSpec: 'Connect app feed screen to /api/v1/sdk/data/shayari_entries',
    honestyIfConfigured: 'backend_ready_app_update_needed',
    fields: [
      { key: 'category', label: 'Category', type: 'text' },
      { key: 'content', label: 'Shayari / Quote Text', type: 'text' },
      { key: 'language', label: 'Language', type: 'text', defaultValue: 'hi' },
      { key: 'featured', label: 'Featured', type: 'boolean', defaultValue: false },
    ],
  },
  {
    featureKey: 'remote_settings_flags',
    category: 'control_setting',
    title: 'Remote Settings & Feature Flags',
    description: 'Remote config fetching, share rewards, sound/haptic toggles, or feature flag gates detected.',
    pattern: /\b(RemoteConfig|feature_flags|share_reward_enabled|AegisClient|force_update|min_supported_version)\b/i,
    controlType: 'remote_settings',
    targetSystem: 'flags',
    existingApiMatch: '/api/v1/sdk/remote-config',
    missingApiSpec: '',
    honestyIfConfigured: 'connected_verified',
    fields: [
      { key: 'flag_key', label: 'Flag Key', type: 'text' },
      { key: 'enabled', label: 'Enabled', type: 'boolean', defaultValue: true },
    ],
  },
];

function buildIntegrationBundle(rule: FeatureRule, packageName: string): GeneratedControlProposal['integrationBundle'] {
  const safePkg = packageName || 'com.example.app';
  const slug = rule.collectionSlug || rule.featureKey;
  const sqlMigration = rule.targetSystem === 'collection'
    ? `-- Optional standalone migration for ${safePkg} (${rule.title})\n-- Note: Aegis automatically stores isolated collections in app_collections/app_records without altering core tables.\nCREATE TABLE IF NOT EXISTS custom_${slug.replace(/[^a-z0-9_]/gi, '_')} (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  app_id INTEGER NOT NULL,\n  data_json TEXT NOT NULL DEFAULT '{}',\n  is_active INTEGER NOT NULL DEFAULT 1,\n  updated_at INTEGER NOT NULL\n);`
    : `-- Reuses existing Aegis table for target system: ${rule.targetSystem}\n-- No additional database migration required.`;

  const workerRouteSnippet =
    rule.targetSystem === 'collection'
      ? `// Automatically served once collection "${slug}" is approved:\n// GET  /api/v1/sdk/data/${slug}?package_name=${safePkg}\n// Admin: GET/POST /api/apps/:id/collections/${slug}/records`
      : `// Reuses existing live route: ${rule.existingApiMatch || '/api/v1/sdk/remote-config'}`;

  const androidKotlinSnippet =
    rule.targetSystem === 'collection'
      ? `// Android integration snippet (${safePkg})\n// Add to your Retrofit/OkHttp client after deploying:\n@GET("/api/v1/sdk/data/${slug}")\nsuspend fun fetch${toPascal(slug)}(\n  @Query("package_name") packageName: String = "${safePkg}"\n): Response<AegisCollectionResponse>`
      : `// Sync via existing Aegis remote endpoint:\n// ${rule.existingApiMatch || '/api/v1/sdk/remote-config'}`;

  return {
    sqlMigration,
    workerRouteSnippet,
    androidKotlinSnippet,
    verificationNote:
      rule.honestyIfConfigured === 'connected_verified'
        ? 'Reuses existing Aegis endpoint. Confirm in app network logs before production rollout.'
        : 'Requires app-side Retrofit/OkHttp wiring and APK update before live players receive changes.',
  };
}

function toPascal(slug: string): string {
  return slug
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join('');
}

export function extractFileSymbols(file: SafeExtractedFile): Record<string, unknown> {
  if (!file.isText || !file.contentText) return {};
  const text = file.contentText;
  const composables: string[] = [];
  const classes: string[] = [];
  const endpoints: string[] = [];

  for (const m of text.matchAll(/@Composable\s+(?:private\s+|internal\s+)?fun\s+([A-Z][A-Za-z0-9_]*)/g)) {
    if (composables.length < 30 && !composables.includes(m[1])) composables.push(m[1]);
  }
  for (const m of text.matchAll(/\b(?:class|object|interface)\s+([A-Z][A-Za-z0-9_]*)/g)) {
    if (classes.length < 30 && !classes.includes(m[1])) classes.push(m[1]);
  }
  for (const m of text.matchAll(/@(GET|POST|PUT|PATCH|DELETE)\(\s*["']([^"']+)["']\s*\)/g)) {
    if (endpoints.length < 25) endpoints.push(`${m[1]} ${m[2]}`);
  }
  for (const m of text.matchAll(/["'](\/api\/v1\/[A-Za-z0-9_/{}/:.-]+)["']/g)) {
    if (endpoints.length < 25 && !endpoints.includes(m[1])) endpoints.push(`GET ${m[1]}`);
  }

  return { composables, classes, endpoints };
}

export function runDeterministicSourceIndex(files: SafeExtractedFile[]): DeterministicIndexResult {
  let platform: DeterministicIndexResult['platform'] = 'unknown';
  let packageName = '';
  let versionName = '';
  let versionCode: number | null = null;
  const deps = new Set<string>();
  const perms = new Set<string>();
  const admobIds = new Set<string>();
  const firebaseIds = new Set<string>();
  const endpoints: DeterministicIndexResult['discoveredEndpoints'] = [];
  const endpointSeen = new Set<string>();
  const urls: DeterministicIndexResult['discoveredUrls'] = [];
  const urlSeen = new Set<string>();
  const screens: DeterministicIndexResult['screens'] = [];
  const screenSeen = new Set<string>();
  const categoryCounts: Record<string, number> = {};
  const assetsSummary = { images: 0, fonts: 0, animations: 0, totalFiles: files.length, textFiles: 0 };

  let hasAndroidManifest = false;
  let hasFlutter = false;
  let hasWeb = false;
  let hasUnity = false;
  let hasBackend = false;

  for (const f of files) {
    categoryCounts[f.category] = (categoryCounts[f.category] || 0) + 1;
    if (f.isText) assetsSummary.textFiles += 1;
    if (f.category === 'asset_image') assetsSummary.images += 1;
    if (f.category === 'asset_font') assetsSummary.fonts += 1;
    if (f.category === 'asset_animation') assetsSummary.animations += 1;
    if (f.category === 'android_manifest') hasAndroidManifest = true;
    if (f.relativePath.toLowerCase().endsWith('pubspec.yaml')) hasFlutter = true;
    if (f.relativePath.toLowerCase().endsWith('.unity') || f.relativePath.toLowerCase().endsWith('.cs')) hasUnity = true;
    if (f.category === 'backend_api' && /\.(ts|js|py)$/.test(f.relativePath)) hasBackend = true;
    if (f.relativePath.toLowerCase().endsWith('package.json')) hasWeb = true;

    if (!f.isText || !f.contentText) continue;
    const text = f.contentText;

    // Android manifest parsing
    if (f.category === 'android_manifest') {
      if (!packageName) {
        const pm = text.match(/package\s*=\s*["']([a-zA-Z0-9._]+)["']/);
        if (pm) packageName = pm[1].toLowerCase();
      }
      for (const m of text.matchAll(/<uses-permission[^>]*android:name\s*=\s*["']([^"']+)["']/g)) {
        perms.add(m[1]);
      }
      for (const m of text.matchAll(/<activity[^>]*android:name\s*=\s*["']([^"']+)["']/g)) {
        const actName = m[1].split('.').pop() || m[1];
        if (!screenSeen.has(actName)) {
          screenSeen.add(actName);
          screens.push({ name: actName, kind: 'activity', file: f.relativePath, line: findLineNumber(text, m.index ?? 0) });
        }
      }
    }

    // Gradle parsing
    if (f.category === 'gradle') {
      const appIdMatch = text.match(/applicationId\s*(?:=|\s)\s*["']([a-zA-Z0-9._]+)["']/);
      if (appIdMatch) packageName = appIdMatch[1].toLowerCase();
      if (!packageName) {
        const nsMatch = text.match(/namespace\s*(?:=|\s)\s*["']([a-zA-Z0-9._]+)["']/);
        if (nsMatch) packageName = nsMatch[1].toLowerCase();
      }
      const verNameMatch = text.match(/versionName\s*(?:=|\s)\s*["']([^"']+)["']/);
      if (verNameMatch && !versionName) versionName = verNameMatch[1];
      const verCodeMatch = text.match(/versionCode\s*(?:=|\s)\s*(\d+)/);
      if (verCodeMatch && versionCode === null) versionCode = Number(verCodeMatch[1]);
      for (const m of text.matchAll(/(?:implementation|api|ksp|kapt)\s*\(?\s*["']([^"':]+:[^"':]+(?::[^"']+)?)["']\s*\)?/g)) {
        if (deps.size < 80) deps.add(m[1]);
      }
    }

    // google-services.json
    if (f.relativePath.toLowerCase().endsWith('google-services.json')) {
      const proj = text.match(/"project_id"\s*:\s*"([^"]+)"/);
      if (proj) firebaseIds.add(proj[1]);
      const pkg = text.match(/"package_name"\s*:\s*"([^"]+)"/);
      if (pkg && !packageName) packageName = pkg[1].toLowerCase();
    }

    // AdMob IDs
    for (const m of text.matchAll(/ca-app-pub-\d{16}[~/]\d{10}/g)) {
      admobIds.add(m[0]);
    }

    // Screens & Composables
    if (f.category === 'kotlin' || f.category === 'compose_ui' || f.category === 'java') {
      for (const m of text.matchAll(/@Composable\s+(?:private\s+|internal\s+)?fun\s+([A-Z][A-Za-z0-9_]*(?:Screen|Dialog|Banner|Card|Sheet|Bar|Popup|Panel|View))/g)) {
        if (!screenSeen.has(m[1]) && screens.length < 100) {
          screenSeen.add(m[1]);
          screens.push({ name: m[1], kind: 'composable', file: f.relativePath, line: findLineNumber(text, m.index ?? 0) });
        }
      }
      for (const m of text.matchAll(/\bclass\s+([A-Z][A-Za-z0-9_]*(?:Activity|Fragment))\b/g)) {
        if (!screenSeen.has(m[1]) && screens.length < 100) {
          screenSeen.add(m[1]);
          screens.push({ name: m[1], kind: 'activity_or_fragment', file: f.relativePath, line: findLineNumber(text, m.index ?? 0) });
        }
      }
    }

    // Retrofit / API endpoints & URLs
    for (const m of text.matchAll(/@(GET|POST|PUT|PATCH|DELETE)\(\s*["']([^"']+)["']\s*\)/g)) {
      const key = `${m[1]} ${m[2]}`;
      if (!endpointSeen.has(key) && endpoints.length < 100) {
        endpointSeen.add(key);
        endpoints.push({ method: m[1], path: m[2], file: f.relativePath, line: findLineNumber(text, m.index ?? 0) });
      }
    }
    for (const m of text.matchAll(/["'](\/api\/v1\/[A-Za-z0-9_/{}:.-]+)["']/g)) {
      const key = `API ${m[1]}`;
      if (!endpointSeen.has(key) && endpoints.length < 100) {
        endpointSeen.add(key);
        endpoints.push({ method: 'GET/POST', path: m[1], file: f.relativePath, line: findLineNumber(text, m.index ?? 0) });
      }
    }
    for (const m of text.matchAll(/https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*)?/g)) {
      const url = m[0].replace(/["')\]>,;]+$/, '');
      if (!urlSeen.has(url) && urls.length < 60 && !url.includes('schemas.android.com') && !url.includes('www.w3.org')) {
        urlSeen.add(url);
        urls.push({ url, file: f.relativePath, line: findLineNumber(text, m.index ?? 0) });
      }
    }
  }

  if (hasAndroidManifest || (categoryCounts.gradle ?? 0) > 0) platform = 'android';
  else if (hasFlutter) platform = 'flutter';
  else if (hasUnity) platform = 'unity';
  else if (hasWeb) platform = hasBackend ? 'backend' : 'web';

  // Run rule-based feature inventory with verified citations
  const features: DetectedFeature[] = [];
  const controlProposals: GeneratedControlProposal[] = [];
  const matchedApis = new Set<string>();
  const missingApis = new Set<string>();
  const reusableSystems = new Set<string>();

  for (const rule of FEATURE_RULES) {
    const evidence: CitationEvidence[] = [];
    let hasRemoteConfigRef = false;
    let hasDisabledHint = false;

    for (const f of files) {
      if (!f.isText || !f.contentText) continue;
      if (f.category === 'asset_image' || f.category === 'asset_font') continue;
      const m = f.contentText.match(rule.pattern);
      if (m && m.index !== undefined) {
        const line = findLineNumber(f.contentText, m.index);
        evidence.push({
          path: f.relativePath,
          line,
          symbol: m[0],
          snippet: getLineSnippet(f.contentText, line),
        });
        if (/remote[-_]?config|AegisClient|\/api\/v1\/sdk\//i.test(f.contentText)) {
          hasRemoteConfigRef = true;
        }
        if (/(enabled\s*=\s*false|isEnabled\s*=\s*false|TODO|disabled)/i.test(getLineSnippet(f.contentText, line))) {
          hasDisabledHint = true;
        }
        if (evidence.length >= 6) break;
      }
    }

    if (evidence.length === 0) continue;

    const status: FeatureStatus = hasDisabledHint
      ? 'disabled'
      : hasRemoteConfigRef
        ? 'configurable'
        : rule.category === 'monetization' || rule.category === 'api_backend'
          ? 'enabled'
          : 'hardcoded';

    features.push({
      featureKey: rule.featureKey,
      category: rule.category,
      title: rule.title,
      description: rule.description,
      status,
      confidence: Math.min(98, 68 + evidence.length * 6),
      evidence,
      existingApiMatch: rule.existingApiMatch,
      missingApiSpec: hasRemoteConfigRef ? '' : rule.missingApiSpec,
      controlType: rule.controlType,
    });

    if (rule.existingApiMatch) reusableSystems.add(rule.targetSystem);
    if (rule.missingApiSpec && !hasRemoteConfigRef) missingApis.add(rule.missingApiSpec);

    // Check honest control wiring status
    const usesExistingAegis = endpoints.some((ep) =>
      KNOWN_AEGIS_ENDPOINTS.some((known) => ep.path.startsWith(known))
    );
    const honestyStatus: HonestyStatus =
      hasRemoteConfigRef && rule.honestyIfConfigured === 'connected_verified' && usesExistingAegis
        ? 'connected_verified'
        : rule.targetSystem === 'collection' || rule.honestyIfConfigured === 'backend_ready_app_update_needed'
          ? 'backend_ready_app_update_needed'
          : rule.honestyIfConfigured;

    controlProposals.push({
      featureKey: rule.featureKey,
      title: rule.title,
      category: rule.category,
      controlType: rule.controlType,
      honestyStatus,
      targetSystem: rule.targetSystem,
      description: `${rule.description} Verified across ${evidence.length} source reference(s).`,
      uiSchema: {
        fields: rule.fields,
        collectionSlug: rule.collectionSlug,
        collectionName: rule.collectionSlug ? rule.title : undefined,
      },
      integrationBundle: buildIntegrationBundle(rule, packageName),
    });
  }

  for (const ep of endpoints) {
    if (KNOWN_AEGIS_ENDPOINTS.some((k) => ep.path.startsWith(k))) {
      matchedApis.add(`${ep.method} ${ep.path}`);
    } else if (ep.path.startsWith('/api/')) {
      missingApis.add(`External or custom API detected: ${ep.method} ${ep.path} (${ep.file}:${ep.line})`);
    }
  }

  const compactDigest = [
    `Platform: ${platform}`,
    `Package: ${packageName || '(not detected)'}`,
    `Version: ${versionName || '?'} (code ${versionCode ?? '?'})`,
    `Files: ${files.length} total (${assetsSummary.textFiles} text, ${assetsSummary.images} images, ${assetsSummary.fonts} fonts, ${assetsSummary.animations} animations)`,
    `Screens (${screens.length}): ${screens.slice(0, 25).map((s) => `${s.name} [${s.file}:${s.line}]`).join(', ')}`,
    `Dependencies (${deps.size}): ${Array.from(deps).slice(0, 30).join(', ')}`,
    `Permissions (${perms.size}): ${Array.from(perms).slice(0, 20).join(', ')}`,
    `Detected Endpoints (${endpoints.length}): ${endpoints.slice(0, 25).map((e) => `${e.method} ${e.path} [${e.file}:${e.line}]`).join('; ')}`,
    `AdMob IDs: ${Array.from(admobIds).join(', ') || 'none'}`,
    `Firebase Project IDs: ${Array.from(firebaseIds).join(', ') || 'none'}`,
    `Static Features (${features.length}): ${features.map((ft) => `${ft.title} (${ft.status}, ${ft.evidence.map((e) => `${e.path}:${e.line}`).join(',')})`).join(' | ')}`,
  ].join('\n');

  return {
    platform,
    packageName,
    versionName,
    versionCode,
    dependencies: Array.from(deps),
    permissions: Array.from(perms),
    admobIds: Array.from(admobIds),
    firebaseProjectIds: Array.from(firebaseIds),
    discoveredEndpoints: endpoints,
    discoveredUrls: urls,
    screens,
    assetsSummary,
    categoryCounts,
    features,
    controlProposals,
    integrationAudit: {
      existingApisMatched: Array.from(matchedApis),
      missingApis: Array.from(missingApis),
      reusableAegisSystems: Array.from(reusableSystems),
      backendNotes: [
        matchedApis.size > 0
          ? `${matchedApis.size} existing Aegis SDK endpoint reference(s) verified in uploaded code.`
          : 'No existing Aegis SDK endpoint references detected in uploaded source code yet.',
        missingApis.size > 0
          ? `${missingApis.size} integration gap(s) or custom API(s) identified for review.`
          : 'No missing endpoint gaps flagged by static inspection.',
      ],
    },
    compactDigest,
  };
}

export function verifyFeatureCitations(
  features: DetectedFeature[],
  availablePaths: Set<string>
): DetectedFeature[] {
  return features.map((ft) => {
    const verified = (ft.evidence || []).filter((ev) => availablePaths.has(ev.path));
    return {
      ...ft,
      evidence: verified,
      confidence: verified.length > 0 ? Math.min(98, ft.confidence) : Math.max(25, ft.confidence - 40),
    };
  });
}

export function computeSnapshotDiff(params: {
  baseFiles: Array<{ relativePath: string; sha256: string; symbolsJson?: Record<string, unknown> }>;
  targetFiles: Array<{ relativePath: string; sha256: string; symbolsJson?: Record<string, unknown> }>;
  baseFeatures: Array<{ featureKey: string; title: string; category: string; status: string }>;
  targetFeatures: Array<{ featureKey: string; title: string; category: string; status: string }>;
  existingControls: Array<{ id: number; title: string; featureKey: string; status: string }>;
}): SnapshotDiffResult {
  const baseFileMap = new Map(params.baseFiles.map((f) => [f.relativePath, f]));
  const targetFileMap = new Map(params.targetFiles.map((f) => [f.relativePath, f]));

  const addedFiles: string[] = [];
  const modifiedFiles: string[] = [];
  const removedFiles: string[] = [];

  for (const [p, tf] of targetFileMap.entries()) {
    const bf = baseFileMap.get(p);
    if (!bf) addedFiles.push(p);
    else if (bf.sha256 && tf.sha256 && bf.sha256 !== tf.sha256) modifiedFiles.push(p);
  }
  for (const p of baseFileMap.keys()) {
    if (!targetFileMap.has(p)) removedFiles.push(p);
  }

  const baseFeatMap = new Map(params.baseFeatures.map((f) => [f.featureKey, f]));
  const targetFeatMap = new Map(params.targetFeatures.map((f) => [f.featureKey, f]));

  const addedFeatures: SnapshotDiffResult['addedFeatures'] = [];
  const modifiedFeatures: SnapshotDiffResult['modifiedFeatures'] = [];
  const removedFeatures: SnapshotDiffResult['removedFeatures'] = [];

  for (const [k, tf] of targetFeatMap.entries()) {
    const bf = baseFeatMap.get(k);
    if (!bf) addedFeatures.push({ featureKey: k, title: tf.title, category: tf.category });
    else if (bf.status !== tf.status) {
      modifiedFeatures.push({ featureKey: k, title: tf.title, beforeStatus: bf.status, afterStatus: tf.status });
    }
  }
  for (const [k, bf] of baseFeatMap.entries()) {
    if (!targetFeatMap.has(k)) removedFeatures.push({ featureKey: k, title: bf.title, category: bf.category });
  }

  const baseEps = new Set<string>();
  const targetEps = new Set<string>();
  for (const f of params.baseFiles) {
    const eps = Array.isArray(f.symbolsJson?.endpoints) ? (f.symbolsJson!.endpoints as string[]) : [];
    for (const e of eps) baseEps.add(e);
  }
  for (const f of params.targetFiles) {
    const eps = Array.isArray(f.symbolsJson?.endpoints) ? (f.symbolsJson!.endpoints as string[]) : [];
    for (const e of eps) targetEps.add(e);
  }

  const apiChanges: SnapshotDiffResult['apiChanges'] = [];
  for (const e of targetEps) {
    if (!baseEps.has(e)) apiChanges.push({ change: 'added', endpoint: e });
  }
  for (const e of baseEps) {
    if (!targetEps.has(e)) apiChanges.push({ change: 'removed', endpoint: e });
  }

  const breakingWarnings: SnapshotDiffResult['breakingWarnings'] = [];
  for (const rm of apiChanges.filter((c) => c.change === 'removed')) {
    breakingWarnings.push({
      severity: 'high',
      message: `API endpoint removed in newer source version: ${rm.endpoint}. Existing live controls using it may stop syncing.`,
    });
  }
  for (const rf of removedFeatures) {
    breakingWarnings.push({
      severity: 'medium',
      message: `Feature no longer detected in uploaded source: "${rf.title}". Review before retiring any active Admin Controls.`,
    });
  }

  const removedFeatSet = new Set(removedFeatures.map((r) => r.featureKey));
  const modifiedFeatSet = new Set(modifiedFeatures.map((m) => m.featureKey));
  const controlsToUpdate: SnapshotDiffResult['controlsToUpdate'] = [];
  for (const ctrl of params.existingControls) {
    if (removedFeatSet.has(ctrl.featureKey)) {
      controlsToUpdate.push({
        title: ctrl.title,
        featureKey: ctrl.featureKey,
        reason: 'Associated feature was removed from the latest source ZIP — verify before disabling.',
      });
    } else if (modifiedFeatSet.has(ctrl.featureKey)) {
      controlsToUpdate.push({
        title: ctrl.title,
        featureKey: ctrl.featureKey,
        reason: 'Associated feature changed status/implementation — review field mapping.',
      });
    }
  }

  return {
    addedFilesCount: addedFiles.length,
    modifiedFilesCount: modifiedFiles.length,
    removedFilesCount: removedFiles.length,
    addedFiles: addedFiles.slice(0, 150),
    modifiedFiles: modifiedFiles.slice(0, 150),
    removedFiles: removedFiles.slice(0, 150),
    addedFeatures,
    modifiedFeatures,
    removedFeatures,
    apiChanges,
    breakingWarnings,
    controlsToUpdate,
  };
}

export type SourceFileCategoryMap = Record<SourceFileCategory, number>;
