// Decimal-safe money: every amount is a decimal string (as Shopify
// sends it) converted to BigInt minor units at the currency's own
// decimal places — INR/USD 2, JPY 0, KWD 3 (from Intl, not a
// hard-coded 2). No float ever touches a total, so 0.10 + 0.20 is
// exactly 0.30 and a ¥1,235 total never renders as ¥1,235.00.
// Pure module: documents, custom templates, UI and order mapping
// all share it; smoke-tested directly.

const decimalsCache = new Map<string, number>();

/** Decimal places for a currency code (JPY 0, KWD 3, most 2). */
export function currencyDecimals(currency: string): number {
  const code = (currency || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return 2;
  const cached = decimalsCache.get(code);
  if (cached !== undefined) return cached;
  let decimals = 2;
  try {
    decimals =
      new Intl.NumberFormat("en", { style: "currency", currency: code })
        .resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    decimals = 2;
  }
  decimalsCache.set(code, decimals);
  return decimals;
}

/**
 * Decimal string -> BigInt minor units at the currency's decimals,
 * rounding half away from zero when extra digits are present
 * (Shopify amounts normally arrive already at currency precision).
 * Returns null for non-numeric input.
 */
export function parseMoneyToMinor(
  amount: string | number | null | undefined,
  currency: string,
): bigint | null {
  if (amount === null || amount === undefined) return null;
  const raw = String(amount).trim().replaceAll(",", "");
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(raw);
  if (!match || (match[2] === "" && !match[3])) return null;
  const decimals = currencyDecimals(currency);
  const whole = match[2] || "0";
  const frac = match[3] ?? "";
  let minor = BigInt(whole) * 10n ** BigInt(decimals);
  if (decimals > 0) {
    minor += BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
  }
  // Round on the first dropped digit (half away from zero).
  const dropped = frac.slice(decimals);
  if (dropped && dropped[0] >= "5") minor += 1n;
  return match[1] === "-" ? -minor : minor;
}

/** BigInt minor units -> decimal string at currency precision. */
export function minorToMoneyString(minor: bigint, currency: string): string {
  const decimals = currencyDecimals(currency);
  const sign = minor < 0n ? "-" : "";
  const abs = (minor < 0n ? -minor : minor).toString();
  if (decimals === 0) return sign + abs;
  const padded = abs.padStart(decimals + 1, "0");
  return `${sign}${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`;
}

/** Normalize any amount to the currency's precision ("0.00" if bad). */
export function normalizeMoney(
  amount: string | number | null | undefined,
  currency: string,
): string {
  return minorToMoneyString(parseMoneyToMinor(amount, currency) ?? 0n, currency);
}

export function addMoney(amounts: string[], currency: string): string {
  let total = 0n;
  for (const amount of amounts) {
    total += parseMoneyToMinor(amount, currency) ?? 0n;
  }
  return minorToMoneyString(total, currency);
}

export function subtractMoney(a: string, b: string, currency: string): string {
  return minorToMoneyString(
    (parseMoneyToMinor(a, currency) ?? 0n) -
      (parseMoneyToMinor(b, currency) ?? 0n),
    currency,
  );
}

export function negateMoney(amount: string, currency: string): string {
  return minorToMoneyString(-(parseMoneyToMinor(amount, currency) ?? 0n), currency);
}

export function compareMoney(a: string, b: string, currency: string): number {
  const x = parseMoneyToMinor(a, currency) ?? 0n;
  const y = parseMoneyToMinor(b, currency) ?? 0n;
  return x < y ? -1 : x > y ? 1 : 0;
}

export function isPositiveMoney(amount: string, currency: string): boolean {
  return (parseMoneyToMinor(amount, currency) ?? 0n) > 0n;
}

/** amount * numerator / denominator, exact until one final rounding
 *  (line-item proration for partial fulfilments/refunds). */
export function prorateMoney(
  amount: string,
  numerator: number,
  denominator: number,
  currency: string,
): string {
  const minor = parseMoneyToMinor(amount, currency) ?? 0n;
  if (!denominator) return minorToMoneyString(0n, currency);
  const scaled = minor * BigInt(Math.trunc(numerator));
  const divisor = BigInt(Math.trunc(denominator));
  let quotient = scaled / divisor;
  const remainder = scaled % divisor;
  const absRemainder = remainder < 0n ? -remainder : remainder;
  const absDivisor = divisor < 0n ? -divisor : divisor;
  if (absRemainder * 2n >= absDivisor) {
    quotient += (scaled < 0n) !== (divisor < 0n) ? -1n : 1n;
  }
  return minorToMoneyString(quotient, currency);
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Format for display at the currency's decimals, decimal-safe:
 * the symbol/placement come from Intl, the digits from BigInt
 * minor units (never a float). Non-numeric input is shown as-is.
 */
export function formatMoney(amount: string, currency: string): string {
  const code = (currency || "").trim().toUpperCase();
  const minor = parseMoneyToMinor(amount, code);
  if (minor === null) return `${currency} ${amount}`.trim();
  const decimals = currencyDecimals(code);
  const normalized = minorToMoneyString(minor < 0n ? -minor : minor, code);
  const [whole, frac] = normalized.split(".");
  const digits =
    groupThousands(whole) + (decimals > 0 ? `.${frac ?? ""}` : "");
  let symbol = code;
  let symbolFirst = true;
  let space = " ";
  try {
    const parts = new Intl.NumberFormat("en", {
      style: "currency",
      currency: code,
    }).formatToParts(1);
    const currencyPart = parts.find((p) => p.type === "currency");
    const integerIndex = parts.findIndex((p) => p.type === "integer");
    if (currencyPart) {
      symbol = currencyPart.value;
      symbolFirst = parts.indexOf(currencyPart) < integerIndex;
      const between = parts
        .slice(
          Math.min(parts.indexOf(currencyPart), integerIndex) + 1,
          Math.max(parts.indexOf(currencyPart), integerIndex),
        )
        .map((p) => p.value)
        .join("");
      space = between;
    }
  } catch {
    // Unknown code: "XXX 1.23" style fallback below.
  }
  const body = symbolFirst ? `${symbol}${space}${digits}` : `${digits}${space}${symbol}`;
  return minor < 0n ? `-${body}` : body;
}
