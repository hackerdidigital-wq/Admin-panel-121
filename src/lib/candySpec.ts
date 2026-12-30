/**
 * Authoritative metadata, Category A/B/C Remote Control Matrix, and Section 9
 * Unverified Items sourced directly from Candy_Mind_Match_Admin_Integration_Specification.md
 * (Audit Date: 2026-12-29, APK baseline: v2.1.0-royal-200 / versionCode 15).
 *
 * IMPORTANT: Values here are READ-ONLY reference metadata for drift detection and
 * honest UI labeling. Live production DB values are NEVER auto-overwritten without
 * explicit admin confirmation.
 */

export const CANDY_ROYAL_200_SPEC = {
  appName: 'Candy Mind Match — Royal 200',
  packageName: 'com.cyberking.candymindmatch',
  kotlinNamespace: 'com.example',
  aegisNamespace: 'ns_atlas_android_app_a252cf',
  defaultWorkerUrl: 'https://aegis-enterprise-console.deepakdeepakbamniya92.workers.dev',
  versionName: '2.1.0-royal-200',
  versionCode: 15,
  totalLevels: 200,
  minSdk: 24,
  targetSdk: 36,
  firebaseProjectId: 'candy-mind-match',
  firebaseProjectNumber: '278005296030',
  firebaseAppId: '1:278005296030:android:aa4e2e200de0eb49dc048f',
  firebaseStorageBucket: 'candy-mind-match.firebasestorage.app',
  fcmTopic: 'all_users',
  deepLinkScheme: 'candymindmatch://',
  admobAppId: 'ca-app-pub-7063091077618207~5069274987',
  bannerAdUnitId: 'ca-app-pub-7063091077618207/1182321667',
  interstitialAdUnitId: 'ca-app-pub-7063091077618207/2422930347',
  rewardedAdUnitId: '',
  defaultShowBannerOnHome: false,
  defaultShowBannerOnMap: true,
  defaultShowBannerOnGame: true,
  defaultInterstitialInterval: 3,
  defaultPeriodicAdIntervalSeconds: 180,
} as const;

export interface RemoteControlMatrixItem {
  category: 'A' | 'B' | 'C';
  feature: string;
  endpointOrHook: string;
  status: string;
  requiresApkUpdate: boolean;
  adminNote: string;
}

export const CANDY_CONTROL_MATRIX: RemoteControlMatrixItem[] = [
  // Category A — Already Remotely Controllable Today (Zero APK Update Needed)
  {
    category: 'A',
    feature: 'Home Text Banner',
    endpointOrHook: 'GET /api/v1/sdk/remote-config (banners[] / banner)',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'Text-only card on Home when liveBannersEnabled=true. Remote images are NOT supported in v2.1.0-royal-200.',
  },
  {
    category: 'A',
    feature: 'In-App Announcements Inbox',
    endpointOrHook: 'GET /api/v1/sdk/announcements & /api/v1/sdk/data/app_announcements',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'Populates bell unread badge and Notifications screen cards (PLAY / LEVELS / RULES / URL actions).',
  },
  {
    category: 'A',
    feature: 'Maintenance Mode / Kill Switch',
    endpointOrHook: 'maintenance / kill_switch',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'Immediately locks app behind MaintenanceScreen with Retry button.',
  },
  {
    category: 'A',
    feature: 'Force Update & Soft Update Prompt',
    endpointOrHook: 'versionPolicy / version_gate',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'NEVER set minSupportedVersionCode > 15 or forceUpdate=true without a published Google Play release.',
  },
  {
    category: 'A',
    feature: '8 Built-in Feature Flags',
    endpointOrHook: 'featureFlags (hints, shuffle, dailyBonus, liveBanners, onlinePrompt, streakMultiplier, earlyFinish, shareReward)',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'All 8 booleans are consumed live by GameScreen, HomeScreen, and DailyRewardScreen.',
  },
  {
    category: 'A',
    feature: 'AdMob Global & Placement Controls',
    endpointOrHook: 'adConfig / ads',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'Keep rewardedAdUnitId empty until a real non-sample ID exists. Default showBannerOnHome=false.',
  },
  {
    category: 'A',
    feature: 'Lives & Hearts Economy',
    endpointOrHook: 'economy.maxHearts (3..10), heartRegenSeconds (30..3600), heart & unlimited prices',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'Wired in Economy & Matrix tab and served inside GET /api/v1/sdk/remote-config.',
  },
  {
    category: 'A',
    feature: 'Booster, Bundle & Coin Package Prices',
    endpointOrHook: 'economy.price*Coins & economy.coinPackages[]',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'Atomically updates ShopScreen and GameViewModel displayed/charged prices.',
  },
  {
    category: 'A',
    feature: 'Level Completion Coin Rewards',
    endpointOrHook: 'economy.starCoinRewardPerStar (1..200) & levelUnlockBonusCoins (0..500)',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'Scales coins awarded when winning/unlocking levels 1–200.',
  },
  {
    category: 'A',
    feature: '24-Hour Store Offers',
    endpointOrHook: 'GET /api/v1/sdk/store (offers[], featuredOfferId)',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'Overrides built-in 24H offer card on Daily Rewards screen.',
  },
  {
    category: 'A',
    feature: 'Share Config, External Links & Privacy Policy',
    endpointOrHook: 'share, links, GET /api/v1/sdk/privacy-policy',
    status: 'Live Remote Ready',
    requiresApkUpdate: false,
    adminNote: 'Updates FAQ support email, share sheet reward/cooldown, and in-app Privacy Policy sections.',
  },
  {
    category: 'A',
    feature: 'FCM Rich Push Notifications',
    endpointOrHook: 'FCM HTTP v1 (topic: all_users or device fcm_token)',
    status: 'Needs Firebase Secret Verification',
    requiresApkUpdate: false,
    adminNote: 'Supports HTTPS BigPicture image (≤2 MB) and candymindmatch:// deep links.',
  },

  // Category B — Requires Additional Backend / Admin Panel Setup
  {
    category: 'B',
    feature: 'FCM Push Sender & Device Token Registry',
    endpointOrHook: 'POST /api/v1/sdk/heartbeat (metadata.fcm_token)',
    status: 'Backend Ready / Needs Verified Service Account',
    requiresApkUpdate: false,
    adminNote: 'Confirm active Firebase project (candy-mind-match vs psychic-advantage-nsmzh) and upload matching service account JSON.',
  },
  {
    category: 'B',
    feature: 'Telemetry & Crash Monitor Ingestion',
    endpointOrHook: 'POST /api/v1/sdk/events & POST /api/v1/errors/report',
    status: 'Backend Ready',
    requiresApkUpdate: false,
    adminNote: 'Client batches up to 40 events (30 event names) and 40 error reports; monitor inside App Health & Telemetry.',
  },
  {
    category: 'B',
    feature: 'Remote Config No-Store Publishing & Rollback',
    endpointOrHook: 'GET /api/v1/sdk/remote-config (Cache-Control: no-store)',
    status: 'Backend Ready',
    requiresApkUpdate: false,
    adminNote: 'Admin Panel sets Cache-Control: no-store on all JSON API responses and keeps D1 backup snapshots.',
  },
  {
    category: 'B',
    feature: 'Unused Legacy Declared Endpoints',
    endpointOrHook: '/api/v1/content/banners, /api/v1/ads/config, /api/v1/app/management',
    status: 'Not Called By Game Client',
    requiresApkUpdate: false,
    adminNote: 'Do not place critical fields exclusively inside these unused paths.',
  },

  // Category C — Requires App Code Update (New APK/AAB Required)
  {
    category: 'C',
    feature: 'In-Game Remote Banner Images / PNG Uploads',
    endpointOrHook: 'Missing coil-compose + AegisBanner.imageUrl',
    status: 'Requires Next APK Update',
    requiresApkUpdate: true,
    adminNote: 'Add Coil image loader and imageUrl field in Android APK before expecting remote in-game PNG banners.',
  },
  {
    category: 'C',
    feature: 'Dynamic Home Logo, Backgrounds & New Year 2027 Art Swaps',
    endpointOrHook: 'Compiled R.drawable.* assets',
    status: 'Requires Next APK Update',
    requiresApkUpdate: true,
    adminNote: 'Requires versioned CDN asset manifest and runtime image caching in app code.',
  },
  {
    category: 'C',
    feature: 'Remote Branding Headlines & Color Theming',
    endpointOrHook: 'branding.headline / primaryColorHex / accentColorHex',
    status: 'Parsed Only (Unwired)',
    requiresApkUpdate: true,
    adminNote: 'Only supportEmail is rendered live today; UI screens do not read theme hex overrides yet.',
  },
  {
    category: 'C',
    feature: 'Economy Multipliers (Daily / Mission / Event / Difficulty)',
    endpointOrHook: 'economy.*Multiplier (parsed into AegisEconomyConfig)',
    status: 'Parsed Only (Unwired)',
    requiresApkUpdate: true,
    adminNote: 'GameViewModel, MissionsScreen, and EventsScreen do not apply these multipliers yet.',
  },
  {
    category: 'C',
    feature: 'Remote Event Scheduling & Live Mission/Pass Catalog',
    endpointOrHook: 'Hardcoded WinterContentCatalog',
    status: 'Requires Next APK Update',
    requiresApkUpdate: true,
    adminNote: 'Winter Pass (7 tiers), 10 Daily Missions, 8 Achievements, and 7 Daily Tiers are hardcoded in Kotlin.',
  },
  {
    category: 'C',
    feature: 'OTA Levels Beyond 200',
    endpointOrHook: 'assets/levels_royal_200.json + SaveIntegrityGuard.MAX_LEVEL = 200',
    status: 'Requires Next APK Update',
    requiresApkUpdate: true,
    adminNote: 'All 200 levels are bundled inside the APK.',
  },
  {
    category: 'C',
    feature: 'Real Server Leaderboard, Accounts & Cloud Save',
    endpointOrHook: 'Local 7 fictional bots in LeaderboardScreen.kt',
    status: 'Requires Next APK Update',
    requiresApkUpdate: true,
    adminNote: 'No auth/cloud save/multiplayer leaderboard backend exists on client yet.',
  },
  {
    category: 'C',
    feature: 'VIP Membership, XP & Competitive Ranks',
    endpointOrHook: 'Not implemented on client',
    status: 'Requires Next APK Update',
    requiresApkUpdate: true,
    adminNote: 'Only the text badge "24H VIP" exists on a rotating free offer.',
  },
  {
    category: 'C',
    feature: 'Google Play Billing IAP & Promo/Gift Codes',
    endpointOrHook: 'Not implemented on client',
    status: 'Requires Next APK Update',
    requiresApkUpdate: true,
    adminNote: 'Requires Play Billing library, user identity, and server-verified ledger/receipt checks.',
  },
];

export interface SpecUnverifiedItem {
  item: string;
  reason: string;
  safeGuidance: string;
}

export const CANDY_SPEC_UNVERIFIED_ITEMS: SpecUnverifiedItem[] = [
  {
    item: '.env.example full contents (Android repo)',
    reason: 'view_file returned does not exist at /app/.env.example (grep matched AEGIS_BASE_URL, AEGIS_APP_ID, AEGIS_LIVE_KEY).',
    safeGuidance: 'Verify actual build secrets inside the Android CI/local environment; never hardcode keys in source.',
  },
  {
    item: 'app/google-services.json live presence',
    reason: 'Not directly opened on disk (build.gradle.kts includes a fallback generator referencing FIREBASE_API_KEY).',
    safeGuidance: 'Confirm the live google-services.json for the active Firebase project (candy-mind-match vs psychic-advantage-nsmzh) before sending FCM pushes.',
  },
  {
    item: 'Firebase Project ID conflict across docs',
    reason: 'Earlier Admin Panel config used psychic-advantage-nsmzh (663704095886); Official Spec reports candy-mind-match (278005296030).',
    safeGuidance: 'Do NOT auto-overwrite existing push credentials. Confirm which Firebase project is bundled in the Play Store APK.',
  },
  {
    item: 'Exact res/drawable-nodpi/ unused asset count',
    reason: '112 filenames listed; 15 unused count came from prior GEMINI.md baseline rather than a fresh Lint scan.',
    safeGuidance: 'Do not delete bundled PNG/WebP assets without explicit approval and a fresh Android Lint run.',
  },
  {
    item: 'levels_royal_200.json levels 148–200',
    reason: 'File preview truncated past byte 46,080 of 63,182.',
    safeGuidance: 'Treat all 200 levels as bundled read-only APK assets.',
  },
  {
    item: 'Secondary Android screens/helpers line-by-line review',
    reason: 'Not re-read in full: AchievementsScreen, MissionsScreen, HowToPlayScreen, LevelDetailScreen, LevelMapScreen, CandySagaMapWorld, GameDialogs, Color/Theme/Type, CandyType, LevelData, AdManager, MatchEngine, SoundSynthesizer, VibrationHelper, NetworkMonitor.',
    safeGuidance: 'Verified via grep for remote-config, trackEvent, reportNonFatalError, and SharedPreferences keys only.',
  },
  {
    item: 'Theme package path correction',
    reason: 'app/src/main/java/com/example/candymindmatch/ui/theme does not exist; actual path is com/example/ui/theme.',
    safeGuidance: 'Use com.example.ui.theme in future APK updates.',
  },
  {
    item: 'Live production behavior on real devices / Play Store',
    reason: 'No Android emulator, ADB, or live network call to the production Worker ran during this audit.',
    safeGuidance: 'Verify every Admin Panel change on a debug/staging device before enabling forceUpdate or maintenance mode globally.',
  },
];
