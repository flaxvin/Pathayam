/**
 * FX · Currencies, their minor units, and the one conversion the app makes.
 *
 * Every amount is a whole number of the currency's **minor unit**: paise for
 * the rupee, cents for the dollar, whole yen for the yen (ISO 4217 exponent 0),
 * fils for the Kuwaiti dinar (exponent 3). `Paise` in core/money.ts is the
 * rupee case of the same idea, and an INR amount here is exactly a Paise.
 *
 * A conversion happens **once**, when a foreign figure is entered, and the
 * result is stored. It rounds half to even, in exact integer arithmetic on the
 * rate's decimal form, so the same entry always gives the same minor units and
 * no floating-point error can reach a stored figure. Nothing re-converts a
 * stored amount later: the rate is frozen with it (R33), which is what keeps
 * the budget's identity exact while exchange rates move.
 */

import { formatRupees } from "./money.ts";

/** ISO 4217 code, three capital letters. */
export type CurrencyCode = string;

export interface CurrencyInfo {
  code: CurrencyCode;
  name: string;
  /** Minor-unit exponent: 2 for cents, 0 for yen, 3 for fils. */
  exponent: number;
  /** Whether Frankfurter (the ECB's reference rates) publishes it. */
  published: boolean;
}

/*
 * The currencies a household can pick. Frankfurter's set, which is what the
 * daily rate job can fetch, plus the Gulf currencies an Indian household most
 * often earns in: their rates are not published there, so they are worked
 * out from a peg or read from the community daily rates (fetchFxRate).
 */
const TABLE: CurrencyInfo[] = [
  ["INR", "Indian rupee", 2, true],
  ["USD", "US dollar", 2, true],
  ["EUR", "Euro", 2, true],
  ["GBP", "Pound sterling", 2, true],
  ["SGD", "Singapore dollar", 2, true],
  ["AUD", "Australian dollar", 2, true],
  ["CAD", "Canadian dollar", 2, true],
  ["NZD", "New Zealand dollar", 2, true],
  ["CHF", "Swiss franc", 2, true],
  ["JPY", "Japanese yen", 0, true],
  ["KRW", "South Korean won", 0, true],
  ["ISK", "Icelandic króna", 0, true],
  ["CNY", "Chinese yuan", 2, true],
  ["HKD", "Hong Kong dollar", 2, true],
  ["THB", "Thai baht", 2, true],
  ["MYR", "Malaysian ringgit", 2, true],
  ["IDR", "Indonesian rupiah", 2, true],
  ["PHP", "Philippine peso", 2, true],
  ["SEK", "Swedish krona", 2, true],
  ["NOK", "Norwegian krone", 2, true],
  ["DKK", "Danish krone", 2, true],
  ["PLN", "Polish złoty", 2, true],
  ["CZK", "Czech koruna", 2, true],
  ["HUF", "Hungarian forint", 2, true],
  ["RON", "Romanian leu", 2, true],
  // Bulgaria joined the euro on 01-01-2026 and the ECB stopped publishing the
  // lev; it stays pickable for older accounts and is priced through the euro.
  ["BGN", "Bulgarian lev", 2, false],
  ["TRY", "Turkish lira", 2, true],
  ["ILS", "Israeli new shekel", 2, true],
  ["ZAR", "South African rand", 2, true],
  ["BRL", "Brazilian real", 2, true],
  ["MXN", "Mexican peso", 2, true],
  ["AED", "UAE dirham", 2, false],
  ["SAR", "Saudi riyal", 2, false],
  ["QAR", "Qatari riyal", 2, false],
  ["KWD", "Kuwaiti dinar", 3, false],
  ["BHD", "Bahraini dinar", 3, false],
  ["OMR", "Omani rial", 3, false],
].map(([code, name, exponent, published]) => ({
  code: code as string, name: name as string, exponent: exponent as number, published: published as boolean,
}));

const BY_CODE = new Map(TABLE.map((c) => [c.code, c]));

export const CURRENCIES: readonly CurrencyInfo[] = TABLE;

/**
 * FX-PEG · The Gulf currencies the ECB does not publish, by their fixed peg to
 * the US dollar: US dollars for one unit, from each central bank's own peg
 * (AED 3.6725, SAR 3.75, QAR 3.64, BHD 0.376 and OMR 0.3845 to the dollar).
 * The Kuwaiti dinar is pegged to an undisclosed basket, not to the dollar, so
 * it has no entry and its rate comes from the community daily rates.
 */
/**
 * TD3-DOCS-1 · Currencies fixed to the euro, in euros for one unit: the lev at
 * its irrevocable conversion rate of 1.95583 to the euro. The ECB no longer
 * publishes it, so without this a lev account never had a rate.
 */
export const EUR_PEGS: Readonly<Record<string, number>> = {
  BGN: 1 / 1.95583,
};

export const USD_PEGS: Readonly<Record<string, number>> = {
  AED: 1 / 3.6725,
  SAR: 1 / 3.75,
  QAR: 1 / 3.64,
  BHD: 1 / 0.376,
  OMR: 1 / 0.3845,
};

export function isCurrency(code: unknown): code is CurrencyCode {
  return typeof code === "string" && BY_CODE.has(code);
}

export function currencyInfo(code: CurrencyCode): CurrencyInfo {
  const info = BY_CODE.get(code);
  if (!info) throw new RangeError(`Unknown currency ${code}`);
  return info;
}

export function exponentOf(code: CurrencyCode): number {
  return currencyInfo(code).exponent;
}

// ---------------------------------------------------------------------------
// Exact arithmetic
// ---------------------------------------------------------------------------

/**
 * A rate as an exact fraction `num / 10^scale`, from its shortest decimal
 * form. `String(84.12)` is "84.12", so the fraction is 8412/100 and not the
 * binary double's 84.1199999999999974420461512636393308639526367187500.
 */
export function rateFraction(rate: number): { num: bigint; scale: number } {
  if (!Number.isFinite(rate) || rate <= 0) throw new RangeError(`A rate must be positive, got ${rate}`);
  const text = String(rate);
  const [mantissa, expPart] = text.split("e");
  const exp = expPart ? Number(expPart) : 0;
  const [whole, frac = ""] = mantissa!.split(".");
  let digits = `${whole}${frac}`;
  let scale = frac.length - exp;
  if (scale < 0) {
    digits += "0".repeat(-scale);
    scale = 0;
  }
  return { num: BigInt(digits), scale };
}

/** n / d rounded half to even. d > 0. */
export function divideHalfEven(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("divisor must be positive");
  const negative = n < 0n;
  const abs = negative ? -n : n;
  let q = abs / d;
  const r = abs - q * d;
  const twice = r * 2n;
  if (twice > d || (twice === d && q % 2n === 1n)) q += 1n;
  return negative ? -q : q;
}

/**
 * Convert `minor` units of `from` into `to` at `rate` (units of `to` per one
 * unit of `from`), rounding half to even once.
 */
export function convertMinor(
  minor: number, from: CurrencyCode, to: CurrencyCode, rate: number,
): number {
  if (!Number.isSafeInteger(minor)) throw new RangeError(`amount must be whole minor units, got ${minor}`);
  if (from === to && rate === 1) return minor;
  const { num, scale } = rateFraction(rate);
  const shift = exponentOf(to) - exponentOf(from);
  let n = BigInt(minor) * num;
  let d = 10n ** BigInt(scale);
  if (shift >= 0) n *= 10n ** BigInt(shift);
  else d *= 10n ** BigInt(-shift);
  const out = divideHalfEven(n, d);
  const result = Number(out);
  if (!Number.isSafeInteger(result)) throw new RangeError("converted amount is too large");
  return result;
}

/**
 * The rate two typed amounts imply: `to` units per one `from` unit, to ten
 * significant figures. Shown beside a transfer whose both sides were typed;
 * never used to recompute either side.
 */
export function impliedRate(
  fromMinor: number, from: CurrencyCode, toMinor: number, to: CurrencyCode,
): number {
  if (fromMinor === 0) throw new RangeError("Cannot imply a rate from nothing");
  const fromMajor = Math.abs(fromMinor) / 10 ** exponentOf(from);
  const toMajor = Math.abs(toMinor) / 10 ** exponentOf(to);
  return Number((toMajor / fromMajor).toPrecision(10));
}

/**
 * The rate two typed amounts imply, said the way round a person says it and
 * the app shows a rate everywhere else: one unit of the other currency in the
 * budget's own (`home`), "1 USD = 84.5 INR" and "1 JPY = 0.55 INR", whichever
 * way the money went. Between two currencies that are both foreign to the
 * budget, one unit of the dearer. Two decimals from a hundred up, four below,
 * four significant figures under one. For a sentence; nothing is computed
 * from it.
 */
export function rateInWords(
  fromMinor: number, from: CurrencyCode, toMinor: number, to: CurrencyCode, home?: CurrencyCode,
): string {
  const fromMajor = Math.abs(fromMinor) / 10 ** exponentOf(from);
  const toMajor = Math.abs(toMinor) / 10 ** exponentOf(to);
  if (fromMajor === 0 || toMajor === 0) throw new RangeError("Cannot imply a rate from nothing");
  const fromIsUnit = home === to ? true : home === from ? false : toMajor >= fromMajor;
  const [unit, other, rate] = fromIsUnit
    ? [from, to, toMajor / fromMajor] : [to, from, fromMajor / toMajor];
  const figure = rate >= 100 ? rate.toFixed(2)
    : rate >= 1 ? String(Number(rate.toFixed(4))) : String(Number(rate.toPrecision(4)));
  return `1 ${unit} = ${figure} ${other}`;
}

// ---------------------------------------------------------------------------
// Text in, text out
// ---------------------------------------------------------------------------

/**
 * "1,234.5" → 123450 for a two-decimal currency. Refuses more decimals than
 * the currency has: ¥12.5 is not an amount of yen, and rounding it silently
 * would store a figure nobody typed.
 */
export function parseMajor(text: string, code: CurrencyCode): number | null {
  const cleaned = text.replace(/[,\s]/g, "").replace(/^[^\d.-]+/, "");
  const match = /^(-)?(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!match || (match[2] === "" && (match[3] ?? "") === "")) return null;
  const exp = exponentOf(code);
  const frac = match[3] ?? "";
  if (frac.length > exp) return null;
  const minor = BigInt(`${match[2] || "0"}${frac.padEnd(exp, "0")}`);
  const value = Number(match[1] ? -minor : minor);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * td 03-12 · The largest rate typed by hand. The widest real pair, a Gulf
 * dinar in Indonesian rupiah or Vietnamese dong, is under a hundred thousand;
 * "100000000000000000000" typed on Revalue failed with a server error.
 */
export const MAX_TYPED_RATE = 10_00_000;

/** A positive rate typed by hand: "84.12" → 84.12. Null when it is not one. */
export function parseRate(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  const cleaned = text.replace(/[,\s]/g, "");
  if (!/^\d*\.?\d+$/.test(cleaned)) return null;
  const rate = Number(cleaned);
  return Number.isFinite(rate) && rate > 0 && rate <= MAX_TYPED_RATE ? rate : null;
}

const SYMBOLS: Record<string, string> = {
  INR: "₹", USD: "$", EUR: "€", GBP: "£", JPY: "¥",
};

/**
 * "$1,234.50", "€12", "SGD 41,120", "¥1,200", "KWD 1.250". The rupee is not
 * formatted here: callers use formatPaise, which groups in lakhs and crores.
 * Whole amounts drop their decimals, as rupees do (L11).
 */
export function formatForeign(
  minor: number, code: CurrencyCode, opts: { alwaysDecimals?: boolean; symbol?: boolean } = {},
): string {
  const exp = exponentOf(code);
  const negative = minor < 0;
  const abs = Math.round(Math.abs(minor));
  const unit = 10 ** exp;
  const whole = Math.trunc(abs / unit);
  const frac = abs - whole * unit;
  let body = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (exp > 0 && (opts.alwaysDecimals || frac !== 0)) {
    body += `.${String(frac).padStart(exp, "0")}`;
  }
  if (opts.symbol === false) return `${negative ? "-" : ""}${body}`;
  const sym = SYMBOLS[code];
  const prefix = sym ?? `${code} `;
  return `${negative ? "-" : ""}${prefix}${body}`;
}

/**
 * Any amount in its own currency: rupees through formatPaise (lakhs and
 * crores, L1), everything else through formatForeign.
 */
export function formatIn(minor: number, code: CurrencyCode): string {
  return code === "INR" ? formatRupees(minor) : formatForeign(minor, code);
}

/** UI-14 · Currency names that do not take an "s" for more than one. */
const SPOKEN_PLURALS: Record<string, string> = {
  "Euro": "euros", "Pound sterling": "pounds sterling", "Icelandic króna": "Icelandic krónur",
  "Swedish krona": "Swedish kronor", "Norwegian krone": "Norwegian kroner", "Danish krone": "Danish kroner",
  "Romanian leu": "Romanian lei", "Bulgarian lev": "Bulgarian leva", "Brazilian real": "Brazilian reais",
  "Turkish lira": "Turkish lira", "Israeli new shekel": "Israeli new shekels",
};
const UNINFLECTED = /(yen|won|yuan|baht|ringgit|rupiah|rand|forint|złoty)$/;

/** The currency's name for this many whole units: "1 US dollar", "2,000 US dollars". */
function spokenName(name: string, one: boolean): string {
  if (one || UNINFLECTED.test(name)) return name === "Euro" ? "euro" : name;
  return SPOKEN_PLURALS[name] ?? `${name}s`;
}

/**
 * Spoken form, for screen readers: "2,000 US dollars", "12.50 US dollars",
 * "500.250 Kuwaiti dinars".
 *
 * UI-14 · It said "2000 US dollar" (no grouping, no plural) and "500 Kuwaiti
 * dinar and 250 thousandths". The figure is read as written on screen, with
 * the currency named in words.
 */
export function speakForeign(minor: number, code: CurrencyCode): string {
  const negative = minor < 0;
  const figure = formatForeign(Math.abs(minor), code, { symbol: false });
  const one = Math.round(Math.abs(minor)) === 10 ** exponentOf(code);
  return `${negative ? "minus " : ""}${figure} ${spokenName(currencyInfo(code).name, one)}`;
}
