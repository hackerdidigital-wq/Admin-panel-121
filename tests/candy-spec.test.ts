import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import { handleApiRequest } from '../src/worker/app.ts';
import type { WorkerEnv } from '../src/worker/types.ts';
import {
  DEFAULT_ECONOMY_CONFIG,
  extractEconomyConfig,
  sanitizeEconomyPatch,
} from '../src/lib/economyConfig.ts';
import {
  CANDY_CONTROL_MATRIX,
  CANDY_ROYAL_200_SPEC,
  CANDY_SPEC_UNVERIFIED_ITEMS,
} from '../src/lib/candySpec.ts';

function extractCookieValue(res: Response, name = 'aegis_session'): string {
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(new RegExp(`${name}=([^;]+)`));
  return match ? `${name}=${match[1]}` : '';
}

test('economyConfig enforces exact Royal 200 Section 5.3 validation clamps', () => {
  const clamped = sanitizeEconomyPatch(
    {
      maxHearts: 99,
      heartRegenSeconds: 5,
      priceHammerCoins: 999999,
      priceRoyalComboBundleCoins: 1,
      starCoinRewardPerStar: 500,
      levelUnlockBonusCoins: -10,
      dailyRewardMultiplier: 9.9,
      missionTargetMultiplier: 0.01,
      coinPackages: [
        { id: 'Pack A!', title: 'Mega', coins: 999999, gemCost: 0, bonusLabel: 'Huge', badge: 'VIP' },
      ],
    },
    DEFAULT_ECONOMY_CONFIG
  );

  assert.equal(clamped.maxHearts, 10);
  assert.equal(clamped.heartRegenSeconds, 30);
  assert.equal(clamped.priceHammerCoins, 5000);
  assert.equal(clamped.priceRoyalComboBundleCoins, 50);
  assert.equal(clamped.starCoinRewardPerStar, 200);
  assert.equal(clamped.levelUnlockBonusCoins, 0);
  assert.equal(clamped.dailyRewardMultiplier, 5);
  assert.equal(clamped.missionTargetMultiplier, 0.5);
  assert.equal(clamped.coinPackages.length, 1);
  assert.equal(clamped.coinPackages[0].coins, 50000);
  assert.equal(clamped.coinPackages[0].gemCost, 1);

  const extracted = extractEconomyConfig({ economyConfig: clamped });
  assert.equal(extracted.maxHearts, 10);
  assert.equal(CANDY_ROYAL_200_SPEC.versionCode, 15);
  assert.equal(CANDY_ROYAL_200_SPEC.totalLevels, 200);
  assert.ok(CANDY_CONTROL_MATRIX.some((r) => r.category === 'A'));
  assert.ok(CANDY_CONTROL_MATRIX.some((r) => r.category === 'B'));
  assert.ok(CANDY_CONTROL_MATRIX.some((r) => r.category === 'C'));
  assert.equal(CANDY_SPEC_UNVERIFIED_ITEMS.length, 8);
});

test('Candy Mind Match remote-config serves economy, adConfig, applicationMgmt with Cache-Control: no-store and persists clamped updates', async () => {
  const { d1, raw } = createLocalD1Database(':memory:');
  const env: WorkerEnv = { DB: d1, APP_ENV: 'test' };
  try {
    const setupRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/setup', {
        method: 'POST',
        headers: { host: 'localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@aegis.local',
          password: 'StrongPassword#2026!',
          displayName: 'Test Admin',
        }),
      }),
      env
    );
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);
    const csrf = ((await setupRes.json()) as { csrfToken: string }).csrfToken;

    const createRes = await handleApiRequest(
      new Request('http://localhost:3000/api/apps', {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          app_name: 'Candy Mind Match — Royal 200',
          package_name: 'com.cyberking.candymindmatch',
          platform: 'android',
          version_name: '2.1.0-royal-200',
          version_code: 15,
        }),
      }),
      env
    );
    assert.equal(createRes.status, 201);
    const appId = ((await createRes.json()) as { app: { id: number } }).app.id;

    // Update economy config via PUT /api/apps/:id/remote-config (include out-of-bounds values to confirm clamping)
    const putRes = await handleApiRequest(
      new Request(`http://localhost:3000/api/apps/${appId}/remote-config`, {
        method: 'PUT',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          economy: {
            maxHearts: 8,
            heartRegenSeconds: 180,
            priceHammerCoins: 120,
            starCoinRewardPerStar: 999, // clamped to 200
          },
        }),
      }),
      env
    );
    assert.equal(putRes.status, 200);

    // Fetch live SDK remote-config and assert Cache-Control: no-store + camelCase Royal 200 sections
    const sdkRes = await handleApiRequest(
      new Request(
        'http://localhost:3000/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch&versionCode=15',
        {
          method: 'GET',
          headers: {
            host: 'localhost:3000',
            'x-package-name': 'com.cyberking.candymindmatch',
          },
        }
      ),
      env
    );
    assert.equal(sdkRes.status, 200);
    assert.ok((sdkRes.headers.get('cache-control') || '').includes('no-store'));
    const sdkJson = (await sdkRes.json()) as {
      economy: { maxHearts: number; heartRegenSeconds: number; priceHammerCoins: number; starCoinRewardPerStar: number };
      adConfig: { admobAppId: string; interstitialInterval: number };
      applicationMgmt: { versionPolicy: { latestVersionCode: number }; featureFlags: Record<string, boolean> };
    };
    assert.equal(sdkJson.economy.maxHearts, 8);
    assert.equal(sdkJson.economy.heartRegenSeconds, 180);
    assert.equal(sdkJson.economy.priceHammerCoins, 120);
    assert.equal(sdkJson.economy.starCoinRewardPerStar, 200);
    assert.equal(sdkJson.adConfig.admobAppId, 'ca-app-pub-7063091077618207~5069274987');
    assert.ok(typeof sdkJson.applicationMgmt.featureFlags.hintsEnabled === 'boolean');
    assert.ok(sdkJson.applicationMgmt.versionPolicy.latestVersionCode >= 1);
  } finally {
    raw.close();
  }
});
