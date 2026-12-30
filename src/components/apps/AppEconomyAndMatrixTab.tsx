import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  Heart,
  Info,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { useToast } from '../common/Toast';
import { apiRequest } from '../../lib/api';
import {
  CANDY_CONTROL_MATRIX,
  CANDY_ROYAL_200_SPEC,
  CANDY_SPEC_UNVERIFIED_ITEMS,
} from '../../lib/candySpec';
import {
  DEFAULT_ECONOMY_CONFIG,
  ECONOMY_CLAMPS,
  type AegisEconomyConfig,
  type EconomyCoinPackage,
} from '../../lib/economyConfig';

interface AppEconomyAndMatrixTabProps {
  appId: number;
  appName: string;
  packageName: string;
  currentVersion: string;
  versionCode: number;
  firebaseProjectId: string;
  rewardedAdUnitId: string;
  economy?: AegisEconomyConfig;
  canManage: boolean;
  onSaved: () => Promise<void> | void;
}

export const AppEconomyAndMatrixTab: React.FC<AppEconomyAndMatrixTabProps> = ({
  appId,
  appName,
  packageName,
  currentVersion,
  versionCode,
  firebaseProjectId,
  rewardedAdUnitId,
  economy,
  canManage,
  onSaved,
}) => {
  const { pushToast } = useToast();
  const isCandy = packageName.toLowerCase() === CANDY_ROYAL_200_SPEC.packageName;

  const [draft, setDraft] = useState<AegisEconomyConfig>(() =>
    economy ? { ...economy, coinPackages: economy.coinPackages.map((p) => ({ ...p })) } : DEFAULT_ECONOMY_CONFIG
  );
  const [saving, setSaving] = useState(false);
  const [matrixFilter, setMatrixFilter] = useState<'ALL' | 'A' | 'B' | 'C'>('ALL');
  const [showJsonPreview, setShowJsonPreview] = useState(false);

  useEffect(() => {
    if (economy) {
      setDraft({ ...economy, coinPackages: economy.coinPackages.map((p) => ({ ...p })) });
    }
  }, [economy]);

  const setNum = (key: keyof AegisEconomyConfig, raw: string) => {
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    setDraft((prev) => ({ ...prev, [key]: num }));
  };

  const updatePack = (index: number, patch: Partial<EconomyCoinPackage>) => {
    setDraft((prev) => ({
      ...prev,
      coinPackages: prev.coinPackages.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  };

  const addPack = () => {
    setDraft((prev) => {
      if (prev.coinPackages.length >= 12) return prev;
      return {
        ...prev,
        coinPackages: [
          ...prev.coinPackages,
          {
            id: `coins_pack_${prev.coinPackages.length + 1}`,
            title: 'New Coin Pack',
            coins: 500,
            gemCost: 50,
            bonusLabel: '',
            badge: '',
          },
        ],
      };
    });
  };

  const removePack = (index: number) => {
    setDraft((prev) => {
      if (prev.coinPackages.length <= 1) return prev;
      return {
        ...prev,
        coinPackages: prev.coinPackages.filter((_, i) => i !== index),
      };
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        remoteConfig?: { economy?: AegisEconomyConfig };
      }>(`/apps/${appId}/remote-config`, {
        method: 'PUT',
        body: JSON.stringify({ economy: draft }),
      });
      if (res.remoteConfig?.economy) {
        setDraft({
          ...res.remoteConfig.economy,
          coinPackages: res.remoteConfig.economy.coinPackages.map((p) => ({ ...p })),
        });
      }
      pushToast({
        type: 'success',
        title: 'Economy config saved & clamped',
        description: 'Live on GET /api/v1/sdk/remote-config with Cache-Control: no-store.',
      });
      await onSaved();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Could not save economy config',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const versionMismatch =
    isCandy &&
    (versionCode !== CANDY_ROYAL_200_SPEC.versionCode ||
      currentVersion !== CANDY_ROYAL_200_SPEC.versionName);
  const firebaseMismatch =
    isCandy &&
    firebaseProjectId.trim().length > 0 &&
    firebaseProjectId.trim() !== CANDY_ROYAL_200_SPEC.firebaseProjectId;

  const filteredMatrix =
    matrixFilter === 'ALL'
      ? CANDY_CONTROL_MATRIX
      : CANDY_CONTROL_MATRIX.filter((row) => row.category === matrixFilter);

  const numField = (
    label: string,
    key: keyof AegisEconomyConfig,
    [min, max]: readonly [number, number]
  ) => (
    <div key={String(key)}>
      <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
        {label}
      </label>
      <input
        type="number"
        min={min}
        max={max}
        disabled={!canManage}
        value={draft[key] as number}
        onChange={(e) => setNum(key, e.target.value)}
        className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950"
      />
      <p className="mt-0.5 font-mono text-[10px] text-slate-400">
        Range: {min}–{max}
      </p>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Drift & Conflict Safety Banner */}
      {isCandy && (versionMismatch || firebaseMismatch || Boolean(rewardedAdUnitId)) && (
        <section className="space-y-2 rounded-xl border border-amber-300 bg-amber-50/75 p-4 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/35 dark:text-amber-100">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1.5">
              <p className="font-semibold">
                Official Royal 200 Specification Audit — Manual Confirmation Required
              </p>
              {versionMismatch && (
                <p>
                  • <strong>Version Baseline Drift:</strong> Panel currently stores{' '}
                  <code className="font-mono">{currentVersion}</code> (code{' '}
                  <code className="font-mono">{versionCode}</code>), while the verified APK spec is{' '}
                  <code className="font-mono">{CANDY_ROYAL_200_SPEC.versionName}</code> (code{' '}
                  <code className="font-mono">{CANDY_ROYAL_200_SPEC.versionCode}</code>,{' '}
                  {CANDY_ROYAL_200_SPEC.totalLevels} levels). Existing DB values were preserved and NOT auto-overwritten.
                </p>
              )}
              {firebaseMismatch && (
                <p>
                  • <strong>Firebase Project Conflict (Blocked Until Confirmed):</strong> Panel stores{' '}
                  <code className="font-mono">{firebaseProjectId}</code>, while the official spec reports{' '}
                  <code className="font-mono">{CANDY_ROYAL_200_SPEC.firebaseProjectId}</code> (project #{CANDY_ROYAL_200_SPEC.firebaseProjectNumber}). Push credentials were NOT changed.
                </p>
              )}
              {rewardedAdUnitId && (
                <p>
                  • <strong>Rewarded Ad Unit Notice:</strong> Spec recommends keeping{' '}
                  <code className="font-mono">rewardedAdUnitId</code> empty until a real non-sample unit ID is verified.
                </p>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Category A — Live Economy & Hearts Editor */}
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              <Coins className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              Category A — Live Economy, Hearts &amp; Shop Prices ({appName})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Served live inside <code className="font-mono">GET /api/v1/sdk/remote-config</code> (<code className="font-mono">economy</code>) with exact Section 5.3 server-side clamps. Zero APK update needed.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setShowJsonPreview((prev) => !prev)}
              className="h-9 rounded-lg border border-slate-200 px-3 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              {showJsonPreview ? 'Hide JSON' : 'Preview JSON'}
            </button>
            {canManage && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...DEFAULT_ECONOMY_CONFIG,
                      coinPackages: DEFAULT_ECONOMY_CONFIG.coinPackages.map((p) => ({ ...p })),
                    })
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Load Spec Defaults
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? 'Saving...' : 'Save Economy Config'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Hearts & Unlimited Lives */}
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/60">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
            <Heart className="h-3.5 w-3.5 text-rose-500" />
            Lives / Hearts &amp; Unlimited Passes
          </h3>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {numField('Max Hearts', 'maxHearts', ECONOMY_CLAMPS.maxHearts)}
            {numField('Regen (sec)', 'heartRegenSeconds', ECONOMY_CLAMPS.heartRegenSeconds)}
            {numField('1 Heart (coins)', 'priceHeart1Coins', ECONOMY_CLAMPS.priceHeart1Coins)}
            {numField('3 Hearts (coins)', 'priceHeart3Coins', ECONOMY_CLAMPS.priceHeart3Coins)}
            {numField('Refill All (coins)', 'priceRefillHeartsCoins', ECONOMY_CLAMPS.priceRefillHeartsCoins)}
            {numField('Unlim 30m (coins)', 'priceUnlimited30mCoins', ECONOMY_CLAMPS.priceUnlimited30mCoins)}
            {numField('Unlim 30m (min)', 'unlimited30mMinutes', ECONOMY_CLAMPS.unlimited30mMinutes)}
            {numField('Unlim 1h (coins)', 'priceUnlimited1hCoins', ECONOMY_CLAMPS.priceUnlimited1hCoins)}
            {numField('Unlim 1h (min)', 'unlimited1hMinutes', ECONOMY_CLAMPS.unlimited1hMinutes)}
            {numField('Unlim 24h (coins)', 'priceUnlimited24hCoins', ECONOMY_CLAMPS.priceUnlimited24hCoins)}
            {numField('Unlim 24h (min)', 'unlimited24hMinutes', ECONOMY_CLAMPS.unlimited24hMinutes)}
          </div>
        </div>

        {/* Boosters, Bundles & Level Rewards */}
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/60">
          <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Boosters, Special Bundles &amp; Level Completion Rewards
          </h3>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {numField('Hammer', 'priceHammerCoins', ECONOMY_CLAMPS.priceHammerCoins)}
            {numField('Color Bomb', 'priceColorBombCoins', ECONOMY_CLAMPS.priceColorBombCoins)}
            {numField('Row Clearer', 'priceRowClearerCoins', ECONOMY_CLAMPS.priceRowClearerCoins)}
            {numField('Col Clearer', 'priceColClearerCoins', ECONOMY_CLAMPS.priceColClearerCoins)}
            {numField('Extra Moves', 'priceExtraMovesCoins', ECONOMY_CLAMPS.priceExtraMovesCoins)}
            {numField('Score Surge', 'priceScoreSurgeCoins', ECONOMY_CLAMPS.priceScoreSurgeCoins)}
            {numField('Candy Mixer', 'priceCandyMixerCoins', ECONOMY_CLAMPS.priceCandyMixerCoins)}
            {numField('Shuffle', 'priceShuffleCoins', ECONOMY_CLAMPS.priceShuffleCoins)}
            {numField('Fish Starter', 'priceFishStarterPackCoins', ECONOMY_CLAMPS.priceFishStarterPackCoins)}
            {numField('Royal Combo', 'priceRoyalComboBundleCoins', ECONOMY_CLAMPS.priceRoyalComboBundleCoins)}
            {numField('Coins / Star', 'starCoinRewardPerStar', ECONOMY_CLAMPS.starCoinRewardPerStar)}
            {numField('Unlock Bonus', 'levelUnlockBonusCoins', ECONOMY_CLAMPS.levelUnlockBonusCoins)}
          </div>
        </div>

        {/* Coin Packages */}
        <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Gem-to-Coin Packages ({draft.coinPackages.length}/12)
            </h3>
            {canManage && draft.coinPackages.length < 12 && (
              <button
                type="button"
                onClick={addPack}
                className="inline-flex h-7 items-center gap-1 rounded border border-slate-300 bg-white px-2.5 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
              >
                <Plus className="h-3 w-3" />
                Add Pack
              </button>
            )}
          </div>
          <div className="grid gap-2">
            {draft.coinPackages.map((pack, idx) => (
              <div
                key={`${pack.id}-${idx}`}
                className="grid items-center gap-2 rounded-lg border border-slate-200 bg-white p-2.5 sm:grid-cols-12 dark:border-slate-800 dark:bg-slate-900"
              >
                <input
                  disabled={!canManage}
                  value={pack.id}
                  onChange={(e) => updatePack(idx, { id: e.target.value })}
                  placeholder="id"
                  className="h-8 rounded border border-slate-200 px-2 font-mono text-[11px] sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  disabled={!canManage}
                  value={pack.title}
                  onChange={(e) => updatePack(idx, { title: e.target.value })}
                  placeholder="Title"
                  className="h-8 rounded border border-slate-200 px-2 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  type="number"
                  min={10}
                  max={50000}
                  disabled={!canManage}
                  value={pack.coins}
                  onChange={(e) => updatePack(idx, { coins: Number(e.target.value) || 0 })}
                  placeholder="Coins"
                  className="h-8 rounded border border-slate-200 px-2 font-mono text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  type="number"
                  min={1}
                  max={10000}
                  disabled={!canManage}
                  value={pack.gemCost}
                  onChange={(e) => updatePack(idx, { gemCost: Number(e.target.value) || 0 })}
                  placeholder="Gems"
                  className="h-8 rounded border border-slate-200 px-2 font-mono text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  disabled={!canManage}
                  value={pack.bonusLabel}
                  onChange={(e) => updatePack(idx, { bonusLabel: e.target.value })}
                  placeholder="Bonus label"
                  className="h-8 rounded border border-slate-200 px-2 text-[11px] sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                />
                <div className="flex items-center justify-end gap-1 sm:col-span-2">
                  <input
                    disabled={!canManage}
                    value={pack.badge}
                    onChange={(e) => updatePack(idx, { badge: e.target.value })}
                    placeholder="Badge"
                    className="h-8 w-full rounded border border-slate-200 px-2 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                  />
                  {canManage && draft.coinPackages.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Remove ${pack.title}`}
                      onClick={() => removePack(idx)}
                      className="rounded border border-slate-200 p-1.5 text-slate-400 hover:text-red-600 dark:border-slate-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Parsed-only Category C multipliers honesty box */}
        <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
          <span>
            <strong>Category C Multipliers (Parsed Only — Not Wired in APK v2.1.0-royal-200):</strong>{' '}
            <code className="font-mono">dailyRewardMultiplier</code> ({draft.dailyRewardMultiplier}),{' '}
            <code className="font-mono">missionTargetMultiplier</code> ({draft.missionTargetMultiplier}),{' '}
            <code className="font-mono">missionRewardMultiplier</code> ({draft.missionRewardMultiplier}),{' '}
            <code className="font-mono">levelDifficultyMultiplier</code> ({draft.levelDifficultyMultiplier}), and{' '}
            <code className="font-mono">specialEventRewardMultiplier</code> ({draft.specialEventRewardMultiplier}) are preserved in JSON at <code className="font-mono">1.0</code> default and intentionally kept read-only until a future APK wires them in <code className="font-mono">GameViewModel</code> and <code className="font-mono">MissionsScreen</code>.
          </span>
        </div>

        {showJsonPreview && (
          <pre className="max-h-64 overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] text-slate-100">
            {JSON.stringify({ economy: draft }, null, 2)}
          </pre>
        )}
      </section>

      {/* Category A / B / C Remote Control Matrix */}
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Remote Control Matrix (Category A / B / C)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Strict honesty mapping against the verified Candy Mind Match — Royal 200 (<code className="font-mono">v2.1.0-royal-200 / Build 15</code>) source audit.
            </p>
          </div>
          <div className="inline-flex rounded-lg bg-slate-100 p-1 text-xs dark:bg-slate-950">
            {(['ALL', 'A', 'B', 'C'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setMatrixFilter(cat)}
                className={`rounded-md px-3 py-1 font-medium ${
                  matrixFilter === cat
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {cat === 'ALL' ? 'All' : `Cat ${cat}`}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950">
                <th className="px-3 py-2.5 font-medium">Category</th>
                <th className="px-3 py-2.5 font-medium">Feature</th>
                <th className="px-3 py-2.5 font-medium">Endpoint / Hook</th>
                <th className="px-3 py-2.5 font-medium">Status</th>
                <th className="px-3 py-2.5 font-medium">Honest Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredMatrix.map((row) => (
                <tr key={`${row.category}-${row.feature}`} className="align-top">
                  <td className="px-3 py-2.5 font-mono font-semibold">
                    <span
                      className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] ${
                        row.category === 'A'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : row.category === 'B'
                            ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300'
                            : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'
                      }`}
                    >
                      Cat {row.category}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                    {row.feature}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                    {row.endpointOrHook}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium">
                      {row.requiresApkUpdate ? (
                        <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      )}
                      {row.status}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-[11px] text-slate-600 dark:text-slate-400">
                    {row.adminNote}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 9 Unverified Items */}
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
          Section 9 — Unverified Items &amp; Audit Scope Transparency ({CANDY_SPEC_UNVERIFIED_ITEMS.length})
        </h2>
        <div className="grid gap-2.5 md:grid-cols-2">
          {CANDY_SPEC_UNVERIFIED_ITEMS.map((entry) => (
            <div
              key={entry.item}
              className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-xs dark:border-slate-800 dark:bg-slate-950"
            >
              <p className="font-semibold text-slate-900 dark:text-slate-100">{entry.item}</p>
              <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">{entry.reason}</p>
              <p className="mt-1 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                Safe Action: {entry.safeGuidance}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
