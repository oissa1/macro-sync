export type LogLevel = "info" | "warn" | "error";

export function logJson(
  level: LogLevel,
  event: string,
  fields?: Record<string, unknown>,
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...(fields ?? {}),
  };
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function logInfo(event: string, fields?: Record<string, unknown>): void {
  logJson("info", event, fields);
}

export function logWarn(event: string, fields?: Record<string, unknown>): void {
  logJson("warn", event, fields);
}

export function logError(event: string, fields?: Record<string, unknown>): void {
  logJson("error", event, fields);
}
