# Royal 200 — FCM Source Verification Report

**Date:** 2027-01-02  
**Target Game:** Candy Mind Match — Royal 200 (`com.cyberking.candymindmatch`)  
**Reported Target Version:** `v2.1.0-royal-200` (`versionCode: 15`)  
**Expected Firebase Project ID:** `candy-mind-match`  
**Studio:** Zytrocore Digital Studio  
**Workspace Inspected:** Zytrocore Digital Studio Admin Panel repository (`.`)

---

## 1. Executive Finding: Android Source Not Present in Workspace

A full workspace directory and file-extension scan was performed:

```bash
find . -maxdepth 5 \( -name '*.kt' -o -name '*.java' -o -name 'AndroidManifest.xml' \
  -o -name 'google-services.json' -o -name '*.gradle' -o -name '*.gradle.kts' \
  -o -name '*.apk' -o -name '*.aab' \) -not -path '*/node_modules/*' -not -path '*/.git/*' -not -path '*/dist/*'
```

**Result:** **0 matches.**  
Top-level contents of this workspace are solely the **Admin Panel** web & Cloudflare Workers application (`src/`, `migrations/`, `tests/`, `docs/`, `public/`, `index.html`, `server.ts`, `vite.config.ts`, `wrangler.toml`, `package.json`, `package-lock.json`, `bun.lock`).

Because **zero Android source files** are available in this workspace:
- **No Kotlin/Java files were inspected or modified.**
- **No `google-services.json`, `AndroidManifest.xml`, Gradle build scripts, `.apk`, or `.aab` were verified.**
- **No Firebase project change was made.**
- **No Android notification channel IDs were invented or renamed.**
- **No `versionCode`, signing config, or AdMob ID was modified.**

---

## 2. Verification Matrix (Android Source Items)

| Item | Status | Evidence / Reason |
|---|---|---|
| Kotlin & Java source files | **NOT VERIFIED / BLOCKED** | No `.kt` or `.java` files exist in this workspace. |
| `AndroidManifest.xml` (permissions, `FirebaseMessagingService`, default icon/channel) | **NOT VERIFIED / BLOCKED** | File missing from workspace. |
| `app/google-services.json` (`project_id`, `mobilesdk_app_id`, `project_number`) | **NOT VERIFIED / BLOCKED** | File missing from workspace. Cannot confirm `candy-mind-match` vs `psychic-advantage-nsmzh`. |
| Gradle dependencies & plugins (`firebase-messaging`, `google-services`) | **NOT VERIFIED / BLOCKED** | No `.gradle` or `.gradle.kts` files exist in workspace. |
| Actual `versionName` & `versionCode` | **NOT VERIFIED / BLOCKED** | Cannot confirm `v2.1.0-royal-200` / `versionCode 15` without `build.gradle` or Play Console AAB/APK. |
| Exact four Android notification channel IDs | **NOT VERIFIED / BLOCKED** | Cannot be extracted from Android code. Do NOT invent or assume IDs. |
| `onNewToken()`, refresh, offline retry, unregister | **NOT VERIFIED / BLOCKED** | Android FCM service source missing. |
| Settings notification preference toggles & Android 13+ `POST_NOTIFICATIONS` | **NOT VERIFIED / BLOCKED** | Android UI source missing. |
| In-game notification inbox UI & bell icon | **NOT VERIFIED / BLOCKED** | Android UI source missing. |
| Navigation screen IDs & level 1–200 deep-link routing | **NOT VERIFIED / BLOCKED** | Android navigation source missing. |
| Raw FCM token logging / secret leakage in APK | **NOT VERIFIED / BLOCKED** | Android source and compiled APK/AAB unavailable. |
| Existing 200 levels, fish/shark mechanics, saves, economy, AdMob IDs | **UNTOUCHED** | Zero Android files exist in this workspace to modify. |

---

## 3. Firebase Project & Version Conflict (Backend Records)

The Admin Panel explicitly tracks unresolved specification conflicts in `src/lib/zytrocoreStudio.ts:86-119`:

| Conflict ID | Existing Admin Panel Default (`src/lib/packageSync.ts:8-25`) | Royal 200 Target / Spec | Status |
|---|---|---|---|
| `firebase_project_id` | `psychic-advantage-nsmzh` (`663704095886` / `1:663704095886:android:51917d3b7fb6839b798ddf`) | `candy-mind-match` (`278005296030` / `...:aa4e2e200de0eb49dc048f`) | `unverified_conflict` |
| `version_and_build` | `v1.2.0` (`versionCode: 11`) | `v2.1.0-royal-200` (`versionCode: 15`) | `needs_apk_check` |
| `level_count` | Not hardcoded in backend (push level validator allows `1–200` with warning above `30`) | `200 handcrafted levels` | `needs_apk_check` |

`wrangler.toml` contains **no** Firebase project IDs or version overrides (only `env.DB`, `env.ASSETS`, and cron trigger `* * * * *`).

**Safety Action Taken:** Default values in `src/lib/packageSync.ts` and UI fallbacks in `src/components/apps/AppPushNotificationsTab.tsx` were intentionally **left unchanged** pending verification of the actual `app/google-services.json` and Google Play Console release track.

---

## 4. Exact Channel Mapping Contract Required from Android Source

Before updating the Admin Panel's channel allowlist (`src/lib/pushNotifications.ts:6-9`), extract the following verbatim table from the Royal 200 Android repository:

| Slot | Channel ID (exact string from Kotlin/Java) | Channel Name | Importance | Sound | Vibration | Maps to Category |
|---|---|---|---|---|---|---|
| 1 | `<REQUIRED FROM ANDROID SOURCE>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` | `system` / `event` / `promotion` / `announcement` |
| 2 | `<REQUIRED FROM ANDROID SOURCE>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` |
| 3 | `<REQUIRED FROM ANDROID SOURCE>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` |
| 4 | `<REQUIRED FROM ANDROID SOURCE>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` | `<REQUIRED>` |

Current Admin Panel constants in `src/lib/pushNotifications.ts:6-9` (unchanged):
- `candy_mind_match_alerts`
- `candy_mind_match_general`

*(Note: `sanitizeChannelId()` in `src/lib/pushNotifications.ts:159-167` already accepts any valid custom channel ID matching `/^[a-zA-Z0-9_.-]{1,64}$/` when sent via API, even though the UI dropdowns currently expose only the two defaults above.)*

---

## 5. Required Inputs to Complete Android-Side Verification

To inspect and modify the real Android app, open/provide the **Candy Mind Match Royal 200 Android project** containing:
1. `app/src/main/AndroidManifest.xml`
2. `app/google-services.json` (verify `project_id`, `project_number`, `package_name`, `mobilesdk_app_id` — do **not** upload Service Account private keys)
3. `build.gradle` / `app/build.gradle` (or `.kts`)
4. All Kotlin/Java files under `app/src/main/` handling FCM, notifications, channels, Settings, Inbox, API client, and navigation
5. Confirmation of the active Google Play Console production `versionCode` and `versionName`
