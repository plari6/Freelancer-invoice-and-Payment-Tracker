// @ts-check
// All money is stored as integers in the currency's minor unit (cents, pence, yen...).
// Floats only appear when parsing user input and are rounded immediately.

const decimalsCache = new Map();

/** Number of decimals a currency uses (USD 2, JPY 0, KWD 3). */
export function currencyDecimals(currency) {
  const code = String(currency || 'USD').toUpperCase();
  if (!decimalsCache.has(code)) {
    let d = 2;
    try {
      d = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      throw new Error(`Unknown currency "${currency}"`);
    }
    decimalsCache.set(code, d);
  }
  return decimalsCache.get(code);
}

/** "1,234.50" | 1234.5 -> 123450 (for a 2-decimal currency). Rounds half away from zero. */
export function toMinor(amount, currency) {
  const n = typeof amount === 'number' ? amount : Number(String(amount).replace(/[,\s_]/g, ''));
  if (!Number.isFinite(n)) throw new Error(`Invalid amount "${amount}"`);
  const f = 10 ** currencyDecimals(currency);
  return Math.sign(n) * Math.round(Math.abs(n) * f + Number.EPSILON * f);
}

export function fromMinor(minor, currency) {
  return minor / 10 ** currencyDecimals(currency);
}

/** 123450, "EUR", "de" -> "1.234,50 €" */
export function formatMoney(minor, currency, locale = 'en') {
  const code = String(currency).toUpperCase();
  return new Intl.NumberFormat(locale, { style: 'currency', currency: code }).format(fromMinor(minor, code));
}

/** Round a number of minor units (e.g. qty 1.5 x 3333) to an integer, half away from zero. */
export function roundMinor(x) {
  return Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
}

/**
 * Split `total` across `weights` so the parts sum exactly to `total` (largest remainder).
 * Used to spread a fixed discount over lines without losing a cent.
 */
export function allocate(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const parts = raw.map((r) => Math.trunc(r));
  let rest = total - parts.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [Math.abs(r - Math.trunc(r)), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; rest !== 0 && k < order.length; k++) {
    const step = Math.sign(rest);
    parts[order[k][1]] += step;
    rest -= step;
  }
  return parts;
}
