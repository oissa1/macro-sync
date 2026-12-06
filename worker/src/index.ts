import {
  handleGoogleCallback,
  handleGoogleLogin,
  handleMobileExchange,
  handleMobileLogout,
  handleWebLogout,
} from "./google_auth";
import { jsonResponse } from "./http";
import { handleMacroFactorImport } from "./import_xlsx";
import { logError } from "./log";
import { handleMcpEndpoint, handleMcpServerCard } from "./mcp";
import {
  handleAuthorizationServerMetadata,
  handleAuthorize,
  handleProtectedResourceMetadata,
  handleRegisterClient,
  handleRevokeToken,
  handleTokenEndpoint,
} from "./oauth";
import {
  handleApiStatus,
  handleDeleteSavedMeal,
  handleGetSavedMeals,
  handleHealthConnectSync,
  handleRetryFailedSync,
  handleSyncAck,
  handleUpdateTargetOverrides,
  handleUpsertSavedMeal,
} from "./sync";

function htmlPage(title: string, body: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="icon" type="image/png" href="/favicon.png"><link rel="apple-touch-icon" href="/icon-192.png"><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:680px;margin:48px auto;padding:0 20px;line-height:1.6;color:#111827;background:#fff}.brand{display:flex;align-items:center;gap:14px;margin-bottom:16px}.brand img{width:44px;height:44px;border-radius:10px}h1{font-size:1.6rem;margin:0}code{background:#f3f4f6;padding:2px 6px;border-radius:4px;word-break:break-all}a{color:#0d9488}.card{margin:24px 0;padding:20px;border:1px solid #e5e7eb;border-radius:14px;background:#f9fafb}.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:12px 20px;border-radius:10px;background:#0d9488;color:#fff;font-weight:600;text-decoration:none;transition:background-color .15s ease}.btn:hover,.btn:focus-visible{background:#0f766e;color:#fff}.meta{margin:12px 0 0;font-size:.9rem;color:#4b5563}</style></head><body><div class="brand"><img src="/icon-192.png" alt="MacroSync"><h1>${title}</h1></div>${body}</body></html>`,
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

const handler: ExportedHandler<Env> = {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // Landing & Privacy Policy pages (for Google OAuth branding)
      if (path === "/" && request.method === "GET") {
        return htmlPage(
          "MacroSync",
          `<p>Personal MacroFactor &harr; Android Health Connect &harr; AI Assistant (MCP) bridge.</p><div class="card"><a class="btn" href="/MacroSync.apk" download="MacroSync.apk">Download Android App (.apk)</a><p class="meta">Android 14+ &bull; ~3.3 MB &bull; Enable &ldquo;Install unknown apps&rdquo; when prompted (upgrades cleanly in place over existing installs).</p></div><p>Connect Gemini, Claude, or ChatGPT using <code>https://macros.omarissa.dev/mcp</code>.</p><p><a href="/privacy">Privacy Policy</a></p>`,
        );
      }
      if (path === "/privacy" && request.method === "GET") {
        return htmlPage(
          "MacroSync Privacy Policy",
          `<p>MacroSync uses Google Sign-In solely to identify your account (Google subject ID, email address, and display name) and isolate your nutrition, weight, macro target, and expenditure data from other users.</p><p>Your data is stored privately in Cloudflare D1, is never sold or shared with third parties, and is only accessed by the Android companion app and MCP clients you explicitly authorize.</p><p>You may revoke access or sign out at any time from the MacroSync Android app or your Google Account permissions page.</p>`,
        );
      }

      // Health check
      if (path === "/health" && request.method === "GET") {
        return jsonResponse({ ok: true, service: "macro-sync-worker" });
      }

      // OAuth 2.1 Discovery (RFC 9728 & RFC 8414)
      if (
        path === "/.well-known/oauth-protected-resource" ||
        path === "/.well-known/oauth-protected-resource/mcp"
      ) {
        return handleProtectedResourceMetadata(request, env);
      }
      if (path === "/.well-known/oauth-authorization-server") {
        return handleAuthorizationServerMetadata(request, env);
      }
      if (path === "/.well-known/mcp/server-card.json") {
        return handleMcpServerCard(request, env);
      }

      // Google Sign-In & Mobile Auth Endpoints
      if (path === "/auth/google/login") {
        return await handleGoogleLogin(request, env);
      }
      if (path === "/auth/google/callback") {
        return await handleGoogleCallback(request, env);
      }
      if (path === "/auth/mobile/exchange") {
        return await handleMobileExchange(request, env);
      }
      if (path === "/auth/mobile/logout") {
        return await handleMobileLogout(request, env);
      }
      if (path === "/auth/logout") {
        return handleWebLogout(request);
      }

      // OAuth 2.1 Endpoints
      if (path === "/oauth/register") {
        return await handleRegisterClient(request, env);
      }
      if (path === "/oauth/authorize") {
        return await handleAuthorize(request, env);
      }
      if (path === "/oauth/token") {
        return await handleTokenEndpoint(request, env);
      }
      if (path === "/oauth/revoke") {
        return await handleRevokeToken(request, env);
      }

      // Stateless Streamable HTTP MCP Endpoint
      if (path === "/mcp") {
        return await handleMcpEndpoint(request, env);
      }

      // Android Companion App Sync & Import API
      if (path === "/api/sync/health-connect") {
        return await handleHealthConnectSync(request, env);
      }
      if (path === "/api/sync/ack") {
        return await handleSyncAck(request, env);
      }
      if (path === "/api/sync/retry-failed") {
        return await handleRetryFailedSync(request, env);
      }
      if (path === "/api/saved-meals") {
        if (request.method === "POST" || request.method === "PUT") {
          return await handleUpsertSavedMeal(request, env);
        }
        return await handleGetSavedMeals(request, env);
      }
      if (path.startsWith("/api/saved-meals/")) {
        const mealId = path.slice("/api/saved-meals/".length);
        return await handleDeleteSavedMeal(request, env, mealId);
      }
      if (path === "/api/preferences/targets") {
        return await handleUpdateTargetOverrides(request, env);
      }
      if (path === "/api/import/macrofactor-xlsx") {
        return await handleMacroFactorImport(request, env);
      }
      if (path === "/api/status") {
        return await handleApiStatus(request, env);
      }

      return jsonResponse({ ok: false, error: "Not found." }, 404);
    } catch (err) {
      logError("unhandled_worker_error", {
        method: request.method,
        path,
        error: err instanceof Error ? err.message : String(err),
      });
      return jsonResponse({ ok: false, error: "Internal server error." }, 500);
    }
  },
};

export default handler;
