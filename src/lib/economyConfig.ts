import { sanitizeText } from './security.ts';

export interface EconomyCoinPackage {
  id: string;
  title: string;
  coins: number;
  gemCost: number;
  bonusLabel: string;
  badge: string;
}

export interface AegisEconomyConfig {
  maxHearts: number;
  heartRegenSeconds: number;
  priceHeart1Coins: number;
  priceHeart3Coins: number;
  priceRefillHeartsCoins: number;
  priceUnlimited30mCoins: number;
  unlimited30mMinutes: number;
  priceUnlimited1hCoins: number;
  unlimited1hMinutes: number;
  priceUnlimited24hCoins: number;
  unlimited24hMinutes: number;
  priceHammerCoins: number;
  priceColorBombCoins: number;
  priceRowClearerCoins: number;
  priceColClearerCoins: number;
  priceExtraMovesCoins: number;
  priceScoreSurgeCoins: number;
  priceCandyMixerCoins: number;
  priceShuffleCoins: number;
  priceFishStarterPackCoins: number;
  priceRoyalComboBundleCoins: number;
  starCoinRewardPerStar: number;
  levelUnlockBonusCoins: number;
  // Category C parsed-only multipliers (not yet wired inside GameViewModel/MissionsScreen v2.1.0-royal-200)
  dailyRewardMultiplier: number;
  missionTargetMultiplier: number;
  missionRewardMultiplier: number;
  levelDifficultyMultiplier: number;
  specialEventRewardMultiplier: number;
  coinPackages: EconomyCoinPackage[];
}

export const DEFAULT_COIN_PACKAGES: EconomyCoinPackage[] = [
  { id: 'coins_starter', title: 'Starter Pouch', coins: 200, gemCost: 25, bonusLabel: '8 coins / gem', badge: '' },
  { id: 'coins_frost', title: 'Frost Bag', coins: 540, gemCost: 60, bonusLabel: '+12% Bonus', badge: 'POPULAR' },
  { id: 'coins_royal', title: 'Royal Chest', coins: 1200, gemCost: 120, bonusLabel: '+25% Bonus', badge: 'BEST VALUE' },
  { id: 'coins_vault', title: 'Castle Vault', coins: 2800, gemCost: 250, bonusLabel: '+40% Bonus', badge: 'MEGA PACK' },
];

export const DEFAULT_ECONOMY_CONFIG: AegisEconomyConfig = {
  maxHearts: 6,
  heartRegenSeconds: 300,
  priceHeart1Coins: 90,
  priceHeart3Coins: 240,
  priceRefillHeartsCoins: 420,
  priceUnlimited30mCoins: 650,
  unlimited30mMinutes: 30,
  priceUnlimited1hCoins: 1150,
  unlimited1hMinutes: 60,
  priceUnlimited24hCoins: 3800,
  unlimited24hMinutes: 1440,
  priceHammerCoins: 90,
  priceColorBombCoins: 130,
  priceRowClearerCoins: 110,
  priceColClearerCoins: 110,
  priceExtraMovesCoins: 85,
  priceScoreSurgeCoins: 100,
  priceCandyMixerCoins: 75,
  priceShuffleCoins: 70,
  priceFishStarterPackCoins: 290,
  priceRoyalComboBundleCoins: 520,
  starCoinRewardPerStar: 12,
  levelUnlockBonusCoins: 15,
  dailyRewardMultiplier: 1.0,
  missionTargetMultiplier: 1.0,
  missionRewardMultiplier: 1.0,
  levelDifficultyMultiplier: 1.0,
  specialEventRewardMultiplier: 1.0,
  coinPackages: DEFAULT_COIN_PACKAGES,
};

// Exact clamps verified in Candy_Mind_Match_Admin_Integration_Specification.md Section 5.3
export const ECONOMY_CLAMPS = {
  maxHearts: [3, 10],
  heartRegenSeconds: [30, 3600],
  priceHeart1Coins: [10, 5000],
  priceHeart3Coins: [20, 10000],
  priceRefillHeartsCoins: [30, 15000],
  priceUnlimited30mCoins: [100, 50000],
  unlimited30mMinutes: [5, 180],
  priceUnlimited1hCoins: [150, 80000],
  unlimited1hMinutes: [15, 360],
  priceUnlimited24hCoins: [500, 200000],
  unlimited24hMinutes: [60, 4320],
  priceHammerCoins: [10, 5000],
  priceColorBombCoins: [10, 5000],
  priceRowClearerCoins: [10, 5000],
  priceColClearerCoins: [10, 5000],
  priceExtraMovesCoins: [10, 5000],
  priceScoreSurgeCoins: [10, 5000],
  priceCandyMixerCoins: [10, 5000],
  priceShuffleCoins: [10, 5000],
  priceFishStarterPackCoins: [20, 10000],
  priceRoyalComboBundleCoins: [50, 25000],
  starCoinRewardPerStar: [1, 200],
  levelUnlockBonusCoins: [0, 500],
  dailyRewardMultiplier: [0.25, 5.0],
  missionTargetMultiplier: [0.5, 3.0],
  missionRewardMultiplier: [0.25, 5.0],
  levelDifficultyMultiplier: [0.6, 2.0],
  specialEventRewardMultiplier: [0.5, 5.0],
  coinPackageCoins: [10, 50000],
  coinPackageGemCost: [1, 10000],
} as const;

function clampInt(raw: unknown, fallback: number, [min, max]: readonly [number, number]): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampFloat(raw: unknown, fallback: number, [min, max]: readonly [number, number]): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  return Math.round(clamped * 100) / 100;
}

export function sanitizeCoinPackages(raw: unknown, fallback: EconomyCoinPackage[] = DEFAULT_COIN_PACKAGES): EconomyCoinPackage[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return fallback.map((p) => ({ ...p }));
  }
  const seen = new Set<string>();
  const out: EconomyCoinPackage[] = [];
  for (let i = 0; i < Math.min(raw.length, 12); i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawId = sanitizeText(String(rec.id || `coins_pack_${i + 1}`), 48)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_');
    const id = rawId && !seen.has(rawId) ? rawId : `coins_pack_${i + 1}`;
    seen.add(id);
    out.push({
      id,
      title: sanitizeText(String(rec.title || 'Coin Pack'), 60) || 'Coin Pack',
      coins: clampInt(rec.coins, 200, ECONOMY_CLAMPS.coinPackageCoins),
      gemCost: clampInt(rec.gemCost ?? rec.gem_cost, 25, ECONOMY_CLAMPS.coinPackageGemCost),
      bonusLabel: sanitizeText(String(rec.bonusLabel ?? rec.bonus_label ?? ''), 40),
      badge: sanitizeText(String(rec.badge ?? ''), 24),
    });
  }
  return out.length > 0 ? out : fallback.map((p) => ({ ...p }));
}

export function extractEconomyConfig(settingsJson: unknown): AegisEconomyConfig {
  const root =
    settingsJson && typeof settingsJson === 'object' ? (settingsJson as Record<string, unknown>) : {};
  const raw =
    root.economyConfig && typeof root.economyConfig === 'object'
      ? (root.economyConfig as Record<string, unknown>)
      : root.economy && typeof root.economy === 'object'
        ? (root.economy as Record<string, unknown>)
        : {};

  return {
    maxHearts: clampInt(raw.maxHearts, DEFAULT_ECONOMY_CONFIG.maxHearts, ECONOMY_CLAMPS.maxHearts),
    heartRegenSeconds: clampInt(raw.heartRegenSeconds, DEFAULT_ECONOMY_CONFIG.heartRegenSeconds, ECONOMY_CLAMPS.heartRegenSeconds),
    priceHeart1Coins: clampInt(raw.priceHeart1Coins, DEFAULT_ECONOMY_CONFIG.priceHeart1Coins, ECONOMY_CLAMPS.priceHeart1Coins),
    priceHeart3Coins: clampInt(raw.priceHeart3Coins, DEFAULT_ECONOMY_CONFIG.priceHeart3Coins, ECONOMY_CLAMPS.priceHeart3Coins),
    priceRefillHeartsCoins: clampInt(raw.priceRefillHeartsCoins, DEFAULT_ECONOMY_CONFIG.priceRefillHeartsCoins, ECONOMY_CLAMPS.priceRefillHeartsCoins),
    priceUnlimited30mCoins: clampInt(raw.priceUnlimited30mCoins, DEFAULT_ECONOMY_CONFIG.priceUnlimited30mCoins, ECONOMY_CLAMPS.priceUnlimited30mCoins),
    unlimited30mMinutes: clampInt(raw.unlimited30mMinutes, DEFAULT_ECONOMY_CONFIG.unlimited30mMinutes, ECONOMY_CLAMPS.unlimited30mMinutes),
    priceUnlimited1hCoins: clampInt(raw.priceUnlimited1hCoins, DEFAULT_ECONOMY_CONFIG.priceUnlimited1hCoins, ECONOMY_CLAMPS.priceUnlimited1hCoins),
    unlimited1hMinutes: clampInt(raw.unlimited1hMinutes, DEFAULT_ECONOMY_CONFIG.unlimited1hMinutes, ECONOMY_CLAMPS.unlimited1hMinutes),
    priceUnlimited24hCoins: clampInt(raw.priceUnlimited24hCoins, DEFAULT_ECONOMY_CONFIG.priceUnlimited24hCoins, ECONOMY_CLAMPS.priceUnlimited24hCoins),
    unlimited24hMinutes: clampInt(raw.unlimited24hMinutes, DEFAULT_ECONOMY_CONFIG.unlimited24hMinutes, ECONOMY_CLAMPS.unlimited24hMinutes),
    priceHammerCoins: clampInt(raw.priceHammerCoins, DEFAULT_ECONOMY_CONFIG.priceHammerCoins, ECONOMY_CLAMPS.priceHammerCoins),
    priceColorBombCoins: clampInt(raw.priceColorBombCoins, DEFAULT_ECONOMY_CONFIG.priceColorBombCoins, ECONOMY_CLAMPS.priceColorBombCoins),
    priceRowClearerCoins: clampInt(raw.priceRowClearerCoins, DEFAULT_ECONOMY_CONFIG.priceRowClearerCoins, ECONOMY_CLAMPS.priceRowClearerCoins),
    priceColClearerCoins: clampInt(raw.priceColClearerCoins, DEFAULT_ECONOMY_CONFIG.priceColClearerCoins, ECONOMY_CLAMPS.priceColClearerCoins),
    priceExtraMovesCoins: clampInt(raw.priceExtraMovesCoins, DEFAULT_ECONOMY_CONFIG.priceExtraMovesCoins, ECONOMY_CLAMPS.priceExtraMovesCoins),
    priceScoreSurgeCoins: clampInt(raw.priceScoreSurgeCoins, DEFAULT_ECONOMY_CONFIG.priceScoreSurgeCoins, ECONOMY_CLAMPS.priceScoreSurgeCoins),
    priceCandyMixerCoins: clampInt(raw.priceCandyMixerCoins, DEFAULT_ECONOMY_CONFIG.priceCandyMixerCoins, ECONOMY_CLAMPS.priceCandyMixerCoins),
    priceShuffleCoins: clampInt(raw.priceShuffleCoins, DEFAULT_ECONOMY_CONFIG.priceShuffleCoins, ECONOMY_CLAMPS.priceShuffleCoins),
    priceFishStarterPackCoins: clampInt(raw.priceFishStarterPackCoins, DEFAULT_ECONOMY_CONFIG.priceFishStarterPackCoins, ECONOMY_CLAMPS.priceFishStarterPackCoins),
    priceRoyalComboBundleCoins: clampInt(raw.priceRoyalComboBundleCoins, DEFAULT_ECONOMY_CONFIG.priceRoyalComboBundleCoins, ECONOMY_CLAMPS.priceRoyalComboBundleCoins),
    starCoinRewardPerStar: clampInt(raw.starCoinRewardPerStar, DEFAULT_ECONOMY_CONFIG.starCoinRewardPerStar, ECONOMY_CLAMPS.starCoinRewardPerStar),
    levelUnlockBonusCoins: clampInt(raw.levelUnlockBonusCoins, DEFAULT_ECONOMY_CONFIG.levelUnlockBonusCoins, ECONOMY_CLAMPS.levelUnlockBonusCoins),
    dailyRewardMultiplier: clampFloat(raw.dailyRewardMultiplier, DEFAULT_ECONOMY_CONFIG.dailyRewardMultiplier, ECONOMY_CLAMPS.dailyRewardMultiplier),
    missionTargetMultiplier: clampFloat(raw.missionTargetMultiplier, DEFAULT_ECONOMY_CONFIG.missionTargetMultiplier, ECONOMY_CLAMPS.missionTargetMultiplier),
    missionRewardMultiplier: clampFloat(raw.missionRewardMultiplier, DEFAULT_ECONOMY_CONFIG.missionRewardMultiplier, ECONOMY_CLAMPS.missionRewardMultiplier),
    levelDifficultyMultiplier: clampFloat(raw.levelDifficultyMultiplier, DEFAULT_ECONOMY_CONFIG.levelDifficultyMultiplier, ECONOMY_CLAMPS.levelDifficultyMultiplier),
    specialEventRewardMultiplier: clampFloat(raw.specialEventRewardMultiplier, DEFAULT_ECONOMY_CONFIG.specialEventRewardMultiplier, ECONOMY_CLAMPS.specialEventRewardMultiplier),
    coinPackages: sanitizeCoinPackages(raw.coinPackages),
  };
}

export function sanitizeEconomyPatch(
  patch: Record<string, unknown>,
  current: AegisEconomyConfig
): AegisEconomyConfig {
  return {
    maxHearts: patch.maxHearts !== undefined ? clampInt(patch.maxHearts, current.maxHearts, ECONOMY_CLAMPS.maxHearts) : current.maxHearts,
    heartRegenSeconds: patch.heartRegenSeconds !== undefined ? clampInt(patch.heartRegenSeconds, current.heartRegenSeconds, ECONOMY_CLAMPS.heartRegenSeconds) : current.heartRegenSeconds,
    priceHeart1Coins: patch.priceHeart1Coins !== undefined ? clampInt(patch.priceHeart1Coins, current.priceHeart1Coins, ECONOMY_CLAMPS.priceHeart1Coins) : current.priceHeart1Coins,
    priceHeart3Coins: patch.priceHeart3Coins !== undefined ? clampInt(patch.priceHeart3Coins, current.priceHeart3Coins, ECONOMY_CLAMPS.priceHeart3Coins) : current.priceHeart3Coins,
    priceRefillHeartsCoins: patch.priceRefillHeartsCoins !== undefined ? clampInt(patch.priceRefillHeartsCoins, current.priceRefillHeartsCoins, ECONOMY_CLAMPS.priceRefillHeartsCoins) : current.priceRefillHeartsCoins,
    priceUnlimited30mCoins: patch.priceUnlimited30mCoins !== undefined ? clampInt(patch.priceUnlimited30mCoins, current.priceUnlimited30mCoins, ECONOMY_CLAMPS.priceUnlimited30mCoins) : current.priceUnlimited30mCoins,
    unlimited30mMinutes: patch.unlimited30mMinutes !== undefined ? clampInt(patch.unlimited30mMinutes, current.unlimited30mMinutes, ECONOMY_CLAMPS.unlimited30mMinutes) : current.unlimited30mMinutes,
    priceUnlimited1hCoins: patch.priceUnlimited1hCoins !== undefined ? clampInt(patch.priceUnlimited1hCoins, current.priceUnlimited1hCoins, ECONOMY_CLAMPS.priceUnlimited1hCoins) : current.priceUnlimited1hCoins,
    unlimited1hMinutes: patch.unlimited1hMinutes !== undefined ? clampInt(patch.unlimited1hMinutes, current.unlimited1hMinutes, ECONOMY_CLAMPS.unlimited1hMinutes) : current.unlimited1hMinutes,
    priceUnlimited24hCoins: patch.priceUnlimited24hCoins !== undefined ? clampInt(patch.priceUnlimited24hCoins, current.priceUnlimited24hCoins, ECONOMY_CLAMPS.priceUnlimited24hCoins) : current.priceUnlimited24hCoins,
    unlimited24hMinutes: patch.unlimited24hMinutes !== undefined ? clampInt(patch.unlimited24hMinutes, current.unlimited24hMinutes, ECONOMY_CLAMPS.unlimited24hMinutes) : current.unlimited24hMinutes,
    priceHammerCoins: patch.priceHammerCoins !== undefined ? clampInt(patch.priceHammerCoins, current.priceHammerCoins, ECONOMY_CLAMPS.priceHammerCoins) : current.priceHammerCoins,
    priceColorBombCoins: patch.priceColorBombCoins !== undefined ? clampInt(patch.priceColorBombCoins, current.priceColorBombCoins, ECONOMY_CLAMPS.priceColorBombCoins) : current.priceColorBombCoins,
    priceRowClearerCoins: patch.priceRowClearerCoins !== undefined ? clampInt(patch.priceRowClearerCoins, current.priceRowClearerCoins, ECONOMY_CLAMPS.priceRowClearerCoins) : current.priceRowClearerCoins,
    priceColClearerCoins: patch.priceColClearerCoins !== undefined ? clampInt(patch.priceColClearerCoins, current.priceColClearerCoins, ECONOMY_CLAMPS.priceColClearerCoins) : current.priceColClearerCoins,
    priceExtraMovesCoins: patch.priceExtraMovesCoins !== undefined ? clampInt(patch.priceExtraMovesCoins, current.priceExtraMovesCoins, ECONOMY_CLAMPS.priceExtraMovesCoins) : current.priceExtraMovesCoins,
    priceScoreSurgeCoins: patch.priceScoreSurgeCoins !== undefined ? clampInt(patch.priceScoreSurgeCoins, current.priceScoreSurgeCoins, ECONOMY_CLAMPS.priceScoreSurgeCoins) : current.priceScoreSurgeCoins,
    priceCandyMixerCoins: patch.priceCandyMixerCoins !== undefined ? clampInt(patch.priceCandyMixerCoins, current.priceCandyMixerCoins, ECONOMY_CLAMPS.priceCandyMixerCoins) : current.priceCandyMixerCoins,
    priceShuffleCoins: patch.priceShuffleCoins !== undefined ? clampInt(patch.priceShuffleCoins, current.priceShuffleCoins, ECONOMY_CLAMPS.priceShuffleCoins) : current.priceShuffleCoins,
    priceFishStarterPackCoins: patch.priceFishStarterPackCoins !== undefined ? clampInt(patch.priceFishStarterPackCoins, current.priceFishStarterPackCoins, ECONOMY_CLAMPS.priceFishStarterPackCoins) : current.priceFishStarterPackCoins,
    priceRoyalComboBundleCoins: patch.priceRoyalComboBundleCoins !== undefined ? clampInt(patch.priceRoyalComboBundleCoins, current.priceRoyalComboBundleCoins, ECONOMY_CLAMPS.priceRoyalComboBundleCoins) : current.priceRoyalComboBundleCoins,
    starCoinRewardPerStar: patch.starCoinRewardPerStar !== undefined ? clampInt(patch.starCoinRewardPerStar, current.starCoinRewardPerStar, ECONOMY_CLAMPS.starCoinRewardPerStar) : current.starCoinRewardPerStar,
    levelUnlockBonusCoins: patch.levelUnlockBonusCoins !== undefined ? clampInt(patch.levelUnlockBonusCoins, current.levelUnlockBonusCoins, ECONOMY_CLAMPS.levelUnlockBonusCoins) : current.levelUnlockBonusCoins,
    dailyRewardMultiplier: patch.dailyRewardMultiplier !== undefined ? clampFloat(patch.dailyRewardMultiplier, current.dailyRewardMultiplier, ECONOMY_CLAMPS.dailyRewardMultiplier) : current.dailyRewardMultiplier,
    missionTargetMultiplier: patch.missionTargetMultiplier !== undefined ? clampFloat(patch.missionTargetMultiplier, current.missionTargetMultiplier, ECONOMY_CLAMPS.missionTargetMultiplier) : current.missionTargetMultiplier,
    missionRewardMultiplier: patch.missionRewardMultiplier !== undefined ? clampFloat(patch.missionRewardMultiplier, current.missionRewardMultiplier, ECONOMY_CLAMPS.missionRewardMultiplier) : current.missionRewardMultiplier,
    levelDifficultyMultiplier: patch.levelDifficultyMultiplier !== undefined ? clampFloat(patch.levelDifficultyMultiplier, current.levelDifficultyMultiplier, ECONOMY_CLAMPS.levelDifficultyMultiplier) : current.levelDifficultyMultiplier,
    specialEventRewardMultiplier: patch.specialEventRewardMultiplier !== undefined ? clampFloat(patch.specialEventRewardMultiplier, current.specialEventRewardMultiplier, ECONOMY_CLAMPS.specialEventRewardMultiplier) : current.specialEventRewardMultiplier,
    coinPackages: patch.coinPackages !== undefined ? sanitizeCoinPackages(patch.coinPackages, current.coinPackages) : current.coinPackages,
  };
}
