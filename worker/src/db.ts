import type { PendingWriteRow, SavedMealRow, SyncQueueStatus } from "./types";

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
