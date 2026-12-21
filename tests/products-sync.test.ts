import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalD1Database } from '../src/db/local-d1.ts';
import {
  buildSdkMediaPath,
  computeProductDiscountPercent,
  formatProductForAdmin,
  formatProductForSdk,
  isProductVisibleToSdk,
  normalizeCurrency,
  normalizeItemType,
  normalizeProductStatus,
  parseBonusMoves,
  parseOfferDurationHours,
  parseProductStock,
  parseScoreSurge,
  resolveAbsoluteMediaUrl,
  resolveOfferMetadataPatch,
  resolveProductPricingInput,
  sanitizeGalleryUrls,
  sanitizeProductImageUrl,
  sanitizeProductMetadata,
  sanitizeProductSlug,
  sanitizeProductUid,
} from '../src/lib/products.ts';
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

// 1x1 transparent PNG base64
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test('products pure helpers validate pricing, stock, URLs, metadata, and SDK serialization', () => {
  assert.equal(normalizeItemType('PACKAGE'), 'package');
  assert.equal(normalizeItemType('unknown_type'), 'product');
  assert.equal(normalizeProductStatus('active'), 'published');
  assert.equal(normalizeProductStatus('hidden'), 'unpublished');
  assert.equal(normalizeCurrency(' inr '), 'INR');
  assert.equal(normalizeCurrency('12'), 'USD');

  const pricing = resolveProductPricingInput({ price: 99.99, offerPrice: 74.99 });
  assert.equal(pricing.error, undefined);
  assert.equal(pricing.priceCents, 9999);
  assert.equal(pricing.offerPriceCents, 7499);
  assert.equal(computeProductDiscountPercent(9999, 7499), 25);

  const badPricing = resolveProductPricingInput({ price: 50, offerPrice: 75 });
  assert.ok(badPricing.error);

  assert.equal(parseProductStock(null), null);
  assert.equal(parseProductStock(''), null);
  assert.equal(parseProductStock(0), 0);
  assert.equal(parseProductStock('15'), 15);

  assert.equal(sanitizeProductUid(' Starter Pack 01! ', 'Fallback'), 'Starter_Pack_01');
  assert.equal(sanitizeProductSlug('', 'Mega Coin Pack!'), 'mega-coin-pack');

  assert.equal(sanitizeProductImageUrl('javascript:alert(1)'), '');
  assert.equal(
    sanitizeProductImageUrl('https://cdn.example.com/item.png'),
    'https://cdn.example.com/item.png'
  );
  assert.equal(
    sanitizeProductImageUrl('/api/v1/sdk/media/12/item.png'),
    '/api/v1/sdk/media/12/item.png'
  );
  assert.equal(
    sanitizeProductImageUrl('http://localhost:3000/api/v1/sdk/media/12/item.png'),
    '/api/v1/sdk/media/12/item.png'
  );
  assert.equal(
    resolveAbsoluteMediaUrl('/api/v1/sdk/media/12/item.png', 'https://panel.example.com'),
    'https://panel.example.com/api/v1/sdk/media/12/item.png'
  );
  assert.equal(
    resolveAbsoluteMediaUrl('http://localhost:3000/api/v1/sdk/media/12/item.png', 'https://panel.example.com'),
    'https://panel.example.com/api/v1/sdk/media/12/item.png'
  );
  assert.equal(
    resolveAbsoluteMediaUrl('https://cdn.example.com/item.png', 'https://panel.example.com'),
    'https://cdn.example.com/item.png'
  );

  const gallery = sanitizeGalleryUrls([
    'https://cdn.example.com/1.png',
    'javascript:evil()',
    '/api/v1/sdk/media/5/2.png',
  ]);
  assert.deepEqual(gallery, ['https://cdn.example.com/1.png', '/api/v1/sdk/media/5/2.png']);

  const meta = sanitizeProductMetadata('{"coins":500,"__proto__":"evil"}');
  assert.equal(meta.error, undefined);
  assert.equal(meta.value.coins, 500);
  assert.equal(Object.prototype.hasOwnProperty.call(meta.value, '__proto__'), false);

  assert.equal(isProductVisibleToSdk('published', null), true);
  assert.equal(isProductVisibleToSdk('draft', null), false);
  assert.equal(isProductVisibleToSdk('unpublished', null), false);
  assert.equal(isProductVisibleToSdk('published', new Date()), false);

  const formattedSdk = formatProductForSdk(
    {
      id: 7,
      appId: 1,
      packageName: 'com.cyberking.candymindmatch',
      productUid: 'pack_1000',
      slug: 'pack-1000',
      itemType: 'package',
      name: '1000 Coins Pack',
      description: 'Best starter offer',
      category: 'bundles',
      priceCents: 10000,
      offerPriceCents: 6000,
      offerLabel: 'HOT DEAL',
      currency: 'USD',
      stock: 10,
      status: 'published',
      imageUrl: buildSdkMediaPath(9, 'coins.png'),
      imageFileId: 9,
      galleryUrls: [],
      isFeatured: true,
      sortOrder: 1,
      metadata: { coins: 1000 },
      publishedAt: new Date('2026-01-01T00:00:00.000Z'),
      deletedAt: null,
      createdBy: 1,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    'https://admin.example.com'
  );
  assert.equal(formattedSdk.price, 100);
  assert.equal(formattedSdk.offer_price, 60);
  assert.equal(formattedSdk.effective_price, 60);
  assert.equal(formattedSdk.discount_percent, 40);
  assert.equal(
    formattedSdk.image_url,
    'https://admin.example.com/api/v1/sdk/media/9/coins.png'
  );

  const formattedAdmin = formatProductForAdmin(
    {
      id: 7,
      appId: 1,
      packageName: 'com.cyberking.candymindmatch',
      productUid: 'pack_1000',
      slug: 'pack-1000',
      itemType: 'package',
      name: '1000 Coins Pack',
      description: '',
      category: 'bundles',
      priceCents: 10000,
      offerPriceCents: null,
      offerLabel: '',
      currency: 'USD',
      stock: null,
      status: 'draft',
      imageUrl: '',
      imageFileId: null,
      galleryUrls: [],
      isFeatured: false,
      sortOrder: 0,
      metadata: {},
      publishedAt: null,
      deletedAt: null,
      createdBy: 1,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    'https://admin.example.com'
  );
  assert.equal(formattedAdmin.inStock, true);
  assert.equal(formattedAdmin.productUid, 'pack_1000');
});

test('End-to-End Product Lifecycle, Public CORS Image Media, CMS Content Sync & Strict Multi-App Isolation', async () => {
  const { env, close } = createTestEnv();
  try {
    // 1. Setup Super Admin
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    // 2. Register two independent apps: App A & App B
    const appARes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
        version_name: '2.0.0',
        version_code: 20,
      },
    });
    assert.equal(appARes.status, 201);
    const appAData = (await appARes.json()) as {
      app: { id: number; appUid: string; packageName: string };
      initialApiKey: string;
    };
    const appAId = appAData.app.id;

    const appBRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Alpha Storefront',
        package_name: 'com.alpha.storefront',
        platform: 'website',
        version_name: '1.0.0',
      },
    });
    assert.equal(appBRes.status, 201);
    const appBData = (await appBRes.json()) as {
      app: { id: number; appUid: string; packageName: string };
      initialApiKey: string;
    };
    const appBId = appBData.app.id;

    // 3. Upload a real PNG image for App A with isPublic=true and a private asset with isPublic=false
    const pubUploadRes = await apiCall(env, 'POST', '/api/files/upload', {
      cookie,
      body: {
        appId: appAId,
        filename: 'mega-bundle.png',
        mimeType: 'image/png',
        base64Data: SAMPLE_PNG_DATA_URL,
        isPublic: true,
      },
    });
    assert.equal(pubUploadRes.status, 201);
    const pubUploadJson = (await pubUploadRes.json()) as {
      file: { id: number; isPublic: boolean; url: string; sdkMediaUrl: string; absoluteUrl: string };
    };
    assert.equal(pubUploadJson.file.isPublic, true);
    assert.ok(pubUploadJson.file.url.startsWith('/api/v1/sdk/media/'));

    const privUploadRes = await apiCall(env, 'POST', '/api/files/upload', {
      cookie,
      body: {
        appId: appAId,
        filename: 'internal-doc.png',
        mimeType: 'image/png',
        base64Data: SAMPLE_PNG_DATA_URL,
        isPublic: false,
      },
    });
    assert.equal(privUploadRes.status, 201);
    const privUploadJson = (await privUploadRes.json()) as {
      file: { id: number; isPublic: boolean; url: string };
    };
    assert.equal(privUploadJson.file.isPublic, false);

    // Public media serving over CORS without cookies returns PNG bytes
    const publicMediaRes = await apiCall(env, 'GET', pubUploadJson.file.url, {
      headers: { origin: 'https://mobile-client.example' },
    });
    assert.equal(publicMediaRes.status, 200);
    assert.equal(publicMediaRes.headers.get('content-type'), 'image/png');
    assert.equal(publicMediaRes.headers.get('access-control-allow-origin'), '*');
    assert.ok((publicMediaRes.headers.get('content-disposition') || '').includes('inline'));
    const pngBytes = new Uint8Array(await publicMediaRes.arrayBuffer());
    assert.equal(pngBytes[0], 0x89); // PNG magic byte
    assert.equal(pngBytes[1], 0x50);

    // Private media blocks unauthenticated requests (403) and App B's key (403), but allows App A's key (200)
    const privAnonRes = await apiCall(env, 'GET', privUploadJson.file.url);
    assert.equal(privAnonRes.status, 403);

    const privWrongKeyRes = await apiCall(env, 'GET', privUploadJson.file.url, {
      headers: { 'x-app-id': appBData.app.appUid, 'x-api-key': appBData.initialApiKey },
    });
    assert.equal(privWrongKeyRes.status, 403);

    const privRightKeyRes = await apiCall(env, 'GET', privUploadJson.file.url, {
      headers: { 'x-app-id': appAData.app.appUid, 'x-api-key': appAData.initialApiKey },
    });
    assert.equal(privRightKeyRes.status, 200);

    // Cross-app isolation check: App B cannot attach App A's imageFileId to its product
    const crossAppFileAttach = await apiCall(env, 'POST', `/api/apps/${appBId}/products`, {
      cookie,
      body: {
        name: 'Hijack Item',
        price: 10,
        imageFileId: pubUploadJson.file.id,
      },
    });
    assert.equal(crossAppFileAttach.status, 403);

    // 4. Create product as DRAFT on App A (attaching imageFileId + pricing + metadata + stock)
    const createDraftRes = await apiCall(env, 'POST', `/api/apps/${appAId}/products`, {
      cookie,
      body: {
        name: 'Holiday Mega Booster Pack',
        productUid: 'booster_holiday_2026',
        itemType: 'package',
        category: 'bundles',
        description: '5000 gems + ad-free weekend',
        price: 100,
        offerPrice: 75,
        offerLabel: '25% LAUNCH SALE',
        currency: 'USD',
        stock: 25,
        status: 'draft',
        isFeatured: true,
        imageFileId: pubUploadJson.file.id,
        metadata: { coins: 5000, vip_days: 3 },
      },
    });
    assert.equal(createDraftRes.status, 201);
    const createdProduct = (
      (await createDraftRes.json()) as {
        product: { id: number; status: string; imageUrl: string; discountPercent: number };
      }
    ).product;
    assert.equal(createdProduct.status, 'draft');
    assert.equal(createdProduct.discountPercent, 25);
    assert.ok(createdProduct.imageUrl.includes('/api/v1/sdk/media/'));

    // Connected App SDK feed MUST NOT return draft items
    const sdkBeforePublish = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(sdkBeforePublish.status, 200);
    assert.equal(
      sdkBeforePublish.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0'
    );
    const sdkBeforeJson = (await sdkBeforePublish.json()) as {
      count: number;
      products: unknown[];
    };
    assert.equal(sdkBeforeJson.count, 0);
    assert.equal(sdkBeforeJson.products.length, 0);

    // 5. Publish product -> immediately live on SDK endpoints
    const pubRes = await apiCall(
      env,
      'POST',
      `/api/apps/${appAId}/products/${createdProduct.id}/publish`,
      { cookie, body: {} }
    );
    assert.equal(pubRes.status, 200);

    const sdkAfterPublish = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(sdkAfterPublish.status, 200);
    const sdkAfterJson = (await sdkAfterPublish.json()) as {
      count: number;
      products: Array<{
        id: number;
        product_id: string;
        name: string;
        price: number;
        offer_price: number | null;
        effective_price: number;
        discount_percent: number;
        stock: number | null;
        image_url: string;
        metadata: { coins?: number; vip_days?: number };
      }>;
    };
    assert.equal(sdkAfterJson.count, 1);
    const liveItem = sdkAfterJson.products[0];
    assert.equal(liveItem.product_id, 'booster_holiday_2026');
    assert.equal(liveItem.name, 'Holiday Mega Booster Pack');
    assert.equal(liveItem.price, 100);
    assert.equal(liveItem.offer_price, 75);
    assert.equal(liveItem.effective_price, 75);
    assert.equal(liveItem.discount_percent, 25);
    assert.equal(liveItem.stock, 25);
    assert.equal(liveItem.metadata.coins, 5000);
    assert.ok(liveItem.image_url.startsWith('http://localhost:3000/api/v1/sdk/media/'));

    // Fetch single product by SKU & by slug
    const singleBySku = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products/booster_holiday_2026?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(singleBySku.status, 200);

    // Strict Multi-App Isolation: App B sees 0 products and gets 404 on App A's product
    const appBProducts = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products?package_name=com.alpha.storefront'
    );
    assert.equal(appBProducts.status, 200);
    const appBJson = (await appBProducts.json()) as { count: number };
    assert.equal(appBJson.count, 0);

    const appBGetSingle = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products/booster_holiday_2026?package_name=com.alpha.storefront'
    );
    assert.equal(appBGetSingle.status, 404);

    // 6. Edit product in Admin Panel -> updated fields sync immediately
    const patchRes = await apiCall(
      env,
      'PATCH',
      `/api/apps/${appAId}/products/${createdProduct.id}`,
      {
        cookie,
        body: {
          name: 'Holiday Ultra Booster v2',
          price: 80,
          offerPrice: 40,
          stock: 10,
        },
      }
    );
    assert.equal(patchRes.status, 200);

    const storeRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(storeRes.status, 200);
    const storeJson = (await storeRes.json()) as {
      count: number;
      products: Array<{ name: string; price: number; offer_price: number; effective_price: number; discount_percent: number; stock: number }>;
      offers: Array<{ name: string }>;
      packages: Array<{ name: string }>;
    };
    assert.equal(storeJson.count, 1);
    assert.equal(storeJson.products[0].name, 'Holiday Ultra Booster v2');
    assert.equal(storeJson.products[0].price, 80);
    assert.equal(storeJson.products[0].offer_price, 40);
    assert.equal(storeJson.products[0].discount_percent, 50);
    assert.equal(storeJson.products[0].stock, 10);
    assert.equal(storeJson.offers.length, 1);
    assert.equal(storeJson.packages.length, 1);

    // 7. CMS Content sync scoped per app
    const cmsDraftRes = await apiCall(env, 'POST', '/api/content', {
      cookie,
      body: {
        appId: appAId,
        title: 'Internal Draft Guide',
        body: 'Draft text',
        status: 'draft',
      },
    });
    assert.equal(cmsDraftRes.status, 201);

    const cmsPubRes = await apiCall(env, 'POST', '/api/content', {
      cookie,
      body: {
        appId: appAId,
        title: 'Season 2 Patch Notes',
        body: 'Published patch notes for Candy Mind Match.',
        status: 'published',
      },
    });
    assert.equal(cmsPubRes.status, 201);

    const sdkContentA = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/content?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(sdkContentA.status, 200);
    const contentAJson = (await sdkContentA.json()) as {
      count: number;
      items: Array<{ title: string }>;
    };
    assert.equal(contentAJson.count, 1);
    assert.equal(contentAJson.items[0].title, 'Season 2 Patch Notes');

    const sdkContentB = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/content?package_name=com.alpha.storefront'
    );
    const contentBJson = (await sdkContentB.json()) as { count: number };
    assert.equal(contentBJson.count, 0);

    // 8. Unpublish hides product from SDK
    const unpubRes = await apiCall(
      env,
      'POST',
      `/api/apps/${appAId}/products/${createdProduct.id}/unpublish`,
      { cookie, body: {} }
    );
    assert.equal(unpubRes.status, 200);

    const sdkAfterUnpublish = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(((await sdkAfterUnpublish.json()) as { count: number }).count, 0);

    // 9. Re-publish, create per-app backup, soft-delete (hides from SDK), restore backup
    await apiCall(env, 'POST', `/api/apps/${appAId}/products/${createdProduct.id}/publish`, {
      cookie,
      body: {},
    });

    const backupRes = await apiCall(env, 'POST', '/api/database/backups', {
      cookie,
      body: { appId: appAId },
    });
    assert.equal(backupRes.status, 201);
    const backupJson = (await backupRes.json()) as { backup: { id: number } };

    const deleteRes = await apiCall(
      env,
      'DELETE',
      `/api/apps/${appAId}/products/${createdProduct.id}`,
      { cookie }
    );
    assert.equal(deleteRes.status, 200);

    const sdkAfterDelete = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(((await sdkAfterDelete.json()) as { count: number }).count, 0);

    const restoreRes = await apiCall(
      env,
      'POST',
      `/api/database/backups/${backupJson.backup.id}/restore`,
      { cookie, body: { mode: 'replace' } }
    );
    assert.equal(restoreRes.status, 200);

    const sdkAfterRestore = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(((await sdkAfterRestore.json()) as { count: number }).count, 1);

    // 10. require_sdk_key & disconnected status enforcement on storefront SDK
    const requireKeyRes = await apiCall(env, 'PUT', `/api/apps/${appAId}/remote-config`, {
      cookie,
      body: { require_sdk_key: true },
    });
    assert.equal(requireKeyRes.status, 200);

    const noKeyRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(noKeyRes.status, 401);

    const withKeyRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products?package_name=com.cyberking.candymindmatch',
      { headers: { 'x-api-key': appAData.initialApiKey } }
    );
    assert.equal(withKeyRes.status, 200);

    const disconnectRes = await apiCall(env, 'PATCH', `/api/apps/${appAId}`, {
      cookie,
      body: { status: 'disconnected' },
    });
    assert.equal(disconnectRes.status, 200);

    const whileDisconnectedRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/products?package_name=com.cyberking.candymindmatch',
      { headers: { 'x-api-key': appAData.initialApiKey } }
    );
    assert.equal(whileDisconnectedRes.status, 403);
    const disJson = (await whileDisconnectedRes.json()) as { code?: string };
    assert.equal(disJson.code, 'APP_DISCONNECTED');

    // 11. Workspace endpoint returns products and updated counts
    const wsRes = await apiCall(env, 'GET', `/api/apps/${appAId}/workspace`, { cookie });
    assert.equal(wsRes.status, 200);
    const wsJson = (await wsRes.json()) as {
      stats: { productsCount: number; publishedProductsCount: number };
      products: Array<{ name: string }>;
      integrationSnippets: { website: string; android: string; unity: string };
    };
    assert.equal(wsJson.stats.productsCount, 1);
    assert.equal(wsJson.stats.publishedProductsCount, 1);
    assert.equal(wsJson.products[0].name, 'Holiday Ultra Booster v2');
    assert.ok(wsJson.integrationSnippets.website.includes('/api/v1/sdk/products'));
    assert.ok(wsJson.integrationSnippets.android.includes('/api/v1/sdk/products'));
    assert.ok(
      wsJson.integrationSnippets.unity.includes('/api/v1/sdk') &&
        wsJson.integrationSnippets.unity.includes('products?package_name')
    );
  } finally {
    close();
  }
});

test('/api/v1/sdk/store ignores rolled-back releases, includes global flags, and re-anchors localhost media URLs', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    const appRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
        version_name: '1.1.0',
        version_code: 11,
      },
    });
    assert.equal(appRes.status, 201);
    const { app } = (await appRes.json()) as { app: { id: number } };

    // Global feature flag (appId: null) + active release 1.2.0 + rolled-back release 9.9.9
    const globalFlagRes = await apiCall(env, 'POST', '/api/app/flags', {
      cookie,
      body: { key: 'global_store_sale', name: 'Global Store Sale', isEnabled: true },
    });
    assert.equal(globalFlagRes.status, 201);

    const relActiveRes = await apiCall(env, 'POST', '/api/app/releases', {
      cookie,
      body: {
        appId: app.id,
        version: '1.2.0',
        versionCode: 12,
        minSupportedVersion: '1.1.0',
        platform: 'android',
      },
    });
    assert.equal(relActiveRes.status, 201);

    const relRolledRes = await apiCall(env, 'POST', '/api/app/releases', {
      cookie,
      body: {
        appId: app.id,
        version: '9.9.9',
        versionCode: 99,
        minSupportedVersion: '9.0.0',
        platform: 'android',
      },
    });
    assert.equal(relRolledRes.status, 201);
    const { release: badRelease } = (await relRolledRes.json()) as { release: { id: number } };

    const rollbackRes = await apiCall(env, 'PATCH', `/api/app/releases/${badRelease.id}`, {
      cookie,
      body: { status: 'rolled_back' },
    });
    assert.equal(rollbackRes.status, 200);

    // Product saved with localhost origin should re-anchor cleanly when queried from workers.dev
    const prodRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: {
        name: 'Live Coin Chest',
        price: 4.99,
        status: 'published',
        image_url: 'http://localhost:3000/api/v1/sdk/media/77/coins.png',
      },
    });
    assert.equal(prodRes.status, 201);
    const prodJson = (await prodRes.json()) as { product: { imagePath: string } };
    assert.equal(prodJson.product.imagePath, '/api/v1/sdk/media/77/coins.png');

    const storeReq = new Request(
      'https://aegis-enterprise-console.deepakdeepakbamniya92.workers.dev/api/v1/sdk/store?package_name=com.cyberking.candymindmatch',
      { method: 'GET', headers: { host: 'aegis-enterprise-console.deepakdeepakbamniya92.workers.dev' } }
    );
    const storeRes = await handleApiRequest(storeReq, env);
    assert.equal(storeRes.status, 200);
    const storeJson = (await storeRes.json()) as {
      products: Array<{ image_url: string; image_path: string }>;
      remote_config: {
        flags: Record<string, unknown>;
        version_gate: { current_version: string };
      };
    };
    assert.equal(
      storeJson.products[0].image_url,
      'https://aegis-enterprise-console.deepakdeepakbamniya92.workers.dev/api/v1/sdk/media/77/coins.png'
    );
    assert.equal(storeJson.products[0].image_path, '/api/v1/sdk/media/77/coins.png');
    assert.equal(storeJson.remote_config.flags.global_store_sale, true);
    assert.equal(storeJson.remote_config.version_gate.current_version, '1.2.0');
  } finally {
    close();
  }
});

test('24-Hour Timed Offers: featured_offer_id, bonus_moves, score_surge, cta_label, expiration & timer restart on /api/v1/sdk/store', async () => {
  assert.equal(parseOfferDurationHours(24), 24);
  assert.equal(parseOfferDurationHours(9999), 8760);
  assert.equal(parseOfferDurationHours(-1), null);
  assert.equal(parseBonusMoves('5'), 5);
  assert.equal(parseScoreSurge('2.5'), 2.5);

  const nowMs = Date.parse('2026-06-01T12:00:00.000Z');
  const offerPatch = resolveOfferMetadataPatch({
    body: {
      cta_label: 'Claim 24h Boost',
      bonus_moves: 5,
      score_surge: 2,
      duration_hours: 24,
      reset_offer_timer: true,
    },
    baseMetadata: {},
    nextStatus: 'published',
    nowMs,
  });
  assert.equal(offerPatch.cta_label, 'Claim 24h Boost');
  assert.equal(offerPatch.bonus_moves, 5);
  assert.equal(offerPatch.score_surge, 2);
  assert.equal(offerPatch.duration_hours, 24);
  assert.equal(offerPatch.expires_at_ms, nowMs + 24 * 3_600_000);

  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    const appRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
        version_name: '1.1.0',
        version_code: 10,
      },
    });
    assert.equal(appRes.status, 201);
    const { app } = (await appRes.json()) as { app: { id: number } };

    // 1. Create & publish a 24h featured offer
    const offerRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: {
        name: '24h Sugar Rush Boost',
        item_type: 'offer',
        category: 'offers',
        description: 'Unlock 5 extra moves and 2x score surge for 24 hours.',
        price: 0,
        offer_label: '24H FLASH',
        cta_label: 'Claim 24h Boost',
        bonus_moves: 5,
        bonus_mixers: 2,
        score_surge: 2,
        duration_hours: 24,
        status: 'published',
        is_featured: true,
      },
    });
    assert.equal(offerRes.status, 201);
    const createdOffer = (await offerRes.json()) as { product: { id: number } };

    const storeRes1 = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(storeRes1.status, 200);
    assert.equal(
      storeRes1.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0'
    );
    const storeJson1 = (await storeRes1.json()) as {
      featured_offer_id: number | null;
      offers: Array<{
        id: number;
        title: string;
        description: string;
        badge: string;
        cta_label: string;
        bonus_moves: number | null;
        bonus_moves_boosters: number | null;
        bonus_mixers: number | null;
        score_surge: number | null;
        bonus_score_surges: number | null;
        duration_hours: number | null;
        expires_at: string | null;
        expires_at_ms: number | null;
        is_active: boolean;
        active: boolean;
      }>;
    };
    assert.equal(storeJson1.featured_offer_id, createdOffer.product.id);
    assert.equal(storeJson1.offers.length, 1);
    const o1 = storeJson1.offers[0];
    assert.equal(o1.id, createdOffer.product.id);
    assert.equal(o1.title, '24h Sugar Rush Boost');
    assert.equal(o1.badge, '24H FLASH');
    assert.equal(o1.cta_label, 'Claim 24h Boost');
    assert.equal(o1.bonus_moves, 5);
    assert.equal(o1.bonus_moves_boosters, 5);
    assert.equal(o1.bonus_mixers, 2);
    assert.equal(o1.score_surge, 2);
    assert.equal(o1.bonus_score_surges, 2);
    assert.equal(o1.duration_hours, 24);
    assert.ok(o1.expires_at);
    assert.ok((o1.expires_at_ms ?? 0) > Date.now());
    assert.equal(o1.is_active, true);
    assert.equal(o1.active, true);

    // 2. Simulate an expired offer -> is_active becomes false & featured_offer_id clears
    const expirePatch = await apiCall(
      env,
      'PATCH',
      `/api/apps/${app.id}/products/${createdOffer.product.id}`,
      {
        cookie,
        body: {
          expires_at: new Date(Date.now() - 60_000).toISOString(),
        },
      }
    );
    assert.equal(expirePatch.status, 200);

    const storeRes2 = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch'
    );
    const storeJson2 = (await storeRes2.json()) as {
      featured_offer_id: number | null;
      offers: Array<{ is_active: boolean; active: boolean }>;
    };
    assert.equal(storeJson2.offers[0].is_active, false);
    assert.equal(storeJson2.offers[0].active, false);
    assert.equal(storeJson2.featured_offer_id, null);

    // 3. Restart 24h timer via publish endpoint -> expires_at resets to future & is_active becomes true again
    const restartRes = await apiCall(
      env,
      'POST',
      `/api/apps/${app.id}/products/${createdOffer.product.id}/publish`,
      {
        cookie,
        body: { reset_offer_timer: true, duration_hours: 24 },
      }
    );
    assert.equal(restartRes.status, 200);

    const storeRes3 = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch'
    );
    const storeJson3 = (await storeRes3.json()) as {
      featured_offer_id: number | null;
      offers: Array<{ is_active: boolean; expires_at_ms: number | null }>;
    };
    assert.equal(storeJson3.offers[0].is_active, true);
    assert.equal(storeJson3.featured_offer_id, createdOffer.product.id);
    assert.ok((storeJson3.offers[0].expires_at_ms ?? 0) > Date.now() + 23 * 3_600_000);
  } finally {
    close();
  }
});

test('Store Feed Truth, Strict Metadata Validation, Per-User Claim-to-Expire & Daily Rewards Remote Control', async () => {
  const { env, close } = createTestEnv();
  try {
    const setupRes = await apiCall(env, 'POST', '/api/auth/setup', {
      body: { password: 'SuperPassword#2026' },
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractCookieValue(setupRes);

    const appRes = await apiCall(env, 'POST', '/api/apps', {
      cookie,
      body: {
        name: 'Candy Mind Match',
        package_name: 'com.cyberking.candymindmatch',
        platform: 'android',
        version_name: '1.2.0',
        version_code: 11,
      },
    });
    assert.equal(appRes.status, 201);
    const { app, initialApiKey } = (await appRes.json()) as {
      app: { id: number; appUid: string };
      initialApiKey: string;
    };

    // 1. Strict metadata validation rejects invalid JSON, typos, and conflicting cooldown/expiry
    const badJsonRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: { name: 'Bad JSON', item_type: 'offer', metadata: '{bad json' },
    });
    assert.equal(badJsonRes.status, 400);

    const typoKeyRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: {
        name: 'Typo Key Offer',
        item_type: 'offer',
        metadata: { cooldwon_hours: 6, bonus_coins: 100 },
      },
    });
    assert.equal(typoKeyRes.status, 400);
    const typoJson = (await typoKeyRes.json()) as { error: string };
    assert.ok(typoJson.error.includes('cooldown_hours'));

    const conflictCooldownRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: {
        name: 'Conflict Cooldown',
        item_type: 'offer',
        cooldown_seconds: 18000, // 5h
        metadata: { cooldown_hours: 24 },
      },
    });
    assert.equal(conflictCooldownRes.status, 400);

    const conflictExpiryRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: {
        name: 'Conflict Expiry',
        item_type: 'offer',
        duration_hours: 24,
        metadata: { unclaimed_duration_hours: 6 },
      },
    });
    assert.equal(conflictExpiryRes.status, 400);

    const conflictScheduleRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: {
        name: 'Conflict Window',
        item_type: 'offer',
        starts_at_ms: Date.now() + 3_600_000,
        expires_at_ms: Date.now() + 1_000,
      },
    });
    assert.equal(conflictScheduleRes.status, 400);

    const conflictHideRuleRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: {
        name: 'Conflict Hide Rule',
        item_type: 'offer',
        post_claim_hide: false,
        metadata: { on_claim: 'hide_permanently' },
      },
    });
    assert.equal(conflictHideRuleRes.status, 400);

    // 2. Valid canonical metadata offer saves cleanly & returns explicit lifecycle fields + server_time_ms
    const nowBeforeCreate = Date.now();
    const createOfferRes = await apiCall(env, 'POST', `/api/apps/${app.id}/products`, {
      cookie,
      body: {
        name: 'Sugar Surge 99x Pack',
        productUid: 'sugar_surge_99x',
        item_type: 'offer',
        offer_type: 'flash_offer',
        category: 'offers',
        price: 0,
        status: 'published',
        is_featured: true,
        max_claims: 1,
        post_claim_hide: true,
        cooldown_seconds: 21600,
        unclaimed_duration_hours: 24,
        rotation_delay_seconds: 3600,
        metadata: {
          on_claim: 'hide_and_cooldown',
          on_unclaimed_expiry: 'rotate_after_delay',
          booster_qty: 2,
          cooldown_hours: 6,
          unclaimed_duration_hours: 24,
          next_offer_delay_hours: 1,
          bonus_coins: 250,
          color_bomb: 1,
          crystal_smash: 1,
        },
      },
    });
    assert.equal(createOfferRes.status, 201);
    const createdOffer = ((await createOfferRes.json()) as { product: { id: number } }).product;

    // 3. Register User A & User B to obtain server-signed user_token
    const userARes = await apiCall(env, 'POST', '/api/v1/sdk/users/sync', {
      headers: { 'x-app-id': app.appUid, 'x-api-key': initialApiKey },
      body: { externalUserId: 'player_alice' },
    });
    assert.equal(userARes.status, 201);
    const userAToken = ((await userARes.json()) as { user_token: string }).user_token;
    assert.ok(userAToken.startsWith('aegis_ut_'));

    const userBRes = await apiCall(env, 'POST', '/api/v1/sdk/users/sync', {
      headers: { 'x-app-id': app.appUid, 'x-api-key': initialApiKey },
      body: { externalUserId: 'player_bob' },
    });
    assert.equal(userBRes.status, 201);
    const userBToken = ((await userBRes.json()) as { user_token: string }).user_token;

    // Anonymous store read returns server_time_ms, published_count=1, and full lifecycle fields
    const anonStoreRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(anonStoreRes.status, 200);
    const anonStore = (await anonStoreRes.json()) as {
      server_time_ms: number;
      published_count: number;
      count: number;
      featured_offer_id: number | null;
      offers: Array<{
        offer_type: string;
        max_claims: number;
        post_claim_hide: boolean;
        cooldown_seconds: number;
        unclaimed_duration_hours: number;
        rotation_delay_seconds: number;
        starts_at_ms: number;
        expires_at_ms: number;
        claimed_at_ms: number | null;
        next_offer_at_ms: number | null;
      }>;
      daily_rewards: {
        daily_bonus_enabled: boolean;
        '2x_ad_multiplier_enabled': boolean;
        tiers: Array<{ day: number }>;
      };
    };
    assert.ok(anonStore.server_time_ms >= nowBeforeCreate);
    assert.equal(anonStore.published_count, 1);
    assert.equal(anonStore.count, 1);
    assert.equal(anonStore.featured_offer_id, createdOffer.id);
    assert.equal(anonStore.offers[0].offer_type, 'flash_offer');
    assert.equal(anonStore.offers[0].max_claims, 1);
    assert.equal(anonStore.offers[0].post_claim_hide, true);
    assert.equal(anonStore.offers[0].cooldown_seconds, 21600);
    assert.equal(anonStore.offers[0].unclaimed_duration_hours, 24);
    assert.equal(anonStore.offers[0].rotation_delay_seconds, 3600);
    assert.ok(anonStore.offers[0].starts_at_ms > 0);
    assert.ok(anonStore.offers[0].expires_at_ms > anonStore.offers[0].starts_at_ms);
    assert.equal(anonStore.offers[0].claimed_at_ms, null);
    assert.equal(anonStore.offers[0].next_offer_at_ms, null);
    assert.equal(anonStore.daily_rewards.tiers.length, 7);

    // Passing user_id without matching token is rejected (401)
    const unauthUserStore = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch&user_id=player_alice'
    );
    assert.equal(unauthUserStore.status, 401);

    // Mismatched token (User A's token claiming to be User B) is rejected (401)
    const forgedClaim = await apiCall(
      env,
      'POST',
      `/api/v1/sdk/store/offers/${createdOffer.id}/claim`,
      {
        headers: {
          'x-app-id': app.appUid,
          'x-api-key': initialApiKey,
          'x-user-token': userAToken,
        },
        body: { user_id: 'player_bob' },
      }
    );
    assert.equal(forgedClaim.status, 401);

    // Authenticated claim for User A succeeds and sets claimed_at_ms + next_offer_at_ms
    const claimARes = await apiCall(
      env,
      'POST',
      `/api/v1/sdk/store/offers/${createdOffer.id}/claim`,
      {
        headers: {
          'x-app-id': app.appUid,
          'x-api-key': initialApiKey,
          'x-user-token': userAToken,
        },
        body: { user_id: 'player_alice' },
      }
    );
    assert.equal(claimARes.status, 200);
    const claimAJson = (await claimARes.json()) as {
      ok: boolean;
      claimed_at_ms: number;
      next_offer_at_ms: number;
      hidden: boolean;
    };
    assert.equal(claimAJson.ok, true);
    assert.equal(claimAJson.hidden, true);
    assert.ok(claimAJson.next_offer_at_ms > claimAJson.claimed_at_ms);

    // Duplicate claim during cooldown is rejected (409)
    const dupClaimA = await apiCall(
      env,
      'POST',
      `/api/v1/sdk/store/offers/${createdOffer.id}/claim`,
      {
        headers: {
          'x-app-id': app.appUid,
          'x-api-key': initialApiKey,
          'x-user-token': userAToken,
        },
        body: { user_id: 'player_alice' },
      }
    );
    assert.equal(dupClaimA.status, 409);

    // Store feed for User A immediately hides the claimed offer
    const storeA = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch&user_id=player_alice',
      { headers: { 'x-user-token': userAToken } }
    );
    assert.equal(storeA.status, 200);
    const storeAJson = (await storeA.json()) as {
      published_count: number;
      hidden_claimed_count: number;
      featured_offer_id: number | null;
      offers: unknown[];
      claimed_offers: Array<{ id: number; claimed_at_ms: number; next_offer_at_ms: number; hidden: boolean }>;
    };
    assert.equal(storeAJson.published_count, 1);
    assert.equal(storeAJson.hidden_claimed_count, 1);
    assert.equal(storeAJson.offers.length, 0);
    assert.equal(storeAJson.featured_offer_id, null);
    assert.equal(storeAJson.claimed_offers[0].id, createdOffer.id);
    assert.equal(storeAJson.claimed_offers[0].hidden, true);

    // Store feed for User B still shows the offer active & featured
    const storeB = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/store?package_name=com.cyberking.candymindmatch&user_id=player_bob',
      { headers: { 'x-user-token': userBToken } }
    );
    assert.equal(storeB.status, 200);
    const storeBJson = (await storeB.json()) as {
      hidden_claimed_count: number;
      featured_offer_id: number | null;
      offers: Array<{ id: number; is_active: boolean; claimed_at_ms: number | null }>;
    };
    assert.equal(storeBJson.hidden_claimed_count, 0);
    assert.equal(storeBJson.offers.length, 1);
    assert.equal(storeBJson.offers[0].is_active, true);
    assert.equal(storeBJson.offers[0].claimed_at_ms, null);
    assert.equal(storeBJson.featured_offer_id, createdOffer.id);

    // 4. Daily Rewards Remote Control validation & sync across /store and /remote-config
    const badDailyRes = await apiCall(env, 'PUT', `/api/apps/${app.id}/daily-rewards`, {
      cookie,
      body: {
        daily_bonus_enabled: true,
        '2x_ad_multiplier_enabled': true,
        reset_timezone: 'Not/A_Timezone',
        rollover_hour: 0,
        missed_streak_rule: 'reset_to_day_1',
      },
    });
    assert.equal(badDailyRes.status, 400);

    const goodDailyRes = await apiCall(env, 'PUT', `/api/apps/${app.id}/daily-rewards`, {
      cookie,
      body: {
        daily_bonus_enabled: true,
        '2x_ad_multiplier_enabled': false,
        reset_timezone: 'Asia/Kolkata',
        rollover_hour: 4,
        missed_streak_rule: 'grace_1_day',
        tiers: [
          { day: 1, label: 'Day 1', coins: 120, boosters: 0, mixers: 0 },
          { day: 2, label: 'Day 2', coins: 180, boosters: 1, mixers: 0 },
          { day: 3, label: 'Day 3', coins: 240, boosters: 1, mixers: 1 },
          { day: 4, label: 'Day 4', coins: 300, boosters: 2, mixers: 1 },
          { day: 5, label: 'Day 5', coins: 400, boosters: 2, mixers: 2 },
          { day: 6, label: 'Day 6', coins: 600, boosters: 3, mixers: 2 },
          { day: 7, label: 'Day 7 Mega', coins: 1500, boosters: 5, mixers: 3 },
        ],
      },
    });
    assert.equal(goodDailyRes.status, 200);

    const rcRes = await apiCall(
      env,
      'GET',
      '/api/v1/sdk/remote-config?package_name=com.cyberking.candymindmatch'
    );
    assert.equal(rcRes.status, 200);
    const rcJson = (await rcRes.json()) as {
      daily_rewards: {
        daily_bonus_enabled: boolean;
        '2x_ad_multiplier_enabled': boolean;
        reset_timezone: string;
        rollover_hour: number;
        missed_streak_rule: string;
        tiers: Array<{ day: number; coins: number }>;
      };
    };
    assert.equal(rcJson.daily_rewards.daily_bonus_enabled, true);
    assert.equal(rcJson.daily_rewards['2x_ad_multiplier_enabled'], false);
    assert.equal(rcJson.daily_rewards.reset_timezone, 'Asia/Kolkata');
    assert.equal(rcJson.daily_rewards.rollover_hour, 4);
    assert.equal(rcJson.daily_rewards.missed_streak_rule, 'grace_1_day');
    assert.equal(rcJson.daily_rewards.tiers[6].coins, 1500);
  } finally {
    close();
  }
});


