import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { pkceS256Challenge, randomBase64Url, signHs256Jwt, verifyHs256Jwt } from "../src/crypto";
import { parseMacroFactorWorkbook } from "../src/import_xlsx";
import worker from "../src/index";
import { buildRecordedIsoTimestamp } from "../src/time";
import { createMockExecutionContext, createTestEnv } from "./d1_sqlite_helper";

const BASE_URL = "https://macro-sync.example.workers.dev";

async function invoke(env: Env, path: string, init?: RequestInit): Promise<Response> {
  const req = new Request(`${BASE_URL}${path}`, init);
  return worker.fetch!(req, env, createMockExecutionContext());
}

async function performOAuthFlow(
  env: Env,
  scope = "macros:read macros:write",
): Promise<{
  clientId: string;
  accessToken: string;
  refreshToken: string;
}> {
  // 1. Dynamic Client Registration
  const regRes = await invoke(env, "/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Gemini Test Client",
      redirect_uris: ["https://gemini.google.com/oauth/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "none",
      scope,
    }),
  });
  expect(regRes.status).toBe(201);
  const regJson = (await regRes.json()) as { client_id: string };
  const clientId = regJson.client_id;
  expect(clientId.startsWith("msc_")).toBe(true);

  // 2. GET /oauth/authorize (PKCE S256)
  const verifier = randomBase64Url(32);
  const challenge = await pkceS256Challenge(verifier);
  const authUrl =
    `/oauth/authorize?client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent("https://gemini.google.com/oauth/callback")}` +
    `&response_type=code&code_challenge=${encodeURIComponent(challenge)}` +
    `&code_challenge_method=S256&scope=${encodeURIComponent(scope)}&state=xyz123`;

  const getAuthRes = await invoke(env, authUrl, { method: "GET" });
  expect(getAuthRes.status).toBe(200);
  const html = await getAuthRes.text();
  expect(html).toContain("Authorize Macro-Sync");
  expect(html).toContain("Trusted host: gemini.google.com");

  const csrfMatch = /name="csrf_token"\s+value="([^"]+)"/.exec(html);
  expect(csrfMatch).not.toBeNull();
  const csrfToken = csrfMatch![1]!;

  // 3. POST /oauth/authorize with OWNER_PASSPHRASE
  const form = new URLSearchParams();
  form.set("csrf_token", csrfToken);
  form.set("decision", "approve");
  form.set("passphrase", env.OWNER_PASSPHRASE);
  for (const s of scope.split(" ")) {
    form.append("scopes", s);
  }

  const postAuthRes = await invoke(env, "/oauth/authorize", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  expect(postAuthRes.status).toBe(302);
  const location = postAuthRes.headers.get("Location");
  expect(location).toBeTruthy();
  const redirectUrl = new URL(location!);
  expect(redirectUrl.searchParams.get("state")).toBe("xyz123");
  const code = redirectUrl.searchParams.get("code");
  expect(code).toBeTruthy();

  // 4. POST /oauth/token (authorization_code)
  const tokenBody = new URLSearchParams({
    grant_type: "authorization_code",
    code: code!,
    client_id: clientId,
    redirect_uri: "https://gemini.google.com/oauth/callback",
    code_verifier: verifier,
  });
  const tokenRes = await invoke(env, "/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenBody.toString(),
  });
  expect(tokenRes.status).toBe(200);
  const tokenJson = (await tokenRes.json()) as {
    access_token: string;
    refresh_token: string;
    token_type: string;
    scope: string;
  };
  expect(tokenJson.token_type).toBe("Bearer");
  expect(tokenJson.access_token).toBeTruthy();
  expect(tokenJson.refresh_token.startsWith("msr_")).toBe(true);

  return {
    clientId,
    accessToken: tokenJson.access_token,
    refreshToken: tokenJson.refresh_token,
  };
}

describe("OAuth 2.1 Discovery, PKCE & Refresh Token Rotation", () => {
  it("serves RFC 9728 and RFC 8414 discovery metadata", async () => {
    const env = createTestEnv();

    const prm1 = await invoke(env, "/.well-known/oauth-protected-resource");
    expect(prm1.status).toBe(200);
    const prm1Json = (await prm1.json()) as Record<string, unknown>;
    expect(prm1Json.resource).toBe(`${BASE_URL}/mcp`);
    expect(prm1Json.authorization_servers).toEqual([BASE_URL]);
    expect(prm1Json.scopes_supported).toEqual(["macros:read", "macros:write"]);

    const prm2 = await invoke(env, "/.well-known/oauth-protected-resource/mcp");
    expect(prm2.status).toBe(200);
    expect(await prm2.json()).toEqual(prm1Json);

    const asm = await invoke(env, "/.well-known/oauth-authorization-server");
    expect(asm.status).toBe(200);
    const asmJson = (await asm.json()) as Record<string, unknown>;
    expect(asmJson.issuer).toBe(BASE_URL);
    expect(asmJson.authorization_endpoint).toBe(`${BASE_URL}/oauth/authorize`);
    expect(asmJson.token_endpoint).toBe(`${BASE_URL}/oauth/token`);
    expect(asmJson.registration_endpoint).toBe(`${BASE_URL}/oauth/register`);
    expect(asmJson.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("completes PKCE S256 flow, rotates refresh tokens, and revokes family on reuse", async () => {
    const env = createTestEnv();
    const { clientId, refreshToken } = await performOAuthFlow(env);

    // Rotate refresh token
    const refreshRes1 = await invoke(env, "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
      }).toString(),
    });
    expect(refreshRes1.status).toBe(200);
    const rotated = (await refreshRes1.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(rotated.refresh_token).not.toBe(refreshToken);

    // Reuse old refresh token -> must fail AND revoke the rotated token too
    const reuseRes = await invoke(env, "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
      }).toString(),
    });
    expect(reuseRes.status).toBe(400);

    // Now the rotated token must also be revoked
    const afterReuseRes = await invoke(env, "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: rotated.refresh_token,
        client_id: clientId,
      }).toString(),
    });
    expect(afterReuseRes.status).toBe(400);
  });
});

describe("MCP 2026-07-28 & 2025-11-25 Protocol + Tools", () => {
  it("returns 401 with RFC 9728 WWW-Authenticate on unauthenticated /mcp and 405 on GET", async () => {
    const env = createTestEnv();

    const unauth = await invoke(env, "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("WWW-Authenticate")).toContain(
      `resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource"`,
    );

    const getRes = await invoke(env, "/mcp", { method: "GET" });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("Allow")).toBe("POST, OPTIONS");
  });

  it("handles 2026-07-28 server/discover, tools/list, and tool calls with mirrored headers", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");

    // 1. Modern server/discover (2026-07-28)
    const discoverRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "server/discover",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "disc-1",
        method: "server/discover",
        params: {
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
        },
      }),
    });
    expect(discoverRes.status).toBe(200);
    const discoverJson = (await discoverRes.json()) as {
      result: { resultType: string; supportedVersions: string[] };
    };
    expect(discoverJson.result.resultType).toBe("complete");
    expect(discoverJson.result.supportedVersions).toContain("2026-07-28");
    expect(discoverJson.result.supportedVersions).toContain("2025-11-25");

    // 2. Legacy 2025-11-25 initialize + notifications/initialized
    const initRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { protocolVersion: string } };
    expect(initJson.result.protocolVersion).toBe("2025-11-25");

    const notifRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifRes.status).toBe(202);

    // 3. Call update_targets_and_expenditure
    const updateRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "update_targets_and_expenditure",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
          name: "update_targets_and_expenditure",
          arguments: {
            targets: {
              allDays: { calories: 2500, proteinGrams: 180, carbsGrams: 260, fatGrams: 80 },
            },
            expenditureKcal: 2850,
            trendWeightKg: 81.4,
            goalType: "lose",
            date: "2026-12-02",
          },
        },
      }),
    });
    expect(updateRes.status).toBe(200);
    const updateJson = (await updateRes.json()) as {
      result: { structuredContent: { updated: boolean; targetsUpdated: number } };
    };
    expect(updateJson.result.structuredContent.updated).toBe(true);
    expect(updateJson.result.structuredContent.targetsUpdated).toBe(7);

    // 4. Call log_food
    const logFoodRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "log_food",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
          name: "log_food",
          arguments: {
            name: "Chicken & Rice Bowl",
            calories: 650,
            proteinGrams: 55,
            carbsGrams: 70,
            fatGrams: 14,
            mealType: "lunch",
            date: "2026-12-02",
            time: "12:30",
          },
        },
      }),
    });
    expect(logFoodRes.status).toBe(200);
    const logFoodJson = (await logFoodRes.json()) as {
      result: {
        structuredContent: {
          queued: boolean;
          updatedDay: { consumed: { calories: number }; remaining: { calories: number } };
        };
      };
    };
    expect(logFoodJson.result.structuredContent.queued).toBe(true);
    expect(logFoodJson.result.structuredContent.updatedDay.consumed.calories).toBe(650);
    expect(logFoodJson.result.structuredContent.updatedDay.remaining.calories).toBe(1850);

    // 5. Call get_today_summary for 2026-12-02
    const summaryRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "get_today_summary",
          arguments: { date: "2026-12-02" },
        },
      }),
    });
    expect(summaryRes.status).toBe(200);
    const summaryJson = (await summaryRes.json()) as {
      result: {
        structuredContent: {
          consumed: { calories: number; proteinGrams: number };
          remaining: { calories: number };
          latestExpenditure: { expenditureKcal: number };
          pendingMealCount: number;
        };
      };
    };
    expect(summaryJson.result.structuredContent.consumed.calories).toBe(650);
    expect(summaryJson.result.structuredContent.consumed.proteinGrams).toBe(55);
    expect(summaryJson.result.structuredContent.remaining.calories).toBe(1850);
    expect(summaryJson.result.structuredContent.latestExpenditure.expenditureKcal).toBe(2850);
    expect(summaryJson.result.structuredContent.pendingMealCount).toBe(1);
  });

  it("enforces macros:write scope on write tools", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read");

    const res = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Apple",
            calories: 95,
            proteinGrams: 0.5,
            carbsGrams: 25,
            fatGrams: 0.3,
          },
        },
      }),
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
    expect(res.headers.get("WWW-Authenticate")).toContain('scope="macros:write"');
  });
});

describe("Health Connect Sync + Ack Roundtrip", () => {
  it("syncs nutrition/weights, returns pending writes, and acknowledges them", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");

    // Queue a food entry via MCP
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Whey Shake",
            calories: 150,
            proteinGrams: 30,
            carbsGrams: 3,
            fatGrams: 2,
            date: "2026-12-02",
          },
        },
      }),
    });

    // Android companion calls POST /api/sync/health-connect
    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        timezone: "America/Los_Angeles",
        nutrition: [
          {
            hcRecordId: "hc-nut-1",
            date: "2026-12-02",
            startTime: "2026-12-02T08:00:00Z",
            name: "Oatmeal & Berries",
            mealType: "breakfast",
            calories: 420,
            proteinGrams: 18,
            carbsGrams: 68,
            fatGrams: 8,
            fiberGrams: 9,
            sourceApp: "com.sbs.strength",
          },
        ],
        weights: [
          {
            hcRecordId: "hc-wt-1",
            date: "2026-12-02",
            recordedAt: "2026-12-02T07:15:00Z",
            weightKg: 81.2,
            sourceApp: "com.withings.wiscale2",
          },
        ],
      }),
    });

    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      ok: boolean;
      upsertedNutrition: number;
      upsertedWeights: number;
      pendingWrites: Array<{ id: string; kind: string; payload: { name: string } }>;
    };
    expect(syncJson.ok).toBe(true);
    expect(syncJson.upsertedNutrition).toBe(1);
    expect(syncJson.upsertedWeights).toBe(1);
    expect(syncJson.pendingWrites).toHaveLength(1);
    expect(syncJson.pendingWrites[0]!.payload.name).toBe("Whey Shake");

    // Acknowledge the pending write
    const ackRes = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [
          {
            id: syncJson.pendingWrites[0]!.id,
            status: "applied",
            hcRecordId: "hc-nut-from-gemini-1",
          },
        ],
      }),
    });
    expect(ackRes.status).toBe(200);
    const ackJson = (await ackRes.json()) as { ok: boolean; acknowledged: number };
    expect(ackJson.ok).toBe(true);
    expect(ackJson.acknowledged).toBe(1);

    // Subsequent sync should return 0 pending writes
    const syncRes2 = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    const syncJson2 = (await syncRes2.json()) as { pendingWrites: unknown[] };
    expect(syncJson2.pendingWrites).toHaveLength(0);

    // Check /api/status
    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { ok: boolean; pendingWriteCount: number };
    expect(statusJson.ok).toBe(true);
    expect(statusJson.pendingWriteCount).toBe(0);
  });
});

describe("MacroFactor XLSX Importer", () => {
  it("parses synthetic MacroFactor workbook and upserts targets, expenditure, and weights", async () => {
    const env = createTestEnv();

    const wb = XLSX.utils.book_new();

    const programSheet = XLSX.utils.json_to_sheet([
      { Day: "Monday", "Day Type": "Training", Calories: 2600, Protein: 185, Carbs: 290, Fat: 75 },
      { Day: "Tuesday", "Day Type": "Rest", Calories: 2300, Protein: 185, Carbs: 215, Fat: 75 },
      { Day: "Wednesday", "Day Type": "Training", Calories: 2600, Protein: 185, Carbs: 290, Fat: 75 },
    ]);
    XLSX.utils.book_append_sheet(wb, programSheet, "Macro Program");

    const expSheet = XLSX.utils.json_to_sheet([
      {
        Date: "2026-12-01",
        "Expenditure (kcal)": 2840,
        "Trend Weight (lbs)": 179.5,
        "Goal Type": "Lose",
        "Target Weight (lbs)": 172.0,
      },
      {
        Date: "2026-12-02",
        "Expenditure (kcal)": 2855,
        "Trend Weight (lbs)": 179.2,
        "Goal Type": "Lose",
        "Target Weight (lbs)": 172.0,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, expSheet, "Expenditure");

    const weightSheet = XLSX.utils.json_to_sheet([
      { Date: "2026-12-01", "Scale Weight (lbs)": 179.8 },
      { Date: "2026-12-02", "Scale Weight (lbs)": 178.9 },
    ]);
    XLSX.utils.book_append_sheet(wb, weightSheet, "Scale Weight");

    const xlsxArray = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

    const importRes = await invoke(env, "/api/import/macrofactor-xlsx", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "X-Filename": "MacroFactor-Export.xlsx",
      },
      body: new Uint8Array(xlsxArray),
    });

    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as {
      ok: boolean;
      sheetsFound: string[];
      targetsUpdated: number;
      expenditureRows: number;
      weightRows: number;
      latestExpenditureKcal: number;
      latestTrendWeightKg: number;
    };
    expect(importJson.ok).toBe(true);
    expect(importJson.sheetsFound).toEqual(["Macro Program", "Expenditure", "Scale Weight"]);
    expect(importJson.targetsUpdated).toBe(3);
    expect((importJson as Record<string, unknown>).targetRows).toBe(3);
    expect(importJson.expenditureRows).toBe(2);
    expect(importJson.weightRows).toBe(2);
    expect(importJson.latestExpenditureKcal).toBe(2855);
    expect(importJson.latestTrendWeightKg).toBeCloseTo(179.2 / 2.20462262185, 2);
  });

  it("preserves Macro Program targets over dated sheets regardless of sheet order", () => {
    const wb = XLSX.utils.book_new();
    const programSheet = XLSX.utils.json_to_sheet([
      { Day: "Wednesday", "Day Type": "Training", Calories: 2600, Protein: 185, Carbs: 290, Fat: 75 },
    ]);
    XLSX.utils.book_append_sheet(wb, programSheet, "Macro Program");

    // 2026-12-02 is a Wednesday; dated sheet comes AFTER Macro Program
    const datedSheet = XLSX.utils.json_to_sheet([
      {
        Date: "2026-12-02",
        "Target Calories": 2100,
        "Target Protein (g)": 160,
        "Target Carbs (g)": 200,
        "Target Fat (g)": 60,
      },
    ]);
    XLSX.utils.book_append_sheet(wb, datedSheet, "Quick Export");

    const xlsxArray = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const parsed = parseMacroFactorWorkbook(new Uint8Array(xlsxArray), "export.xlsx");
    // Wednesday = 2 (Mon=0)
    expect(parsed.targets.get(2)?.calories).toBe(2600);
    expect(parsed.targets.get(2)?.proteinGrams).toBe(185);
  });
});

describe("Security & Correctness Regression Tests", () => {
  it("fails closed (HTTP 500 / throws) when JWT_SECRET is unset, empty, or too short", async () => {
    const dummyClaims = {
      iss: BASE_URL,
      sub: "owner",
      aud: `${BASE_URL}/mcp`,
      client_id: "msc_test",
      scope: "macros:read",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      jti: "abc",
    };

    await expect(signHs256Jwt(dummyClaims, "")).rejects.toThrow(/JWT_SECRET/);
    await expect(signHs256Jwt(dummyClaims, "short-secret")).rejects.toThrow(/JWT_SECRET/);
    await expect(
      verifyHs256Jwt("a.b.c", "", { issuer: BASE_URL, audiences: [`${BASE_URL}/mcp`] }),
    ).rejects.toThrow(/JWT_SECRET/);

    const envEmpty = createTestEnv({ JWT_SECRET: "" });
    const mcpResEmpty = await invoke(envEmpty, "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer a.b.c",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(mcpResEmpty.status).toBe(500);

    const envUnset = createTestEnv({ JWT_SECRET: undefined as unknown as string });
    const mcpResUnset = await invoke(envUnset, "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer a.b.c",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(mcpResUnset.status).toBe(500);
  });

  it("accepts nutrition records with omitted or null name in /api/sync/health-connect", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");

    const syncRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-unnamed-1",
            date: "2026-12-02",
            startTime: "2026-12-02T16:00:00Z",
            calories: 300,
            proteinGrams: 25,
            carbsGrams: 30,
            fatGrams: 8,
          },
          {
            hcRecordId: "hc-null-name-2",
            date: "2026-12-02",
            startTime: "2026-12-02T17:00:00Z",
            name: null,
            calories: 200,
            proteinGrams: 15,
            carbsGrams: 20,
            fatGrams: 5,
          },
        ],
      }),
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as { upsertedNutrition: number };
    expect(syncJson.upsertedNutrition).toBe(2);

    const logRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_food_log", arguments: { date: "2026-12-02" } },
      }),
    });
    expect(logRes.status).toBe(200);
    const logJson = (await logRes.json()) as {
      result: { structuredContent: { syncedEntries: Array<{ id: string; name: string }> } };
    };
    expect(logJson.result.structuredContent.syncedEntries).toHaveLength(2);
    expect(logJson.result.structuredContent.syncedEntries[0]!.name).toBe("Food Entry");
    expect(logJson.result.structuredContent.syncedEntries[1]!.name).toBe("Food Entry");
  });

  it("eliminates pending-write disappearance gap on ack and prevents double-counting on subsequent sync", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");

    const callSummary = async () => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: { name: "get_today_summary", arguments: { date: "2026-12-02" } },
        }),
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        result: {
          structuredContent: {
            consumed: { calories: number; proteinGrams: number };
            pendingMealCount: number;
            meals: Array<{ id: string; name: string; status: string }>;
          };
        };
      };
      return json.result.structuredContent;
    };

    // 1. log_food via MCP
    await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "log_food",
          arguments: {
            name: "Greek Yogurt",
            calories: 220,
            proteinGrams: 22,
            carbsGrams: 18,
            fatGrams: 6,
            date: "2026-12-02",
            time: "08:00",
          },
        },
      }),
    });

    // 2. Sync fetches pending write
    const syncRes1 = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    const syncJson1 = (await syncRes1.json()) as {
      pendingWrites: Array<{ id: string }>;
    };
    expect(syncJson1.pendingWrites).toHaveLength(1);
    const pendingId = syncJson1.pendingWrites[0]!.id;

    // 3. Ack pending write with hcRecordId
    const ackRes = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [{ id: pendingId, status: "applied", hcRecordId: "hc-yogurt-1" }],
      }),
    });
    expect(ackRes.status).toBe(200);

    // 4. Immediately call get_today_summary: meal MUST still be present (no disappearance gap)
    const afterAck = await callSummary();
    expect(afterAck.consumed.calories).toBe(220);
    expect(afterAck.consumed.proteinGrams).toBe(22);
    expect(afterAck.pendingMealCount).toBe(0);
    expect(afterAck.meals).toHaveLength(1);
    expect(afterAck.meals[0]!.id).toBe("hc-yogurt-1");

    // 5. Subsequent /api/sync/health-connect sends the same hcRecordId -> must be counted ONCE
    const syncRes2 = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-yogurt-1",
            date: "2026-12-02",
            startTime: "2026-12-02T16:00:00.000Z",
            name: "Greek Yogurt",
            calories: 220,
            proteinGrams: 22,
            carbsGrams: 18,
            fatGrams: 6,
            sourceApp: "com.macrosync.companion",
          },
        ],
      }),
    });
    expect(syncRes2.status).toBe(200);

    const afterResync = await callSummary();
    expect(afterResync.consumed.calories).toBe(220);
    expect(afterResync.consumed.proteinGrams).toBe(22);
    expect(afterResync.meals).toHaveLength(1);
  });

  it("converts local wall-clock time to true UTC in buildRecordedIsoTimestamp and defaults past dates to local noon", () => {
    // Winter (PST, UTC-8)
    expect(buildRecordedIsoTimestamp("2026-12-02", "07:30", "America/Los_Angeles")).toBe(
      "2026-12-02T15:30:00.000Z",
    );
    // Summer (PDT, UTC-7)
    expect(buildRecordedIsoTimestamp("2026-07-15", "07:30", "America/Los_Angeles")).toBe(
      "2026-07-15T14:30:00.000Z",
    );
    // Past date without time -> noon local time in America/Los_Angeles (PST, UTC-8 -> 20:00Z)
    expect(buildRecordedIsoTimestamp("2025-01-15", undefined, "America/Los_Angeles")).toBe(
      "2025-01-15T20:00:00.000Z",
    );
  });

  it("returns both structured and flat fields in GET /api/status", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");

    await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        weights: [
          {
            hcRecordId: "hc-wt-status-1",
            date: "2026-12-02",
            recordedAt: "2026-12-02T15:00:00Z",
            weightKg: 80.5,
          },
        ],
      }),
    });

    const statusResNull = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}` },
    });
    expect(statusResNull.status).toBe(200);
    const jsonNull = (await statusResNull.json()) as Record<string, unknown>;
    expect(jsonNull.ok).toBe(true);
    expect(typeof jsonNull.date).toBe("string");
    expect(jsonNull.date).toBe(jsonNull.todayDate);
    expect(jsonNull.consumed).toEqual({
      calories: jsonNull.todayCalories,
      proteinGrams: jsonNull.todayProteinGrams,
      carbsGrams: jsonNull.todayCarbsGrams,
      fatGrams: jsonNull.todayFatGrams,
    });
    expect(jsonNull.latestWeightKg).toBe(80.5);
    expect(jsonNull.pendingWritesCount).toBe(0);
    expect(jsonNull.pendingWriteCount).toBe(0);
    expect(jsonNull.expenditureKcal).toBeNull();
    expect(jsonNull.target).toBeNull();
    expect(jsonNull.todayTargetCalories).toBeNull();
    expect(jsonNull.todayTargetProteinGrams).toBeNull();
    expect(jsonNull.todayTargetCarbsGrams).toBeNull();
    expect(jsonNull.todayTargetFatGrams).toBeNull();

    // Populate daily targets and verify both nested target and flat todayTarget* fields
    const updateTargetsRes = await invoke(env, "/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "update_targets_and_expenditure",
          arguments: {
            targets: {
              allDays: { calories: 2400, proteinGrams: 185, carbsGrams: 250, fatGrams: 70 },
            },
          },
        },
      }),
    });
    expect(updateTargetsRes.status).toBe(200);

    const statusRes = await invoke(env, "/api/status", {
      method: "GET",
      headers: { Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}` },
    });
    expect(statusRes.status).toBe(200);
    const json = (await statusRes.json()) as Record<string, unknown>;
    expect(json.target).toEqual({
      calories: 2400,
      proteinGrams: 185,
      carbsGrams: 250,
      fatGrams: 70,
    });
    expect(json.todayTargetCalories).toBe(2400);
    expect(json.todayTargetProteinGrams).toBe(185);
    expect(json.todayTargetCarbsGrams).toBe(250);
    expect(json.todayTargetFatGrams).toBe(70);
  });

  it("prevents retried or late /api/sync/ack from overwriting updated or soft-deleted nutrition_entries", async () => {
    const env = createTestEnv();
    const { accessToken } = await performOAuthFlow(env, "macros:read macros:write");

    const logFood = async (name: string, calories: number) => {
      const res = await invoke(env, "/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "log_food",
            arguments: {
              name,
              calories,
              proteinGrams: 20,
              carbsGrams: 30,
              fatGrams: 5,
              date: "2026-12-02",
              time: "09:00",
            },
          },
        }),
      });
      expect(res.status).toBe(200);
    };

    // Queue two pending food writes
    await logFood("Original Edited Meal", 300);
    await logFood("Original Deleted Meal", 400);

    const syncPendingRes = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nutrition: [], weights: [] }),
    });
    expect(syncPendingRes.status).toBe(200);
    const { pendingWrites } = (await syncPendingRes.json()) as {
      pendingWrites: Array<{ id: string; payload: { name: string } }>;
    };
    expect(pendingWrites).toHaveLength(2);
    const editedPendingId = pendingWrites.find((p) => p.payload.name === "Original Edited Meal")!.id;
    const deletedPendingId = pendingWrites.find((p) => p.payload.name === "Original Deleted Meal")!.id;

    // 1. Ack the first write normally
    const ack1 = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [{ id: editedPendingId, status: "applied", hcRecordId: "hc-edited-1" }],
      }),
    });
    expect(ack1.status).toBe(200);

    // 2. Health Connect sync delivers an authoritative edit for hc-edited-1,
    //    AND inserts + soft-deletes hc-deleted-2 BEFORE its first ack arrives (late ack case)
    const hcSyncUpdate = await invoke(env, "/api/sync/health-connect", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        nutrition: [
          {
            hcRecordId: "hc-edited-1",
            date: "2026-12-02",
            startTime: "2026-12-02T17:00:00.000Z",
            name: "Authoritative Edited Meal",
            calories: 550,
            proteinGrams: 45,
            carbsGrams: 50,
            fatGrams: 15,
            sourceApp: "com.sbs.strength",
          },
          {
            hcRecordId: "hc-deleted-2",
            date: "2026-12-02",
            startTime: "2026-12-02T17:05:00.000Z",
            name: "Original Deleted Meal",
            calories: 400,
            proteinGrams: 20,
            carbsGrams: 30,
            fatGrams: 5,
            sourceApp: "com.macrosync.companion",
          },
        ],
        deletedNutritionIds: ["hc-deleted-2"],
      }),
    });
    expect(hcSyncUpdate.status).toBe(200);

    // 3. Retry ack for editedPendingId (already applied) AND send late ack for deletedPendingId (still pending)
    const lateAndRetryAck = await invoke(env, "/api/sync/ack", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.DEVICE_SYNC_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        results: [
          { id: editedPendingId, status: "applied", hcRecordId: "hc-edited-1" },
          { id: deletedPendingId, status: "applied", hcRecordId: "hc-deleted-2" },
        ],
      }),
    });
    expect(lateAndRetryAck.status).toBe(200);

    // Verify hc-edited-1 kept the authoritative Health Connect values
    const editedRow = await env.DB.prepare(
      "SELECT name, calories, protein_g, deleted FROM nutrition_entries WHERE id = ?",
    )
      .bind("hc-edited-1")
      .first<{ name: string; calories: number; protein_g: number; deleted: number }>();
    expect(editedRow).toEqual({
      name: "Authoritative Edited Meal",
      calories: 550,
      protein_g: 45,
      deleted: 0,
    });

    // Verify hc-deleted-2 remained soft-deleted (not resurrected by late ack)
    const deletedRow = await env.DB.prepare(
      "SELECT deleted FROM nutrition_entries WHERE id = ?",
    )
      .bind("hc-deleted-2")
      .first<{ deleted: number }>();
    expect(deletedRow).toEqual({ deleted: 1 });

    // Verify deletedPendingId was still marked 'applied' in pending_writes
    const pendingStatus = await env.DB.prepare("SELECT status FROM pending_writes WHERE id = ?")
      .bind(deletedPendingId)
      .first<{ status: string }>();
    expect(pendingStatus).toEqual({ status: "applied" });
  });

  it("rejects /oauth/authorize when requesting scopes beyond client registered scope", async () => {
    const env = createTestEnv();
    const regRes = await invoke(env, "/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Read-Only Client",
        redirect_uris: ["https://gemini.google.com/oauth/callback"],
        scope: "macros:read",
      }),
    });
    expect(regRes.status).toBe(201);
    const { client_id: clientId } = (await regRes.json()) as { client_id: string };

    const challenge = await pkceS256Challenge(randomBase64Url(32));
    const authRes = await invoke(
      env,
      `/oauth/authorize?client_id=${encodeURIComponent(clientId)}` +
        `&redirect_uri=${encodeURIComponent("https://gemini.google.com/oauth/callback")}` +
        `&response_type=code&code_challenge=${encodeURIComponent(challenge)}` +
        `&code_challenge_method=S256&scope=${encodeURIComponent("macros:read macros:write")}`,
      { method: "GET" },
    );
    expect(authRes.status).toBe(400);
    const errJson = (await authRes.json()) as { error: string };
    expect(errJson.error).toBe("invalid_scope");
  });
});
