// Browser storage that can never break the app. Embedded iframes,
// private/incognito windows and strict cookie/storage policies can
// make localStorage throw on access (Shopify requires apps to work
// without local storage). Every read/write goes through here:
// failures fall back to an in-memory map for this page session, so
// preferences (last print setup, station id, silent printing)
// simply do not persist across reloads instead of crashing.

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const memoryFallback = new Map<string, string>();

function resolveStorage(
  storage: StorageLike | null | undefined,
): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function safeStorageGet(
  storage: StorageLike | null | undefined,
  key: string,
): string | null {
  const target = resolveStorage(storage);
  if (target) {
    try {
      const value = target.getItem(key);
      if (value !== null) return value;
    } catch {
      // Blocked: fall through to the in-memory copy.
    }
  }
  return memoryFallback.get(key) ?? null;
}

/** Returns true only when the value really persisted to storage. */
export function safeStorageSet(
  storage: StorageLike | null | undefined,
  key: string,
  value: string,
): boolean {
  memoryFallback.set(key, value);
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    target.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeStorageRemove(
  storage: StorageLike | null | undefined,
  key: string,
): boolean {
  memoryFallback.delete(key);
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    target.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
