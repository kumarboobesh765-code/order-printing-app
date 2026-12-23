// Read value/checked off a Polaris web-component form-control event.
//
// Capture synchronously in the handler: React may run a setState updater
// after dispatch finishes, by which time event.currentTarget is null
// (live bug: typing a 2nd character in Templates > Store name crashed
// with "Cannot read properties of null (reading 'value')" because the
// updater read event.currentTarget.value lazily). event.target is the
// Polaris element itself and carries value/checked; currentTarget is
// only a fallback. Never throws on a null/missing target.
interface FieldLike {
  value?: unknown;
  checked?: unknown;
}

function fieldOf(event: unknown): FieldLike {
  const e = event as
    | { target?: FieldLike | null; currentTarget?: FieldLike | null }
    | null
    | undefined;
  return e?.target ?? e?.currentTarget ?? {};
}

export function eventValue(event: unknown): string {
  return String(fieldOf(event).value ?? "");
}

export function eventChecked(event: unknown): boolean {
  return Boolean(fieldOf(event).checked);
}
