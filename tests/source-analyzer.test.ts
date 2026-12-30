import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import { handleApiRequest } from '../src/worker/app.ts';
import type { WorkerEnv } from '../src/worker/types.ts';
import {
  extractAndValidateZip,
  redactSecretsInText,
  shouldBlockFilePath,
  shouldIgnorePath,
} from '../src/lib/sourceArchive.ts';
import {
  computeSnapshotDiff,
  runDeterministicSourceIndex,
} from '../src/lib/sourceIndexer.ts';
import { computeSha256 } from '../src/lib/security.ts';

function buildZip(entries: Record<string, string>): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(entries)) {
    input[k] = strToU8(v);
  }
  return zipSync(input);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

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

async function setupAdminSession(env: WorkerEnv): Promise<{ cookie: string; csrf: string }> {
  const res = await handleApiRequest(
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
  assert.equal(res.status, 201);
  const body = (await res.json()) as { csrfToken: string };
  return {
    cookie: extractCookieValue(res),
    csrf: body.csrfToken,
  };
}

async function apiJson(
  env: WorkerEnv,
  method: string,
  path: string,
  auth: { cookie: string; csrf: string },
  body?: unknown
): Promise<Response> {
  const headers = new Headers({
    host: 'localhost:3000',
    origin: 'http://localhost:3000',
    cookie: auth.cookie,
    'x-csrf-token': auth.csrf,
  });
  let payload: string | undefined;
  if (body !== undefined) {
    headers.set('content-type', 'application/json');
    payload = JSON.stringify(body);
  }
  return handleApiRequest(
    new Request(`http://localhost:3000${path}`, {
      method,
      headers,
      body: payload,
    }),
    env
  );
}

test('sourceArchive securely validates, ignores build dirs, blocks secrets, strips root, and redacts tokens', () => {
  assert.equal(shouldIgnorePath('build/intermediates/dex/classes.dex'), true);
  assert.equal(shouldIgnorePath('.gradle/8.0/cache.bin'), true);
  assert.equal(shouldIgnorePath('node_modules/pkg/index.js'), true);
  assert.equal(shouldIgnorePath('app/release/app-release.apk'), true);

  assert.equal(shouldBlockFilePath('app/release.jks').blocked, true);
  assert.equal(shouldBlockFilePath('keys/upload.keystore').blocked, true);
  assert.equal(shouldBlockFilePath('local.properties').blocked, true);
  assert.equal(shouldBlockFilePath('.env').blocked, true);
  assert.equal(shouldBlockFilePath('service-account.json').blocked, true);

  const rawText = 'val apiKey = "AIzaSyD1234567890123456789012345678901"\nval ok = true\n';
  const redacted = redactSecretsInText(rawText);
  assert.ok(redacted.redactedCount >= 1);
  assert.ok(!redacted.text.includes('AIzaSyD1234567890123456789012345678901'));
  assert.ok(redacted.text.includes('[REDACTED'));

  const zipBytes = buildZip({
    'ShayariLok/app/build.gradle.kts': `
      android {
        defaultConfig {
          applicationId = "com.cyberking.shayarilok"
          versionName = "2.1.0"
          versionCode = 7
        }
      }
    `,
    'ShayariLok/app/src/main/AndroidManifest.xml': `
      <manifest package="com.cyberking.shayarilok">
        <application>
          <meta-data android:name="com.google.android.gms.ads.APPLICATION_ID" android:value="ca-app-pub-1234567890123456~1111111111" />
        </application>
      </manifest>
    `,
    'ShayariLok/app/src/main/java/com/cyberking/shayarilok/HomeActivity.kt': `
      class HomeActivity {
        val shayariFeed = "/api/v1/sdk/store"
        fun loadBanner() { showBanner() }
        val token = "AIzaSyD9876543210987654321098765432109"
      }
    `,
    'ShayariLok/build/output.bin': 'ignored',
    'ShayariLok/app/release.jks': 'blocked-keystore',
    'ShayariLok/local.properties': 'sdk.dir=/secret',
    'ShayariLok/../../etc/passwd': 'zip-slip-attempt',
  });

  const extracted = extractAndValidateZip(zipBytes);
  assert.equal(extracted.ok, true);

  assert.equal(extracted.detectedRoot, 'ShayariLok');
  assert.ok(extracted.totalIgnored >= 1);
  assert.ok(extracted.totalBlocked >= 2);
  assert.ok(!extracted.files.some((f) => f.relativePath.includes('passwd')));
  assert.ok(!extracted.files.some((f) => f.relativePath.endsWith('.jks')));
  assert.ok(!extracted.files.some((f) => f.relativePath.includes('build/output.bin')));

  const homeKt = extracted.files.find((f) => f.relativePath.endsWith('HomeActivity.kt'));
  assert.ok(homeKt);
  assert.ok(homeKt.contentText && !homeKt.contentText.includes('AIzaSyD9876543210987654321098765432109'));
});

test('sourceIndexer detects Android metadata, verified features with citations, proposals, and diffs', async () => {
  const zipV1 = buildZip({
    'app/build.gradle.kts': `
      android {
        defaultConfig {
          applicationId = "com.cyberking.shayarilok"
          versionName = "1.0.0"
          versionCode = 1
        }
      }
    `,
    'app/src/main/AndroidManifest.xml': `
      <manifest package="com.cyberking.shayarilok">
        <application>
          <meta-data android:name="com.google.android.gms.ads.APPLICATION_ID" android:value="ca-app-pub-1234567890123456~1111111111" />
        </application>
      </manifest>
    `,
    'app/src/main/java/com/cyberking/shayarilok/MainActivity.kt': `
      class MainActivity {
        val cfg = "/api/v1/sdk/remote-config"
        val shayariList = listOf("Love", "Sad", "Attitude")
        fun fetchAnnouncements() {}
        fun setupAdMob() { val id = "ca-app-pub-1234567890123456/2222222222" }
      }
    `,
  });

  const extV1 = extractAndValidateZip(zipV1);
  assert.equal(extV1.ok, true);

  const idxV1 = runDeterministicSourceIndex(extV1.files);
  assert.equal(idxV1.platform, 'android');
  assert.equal(idxV1.packageName, 'com.cyberking.shayarilok');
  assert.equal(idxV1.versionName, '1.0.0');
  assert.equal(idxV1.versionCode, 1);
  assert.ok(idxV1.admobIds.includes('ca-app-pub-1234567890123456~1111111111'));
  assert.ok(idxV1.discoveredEndpoints.some((e) => e.path.includes('/api/v1/sdk/remote-config')));
  assert.ok(idxV1.features.length >= 2);
  assert.ok(idxV1.controlProposals.length >= 2);
  for (const f of idxV1.features) {
    assert.ok(f.evidence.length >= 1);
  }
  for (const p of idxV1.controlProposals) {
    assert.ok(
      ['connected_verified', 'backend_ready_app_update_needed', 'proposal_only_not_wired'].includes(
        p.honestyStatus
      )
    );
  }

  // Simulate V2 adding daily rewards and removing a file
  const zipV2 = buildZip({
    'app/build.gradle.kts': `
      android {
        defaultConfig {
          applicationId = "com.cyberking.shayarilok"
          versionName = "1.1.0"
          versionCode = 2
        }
      }
    `,
    'app/src/main/AndroidManifest.xml': `
      <manifest package="com.cyberking.shayarilok">
        <application />
      </manifest>
    `,
    'app/src/main/java/com/cyberking/shayarilok/MainActivity.kt': `
      class MainActivity {
        val shayariList = listOf("Love", "Sad", "Attitude", "Motivation")
        fun fetchAnnouncements() {}
        fun claimDailyReward() { val x = DailyReward() }
      }
    `,
  });
  const extV2 = extractAndValidateZip(zipV2);
  assert.equal(extV2.ok, true);
  const idxV2 = runDeterministicSourceIndex(extV2.files);

  const baseFiles = await Promise.all(
    extV1.files.map(async (f) => ({
      relativePath: f.relativePath,
      sha256: await computeSha256(f.contentText || f.relativePath),
    }))
  );
  const targetFiles = await Promise.all(
    extV2.files.map(async (f) => ({
      relativePath: f.relativePath,
      sha256: await computeSha256(f.contentText || f.relativePath),
    }))
  );

  const diff = computeSnapshotDiff({
    baseFiles,
    targetFiles,
    baseFeatures: idxV1.features.map((f) => ({
      featureKey: f.featureKey,
      title: f.title,
      category: f.category,
      status: f.status,
    })),
    targetFeatures: idxV2.features.map((f) => ({
      featureKey: f.featureKey,
      title: f.title,
      category: f.category,
      status: f.status,
    })),
    existingControls: [],
  });

  assert.ok(diff.modifiedFilesCount >= 1);
  assert.ok(
    diff.addedFeatures.some(
      (f) =>
        f.featureKey.includes('daily') ||
        f.featureKey.includes('coin') ||
        f.featureKey.includes('reward')
    )
  );
});

test('Worker Source Analyzer lifecycle: draft upload -> honest AI status -> commit new app -> replace ZIP -> diff -> rollback', async () => {
  const { env, close } = createTestEnv();
  try {
    const auth = await setupAdminSession(env);

    // 1. Upload draft ZIP for a brand new app: Shayari Lok
    const shayariZip = buildZip({
      'ShayariLok/app/build.gradle.kts': `
        android {
          defaultConfig {
            applicationId = "com.cyberking.shayarilok"
            versionName = "1.0.0"
            versionCode = 1
          }
        }
      `,
      'ShayariLok/app/src/main/java/com/cyberking/shayarilok/ShayariActivity.kt': `
        class ShayariActivity {
          val categories = listOf("Love", "Sad", "Friendship")
          fun fetchAnnouncements() {}
          val remoteUrl = "/api/v1/sdk/announcements"
          val banner = BannerSlider()
        }
      `,
    });

    // Test chunked upload path
    const initRes = await apiJson(env, 'POST', '/api/source-drafts/uploads/init', auth, {
      draftName: 'Shayari Lok',
      draftPackageName: 'com.cyberking.shayarilok',
      draftDescription: 'Hindi shayari reader app',
      filename: 'shayari-lok-v1.zip',
      totalBytes: shayariZip.byteLength,
      totalChunks: 1,
    });
    assert.equal(initRes.status, 201);
    const initData = (await initRes.json()) as { snapshot: { id: number } };
    const draftId = initData.snapshot.id;

    const chunkRes = await handleApiRequest(
      new Request(`http://localhost:3000/api/source-drafts/uploads/${draftId}/chunks/0`, {
        method: 'PUT',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          cookie: auth.cookie,
          'x-csrf-token': auth.csrf,
          'content-type': 'application/octet-stream',
        },
        body: toArrayBuffer(shayariZip),
      }),
      env
    );
    assert.equal(chunkRes.status, 200);

    const completeRes = await apiJson(
      env,
      'POST',
      `/api/source-drafts/uploads/${draftId}/complete`,
      auth,
      {}
    );
    assert.equal(completeRes.status, 200);
    const completeData = (await completeRes.json()) as {
      snapshot: { id: number; detectedPackageName: string; extractedFilesCount: number };
      features: Array<{ featureKey: string }>;
      proposals: Array<{ featureKey: string }>;
    };
    assert.equal(completeData.snapshot.detectedPackageName, 'com.cyberking.shayarilok');
    assert.ok(completeData.snapshot.extractedFilesCount >= 2);
    assert.ok(completeData.features.length >= 1);

    // 2. Analyze without GEMINI_API_KEY: hybrid reports honest skipped_no_api_key; strict ai returns 503
    const hybridRes = await apiJson(
      env,
      'POST',
      `/api/source-drafts/${draftId}/analyze`,
      auth,
      { mode: 'hybrid' }
    );
    assert.equal(hybridRes.status, 200);
    const hybridData = (await hybridRes.json()) as { run: { aiStatus: string } };
    assert.equal(hybridData.run.aiStatus, 'skipped_no_api_key');

    const strictAiRes = await apiJson(
      env,
      'POST',
      `/api/source-drafts/${draftId}/analyze`,
      auth,
      { mode: 'ai' }
    );
    assert.equal(strictAiRes.status, 503);

    // 3. Commit draft into isolated Shayari Lok workspace
    const commitRes = await apiJson(
      env,
      'POST',
      `/api/source-drafts/${draftId}/commit`,
      auth,
      {
        appName: 'Shayari Lok',
        packageName: 'com.cyberking.shayarilok',
        description: 'Hindi shayari reader app',
        approvedFeatureKeys: completeData.proposals.map((p) => p.featureKey),
      }
    );
    assert.equal(commitRes.status, 201);
    const commitData = (await commitRes.json()) as {
      app: { id: number; packageName: string };
      initialApiKey: string;
    };
    assert.equal(commitData.app.packageName, 'com.cyberking.shayarilok');
    assert.ok(commitData.initialApiKey.startsWith('aegis_live_'));
    const shayariAppId = commitData.app.id;

    // 4. Verify AI Assistant honestly reports missing GEMINI_API_KEY
    const chatRes = await apiJson(
      env,
      'POST',
      `/api/apps/${shayariAppId}/assistant/chat`,
      auth,
      { message: 'Create a weekend banner' }
    );
    assert.equal(chatRes.status, 503);

    // 5. Upload v2 source ZIP onto Shayari Lok to test replace + diff + promote + rollback
    const shayariV2Zip = buildZip({
      'ShayariLok/app/build.gradle.kts': `
        android {
          defaultConfig {
            applicationId = "com.cyberking.shayarilok"
            versionName = "1.1.0"
            versionCode = 2
          }
        }
      `,
      'ShayariLok/app/src/main/java/com/cyberking/shayarilok/ShayariActivity.kt': `
        class ShayariActivity {
          val categories = listOf("Love", "Sad", "Friendship", "Festival")
          fun fetchAnnouncements() {}
          fun claimDailyBonus() { val r = DailyReward() }
          val remoteUrl = "/api/v1/sdk/remote-config"
        }
      `,
    });

    const uploadV2Res = await apiJson(
      env,
      'POST',
      `/api/apps/${shayariAppId}/source/upload`,
      auth,
      {
        filename: 'shayari-lok-v2.zip',
        versionLabel: 'v2.0',
        zipBase64: Buffer.from(shayariV2Zip).toString('base64'),
      }
    );
    assert.equal(uploadV2Res.status, 201);
    const v2Data = (await uploadV2Res.json()) as {
      snapshot: { id: number };
      diff: { addedFeatures?: unknown[]; modifiedFilesCount?: number } | null;
    };
    const v2SnapId = v2Data.snapshot.id;
    assert.ok(v2Data.diff);

    // Promote V2
    const promoteRes = await apiJson(
      env,
      'POST',
      `/api/apps/${shayariAppId}/source/snapshots/${v2SnapId}/promote`,
      auth,
      {}
    );
    assert.equal(promoteRes.status, 200);

    // Rollback to V1
    const rollbackRes = await apiJson(
      env,
      'POST',
      `/api/apps/${shayariAppId}/source/snapshots/${draftId}/rollback`,
      auth,
      {}
    );
    assert.equal(rollbackRes.status, 200);

    // Verify isolation: create a second app and ensure it cannot read Shayari Lok snapshot files
    const secondAppRes = await apiJson(env, 'POST', '/api/apps', auth, {
      app_name: 'Candy Mind Match Test',
      package_name: 'com.cyberking.candymindmatch.test',
      platform: 'android',
      version_name: '1.2.0',
      version_code: 11,
    });
    assert.equal(secondAppRes.status, 201);
    const secondAppData = (await secondAppRes.json()) as { app: { id: number } };
    const crossRead = await apiJson(
      env,
      'GET',
      `/api/apps/${secondAppData.app.id}/source/snapshots/${draftId}/files`,
      auth
    );
    assert.equal(crossRead.status, 404);
  } finally {
    close();
  }
});
