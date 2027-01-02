# Royal 200 — FCM Implementation Report

**Date:** 2027-01-02  
**Workspace:** Zytrocore Digital Studio Admin Panel (`.`)  
**Android Source Present:** **NO** (`0` Kotlin/Java/Gradle/Manifest/google-services.json files found)

---

## 1. Honest Implementation Scope

Because the **Candy Mind Match Royal 200 Android source repository is not present in this workspace**:
- **Android Files Modified:** **NONE** (cannot safely invent or fabricate edits against missing Kotlin/Java/XML/Gradle files).
- **Admin Panel Files Modified in Previous Step (Already Verified & Passing):**
  - `src/worker/http.ts` — Added `X-User-Token` to SDK CORS `Access-Control-Allow-Headers`.
  - `src/worker/routes/pushNotifications.ts` — Fixed `Bearer aegis_ut_...` detection; added Firebase Service Account `project_id` cross-check (`400` / `409 FIREBASE_PROJECT_ID_MISMATCH`); surfaced level warnings; passed `tokenHash` on legacy token upsert.
  - `src/worker/routes/pushSystem.ts` — Fixed `Bearer aegis_ut_...` detection; changed `GET /api/v1/sdk/inbox` API-key scope to `config:read`; added `campaign_id`, `notification_id`, `category` to campaign FCM sends; synced legacy `pushDeviceTokens` on unregister.
  - `src/worker/routes/packageSync.ts` — Fixed `Bearer aegis_ut_...` detection in heartbeat; blocked unverified `external_user_id` / `device_id` persistence; passed `tokenHash` on legacy token upsert.
  - `src/lib/pushNotifications.ts` — Added `events` screen; expanded level validation to `1–200` with `>30` warning; added `campaign_id`, `notification_id`, `category`, and `external_url` to FCM `data`; deduplicated encrypted legacy `pushDeviceTokens` by SHA-256 `tokenHash`.
  - `src/lib/pushSystem.ts` — Threaded `campaignId`, `notificationId`, `category` into FCM send helpers.
  - `src/components/studio/StudioPushPanel.tsx` — Added `events` screen option.
  - `src/components/apps/AppPushNotificationsTab.tsx` — Added `events` screen option; raised level input max to `200` with `>30` warning banner.
  - `tests/push-notifications.test.ts` & `tests/push-system.test.ts` — Added regression coverage for compatibility fixes #1–#8.
- **Reports Created in This Step:**
  - `ROYAL200_FCM_SOURCE_VERIFICATION.md`
  - `ROYAL200_ADMIN_PANEL_COMPATIBILITY_REPORT.md`
  - `ROYAL200_FCM_IMPLEMENTATION_REPORT.md`
  - `ROYAL200_RELEASE_READINESS_CHECKLIST.md`

**No deployment, remote D1 migration, bulk notification send, or production credential modification was executed.**

---

## 2. Test Results — Separated by Execution Layer

### Layer 1: Automated Unit & Worker Integration Tests (EXECUTED HERE)
- `npm test` (Node test runner with in-memory SQLite D1): **72/72 PASS** (0 failed, 0 skipped).
- `compile_applet` (Vite/production build): **PASS**.
- `lint_applet` (`tsc --noEmit --noUnusedLocals && eslint .`): **PASS**.
- `npx wrangler deploy --dry-run`: **PASS** (`2428.13 KiB / gzip: 400.55 KiB`, bindings `env.DB`, `env.ASSETS`).

Covered by automated Admin Panel tests (mocked Google OAuth2 + mocked FCM HTTP v1 `fetch`):
- Token registration (verified `X-User-Token`, `Bearer aegis_ut_...`, and anonymous legacy APK flow).
- Invalid `X-User-Token` rejection (`401`) on push register, heartbeat, inbox read, and inbox read-all.
- CORS preflight allowing `X-User-Token`.
- Read-only `config:read` API key allowed on `GET /api/v1/sdk/inbox`, blocked (`403`) on `POST /api/v1/sdk/inbox/read`.
- Heartbeat blocking unverified `external_user_id` / `device_id` persistence.
- Campaign FCM `data` carrying `campaign_id`, `notification_id`, `category`, `external_url`, `url`, `screen=events`, `level=120`, `deep_link`, `image_url`.
- Unregister marking `push_devices.status = 'unregistered'` and removing matching encrypted legacy token entry.
- Level `201` rejected; levels `31–200` accepted with warning; invalid HTTPS/private-IP image/external URLs rejected.
- Firebase Service Account `project_id` mismatch blocked (`400` / `409`) unless explicitly overridden (`allowProjectIdOverride: true`).
- AES-256-GCM envelope encryption at rest and zero-downtime key rotation (`PUSH_ENCRYPTION_KEY_PREV`).
- Subrequest-bounded resumable bulk FCM fan-out and `UNIQUE` idempotency `409`.
- App-level RBAC and hash-chained audit logs.

### Layer 2: Android Unit Tests (NOT RUN)
- **NOT VERIFIED / BLOCKED:** No Android project exists in this workspace to execute `./gradlew test`.

### Layer 3: Android Emulator Tests (NOT RUN)
- **NOT VERIFIED / BLOCKED:** No APK/AAB or Android emulator available.

### Layer 4: Physical-Device Tests & Live Firebase/Backend Delivery (NOT RUN)
- **NOT VERIFIED / BLOCKED:** No real FCM notification was sent and no physical Android device was tested. **Mocked FCM tests DO NOT prove real-device delivery.**

---

## 3. Exact Android-Side Implementation Spec (Apply Inside Royal 200 Android Repo)

Once working inside the real Android repository, verify and implement each item **without** changing `versionCode`, signing config, AdMob IDs, gameplay, or the 200 levels:

1. **Token Registration & Refresh (`FirebaseMessagingService`):**
   - Handle `onNewToken(token)` and register on first launch / refresh / preference change via `POST /api/v1/sdk/push/register` with exact snake_case keys (`fcm_token`, `package_name`, `platform`, `app_version`, `version_code`, `device_model`, `locale`, `notifications_granted`, `opt_in_system`, `opt_in_events`, `opt_in_promotions`).
   - Persist last registered `(token_hash, version_code, prefs_hash)` locally to prevent duplicate registrations; schedule `WorkManager` retry with exponential backoff when offline.
   - Never log the raw FCM token (log only masked preview or SHA-256 prefix).
2. **External Push Rendering (`onMessageReceived`):**
   - Handle foreground, background, and process-killed states.
   - Deduplicate by `notification_id` / `campaign_id` / `message.messageId` in a bounded local ring store.
   - Load `image_url` only over `https://`, validate content-type (`image/*`), enforce timeout & max byte/bitmap size, fall back silently to text-only notification on any failure.
   - Respect Android 13+ `POST_NOTIFICATIONS` permission with a clear in-game rationale before prompting.
   - Use the **exact four existing notification channel IDs** (do not invent or rename).
3. **Tap Routing:**
   - Validate `deep_link` scheme/host and `url`/`external_url` (`https://` only, no local/private hosts).
   - Route `home`, `events`, `play` (levels `1–200`), `levels`, `notifications`, `daily_rewards`, `settings`; fall back safely to `home` for any unknown screen.
4. **Preferences UI (Settings):**
   - Keep Android system notification permission (`notifications_granted`) separate from `opt_in_system`, `opt_in_events`, and `opt_in_promotions`.
   - Do **not** silently enable `opt_in_promotions`.
   - Sync changes via `PUT /api/v1/sdk/push/preferences` (retry offline via `WorkManager`).
5. **In-Game Inbox:**
   - Integrate `GET /api/v1/sdk/inbox` (delta sync with `since_ms`, preserve `server_time_ms`), `POST /api/v1/sdk/inbox/read`, and `POST /api/v1/sdk/inbox/read-all`.
   - Read `external_url` from Inbox JSON and `url`/`external_url` from FCM `data`.
   - If `unread_count` is `null` (anonymous mode), do **not** fabricate a server unread count.
   - Render loading, empty, offline/retry, and error states cleanly.
6. **Secrets Hygiene:**
   - Zero Service Account JSON, zero admin keys, zero `users:write` API keys in APK/resources/`BuildConfig`.

---

## 4. Security Risks & Unresolved Dependencies

1. **CRITICAL — Firebase Project Mismatch Risk:** `psychic-advantage-nsmzh` (backend default) vs `candy-mind-match` (Royal 200 target). Sending with the wrong project's Service Account produces `SENDER_ID_MISMATCH` / `UNREGISTERED` failures.
2. **CRITICAL — Public Player-Token Issuance Gap:** `POST /api/v1/sdk/users/sync` requires `users:write` API key. A server-verified auth-exchange endpoint (e.g., verifying Firebase ID Token / Play Games Auth Code) is required before enabling authenticated personal inbox read state on public APKs.
3. **HIGH — Non-Expiring `aegis_ut_` Tokens:** `src/lib/offerAuth.ts` signs `v1:${appId}:${cleanUserId}` without an `exp` claim or per-token revocation.
4. **HIGH — Unverified Channel IDs:** Backend UI exposes only 2 defaults (`candy_mind_match_alerts`, `candy_mind_match_general`); the exact 4 Royal 200 Android channel IDs are unverified.
5. **MEDIUM — Legacy `users/sync` Token Deduplication:** `src/worker/routes/multiAppAndSdk.ts:2880` omits `tokenHash` when calling `withUpsertedPushDeviceToken`.
6. **MEDIUM — Remote D1 Migration Status Unverified:** `migrations/0001_init.sql` through `migrations/0010_push_system.sql` exist locally; remote Cloudflare D1 applied status was **not** checked or modified in this turn.

---

## 5. Is a New Android AAB Required?

- **For the Admin Panel compatibility fixes alone:** **No**, *if* the live released APK already uses the matching Firebase project, requests `POST_NOTIFICATIONS`, creates its channels, and calls `/api/v1/sdk/push/register` + `/api/v1/sdk/inbox`.
- **To ship any Android-side changes** (new token registration/retry, `events`/level 1–200 routing, `opt_in_*` settings sync, Inbox UI, `X-User-Token` auth exchange, or Firebase project realignment): **Yes — a new signed AAB with `versionCode > 15` is required** (assuming the live Play Console build is `versionCode 15`). Do not upload or publish automatically.
