-- Aegis Enterprise Console — Candy Mind Match Production Sync Migration (No Schema Table Changes)
-- Syncs com.cyberking.candymindmatch (v1.2.0, versionCode 11) to pub-7063091077618207,
-- enables production ad placement flags, sets Play Store URL, and disables unsafe force_update.

-- 1. Normalize malformed/null settings_json and ensure nested JSON objects exist
UPDATE connected_apps
SET settings_json = CASE
  WHEN json_valid(settings_json) AND json_type(settings_json) = 'object' THEN settings_json
  ELSE '{}'
END
WHERE lower(trim(package_name)) = 'com.cyberking.candymindmatch'
   OR lower(trim(package_or_domain)) = 'com.cyberking.candymindmatch';

UPDATE connected_apps
SET settings_json = json_set(
  settings_json,
  '$.adControls',
  CASE
    WHEN json_type(settings_json, '$.adControls') = 'object' THEN json_extract(settings_json, '$.adControls')
    ELSE json('{}')
  END,
  '$.linksConfig',
  CASE
    WHEN json_type(settings_json, '$.linksConfig') = 'object' THEN json_extract(settings_json, '$.linksConfig')
    ELSE json('{}')
  END,
  '$.versionGate',
  CASE
    WHEN json_type(settings_json, '$.versionGate') = 'object' THEN json_extract(settings_json, '$.versionGate')
    ELSE json('{}')
  END,
  '$.branding',
  CASE
    WHEN json_type(settings_json, '$.branding') = 'object' THEN json_extract(settings_json, '$.branding')
    ELSE json('{}')
  END
)
WHERE lower(trim(package_name)) = 'com.cyberking.candymindmatch'
   OR lower(trim(package_or_domain)) = 'com.cyberking.candymindmatch';

-- 2. Sync connected_apps columns and nested settings_json for Candy Mind Match
UPDATE connected_apps
SET
  package_name = 'com.cyberking.candymindmatch',
  current_version = '1.2.0',
  min_supported_version = '1.2.0',
  force_update = 0,
  ads_enabled = 1,
  admob_app_id = 'ca-app-pub-7063091077618207~5069274987',
  backend_namespace = CASE
    WHEN trim(backend_namespace) = '' THEN 'ns_atlas_android_app_a252cf'
    ELSE backend_namespace
  END,
  settings_json = json_set(
    settings_json,
    '$.versionCode', 11,
    '$.adControls.ads_enabled', json('true'),
    '$.adControls.use_test_ads', json('false'),
    '$.adControls.banner_ads_enabled', json('true'),
    '$.adControls.interstitial_ads_enabled', json('true'),
    '$.adControls.show_banner_on_home', json('true'),
    '$.adControls.show_banner_on_map', json('true'),
    '$.adControls.show_banner_on_game', json('true'),
    '$.adControls.admob_app_id', 'ca-app-pub-7063091077618207~5069274987',
    '$.adControls.banner_ad_unit_id', 'ca-app-pub-7063091077618207/1182321667',
    '$.adControls.interstitial_ad_unit_id', 'ca-app-pub-7063091077618207/2422930347',
    '$.adControls.rewarded_ad_unit_id',
    CASE
      WHEN COALESCE(json_extract(settings_json, '$.adControls.rewarded_ad_unit_id'), '') LIKE 'ca-app-pub-%'
       AND COALESCE(json_extract(settings_json, '$.adControls.rewarded_ad_unit_id'), '') NOT LIKE 'ca-app-pub-7063091077618207/%'
      THEN ''
      ELSE COALESCE(json_extract(settings_json, '$.adControls.rewarded_ad_unit_id'), '')
    END,
    '$.linksConfig.play_store_url', 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
    '$.versionGate.storeUrl', 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
    '$.versionGate.min_supported_version_code', 11,
    '$.branding.playStoreUrl', 'https://play.google.com/store/apps/details?id=com.cyberking.candymindmatch',
    '$.firebaseProjectId',
    CASE
      WHEN COALESCE(json_extract(settings_json, '$.firebaseProjectId'), '') = '' THEN 'psychic-advantage-nsmzh'
      ELSE json_extract(settings_json, '$.firebaseProjectId')
    END,
    '$.firebaseAppId',
    CASE
      WHEN COALESCE(json_extract(settings_json, '$.firebaseAppId'), '') = '' THEN '1:663704095886:android:51917d3b7fb6839b798ddf'
      ELSE json_extract(settings_json, '$.firebaseAppId')
    END,
    '$.firebaseProjectNumber',
    CASE
      WHEN COALESCE(json_extract(settings_json, '$.firebaseProjectNumber'), '') = '' THEN '663704095886'
      ELSE json_extract(settings_json, '$.firebaseProjectNumber')
    END
  ),
  updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE lower(trim(package_name)) = 'com.cyberking.candymindmatch'
   OR lower(trim(package_or_domain)) = 'com.cyberking.candymindmatch';

-- 3. Remove any stale AdMob IDs or legacy ad flags from app_remote_configs.flags_json
UPDATE app_remote_configs
SET
  package_name = 'com.cyberking.candymindmatch',
  flags_json = CASE
    WHEN json_valid(flags_json) AND json_type(flags_json) = 'object' THEN
      json_remove(
        flags_json,
        '$.admob_app_id',
        '$.banner_ad_unit_id',
        '$.interstitial_ad_unit_id',
        '$.rewarded_ad_unit_id',
        '$.use_test_ads',
        '$.ads_enabled',
        '$.banner_ads_enabled',
        '$.interstitial_ads_enabled',
        '$.show_banner_on_home',
        '$.show_banner_on_map',
        '$.show_banner_on_game'
      )
    ELSE '{}'
  END,
  updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE app_id IN (
  SELECT id FROM connected_apps
  WHERE lower(trim(package_name)) = 'com.cyberking.candymindmatch'
     OR lower(trim(package_or_domain)) = 'com.cyberking.candymindmatch'
);

-- 4. Disable legacy force_update on existing Candy Mind Match releases so users are never trapped
UPDATE app_releases
SET force_update = 0
WHERE force_update != 0
  AND app_id IN (
    SELECT id FROM connected_apps
    WHERE lower(trim(package_name)) = 'com.cyberking.candymindmatch'
       OR lower(trim(package_or_domain)) = 'com.cyberking.candymindmatch'
  );

-- 5. Sync ad_configs rows for Candy Mind Match to pub-7063091077618207
UPDATE ad_configs
SET
  admob_unit_id = CASE
    WHEN lower(trim(ad_format)) = 'banner' THEN 'ca-app-pub-7063091077618207/1182321667'
    WHEN lower(trim(ad_format)) = 'interstitial' THEN 'ca-app-pub-7063091077618207/2422930347'
    WHEN admob_unit_id LIKE 'ca-app-pub-%' AND admob_unit_id NOT LIKE 'ca-app-pub-7063091077618207/%' THEN ''
    ELSE admob_unit_id
  END,
  is_enabled = CASE
    WHEN lower(trim(ad_format)) IN ('banner', 'interstitial') THEN 1
    ELSE is_enabled
  END,
  updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE app_id IN (
  SELECT id FROM connected_apps
  WHERE lower(trim(package_name)) = 'com.cyberking.candymindmatch'
     OR lower(trim(package_or_domain)) = 'com.cyberking.candymindmatch'
);
