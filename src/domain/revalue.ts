/**
 * FX · A foreign account's exchange-rate difference, seen and settled.
 *
 * A foreign account has two balances: what the bank shows, in its own
 * currency, and what the budget holds for it — the sum of every figure frozen
 * at its own date. Rates move, so the two drift apart: $1,000 bought at ₹84
 * is ₹84,000 in the budget and ₹85,000 at today's rate. That difference is
 * unrealised until the household decides otherwise, and it is never hidden:
 * net worth shows it as its own line.
 *
 * Revaluing settles it. One transaction on the account, with nothing in the
 * account's own currency and the difference in the budget's, lands in Ready to
 * Assign like any other income (or comes out of it as a loss). The identity
 * holds as it does for every transaction: the account's budget figure and
 * Ready to Assign move by the same amount.
 */

import type { DB } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { todayIST, formatDate, type IsoDate } from "../core/dates.ts";
import { convertMinor, formatIn } from "../core/currency.ts";
import { Refusal } from "../core/refusal.ts";
import { getAccount, type Account } from "./accounts.ts";
import { accountBalances, accountBalancesThrough } from "../engine/repository.ts";
import { isForeignAccount, ledgerCurrency, nativeBalances, rateOn } from "./fx.ts";
import { createTransaction, type Transaction } from "./transactions.ts";

export interface FxPosition {
  currency: string;
  ledgerCurrency: string;
  /** In the account's own currency. */
  native: number;
  /** What the budget holds for it: every frozen figure added up. */
  book: number;
  /** The native balance at the rate for `asOf`; null with no rate stored. */
  value: number | null;
  rate: number | null;
  rateDate: IsoDate | null;
  stale: boolean;
  /** value − book: the unrealised exchange-rate gain (or a loss, negative). */
  difference: number | null;
}

export function fxPosition(db: DB, account: Account, asOf: IsoDate = todayIST()): FxPosition | null {
  if (!isForeignAccount(db, account)) return null;
  const ledger = ledgerCurrency(db, account);
  const dated = asOf < todayIST();
  const native = nativeBalances(db, dated ? asOf : undefined).get(account.id)?.working ?? 0;
  const book = (dated ? accountBalancesThrough(db, asOf) : accountBalances(db)).get(account.id)?.working ?? 0;
  const quote = rateOn(db, account.currency, ledger, asOf);
  const value = quote ? convertMinor(native, account.currency, ledger, quote.rate) : null;
  return {
    currency: account.currency, ledgerCurrency: ledger, native, book, value,
    rate: quote?.rate ?? null, rateDate: quote?.asOf ?? null, stale: quote?.stale ?? false,
    difference: value === null ? null : value - book,
  };
}

/** Settle the difference into the budget, at `rate` or the stored one for the day. */
export function revalueAccount(
  db: DB, actor: Actor, accountId: string, opts: { date?: IsoDate; rate?: number | null } = {},
): Transaction {
  const account = getAccount(db, accountId);
  if (!account) throw new Refusal("That account does not exist.");
  if (!isForeignAccount(db, account)) {
    throw new Refusal("This account keeps its budget's own currency, so there is nothing to revalue.");
  }
  const date = opts.date ?? todayIST();
  const position = fxPosition(db, account, date)!;
  const rate = opts.rate ?? position.rate;
  if (rate === null) {
    throw new Refusal(
      `There is no ${account.currency} to ${position.ledgerCurrency} rate stored for ${formatDate(date)}. Type one.`,
    );
  }
  // td 03-12 · A typed rate far past any real one made the balance too large
  // to hold, and the request failed with a server error.
  let value: number;
  try {
    value = convertMinor(position.native, account.currency, position.ledgerCurrency, rate);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new Refusal(`At ${rate}, the balance is too large to hold. Check the rate.`);
  }
  const difference = value - position.book;
  if (difference === 0) {
    throw new Refusal(`${account.nickname || account.name} is already at that rate. Nothing to settle.`);
  }
  return createTransaction(db, actor, {
    accountId, amount: 0, date,
    fx: { ledgerAmount: difference, rate, source: opts.rate ? "manual" : "market" },
    memo: `Exchange-rate ${difference > 0 ? "gain" : "loss"} at ${rate} on ${formatDate(date)} ` +
      `(${formatIn(position.native, account.currency)} now worth ${formatIn(value, position.ledgerCurrency)})`,
  });
}
