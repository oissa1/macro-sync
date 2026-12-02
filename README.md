# macro-sync

A multi-user **MacroFactor ↔ Android Health Connect ↔ Gemini MCP** bridge powered by **Cloudflare Workers + D1**, **Google Sign-In**, and a minimal **Android Jetpack Compose** companion app.

## Architecture

```
MacroFactor (Android)
   ↕  (official bidirectional Health Connect sync)
Android Health Connect
   ↕  (15-min WorkManager background sync + manual Sync Now)
MacroSync Android Companion App (android/)
   ├── Google Sign-In (Chrome Custom Tabs + PKCE S256 -> macrosync://auth/callback)
   ├── POST /api/sync/health-connect   (live nutrition & weight + pull queued Gemini logs)
   ├── POST /api/sync/ack              (confirm Gemini writes inserted into Health Connect)
   └── POST /api/import/macrofactor-xlsx (1-tap Share Target for MacroFactor .xlsx exports)
         ↓
Cloudflare Worker + D1 MCP Server (worker/)
   ├── Multi-user Google OAuth (/auth/google/login -> /auth/google/callback)
   ├── OAuth 2.1 + PKCE S256 + RFC 9728/8414/7591 (per-user data isolation)
   └── Stateless Streamable HTTP POST /mcp (2026-07-28 & 2025-11-25)
         ↕
Gemini Custom App (MCP)
```

## Features

- **Multi-user Google Sign-In:** Each user signs in with their own Google account in both Gemini and the Android app—zero manual passphrases or sync tokens, with full per-user D1 data isolation (plus optional `ALLOWED_EMAILS` allowlist).
- **Live daily macros & weight in Gemini** via official Android Health Connect sync.
- **Bidirectional food & weight logging from Gemini** (`log_food` / `log_weight` → queued on Worker → companion app writes `NutritionRecord`/`WeightRecord` into Health Connect → MacroFactor imports it).
- **Targets & Expenditure (TDEE) updates** via **1-tap Android Share** from MacroFactor's official Data Export (`.xlsx`) *or* directly in Gemini chat/screenshot via `update_targets_and_expenditure`.
- **Zero cold starts & persistent SQLite** on Cloudflare Workers + D1.

---

## Quick Start

### 1. Create a Google OAuth 2.0 Web Client
1. In [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials), create an **OAuth client ID (Web application)**.
2. Add Authorized Redirect URI:
   ```
   https://macros.omarissa.dev/auth/google/callback
   ```

### 2. Deploy the Cloudflare Worker + D1 (`worker/`)

```bash
cd worker
npm install
npx wrangler login

# Apply schema migrations
npx wrangler d1 migrations apply macro-sync-db --remote

# Configure secrets
npx wrangler secret put JWT_SECRET
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
# Optional: restrict sign-ins to specific comma-separated emails
# npx wrangler secret put ALLOWED_EMAILS

# Deploy
npx wrangler deploy
```

### 3. Connect to Gemini
1. Open Gemini settings → **Custom Apps / MCP** and add `https://macros.omarissa.dev/mcp`.
2. Sign in with Google and approve access.

### 4. Build & Install the Android Companion App (`android/`)

```bash
cd android
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

1. Open **MacroSync** on your Android phone, tap **Sign in with Google**, and tap **Grant Health Connect Permissions**.
2. In **MacroFactor**: enable **More → Integrations → Health Connect** (both Read & Write for Nutrition and Weight).
3. After your weekly check-in, either:
   - Tap **More → Data Management → Data Export → Share → MacroSync**, or
   - Drop a screenshot of your check-in targets into Gemini and ask it to update your targets & expenditure.
