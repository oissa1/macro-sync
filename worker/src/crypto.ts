const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function randomBase64Url(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

export function randomHex(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export async function sha256Bytes(data: string | Uint8Array): Promise<Uint8Array> {
  const input = typeof data === "string" ? encoder.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", input);
  return new Uint8Array(digest);
}

export async function sha256Hex(data: string): Promise<string> {
  return bytesToHex(await sha256Bytes(data));
}

export async function pkceS256Challenge(verifier: string): Promise<string> {
  return bytesToBase64Url(await sha256Bytes(verifier));
}

function constantTimeEqualFixedLength(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  // Prefer Cloudflare Workers' native crypto.subtle.timingSafeEqual when available.
  const subtleWithTiming = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer) => boolean;
  };
  if (typeof subtleWithTiming.timingSafeEqual === "function") {
    return subtleWithTiming.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

/**
 * Constant-time string comparison resistant to length-oracle timing attacks.
 * Computes HMAC-SHA256 of both inputs under an ephemeral random key so both
 * compared buffers always have fixed length (32 bytes).
 */
export async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const ephemeralKeyBytes = new Uint8Array(32);
  crypto.getRandomValues(ephemeralKeyBytes);
  const key = await crypto.subtle.importKey(
    "raw",
    ephemeralKeyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const [macA, macB] = await Promise.all([
    crypto.subtle.sign("HMAC", key, encoder.encode(a)),
    crypto.subtle.sign("HMAC", key, encoder.encode(b)),
  ]);
  return constantTimeEqualFixedLength(new Uint8Array(macA), new Uint8Array(macB));
}

export interface WebSessionClaims {
  iss: string;
  sub: string;
  email: string;
  name: string;
  purpose: "web_session";
  iat: number;
  exp: number;
  jti: string;
}

export type WebSessionVerifyResult =
  | { ok: true; claims: WebSessionClaims }
  | { ok: false; reason: "expired" | "invalid" };

async function importSessionHmacKey(secret: string): Promise<CryptoKey> {
  const validSecret = assertValidJwtSecret(secret);
  const keyMaterial = await sha256Bytes(`macro-sync:web-session-jwt:v1:${validSecret}`);
  return crypto.subtle.importKey(
    "raw",
    keyMaterial,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signWebSessionJwt(
  claims: WebSessionClaims,
  secret: string,
): Promise<string> {
  assertValidJwtSecret(secret);
  const header = { alg: "HS256", typ: "JWT" };
  const headerB64 = bytesToBase64Url(encoder.encode(JSON.stringify(header)));
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(claims)));
  const signingInput = `${headerB64}.${payloadB64}`;

  const key = await importSessionHmacKey(secret);
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${signingInput}.${sigB64}`;
}

export async function verifyWebSessionJwt(
  token: string,
  secret: string,
  expected: { issuer: string },
): Promise<WebSessionVerifyResult> {
  assertValidJwtSecret(secret);
  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "invalid" };
  }
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) {
    return { ok: false, reason: "invalid" };
  }

  let headerObj: unknown;
  let payloadObj: unknown;
  let sigBytes: Uint8Array;
  try {
    headerObj = JSON.parse(decoder.decode(base64UrlToBytes(headerB64)));
    payloadObj = JSON.parse(decoder.decode(base64UrlToBytes(payloadB64)));
    sigBytes = base64UrlToBytes(sigB64);
  } catch {
    return { ok: false, reason: "invalid" };
  }

  if (
    !headerObj ||
    typeof headerObj !== "object" ||
    (headerObj as Record<string, unknown>).alg !== "HS256"
  ) {
    return { ok: false, reason: "invalid" };
  }

  const key = await importSessionHmacKey(secret);
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput));
  const expectedSigBytes = new Uint8Array(expectedSigBuf);
  if (!constantTimeEqualFixedLength(sigBytes, expectedSigBytes)) {
    return { ok: false, reason: "invalid" };
  }

  if (!payloadObj || typeof payloadObj !== "object") {
    return { ok: false, reason: "invalid" };
  }
  const c = payloadObj as Record<string, unknown>;
  if (
    typeof c.iss !== "string" ||
    typeof c.sub !== "string" ||
    typeof c.email !== "string" ||
    typeof c.name !== "string" ||
    c.purpose !== "web_session" ||
    typeof c.exp !== "number" ||
    typeof c.iat !== "number" ||
    typeof c.jti !== "string"
  ) {
    return { ok: false, reason: "invalid" };
  }

  if (c.iss !== expected.issuer || !c.sub.trim()) {
    return { ok: false, reason: "invalid" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (c.exp <= nowSec) {
    return { ok: false, reason: "expired" };
  }

  return {
    ok: true,
    claims: {
      iss: c.iss,
      sub: c.sub,
      email: c.email,
      name: c.name,
      purpose: "web_session",
      iat: c.iat,
      exp: c.exp,
      jti: c.jti,
    },
  };
}

export interface JwtClaims {
  iss: string;
  sub: string;
  aud: string;
  client_id: string;
  scope: string;
  iat: number;
  exp: number;
  jti: string;
}

export function assertValidJwtSecret(secret: unknown): string {
  if (typeof secret !== "string" || secret.trim().length < 16) {
    throw new Error("JWT_SECRET is not configured or is too short (minimum 16 characters).");
  }
  return secret;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const validSecret = assertValidJwtSecret(secret);
  // Derive a fixed-length domain-separated key from JWT_SECRET
  const keyMaterial = await sha256Bytes(`macro-sync:oauth-jwt:v1:${validSecret}`);
  return crypto.subtle.importKey(
    "raw",
    keyMaterial,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signHs256Jwt(claims: JwtClaims, secret: string): Promise<string> {
  assertValidJwtSecret(secret);
  const header = { alg: "HS256", typ: "JWT" };
  const headerB64 = bytesToBase64Url(encoder.encode(JSON.stringify(header)));
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(claims)));
  const signingInput = `${headerB64}.${payloadB64}`;

  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${signingInput}.${sigB64}`;
}

export type JwtVerifyResult =
  | { ok: true; claims: JwtClaims }
  | { ok: false; reason: "expired" | "invalid" };

export async function verifyHs256Jwt(
  token: string,
  secret: string,
  expected: { issuer: string; audiences: string[] },
): Promise<JwtVerifyResult> {
  assertValidJwtSecret(secret);
  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "invalid" };
  }
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) {
    return { ok: false, reason: "invalid" };
  }

  let headerObj: unknown;
  let payloadObj: unknown;
  let sigBytes: Uint8Array;
  try {
    headerObj = JSON.parse(decoder.decode(base64UrlToBytes(headerB64)));
    payloadObj = JSON.parse(decoder.decode(base64UrlToBytes(payloadB64)));
    sigBytes = base64UrlToBytes(sigB64);
  } catch {
    return { ok: false, reason: "invalid" };
  }

  if (
    !headerObj ||
    typeof headerObj !== "object" ||
    (headerObj as Record<string, unknown>).alg !== "HS256"
  ) {
    return { ok: false, reason: "invalid" };
  }

  const key = await importHmacKey(secret);
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(signingInput));
  const expectedSigBytes = new Uint8Array(expectedSigBuf);
  if (!constantTimeEqualFixedLength(sigBytes, expectedSigBytes)) {
    return { ok: false, reason: "invalid" };
  }

  if (!payloadObj || typeof payloadObj !== "object") {
    return { ok: false, reason: "invalid" };
  }
  const c = payloadObj as Record<string, unknown>;
  if (
    typeof c.iss !== "string" ||
    typeof c.sub !== "string" ||
    typeof c.aud !== "string" ||
    typeof c.exp !== "number" ||
    typeof c.iat !== "number" ||
    typeof c.scope !== "string" ||
    typeof c.client_id !== "string" ||
    typeof c.jti !== "string"
  ) {
    return { ok: false, reason: "invalid" };
  }

  if (c.iss !== expected.issuer) {
    return { ok: false, reason: "invalid" };
  }
  if (!expected.audiences.includes(c.aud)) {
    return { ok: false, reason: "invalid" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (c.exp <= nowSec) {
    return { ok: false, reason: "expired" };
  }

  return {
    ok: true,
    claims: {
      iss: c.iss,
      sub: c.sub,
      aud: c.aud,
      client_id: c.client_id,
      scope: c.scope,
      iat: c.iat,
      exp: c.exp,
      jti: c.jti,
    },
  };
}
