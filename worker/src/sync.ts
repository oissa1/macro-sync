import { timingSafeEqualStrings } from "./crypto";
import { batchInChunks } from "./db";
import { BodyTooLargeError, corsPreflight, jsonResponse, readTextWithLimit } from "./http";
import { logInfo, logWarn } from "./log";
import {
  formatDateInTimezone,
  getDayOfWeekMon0,
  getUserTimezone,
  isValidDateString,
  isValidTimezone,
} from "./time";
import type {
  DailyTargetRow,
  ExpenditureRow,
  PendingNutritionPayload,
  PendingWeightPayload,
  PendingWriteRow,
  WeightEntryRow,
} from "./types";

const MAX_SYNC_BODY_BYTES = 5 * 1024 * 1024; // 5 MB

export async function verifyDeviceAuth(request: Request, env: Env): Promise<Response | null> {
  const expected = env.DEVICE_SYNC_TOKEN ?? "";
  if (!expected) {
    return jsonResponse({ ok: false, error: "DEVICE_SYNC_TOKEN is not configured." }, 500);
  }
  const header = request.headers.get("Authorization") ?? "";
  const trimmed = header.trim();
  const spaceIdx = trimmed.indexOf(" ");
  if (spaceIdx <= 0) {
    return jsonResponse({ ok: false, error: "Missing or malformed Authorization header." }, 401);
  }
  const scheme = trimmed.slice(0, spaceIdx).toLowerCase();
  const token = trimmed.slice(spaceIdx + 1).trim();
  if (scheme !== "bearer" || !token) {
    return jsonResponse({ ok: false, error: "Invalid Bearer token." }, 401);
  }
  const ok = await timingSafeEqualStrings(token, expected);
  if (!ok) {
    logWarn("device_auth_failed", { path: new URL(request.url).pathname });
    return jsonResponse({ ok: false, error: "Unauthorized." }, 401);
  }
  return null;
}

interface SyncNutritionItem {
  hcRecordId: string;
  date: string;
  startTime: string;
  endTime?: string;
  name?: string | null;
  mealType?: string;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
  fiberGrams?: number;
  sourceApp?: string;
}

interface SyncWeightItem {
  hcRecordId: string;
  date: string;
  recordedAt: string;
  weightKg: number;
  sourceApp?: string;
}

interface HealthConnectSyncRequest {
  syncedAt?: string;
  timezone?: string;
  nutrition?: SyncNutritionItem[];
  weights?: SyncWeightItem[];
  deletedNutritionIds?: string[];
  deletedWeightIds?: string[];
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export async function handleHealthConnectSync(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST required." }, 405);

  const authErr = await verifyDeviceAuth(request, env);
  if (authErr) return authErr;

  let rawText: string;
  try {
    rawText = await readTextWithLimit(request, MAX_SYNC_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonResponse({ ok: false, error: "Payload too large (max 5 MB)." }, 413);
    }
    throw err;
  }

  let body: HealthConnectSyncRequest;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "Expected JSON object." }, 400);
    }
    body = parsed as HealthConnectSyncRequest;
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  const nowIso = new Date().toISOString();
  const syncedAt =
    typeof body.syncedAt === "string" && body.syncedAt.trim() ? body.syncedAt.trim() : nowIso;

  const statements: D1PreparedStatement[] = [];
  let upsertedNutrition = 0;
  let upsertedWeights = 0;
  let deletedNutrition = 0;
  let deletedWeights = 0;

  if (Array.isArray(body.nutrition)) {
    for (const item of body.nutrition) {
      if (
        !item ||
        typeof item.hcRecordId !== "string" ||
        !item.hcRecordId.trim() ||
        typeof item.date !== "string" ||
        !isValidDateString(item.date) ||
        typeof item.startTime !== "string" ||
        !item.startTime.trim() ||
        !isFiniteNumber(item.calories) ||
        !isFiniteNumber(item.proteinGrams) ||
        !isFiniteNumber(item.carbsGrams) ||
        !isFiniteNumber(item.fatGrams)
      ) {
        continue;
      }
      const fiber = isFiniteNumber(item.fiberGrams) ? item.fiberGrams : 0;
      const normalizedName =
        typeof item.name === "string" && item.name.trim() ? item.name.trim() : "Food Entry";
      statements.push(
        env.DB.prepare(
          `INSERT INTO nutrition_entries
            (id, date, start_time, end_time, name, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, source_app, deleted, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT(id) DO UPDATE SET
            date = excluded.date,
            start_time = excluded.start_time,
            end_time = excluded.end_time,
            name = excluded.name,
            meal_type = excluded.meal_type,
            calories = excluded.calories,
            protein_g = excluded.protein_g,
            carbs_g = excluded.carbs_g,
            fat_g = excluded.fat_g,
            fiber_g = excluded.fiber_g,
            source_app = excluded.source_app,
            deleted = 0,
            updated_at = excluded.updated_at`,
        ).bind(
          item.hcRecordId.trim(),
          item.date,
          item.startTime.trim(),
          typeof item.endTime === "string" && item.endTime.trim() ? item.endTime.trim() : null,
          normalizedName,
          typeof item.mealType === "string" && item.mealType.trim() ? item.mealType.trim() : null,
          item.calories,
          item.proteinGrams,
          item.carbsGrams,
          item.fatGrams,
          fiber,
          typeof item.sourceApp === "string" && item.sourceApp.trim() ? item.sourceApp.trim() : null,
          nowIso,
        ),
      );
      upsertedNutrition++;
    }
  }

  if (Array.isArray(body.weights)) {
    for (const item of body.weights) {
      if (
        !item ||
        typeof item.hcRecordId !== "string" ||
        !item.hcRecordId.trim() ||
        typeof item.date !== "string" ||
        !isValidDateString(item.date) ||
        typeof item.recordedAt !== "string" ||
        !item.recordedAt.trim() ||
        !isFiniteNumber(item.weightKg) ||
        item.weightKg <= 0
      ) {
        continue;
      }
      statements.push(
        env.DB.prepare(
          `INSERT INTO weight_entries
            (id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT(id) DO UPDATE SET
            date = excluded.date,
            recorded_at = excluded.recorded_at,
            weight_kg = excluded.weight_kg,
            source_app = excluded.source_app,
            deleted = 0,
            updated_at = excluded.updated_at`,
        ).bind(
          item.hcRecordId.trim(),
          item.date,
          item.recordedAt.trim(),
          item.weightKg,
          typeof item.sourceApp === "string" && item.sourceApp.trim() ? item.sourceApp.trim() : null,
          nowIso,
        ),
      );
      upsertedWeights++;
    }
  }

  if (Array.isArray(body.deletedNutritionIds)) {
    for (const id of body.deletedNutritionIds) {
      if (typeof id !== "string" || !id.trim()) continue;
      statements.push(
        env.DB.prepare(
          "UPDATE nutrition_entries SET deleted = 1, updated_at = ? WHERE id = ?",
        ).bind(nowIso, id.trim()),
      );
      deletedNutrition++;
    }
  }

  if (Array.isArray(body.deletedWeightIds)) {
    for (const id of body.deletedWeightIds) {
      if (typeof id !== "string" || !id.trim()) continue;
      statements.push(
        env.DB.prepare(
          "UPDATE weight_entries SET deleted = 1, updated_at = ? WHERE id = ?",
        ).bind(nowIso, id.trim()),
      );
      deletedWeights++;
    }
  }

  statements.push(
    env.DB.prepare(
      `INSERT INTO sync_meta (key, value, updated_at) VALUES ('last_hc_sync_at', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(syncedAt, nowIso),
  );

  if (typeof body.timezone === "string" && isValidTimezone(body.timezone.trim())) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO sync_meta (key, value, updated_at) VALUES ('timezone', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).bind(body.timezone.trim(), nowIso),
    );
  }

  if (statements.length > 0) {
    await batchInChunks(env.DB, statements, 100);
  }

  const pendingResult = await env.DB.prepare(
    `SELECT id, kind, payload_json, created_at
     FROM pending_writes
     WHERE status = 'pending'
     ORDER BY created_at ASC`,
  ).all<Pick<PendingWriteRow, "id" | "kind" | "payload_json" | "created_at">>();

  const pendingWrites = (pendingResult.results ?? []).map((row) => {
    let payload: unknown = {};
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      payload = {};
    }
    return {
      id: row.id,
      kind: row.kind,
      payload,
      createdAt: row.created_at,
    };
  });

  logInfo("health_connect_sync", {
    upsertedNutrition,
    upsertedWeights,
    deletedNutrition,
    deletedWeights,
    pendingWriteCount: pendingWrites.length,
  });

  return jsonResponse({
    ok: true,
    upsertedNutrition,
    upsertedWeights,
    deletedNutrition,
    deletedWeights,
    pendingWrites,
  });
}

interface AckItem {
  id: string;
  status: "applied" | "failed";
  hcRecordId?: string;
  error?: string;
}

export async function handleSyncAck(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST required." }, 405);

  const authErr = await verifyDeviceAuth(request, env);
  if (authErr) return authErr;

  let rawText: string;
  try {
    rawText = await readTextWithLimit(request, 512 * 1024);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonResponse({ ok: false, error: "Payload too large." }, 413);
    }
    throw err;
  }

  let body: { results?: AckItem[] };
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "Expected JSON object." }, 400);
    }
    body = parsed as { results?: AckItem[] };
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body." }, 400);
  }

  if (!Array.isArray(body.results)) {
    return jsonResponse({ ok: false, error: "'results' must be an array." }, 400);
  }

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  let acknowledged = 0;

  for (const item of body.results) {
    if (
      !item ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      (item.status !== "applied" && item.status !== "failed")
    ) {
      continue;
    }
    const pendingId = item.id.trim();
    const hcRecordId =
      typeof item.hcRecordId === "string" && item.hcRecordId.trim() ? item.hcRecordId.trim() : null;

    if (item.status === "applied" && hcRecordId) {
      const pendingRow = await env.DB.prepare(
        "SELECT kind, payload_json FROM pending_writes WHERE id = ? AND status = 'pending'",
      )
        .bind(pendingId)
        .first<Pick<PendingWriteRow, "kind" | "payload_json">>();

      if (pendingRow) {
        try {
          if (pendingRow.kind === "nutrition") {
            const payload = JSON.parse(pendingRow.payload_json) as PendingNutritionPayload;
            if (
              typeof payload.date === "string" &&
              isValidDateString(payload.date) &&
              typeof payload.startTime === "string" &&
              payload.startTime.trim() &&
              isFiniteNumber(payload.calories) &&
              isFiniteNumber(payload.proteinGrams) &&
              isFiniteNumber(payload.carbsGrams) &&
              isFiniteNumber(payload.fatGrams)
            ) {
              const normalizedName =
                typeof payload.name === "string" && payload.name.trim()
                  ? payload.name.trim()
                  : "Food Entry";
              const fiber = isFiniteNumber(payload.fiberGrams) ? payload.fiberGrams : 0;
              statements.push(
                env.DB.prepare(
                  `INSERT INTO nutrition_entries
                    (id, date, start_time, end_time, name, meal_type, calories, protein_g, carbs_g, fat_g, fiber_g, source_app, deleted, updated_at)
                   VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'macro-sync-pending', 0, ?)
                   ON CONFLICT(id) DO NOTHING`,
                ).bind(
                  hcRecordId,
                  payload.date,
                  payload.startTime.trim(),
                  normalizedName,
                  typeof payload.mealType === "string" && payload.mealType.trim()
                    ? payload.mealType.trim()
                    : null,
                  payload.calories,
                  payload.proteinGrams,
                  payload.carbsGrams,
                  payload.fatGrams,
                  fiber,
                  nowIso,
                ),
              );
            }
          } else if (pendingRow.kind === "weight") {
            const payload = JSON.parse(pendingRow.payload_json) as PendingWeightPayload;
            if (
              typeof payload.date === "string" &&
              isValidDateString(payload.date) &&
              typeof payload.recordedAt === "string" &&
              payload.recordedAt.trim() &&
              isFiniteNumber(payload.weightKg) &&
              payload.weightKg > 0
            ) {
              statements.push(
                env.DB.prepare(
                  `INSERT INTO weight_entries
                    (id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
                   VALUES (?, ?, ?, ?, 'macro-sync-pending', 0, ?)
                   ON CONFLICT(id) DO NOTHING`,
                ).bind(hcRecordId, payload.date, payload.recordedAt.trim(), payload.weightKg, nowIso),
              );
            }
          }
        } catch {
          // ignore malformed payload_json
        }
      }
    }

    statements.push(
      env.DB.prepare(
        `UPDATE pending_writes
         SET status = ?, hc_record_id = ?, error = ?, updated_at = ?
         WHERE id = ? AND status = 'pending'`,
      ).bind(
        item.status,
        hcRecordId,
        typeof item.error === "string" ? item.error.slice(0, 500) : null,
        nowIso,
        pendingId,
      ),
    );
    acknowledged++;
  }

  if (statements.length > 0) {
    await batchInChunks(env.DB, statements, 100);
  }

  logInfo("sync_ack", { acknowledged });
  return jsonResponse({ ok: true, acknowledged });
}

export async function handleApiStatus(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "GET") return jsonResponse({ ok: false, error: "GET required." }, 405);

  const authErr = await verifyDeviceAuth(request, env);
  if (authErr) return authErr;

  const timezone = await getUserTimezone(env.DB, env);
  const todayDate = formatDateInTimezone(new Date(), timezone);
  const dayOfWeek = getDayOfWeekMon0(todayDate);

  const [metaRows, todayAgg, pendingRows, targetRow, latestExp, latestWeight] = await Promise.all([
    env.DB.prepare("SELECT key, value FROM sync_meta WHERE key IN ('last_hc_sync_at', 'last_xlsx_import_at')").all<{
      key: string;
      value: string;
    }>(),
    env.DB.prepare(
      `SELECT
        COALESCE(SUM(calories), 0) AS calories,
        COALESCE(SUM(protein_g), 0) AS protein_g,
        COALESCE(SUM(carbs_g), 0) AS carbs_g,
        COALESCE(SUM(fat_g), 0) AS fat_g
       FROM nutrition_entries
       WHERE date = ? AND deleted = 0`,
    )
      .bind(todayDate)
      .first<{ calories: number; protein_g: number; carbs_g: number; fat_g: number }>(),
    env.DB.prepare(
      `SELECT kind, payload_json, hc_record_id
       FROM pending_writes
       WHERE status = 'pending'
         AND (
           hc_record_id IS NULL
           OR (kind = 'nutrition' AND hc_record_id NOT IN (SELECT id FROM nutrition_entries WHERE deleted = 0))
           OR (kind = 'weight' AND hc_record_id NOT IN (SELECT id FROM weight_entries WHERE deleted = 0))
         )`,
    ).all<{
      kind: string;
      payload_json: string;
      hc_record_id: string | null;
    }>(),
    env.DB.prepare("SELECT * FROM daily_targets WHERE day_of_week = ?")
      .bind(dayOfWeek)
      .first<DailyTargetRow>(),
    env.DB.prepare(
      `SELECT expenditure_kcal, trend_weight_kg
       FROM expenditure_history
       WHERE expenditure_kcal IS NOT NULL OR trend_weight_kg IS NOT NULL
       ORDER BY date DESC
       LIMIT 1`,
    ).first<Pick<ExpenditureRow, "expenditure_kcal" | "trend_weight_kg">>(),
    env.DB.prepare(
      `SELECT weight_kg
       FROM weight_entries
       WHERE deleted = 0
       ORDER BY date DESC, recorded_at DESC
       LIMIT 1`,
    ).first<Pick<WeightEntryRow, "weight_kg">>(),
  ]);

  const metaMap = new Map<string, string>();
  for (const r of metaRows.results ?? []) {
    metaMap.set(r.key, r.value);
  }

  let todayCalories = todayAgg?.calories ?? 0;
  let todayProteinGrams = todayAgg?.protein_g ?? 0;
  let todayCarbsGrams = todayAgg?.carbs_g ?? 0;
  let todayFatGrams = todayAgg?.fat_g ?? 0;

  const pendingList = pendingRows.results ?? [];
  for (const p of pendingList) {
    if (p.kind !== "nutrition") continue;
    try {
      const payload = JSON.parse(p.payload_json) as PendingNutritionPayload;
      if (payload.date === todayDate) {
        todayCalories += Number(payload.calories) || 0;
        todayProteinGrams += Number(payload.proteinGrams) || 0;
        todayCarbsGrams += Number(payload.carbsGrams) || 0;
        todayFatGrams += Number(payload.fatGrams) || 0;
      }
    } catch {
      // ignore malformed pending payload
    }
  }

  const roundedCalories = Math.round(todayCalories * 10) / 10;
  const roundedProtein = Math.round(todayProteinGrams * 10) / 10;
  const roundedCarbs = Math.round(todayCarbsGrams * 10) / 10;
  const roundedFat = Math.round(todayFatGrams * 10) / 10;
  const latestWeightKg = latestWeight ? Math.round(latestWeight.weight_kg * 100) / 100 : null;
  const expenditureKcal = latestExp?.expenditure_kcal ?? null;
  const target = targetRow
    ? {
        calories: Math.round(targetRow.calories * 10) / 10,
        proteinGrams: Math.round(targetRow.protein_g * 10) / 10,
        carbsGrams: Math.round(targetRow.carbs_g * 10) / 10,
        fatGrams: Math.round(targetRow.fat_g * 10) / 10,
      }
    : null;

  return jsonResponse({
    ok: true,
    lastSyncAt: metaMap.get("last_hc_sync_at") ?? null,
    lastImportAt: metaMap.get("last_xlsx_import_at") ?? null,
    timezone,
    date: todayDate,
    consumed: {
      calories: roundedCalories,
      proteinGrams: roundedProtein,
      carbsGrams: roundedCarbs,
      fatGrams: roundedFat,
    },
    target,
    latestWeightKg,
    pendingWritesCount: pendingList.length,
    expenditureKcal,
    todayDate,
    todayCalories: roundedCalories,
    todayProteinGrams: roundedProtein,
    todayCarbsGrams: roundedCarbs,
    todayFatGrams: roundedFat,
    todayTargetCalories: target?.calories ?? null,
    todayTargetProteinGrams: target?.proteinGrams ?? null,
    todayTargetCarbsGrams: target?.carbsGrams ?? null,
    todayTargetFatGrams: target?.fatGrams ?? null,
    pendingWriteCount: pendingList.length,
    latestExpenditureKcal: expenditureKcal,
    latestTrendWeightKg: latestExp?.trend_weight_kg ?? null,
  });
}
