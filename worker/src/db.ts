import type {
  DailyTargetRow,
  EffectiveMacroTarget,
  PendingWriteRow,
  SavedMealRow,
  SyncQueueStatus,
  TargetOverrides,
} from "./types";

export const DEFAULT_FIBER_GOAL_GRAMS = 30;
export const TARGET_OVERRIDES_META_KEY = "target_overrides_json";

export const EMPTY_TARGET_OVERRIDES: TargetOverrides = {
  calories: null,
  proteinGrams: null,
  carbsGrams: null,
  fatGrams: null,
  fiberGrams: null,
};

function sanitizeOptionalNonNegative(val: unknown): number | null {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return null;
  return round1(val);
}

export function parseTargetOverridesJson(raw: string | null | undefined): TargetOverrides {
  if (!raw) return { ...EMPTY_TARGET_OVERRIDES };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...EMPTY_TARGET_OVERRIDES };
    }
    return {
      calories: sanitizeOptionalNonNegative(parsed.calories),
      proteinGrams: sanitizeOptionalNonNegative(parsed.proteinGrams),
      carbsGrams: sanitizeOptionalNonNegative(parsed.carbsGrams),
      fatGrams: sanitizeOptionalNonNegative(parsed.fatGrams),
      fiberGrams: sanitizeOptionalNonNegative(parsed.fiberGrams),
    };
  } catch {
    return { ...EMPTY_TARGET_OVERRIDES };
  }
}

export async function getUserTargetOverrides(
  db: D1Database,
  userId: string,
): Promise<TargetOverrides> {
  const row = await db
    .prepare("SELECT value FROM sync_meta WHERE user_id = ? AND key = ?")
    .bind(userId, TARGET_OVERRIDES_META_KEY)
    .first<{ value: string }>();
  return parseTargetOverridesJson(row?.value);
}

export function getEffectiveFiberGoal(overrides: TargetOverrides): number {
  return overrides.fiberGrams !== null ? round1(overrides.fiberGrams) : DEFAULT_FIBER_GOAL_GRAMS;
}

export function applyTargetOverrides(
  base: DailyTargetRow | null,
  overrides: TargetOverrides,
): EffectiveMacroTarget | null {
  const hasMacroOverride =
    overrides.proteinGrams !== null ||
    overrides.carbsGrams !== null ||
    overrides.fatGrams !== null;
  const hasAnyOverride = overrides.calories !== null || hasMacroOverride;

  if (!base && !hasAnyOverride) {
    return null;
  }

  const proteinGrams = round1(overrides.proteinGrams ?? base?.protein_g ?? 0);
  const carbsGrams = round1(overrides.carbsGrams ?? base?.carbs_g ?? 0);
  const fatGrams = round1(overrides.fatGrams ?? base?.fat_g ?? 0);

  let calories: number;
  if (overrides.calories !== null) {
    calories = round1(overrides.calories);
  } else if (hasMacroOverride) {
    calories = round1(proteinGrams * 4 + carbsGrams * 4 + fatGrams * 9);
  } else {
    calories = round1(base!.calories);
  }

  return {
    calories,
    proteinGrams,
    carbsGrams,
    fatGrams,
    fiberGrams: getEffectiveFiberGoal(overrides),
    hasOverrides: hasAnyOverride,
  };
}

export async function batchInChunks(
  db: D1Database,
  statements: D1PreparedStatement[],
  chunkSize = 100,
): Promise<void> {
  for (let i = 0; i < statements.length; i += chunkSize) {
    await db.batch(statements.slice(i, i + chunkSize));
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function formatSavedMeal(row: SavedMealRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    servingLabel: row.serving_label,
    ...(row.serving_weight_g !== null && row.serving_weight_g !== undefined
      ? { servingWeightGrams: round1(row.serving_weight_g) }
      : {}),
    calories: round1(row.calories),
    proteinGrams: round1(row.protein_g),
    carbsGrams: round1(row.carbs_g),
    fatGrams: round1(row.fat_g),
    fiberGrams: round1(row.fiber_g ?? 0),
    ...(row.sodium_mg !== null && row.sodium_mg !== undefined
      ? { sodiumMg: round1(row.sodium_mg) }
      : {}),
    ...(row.saturated_fat_g !== null && row.saturated_fat_g !== undefined
      ? { saturatedFatGrams: round1(row.saturated_fat_g) }
      : {}),
    ...(row.sugar_g !== null && row.sugar_g !== undefined
      ? { sugarGrams: round1(row.sugar_g) }
      : {}),
    source: row.source,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getSyncQueueStatus(env: Env, userId: string): Promise<SyncQueueStatus> {
  const [pendingAgg, failedRes] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest
       FROM pending_writes
       WHERE user_id = ? AND status = 'pending'`,
    )
      .bind(userId)
      .first<{ cnt: number; oldest: string | null }>(),
    env.DB.prepare(
      `SELECT id, kind, payload_json, error, updated_at
       FROM pending_writes
       WHERE user_id = ? AND status = 'failed'
       ORDER BY updated_at DESC`,
    )
      .bind(userId)
      .all<Pick<PendingWriteRow, "id" | "kind" | "payload_json" | "error" | "updated_at">>(),
  ]);

  const failedRows = failedRes.results ?? [];
  const failedWrites = failedRows.slice(0, 20).map((row) => {
    let name: string | null = null;
    try {
      const parsed = JSON.parse(row.payload_json) as { name?: unknown };
      if (typeof parsed.name === "string" && parsed.name.trim()) {
        name = parsed.name.trim();
      }
    } catch {
      // ignore malformed payload
    }
    return {
      id: row.id,
      kind: row.kind,
      name,
      error: row.error ?? null,
      updatedAt: row.updated_at,
    };
  });

  return {
    pendingCount: Number(pendingAgg?.cnt ?? 0),
    oldestPendingAt: pendingAgg?.oldest ?? null,
    failedCount: failedRows.length,
    failedWrites,
  };
}
