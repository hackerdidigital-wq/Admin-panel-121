export const MISSED_STREAK_RULES = ['reset_to_day_1', 'pause', 'grace_1_day'] as const;
export type MissedStreakRule = (typeof MISSED_STREAK_RULES)[number];

export interface DailyRewardTier {
  day: number;
  label: string;
  coins: number;
  boosters: number;
  mixers: number;
}

export interface DailyRewardsConfig {
  daily_bonus_enabled: boolean;
  '2x_ad_multiplier_enabled': boolean;
  reset_timezone: string;
  rollover_hour: number;
  missed_streak_rule: MissedStreakRule;
  tiers: DailyRewardTier[];
  updated_at?: string;
}

export const DEFAULT_DAILY_REWARD_TIERS: DailyRewardTier[] = [
  { day: 1, label: 'Day 1', coins: 100, boosters: 0, mixers: 0 },
  { day: 2, label: 'Day 2', coins: 150, boosters: 1, mixers: 0 },
  { day: 3, label: 'Day 3', coins: 200, boosters: 1, mixers: 1 },
  { day: 4, label: 'Day 4', coins: 250, boosters: 2, mixers: 1 },
  { day: 5, label: 'Day 5', coins: 350, boosters: 2, mixers: 1 },
  { day: 6, label: 'Day 6', coins: 500, boosters: 3, mixers: 2 },
  { day: 7, label: 'Day 7 Jackpot', coins: 1000, boosters: 4, mixers: 3 },
];

export const DEFAULT_DAILY_REWARDS_CONFIG: DailyRewardsConfig = {
  daily_bonus_enabled: true,
  '2x_ad_multiplier_enabled': true,
  reset_timezone: 'UTC',
  rollover_hour: 0,
  missed_streak_rule: 'reset_to_day_1',
  tiers: DEFAULT_DAILY_REWARD_TIERS,
};

export function isValidIanaTimezone(tz: string): boolean {
  const clean = tz.trim();
  if (!clean || clean.length > 64) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: clean });
    return true;
  } catch {
    return false;
  }
}

function asNonNegativeInt(raw: unknown): number | null {
  if (typeof raw === 'boolean') return null;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 1_000_000) return null;
  return n;
}

export function validateAndNormalizeDailyRewardsInput(
  raw: unknown,
  fallback: DailyRewardsConfig = DEFAULT_DAILY_REWARDS_CONFIG
): { ok: true; value: DailyRewardsConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Daily rewards config must be a JSON object.' };
  }
  const input = raw as Record<string, unknown>;

  const dailyBonusEnabled =
    input.daily_bonus_enabled !== undefined
      ? typeof input.daily_bonus_enabled === 'boolean'
        ? input.daily_bonus_enabled
        : null
      : fallback.daily_bonus_enabled;
  if (dailyBonusEnabled === null) {
    return { ok: false, error: 'daily_bonus_enabled must be a boolean.' };
  }

  const rawMultiplier = input['2x_ad_multiplier_enabled'];
  const multiplierEnabled =
    rawMultiplier !== undefined
      ? typeof rawMultiplier === 'boolean'
        ? rawMultiplier
        : null
      : fallback['2x_ad_multiplier_enabled'];
  if (multiplierEnabled === null) {
    return { ok: false, error: '2x_ad_multiplier_enabled must be a boolean.' };
  }

  const resetTimezone =
    input.reset_timezone !== undefined
      ? typeof input.reset_timezone === 'string'
        ? input.reset_timezone.trim()
        : ''
      : fallback.reset_timezone;
  if (!isValidIanaTimezone(resetTimezone)) {
    return {
      ok: false,
      error: `Invalid reset_timezone "${resetTimezone}". Use a valid IANA timezone such as "UTC" or "Asia/Kolkata".`,
    };
  }

  let rolloverHour = fallback.rollover_hour;
  if (input.rollover_hour !== undefined) {
    const parsed = asNonNegativeInt(input.rollover_hour);
    if (parsed === null || parsed > 23) {
      return { ok: false, error: 'rollover_hour must be an integer between 0 and 23.' };
    }
    rolloverHour = parsed;
  }

  const rawRule =
    input.missed_streak_rule !== undefined
      ? typeof input.missed_streak_rule === 'string'
        ? input.missed_streak_rule.trim().toLowerCase()
        : ''
      : fallback.missed_streak_rule;
  if (!(MISSED_STREAK_RULES as readonly string[]).includes(rawRule)) {
    return {
      ok: false,
      error: `Invalid missed_streak_rule "${rawRule}". Allowed: ${MISSED_STREAK_RULES.join(', ')}.`,
    };
  }

  let tiers = fallback.tiers;
  if (input.tiers !== undefined) {
    if (!Array.isArray(input.tiers) || input.tiers.length !== 7) {
      return { ok: false, error: 'tiers must contain exactly 7 daily reward entries (days 1 through 7).' };
    }
    const normalized: DailyRewardTier[] = [];
    const seenDays = new Set<number>();
    for (let i = 0; i < input.tiers.length; i++) {
      const entry = input.tiers[i];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `tiers[${i}] must be an object.` };
      }
      const obj = entry as Record<string, unknown>;
      const day = obj.day !== undefined ? asNonNegativeInt(obj.day) : i + 1;
      if (day === null || day < 1 || day > 7) {
        return { ok: false, error: `tiers[${i}].day must be an integer between 1 and 7.` };
      }
      if (seenDays.has(day)) {
        return { ok: false, error: `Duplicate day ${day} in daily reward tiers.` };
      }
      seenDays.add(day);

      const coins = asNonNegativeInt(obj.coins);
      const boosters = asNonNegativeInt(obj.boosters);
      const mixers = asNonNegativeInt(obj.mixers);
      if (coins === null) {
        return { ok: false, error: `tiers[day ${day}].coins must be a non-negative integer.` };
      }
      if (boosters === null) {
        return { ok: false, error: `tiers[day ${day}].boosters must be a non-negative integer.` };
      }
      if (mixers === null) {
        return { ok: false, error: `tiers[day ${day}].mixers must be a non-negative integer.` };
      }
      const label =
        typeof obj.label === 'string' && obj.label.trim()
          ? obj.label.trim().slice(0, 48)
          : `Day ${day}`;
      normalized.push({ day, label, coins, boosters, mixers });
    }
    normalized.sort((a, b) => a.day - b.day);
    tiers = normalized;
  }

  return {
    ok: true,
    value: {
      daily_bonus_enabled: dailyBonusEnabled,
      '2x_ad_multiplier_enabled': multiplierEnabled,
      reset_timezone: resetTimezone,
      rollover_hour: rolloverHour,
      missed_streak_rule: rawRule as MissedStreakRule,
      tiers,
      updated_at: new Date().toISOString(),
    },
  };
}

export function extractDailyRewardsConfig(
  settingsJson: unknown,
  fallbackDailyBonusEnabled?: boolean
): DailyRewardsConfig {
  const settings =
    settingsJson && typeof settingsJson === 'object' && !Array.isArray(settingsJson)
      ? (settingsJson as Record<string, unknown>)
      : {};
  const adControls =
    settings.adControls && typeof settings.adControls === 'object' && !Array.isArray(settings.adControls)
      ? (settings.adControls as Record<string, unknown>)
      : {};
  const storedBonusFlag =
    typeof adControls.daily_bonus_enabled === 'boolean'
      ? adControls.daily_bonus_enabled
      : fallbackDailyBonusEnabled ?? true;

  const rawDaily = settings.dailyRewards;
  if (!rawDaily || typeof rawDaily !== 'object' || Array.isArray(rawDaily)) {
    return {
      ...DEFAULT_DAILY_REWARDS_CONFIG,
      daily_bonus_enabled: storedBonusFlag,
      tiers: DEFAULT_DAILY_REWARD_TIERS.map((t) => ({ ...t })),
    };
  }

  const parsed = validateAndNormalizeDailyRewardsInput(rawDaily, {
    ...DEFAULT_DAILY_REWARDS_CONFIG,
    daily_bonus_enabled: storedBonusFlag,
    tiers: DEFAULT_DAILY_REWARD_TIERS.map((t) => ({ ...t })),
  });
  if (!parsed.ok) {
    return {
      ...DEFAULT_DAILY_REWARDS_CONFIG,
      daily_bonus_enabled: storedBonusFlag,
      tiers: DEFAULT_DAILY_REWARD_TIERS.map((t) => ({ ...t })),
    };
  }

  const storedUpdatedAt =
    typeof (rawDaily as Record<string, unknown>).updated_at === 'string'
      ? String((rawDaily as Record<string, unknown>).updated_at)
      : undefined;
  return {
    ...parsed.value,
    updated_at: storedUpdatedAt,
  };
}

export function withDailyRewardsSettings(
  settingsJson: unknown,
  config: DailyRewardsConfig
): Record<string, unknown> {
  const base =
    settingsJson && typeof settingsJson === 'object' && !Array.isArray(settingsJson)
      ? { ...(settingsJson as Record<string, unknown>) }
      : {};
  const existingAdControls =
    base.adControls && typeof base.adControls === 'object' && !Array.isArray(base.adControls)
      ? { ...(base.adControls as Record<string, unknown>) }
      : {};
  existingAdControls.daily_bonus_enabled = config.daily_bonus_enabled;
  return {
    ...base,
    adControls: existingAdControls,
    dailyRewards: {
      daily_bonus_enabled: config.daily_bonus_enabled,
      '2x_ad_multiplier_enabled': config['2x_ad_multiplier_enabled'],
      reset_timezone: config.reset_timezone,
      rollover_hour: config.rollover_hour,
      missed_streak_rule: config.missed_streak_rule,
      tiers: config.tiers.map((t) => ({ ...t })),
      updated_at: config.updated_at ?? new Date().toISOString(),
    },
  };
}
