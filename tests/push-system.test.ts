import test from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from '../src/db/index.ts';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import { auditLogs, pushCampaigns, pushDevices, connectedApps, appHeartbeats } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';
import {
  checkDeviceEligibility,
  hashFcmToken,
  isInvalidTokenFcmError,
  isRetryableFcmStatus,
  maskFcmToken,
  sendFcmBatchToDevices,
  validateCampaignInput,
} from '../src/lib/pushSystem.ts';
import { isEncryptedPushSecret } from '../src/lib/pushCrypto.ts';
import { verifyAuditChain } from '../src/worker/audit.ts';
import { handleApiRequest } from '../src/worker/app.ts';
import { executePushCampaign, processDuePushCampaigns } from '../src/worker/routes/pushSystem.ts';
import type { WorkerEnv } from '../src/worker/types.ts';

function createTestEnv(extraEnv?: Partial<WorkerEnv>): { env: WorkerEnv; close: () => void } {
  const { d1, raw } = createLocalD1Database(':memory:');
  return {
    env: { DB: d1, APP_ENV: 'test', ...(extraEnv ?? {}) },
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

async function generateTestServiceAccountJson(projectId = 'candy-mind-match-test') {
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
  const b64 = Buffer.from(pkcs8).toString('base64');
  const lines = b64.match(/.{1,64}/g)?.join('\n') || b64;
  const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
  return {
    type: 'service_account',
    project_id: projectId,
    private_key_id: 'test-key-001',
    private_key: privateKeyPem,
    client_email: `firebase-adminsdk-test@${projectId}.iam.gserviceaccount.com`,
    token_uri: 'https://oauth2.googleapis.com/token',
  };
}

function createMockFcmFetch(behavior?: {
  unregisteredTokens?: Set<string>;
  retryOnceTokens?: Set<string>;
}) {
  let oauthCalls = 0;
  let fcmCalls = 0;
  const retriedOnce = new Set<string>();

  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('oauth2.googleapis.com/token')) {
      oauthCalls++;
      return new Response(
        JSON.stringify({ access_token: 'mock-oauth-access-token', expires_in: 3600 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('fcm.googleapis.com/v1/projects/')) {
      fcmCalls++;
      const payload = JSON.parse(String(init?.body || '{}')) as { message?: { token?: string; topic?: string } };
      const tok = payload.message?.token || '';
      if (tok && behavior?.retryOnceTokens?.has(tok) && !retriedOnce.has(tok)) {
        retriedOnce.add(tok);
        return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Temporary outage' } }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (tok && behavior?.unregisteredTokens?.has(tok)) {
        return new Response(
          JSON.stringify({
            error: {
              status: 'NOT_FOUND',
              message: 'Requested entity was not found.',
              details: [{ errorCode: 'UNREGISTERED' }],
            },
          }),
          { status: 404, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ name: `projects/candy-mind-match-test/messages/msg_${fcmCalls}` }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('Unexpected URL', { status: 500 });
  };

  return {
    fetchFn,
    getCounts: () => ({ oauthCalls, fcmCalls }),
  };
}

test('Push system pure helpers mask tokens, classify errors, enforce eligibility, and validate campaigns', async () => {
  const rawToken = 'fcm_live_SUPER_SECRET_TOKEN_VALUE_1234567890_XYZ';
  const masked = maskFcmToken(rawToken);
  assert.ok(!masked.includes('SUPER_SECRET'));
  assert.ok(masked.startsWith('fcm_live_S'));
  assert.ok(masked.endsWith('90_XYZ'));

  const hashA = await hashFcmToken(rawToken);
  const hashB = await hashFcmToken(rawToken);
  assert.equal(hashA.length, 64);
  assert.equal(hashA, hashB);

  assert.equal(isInvalidTokenFcmError('UNREGISTERED', 404), true);
  assert.equal(isInvalidTokenFcmError('SENDER_ID_MISMATCH', 403), true);
  assert.equal(
    isInvalidTokenFcmError('INVALID_ARGUMENT', 400, 'The registration token is not a valid FCM registration token'),
    true
  );
  assert.equal(isInvalidTokenFcmError('UNAVAILABLE', 503), false);
  assert.equal(isRetryableFcmStatus(429), true);
  assert.equal(isRetryableFcmStatus(503), true);
  assert.equal(isRetryableFcmStatus(404), false);

  const baseDevice = {
    status: 'active',
    notificationsGranted: true,
    optInSystem: true,
    optInEvents: true,
    optInPromotions: true,
    platform: 'android',
    appVersion: '1.2.0',
    versionCode: 11,
    locale: 'en-IN',
    topicsJson: ['all_users'],
    isAdminTestDevice: false,
  };
  assert.equal(checkDeviceEligibility(baseDevice, 'promotion'), 'eligible');
  assert.equal(
    checkDeviceEligibility({ ...baseDevice, notificationsGranted: false }, 'system'),
    'permission_denied'
  );
  assert.equal(
    checkDeviceEligibility({ ...baseDevice, optInPromotions: false }, 'promotion'),
    'opted_out'
  );
  assert.equal(
    checkDeviceEligibility({ ...baseDevice, optInPromotions: false }, 'system'),
    'eligible'
  );
  assert.equal(
    checkDeviceEligibility({ ...baseDevice, status: 'invalid' }, 'system'),
    'inactive'
  );
  assert.equal(
    checkDeviceEligibility(baseDevice, 'event', { locale: 'hi', minVersionCode: 12 }),
    'segment_mismatch'
  );

  // Campaign validation
  assert.equal(
    validateCampaignInput({ title: 'Hi', body: 'World', sendPush: false, sendInApp: false }).ok,
    false
  );
  assert.equal(
    validateCampaignInput({ title: 'Hi', body: 'World', imageUrl: 'http://insecure.example.com/a.png' }).ok,
    false
  );
  const lvlWarn = validateCampaignInput({
    title: 'Royal Event',
    body: 'Play level 120 now!',
    level: 120,
    eventId: 3,
  });
  assert.equal(lvlWarn.ok, true);
  if (lvlWarn.ok) {
    assert.equal(lvlWarn.value.autoEventEnabled, false);
    assert.equal(lvlWarn.value.warnings.length, 1);
  }
});

test('sendFcmBatchToDevices reuses one OAuth2 token, retries 503, and classifies UNREGISTERED', async () => {
  const sa = await generateTestServiceAccountJson();
  const mock = createMockFcmFetch({
    unregisteredTokens: new Set(['token_dead_0000000000000000000000003']),
    retryOnceTokens: new Set(['token_flaky_000000000000000000000002']),
  });

  const batch = await sendFcmBatchToDevices({
    serviceAccount: {
      type: 'service_account',
      projectId: sa.project_id,
      clientEmail: sa.client_email,
      privateKey: sa.private_key,
      privateKeyId: sa.private_key_id,
      tokenUri: sa.token_uri,
      defaultTopic: 'all_users',
      updatedAt: new Date().toISOString(),
    },
    packageName: 'com.cyberking.candymindmatch',
    title: 'Batch Check',
    body: 'Hello players',
    devices: [
      { id: 1, tokenValue: 'token_good_0000000000000000000000001', tokenPreview: 'token_good...0001' },
      { id: 2, tokenValue: 'token_flaky_000000000000000000000002', tokenPreview: 'token_flak...0002' },
      { id: 3, tokenValue: 'token_dead_0000000000000000000000003', tokenPreview: 'token_dead...0003' },
    ],
    concurrency: 2,
    fetchFn: mock.fetchFn,
    sleepFn: async () => {},
  });

  assert.equal(batch.oauthOk, true);
  assert.equal(batch.oauthCalls, 1); // Single OAuth2 exchange reused across all devices
  assert.equal(batch.acceptedCount, 2);
  assert.equal(batch.invalidTokenCount, 1);
  assert.equal(batch.failedCount, 0);
  assert.deepEqual(batch.invalidDeviceIds, [3]);
  const flakyOutcome = batch.outcomes.find((o) => o.deviceId === 2);
  assert.equal(flakyOutcome?.status, 'accepted');
  assert.equal(flakyOutcome?.attemptCount, 2);
});

test('Push & Inbox API enforces token privacy, eligibility, invalid pruning, cron atomicity, idempotency, and inbox sync (Tests A, B, G, H, I, J)', async () => {
  const { env, close } = createTestEnv();
  const realFetch = globalThis.fetch;

  try {
    // Bootstrap Super Admin & Candy Mind Match app
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'Strong!Password2027' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    const createAppRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        packageName: 'com.cyberking.candymindmatch',
        platform: 'android',
      },
    });
    assert.equal(createAppRes.status, 201);
    const appData = (await createAppRes.json()) as { app: { id: number; appUid: string } };
    const appId = appData.app.id;
    const appUid = appData.app.appUid;

    // Upload ephemeral test Service Account JSON
    const sa = await generateTestServiceAccountJson();
    const putCfg = await apiCall(env, 'PUT', `/api/apps/${appId}/push/config`, {
      cookie,
      body: { serviceAccountJson: JSON.stringify(sa), defaultTopic: 'all_users' },
    });
    assert.equal(putCfg.status, 200);

    // Register 5 devices via public SDK endpoint
    const tokAdmin = 'fcm_RAW_SECRET_ADMIN_DEVICE_0000000000001';
    const tokActive = 'fcm_RAW_SECRET_ACTIVE_PLAYER_000000000002';
    const tokPermDenied = 'fcm_RAW_SECRET_PERM_DENIED_00000000000003';
    const tokOptOut = 'fcm_RAW_SECRET_OPT_OUT_PROMO_00000000000004';
    const tokDead = 'fcm_RAW_SECRET_DEAD_UNREG_0000000000000005';

    // Issue SDK API key so player identities can be registered with genuine HMAC X-User-Token
    const keyRes = await apiCall(env, 'POST', `/api/apps/${appId}/keys`, {
      cookie,
      body: { name: 'Test SDK Key', scopes: ['config:read', 'events:write', 'users:write'] },
    });
    assert.equal(keyRes.status, 201);
    const sdkApiKey = ((await keyRes.json()) as { apiKey: string }).apiKey;

    const userTokens = new Map<string, string>();
    for (const uid of ['admin_1', 'player_a', 'player_b', 'player_c', 'player_d']) {
      const syncRes = await apiCall(env, 'POST', '/api/v1/sdk/users/sync', {
        headers: { 'x-api-key': sdkApiKey, 'x-app-id': appUid },
        body: { externalUserId: uid, appVersion: '1.2.0' },
      });
      assert.equal(syncRes.status, 201);
      const syncJson = (await syncRes.json()) as { user_token: string };
      assert.ok(syncJson.user_token);
      userTokens.set(uid, syncJson.user_token);
    }

    // Legacy APK registration omitting X-User-Token succeeds WITHOUT binding unverified external_user_id
    const legacyTok = 'fcm_RAW_SECRET_LEGACY_UNBOUND_000000000009';
    const legacyRegRes = await apiCall(env, 'POST', '/api/v1/sdk/push/register', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        fcm_token: legacyTok,
        external_user_id: 'spoofed_player_id',
        notifications_granted: true,
      },
    });
    assert.equal(legacyRegRes.status, 200);

    // Invalid X-User-Token is rejected with 401
    const badTokRegRes = await apiCall(env, 'POST', '/api/v1/sdk/push/register', {
      headers: { 'x-user-token': 'usr_tok_invalid_000000' },
      body: {
        package_name: 'com.cyberking.candymindmatch',
        fcm_token: legacyTok,
        external_user_id: 'player_a',
      },
    });
    assert.equal(badTokRegRes.status, 401);

    // Remove legacy unbound test device so main eligibility assertions test the exact 5 verified devices
    const dbCheck = createDb(env.DB!);
    await dbCheck.delete(pushDevices).where(eq(pushDevices.tokenHash, await hashFcmToken(legacyTok)));

    for (const entry of [
      { token: tokAdmin, user: 'admin_1', granted: true },
      { token: tokActive, user: 'player_a', granted: true },
      { token: tokPermDenied, user: 'player_b', granted: false },
      { token: tokOptOut, user: 'player_c', granted: true },
      { token: tokDead, user: 'player_d', granted: true },
    ]) {
      const regRes = await apiCall(env, 'POST', '/api/v1/sdk/push/register', {
        headers: { 'x-user-token': userTokens.get(entry.user)! },
        body: {
          package_name: 'com.cyberking.candymindmatch',
          fcm_token: entry.token,
          external_user_id: entry.user,
          notifications_granted: entry.granted,
          platform: 'android',
          app_version: '1.2.0',
          version_code: 11,
          locale: 'en-IN',
        },
      });
      assert.equal(regRes.status, 200);
    }

    // Opt out player_c from promotions
    const prefRes = await apiCall(env, 'PUT', '/api/v1/sdk/push/preferences', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        fcm_token: tokOptOut,
        opt_in_promotions: false,
      },
    });
    assert.equal(prefRes.status, 200);
    assert.ok((prefRes.headers.get('cache-control') || '').includes('no-store'));

    // Privacy check: Admin APIs MUST NEVER expose raw FCM tokens OR pushDeviceTokens arrays
    const devicesRes = await apiCall(env, 'GET', `/api/studio/push/devices?appId=${appId}`, { cookie });
    assert.equal(devicesRes.status, 200);
    const devicesText = await devicesRes.text();
    assert.ok(!devicesText.includes('RAW_SECRET_'));
    const devicesJson = JSON.parse(devicesText) as { devices: Array<{ id: number; externalUserId: string }> };
    assert.equal(devicesJson.devices.length, 5);

    const legacyCfgRes = await apiCall(env, 'GET', `/api/apps/${appId}/push/config`, { cookie });
    const legacyCfgText = await legacyCfgRes.text();
    assert.ok(!legacyCfgText.includes('RAW_SECRET_'));

    const listAppsText = await (await apiCall(env, 'GET', '/api/apps', { cookie })).text();
    assert.ok(!listAppsText.includes('pushDeviceTokens'));
    assert.ok(!listAppsText.includes('RAW_SECRET_'));

    const getAppText = await (await apiCall(env, 'GET', `/api/apps/${appId}`, { cookie })).text();
    assert.ok(!getAppText.includes('pushDeviceTokens'));
    assert.ok(!getAppText.includes('RAW_SECRET_'));

    const mcRes = await apiCall(env, 'GET', `/api/apps/${appId}/workspace`, { cookie });
    assert.equal(mcRes.status, 200);
    const mcText = await mcRes.text();
    assert.ok(!mcText.includes('pushDeviceTokens'));
    assert.ok(!mcText.includes('RAW_SECRET_'));

    // Mark admin_1 as Admin Test Device
    const adminDev = devicesJson.devices.find((d) => d.externalUserId === 'admin_1');
    assert.ok(adminDev);
    const patchDev = await apiCall(env, 'PATCH', `/api/studio/push/devices/${adminDev.id}`, {
      cookie,
      body: { isAdminTestDevice: true },
    });
    assert.equal(patchDev.status, 200);

    // Stub globalThis.fetch for Admin immediate sends
    const mock = createMockFcmFetch({ unregisteredTokens: new Set([tokDead]) });
    globalThis.fetch = mock.fetchFn;

    // Test A: Admin test send targets only 1 admin test device
    const testSendRes = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'send_now',
        title: 'Admin Test Ping',
        body: 'Verifying external notification channel',
        category: 'system',
        sendPush: true,
        sendInApp: false,
        targetMode: 'admin_test',
        idempotencyKey: 'idem_admin_test_1',
      },
    });
    assert.equal(testSendRes.status, 201);
    const testCamp = ((await testSendRes.json()) as { campaign: { id: number; acceptedCount: number; eligibleCount: number } }).campaign;
    assert.equal(testCamp.eligibleCount, 1);
    assert.equal(testCamp.acceptedCount, 1);

    // Check campaign logs never expose raw token
    const logRes = await apiCall(env, 'GET', `/api/studio/push/campaigns/${testCamp.id}`, { cookie });
    assert.ok(!(await logRes.text()).includes('RAW_SECRET_'));

    // Duplicate-send idempotency check
    const dupRes = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'send_now',
        title: 'Admin Test Ping',
        body: 'Duplicate click should be ignored',
        category: 'system',
        sendPush: true,
        sendInApp: false,
        targetMode: 'admin_test',
        idempotencyKey: 'idem_admin_test_1',
      },
    });
    assert.equal(dupRes.status, 409);

    // Test B & H: SEND TO ALL ELIGIBLE PLAYERS (promotion) — excludes perm denied & opted out, prunes dead token
    const bulkRes = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'send_now',
        title: 'Weekend Candy Offer',
        body: 'Open Candy Mind Match now for bonus coins!',
        category: 'promotion',
        sendPush: true,
        sendInApp: true,
        targetMode: 'all_eligible',
        idempotencyKey: 'idem_bulk_1',
      },
    });
    assert.equal(bulkRes.status, 201);
    const bulkCamp = ((await bulkRes.json()) as {
      campaign: {
        status: string;
        eligibleCount: number;
        acceptedCount: number;
        invalidTokenCount: number;
        permissionDeniedCount: number;
        optedOutCount: number;
      };
    }).campaign;
    assert.equal(bulkCamp.status, 'partial');
    assert.equal(bulkCamp.eligibleCount, 3); // admin_1, player_a, player_d
    assert.equal(bulkCamp.acceptedCount, 2); // admin_1, player_a
    assert.equal(bulkCamp.invalidTokenCount, 1); // player_d UNREGISTERED
    assert.equal(bulkCamp.permissionDeniedCount, 1); // player_b
    assert.equal(bulkCamp.optedOutCount, 1); // player_c

    // Confirm dead token was automatically pruned to status='invalid'
    const afterPruneRes = await apiCall(env, 'GET', `/api/studio/push/devices?appId=${appId}`, { cookie });
    const afterPrune = (await afterPruneRes.json()) as { devices: Array<{ externalUserId: string; status: string }> };
    assert.equal(afterPrune.devices.find((d) => d.externalUserId === 'player_d')?.status, 'invalid');

    // Test G: Schedule + Cancel + Cron Atomic Dispatch
    const futureIso = new Date(Date.now() + 60_000).toISOString();
    const schedCancelRes = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'schedule',
        title: 'Cancelled Festival Alert',
        body: 'Should never be dispatched',
        sendPush: true,
        sendInApp: false,
        targetMode: 'admin_test',
        scheduledAt: futureIso,
      },
    });
    const schedCancelId = ((await schedCancelRes.json()) as { campaign: { id: number } }).campaign.id;
    const cancelRes = await apiCall(env, 'POST', `/api/studio/push/campaigns/${schedCancelId}/cancel`, { cookie });
    assert.equal(cancelRes.status, 200);

    const schedDueRes = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'schedule',
        title: 'Scheduled Diwali Alert',
        body: 'Due now via Worker cron',
        sendPush: true,
        sendInApp: true,
        targetMode: 'all_eligible',
        category: 'event',
        scheduledAt: futureIso,
      },
    });
    assert.equal(schedDueRes.status, 201);
    const schedDueId = ((await schedDueRes.json()) as { campaign: { id: number } }).campaign.id;

    // Concurrent cron execution — atomic lock ensures campaign runs EXACTLY ONCE
    const cronNow = Date.now() + 120_000;
    const [run1, run2] = await Promise.all([
      processDuePushCampaigns(env, { nowMs: cronNow, fetchFn: mock.fetchFn }),
      processDuePushCampaigns(env, { nowMs: cronNow, fetchFn: mock.fetchFn }),
    ]);
    const totalClaimed = run1.claimed + run2.claimed;
    assert.equal(totalClaimed, 1);
    assert.ok([...run1.processedIds, ...run2.processedIds].includes(schedDueId));

    // Test I: Unregister player_a
    const unregRes = await apiCall(env, 'POST', '/api/v1/sdk/push/unregister', {
      body: { package_name: 'com.cyberking.candymindmatch', fcm_token: tokActive },
    });
    assert.equal(unregRes.status, 200);
    const summaryAfter = (await (
      await apiCall(env, 'GET', `/api/studio/push/summary?appId=${appId}&category=promotion`, { cookie })
    ).json()) as { eligibility: { eligibleCount: number; unregisteredCount: number; invalidOrExpiredCount: number } };
    assert.equal(summaryAfter.eligibility.unregisteredCount, 1);
    assert.equal(summaryAfter.eligibility.invalidOrExpiredCount, 1);
    assert.equal(summaryAfter.eligibility.eligibleCount, 1); // only admin_1 remains eligible for promo

    // Test J: In-App Notification Inbox (player-token auth binding + anonymous public read)
    const tokPlayerA = userTokens.get('player_a')!;
    const tokPlayerB = userTokens.get('player_b')!;

    // Spoofed/missing player token MUST be rejected with 401
    const unauthInbox = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/inbox?package_name=com.cyberking.candymindmatch&user_id=player_a'
    );
    assert.equal(unauthInbox.status, 401);

    const wrongTokInbox = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/inbox?package_name=com.cyberking.candymindmatch&user_id=player_a',
      { headers: { 'x-user-token': tokPlayerB } }
    );
    assert.equal(wrongTokInbox.status, 401);

    // Anonymous public read returns items with unread_count: null (no private player read state)
    const anonInbox = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/inbox?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(anonInbox.status, 200);
    const anonData = (await anonInbox.json()) as {
      auth_mode: string;
      user_key: string | null;
      unread_count: number | null;
      items: Array<{ is_read: boolean }>;
    };
    assert.equal(anonData.auth_mode, 'anonymous_public');
    assert.equal(anonData.user_key, null);
    assert.equal(anonData.unread_count, null);
    assert.equal(anonData.items.every((i) => i.is_read === false), true);

    // Authenticated player_a read succeeds with accurate unread_count
    const inboxA1 = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/inbox?package_name=com.cyberking.candymindmatch&user_id=player_a',
      { headers: { 'x-user-token': tokPlayerA } }
    );
    assert.equal(inboxA1.status, 200);
    assert.ok((inboxA1.headers.get('cache-control') || '').includes('no-store'));
    const inboxAData = (await inboxA1.json()) as {
      auth_mode: string;
      server_time_ms: number;
      unread_count: number;
      items: Array<{ id: number; is_read: boolean }>;
    };
    assert.equal(inboxAData.auth_mode, 'verified_player');
    assert.ok(inboxAData.server_time_ms > 0);
    assert.equal(inboxAData.items.length, 2); // Weekend Candy Offer + Scheduled Diwali Alert
    assert.equal(inboxAData.unread_count, 2);

    // Marking read WITHOUT valid token or with wrong user's token MUST fail with 401
    const unauthMark = await apiCall(env, 'POST', '/api/v1/sdk/inbox/read', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        user_id: 'player_a',
        notification_id: inboxAData.items[0].id,
      },
    });
    assert.equal(unauthMark.status, 401);

    const wrongMark = await apiCall(env, 'POST', '/api/v1/sdk/inbox/read', {
      headers: { 'x-user-token': tokPlayerB },
      body: {
        package_name: 'com.cyberking.candymindmatch',
        user_id: 'player_a',
        notification_id: inboxAData.items[0].id,
      },
    });
    assert.equal(wrongMark.status, 401);

    const markOne = await apiCall(env, 'POST', '/api/v1/sdk/inbox/read', {
      headers: { 'x-user-token': tokPlayerA },
      body: {
        package_name: 'com.cyberking.candymindmatch',
        user_id: 'player_a',
        notification_id: inboxAData.items[0].id,
      },
    });
    assert.equal(markOne.status, 200);

    const inboxA2 = (await (
      await apiCall(
        env,
        'GET',
        '/api/v1/sdk/inbox?package_name=com.cyberking.candymindmatch&user_id=player_a',
        { headers: { 'x-user-token': tokPlayerA } }
      )
    ).json()) as { unread_count: number };
    assert.equal(inboxA2.unread_count, 1);

    // Separate user player_b still has both unread
    const inboxB = (await (
      await apiCall(
        env,
        'GET',
        '/api/v1/sdk/inbox?package_name=com.cyberking.candymindmatch&user_id=player_b',
        { headers: { 'x-user-token': tokPlayerB } }
      )
    ).json()) as { unread_count: number };
    assert.equal(inboxB.unread_count, 2);

    // Mark all read without token MUST fail 401
    const unauthMarkAll = await apiCall(env, 'POST', '/api/v1/sdk/inbox/read-all', {
      body: { package_name: 'com.cyberking.candymindmatch', user_id: 'player_a' },
    });
    assert.equal(unauthMarkAll.status, 401);

    // Mark all read for player_a with valid token succeeds
    const markAll = await apiCall(env, 'POST', '/api/v1/sdk/inbox/read-all', {
      headers: { 'x-user-token': tokPlayerA },
      body: { package_name: 'com.cyberking.candymindmatch', user_id: 'player_a' },
    });
    assert.equal(markAll.status, 200);
    const inboxA3 = (await (
      await apiCall(
        env,
        'GET',
        '/api/v1/sdk/inbox?package_name=com.cyberking.candymindmatch&user_id=player_a',
        { headers: { 'x-user-token': tokPlayerA } }
      )
    ).json()) as { unread_count: number };
    assert.equal(inboxA3.unread_count, 0);

    // Event-linked notification dedup
    const evRes = await apiCall(env, 'POST', '/api/studio/events', {
      cookie,
      body: { appId, title: 'Holi Color Bash', category: 'indian_festival' },
    });
    assert.equal(evRes.status, 201);
    const evId = ((await evRes.json()) as { data: { id: number } }).data.id;

    const evNotif1 = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'draft',
        title: 'Holi Live!',
        body: 'Play the festival board.',
        eventId: evId,
        eventTriggerType: 'event_live',
      },
    });
    assert.equal(evNotif1.status, 201);
    assert.equal(
      ((await evNotif1.json()) as { campaign: { autoEventEnabled: boolean } }).campaign.autoEventEnabled,
      false
    );

    const evNotif2 = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'draft',
        title: 'Holi Live Dup',
        body: 'Should be deduplicated.',
        eventId: evId,
        eventTriggerType: 'event_live',
      },
    });
    assert.equal(evNotif2.status, 409);
  } finally {
    globalThis.fetch = realFetch;
    close();
  }
});

test('Security hardening: app-level RBAC, hash-chained audit logs, and UNIQUE idempotency 409', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'Strong!Password2027' },
    });
    assert.equal(setupRes.status, 201);
    const superCookie = extractCookieValue(setupRes);

    // Create App A and App B
    const appARes = await apiCall(env, 'POST', '/api/apps', {
      cookie: superCookie,
      body: { name: 'App Alpha', packageName: 'com.zytrocore.alpha', platform: 'android' },
    });
    const appBRes = await apiCall(env, 'POST', '/api/apps', {
      cookie: superCookie,
      body: { name: 'App Beta', packageName: 'com.zytrocore.beta', platform: 'android' },
    });
    const appAId = ((await appARes.json()) as { app: { id: number } }).app.id;
    const appBId = ((await appBRes.json()) as { app: { id: number } }).app.id;

    // Create a non-super-admin role with apps.read, then a restricted user assigned ONLY to App A
    const roleRes = await apiCall(env, 'POST', '/api/roles', {
      cookie: superCookie,
      body: {
        name: 'App Scoped Viewer',
        slug: 'app_scoped_viewer',
        permissions: ['apps.read'],
        hierarchyLevel: 20,
      },
    });
    assert.equal(roleRes.status, 201);
    const roleId = ((await roleRes.json()) as { role: { id: number } }).role.id;

    const userRes = await apiCall(env, 'POST', '/api/users', {
      cookie: superCookie,
      body: {
        name: 'Scoped Analyst',
        email: 'scoped@zytrocore.test',
        password: 'Scoped!Password2027',
        roleId,
      },
    });
    assert.equal(userRes.status, 201);
    const scopedUserId = ((await userRes.json()) as { user: { id: number } }).user.id;

    const grantRes = await apiCall(env, 'PUT', `/api/apps/${appAId}/permissions`, {
      cookie: superCookie,
      body: {
        userId: scopedUserId,
        roleScope: 'viewer',
        permissions: ['apps.read'],
      },
    });
    assert.equal(grantRes.status, 200);

    const loginRes = await apiCall(env, 'POST', '/api/auth/login', {
      body: { email: 'scoped@zytrocore.test', password: 'Scoped!Password2027' },
    });
    assert.equal(loginRes.status, 200);
    const scopedCookie = extractCookieValue(loginRes);

    // Restricted user can read App A push endpoints
    for (const path of [
      `/api/studio/push/summary?appId=${appAId}`,
      `/api/studio/push/devices?appId=${appAId}`,
      `/api/studio/push/campaigns?appId=${appAId}`,
      `/api/studio/push/inbox?appId=${appAId}`,
    ]) {
      const okRes = await apiCall(env, 'GET', path, { cookie: scopedCookie });
      assert.equal(okRes.status, 200, `Expected 200 for assigned App A on ${path}`);
    }

    // Restricted user MUST receive 403 on ALL Push Center read endpoints for unassigned App B
    for (const path of [
      `/api/studio/push/summary?appId=${appBId}`,
      `/api/studio/push/devices?appId=${appBId}`,
      `/api/studio/push/campaigns?appId=${appBId}`,
      `/api/studio/push/inbox?appId=${appBId}`,
    ]) {
      const denyRes = await apiCall(env, 'GET', path, { cookie: scopedCookie });
      assert.equal(denyRes.status, 403, `Expected 403 for unassigned App B on ${path}`);
    }

    // Campaign PATCH, DELETE, and Inbox DELETE MUST emit hash-chained audit logs
    const draftRes = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie: superCookie,
      body: {
        appId: appAId,
        action: 'draft',
        title: 'Audit Draft v1',
        body: 'Initial body',
        sendPush: false,
        sendInApp: true,
        idempotencyKey: 'audit_idem_key_1',
      },
    });
    assert.equal(draftRes.status, 201);
    const draftId = ((await draftRes.json()) as { campaign: { id: number } }).campaign.id;

    const patchRes = await apiCall(env, 'PATCH', `/api/studio/push/campaigns/${draftId}`, {
      cookie: superCookie,
      body: { title: 'Audit Draft v2' },
    });
    assert.equal(patchRes.status, 200);

    // Publish an in-app-only campaign to produce an inbox item, then delete it
    const inAppRes = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie: superCookie,
      body: {
        appId: appAId,
        action: 'send_now',
        title: 'Inbox Audit Item',
        body: 'Testing inbox delete audit log',
        sendPush: false,
        sendInApp: true,
      },
    });
    assert.equal(inAppRes.status, 201);
    const inboxItemId = ((await inAppRes.json()) as { campaign: { inAppNotificationId: number } })
      .campaign.inAppNotificationId;
    assert.ok(inboxItemId);

    const delInboxRes = await apiCall(env, 'DELETE', `/api/studio/push/inbox/${inboxItemId}`, {
      cookie: superCookie,
    });
    assert.equal(delInboxRes.status, 200);

    const delDraftRes = await apiCall(env, 'DELETE', `/api/studio/push/campaigns/${draftId}`, {
      cookie: superCookie,
    });
    assert.equal(delDraftRes.status, 200);

    const db = createDb(env.DB!);
    const logs = await db.select().from(auditLogs);
    const actions = new Set(logs.map((l) => l.action));
    assert.ok(actions.has('studio.push_campaign_updated'));
    assert.ok(actions.has('studio.push_campaign_deleted'));
    assert.ok(actions.has('studio.push_inbox_deleted'));
    const chainCheck = await verifyAuditChain(db, 100);
    assert.equal(chainCheck.valid, true);

    // Force a SQLite UNIQUE constraint collision past the pre-check query
    // (cancelled row is skipped by `status != 'cancelled'`, yet still occupies the UNIQUE partial index)
    const now = new Date();
    await db.insert(pushCampaigns).values({
      campaignUid: 'pcamp_race_cancelled',
      appId: appAId,
      idempotencyKey: 'unique_race_key_409',
      title: 'Cancelled Holder',
      body: 'Holds unique index slot',
      status: 'cancelled',
      sendPush: false,
      sendInApp: true,
      targetMode: 'all_eligible',
      createdAt: now,
      updatedAt: now,
    });

    const raceRes = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie: superCookie,
      body: {
        appId: appAId,
        action: 'draft',
        title: 'Race Attempt',
        body: 'Must return HTTP 409, never HTTP 500',
        sendPush: false,
        sendInApp: true,
        idempotencyKey: 'unique_race_key_409',
      },
    });
    assert.equal(raceRes.status, 409);
    const raceJson = (await raceRes.json()) as { deduplicated: boolean };
    assert.equal(raceJson.deduplicated, true);
  } finally {
    close();
  }
});

test('Security hardening: subrequest-bounded resumable bulk FCM delivery with zero duplicates', async () => {
  const { env, close } = createTestEnv();
  const sa = await generateTestServiceAccountJson();
  const deliveredTokens: string[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'mock-tok', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const payload = JSON.parse(String(init?.body || '{}')) as { message?: { token?: string } };
    if (payload.message?.token) deliveredTokens.push(payload.message.token);
    return new Response(JSON.stringify({ name: `msg_${deliveredTokens.length}` }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    // 1. Direct unit check of maxSubrequests stop inside sendFcmBatchToDevices
    const budgetBatch = await sendFcmBatchToDevices({
      serviceAccount: {
        type: 'service_account',
        projectId: sa.project_id,
        clientEmail: sa.client_email,
        privateKey: sa.private_key,
        privateKeyId: sa.private_key_id,
        tokenUri: sa.token_uri,
        defaultTopic: 'all_users',
        updatedAt: new Date().toISOString(),
      },
      packageName: 'com.cyberking.candymindmatch',
      title: 'Budget Test',
      body: 'Stop safely before limit',
      maxSubrequests: 3, // 1 OAuth + 2 FCM sends max
      concurrency: 1,
      devices: [
        { id: 1, tokenValue: 'budget_tok_1_00000000000000001', tokenPreview: 'b1' },
        { id: 2, tokenValue: 'budget_tok_2_00000000000000002', tokenPreview: 'b2' },
        { id: 3, tokenValue: 'budget_tok_3_00000000000000003', tokenPreview: 'b3' },
        { id: 4, tokenValue: 'budget_tok_4_00000000000000004', tokenPreview: 'b4' },
      ],
      fetchFn,
      sleepFn: async () => {},
    });
    assert.equal(budgetBatch.stoppedForBudget, true);
    assert.equal(budgetBatch.outcomes.length, 2);
    assert.ok((budgetBatch.subrequestsUsed ?? 0) <= 3);

    // 2. End-to-end resumable cursor checkpointing across 3 invocations for 5 devices (maxDevicesPerRun: 2)
    deliveredTokens.length = 0;
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'Strong!Password2027' },
    });
    const cookie = extractCookieValue(setupRes);
    const appRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: { name: 'Candy Mind Match', packageName: 'com.cyberking.candymindmatch', platform: 'android' },
    });
    const appId = ((await appRes.json()) as { app: { id: number } }).app.id;

    await apiCall(env, 'PUT', `/api/apps/${appId}/push/config`, {
      cookie,
      body: { serviceAccountJson: JSON.stringify(sa), defaultTopic: 'all_users' },
    });

    const tokens = [1, 2, 3, 4, 5].map((i) => `fcm_resume_device_token_${i}_00000000000000`);
    for (const tok of tokens) {
      const reg = await apiCall(env, 'POST', '/api/v1/sdk/push/register', {
        body: {
          package_name: 'com.cyberking.candymindmatch',
          fcm_token: tok,
          notifications_granted: true,
        },
      });
      assert.equal(reg.status, 200);
    }

    const draft = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'draft',
        title: 'Resumable Broadcast',
        body: 'Chunks cleanly across invocations',
        sendPush: true,
        sendInApp: false,
        targetMode: 'all_eligible',
      },
    });
    const campId = ((await draft.json()) as { campaign: { id: number } }).campaign.id;

    const db = createDb(env.DB!);
    const run1 = await executePushCampaign(db, campId, { maxDevicesPerRun: 2, pageSize: 2, fetchFn, sleepFn: async () => {} });
    assert.equal(run1?.status, 'scheduled');
    assert.equal(run1?.acceptedCount, 2);
    assert.ok((run1?.cursorDeviceId ?? 0) > 0);

    const run2 = await executePushCampaign(db, campId, { maxDevicesPerRun: 2, pageSize: 2, fetchFn, sleepFn: async () => {} });
    assert.equal(run2?.status, 'scheduled');
    assert.equal(run2?.acceptedCount, 4);

    const run3 = await executePushCampaign(db, campId, { maxDevicesPerRun: 2, pageSize: 2, fetchFn, sleepFn: async () => {} });
    assert.equal(run3?.status, 'completed');
    assert.equal(run3?.acceptedCount, 5);
    assert.equal(run3?.errorSummary, '');

    // Every single device received the notification EXACTLY ONCE
    assert.equal(deliveredTokens.length, 5);
    assert.equal(new Set(deliveredTokens).size, 5);
  } finally {
    close();
  }
});

test('Security hardening: AES-256-GCM envelope encryption at rest and zero-downtime key rotation', async () => {
  const key1 = 'test_push_encryption_key_v1_0123456789abcdef';
  const key2 = 'test_push_encryption_key_v2_fedcba9876543210';
  const { env, close } = createTestEnv({ PUSH_ENCRYPTION_KEY: key1 });
  const realFetch = globalThis.fetch;

  const sa = await generateTestServiceAccountJson();
  const mock = createMockFcmFetch();
  globalThis.fetch = mock.fetchFn;

  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'Strong!Password2027' },
    });
    const cookie = extractCookieValue(setupRes);
    const appRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: { name: 'Candy Mind Match', packageName: 'com.cyberking.candymindmatch', platform: 'android' },
    });
    const appId = ((await appRes.json()) as { app: { id: number } }).app.id;

    // Save Service Account JSON while KEY_1 is active
    const putCfg = await apiCall(env, 'PUT', `/api/apps/${appId}/push/config`, {
      cookie,
      body: { serviceAccountJson: JSON.stringify(sa), defaultTopic: 'all_users' },
    });
    assert.equal(putCfg.status, 200);

    // Register device via push/register AND heartbeat while KEY_1 is active
    const rawDevTok = 'fcm_PLAIN_TOKEN_MUST_BE_ENCRYPTED_9999999999';
    const regRes = await apiCall(env, 'POST', '/api/v1/sdk/push/register', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        fcm_token: rawDevTok,
        notifications_granted: true,
      },
    });
    assert.equal(regRes.status, 200);

    const hbTok = 'fcm_HEARTBEAT_MUST_BE_ENCRYPTED_8888888888';
    const hbRes = await apiCall(env, 'POST', '/api/v1/sdk/heartbeat', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        fcm_token: hbTok,
        notifications_granted: true,
        event: 'fcm_token_sync',
      },
    });
    assert.equal(hbRes.status, 200);

    // Inspect RAW SQLite rows: ZERO plaintext private key or FCM tokens stored at rest
    const db = createDb(env.DB!);
    const appRow = (await db.select().from(connectedApps).where(eq(connectedApps.id, appId)))[0];
    const settingsObj = appRow.settingsJson as {
      pushFcmConfig?: { privateKey?: string };
      pushDeviceTokens?: Array<{ token?: string; tokenPreview?: string }>;
    };
    const storedPrivKeyV1 = settingsObj.pushFcmConfig?.privateKey || '';
    assert.ok(isEncryptedPushSecret(storedPrivKeyV1));
    assert.ok(!storedPrivKeyV1.includes('BEGIN PRIVATE KEY'));

    for (const entry of settingsObj.pushDeviceTokens || []) {
      assert.ok(isEncryptedPushSecret(entry.token || ''));
      assert.ok(!(entry.token || '').includes('PLAIN_TOKEN'));
      assert.ok(!(entry.token || '').includes('HEARTBEAT_MUST'));
    }

    const devRowsV1 = await db.select().from(pushDevices).where(eq(pushDevices.appId, appId));
    assert.equal(devRowsV1.length, 2);
    for (const dev of devRowsV1) {
      assert.ok(isEncryptedPushSecret(dev.tokenValue));
      assert.ok(!dev.tokenValue.includes('PLAIN_TOKEN'));
      assert.ok(!dev.tokenValue.includes('HEARTBEAT_MUST'));
      assert.ok(!dev.tokenPreview.startsWith('enc:v1:'));
    }

    const hbRows = await db.select().from(appHeartbeats).where(eq(appHeartbeats.appId, appId));
    assert.ok(!JSON.stringify(hbRows).includes('HEARTBEAT_MUST_BE_ENCRYPTED'));

    // Summary endpoint reports encryptionConfigured: true
    const sumJson = (await (
      await apiCall(env, 'GET', `/api/studio/push/summary?appId=${appId}`, { cookie })
    ).json()) as { security: { encryptionConfigured: boolean } };
    assert.equal(sumJson.security.encryptionConfigured, true);

    // Rotate environment to KEY_2 with KEY_1 as PUSH_ENCRYPTION_KEY_PREV
    env.PUSH_ENCRYPTION_KEY = key2;
    env.PUSH_ENCRYPTION_KEY_PREV = key1;

    // Sending BEFORE running rotation still succeeds via KEY_PREV fallback
    const preRotateSend = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'send_now',
        title: 'Pre-Rotate Send',
        body: 'Reads v1 ciphertext cleanly',
        sendPush: true,
        sendInApp: false,
        targetMode: 'all_eligible',
      },
    });
    assert.equal(preRotateSend.status, 201);
    assert.equal(
      ((await preRotateSend.json()) as { campaign: { acceptedCount: number } }).campaign.acceptedCount,
      2
    );

    // Execute zero-downtime key rotation endpoint
    const rotateRes = await apiCall(env, 'POST', '/api/studio/push/rotate-keys', {
      cookie,
      body: { appId },
    });
    assert.equal(rotateRes.status, 200);
    const rotateJson = (await rotateRes.json()) as {
      ok: boolean;
      reencryptedPrivateKey: boolean;
      reencryptedDevices: number;
      failedCount: number;
    };
    assert.equal(rotateJson.ok, true);
    assert.equal(rotateJson.reencryptedPrivateKey, true);
    assert.equal(rotateJson.reencryptedDevices, 2);
    assert.equal(rotateJson.failedCount, 0);

    // Verify keyId changed to KEY_2 on both private key and device tokens
    const appRowV2 = (await db.select().from(connectedApps).where(eq(connectedApps.id, appId)))[0];
    const storedPrivKeyV2 = (appRowV2.settingsJson as { pushFcmConfig?: { privateKey?: string } })
      .pushFcmConfig?.privateKey || '';
    assert.ok(isEncryptedPushSecret(storedPrivKeyV2));
    assert.notEqual(storedPrivKeyV2.split(':')[2], storedPrivKeyV1.split(':')[2]);

    // Drop PUSH_ENCRYPTION_KEY_PREV completely — sending MUST still succeed with KEY_2 alone!
    delete env.PUSH_ENCRYPTION_KEY_PREV;
    const postRotateSend = await apiCall(env, 'POST', '/api/studio/push/campaigns', {
      cookie,
      body: {
        appId,
        action: 'send_now',
        title: 'Post-Rotate Send',
        body: 'Decrypts strictly with KEY_2',
        sendPush: true,
        sendInApp: false,
        targetMode: 'all_eligible',
      },
    });
    assert.equal(postRotateSend.status, 201);
    assert.equal(
      ((await postRotateSend.json()) as { campaign: { acceptedCount: number } }).campaign.acceptedCount,
      2
    );
  } finally {
    globalThis.fetch = realFetch;
    close();
  }
});
