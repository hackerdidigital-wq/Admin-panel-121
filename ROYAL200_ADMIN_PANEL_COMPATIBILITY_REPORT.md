# Royal 200 — Admin Panel Compatibility Report

**Date:** 2027-01-02  
**Backend Workspace:** Zytrocore Digital Studio Admin Panel (Cloudflare Workers + D1 SQLite)  
**Verified Against:** Live code in `src/worker/`, `src/lib/`, `migrations/`, and `tests/`

---

## 1. Summary of Backend Audit Fixes Status

Contrary to earlier read-only audit notes, the following **backend compatibility fixes are already implemented and passing automated tests (72/72)** in this workspace:

| Audit Item | Status in This Workspace | Verified Location |
|---|---|---|
| `X-User-Token` vs `Authorization: Bearer` detection | **IMPLEMENTED & TESTED** | `src/worker/routes/pushNotifications.ts:139-144`, `src/worker/routes/pushSystem.ts:154-159`, `src/worker/routes/packageSync.ts:561-566` |
| `X-User-Token` in CORS allowed headers | **IMPLEMENTED & TESTED** | `src/worker/http.ts:140` |
| `GET /api/v1/sdk/inbox` API-key scope (`config:read`, not `events:write`) | **IMPLEMENTED & TESTED** | `src/worker/routes/pushSystem.ts:1981-1985` |
| Block unverified `external_user_id` & `device_id` in heartbeat | **IMPLEMENTED & TESTED** | `src/worker/routes/packageSync.ts:853-918, 1029, 1082` |
| Campaign FCM `data` includes `campaign_id`, `notification_id`, `category`, `external_url` (+ preserves `url`) | **IMPLEMENTED & TESTED** | `src/lib/pushNotifications.ts:624-685`, `src/lib/pushSystem.ts:496-521, 574-577, 679-682`, `src/worker/routes/pushSystem.ts:533-536, 725-728` |
| Legacy `pushDeviceTokens` synced on unregister & deduplicated by `tokenHash` | **IMPLEMENTED & TESTED** | `src/worker/routes/pushSystem.ts:1878-1909`, `src/lib/pushNotifications.ts:34, 392, 415-425` |
| `events` screen option & Royal 200 levels (`1–200`, warning `>30`) | **IMPLEMENTED & TESTED** | `src/lib/pushNotifications.ts:14, 184-200`, `src/components/studio/StudioPushPanel.tsx:800`, `src/components/apps/AppPushNotificationsTab.tsx:103, 654-670` |
| Firebase Service Account `project_id` cross-check | **IMPLEMENTED & TESTED** | `src/worker/routes/pushNotifications.ts:559-670` |
| Four Android notification channel IDs | **BLOCKED (awaiting real Android IDs)** | `src/lib/pushNotifications.ts:6-9` still defines 2 defaults (`candy_mind_match_alerts`, `candy_mind_match_general`). |
| Default Firebase project (`psychic-advantage-nsmzh`) & `versionCode: 11` | **INTENTIONALLY UNCHANGED** | `src/lib/packageSync.ts:12-24`; awaiting real `google-services.json` & Play Console confirmation. |
| Safe public player-token issuance without embedding `users:write` API key | **OPEN BACKEND DEPENDENCY** | `POST /api/v1/sdk/users/sync` still requires `X-API-Key` with `users:write` (`src/worker/routes/multiAppAndSdk.ts:2775`). |
| `aegis_ut_` HMAC token expiration (`exp` claim) | **OPEN HARDENING ITEM** | `src/lib/offerAuth.ts:26-34` signs `v1:${appId}:${cleanUserId}` with no TTL/expiration. |
| `users/sync` passing `tokenHash` to `withUpsertedPushDeviceToken` | **MINOR FOLLOW-UP** | `src/worker/routes/multiAppAndSdk.ts:2880` omits `tokenHash`, so repeated encrypted token syncs could duplicate legacy entries. |

---

## 2. Exact Authentication Headers

### Recommended Client Headers
| Header | Purpose | Notes |
|---|---|---|
| `Content-Type: application/json` | JSON request body | Required for `POST`/`PUT`. |
| `X-API-Key: <scoped_key>` | App-level SDK key (optional if legacy `package_name` mode is allowed) | **Never** embed `users:write` or admin keys inside a public APK. Only `config:read` / limited `events:write` if app requires SDK keys. |
| `X-App-Id: <appUid>` | Identifies the app when sending `X-API-Key` | Optional when using `package_name` without `X-API-Key`. |
| `X-User-Token: aegis_ut_<base64url>` | Dedicated player HMAC identity token | **Preferred** header for personal player identity. Must match `user_id` / `external_user_id`. |
| `Authorization: Bearer <token>` | Accepted for SDK API key **or** `aegis_ut_...` | Backend distinguishes `aegis_ut_...` from API keys (`isSdkUserTokenFormat`), **but Android should still send `X-User-Token` explicitly** for clarity and safety. |

**CORS (`src/worker/http.ts:138-141`):**
`Content-Type, Authorization, X-App-Id, X-Package-Name, X-Aegis-Namespace, X-App-Version-Code, X-App-Version-Name, X-API-Key, X-User-Token, X-CSRF-Token, X-Aegis-Signature, X-Requested-With, Accept, Cache-Control, Pragma`

---

## 3. Exact SDK Endpoint Contracts

### 3.1 `POST /api/v1/sdk/push/register`
- **Source:** `src/worker/routes/pushNotifications.ts:775-1003`
- **Auth:** `X-API-Key` (`events:write`) + `X-App-Id`, OR `package_name` (when `requireSdkKeyForPackageSync` is false). Optional `X-User-Token` to bind `external_user_id` (if `X-User-Token` is sent with an invalid signature, returns `401 INVALID_USER_TOKEN`; if omitted, device registers anonymously without binding `external_user_id`).
- **Request JSON:**
```json
{
  "package_name": "com.cyberking.candymindmatch",
  "fcm_token": "<device_fcm_registration_token_min_20_chars>",
  "platform": "android",
  "app_version": "v2.1.0-royal-200",
  "version_code": 15,
  "device_model": "Pixel 8",
  "locale": "en-IN",
  "notifications_granted": true,
  "opt_in_system": true,
  "opt_in_events": true,
  "opt_in_promotions": false,
  "fcm_topic": "all_users",
  "topics": ["all_users"],
  "trigger": "on_new_token"
}
```
*(Add `"external_user_id": "<id>"` ONLY together with a valid `X-User-Token` header.)*
- **Response (`200 OK`):**
```json
{
  "ok": true,
  "registered": true,
  "token_preview": "fcm_ABC123...xyz789",
  "package_name": "com.cyberking.candymindmatch",
  "default_topic": "all_users",
  "registered_devices_count": 1
}
```

### 3.2 `POST /api/v1/sdk/push/unregister`
- **Source:** `src/worker/routes/pushSystem.ts:1863-1912`
- **Auth:** `X-API-Key` (`events:write`) + `X-App-Id`, OR `package_name`.
- **Request JSON:**
```json
{
  "package_name": "com.cyberking.candymindmatch",
  "fcm_token": "<device_fcm_registration_token>"
}
```
- **Response (`200 OK`, `Cache-Control: no-store`):**
```json
{
  "ok": true,
  "unregistered": true,
  "token_preview": "fcm_ABC123...xyz789"
}
```
*(Updates `push_devices.status = 'unregistered'` AND removes matching entry from `connectedApps.settingsJson.pushDeviceTokens`.)*

### 3.3 `PUT /api/v1/sdk/push/preferences`
- **Source:** `src/worker/routes/pushSystem.ts:1915-1976`
- **Auth:** `X-API-Key` (`events:write`) + `X-App-Id`, OR `package_name`.
- **Request JSON:**
```json
{
  "package_name": "com.cyberking.candymindmatch",
  "fcm_token": "<device_fcm_registration_token>",
  "notifications_granted": true,
  "opt_in_system": true,
  "opt_in_events": true,
  "opt_in_promotions": false
}
```
- **Response (`200 OK`, `Cache-Control: no-store`):**
```json
{
  "ok": true,
  "token_preview": "fcm_ABC123...xyz789",
  "notifications_granted": true,
  "opt_in_system": true,
  "opt_in_events": true,
  "opt_in_promotions": false
}
```
*(Returns `404` if `fcm_token` has not been registered yet.)*

### 3.4 `POST /api/v1/sdk/heartbeat`
- **Source:** `src/worker/routes/packageSync.ts:500-1182`
- **Auth:** `X-API-Key` (`events:write`) + `X-App-Id`, OR `package_name`. **Unverified `external_user_id` / `device_id` are NOT persisted** (stripped from heartbeat metadata/payload and left empty in `push_devices` / `pushDeviceTokens`). Invalid `X-User-Token` returns `401 INVALID_USER_TOKEN`.
- **Response (`200 OK`, or `201` on auto-registration):**
```json
{
  "ok": true,
  "registered": false,
  "appUid": "app_...",
  "package_name": "com.cyberking.candymindmatch",
  "heartbeat": {
    "id": 12,
    "appId": 1,
    "package_name": "com.cyberking.candymindmatch",
    "version_name": "v2.1.0-royal-200",
    "version_code": 15,
    "platform": "android",
    "status": "online",
    "event": "heartbeat"
  },
  "fcm": {
    "token_saved": true,
    "fcm_topic": "all_users",
    "notifications_granted": true,
    "registered_devices_count": 1
  },
  "server_time": 1798900000000
}
```

### 3.5 `GET /api/v1/sdk/inbox`
- **Source:** `src/worker/routes/pushSystem.ts:1979-2064`
- **Auth:** `X-API-Key` (**`config:read`**) + `X-App-Id`, OR `package_name`.
  - Anonymous read (omit both `user_id` and `X-User-Token`): `auth_mode: "anonymous_public"`, `user_key: null`, `unread_count: null`, all `is_read: false`.
  - Verified player read (send BOTH `user_id` query param AND `X-User-Token` header): `auth_mode: "verified_player"`, accurate `unread_count`, per-player `is_read`.
  - Sending only one of `user_id`/`X-User-Token` returns `401 USER_TOKEN_REQUIRED`; invalid token returns `401 INVALID_USER_TOKEN`.
- **Query Params:** `package_name`, optional `user_id` (or `external_user_id`), optional `since_ms` (delta sync).
- **Response (`200 OK`, `Cache-Control: no-store`):**
```json
{
  "ok": true,
  "server_time_ms": 1798900000000,
  "auth_mode": "verified_player",
  "user_key": "player_123",
  "unread_count": 1,
  "items": [
    {
      "id": 42,
      "uid": "notif_...",
      "title": "Royal Event Live",
      "body": "Play level 120 now!",
      "image_url": "https://example.com/banner.png",
      "category": "event",
      "deep_link": "candymindmatch://events",
      "screen": "events",
      "level": 120,
      "external_url": "https://example.com/events",
      "priority": 50,
      "is_read": false,
      "published_at_ms": 1798899900000,
      "expires_at_ms": null
    }
  ]
}
```
*(Important: **Do NOT fabricate `unread_count`** when server returns `null` for anonymous mode! Note: `items` uses `external_url`, while FCM `data` includes BOTH `url` and `external_url`.)*

### 3.6 `POST /api/v1/sdk/inbox/read`
- **Source:** `src/worker/routes/pushSystem.ts:2066-2127`
- **Auth:** `X-API-Key` (`events:write`) if using API key + **mandatory** `X-User-Token` matching `user_id`.
- **Request JSON:** `{ "package_name": "com.cyberking.candymindmatch", "user_id": "player_123", "notification_id": 42 }`
- **Response (`200 OK`):** `{ "ok": true, "notification_id": 42, "user_key": "player_123", "is_read": true }`

### 3.7 `POST /api/v1/sdk/inbox/read-all`
- **Source:** `src/worker/routes/pushSystem.ts:2129-2188`
- **Auth:** `X-API-Key` (`events:write`) if using API key + **mandatory** `X-User-Token` matching `user_id`.
- **Request JSON:** `{ "package_name": "com.cyberking.candymindmatch", "user_id": "player_123" }`
- **Response (`200 OK`):** `{ "ok": true, "user_key": "player_123", "marked_count": 1, "unread_count": 0 }`

---

## 4. Exact FCM HTTP v1 Payload Sent by Backend

Verified in `src/lib/pushNotifications.ts:624-720`:

```json
{
  "message": {
    "token": "<device_fcm_token>",
    "notification": {
      "title": "Royal Event Live",
      "body": "Play level 120 now!",
      "image": "https://example.com/banner.png"
    },
    "android": {
      "priority": "HIGH",
      "notification": {
        "title": "Royal Event Live",
        "body": "Play level 120 now!",
        "channel_id": "candy_mind_match_alerts",
        "sound": "default",
        "image": "https://example.com/banner.png"
      }
    },
    "data": {
      "title": "Royal Event Live",
      "body": "Play level 120 now!",
      "channel_id": "candy_mind_match_alerts",
      "package_name": "com.cyberking.candymindmatch",
      "source": "aegis_admin",
      "is_test": "false",
      "campaign_id": "7",
      "notification_id": "42",
      "category": "event",
      "image_url": "https://example.com/banner.png",
      "screen": "events",
      "level": "120",
      "deep_link": "candymindmatch://events",
      "url": "https://example.com/events",
      "external_url": "https://example.com/events"
    }
  }
}
```

**Supported `screen` keys:** `home`, `events`, `play`, `levels`, `notifications`, `daily_rewards`, `settings` (Android must safely fall back to `home` for any unknown key).  
**Level range:** `1–200` (backend emits a warning when `level > 30`).  
**Note on Inbox vs FCM fields:** `campaign_id`, `notification_id`, `category`, and `external_url` are populated on **campaign sends** (`executePushCampaign`). All FCM `data` values are strings and optional fields are omitted when unset.

---

## 5. Secure Player Identity & Anonymous Installation Design

**Current Backend Gap:**  
`POST /api/v1/sdk/users/sync` (`src/worker/routes/multiAppAndSdk.ts:2774-2901`) requires `X-API-Key` with `users:write` scope to mint an `aegis_ut_...` player token. **Never embed a `users:write` API key in the Android APK.**

### Recommended Safe Architecture
1. **Anonymous Installation (default before sign-in):**
   - Generate a random local installation UUID on first launch (stored in app-private storage, never derived from hardware IDs).
   - Register the FCM token via `POST /api/v1/sdk/push/register` **without** `external_user_id` and **without** `X-User-Token`.
   - Call `GET /api/v1/sdk/inbox` anonymously (`unread_count` is `null`; track local seen notification IDs separately if desired without fabricating a server `unread_count`).
2. **Authenticated Player Identity (when player signs in via Google Play Games / Firebase Auth / studio account):**
   - Android sends the **real verified identity proof** (e.g., Firebase ID Token or Play Games Server Auth Code) to a **trusted backend auth-exchange endpoint** (to be built on Cloudflare Worker, e.g., `POST /api/v1/sdk/auth/exchange`).
   - That backend endpoint cryptographically verifies the proof server-side (signature, `aud`, `iss`, `exp`), calls internal user sync, and returns a **short-lived, expiring** `X-User-Token` bound to the verified player ID.
   - Android stores the `X-User-Token` in `EncryptedSharedPreferences` / Android Keystore, sends it ONLY in `X-User-Token` header, and clears it on sign-out (while calling `POST /api/v1/sdk/push/unregister` or detaching the user).

---

## 6. Remaining Backend Files Requiring Changes (Once Android Source Is Confirmed)

| Backend File | Change Needed | Trigger / Prerequisite |
|---|---|---|
| `src/lib/pushNotifications.ts:6-9` | Add the exact 4 verified Android channel IDs | Android source inspection |
| `src/components/apps/AppPushNotificationsTab.tsx:151` & `src/components/studio/StudioPushPanel.tsx` | Expose all 4 verified channel IDs in UI dropdowns | Android source inspection |
| `src/lib/packageSync.ts:12-24` | Reconcile `firebaseProjectId`, `firebaseAppId`, `firebaseProjectNumber`, `versionName`, `versionCode` | Verified `app/google-services.json` & Play Console release track |
| `src/lib/offerAuth.ts:26-34` | Add token expiration (`exp`) & revocation support to `aegis_ut_` tokens | Security hardening before large-scale player inbox auth |
| `src/worker/routes/multiAppAndSdk.ts:2774-2901` | Add `tokenHash` to `withUpsertedPushDeviceToken` at line 2880; introduce verified public auth-exchange endpoint (`POST /api/v1/sdk/auth/exchange`) | Authenticated player identity rollout |
