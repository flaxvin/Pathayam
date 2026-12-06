/**
 * REPORTS-4 · Query and Reports across currencies (FEATURE_MULTI_CURRENCY).
 *
 * A row's `amount` is in its account's ledger currency: the budget's for a
 * budget or credit account, the account's own for a tracking account. Query,
 * its CSV and Reports added those minor units together as rupee paise, so a
 * ¥5,000 spend on a yen tracking account read as "-₹50" and a personal budget
 * kept in dollars was added to the household's rupees at 1:1.
 *
 * Here each figure is converted to the household's base currency at the rate
 * stored on or before today, the way the AI spending tool does it, and every
 * rate used is kept for the note under the figures. A currency with no stored
 * rate is not counted at 1: its rows stay listed in their own currency, are
 * left out of the totals, and the note says how many.
 *
 * Nothing here runs with the module off, and a household with one currency
 * gets the same figures and no note.
 */

import type { DB } from "../db/db.ts";
import { queryAll } from "../db/db.ts";
import type { Paise } from "../core/money.ts";
import type { IsoDate } from "../core/dates.ts";
import { isCurrency } from "../core/currency.ts";
import { BaseConverter, baseCurrency, budgetCurrency, ledgerCurrency } from "./fx.ts";
import {
  envelopeSpendCells, incomeVsExpense,
  type EnvelopeSpendCell, type QueryRow, type TrendPoint,
} from "./reports.ts";

/** One currency that figures were converted from, for the note. */
export interface ReportRate {
  currency: string;
  /** Base units per one unit of `currency`; null when no rate is stored. */
  rate: number | null;
  rateDate: IsoDate | null;
  stale: boolean;
  missing: boolean;
  /** Listed rows in this currency that are left out of the totals (no rate). */
  rowsLeftOut: number;
}

export interface ReportCurrencyNote {
  base: string;
  asOf: IsoDate;
  rates: ReportRate[];
}

export class ReportCurrency {
  readonly base: string;
  private readonly db: DB;
  private readonly rates: BaseConverter;
  private readonly ledgers = new Map<string, string>();
  private readonly budgets = new Map<string, string>();
  private readonly leftOut = new Map<string, number>();
  private readonly untotalled = new Set<string>();

  constructor(db: DB) {
    this.db = db;
    this.base = baseCurrency(db);
    this.rates = new BaseConverter(db, { base: this.base });
  }

  /** The currency an account's rows are kept in. */
  accountCurrency(accountId: string): string {
    let code = this.ledgers.get(accountId);
    if (code === undefined) {
      const a = queryAll<{ kind: string; budget_id: string | null; currency: string }>(
        this.db, `SELECT kind, budget_id, currency FROM accounts WHERE id = ?`, accountId)[0];
      code = a ? ledgerCurrency(this.db, a) : this.base;
      if (!isCurrency(code)) code = this.base;
      this.ledgers.set(accountId, code);
    }
    return code;
  }

  /** The currency a budget's envelopes are kept in. */
  budgetCurrency(budgetId: string | null): string {
    const key = budgetId ?? "";
    let code = this.budgets.get(key);
    if (code === undefined) {
      code = budgetCurrency(this.db, budgetId);
      if (!isCurrency(code)) code = this.base;
      this.budgets.set(key, code);
    }
    return code;
  }

  /** `amount` in the base currency, or null when no rate is stored for `currency`. */
  toBase(amount: number, currency: string): number | null {
    if (currency === this.base) return amount;
    if (this.rates.note(currency).missing) {
      this.untotalled.add(currency);
      return null;
    }
    return this.rates.convert(amount, currency);
  }

  /**
   * Query rows with `amount` in the base currency. A row from another
   * currency keeps its own figure in `own`; with no rate it is marked
   * `noRate`, its amount is 0, and `counted` leaves it out.
   */
  rows(rows: readonly QueryRow[]): QueryRow[] {
    let categoryBudget: Map<string, string | null> | undefined;
    return rows.map((r) => {
      let currency: string;
      if (r.hiddenSource) {
        // A hidden source's total has no account to name: it is in its envelope's budget's currency.
        categoryBudget ??= new Map(queryAll<{ id: string; budget_id: string | null }>(
          this.db, `SELECT id, budget_id FROM categories`).map((c) => [c.id, c.budget_id]));
        currency = this.budgetCurrency(r.categoryId ? categoryBudget.get(r.categoryId) ?? null : null);
      } else {
        currency = this.accountCurrency(r.accountId);
      }
      if (currency === this.base) return r;
      const converted = this.toBase(r.amount, currency);
      if (converted === null) {
        this.leftOut.set(currency, (this.leftOut.get(currency) ?? 0) + 1);
        return { ...r, amount: 0 as Paise, own: { amount: r.amount, currency }, noRate: true };
      }
      return { ...r, amount: converted as Paise, own: { amount: r.amount, currency } };
    });
  }

  /** The rows a total may add up: everything with a figure in the base currency. */
  static counted(rows: readonly QueryRow[]): QueryRow[] {
    return rows.some((r) => r.noRate) ? rows.filter((r) => !r.noRate) : rows as QueryRow[];
  }

  /** Envelope cells in the base currency; a cell with no rate is left out. */
  cells(cells: readonly EnvelopeSpendCell[]): EnvelopeSpendCell[] {
    const out: EnvelopeSpendCell[] = [];
    for (const c of cells) {
      const spent = this.toBase(c.spent, this.budgetCurrency(c.budgetId));
      if (spent !== null) out.push({ ...c, spent: spent as Paise });
    }
    return out;
  }

  /** `envelopeSpendCells`, in the base currency. */
  spendCells(
    from: IsoDate, to: IsoDate, budgetId?: string, viewerMemberId?: string | null,
  ): EnvelopeSpendCell[] {
    return this.cells(envelopeSpendCells(this.db, from, to, budgetId, viewerMemberId));
  }

  /**
   * `incomeAndSpending`, in the base currency: each budget's income and each
   * envelope's spending converted before the months are added up.
   */
  incomeAndSpending(
    from: IsoDate, to: IsoDate, budgetId?: string, viewerMemberId?: string | null,
  ): TrendPoint[] {
    const income = new Map<string, number>();
    const budgets = queryAll<{ id: string }>(this.db, `SELECT id FROM budgets ORDER BY id`)
      .filter((b) => !budgetId || b.id === budgetId);
    for (const b of budgets) {
      const currency = this.budgetCurrency(b.id);
      for (const p of incomeVsExpense(this.db, from, to, b.id, viewerMemberId)) {
        const amount = this.toBase(p.income, currency);
        // A month with spending and no income is still a row, as it was.
        income.set(p.month, (income.get(p.month) ?? 0) + (amount ?? 0));
      }
    }
    const spent = new Map<string, number>();
    for (const c of this.spendCells(from, to, budgetId, viewerMemberId)) {
      spent.set(c.month, (spent.get(c.month) ?? 0) + c.spent);
    }
    return [...new Set([...income.keys(), ...spent.keys()])].sort().map((month) => {
      const i = (income.get(month) ?? 0) as Paise;
      const s = (spent.get(month) ?? 0) as Paise;
      return { month, income: i, spending: s, net: (i - s) as Paise };
    });
  }

  /** What was converted, for the note; null when everything was in the base currency. */
  note(): ReportCurrencyNote | null {
    const notes = this.rates.notes();
    if (notes.length === 0) return null;
    return {
      base: this.base,
      asOf: this.rates.asOf,
      rates: notes.map((n) => ({
        currency: n.currency, rate: n.rate, rateDate: n.rateDate, stale: n.stale, missing: n.missing,
        rowsLeftOut: this.leftOut.get(n.currency) ?? 0,
      })),
    };
  }
}
