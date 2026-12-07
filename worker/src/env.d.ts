// Augments Wrangler's generated `Env` (from `worker-configuration.d.ts`) with
// runtime secrets provisioned via `wrangler secret put` or local `.dev.vars`.
// Do NOT duplicate bindings or vars declared in `wrangler.jsonc` here.
interface Env {
  JWT_SECRET: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  ALLOWED_EMAILS?: string;
  FAST_SYNC_EMAILS?: string;
  MCP_PUBLIC_URL?: string;
  SUPPORT_URL?: string;
}
