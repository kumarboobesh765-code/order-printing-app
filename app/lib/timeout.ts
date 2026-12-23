// Bound an external call so a hung Shopify/DB request can never hang a
// page loader (live bug: Print history / Home blank for minutes while
// the parent loader awaited a webhook-ensure GraphQL call with no
// timeout; the deduped in-flight promise then blocked every load).
// The underlying promise keeps running; its late rejection is swallowed
// here so it cannot surface as an unhandled rejection.
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms}ms`)),
      ms,
    );
  });
  promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** withTimeout + fallback: on timeout OR error, log and return the
 *  fallback instead of throwing, so a hung DB/external call degrades
 *  one widget instead of blanking the whole page. */
export async function withTimeoutFallback<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
  fallback: T,
): Promise<T> {
  try {
    return await withTimeout(promise, ms, label);
  } catch (error) {
    console.error(
      `${label} failed/timed out after <=${ms}ms, using fallback:`,
      error instanceof Error ? error.message : error,
    );
    return fallback;
  }
}

/** Run fn, log how long it took under `label`, return its result.
 *  Errors propagate (wrap with withTimeoutFallback inside if a
 *  fallback is wanted). Used to pinpoint which loader step hangs. */
export async function timed<T>(
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  const start = Date.now();
  try {
    return await fn();
  } finally {
    console.log(`[timing] ${label}: ${Date.now() - start}ms`);
  }
}
