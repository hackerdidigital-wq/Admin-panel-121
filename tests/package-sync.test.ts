import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import {
  clampPeriodicAdIntervalSeconds,
  deriveAppNameFromPackage,
  derivePackageNameFromInput,
  extractAdControls,
  extractAppVersionCode,
  extractConnectionConfig,
  extractFirebaseMetadata,
  extractHeartbeatDeviceInfo,
  isValidPackageNameFormat,
  normalizePackageName,
  parseFlexibleTimestampMs,
  parseGoogleServicesJson,
  parseQuickConnectJson,
  parseVersionCode,
  resolveSafeForceUpdate,
  sanitizeAdControlsPatch,
  sanitizeAdUnitId,
  sanitizeBannerUrl,
  sanitizeConnectionConfig,
  sanitizeRemoteBanner,
  sanitizeRemoteFlags,
  toActiveBinary,
  validateFirebaseAppId,
  validateFirebaseProjectId,
  validateFirebaseProjectNumber,
  validateFirebaseStorageBucket,
  withAdControlsSettings,
  withConnectionSettings,
  withFirebaseSettings,
} from '../src/lib/packageSync.ts';
import { handleApiRequest } from '../src/worker/app.ts';
import type { WorkerEnv } from '../src/worker/types.ts';

function createTestEnv(sqlitePath = ':memory:'): {
  env: WorkerEnv;
  close: () => void;
} {
  const { d1, raw } = createLocalD1Database(sqlitePath);
  return {
    env: {
      DB: d1,
      APP_ENV: 'test',
    },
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
  pathStr: string,
  options: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}
): Promise<Response> {
  const headers = new Headers({
    host: 'localhost:3000',
    ...(options.headers ?? {}),
  });
  if (options.cookie) {
    headers.set('cookie', options.cookie);
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.body);
  }
  const req = new Request(`http://localhost:3000${pathStr}`, {
    method,
    headers,
    body,
  });
  return handleApiRequest(req, env);
}

test('packageSync pure helpers normalize, validate, and sanitize inputs safely', () => {
  assert.equal(normalizePackageName('  Com.CyberKing.CandyMindMatch  '), 'com.cyberking.candymindmatch');
  assert.equal(normalizePackageName(null), '');

  assert.equal(isValidPackageNameFormat('com.cyberking.candymindmatch'), true);
  assert.equal(isValidPackageNameFormat('com.studio.app_v2'), true);
  assert.equal(isValidPackageNameFormat('invalid'), false);
  assert.equal(isValidPackageNameFormat('https://example.com'), false);
  assert.equal(isValidPackageNameFormat('com..bad'), false);

  const derivedValid = derivePackageNameFromInput(undefined, 'Com.CyberKing.CandyMindMatch');
  assert.equal(derivedValid.error, undefined);
  assert.equal(derivedValid.packageName, 'com.cyberking.candymindmatch');

  const derivedBad = derivePackageNameFromInput('not_a_package', 'not_a_package');
  assert.ok(derivedBad.error);

  const derivedWebsite = derivePackageNameFromInput(undefined, 'https://example.com');
  assert.equal(derivedWebsite.error, undefined);
  assert.equal(derivedWebsite.packageName, '');
  assert.equal(derivedWebsite.packageOrDomain, 'https://example.com');

  assert.equal(deriveAppNameFromPackage('com.cyberking.candymindmatch'), 'Candymindmatch');
  assert.equal(deriveAppNameFromPackage('com.studio.candy_match'), 'Candy Match');

  assert.equal(parseFlexibleTimestampMs(1_700_000_000, 123), 1_700_000_000_000);
  assert.equal(parseFlexibleTimestampMs(1_700_000_000_500, 123), 1_700_000_000_500);
  assert.equal(parseFlexibleTimestampMs('2026-01-01T00:00:00.000Z', 123), Date.parse('2026-01-01T00:00:00.000Z'));
  assert.equal(parseFlexibleTimestampMs('garbage', 999), 999);

  assert.equal(toActiveBinary(1, 0), 1);
  assert.equal(toActiveBinary('true', 0), 1);
  assert.equal(toActiveBinary(0, 1), 0);
  assert.equal(toActiveBinary('false', 1), 0);
  assert.equal(toActiveBinary('unknown', 1), 1);

  assert.equal(sanitizeBannerUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeBannerUrl('https://example.com/offer'), 'https://example.com/offer');

  const cleanBanner = sanitizeRemoteBanner({
    enabled: true,
    title: '<b>Event</b>',
    message: 'Play now',
    ctaLabel: 'Go',
    ctaUrl: 'javascript:evil()',
  });
  assert.equal(cleanBanner.enabled, true);
  assert.equal(cleanBanner.cta_url, '');

  const cleanFlags = sanitizeRemoteFlags({
    __proto__: 'bad',
    daily_bonus: true,
    max_lives: 5,
    promo_code: 'CANDY2026',
  });
  assert.equal(Object.prototype.hasOwnProperty.call(cleanFlags, '__proto__'), false);
  assert.equal(cleanFlags.daily_bonus, true);
  assert.equal(cleanFlags.max_lives, 5);
  assert.equal(cleanFlags.promo_code, 'CANDY2026');

  assert.deepEqual(validateFirebaseProjectId('  Psychic-Advantage-Nsmzh '), {
    value: 'psychic-advantage-nsmzh',
  });
  assert.ok(validateFirebaseProjectId('BAD PROJECT!!').error);
  assert.deepEqual(validateFirebaseProjectId(''), { value: '' });

  assert.deepEqual(
    validateFirebaseAppId('1:663704095886:android:51917d3b7fb6839b798ddf'),
    { value: '1:663704095886:android:51917d3b7fb6839b798ddf' }
  );
  assert.ok(validateFirebaseAppId('not-a-firebase-app-id').error);

  assert.deepEqual(
    validateFirebaseProjectNumber('663704095886'),
    { value: '663704095886' }
  );
  assert.ok(validateFirebaseProjectNumber('abc').error);

  assert.deepEqual(
    validateFirebaseStorageBucket('  Psychic-Advantage-Nsmzh.firebasestorage.app '),
    { value: 'psychic-advantage-nsmzh.firebasestorage.app' }
  );
  assert.ok(validateFirebaseStorageBucket('bad..bucket').error);

  const mergedSettings = withFirebaseSettings(
    { customKey: 1 },
    {
      firebaseProjectId: 'psychic-advantage-nsmzh',
      firebaseAppId: '1:663704095886:android:51917d3b7fb6839b798ddf',
      firebaseProjectNumber: '663704095886',
      firebaseStorageBucket: 'psychic-advantage-nsmzh.firebasestorage.app',
    }
  );
  assert.deepEqual(extractFirebaseMetadata(mergedSettings), {
    firebase_project_id: 'psychic-advantage-nsmzh',
    firebase_app_id: '1:663704095886:android:51917d3b7fb6839b798ddf',
    firebase_project_number: '663704095886',
    firebase_storage_bucket: 'psychic-advantage-nsmzh.firebasestorage.app',
  });

  const clearedSettings = withFirebaseSettings(mergedSettings, {
    firebaseProjectId: '',
    firebaseAppId: '',
    firebaseProjectNumber: '',
    firebaseStorageBucket: '',
  });
  assert.deepEqual(extractFirebaseMetadata(clearedSettings), {
    firebase_project_id: '',
    firebase_app_id: '',
    firebase_project_number: '',
    firebase_storage_bucket: '',
  });
  assert.equal(clearedSettings.customKey, 1);

  assert.deepEqual(
    extractHeartbeatDeviceInfo({
      device_model: 'Pixel 8 Pro',
      os_version: 'Android 15',
      manufacturer: 'Google',
    }),
    {
      device_model: 'Pixel 8 Pro',
      os_version: 'Android 15',
      manufacturer: 'Google',
    }
  );
  assert.deepEqual(extractHeartbeatDeviceInfo({}, 'Dalvik/2.1.0 (Linux; Android 14)'), {
    device_model: 'Dalvik/2.1.0 (Linux; Android 14)',
    os_version: '',
    manufacturer: '',
  });

  const sampleGoogleServices = JSON.stringify({
    project_info: {
      project_number: '663704095886',
      project_id: 'psychic-advantage-nsmzh',
      storage_bucket: 'psychic-advantage-nsmzh.firebasestorage.app',
    },
    client: [
      {
        client_info: {
          mobilesdk_app_id: '1:663704095886:android:3f1232edee382fb4798ddf',
          android_client_info: { package_name: 'com.cyberking.shayarilok' },
        },
        api_key: [{ current_key: 'FAKE_TEST_API_KEY_NOT_REAL' }],
      },
      {
        client_info: {
          mobilesdk_app_id: '1:663704095886:android:51917d3b7fb6839b798ddf',
          android_client_info: { package_name: 'com.cyberking.candymindmatch' },
        },
        api_key: [{ current_key: 'FAKE_TEST_API_KEY_NOT_REAL_2' }],
      },
    ],
  });
  const gsParsed = parseGoogleServicesJson(sampleGoogleServices);
  assert.equal(gsParsed.error, undefined);
  assert.equal(gsParsed.config?.project_id, 'psychic-advantage-nsmzh');
  assert.equal(gsParsed.config?.project_number, '663704095886');
  assert.equal(gsParsed.config?.storage_bucket, 'psychic-advantage-nsmzh.firebasestorage.app');
  assert.equal(gsParsed.config?.clients.length, 2);
  assert.deepEqual(gsParsed.config?.clients[1], {
    package_name: 'com.cyberking.candymindmatch',
    mobilesdk_app_id: '1:663704095886:android:51917d3b7fb6839b798ddf',
    app_name_suggestion: 'Candymindmatch',
  });
  assert.equal(JSON.stringify(gsParsed).includes('FAKE_TEST_API_KEY'), false);
});

test('Package-Name Two-Way Sync: Heartbeat Auto-Register, Collision Protection, Announcements CRUD, Remote Config & Multi-App Isolation', async () => {
  const { env, close } = createTestEnv();
  try {
    // 1. Admin setup
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const superCookie = extractCookieValue(setupRes);

    // 2. CORS preflight allows X-Package-Name & Origin * on two-way SDK endpoints
    for (const pathStr of [
      '/api/v1/sdk/heartbeat',
      '/api/v1/sdk/announcements',
      '/api/v1/sdk/remote-config',
    ]) {
      const preflight = await apiCall(env, 'OPTIONS', pathStr, {
        headers: {
          origin: 'https://android-client.example',
          'access-control-request-headers': 'X-Package-Name, Content-Type',
        },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
      assert.ok((preflight.headers.get('access-control-allow-headers') || '').includes('X-Package-Name'));
    }

    // 3. First-time heartbeat auto-registers com.cyberking.candymindmatch safely (201)
    const hbFirst = await apiCall(env, 'POST', '/api/v1/sdk/heartbeat', {
      headers: { origin: 'https://android-client.example' },
      body: {
        package_name: 'com.cyberking.candymindmatch',
        app_name: 'Candy Mind Match',
        version_name: '1.4.2',
        version_code: 42,
        platform: 'android',
        last_seen_at: 1735689600,
        status: 'online',
        event: 'app_start',
        firebase_project_id: 'psychic-advantage-nsmzh',
        firebase_app_id: '1:663704095886:android:51917d3b7fb6839b798ddf',
        firebase_project_number: '663704095886',
        firebase_storage_bucket: 'psychic-advantage-nsmzh.firebasestorage.app',
        device_model: 'Pixel 8',
        os_version: 'Android 14',
      },
    });
    assert.equal(hbFirst.status, 201);
    assert.equal(hbFirst.headers.get('access-control-allow-origin'), '*');
    assert.equal(
      hbFirst.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0'
    );
    assert.equal(hbFirst.headers.get('pragma'), 'no-cache');
    const hbFirstJson = (await hbFirst.json()) as {
      ok: boolean;
      registered: boolean;
      package_name: string;
      heartbeat: {
        version_name: string;
        version_code: number;
        status: string;
        device_model: string;
        os_version: string;
      };
    };
    assert.equal(hbFirstJson.ok, true);
    assert.equal(hbFirstJson.registered, true);
    assert.equal(hbFirstJson.package_name, 'com.cyberking.candymindmatch');
    assert.equal(hbFirstJson.heartbeat.version_name, '1.4.2');
    assert.equal(hbFirstJson.heartbeat.version_code, 42);
    assert.equal(hbFirstJson.heartbeat.device_model, 'Pixel 8');
    assert.equal(hbFirstJson.heartbeat.os_version, 'Android 14');

    // Second heartbeat updates existing app without creating duplicate (200)
    const hbSecond = await apiCall(env, 'POST', '/api/v1/sdk/heartbeat', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        version_name: '1.4.3',
        version_code: 43,
        platform: 'android',
        status: 'online',
        event: 'level_complete',
        device_model: 'Samsung Galaxy S24',
        os_version: 'Android 15',
      },
    });
    assert.equal(hbSecond.status, 200);
    const hbSecondJson = (await hbSecond.json()) as { registered: boolean };
    assert.equal(hbSecondJson.registered, false);

    // Lookup app via GET /api/apps?package_name=...
    const lookupRes = await apiCall(
      env,
      'GET',
      '/api/apps?package_name=com.cyberking.candymindmatch',
      { cookie: superCookie }
    );
    assert.equal(lookupRes.status, 200);
    const lookupJson = (await lookupRes.json()) as {
      data: Array<{
        id: number;
        appUid: string;
        packageName: string;
        name: string;
        firebaseProjectId?: string;
        firebaseAppId?: string;
        firebaseProjectNumber?: string;
        firebaseStorageBucket?: string;
      }>;
    };
    assert.equal(lookupJson.data.length, 1);
    assert.equal(lookupJson.data[0].packageName, 'com.cyberking.candymindmatch');
    assert.equal(lookupJson.data[0].firebaseProjectId, 'psychic-advantage-nsmzh');
    assert.equal(lookupJson.data[0].firebaseAppId, '1:663704095886:android:51917d3b7fb6839b798ddf');
    assert.equal(lookupJson.data[0].firebaseProjectNumber, '663704095886');
    assert.equal(lookupJson.data[0].firebaseStorageBucket, 'psychic-advantage-nsmzh.firebasestorage.app');
    const candyAppId = lookupJson.data[0].id;

    // 4. Collision prevention: registering a duplicate package_name returns 409 PACKAGE_NAME_CONFLICT
    const dupRes = await apiCall(env, 'POST', '/api/apps', {
      cookie: superCookie,
      body: {
        name: 'Clone Candy',
        platform: 'android',
        packageName: 'COM.CYBERKING.CANDYMINDMATCH',
      },
    });
    assert.equal(dupRes.status, 409);
    const dupJson = (await dupRes.json()) as { code?: string };
    assert.equal(dupJson.code, 'PACKAGE_NAME_CONFLICT');

    // Create a second isolated Android app sharing the same Firebase project (like google-services.json)
    const secondAppRes = await apiCall(env, 'POST', '/api/apps', {
      cookie: superCookie,
      body: {
        name: 'Shayari Lok',
        platform: 'android',
        packageName: 'com.cyberking.shayarilok',
        firebaseProjectId: 'psychic-advantage-nsmzh',
        firebaseAppId: '1:663704095886:android:3f1232edee382fb4798ddf',
        firebaseProjectNumber: '663704095886',
        firebaseStorageBucket: 'psychic-advantage-nsmzh.firebasestorage.app',
      },
    });
    assert.equal(secondAppRes.status, 201);
    const secondAppJson = (await secondAppRes.json()) as {
      app: { id: number; appUid: string; packageName: string };
      initialApiKey: string;
    };
    assert.equal(secondAppJson.app.packageName, 'com.cyberking.shayarilok');

    // Updating second app to Candy Mind Match's package_name must return 409
    const collidePatch = await apiCall(env, 'PATCH', `/api/apps/${secondAppJson.app.id}`, {
      cookie: superCookie,
      body: { packageName: 'com.cyberking.candymindmatch' },
    });
    assert.equal(collidePatch.status, 409);

    // 5. Announcements CRUD & active=1/0 filtering + multi-app isolation
    const createAnn1 = await apiCall(env, 'POST', `/api/apps/${candyAppId}/announcements`, {
      cookie: superCookie,
      body: {
        title: 'Low Priority Notice',
        body: 'Normal game update notice.',
        priority: 1,
        active: 1,
      },
    });
    assert.equal(createAnn1.status, 201);
    const ann1Json = (await createAnn1.json()) as { announcement: { id: number; active: number } };
    assert.equal(ann1Json.announcement.active, 1);

    const createAnn2 = await apiCall(env, 'POST', `/api/apps/${candyAppId}/announcements`, {
      cookie: superCookie,
      body: {
        title: 'Weekend Sugar Rush',
        body: '2x coins all weekend!',
        priority: 25,
        action_url: 'https://candymindmatch.example/event',
        active: 1,
      },
    });
    assert.equal(createAnn2.status, 201);
    const ann2Json = (await createAnn2.json()) as { announcement: { id: number } };

    // Add announcement to second app to prove zero cross-app leakage
    await apiCall(env, 'POST', `/api/apps/${secondAppJson.app.id}/announcements`, {
      cookie: superCookie,
      body: {
        title: 'Puzzle Quest Secret',
        body: 'Only for Puzzle Quest Pro',
        priority: 99,
        active: 1,
      },
    });

    // Pause ann1 (active = 0)
    const patchAnn1 = await apiCall(
      env,
      'PATCH',
      `/api/apps/${candyAppId}/announcements/${ann1Json.announcement.id}`,
      {
        cookie: superCookie,
        body: { active: 0 },
      }
    );
    assert.equal(patchAnn1.status, 200);

    // Client GET /api/v1/sdk/announcements?package_name=com.cyberking.candymindmatch&active=1
    const sdkAnnRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/announcements?package_name=com.cyberking.candymindmatch&active=1'
    );
    assert.equal(sdkAnnRes.status, 200);
    assert.equal(sdkAnnRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(
      sdkAnnRes.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0'
    );
    assert.equal(sdkAnnRes.headers.get('expires'), '0');
    const sdkAnnJson = (await sdkAnnRes.json()) as {
      package_name: string;
      count: number;
      announcements: Array<{ id: number; package_name: string; title: string; active: number; priority: number }>;
    };
    assert.equal(sdkAnnJson.package_name, 'com.cyberking.candymindmatch');
    assert.equal(sdkAnnJson.count, 1);
    assert.equal(sdkAnnJson.announcements[0].id, ann2Json.announcement.id);
    assert.equal(sdkAnnJson.announcements[0].active, 1);
    assert.strictEqual(typeof sdkAnnJson.announcements[0].active, 'number');

    // Without active filter, returns both active=1 and active=0 for Candy Mind Match only
    const sdkAnnAll = await apiCall(env, 'GET', '/api/v1/sdk/announcements', {
      headers: { 'x-package-name': 'com.cyberking.candymindmatch' },
    });
    assert.equal(sdkAnnAll.status, 200);
    const sdkAnnAllJson = (await sdkAnnAll.json()) as { announcements: Array<{ active: number }> };
    assert.equal(sdkAnnAllJson.announcements.length, 2);

    // Delete ann1
    const delAnn1 = await apiCall(
      env,
      'DELETE',
      `/api/apps/${candyAppId}/announcements/${ann1Json.announcement.id}`,
      { cookie: superCookie }
    );
    assert.equal(delAnn1.status, 200);

    // Reject invalid Firebase metadata with 400 without corrupting existing config
    const badFbRc = await apiCall(env, 'PUT', `/api/apps/${candyAppId}/remote-config`, {
      cookie: superCookie,
      body: {
        firebase_project_id: 'INVALID SPACE!',
      },
    });
    assert.equal(badFbRc.status, 400);

    // 6. Remote Config PUT -> GET /api/v1/sdk/remote-config + optional require_sdk_key & mismatch guard
    const putRc = await apiCall(env, 'PUT', `/api/apps/${candyAppId}/remote-config`, {
      cookie: superCookie,
      body: {
        maintenance: true,
        kill_switch: true,
        ads_enabled: false,
        admob_app_id: 'ca-app-pub-3940256099942544~3347511713',
        firebase_project_id: 'psychic-advantage-nsmzh',
        firebase_app_id: '1:663704095886:android:51917d3b7fb6839b798ddf',
        maintenance_message: 'Upgrading match servers cleanly.',
        banner: {
          enabled: true,
          title: 'Season 5',
          message: 'Claim your bonus pack',
          cta_label: 'Claim',
          cta_url: 'https://candymindmatch.example/claim',
        },
        flags: {
          daily_bonus_enabled: true,
          rewarded_ads_enabled: true,
          starting_moves: 30,
          theme_variant: 'candy_neon',
        },
      },
    });
    assert.equal(putRc.status, 200);

    const sdkRcRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(sdkRcRes.status, 200);
    assert.equal(
      sdkRcRes.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0'
    );
    const sdkRcJson = (await sdkRcRes.json()) as {
      package_name: string;
      maintenance: boolean;
      kill_switch: boolean;
      maintenance_message: string;
      banner: { enabled: boolean; title: string };
      ads: { enabled: boolean; admob_app_id: string };
      firebase: {
        configured: boolean;
        project_id: string;
        app_id: string;
        project_number: string;
        storage_bucket: string;
      };
      flags: Record<string, unknown>;
    };
    assert.equal(sdkRcJson.package_name, 'com.cyberking.candymindmatch');
    assert.equal(sdkRcJson.maintenance, true);
    assert.equal(sdkRcJson.kill_switch, true);
    assert.equal(sdkRcJson.maintenance_message, 'Upgrading match servers cleanly.');
    assert.equal(sdkRcJson.banner.enabled, true);
    assert.equal(sdkRcJson.banner.title, 'Season 5');
    assert.equal(sdkRcJson.ads.enabled, false);
    assert.equal(sdkRcJson.ads.admob_app_id, 'ca-app-pub-3940256099942544~3347511713');
    assert.equal(sdkRcJson.firebase.configured, true);
    assert.equal(sdkRcJson.firebase.project_id, 'psychic-advantage-nsmzh');
    assert.equal(sdkRcJson.firebase.app_id, '1:663704095886:android:51917d3b7fb6839b798ddf');
    assert.equal(sdkRcJson.firebase.project_number, '663704095886');
    assert.equal(sdkRcJson.firebase.storage_bucket, 'psychic-advantage-nsmzh.firebasestorage.app');
    assert.equal(sdkRcJson.flags.daily_bonus_enabled, true);
    assert.equal(sdkRcJson.flags.rewarded_ads_enabled, true);
    assert.equal(sdkRcJson.flags.starting_moves, 30);
    assert.equal(sdkRcJson.flags.theme_variant, 'candy_neon');

    // Second app on the SAME Firebase project remains online with kill_switch=false, its own app_id, and zero flag leakage
    const secondRcRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.shayarilok'
    );
    assert.equal(secondRcRes.status, 200);
    const secondRcJson = (await secondRcRes.json()) as {
      kill_switch: boolean;
      firebase: {
        configured: boolean;
        project_id: string;
        app_id: string;
        project_number: string;
        storage_bucket: string;
      };
      flags: Record<string, unknown>;
    };
    assert.equal(secondRcJson.kill_switch, false);
    assert.equal(secondRcJson.firebase.configured, true);
    assert.equal(secondRcJson.firebase.project_id, 'psychic-advantage-nsmzh');
    assert.equal(secondRcJson.firebase.app_id, '1:663704095886:android:3f1232edee382fb4798ddf');
    assert.equal(secondRcJson.firebase.project_number, '663704095886');
    assert.equal(secondRcJson.firebase.storage_bucket, 'psychic-advantage-nsmzh.firebasestorage.app');
    assert.equal(secondRcJson.flags.starting_moves, undefined);

    // Enable require_sdk_key on second app & verify 401 without key, 403 on package mismatch, 200 with matching key
    const lockRc = await apiCall(env, 'PUT', `/api/apps/${secondAppJson.app.id}/remote-config`, {
      cookie: superCookie,
      body: { require_sdk_key: true },
    });
    assert.equal(lockRc.status, 200);

    const lockedDenied = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.shayarilok'
    );
    assert.equal(lockedDenied.status, 401);

    const mismatchDenied = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch',
      {
        headers: {
          'x-app-id': secondAppJson.app.appUid,
          'x-api-key': secondAppJson.initialApiKey,
          'x-package-name': 'com.cyberking.candymindmatch',
        },
      }
    );
    assert.equal(mismatchDenied.status, 403);

    const lockedAllowed = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.shayarilok',
      {
        headers: {
          'x-app-id': secondAppJson.app.appUid,
          'x-api-key': secondAppJson.initialApiKey,
          'x-package-name': 'com.cyberking.shayarilok',
        },
      }
    );
    assert.equal(lockedAllowed.status, 200);

    // 7. Workspace & Heartbeats endpoint return recorded telemetry cleanly
    const [hbListRes, wsRes] = await Promise.all([
      apiCall(env, 'GET', `/api/apps/${candyAppId}/heartbeats`, { cookie: superCookie }),
      apiCall(env, 'GET', `/api/apps/${candyAppId}/workspace`, { cookie: superCookie }),
    ]);
    assert.equal(hbListRes.status, 200);
    const hbListJson = (await hbListRes.json()) as {
      total: number;
      data: Array<{ package_name: string; device_model: string; os_version: string }>;
    };
    assert.equal(hbListJson.total, 2);
    assert.equal(hbListJson.data[0].package_name, 'com.cyberking.candymindmatch');
    assert.equal(hbListJson.data[0].device_model, 'Samsung Galaxy S24');
    assert.equal(hbListJson.data[0].os_version, 'Android 15');

    assert.equal(wsRes.status, 200);
    const wsJson = (await wsRes.json()) as {
      app: {
        firebaseProjectId?: string;
        firebaseAppId?: string;
        firebaseProjectNumber?: string;
        firebaseStorageBucket?: string;
      };
      announcements: unknown[];
      heartbeats: Array<{ device_model: string; os_version: string }>;
      remoteConfig: {
        kill_switch: boolean;
        firebase: {
          configured: boolean;
          project_id: string;
          app_id: string;
          project_number: string;
          storage_bucket: string;
        };
      };
    };
    assert.equal(wsJson.app.firebaseProjectId, 'psychic-advantage-nsmzh');
    assert.equal(wsJson.app.firebaseAppId, '1:663704095886:android:51917d3b7fb6839b798ddf');
    assert.equal(wsJson.app.firebaseProjectNumber, '663704095886');
    assert.equal(wsJson.app.firebaseStorageBucket, 'psychic-advantage-nsmzh.firebasestorage.app');
    assert.equal(wsJson.announcements.length, 1);
    assert.equal(wsJson.heartbeats.length, 2);
    assert.equal(wsJson.heartbeats[0].device_model, 'Samsung Galaxy S24');
    assert.equal(wsJson.heartbeats[0].os_version, 'Android 15');
    assert.equal(wsJson.remoteConfig.kill_switch, true);
    assert.equal(wsJson.remoteConfig.firebase.project_id, 'psychic-advantage-nsmzh');
    assert.equal(wsJson.remoteConfig.firebase.project_number, '663704095886');
    assert.equal(wsJson.remoteConfig.firebase.storage_bucket, 'psychic-advantage-nsmzh.firebasestorage.app');
  } finally {
    close();
  }
});

test('Pre-versioned legacy SQLite DB upgrades cleanly through migration 0004 without losing rows', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-legacy-0004-'));
  const dbPath = path.join(tmpDir, 'legacy.sqlite');
  try {
    // Seed a database with only migrations 0001-0003 and NO __aegis_migrations table
    const preDb = new DatabaseSync(dbPath);
    for (const mig of [
      '0001_init.sql',
      '0002_multi_app.sql',
      '0003_universal_master_control.sql',
    ]) {
      const sqlText = fs.readFileSync(path.join(process.cwd(), 'migrations', mig), 'utf8');
      preDb.exec(sqlText);
    }
    preDb
      .prepare(
        "INSERT INTO connected_apps (app_uid, slug, name, platform, package_or_domain) VALUES ('app_leg1', 'candy-legacy', 'Candy Legacy', 'android', 'Com.CyberKing.CandyMindMatch')"
      )
      .run();
    preDb.close();

    // Open with createLocalD1Database -> should apply 0004 and backfill package_name cleanly
    const { d1, raw } = createLocalD1Database(dbPath);
    try {
      const tables = await d1
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all<{ name: string }>();
      assert.equal(tables.results.length, 40);

      const appRow = await d1
        .prepare("SELECT package_name FROM connected_apps WHERE app_uid = 'app_leg1'")
        .first<{ package_name: string }>();
      assert.equal(appRow?.package_name, 'com.cyberking.candymindmatch');
    } finally {
      raw.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Quick JSON Connect, sanitizeConnectionConfig & version_code pure helpers work generically', () => {
  assert.equal(parseVersionCode(42, 1), 42);
  assert.equal(parseVersionCode('108', 1), 108);
  assert.equal(parseVersionCode(-5, 7), 7);

  const connCheck = sanitizeConnectionConfig({
    firebase_project_id: '  My-App-Proj ',
    firebase_app_id: '1:999888777666:android:112233445566',
    require_sdk_key: true,
    auth_mode: 'firebase',
    sync_mode: 'hybrid',
    sync_url: 'https://sync.acme.example',
    unrelated_secret: 'SHOULD_BE_DROPPED',
  });
  assert.equal(connCheck.error, undefined);
  assert.deepEqual(connCheck.value, {
    firebase_project_id: 'my-app-proj',
    firebase_app_id: '1:999888777666:android:112233445566',
    require_sdk_key: true,
    auth_mode: 'firebase',
    sync_mode: 'hybrid',
    sync_url: 'https://sync.acme.example/',
  });
  assert.equal('unrelated_secret' in connCheck.value, false);

  const badConn = sanitizeConnectionConfig('not json');
  assert.ok(badConn.error);

  const settings = withConnectionSettings(
    {},
    { versionCode: 19, connectionConfig: connCheck.value }
  );
  assert.equal(extractAppVersionCode(settings), 19);
  const extracted = extractConnectionConfig(settings);
  assert.equal(extracted.firebase_project_id, 'my-app-proj');
  assert.equal(extracted.require_sdk_key, true);
  assert.equal(extracted.auth_mode, 'firebase');

  // Focused Connection JSON (single app & batch)
  const singleQuick = parseQuickConnectJson(
    JSON.stringify({
      app_name: 'Acme Alpha',
      package_name: 'Com.Acme.AlphaApp',
      version_name: '2.1.0',
      version_code: 210,
      connection_config: {
        firebase_project_id: 'acme-proj',
        firebase_app_id: '1:100200300400:android:abcdef123456',
      },
    })
  );
  assert.equal(singleQuick.error, undefined);
  assert.equal(singleQuick.sourceFormat, 'connection_json');
  assert.equal(singleQuick.apps?.length, 1);
  assert.deepEqual(singleQuick.apps?.[0], {
    app_name: 'Acme Alpha',
    package_name: 'com.acme.alphaapp',
    version_name: '2.1.0',
    version_code: 210,
    platform: 'android',
    connection_config: {
      firebase_project_id: 'acme-proj',
      firebase_app_id: '1:100200300400:android:abcdef123456',
    },
  });

  // google-services.json auto-parses via parseQuickConnectJson and strips API keys
  const gsQuick = parseQuickConnectJson(
    JSON.stringify({
      project_info: {
        project_number: '100200300400',
        project_id: 'acme-firebase-hub',
        storage_bucket: 'acme-firebase-hub.firebasestorage.app',
      },
      client: [
        {
          client_info: {
            mobilesdk_app_id: '1:100200300400:android:deadbeef01',
            android_client_info: { package_name: 'com.acme.client_one' },
          },
          api_key: [{ current_key: 'SECRET_SHOULD_NOT_SURVIVE' }],
        },
      ],
    })
  );
  assert.equal(gsQuick.error, undefined);
  assert.equal(gsQuick.sourceFormat, 'google_services_json');
  assert.equal(gsQuick.apps?.length, 1);
  assert.equal(gsQuick.apps?.[0].package_name, 'com.acme.client_one');
  assert.equal(gsQuick.apps?.[0].app_name, 'Client One');
  assert.equal(JSON.stringify(gsQuick).includes('SECRET_SHOULD_NOT_SURVIVE'), false);
});

test('Unlimited Multi-App Registration, Quick JSON Connect, SQL Pagination & Package Isolation', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    // 1. Standard Connect via POST /api/apps with app_name, package_name, version_name, version_code, connection_config
    const alphaCreate = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        app_name: 'Alpha Utility',
        package_name: 'com.acme.alphaapp',
        version_name: '1.2.0',
        version_code: 12,
        platform: 'android',
        connection_config: {
          firebase_project_id: 'acme-cloud-1',
          firebase_app_id: '1:111222333444:android:aaa111',
          auth_mode: 'firebase',
        },
      },
    });
    assert.equal(alphaCreate.status, 201);
    const alphaJson = (await alphaCreate.json()) as {
      app: {
        id: number;
        packageName: string;
        currentVersion: string;
        versionCode: number;
        connectionConfig: { firebase_project_id: string };
      };
      initialApiKey: string;
    };
    assert.equal(alphaJson.app.packageName, 'com.acme.alphaapp');
    assert.equal(alphaJson.app.currentVersion, '1.2.0');
    assert.equal(alphaJson.app.versionCode, 12);
    assert.equal(alphaJson.app.connectionConfig.firebase_project_id, 'acme-cloud-1');
    assert.ok(alphaJson.initialApiKey);

    // 2. Quick JSON Connect (multi-app batch)
    const quickBatch = await apiCall(env, 'POST', '/api/apps/quick-connect', {
      cookie,
      body: {
        apps: [
          {
            app_name: 'Beta Reader',
            package_name: 'com.acme.betaapp',
            version_name: '2.0.0',
            version_code: 20,
            connection_config: { firebase_project_id: 'acme-cloud-2' },
          },
          {
            app_name: 'Gamma Player',
            package_name: 'com.acme.gammaapp',
            version_name: '3.5.1',
            version_code: 351,
          },
        ],
      },
    });
    assert.equal(quickBatch.status, 201);
    const quickBatchJson = (await quickBatch.json()) as {
      connectedCount: number;
      connected: Array<{ app: { id: number; packageName: string; versionCode: number } }>;
    };
    assert.equal(quickBatchJson.connectedCount, 2);
    assert.equal(quickBatchJson.connected[0].app.packageName, 'com.acme.betaapp');
    assert.equal(quickBatchJson.connected[0].app.versionCode, 20);
    assert.equal(quickBatchJson.connected[1].app.versionCode, 351);

    // Partial conflict handling: re-sending com.acme.betaapp + new com.acme.deltaapp connects Delta and reports conflict on Beta
    const partialBatch = await apiCall(env, 'POST', '/api/apps/quick-connect', {
      cookie,
      body: {
        apps: [
          { app_name: 'Beta Dup', package_name: 'com.acme.betaapp' },
          { app_name: 'Delta Studio', package_name: 'com.acme.deltaapp', version_code: 5 },
        ],
      },
    });
    assert.equal(partialBatch.status, 201);
    const partialJson = (await partialBatch.json()) as {
      connectedCount: number;
      conflicts: Array<{ package_name: string }>;
    };
    assert.equal(partialJson.connectedCount, 1);
    assert.equal(partialJson.conflicts.length, 1);
    assert.equal(partialJson.conflicts[0].package_name, 'com.acme.betaapp');

    // 3. SQL Pagination & Search across 4 connected apps
    const [page1Res, page2Res, searchRes] = await Promise.all([
      apiCall(env, 'GET', '/api/apps/overview?page=1&limit=2', { cookie }),
      apiCall(env, 'GET', '/api/apps/overview?page=2&limit=2', { cookie }),
      apiCall(env, 'GET', '/api/apps/overview?page=1&limit=10&search=gammaapp', { cookie }),
    ]);
    assert.equal(page1Res.status, 200);
    assert.equal(page2Res.status, 200);
    assert.equal(searchRes.status, 200);

    const p1 = (await page1Res.json()) as {
      summary: { totalApps: number };
      pagination: { page: number; limit: number; total: number; totalPages: number };
      apps: Array<{ packageName: string }>;
    };
    const p2 = (await page2Res.json()) as {
      pagination: { page: number; totalPages: number };
      apps: Array<{ packageName: string }>;
    };
    const sr = (await searchRes.json()) as {
      pagination: { total: number };
      apps: Array<{ packageName: string }>;
    };

    assert.equal(p1.summary.totalApps, 4);
    assert.equal(p1.pagination.total, 4);
    assert.equal(p1.pagination.totalPages, 2);
    assert.equal(p1.apps.length, 2);
    assert.equal(p2.apps.length, 2);
    assert.equal(sr.pagination.total, 1);
    assert.equal(sr.apps[0].packageName, 'com.acme.gammaapp');

    // 4. PATCH version_code + Remote Config + Announcements strict package isolation + no-store
    const patchAlpha = await apiCall(env, 'PATCH', `/api/apps/${alphaJson.app.id}`, {
      cookie,
      body: { version_name: '1.3.0', version_code: 13 },
    });
    assert.equal(patchAlpha.status, 200);
    const patchAlphaJson = (await patchAlpha.json()) as {
      app: { currentVersion: string; versionCode: number };
    };
    assert.equal(patchAlphaJson.app.currentVersion, '1.3.0');
    assert.equal(patchAlphaJson.app.versionCode, 13);

    const betaAppId = quickBatchJson.connected[0].app.id;
    await apiCall(env, 'POST', `/api/apps/${alphaJson.app.id}/announcements`, {
      cookie,
      body: { title: 'Alpha Only Update', body: 'Version 1.3.0 is live', active: 1, priority: 5 },
    });
    await apiCall(env, 'PUT', `/api/apps/${alphaJson.app.id}/remote-config`, {
      cookie,
      body: {
        maintenance: true,
        kill_switch: false,
        maintenance_message: 'Alpha maintenance window',
        flags: { alpha_flag: true },
      },
    });

    const [alphaSdkRc, betaSdkRc, betaSdkAnn] = await Promise.all([
      apiCall(env, 'GET', '/api/v1/sdk/remote-config?package_name=com.acme.alphaapp'),
      apiCall(env, 'GET', '/api/v1/sdk/remote-config?package_name=com.acme.betaapp'),
      apiCall(env, 'GET', '/api/v1/sdk/announcements?package_name=com.acme.betaapp&active=1'),
    ]);
    assert.equal(alphaSdkRc.status, 200);
    assert.equal(
      alphaSdkRc.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0'
    );
    const alphaRcJson = (await alphaSdkRc.json()) as {
      maintenance: boolean;
      version_gate: { current_version: string; version_code: number };
      flags: Record<string, unknown>;
    };
    assert.equal(alphaRcJson.maintenance, true);
    assert.equal(alphaRcJson.version_gate.current_version, '1.3.0');
    assert.equal(alphaRcJson.version_gate.version_code, 13);
    assert.equal(alphaRcJson.flags.alpha_flag, true);

    const betaRcJson = (await betaSdkRc.json()) as {
      appId: number;
      maintenance: boolean;
      version_gate: { version_code: number };
      flags: Record<string, unknown>;
    };
    assert.equal(betaRcJson.appId, betaAppId);
    assert.equal(betaRcJson.maintenance, false);
    assert.equal(betaRcJson.version_gate.version_code, 20);
    assert.equal(betaRcJson.flags.alpha_flag, undefined);

    const betaAnnJson = (await betaSdkAnn.json()) as { announcements: unknown[] };
    assert.equal(betaAnnJson.announcements.length, 0);
  } finally {
    close();
  }
});

test('Release versionCode sync, package_name cascade to products, and non-dummy default settings', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    // 1. Default seeded settings have no dummy ops@example.com email and start at 1.1.0
    const settingsRes = await apiCall(env, 'GET', '/api/settings', { cookie });
    assert.equal(settingsRes.status, 200);
    const settingsJson = (await settingsRes.json()) as {
      settings: Array<{ key: string; value: unknown }>;
    };
    const emailSetting = settingsJson.settings.find((s) => s.key === 'general.supportEmail');
    const verSetting = settingsJson.settings.find((s) => s.key === 'app.version');
    assert.equal(emailSetting?.value, '');
    assert.equal(verSetting?.value, '1.1.0');

    // 2. Register Candy Mind Match and create a product
    const createAppRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
        version_name: '1.1.0',
        version_code: 11,
      },
    });
    assert.equal(createAppRes.status, 201);
    const { app, initialApiKey } = (await createAppRes.json()) as {
      app: { id: number; appUid: string };
      initialApiKey: string;
    };

    const prodRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: { name: 'Booster Pack', price: 2.99, status: 'published' },
    });
    assert.equal(prodRes.status, 201);

    // 3. Publish a release with bumped versionName + versionCode -> reflected in remote-config & sdk/config
    const releaseRes = await apiCall(env, 'POST', '/api/app/releases', {
      cookie,
      body: {
        appId: app.id,
        version: '1.2.0',
        versionCode: 12,
        minSupportedVersion: '1.1.0',
        forceUpdate: true,
        platform: 'android',
      },
    });
    assert.equal(releaseRes.status, 201);
    const releaseJson = (await releaseRes.json()) as { versionCode: number };
    assert.equal(releaseJson.versionCode, 12);

    const [rcRes, cfgRes] = await Promise.all([
      apiCall(env, 'GET', '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'),
      apiCall(env, 'GET', '/api/v1/sdk/config', {
        headers: { 'X-App-Id': app.appUid, 'X-API-Key': initialApiKey },
      }),
    ]);
    assert.equal(rcRes.status, 200);
    assert.equal(cfgRes.status, 200);

    const rcJson = (await rcRes.json()) as {
      version_gate: { current_version: string; version_code: number; force_update: boolean };
    };
    assert.equal(rcJson.version_gate.current_version, '1.2.0');
    assert.equal(rcJson.version_gate.version_code, 12);
    assert.equal(rcJson.version_gate.force_update, true);

    const cfgJson = (await cfgRes.json()) as {
      app: { currentVersion: string; versionCode: number; forceUpdate: boolean };
    };
    assert.equal(cfgJson.app.currentVersion, '1.2.0');
    assert.equal(cfgJson.app.versionCode, 12);
    assert.equal(cfgJson.app.forceUpdate, true);

    // 4. PATCH /api/apps/:id version override + package_name rename cascades cleanly to products too
    await new Promise((r) => setTimeout(r, 15));
    const patchRes = await apiCall(env, 'PATCH', `/api/apps/${app.id}`, {
      cookie,
      body: {
        package_name: 'com.cyberking.candymindmatch.live',
        version_name: '1.2.1',
        version_code: 13,
      },
    });
    assert.equal(patchRes.status, 200);

    const [renamedRcRes, renamedProdRes] = await Promise.all([
      apiCall(env, 'GET', '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch.live'),
      apiCall(env, 'GET', '/api/v1/sdk/products?package_name=com.cyberking.candymindmatch.live'),
    ]);
    assert.equal(renamedRcRes.status, 200);
    assert.equal(renamedProdRes.status, 200);
    const renamedRc = (await renamedRcRes.json()) as {
      version_gate: { current_version: string; version_code: number };
    };
    const renamedProds = (await renamedProdRes.json()) as {
      count: number;
      products: Array<{ package_name: string }>;
    };
    assert.equal(renamedRc.version_gate.current_version, '1.2.1');
    assert.equal(renamedRc.version_gate.version_code, 13);
    assert.equal(renamedProds.count, 1);
    assert.equal(renamedProds.products[0].package_name, 'com.cyberking.candymindmatch.live');
  } finally {
    close();
  }
});

test('Ads Controls, Rewarded Ad Unit, Periodic Interval Clamping (120-300s) & Placement Flags Sync Live', async () => {
  // 1. Pure helper validation & clamping
  assert.equal(clampPeriodicAdIntervalSeconds(45), 120);
  assert.equal(clampPeriodicAdIntervalSeconds(900), 300);
  assert.equal(clampPeriodicAdIntervalSeconds(undefined), 180);
  assert.equal(clampPeriodicAdIntervalSeconds('240'), 240);

  assert.equal(
    sanitizeAdUnitId(' ca-app-pub-7063091077618207/1122334455 '),
    'ca-app-pub-7063091077618207/1122334455'
  );
  assert.equal(sanitizeAdUnitId('bad<script>id'), '');

  const baseAdControls = extractAdControls({}, { adsEnabled: true, admobAppId: 'ca-app-pub-123~456' });
  assert.equal(baseAdControls.ads_enabled, true);
  assert.equal(baseAdControls.periodic_ad_interval_seconds, 180);
  assert.equal(baseAdControls.show_banner_on_game, true);

  const patched = sanitizeAdControlsPatch(
    {
      rewarded_ads_enabled: true,
      rewarded_ad_unit_id: 'ca-app-pub-7063091077618207/9988776655',
      periodic_ad_interval_seconds: 60, // clamps to 120
      show_banner_on_map: false,
      ad_on_three_stars_enabled: false,
    },
    baseAdControls
  );
  assert.equal(patched.rewarded_ad_unit_id, 'ca-app-pub-7063091077618207/9988776655');
  assert.equal(patched.periodic_ad_interval_seconds, 120);
  assert.equal(patched.show_banner_on_map, false);
  assert.equal(patched.ad_on_three_stars_enabled, false);

  const savedSettings = withAdControlsSettings({}, patched);
  assert.equal(extractAdControls(savedSettings).rewarded_ad_unit_id, 'ca-app-pub-7063091077618207/9988776655');

  // 2. End-to-End API Sync across PUT /remote-config, PATCH /apps/:id, GET /sdk/remote-config & GET /sdk/config
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    const createAppRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
        version_name: '1.1.0',
        version_code: 10,
      },
    });
    assert.equal(createAppRes.status, 201);
    const { app, initialApiKey } = (await createAppRes.json()) as {
      app: { id: number; appUid: string };
      initialApiKey: string;
    };

    const putRcRes = await apiCall(env, 'PUT', `/api/apps/${app.id}/remote-config`, {
      cookie,
      body: {
        maintenance: false,
        kill_switch: false,
        ads_enabled: true,
        banner_ads_enabled: true,
        interstitial_ads_enabled: true,
        rewarded_ads_enabled: true,
        admob_app_id: 'ca-app-pub-7063091077618207~1010101010',
        banner_ad_unit_id: 'ca-app-pub-7063091077618207/1111111111',
        interstitial_ad_unit_id: 'ca-app-pub-7063091077618207/2222222222',
        rewarded_ad_unit_id: 'ca-app-pub-7063091077618207/3333333333',
        periodic_ad_interval_seconds: 500, // should clamp to 300
        ad_on_three_stars_enabled: true,
        ad_on_level_unlock_enabled: false,
        show_banner_on_home: true,
        show_banner_on_map: false,
        show_banner_on_game: true,
        flags: { custom_level_bonus: 25 },
      },
    });
    assert.equal(putRcRes.status, 200);

    const [sdkRcRes, sdkCfgRes] = await Promise.all([
      apiCall(env, 'GET', '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'),
      apiCall(env, 'GET', '/api/v1/sdk/config', {
        headers: { 'X-App-Id': app.appUid, 'X-API-Key': initialApiKey },
      }),
    ]);
    assert.equal(sdkRcRes.status, 200);
    assert.equal(sdkCfgRes.status, 200);
    assert.equal(
      sdkRcRes.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0'
    );

    const rcJson = (await sdkRcRes.json()) as {
      maintenance: boolean;
      kill_switch: boolean;
      ads: Record<string, unknown>;
      flags: Record<string, unknown>;
    };
    assert.equal(rcJson.ads.enabled, true);
    assert.equal(rcJson.ads.ads_enabled, true);
    assert.equal(rcJson.ads.banner_ads_enabled, true);
    assert.equal(rcJson.ads.interstitial_ads_enabled, true);
    assert.equal(rcJson.ads.rewarded_ads_enabled, true);
    assert.equal(rcJson.ads.admob_app_id, 'ca-app-pub-7063091077618207~1010101010');
    assert.equal(rcJson.ads.banner_ad_unit_id, 'ca-app-pub-7063091077618207/1111111111');
    assert.equal(rcJson.ads.interstitial_ad_unit_id, 'ca-app-pub-7063091077618207/2222222222');
    assert.equal(rcJson.ads.rewarded_ad_unit_id, 'ca-app-pub-7063091077618207/3333333333');
    assert.equal(rcJson.ads.periodic_ad_interval_seconds, 300);
    assert.equal(rcJson.ads.ad_on_three_stars_enabled, true);
    assert.equal(rcJson.ads.ad_on_level_unlock_enabled, false);
    assert.equal(rcJson.ads.show_banner_on_home, true);
    assert.equal(rcJson.ads.show_banner_on_map, false);
    assert.equal(rcJson.ads.show_banner_on_game, true);

    assert.equal(rcJson.flags.rewarded_ad_unit_id, 'ca-app-pub-7063091077618207/3333333333');
    assert.equal(rcJson.flags.periodic_ad_interval_seconds, 300);
    assert.equal(rcJson.flags.show_banner_on_map, false);
    assert.equal(rcJson.flags.custom_level_bonus, 25);

    const cfgJson = (await sdkCfgRes.json()) as {
      ads: Record<string, unknown>;
    };
    assert.equal(cfgJson.ads.rewarded_ad_unit_id, 'ca-app-pub-7063091077618207/3333333333');
    assert.equal(cfgJson.ads.periodic_ad_interval_seconds, 300);
    assert.equal(cfgJson.ads.ad_on_level_unlock_enabled, false);
    assert.equal(cfgJson.ads.show_banner_on_map, false);

    // Patch ads + toggle maintenance & kill_switch immediately
    const patchAppRes = await apiCall(env, 'PATCH', `/api/apps/${app.id}`, {
      cookie,
      body: {
        periodic_ad_interval_seconds: 180,
        rewarded_ads_enabled: false,
      },
    });
    assert.equal(patchAppRes.status, 200);

    await apiCall(env, 'PUT', `/api/apps/${app.id}/remote-config`, {
      cookie,
      body: {
        maintenance: true,
        kill_switch: true,
        maintenance_message: 'Instant maintenance check',
      },
    });

    const updatedRcRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'
    );
    const updatedRc = (await updatedRcRes.json()) as {
      maintenance: boolean;
      kill_switch: boolean;
      maintenance_message: string;
      ads: Record<string, unknown>;
    };
    assert.equal(updatedRc.maintenance, true);
    assert.equal(updatedRc.kill_switch, true);
    assert.equal(updatedRc.maintenance_message, 'Instant maintenance check');
    assert.equal(updatedRc.ads.periodic_ad_interval_seconds, 180);
    assert.equal(updatedRc.ads.rewarded_ads_enabled, false);
    // Unchanged unit ID must remain preserved cleanly
    assert.equal(updatedRc.ads.rewarded_ad_unit_id, 'ca-app-pub-7063091077618207/3333333333');
  } finally {
    close();
  }
});

test('Candy Mind Match v1.2.0: Strict HTTPS, Links, Share, Privacy Policy, Bootstrap, Banners, Game Flags, App Announcements, Events & Error Reports', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    // 1. Register Candy Mind Match v1.2.0 (versionCode 11) with production AdMob IDs
    const appRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
        version_name: '1.2.0',
        version_code: 11,
        admobAppId: 'ca-app-pub-7063091077618207~5069274987',
        connection_config: {
          firebase_project_id: 'psychic-advantage-nsmzh',
          firebase_app_id: '1:663704095886:android:51917d3b7fb6839b798ddf',
        },
      },
    });
    assert.equal(appRes.status, 201);
    const { app } = (await appRes.json()) as { app: { id: number; appUid: string } };

    // 2. Reject insecure http:// and javascript: URLs with HTTP 400 across remote-config, privacy-policy & announcements
    const badHttpLink = await apiCall(env, 'PUT', `/api/apps/${app.id}/remote-config`, {
      cookie,
      body: {
        links: { play_store_url: 'http://insecure.example.com/app' },
      },
    });
    assert.equal(badHttpLink.status, 400);

    const badJsShare = await apiCall(env, 'PUT', `/api/apps/${app.id}/remote-config`, {
      cookie,
      body: {
        share: { share_url: 'javascript:alert(1)' },
      },
    });
    assert.equal(badJsShare.status, 400);

    const badPrivacyUrl = await apiCall(env, 'PUT', `/api/apps/${app.id}/privacy-policy`, {
      cookie,
      body: { policy_url: 'http://plain.example.com/privacy' },
    });
    assert.equal(badPrivacyUrl.status, 400);

    const badAnnUrl = await apiCall(env, 'POST', `/api/apps/${app.id}/announcements`, {
      cookie,
      body: {
        title: 'Bad link',
        body: 'Test',
        actionType: 'URL',
        actionTarget: 'http://insecure.example.com/promo',
      },
    });
    assert.equal(badAnnUrl.status, 400);

    // 3. Configure valid Remote Config with Links, Share Rewards, Privacy Policy, Banners, Extended Ads & Game Flags
    const putRc = await apiCall(env, 'PUT', `/api/apps/${app.id}/remote-config`, {
      cookie,
      body: {
        ads_enabled: true,
        use_test_ads: false,
        admob_app_id: 'ca-app-pub-7063091077618207~5069274987',
        banner_ad_unit_id: 'ca-app-pub-7063091077618207/1182321667',
        interstitial_ad_unit_id: 'ca-app-pub-7063091077618207/2422930347',
        interstitial_interval: 25, // clamps to 10
        daily_bonus_enabled: true,
        maintenance_details: {
          enabled: false,
          title: 'Scheduled Upgrade',
          message: 'Back shortly.',
          retry_after_seconds: 120,
        },
        version_gate: {
          min_supported_version_code: 99, // must clamp safely <= 11
          updateTitle: 'New Candy Levels!',
          updateMessage: 'Update to 1.2.0 for bonus coins.',
          storeUrl: 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
        },
        links: {
          play_store_url: 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
          privacy_policy_url: 'https://candymindmatch.com/privacy',
          terms_url: 'https://candymindmatch.com/terms',
          website_url: 'https://candymindmatch.com',
          support_url: 'https://candymindmatch.com/support',
          support_email: 'support@candymindmatch.com',
        },
        share: {
          enabled: true,
          title: 'Invite Friends to Candy Mind Match',
          message: 'Play & earn bonus coins!',
          share_url: 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
          reward_coins: 100,
          reward_boosters: 2,
          cooldown_seconds: 86400,
          max_rewards_per_day: 3,
        },
        banners: [
          {
            id: 'banner_season_2',
            enabled: true,
            title: 'Season 2 Mega Match',
            message: 'Win double boosters today',
            badge: 'HOT',
            cta_label: 'Play Level',
            actionType: 'LEVELS',
            actionTarget: '15',
            priority: 10,
          },
        ],
        feature_flags: {
          share_reward_enabled: true,
          hints_enabled: true,
          shuffle_enabled: false,
          live_banners_enabled: true,
          online_prompt_enabled: true,
          streak_multiplier_enabled: true,
          early_finish_allowed: false,
        },
      },
    });
    assert.equal(putRc.status, 200);

    const putPp = await apiCall(env, 'PUT', `/api/apps/${app.id}/privacy-policy`, {
      cookie,
      body: {
        last_updated: '2026-12-01',
        intro_text: 'Candy Mind Match respects your privacy.',
        policy_url: 'https://candymindmatch.com/privacy',
        sections: [
          { title: 'Data Collected', body: 'Only anonymous crash telemetry and game progress.' },
          { title: 'Ads & Consent', body: 'Google AdMob serves standard family-safe ads.' },
        ],
      },
    });
    assert.equal(putPp.status, 200);

    // 4. Create pinned announcement with action metadata
    const annRes = await apiCall(env, 'POST', `/api/apps/${app.id}/announcements`, {
      cookie,
      body: {
        title: 'Weekend Blitz!',
        body: 'Earn 2x coins on every 3-star clear.',
        priority: 50,
        active: 1,
        badge: 'LIVE',
        ctaText: 'Play Now',
        actionType: 'PLAY',
        actionTarget: 'blitz',
        isPinned: true,
      },
    });
    assert.equal(annRes.status, 201);

    // 5. Verify CORS Preflight allows Android SDK headers
    const preflightRes = await handleApiRequest(
      new Request('http://localhost:3000/api/v1/errors/report', {
        method: 'OPTIONS',
        headers: {
          host: 'localhost:3000',
          origin: 'https://android.local',
          'access-control-request-headers': 'X-Aegis-Namespace, X-App-Version-Code, X-App-Version-Name, Cache-Control',
        },
      }),
      env
    );
    assert.equal(preflightRes.status, 204);
    const allowedHeaders = preflightRes.headers.get('access-control-allow-headers') || '';
    assert.ok(allowedHeaders.includes('X-Aegis-Namespace'));
    assert.ok(allowedHeaders.includes('X-App-Version-Code'));
    assert.ok(allowedHeaders.includes('X-App-Version-Name'));
    assert.ok(allowedHeaders.includes('Cache-Control'));

    // 6. Verify /api/v1/sdk/remote-config, /api/v1/sdk/privacy-policy, /api/v1/sdk/bootstrap, /api/v1/sdk/data/app_announcements, /api/v1/sdk/store
    const [rcRes, ppRes, bootRes, dataAnnRes, storeRes] = await Promise.all([
      apiCall(env, 'GET', '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'),
      apiCall(env, 'GET', '/api/v1/sdk/privacy-policy?package_name=com.cyberking.candymindmatch'),
      apiCall(env, 'GET', '/api/v1/sdk/bootstrap?package_name=com.cyberking.candymindmatch'),
      apiCall(env, 'GET', '/api/v1/sdk/data/app_announcements?package_name=com.cyberking.candymindmatch'),
      apiCall(env, 'GET', '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch'),
    ]);
    for (const r of [rcRes, ppRes, bootRes, dataAnnRes, storeRes]) {
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');
    }

    const rcJson = (await rcRes.json()) as {
      ads: {
        admob_app_id: string;
        banner_ad_unit_id: string;
        interstitial_ad_unit_id: string;
        use_test_ads: boolean;
        interstitial_interval: number;
        daily_bonus_enabled: boolean;
      };
      version_gate: {
        latest_version_code: number;
        min_supported_version_code: number;
        updateTitle: string;
      };
      links: { play_store_url: string; support_email: string };
      share: { reward_coins: number; reward_boosters: number };
      privacy_policy: { last_updated: string; sections: Array<{ title: string }> };
      banners: Array<{ id: string; actionType: string; actionTarget: string }>;
      feature_flags: Record<string, boolean>;
    };
    assert.equal(rcJson.ads.admob_app_id, 'ca-app-pub-7063091077618207~5069274987');
    assert.equal(rcJson.ads.banner_ad_unit_id, 'ca-app-pub-7063091077618207/1182321667');
    assert.equal(rcJson.ads.interstitial_ad_unit_id, 'ca-app-pub-7063091077618207/2422930347');
    assert.equal(rcJson.ads.use_test_ads, false);
    assert.equal(rcJson.ads.interstitial_interval, 10);
    assert.equal(rcJson.ads.daily_bonus_enabled, true);
    assert.equal(rcJson.version_gate.latest_version_code, 11);
    assert.equal(rcJson.version_gate.min_supported_version_code, 11);
    assert.equal(rcJson.version_gate.updateTitle, 'New Candy Levels!');
    assert.equal(rcJson.links.support_email, 'support@candymindmatch.com');
    assert.equal(rcJson.share.reward_coins, 100);
    assert.equal(rcJson.share.reward_boosters, 2);
    assert.equal(rcJson.privacy_policy.last_updated, '2026-12-01');
    assert.equal(rcJson.privacy_policy.sections.length, 2);
    assert.equal(rcJson.banners[0].actionType, 'LEVELS');
    assert.equal(rcJson.feature_flags.share_reward_enabled, true);
    assert.equal(rcJson.feature_flags.shuffle_enabled, false);
    assert.equal(rcJson.feature_flags.early_finish_allowed, false);

    const ppJson = (await ppRes.json()) as {
      ok: boolean;
      last_updated: string;
      sections: Array<{ title: string }>;
    };
    assert.equal(ppJson.ok, true);
    assert.equal(ppJson.last_updated, '2026-12-01');
    assert.equal(ppJson.sections.length, 2);

    const bootJson = (await bootRes.json()) as {
      ok: boolean;
      remote_config: { package_name: string };
      announcements: Array<{ badge: string; isPinned: boolean }>;
      privacy_policy: { last_updated: string };
    };
    assert.equal(bootJson.ok, true);
    assert.equal(bootJson.remote_config.package_name, 'com.cyberking.candymindmatch');
    assert.equal(bootJson.announcements[0].badge, 'LIVE');
    assert.equal(bootJson.announcements[0].isPinned, true);
    assert.equal(bootJson.privacy_policy.last_updated, '2026-12-01');

    const dataAnnJson = (await dataAnnRes.json()) as {
      count: number;
      records: Array<{ record_uid: string; ctaText: string; actionType: string; isPinned: boolean }>;
    };
    assert.equal(dataAnnJson.count, 1);
    assert.ok(dataAnnJson.records[0].record_uid.startsWith('ann_'));
    assert.equal(dataAnnJson.records[0].ctaText, 'Play Now');
    assert.equal(dataAnnJson.records[0].actionType, 'PLAY');
    assert.equal(dataAnnJson.records[0].isPinned, true);

    const storeJson = (await storeRes.json()) as {
      announcements: Array<{ badge: string; ctaText: string; actionType: string; isPinned: boolean }>;
    };
    assert.equal(storeJson.announcements[0].badge, 'LIVE');
    assert.equal(storeJson.announcements[0].ctaText, 'Play Now');
    assert.equal(storeJson.announcements[0].actionType, 'PLAY');
    assert.equal(storeJson.announcements[0].isPinned, true);

    // 7. Heartbeat with namespace, screen, trigger, is_online; Batched Events; and Error Report without CSRF blocking
    const hbRes = await apiCall(env, 'POST', '/api/v1/sdk/heartbeat', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        namespace: 'ns_atlas_android_app_a252cf',
        version_name: '1.2.0',
        version_code: 11,
        is_online: true,
        screen: 'home',
        trigger: 'app_resume',
        timestamp_ms: Date.now(),
      },
    });
    assert.equal(hbRes.status, 200);
    const hbJson = (await hbRes.json()) as {
      heartbeat: { namespace: string; screen: string; trigger: string; is_online: boolean };
    };
    assert.equal(hbJson.heartbeat.namespace, 'ns_atlas_android_app_a252cf');
    assert.equal(hbJson.heartbeat.screen, 'home');
    assert.equal(hbJson.heartbeat.trigger, 'app_resume');
    assert.equal(hbJson.heartbeat.is_online, true);

    const eventsRes = await apiCall(env, 'POST', '/api/v1/sdk/events', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        namespace: 'ns_atlas_android_app_a252cf',
        events: [
          {
            event: 'coin_shop_candy_mixer',
            params: { coins: 150, boosters: 1, screen: 'coin_shop' },
          },
          {
            event: 'share_reward_granted',
            params: { coins: 100, source: 'whatsapp_share' },
          },
          {
            event: 'save_integrity_reset',
            severity: 'warn',
            params: { reason: 'checksum_mismatch' },
          },
        ],
      },
    });
    assert.equal(eventsRes.status, 201);
    const eventsJson = (await eventsRes.json()) as { recorded: number };
    assert.equal(eventsJson.recorded, 3);

    const errRes = await apiCall(env, 'POST', '/api/v1/errors/report', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        namespace: 'ns_atlas_android_app_a252cf',
        severity: 'error',
        error_type: 'BillingClientTimeout',
        message: 'Play billing connection timed out',
        screen: 'coin_shop',
        version_name: '1.2.0',
        version_code: 11,
      },
    });
    assert.equal(errRes.status, 201);
    assert.equal(errRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');

    const wsRes = await apiCall(env, 'GET', `/api/apps/${app.id}/workspace`, { cookie });
    const wsJson = (await wsRes.json()) as {
      recentEvents: Array<{ eventName: string; payload?: Record<string, unknown> }>;
    };
    const eventNames = wsJson.recentEvents.map((e) => e.eventName);
    assert.ok(eventNames.includes('coin_shop_candy_mixer'));
    assert.ok(eventNames.includes('share_reward_granted'));
    assert.ok(eventNames.includes('BillingClientTimeout'));
  } finally {
    close();
  }
});

test('Candy Mind Match defaults, pub-7063091077618207 AdMob sync, and safe force_update guardrail', async () => {
  assert.equal(resolveSafeForceUpdate(true, ''), false);
  assert.equal(resolveSafeForceUpdate(true, 'http://play.google.com/store/apps/details?id=x'), false);
  assert.equal(
    resolveSafeForceUpdate(
      true,
      'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch'
    ),
    true
  );
  assert.equal(
    resolveSafeForceUpdate(
      false,
      'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch'
    ),
    false
  );

  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    // 1. Register Candy Mind Match via POST /api/apps without overriding AdMob/version fields -> uses synced production defaults
    const createCandyRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
      },
    });
    assert.equal(createCandyRes.status, 201);
    const createdCandy = (await createCandyRes.json()) as {
      app: { id: number; appUid: string; admobAppId: string; currentVersion: string; versionCode: number };
      initialApiKey: string;
    };
    assert.equal(createdCandy.app.currentVersion, '1.2.0');
    assert.equal(createdCandy.app.versionCode, 11);
    assert.equal(createdCandy.app.admobAppId, 'ca-app-pub-7063091077618207~5069274987');

    const [rcRes, cfgRes] = await Promise.all([
      apiCall(env, 'GET', '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'),
      apiCall(env, 'GET', '/api/v1/sdk/config', {
        headers: { 'X-App-Id': createdCandy.app.appUid, 'X-API-Key': createdCandy.initialApiKey },
      }),
    ]);
    assert.equal(rcRes.status, 200);
    assert.equal(cfgRes.status, 200);

    const rcJson = (await rcRes.json()) as {
      ads: Record<string, unknown>;
      links: { play_store_url: string };
      version_gate: {
        current_version: string;
        version_code: number;
        min_supported_version: string;
        min_supported_version_code: number;
        force_update: boolean;
        storeUrl: string;
      };
    };
    assert.equal(rcJson.ads.publisher_id, 'pub-7063091077618207');
    assert.equal(rcJson.ads.admob_app_id, 'ca-app-pub-7063091077618207~5069274987');
    assert.equal(rcJson.ads.banner_ad_unit_id, 'ca-app-pub-7063091077618207/1182321667');
    assert.equal(rcJson.ads.interstitial_ad_unit_id, 'ca-app-pub-7063091077618207/2422930347');
    assert.equal(rcJson.ads.ads_enabled, true);
    assert.equal(rcJson.ads.use_test_ads, false);
    assert.equal(rcJson.ads.banner_ads_enabled, true);
    assert.equal(rcJson.ads.interstitial_ads_enabled, true);
    assert.equal(rcJson.ads.show_banner_on_home, true);
    assert.equal(rcJson.ads.show_banner_on_map, true);
    assert.equal(rcJson.ads.show_banner_on_game, true);
    assert.equal(
      rcJson.links.play_store_url,
      'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch'
    );
    assert.equal(rcJson.version_gate.current_version, '1.2.0');
    assert.equal(rcJson.version_gate.version_code, 11);
    assert.equal(rcJson.version_gate.min_supported_version, '1.2.0');
    assert.equal(rcJson.version_gate.min_supported_version_code, 11);
    assert.equal(rcJson.version_gate.force_update, false);
    assert.equal(
      rcJson.version_gate.storeUrl,
      'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch'
    );

    const cfgJson = (await cfgRes.json()) as {
      app: Record<string, unknown>;
      ads: Record<string, unknown>;
      version_gate: Record<string, unknown>;
    };
    assert.equal(cfgJson.app.currentVersion, '1.2.0');
    assert.equal(cfgJson.app.versionCode, 11);
    assert.equal(cfgJson.app.minSupportedVersion, '1.2.0');
    assert.equal(cfgJson.app.minSupportedVersionCode, 11);
    assert.equal(cfgJson.app.forceUpdate, false);
    assert.equal(cfgJson.app.force_update, false);
    assert.equal(
      cfgJson.app.storeUrl,
      'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch'
    );
    assert.equal(cfgJson.ads.publisher_id, 'pub-7063091077618207');
    assert.equal(cfgJson.ads.admob_app_id, 'ca-app-pub-7063091077618207~5069274987');
    assert.equal(cfgJson.ads.banner_ad_unit_id, 'ca-app-pub-7063091077618207/1182321667');
    assert.equal(cfgJson.ads.interstitial_ad_unit_id, 'ca-app-pub-7063091077618207/2422930347');
    assert.equal(cfgJson.ads.use_test_ads, false);

    // 2. Non-Candy app without storeUrl cannot enable force_update on remote-config, PATCH, or release publish
    const createOtherRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Guardrail Test App',
        package_name: 'com.cyberking.guardrailtest',
        platform: 'android',
      },
    });
    assert.equal(createOtherRes.status, 201);
    const otherApp = ((await createOtherRes.json()) as { app: { id: number } }).app;

    const badRcForce = await apiCall(env, 'PUT', `/api/apps/${otherApp.id}/remote-config`, {
      cookie,
      body: { force_update: true },
    });
    assert.equal(badRcForce.status, 400);

    const badPatchForce = await apiCall(env, 'PATCH', `/api/apps/${otherApp.id}`, {
      cookie,
      body: { forceUpdate: true },
    });
    assert.equal(badPatchForce.status, 400);

    const badReleaseForce = await apiCall(env, 'POST', '/api/app/releases', {
      cookie,
      body: {
        appId: otherApp.id,
        version: '1.0.1',
        versionCode: 2,
        minSupportedVersion: '1.0.1',
        forceUpdate: true,
        platform: 'android',
      },
    });
    assert.equal(badReleaseForce.status, 400);
  } finally {
    close();
  }
});

test('Migration 0006 and startup reconciliation upgrade legacy Candy Mind Match DB state cleanly', async () => {
  const { d1, raw } = createLocalD1Database(':memory:', { skipMigrations: true });
  const env: WorkerEnv = {
    DB: d1,
    APP_URL: 'http://localhost:3000',
    ASSETS: { fetch: async () => new Response('Not Found', { status: 404 }) },
  };
  try {
    // Apply migrations 0001..0005 to simulate a pre-0006 live D1 database
    const migrationsDir = path.resolve(process.cwd(), 'migrations');
    const pre0006Files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql') && !f.startsWith('0006_'))
      .sort();
    for (const f of pre0006Files) {
      raw.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
    }

    // Seed a legacy Candy Mind Match record with an outdated publisher ID, v1.1.0, force_update=1, and empty storeUrl
    const now = Date.now();
    raw
      .prepare(
        `INSERT INTO connected_apps (
          app_uid, slug, name, platform, package_name, package_or_domain, status,
          current_version, min_supported_version, force_update, admob_app_id, ads_enabled,
          backend_namespace, settings_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'app_candy_legacy',
        'candy-mind-match',
        'Candy Mind Match',
        'android',
        'com.cyberking.candymindmatch',
        'com.cyberking.candymindmatch',
        'connected',
        '1.1.0',
        '1.1.0',
        1,
        'ca-app-pub-1111111111111111~9999999999',
        0,
        'ns_atlas_android_app_a252cf',
        JSON.stringify({
          versionCode: 10,
          adControls: {
            ads_enabled: false,
            use_test_ads: true,
            banner_ads_enabled: false,
            interstitial_ads_enabled: false,
            show_banner_on_home: false,
            show_banner_on_map: false,
            show_banner_on_game: false,
            admob_app_id: 'ca-app-pub-1111111111111111~9999999999',
            banner_ad_unit_id: 'ca-app-pub-1111111111111111/1111111111',
            interstitial_ad_unit_id: 'ca-app-pub-1111111111111111/2222222222',
            rewarded_ad_unit_id: 'ca-app-pub-1111111111111111/3333333333',
          },
        }),
        now,
        now
      );
    const insertedApp = raw
      .prepare(`SELECT id FROM connected_apps WHERE app_uid = 'app_candy_legacy'`)
      .get() as { id: number };
    raw
      .prepare(
        `INSERT INTO app_remote_configs (app_id, package_name, flags_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        insertedApp.id,
        'com.cyberking.candymindmatch',
        JSON.stringify({
          admob_app_id: 'ca-app-pub-1111111111111111~9999999999',
          use_test_ads: true,
          custom_feature: 'keep_me',
        }),
        now,
        now
      );
    raw
      .prepare(
        `INSERT INTO app_releases (app_id, version, min_supported_version, force_update, platform, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(insertedApp.id, '1.1.0', '1.1.0', 1, 'android', 'active', now);

    // Run migration 0006
    const mig0006Sql = fs.readFileSync(path.join(migrationsDir, '0006_sync_candy_mind_match.sql'), 'utf8');
    raw.exec(mig0006Sql);

    // Fetch live remote-config via Worker handler (which also exercises seed/reconciliation without clobbering)
    const rcRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(rcRes.status, 200);
    const rcJson = (await rcRes.json()) as {
      ads: Record<string, unknown>;
      flags: Record<string, unknown>;
      links: { play_store_url: string };
      version_gate: {
        current_version: string;
        version_code: number;
        min_supported_version: string;
        min_supported_version_code: number;
        force_update: boolean;
        storeUrl: string;
      };
    };

    assert.equal(rcJson.ads.publisher_id, 'pub-7063091077618207');
    assert.equal(rcJson.ads.admob_app_id, 'ca-app-pub-7063091077618207~5069274987');
    assert.equal(rcJson.ads.banner_ad_unit_id, 'ca-app-pub-7063091077618207/1182321667');
    assert.equal(rcJson.ads.interstitial_ad_unit_id, 'ca-app-pub-7063091077618207/2422930347');
    assert.equal(rcJson.ads.rewarded_ad_unit_id, '');
    assert.equal(rcJson.ads.ads_enabled, true);
    assert.equal(rcJson.ads.use_test_ads, false);
    assert.equal(rcJson.ads.banner_ads_enabled, true);
    assert.equal(rcJson.ads.interstitial_ads_enabled, true);
    assert.equal(rcJson.ads.show_banner_on_home, true);
    assert.equal(rcJson.ads.show_banner_on_map, true);
    assert.equal(rcJson.ads.show_banner_on_game, true);
    assert.equal(rcJson.flags.custom_feature, 'keep_me');
    assert.equal(rcJson.version_gate.current_version, '1.2.0');
    assert.equal(rcJson.version_gate.version_code, 11);
    assert.equal(rcJson.version_gate.min_supported_version, '1.2.0');
    assert.equal(rcJson.version_gate.min_supported_version_code, 11);
    assert.equal(rcJson.version_gate.force_update, false);
    assert.equal(
      rcJson.version_gate.storeUrl,
      'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch'
    );
    assert.equal(
      rcJson.links.play_store_url,
      'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch'
    );
  } finally {
    raw.close();
  }
});



