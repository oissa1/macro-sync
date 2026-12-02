// Augments Wrangler's generated `Env` (from `worker-configuration.d.ts`) with
// runtime secrets provisioned via `wrangler secret put` or local `.dev.vars`.
// Do NOT duplicate bindings or vars declared in `wrangler.jsonc` here.
interface Env {
  JWT_SECRET: string;
  OWNER_PASSPHRASE: string;
  DEVICE_SYNC_TOKEN: string;
  MCP_PUBLIC_URL?: string;
}
