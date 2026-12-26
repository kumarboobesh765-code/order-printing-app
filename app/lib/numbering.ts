// Invoice-number retention rules (Phase 3 task 3): a number issued
// to an order stays that order's forever — cancelling the order
// never frees it, and no other order may ever be issued the same
// formatted number, including after a financial-year series reset
// or a legacy <-> GST numbering switch where sequences restart.
// Pure helpers — smoke-tested directly, no server imports.

/**
 * First sequence at or after `from` whose formatted number is not
 * already taken by another order. Allocation skips taken numbers
 * (burning the sequence value) rather than reissuing one.
 */
export function nextAvailableSequence(
  prefix: string,
  from: number,
  takenFormattedNumbers: ReadonlySet<string>,
  format: (prefix: string, sequence: number) => string,
): number {
  let sequence = Math.max(1, Math.floor(from) || 1);
  while (takenFormattedNumbers.has(format(prefix, sequence))) {
    sequence += 1;
  }
  return sequence;
}
