import { logInfo } from "./log";
import {
  addDays,
  buildRecordedIsoTimestamp,
  DAY_NAMES,
  formatDateInTimezone,
  getDayOfWeekMon0,
  getUserTimezone,
  isValidDateString,
} from "./time";
import type {
  DailyTargetRow,
  ExpenditureRow,
  NutritionEntryRow,
  PendingDeleteNutritionPayload,
  PendingNutritionPayload,
  PendingUpdateNutritionPayload,
  PendingWeightPayload,
  PendingWriteRow,
  WeightEntryRow,
} from "./types";

const LBS_PER_KG = 2.20462262185;

export class ToolValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolValidationError";
  }
}

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  oneOf?: JsonSchema[];
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  scope: "macros:read" | "macros:write";
  inputSchema: JsonSchema;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "get_today_summary",
    title: "Get Today's Macro Summary",
    description:
      "Returns consumed calories and macros for a date (defaulting to today in the user's timezone), including any pending queued entries, day-of-week macro targets, remaining deltas, latest expenditure (TDEE), latest scale and trend weight, last sync timestamp, and individual meals.",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        date: {
          type: "string",
          description: "Optional date in YYYY-MM-DD format. Defaults to today in the user's timezone.",
        },
      },
    },
  },
  {
    name: "get_food_log",
    title: "Get Food Log",
    description:
      "Returns individual synced food entries and pending queued food entries for a given date (defaults to today).",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        date: {
          type: "string",
          description: "Optional date in YYYY-MM-DD format. Defaults to today.",
        },
      },
    },
  },
  {
    name: "get_nutrition_history",
    title: "Get Nutrition History",
    description:
      "Returns daily calorie and macro totals, day-of-week targets, and adherence deltas for a date range.",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["startDate", "endDate"],
      properties: {
        startDate: { type: "string", description: "Start date (YYYY-MM-DD, inclusive)." },
        endDate: { type: "string", description: "End date (YYYY-MM-DD, inclusive)." },
      },
    },
  },
  {
    name: "get_targets_and_expenditure",
    title: "Get Macro Targets & Expenditure",
    description:
      "Returns all 7 day-of-week macro targets plus recent MacroFactor expenditure (TDEE), trend weight history, and current goal info.",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        days: {
          type: "integer",
          minimum: 1,
          maximum: 365,
          description: "Number of recent days of expenditure history to return (default 30).",
        },
      },
    },
  },
  {
    name: "get_weight_history",
    title: "Get Weight History",
    description:
      "Returns scale weight entries (in kg and lbs) and MacroFactor trend weights for a date range.",
    scope: "macros:read",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["startDate", "endDate"],
      properties: {
        startDate: { type: "string", description: "Start date (YYYY-MM-DD, inclusive)." },
        endDate: { type: "string", description: "End date (YYYY-MM-DD, inclusive)." },
      },
    },
  },
  {
    name: "log_food",
    title: "Log Food Entry",
    description:
      "Queues a food entry to be written to Health Connect by the Android companion app (so MacroFactor imports it) and returns updated remaining macros for the day.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name", "calories", "proteinGrams", "carbsGrams", "fatGrams"],
      properties: {
        name: { type: "string", minLength: 1, maxLength: 200, description: "Name of the food or meal." },
        calories: { type: "number", minimum: 0, maximum: 20000, description: "Calories (kcal)." },
        proteinGrams: { type: "number", minimum: 0, maximum: 2000, description: "Protein in grams." },
        carbsGrams: { type: "number", minimum: 0, maximum: 5000, description: "Carbohydrates in grams." },
        fatGrams: { type: "number", minimum: 0, maximum: 2000, description: "Fat in grams." },
        fiberGrams: { type: "number", minimum: 0, maximum: 500, description: "Optional fiber in grams." },
        mealType: {
          type: "string",
          enum: ["breakfast", "lunch", "dinner", "snack", "unknown"],
          description: "Optional meal category.",
        },
        date: { type: "string", description: "Optional date (YYYY-MM-DD). Defaults to today." },
        time: { type: "string", description: "Optional time (HH:MM or HH:MM:SS)." },
      },
    },
  },
  {
    name: "delete_food",
    title: "Delete Food Entry",
    description:
      "Deletes a food entry queued or logged via MacroSync (using an ID from get_food_log, get_today_summary, or log_food). Android Health Connect only allows MacroSync to delete records that MacroSync itself wrote; records created directly inside MacroFactor must be deleted in MacroFactor.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description:
            "The food entry ID from get_food_log, get_today_summary, or log_food (pending write ID or synced Health Connect record ID).",
        },
      },
    },
  },
  {
    name: "edit_food",
    title: "Edit Food Entry",
    description:
      "Edits a food entry queued or logged via MacroSync (using an ID from get_food_log, get_today_summary, or log_food). Android Health Connect only allows MacroSync to update records that MacroSync itself wrote; records created directly inside MacroFactor must be edited in MacroFactor.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description:
            "The food entry ID from get_food_log, get_today_summary, or log_food (pending write ID or synced Health Connect record ID).",
        },
        name: { type: "string", minLength: 1, maxLength: 200, description: "Updated name of the food or meal." },
        calories: { type: "number", minimum: 0, maximum: 20000, description: "Updated calories (kcal)." },
        proteinGrams: { type: "number", minimum: 0, maximum: 2000, description: "Updated protein in grams." },
        carbsGrams: { type: "number", minimum: 0, maximum: 5000, description: "Updated carbohydrates in grams." },
        fatGrams: { type: "number", minimum: 0, maximum: 2000, description: "Updated fat in grams." },
        fiberGrams: { type: "number", minimum: 0, maximum: 500, description: "Updated fiber in grams." },
        mealType: {
          type: "string",
          enum: ["breakfast", "lunch", "dinner", "snack", "unknown"],
          description: "Updated meal category.",
        },
      },
    },
  },
  {
    name: "log_weight",
    title: "Log Scale Weight",
    description:
      "Queues a scale weight entry (in kg or lbs) to be written to Health Connect by the Android companion app.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        weightKg: { type: "number", exclusiveMinimum: 0, maximum: 500, description: "Weight in kilograms." },
        weightLbs: { type: "number", exclusiveMinimum: 0, maximum: 1100, description: "Weight in pounds." },
        date: { type: "string", description: "Optional date (YYYY-MM-DD). Defaults to today." },
        time: { type: "string", description: "Optional time (HH:MM or HH:MM:SS)." },
      },
    },
  },
  {
    name: "update_targets_and_expenditure",
    title: "Update Macro Targets & Expenditure",
    description:
      "Updates day-of-week macro targets (either per day or allDays) and/or MacroFactor expenditure, trend weight, and goal metadata directly from chat.",
    scope: "macros:write",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        targets: {
          type: ["array", "object"],
          description:
            "Either an array of { dayOfWeek (0=Mon..6=Sun), dayType?, calories, proteinGrams, carbsGrams, fatGrams } or { allDays: { calories, proteinGrams, carbsGrams, fatGrams } }.",
        },
        expenditureKcal: { type: "number", exclusiveMinimum: 0, maximum: 15000 },
        trendWeightKg: { type: "number", exclusiveMinimum: 0, maximum: 500 },
        goalType: { type: "string", maxLength: 60 },
        goalRateKgPerWeek: { type: "number", minimum: -5, maximum: 5 },
        targetWeightKg: { type: "number", exclusiveMinimum: 0, maximum: 500 },
        date: { type: "string", description: "Optional date (YYYY-MM-DD) for expenditure row. Defaults to today." },
      },
    },
  },
];

export const TOOLS_BY_NAME = new Map<string, McpToolDefinition>(
  MCP_TOOLS.map((t) => [t.name, t]),
);

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function validateSchema(schema: JsonSchema, value: unknown, where = "arguments"): void {
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length > 0) {
    const matchesType = (ty: string): boolean => {
      if (ty === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
      if (ty === "array") return Array.isArray(value);
      if (ty === "string") return typeof value === "string";
      if (ty === "integer") return typeof value === "number" && Number.isInteger(value);
      if (ty === "number") return typeof value === "number" && Number.isFinite(value);
      if (ty === "boolean") return typeof value === "boolean";
      if (ty === "null") return value === null;
      return true;
    };
    if (!types.some(matchesType)) {
      throw new ToolValidationError(`${where} must be ${types.join(" or ")}.`);
    }
  }

  if (schema.enum && !schema.enum.includes(value)) {
    throw new ToolValidationError(`${where} must be one of: ${schema.enum.map(String).join(", ")}.`);
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      throw new ToolValidationError(`${where} must be at least ${schema.minimum}.`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      throw new ToolValidationError(`${where} must be at most ${schema.maximum}.`);
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      throw new ToolValidationError(`${where} must be greater than ${schema.exclusiveMinimum}.`);
    }
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      throw new ToolValidationError(`${where} must not be empty.`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      throw new ToolValidationError(`${where} must be at most ${schema.maxLength} characters.`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      throw new ToolValidationError(`${where} must have at least ${schema.minItems} item(s).`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      throw new ToolValidationError(`${where} must have at most ${schema.maxItems} items.`);
    }
    if (schema.items) {
      value.forEach((item, idx) => validateSchema(schema.items!, item, `${where}[${idx}]`));
    }
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value) && types.includes("object")) {
    const obj = value as Record<string, unknown>;
    const props = schema.properties ?? {};
    for (const req of schema.required ?? []) {
      if (!(req in obj)) {
        throw new ToolValidationError(`${where}.${req} is required.`);
      }
    }
    if (schema.additionalProperties === false) {
      const extra = Object.keys(obj).filter((k) => !(k in props));
      if (extra.length > 0) {
        throw new ToolValidationError(
          `${where} has unknown field(s): ${extra.slice(0, 5).join(", ")}. Allowed: ${Object.keys(props).join(", ")}.`,
        );
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k in props) {
        validateSchema(props[k]!, v, where === "arguments" ? k : `${where}.${k}`);
      }
    }
  }
}

async function resolveDateArg(
  db: D1Database,
  env: Env,
  userId: string,
  rawDate: unknown,
): Promise<{ date: string; timezone: string }> {
  const timezone = await getUserTimezone(db, env, userId);
  if (rawDate === undefined || rawDate === null || rawDate === "") {
    return { date: formatDateInTimezone(new Date(), timezone), timezone };
  }
  if (typeof rawDate !== "string" || !isValidDateString(rawDate.trim())) {
    throw new ToolValidationError("date must be a valid YYYY-MM-DD string.");
  }
  return { date: rawDate.trim(), timezone };
}

async function getPendingNutritionForDate(
  db: D1Database,
  userId: string,
  dateStr: string,
): Promise<Array<{ id: string; createdAt: string; hcRecordId: string | null; payload: PendingNutritionPayload }>> {
  const rows = await db
    .prepare(
      `SELECT id, payload_json, created_at, hc_record_id
       FROM pending_writes
       WHERE user_id = ?
         AND status = 'pending'
         AND kind = 'nutrition'
         AND (hc_record_id IS NULL OR hc_record_id NOT IN (SELECT id FROM nutrition_entries WHERE user_id = ? AND deleted = 0))
       ORDER BY created_at ASC`,
    )
    .bind(userId, userId)
    .all<Pick<PendingWriteRow, "id" | "payload_json" | "created_at" | "hc_record_id">>();

  const out: Array<{ id: string; createdAt: string; hcRecordId: string | null; payload: PendingNutritionPayload }> = [];
  for (const row of rows.results ?? []) {
    try {
      const payload = JSON.parse(row.payload_json) as PendingNutritionPayload;
      if (payload.date === dateStr) {
        out.push({ id: row.id, createdAt: row.created_at, hcRecordId: row.hc_record_id, payload });
      }
    } catch {
      // skip malformed
    }
  }
  return out;
}

async function buildDaySummary(
  db: D1Database,
  _env: Env,
  userId: string,
  dateStr: string,
  timezone: string,
) {
  const dow = getDayOfWeekMon0(dateStr);

  const [syncedMealsRes, pendingMeals, targetRow, latestExp, latestWeight, metaRows] =
    await Promise.all([
      db
        .prepare(
          `SELECT * FROM nutrition_entries
           WHERE user_id = ? AND date = ? AND deleted = 0
           ORDER BY start_time ASC`,
        )
        .bind(userId, dateStr)
        .all<NutritionEntryRow>(),
      getPendingNutritionForDate(db, userId, dateStr),
      db
        .prepare("SELECT * FROM daily_targets WHERE user_id = ? AND day_of_week = ?")
        .bind(userId, dow)
        .first<DailyTargetRow>(),
      db
        .prepare(
          `SELECT * FROM expenditure_history
           WHERE user_id = ? AND (expenditure_kcal IS NOT NULL OR trend_weight_kg IS NOT NULL)
           ORDER BY date DESC
           LIMIT 1`,
        )
        .bind(userId)
        .first<ExpenditureRow>(),
      db
        .prepare(
          `SELECT * FROM weight_entries
           WHERE user_id = ? AND deleted = 0
           ORDER BY date DESC, recorded_at DESC
           LIMIT 1`,
        )
        .bind(userId)
        .first<WeightEntryRow>(),
      db
        .prepare(
          "SELECT key, value FROM sync_meta WHERE user_id = ? AND key IN ('last_hc_sync_at', 'last_xlsx_import_at')",
        )
        .bind(userId)
        .all<{ key: string; value: string }>(),
    ]);

  const syncedMeals = syncedMealsRes.results ?? [];
  const syncedIds = new Set(syncedMeals.map((m) => m.id));
  const dedupedPendingMeals = pendingMeals.filter(
    (p) => !p.hcRecordId || !syncedIds.has(p.hcRecordId),
  );

  let calories = 0;
  let proteinGrams = 0;
  let carbsGrams = 0;
  let fatGrams = 0;
  let fiberGrams = 0;

  const meals: Array<Record<string, unknown>> = [];

  for (const m of syncedMeals) {
    calories += m.calories;
    proteinGrams += m.protein_g;
    carbsGrams += m.carbs_g;
    fatGrams += m.fat_g;
    fiberGrams += m.fiber_g ?? 0;
    meals.push({
      id: m.id,
      name: m.name,
      mealType: m.meal_type,
      startTime: m.start_time,
      calories: round1(m.calories),
      proteinGrams: round1(m.protein_g),
      carbsGrams: round1(m.carbs_g),
      fatGrams: round1(m.fat_g),
      fiberGrams: round1(m.fiber_g ?? 0),
      sourceApp: m.source_app,
      status: "synced",
    });
  }

  for (const p of dedupedPendingMeals) {
    calories += p.payload.calories;
    proteinGrams += p.payload.proteinGrams;
    carbsGrams += p.payload.carbsGrams;
    fatGrams += p.payload.fatGrams;
    fiberGrams += p.payload.fiberGrams ?? 0;
    meals.push({
      id: p.id,
      name: p.payload.name,
      mealType: p.payload.mealType ?? null,
      startTime: p.payload.startTime,
      calories: round1(p.payload.calories),
      proteinGrams: round1(p.payload.proteinGrams),
      carbsGrams: round1(p.payload.carbsGrams),
      fatGrams: round1(p.payload.fatGrams),
      fiberGrams: round1(p.payload.fiberGrams ?? 0),
      sourceApp: "gemini-pending",
      status: "pending_sync",
    });
  }

  const consumed = {
    calories: round1(calories),
    proteinGrams: round1(proteinGrams),
    carbsGrams: round1(carbsGrams),
    fatGrams: round1(fatGrams),
    fiberGrams: round1(fiberGrams),
  };

  const target = targetRow
    ? {
        dayOfWeek: dow,
        dayName: DAY_NAMES[dow],
        dayType: targetRow.day_type,
        calories: round1(targetRow.calories),
        proteinGrams: round1(targetRow.protein_g),
        carbsGrams: round1(targetRow.carbs_g),
        fatGrams: round1(targetRow.fat_g),
      }
    : null;

  const remaining = target
    ? {
        calories: round1(target.calories - consumed.calories),
        proteinGrams: round1(target.proteinGrams - consumed.proteinGrams),
        carbsGrams: round1(target.carbsGrams - consumed.carbsGrams),
        fatGrams: round1(target.fatGrams - consumed.fatGrams),
      }
    : null;

  const metaMap = new Map<string, string>();
  for (const r of metaRows.results ?? []) metaMap.set(r.key, r.value);

  return {
    date: dateStr,
    dayOfWeek: dow,
    dayName: DAY_NAMES[dow],
    timezone,
    consumed,
    target,
    remaining,
    latestExpenditure: latestExp
      ? {
          date: latestExp.date,
          expenditureKcal: latestExp.expenditure_kcal,
          trendWeightKg: latestExp.trend_weight_kg,
          trendWeightLbs:
            latestExp.trend_weight_kg !== null
              ? round2(latestExp.trend_weight_kg * LBS_PER_KG)
              : null,
          goalType: latestExp.goal_type,
          goalRateKgPerWeek: latestExp.goal_rate_kg_per_week,
          targetWeightKg: latestExp.target_weight_kg,
        }
      : null,
    latestScaleWeight: latestWeight
      ? {
          date: latestWeight.date,
          recordedAt: latestWeight.recorded_at,
          weightKg: round2(latestWeight.weight_kg),
          weightLbs: round2(latestWeight.weight_kg * LBS_PER_KG),
          sourceApp: latestWeight.source_app,
        }
      : null,
    lastSyncAt: metaMap.get("last_hc_sync_at") ?? null,
    lastImportAt: metaMap.get("last_xlsx_import_at") ?? null,
    pendingMealCount: dedupedPendingMeals.length,
    meals,
  };
}

export async function dispatchTool(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  userId: string,
): Promise<Record<string, unknown>> {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) {
    throw new ToolValidationError(`Unknown tool '${name}'.`);
  }
  validateSchema(tool.inputSchema, args);

  switch (name) {
    case "get_today_summary": {
      const { date, timezone } = await resolveDateArg(env.DB, env, userId, args.date);
      return buildDaySummary(env.DB, env, userId, date, timezone);
    }

    case "get_food_log": {
      const { date, timezone } = await resolveDateArg(env.DB, env, userId, args.date);
      const [syncedRes, pending] = await Promise.all([
        env.DB.prepare(
          "SELECT * FROM nutrition_entries WHERE user_id = ? AND date = ? AND deleted = 0 ORDER BY start_time ASC",
        )
          .bind(userId, date)
          .all<NutritionEntryRow>(),
        getPendingNutritionForDate(env.DB, userId, date),
      ]);

      return {
        date,
        timezone,
        syncedEntries: (syncedRes.results ?? []).map((m) => ({
          id: m.id,
          name: m.name,
          mealType: m.meal_type,
          startTime: m.start_time,
          endTime: m.end_time,
          calories: round1(m.calories),
          proteinGrams: round1(m.protein_g),
          carbsGrams: round1(m.carbs_g),
          fatGrams: round1(m.fat_g),
          fiberGrams: round1(m.fiber_g ?? 0),
          sourceApp: m.source_app,
        })),
        pendingEntries: pending.map((p) => ({
          id: p.id,
          createdAt: p.createdAt,
          ...p.payload,
        })),
      };
    }

    case "get_nutrition_history": {
      const startDate = String(args.startDate).trim();
      const endDate = String(args.endDate).trim();
      if (!isValidDateString(startDate) || !isValidDateString(endDate)) {
        throw new ToolValidationError("startDate and endDate must be valid YYYY-MM-DD strings.");
      }
      if (startDate > endDate) {
        throw new ToolValidationError("startDate must be on or before endDate.");
      }

      const [aggRes, targetsRes, pendingRes] = await Promise.all([
        env.DB.prepare(
          `SELECT date,
            SUM(calories) AS calories,
            SUM(protein_g) AS protein_g,
            SUM(carbs_g) AS carbs_g,
            SUM(fat_g) AS fat_g,
            SUM(COALESCE(fiber_g, 0)) AS fiber_g,
            COUNT(*) AS entry_count
           FROM nutrition_entries
           WHERE user_id = ? AND date >= ? AND date <= ? AND deleted = 0
           GROUP BY date
           ORDER BY date ASC`,
        )
          .bind(userId, startDate, endDate)
          .all<{
            date: string;
            calories: number;
            protein_g: number;
            carbs_g: number;
            fat_g: number;
            fiber_g: number;
            entry_count: number;
          }>(),
        env.DB.prepare("SELECT * FROM daily_targets WHERE user_id = ?")
          .bind(userId)
          .all<DailyTargetRow>(),
        env.DB.prepare(
          `SELECT payload_json
           FROM pending_writes
           WHERE user_id = ?
             AND status = 'pending'
             AND kind = 'nutrition'
             AND (hc_record_id IS NULL OR hc_record_id NOT IN (SELECT id FROM nutrition_entries WHERE user_id = ? AND deleted = 0))`,
        )
          .bind(userId, userId)
          .all<{ payload_json: string }>(),
      ]);

      const targetsByDow = new Map<number, DailyTargetRow>();
      for (const t of targetsRes.results ?? []) {
        targetsByDow.set(t.day_of_week, t);
      }

      const dayTotals = new Map<
        string,
        { calories: number; proteinGrams: number; carbsGrams: number; fatGrams: number; fiberGrams: number; entryCount: number }
      >();

      for (const r of aggRes.results ?? []) {
        dayTotals.set(r.date, {
          calories: r.calories,
          proteinGrams: r.protein_g,
          carbsGrams: r.carbs_g,
          fatGrams: r.fat_g,
          fiberGrams: r.fiber_g,
          entryCount: r.entry_count,
        });
      }

      for (const p of pendingRes.results ?? []) {
        try {
          const payload = JSON.parse(p.payload_json) as PendingNutritionPayload;
          if (payload.date >= startDate && payload.date <= endDate) {
            const cur = dayTotals.get(payload.date) ?? {
              calories: 0,
              proteinGrams: 0,
              carbsGrams: 0,
              fatGrams: 0,
              fiberGrams: 0,
              entryCount: 0,
            };
            cur.calories += payload.calories;
            cur.proteinGrams += payload.proteinGrams;
            cur.carbsGrams += payload.carbsGrams;
            cur.fatGrams += payload.fatGrams;
            cur.fiberGrams += payload.fiberGrams ?? 0;
            cur.entryCount += 1;
            dayTotals.set(payload.date, cur);
          }
        } catch {
          // ignore
        }
      }

      const days = Array.from(dayTotals.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, totals]) => {
          const dow = getDayOfWeekMon0(date);
          const target = targetsByDow.get(dow);
          return {
            date,
            dayName: DAY_NAMES[dow],
            entryCount: totals.entryCount,
            consumed: {
              calories: round1(totals.calories),
              proteinGrams: round1(totals.proteinGrams),
              carbsGrams: round1(totals.carbsGrams),
              fatGrams: round1(totals.fatGrams),
              fiberGrams: round1(totals.fiberGrams),
            },
            target: target
              ? {
                  calories: round1(target.calories),
                  proteinGrams: round1(target.protein_g),
                  carbsGrams: round1(target.carbs_g),
                  fatGrams: round1(target.fat_g),
                }
              : null,
            delta: target
              ? {
                  calories: round1(totals.calories - target.calories),
                  proteinGrams: round1(totals.proteinGrams - target.protein_g),
                  carbsGrams: round1(totals.carbsGrams - target.carbs_g),
                  fatGrams: round1(totals.fatGrams - target.fat_g),
                }
              : null,
          };
        });

      return { startDate, endDate, dayCount: days.length, days };
    }

    case "get_targets_and_expenditure": {
      const days = typeof args.days === "number" ? args.days : 30;
      const timezone = await getUserTimezone(env.DB, env, userId);
      const todayDate = formatDateInTimezone(new Date(), timezone);
      const sinceDate = addDays(todayDate, -(days - 1));

      const [targetsRes, expRes] = await Promise.all([
        env.DB.prepare("SELECT * FROM daily_targets WHERE user_id = ? ORDER BY day_of_week ASC")
          .bind(userId)
          .all<DailyTargetRow>(),
        env.DB.prepare(
          `SELECT * FROM expenditure_history
           WHERE user_id = ? AND date >= ?
           ORDER BY date DESC
           LIMIT ?`,
        )
          .bind(userId, sinceDate, days)
          .all<ExpenditureRow>(),
      ]);

      const expRows = expRes.results ?? [];
      const latestGoalRow = expRows.find(
        (r) =>
          r.goal_type !== null ||
          r.goal_rate_kg_per_week !== null ||
          r.target_weight_kg !== null,
      );

      return {
        timezone,
        dailyTargets: (targetsRes.results ?? []).map((t) => ({
          dayOfWeek: t.day_of_week,
          dayName: DAY_NAMES[t.day_of_week] ?? String(t.day_of_week),
          dayType: t.day_type,
          calories: round1(t.calories),
          proteinGrams: round1(t.protein_g),
          carbsGrams: round1(t.carbs_g),
          fatGrams: round1(t.fat_g),
          updatedAt: t.updated_at,
        })),
        currentGoal: latestGoalRow
          ? {
              asOfDate: latestGoalRow.date,
              goalType: latestGoalRow.goal_type,
              goalRateKgPerWeek: latestGoalRow.goal_rate_kg_per_week,
              targetWeightKg: latestGoalRow.target_weight_kg,
              targetWeightLbs:
                latestGoalRow.target_weight_kg !== null
                  ? round2(latestGoalRow.target_weight_kg * LBS_PER_KG)
                  : null,
            }
          : null,
        expenditureHistory: expRows.map((r) => ({
          date: r.date,
          expenditureKcal: r.expenditure_kcal,
          trendWeightKg: r.trend_weight_kg,
          trendWeightLbs:
            r.trend_weight_kg !== null ? round2(r.trend_weight_kg * LBS_PER_KG) : null,
          scaleWeightKg: r.scale_weight_kg,
          scaleWeightLbs:
            r.scale_weight_kg !== null ? round2(r.scale_weight_kg * LBS_PER_KG) : null,
        })),
      };
    }

    case "get_weight_history": {
      const startDate = String(args.startDate).trim();
      const endDate = String(args.endDate).trim();
      if (!isValidDateString(startDate) || !isValidDateString(endDate)) {
        throw new ToolValidationError("startDate and endDate must be valid YYYY-MM-DD strings.");
      }
      if (startDate > endDate) {
        throw new ToolValidationError("startDate must be on or before endDate.");
      }

      const [weightsRes, expRes] = await Promise.all([
        env.DB.prepare(
          `SELECT * FROM weight_entries
           WHERE user_id = ? AND date >= ? AND date <= ? AND deleted = 0
           ORDER BY date ASC, recorded_at ASC`,
        )
          .bind(userId, startDate, endDate)
          .all<WeightEntryRow>(),
        env.DB.prepare(
          `SELECT date, trend_weight_kg, scale_weight_kg
           FROM expenditure_history
           WHERE user_id = ? AND date >= ? AND date <= ?
           ORDER BY date ASC`,
        )
          .bind(userId, startDate, endDate)
          .all<Pick<ExpenditureRow, "date" | "trend_weight_kg" | "scale_weight_kg">>(),
      ]);

      return {
        startDate,
        endDate,
        scaleWeights: (weightsRes.results ?? []).map((w) => ({
          id: w.id,
          date: w.date,
          recordedAt: w.recorded_at,
          weightKg: round2(w.weight_kg),
          weightLbs: round2(w.weight_kg * LBS_PER_KG),
          sourceApp: w.source_app,
        })),
        trendWeights: (expRes.results ?? [])
          .filter((r) => r.trend_weight_kg !== null)
          .map((r) => ({
            date: r.date,
            trendWeightKg: round2(r.trend_weight_kg!),
            trendWeightLbs: round2(r.trend_weight_kg! * LBS_PER_KG),
          })),
      };
    }

    case "log_food": {
      const { date, timezone } = await resolveDateArg(env.DB, env, userId, args.date);
      const startTime = buildRecordedIsoTimestamp(
        date,
        typeof args.time === "string" ? args.time : undefined,
        timezone,
      );
      const payload: PendingNutritionPayload = {
        name: String(args.name).trim(),
        calories: Number(args.calories),
        proteinGrams: Number(args.proteinGrams),
        carbsGrams: Number(args.carbsGrams),
        fatGrams: Number(args.fatGrams),
        fiberGrams: typeof args.fiberGrams === "number" ? args.fiberGrams : 0,
        ...(typeof args.mealType === "string" ? { mealType: args.mealType } : {}),
        date,
        startTime,
      };

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      await env.DB.prepare(
        `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
         VALUES (?, ?, 'nutrition', ?, 'pending', NULL, NULL, ?, ?)`,
      )
        .bind(id, userId, JSON.stringify(payload), nowIso, nowIso)
        .run();

      logInfo("mcp_log_food_queued", { userId, id, date, calories: payload.calories });

      const updatedSummary = await buildDaySummary(env.DB, env, userId, date, timezone);
      return {
        queued: true,
        pendingWriteId: id,
        entry: payload,
        updatedDay: {
          date,
          consumed: updatedSummary.consumed,
          target: updatedSummary.target,
          remaining: updatedSummary.remaining,
        },
      };
    }

    case "delete_food": {
      const rawId = String(args.id).trim();
      if (!rawId) {
        throw new ToolValidationError("id must not be empty.");
      }
      const strippedId = rawId.startsWith("pending_") ? rawId.slice("pending_".length) : rawId;
      const nowIso = new Date().toISOString();
      const timezone = await getUserTimezone(env.DB, env, userId);

      const pendingRow = await env.DB.prepare(
        `SELECT id, payload_json
         FROM pending_writes
         WHERE user_id = ? AND (id = ? OR id = ?) AND kind = 'nutrition' AND status = 'pending'`,
      )
        .bind(userId, rawId, strippedId)
        .first<Pick<PendingWriteRow, "id" | "payload_json">>();

      if (pendingRow) {
        await env.DB.prepare(
          `UPDATE pending_writes
           SET status = 'applied', updated_at = ?
           WHERE user_id = ? AND id = ? AND status = 'pending'`,
        )
          .bind(nowIso, userId, pendingRow.id)
          .run();

        let targetDate = formatDateInTimezone(new Date(), timezone);
        try {
          const parsed = JSON.parse(pendingRow.payload_json) as Partial<PendingNutritionPayload>;
          if (typeof parsed.date === "string" && isValidDateString(parsed.date)) {
            targetDate = parsed.date;
          }
        } catch {
          // fallback to today
        }

        logInfo("mcp_delete_food_cancelled_pending", { userId, id: pendingRow.id, date: targetDate });
        const updatedTodaySummary = await buildDaySummary(env.DB, env, userId, targetDate, timezone);
        return {
          status: "cancelled_pending",
          id: pendingRow.id,
          updatedTodaySummary,
        };
      }

      const row = await env.DB.prepare(
        "SELECT * FROM nutrition_entries WHERE user_id = ? AND id = ? AND deleted = 0",
      )
        .bind(userId, rawId)
        .first<NutritionEntryRow>();

      if (!row) {
        throw new ToolValidationError("Food entry not found.");
      }

      const pendingDeleteId = crypto.randomUUID();
      const deletePayload: PendingDeleteNutritionPayload = { hcRecordId: row.id };

      await env.DB.batch([
        env.DB.prepare(
          "UPDATE nutrition_entries SET deleted = 1, updated_at = ? WHERE user_id = ? AND id = ?",
        ).bind(nowIso, userId, row.id),
        env.DB.prepare(
          `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
           VALUES (?, ?, 'delete_nutrition', ?, 'pending', NULL, NULL, ?, ?)`,
        ).bind(pendingDeleteId, userId, JSON.stringify(deletePayload), nowIso, nowIso),
      ]);

      logInfo("mcp_delete_food_queued", {
        userId,
        id: row.id,
        pendingWriteId: pendingDeleteId,
        date: row.date,
      });

      const updatedDaySummary = await buildDaySummary(env.DB, env, userId, row.date, timezone);
      return {
        status: "queued_delete",
        id: row.id,
        name: row.name,
        date: row.date,
        updatedDaySummary,
      };
    }

    case "edit_food": {
      const rawId = String(args.id).trim();
      if (!rawId) {
        throw new ToolValidationError("id must not be empty.");
      }
      const hasUpdateField =
        args.name !== undefined ||
        args.calories !== undefined ||
        args.proteinGrams !== undefined ||
        args.carbsGrams !== undefined ||
        args.fatGrams !== undefined ||
        args.fiberGrams !== undefined ||
        args.mealType !== undefined;
      if (!hasUpdateField) {
        throw new ToolValidationError(
          "Provide at least one field to update (name, calories, proteinGrams, carbsGrams, fatGrams, fiberGrams, or mealType).",
        );
      }
      if (args.name !== undefined && !String(args.name).trim()) {
        throw new ToolValidationError("name must not be empty.");
      }

      const strippedId = rawId.startsWith("pending_") ? rawId.slice("pending_".length) : rawId;
      const nowIso = new Date().toISOString();
      const timezone = await getUserTimezone(env.DB, env, userId);

      const pendingRow = await env.DB.prepare(
        `SELECT id, payload_json
         FROM pending_writes
         WHERE user_id = ? AND (id = ? OR id = ?) AND kind = 'nutrition' AND status = 'pending'`,
      )
        .bind(userId, rawId, strippedId)
        .first<Pick<PendingWriteRow, "id" | "payload_json">>();

      if (pendingRow) {
        let existingPayload: PendingNutritionPayload;
        try {
          existingPayload = JSON.parse(pendingRow.payload_json) as PendingNutritionPayload;
        } catch {
          throw new ToolValidationError("Pending food entry payload is malformed.");
        }

        const updatedPayload: PendingNutritionPayload = {
          ...existingPayload,
          ...(args.name !== undefined ? { name: String(args.name).trim() } : {}),
          ...(args.calories !== undefined ? { calories: Number(args.calories) } : {}),
          ...(args.proteinGrams !== undefined ? { proteinGrams: Number(args.proteinGrams) } : {}),
          ...(args.carbsGrams !== undefined ? { carbsGrams: Number(args.carbsGrams) } : {}),
          ...(args.fatGrams !== undefined ? { fatGrams: Number(args.fatGrams) } : {}),
          ...(args.fiberGrams !== undefined ? { fiberGrams: Number(args.fiberGrams) } : {}),
          ...(args.mealType !== undefined ? { mealType: String(args.mealType) } : {}),
        };

        await env.DB.prepare(
          `UPDATE pending_writes
           SET payload_json = ?, updated_at = ?
           WHERE user_id = ? AND id = ? AND status = 'pending'`,
        )
          .bind(JSON.stringify(updatedPayload), nowIso, userId, pendingRow.id)
          .run();

        const targetDate = isValidDateString(updatedPayload.date)
          ? updatedPayload.date
          : formatDateInTimezone(new Date(), timezone);

        logInfo("mcp_edit_food_updated_pending", {
          userId,
          id: pendingRow.id,
          date: targetDate,
          calories: updatedPayload.calories,
        });

        const updatedDaySummary = await buildDaySummary(env.DB, env, userId, targetDate, timezone);
        return {
          status: "updated_pending",
          id: pendingRow.id,
          entry: updatedPayload,
          updatedDaySummary,
        };
      }

      const row = await env.DB.prepare(
        "SELECT * FROM nutrition_entries WHERE user_id = ? AND id = ? AND deleted = 0",
      )
        .bind(userId, rawId)
        .first<NutritionEntryRow>();

      if (!row) {
        throw new ToolValidationError("Food entry not found.");
      }

      const name = args.name !== undefined ? String(args.name).trim() : row.name;
      const calories = args.calories !== undefined ? Number(args.calories) : row.calories;
      const proteinGrams = args.proteinGrams !== undefined ? Number(args.proteinGrams) : row.protein_g;
      const carbsGrams = args.carbsGrams !== undefined ? Number(args.carbsGrams) : row.carbs_g;
      const fatGrams = args.fatGrams !== undefined ? Number(args.fatGrams) : row.fat_g;
      const fiberGrams = args.fiberGrams !== undefined ? Number(args.fiberGrams) : (row.fiber_g ?? 0);
      const mealType = args.mealType !== undefined ? String(args.mealType) : (row.meal_type ?? undefined);

      const updatePayload: PendingUpdateNutritionPayload = {
        hcRecordId: row.id,
        date: row.date,
        startTime: row.start_time,
        ...(row.end_time ? { endTime: row.end_time } : {}),
        name,
        ...(mealType ? { mealType } : {}),
        calories,
        proteinGrams,
        carbsGrams,
        fatGrams,
        fiberGrams,
      };

      const pendingUpdateId = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE nutrition_entries
           SET name = ?, meal_type = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?, fiber_g = ?, updated_at = ?
           WHERE user_id = ? AND id = ?`,
        ).bind(
          name,
          mealType ?? null,
          calories,
          proteinGrams,
          carbsGrams,
          fatGrams,
          fiberGrams,
          nowIso,
          userId,
          row.id,
        ),
        env.DB.prepare(
          `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
           VALUES (?, ?, 'update_nutrition', ?, 'pending', NULL, NULL, ?, ?)`,
        ).bind(pendingUpdateId, userId, JSON.stringify(updatePayload), nowIso, nowIso),
      ]);

      logInfo("mcp_edit_food_queued", {
        userId,
        id: row.id,
        pendingWriteId: pendingUpdateId,
        date: row.date,
        calories,
      });

      const updatedDaySummary = await buildDaySummary(env.DB, env, userId, row.date, timezone);
      return {
        status: "queued_update",
        id: row.id,
        entry: updatePayload,
        updatedDaySummary,
      };
    }

    case "log_weight": {
      const hasKg = typeof args.weightKg === "number";
      const hasLbs = typeof args.weightLbs === "number";
      if (!hasKg && !hasLbs) {
        throw new ToolValidationError("Either weightKg or weightLbs is required.");
      }
      const weightKg = hasKg
        ? round2(Number(args.weightKg))
        : round2(Number(args.weightLbs) / LBS_PER_KG);

      const { date, timezone } = await resolveDateArg(env.DB, env, userId, args.date);
      const recordedAt = buildRecordedIsoTimestamp(
        date,
        typeof args.time === "string" ? args.time : undefined,
        timezone,
      );

      const payload: PendingWeightPayload = {
        weightKg,
        date,
        recordedAt,
      };

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      await env.DB.prepare(
        `INSERT INTO pending_writes (id, user_id, kind, payload_json, status, hc_record_id, error, created_at, updated_at)
         VALUES (?, ?, 'weight', ?, 'pending', NULL, NULL, ?, ?)`,
      )
        .bind(id, userId, JSON.stringify(payload), nowIso, nowIso)
        .run();

      logInfo("mcp_log_weight_queued", { userId, id, date, weightKg });

      return {
        queued: true,
        pendingWriteId: id,
        weightKg,
        weightLbs: round2(weightKg * LBS_PER_KG),
        date,
        recordedAt,
      };
    }

    case "update_targets_and_expenditure": {
      const { date } = await resolveDateArg(env.DB, env, userId, args.date);
      const nowIso = new Date().toISOString();
      const statements: D1PreparedStatement[] = [];
      let targetsUpdated = 0;

      if (args.targets !== undefined) {
        interface TargetInput {
          dayOfWeek: number;
          dayType?: string;
          calories: number;
          proteinGrams: number;
          carbsGrams: number;
          fatGrams: number;
        }
        const rowsToWrite: TargetInput[] = [];

        if (Array.isArray(args.targets)) {
          for (const raw of args.targets) {
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
              throw new ToolValidationError("Each item in targets must be an object.");
            }
            const item = raw as Record<string, unknown>;
            const dow = item.dayOfWeek;
            if (typeof dow !== "number" || !Number.isInteger(dow) || dow < 0 || dow > 6) {
              throw new ToolValidationError("dayOfWeek must be an integer between 0 (Monday) and 6 (Sunday).");
            }
            const calories = Number(item.calories);
            const proteinGrams = Number(item.proteinGrams);
            const carbsGrams = Number(item.carbsGrams);
            const fatGrams = Number(item.fatGrams);
            if (![calories, proteinGrams, carbsGrams, fatGrams].every((n) => Number.isFinite(n) && n >= 0)) {
              throw new ToolValidationError("Target calories and macros must be non-negative numbers.");
            }
            rowsToWrite.push({
              dayOfWeek: dow,
              dayType: typeof item.dayType === "string" ? item.dayType.trim() : undefined,
              calories,
              proteinGrams,
              carbsGrams,
              fatGrams,
            });
          }
        } else if (args.targets && typeof args.targets === "object") {
          const allDays = (args.targets as Record<string, unknown>).allDays;
          if (!allDays || typeof allDays !== "object" || Array.isArray(allDays)) {
            throw new ToolValidationError("targets object must contain an 'allDays' macro object.");
          }
          const m = allDays as Record<string, unknown>;
          const calories = Number(m.calories);
          const proteinGrams = Number(m.proteinGrams);
          const carbsGrams = Number(m.carbsGrams);
          const fatGrams = Number(m.fatGrams);
          if (![calories, proteinGrams, carbsGrams, fatGrams].every((n) => Number.isFinite(n) && n >= 0)) {
            throw new ToolValidationError("allDays calories and macros must be non-negative numbers.");
          }
          for (let dow = 0; dow <= 6; dow++) {
            rowsToWrite.push({ dayOfWeek: dow, calories, proteinGrams, carbsGrams, fatGrams });
          }
        }

        for (const row of rowsToWrite) {
          statements.push(
            env.DB.prepare(
              `INSERT INTO daily_targets (user_id, day_of_week, day_type, calories, protein_g, carbs_g, fat_g, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id, day_of_week) DO UPDATE SET
                day_type = COALESCE(excluded.day_type, daily_targets.day_type),
                calories = excluded.calories,
                protein_g = excluded.protein_g,
                carbs_g = excluded.carbs_g,
                fat_g = excluded.fat_g,
                updated_at = excluded.updated_at`,
            ).bind(
              userId,
              row.dayOfWeek,
              row.dayType ?? null,
              row.calories,
              row.proteinGrams,
              row.carbsGrams,
              row.fatGrams,
              nowIso,
            ),
          );
          targetsUpdated++;
        }
      }

      const hasExpFields =
        args.expenditureKcal !== undefined ||
        args.trendWeightKg !== undefined ||
        args.goalType !== undefined ||
        args.goalRateKgPerWeek !== undefined ||
        args.targetWeightKg !== undefined;

      if (hasExpFields) {
        statements.push(
          env.DB.prepare(
            `INSERT INTO expenditure_history
              (user_id, date, expenditure_kcal, trend_weight_kg, scale_weight_kg, goal_type, goal_rate_kg_per_week, target_weight_kg, updated_at)
             VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
             ON CONFLICT(user_id, date) DO UPDATE SET
              expenditure_kcal = COALESCE(excluded.expenditure_kcal, expenditure_history.expenditure_kcal),
              trend_weight_kg = COALESCE(excluded.trend_weight_kg, expenditure_history.trend_weight_kg),
              goal_type = COALESCE(excluded.goal_type, expenditure_history.goal_type),
              goal_rate_kg_per_week = COALESCE(excluded.goal_rate_kg_per_week, expenditure_history.goal_rate_kg_per_week),
              target_weight_kg = COALESCE(excluded.target_weight_kg, expenditure_history.target_weight_kg),
              updated_at = excluded.updated_at`,
          ).bind(
            userId,
            date,
            typeof args.expenditureKcal === "number" ? args.expenditureKcal : null,
            typeof args.trendWeightKg === "number" ? args.trendWeightKg : null,
            typeof args.goalType === "string" ? args.goalType.trim() : null,
            typeof args.goalRateKgPerWeek === "number" ? args.goalRateKgPerWeek : null,
            typeof args.targetWeightKg === "number" ? args.targetWeightKg : null,
            nowIso,
          ),
        );
      }

      if (statements.length === 0) {
        throw new ToolValidationError(
          "Provide at least one field to update (targets, expenditureKcal, trendWeightKg, goalType, goalRateKgPerWeek, or targetWeightKg).",
        );
      }

      await env.DB.batch(statements);
      logInfo("mcp_targets_expenditure_updated", {
        userId,
        targetsUpdated,
        expenditureUpdated: hasExpFields,
        date,
      });

      return {
        updated: true,
        targetsUpdated,
        expenditureUpdated: hasExpFields,
        date,
      };
    }

    default:
      throw new ToolValidationError(`Unknown tool '${name}'.`);
  }
}
