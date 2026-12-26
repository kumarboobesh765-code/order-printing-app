// Operator area auth (Phase 7): separate login, no Shopify session.
// Env: OPERATOR_PASSWORD_HASH="scrypt:<saltHex>:<hashHex>" and
// OPERATOR_SESSION_SECRET (long random string). Generate a hash with:
//   node -e "const c=require('crypto');const s=c.randomBytes(16);console.log('scrypt:'+s.toString('hex')+':'+c.scryptSync(process.argv[1],s,64).toString('hex'))" 'your-password'
// If either env var is missing the operator area is disabled (503),
// never open. Sessions are HMAC-signed, httpOnly, 8h expiry.
import { createHmac, scryptSync, timingSafeEqual } from "node:crypto";

export const OPERATOR_COOKIE = "operator_session";
const SESSION_MS = 8 * 60 * 60 * 1000;

export function operatorConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.OPERATOR_PASSWORD_HASH && env.OPERATOR_SESSION_SECRET);
}

export function verifyOperatorPassword(
  password: string,
  storedHash: string | undefined,
): boolean {
  if (!password || !storedHash) return false;
  const [scheme, saltHex, hashHex] = storedHash.split(":");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, "hex");
    const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createOperatorSession(
  secret: string,
  now: number = Date.now(),
): string {
  const payload = Buffer.from(
    JSON.stringify({ exp: now + SESSION_MS, role: "operator" }),
  ).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

export function verifyOperatorSession(
  token: string | null | undefined,
  secret: string | undefined,
  now: number = Date.now(),
): boolean {
  if (!token || !secret) return false;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return false;
  const expected = Buffer.from(sign(payload, secret));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return false;
  }
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    return data.role === "operator" && typeof data.exp === "number" && data.exp > now;
  } catch {
    return false;
  }
}

export function operatorSessionFromCookie(
  cookieHeader: string | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!operatorConfigured(env)) return false;
  const match = (cookieHeader ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${OPERATOR_COOKIE}=`));
  return verifyOperatorSession(
    match?.slice(OPERATOR_COOKIE.length + 1),
    env.OPERATOR_SESSION_SECRET,
  );
}

export function operatorCookieHeader(token: string, secure: boolean): string {
  return [
    `${OPERATOR_COOKIE}=${token}`,
    "Path=/operator",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MS / 1000}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function clearOperatorCookieHeader(secure: boolean): string {
  return [
    `${OPERATOR_COOKIE}=`,
    "Path=/operator",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

// In-memory login throttle (single instance). Two buckets:
// - per client IP: 10 attempts / 15 min
// - global: 30 attempts / 15 min across ALL IPs
// The global bucket is the fake-header defence: rotating spoofed
// x-forwarded-for values mints fresh per-IP buckets but cannot
// reset the global cap, and there is exactly one operator account
// to brute-force. Trade-off: a sustained attack can lock the
// operator out for the window — acceptable for a private area,
// and every attempt is logged (see operator route).
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_PER_IP = 10;
const LOGIN_MAX_GLOBAL = 30;
const MAX_TRACKED_IPS = 10_000;
const attempts = new Map<string, { count: number; resetAt: number }>();
const GLOBAL_KEY = "__global__";

/**
 * Client key for throttling/logging. Behind Render's proxy the
 * LAST x-forwarded-for entry is the one the proxy appended (the
 * real peer); earlier entries are client-supplied and spoofable,
 * so they are never trusted. Anything unparseable is "unknown"
 * (still bounded by the global bucket).
 */
export function operatorClientKey(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for") ?? "";
  const last = forwarded.split(",").map((part) => part.trim()).filter(Boolean).pop() ?? "";
  const ipv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(last);
  const ipv6 = /^[0-9a-fA-F:]+$/.test(last) && last.includes(":");
  return ipv4 || ipv6 ? last : "unknown";
}

function bucket(key: string, now: number) {
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    const fresh = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    attempts.set(key, fresh);
    return fresh;
  }
  return entry;
}

export function loginThrottled(key: string, now: number = Date.now()): boolean {
  const perIp = attempts.get(key);
  if (perIp && perIp.resetAt > now && perIp.count >= LOGIN_MAX_PER_IP) return true;
  const global = attempts.get(GLOBAL_KEY);
  return Boolean(global && global.resetAt > now && global.count >= LOGIN_MAX_GLOBAL);
}

export function recordLoginAttempt(key: string, now: number = Date.now()): void {
  // Bound memory: an attacker minting keys cannot grow the map
  // without limit (expired entries pruned, hard cap enforced).
  if (attempts.size > MAX_TRACKED_IPS) {
    for (const [k, entry] of attempts) {
      if (entry.resetAt <= now) attempts.delete(k);
    }
    if (attempts.size > MAX_TRACKED_IPS) {
      for (const k of attempts.keys()) {
        if (k !== GLOBAL_KEY) attempts.delete(k);
        if (attempts.size <= MAX_TRACKED_IPS) break;
      }
    }
  }
  bucket(key, now).count++;
  bucket(GLOBAL_KEY, now).count++;
}

/** A successful login clears that IP's bucket; the global bucket
 *  keeps counting so success cannot be used to reset the cap. */
export function recordLoginSuccess(key: string): void {
  attempts.delete(key);
}

/** Test isolation. */
export function clearLoginAttempts(): void {
  attempts.clear();
}
