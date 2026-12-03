import * as XLSX from "xlsx";
import { batchInChunks } from "./db";
import { BodyTooLargeError, corsPreflight, jsonResponse, readBodyBytesWithLimit } from "./http";
import { logInfo } from "./log";
import { verifyDeviceBearer } from "./sync";
import { getDayOfWeekMon0, isValidDateString } from "./time";

const MAX_IMPORT_BYTES = 15 * 1024 * 1024; // 15 MB
const LBS_PER_KG = 2.20462262185;

const DAY_NAME_TO_MON0: Record<string, number> = {
  mon: 0,
  monday: 0,
  tue: 1,
  tues: 1,
  tuesday: 1,
  wed: 2,
  weds: 2,
  wednesday: 2,
  thu: 3,
  thur: 3,
  thurs: 3,
  thursday: 3,
  fri: 4,
  friday: 4,
  sat: 5,
  saturday: 5,
  sun: 6,
  sunday: 6,
};

function normKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function parseNumber(val: unknown): number | null {
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === "string") {
    const cleaned = val.replace(/,/g, "").replace(/[^\d.-]/g, "").trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseDateCell(val: unknown): string | null {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, "0");
    const d = String(val.getUTCDate()).padStart(2, "0");
    const iso = `${y}-${m}-${d}`;
    return isValidDateString(iso) ? iso : null;
  }
  if (typeof val === "number" && Number.isFinite(val) && val > 20000 && val < 90000) {
    // Excel serial date number
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const iso = `${String(parsed.y).padStart(4, "0")}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
      return isValidDateString(iso) ? iso : null;
    }
  }
  if (typeof val === "string") {
    const s = val.trim();
    if (!s) return null;
    const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (isoMatch) {
      const iso = `${isoMatch[1]}-${isoMatch[2]!.padStart(2, "0")}-${isoMatch[3]!.padStart(2, "0")}`;
      return isValidDateString(iso) ? iso : null;
    }
    const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s);
    if (usMatch) {
      let y = Number(usMatch[3]);
      if (y < 100) y += 2000;
      const iso = `${String(y).padStart(4, "0")}-${usMatch[1]!.padStart(2, "0")}-${usMatch[2]!.padStart(2, "0")}`;
      return isValidDateString(iso) ? iso : null;
    }
  }
  return null;
}

function findColumn(headers: string[], predicates: Array<(norm: string) => boolean>): string | null {
  for (const pred of predicates) {
    for (const h of headers) {
      if (pred(normKey(h))) {
        return h;
      }
    }
  }
  return null;
}

function isLbsHeader(header: string | null): boolean {
  if (!header) return false;
  const n = normKey(header);
  return /\blbs?\b/.test(n) || n.includes("pound");
}

function toKg(val: number, header: string | null): number {
  const kg = isLbsHeader(header) ? val / LBS_PER_KG : val;
  return Math.round(kg * 1000) / 1000;
}

interface ParsedExpenditure {
  expenditureKcal?: number;
  trendWeightKg?: number;
  scaleWeightKg?: number;
  goalType?: string;
  goalRateKgPerWeek?: number;
  targetWeightKg?: number;
}

interface ParsedTarget {
  dayType?: string;
  calories: number;
  proteinGrams: number;
  carbsGrams: number;
  fatGrams: number;
}

export interface MacroFactorImportSummary {
  sheetsFound: string[];
  targets: Map<number, ParsedTarget>;
  expenditureByDate: Map<string, ParsedExpenditure>;
  weightsByDate: Map<string, number>;
}

export function parseMacroFactorWorkbook(bytes: Uint8Array, filename?: string): MacroFactorImportSummary {
  const isCsv = (filename ?? "").toLowerCase().endsWith(".csv");
  const workbook = isCsv
    ? XLSX.read(new TextDecoder("utf-8").decode(bytes), { type: "string", cellDates: false })
    : XLSX.read(bytes, { type: "array", cellDates: false });

  const sheetsFound = [...workbook.SheetNames];
  const targets = new Map<number, ParsedTarget>();
  const explicitProgramDows = new Set<number>();
  const expenditureByDate = new Map<string, ParsedExpenditure>();
  const weightsByDate = new Map<string, number>();

  // Track latest date per day-of-week when inferring targets from dated rows or versioned program sheets
  const latestTargetDateByDow = new Map<number, string>();
  const latestProgramDateByDow = new Map<number, string>();
  type ParsedWeightGoal = {
    goalType?: string;
    targetWeightKg?: number;
    goalRateKgPerWeek?: number;
  };
  let activeWeightGoal: ParsedWeightGoal | null = null;

  const mergeExp = (date: string, patch: ParsedExpenditure) => {
    const existing = expenditureByDate.get(date) ?? {};
    expenditureByDate.set(date, {
      ...existing,
      ...(patch.expenditureKcal !== undefined ? { expenditureKcal: patch.expenditureKcal } : {}),
      ...(patch.trendWeightKg !== undefined ? { trendWeightKg: patch.trendWeightKg } : {}),
      ...(patch.scaleWeightKg !== undefined ? { scaleWeightKg: patch.scaleWeightKg } : {}),
      ...(patch.goalType !== undefined ? { goalType: patch.goalType } : {}),
      ...(patch.goalRateKgPerWeek !== undefined ? { goalRateKgPerWeek: patch.goalRateKgPerWeek } : {}),
      ...(patch.targetWeightKg !== undefined ? { targetWeightKg: patch.targetWeightKg } : {}),
    });
  };

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
    if (rows.length === 0) continue;

    const headers = Object.keys(rows[0] ?? {});
    if (headers.length === 0) continue;
    const sheetNorm = normKey(sheetName);

    const dateCol = findColumn(headers, [(h) => h === "date", (h) => h.startsWith("date ")]);
    const dayCol = findColumn(headers, [
      (h) => h === "day" || h === "day of week" || h === "weekday" || h.includes("weekday"),
    ]);

    // 0. Weight Goals sheet (active goal type, target weight, weekly rate)
    if (sheetNorm.includes("weight goal")) {
      const wgGoalCol = findColumn(headers, [(h) => h === "goal" || h.includes("goal type")]);
      const wgStatusCol = findColumn(headers, [(h) => h === "status"]);
      const wgTargetCol = findColumn(headers, [(h) => h.includes("goal weight") || h.includes("target weight")]);
      const wgRateCol = findColumn(headers, [(h) => h.includes("goal rate") || h.includes("weekly rate")]);
      const wgStartWeightCol = findColumn(headers, [(h) => h.includes("starting trend weight"), (h) => h.includes("starting scale weight")]);
      if (wgGoalCol) {
        let fallbackGoal: ParsedWeightGoal | null = null;
        for (const row of rows) {
          const goalVal = row[wgGoalCol];
          if (typeof goalVal !== "string" || !goalVal.trim()) continue;
          const statusVal = wgStatusCol ? String(row[wgStatusCol] ?? "").trim().toLowerCase() : "";
          const rawTarget = wgTargetCol ? parseNumber(row[wgTargetCol]) : null;
          const targetWeightKg =
            rawTarget !== null && rawTarget > 0
              ? isLbsHeader(wgTargetCol)
                ? rawTarget / LBS_PER_KG
                : rawTarget
              : undefined;
          let goalRateKgPerWeek: number | undefined;
          const rawRate = wgRateCol ? parseNumber(row[wgRateCol]) : null;
          if (rawRate !== null) {
            const rateNorm = wgRateCol ? normKey(wgRateCol) : "";
            if (rateNorm.includes("%")) {
              // Percent of body weight per week -> approximate kg/week using target or starting weight
              const refKg =
                targetWeightKg ??
                (() => {
                  const sw = wgStartWeightCol ? parseNumber(row[wgStartWeightCol]) : null;
                  if (sw === null || sw <= 0) return undefined;
                  return isLbsHeader(wgStartWeightCol) ? sw / LBS_PER_KG : sw;
                })();
              if (refKg !== undefined) {
                const signedPct = goalVal.toLowerCase().includes("loss") ? -Math.abs(rawRate) : rawRate;
                goalRateKgPerWeek = Math.round(((refKg * signedPct) / 100) * 1000) / 1000;
              }
            } else {
              goalRateKgPerWeek = isLbsHeader(wgRateCol) ? rawRate / LBS_PER_KG : rawRate;
            }
          }
          const parsedGoal = {
            goalType: goalVal.trim(),
            targetWeightKg,
            goalRateKgPerWeek,
          };
          fallbackGoal = parsedGoal;
          if (statusVal === "in progress" || statusVal === "active") {
            activeWeightGoal = parsedGoal;
          }
        }
        if (!activeWeightGoal && fallbackGoal) {
          activeWeightGoal = fallbackGoal;
        }
      }
      continue;
    }

    // 1. Macro Program / Nutrition Program Settings sheet (day-of-week rows)
    const isProgramSheet =
      sheetNorm.includes("macro program") ||
      sheetNorm.includes("target") ||
      sheetNorm.includes("program");

    if (dayCol || isProgramSheet) {
      const programDateCol = findColumn(headers, [
        (h) => h.includes("update date"),
        (h) => h === "date" || h.endsWith(" date"),
      ]);
      const calCol = findColumn(headers, [
        (h) => h.includes("target") && h.includes("cal"),
        (h) => (h.includes("calorie") || h === "kcal" || h === "calories") && !h.includes("expenditure") && !h.includes("average"),
      ]);
      const proCol = findColumn(headers, [
        (h) => h.includes("target") && h.includes("protein"),
        (h) => h.includes("protein"),
      ]);
      const carbCol = findColumn(headers, [
        (h) => h.includes("target") && h.includes("carb"),
        (h) => h.includes("carb"),
      ]);
      const fatCol = findColumn(headers, [
        (h) => h.includes("target") && h.includes("fat"),
        (h) => h === "fat" || h.startsWith("fat "),
      ]);
      const dayTypeCol = findColumn(headers, [
        (h) => h.includes("day type") || h === "type",
      ]);

      if (dayCol && calCol && proCol && carbCol && fatCol) {
        for (const row of rows) {
          const rawDay = String(row[dayCol] ?? "").toLowerCase().trim();
          const dow = DAY_NAME_TO_MON0[rawDay];
          if (dow === undefined) continue;
          const calories = parseNumber(row[calCol]);
          const proteinGrams = parseNumber(row[proCol]);
          const carbsGrams = parseNumber(row[carbCol]);
          const fatGrams = parseNumber(row[fatCol]);
          if (
            calories === null ||
            proteinGrams === null ||
            carbsGrams === null ||
            fatGrams === null
          ) {
            continue;
          }
          const rowDate = programDateCol ? parseDateCell(row[programDateCol]) : null;
          const prevProgDate = latestProgramDateByDow.get(dow);
          if (rowDate && prevProgDate && rowDate < prevProgDate) {
            continue;
          }
          if (rowDate) {
            latestProgramDateByDow.set(dow, rowDate);
          }
          const dayType = dayTypeCol && row[dayTypeCol] ? String(row[dayTypeCol]).trim() : undefined;
          targets.set(dow, { dayType, calories, proteinGrams, carbsGrams, fatGrams });
          explicitProgramDows.add(dow);
        }
      }
    }

    // 2. Dated sheets: Expenditure, Scale Weight, Weight Trend, Calories & Macros, Quick Export
    if (!dateCol) continue;

    const expCol = findColumn(headers, [
      (h) => h.includes("expenditure"),
      (h) => h.includes("tdee"),
    ]);
    const trendWeightCol = findColumn(headers, [
      (h) => h.includes("trend weight") || h.includes("weight trend"),
      (h) => sheetNorm.includes("trend") && h.includes("weight"),
    ]);
    const scaleWeightCol = findColumn(headers, [
      (h) => h.includes("scale weight"),
      (h) =>
        (h === "weight" || h.startsWith("weight ")) &&
        !h.includes("trend") &&
        !h.includes("target") &&
        !h.includes("goal"),
    ]);
    const goalTypeCol = findColumn(headers, [(h) => h.includes("goal type") || h === "goal"]);
    const goalRateCol = findColumn(headers, [(h) => h.includes("goal rate") || h.includes("weekly rate")]);
    const targetWeightCol = findColumn(headers, [(h) => h.includes("target weight") || h.includes("goal weight")]);

    const targetCalCol = findColumn(headers, [
      (h) => h.includes("target") && (h.includes("cal") || h.includes("kcal")),
    ]);
    const targetProCol = findColumn(headers, [
      (h) => h.includes("target") && h.includes("protein"),
    ]);
    const targetCarbCol = findColumn(headers, [
      (h) => h.includes("target") && h.includes("carb"),
    ]);
    const targetFatCol = findColumn(headers, [
      (h) => h.includes("target") && h.includes("fat"),
    ]);

    for (const row of rows) {
      const dateStr = parseDateCell(row[dateCol]);
      if (!dateStr) continue;

      const patch: ParsedExpenditure = {};

      if (expCol) {
        const expVal = parseNumber(row[expCol]);
        if (expVal !== null && expVal > 0) {
          patch.expenditureKcal = Math.round(expVal * 10) / 10;
        }
      }

      if (trendWeightCol) {
        const tw = parseNumber(row[trendWeightCol]);
        if (tw !== null && tw > 0) {
          patch.trendWeightKg = toKg(tw, trendWeightCol);
        }
      }

      if (scaleWeightCol) {
        const sw = parseNumber(row[scaleWeightCol]);
        if (sw !== null && sw > 0) {
          const kg = toKg(sw, scaleWeightCol);
          patch.scaleWeightKg = kg;
          weightsByDate.set(dateStr, kg);
        }
      }

      if (goalTypeCol && row[goalTypeCol] !== null && row[goalTypeCol] !== undefined) {
        const gt = String(row[goalTypeCol]).trim();
        if (gt) patch.goalType = gt;
      }

      if (goalRateCol) {
        const gr = parseNumber(row[goalRateCol]);
        if (gr !== null) {
          patch.goalRateKgPerWeek = isLbsHeader(goalRateCol)
            ? Math.round((gr / LBS_PER_KG) * 1000) / 1000
            : gr;
        }
      }

      if (targetWeightCol) {
        const tgtW = parseNumber(row[targetWeightCol]);
        if (tgtW !== null && tgtW > 0) {
          patch.targetWeightKg = toKg(tgtW, targetWeightCol);
        }
      }

      if (Object.keys(patch).length > 0) {
        mergeExp(dateStr, patch);
      }

      // If this sheet has dated target columns (e.g. Quick Export or Calories & Macros),
      // capture the most recent target for each day of week (only if not already set by Macro Program)
      if (targetCalCol && targetProCol && targetCarbCol && targetFatCol) {
        const cal = parseNumber(row[targetCalCol]);
        const pro = parseNumber(row[targetProCol]);
        const carb = parseNumber(row[targetCarbCol]);
        const fat = parseNumber(row[targetFatCol]);
        if (cal !== null && pro !== null && carb !== null && fat !== null && cal > 0) {
          const dow = getDayOfWeekMon0(dateStr);
          if (!explicitProgramDows.has(dow)) {
            const prevDate = latestTargetDateByDow.get(dow);
            if (!targets.has(dow) || (prevDate !== undefined && dateStr >= prevDate)) {
              latestTargetDateByDow.set(dow, dateStr);
              targets.set(dow, {
                calories: cal,
                proteinGrams: pro,
                carbsGrams: carb,
                fatGrams: fat,
              });
            }
          }
        }
      }
    }
  }

  if (activeWeightGoal && expenditureByDate.size > 0) {
    const latestDate = [...expenditureByDate.keys()].sort().pop();
    if (latestDate) {
      mergeExp(latestDate, activeWeightGoal);
    }
  }

  return { sheetsFound, targets, expenditureByDate, weightsByDate };
}

export async function handleMacroFactorImport(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return corsPreflight();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST required." }, 405);

  const authRes = await verifyDeviceBearer(request, env);
  if (!authRes.ok) return authRes.response;
  const { userId } = authRes.auth;

  const rawContentType = request.headers.get("Content-Type") ?? "";
  const contentType = rawContentType.toLowerCase();
  let fileBytes: Uint8Array;
  let filename = request.headers.get("X-Filename") ?? "export.xlsx";

  try {
    if (contentType.includes("multipart/form-data")) {
      const rawBytes = await readBodyBytesWithLimit(request, MAX_IMPORT_BYTES + 256 * 1024);
      const formData = await new Response(rawBytes, {
        headers: { "Content-Type": rawContentType },
      }).formData();
      const file = formData.get("file");
      if (!file || typeof file === "string") {
        return jsonResponse({ ok: false, error: "Missing multipart field 'file'." }, 400);
      }
      if (file.size > MAX_IMPORT_BYTES) {
        return jsonResponse({ ok: false, error: "File too large (max 15 MB)." }, 413);
      }
      filename = file.name || filename;
      fileBytes = new Uint8Array(await file.arrayBuffer());
    } else {
      fileBytes = await readBodyBytesWithLimit(request, MAX_IMPORT_BYTES);
    }
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonResponse({ ok: false, error: "File too large (max 15 MB)." }, 413);
    }
    return jsonResponse({ ok: false, error: "Failed to read upload body." }, 400);
  }

  if (fileBytes.byteLength === 0) {
    return jsonResponse({ ok: false, error: "Uploaded file is empty." }, 400);
  }

  let parsed: MacroFactorImportSummary;
  try {
    parsed = parseMacroFactorWorkbook(fileBytes, filename);
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        error: `Failed to parse spreadsheet: ${err instanceof Error ? err.message : "invalid file"}`,
      },
      400,
    );
  }

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];

  for (const [dow, tgt] of parsed.targets.entries()) {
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
      ).bind(userId, dow, tgt.dayType ?? null, tgt.calories, tgt.proteinGrams, tgt.carbsGrams, tgt.fatGrams, nowIso),
    );
  }

  for (const [dateStr, exp] of parsed.expenditureByDate.entries()) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO expenditure_history
          (user_id, date, expenditure_kcal, trend_weight_kg, scale_weight_kg, goal_type, goal_rate_kg_per_week, target_weight_kg, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, date) DO UPDATE SET
          expenditure_kcal = COALESCE(excluded.expenditure_kcal, expenditure_history.expenditure_kcal),
          trend_weight_kg = COALESCE(excluded.trend_weight_kg, expenditure_history.trend_weight_kg),
          scale_weight_kg = COALESCE(excluded.scale_weight_kg, expenditure_history.scale_weight_kg),
          goal_type = COALESCE(excluded.goal_type, expenditure_history.goal_type),
          goal_rate_kg_per_week = COALESCE(excluded.goal_rate_kg_per_week, expenditure_history.goal_rate_kg_per_week),
          target_weight_kg = COALESCE(excluded.target_weight_kg, expenditure_history.target_weight_kg),
          updated_at = excluded.updated_at`,
      ).bind(
        userId,
        dateStr,
        exp.expenditureKcal ?? null,
        exp.trendWeightKg ?? null,
        exp.scaleWeightKg ?? null,
        exp.goalType ?? null,
        exp.goalRateKgPerWeek ?? null,
        exp.targetWeightKg ?? null,
        nowIso,
      ),
    );
  }

  for (const [dateStr, weightKg] of parsed.weightsByDate.entries()) {
    const id = `mf-xlsx-${dateStr}`;
    statements.push(
      env.DB.prepare(
        `INSERT INTO weight_entries (user_id, id, date, recorded_at, weight_kg, source_app, deleted, updated_at)
         VALUES (?, ?, ?, ?, ?, 'macrofactor-xlsx', 0, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
          recorded_at = excluded.recorded_at,
          weight_kg = excluded.weight_kg,
          deleted = 0,
          updated_at = excluded.updated_at`,
      ).bind(userId, id, dateStr, `${dateStr}T00:00:00Z`, weightKg, nowIso),
    );
  }

  statements.push(
    env.DB.prepare(
      `INSERT INTO sync_meta (user_id, key, value, updated_at) VALUES (?, 'last_xlsx_import_at', ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(userId, nowIso, nowIso),
  );

  // Batch in chunks of 100 to stay well within D1 statement batch limits
  await batchInChunks(env.DB, statements, 100);

  const latestExp = await env.DB.prepare(
    `SELECT expenditure_kcal, trend_weight_kg
     FROM expenditure_history
     WHERE user_id = ? AND (expenditure_kcal IS NOT NULL OR trend_weight_kg IS NOT NULL)
     ORDER BY date DESC
     LIMIT 1`,
  )
    .bind(userId)
    .first<{ expenditure_kcal: number | null; trend_weight_kg: number | null }>();

  logInfo("macrofactor_xlsx_import", {
    userId,
    filename,
    sheetsFound: parsed.sheetsFound,
    targetsUpdated: parsed.targets.size,
    expenditureRows: parsed.expenditureByDate.size,
    weightRows: parsed.weightsByDate.size,
  });

  return jsonResponse({
    ok: true,
    sheetsFound: parsed.sheetsFound,
    targetsUpdated: parsed.targets.size,
    targetRows: parsed.targets.size,
    expenditureRows: parsed.expenditureByDate.size,
    weightRows: parsed.weightsByDate.size,
    latestExpenditureKcal: latestExp?.expenditure_kcal ?? null,
    latestTrendWeightKg: latestExp?.trend_weight_kg ?? null,
  });
}
