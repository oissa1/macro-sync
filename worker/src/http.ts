export const BASE_SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
};

export const OPEN_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  const merged: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    ...BASE_SECURITY_HEADERS,
    ...OPEN_CORS_HEADERS,
    ...(headers ?? {}),
  };
  return new Response(JSON.stringify(body), { status, headers: merged });
}

export function corsPreflight(headers?: Record<string, string>): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...OPEN_CORS_HEADERS,
      ...(headers ?? {}),
    },
  });
}

export class BodyTooLargeError extends Error {
  readonly maxBytes: number;
  constructor(maxBytes: number) {
    super(`Request body exceeds maximum size of ${maxBytes} bytes.`);
    this.name = "BodyTooLargeError";
    this.maxBytes = maxBytes;
  }
}

/**
 * Streams a Request body into a Uint8Array while strictly enforcing `maxBytes`,
 * preventing unbounded memory buffering on large or malicious payloads.
 */
export async function readBodyBytesWithLimit(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLengthHeader = request.headers.get("Content-Length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new BodyTooLargeError(maxBytes);
    }
  }

  if (!request.body) {
    return new Uint8Array(0);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new BodyTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function readTextWithLimit(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const bytes = await readBodyBytesWithLimit(request, maxBytes);
  return new TextDecoder("utf-8").decode(bytes);
}

export function getPublicBaseUrl(request: Request, env: Env): string {
  const configured = (env.MCP_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  if (configured) {
    return configured;
  }
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}`;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
