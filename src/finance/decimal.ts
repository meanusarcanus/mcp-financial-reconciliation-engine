import { Decimal } from "decimal.js";

// Set internal working precision to 40 decimal digits to eliminate floating point drift
Decimal.set({
  precision: 40,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -20,
  toExpPos: 40
});

export type RoundingMode = "HALF_UP" | "BANKERS";

/**
 * Maps rounding mode string to Decimal.js rounding constant.
 */
export function getDecimalRounding(mode: RoundingMode = "HALF_UP"): Decimal.Rounding {
  if (mode === "BANKERS") {
    return Decimal.ROUND_HALF_EVEN;
  }
  return Decimal.ROUND_HALF_UP;
}

/**
 * Safely converts string or number to Decimal without native float math risks.
 * Throws an Error if value is NaN or cannot be parsed.
 */
export function toDecimal(val: string | number | Decimal, name = "value"): Decimal {
  if (val instanceof Decimal) {
    if (val.isNaN() || !val.isFinite()) {
      throw new Error(`Invalid decimal value for ${name}: NaN or Infinity`);
    }
    return val;
  }

  if (typeof val === "number") {
    if (Number.isNaN(val) || !Number.isFinite(val)) {
      throw new Error(`Invalid numeric value for ${name}: NaN or Infinity`);
    }
    return new Decimal(val.toString());
  }

  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") {
      throw new Error(`Invalid empty string for numeric ${name}`);
    }
    try {
      const d = new Decimal(trimmed);
      if (d.isNaN() || !d.isFinite()) {
        throw new Error(`Invalid decimal string for ${name}: ${val}`);
      }
      return d;
    } catch {
      throw new Error(`Failed to parse decimal value for ${name}: "${val}"`);
    }
  }

  throw new Error(`Unsupported type for ${name}: ${typeof val}`);
}

/**
 * Safely tries to parse a Decimal, returns null on failure instead of throwing.
 */
export function tryToDecimal(val: unknown, name = "value"): { ok: true; value: Decimal } | { ok: false; error: string } {
  try {
    const d = toDecimal(val as string | number, name);
    return { ok: true, value: d };
  } catch (err: any) {
    return { ok: false, error: err.message || `Invalid ${name}` };
  }
}

/**
 * Quantizes and formats a Decimal with exact decimal places and specified rounding mode.
 */
export function formatQuantized(
  val: Decimal,
  decimals: number = 2,
  mode: RoundingMode = "HALF_UP"
): string {
  const rounding = getDecimalRounding(mode);
  return val.toFixed(decimals, rounding);
}

/**
 * Clones and quantizes a Decimal into a new Decimal instance rounded to exact places.
 */
export function quantize(
  val: Decimal,
  decimals: number = 2,
  mode: RoundingMode = "HALF_UP"
): Decimal {
  const rounding = getDecimalRounding(mode);
  return new Decimal(val.toFixed(decimals, rounding));
}

export { Decimal };
