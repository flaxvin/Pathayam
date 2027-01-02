/**
 * FX · Which currency a figure is in, and the rate between two of them.
 *
 * An account's **ledger currency** is the currency its `amount` column is in:
 * its budget's currency for a Budget or Credit account (so the engine adds like
 * with like), and its own currency for a Tracking account, which no budget
 * reads (FW1). An account whose own currency differs from its ledger currency
 * is **foreign**: each of its transactions also keeps the figure the bank
 * shows (`native_amount`) and the rate frozen at its date (`fx_rate`).
 *
 * With FEATURE_MULTI_CURRENCY off no account is foreign, every native column
 * stays empty, and nothing here changes a figure.
 */

import type { DB } from "../db/db.ts";
import { queryOne, queryAll } from "../db/db.ts";
import { daysBetween, todayIST, type IsoDate } from "../core/dates.ts";
import { FX_STALE_DAYS, type FxQuote } from "./assets.ts";
import { convertMinor } from "../core/currency.ts";
import { Refusal } from "../core/refusal.ts";

export function baseCurrency(db: DB): string {
  return queryOne<{ base_currency: string }>(db, `SELECT base_currency FROM household WHERE id = 1`)
    ?.base_currency ?? "INR";
}

export function budgetCurrency(db: DB, budgetId: string | null | undefined): string {
  if (!budgetId) return baseCurrency(db);
  try {
    return queryOne<{ currency: string }>(db, `SELECT currency FROM budgets WHERE id = ?`, budgetId)
      ?.currency ?? "INR";
  } catch (err) {
    // A database still short of migration 0079 (a test that builds history on
    // an old schema): every budget was in rupees then.
    if (/no such column: currency/.test(String(err))) return "INR";
    throw err;
  }
}

export interface CurrencyAccount {
  kind: string;
  currency: string;
  budget_id: string | null;
}

/** The currency an account's `amount` column is kept in. */
export function ledgerCurrency(db: DB, account: CurrencyAccount): string {
  if (account.kind === "tracking" || !account.budget_id) return account.currency;
  return budgetCurrency(db, account.budget_id);
}

export function isForeignAccount(db: DB, account: CurrencyAccount): boolean {
  return account.currency !== ledgerCurrency(db, account);
}

/**
 * ENGINE-90 · A figure worked out in one currency does not post to an account
 * kept in another.
 *
 * A transaction takes its amount in its account's own currency, as the bank
 * shows it. A chit's prize, what a holding cost or sold for and a dividend are
 * figures in the household's currency, and each was handed over as it stood:
 * a ₹3,98,500 prize recorded into a dollar account landed as $3,98,500
 * (₹3,38,72,500 in the budget at 85). ENGINE-80's rule for a loan's money, for
 * everything else that posts a figure of its own. Nothing here knows what the
 * bank actually credited in its currency, so it is refused with the way round.
 */
export function refuseFigureInOtherCurrency(
  db: DB, accountId: string | null | undefined, figureCurrency: string, what: string,
  /** Where the form insists on an account, the money has to pass through one in the figure's currency. */
  wayRound: "leave-out" | "transfer-first" = "leave-out",
): void {
  if (!accountId) return;
  const cash = queryOne<{ name: string; nickname: string | null; currency: string }>(
    db, `SELECT name, nickname, currency FROM accounts WHERE id = ?`, accountId,
  );
  if (!cash || cash.currency === figureCurrency) return;
  const name = cash.nickname || cash.name;
  throw new Refusal(
    `${name} keeps ${cash.currency}, and ${what} is in ${figureCurrency}, so the amount would be read in the ` +
    `wrong currency. Use an account in ${figureCurrency}, or ` +
    (wayRound === "leave-out"
      ? `leave the account out here and record what reached or left ${name} as a transaction of its own.`
      : `move the money through one first as a transfer.`),
  );
}

function stored(db: DB, base: string, quote: string, asOf: IsoDate) {
  return queryOne<{ rate: number; as_of: string; source: string }>(
    db,
    `SELECT rate, as_of, source FROM fx_rates WHERE base = ? AND quote = ? AND as_of <= ?
      ORDER BY as_of DESC LIMIT 1`,
    base, quote, asOf,
  );
}

/**
 * Units of `to` per one unit of `from`, on or before `asOf`: the stored pair,
 * else its inverse, else through the rupee (USD→INR and SGD→INR give USD→SGD),
 * since that is the pair the daily job fetches for every currency in use.
 * Labelled with the oldest date it rests on, and stale past R32.4's window.
 */
export function rateOn(db: DB, from: string, to: string, asOf: IsoDate = todayIST()): FxQuote | null {
  if (from === to) return { rate: 1, asOf, source: "identity", stale: false };
  const quote = (rate: number, date: string, source: string): FxQuote => ({
    rate: Number(rate.toPrecision(12)), asOf: date, source,
    stale: daysBetween(date, asOf) > FX_STALE_DAYS,
  });
  const direct = stored(db, from, to, asOf);
  if (direct) return quote(direct.rate, direct.as_of, direct.source);
  const inverse = stored(db, to, from, asOf);
  if (inverse) return quote(1 / inverse.rate, inverse.as_of, inverse.source);
  for (const via of ["INR", baseCurrency(db)]) {
    if (via === from || via === to) continue;
    const a = rateOn(db, from, via, asOf);
    const b = rateOn(db, via, to, asOf);
    if (a && b) {
      const older = a.asOf < b.asOf ? a.asOf : b.asOf;
      return quote(a.rate * b.rate, older, a.source === b.source ? a.source : "derived");
    }
  }
  return null;
}

/**
 * FX-daily · Every currency the household uses, other than the base.
 *
 * Holdings and hand-valued (tracking) accounts are valued in the base currency
 * whether or not multi-currency budgeting is on, so their currencies always
 * count. Budgets and budget accounts count only with the module on.
 */
export function currenciesInUse(
  db: DB, opts: { multiCurrency: boolean; assets: boolean },
): string[] {
  const base = baseCurrency(db);
  const parts: string[] = [];
  if (opts.assets) {
    parts.push(`SELECT currency FROM instruments`);
    parts.push(`SELECT currency FROM accounts WHERE kind = 'tracking' AND closed_at IS NULL`);
  }
  if (opts.multiCurrency) {
    parts.push(`SELECT currency FROM budgets`);
    parts.push(`SELECT currency FROM accounts WHERE kind <> 'tracking' AND closed_at IS NULL`);
  }
  if (parts.length === 0) return [];
  return queryAll<{ currency: string }>(
    db, `SELECT DISTINCT currency FROM (${parts.join(" UNION ")}) WHERE currency <> ? ORDER BY currency`,
    base,
  ).map((r) => r.currency);
}

export interface NativeBalance {
  accountId: string;
  currency: string;
  ledgerCurrency: string;
  /** In the account's own currency, as its bank shows it. */
  cleared: number;
  uncleared: number;
  working: number;
}

/**
 * FX · Every foreign account's balance in its own currency: the opening
 * balance as the bank had it plus every transaction's bank figure. Empty when
 * no account is foreign, which is every household with the module off.
 * Read live, never from the rollup: the rollup sums budget figures.
 */
export function nativeBalances(db: DB, asOf?: IsoDate): Map<string, NativeBalance> {
  const out = new Map<string, NativeBalance>();
  let foreign: { id: string; currency: string; ledger: string; opening: number; opening_date: string }[];
  try {
    foreign = queryAll(
      db,
      `SELECT a.id, a.currency, b.currency AS ledger, a.opening_date,
              COALESCE(a.opening_balance_native, a.opening_balance) AS opening
         FROM accounts a JOIN budgets b ON b.id = a.budget_id
        WHERE a.kind <> 'tracking' AND a.currency <> b.currency`,
    );
  } catch (err) {
    if (/no such column/.test(String(err))) return out;
    throw err;
  }
  for (const a of foreign) {
    const opening = asOf && a.opening_date > asOf ? 0 : a.opening;
    out.set(a.id, {
      accountId: a.id, currency: a.currency, ledgerCurrency: a.ledger,
      cleared: opening, uncleared: 0, working: opening,
    });
  }
  if (out.size === 0) return out;
  const ids = [...out.keys()];
  for (const r of queryAll<{ account_id: string; cleared: number; amount: number }>(
    db,
    `SELECT account_id, cleared, SUM(COALESCE(native_amount, amount)) AS amount
       FROM transactions
      WHERE deleted_at IS NULL AND account_id IN (${ids.map(() => "?").join(",")})
        ${asOf ? "AND date <= ?" : ""}
      GROUP BY account_id, cleared`,
    ...ids, ...(asOf ? [asOf] : []),
  )) {
    const entry = out.get(r.account_id)!;
    if (r.cleared) entry.cleared += r.amount; else entry.uncleared += r.amount;
    entry.working += r.amount;
  }
  return out;
}

// ---------------------------------------------------------------------------
// FX2 · Totals across budgets, in the base currency
// ---------------------------------------------------------------------------

/** One rate a total rests on: which, from when, and whether it can be trusted. */
export interface RateNote {
  currency: string;
  base: string;
  /** Base units for one unit of `currency`; null when none is stored. */
  rate: number | null;
  rateDate: IsoDate | null;
  /** Older than R32.4's window, or missing (then counted at 1). */
  stale: boolean;
  missing: boolean;
  /** UI-3 · Missing, and every figure in it was carried at its book value in the base, not at 1. */
  atBook?: boolean;
}

/**
 * FX2 · Converts figures in any currency to the base at the rate for one date
 * (today's by default), and remembers every rate it used, so a total across
 * budgets can say what it rests on. A missing rate counts the figure at 1 and
 * marks it stale, as net worth does, rather than dropping it.
 *
 * A figure already in the base is returned as it is and leaves no note, so a
 * household that keeps only the base currency gets the same totals as before
 * and nothing to show.
 */
export class BaseConverter {
  readonly base: string;
  readonly asOf: IsoDate;
  private readonly db: DB;
  private readonly used = new Map<string, RateNote>();

  constructor(db: DB, opts: { base?: string; asOf?: IsoDate } = {}) {
    this.db = db;
    this.base = opts.base ?? baseCurrency(db);
    this.asOf = opts.asOf ?? todayIST();
  }

  convert(amount: number, currency: string): number {
    if (currency === this.base) return amount;
    const note = this.note(currency);
    if (amount === 0) return 0;
    return convertMinor(amount, currency, this.base, note.rate ?? 1);
  }

  /** The rate for a currency, looked up once. */
  note(currency: string): RateNote {
    let note = this.used.get(currency);
    if (!note) {
      const quote = rateOn(this.db, currency, this.base, this.asOf);
      note = quote
        ? { currency, base: this.base, rate: quote.rate, rateDate: quote.asOf, stale: quote.stale, missing: false }
        : { currency, base: this.base, rate: null, rateDate: null, stale: true, missing: true };
      this.used.set(currency, note);
    }
    return note;
  }

  /** Every rate used so far, by currency code. Empty when nothing was foreign. */
  notes(): RateNote[] {
    return [...this.used.values()].sort((a, b) => a.currency.localeCompare(b.currency));
  }

  get stale(): boolean {
    return this.notes().some((n) => n.stale);
  }
}

/**
 * ENGINE-P3 (td 06-12) · The notes a total rests on, with every currency in
 * `countedAtOne` marked as missing and counted at 1. A hand valuation or a
 * holding with no rate is converted at 1 by assets.ts, which reads the stored
 * pair only; this makes the note say so even where `rateOn` would have found
 * a rate through the inverse or the rupee. The base itself is skipped (a
 * valuation in the base also comes back with no rate). Sorted by code.
 */
export function withCountedAtOne(notes: RateNote[], countedAtOne: Iterable<string>, base: string): RateNote[] {
  const out = new Map(notes.map((n) => [n.currency, n]));
  for (const currency of countedAtOne) {
    if (currency === base) continue;
    out.set(currency, { currency, base, rate: null, rateDate: null, stale: true, missing: true });
  }
  return [...out.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}
