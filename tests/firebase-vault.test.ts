import test from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createDb } from '../src/db/index.ts';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import { auditLogs, connectedApps, roles, userAppPermissions, users } from '../src/db/schema.ts';
import {
  buildAllSafeConfigDetails,
  buildSafeDiagnosticReport,
  buildSafeIntegrationSummary,
  copySafeText,
  isSecretCopyBlocked,
} from '../src/lib/clipboard.ts';
import {
  extractEncryptionKeyId,
  extractPublicFirebaseVault,
  MAX_SERVICE_ACCOUNT_JSON_BYTES,
  sanitizeUploadFilename,
  validateApprovedProjectId,
  verifyServiceAccountCredentials,
} from '../src/lib/firebaseVault.ts';
import { isEncryptedPushSecret } from '../src/lib/pushCrypto.ts';
import {
  extractStoredPushFcmConfig,
  redactPushSecretsFromSettingsJson,
} from '../src/lib/pushNotifications.ts';
import { generateTotpCode, generateTotpSecret, hashPassword } from '../src/lib/security.ts';
import { verifyAuditChain } from '../src/worker/audit.ts';
import { handleApiRequest } from '../src/worker/app.ts';
import type { WorkerEnv } from '../src/worker/types.ts';

const TEST_ENC_KEY_1 = 'vault-test-key-primary-0123456789abcdef';
const TEST_ENC_KEY_2 = 'vault-test-key-rotated-fedcba9876543210';
const ADMIN_PASSWORD = 'Strong!VaultPassword2027';

function createTestEnv(extraEnv?: Partial<WorkerEnv>): { env: WorkerEnv; close: () => void } {
  const { d1, raw } = createLocalD1Database(':memory:');
  return {
    env: {
      DB: d1,
      APP_ENV: 'test',
      PUSH_ENCRYPTION_KEY: TEST_ENC_KEY_1,
      ...(extraEnv ?? {}),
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

async function generateTestServiceAccount(projectId = 'candy-mind-match', keyId = 'key-001') {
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
    private_key_id: keyId,
    private_key: privateKeyPem,
    client_email: `firebase-adminsdk-${keyId}@${projectId}.iam.gserviceaccount.com`,
    token_uri: 'https://oauth2.googleapis.com/token',
  };
}

function createMockGoogleFetch(opts?: {
  oauthStatus?: number;
  oauthError?: string;
  fcmStatus?: number;
  fcmErrorStatus?: string;
  fcmErrorMessage?: string;
}) {
  const recordedFcmBodies: Array<Record<string, unknown>> = [];
  const recordedUrls: string[] = [];

  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    recordedUrls.push(url);

    if (url.includes('oauth2.googleapis.com/token')) {
      const status = opts?.oauthStatus ?? 200;
      if (status !== 200) {
        return new Response(
          JSON.stringify({ error: opts?.oauthError || 'invalid_grant', error_description: 'Mock OAuth failure' }),
          { status, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ access_token: 'ya29.mock-access-token-do-not-leak', expires_in: 3600 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('fcm.googleapis.com/v1/projects/')) {
      const payload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      recordedFcmBodies.push(payload);
      const status = opts?.fcmStatus ?? 200;
      if (status !== 200) {
        return new Response(
          JSON.stringify({
            error: {
              status: opts?.fcmErrorStatus || 'PERMISSION_DENIED',
              message: opts?.fcmErrorMessage || 'Caller does not have cloudmessaging.messages.create permission',
            },
          }),
          { status, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ name: 'projects/candy-mind-match/messages/fake_validate_only' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    throw new Error(`Unexpected outbound fetch in test: ${url}`);
  };

  return { fetchFn, recordedFcmBodies, recordedUrls };
}

function assertNoSecretsInText(text: string, label: string) {
  assert.equal(text.includes('BEGIN PRIVATE KEY'), false, `${label} leaked PEM private key`);
  assert.equal(text.includes('ya29.mock-access-token'), false, `${label} leaked OAuth access token`);
  assert.equal(text.includes('enc:v1:'), false, `${label} leaked encrypted envelope`);
}

test('Safe clipboard guard blocks secrets and allows safe integration summaries', async () => {
  assert.equal(isSecretCopyBlocked('-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----').blocked, true);
  assert.equal(isSecretCopyBlocked('{"private_key":"secret"}').blocked, true);
  assert.equal(isSecretCopyBlocked('enc:v1:a1b2c3d4:iv:ct').blocked, true);
  assert.equal(isSecretCopyBlocked('ya29.a0AfH6SMBxSecret').blocked, true);
  assert.equal(isSecretCopyBlocked('candy-mind-match').blocked, false);
  assert.equal(isSecretCopyBlocked('/api/v1/sdk/push/register').blocked, false);

  const blocked = await copySafeText('enc:v1:deadbeef:abc:def');
  assert.equal(blocked.ok, false);

  const summary = buildSafeIntegrationSummary({
    appName: 'Candy Mind Match',
    packageName: 'com.cyberking.candymindmatch',
    projectId: 'candy-mind-match',
    approvedProjectId: 'candy-mind-match',
    maskedClientEmail: 'fire***@candy-mind-match.iam.gserviceaccount.com',
    vaultStatus: 'active',
    credentialVersion: 1,
    encryptionConfigured: true,
  });
  const report = buildSafeDiagnosticReport({
    diagnosticId: 'fbv_test_001',
    appName: 'Candy Mind Match',
    packageName: 'com.cyberking.candymindmatch',
    approvedProjectId: 'candy-mind-match',
    detectedProjectId: 'candy-mind-match',
    maskedClientEmail: 'fire***@candy-mind-match.iam.gserviceaccount.com',
    filename: 'firebase-adminsdk.json',
    fileSizeBytes: 2345,
    overallStatus: 'ready_to_activate',
    isRealVerification: true,
    checkedAt: '2027-01-02T00:00:00.000Z',
    steps: [{ key: 'FCM_AUTHORIZED', label: 'Probe', status: 'passed', message: 'validate_only passed', httpStatus: 200 }],
  });
  const combined = buildAllSafeConfigDetails(
    {
      appName: 'Candy Mind Match',
      packageName: 'com.cyberking.candymindmatch',
      vaultStatus: 'active',
    },
    {
      diagnosticId: 'fbv_test_001',
      appName: 'Candy Mind Match',
      packageName: 'com.cyberking.candymindmatch',
      approvedProjectId: 'candy-mind-match',
      detectedProjectId: 'candy-mind-match',
      maskedClientEmail: 'fire***@candy-mind-match.iam.gserviceaccount.com',
      filename: 'firebase-adminsdk.json',
      fileSizeBytes: 2345,
      overallStatus: 'ready_to_activate',
      isRealVerification: true,
      checkedAt: '2027-01-02T00:00:00.000Z',
      steps: [],
    }
  );

  assert.equal(isSecretCopyBlocked(summary).blocked, false);
  assert.equal(isSecretCopyBlocked(report).blocked, false);
  assert.equal(isSecretCopyBlocked(combined).blocked, false);
  assertNoSecretsInText(combined, 'combined safe copy');
  assert.equal(summary.includes('/api/v1/sdk/push/register'), true);
});

test('Filename, approved project, and verifyServiceAccountCredentials validate every stage honestly', async () => {
  assert.equal(sanitizeUploadFilename('C:\\fakepath\\adminsdk.json').ok, true);
  assert.equal(sanitizeUploadFilename('creds.txt').ok, false);
  assert.equal(validateApprovedProjectId('candy-mind-match').ok, true);
  assert.equal(validateApprovedProjectId('BAD_PROJECT!').ok, false);

  const saCandy = await generateTestServiceAccount('candy-mind-match', 'k1');
  const mockOk = createMockGoogleFetch();

  // Invalid JSON
  const badJson = await verifyServiceAccountCredentials({
    serviceAccountJson: '{not json',
    filename: 'broken.json',
    fileSizeBytes: 9,
    approvedProjectId: 'candy-mind-match',
    fetchFn: mockOk.fetchFn,
  });
  assert.equal(badJson.ok, false);
  assert.equal(badJson.report.failedStage, 'JSON_VALID');

  // Missing required fields
  const missingFields = await verifyServiceAccountCredentials({
    serviceAccountJson: JSON.stringify({ type: 'service_account', project_id: 'candy-mind-match' }),
    filename: 'partial.json',
    fileSizeBytes: 60,
    approvedProjectId: 'candy-mind-match',
    fetchFn: mockOk.fetchFn,
  });
  assert.equal(missingFields.ok, false);
  assert.equal(missingFields.report.failedStage, 'JSON_VALID');

  // Wrong project ID mismatch
  const mismatch = await verifyServiceAccountCredentials({
    serviceAccountJson: JSON.stringify(saCandy),
    filename: 'candy.json',
    fileSizeBytes: 2400,
    approvedProjectId: 'psychic-advantage-nsmzh',
    fetchFn: mockOk.fetchFn,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.httpStatus, 409);
  assert.equal(mismatch.report.failedStage, 'PROJECT_MATCHED');

  // OAuth failure
  const mockOauthFail = createMockGoogleFetch({ oauthStatus: 400, oauthError: 'invalid_grant' });
  const oauthFail = await verifyServiceAccountCredentials({
    serviceAccountJson: JSON.stringify(saCandy),
    filename: 'candy.json',
    fileSizeBytes: 2400,
    approvedProjectId: 'candy-mind-match',
    fetchFn: mockOauthFail.fetchFn,
  });
  assert.equal(oauthFail.ok, false);
  assert.equal(oauthFail.report.failedStage, 'OAUTH_AUTHENTICATED');

  // Missing FCM IAM permission (403)
  const mockFcmFail = createMockGoogleFetch({ fcmStatus: 403 });
  const fcmFail = await verifyServiceAccountCredentials({
    serviceAccountJson: JSON.stringify(saCandy),
    filename: 'candy.json',
    fileSizeBytes: 2400,
    approvedProjectId: 'candy-mind-match',
    fetchFn: mockFcmFail.fetchFn,
  });
  assert.equal(fcmFail.ok, false);
  assert.equal(fcmFail.report.failedStage, 'FCM_AUTHORIZED');

  // Happy path — verifies validate_only: true (zero player notifications sent!)
  const okRes = await verifyServiceAccountCredentials({
    serviceAccountJson: JSON.stringify(saCandy),
    filename: 'candy.json',
    fileSizeBytes: 2400,
    approvedProjectId: 'candy-mind-match',
    fetchFn: mockOk.fetchFn,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.report.overallStatus, 'ready_to_activate');
  assert.equal(okRes.report.isRealVerification, true);
  assert.equal(mockOk.recordedFcmBodies.length, 1);
  assert.equal(mockOk.recordedFcmBodies[0].validate_only, true);
  assertNoSecretsInText(JSON.stringify(okRes.report), 'verification report');
});

test('Security Vault API: re-auth, 2FA, rate limits, CSRF, RBAC, 64KB cap, encryption, activation, preserve-on-failure, replace, disable/enable, rotate, restore, revoke, app isolation, audit chain', async () => {
  const { env, close } = createTestEnv();
  const realFetch = globalThis.fetch;

  try {
    // 1. Bootstrap Super Admin & two distinct apps for isolation tests
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: ADMIN_PASSWORD },
    });
    assert.equal(setupRes.status, 201);
    const adminCookie = extractCookieValue(setupRes);

    const createAppA = await apiCall(env, 'POST', '/api/apps', {
      cookie: adminCookie,
      body: {
        name: 'Candy Mind Match',
        packageName: 'com.cyberking.candymindmatch',
        platform: 'android',
      },
    });
    assert.equal(createAppA.status, 201);
    const appA = ((await createAppA.json()) as { app: { id: number } }).app;

    const createAppB = await apiCall(env, 'POST', '/api/apps', {
      cookie: adminCookie,
      body: {
        name: 'Other Studio App',
        packageName: 'com.zytrocore.otherapp',
        platform: 'android',
      },
    });
    assert.equal(createAppB.status, 201);
    const appB = ((await createAppB.json()) as { app: { id: number } }).app;

    // 2. Unauthenticated rejected
    assert.equal((await apiCall(env, 'GET', '/api/vault/firebase/status')).status, 401);

    // 3. CSRF disallowed origin rejected
    const csrfFail = await apiCall(env, 'POST', '/api/vault/firebase/reauth', {
      cookie: adminCookie,
      headers: { origin: 'https://evil.example.com' },
      body: { password: ADMIN_PASSWORD },
    });
    assert.equal(csrfFail.status, 403);

    // 4. Mutation without Vault re-auth grant rejected
    const lockedRes = await apiCall(env, 'PUT', '/api/vault/firebase/approved-project', {
      cookie: adminCookie,
      body: { appId: appA.id, approvedProjectId: 'candy-mind-match' },
    });
    assert.equal(lockedRes.status, 403);

    // 5. Failed re-auth attempts trigger 429 rate limit on 5th failure
    for (let i = 0; i < 4; i++) {
      const bad = await apiCall(env, 'POST', '/api/vault/firebase/reauth', {
        cookie: adminCookie,
        body: { password: 'WrongPassword!1' },
      });
      assert.equal(bad.status, 401);
    }
    const fifthBad = await apiCall(env, 'POST', '/api/vault/firebase/reauth', {
      cookie: adminCookie,
      body: { password: 'WrongPassword!1' },
    });
    assert.equal(fifthBad.status, 429);

    // Unlock using a fresh DB user with viewer role AND a fresh super admin with 2FA enabled
    const db = createDb(env.DB);
    const viewerRole = await db.select().from(roles).where(eq(roles.slug, 'support_agent')).limit(1);
    const viewerPassHash = await hashPassword('Viewer!Pass2027');
    await db.insert(users).values({
      uid: 'usr_vault_viewer',
      email: 'viewer@zytrocore.test',
      displayName: 'Read Only Reviewer',
      passwordHash: viewerPassHash,
      roleId: viewerRole[0]?.id ?? null,
      status: 'active',
    });

    const viewerLogin = await apiCall(env, 'POST', '/api/auth/login', {
      body: { email: 'viewer@zytrocore.test', password: 'Viewer!Pass2027' },
    });
    assert.equal(viewerLogin.status, 200);
    const viewerCookie = extractCookieValue(viewerLogin);

    // Viewer RBAC check: cannot unlock or mutate vault
    const viewerUnlock = await apiCall(env, 'POST', '/api/vault/firebase/reauth', {
      cookie: viewerCookie,
      body: { password: 'Viewer!Pass2027' },
    });
    assert.equal(viewerUnlock.status, 403);

    // Create a second super admin with TOTP 2FA enabled for full unlock & lifecycle testing
    const superRole = await db.select().from(roles).where(eq(roles.slug, 'super_admin')).limit(1);
    const totpSecret = generateTotpSecret();
    const super2PassHash = await hashPassword('Super2!VaultPass2027');
    const [super2] = await db
      .insert(users)
      .values({
        uid: 'usr_vault_super2',
        email: 'vaultadmin@zytrocore.test',
        displayName: 'Vault Super Admin',
        passwordHash: super2PassHash,
        roleId: superRole[0]?.id ?? null,
        isAdmin: true,
        twoFactorEnabled: true,
        twoFactorSecret: totpSecret,
        status: 'active',
      })
      .returning();
    assert.ok(super2.id > 0);

    // Login using password + TOTP code
    const totpNow = await generateTotpCode(totpSecret);
    const s2Login = await apiCall(env, 'POST', '/api/auth/login', {
      body: { email: 'vaultadmin@zytrocore.test', password: 'Super2!VaultPass2027', totpCode: totpNow },
    });
    assert.equal(s2Login.status, 200);
    const s2Cookie = extractCookieValue(s2Login);

    // Vault re-auth without TOTP code rejected when 2FA enabled
    const missingTotp = await apiCall(env, 'POST', '/api/vault/firebase/reauth', {
      cookie: s2Cookie,
      body: { password: 'Super2!VaultPass2027' },
    });
    assert.equal(missingTotp.status, 401);
    assert.equal(((await missingTotp.json()) as { code?: string }).code, 'TOTP_REQUIRED');

    // Vault re-auth with valid password + valid TOTP succeeds
    const validTotp = await generateTotpCode(totpSecret);
    const unlockRes = await apiCall(env, 'POST', '/api/vault/firebase/reauth', {
      cookie: s2Cookie,
      body: { password: 'Super2!VaultPass2027', totpCode: validTotp },
    });
    assert.equal(unlockRes.status, 200);
    const vaultToken = ((await unlockRes.json()) as { vaultGrantToken: string }).vaultGrantToken;
    const vaultHeaders = { 'X-Vault-Reauth-Token': vaultToken };

    // 6. Save approved project explicitly
    const saveApproved = await apiCall(env, 'PUT', '/api/vault/firebase/approved-project', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: { appId: appA.id, approvedProjectId: 'candy-mind-match' },
    });
    assert.equal(saveApproved.status, 200);

    // 7. Reject oversized JSON (> 64 KB) and non-.json file
    const oversized = await apiCall(env, 'POST', '/api/vault/firebase/upload-and-activate', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: {
        appId: appA.id,
        filename: 'big.json',
        fileSizeBytes: MAX_SERVICE_ACCOUNT_JSON_BYTES + 100,
        serviceAccountJson: 'x'.repeat(MAX_SERVICE_ACCOUNT_JSON_BYTES + 100),
      },
    });
    assert.equal(oversized.status, 413);

    const wrongExt = await apiCall(env, 'POST', '/api/vault/firebase/upload-and-activate', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: {
        appId: appA.id,
        filename: 'creds.txt',
        fileSizeBytes: 50,
        serviceAccountJson: '{}',
      },
    });
    assert.equal(wrongExt.status, 400);

    // 8. Fail closed in production mode when PUSH_ENCRYPTION_KEY is missing
    const saV1 = await generateTestServiceAccount('candy-mind-match', 'v1');
    const mockOk = createMockGoogleFetch();
    globalThis.fetch = mockOk.fetchFn;

    const prodNoKeyEnv: WorkerEnv = { ...env, APP_ENV: 'production', PUSH_ENCRYPTION_KEY: '' };
    const prodBlocked = await apiCall(prodNoKeyEnv, 'POST', '/api/vault/firebase/upload-and-activate', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: {
        appId: appA.id,
        filename: 'candy-v1.json',
        serviceAccountJson: JSON.stringify(saV1),
      },
    });
    assert.equal(prodBlocked.status, 503);
    assert.equal(((await prodBlocked.json()) as { code?: string }).code, 'ENCRYPTION_KEY_MISSING');

    // 9. Happy-path upload + real OAuth/FCM validate_only probe + AES-256-GCM encryption + auto-activation
    const uploadV1 = await apiCall(env, 'POST', '/api/vault/firebase/upload-and-activate', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: {
        appId: appA.id,
        filename: 'candy-v1.json',
        serviceAccountJson: JSON.stringify(saV1),
        defaultTopic: 'all_users',
      },
    });
    assert.equal(uploadV1.status, 200);
    const v1Text = await uploadV1.text();
    assertNoSecretsInText(v1Text, 'upload v1 response');
    const v1Json = JSON.parse(v1Text) as {
      activated: boolean;
      encryptionConfigured: boolean;
      vault: { status: string; credentialVersion: number; isEncrypted: boolean; encryptionKeyId: string };
    };
    assert.equal(v1Json.activated, true);
    assert.equal(v1Json.encryptionConfigured, true);
    assert.equal(v1Json.vault.status, 'active');
    assert.equal(v1Json.vault.credentialVersion, 1);
    assert.equal(v1Json.vault.isEncrypted, true);

    // Assert validate_only: true was sent (zero real notifications!)
    assert.equal(mockOk.recordedFcmBodies.length >= 1, true);
    assert.equal(mockOk.recordedFcmBodies[0].validate_only, true);

    // Verify DB stores encrypted envelopes (NOT plaintext private key) and existing FCM engine reads active config
    const [rowA] = await db.select().from(connectedApps).where(eq(connectedApps.id, appA.id)).limit(1);
    const rawSettingsA = rowA.settingsJson as Record<string, unknown>;
    const rawFcmA = rawSettingsA.pushFcmConfig as { privateKey: string; privateKeyId: string };
    assert.equal(isEncryptedPushSecret(rawFcmA.privateKey), true);
    const activeFcmCfg = extractStoredPushFcmConfig(rawSettingsA);
    assert.ok(activeFcmCfg);
    assert.equal(activeFcmCfg?.projectId, 'candy-mind-match');
    assert.equal(activeFcmCfg?.privateKeyId, 'v1');

    // Verify redactPushSecretsFromSettingsJson strips encrypted blobs completely
    const redactedText = JSON.stringify(redactPushSecretsFromSettingsJson(rawSettingsA));
    assertNoSecretsInText(redactedText, 'redactPushSecretsFromSettingsJson');

    // Verify App B is strictly isolated (no credential)
    const [rowB] = await db.select().from(connectedApps).where(eq(connectedApps.id, appB.id)).limit(1);
    assert.equal(extractStoredPushFcmConfig(rowB.settingsJson), null);
    assert.equal(extractPublicFirebaseVault(rowB.settingsJson).status, 'not_configured');

    // Verify GET status response contains zero secrets
    const statusRes = await apiCall(env, 'GET', `/api/vault/firebase/status?appId=${appA.id}`, {
      cookie: s2Cookie,
      headers: vaultHeaders,
    });
    assert.equal(statusRes.status, 200);
    assertNoSecretsInText(await statusRes.text(), 'GET /api/vault/firebase/status');

    // 10. Failed upload (wrong project_id) preserves previous active v1 credential untouched
    const saWrongProj = await generateTestServiceAccount('wrong-other-project', 'bad');
    const mismatchUpload = await apiCall(env, 'POST', '/api/vault/firebase/upload-and-activate', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: {
        appId: appA.id,
        filename: 'wrong.json',
        serviceAccountJson: JSON.stringify(saWrongProj),
      },
    });
    assert.equal(mismatchUpload.status, 409);
    const [rowAAfterFail] = await db.select().from(connectedApps).where(eq(connectedApps.id, appA.id)).limit(1);
    assert.equal(extractStoredPushFcmConfig(rowAAfterFail.settingsJson)?.privateKeyId, 'v1');
    assert.equal(extractPublicFirebaseVault(rowAAfterFail.settingsJson).status, 'active');

    // 11. Replace active credential requires explicit replaceConfirmed: true
    const saV2 = await generateTestServiceAccount('candy-mind-match', 'v2');
    const replaceNeedConfirm = await apiCall(env, 'POST', '/api/vault/firebase/upload-and-activate', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: {
        appId: appA.id,
        filename: 'candy-v2.json',
        serviceAccountJson: JSON.stringify(saV2),
      },
    });
    assert.equal(replaceNeedConfirm.status, 409);
    assert.equal(
      ((await replaceNeedConfirm.json()) as { code?: string }).code,
      'REPLACEMENT_CONFIRMATION_REQUIRED'
    );

    const replaceOk = await apiCall(env, 'POST', '/api/vault/firebase/upload-and-activate', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: {
        appId: appA.id,
        filename: 'candy-v2.json',
        serviceAccountJson: JSON.stringify(saV2),
        replaceConfirmed: true,
      },
    });
    assert.equal(replaceOk.status, 200);
    const replacedData = (await replaceOk.json()) as {
      vault: { credentialVersion: number; privateKeyId: string; hasPreviousBackup: boolean };
    };
    assert.equal(replacedData.vault.credentialVersion, 2);
    assert.equal(replacedData.vault.privateKeyId, 'v2');
    assert.equal(replacedData.vault.hasPreviousBackup, true);

    // 12. Disable pauses existing FCM engine immediately (fail closed)
    const disableRes = await apiCall(env, 'POST', '/api/vault/firebase/action', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: { appId: appA.id, action: 'disable' },
    });
    assert.equal(disableRes.status, 200);
    const [rowADisabled] = await db.select().from(connectedApps).where(eq(connectedApps.id, appA.id)).limit(1);
    assert.equal(extractStoredPushFcmConfig(rowADisabled.settingsJson), null);

    // 13. Re-enable re-verifies and restores active FCM sends
    const enableRes = await apiCall(env, 'POST', '/api/vault/firebase/action', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: { appId: appA.id, action: 'enable' },
    });
    assert.equal(enableRes.status, 200);
    const [rowAEnabled] = await db.select().from(connectedApps).where(eq(connectedApps.id, appA.id)).limit(1);
    assert.equal(extractStoredPushFcmConfig(rowAEnabled.settingsJson)?.privateKeyId, 'v2');

    // 14. Key rotation re-encrypts with new primary PUSH_ENCRYPTION_KEY while reading PUSH_ENCRYPTION_KEY_PREV
    const oldKeyId = extractPublicFirebaseVault(rowAEnabled.settingsJson).encryptionKeyId;
    const rotatedEnv: WorkerEnv = {
      ...env,
      PUSH_ENCRYPTION_KEY: TEST_ENC_KEY_2,
      PUSH_ENCRYPTION_KEY_PREV: TEST_ENC_KEY_1,
    };
    const rotateRes = await apiCall(rotatedEnv, 'POST', '/api/vault/firebase/action', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: { appId: appA.id, action: 'rotate_key' },
    });
    assert.equal(rotateRes.status, 200);
    const [rowARotated] = await db.select().from(connectedApps).where(eq(connectedApps.id, appA.id)).limit(1);
    const newPrivEnv = ((rowARotated.settingsJson as Record<string, unknown>).pushFcmConfig as { privateKey: string }).privateKey;
    const newKeyId = extractEncryptionKeyId(newPrivEnv);
    assert.notEqual(newKeyId, oldKeyId);

    // 15. Restore previous backup (v1)
    const restoreRes = await apiCall(rotatedEnv, 'POST', '/api/vault/firebase/action', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: { appId: appA.id, action: 'restore_previous' },
    });
    assert.equal(restoreRes.status, 200);
    const [rowARestored] = await db.select().from(connectedApps).where(eq(connectedApps.id, appA.id)).limit(1);
    assert.equal(extractStoredPushFcmConfig(rowARestored.settingsJson)?.privateKeyId, 'v1');

    // 16. Revoke permanently wipes secrets & backup
    const revokeRes = await apiCall(rotatedEnv, 'POST', '/api/vault/firebase/action', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: { appId: appA.id, action: 'revoke' },
    });
    assert.equal(revokeRes.status, 200);
    const [rowARevoked] = await db.select().from(connectedApps).where(eq(connectedApps.id, appA.id)).limit(1);
    assert.equal(extractStoredPushFcmConfig(rowARevoked.settingsJson), null);
    assert.equal(extractPublicFirebaseVault(rowARevoked.settingsJson).status, 'revoked');
    assert.equal(extractPublicFirebaseVault(rowARevoked.settingsJson).hasPreviousBackup, false);

    // 17. App-level RBAC isolation: restricted user assigned only to App B cannot read App A Vault
    const adminRole = await db.select().from(roles).where(eq(roles.slug, 'admin')).limit(1);
    assert.ok(adminRole[0]?.id, 'Expected seeded admin role');
    const [restrictedUser] = await db
      .insert(users)
      .values({
        uid: 'usr_appb_only',
        email: 'appb@zytrocore.test',
        displayName: 'App B Manager',
        passwordHash: await hashPassword('AppB!VaultPass2027'),
        roleId: adminRole[0].id,
        status: 'active',
      })
      .returning();
    await db.insert(userAppPermissions).values({
      userId: restrictedUser.id,
      appId: appB.id,
      roleScope: 'admin',
      permissions: ['apps.read', 'apps.manage'],
    });
    const appBLogin = await apiCall(env, 'POST', '/api/auth/login', {
      body: { email: 'appb@zytrocore.test', password: 'AppB!VaultPass2027' },
    });
    assert.equal(appBLogin.status, 200);
    const appBCookie = extractCookieValue(appBLogin);
    const crossAppRead = await apiCall(env, 'GET', `/api/vault/firebase/status?appId=${appA.id}`, {
      cookie: appBCookie,
    });
    assert.equal(crossAppRead.status, 403);

    // 18. Lock revokes Vault grant immediately
    const lockRes = await apiCall(env, 'POST', '/api/vault/firebase/lock', {
      cookie: s2Cookie,
      headers: vaultHeaders,
    });
    assert.equal(lockRes.status, 200);
    const afterLock = await apiCall(env, 'PUT', '/api/vault/firebase/approved-project', {
      cookie: s2Cookie,
      headers: vaultHeaders,
      body: { appId: appA.id, approvedProjectId: 'candy-mind-match' },
    });
    assert.equal(afterLock.status, 403);

    // 19. Audit logs contain zero secrets and maintain unbroken hash chain
    const allAudits = await db.select().from(auditLogs);
    assertNoSecretsInText(JSON.stringify(allAudits), 'auditLogs table');
    const chain = await verifyAuditChain(db);
    assert.equal(chain.valid, true);
  } finally {
    globalThis.fetch = realFetch;
    close();
  }
});
