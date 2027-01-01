import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import {
  CANDY_SPEC_CONFLICTS,
  clampPeriodicAdSeconds,
  clampShareRewards,
  computeConfigDiff,
  resolveEventEffectiveStatus,
  sanitizeStudioHexColor,
  validateRevisionSnapshot,
  validateStrictHttpsUrl,
} from '../src/lib/zytrocoreStudio.ts';
import { handleApiRequest } from '../src/worker/app.ts';
import type { WorkerEnv } from '../src/worker/types.ts';

function createTestEnv(): { env: WorkerEnv; close: () => void } {
  const { d1, raw } = createLocalD1Database(':memory:');
  return {
    env: { DB: d1, APP_ENV: 'test' },
    close: () => raw.close(),
  };
}

function extractCookieValue(res: Response, name = 'aegis_session'): string {
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(new RegExp(`${name}=([^;]+)`));
  return match ? `${name}=${match[1]}` : '';
}

async function apiCall(
  env: WorkerEnv,
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}
): Promise<Response> {
  const headers = new Headers({ host: 'localhost:3000', ...(options.headers ?? {}) });
  if (options.cookie) headers.set('cookie', options.cookie);
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.body);
  }
  return handleApiRequest(new Request(`http://localhost:3000${path}`, { method, headers, body }), env);
}

test('Zytrocore Studio pure validators enforce HTTPS, color, clamping, and conflict transparency', () => {
  // Strict HTTPS validation
  assert.equal(validateStrictHttpsUrl('https://cdn.zytrocore.com/banner.png').ok, true);
  assert.equal(validateStrictHttpsUrl('http://cdn.zytrocore.com/banner.png').ok, false);
  assert.equal(validateStrictHttpsUrl('javascript:alert(1)').ok, false);
  assert.equal(validateStrictHttpsUrl('data:image/png;base64,abc').ok, false);
  assert.equal(validateStrictHttpsUrl('file:///etc/passwd').ok, false);
  assert.equal(validateStrictHttpsUrl('intent://open#Intent').ok, false);
  assert.equal(validateStrictHttpsUrl('https://example.com/test.png').ok, false);
  assert.equal(validateStrictHttpsUrl('https://your-domain.com/banner.png').ok, false);
  assert.equal(validateStrictHttpsUrl('https://localhost/banner.png').ok, false);
  assert.equal(validateStrictHttpsUrl('', { allowEmpty: false }).ok, false);
  assert.equal(validateStrictHttpsUrl('', { allowEmpty: true }).ok, true);

  // Hex sanitization
  assert.equal(sanitizeStudioHexColor('#ff4081', '#000000'), '#FF4081');
  assert.equal(sanitizeStudioHexColor('#80ff4081', '#000000'), '#80FF4081');
  assert.equal(sanitizeStudioHexColor('red;url(evil)', '#FF4081'), '#FF4081');

  // Share reward & periodic ad clamping
  assert.deepEqual(
    clampShareRewards({
      reward_coins: 9999,
      reward_boosters: 99,
      cooldown_seconds: 10,
      max_rewards_per_day: 25,
    }),
    {
      reward_coins: 500,
      reward_boosters: 5,
      cooldown_seconds: 60,
      max_rewards_per_day: 5,
    }
  );
  assert.equal(clampPeriodicAdSeconds(45), 120);
  assert.equal(clampPeriodicAdSeconds(180), 180);
  assert.equal(clampPeriodicAdSeconds(999), 300);

  // Event schedule resolution
  const now = Date.UTC(2027, 9, 29, 12, 0, 0);
  assert.equal(
    resolveEventEffectiveStatus({
      status: 'scheduled',
      schedulingMode: 'auto',
      manualOverride: false,
      startsAtMs: Date.UTC(2027, 9, 28, 0, 0, 0),
      endsAtMs: Date.UTC(2027, 10, 2, 0, 0, 0),
      nowMs: now,
    }),
    'active'
  );
  assert.equal(
    resolveEventEffectiveStatus({
      status: 'paused',
      schedulingMode: 'manual',
      manualOverride: true,
      startsAtMs: Date.UTC(2027, 9, 28, 0, 0, 0),
      endsAtMs: Date.UTC(2027, 10, 2, 0, 0, 0),
      nowMs: now,
    }),
    'paused'
  );
  assert.equal(
    resolveEventEffectiveStatus({
      status: 'scheduled',
      schedulingMode: 'auto',
      manualOverride: false,
      startsAtMs: Date.UTC(2027, 0, 1, 0, 0, 0),
      endsAtMs: Date.UTC(2027, 0, 2, 0, 0, 0),
      nowMs: now,
    }),
    'ended'
  );

  // Revision snapshot safety rules
  const testAdSnap = validateRevisionSnapshot({
    ads: { rewarded_ad_unit_id: 'ca-app-pub-3940256099942544/5224354917' },
  });
  assert.equal(testAdSnap.valid, false);
  assert.ok(testAdSnap.errors.some((e) => e.includes('3940256099942544')));

  const badForceUpdate = validateRevisionSnapshot({
    version_gate: { force_update: true, min_supported_version_code: 15, latest_version_code: 11, storeUrl: '' },
  });
  assert.equal(badForceUpdate.valid, false);
  assert.ok(badForceUpdate.errors.length >= 2);
  assert.ok(badForceUpdate.warnings.length >= 1);

  const validSnap = validateRevisionSnapshot({
    version_gate: {
      force_update: false,
      min_supported_version_code: 1,
      latest_version_code: 11,
      storeUrl: 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
    },
    ads: {
      banner_ad_unit_id: 'ca-app-pub-7063091077618207/1182321667',
      interstitial_ad_unit_id: 'ca-app-pub-7063091077618207/2422930347',
      rewarded_ad_unit_id: '',
      periodic_ad_interval_seconds: 180,
    },
  });
  assert.equal(validSnap.valid, true);
  assert.equal(validSnap.errors.length, 0);

  // Diff calculator
  const diff = computeConfigDiff(
    { branding: { badge_text: 'OLD', accent_color: '#FFD54F' }, ads: { ads_enabled: true } },
    { branding: { badge_text: 'DIWALI LIVE', accent_color: '#FFD54F' }, ads: { ads_enabled: false } }
  );
  assert.equal(diff.length, 2);
  assert.deepEqual(
    diff.map((d) => d.path).sort(),
    ['ads.ads_enabled', 'branding.badge_text']
  );

  // 3-way conflict transparency list keeps critical conflicts surfaced
  assert.ok(CANDY_SPEC_CONFLICTS.some((c) => c.id === 'firebase_project_id' && c.resolutionStatus === 'unverified_conflict'));
  assert.ok(CANDY_SPEC_CONFLICTS.some((c) => c.id === 'admob_ids' && c.resolutionStatus === 'aligned'));
});

test('Zytrocore Studio API lifecycle: Auth, Overview, Events, Assets, Draft->Validate->Publish->Verify->Rollback', async () => {
  const { env, close } = createTestEnv();
  try {
    // 1. Unauthenticated requests blocked with 401
    assert.equal((await apiCall(env, 'GET', '/api/studio/overview')).status, 401);
    assert.equal((await apiCall(env, 'GET', '/api/studio/events')).status, 401);
    assert.equal((await apiCall(env, 'GET', '/api/studio/assets')).status, 401);

    // 2. Setup admin account
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'StudioTestPassword#2027' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);
    assert.ok(cookie);

    // 3. Connect Candy Mind Match app
    const createAppRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        platform: 'android',
        packageName: 'com.cyberking.candymindmatch',
        currentVersion: '1.2.0',
        minSupportedVersion: '1.0.0',
        adsEnabled: true,
        admobAppId: 'ca-app-pub-7063091077618207~5069274987',
      },
    });
    assert.equal(createAppRes.status, 201);
    const appBody = (await createAppRes.json()) as { app: { id: number } };
    const appId = appBody.app.id;

    // 4. Studio overview loads cleanly with targetApp and conflicts
    const ovRes = await apiCall(env, 'GET', `/api/studio/overview?appId=${appId}`, { cookie });
    assert.equal(ovRes.status, 200);
    const ovBody = (await ovRes.json()) as {
      targetApp: { packageName: string };
      conflicts: unknown[];
      counts: { specConflictsOpen: number };
    };
    assert.equal(ovBody.targetApp.packageName, 'com.cyberking.candymindmatch');
    assert.ok(ovBody.conflicts.length >= 7);
    assert.ok(ovBody.counts.specConflictsOpen >= 1);

    // 5. Seed presets, verify idempotency, create custom event, override, filter, delete
    const seed1 = await apiCall(env, 'POST', '/api/studio/events/seed-presets', { cookie, body: { appId } });
    assert.equal(seed1.status, 200);
    const seed1Body = (await seed1.json()) as { inserted: number };
    assert.ok(seed1Body.inserted >= 8);

    const seed2 = await apiCall(env, 'POST', '/api/studio/events/seed-presets', { cookie, body: { appId } });
    const seed2Body = (await seed2.json()) as { inserted: number };
    assert.equal(seed2Body.inserted, 0);

    const badEvent = await apiCall(env, 'POST', '/api/studio/events', {
      cookie,
      body: { appId, title: 'Bad Link', actionType: 'URL', actionTarget: 'javascript:alert(1)' },
    });
    assert.equal(badEvent.status, 400);

    const evRes = await apiCall(env, 'POST', '/api/studio/events', {
      cookie,
      body: {
        appId,
        title: 'Zytrocore Test Gala',
        category: 'custom_event',
        status: 'scheduled',
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
        primaryColor: '#FF4081',
        accentColor: '#FFD54F',
      },
    });
    assert.equal(evRes.status, 201);
    const evBody = (await evRes.json()) as { data: { id: number } };

    // Public SDK studio-events feed returns active event with no-store
    const sdkEventsRes = await apiCall(env, 'GET', '/api/v1/sdk/studio-events?package_name=com.cyberking.candymindmatch');
    assert.equal(sdkEventsRes.status, 200);
    assert.ok((sdkEventsRes.headers.get('cache-control') || '').includes('no-store'));
    const sdkEventsBody = (await sdkEventsRes.json()) as { events: Array<{ title: string }> };
    assert.ok(sdkEventsBody.events.some((e) => e.title === 'Zytrocore Test Gala'));

    // Override pause and delete
    const patchEv = await apiCall(env, 'PATCH', `/api/studio/events/${evBody.data.id}`, {
      cookie,
      body: { status: 'paused', manualOverride: true, schedulingMode: 'manual' },
    });
    assert.equal(patchEv.status, 200);
    assert.equal((await apiCall(env, 'DELETE', `/api/studio/events/${evBody.data.id}`, { cookie })).status, 200);

    // 6. Asset validation blocks unsafe URLs and oversized FCM banners, accepts valid HTTPS
    assert.equal(
      (
        await apiCall(env, 'POST', '/api/studio/assets', {
          cookie,
          body: { appId, name: 'Evil', assetType: 'banner', url: 'javascript:alert(1)' },
        })
      ).status,
      400
    );
    assert.equal(
      (
        await apiCall(env, 'POST', '/api/studio/assets', {
          cookie,
          body: { appId, name: 'Placeholder', assetType: 'banner', url: 'https://example.com/a.png' },
        })
      ).status,
      400
    );
    assert.equal(
      (
        await apiCall(env, 'POST', '/api/studio/assets', {
          cookie,
          body: {
            appId,
            name: 'Too Big Banner',
            assetType: 'banner',
            url: 'https://cdn.zytrocore.com/big.png',
            mimeType: 'image/png',
            sizeBytes: 3 * 1024 * 1024,
          },
        })
      ).status,
      400
    );
    const validAssetRes = await apiCall(env, 'POST', '/api/studio/assets', {
      cookie,
      body: {
        appId,
        name: 'Diwali Banner',
        assetType: 'banner',
        url: 'https://cdn.zytrocore.com/diwali-banner.png',
        mimeType: 'image/png',
        sizeBytes: 240_000,
      },
    });
    assert.equal(validAssetRes.status, 201);
    const assetBody = (await validAssetRes.json()) as { data: { clientSupport: string; id: number } };
    assert.equal(assetBody.data.clientSupport, 'fcm_push_only_v12');
    assert.equal((await apiCall(env, 'DELETE', `/api/studio/assets/${assetBody.data.id}`, { cookie })).status, 200);

    // 7. Revision Workflow: Baseline -> Invalid Draft blocked -> Valid Draft -> Validate -> Publish -> Verify -> Rollback
    const baseRevRes = await apiCall(env, 'POST', '/api/studio/revisions/draft', {
      cookie,
      body: { appId, label: 'Initial Baseline' },
    });
    assert.equal(baseRevRes.status, 201);
    const baseRev = ((await baseRevRes.json()) as { data: { id: number } }).data;

    // Invalid revision (sample test ad ID) cannot be published
    const badDraftRes = await apiCall(env, 'POST', '/api/studio/revisions/draft', {
      cookie,
      body: {
        appId,
        label: 'Bad Test Ad Draft',
        snapshot: { ads: { rewarded_ad_unit_id: 'ca-app-pub-3940256099942544/5224354917' } },
      },
    });
    const badDraft = ((await badDraftRes.json()) as { data: { id: number } }).data;
    assert.equal((await apiCall(env, 'POST', `/api/studio/revisions/${badDraft.id}/publish`, { cookie })).status, 400);

    // Valid festive update draft
    const validDraftRes = await apiCall(env, 'POST', '/api/studio/revisions/draft', {
      cookie,
      body: {
        appId,
        label: 'Diwali Live Badge',
        snapshot: {
          branding: {
            headline: 'CANDY MIND',
            subheadline: 'MATCH',
            tagline: 'Diwali Special',
            badge_text: 'DIWALI LIVE',
            primary_color: '#D97706',
            accent_color: '#FDE047',
            support_email: 'support@digitalhacker.com',
          },
          ads: {
            ads_enabled: true,
            banner_ads_enabled: true,
            interstitial_ads_enabled: true,
            rewarded_ads_enabled: false,
            show_banner_on_home: false,
            show_banner_on_map: true,
            show_banner_on_game: true,
            periodic_ad_interval_seconds: 240,
            interstitial_interval: 3,
            ad_on_three_stars_enabled: true,
            ad_on_level_unlock_enabled: true,
            admob_app_id: 'ca-app-pub-7063091077618207~5069274987',
            banner_ad_unit_id: 'ca-app-pub-7063091077618207/1182321667',
            interstitial_ad_unit_id: 'ca-app-pub-7063091077618207/2422930347',
            rewarded_ad_unit_id: '',
          },
        },
      },
    });
    assert.equal(validDraftRes.status, 201);
    const validDraft = ((await validDraftRes.json()) as { data: { id: number; diffJson: unknown[] } }).data;
    assert.ok(validDraft.diffJson.length > 0);

    const valRes = await apiCall(env, 'POST', `/api/studio/revisions/${validDraft.id}/validate`, { cookie });
    assert.equal(valRes.status, 200);
    assert.equal(((await valRes.json()) as { data: { status: string } }).data.status, 'validated');

    const pubRes = await apiCall(env, 'POST', `/api/studio/revisions/${validDraft.id}/publish`, { cookie });
    assert.equal(pubRes.status, 200);

    const verRes = await apiCall(env, 'POST', `/api/studio/revisions/${validDraft.id}/verify`, { cookie });
    assert.equal(verRes.status, 200);
    const verBody = (await verRes.json()) as { verifySha256: string; data: { verifyStatus: string } };
    assert.equal(verBody.data.verifyStatus, 'backend_verified');
    assert.equal(verBody.verifySha256.length, 64);

    // Live SDK branding reflects published change immediately with no-store
    const brandSdkRes = await apiCall(env, 'GET', '/api/v1/sdk/branding?package_name=com.cyberking.candymindmatch');
    assert.equal(brandSdkRes.status, 200);
    assert.ok((brandSdkRes.headers.get('cache-control') || '').includes('no-store'));
    const brandSdk = (await brandSdkRes.json()) as { badge_text: string };
    assert.equal(brandSdk.badge_text, 'DIWALI LIVE');

    // Rollback to baseline restores previous branding
    const rbRes = await apiCall(env, 'POST', `/api/studio/revisions/${baseRev.id}/rollback`, { cookie });
    assert.equal(rbRes.status, 200);
    const brandAfterRb = (await (
      await apiCall(env, 'GET', '/api/v1/sdk/branding?package_name=com.cyberking.candymindmatch')
    ).json()) as { badge_text: string };
    assert.notEqual(brandAfterRb.badge_text, 'DIWALI LIVE');
  } finally {
    close();
  }
});
