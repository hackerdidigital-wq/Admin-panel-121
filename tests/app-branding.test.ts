import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import {
  clampSplashDurationMs,
  extractAppBranding,
  formatBrandingForSdk,
  normalizeThemeMode,
  sanitizeBrandingInput,
  sanitizeHexColor,
  withAppBrandingSettings,
} from '../src/lib/appBranding.ts';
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

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test('appBranding pure helpers validate colors, theme modes, URLs, and SDK serialization', () => {
  assert.equal(normalizeThemeMode('DARK'), 'dark');
  assert.equal(normalizeThemeMode('Light'), 'light');
  assert.equal(normalizeThemeMode('invalid', 'system'), 'system');

  assert.equal(sanitizeHexColor('#abc', '#000000'), '#aabbcc');
  assert.equal(sanitizeHexColor('#2563EB', '#000000'), '#2563eb');
  assert.equal(sanitizeHexColor('javascript:alert(1)', '#112233'), '#112233');

  assert.equal(clampSplashDurationMs(200), 500);
  assert.equal(clampSplashDurationMs(25000), 15000);
  assert.equal(clampSplashDurationMs(2400), 2400);

  const existing = extractAppBranding({});
  const sanitized = sanitizeBrandingInput(
    {
      app_name: 'Candy Mind Pro',
      tagline: 'Match & Win',
      logo_url: 'http://localhost:3000/api/v1/sdk/media/10/logo.png',
      home_image_url: 'javascript:alert(99)',
      splash_image_url: 'https://cdn.example.com/splash.png',
      theme_mode: 'dark',
      colors: {
        primary: '#e11d48',
        background: '#0b1120',
      },
      splash: {
        title: 'Loading World...',
        bg_color: '#111',
        duration_ms: 3200,
        show_loader: false,
      },
      links: {
        support_email: 'support@candy.app',
        privacy_policy_url: 'https://candy.app/privacy',
      },
      custom: {
        coins_icon: 'gold_star',
        show_daily_gift: true,
      },
    },
    existing
  );

  assert.equal(sanitized.appName, 'Candy Mind Pro');
  assert.equal(sanitized.branding.logoUrl, '/api/v1/sdk/media/10/logo.png');
  assert.equal(sanitized.branding.homeImageUrl, ''); // XSS rejected
  assert.equal(sanitized.branding.splashImageUrl, 'https://cdn.example.com/splash.png');
  assert.equal(sanitized.branding.themeMode, 'dark');
  assert.equal(sanitized.branding.primaryColor, '#e11d48');
  assert.equal(sanitized.branding.splashBgColor, '#111111');
  assert.equal(sanitized.branding.splashDurationMs, 3200);
  assert.equal(sanitized.branding.splashShowLoader, false);
  assert.equal(sanitized.branding.supportEmail, 'support@candy.app');
  assert.equal(sanitized.branding.customFields.coins_icon, 'gold_star');
  assert.equal(sanitized.branding.customFields.show_daily_gift, true);

  const settings = withAppBrandingSettings({ firebaseProjectId: 'proj-1' }, sanitized.branding);
  assert.equal(settings.firebaseProjectId, 'proj-1');

  const sdk = formatBrandingForSdk(
    {
      id: 1,
      appUid: 'app_test',
      name: 'Candy Mind Pro',
      packageName: 'com.cyberking.candymindmatch',
      settingsJson: settings,
    },
    'https://admin.example.com'
  );
  assert.equal(sdk.app_name, 'Candy Mind Pro');
  assert.equal(sdk.logo_url, 'https://admin.example.com/api/v1/sdk/media/10/logo.png');
  assert.equal(sdk.splash_image_url, 'https://cdn.example.com/splash.png');
  assert.equal(sdk.splash.image_url, 'https://cdn.example.com/splash.png');
  assert.equal(sdk.theme_mode, 'dark');
  assert.equal(sdk.colors.primary, '#e11d48');
  assert.equal(sdk.colors.primary_color_hex, '#e11d48');
  assert.equal(sdk.primary_color_hex, '#e11d48');
  assert.equal(sdk.accent_color_hex, sdk.colors.accent);
});

test('End-to-End Admin Branding (Name, Logo, Home Photo, Splash Screen, Light/Dark Theme) Syncs Live to Connected Apps with Isolation', async () => {
  const { env, close } = createTestEnv();
  try {
    // 1. Setup admin
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    // 2. Register App A and App B
    const appARes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
        version_name: '1.0.0',
        version_code: 10,
      },
    });
    assert.equal(appARes.status, 201);
    const appAData = (await appARes.json()) as {
      app: { id: number; appUid: string; packageName: string };
      initialApiKey: string;
    };

    const appBRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Other App Store',
        package_name: 'com.other.appstore',
        platform: 'android',
        version_name: '1.0.0',
      },
    });
    assert.equal(appBRes.status, 201);
    const appBData = (await appBRes.json()) as {
      app: { id: number; appUid: string };
      initialApiKey: string;
    };

    // 3. Upload Logo, Home Screen photo, and Splash Screen photo for App A
    const uploadAsset = async (filename: string, appId: number) => {
      const res = await apiCall(env, 'POST', '/api/files/upload', {
        cookie,
        body: {
          appId,
          filename,
          mimeType: 'image/png',
          base64Data: SAMPLE_PNG_DATA_URL,
          isPublic: true,
        },
      });
      assert.equal(res.status, 201);
      const data = (await res.json()) as {
        file: { id: number; sdkMediaUrl: string; absoluteUrl: string };
      };
      return data.file;
    };

    const logoFile = await uploadAsset('app-logo.png', appAData.app.id);
    const homeFile = await uploadAsset('home-banner.png', appAData.app.id);
    const splashFile = await uploadAsset('splash-screen.png', appAData.app.id);
    const appBPrivateFile = await uploadAsset('secret-b.png', appBData.app.id);

    // 4. Cross-app isolation check: App A cannot use App B's uploaded file ID
    const crossAppRes = await apiCall(env, 'PUT', `/api/apps/${appAData.app.id}/branding`, {
      cookie,
      body: {
        logoFileId: appBPrivateFile.id,
      },
    });
    assert.equal(crossAppRes.status, 403);

    // 5. Update App A Branding from Admin Panel (Dark Mode + Name + All 3 Photos + Support/Links)
    const updateRes = await apiCall(env, 'PUT', `/api/apps/${appAData.app.id}/branding`, {
      cookie,
      body: {
        appName: 'Candy Mind Match Live',
        tagline: 'Sweet Puzzle Adventure',
        shortDescription: 'Official daily puzzle rewards app.',
        logoFileId: logoFile.id,
        homeImageFileId: homeFile.id,
        homeTitle: 'Welcome Champions',
        homeSubtitle: 'New level pack live now',
        splashImageFileId: splashFile.id,
        splashTitle: 'Candy Mind Match',
        splashSubtitle: 'Loading levels...',
        splashBgColor: '#0f172a',
        splashDurationMs: 2800,
        splashShowLoader: true,
        themeMode: 'dark',
        primaryColor: '#ec4899',
        secondaryColor: '#f8fafc',
        accentColor: '#10b981',
        backgroundColor: '#0b1120',
        surfaceColor: '#111827',
        textColor: '#f8fafc',
        supportEmail: 'help@candy.game',
        supportPhone: '+91-9876543210',
        websiteUrl: 'https://candy.game',
        privacyPolicyUrl: 'https://candy.game/privacy',
        termsUrl: 'https://candy.game/terms',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
        shareTitle: 'Play Candy Mind Match',
        shareMessage: 'Join me in Candy Mind Match!',
        copyrightText: '2026 CyberKing Studio',
        customFields: {
          home_banner_height: 220,
          enable_sound_fx: true,
        },
      },
    });
    assert.equal(updateRes.status, 200);
    const updateBody = (await updateRes.json()) as {
      branding: {
        appName: string;
        themeMode: string;
        logoUrl: string;
        homeImageUrl: string;
        splashImageUrl: string;
        revision: number;
      };
    };
    assert.equal(updateBody.branding.appName, 'Candy Mind Match Live');
    assert.equal(updateBody.branding.themeMode, 'dark');
    assert.ok(updateBody.branding.logoUrl.startsWith('http://localhost:3000/api/v1/sdk/media/'));
    assert.ok(updateBody.branding.homeImageUrl.startsWith('http://localhost:3000/api/v1/sdk/media/'));
    assert.ok(updateBody.branding.splashImageUrl.startsWith('http://localhost:3000/api/v1/sdk/media/'));
    assert.equal(updateBody.branding.revision, 2);

    // 6. Verify Live SDK Endpoints reflect every change immediately with CORS + no-store
    const sdkBrandingRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/branding?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(sdkBrandingRes.status, 200);
    assert.equal(sdkBrandingRes.headers.get('access-control-allow-origin'), '*');
    assert.ok((sdkBrandingRes.headers.get('cache-control') || '').includes('no-store'));

    const sdkBranding = (await sdkBrandingRes.json()) as {
      ok: boolean;
      app_name: string;
      theme_mode: string;
      primary_color_hex: string;
      accent_color_hex: string;
      logo_url: string;
      home_image_url: string;
      splash_image_url: string;
      colors: { primary: string; background: string; primary_color_hex: string; accent_color_hex: string };
      splash: { title: string; duration_ms: number; bg_color: string };
      home_screen: { title: string; image_url: string };
      links: { support_email: string };
      custom: { enable_sound_fx: boolean };
    };
    assert.equal(sdkBranding.ok, true);
    assert.equal(sdkBranding.app_name, 'Candy Mind Match Live');
    assert.equal(sdkBranding.theme_mode, 'dark');
    assert.equal(sdkBranding.colors.primary, '#ec4899');
    assert.equal(sdkBranding.colors.primary_color_hex, '#ec4899');
    assert.equal(sdkBranding.colors.accent_color_hex, '#10b981');
    assert.equal(sdkBranding.primary_color_hex, '#ec4899');
    assert.equal(sdkBranding.accent_color_hex, '#10b981');
    assert.equal(sdkBranding.colors.background, '#0b1120');
    assert.equal(sdkBranding.splash.duration_ms, 2800);
    assert.equal(sdkBranding.home_screen.title, 'Welcome Champions');
    assert.equal(sdkBranding.links.support_email, 'help@candy.game');
    assert.equal(sdkBranding.custom.enable_sound_fx, true);

    // Verify all 3 media URLs load real binary PNG image data via SDK media route
    for (const imgUrl of [
      sdkBranding.logo_url,
      sdkBranding.home_image_url,
      sdkBranding.splash_image_url,
    ]) {
      const pathOnly = new URL(imgUrl).pathname;
      const mediaRes = await apiCall(env, 'GET', pathOnly);
      assert.equal(mediaRes.status, 200);
      assert.equal(mediaRes.headers.get('content-type'), 'image/png');
      assert.equal(mediaRes.headers.get('access-control-allow-origin'), '*');
    }

    // 7. Verify /api/v1/sdk/remote-config, /api/v1/sdk/store, and /api/v1/sdk/config ALSO carry live branding
    const rcRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(rcRes.status, 200);
    const rcJson = (await rcRes.json()) as {
      app_name: string;
      branding: { app_name: string; theme_mode: string; logo_url: string };
    };
    assert.equal(rcJson.app_name, 'Candy Mind Match Live');
    assert.equal(rcJson.branding.theme_mode, 'dark');
    assert.equal(rcJson.branding.logo_url, sdkBranding.logo_url);

    const storeRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(storeRes.status, 200);
    const storeJson = (await storeRes.json()) as {
      app: { name: string; logo_url: string };
      branding: { theme_mode: string; home_image_url: string };
    };
    assert.equal(storeJson.app.name, 'Candy Mind Match Live');
    assert.equal(storeJson.app.logo_url, sdkBranding.logo_url);
    assert.equal(storeJson.branding.home_image_url, sdkBranding.home_image_url);

    const sdkConfigRes = await apiCall(env, 'GET', '/api/v1/sdk/config', {
      headers: {
        'X-App-Id': appAData.app.appUid,
        'X-API-Key': appAData.initialApiKey,
      },
    });
    assert.equal(sdkConfigRes.status, 200);
    const sdkConfigJson = (await sdkConfigRes.json()) as {
      app: { name: string; logo_url: string };
      branding: { theme_mode: string; splash_image_url: string };
    };
    assert.equal(sdkConfigJson.app.name, 'Candy Mind Match Live');
    assert.equal(sdkConfigJson.app.logo_url, sdkBranding.logo_url);
    assert.equal(sdkConfigJson.branding.splash_image_url, sdkBranding.splash_image_url);

    // 8. Switch theme mode to 'light' and verify immediate live update + App B remains untouched
    const lightRes = await apiCall(env, 'PATCH', `/api/apps/${appAData.app.id}/branding`, {
      cookie,
      body: {
        theme_mode: 'light',
        background_color: '#ffffff',
        text_color: '#0f172a',
      },
    });
    assert.equal(lightRes.status, 200);

    const sdkLightRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/branding?package_name=com.cyberking.candymindmatch'
    );
    const sdkLight = (await sdkLightRes.json()) as {
      theme_mode: string;
      colors: { background: string; text: string };
      revision: number;
    };
    assert.equal(sdkLight.theme_mode, 'light');
    assert.equal(sdkLight.colors.background, '#ffffff');
    assert.equal(sdkLight.revision, 3);

    const appBBrandingRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/branding?package_name=com.other.appstore'
    );
    assert.equal(appBBrandingRes.status, 200);
    const appBBranding = (await appBBrandingRes.json()) as {
      app_name: string;
      theme_mode: string;
      logo_url: string;
    };
    assert.equal(appBBranding.app_name, 'Other App Store');
    assert.equal(appBBranding.theme_mode, 'system');
    assert.equal(appBBranding.logo_url, '');

    // 9. Verify Admin App Backup + Restore preserves branding & app_name
    const backupRes = await apiCall(env, 'POST', '/api/database/backups', {
      cookie,
      body: { appId: appAData.app.id },
    });
    assert.equal(backupRes.status, 201);
    const backupJson = (await backupRes.json()) as { backup: { id: number } };

    await apiCall(env, 'PUT', `/api/apps/${appAData.app.id}/branding`, {
      cookie,
      body: { appName: 'Temporary Name', themeMode: 'dark' },
    });

    const restoreRes = await apiCall(
      env,
      'POST',
      `/api/database/backups/${backupJson.backup.id}/restore`,
      { cookie }
    );
    assert.equal(restoreRes.status, 200);

    const afterRestoreRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/branding?package_name=com.cyberking.candymindmatch'
    );
    const afterRestore = (await afterRestoreRes.json()) as {
      app_name: string;
      theme_mode: string;
      logo_url: string;
    };
    assert.equal(afterRestore.app_name, 'Candy Mind Match Live');
    assert.equal(afterRestore.theme_mode, 'light');
    assert.ok(afterRestore.logo_url.includes('/api/v1/sdk/media/'));
  } finally {
    close();
  }
});

test('appBranding supports #AARRGGBB colors, headline/subheadline/badge_text, data wrapper, and rejects insecure http:// URLs', async () => {
  assert.equal(sanitizeHexColor('#CC1E1B4B', '#000000'), '#cc1e1b4b');

  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    const cookie = extractCookieValue(setupRes);

    const createApp = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
      },
    });
    const { app } = (await createApp.json()) as { app: { id: number } };

    // Reject insecure http:// URL with 400
    const badBrand = await apiCall(env, 'PUT', `/api/apps/${app.id}/branding`, {
      cookie,
      body: {
        privacyPolicyUrl: 'http://insecure.example.com/privacy',
      },
    });
    assert.equal(badBrand.status, 400);

    // Save #AARRGGBB + headline/subheadline/badgeText
    const okBrand = await apiCall(env, 'PUT', `/api/apps/${app.id}/branding`, {
      cookie,
      body: {
        appName: 'Candy Mind Match',
        headline: 'Sweet Rewards Season',
        subheadline: 'Match 3 candies to unlock coins',
        badgeText: 'SEASON 2',
        primaryColor: '#FFEC4899',
        accentColor: '#CC10B981',
      },
    });
    assert.equal(okBrand.status, 200);

    const sdkRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/branding?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(sdkRes.status, 200);
    const sdkJson = (await sdkRes.json()) as {
      headline: string;
      subheadline: string;
      badge_text: string;
      primary_color: string;
      accent_color: string;
      primary_color_hex: string;
      accent_color_hex: string;
      data: { headline: string; badge_text: string; primary_color: string };
    };
    assert.equal(sdkJson.headline, 'Sweet Rewards Season');
    assert.equal(sdkJson.subheadline, 'Match 3 candies to unlock coins');
    assert.equal(sdkJson.badge_text, 'SEASON 2');
    assert.equal(sdkJson.primary_color, '#ffec4899');
    assert.equal(sdkJson.accent_color, '#cc10b981');
    assert.equal(sdkJson.primary_color_hex, '#ffec4899');
    assert.equal(sdkJson.data.headline, 'Sweet Rewards Season');
    assert.equal(sdkJson.data.badge_text, 'SEASON 2');
    assert.equal(sdkJson.data.primary_color, '#ffec4899');
  } finally {
    close();
  }
});
