import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import {
  buildFcmV1MessagePayload,
  extractPublicPushConfig,
  parseAndValidateServiceAccountJson,
  redactPushSecretsFromSettingsJson,
  sendFcmV1Notification,
  signGoogleServiceAccountJwt,
  validateOptionalDeepLink,
  validateOptionalHttpsImageUrl,
  validatePushDispatchInput,
} from '../src/lib/pushNotifications.ts';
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

async function generateTestServiceAccountFixture(projectId = 'psychic-advantage-nsmzh') {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));
  let binary = '';
  for (let i = 0; i < pkcs8.length; i++) {
    binary += String.fromCharCode(pkcs8[i]);
  }
  const base64 = btoa(binary);
  const lines = base64.match(/.{1,64}/g)?.join('\n') || base64;
  const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;

  return {
    publicKey: keyPair.publicKey,
    serviceAccount: {
      type: 'service_account',
      project_id: projectId,
      private_key_id: 'key_test_123456',
      private_key: privateKeyPem,
      client_email: `firebase-adminsdk-test@${projectId}.iam.gserviceaccount.com`,
      token_uri: 'https://oauth2.googleapis.com/token',
    },
  };
}

test('pushNotifications pure helpers validate credentials, URLs, payloads, and redact secrets', async () => {
  const fixture = await generateTestServiceAccountFixture();

  const validParsed = parseAndValidateServiceAccountJson(
    JSON.stringify(fixture.serviceAccount),
    'candy_news'
  );
  assert.equal(validParsed.ok, true);
  if (validParsed.ok) {
    assert.equal(validParsed.config.projectId, 'psychic-advantage-nsmzh');
    assert.equal(validParsed.config.defaultTopic, 'candy_news');
  }

  // SSRF / token_uri check
  const badTokenUri = parseAndValidateServiceAccountJson({
    ...fixture.serviceAccount,
    token_uri: 'http://127.0.0.1:9999/steal',
  });
  assert.equal(badTokenUri.ok, false);

  // Image & Deep Link validation
  assert.equal(validateOptionalHttpsImageUrl('http://example.com/a.png').ok, false);
  assert.equal(validateOptionalHttpsImageUrl('https://localhost/a.png').ok, false);
  assert.equal(validateOptionalHttpsImageUrl('https://cdn.example.com/offer.png').ok, true);

  assert.equal(validateOptionalDeepLink('javascript:alert(1)').ok, false);
  assert.equal(validateOptionalDeepLink('data:text/html,hi').ok, false);
  assert.equal(validateOptionalDeepLink('candymindmatch://store').ok, true);
  assert.equal(validateOptionalDeepLink('/offers/daily').ok, true);

  // Target validation & FCM payload builder
  const allUsersInput = validatePushDispatchInput(
    {
      title: 'Weekend Bonus',
      body: 'Open Candy Mind Match to claim your coins!',
      imageUrl: 'https://cdn.example.com/bonus.png',
      deepLink: 'candymindmatch://daily-bonus',
      targetType: 'all_users',
    },
    'all_users'
  );
  assert.equal(allUsersInput.ok, true);
  if (allUsersInput.ok) {
    const fcmPayload = buildFcmV1MessagePayload({
      packageName: 'com.cyberking.candymindmatch',
      title: allUsersInput.value.title,
      body: allUsersInput.value.body,
      targetType: allUsersInput.value.targetType,
      targetValue: allUsersInput.value.resolvedTargetValue,
      imageUrl: allUsersInput.value.imageUrl,
      deepLink: allUsersInput.value.deepLink,
    }) as { message: Record<string, unknown> };
    assert.equal(fcmPayload.message.topic, 'all_users');
    assert.equal((fcmPayload.message.notification as Record<string, string>).image, 'https://cdn.example.com/bonus.png');
    assert.equal((fcmPayload.message.data as Record<string, string>).deep_link, 'candymindmatch://daily-bonus');
  }

  // Real Web Crypto JWT signing verification
  const jwt = await signGoogleServiceAccountJwt({
    clientEmail: fixture.serviceAccount.client_email,
    privateKeyPem: fixture.serviceAccount.private_key,
  });
  const [hdr, payload, sig] = jwt.split('.');
  assert.ok(hdr && payload && sig);
  const sigBytes = Uint8Array.from(
    atob(sig.replace(/-/g, '+').replace(/_/g, '/')),
    (c) => c.charCodeAt(0)
  );
  const verified = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    fixture.publicKey,
    sigBytes,
    new TextEncoder().encode(`${hdr}.${payload}`)
  );
  assert.equal(verified, true);

  // Secret redaction check
  if (validParsed.ok) {
    const redacted = redactPushSecretsFromSettingsJson({
      pushFcmConfig: validParsed.config,
      connectionConfig: { firebase_project_id: 'psychic-advantage-nsmzh' },
    });
    assert.equal(JSON.stringify(redacted).includes('BEGIN PRIVATE KEY'), false);
    const pub = extractPublicPushConfig({ pushFcmConfig: validParsed.config });
    assert.equal(pub.configured, true);
    assert.equal(pub.clientEmailMasked.startsWith('fire***@'), true);
  }
});

test('sendFcmV1Notification performs Google OAuth2 exchange and FCM v1 send with mocked fetch', async () => {
  const fixture = await generateTestServiceAccountFixture();
  const parsed = parseAndValidateServiceAccountJson(fixture.serviceAccount);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const calls: Array<{ url: string; body: string }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body = typeof init?.body === 'string' ? init.body : '';
    calls.push({ url, body });

    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock_google_access_token', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({ name: 'projects/psychic-advantage-nsmzh/messages/0:1733500000123' }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  const res = await sendFcmV1Notification({
    serviceAccount: parsed.config,
    packageName: 'com.cyberking.candymindmatch',
    input: {
      title: 'Hello Players',
      body: 'New levels live!',
      targetType: 'token',
      token: 'fcm_test_token_12345678901234567890',
      resolvedTargetValue: 'fcm_test_token_12345678901234567890',
    },
    fetchFn: mockFetch,
  });

  assert.equal(res.ok, true);
  assert.equal(res.messageId, 'projects/psychic-advantage-nsmzh/messages/0:1733500000123');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://oauth2.googleapis.com/token');
  assert.equal(
    calls[1].url,
    'https://fcm.googleapis.com/v1/projects/psychic-advantage-nsmzh/messages:send'
  );
  const sentBody = JSON.parse(calls[1].body) as { message: { token: string } };
  assert.equal(sentBody.message.token, 'fcm_test_token_12345678901234567890');
});

test('Push Notifications API routes save Firebase credentials without leaking secrets, register SDK tokens, and track delivery status', async () => {
  const { env, close } = createTestEnv();
  const originalFetch = globalThis.fetch;

  try {
    // Bootstrap super admin on fresh test DB
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);
    assert.ok(cookie);

    // Register Candy Mind Match app in fresh test DB
    let candyApp: { id: number; packageName?: string; packageOrDomain: string } | undefined;
    const appsRes = await apiCall(env, 'GET', '/api/apps', { cookie });
    assert.equal(appsRes.status, 200);
    const appsBody = (await appsRes.json()) as {
      data: Array<{ id: number; packageName?: string; packageOrDomain: string }>;
    };
    candyApp = appsBody.data.find(
      (a) => (a.packageName || a.packageOrDomain) === 'com.cyberking.candymindmatch'
    );
    if (!candyApp) {
      const createRes = await apiCall(env, 'POST', '/api/apps', {
        cookie,
        body: {
          name: 'Candy Mind Match',
          platform: 'android',
          package_name: 'com.cyberking.candymindmatch',
          version_name: '1.2.0',
          version_code: 11,
          firebase_project_id: 'psychic-advantage-nsmzh',
        },
      });
      assert.equal(createRes.status, 201);
      const createdJson = (await createRes.json()) as {
        app: { id: number; packageName?: string; packageOrDomain: string };
      };
      candyApp = createdJson.app;
    }
    assert.ok(candyApp);

    // 1. Initial config status should be unconfigured
    const initCfgRes = await apiCall(env, 'GET', `/api/apps/${candyApp.id}/push/config`, { cookie });
    assert.equal(initCfgRes.status, 200);
    const initCfgBody = (await initCfgRes.json()) as {
      config: { configured: boolean; defaultTopic: string; firebaseProjectId: string };
    };
    assert.equal(initCfgBody.config.configured, false);
    assert.equal(initCfgBody.config.defaultTopic, 'all_users');

    // 2. Sending before configuring returns helpful 400 error
    const unconfSendRes = await apiCall(env, 'POST', `/api/apps/${candyApp.id}/push/send`, {
      cookie,
      body: { title: 'Test', body: 'Should fail before config', targetType: 'all_users' },
    });
    assert.equal(unconfSendRes.status, 400);

    // 3. Save Firebase Service Account JSON
    const fixture = await generateTestServiceAccountFixture('psychic-advantage-nsmzh');
    const saveRes = await apiCall(env, 'PUT', `/api/apps/${candyApp.id}/push/config`, {
      cookie,
      body: {
        serviceAccountJson: JSON.stringify(fixture.serviceAccount),
        defaultTopic: 'all_users',
      },
    });
    assert.equal(saveRes.status, 200);
    const saveText = await saveRes.text();
    assert.equal(saveText.includes('BEGIN PRIVATE KEY'), false);
    const saveJson = JSON.parse(saveText) as { config: { configured: boolean; projectId: string } };
    assert.equal(saveJson.config.configured, true);
    assert.equal(saveJson.config.projectId, 'psychic-advantage-nsmzh');

    // 4. Verify workspace, overview, and remote-config NEVER expose privateKey
    const wsRes = await apiCall(env, 'GET', `/api/apps/${candyApp.id}/workspace`, { cookie });
    assert.equal(wsRes.status, 200);
    const wsText = await wsRes.text();
    assert.equal(wsText.includes('BEGIN PRIVATE KEY'), false);

    const rcRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(rcRes.status, 200);
    const rcText = await rcRes.text();
    assert.equal(rcText.includes('BEGIN PRIVATE KEY'), false);
    assert.equal(rcText.includes('pushFcmConfig'), false);

    // 5. Register a device FCM token from SDK
    const sampleToken = 'fcm_android_device_token_9876543210abcdef_12345';
    const regRes = await apiCall(env, 'POST', '/api/v1/sdk/push/register', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        fcm_token: sampleToken,
        device_model: 'Pixel 8',
        app_version: '1.2.0',
      },
    });
    assert.equal(regRes.status, 200);
    const regJson = (await regRes.json()) as { ok: boolean; registered: boolean };
    assert.equal(regJson.registered, true);

    const afterRegCfg = await apiCall(env, 'GET', `/api/apps/${candyApp.id}/push/config`, { cookie });
    const afterRegJson = (await afterRegCfg.json()) as {
      registeredDevices: Array<{ token?: string; tokenPreview: string; deviceModel: string }>;
    };
    assert.equal(afterRegJson.registeredDevices.length >= 1, true);
    assert.equal(afterRegJson.registeredDevices[0].token, undefined);
    assert.ok(afterRegJson.registeredDevices[0].tokenPreview.includes('...'));

    // 6. Mock globalThis.fetch to test success + failure FCM HTTP v1 dispatches
    let fcmMode: 'success' | 'fail' = 'success';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'mock_oauth_tok', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.startsWith('https://fcm.googleapis.com/v1/')) {
        if (fcmMode === 'success') {
          return new Response(
            JSON.stringify({ name: 'projects/psychic-advantage-nsmzh/messages/0:999888777' }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            error: {
              code: 404,
              message: 'Requested entity was not found.',
              status: 'NOT_FOUND',
              details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }],
            },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    // 6a. Send Test Notification
    const testSendRes = await apiCall(env, 'POST', `/api/apps/${candyApp.id}/push/test`, {
      cookie,
      body: {},
    });
    assert.equal(testSendRes.status, 200);
    const testSendJson = (await testSendRes.json()) as {
      ok: boolean;
      status: string;
      result: { messageId: string };
    };
    assert.equal(testSendJson.ok, true);
    assert.equal(testSendJson.status, 'delivered');
    assert.equal(testSendJson.result.messageId, 'projects/psychic-advantage-nsmzh/messages/0:999888777');

    // 6b. Send Full Push to Token with Image & Deep Link
    const tokenSendRes = await apiCall(env, 'POST', `/api/apps/${candyApp.id}/push/send`, {
      cookie,
      body: {
        title: 'Special Gem Pack',
        body: '50% Off Today Only!',
        imageUrl: 'https://cdn.example.com/gem.png',
        deepLink: 'candymindmatch://store',
        targetType: 'token',
        token: sampleToken,
      },
    });
    assert.equal(tokenSendRes.status, 200);
    const tokenSendJson = (await tokenSendRes.json()) as { ok: boolean; status: string };
    assert.equal(tokenSendJson.ok, true);
    assert.equal(tokenSendJson.status, 'delivered');

    // 6c. Simulate FCM failure on invalid token
    fcmMode = 'fail';
    const failSendRes = await apiCall(env, 'POST', `/api/apps/${candyApp.id}/push/send`, {
      cookie,
      body: {
        title: 'Expired Token Test',
        body: 'Testing error recording',
        targetType: 'topic',
        topic: 'vip_users',
      },
    });
    assert.equal(failSendRes.status, 200);
    const failSendJson = (await failSendRes.json()) as {
      ok: boolean;
      status: string;
      result: { errorCode: string };
    };
    assert.equal(failSendJson.ok, false);
    assert.equal(failSendJson.status, 'failed');
    assert.equal(failSendJson.result.errorCode, 'UNREGISTERED');

    // 7. Verify Delivery History logs all 3 dispatches accurately
    const histRes = await apiCall(env, 'GET', `/api/apps/${candyApp.id}/push/history`, { cookie });
    assert.equal(histRes.status, 200);
    const histJson = (await histRes.json()) as {
      history: Array<{ title: string; status: string; targetType: string; errorCode: string }>;
    };
    assert.equal(histJson.history.length, 3);
    assert.equal(histJson.history[0].status, 'failed');
    assert.equal(histJson.history[0].errorCode, 'UNREGISTERED');
    assert.equal(histJson.history[1].title, 'Special Gem Pack');
    assert.equal(histJson.history[1].status, 'delivered');
    assert.equal(histJson.history[2].status, 'delivered');

    // 8. Clear credentials cleanly
    const clearRes = await apiCall(env, 'PUT', `/api/apps/${candyApp.id}/push/config`, {
      cookie,
      body: { action: 'clear' },
    });
    assert.equal(clearRes.status, 200);
    const clearJson = (await clearRes.json()) as { config: { configured: boolean } };
    assert.equal(clearJson.config.configured, false);
  } finally {
    globalThis.fetch = originalFetch;
    close();
  }
});

test('Candy Mind Match FCM payload validation supports channel_id, screen, level, url, length bounds, and data-only mode', () => {
  // Title > 100 chars and body > 500 chars are rejected
  const longTitle = validatePushDispatchInput({
    title: 'A'.repeat(101),
    body: 'Valid body text',
    targetType: 'all_users',
  });
  assert.equal(longTitle.ok, false);

  const longBody = validatePushDispatchInput({
    title: 'Valid title',
    body: 'B'.repeat(501),
    targetType: 'all_users',
  });
  assert.equal(longBody.ok, false);

  // Invalid level (<1 or >200) is rejected; Royal 200 levels (31..200) pass with warning
  const badLevel = validatePushDispatchInput({
    title: 'Play Level',
    body: 'Jump straight into level 201',
    screen: 'play',
    level: '201',
    targetType: 'all_users',
  });
  assert.equal(badLevel.ok, false);

  const royalLevel = validatePushDispatchInput({
    title: 'Royal 200 Challenge',
    body: 'Try level 120 right now!',
    screen: 'play',
    level: '120',
    targetType: 'all_users',
  });
  assert.equal(royalLevel.ok, true);
  if (royalLevel.ok) {
    assert.equal(royalLevel.value.level, '120');
    assert.ok(royalLevel.value.warnings?.some((w) => w.includes('30')));
  }

  const eventsScreen = validatePushDispatchInput({
    title: 'Festival Live',
    body: 'Open Events & Festivals now.',
    screen: 'events',
    targetType: 'all_users',
  });
  assert.equal(eventsScreen.ok, true);
  if (eventsScreen.ok) {
    assert.equal(eventsScreen.value.screen, 'events');
  }

  const badExtUrl = validatePushDispatchInput({
    title: 'External Promo',
    body: 'Insecure link should fail',
    url: 'https://127.0.0.1/promo',
    targetType: 'all_users',
  });
  assert.equal(badExtUrl.ok, false);

  // Valid play screen + level 12 + data_only mode
  const playValidated = validatePushDispatchInput({
    title: 'Challenge Ready',
    body: 'Beat Level 12 for bonus stars!',
    channelId: 'candy_mind_match_general',
    screen: 'play',
    level: 12,
    deepLink: 'candymindmatch://play/12',
    url: 'https://cyberking.example.com/events/level12',
    payloadMode: 'data_only',
    targetType: 'all_users',
  });
  assert.equal(playValidated.ok, true);
  if (playValidated.ok) {
    assert.equal(playValidated.value.channelId, 'candy_mind_match_general');
    assert.equal(playValidated.value.screen, 'play');
    assert.equal(playValidated.value.level, '12');
    assert.equal(playValidated.value.externalUrl, 'https://cyberking.example.com/events/level12');
    assert.equal(playValidated.value.payloadMode, 'data_only');

    const dataOnlyPayload = buildFcmV1MessagePayload({
      packageName: 'com.cyberking.candymindmatch',
      title: playValidated.value.title,
      body: playValidated.value.body,
      targetType: playValidated.value.targetType,
      targetValue: playValidated.value.resolvedTargetValue,
      channelId: playValidated.value.channelId,
      screen: playValidated.value.screen,
      level: playValidated.value.level,
      deepLink: playValidated.value.deepLink,
      externalUrl: playValidated.value.externalUrl,
      payloadMode: playValidated.value.payloadMode,
    }) as { message: Record<string, unknown> };

    assert.equal(dataOnlyPayload.message.notification, undefined);
    assert.equal(dataOnlyPayload.message.topic, 'all_users');
    assert.equal((dataOnlyPayload.message.android as Record<string, unknown>).priority, 'HIGH');
    const data = dataOnlyPayload.message.data as Record<string, string>;
    assert.equal(data.channel_id, 'candy_mind_match_general');
    assert.equal(data.screen, 'play');
    assert.equal(data.level, '12');
    assert.equal(data.deep_link, 'candymindmatch://play/12');
    assert.equal(data.url, 'https://cyberking.example.com/events/level12');
  }

  // Notification + data mode includes android.notification.channel_id
  const notifPayload = buildFcmV1MessagePayload({
    packageName: 'com.cyberking.candymindmatch',
    title: 'Daily Reward Ready',
    body: 'Claim your daily reward chest now.',
    targetType: 'all_users',
    targetValue: 'all_users',
    channelId: 'candy_mind_match_alerts',
    screen: 'daily_rewards',
    deepLink: 'candymindmatch://daily_rewards',
    payloadMode: 'notification_and_data',
  }) as { message: Record<string, unknown> };

  const android = notifPayload.message.android as {
    priority: string;
    notification: { channel_id: string };
  };
  assert.equal(android.priority, 'HIGH');
  assert.equal(android.notification.channel_id, 'candy_mind_match_alerts');
  assert.equal((notifPayload.message.data as Record<string, string>).screen, 'daily_rewards');
});

test('Candy Mind Match heartbeat syncs FCM metadata on auto-registration and push send syncs active announcements inbox', async () => {
  const { env, close } = createTestEnv();
  const originalFetch = globalThis.fetch;

  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);
    assert.ok(cookie);

    // 1. First-time heartbeat auto-registers com.cyberking.candymindmatch AND saves metadata.fcm_token
    const hbToken1 = 'fcm_candy_heartbeat_token_initial_1234567890abcdef';
    const hbRes1 = await apiCall(env, 'POST', '/api/v1/sdk/heartbeat', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        app_version: '1.2.0',
        version_code: 11,
        device_model: 'Samsung Galaxy S24',
        device_id: 'device_candy_001',
        trigger: 'fcm_token_sync',
        metadata: {
          fcm_token: hbToken1,
          fcm_topic: 'all_users',
          notifications_granted: true,
        },
      },
    });
    assert.equal(hbRes1.status, 201);
    const hbJson1 = (await hbRes1.json()) as {
      ok: boolean;
      registered: boolean;
      package_name: string;
      heartbeat: { appId: number; namespace: string };
      fcm: { token_saved: boolean; fcm_topic: string; notifications_granted: boolean; registered_devices_count: number };
    };
    assert.equal(hbJson1.ok, true);
    assert.equal(hbJson1.registered, true);
    assert.equal(hbJson1.package_name, 'com.cyberking.candymindmatch');
    assert.equal(hbJson1.heartbeat.namespace, 'ns_atlas_android_app_a252cf');
    assert.equal(hbJson1.fcm.token_saved, true);
    assert.equal(hbJson1.fcm.fcm_topic, 'all_users');
    assert.equal(hbJson1.fcm.notifications_granted, true);
    assert.equal(hbJson1.fcm.registered_devices_count, 1);

    const appId = hbJson1.heartbeat.appId;

    const autoWsRes = await apiCall(env, 'GET', `/api/apps/${appId}/workspace`, { cookie });
    assert.equal(autoWsRes.status, 200);
    const autoWsJson = (await autoWsRes.json()) as {
      app: { name: string; backendNamespace: string };
      pushConfig?: { firebaseProjectId: string; firebaseProjectNumber: string; firebaseAppId: string };
    };
    assert.equal(autoWsJson.app.name, 'Candy Mind Match');
    assert.equal(autoWsJson.app.backendNamespace, 'ns_atlas_android_app_a252cf');
    assert.equal(autoWsJson.pushConfig?.firebaseProjectId, 'psychic-advantage-nsmzh');
    assert.equal(autoWsJson.pushConfig?.firebaseProjectNumber, '663704095886');
    assert.equal(
      autoWsJson.pushConfig?.firebaseAppId,
      '1:663704095886:android:51917d3b7fb6839b798ddf'
    );

    // 2. Subsequent heartbeat with fcm_token_refresh updates the token & metadata
    const hbToken2 = 'fcm_candy_heartbeat_token_refreshed_0987654321zyxwv';
    const hbRes2 = await apiCall(env, 'POST', '/api/v1/sdk/heartbeat', {
      body: {
        package_name: 'com.cyberking.candymindmatch',
        app_version: '1.2.0',
        version_code: 11,
        device_model: 'Samsung Galaxy S24',
        device_id: 'device_candy_001',
        trigger: 'fcm_token_refresh',
        metadata: {
          fcm_token: hbToken2,
          fcm_topic: 'all_users',
          notifications_granted: false,
        },
      },
    });
    assert.equal(hbRes2.status, 200);
    const hbJson2 = (await hbRes2.json()) as {
      registered: boolean;
      fcm: { token_saved: boolean; notifications_granted: boolean; registered_devices_count: number };
    };
    assert.equal(hbJson2.registered, false);
    assert.equal(hbJson2.fcm.token_saved, true);
    assert.equal(hbJson2.fcm.notifications_granted, false);
    assert.equal(hbJson2.fcm.registered_devices_count, 2);

    // 3. Configure Firebase project number, app ID, and Service Account JSON
    const fixture = await generateTestServiceAccountFixture('psychic-advantage-nsmzh');
    const cfgSaveRes = await apiCall(env, 'PUT', `/api/apps/${appId}/push/config`, {
      cookie,
      body: {
        serviceAccountJson: JSON.stringify(fixture.serviceAccount),
        defaultTopic: 'all_users',
        firebaseProjectId: 'psychic-advantage-nsmzh',
        firebaseProjectNumber: '663704095886',
        firebaseAppId: '1:663704095886:android:51917d3b7fb6839b798ddf',
      },
    });
    assert.equal(cfgSaveRes.status, 200);
    const cfgJson = (await cfgSaveRes.json()) as {
      config: {
        configured: boolean;
        firebaseProjectId: string;
        firebaseProjectNumber: string;
        firebaseAppId: string;
      };
      registeredDevices: Array<{
        token?: string;
        tokenPreview: string;
        fcmTopic?: string;
        notificationsGranted?: boolean;
        trigger?: string;
      }>;
    };
    assert.equal(cfgJson.config.configured, true);
    assert.equal(cfgJson.config.firebaseProjectId, 'psychic-advantage-nsmzh');
    assert.equal(cfgJson.config.firebaseProjectNumber, '663704095886');
    assert.equal(cfgJson.config.firebaseAppId, '1:663704095886:android:51917d3b7fb6839b798ddf');
    assert.equal(cfgJson.registeredDevices[0].token, undefined);
    assert.ok(cfgJson.registeredDevices[0].tokenPreview.includes('...'));
    assert.equal(cfgJson.registeredDevices[0].fcmTopic, 'all_users');
    assert.equal(cfgJson.registeredDevices[0].notificationsGranted, false);
    assert.equal(cfgJson.registeredDevices[0].trigger, 'fcm_token_refresh');

    // 4. Send push notification synced to in-app notifications inbox & inspect FCM payload
    const fcmRequests: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'mock_oauth_tok', expires_in: 3600 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://fcm.googleapis.com/v1/projects/psychic-advantage-nsmzh/messages:send') {
        fcmRequests.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({ name: 'projects/psychic-advantage-nsmzh/messages/0:candy12345' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const sendRes = await apiCall(env, 'POST', `/api/apps/${appId}/push/send`, {
      cookie,
      body: {
        title: 'Holiday Candy Event',
        body: 'Double stars across all 30 levels today!',
        imageUrl: 'https://cdn.example.com/candy-event.png',
        channelId: 'candy_mind_match_alerts',
        screen: 'notifications',
        deepLink: 'candymindmatch://notifications',
        url: 'https://cyberking.example.com/holiday',
        alsoPublishAnnouncement: true,
        targetType: 'all_users',
      },
    });
    assert.equal(sendRes.status, 200);
    const sendJson = (await sendRes.json()) as { ok: boolean; announcementId: number | null };
    assert.equal(sendJson.ok, true);
    assert.equal(typeof sendJson.announcementId, 'number');

    assert.equal(fcmRequests.length, 1);
    const sentMsg = (fcmRequests[0] as { message: Record<string, unknown> }).message;
    assert.equal(sentMsg.topic, 'all_users');
    assert.equal((sentMsg.data as Record<string, string>).screen, 'notifications');
    assert.equal((sentMsg.data as Record<string, string>).channel_id, 'candy_mind_match_alerts');
    assert.equal((sentMsg.data as Record<string, string>).deep_link, 'candymindmatch://notifications');
    assert.equal((sentMsg.data as Record<string, string>).url, 'https://cyberking.example.com/holiday');

    // 5. Verify announcements endpoints expose the published alert with strict no-store headers
    const annRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/announcements?package_name=com.cyberking.candymindmatch&active=1'
    );
    assert.equal(annRes.status, 200);
    assert.equal(annRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');
    const annJson = (await annRes.json()) as {
      announcements: Array<{ id: number; title: string; body: string; action_url: string; actionType?: string }>;
    };
    assert.equal(annJson.announcements.some((a) => a.title === 'Holiday Candy Event'), true);

    const dataAnnRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/data/app_announcements?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(dataAnnRes.status, 200);
    assert.equal(dataAnnRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');
    const dataAnnJson = (await dataAnnRes.json()) as {
      announcements: Array<{ title: string; active: number }>;
      records: Array<{ title: string; active: number }>;
    };
    assert.equal(dataAnnJson.announcements.some((a) => a.title === 'Holiday Candy Event' && a.active === 1), true);
    assert.equal(dataAnnJson.records.some((a) => a.title === 'Holiday Candy Event' && a.active === 1), true);
  } finally {
    globalThis.fetch = originalFetch;
    close();
  }
});
