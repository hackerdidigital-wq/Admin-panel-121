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
      registeredDevices: Array<{ token: string; deviceModel: string }>;
    };
    assert.equal(afterRegJson.registeredDevices.length >= 1, true);
    assert.equal(afterRegJson.registeredDevices[0].token, sampleToken);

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
