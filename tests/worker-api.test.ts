import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import { hashPassword } from '../src/lib/security.ts';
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
  path: string,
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
  const req = new Request(`http://localhost:3000${path}`, {
    method,
    headers,
    body,
  });
  return handleApiRequest(req, env);
}

test('D1 SQLite migrations initialize all 57 relational tables, foreign keys, and indexes', async () => {
  const { d1, raw } = createLocalD1Database(':memory:');
  try {
    const tables = await d1
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all<{ name: string }>();
    assert.equal(tables.results.length, 57);
    assert.ok(tables.results.some((t) => t.name === 'app_products'));
    assert.ok(tables.results.some((t) => t.name === 'app_offer_claims'));
    assert.ok(tables.results.some((t) => t.name === 'app_source_snapshots'));
    assert.ok(tables.results.some((t) => t.name === 'app_ai_actions'));
    assert.ok(tables.results.some((t) => t.name === 'studio_events'));
    assert.ok(tables.results.some((t) => t.name === 'studio_assets'));
    assert.ok(tables.results.some((t) => t.name === 'studio_config_revisions'));
    assert.ok(tables.results.some((t) => t.name === 'push_devices'));
    assert.ok(tables.results.some((t) => t.name === 'push_campaigns'));
    assert.ok(tables.results.some((t) => t.name === 'push_delivery_logs'));
    assert.ok(tables.results.some((t) => t.name === 'in_app_notifications'));
    assert.ok(tables.results.some((t) => t.name === 'in_app_notification_reads'));

    const indexes = await d1
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'"
      )
      .all<{ name: string }>();
    assert.ok(indexes.results.length >= 28);

    const fkCheck = raw.prepare('PRAGMA foreign_key_check').all();
    assert.equal(fkCheck.length, 0);
  } finally {
    raw.close();
  }
});

test('Worker enforces strict same-origin CORS preflight and security headers', async () => {
  const { env, close } = createTestEnv();
  try {
    const sameOriginPreflight = await apiCall(env, 'OPTIONS', '/api/health', {
      headers: { origin: 'http://localhost:3000' },
    });
    assert.equal(sameOriginPreflight.status, 204);
    assert.equal(sameOriginPreflight.headers.get('access-control-allow-origin'), 'http://localhost:3000');
    assert.equal(sameOriginPreflight.headers.get('access-control-allow-credentials'), 'true');
    assert.equal(sameOriginPreflight.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(sameOriginPreflight.headers.get('x-frame-options'), 'SAMEORIGIN');

    const evilPreflight = await apiCall(env, 'OPTIONS', '/api/health', {
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(evilPreflight.status, 403);
    assert.equal(evilPreflight.headers.get('access-control-allow-origin'), null);
  } finally {
    close();
  }
});

test('Full Worker Password-Only Auth Lifecycle: Setup -> Session -> Logout -> Login -> No Lockout -> CSRF & Unauthenticated 401', async () => {
  const { env, close } = createTestEnv();
  try {
    // 1. Health & initial setup status
    const healthRes = await apiCall(env, 'GET', '/api/health');
    assert.equal(healthRes.status, 200);
    const healthBody = (await healthRes.json()) as { status: string; engine: string };
    assert.equal(healthBody.status, 'ok');
    assert.equal(healthBody.engine, 'cloudflare-d1-sqlite');

    const statusRes = await apiCall(env, 'GET', '/api/auth/status');
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as { needsSetup: boolean; emailProviderConfigured: boolean };
    assert.equal(statusBody.needsSetup, true);
    assert.equal(statusBody.emailProviderConfigured, false);

    // 2. Unauthenticated dashboard request returns 401
    const unauthDash = await apiCall(env, 'GET', '/api/dashboard/overview');
    assert.equal(unauthDash.status, 401);

    // 3. Cross-origin mutation rejected with 403
    const csrfRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(csrfRes.status, 403);

    // 4. First-Time Password-Only Setup succeeds (no email/username) & issues HttpOnly cookie
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const setCookieHeader = setupRes.headers.get('set-cookie') || '';
    assert.ok(setCookieHeader.includes('HttpOnly'));
    const adminCookie = extractCookieValue(setupRes);
    assert.ok(adminCookie.startsWith('aegis_session='));

    // 5. Second setup attempt is locked (409)
    const secondSetup = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'AnotherPassword#2026' },
    });
    assert.equal(secondSetup.status, 409);

    // 6. Session profile returns super_admin & real dashboard stats (no fake data)
    const sessRes = await apiCall(env, 'GET', '/api/auth/session', { cookie: adminCookie });
    assert.equal(sessRes.status, 200);
    const sessBody = (await sessRes.json()) as { user: { roleSlug: string } };
    assert.equal(sessBody.user.roleSlug, 'super_admin');

    const dashRes = await apiCall(env, 'GET', '/api/dashboard/overview', { cookie: adminCookie });
    assert.equal(dashRes.status, 200);
    const dashBody = (await dashRes.json()) as { kpis: { totalUsers: number; totalTransactions: number } };
    assert.equal(dashBody.kpis.totalUsers, 1);
    assert.equal(dashBody.kpis.totalTransactions, 0);

    // 7. Logout revokes session
    const logoutRes = await apiCall(env, 'POST', '/api/auth/logout', { cookie: adminCookie });
    assert.equal(logoutRes.status, 200);
    const afterLogoutSess = await apiCall(env, 'GET', '/api/auth/session', { cookie: adminCookie });
    assert.equal(afterLogoutSess.status, 401);

    // 8. Wrong password attempts return 401 without locking the administrator out
    for (let i = 0; i < 5; i++) {
      const failLogin = await apiCall(env, 'POST', '/api/auth/login', {
        body: { password: 'WrongPassword#999' },
      });
      assert.equal(failLogin.status, 401);
    }

    // 9. Password-only login succeeds immediately after wrong attempts (no email required)
    const validLogin = await apiCall(env, 'POST', '/api/auth/login', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(validLogin.status, 200);
    const reloginCookie = extractCookieValue(validLogin);
    assert.ok(reloginCookie.startsWith('aegis_session='));
  } finally {
    close();
  }
});

test('Password-only setup preserves existing admin record and avoids lockout', async () => {
  const { env, close } = createTestEnv();
  try {
    // Seed an existing admin row without passwordHash (simulating legacy/OAuth migration)
    await env.DB.prepare(
      "INSERT INTO users (uid, email, display_name, status, is_admin, locked_until, failed_login_attempts) VALUES ('adm_legacy', 'legacy-admin@aegis.local', 'Legacy Owner', 'active', 1, 9999999999999, 5)"
    ).run();

    const statusRes = await apiCall(env, 'GET', '/api/auth/status');
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as { needsSetup: boolean };
    assert.equal(statusBody.needsSetup, true);

    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'OwnerChosen#Password1' },
    });
    assert.equal(setupRes.status, 201);

    // Existing row preserved in-place instead of wiped or duplicated
    const rows = await env.DB.prepare('SELECT id, email, display_name, locked_until FROM users').all<{
      id: number;
      email: string;
      display_name: string;
      locked_until: number | null;
    }>();
    assert.equal(rows.results.length, 1);
    assert.equal(rows.results[0].email, 'legacy-admin@aegis.local');
    assert.equal(rows.results[0].display_name, 'Legacy Owner');
    assert.equal(rows.results[0].locked_until, null);

    // Direct password-only login works
    const loginRes = await apiCall(env, 'POST', '/api/auth/login', {
      body: { password: 'OwnerChosen#Password1' },
    });
    assert.equal(loginRes.status, 200);
  } finally {
    close();
  }
});

test('Worker API RBAC enforcement, Backup SHA-256 verification, and Audit Hash Chain integrity', async () => {
  const { env, close } = createTestEnv();
  try {
    // Bootstrap Super Admin with password only
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const superCookie = extractCookieValue(setupRes);

    // Fetch roles to find support_agent ID
    const rolesRes = await apiCall(env, 'GET', '/api/roles', { cookie: superCookie });
    assert.equal(rolesRes.status, 200);
    const rolesBody = (await rolesRes.json()) as { roles: Array<{ id: number; slug: string }> };
    const supportRole = rolesBody.roles.find((r) => r.slug === 'support_agent');
    assert.ok(supportRole);

    // Create support_agent user with real PBKDF2 password
    const createAgentRes = await apiCall(env, 'POST', '/api/users', {
      cookie: superCookie,
      body: {
        email: 'agent@aegis.local',
        displayName: 'Support Agent',
        password: 'AgentPassword#2026',
        roleId: supportRole.id,
      },
    });
    assert.equal(createAgentRes.status, 201);

    // Create and verify a D1 JSON Backup as Super Admin
    const backupCreateRes = await apiCall(env, 'POST', '/api/database/backups', {
      cookie: superCookie,
      body: {},
    });
    assert.equal(backupCreateRes.status, 201);
    const backupBody = (await backupCreateRes.json()) as { backup: { id: number; checksumSha256: string } };
    assert.ok(backupBody.backup.id > 0);
    assert.equal(backupBody.backup.checksumSha256.length, 64);

    const backupVerifyRes = await apiCall(
      env,
      'POST',
      `/api/database/backups/${backupBody.backup.id}/verify`,
      { cookie: superCookie, body: {} }
    );
    assert.equal(backupVerifyRes.status, 200);
    const verifyBody = (await backupVerifyRes.json()) as { valid: boolean };
    assert.equal(verifyBody.valid, true);

    // Login as support_agent with password
    const agentLoginRes = await apiCall(env, 'POST', '/api/auth/login', {
      body: { password: 'AgentPassword#2026' },
    });
    assert.equal(agentLoginRes.status, 200);
    const agentCookie = extractCookieValue(agentLoginRes);
    assert.ok(agentCookie.startsWith('aegis_session='));

    // Support Agent MUST receive 403 on privileged admin routes
    const roleCreateDenied = await apiCall(env, 'POST', '/api/roles', {
      cookie: agentCookie,
      body: { name: 'Rogue Role', hierarchyLevel: 50 },
    });
    assert.equal(roleCreateDenied.status, 403);

    const dbInspectDenied = await apiCall(env, 'GET', '/api/database/records/users', {
      cookie: agentCookie,
    });
    assert.equal(dbInspectDenied.status, 403);

    const settingsUpdateDenied = await apiCall(env, 'PUT', '/api/settings/general.siteName', {
      cookie: agentCookie,
      body: { value: 'Hacked Console' },
    });
    assert.equal(settingsUpdateDenied.status, 403);

    // Support Agent MUST succeed on permitted routes
    const ticketRes = await apiCall(env, 'POST', '/api/support/tickets', {
      cookie: agentCookie,
      body: {
        subject: 'Cannot upload invoice PDF',
        description: 'Customer receives 400 when attempting >750 KB file.',
        priority: 'high',
      },
    });
    assert.equal(ticketRes.status, 201);

    const contentRes = await apiCall(env, 'GET', '/api/content', { cookie: agentCookie });
    assert.equal(contentRes.status, 200);

    // Verify tamper-evident SHA-256 audit log chain as Super Admin
    const auditVerifyRes = await apiCall(env, 'GET', '/api/audit/verify', { cookie: superCookie });
    assert.equal(auditVerifyRes.status, 200);
    const auditVerifyBody = (await auditVerifyRes.json()) as { valid: boolean; checked: number };
    assert.equal(auditVerifyBody.valid, true);
    assert.ok(auditVerifyBody.checked >= 5);
  } finally {
    close();
  }
});

test('Reverse-proxy CSRF Origin validation, X-Forwarded-Host spoofing guard, double-submit CSRF token, and HTTPS iframe cookies', async () => {
  const { env, close } = createTestEnv();
  env.APP_URL = 'https://ais-dev-example.asia-southeast1.run.app';
  try {
    // 1. Cross-origin spoofed X-Forwarded-Host on non-loopback production host MUST still be rejected (403)
    const spoofedProd = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
      headers: {
        host: 'aegis.example.workers.dev',
        origin: 'https://evil.example',
        'x-forwarded-host': 'evil.example',
      },
    });
    assert.equal(spoofedProd.status, 403);

    // 2. Fetch status to get CSRF cookie & token under AI Studio Preview reverse-proxy headers
    const statusRes = await apiCall(env, 'GET', '/api/auth/status', {
      headers: {
        host: 'localhost:3000',
        'x-forwarded-host': 'ais-pre-example.asia-southeast1.run.app',
        origin: 'https://ais-pre-example.asia-southeast1.run.app',
      },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as { needsSetup: boolean; csrfToken: string };
    assert.equal(statusBody.needsSetup, true);
    assert.ok(statusBody.csrfToken.length >= 32);
    const csrfCookie = extractCookieValue(statusRes, 'aegis_csrf');
    assert.ok(csrfCookie.startsWith('aegis_csrf='));

    // 3. When aegis_csrf cookie is present, missing/wrong X-CSRF-Token header MUST be rejected (403)
    const missingCsrfHeader = await apiCall(env, 'POST', '/api/auth/setup', {
      cookie: csrfCookie,
      body: { password: 'SuperPassword#2026' },
      headers: {
        host: 'localhost:3000',
        'x-forwarded-host': 'ais-pre-example.asia-southeast1.run.app',
        origin: 'https://ais-pre-example.asia-southeast1.run.app',
      },
    });
    assert.equal(missingCsrfHeader.status, 403);

    // 4. Reverse-proxied setup with valid Origin + X-Forwarded-Host + matching X-CSRF-Token succeeds (201)
    //    and emits SameSite=None; Secure; Partitioned for cross-site HTTPS iframes
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      cookie: csrfCookie,
      body: { password: 'SuperPassword#2026' },
      headers: {
        host: 'localhost:3000',
        'x-forwarded-host': 'ais-pre-example.asia-southeast1.run.app',
        'x-forwarded-proto': 'http', // Simulate NGINX rewriting proto while Origin is https://
        origin: 'https://ais-pre-example.asia-southeast1.run.app',
        'x-csrf-token': statusBody.csrfToken,
      },
    });
    assert.equal(setupRes.status, 201);
    const setCookies = setupRes.headers.getSetCookie();
    const sessionHeader = setCookies.find((c) => c.startsWith('aegis_session=')) || '';
    assert.ok(sessionHeader.includes('HttpOnly'));
    assert.ok(sessionHeader.includes('SameSite=None'));
    assert.ok(sessionHeader.includes('Secure'));
    assert.ok(sessionHeader.includes('Partitioned'));
  } finally {
    close();
  }
});

test('Auto-upgrades empty minimal 3-column users table on Cloudflare D1 without 503 errors', async () => {
  const { d1, raw } = createLocalD1Database(':memory:', { skipMigrations: true });
  try {
    // Recreate exact minimal table from user report with no other tables
    raw.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    const env: WorkerEnv = { DB: d1, APP_ENV: 'test' };

    const statusRes = await apiCall(env, 'GET', '/api/auth/status');
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as { needsSetup: boolean; databaseReady: boolean };
    assert.equal(statusBody.needsSetup, true);
    assert.equal(statusBody.databaseReady, true);

    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'WorkerD1#Setup2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);
    assert.ok(cookie.startsWith('aegis_session='));

    const sessionRes = await apiCall(env, 'GET', '/api/auth/session', { cookie });
    assert.equal(sessionRes.status, 200);
    const sessionBody = (await sessionRes.json()) as { user: { roleSlug: string } };
    assert.equal(sessionBody.user.roleSlug, 'super_admin');

    const logoutRes = await apiCall(env, 'POST', '/api/auth/logout', { cookie });
    assert.equal(logoutRes.status, 200);

    const loginRes = await apiCall(env, 'POST', '/api/auth/login', {
      body: { password: 'WorkerD1#Setup2026' },
    });
    assert.equal(loginRes.status, 200);
  } finally {
    raw.close();
  }
});

test('Preserves existing password hash when auto-upgrading minimal 3-column users table and grants super_admin access', async () => {
  const { d1, raw } = createLocalD1Database(':memory:', { skipMigrations: true });
  try {
    raw.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    const existingHash = await hashPassword('PreExisting#Admin99');
    raw
      .prepare('INSERT INTO users (id, password_hash, created_at) VALUES (?, ?, ?)')
      .run('adm_manual_01', existingHash, '2026-11-17T00:00:00.000Z');

    const env: WorkerEnv = { DB: d1, APP_ENV: 'test' };

    const statusRes = await apiCall(env, 'GET', '/api/auth/status');
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as { needsSetup: boolean };
    assert.equal(statusBody.needsSetup, false);

    const loginRes = await apiCall(env, 'POST', '/api/auth/login', {
      body: { password: 'PreExisting#Admin99' },
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookieValue(loginRes);

    const sessionRes = await apiCall(env, 'GET', '/api/auth/session', { cookie });
    assert.equal(sessionRes.status, 200);
    const sessionBody = (await sessionRes.json()) as {
      user: { uid: string; roleSlug: string };
      permissions: string[];
    };
    assert.equal(sessionBody.user.uid, 'adm_manual_01');
    assert.equal(sessionBody.user.roleSlug, 'super_admin');
    assert.ok(sessionBody.permissions.includes('database.inspect'));
  } finally {
    raw.close();
  }
});

test('Missing D1 binding returns clean 503 JSON, ExecutionContext.waitUntil records telemetry, and warm requests skip seeding queries', async () => {
  const missingDbRes = await handleApiRequest(
    new Request('http://localhost:3000/api/auth/status', {
      headers: { host: 'localhost:3000' },
    }),
    {} as WorkerEnv
  );
  assert.equal(missingDbRes.status, 503);
  const missingBody = (await missingDbRes.json()) as { error: string };
  assert.ok(missingBody.error.includes('DB'));

  const { d1, raw } = createLocalD1Database(':memory:');
  try {
    let prepareCalls = 0;
    const countedD1: typeof d1 = {
      prepare(q: string) {
        prepareCalls += 1;
        return d1.prepare(q);
      },
      batch(stmts) {
        return d1.batch(stmts);
      },
      exec(q: string) {
        return d1.exec(q);
      },
    };
    const env: WorkerEnv = { DB: countedD1, APP_ENV: 'test' };
    const waitUntilPromises: Promise<unknown>[] = [];

    // Cold call initializes seed via batched statements
    const coldRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/status', {
        headers: { host: 'localhost:3000' },
      }),
      env,
      {
        waitUntil(p) {
          waitUntilPromises.push(p);
        },
      }
    );
    assert.equal(coldRes.status, 200);
    await Promise.all(waitUntilPromises);
    assert.ok(waitUntilPromises.length >= 1);

    // Warm call must NOT re-run seed inserts (only auth/status + rate limit reads <= 5 prepares)
    prepareCalls = 0;
    const warmRes = await handleApiRequest(
      new Request('http://localhost:3000/api/auth/status', {
        headers: { host: 'localhost:3000' },
      }),
      env
    );
    assert.equal(warmRes.status, 200);
    assert.ok(prepareCalls <= 6, `Expected <= 6 prepares on warm request, got ${prepareCalls}`);
  } finally {
    raw.close();
  }
});

test('Multi-App CRUD, Strict App Isolation, SDK Key Rotation/Revocation, User Banning, AdMob, & Exports', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    // 1. Connect Android App A & Website App B
    const appARes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Atlas Runner Android',
        platform: 'android',
        packageOrDomain: 'com.aegis.atlasrunner',
        currentVersion: '2.1.0',
        minSupportedVersion: '2.0.0',
        admobAppId: 'ca-app-pub-3940256099942544~3347511713',
      },
    });
    assert.equal(appARes.status, 201);
    const appABody = (await appARes.json()) as {
      app: { id: number; appUid: string; name: string };
      initialApiKey: string;
      initialKeyRecord: { id: number };
    };
    assert.ok(appABody.initialApiKey.startsWith('aegis_live_'));

    const appBRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Nova Portal Web',
        platform: 'website',
        packageOrDomain: 'https://nova.example.com',
      },
    });
    assert.equal(appBRes.status, 201);
    const appBBody = (await appBRes.json()) as {
      app: { id: number; appUid: string };
      initialApiKey: string;
    };

    // 2. Cross-app isolation: App A key MUST work for App A and MUST FAIL (401) for App B
    const sdkValidA = await apiCall(env, 'GET', '/api/v1/sdk/config', {
      headers: {
        'x-app-id': appABody.app.appUid,
        'x-api-key': appABody.initialApiKey,
      },
    });
    assert.equal(sdkValidA.status, 200);
    const cfgA = (await sdkValidA.json()) as { app: { name: string; currentVersion: string } };
    assert.equal(cfgA.app.name, 'Atlas Runner Android');
    assert.equal(cfgA.app.currentVersion, '2.1.0');

    const sdkCrossAppFail = await apiCall(env, 'GET', '/api/v1/sdk/config', {
      headers: {
        'x-app-id': appBBody.app.appUid,
        'x-api-key': appABody.initialApiKey,
      },
    });
    assert.equal(sdkCrossAppFail.status, 401);

    // 3. Key rotation invalidates old key & activates new key; revocation blocks it
    const rotateRes = await apiCall(
      env,
      'POST',
      `/api/apps/${appABody.app.id}/keys/${appABody.initialKeyRecord.id}/rotate`,
      { cookie, body: {} }
    );
    assert.equal(rotateRes.status, 200);
    const rotateBody = (await rotateRes.json()) as { apiKey: string; key: { id: number } };
    assert.notEqual(rotateBody.apiKey, appABody.initialApiKey);

    const oldKeyRes = await apiCall(env, 'GET', '/api/v1/sdk/config', {
      headers: { 'x-app-id': appABody.app.appUid, 'x-api-key': appABody.initialApiKey },
    });
    assert.equal(oldKeyRes.status, 401);

    const newKeyRes = await apiCall(env, 'GET', '/api/v1/sdk/config', {
      headers: { 'x-app-id': appABody.app.appUid, authorization: `Bearer ${rotateBody.apiKey}` },
    });
    assert.equal(newKeyRes.status, 200);

    // 4. End-user sync -> admin ban -> SDK sync blocked with 403 -> revoke key -> 401
    const syncRes = await apiCall(env, 'POST', '/api/v1/sdk/users/sync', {
      headers: { 'x-app-id': appABody.app.appUid, 'x-api-key': rotateBody.apiKey },
      body: {
        externalUserId: 'player_901',
        email: 'player901@example.com',
        displayName: 'Player 901',
        appVersion: '2.1.0',
        deviceModel: 'Pixel 8',
      },
    });
    assert.equal(syncRes.status, 201);
    const syncBody = (await syncRes.json()) as { user: { id: number; status: string } };
    assert.equal(syncBody.user.status, 'active');

    const banRes = await apiCall(env, 'PATCH', `/api/app-users/${syncBody.user.id}`, {
      cookie,
      body: { status: 'banned' },
    });
    assert.equal(banRes.status, 200);

    const bannedSyncRes = await apiCall(env, 'POST', '/api/v1/sdk/users/sync', {
      headers: { 'x-app-id': appABody.app.appUid, 'x-api-key': rotateBody.apiKey },
      body: { externalUserId: 'player_901' },
    });
    assert.equal(bannedSyncRes.status, 403);

    // 5. AdMob placement + atomic impression revenue + isolated SDK transaction + exports
    const adRes = await apiCall(env, 'POST', '/api/ads', {
      cookie,
      body: {
        appId: appABody.app.id,
        name: 'Rewarded Continue',
        network: 'Google AdMob',
        adFormat: 'rewarded',
        placement: 'game_over_continue',
        admobUnitId: 'ca-app-pub-3940256099942544/5224354917',
        ecpmCents: 2000,
      },
    });
    assert.equal(adRes.status, 201);
    const adBody = (await adRes.json()) as { adConfig: { id: number } };

    const imprRes = await apiCall(env, 'POST', '/api/v1/sdk/events', {
      headers: { 'x-app-id': appABody.app.appUid, 'x-api-key': rotateBody.apiKey },
      body: {
        eventType: 'ad_impression',
        eventName: 'admob.rewarded_shown',
        adConfigId: adBody.adConfig.id,
      },
    });
    assert.equal(imprRes.status, 201);

    const txSdkRes = await apiCall(env, 'POST', '/api/v1/sdk/transactions', {
      headers: { 'x-app-id': appABody.app.appUid, 'x-api-key': rotateBody.apiKey },
      body: { amountCents: 499, currency: 'USD', externalUserId: 'player_901' },
    });
    assert.equal(txSdkRes.status, 201);

    // App B scoped finance list must NOT show App A's transaction
    const financeB = await apiCall(env, 'GET', `/api/finance/transactions?appId=${appBBody.app.id}`, { cookie });
    assert.equal(financeB.status, 200);
    const financeBBody = (await financeB.json()) as { data: unknown[]; summary: { succeededCents: number } };
    assert.equal(financeBBody.data.length, 0);
    assert.equal(financeBBody.summary.succeededCents, 0);

    // App A isolated exports (JSON & CSV) + finance JSON export
    const exportAppJson = await apiCall(env, 'GET', `/api/apps/${appABody.app.id}/export?format=json`, { cookie });
    assert.equal(exportAppJson.status, 200);
    const exportPayload = (await exportAppJson.json()) as { endUsers: unknown[]; ads: Array<{ impressions: number; revenueCents: number }> };
    assert.equal(exportPayload.endUsers.length, 1);
    assert.equal(exportPayload.ads[0].impressions, 1);
    assert.equal(exportPayload.ads[0].revenueCents, 2);

    const finJson = await apiCall(env, 'GET', `/api/finance/export.json?appId=${appABody.app.id}`, { cookie });
    assert.equal(finJson.status, 200);

    // Revoke rotated key -> future SDK calls return 401
    const revokeKeyRes = await apiCall(
      env,
      'DELETE',
      `/api/apps/${appABody.app.id}/keys/${rotateBody.key.id}`,
      { cookie }
    );
    assert.equal(revokeKeyRes.status, 200);

    const revokedSdk = await apiCall(env, 'GET', '/api/v1/sdk/config', {
      headers: { 'x-app-id': appABody.app.appUid, 'x-api-key': rotateBody.apiKey },
    });
    assert.equal(revokedSdk.status, 401);
  } finally {
    close();
  }
});

test('Webhooks HMAC Setup, Scheduled Auto-Backup Job, Snapshot Restore, and App-Wise Team Permissions', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    // Connect an app
    const appRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: { name: 'RestoreGuard App', platform: 'website', packageOrDomain: 'https://guard.example' },
    });
    const appBody = (await appRes.json()) as { app: { id: number } };

    // Create Webhook & verify signing secret format
    const hookRes = await apiCall(env, 'POST', '/api/webhooks', {
      cookie,
      body: {
        appId: appBody.app.id,
        name: 'Error & Ban Dispatcher',
        targetUrl: 'https://hooks.example.com/aegis',
        events: ['app.error', 'app_user.banned'],
      },
    });
    assert.equal(hookRes.status, 201);
    const hookBody = (await hookRes.json()) as { signingSecret: string; webhook: { id: number } };
    assert.ok(hookBody.signingSecret.startsWith('whsec_'));

    // Set a baseline setting and create an auto_backup job
    await apiCall(env, 'PUT', '/api/settings/general.siteName', {
      cookie,
      body: { value: 'Baseline Console Name', category: 'general' },
    });

    const autoJobRes = await apiCall(env, 'POST', '/api/system/jobs', {
      cookie,
      body: { jobType: 'auto_backup' },
    });
    assert.equal(autoJobRes.status, 201);
    const autoJobBody = (await autoJobRes.json()) as { job: { status: string; result: { id: number } } };
    assert.equal(autoJobBody.job.status, 'completed');
    const backupId = autoJobBody.job.result.id;
    assert.ok(backupId > 0);

    // Mutate the setting
    await apiCall(env, 'PUT', '/api/settings/general.siteName', {
      cookie,
      body: { value: 'Temporary Mutated Name', category: 'general' },
    });

    // Restore from backup and confirm original setting returns AND admin password remains intact
    const restoreRes = await apiCall(env, 'POST', `/api/database/backups/${backupId}/restore`, {
      cookie,
      body: { mode: 'replace' },
    });
    assert.equal(restoreRes.status, 200);
    const restoreBody = (await restoreRes.json()) as { restored: boolean; restoredRows: number };
    assert.equal(restoreBody.restored, true);
    assert.ok(restoreBody.restoredRows > 0);

    const settingsAfter = await apiCall(env, 'GET', '/api/settings?category=general', { cookie });
    const settingsBody = (await settingsAfter.json()) as { settings: Array<{ key: string; value: unknown }> };
    const siteName = settingsBody.settings.find((s) => s.key === 'general.siteName');
    assert.equal(siteName?.value, 'Baseline Console Name');

    // Login with original admin password still works after restore
    const loginCheck = await apiCall(env, 'POST', '/api/auth/login', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(loginCheck.status, 200);

    // Assign app-wise team permission
    const permRes = await apiCall(env, 'PUT', `/api/apps/${appBody.app.id}/permissions`, {
      cookie,
      body: { userId: 1, roleScope: 'owner', permissions: ['apps.read', 'apps.manage'] },
    });
    assert.equal(permRes.status, 200);
    const permBody = (await permRes.json()) as { grant: { roleScope: string } };
    assert.equal(permBody.grant.roleScope, 'owner');
  } finally {
    close();
  }
});

test('Universal Master Control: App Inspection, Isolated Collections/Flags/Storage, Dynamic Backend Gen, Scoped SDK Errors, & Per-App RBAC', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const superCookie = extractCookieValue(setupRes);

    // 1. SDK CORS preflight supports PATCH, DELETE & X-API-Key
    const sdkPreflight = await apiCall(env, 'OPTIONS', '/api/v1/sdk/data/leaderboard', {
      headers: {
        origin: 'https://game-client.example.com',
        'access-control-request-method': 'PATCH',
      },
    });
    assert.equal(sdkPreflight.status, 204);
    assert.equal(sdkPreflight.headers.get('access-control-allow-origin'), '*');
    assert.ok((sdkPreflight.headers.get('access-control-allow-methods') || '').includes('PATCH'));
    assert.ok((sdkPreflight.headers.get('access-control-allow-methods') || '').includes('DELETE'));

    // 2. Inspect read-only external OpenAPI spec -> honestly refuses to claim full control
    const inspectReadOnly = await apiCall(env, 'POST', '/api/apps/inspect', {
      cookie: superCookie,
      body: {
        name: 'External Catalog',
        platform: 'api',
        integrationMode: 'external_backend',
        backendBaseUrl: 'https://catalog.example.com',
        openapiSpec: JSON.stringify({
          openapi: '3.0.0',
          paths: { '/products': { get: { summary: 'List products' } } },
        }),
      },
    });
    assert.equal(inspectReadOnly.status, 200);
    const inspectBody = (await inspectReadOnly.json()) as {
      report: { fullControlAvailable: boolean; controlLevel: string; missingCapabilities: string[] };
    };
    assert.equal(inspectBody.report.fullControlAvailable, false);
    assert.equal(inspectBody.report.controlLevel, 'read_only');

    // 3. Connect two separate apps: Unity Game & Website with auto-provisioned collections
    const unityRes = await apiCall(env, 'POST', '/api/apps', {
      cookie: superCookie,
      body: {
        name: 'Unity Strike',
        platform: 'unity',
        packageOrDomain: 'com.studio.unitystrike',
        integrationMode: 'aegis_managed',
      },
    });
    assert.equal(unityRes.status, 201);
    const unityBody = (await unityRes.json()) as {
      app: { id: number; appUid: string; backendNamespace: string };
      initialApiKey: string;
    };
    assert.ok(unityBody.app.backendNamespace.startsWith('ns_unity_strike_'));

    const webRes = await apiCall(env, 'POST', '/api/apps', {
      cookie: superCookie,
      body: {
        name: 'Nova Store Web',
        platform: 'website',
        packageOrDomain: 'https://novastore.example',
      },
    });
    assert.equal(webRes.status, 201);
    const webBody = (await webRes.json()) as {
      app: { id: number; appUid: string };
      initialApiKey: string;
    };

    // 4. Dynamic Backend Module Generator creates new isolated collection & D1 DDL
    const genRes = await apiCall(env, 'POST', `/api/apps/${unityBody.app.id}/modules/generate`, {
      cookie: superCookie,
      body: {
        name: 'Tournaments',
        category: 'game_economy',
        fields: [
          { name: 'title', label: 'Title', type: 'text', required: true },
          { name: 'prize_pool', label: 'Prize Pool', type: 'number', required: true },
        ],
      },
    });
    assert.equal(genRes.status, 201);
    const genBody = (await genRes.json()) as { collection: { slug: string }; migrationSql: string };
    assert.equal(genBody.collection.slug, 'tournaments');
    assert.ok(genBody.migrationSql.includes('CREATE TABLE IF NOT EXISTS'));

    // 5. Same feature flag key across App 1 and App 2 stays completely isolated
    const flag1 = await apiCall(env, 'POST', '/api/app/flags', {
      cookie: superCookie,
      body: { appId: unityBody.app.id, key: 'double_xp', name: 'Double XP', isEnabled: true },
    });
    assert.equal(flag1.status, 201);
    const flag2 = await apiCall(env, 'POST', '/api/app/flags', {
      cookie: superCookie,
      body: { appId: webBody.app.id, key: 'double_xp', name: 'Web Promo', isEnabled: false },
    });
    assert.equal(flag2.status, 201);

    const unitySdkCfg = await apiCall(env, 'GET', '/api/v1/sdk/config', {
      headers: { 'x-app-id': unityBody.app.appUid, 'x-api-key': unityBody.initialApiKey },
    });
    assert.equal(unitySdkCfg.status, 200);
    const unityCfgJson = (await unitySdkCfg.json()) as {
      featureFlags: Record<string, { enabled: boolean; rolloutPercentage: number; scoped: boolean }>;
    };
    assert.equal(unityCfgJson.featureFlags.double_xp?.enabled, true);

    const webSdkCfg = await apiCall(env, 'GET', '/api/v1/sdk/config', {
      headers: { 'x-app-id': webBody.app.appUid, 'x-api-key': webBody.initialApiKey },
    });
    assert.equal(webSdkCfg.status, 200);
    const webCfgJson = (await webSdkCfg.json()) as {
      featureFlags: Record<string, { enabled: boolean; rolloutPercentage: number; scoped: boolean }>;
    };
    assert.equal(webCfgJson.featureFlags.double_xp?.enabled, false);

    // 6. SDK collection CRUD + CSV export + strict 404/403 scope isolation
    const writeScore = await apiCall(env, 'POST', '/api/v1/sdk/data/leaderboard', {
      headers: { 'x-app-id': unityBody.app.appUid, 'x-api-key': unityBody.initialApiKey },
      body: { data: { player_id: 'p1', player_name: 'Aria', score: 9400 } },
    });
    assert.equal(writeScore.status, 201);

    const readUnityScores = await apiCall(env, 'GET', '/api/v1/sdk/data/leaderboard', {
      headers: { 'x-app-id': unityBody.app.appUid, 'x-api-key': unityBody.initialApiKey },
    });
    assert.equal(readUnityScores.status, 200);
    const scoreJson = (await readUnityScores.json()) as { records: Array<{ data: { player_name: string } }> };
    assert.equal(scoreJson.records.length, 1);
    assert.equal(scoreJson.records[0].data.player_name, 'Aria');

    // CSV export works cleanly with proper column headers
    const csvRes = await apiCall(env, 'GET', `/api/apps/${unityBody.app.id}/collections/leaderboard/records?format=csv`, {
      cookie: superCookie,
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('player_name'));
    assert.ok(csvText.includes('Aria'));

    // Website app MUST NOT see Unity's leaderboard collection (404 COLLECTION_NOT_FOUND)
    const crossCol = await apiCall(env, 'GET', '/api/v1/sdk/data/leaderboard', {
      headers: { 'x-app-id': webBody.app.appUid, 'x-api-key': webBody.initialApiKey },
    });
    assert.equal(crossCol.status, 404);

    // Narrowly scoped key returns structured 403 MISSING_SCOPE instead of generic failure
    const limitedKeyRes = await apiCall(env, 'POST', `/api/apps/${unityBody.app.id}/keys`, {
      cookie: superCookie,
      body: { name: 'Read Only Key', scopes: ['config:read'] },
    });
    assert.equal(limitedKeyRes.status, 201);
    const limitedKeyBody = (await limitedKeyRes.json()) as { apiKey: string };

    const forbiddenWrite = await apiCall(env, 'POST', '/api/v1/sdk/data/leaderboard', {
      headers: { 'x-app-id': unityBody.app.appUid, 'x-api-key': limitedKeyBody.apiKey },
      body: { data: { player_name: 'Blocked' } },
    });
    assert.equal(forbiddenWrite.status, 403);
    const forbiddenJson = (await forbiddenWrite.json()) as { code: string; requiredScope: string };
    assert.equal(forbiddenJson.code, 'MISSING_SCOPE');
    assert.equal(forbiddenJson.requiredScope, 'data:write');

    // 7. Isolated File Storage via SDK (Unity file invisible to Website admin view)
    const uploadRes = await apiCall(env, 'POST', '/api/v1/sdk/storage/files', {
      headers: { 'x-app-id': unityBody.app.appUid, 'x-api-key': unityBody.initialApiKey },
      body: {
        filename: 'patch-notes.json',
        mimeType: 'application/json',
        base64Data: btoa('{"patch":"1.2.0"}'),
      },
    });
    assert.equal(uploadRes.status, 201);

    const webFiles = await apiCall(env, 'GET', `/api/files?appId=${webBody.app.id}`, { cookie: superCookie });
    const webFilesJson = (await webFiles.json()) as { data: unknown[] };
    assert.equal(webFilesJson.data.length, 0);

    // 8. Per-App RBAC: Secondary admin granted access ONLY to Unity gets 200 on Unity and 403 on Website
    const rolesRes = await apiCall(env, 'GET', '/api/roles', { cookie: superCookie });
    const rolesJson = (await rolesRes.json()) as { roles: Array<{ id: number; slug: string }> };
    const opsRole = rolesJson.roles.find((r) => r.slug !== 'super_admin')!;

    const secUserRes = await apiCall(env, 'POST', '/api/users', {
      cookie: superCookie,
      body: {
        email: 'unity-lead@aegis.local',
        displayName: 'Unity Producer',
        password: 'UnityLead#Password2026',
        roleId: opsRole.id,
      },
    });
    assert.equal(secUserRes.status, 201);
    const secUserBody = (await secUserRes.json()) as { user: { id: number } };

    await apiCall(env, 'PUT', `/api/apps/${unityBody.app.id}/permissions`, {
      cookie: superCookie,
      body: { userId: secUserBody.user.id, roleScope: 'admin', permissions: ['apps.read', 'apps.manage'] },
    });

    const secLogin = await apiCall(env, 'POST', '/api/auth/login', {
      body: { email: 'unity-lead@aegis.local', password: 'UnityLead#Password2026' },
    });
    assert.equal(secLogin.status, 200);
    const secCookie = extractCookieValue(secLogin);

    const allowedWorkspace = await apiCall(env, 'GET', `/api/apps/${unityBody.app.id}/workspace`, {
      cookie: secCookie,
    });
    assert.equal(allowedWorkspace.status, 200);

    const deniedWorkspace = await apiCall(env, 'GET', `/api/apps/${webBody.app.id}/workspace`, {
      cookie: secCookie,
    });
    assert.equal(deniedWorkspace.status, 403);

    // 9. Per-App Backup & Restore preserves custom collections & records
    const appBackupRes = await apiCall(env, 'POST', '/api/database/backups', {
      cookie: superCookie,
      body: { appId: unityBody.app.id },
    });
    assert.equal(appBackupRes.status, 201);
    const appBackupJson = (await appBackupRes.json()) as { backup: { id: number } };

    // Insert temporary extra record, then restore snapshot -> original 1 record restored
    await apiCall(env, 'POST', `/api/apps/${unityBody.app.id}/collections/leaderboard/records`, {
      cookie: superCookie,
      body: { data: { player_id: 'p_temp', player_name: 'Temp', score: 1 } },
    });
    const appRestore = await apiCall(env, 'POST', `/api/database/backups/${appBackupJson.backup.id}/restore`, {
      cookie: superCookie,
      body: { mode: 'replace' },
    });
    assert.equal(appRestore.status, 200);

    const afterRestoreScores = await apiCall(env, 'GET', `/api/apps/${unityBody.app.id}/collections/leaderboard/records`, {
      cookie: superCookie,
    });
    const afterRestoreJson = (await afterRestoreScores.json()) as { data: unknown[] };
    assert.equal(afterRestoreJson.data.length, 1);
  } finally {
    close();
  }
});

test('Shayari App Lifecycle (Add, Categorize, Edit, Publish, SDK Filter, Delete), Separate Unity & Battle Royale Games, iOS/REST API, & Cross-App Security', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const superCookie = extractCookieValue(setupRes);

    // 1. Register Shayari App with custom shayari & shayari_categories collections
    const shayariAppRes = await apiCall(env, 'POST', '/api/apps', {
      cookie: superCookie,
      body: {
        name: 'ShayariVerse App',
        platform: 'android',
        packageOrDomain: 'com.aegis.shayariverse',
        modelsText:
          'shayari(title:text, shayari_text:text, author:text, category:text, published:boolean); shayari_categories(name:text, slug:text, active:boolean)',
      },
    });
    assert.equal(shayariAppRes.status, 201);
    const shayariApp = (await shayariAppRes.json()) as {
      app: { id: number; appUid: string };
      initialApiKey: string;
    };

    // Add category + draft Shayari
    const catRes = await apiCall(env, 'POST', `/api/apps/${shayariApp.app.id}/collections/shayari_categories/records`, {
      cookie: superCookie,
      body: { data: { name: 'Romantic', slug: 'romantic', active: true } },
    });
    assert.equal(catRes.status, 201);

    const addShayariRes = await apiCall(env, 'POST', `/api/apps/${shayariApp.app.id}/collections/shayari/records`, {
      cookie: superCookie,
      body: {
        data: {
          title: 'Shaam Ki Yaad',
          shayari_text: 'Dil ke aaine mein tasveer teri rehti hai...',
          author: 'Aarav',
          category: 'Sad',
          published: false,
        },
      },
    });
    assert.equal(addShayariRes.status, 201);
    const createdShayari = (await addShayariRes.json()) as { record: { id: number } };

    // SDK published=true must exclude drafts
    const sdkDraftCheck = await apiCall(env, 'GET', '/api/v1/sdk/data/shayari?published=true', {
      headers: { 'x-app-id': shayariApp.app.appUid, 'x-api-key': shayariApp.initialApiKey },
    });
    assert.equal(sdkDraftCheck.status, 200);
    const draftJson = (await sdkDraftCheck.json()) as { records: unknown[] };
    assert.equal(draftJson.records.length, 0);

    // Edit, re-categorize & publish Shayari
    const editShayariRes = await apiCall(
      env,
      'PATCH',
      `/api/apps/${shayariApp.app.id}/collections/shayari/records/${createdShayari.record.id}`,
      {
        cookie: superCookie,
        body: {
          data: {
            title: 'Shaam Ki Yaad',
            shayari_text: 'Dil ke aaine mein tasveer teri rehti hai (Edited)',
            author: 'Aarav',
            category: 'Romantic',
            published: true,
          },
        },
      }
    );
    assert.equal(editShayariRes.status, 200);

    const sdkPubFiltered = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/data/shayari?published=true&category=Romantic&q=Edited',
      { headers: { 'x-app-id': shayariApp.app.appUid, 'x-api-key': shayariApp.initialApiKey } }
    );
    assert.equal(sdkPubFiltered.status, 200);
    const pubJson = (await sdkPubFiltered.json()) as {
      records: Array<{ data: { category: string; published: boolean } }>;
    };
    assert.equal(pubJson.records.length, 1);
    assert.equal(pubJson.records[0].data.category, 'Romantic');
    assert.equal(pubJson.records[0].data.published, true);

    // Delete Shayari record
    const delShayariRes = await apiCall(
      env,
      'DELETE',
      `/api/apps/${shayariApp.app.id}/collections/shayari/records/${createdShayari.record.id}`,
      { cookie: superCookie }
    );
    assert.equal(delShayariRes.status, 200);

    // 2. Connect Separate Unity 3D Game & Battle Royale Game + iOS + REST API
    const [unityRes, brRes, iosRes, apiRes] = await Promise.all([
      apiCall(env, 'POST', '/api/apps', {
        cookie: superCookie,
        body: { name: 'Unity Strike 3D', platform: 'unity', packageOrDomain: 'com.studio.unitystrike' },
      }),
      apiCall(env, 'POST', '/api/apps', {
        cookie: superCookie,
        body: { name: 'Apex RoyaleArena', platform: 'game', packageOrDomain: 'com.studio.apexroyale' },
      }),
      apiCall(env, 'POST', '/api/apps', {
        cookie: superCookie,
        body: { name: 'Pulse iOS App', platform: 'ios', packageOrDomain: 'com.studio.pulseios' },
      }),
      apiCall(env, 'POST', '/api/apps', {
        cookie: superCookie,
        body: { name: 'Core Data Service', platform: 'api', packageOrDomain: 'https://api.example.com' },
      }),
    ]);
    assert.equal(unityRes.status, 201);
    assert.equal(brRes.status, 201);
    assert.equal(iosRes.status, 201);
    assert.equal(apiRes.status, 201);

    const unityApp = (await unityRes.json()) as { app: { id: number; appUid: string }; initialApiKey: string };
    const brApp = (await brRes.json()) as { app: { id: number; appUid: string }; initialApiKey: string };

    const [unityWs, brWs] = await Promise.all([
      apiCall(env, 'GET', `/api/apps/${unityApp.app.id}/workspace`, { cookie: superCookie }),
      apiCall(env, 'GET', `/api/apps/${brApp.app.id}/workspace`, { cookie: superCookie }),
    ]);
    const unityWsJson = (await unityWs.json()) as { collections: Array<{ slug: string }> };
    const brWsJson = (await brWs.json()) as { collections: Array<{ slug: string }> };
    assert.ok(unityWsJson.collections.some((c) => c.slug === 'unity_remote_tuning'));
    assert.ok(brWsJson.collections.some((c) => c.slug === 'br_matches'));
    assert.ok(brWsJson.collections.some((c) => c.slug === 'weapon_loot_balance'));

    // Battle Royale player sync & ban
    const brPlayerSync = await apiCall(env, 'POST', '/api/v1/sdk/users/sync', {
      headers: { 'x-app-id': brApp.app.appUid, 'x-api-key': brApp.initialApiKey },
      body: { externalUserId: 'br_squad_77', displayName: 'Ghost77', appVersion: '1.0.0' },
    });
    assert.equal(brPlayerSync.status, 201);
    const brUser = (await brPlayerSync.json()) as { user: { id: number } };

    await apiCall(env, 'PATCH', `/api/app-users/${brUser.user.id}`, {
      cookie: superCookie,
      body: { status: 'banned' },
    });
    const brBannedSync = await apiCall(env, 'POST', '/api/v1/sdk/users/sync', {
      headers: { 'x-app-id': brApp.app.appUid, 'x-api-key': brApp.initialApiKey },
      body: { externalUserId: 'br_squad_77' },
    });
    assert.equal(brBannedSync.status, 403);

    // 3. SSRF protection rejects private/loopback webhook URLs
    const ssrfHook = await apiCall(env, 'POST', '/api/webhooks', {
      cookie: superCookie,
      body: {
        appId: unityApp.app.id,
        name: 'Internal SSRF Probe',
        targetUrl: 'http://127.0.0.1:8080/internal',
        events: ['app.error'],
      },
    });
    assert.equal(ssrfHook.status, 400);

    // 4. Cross-app RBAC enforcement on keys, users, exports, flags, ads
    const rolesRes = await apiCall(env, 'GET', '/api/roles', { cookie: superCookie });
    const rolesJson = (await rolesRes.json()) as { roles: Array<{ id: number; slug: string }> };
    const viewerRole = rolesJson.roles.find((r) => r.slug !== 'super_admin')!;
    const leadRes = await apiCall(env, 'POST', '/api/users', {
      cookie: superCookie,
      body: {
        email: 'br-only@aegis.local',
        displayName: 'Battle Royale Producer',
        password: 'ProducerPassword#2026',
        roleId: viewerRole.id,
      },
    });
    const leadUser = (await leadRes.json()) as { user: { id: number } };
    await apiCall(env, 'PUT', `/api/apps/${brApp.app.id}/permissions`, {
      cookie: superCookie,
      body: { userId: leadUser.user.id, roleScope: 'admin', permissions: ['apps.read', 'apps.manage'] },
    });
    const leadLogin = await apiCall(env, 'POST', '/api/auth/login', {
      body: { email: 'br-only@aegis.local', password: 'ProducerPassword#2026' },
    });
    const leadCookie = extractCookieValue(leadLogin);

    // Allowed on Battle Royale app
    const brFlagOk = await apiCall(env, 'POST', '/api/app/flags', {
      cookie: leadCookie,
      body: { appId: brApp.app.id, key: 'sniper_only_mode', name: 'Sniper Mode', isEnabled: true },
    });
    assert.equal(brFlagOk.status, 201);

    // Denied on Unity app (403)
    assert.equal(
      (await apiCall(env, 'GET', `/api/apps/${unityApp.app.id}/users`, { cookie: leadCookie })).status,
      403
    );
    assert.equal(
      (await apiCall(env, 'GET', `/api/apps/${unityApp.app.id}/export`, { cookie: leadCookie })).status,
      403
    );
    assert.equal(
      (
        await apiCall(env, 'POST', '/api/app/flags', {
          cookie: leadCookie,
          body: { appId: unityApp.app.id, key: 'rogue_flag', name: 'Rogue', isEnabled: true },
        })
      ).status,
      403
    );

    // 5. Notification (app-targeted + all_apps broadcast) & global analytics work cleanly
    const notifRes = await apiCall(env, 'POST', '/api/notifications', {
      cookie: superCookie,
      body: {
        title: 'Season 2 Live',
        message: 'Battle Royale Season 2 patch synchronized.',
        channel: 'in_app',
        targetType: 'app',
        appId: brApp.app.id,
      },
    });
    assert.equal(notifRes.status, 201);

    const broadcastAllRes = await apiCall(env, 'POST', '/api/notifications', {
      cookie: superCookie,
      body: {
        title: 'Global Maintenance Notice',
        message: 'All connected applications verified.',
        channel: 'in_app',
        targetType: 'all_apps',
      },
    });
    assert.equal(broadcastAllRes.status, 201);

    const analyticsRes = await apiCall(env, 'GET', '/api/analytics/overview?days=7', { cookie: superCookie });
    assert.equal(analyticsRes.status, 200);
  } finally {
    close();
  }
});

test('Concurrent cold-start auth requests and aborted D1 bootstrap do not leak cross-request promises on login', async () => {
  const { d1, raw } = createLocalD1Database(':memory:');
  try {
    let failFirstPrepare = true;
    const flakyD1: typeof d1 = {
      prepare(q: string) {
        if (failFirstPrepare) {
          failFirstPrepare = false;
          throw new Error('Simulated aborted request I/O context');
        }
        return d1.prepare(q);
      },
      batch(stmts) {
        return d1.batch(stmts);
      },
      exec(q: string) {
        return d1.exec(q);
      },
    };
    const env: WorkerEnv = { DB: flakyD1, APP_ENV: 'test' };

    // Request 1 fails mid-bootstrap; Request 2 & 3 start concurrently in their own request contexts
    const [r1, r2, r3] = await Promise.all([
      apiCall(env, 'GET', '/api/auth/status'),
      apiCall(env, 'GET', '/api/auth/status'),
      apiCall(env, 'GET', '/api/auth/status'),
    ]);
    assert.equal(r1.status, 503);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);

    // Setup and immediate Administrator Sign-In succeed cleanly
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);

    const loginRes = await apiCall(env, 'POST', '/api/auth/login', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookieValue(loginRes);
    assert.ok(cookie.startsWith('aegis_session='));

    const sessionRes = await apiCall(env, 'GET', '/api/auth/session', { cookie });
    assert.equal(sessionRes.status, 200);
  } finally {
    raw.close();
  }
});
