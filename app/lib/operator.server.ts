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

// Simple in-memory login throttle (single instance; enough to slow
// guessing — the password hash is the real protection).
const attempts = new Map<string, { count: number; resetAt: number }>();
export function loginThrottled(key: string, now: number = Date.now()): boolean {
  const entry = attempts.get(key);
  return Boolean(entry && entry.resetAt > now && entry.count >= 10);
}
export function recordLoginAttempt(key: string, now: number = Date.now()): void {
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
  } else {
    entry.count++;
  }
}
