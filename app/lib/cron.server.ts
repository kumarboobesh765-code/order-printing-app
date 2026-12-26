// Cron endpoint authorization: constant-time secret comparison.
import { createHash, timingSafeEqual } from "node:crypto";

/** Constant-time string equality (digests first, so length and
 *  content timing do not leak). */
export function constantTimeEqual(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a).digest();
  const digestB = createHash("sha256").update(b).digest();
  return timingSafeEqual(digestA, digestB);
}

/** True only for an exact `Authorization: Bearer <CRON_SECRET>`.
 *  Unset/empty secret disables the endpoint (fail closed). */
export function cronAuthorized(
  authorizationHeader: string | null,
  secret: string | undefined,
): boolean {
  if (!secret) return false;
  return constantTimeEqual(authorizationHeader ?? "", `Bearer ${secret}`);
}
