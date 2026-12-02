const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

export const DAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function formatDateInTimezone(date: Date, timeZone: string): string {
  const tz = isValidTimezone(timeZone) ? timeZone : "America/Los_Angeles";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function isValidDateString(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Returns day-of-week index where 0 = Monday .. 6 = Sunday,
 * matching `daily_targets.day_of_week`.
 */
export function getDayOfWeekMon0(dateStr: string): number {
  const m = DATE_RE.exec(dateStr);
  if (!m) return 0;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const jsDay = d.getUTCDay(); // 0 = Sunday .. 6 = Saturday
  return (jsDay + 6) % 7;
}

export function addDays(dateStr: string, deltaDays: number): string {
  const m = DATE_RE.exec(dateStr);
  if (!m) return dateStr;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

function getTimezoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(utcMs));

  const year = Number(parts.find((p) => p.type === "year")?.value ?? "1970");
  const month = Number(parts.find((p) => p.type === "month")?.value ?? "1");
  const day = Number(parts.find((p) => p.type === "day")?.value ?? "1");
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const second = Number(parts.find((p) => p.type === "second")?.value ?? "0");

  const asUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  return asUtcMs - utcMs;
}

function zonedWallClockToUtcIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): string {
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const firstGuess = targetAsUtcMs - getTimezoneOffsetMs(targetAsUtcMs, timeZone);
  const secondGuess = targetAsUtcMs - getTimezoneOffsetMs(firstGuess, timeZone);
  return new Date(secondGuess).toISOString();
}

export function buildRecordedIsoTimestamp(
  dateStr: string,
  timeStr?: string,
  timezone = "America/Los_Angeles",
): string {
  const tz = isValidTimezone(timezone) ? timezone : "America/Los_Angeles";
  const dateMatch = DATE_RE.exec(dateStr);
  if (!dateMatch) {
    return new Date().toISOString();
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);

  if (timeStr && TIME_RE.test(timeStr.trim())) {
    const m = TIME_RE.exec(timeStr.trim())!;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    const ss = Number(m[3] ?? "0");
    if (hh <= 23 && mm <= 59 && ss <= 59) {
      return zonedWallClockToUtcIso(year, month, day, hh, mm, ss, tz);
    }
  }

  const now = new Date();
  if (dateStr === formatDateInTimezone(now, tz)) {
    return now.toISOString();
  }
  return zonedWallClockToUtcIso(year, month, day, 12, 0, 0, tz);
}

export async function getUserTimezone(
  db: D1Database,
  env: Env,
  userId: string,
): Promise<string> {
  const row = await db
    .prepare("SELECT value FROM sync_meta WHERE user_id = ? AND key = 'timezone'")
    .bind(userId)
    .first<{ value: string }>();
  const candidate = (row?.value ?? "").trim();
  if (candidate && isValidTimezone(candidate)) {
    return candidate;
  }
  const fallback = (env.DEFAULT_TIMEZONE ?? "America/Los_Angeles").trim();
  return isValidTimezone(fallback) ? fallback : "America/Los_Angeles";
}
