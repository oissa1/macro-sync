# macro-sync

A personal **MacroFactor ↔ Android Health Connect ↔ Gemini MCP** bridge powered by **Cloudflare Workers + D1** and a minimal **Android Jetpack Compose** companion app.

## Architecture

```
MacroFactor (Android)
   ↕  (official bidirectional Health Connect sync)
Android Health Connect
   ↕  (15-min WorkManager background sync + manual Sync Now)
MacroSync Android Companion App (android/)
   ├── POST /api/sync/health-connect   (live nutrition & weight + pull queued Gemini logs)
   ├── POST /api/sync/ack              (confirm Gemini writes inserted into Health Connect)
   └── POST /api/import/macrofactor-xlsx (1-tap Share Target for MacroFactor .xlsx exports)
         ↓
Cloudflare Worker + D1 MCP Server (worker/)
   ├── OAuth 2.1 + PKCE S256 + RFC 9728/8414/7591
   └── Stateless Streamable HTTP POST /mcp (2026-07-28 & 2025-11-25)
         ↕
Gemini Custom App (MCP)
```

## Features

- **Live daily macros & weight in Gemini** via official Android Health Connect sync.
- **Bidirectional food & weight logging from Gemini** (`log_food` / `log_weight` → queued on Worker → companion app writes `NutritionRecord`/`WeightRecord` into Health Connect → MacroFactor imports it).
- **Targets & Expenditure (TDEE) updates** via **1-tap Android Share** from MacroFactor's official Data Export (`.xlsx`) *or* directly in Gemini chat/screenshot via `update_targets_and_expenditure`.
- **Zero cold starts & persistent SQLite** on Cloudflare Workers + D1.

---

## Quick Start

### 1. Deploy the Cloudflare Worker + D1 (`worker/`)

```bash
cd worker
npm install
npx wrangler login

# Create D1 database and put its database_id into wrangler.jsonc
npx wrangler d1 create macro-sync-db

# Apply schema migrations
npx wrangler d1 migrations apply macro-sync-db --remote

# Configure secrets (generate strong random strings)
npx wrangler secret put JWT_SECRET
npx wrangler secret put OWNER_PASSPHRASE
npx wrangler secret put DEVICE_SYNC_TOKEN

# Deploy
npx wrangler deploy
```

### 2. Connect to Gemini
1. Open Gemini settings → **Custom Apps / MCP** and add `https://<your-worker>.workers.dev/mcp`.
2. Complete the OAuth 2.1 login using your `OWNER_PASSPHRASE`.

### 3. Build & Install the Android Companion App (`android/`)

```bash
cd android
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

1. Open **MacroSync** on your Android phone, enter your Worker URL and `DEVICE_SYNC_TOKEN`, and tap **Grant Health Connect Permissions**.
2. In **MacroFactor**: enable **More → Integrations → Health Connect** (both Read & Write for Nutrition and Weight).
3. After your weekly check-in, either:
   - Tap **More → Data Management → Data Export → Share → MacroSync**, or
   - Drop a screenshot of your check-in targets into Gemini and ask it to update your targets & expenditure.
