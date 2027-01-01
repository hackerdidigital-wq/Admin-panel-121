import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { StudioAssetsPanel } from '../components/studio/StudioAssetsPanel';
import { StudioEventsPanel } from '../components/studio/StudioEventsPanel';
import { StudioPushPanel } from '../components/studio/StudioPushPanel';
import { StudioRevisionsPanel } from '../components/studio/StudioRevisionsPanel';
import { useAppScope } from '../contexts/AppScopeContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../components/common/Toast';
import { apiRequest } from '../lib/api';
import type { SpecConflictItem } from '../lib/zytrocoreStudio';
import { clampPeriodicAdSeconds, clampShareRewards } from '../lib/zytrocoreStudio';

interface StudioOverviewData {
  identity: {
    studioName: string;
    creatorIdentity: string;
    gameName: string;
    packageName: string;
    aegisNamespace: string;
    workerBaseUrl: string;
    supportEmail: string;
    defaultPrimaryHex: string;
    defaultAccentHex: string;
  };
  targetApp: {
    id: number;
    appUid: string;
    name: string;
    packageName: string;
    status: string;
    currentVersion: string;
    lastHeartbeatAt: string | null;
    healthStatus: string;
  } | null;
  counts: {
    eventsTotal: number;
    eventsActive: number;
    eventsScheduled: number;
    eventsDraft: number;
    assetsTotal: number;
    assetsApkPending: number;
    revisionsTotal: number;
    revisionsDraft: number;
    heartbeatsRecorded: number;
    specConflictsOpen: number;
  };
  latestPublished: {
    id: number;
    revisionNumber: number;
    label: string;
    verifyStatus: string;
    verifySha256: string;
    publishedAt: string | null;
  } | null;
  liveSnapshot: Record<string, unknown> | null;
  conflicts: SpecConflictItem[];
  endpoints: Array<{ path: string; method: string; clientStatus: string; cachePolicy: string }>;
}

interface ZytrocoreStudioPageProps {
  subview: string;
  onNavigate: (viewId: string) => void;
}

const ALL_21_SECTIONS: Array<{ num: string; label: string; target: string; mode: string }> = [
  { num: '01', label: 'Overview Dashboard', target: 'studio-overview', mode: 'Studio Hub' },
  { num: '02', label: 'Live Game Controls', target: 'studio-live-controls', mode: 'Live v1.2.0' },
  { num: '03', label: 'Festival & Event Calendar', target: 'studio-events-festivals', mode: 'D1 Scheduled' },
  { num: '04', label: 'National & International Days', target: 'studio-events-days', mode: 'D1 Scheduled' },
  { num: '05', label: 'Regional Events', target: 'studio-events-regional', mode: 'D1 Scheduled' },
  { num: '06', label: 'Weather & Seasonal Themes', target: 'studio-events-seasonal', mode: 'Future APK' },
  { num: '07', label: 'Background & Logo Manager', target: 'studio-assets-brand', mode: 'Future APK' },
  { num: '08', label: 'Candy Skin Manager', target: 'studio-assets-skins', mode: 'Future APK' },
  { num: '09', label: 'Banner & Thumbnail Manager', target: 'studio-assets-banners', mode: 'FCM / Future' },
  { num: '10', label: 'Difficulty & Reward Controls', target: 'studio-rewards', mode: 'Share Live' },
  { num: '11', label: 'AdMob Management', target: 'ads-networks', mode: 'Live v1.2.0' },
  { num: '12', label: 'Offers & Announcements', target: 'apps-products', mode: 'Live v1.2.0' },
  { num: '13', label: 'Notifications (Push & Inbox)', target: 'studio-push', mode: 'FCM HTTP v1' },
  { num: '14', label: 'Player & Game Analytics', target: 'analytics-overview', mode: 'Live SDK' },
  { num: '15', label: 'Game Health & Heartbeat', target: 'apps-health', mode: 'Live SDK' },
  { num: '16', label: 'Remote Config History', target: 'studio-revisions', mode: 'D1 Audit' },
  { num: '17', label: 'Preview & Publish', target: 'studio-publish', mode: 'Workflow' },
  { num: '18', label: 'Rollback & Version History', target: 'studio-rollback', mode: 'Workflow' },
  { num: '19', label: 'Admin Users & Permissions', target: 'roles-matrix', mode: 'RBAC Active' },
  { num: '20', label: 'Security & Audit Logs', target: 'audit-admin', mode: 'Hash-Chained' },
  { num: '21', label: 'Privacy, Terms & Support', target: 'studio-legal', mode: 'Live v1.2.0' },
];

export const ZytrocoreStudioPage: React.FC<ZytrocoreStudioPageProps> = ({ subview, onNavigate }) => {
  const { selectedAppId } = useAppScope();
  const { hasPerm } = useAuth();
  const { pushToast } = useToast();
  const canManage = hasPerm('apps.manage');
  const activeAppId = selectedAppId !== 'all' ? selectedAppId : null;

  const [overview, setOverview] = useState<StudioOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);

  // Live Game Controls Draft Form
  const [ctrlForm, setCtrlForm] = useState({
    maintenance: false,
    killSwitch: false,
    maintenanceMessage: 'Our Candy Kitchen servers are undergoing brief maintenance. Please check back soon!',
    forceUpdate: false,
    minSupportedVersionCode: 1,
    latestVersionCode: 11,
    adsEnabled: true,
    bannerAdsEnabled: true,
    interstitialAdsEnabled: true,
    rewardedAdsEnabled: true,
    showBannerOnHome: false,
    showBannerOnMap: true,
    showBannerOnGame: true,
    periodicAdIntervalSeconds: 180,
    interstitialInterval: 3,
    adOnThreeStarsEnabled: true,
    adOnLevelUnlockEnabled: true,
    rewardedAdUnitId: '',
    headline: 'CANDY MIND',
    subheadline: 'MATCH',
    tagline: 'Swipe · Match · Relax',
    badgeText: 'NEW SEASON',
    primaryColor: '#FF4081',
    accentColor: '#FFD54F',
    hintsEnabled: true,
    shuffleEnabled: true,
    dailyBonusEnabled: true,
    liveBannersEnabled: true,
    onlinePromptEnabled: true,
    streakMultiplierEnabled: true,
    earlyFinishAllowed: true,
    shareRewardEnabled: true,
  });

  // Rewards Draft Form
  const [rewardForm, setRewardForm] = useState({
    enabled: true,
    reward_coins: 50,
    reward_boosters: 1,
    cooldown_seconds: 86400,
    max_rewards_per_day: 1,
    message: "I'm playing Candy Mind Match! Match sweet candies and challenge the puzzle levels:",
  });

  // Legal Draft Form
  const [legalForm, setLegalForm] = useState({
    play_store_url: 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
    privacy_policy_url: '',
    terms_url: '',
    website_url: '',
    support_url: '',
    support_email: 'support@digitalhacker.com',
    intro_text: 'Candy Mind Match is a single-player puzzle game designed for fun and entertainment.',
    last_updated: new Date().toISOString().slice(0, 10),
  });

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = activeAppId ? `?appId=${activeAppId}` : '';
      const res = await apiRequest<StudioOverviewData>(`/studio/overview${qs}`);
      setOverview(res);
      if (res.liveSnapshot) {
        const s = res.liveSnapshot;
        const m = (s.maintenance || {}) as Record<string, unknown>;
        const vg = (s.version_gate || {}) as Record<string, unknown>;
        const ads = (s.ads || {}) as Record<string, unknown>;
        const ff = (s.feature_flags || {}) as Record<string, unknown>;
        const br = (s.branding || {}) as Record<string, unknown>;
        const sh = (s.share || {}) as Record<string, unknown>;
        const lk = (s.links || {}) as Record<string, unknown>;
        const pv = (s.privacy_policy || {}) as Record<string, unknown>;

        setCtrlForm({
          maintenance: Boolean(m.is_maintenance),
          killSwitch: Boolean(s.kill_switch),
          maintenanceMessage: String(m.message || ''),
          forceUpdate: Boolean(vg.force_update),
          minSupportedVersionCode: Number(vg.min_supported_version_code ?? 1),
          latestVersionCode: Number(vg.latest_version_code ?? 11),
          adsEnabled: Boolean(ads.ads_enabled ?? true),
          bannerAdsEnabled: Boolean(ads.banner_ads_enabled ?? true),
          interstitialAdsEnabled: Boolean(ads.interstitial_ads_enabled ?? true),
          rewardedAdsEnabled: Boolean(ads.rewarded_ads_enabled ?? true),
          showBannerOnHome: Boolean(ads.show_banner_on_home ?? false),
          showBannerOnMap: Boolean(ads.show_banner_on_map ?? true),
          showBannerOnGame: Boolean(ads.show_banner_on_game ?? true),
          periodicAdIntervalSeconds: clampPeriodicAdSeconds(ads.periodic_ad_interval_seconds),
          interstitialInterval: Number(ads.interstitial_interval ?? 3),
          adOnThreeStarsEnabled: Boolean(ads.ad_on_three_stars_enabled ?? true),
          adOnLevelUnlockEnabled: Boolean(ads.ad_on_level_unlock_enabled ?? true),
          rewardedAdUnitId: String(ads.rewarded_ad_unit_id || ''),
          headline: String(br.headline || 'CANDY MIND'),
          subheadline: String(br.subheadline || 'MATCH'),
          tagline: String(br.tagline || 'Swipe · Match · Relax'),
          badgeText: String(br.badge_text || 'NEW SEASON'),
          primaryColor: String(br.primary_color || '#FF4081'),
          accentColor: String(br.accent_color || '#FFD54F'),
          hintsEnabled: Boolean(ff.hints_enabled ?? true),
          shuffleEnabled: Boolean(ff.shuffle_enabled ?? true),
          dailyBonusEnabled: Boolean(ff.daily_bonus_enabled ?? true),
          liveBannersEnabled: Boolean(ff.live_banners_enabled ?? true),
          onlinePromptEnabled: Boolean(ff.online_prompt_enabled ?? true),
          streakMultiplierEnabled: Boolean(ff.streak_multiplier_enabled ?? true),
          earlyFinishAllowed: Boolean(ff.early_finish_allowed ?? true),
          shareRewardEnabled: Boolean(ff.share_reward_enabled ?? true),
        });
        setRewardForm({
          enabled: Boolean(sh.enabled ?? true),
          ...clampShareRewards(sh),
          message: String(sh.message || ''),
        });
        setLegalForm({
          play_store_url: String(lk.play_store_url || ''),
          privacy_policy_url: String(lk.privacy_policy_url || ''),
          terms_url: String(lk.terms_url || ''),
          website_url: String(lk.website_url || ''),
          support_url: String(lk.support_url || ''),
          support_email: String(lk.support_email || 'support@digitalhacker.com'),
          intro_text: String(pv.intro_text || ''),
          last_updated: String(pv.last_updated || new Date().toISOString().slice(0, 10)),
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Zytrocore Studio overview.');
    } finally {
      setLoading(false);
    }
  }, [activeAppId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const submitDraftPatch = async (label: string, changeSummary: string, snapshotPatch: Record<string, unknown>) => {
    setSavingDraft(true);
    try {
      const res = await apiRequest<{ data: { id: number; revisionNumber: number } }>('/studio/revisions/draft', {
        method: 'POST',
        body: JSON.stringify({
          appId: overview?.targetApp?.id ?? activeAppId,
          label,
          changeSummary,
          snapshot: snapshotPatch,
        }),
      });
      pushToast({
        type: 'success',
        title: `Draft #${res.data.revisionNumber} saved`,
        description: 'Review, validate, and publish it inside Preview & Publish.',
      });
      onNavigate('studio-publish');
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof Error ? err.message : 'Could not save draft.' });
    } finally {
      setSavingDraft(false);
    }
  };

  const targetAppId = overview?.targetApp?.id ?? activeAppId;

  // Subview routing
  if (subview === 'studio-events-festivals') {
    return (
      <StudioEventsPanel
        defaultCategory="indian_festival"
        heading="Festival & Event Calendar"
        subtitle="Schedule Indian festivals (Diwali, Holi, Navratri, Eid) and custom Candy Mind Match campaigns."
        appId={targetAppId}
      />
    );
  }
  if (subview === 'studio-events-days') {
    return (
      <StudioEventsPanel
        defaultCategory="national_day"
        heading="National & International Days"
        subtitle="Manage 15 August, 26 January, and global observance campaigns."
        appId={targetAppId}
      />
    );
  }
  if (subview === 'studio-events-regional') {
    return (
      <StudioEventsPanel
        defaultCategory="regional_event"
        heading="Regional Events"
        subtitle="State-specific and regional celebrations with custom region targeting tags."
        appId={targetAppId}
      />
    );
  }
  if (subview === 'studio-events-seasonal') {
    return (
      <StudioEventsPanel
        defaultCategory="seasonal_weather"
        heading="Weather & Seasonal Themes"
        subtitle="Plan Summer, Monsoon, Winter, Spring, and Autumn palettes and event schedules."
        appId={targetAppId}
      />
    );
  }
  if (subview === 'studio-assets-brand') {
    return (
      <StudioAssetsPanel
        defaultType="background"
        heading="Background & Logo Manager"
        subtitle="Register validated HTTPS game backgrounds, logos, and branding artwork."
        appId={targetAppId}
      />
    );
  }
  if (subview === 'studio-assets-skins') {
    return (
      <StudioAssetsPanel
        defaultType="candy_skin"
        heading="Candy Skin Manager"
        subtitle="Track versioned candy skin asset bundles prepared for future remote-asset APK updates."
        appId={targetAppId}
      />
    );
  }
  if (subview === 'studio-assets-banners') {
    return (
      <StudioAssetsPanel
        defaultType="banner"
        heading="Banner & Thumbnail Manager"
        subtitle="Manage promo banners, FCM BigPicture artwork (max 2 MB), and thumbnails."
        appId={targetAppId}
      />
    );
  }
  if (subview === 'studio-push') {
    return <StudioPushPanel appId={targetAppId} onNavigate={onNavigate} />;
  }
  if (subview === 'studio-revisions') {
    return (
      <StudioRevisionsPanel
        mode="history"
        heading="Remote Config History"
        subtitle="Immutable D1 revision ledger across every draft, validation, publish, and rollback."
        appId={targetAppId}
      />
    );
  }
  if (subview === 'studio-publish') {
    return (
      <StudioRevisionsPanel
        mode="publish"
        heading="Preview & Publish"
        subtitle="Execute Draft → Validate → Preview → Confirm → Publish → Verify safely."
        appId={targetAppId}
      />
    );
  }
  if (subview === 'studio-rollback') {
    return (
      <StudioRevisionsPanel
        mode="rollback"
        heading="Rollback & Version History"
        subtitle="Restore any prior published configuration snapshot with full audit logging."
        appId={targetAppId}
      />
    );
  }

  if (subview === 'studio-live-controls') {
    return (
      <div className="space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Live Game Controls
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Edit maintenance, version gate, AdMob triggers, 8 feature flags, and branding accents.
              Changes save as a Draft for validation before publishing.
            </p>
          </div>
          {overview?.targetApp && (
            <button
              type="button"
              onClick={() => onNavigate(`app-workspace:${overview.targetApp!.id}`)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900"
            >
              Open Full App Workspace
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {!overview?.targetApp && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-300">
            No connected app found yet in D1. Connect <span className="font-mono">com.cyberking.candymindmatch</span> in{' '}
            <button type="button" onClick={() => onNavigate('apps-connect')} className="underline">
              Connect App &amp; SDK
            </button>{' '}
            before saving remote drafts.
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitDraftPatch(
              'Live Game Controls Update',
              'Updated maintenance, version gate, AdMob triggers, feature flags, and branding',
              {
                maintenance: {
                  is_maintenance: ctrlForm.maintenance,
                  title: 'Quick Sweet Tune-Up',
                  message: ctrlForm.maintenanceMessage,
                  retryAfterSeconds: 60,
                },
                kill_switch: ctrlForm.killSwitch,
                version_gate: {
                  latest_version_code: ctrlForm.latestVersionCode,
                  current_version: ctrlForm.latestVersionCode === 15 ? '2.1.0-royal-200' : '1.2.0',
                  min_supported_version_code: ctrlForm.minSupportedVersionCode,
                  min_supported_version: '1.0.9',
                  force_update: ctrlForm.forceUpdate,
                  storeUrl: 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
                },
                ads: {
                  ads_enabled: ctrlForm.adsEnabled,
                  banner_ads_enabled: ctrlForm.bannerAdsEnabled,
                  interstitial_ads_enabled: ctrlForm.interstitialAdsEnabled,
                  rewarded_ads_enabled: ctrlForm.rewardedAdsEnabled,
                  use_test_ads: false,
                  admob_app_id: 'ca-app-pub-7063091077618207~5069274987',
                  banner_ad_unit_id: 'ca-app-pub-7063091077618207/1182321667',
                  interstitial_ad_unit_id: 'ca-app-pub-7063091077618207/2422930347',
                  rewarded_ad_unit_id: ctrlForm.rewardedAdUnitId.trim(),
                  periodic_ad_interval_seconds: clampPeriodicAdSeconds(ctrlForm.periodicAdIntervalSeconds),
                  interstitial_interval: Math.max(1, Math.min(10, ctrlForm.interstitialInterval)),
                  ad_on_three_stars_enabled: ctrlForm.adOnThreeStarsEnabled,
                  ad_on_level_unlock_enabled: ctrlForm.adOnLevelUnlockEnabled,
                  show_banner_on_home: ctrlForm.showBannerOnHome,
                  show_banner_on_map: ctrlForm.showBannerOnMap,
                  show_banner_on_game: ctrlForm.showBannerOnGame,
                },
                feature_flags: {
                  hints_enabled: ctrlForm.hintsEnabled,
                  shuffle_enabled: ctrlForm.shuffleEnabled,
                  daily_bonus_enabled: ctrlForm.dailyBonusEnabled,
                  live_banners_enabled: ctrlForm.liveBannersEnabled,
                  online_prompt_enabled: ctrlForm.onlinePromptEnabled,
                  streak_multiplier_enabled: ctrlForm.streakMultiplierEnabled,
                  early_finish_allowed: ctrlForm.earlyFinishAllowed,
                  share_reward_enabled: ctrlForm.shareRewardEnabled,
                },
                branding: {
                  headline: ctrlForm.headline,
                  subheadline: ctrlForm.subheadline,
                  tagline: ctrlForm.tagline,
                  badge_text: ctrlForm.badgeText,
                  primary_color: ctrlForm.primaryColor,
                  accent_color: ctrlForm.accentColor,
                },
              }
            );
          }}
          className="space-y-5"
        >
          <div className="grid gap-5 lg:grid-cols-2">
            {/* Maintenance & Version Gate */}
            <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Maintenance &amp; Version Gate
              </h2>
              <div className="grid gap-2 sm:grid-cols-2 text-xs">
                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={ctrlForm.maintenance}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, maintenance: e.target.checked })}
                  />
                  Maintenance Mode
                </label>
                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={ctrlForm.killSwitch}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, killSwitch: e.target.checked })}
                  />
                  Kill Switch
                </label>
                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={ctrlForm.forceUpdate}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, forceUpdate: e.target.checked })}
                  />
                  Force Update (keep false safely)
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ctrl-latest" className="block text-[11px] font-medium text-slate-500">
                    Latest Version Code
                  </label>
                  <input
                    id="ctrl-latest"
                    type="number"
                    min={1}
                    value={ctrlForm.latestVersionCode}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, latestVersionCode: Number(e.target.value) })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label htmlFor="ctrl-min" className="block text-[11px] font-medium text-slate-500">
                    Min Supported Code
                  </label>
                  <input
                    id="ctrl-min"
                    type="number"
                    min={1}
                    value={ctrlForm.minSupportedVersionCode}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, minSupportedVersionCode: Number(e.target.value) })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="ctrl-msg" className="block text-[11px] font-medium text-slate-500">
                  Maintenance Message
                </label>
                <textarea
                  id="ctrl-msg"
                  rows={2}
                  value={ctrlForm.maintenanceMessage}
                  onChange={(e) => setCtrlForm({ ...ctrlForm, maintenanceMessage: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </section>

            {/* AdMob Triggers */}
            <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                AdMob Production Triggers
              </h2>
              <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                Publisher: pub-7063091077618207 · App: ~5069274987
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {[
                  ['adsEnabled', 'Ads Enabled'],
                  ['bannerAdsEnabled', 'Banner Ads'],
                  ['interstitialAdsEnabled', 'Interstitial Ads'],
                  ['rewardedAdsEnabled', 'Rewarded Ads'],
                  ['showBannerOnHome', 'Banner on Home'],
                  ['showBannerOnMap', 'Banner on Map'],
                  ['showBannerOnGame', 'Banner on Game'],
                  ['adOnThreeStarsEnabled', '3-Star Ad Break'],
                  ['adOnLevelUnlockEnabled', 'Level Unlock Break'],
                ].map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={Boolean(ctrlForm[key as keyof typeof ctrlForm])}
                      onChange={(e) => setCtrlForm({ ...ctrlForm, [key]: e.target.checked })}
                    />
                    {label}
                  </label>
                ))}
              </div>
              {ctrlForm.showBannerOnHome && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400">
                  Spec note: Candy Mind Match v1.2.0 recommends keeping Banner on Home unchecked
                  (<code className="font-mono">show_banner_on_home: false</code>).
                </p>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ctrl-periodic" className="block text-[11px] font-medium text-slate-500">
                    Periodic Interval (120–300s)
                  </label>
                  <input
                    id="ctrl-periodic"
                    type="number"
                    min={120}
                    max={300}
                    value={ctrlForm.periodicAdIntervalSeconds}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, periodicAdIntervalSeconds: Number(e.target.value) })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label htmlFor="ctrl-cadence" className="block text-[11px] font-medium text-slate-500">
                    Level Cadence (1–10)
                  </label>
                  <input
                    id="ctrl-cadence"
                    type="number"
                    min={1}
                    max={10}
                    value={ctrlForm.interstitialInterval}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, interstitialInterval: Number(e.target.value) })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="ctrl-rew" className="block text-[11px] font-medium text-slate-500">
                  Rewarded Ad Unit ID (optional; leave empty to hide rewarded CTAs)
                </label>
                <input
                  id="ctrl-rew"
                  value={ctrlForm.rewardedAdUnitId}
                  onChange={(e) => setCtrlForm({ ...ctrlForm, rewardedAdUnitId: e.target.value })}
                  placeholder="ca-app-pub-7063091077618207/..."
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </section>

            {/* 8 Built-In Feature Flags */}
            <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                8 Gameplay Feature Flags
              </h2>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                {[
                  ['hintsEnabled', 'Hints'],
                  ['shuffleEnabled', 'Shuffle'],
                  ['dailyBonusEnabled', 'Daily Bonus'],
                  ['liveBannersEnabled', 'Live Banners'],
                  ['onlinePromptEnabled', 'Online Prompt'],
                  ['streakMultiplierEnabled', 'Streak Multiplier'],
                  ['earlyFinishAllowed', 'Early Finish'],
                  ['shareRewardEnabled', 'Share Reward'],
                ].map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={Boolean(ctrlForm[key as keyof typeof ctrlForm])}
                      onChange={(e) => setCtrlForm({ ...ctrlForm, [key]: e.target.checked })}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </section>

            {/* Branding */}
            <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Live Branding &amp; Theme Hex
              </h2>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="br-head" className="block text-[11px] font-medium text-slate-500">
                    Headline
                  </label>
                  <input
                    id="br-head"
                    value={ctrlForm.headline}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, headline: e.target.value })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label htmlFor="br-sub" className="block text-[11px] font-medium text-slate-500">
                    Subheadline
                  </label>
                  <input
                    id="br-sub"
                    value={ctrlForm.subheadline}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, subheadline: e.target.value })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label htmlFor="br-tag" className="block text-[11px] font-medium text-slate-500">
                    Tagline
                  </label>
                  <input
                    id="br-tag"
                    value={ctrlForm.tagline}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, tagline: e.target.value })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label htmlFor="br-badge" className="block text-[11px] font-medium text-slate-500">
                    Badge Text
                  </label>
                  <input
                    id="br-badge"
                    value={ctrlForm.badgeText}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, badgeText: e.target.value })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label htmlFor="br-phex" className="block text-[11px] font-medium text-slate-500">
                    Primary Hex
                  </label>
                  <input
                    id="br-phex"
                    value={ctrlForm.primaryColor}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, primaryColor: e.target.value })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label htmlFor="br-ahex" className="block text-[11px] font-medium text-slate-500">
                    Accent Hex
                  </label>
                  <input
                    id="br-ahex"
                    value={ctrlForm.accentColor}
                    onChange={(e) => setCtrlForm({ ...ctrlForm, accentColor: e.target.value })}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
            </section>
          </div>

          {canManage && (
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingDraft || !overview?.targetApp}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-600 px-5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {savingDraft ? 'Saving Draft...' : 'Save as Draft & Go to Preview'}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </form>
      </div>
    );
  }

  if (subview === 'studio-rewards') {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Difficulty &amp; Reward Controls
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Configure clamped Share Rewards (v1.2.0 live contract). Level count (30 vs 200) and
            per-level board difficulty remain bundled inside the APK.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitDraftPatch('Share Reward Controls Update', 'Updated clamped share rewards', {
              share: {
                enabled: rewardForm.enabled,
                ...clampShareRewards(rewardForm),
                message: rewardForm.message,
                share_url: 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
              },
            });
          }}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
        >
          <label className="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={rewardForm.enabled}
              onChange={(e) => setRewardForm({ ...rewardForm, enabled: e.target.checked })}
            />
            Enable Share Rewards
          </label>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="rw-coins" className="block text-[11px] font-medium text-slate-500">
                Reward Coins (0–500)
              </label>
              <input
                id="rw-coins"
                type="number"
                min={0}
                max={500}
                value={rewardForm.reward_coins}
                onChange={(e) => setRewardForm({ ...rewardForm, reward_coins: Number(e.target.value) })}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="rw-boost" className="block text-[11px] font-medium text-slate-500">
                Reward Boosters (0–5)
              </label>
              <input
                id="rw-boost"
                type="number"
                min={0}
                max={5}
                value={rewardForm.reward_boosters}
                onChange={(e) => setRewardForm({ ...rewardForm, reward_boosters: Number(e.target.value) })}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="rw-cool" className="block text-[11px] font-medium text-slate-500">
                Cooldown Sec (60–604800)
              </label>
              <input
                id="rw-cool"
                type="number"
                min={60}
                max={604800}
                value={rewardForm.cooldown_seconds}
                onChange={(e) => setRewardForm({ ...rewardForm, cooldown_seconds: Number(e.target.value) })}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="rw-max" className="block text-[11px] font-medium text-slate-500">
                Max Per Day (1–5)
              </label>
              <input
                id="rw-max"
                type="number"
                min={1}
                max={5}
                value={rewardForm.max_rewards_per_day}
                onChange={(e) => setRewardForm({ ...rewardForm, max_rewards_per_day: Number(e.target.value) })}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>
          <div>
            <label htmlFor="rw-msg" className="block text-[11px] font-medium text-slate-500">
              Share Message
            </label>
            <textarea
              id="rw-msg"
              rows={2}
              value={rewardForm.message}
              onChange={(e) => setRewardForm({ ...rewardForm, message: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <button
              type="button"
              onClick={() => overview?.targetApp && onNavigate(`app-workspace:${overview.targetApp.id}:economy`)}
              className="text-xs text-blue-600 hover:underline dark:text-blue-400"
            >
              Open Royal 200 Economy &amp; Control Matrix
            </button>
            {canManage && (
              <button
                type="submit"
                disabled={savingDraft || !overview?.targetApp}
                className="inline-flex h-9 items-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                Save as Draft
              </button>
            )}
          </div>
        </form>
      </div>
    );
  }

  if (subview === 'studio-legal') {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Privacy Policy, Terms &amp; Support Settings
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            All external links must use real <span className="font-mono">https://</span> domains
            (placeholder hosts like <span className="font-mono">your-domain.com</span> are blocked).
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitDraftPatch('Legal & Support Links Update', 'Updated HTTPS links, support email, and privacy summary', {
              links: {
                play_store_url: legalForm.play_store_url,
                privacy_policy_url: legalForm.privacy_policy_url,
                terms_url: legalForm.terms_url,
                website_url: legalForm.website_url,
                support_url: legalForm.support_url,
                support_email: legalForm.support_email,
              },
              privacy_policy: {
                last_updated: legalForm.last_updated,
                intro_text: legalForm.intro_text,
                policy_url: legalForm.privacy_policy_url,
                sections: [
                  {
                    title: '1. Offline-First Gameplay',
                    body: 'Progress, coins, and audio preferences stay on your device with no login required.',
                  },
                ],
              },
            });
          }}
          className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-2 dark:border-slate-800 dark:bg-slate-900"
        >
          {[
            ['play_store_url', 'Google Play Store URL'],
            ['privacy_policy_url', 'Privacy Policy URL (https://)'],
            ['terms_url', 'Terms of Service URL (https://)'],
            ['website_url', 'Official Website URL (https://)'],
            ['support_url', 'Support Portal URL (https://)'],
            ['support_email', 'Support Email'],
          ].map(([key, label]) => (
            <div key={key}>
              <label htmlFor={`lg-${key}`} className="block text-[11px] font-medium text-slate-500">
                {label}
              </label>
              <input
                id={`lg-${key}`}
                value={String(legalForm[key as keyof typeof legalForm])}
                onChange={(e) => setLegalForm({ ...legalForm, [key]: e.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          ))}
          <div className="sm:col-span-2">
            <label htmlFor="lg-intro" className="block text-[11px] font-medium text-slate-500">
              In-App Privacy Policy Intro
            </label>
            <textarea
              id="lg-intro"
              rows={2}
              value={legalForm.intro_text}
              onChange={(e) => setLegalForm({ ...legalForm, intro_text: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          {canManage && (
            <div className="flex justify-end sm:col-span-2">
              <button
                type="submit"
                disabled={savingDraft || !overview?.targetApp}
                className="inline-flex h-9 items-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                Save as Draft
              </button>
            </div>
          )}
        </form>
      </div>
    );
  }

  // Default: Studio Overview Hub
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
            Zytrocore Digital Studio · Creator: Digital Hacker
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Candy Mind Match Control Center
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-mono">com.cyberking.candymindmatch</span> · Namespace{' '}
            <span className="font-mono">ns_atlas_android_app_a252cf</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => onNavigate('studio-publish')}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium whitespace-nowrap text-white hover:bg-blue-700"
          >
            Preview &amp; Publish
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {/* Honest KPI Row */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">Connected App</div>
          <div className="mt-1 font-display text-lg font-semibold capitalize text-slate-900 dark:text-slate-100">
            {loading ? '...' : overview?.targetApp ? overview.targetApp.status : 'Not Registered'}
          </div>
          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {overview?.targetApp ? `v${overview.targetApp.currentVersion}` : 'Connect in Apps'}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">Scheduled Events</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {loading ? '...' : overview?.counts.eventsTotal ?? 0}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {overview?.counts.eventsActive ?? 0} active · {overview?.counts.eventsDraft ?? 0} draft
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">Registered Assets</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {loading ? '...' : overview?.counts.assetsTotal ?? 0}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {overview?.counts.assetsApkPending ?? 0} awaiting APK loader
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500 dark:text-slate-400">Open Spec Conflicts</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            {loading ? '...' : overview?.counts.specConflictsOpen ?? 0}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {overview?.counts.heartbeatsRecorded ?? 0} device heartbeat(s) in DB
          </div>
        </div>
      </div>

      {/* Spec Conflict Audit Table */}
      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              Specification Conflict Audit (Do Not Guess)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Side-by-side comparison across existing backend defaults, Royal 200 Spec, and
              ADMIN_PANEL_SYNC_PROMPT.md (v1.2.0).
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="px-4 py-3 font-medium">Field</th>
                <th className="px-4 py-3 font-medium">Existing Backend</th>
                <th className="px-4 py-3 font-medium">Royal 200 Spec</th>
                <th className="px-4 py-3 font-medium">Sync Prompt (v1.2.0)</th>
                <th className="px-4 py-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(overview?.conflicts || []).map((c) => (
                <tr key={c.id} className="align-top hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                    <div>{c.field}</div>
                    <div className="mt-1 text-[11px] font-normal text-slate-500 dark:text-slate-400">
                      {c.verificationGuidance}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    {c.existingCodeValue}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    {c.royal200SpecValue}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    {c.syncPromptV12Value}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-[11px]">
                    {c.resolutionStatus === 'aligned' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        aligned
                      </span>
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400">
                        {c.resolutionStatus === 'unverified_conflict' ? 'conflict' : 'verify apk'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* All 21 Studio Modules Map */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
          21-Section Studio Navigation Directory
        </h2>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
          Direct links combining the new Zytrocore Studio controllers with existing verified Aegis
          backend modules.
        </p>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {ALL_21_SECTIONS.map((s) => (
            <button
              key={s.num}
              type="button"
              onClick={() => onNavigate(s.target)}
              className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 text-left text-xs transition-colors hover:border-blue-500/50 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60"
            >
              <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                <span className="mr-2 font-mono tabular-nums text-slate-400">{s.num}.</span>
                {s.label}
              </span>
              <span className="ml-2 shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                {s.mode}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* SDK Endpoint Inventory */}
      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
            <ShieldCheck className="h-4 w-4 text-blue-500" />
            Verified Backend SDK Endpoints (no-store)
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="px-4 py-2.5 font-medium">Method</th>
                <th className="px-4 py-2.5 font-medium">Endpoint</th>
                <th className="px-4 py-2.5 font-medium">Client Integration Status</th>
                <th className="px-4 py-2.5 font-medium">Cache Policy</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(overview?.endpoints || []).map((ep) => (
                <tr key={ep.path}>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-blue-600 dark:text-blue-400">
                    {ep.method}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-slate-800 dark:text-slate-200">
                    {ep.path}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                    {ep.clientStatus}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {ep.cachePolicy}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
