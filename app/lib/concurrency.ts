// Optimistic concurrency for the template-settings JSON blob
// (Templates + Settings pages both read-modify-write it). The
// loader hands the page a version token = hash of the exact stored
// JSON; a save must present the token it loaded. If someone else
// saved in between, the token no longer matches and the save is
// refused with a reload message instead of silently overwriting
// their change. The server additionally writes with a conditional
// updateMany on the exact stored JSON, so even a race inside the
// request itself cannot lose an update. No schema change needed.

export const SETTINGS_CONFLICT_MESSAGE =
  "Someone else changed these settings while you were editing. " +
  "Reload the page to see the latest version, then make your " +
  "change again — nothing was overwritten.";

/** Stable version token for the stored settings JSON (cyrb53 pair). */
export function settingsVersion(rawJson: string | null | undefined): string {
  const raw = rawJson ?? "";
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${raw.length.toString(36)}.${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}`;
}

export function isSettingsVersionCurrent(
  expected: string | null | undefined,
  rawJson: string | null | undefined,
): boolean {
  return Boolean(expected) && expected === settingsVersion(rawJson);
}
