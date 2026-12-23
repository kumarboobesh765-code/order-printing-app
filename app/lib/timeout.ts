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
