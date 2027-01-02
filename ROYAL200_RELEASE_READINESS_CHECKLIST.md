# Royal 200 — Release Readiness Checklist & Physical-Device Test Plan

**Date:** 2027-01-02  
**Game:** Candy Mind Match — Royal 200 (`com.cyberking.candymindmatch`)  
**Current Reported Version:** `v2.1.0-royal-200` (`versionCode: 15`)  
**Next Release Requirement (if Android code changes):** **`versionCode > 15`** (do NOT change `versionCode` or signing config until ready to build the release AAB)

---

## 1. Consolidated Status Overview

### VERIFIED (in this workspace)
- Admin Panel local build (`compile_applet`): **PASS**
- TypeScript & ESLint (`lint_applet`): **PASS**
- Admin Panel automated unit & Worker integration suite (`npm test`): **72/72 PASS**
- Cloudflare Worker bundle dry-run (`npx wrangler deploy --dry-run`): **PASS** (`2428.13 KiB / gzip: 400.55 KiB`; bindings `env.DB`, `env.ASSETS`)
- SDK CORS allows `X-User-Token` (`src/worker/http.ts:140`)
- `Bearer aegis_ut_...` distinguished from API keys across push register, push system, and heartbeat routes
- `GET /api/v1/sdk/inbox` accepts `config:read`-only API key; `POST /api/v1/sdk/inbox/read` and `read-all` still enforce `events:write` + valid `X-User-Token`
- Heartbeat refuses to persist unverified `external_user_id` / `device_id` (`401` on invalid token; anonymous heartbeat preserved)
- Campaign FCM `data` includes `campaign_id`, `notification_id`, `category`, `external_url` alongside backward-compatible `url`, `screen`, `level`, `deep_link`, `image_url`
- Unregister updates both `push_devices` and legacy `settingsJson.pushDeviceTokens` (with `tokenHash` deduplication)
- `events` screen accepted; push level validation covers `1–200` with a warning above `30`
- Firebase Service Account `project_id` cross-check blocks mismatched uploads (`400` / `409 FIREBASE_PROJECT_ID_MISMATCH`) unless `allowProjectIdOverride: true`
- All 10 local D1 migration files exist (`0001_init.sql` through `0010_push_system.sql`)

### IMPLEMENTED (this workspace)
- Admin Panel compatibility fixes #1–#8 + `tokenHash` deduplication fix + regression tests (#10)
- Four integration deliverable reports:
  - `ROYAL200_FCM_SOURCE_VERIFICATION.md`
  - `ROYAL200_ADMIN_PANEL_COMPATIBILITY_REPORT.md`
  - `ROYAL200_FCM_IMPLEMENTATION_REPORT.md`
  - `ROYAL200_RELEASE_READINESS_CHECKLIST.md`

### NOT VERIFIED
- Actual Android Kotlin/Java source, `AndroidManifest.xml`, Gradle config, and `app/google-services.json`
- Actual Firebase `project_id` of the live Play Store APK (`candy-mind-match` vs `psychic-advantage-nsmzh`)
- Actual live Google Play Console `versionName` and `versionCode` (`v1.2.0`/`11` vs `v2.1.0-royal-200`/`15`)
- Exact four Android notification channel IDs, names, importance, sound, and vibration settings
- Remote Cloudflare D1 migration applied status (`0001`–`0010`)
- Android unit tests, emulator tests, physical-device tests, and real FCM HTTP v1 delivery
- Existing live APK ability to receive external push notifications without a new AAB

### BLOCKED
- **Android code changes & Android test execution** — blocked because the Royal 200 Android repository is not present in this workspace.
- **Updating Admin Panel's 4 notification channel IDs** — blocked until exact IDs are extracted from the real Android source.
- **Updating Admin Panel default Firebase project ID & version metadata** — blocked until real `google-services.json` and Play Console release track are confirmed.
- **Production authenticated player inbox sync** — blocked until a safe server-side auth-exchange endpoint replaces requiring a `users:write` API key.

### REQUIRED BEFORE PRODUCTION
1. **Confirm live APK identity:** Inspect Play Console release track (`versionName`, `versionCode`) and real `app/google-services.json` (`project_id`, `project_number`, `mobilesdk_app_id`).
2. **Extract exact 4 Android notification channel IDs** from Royal 200 Kotlin/Java code and update Admin Panel channel list & UI dropdowns (`src/lib/pushNotifications.ts`, `AppPushNotificationsTab.tsx`, `StudioPushPanel.tsx`).
3. **Upload matching Firebase Service Account JSON** into Admin Panel (encrypted with `PUSH_ENCRYPTION_KEY` in Cloudflare Worker Secrets). Do **not** embed Service Account keys in the APK.
4. **Verify remote Cloudflare D1 migrations:** Check which of `0001_init.sql`–`0010_push_system.sql` are already applied before applying any pending migration.
5. **Deploy hardened Player Auth Exchange:** Build a server-verified auth-exchange endpoint (no `users:write` key in APK) and add `exp` TTL + revocation to `aegis_ut_` tokens (`src/lib/offerAuth.ts`).
6. **Pass `tokenHash` in `POST /api/v1/sdk/users/sync`** (`src/worker/routes/multiAppAndSdk.ts:2880`) to prevent duplicate encrypted legacy token entries.
7. **Complete Android-side fixes** (if missing in real source) and keep `force_update`, `maintenance_mode`, and `kill_switch` **OFF** until compatibility is verified.
8. **Run full physical-device QA matrix below** against a single test device (`admin_test` mode) before any broad campaign.
9. **If Android changes are needed:** Increment `versionCode` to **`> 15`**, build a signed AAB with the existing production keystore, verify AdMob IDs & 200 levels/saves remain intact, and test via Play Console Internal Testing track before promoting.

---

## 2. Exact Physical-Device Testing Instructions (Internal Test Track / Test Device Only)

> **Safety Rule:** Always target ONLY a single test device (`targetMode: "admin_test"` or single token) during QA. Never send a bulk campaign to all players before every check below passes.

### Prerequisites
- Physical Android 13+ device (plus one Android 8–12 device if available for legacy channel behavior).
- Candy Mind Match Royal 200 debug/internal-testing build signed with matching Firebase SHA-1/SHA-256 fingerprint.
- Admin Panel configured with `PUSH_ENCRYPTION_KEY` and matching Firebase Service Account JSON (zero `FIREBASE_PROJECT_ID_MISMATCH` errors).
- Test device marked `isAdminTestDevice = true` in Push & Inbox Broadcast Center.

### Step-by-Step Test Matrix
1. **Fresh Install & Permission Flow (Android 13+):**
   - Launch game cleanly. Confirm in-game notification rationale appears before the OS `POST_NOTIFICATIONS` prompt.
   - Deny permission once → confirm game remains playable, Settings shows system permission OFF, and `POST /api/v1/sdk/push/register` reports `notifications_granted: false`.
   - Grant permission → confirm registration updates to `notifications_granted: true` and Admin Panel shows **masked** token preview only (never raw token).
2. **Four Notification Channels (Android 8+):**
   - Open OS App Info → Notifications. Confirm all **4 exact Royal 200 channels** appear with correct names, importance, sound, and vibration.
   - Send a test push targeting each channel ID one at a time and confirm each routes to its matching OS channel.
3. **Foreground / Background / Closed-App Delivery:**
   - Send a test push while app is **open (foreground)** → verify clean display or in-app banner, no duplicate, no crash.
   - Send while app is **backgrounded (Home pressed)** → verify OS tray notification appears with correct title, body, icon, and channel.
   - Force-stop or swipe-kill the app (**process closed**) → send notification + data push → verify OS tray notification appears outside the game.
4. **Rich Image Notification & Invalid URL Safety:**
   - Send a valid `https://` image banner → confirm image expands cleanly in Android notification shade.
   - Test with an unreachable/oversized/non-image HTTPS URL → confirm notification still displays as text-only without crashing.
   - Confirm Admin Panel rejects `http://` and private-IP image URLs with HTTP `400`.
5. **Notification Tap Routing & Fallback:**
   - Tap push payloads for each screen: `home`, `events`, `levels`, `play` (with `level: 1`, `level: 120`, `level: 200`), `notifications`, `daily_rewards`, `settings`.
   - Tap a payload with an unknown screen (e.g., `screen: "unknown_future_screen"`) → confirm safe fallback to **Home** with zero crash.
   - Tap a payload with `external_url` / `url` (`https://`) → confirm safe browser open; invalid scheme ignored safely.
6. **Token Refresh, Offline Retry & Unregister:**
   - Clear app data or rotate FCM token → verify `onNewToken()` updates server record without duplicating device rows.
   - Toggle Airplane Mode, change notification preference (`opt_in_promotions: false`), reconnect → confirm retry delivers `PUT /api/v1/sdk/push/preferences` and backend persists `opt_in_promotions: false`.
   - Trigger sign-out/unregister → confirm `POST /api/v1/sdk/push/unregister` returns `200` and marks device `unregistered` (and removes legacy entry).
7. **In-Game Inbox & Cross-Player Protection:**
   - Open Bell Icon / Inbox as **anonymous installation** → confirm active items load, `unread_count` is `null` (not fabricated as a fake server count), and loading/empty/error states work.
   - Sign in as **Player A** (verified `X-User-Token`) → confirm accurate `unread_count`, mark 1 item read (`POST /api/v1/sdk/inbox/read`), refresh with `since_ms` delta sync, confirm read state persists, then test **Mark All Read**.
   - Sign in as **Player B** → confirm Player A's read state does NOT leak to Player B; attempting to mark read with mismatched `user_id` + `X-User-Token` returns `401`.
8. **Duplicate Suppression & Privacy Verification:**
   - Deliver the same `campaign_id` / `notification_id` twice → verify notification is not duplicated in the tray.
   - Inspect `adb logcat` and crash reports → confirm **zero raw FCM tokens**, **zero `X-User-Token` values**, and **zero API keys** appear in logs.
9. **Regression Check on Core Game:**
   - Confirm all 200 levels, fish/shark mechanics, player saves, coins/economy/shop, and AdMob ads (`pub-7063091077618207`) continue working unchanged.
