/**
 * Read-only analysis, for an AI client and the snapshot export.
 *
 * Every function here answers one question a household might put to an
 * assistant — "what is ready to assign", "what did we spend on food since
 * April", "when does the car loan close" — with the figures the matching
 * screen shows, as plain JSON an LLM can read without a legend:
 *
 * - **snake_case names that do not move.** The MCP layer and whoever reads a
 *   pasted snapshot both lean on them; renaming one is a breaking change.
 * - **Rupees, not paise.** The app keeps integer paise (core/money.ts) and a
 *   model handed `1234500` will happily call it twelve lakh. Every amount is
 *   converted in `inr()` and nowhere else, to a number with two decimals.
 * - **ISO dates**, YYYY-MM-DD, and months as YYYY-MM.
 * - **Names beside ids**, so a row read on its own still says what it is.
 * - `currency: "INR"` once, at the top of anything composite.
 *
 * Privacy is the screens' privacy, by construction rather than by care: each
 * function calls the same domain functions its route calls, with the same
 * viewer, so another member's private account, loan, policy or personal
 * envelope is absent from lists, counts and totals here exactly as it is on
 * screen (docs/privacy.md). An id the viewer may not see answers `Missing` —
 * not-found, never forbidden — the same as one that does not exist.
 *
 * Nothing here writes. Some of what it calls is heavy (the budget engine walks
 * history), so the snapshot reuses one call wherever two sections need it.
 */

import type { Features, FeatureName } from "../features.ts";
import type { DB } from "../db/db.ts";
import { queryAll } from "../db/db.ts";
import type { Paise } from "../core/money.ts";
import { Refusal, Missing } from "../core/refusal.ts";
import {
  todayIST, nowIST, addDays, addMonths, monthOf, isMonthKey, parseDate,
  fiscalYearOf, fiscalYearRange, formatFiscalYear, type IsoDate, type MonthKey,
} from "../core/dates.ts";
import { listMembers, getMember } from "../auth/sessions.ts";
import { historyFor } from "../core/events.ts";
import { budgetsFor, type Budget } from "../domain/budgets.ts";
import { listAccounts, SUBTYPE_LABELS } from "../domain/accounts.ts";
import { listCategories } from "../domain/budget.ts";
import { memberScope, hiddenTransactionSql } from "../domain/member-scope.ts";
import {
  listLoans, projectLoan, canSeeLoan, listPayments, debtOverview, LOAN_TYPE_LABELS,
  type LoanProjection,
} from "../domain/loans.ts";
import { assetAllocation, netWorthStatement, netWorthHistory, netWorthChange } from "../domain/networth.ts";
import { formatTaxYear, sectionLabel, itrFormHint } from "../domain/tax-year.ts";
import {
  capitalGainsByYear, queryTransactions, groupTotals, envelopeSpendCells, envelopeSpendByMonth, type QueryRow,
} from "../domain/reports.ts";
import { listSchedules, projectCashflow, describeCashflow, type Cashflow } from "../domain/schedules.ts";
import { listMaturities } from "../domain/deposits.ts";
import {
  listPolicies, policiesDueBy, isCurrent, KIND_LABELS, FREQUENCY_LABELS, TAX_GROUP_LABELS,
} from "../domain/insurance.ts";
import { goalProgress } from "../domain/goals.ts";
import { buildHandbook } from "../domain/handbook.ts";
import { fireProjection } from "../domain/fire.ts";
import { monthInReach } from "../engine/repository.ts";
import { UNIT_SCALE, PRICE_SCALE, type MicroRupees } from "../portfolio/holdings.ts";
import {
  buildBudgetView, computeBudgetThrough, type BudgetView, type CategoryView, type ComputedBudget,
} from "../web/viewmodel.ts";
import {
  accountRows, cardsDue, overviewData, portfolioData, taxPageModel, scheduleInScope, forecastAdvanceTax,
} from "../web/screen-data.ts";
import {
  projectForecast, compareForecasts, listScenarios, getScenario, parseMonths, type Forecast, type AccountForecast,
} from "../domain/forecast.ts";
import { explainLineFor } from "../web/pages/actions.ts";
import { withDisplayCurrency, displayCurrency } from "../core/money.ts";
import { exponentOf, isCurrency } from "../core/currency.ts";
import { ledgerCurrency, budgetCurrency, nativeBalances, BaseConverter, type RateNote } from "../domain/fx.ts";

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

export const CURRENCY = "INR" as const;

/**
 * The deployment's feature switches, which the functions cannot read for
 * themselves (they live in Config, not the database). Omitted means on, the
 * same default `loadConfig` has. A section whose feature is off answers
 * `{ enabled: false }` rather than throwing, so a composite still renders.
 */
export interface AnalysisOptions {
  features?: Partial<Features>;
}

export interface Disabled { enabled: false; reason: string }

const DISABLED_ASSETS: Disabled = { enabled: false, reason: "Portfolio and net worth are switched off on this server." };
const DISABLED_LOANS: Disabled = { enabled: false, reason: "Loans are switched off on this server." };

function assetsOn(opts: AnalysisOptions): boolean { return opts.features?.assets !== false; }
function loansOn(opts: AnalysisOptions): boolean { return opts.features?.loans !== false; }
/** PLAN-1 · Any module, the same rule: omitted is on. */
function on(opts: AnalysisOptions, name: FeatureName): boolean { return opts.features?.[name] !== false; }
const disabled = (what: string): Disabled => ({ enabled: false, reason: `${what} switched off on this server.` });

/**
 * Paise to rupees, the one conversion. The engine may carry a fraction of a
 * paisa (rounding is display-only, money.ts), so it is rounded to the paisa
 * first; the division by 100 of an integer then lands on two decimals.
 */
export function inr(paise: number): number;
export function inr(paise: number | null | undefined): number | null;
export function inr(paise: number | null | undefined): number | null {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return null;
  const rounded = Math.round(paise);
  // FX-8 · A figure in another currency is in that currency's minor units
  // (whole yen, thousandths of a dinar); the budget or account being
  // described sets it, as it does for the screens (money.ts).
  const exponent = exponentOf(displayCurrency());
  // `+ 0` folds −0 into 0, which JSON would otherwise print as "0" anyway but
  // a deepEqual in a test would not.
  return (exponent === 2 ? rounded / 100 : rounded / 10 ** exponent) + 0;
}

/** Rupees in (a filter an AI typed), paise out. */
function paiseFrom(rupees: number, what: string): Paise {
  if (typeof rupees !== "number" || !Number.isFinite(rupees)) {
    throw new Refusal(`${what} must be a number of rupees.`);
  }
  return Math.round(rupees * 100) as Paise;
}

/** A timestamp's date, or a date as it is. */
function isoDay(value: string | null | undefined): IsoDate | null {
  return value ? value.slice(0, 10) : null;
}

function round(n: number | null | undefined, places = 2): number | null {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  const f = 10 ** places;
  // `+ 0` folds −0 into 0, as inr() does: JSON prints both as 0.
  return Math.round(n * f) / f + 0;
}

function requireMonth(month: string | undefined, db: DB): MonthKey {
  if (month === undefined || month === null || month === "") return monthOf(todayIST());
  if (!isMonthKey(month)) throw new Refusal(`"${month}" is not a month. Use YYYY-MM, e.g. ${monthOf(todayIST())}.`);
  // BUDGET-13 · Never another month's figures under this month's name.
  if (!monthInReach(db, month)) {
    throw new Refusal(`${month} is too far from the rest of this budget for it to reach.`);
  }
  return month;
}

function requireDate(value: string | undefined, what: string): IsoDate | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  // Strictly ISO: "03/04/2026" means two different days depending on who typed it.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || parseDate(value) !== value) {
    throw new Refusal(`${what} "${value}" is not a date. Use YYYY-MM-DD.`);
  }
  return value;
}

/** A financial year as its starting calendar year: 2026, "2026", "2026-27", "FY 2026-27" or "Tax year 2026-27" (TAXYEAR-1). */
function requireFy(fy: number | string | undefined): number {
  if (fy === undefined || fy === null || fy === "") return fiscalYearOf(todayIST());
  const m = String(fy).trim().match(/^(?:FY\s*|TY\s*|Tax\s+year\s*)?(\d{4})(?:\s*[-–/]\s*(\d{2}|\d{4}))?$/i);
  const year = m ? Number(m[1]) : NaN;
  if (!Number.isInteger(year) || year <= 2000 || year >= 9999) {
    throw new Refusal(`"${fy}" is not a financial year. Use its first year, e.g. ${fiscalYearOf(todayIST())} for ${formatFiscalYear(fiscalYearOf(todayIST()))}.`);
  }
  return year;
}

function memberNames(db: DB): Map<string, string> {
  return new Map(listMembers(db, { includeRemoved: true }).map((m) => [m.id, m.name]));
}

/** The household's budget and the viewer's own, labelled for a reader. */
function visibleBudgets(db: DB, viewerMemberId: string): (Budget & { label: string })[] {
  return budgetsFor(db, viewerMemberId)
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "household" ? -1 : 1))
    .map((b) => ({
      ...b,
      label: b.kind === "household" ? "Household budget" : `${b.name}'s personal budget`,
    }));
}

function budgetRef(b: Budget & { label: string }) {
  // FX-8 · A budget kept in another currency says so beside its name; its
  // figures are in that currency. A rupee budget's row is as it always was.
  return b.currency && b.currency !== CURRENCY
    ? { budget_id: b.id, budget_name: b.label, budget_kind: b.kind, currency: b.currency }
    : { budget_id: b.id, budget_name: b.label, budget_kind: b.kind };
}

/** FX-8 · A budget's figures, read in its own currency. */
function inBudgetCurrency<T>(b: Budget, fn: () => T): T {
  return withDisplayCurrency(b.currency ?? CURRENCY, fn);
}

/**
 * The envelopes of a budget view that the viewer may see.
 *
 * buildBudgetView already keeps to the household's budget and the viewer's
 * own; memberScope's envelope list is asked as well, because it also hides a
 * card payment envelope whose card is somebody else's private account. Belt
 * and braces, and cheap.
 */
function visibleCategories(view: BudgetView, hidden: Set<string>): CategoryView[] {
  return [...view.categories.values()].filter((c) => !hidden.has(c.id));
}

function accountName(a: { name: string; nickname: string | null }): string {
  return a.nickname || a.name;
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

/** The home screen's headline figures: one entry per budget the viewer has. */
export function aiOverview(
  db: DB, viewerMemberId: string, args: { month?: string } = {}, opts: AnalysisOptions = {},
) {
  const month = requireMonth(args.month, db);
  const hidden = memberScope(db, viewerMemberId).categories;
  const budgets = visibleBudgets(db, viewerMemberId).map((b) => inBudgetCurrency(b, () => {
    const view = buildBudgetView(db, month, b.id, viewerMemberId);
    const now = overviewData(db, {
      budgetId: b.id, viewerMemberId, assets: assetsOn(opts),
      schedules: on(opts, "schedules"), insurance: on(opts, "insurance"), deposits: on(opts, "deposits"),
    });
    const categories = visibleCategories(view, hidden);
    const names = new Map(categories.map((c) => [c.paymentAccountId, c.name]));
    return {
      ...budgetRef(b),
      month,
      ready_to_assign: inr(view.monthState.readyToAssign),
      ready_to_assign_state: view.monthState.rtaState,
      overspent_envelopes: categories
        .filter((c) => c.state.balance < 0 && !c.hidden)
        .map((c) => ({
          category_id: c.id, name: c.name, available: inr(c.state.balance), state: c.stateLabel,
        })),
      // R6 · Card debt no envelope is holding money for.
      card_payment_shortfall: view.cards
        .filter((c) => c.unfunded > 0 && names.has(c.accountId))
        .map((c) => ({ account_id: c.accountId, name: names.get(c.accountId)!, unfunded: inr(c.unfunded) })),
      underfunded_targets: { amount: inr(view.underfunded.amount), envelope_count: view.underfunded.categoryCount },
      // The rest is today's, whatever month was asked about — as on the Overview.
      // DEBUG-ENGINE-9 · One budget's cash, as the Overview and Schedules ask it.
      cashflow_next_14_days: cashflowHeadline(projectCashflow(db, { days: 14, budgetId: b.id, viewerMemberId })),
      spent_this_month: inr(now.monthSpend),
      cash_in_budget_accounts: inr(now.cash),
      runway_months: round(now.runwayMonths, 1),
      due_in_14_days: now.dueSoon.map((d) => ({
        kind: d.policy ? "insurance_premium" : "schedule",
        id: d.id, name: d.name, amount: inr(d.amount), due_date: d.nextDue,
      })),
      maturing_in_14_days: (now.maturing ?? []).map((m) => ({
        account_id: m.accountId, name: m.name, amount: inr(m.amount), date: m.date,
      })),
      insights: now.insights.map((i) => ({
        kind: i.kind, category_id: i.categoryId, category_name: i.categoryName,
        this_month: inr(i.current), usual: inr(i.baseline), text: i.text,
      })),
    };
  }));

  const accounts = aiAccounts(db, viewerMemberId, {}, opts);

  return {
    currency: CURRENCY,
    as_of: todayIST(),
    month,
    budgets,
    account_totals_by_kind: accounts.totals_by_kind,
    net_worth: assetsOn(opts)
      ? (() => {
          const s = netWorthStatement(db, undefined, "INR", { viewerMemberId });
          return {
            enabled: true as const,
            net_worth: inr(s.netWorth), total_assets: inr(s.totalAssets),
            total_liabilities: inr(s.totalLiabilities), as_of: s.asOf,
          };
        })()
      : DISABLED_ASSETS,
  };
}

/** A cashflow projection's headline: where the cash starts, its low point, what leaves. */
function cashflowHeadline(cashflow: Cashflow) {
  const out = cashflow.days.flatMap((d) => d.outflows);
  const into = cashflow.days.flatMap((d) => d.inflows);
  return {
    opening_balance: inr(cashflow.openingBalance),
    lowest_balance: inr(cashflow.lowestBalance),
    lowest_on: cashflow.lowestOn,
    first_shortfall: cashflow.firstShortfall,
    inflow_total: inr(into.reduce((s, o) => s + o.amount, 0)),
    outflow_count: out.length,
    outflow_total: inr(out.reduce((s, o) => s + o.amount, 0)),
    summary: describeCashflow(cashflow),
  };
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

/**
 * Every account the viewer is shown on the Accounts screen, across the
 * budgets they can switch between, plus the tracking accounts. No account
 * number beyond the last four, which every screen prints beside the name.
 */
export function aiAccounts(
  db: DB, viewerMemberId: string, args: { includeClosed?: boolean } = {}, _opts: AnalysisOptions = {},
) {
  const budgets = visibleBudgets(db, viewerMemberId);
  const budgetLabel = new Map(budgets.map((b) => [b.id, b.label]));
  const ledgerOf = (a: { kind: string; budget_id: string | null; currency: string }) => ledgerOfAccount(db, a);
  const native = nativeBalances(db);
  const seen = new Set<string>();
  const accounts = budgets.flatMap((b) =>
    accountRows(db, { budgetId: b.id, viewerMemberId, includeClosed: Boolean(args.includeClosed) }),
  )
    .filter((row) => (seen.has(row.account.id) ? false : (seen.add(row.account.id), true)))
    .map((row) => withDisplayCurrency(ledgerOf(row.account), () => {
      const a = row.account;
      // What the account is worth where that is not its register (a loan, a
      // demat, a valued asset, a deposit with terms) — the figure the list shows.
      const worth = row.deposit?.value ?? row.derived?.value ?? row.balances.working;
      return {
        account_id: a.id,
        name: accountName(a),
        official_name: a.nickname ? a.name : null,
        kind: a.kind,
        type: a.subtype,
        type_label: SUBTYPE_LABELS[a.subtype] ?? a.subtype,
        institution: a.institution,
        last4: a.last4,
        currency: a.currency,
        budget_id: a.budget_id,
        budget_name: a.budget_id ? budgetLabel.get(a.budget_id) ?? null : null,
        holder_name: row.holderName ?? null,
        visibility: a.visibility,
        closed: a.closed_at !== null,
        closed_on: isoDay(a.closed_at),
        balance: inr(row.balances.working),
        cleared_balance: inr(row.balances.cleared),
        uncleared_balance: inr(row.balances.uncleared),
        uncleared_count: row.unclearedCount,
        value: inr(worth),
        value_source: row.deposit ? `deposit (${row.deposit.source === "terms" ? "computed from its terms" : "valued by hand"})`
          : row.derived ? row.derived.label.replace(/^Open (the )?/, "")
          : "register balance",
        last_reconciled: row.lastReconciled,
        card: a.kind === "credit"
          ? {
              owed: inr(Math.max(0, -(row.funding?.outstanding ?? row.balances.working))),
              payment_envelope_holds: inr(row.funding?.funded ?? 0),
              unfunded: inr(row.funding?.unfunded ?? 0),
              credit_limit: inr(a.credit_limit),
              statement_day: a.statement_day,
              due_day: a.due_day,
            }
          : null,
        ...foreignFields(a, native.get(a.id)),
      };
    }));

  // FX-8 · Figures in different currencies are not added together: a kind
  // with accounts in another budget's currency gets a total of its own.
  const totals = new Map<string, { kind: string; currency: string; count: number; total: number }>();
  for (const a of accounts) {
    if (a.closed) continue;
    const currency = "amounts_in" in a && a.amounts_in ? a.amounts_in : ledgerOf(a);
    const key = currency === CURRENCY ? a.kind : `${a.kind}:${currency}`;
    const t = totals.get(key) ?? { kind: a.kind, currency, count: 0, total: 0 };
    t.count++;
    t.total += Math.round((a.value ?? 0) * 10 ** exponentOf(currency));
    totals.set(key, t);
  }

  return {
    currency: CURRENCY,
    as_of: todayIST(),
    accounts,
    totals_by_kind: [...totals.values()].map((t) => withDisplayCurrency(t.currency, () => ({
      kind: t.kind,
      ...(t.currency === CURRENCY ? {} : { currency: t.currency }),
      account_count: t.count, total: inr(t.total),
      meaning: t.kind === "budget" ? "cash in accounts that fund a budget"
        : t.kind === "credit" ? "card balances (negative is owed)"
        : "tracking accounts: loans, deposits, investments and assets outside the budget",
    }))),
  };
}

interface ForeignRow {
  id: string; native_amount: number; fx_rate: number; fx_rate_source: string;
  currency: string; budget_currency: string;
}

function foreignRows(db: DB, ids: string[]): ForeignRow[] {
  try {
    return queryAll<ForeignRow>(
      db,
      `SELECT t.id, t.native_amount, t.fx_rate, t.fx_rate_source, a.currency, b.currency AS budget_currency
         FROM transactions t JOIN accounts a ON a.id = t.account_id
         JOIN budgets b ON b.id = a.budget_id
        WHERE t.id IN (${ids.map(() => "?").join(",")}) AND t.native_amount IS NOT NULL`,
      ...ids,
    );
  } catch (e) {
    // A database from before migration 0080 has no foreign rows to show.
    if (/no such column/.test(String(e))) return [];
    throw e;
  }
}

function foreignTransaction(row: ForeignRow | undefined) {
  if (!row) return {};
  return {
    amounts_in: row.budget_currency,
    in_own_currency: withDisplayCurrency(row.currency, () => ({
      currency: row.currency,
      amount: inr(row.native_amount),
      rate: row.fx_rate,
      rate_source: row.fx_rate_source,
      rate_meaning: `${row.budget_currency} per 1 ${row.currency}, fixed on the transaction's date`,
    })),
  };
}

/**
 * FX-8 · The currency an account's figures here are in: its budget's.
 * Tracking accounts keep the rupee figures they always had here.
 */
function ledgerOfAccount(db: DB, a: { kind: string; budget_id: string | null; currency: string }): string {
  if (a.kind === "tracking" || !a.budget_id) return CURRENCY;
  const code = ledgerCurrency(db, a);
  return isCurrency(code) ? code : CURRENCY;
}

/**
 * FX-8 · An account in another currency than its budget's: what the bank
 * shows, in the bank's currency, beside the budget's figures. Nothing is
 * added for any other account, so a rupee household's answer is unchanged.
 */
function foreignFields(
  a: { currency: string }, native: { currency: string; ledgerCurrency: string; working: number; cleared: number } | undefined,
): { amounts_in?: string; in_own_currency?: { currency: string; balance: number; cleared_balance: number } } {
  if (!native) return {};
  return {
    amounts_in: native.ledgerCurrency,
    in_own_currency: withDisplayCurrency(a.currency, () => ({
      currency: a.currency, balance: inr(native.working), cleared_balance: inr(native.cleared),
    })),
  };
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

export const TRANSACTIONS_DEFAULT_LIMIT = 100;
export const TRANSACTIONS_MAX_LIMIT = 500;

export interface TransactionsArgs {
  from?: string;
  to?: string;
  account_id?: string;
  category_id?: string;
  /** Part of a payee's name, any case. */
  payee?: string;
  /** Payees, memos, envelopes, tags and the bank's own narration (as /query's search). */
  text?: string;
  /** Rupees, compared with the size of each line whatever its sign. */
  min_amount?: number;
  max_amount?: number;
  /** Transfers between accounts are left out, as on /query, unless asked for. */
  include_transfers?: boolean;
  limit?: number;
  cursor?: string;
}

function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { o?: unknown };
    if (typeof parsed.o === "number" && Number.isInteger(parsed.o) && parsed.o >= 0) return parsed.o;
  } catch { /* falls through to the refusal */ }
  throw new Refusal("That cursor is not one this server gave out. Start again without it.");
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), "utf8").toString("base64url");
}

/**
 * The /query screen's query, newest first, one entry per transaction with a
 * split shown as its lines. Totals and `total_matching` are over every match,
 * not the page (B96).
 *
 * The cursor is an offset into the same ordering, so a page fetched after
 * something new was entered may repeat or skip a row at the boundary; it is
 * opaque so that can change without the callers noticing.
 */
export function aiTransactions(
  db: DB, viewerMemberId: string, args: TransactionsArgs = {}, _opts: AnalysisOptions = {},
) {
  const from = requireDate(args.from, "from");
  const to = requireDate(args.to, "to");
  if (from && to && from > to) throw new Refusal(`"from" (${from}) is after "to" (${to}).`);

  // An id the viewer may not see is the same answer as one that does not exist.
  if (args.account_id !== undefined) {
    const visible = listAccounts(db, { viewerMemberId, includeClosed: true }).some((a) => a.id === args.account_id);
    if (!visible) throw new Missing("That account does not exist.");
  }
  if (args.category_id !== undefined) {
    const visible = listCategories(db, { includeHidden: true, viewerMemberId })
      .some((c) => c.id === args.category_id)
      && !memberScope(db, viewerMemberId).categories.has(args.category_id);
    if (!visible) throw new Missing("That envelope does not exist.");
  }

  const requested = args.limit ?? TRANSACTIONS_DEFAULT_LIMIT;
  if (!Number.isInteger(requested) || requested < 1) throw new Refusal("limit must be a whole number, 1 or more.");
  const limit = Math.min(requested, TRANSACTIONS_MAX_LIMIT);
  const offset = decodeCursor(args.cursor);

  const lines = queryTransactions(db, {
    from, to,
    accountIds: args.account_id ? [args.account_id] : undefined,
    categoryIds: args.category_id ? [args.category_id] : undefined,
    text: args.text?.trim() || undefined,
    includeTransfers: Boolean(args.include_transfers),
    viewerMemberId,
    limit: Number.MAX_SAFE_INTEGER,
  });
  const ledgers = new Map<string, string>();
  const ledgerFor = (accountId: string): string => {
    let code = ledgers.get(accountId);
    if (code === undefined) {
      const a = queryAll<{ kind: string; budget_id: string | null; currency: string }>(
        db, `SELECT kind, budget_id, currency FROM accounts WHERE id = ?`, accountId)[0];
      code = a ? ledgerOfAccount(db, a) : CURRENCY;
      ledgers.set(accountId, code);
    }
    return code;
  };
  /*
   * CUR-8 · min_amount and max_amount are compared with each line in the
   * currency the line is answered in: its budget's. They were turned into
   * paise for every row, so in a budget kept in yen "at least 1000" looked
   * for ¥1,00,000 and up, and in dinars for a tenth of what was asked.
   */
  if (args.min_amount !== undefined) paiseFrom(args.min_amount, "min_amount");
  if (args.max_amount !== undefined) paiseFrom(args.max_amount, "max_amount");
  const bound = (value: number | undefined, accountId: string): number | undefined =>
    value === undefined ? undefined : Math.round(value * 10 ** exponentOf(ledgerFor(accountId)));
  const sized = args.min_amount === undefined && args.max_amount === undefined
    ? lines
    : lines.filter((l) => {
        const size = Math.abs(l.amount);
        const min = bound(args.min_amount, l.accountId);
        const max = bound(args.max_amount, l.accountId);
        return (min === undefined || size >= min) && (max === undefined || size <= max);
      });
  const payee = args.payee?.trim().toLowerCase();
  const matching = payee ? sized.filter((l) => (l.payee ?? "").toLowerCase().includes(payee)) : sized;

  // Lines to transactions, keeping the query's order (newest first).
  const grouped = new Map<string, QueryRow[]>();
  for (const line of matching) {
    const list = grouped.get(line.id);
    if (list) list.push(line);
    else grouped.set(line.id, [line]);
  }
  const all = [...grouped.values()];
  const page = all.slice(offset, offset + limit);

  const ids = page.map((rows) => rows[0]!.id);
  const facts = new Map(
    ids.length === 0 ? [] : queryAll<{ id: string; amount: number; is_split: number }>(
      db,
      `SELECT id, amount, is_split FROM transactions WHERE id IN (${ids.map(() => "?").join(",")})`,
      ...ids,
    ).map((r) => [r.id, r]),
  );
  // FX-8 · The bank's figure and the frozen rate, for rows in an account kept
  // in another currency than its budget's. None for any other row.
  const foreign = new Map(
    ids.length === 0 ? [] : foreignRows(db, ids).map((r) => [r.id, r]),
  );
  const sum = (rows: QueryRow[]) => rows.reduce((s, r) => s + r.amount, 0);
  return {
    currency: CURRENCY,
    filter: {
      from: from ?? null, to: to ?? null, account_id: args.account_id ?? null,
      category_id: args.category_id ?? null, payee: args.payee ?? null, text: args.text ?? null,
      min_amount: args.min_amount ?? null, max_amount: args.max_amount ?? null,
      include_transfers: Boolean(args.include_transfers),
    },
    total_matching: all.length,
    totals: {
      net: inr(sum(matching)),
      inflow: inr(sum(matching.filter((r) => r.amount > 0))),
      outflow: inr(sum(matching.filter((r) => r.amount < 0))),
    },
    limit,
    transactions: page.map((rows) => withDisplayCurrency(ledgerFor(rows[0]!.accountId), () => {
      const first = rows[0]!;
      const fact = facts.get(first.id);
      const split = fact ? fact.is_split === 1 : rows.length > 1;
      return {
        transaction_id: first.id,
        date: first.date,
        account_id: first.accountId,
        account_name: first.account,
        payee: first.payee,
        memo: first.memo,
        amount: inr(fact?.amount ?? sum(rows)),
        cleared: first.cleared === 1,
        is_transfer: first.isTransfer === 1,
        spent_by: first.owner,
        split,
        // A split shows each line; a filter on an envelope shows the lines in it.
        lines: rows.map((r) => ({ category_id: r.categoryId, category_name: r.category ?? "Uncategorised", amount: inr(r.amount) })),
        // The envelope, when there is one; a split's envelopes are its lines'.
        category_id: split ? null : first.categoryId,
        category_name: split ? null : first.category ?? "Uncategorised",
        ...foreignTransaction(foreign.get(first.id)),
      };
    })),
    next_cursor: offset + limit < all.length ? encodeCursor(offset + limit) : null,
  };
}

// ---------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------

function envelope(c: CategoryView) {
  return {
    category_id: c.id,
    name: c.name,
    opening: inr(c.state.opening),
    assigned: inr(c.state.assigned),
    activity: inr(c.state.activity),
    available: inr(c.state.balance),
    state: c.stateLabel,
    is_card_payment: c.isPaymentCategory,
    card_account_id: c.paymentAccountId,
    commitment_to_budget_id: c.commitsToBudgetId,
    target: c.target
      ? {
          type: c.target.type,
          amount: inr(c.target.amount),
          target_date: c.target.targetDate,
          period: c.target.period,
          needed_this_month: inr(c.progress?.needed ?? null),
          underfunded: inr(c.progress?.underfunded ?? null),
          funded_state: c.progress?.state ?? null,
        }
      : null,
  };
}

function budgetMonth(
  db: DB, viewerMemberId: string, b: Budget & { label: string }, month: MonthKey, hidden: Set<string>, full: boolean,
  computed?: ComputedBudget,
) {
  return inBudgetCurrency(b, () => budgetMonthIn(db, viewerMemberId, b, month, hidden, full, computed));
}

function budgetMonthIn(
  db: DB, viewerMemberId: string, b: Budget & { label: string }, month: MonthKey, hidden: Set<string>, full: boolean,
  computed?: ComputedBudget,
) {
  const view = buildBudgetView(db, month, b.id, viewerMemberId, computed);
  const shown = new Set(visibleCategories(view, hidden).map((c) => c.id));
  const groups = view.groups.map((g) => {
    const cats = g.categories.filter((c) => shown.has(c.id));
    return {
      group_id: g.id,
      group_name: g.name,
      assigned: inr(cats.reduce((s, c) => s + c.state.assigned, 0)),
      activity: inr(cats.reduce((s, c) => s + c.state.activity, 0)),
      available: inr(cats.reduce((s, c) => s + c.state.balance, 0)),
      envelopes: cats.map(envelope),
    };
  }).filter((g) => g.envelopes.length > 0);
  const all = groups.flatMap((g) => g.envelopes);
  const total = (k: "assigned" | "activity" | "available") =>
    inr(all.reduce((s, e) => s + Math.round((e[k] ?? 0) * 10 ** exponentOf(displayCurrency())), 0));
  const summary = {
    ...budgetRef(b),
    month,
    ready_to_assign: inr(view.monthState.readyToAssign),
    ready_to_assign_state: view.monthState.rtaState,
    assigned: total("assigned"),
    activity: total("activity"),
    available: total("available"),
    overspent_count: all.filter((e) => (e.available ?? 0) < 0).length,
    underfunded_targets: inr(view.underfunded.amount),
  };
  return full ? { ...summary, groups } : summary;
}

/**
 * The budget grid for a month: each envelope's assigned, activity (spending is
 * negative) and available, with its target where it has one — for the
 * household's budget and the viewer's own, each labelled.
 */
export function aiBudgetMonth(
  db: DB, viewerMemberId: string, args: { month?: string } = {}, _opts: AnalysisOptions = {},
) {
  const month = requireMonth(args.month, db);
  const hidden = memberScope(db, viewerMemberId).categories;
  return {
    currency: CURRENCY,
    month,
    budgets: visibleBudgets(db, viewerMemberId).map((b) => budgetMonth(db, viewerMemberId, b, month, hidden, true)),
  };
}

// ---------------------------------------------------------------------------
// Spending
// ---------------------------------------------------------------------------

export type SpendingGroupBy = "category" | "payee" | "month" | "account";

/**
 * Money out over a period, grouped — the /reports "spending by category"
 * figure, with the other groupings over the same rows: transfers and a loan's
 * own ledger left out, card spending counted when it was charged, refunds not
 * netted (they are money in).
 *
 * REPORTS-3 · `total_spent` and the groups stay gross: scripts read them.
 * `net_spent` beside it is the Reports "Out" for the same dates, the figure
 * the Overview's "Spent this month" and `spent_this_month` use: each
 * envelope's spending with its refunds taken off, units bought through the
 * portfolio and money filed to no envelope left out.
 */
export function aiSpending(
  db: DB, viewerMemberId: string,
  args: { from: string; to: string; group_by?: SpendingGroupBy },
  opts: AnalysisOptions = {},
) {
  const from = requireDate(args.from, "from");
  const to = requireDate(args.to, "to");
  if (!from || !to) throw new Refusal(`Give both "from" and "to", as YYYY-MM-DD.`);
  if (from > to) throw new Refusal(`"from" (${from}) is after "to" (${to}).`);
  const by = args.group_by ?? "category";
  if (!["category", "payee", "month", "account"].includes(by)) {
    throw new Refusal(`group_by is one of category, payee, month or account.`);
  }

  const listed = queryTransactions(db, { from, to, direction: "out", viewerMemberId });
  // FX2 · Spending across budgets, each line in its budget's currency, is
  // added up in the base currency at today's rate. All in rupees, nothing moves.
  const toBase = new BaseConverter(db, { base: CURRENCY });
  const ledgerFor = accountLedgers(db);
  const rows = on(opts, "multiCurrency") && listed.some((r) => ledgerFor(r.accountId) !== CURRENCY)
    ? listed.map((r) => ({ ...r, amount: toBase.convert(r.amount, ledgerFor(r.accountId)) }))
    : listed;
  const groups = groupTotals(rows, by)
    .map((g) => ({ key: g.key, label: g.label, total: Math.abs(g.total), count: g.count }))
    .filter((g) => g.total > 0)
    .sort((a, b) => b.total - a.total);
  const total = groups.reduce((s, g) => s + g.total, 0);
  const multi = on(opts, "multiCurrency");
  const net = envelopeSpendCells(db, from, to, undefined, viewerMemberId).reduce((sum, c) => {
    const own = multi ? budgetCurrency(db, c.budgetId) : CURRENCY;
    return sum + (own === CURRENCY || !isCurrency(own) ? c.spent : toBase.convert(c.spent, own));
  }, 0);

  return {
    currency: CURRENCY,
    from, to, group_by: by,
    total_spent: inr(total),
    net_spent: inr(net),
    groups: groups.map((g) => ({
      [`${by}_id`]: by === "category" ? (g.key === "none" ? null : g.key)
        : by === "account" ? g.key
        : by === "month" ? g.key
        : null,
      name: g.label,
      spent: inr(g.total),
      line_count: g.count,
      share_pct: total > 0 ? round((g.total / total) * 100, 1) : 0,
    })),
    ...convertedNote(toBase),
  };
}

/** FX2 · Each account's ledger currency (its budget's), looked up once. */
function accountLedgers(db: DB): (accountId: string) => string {
  const seen = new Map<string, string>();
  return (accountId) => {
    let code = seen.get(accountId);
    if (code === undefined) {
      const a = queryAll<{ kind: string; budget_id: string | null; currency: string }>(
        db, `SELECT kind, budget_id, currency FROM accounts WHERE id = ?`, accountId)[0];
      code = a ? ledgerCurrency(db, a) : CURRENCY;
      if (!isCurrency(code)) code = CURRENCY;
      seen.set(accountId, code);
    }
    return code;
  };
}

/**
 * FX2 · What a total across budgets was converted at. Nothing at all when no
 * figure was in another currency, so a rupee household's answer is unchanged.
 */
function convertedNote(toBase: BaseConverter): { converted?: {
  to: string; as_of: IsoDate; meaning: string;
  rates: { currency: string; rate: number | null; rate_date: IsoDate | null; stale: boolean; missing: boolean }[];
} } {
  const notes: RateNote[] = toBase.notes();
  if (notes.length === 0) return {};
  return {
    converted: {
      to: toBase.base,
      as_of: toBase.asOf,
      meaning: `Figures in other currencies are converted to ${toBase.base} at the rate stored on or before ` +
        `${toBase.asOf}. A stale rate is older than five days; a missing one is counted at 1.`,
      rates: notes.map((n) => ({
        currency: n.currency, rate: n.rate, rate_date: n.rateDate, stale: n.stale, missing: n.missing,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Loans
// ---------------------------------------------------------------------------

function loanSummary(db: DB, p: LoanProjection, names: Map<string, string>) {
  const account = listAccounts(db, { includeClosed: true }).find((a) => a.id === p.loan.account_id);
  const next = p.schedule.instalments[0] ?? null;
  return {
    loan_id: p.loan.id,
    name: p.loan.nickname || p.loan.lender,
    lender: p.loan.lender,
    loan_type: p.loan.loan_type,
    loan_type_label: LOAN_TYPE_LABELS[p.loan.loan_type] ?? p.loan.loan_type,
    account_id: p.loan.account_id,
    holder_name: account?.holder_member_id ? names.get(account.holder_member_id) ?? null : null,
    visibility: account?.visibility ?? "household",
    interest_model: p.loan.interest_model,
    sanctioned: inr(p.loan.sanctioned),
    sanction_date: p.loan.sanction_date,
    disbursed: inr(p.disbursed),
    undrawn: inr(p.undrawn),
    outstanding: inr(p.outstanding),
    rate_pct: round(p.ratePct, 4),
    emi: inr(p.emi),
    pre_emi: inr(p.preEmi),
    remaining_months: p.schedule.months,
    closes_on: p.schedule.closesOn,
    interest_paid_so_far: inr(p.metrics.interestPaid),
    principal_repaid_so_far: inr(p.metrics.principalRepaid),
    interest_remaining: inr(p.schedule.totalInterest),
    interest_over_life: inr(p.metrics.interestProjected),
    interest_saved_vs_original_schedule: inr(p.metrics.interestSaved),
    history_from: p.metrics.fromDate,
    next_instalment: next
      ? {
          due_date: next.dueDate, amount: inr(next.payment),
          interest: inr(next.interest), principal: inr(next.principal),
        }
      : null,
    drift_from_lender_balance: p.driftAmount === null ? null
      : { amount: inr(p.driftAmount), material: p.driftMaterial, as_of: p.driftAsOf },
    closed: p.loan.closed_at !== null,
  };
}

/** Every loan the viewer can see, and everything they owe in one table. */
export function aiLoans(db: DB, viewerMemberId: string, _args: Record<string, never> = {}, opts: AnalysisOptions = {}) {
  if (!loansOn(opts)) return DISABLED_LOANS;
  const names = memberNames(db);
  const loans = listLoans(db, { viewerMemberId })
    .map((l) => projectLoan(db, l.id))
    .filter((p): p is LoanProjection => p !== null)
    .map((p) => loanSummary(db, p, names));
  const debts = debtOverview(db, viewerMemberId);
  return {
    currency: CURRENCY,
    enabled: true as const,
    as_of: todayIST(),
    loans,
    total_outstanding: inr(loans.reduce((s, l) => s + Math.round((l.outstanding ?? 0) * 100), 0)),
    everything_owed: debts.map((d) => ({
      name: d.name, kind: d.kind, balance: inr(d.balance), rate_pct: d.ratePct,
      monthly_obligation: inr(d.monthlyObligation), months_remaining: d.monthsRemaining,
      holder_name: d.holderName,
    })),
  };
}

export const SCHEDULE_DEFAULT_LIMIT = 120;
export const SCHEDULE_MAX_LIMIT = 600;

/** One loan's projected schedule from here, and the payments already recorded. */
export function aiLoanSchedule(
  db: DB, viewerMemberId: string, args: { loan_id: string; limit?: number }, opts: AnalysisOptions = {},
) {
  if (!loansOn(opts)) return DISABLED_LOANS;
  // H2.2 · Another member's private loan and a made-up id: one answer.
  if (!args?.loan_id || !canSeeLoan(db, args.loan_id, viewerMemberId)) {
    throw new Missing("That loan does not exist.");
  }
  const projection = projectLoan(db, args.loan_id);
  if (!projection) throw new Missing("That loan does not exist.");
  const requested = args.limit ?? SCHEDULE_DEFAULT_LIMIT;
  if (!Number.isInteger(requested) || requested < 1) throw new Refusal("limit must be a whole number, 1 or more.");
  const limit = Math.min(requested, SCHEDULE_MAX_LIMIT);

  const payments = listPayments(db, args.loan_id);
  return {
    currency: CURRENCY,
    enabled: true as const,
    loan: loanSummary(db, projection, memberNames(db)),
    projected_instalments: projection.schedule.instalments.slice(0, limit).map((i) => ({
      number: i.number, due_date: i.dueDate,
      opening: inr(i.opening), payment: inr(i.payment), interest: inr(i.interest),
      principal: inr(i.principal), closing: inr(i.closing), estimated: i.estimated,
    })),
    projected_instalment_count: projection.schedule.instalments.length,
    truncated: projection.schedule.instalments.length > limit,
    // Most recent first, so a limit keeps what is likeliest to be asked about.
    payments_recorded: [...payments].reverse().slice(0, limit).map((p) => ({
      date: p.date, kind: p.kind, amount: inr(p.amount), principal: inr(p.principal),
      interest: inr(p.interest), estimated_split: p.estimated === 1, note: p.note,
    })),
    payments_recorded_count: payments.length,
  };
}

// ---------------------------------------------------------------------------
// Portfolio
// ---------------------------------------------------------------------------

function perUnit(micro: MicroRupees | null | undefined): number | null {
  return micro === null || micro === undefined ? null : round(micro / PRICE_SCALE, 4);
}

/**
 * Holdings, hand-valued assets and the allocation — the Portfolio page. XIRR is
 * given wherever the page shows one; it is money-weighted and annualised, and
 * `absolute_return_pct` is simple gain over cost.
 */
export function aiPortfolio(db: DB, viewerMemberId: string, _args: Record<string, never> = {}, opts: AnalysisOptions = {}) {
  if (!assetsOn(opts)) return DISABLED_ASSETS;
  const data = portfolioData(db, { viewerMemberId, scope: "household" });
  const allocation = assetAllocation(db, todayIST(), "INR", { viewerMemberId, multiCurrency: on(opts, "multiCurrency") });
  const invested = data.rows.reduce((s, r) => s + r.view.costBasis, 0);
  const value = data.rows.reduce((s, r) => s + r.view.marketValue, 0);
  const slices = (list: { key: string; label: string; value: number; share: number }[]) =>
    list.map((s) => ({ key: s.key, name: s.label, value: inr(s.value), share_pct: round(s.share * 100, 1) }));

  return {
    currency: CURRENCY,
    enabled: true as const,
    as_of: todayIST(),
    totals: {
      invested: inr(invested),
      market_value: inr(value),
      unrealised_gain: inr(value - invested),
      // UI-6 · Null until the money has been in a year; held_since says from when.
      portfolio_xirr_pct: round(data.portfolioXirr, 2),
      held_since: data.portfolioSince,
      hand_valued_assets: inr(data.manualAssets.reduce((s, a) => s + a.value, 0)),
    },
    holdings: data.rows.map(({ view: v, accountName: acct }) => ({
      holding_id: v.holding.id,
      instrument_id: v.instrument.id,
      instrument_name: v.instrument.name,
      instrument_kind: v.instrument.kind,
      asset_class: v.instrument.asset_class,
      instrument_currency: v.instrument.currency,
      account_id: v.holding.account_id,
      account_name: acct,
      units: v.units / UNIT_SCALE,
      // What each unit cost, in rupees; the price is in the instrument's own
      // currency, as a broker quotes it (a US share's in dollars).
      average_cost_per_unit_inr: perUnit(v.averageCost),
      price: v.quote
        ? { per_unit: perUnit(v.quote.price), currency: v.instrument.currency, as_of: v.quote.asOf, stale: v.quote.stale }
        : null,
      cost: inr(v.costBasis),
      market_value: inr(v.marketValue),
      unrealised_gain: inr(v.unrealisedGain),
      absolute_return_pct: round(v.absoluteReturn, 2),
      xirr_pct: round(v.xirr, 2),
      held_since: v.heldSince,
      realised_gain: inr(v.realisedGain),
      dividends: inr(v.dividends),
    })),
    hand_valued_assets: data.manualAssets.map((a) => ({
      account_id: a.id, name: a.name, type: a.subtype, type_label: SUBTYPE_LABELS[a.subtype] ?? a.subtype,
      value: inr(a.value), as_of: a.asOf, stale: a.stale, valued: a.valued,
    })),
    allocation: {
      total: inr(allocation.total),
      by_class: slices(allocation.byClass),
      by_region: slices(allocation.byRegion),
      by_currency: slices(allocation.byCurrency),
      unclassified: {
        value: inr(allocation.unclassified.value),
        holdings: allocation.unclassified.holdings.map((h) => ({ instrument_id: h.instrumentId, name: h.name, value: inr(h.value) })),
      },
    },
  };
}

/** Capital gains realised in one financial year, sale by sale (the Reports figure). */
export function aiRealisedGains(
  db: DB, viewerMemberId: string, args: { fy?: number | string } = {}, opts: AnalysisOptions = {},
) {
  if (!assetsOn(opts)) return DISABLED_ASSETS;
  const fy = requireFy(args.fy);
  const year = capitalGainsByYear(db, viewerMemberId).find((y) => y.fy === fy);
  const range = fiscalYearRange(fy);
  return {
    currency: CURRENCY,
    enabled: true as const,
    // TAXYEAR-1 · Named as the law of the year names it: "Tax year 2026-27" from then on.
    fy, fy_label: formatTaxYear(fy), from: range.from, to: range.to,
    short_term_gain: inr(year?.shortTerm ?? 0),
    long_term_gain: inr(year?.longTerm ?? 0),
    gain_with_unknown_holding_period: inr(year?.unknownPeriod ?? 0),
    proceeds: inr(year?.proceeds ?? 0),
    sales: (year?.parcels ?? []).map((p) => ({
      sold_on: p.soldOn, instrument_name: p.instrument, acquired_on: p.acquiredOn,
      holding_period_days: p.holdingPeriodDays, cost: inr(p.cost), proceeds: inr(p.proceeds),
      gain: inr(p.gain), term: p.longTerm ? "long" : "short",
    })),
    note: "Gains on the viewer's visible holdings. The tax estimate counts only the holdings they are named holder of.",
  };
}

// ---------------------------------------------------------------------------
// Net worth
// ---------------------------------------------------------------------------

/** The live statement, as the viewer sees it, and the household's snapshot history. */
export function aiNetWorth(db: DB, viewerMemberId: string, _args: Record<string, never> = {}, opts: AnalysisOptions = {}) {
  if (!assetsOn(opts)) return DISABLED_ASSETS;
  const s = netWorthStatement(db, todayIST(), "INR", { viewerMemberId, scope: "household" });
  const history = netWorthHistory(db);
  const previous = history.at(-2);
  const change = previous ? netWorthChange(db, previous.as_of, todayIST()) : null;
  const group = (g: { name: string; total: number; lines: { label: string; accountId: string | null; value: number; asOf: string | null; stale: boolean }[] }) => ({
    name: g.name, total: inr(g.total),
    lines: g.lines.map((l) => ({ name: l.label, account_id: l.accountId, value: inr(l.value), as_of: l.asOf, stale: l.stale })),
  });
  return {
    currency: CURRENCY,
    enabled: true as const,
    as_of: s.asOf,
    net_worth: inr(s.netWorth),
    total_assets: inr(s.totalAssets),
    total_liabilities: inr(s.totalLiabilities),
    oldest_input_date: s.worstInputDate,
    has_stale_inputs: s.hasStaleInputs,
    assets: s.assetGroups.map(group),
    liabilities: s.liabilityGroups.map(group),
    warnings: [...s.untrackedAssetWarnings, ...s.drifts.map((d) => d.explanation)],
    change_since_last_snapshot: change
      ? {
          from: change.from, to: change.to, total: inr(change.total),
          parts: change.parts.map((p) => ({ part: p.key, name: p.label, value: inr(p.value) })),
          reading: change.reading,
        }
      : null,
    // A snapshot is one shared row per date, taken as nobody in particular, so
    // it counts household-held accounts only (docs/privacy.md).
    history_note: "Snapshots count the household's shared accounts only, not anybody's private ones.",
    history: history.map((h) => ({
      as_of: h.as_of, net_worth: inr(h.net_worth), cash: inr(h.cash), investments: inr(h.investments),
      other_assets: inr(h.other_assets), credit_cards: inr(h.credit_cards), loans: inr(h.loans),
      owed_to_family: inr(h.owed_to_family), other_liabilities: inr(h.other_liabilities),
    })),
  };
}

// ---------------------------------------------------------------------------
// Tax
// ---------------------------------------------------------------------------

/**
 * The viewer's own income-tax estimate for a financial year, both regimes, as
 * the /tax page computes it. A year whose rates the app does not have answers
 * `{ refused }` with the page's own sentence, never a guess at another year's.
 */
export function aiTaxEstimate(
  db: DB, viewerMemberId: string, args: { fy?: number | string } = {}, opts: AnalysisOptions = {},
) {
  if (!on(opts, "tax")) return disabled("The tax estimate is");
  const fy = requireFy(args.fy);
  const base = { currency: CURRENCY, fy, fy_label: formatTaxYear(fy) };
  try {
    const p = taxPageModel(db, viewerMemberId, fy, false);
    const refusal = p.staleWarning ?? p.gainsRefusal ?? p.slabsRefusal ?? null;
    if (refusal && !p.estimate) return { ...base, refused: refusal };
    const regime = (r: NonNullable<typeof p.estimate>["old"]) => ({
      gross_income: inr(r.gross), standard_deduction: inr(r.standardDeduction), hra_exempt: inr(r.hraExempt),
      home_loan_interest: inr(r.homeLoanInterest),
      // DEC-W30-1 · The part of it set against special-rate capital gains, which taxable_income does not show.
      home_loan_interest_set_against_gains: inr(r.homeLoanInterestAgainstGains),
      chapter_via_deductions: inr(r.chapterViA),
      // WEB-1 (25-11) · Both are taken off taxable income, as the Tax page's
      // card lists them; without them the lines above did not add up to it.
      employer_nps_80ccd2: inr(r.employerNps),
      interest_deduction: inr(r.interestDeduction), interest_deduction_section: r.interestSection,
      // ENGINE-P2 · The old regime's age table used: null under the new
      // regime, or under the old with no date of birth (the under-60 table).
      slab_age_band: r.ageBand,
      taxable_income: inr(r.taxable), tax_before_rebate: inr(r.taxBeforeRebate), rebate_87a: inr(r.rebate), marginal_relief_87a: inr(r.marginalRelief),
      tax_on_capital_gains: inr(r.specialRateTax), surcharge: inr(r.surcharge), cess: inr(r.cess),
      total_tax: inr(r.total), effective_rate_pct: r.effectiveRatePct,
    });
    return {
      ...base,
      gross_income: inr(p.gross),
      income_seen_in_ledger: inr(p.ledgerIncome),
      gross_income_source: p.gross === p.ledgerIncome ? "ledger or declaration (equal)" : "declaration",
      estimate: p.estimate
        ? {
            old_regime: regime(p.estimate.old),
            new_regime: regime(p.estimate.new),
            better_regime: p.estimate.better,
            saves: inr(p.estimate.saves),
          }
        : null,
      no_estimate_reason: p.estimate ? null : "No income or gains for this year yet — declare a gross income on the Tax page.",
      // TAXYEAR-1 · The sections as the Tax page labels them: the 1961 number, with the 2025 Act's beside it from TY 2026-27.
      section_labels: Object.fromEntries(
        (["80C", "80D", "80CCD(2)", "24(b)", "87A", "111A", "112", "112A"] as const).map((s) => [s, sectionLabel(fy, s)]),
      ),
      // TAXYEAR-2 · The page's one-line, estimate-only hint on the return form, or null.
      itr_form_hint: itrFormHint(fy, p.estimate, p.gains),
      capital_gains_tax: p.gains
        ? { special_rate_tax: inr(p.gains.specialRateTax), added_to_slab_income: inr(p.gains.addToSlabIncome), exemption_used: inr(p.gains.exemptionUsed) }
        : null,
      tax_paid: { tds: inr(p.paid.tds), advance: inr(p.paid.advance), self_assessment: inr(p.paid.selfAssessment) },
      balance_due: p.settlement
        ? { old_regime: inr(p.settlement.old.balance), new_regime: inr(p.settlement.new.balance), meaning: "positive is still to pay, negative a refund" }
        : null,
      advance_tax: p.advance.map((a) => ({
        label: a.label, due_date: a.date, cumulative_pct: a.cumulativePct, instalment: inr(a.instalmentAmount),
        paid_by_then: inr(a.paidByThen), short_by: inr(a.shortBy),
      })),
      // ENGINE-P3 · Why advance_tax is empty for a member 60 or over.
      advance_tax_note: p.advanceSeniorExempt
        ? `A resident senior citizen with no business income pays no advance tax (section ${p.advanceSeniorExempt}).`
        : null,
      // HARVEST-1 · The s112A exemption left in the year in progress, as the
      // Tax page's card shows it; null for any other year. WEB-1 · And null
      // with FEATURE_ASSETS off, as the page leaves the card out: it lists
      // holdings, units and prices, which that deployment does not offer.
      ltcg_harvest: p.harvest && assetsOn(opts)
        ? {
            exemption: inr(p.harvest.exemption), realised_112a: inr(p.harvest.realised), unused: inr(p.harvest.unused),
            days_left: p.harvest.daysLeft, year_ends: p.harvest.fyEnd,
            gains_not_placed: inr(p.harvest.unplaced),
            holdings: p.harvest.lines.map((l) => ({
              holding_id: l.holdingId, instrument_name: l.instrument, account_name: l.accountName,
              price: { per_unit: perUnit(l.price), as_of: l.priceAsOf, stale: l.priceStale },
              long_term_units: l.longTermUnits / UNIT_SCALE, long_term_gain: inr(l.longTermGain),
              short_term_units: l.shortTermUnits / UNIT_SCALE, next_long_term_on: l.nextLongTermOn,
              suggest_units: l.suggestUnits / UNIT_SCALE, suggest_gain: inr(l.suggestGain),
            })),
            // LOSSES-1 · The exemption after losses are set off, losses no gain absorbed, and holdings at a loss.
            realised_112a_after_set_off: inr(p.harvest.realisedAfterSetOff),
            losses_unabsorbed: inr(p.harvest.unabsorbed), tax_free_room: inr(p.harvest.room),
            taxable_short_term: inr(p.harvest.taxableShort), taxable_long_term: inr(p.harvest.taxableLong),
            holdings_at_a_loss: p.harvest.lossLines.map((l) => ({
              instrument_name: l.instrument, account_name: l.accountName,
              price: { per_unit: perUnit(l.price), as_of: l.priceAsOf, stale: l.priceStale },
              sell_units_fifo: l.units / UNIT_SCALE, short_term_loss: inr(l.shortTermLoss), long_term_loss: inr(l.longTermLoss),
            })),
            excluded: p.harvest.excluded.map((e) => ({ instrument_name: e.instrument, account_name: e.accountName, reason: e.reason })),
            caveat: "Arithmetic at the last stored prices, not advice. Units follow FIFO and stop before any short-term lot. " +
              "Exit loads, STT and brokerage are not included; capital losses are set off first; buying back is the person's choice.",
          }
        : null,
      // LOSSES-1 · How the year's capital losses were set off under the lower regime, and what carries forward.
      capital_losses: (() => {
        const e = p.estimate ? (p.estimate.better === "old" ? p.estimate.old : p.estimate.new) : null;
        const w = e?.lossSetOff ?? null;
        return {
          this_year: p.gains ? { short_term: inr(p.gains.currentLosses.stcl), long_term: inr(p.gains.currentLosses.ltcl) } : null,
          brought_forward: (p.lossesBroughtForward?.pools ?? []).map((x) => ({
            from_year: x.originFy, short_term: inr(x.stcl as Paise), long_term: inr(x.ltcl as Paise),
            entered_by_member: (p.lossesBroughtForward?.entered ?? []).some((m) => m.originFy === x.originFy),
          })),
          set_off: (w?.lines ?? []).map((l) => ({
            kind: l.kind === "stcl" ? "short-term" : "long-term", from_year: l.originFy, this_year: l.current,
            against: l.against, amount: inr(l.amount),
          })),
          carried_forward: (w?.carryForward ?? []).map((c) => ({
            from_year: c.originFy, short_term: inr(c.stcl as Paise), long_term: inr(c.ltcl as Paise), last_year_usable: c.originFy + 8,
          })),
        };
      })(),
      // TAX-5 · Interest under 234A/B/C (s423-425 from tax year 2026-27), on the lower regime's figure.
      interest: p.interest
        ? {
            s234c: inr(p.interest.s234c), s234b: inr(p.interest.s234b?.interest ?? (0 as Paise)),
            s234a: inr(p.interest.s234a?.interest ?? (0 as Paise)), total: inr(p.interest.total),
            worked_to: p.interest.until, filing_date_given: p.interest.untilFiling,
            section_labels: Object.fromEntries((["234A", "234B", "234C"] as const).map((x) => [x, sectionLabel(fy, x)])),
          }
        : null,
      // FORM121-1 · Likely TDS on the member's own deposit interest, by bank, and the Form 121 hint.
      deposit_tds: p.depositTds && on(opts, "deposits")
        ? {
            threshold: inr(p.depositTds.threshold), projected_tds: inr(p.depositTds.tds),
            banks: p.depositTds.payers.map((b) => ({
              bank: b.payer, nro: b.nro,
              // DEC-T31-16 · A company (NBFC) deducts over its own, lower line; its interest takes no 80TTA/80TTB.
              company: b.company, threshold: inr(b.threshold),
              interest: inr(b.interest), over_threshold: b.crosses, tds: inr(b.tds),
              deposits_with_form_121: b.deposits.filter((d) => d.form121).length, deposits: b.deposits.length,
            })),
          }
        : null,
      form_121_hint: on(opts, "deposits") ? (p.form121Hint ?? null) : null,
      // TAX-6 · The year's dates (tax years under the 2025 Act only).
      deadlines: (p.deadlines ?? []).map((d) => ({ date: d.date, what: d.what, section: d.section })),
      rates_verified_on: p.ratesVerifiedOn,
      caveat: "An estimate from what is recorded here, not a filing. Check with the department's own calculator.",
    };
  } catch (err) {
    if (err instanceof Missing || !(err instanceof Refusal)) throw err;
    return { ...base, refused: err.message };
  }
}

// ---------------------------------------------------------------------------
// Cashflow
// ---------------------------------------------------------------------------

export const CASHFLOW_DEFAULT_DAYS = 30;
export const CASHFLOW_MAX_DAYS = 366;

/**
 * What is due over the next `days`: scheduled bills and income, loan
 * instalments and card payments as the Schedules page projects them against
 * the viewer's cash in budget accounts, plus card statements, deposits maturing
 * and insurance premiums.
 */
export function aiCashflow(
  db: DB, viewerMemberId: string, args: { days?: number } = {}, opts: AnalysisOptions = {},
) {
  if (!on(opts, "schedules")) return disabled("Schedules and cashflow are");
  const asked = args.days ?? CASHFLOW_DEFAULT_DAYS;
  if (!Number.isInteger(asked) || asked < 1) throw new Refusal("days must be a whole number, 1 or more.");
  const days = Math.min(asked, CASHFLOW_MAX_DAYS);
  const today = todayIST();
  const end = addDays(today, days);
  const budgets = visibleBudgets(db, viewerMemberId);
  const schedules = listSchedules(db, { viewerMemberId });
  const projected = budgets.map((b) => ({ b, cashflow: projectCashflow(db, { days, budgetId: b.id, viewerMemberId }) }));
  const multi = on(opts, "multiCurrency");

  /*
   * FX2 · Each budget's projection stays in its own currency. When they are
   * not all in rupees, one more block adds them up in the base currency at
   * today's rate, naming the rates. A lowest point is not additive across
   * budgets, so it is not given there.
   */
  const acrossBudgets = () => {
    if (!multi || projected.every(({ b }) => (b.currency ?? CURRENCY) === CURRENCY)) return {};
    const toBase = new BaseConverter(db, { base: CURRENCY });
    let opening = 0, closing = 0, inflow = 0, outflow = 0;
    for (const { b, cashflow } of projected) {
      const code = b.currency ?? CURRENCY;
      const last = cashflow.days.at(-1)?.projectedBalance ?? cashflow.openingBalance;
      opening += toBase.convert(cashflow.openingBalance, code);
      closing += toBase.convert(last, code);
      inflow += toBase.convert(cashflow.days.flatMap((d) => d.inflows).reduce((t, x) => t + x.amount, 0), code);
      outflow += toBase.convert(cashflow.days.flatMap((d) => d.outflows).reduce((t, x) => t + x.amount, 0), code);
    }
    return {
      all_budgets: {
        currency: CURRENCY,
        opening_balance: inr(opening),
        projected_closing_balance: inr(closing),
        inflow_total: inr(inflow),
        outflow_total: inr(outflow),
        ...convertedNote(toBase),
      },
    };
  };

  return {
    currency: CURRENCY,
    from: today, to: end, days,
    // Per budget, as the Schedules page projects it: "will I make it to the
    // 30th" is a question about one budget's accounts (15).
    budgets: projected.map(({ b, cashflow }) => inBudgetCurrency(b, () => {
      const inScope = scheduleInScope(db, { budgetId: b.id, viewerMemberId });
      return {
        ...budgetRef(b),
        ...cashflowHeadline(cashflow),
        calendar: cashflow.days
          .filter((d) => d.inflows.length || d.outflows.length || d.maturing?.length)
          .map((d) => ({
            date: d.date,
            inflows: d.inflows.map((x) => ({ name: x.label, amount: inr(x.amount), confirmed: x.confirmed })),
            outflows: d.outflows.map((x) => ({ name: x.label, amount: inr(x.amount), confirmed: x.confirmed })),
            deposits_maturing: (d.maturing ?? []).map((m) => ({ account_id: m.accountId, name: m.label, amount: inr(m.amount) })),
            projected_balance: inr(d.projectedBalance),
          })),
        schedules_due: schedules
          .filter(inScope)
          .filter((s) => s.next_due && s.next_due <= end)
          .map((s) => ({
            schedule_id: s.id, name: s.name, next_due: s.next_due, amount: inr(s.amount),
            amount_is_estimate: s.amount_is_estimate === 1, recurrence: s.recurrence,
            detected: s.detected === 1, overdue: s.next_due! < today,
          })),
        card_dues: cardsDue(db, { month: monthOf(today), budgetId: b.id, viewerMemberId })
          .filter((c) => c.owed > 0 || (c.statement && c.statement.due >= today && c.statement.due <= end))
          .map((c) => ({
            account_id: c.accountId, name: c.name, last4: c.last4,
            owed_now: inr(c.owed), payment_envelope_holds: inr(c.funded), unfunded: inr(c.unfunded),
            statement: c.statement
              ? { amount: inr(c.statement.amount), statement_date: c.statement.date, due_date: c.statement.due, minimum_due: inr(c.statement.minimum) }
              : null,
            days_to_due: c.daysToDue,
            paid_since_statement: inr(c.paidSinceStatement),
          })),
        insurance_premiums: policiesDueBy(db, { viewerMemberId, until: end, budgetId: b.id })
          .map((p) => ({ policy_id: p.id, name: p.name, amount: inr(p.amount), due_date: p.nextDue })),
      };
    })),
    ...acrossBudgets(),
    deposit_maturities: listMaturities(db, { from: today, to: end, viewerMemberId }).map((m) => {
      const own = multi ? accountLedgers(db)(m.accountId) : CURRENCY;
      return own === CURRENCY
        ? { account_id: m.accountId, name: m.name, kind: m.kind, date: m.date, amount: inr(m.amount) }
        : withDisplayCurrency(own, () => ({
            account_id: m.accountId, name: m.name, kind: m.kind, date: m.date, currency: own, amount: inr(m.amount),
          }));
    }),
  };
}

/**
 * FORECAST-1 · The cash-flow forecast, per budget and per account, read-only.
 *
 * The Forecast screen's figures: each account's lowest point, when it first
 * goes below zero (or the floor asked for), and where it ends; the items the
 * app cannot tie to one account count in the total only. With `scenario_id`,
 * one of the member's saved what-ifs (or a shared one) is laid over the same
 * forecast and compared. Nothing here saves or changes a scenario.
 */
export function aiForecast(
  db: DB, viewerMemberId: string,
  args: { months?: number; floor?: number; scenario_id?: string; include_items?: boolean } = {},
  opts: AnalysisOptions = {},
) {
  if (!on(opts, "schedules")) return disabled("Schedules and the forecast are");
  const months = parseMonths(args.months ?? 3);
  if (args.floor !== undefined && (!Number.isFinite(args.floor) || args.floor < 0)) {
    throw new Refusal("floor is in rupees, 0 or more.");
  }
  const floor = Math.round((args.floor ?? 0) * 100);
  const today = todayIST();
  const advanceTax = on(opts, "tax") ? forecastAdvanceTax(db, viewerMemberId, today) : [];
  const scenario = args.scenario_id ? getScenario(db, args.scenario_id, viewerMemberId) : null;
  if (args.scenario_id && !scenario) throw new Refusal("There is no saved what-if with that id.");

  const account = (a: AccountForecast) => ({
    ...(a.accountId === "total" ? { name: "All accounts together" } : { account_id: a.accountId, name: a.name }),
    today: inr(a.opening), lowest: inr(a.lowest), lowest_on: a.lowestOn,
    below_zero_from: a.firstBelowZero, below_floor_from: floor > 0 ? a.firstBelowFloor : null,
    at_end: inr(a.closing),
  });
  const summary = (f: Forecast) => ({
    accounts: f.accounts.map(account),
    total: account(f.total),
    not_tied_to_an_account: { coming_in: inr(f.unplaced.inflow), going_out: inr(f.unplaced.outflow) },
    warnings: f.warnings,
  });

  return {
    currency: CURRENCY,
    from: today, months,
    floor: floor > 0 ? inr(floor) : null,
    budgets: visibleBudgets(db, viewerMemberId).map((b) => inBudgetCurrency(b, () => {
      const base = { months, floor, budgetId: b.id, viewerMemberId, advanceTax, today };
      const f = projectForecast(db, base);
      const w = scenario && scenario.changes.length > 0 ? projectForecast(db, { ...base, changes: scenario.changes }) : null;
      return {
        ...budgetRef(b),
        to: f.to,
        ...summary(f),
        ...(args.include_items
          ? {
              items: f.items.map((i) => ({
                date: i.date, name: i.label, amount: inr(i.amount), kind: i.source.kind,
                account_id: i.accountId, confirmed: i.confirmed,
              })),
            }
          : {}),
        deposits_maturing: f.maturing.map((m) => ({ account_id: m.accountId, name: m.label, date: m.date, amount: inr(m.amount) })),
        ...(w
          ? {
              with_scenario: {
                ...summary(w),
                change_at_end: compareForecasts(f, w).rows.map((r) => ({
                  ...(r.accountId === "total" ? { name: "All accounts together" } : { account_id: r.accountId, name: r.name }),
                  lowest_change: inr(r.lowestChange), end_change: inr(r.closingChange),
                })),
              },
            }
          : {}),
      };
    })),
    saved_scenarios: listScenarios(db, viewerMemberId).map((s) => ({
      scenario_id: s.id, name: s.name, shared: s.visibility === "household", changes: s.changes.length,
    })),
    ...(scenario ? { scenario: { scenario_id: scenario.id, name: scenario.name } } : {}),
  };
}

// ---------------------------------------------------------------------------
// FAMILY-1 · The family handbook
// ---------------------------------------------------------------------------

/**
 * A nominee is somebody outside the app, often not a member, and the AI has no
 * need of their name to say that one is missing. Initials are enough to tell
 * "the same person on every account" from "a different one here".
 */
export function maskPersonName(name: string | null): string | null {
  if (!name) return null;
  return name.split(/\s+/).filter(Boolean).map((w) => `${w[0]!.toUpperCase()}•••`).join(" ");
}

/**
 * What the family handbook lists, as the member sees it, masked: nominees as
 * initials, and only whether the papers' whereabouts and a contact are
 * recorded, never what they say. Where a locker key is kept is the one thing
 * here worth more to a stranger than to an assistant.
 */
export function aiHandbook(db: DB, viewerMemberId: string, _args: Record<string, never> = {}, opts: AnalysisOptions = {}) {
  // OPS (td 06-12 b) · With the insurance module off the policies are left
  // out, as on the /handbook page and as the insurance tool is.
  const book = buildHandbook(db, viewerMemberId, todayIST(), { policies: on(opts, "insurance") });
  return {
    currency: CURRENCY,
    as_of: book.asOf,
    missing_nominees: book.missingNominees,
    missing_papers: book.missingPapers,
    sections: book.sections.map((s) => ({
      section: s.id,
      title: s.title,
      entries: s.entries.map((e) => ({
        kind: e.entity === "account" ? "account" : "insurance_policy",
        id: e.id,
        name: e.name,
        type: e.kind,
        institution: e.institution,
        holder_name: e.holderName,
        private: e.private,
        value: e.value === null ? null : inr(e.value),
        value_is: e.valueLabel,
        nominee_initials: maskPersonName(e.nominee),
        needs_nominee: e.needsNominee,
        papers_location_recorded: !!e.papersKept,
        contact_recorded: !!e.contact,
        holdings: e.holdings.map((h) => ({
          holding_id: h.id, name: h.name, value: inr(h.value),
          nominee_initials: maskPersonName(h.effectiveNominee),
        })),
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Insurance, goals, FIRE
// ---------------------------------------------------------------------------

/** Every policy the viewer can see: premium, cover, next due, who holds it. */
export function aiInsurance(db: DB, viewerMemberId: string, _args: Record<string, never> = {}, opts: AnalysisOptions = {}) {
  if (!on(opts, "insurance")) return disabled("Insurance is");
  const names = memberNames(db);
  const hidden = memberScope(db, viewerMemberId).categories;
  const envelopes = new Map(
    listCategories(db, { includeHidden: true, viewerMemberId })
      .filter((c) => !hidden.has(c.id)).map((c) => [c.id, c.name]),
  );
  const today = todayIST();
  const policies = listPolicies(db, { viewerMemberId }).map((p) => ({
    policy_id: p.id,
    insurer: p.insurer,
    kind: p.kind,
    kind_label: KIND_LABELS[p.kind] ?? p.kind,
    policy_last4: p.policy_last4,
    sum_assured: inr(p.sum_assured),
    premium: inr(p.premium),
    frequency: p.frequency,
    frequency_label: FREQUENCY_LABELS[p.frequency] ?? p.frequency,
    next_due: p.next_due,
    start_date: p.start_date,
    end_date: p.end_date,
    covered: p.covered,
    // Initials only, as in the family handbook (maskPersonName): the AI needs
    // to know a nominee is recorded, not who it is.
    nominee: maskPersonName(p.nominee),
    tax_group: p.tax_group,
    tax_group_label: TAX_GROUP_LABELS[p.tax_group] ?? p.tax_group,
    status: p.status,
    current: isCurrent(p, today),
    holder_name: p.holder_member_id ? names.get(p.holder_member_id) ?? null : null,
    visibility: p.visibility,
    // The envelope it is paid from, only when the viewer may see that envelope.
    envelope_id: p.category_id && envelopes.has(p.category_id) ? p.category_id : null,
    envelope_name: p.category_id ? envelopes.get(p.category_id) ?? null : null,
  }));
  return { currency: CURRENCY, as_of: today, policies };
}

/** Each goal in the viewer's budgets: target, saved, what it takes per month. */
export function aiGoals(db: DB, viewerMemberId: string, _args: Record<string, never> = {}, opts: AnalysisOptions = {}) {
  if (!on(opts, "goals")) return disabled("Goals are");
  const hidden = memberScope(db, viewerMemberId).categories;
  const goals = visibleBudgets(db, viewerMemberId).flatMap((b) => {
    const view = buildBudgetView(db, undefined, b.id, viewerMemberId);
    const balances = new Map(
      visibleCategories(view, hidden).map((c) => [c.id, { name: c.name, balance: c.state.balance, opening: c.state.opening }]),
    );
    return goalProgress(db, balances, todayIST(), [b.id]).map((g) => ({
      goal_id: g.goal.id,
      name: g.goal.name,
      ...budgetRef(b),
      target: inr(g.goal.target_amount),
      target_date: g.goal.target_date,
      saved: inr(g.saved),
      remaining: inr(g.remaining),
      percent: round(g.percent, 1),
      required_monthly: inr(g.requiredMonthly),
      months_remaining: g.monthsRemaining,
      monthly_from: g.monthlyFrom,
      still_this_month: inr(g.stillThisMonth),
      reached: g.reached,
      completed_on: isoDay(g.goal.completed_at),
      envelopes: g.categories.map((c) => ({ category_id: c.id, name: c.name, available: inr(c.balance) })),
      reading: g.reading,
    }));
  });
  return { currency: CURRENCY, as_of: todayIST(), goals };
}

/** The FIRE page at its default assumptions: corpus, FIRE number, years to go. */
export function aiFire(db: DB, viewerMemberId: string, _args: Record<string, never> = {}, opts: AnalysisOptions = {}) {
  if (!assetsOn(opts)) return DISABLED_ASSETS;
  const f = fireProjection(db, { viewerMemberId, scope: "household" });
  const ready = f.estimateReady;
  const lines = (list: { label: string; accountId: string; value: number; subtype: string }[]) =>
    list.map((l) => ({ name: l.label, account_id: l.accountId, type: l.subtype, value: inr(l.value) }));
  return {
    currency: CURRENCY,
    enabled: true as const,
    as_of: f.asOf,
    window_days: f.windowDays,
    window_is_short: f.windowIsShort,
    // UI-12 · Under 30 days of history the annualised figures and the target
    // are not given, as on the page: a few days times 182 is not a year.
    history_days: f.historyDays,
    estimate_ready: f.estimateReady,
    estimate_appears_on: f.estimateReady ? null : f.estimateReadyOn,
    estimate_based_on: f.basedOn,
    annual_expenses: ready ? inr(f.annualExpenses) : null,
    annual_income: ready ? inr(f.annualIncome) : null,
    annual_savings: ready ? inr(f.annualSavings) : null,
    savings_rate_pct: ready ? round(f.savingsRatePct, 1) : null,
    corpus: inr(f.corpus),
    drawable_now: inr(f.drawableNow),
    locked_until_retirement: inr(f.lockedUntilRetirement),
    excluded: inr(f.excluded),
    fire_number: ready ? inr(f.fireNumber) : null,
    fire_number_at_4_pct: ready ? inr(f.fireNumberAtFourPercent) : null,
    progress_pct: ready ? round(f.progressPct, 1) : null,
    shortfall: ready ? inr(f.shortfall) : null,
    years_to_fire: ready ? round(f.yearsToFire, 1) : null,
    fire_month: ready ? f.fireMonth : null,
    assumptions: {
      withdrawal_rate_pct: f.assumptions.withdrawalRateBp / 100,
      real_return_pct: f.assumptions.realReturnBp / 100,
      inflation_pct_for_nps_exit_rule: f.assumptions.inflationBp / 100,
      include_locked: f.assumptions.includeLocked,
    },
    // ENGINE-P3 (td 06-12) · Currencies with no stored rate, counted one for one.
    counted_at_one: f.countedAtOne,
    drawable_lines: lines(f.drawableLines),
    locked_lines: lines(f.lockedLines),
    excluded_lines: lines(f.excludedLines),
  };
}

// ---------------------------------------------------------------------------
// Explain
// ---------------------------------------------------------------------------

/**
 * Why a figure is what it is: Ready to Assign broken into its parts (for each
 * of the viewer's budgets), or one envelope's month and every change to it.
 */
export function aiExplain(
  db: DB, viewerMemberId: string,
  args: { what: "ready_to_assign" | "category"; category_id?: string; month?: string },
  _opts: AnalysisOptions = {},
) {
  const month = requireMonth(args?.month, db);
  if (args?.what === "ready_to_assign") {
    return {
      currency: CURRENCY,
      what: "ready_to_assign" as const,
      month,
      meaning: "Every rupee in a budget account that hasn't been given a job yet.",
      budgets: visibleBudgets(db, viewerMemberId).map((b) => {
        // BUDGET-2 · The figure being explained is one budget's; so is the answer.
        const r = buildBudgetView(db, month, b.id, viewerMemberId).monthState.rtaBreakdown;
        return {
          ...budgetRef(b),
          ready_to_assign: inr(r.total),
          income_received_to_date: inr(r.incomeToDate),
          less_assigned_this_month_and_earlier: inr(-r.assignedThisMonthAndEarlier),
          less_assigned_in_future_months: inr(-r.assignedInFutureMonths),
          less_held_for_next_month: inr(-r.heldForNextMonth),
          less_cash_overspending_carried_in: inr(-r.cashOverspendCarried),
          committed_to_this_budget_this_month: inr(r.committedToMe),
        };
      }),
    };
  }
  if (args?.what !== "category") throw new Refusal(`"what" is ready_to_assign or category.`);
  if (!args.category_id) throw new Refusal("Give the category_id to explain.");

  // BUDGET-2 · Computed in the envelope's own budget, which the viewer must see.
  const own = listCategories(db, { includeHidden: true, viewerMemberId }).find((c) => c.id === args.category_id);
  if (!own || memberScope(db, viewerMemberId).categories.has(own.id)) throw new Missing("That envelope does not exist.");
  const budgetId = own.budget_id ?? visibleBudgets(db, viewerMemberId).find((b) => b.kind === "household")!.id;
  const view = buildBudgetView(db, month, budgetId, viewerMemberId);
  const category = view.categories.get(own.id);
  if (!category) throw new Missing("That envelope does not exist.");

  // The envelope's own transactions this month, split lines included, on
  // accounts and envelopes the viewer may see — as /explain/category does.
  const hidden = hiddenTransactionSql("t", viewerMemberId);
  const transactionIds = queryAll<{ id: string }>(
    db,
    `SELECT t.id FROM transactions t
      WHERE t.deleted_at IS NULL AND t.date >= ? AND t.date < ?
        AND (t.category_id = ?
             OR EXISTS (SELECT 1 FROM transaction_splits s
                         WHERE s.transaction_id = t.id AND s.category_id = ?))
        AND NOT ${hidden.sql}`,
    `${month}-01`, `${addMonths(month, 1)}-01`, category.id, category.id, ...hidden.params,
  ).map((r) => r.id);
  const names = memberNames(db);
  const nameOf = (id: string | null) => (id ? names.get(id) ?? "a former member" : "the app");
  const events = [
    ...historyFor(db, "assignment", `${month}:${category.id}`),
    ...transactionIds.flatMap((id) => historyFor(db, "transaction", id)),
  ].sort((a, b) => a.seq - b.seq);

  return {
    currency: CURRENCY,
    what: "category" as const,
    month,
    category_id: category.id,
    name: category.name,
    budget_id: budgetId,
    opening: inr(category.state.opening),
    assigned: inr(category.state.assigned),
    activity: inr(category.state.activity),
    available: inr(category.state.balance),
    state: category.stateLabel,
    changes: events.map((e) => {
      const line = explainLineFor(e, nameOf);
      return { date: isoDay(e.at), who: line.who, what: line.what };
    }),
  };
}

// ---------------------------------------------------------------------------
// Snapshot
// ---------------------------------------------------------------------------

export const SNAPSHOT_DEFAULT_MONTHS = 12;
export const SNAPSHOT_MAX_MONTHS = 36;
const TOP_PAYEES = 20;
/**
 * Months more than a year back carry fewer payees, so a 36-month snapshot
 * stays small enough to paste; the recent year keeps the full list.
 */
const TOP_PAYEES_OLDER = 10;
const FULL_PAYEE_MONTHS = 12;

/**
 * Everything above in one document, for pasting into a chat or loading into a
 * spreadsheet. Not the transaction list — a year of it is megabytes — but
 * spending by envelope and the top payees for each month instead, which is
 * what most questions about a register come down to.
 */
export function aiSnapshot(
  db: DB, viewerMemberId: string, args: { months?: number } = {}, opts: AnalysisOptions = {},
) {
  const months = args.months ?? SNAPSHOT_DEFAULT_MONTHS;
  if (!Number.isInteger(months) || months < 1 || months > SNAPSHOT_MAX_MONTHS) {
    throw new Refusal(`months is a whole number from 1 to ${SNAPSHOT_MAX_MONTHS}.`);
  }
  const member = getMember(db, viewerMemberId);
  if (!member) throw new Missing("That member does not exist.");

  const today = todayIST();
  const current = monthOf(today);
  const monthList: MonthKey[] = [];
  for (let i = months; i >= 0; i--) monthList.push(addMonths(current, -i));
  // A month before the household's first is not refused; it is just empty.
  const inReach = monthList.filter((m) => monthInReach(db, m));

  const hidden = memberScope(db, viewerMemberId).categories;
  const budgets = visibleBudgets(db, viewerMemberId);

  // One query for the whole window; months, envelopes and payees are buckets of it.
  const from = `${monthList[0]!}-01`;
  const outRows = queryTransactions(db, { from, to: today, direction: "out", viewerMemberId });
  const byMonth = new Map<MonthKey, QueryRow[]>();
  for (const r of outRows) {
    const m = monthOf(r.date);
    const list = byMonth.get(m);
    if (list) list.push(r); else byMonth.set(m, [r]);
  }
  // REPORTS-3 · Reports' "Out" for each month, beside the gross figure.
  const netByMonth = new Map(envelopeSpendByMonth(db, from, today, undefined, viewerMemberId)
    .map((p) => [p.month, p.spent]));
  const olderThan = addMonths(current, -FULL_PAYEE_MONTHS);
  const spendingByMonth = monthList.map((m) => {
    const rows = byMonth.get(m) ?? [];
    const cat = groupTotals(rows, "category")
      .map((g) => ({ category_id: g.key === "none" ? null : g.key, name: g.label, spent: inr(Math.abs(g.total)) }))
      .filter((g) => (g.spent ?? 0) > 0)
      .sort((a, b) => (b.spent ?? 0) - (a.spent ?? 0));
    const payees = groupTotals(rows, "payee")
      .map((g) => ({ name: g.label, spent: inr(Math.abs(g.total)), count: g.count }))
      .filter((g) => (g.spent ?? 0) > 0)
      .sort((a, b) => (b.spent ?? 0) - (a.spent ?? 0))
      .slice(0, m < olderThan ? TOP_PAYEES_OLDER : TOP_PAYEES);
    return {
      month: m,
      partial: m === current,
      total_spent: inr(rows.reduce((s, r) => s - r.amount, 0)),
      net_spent: inr(netByMonth.get(m) ?? 0),
      by_category: cat,
      top_payees: payees,
    };
  });

  const sectionOf = <T>(fn: () => T): T | { error: string } => {
    try {
      return fn();
    } catch (err) {
      // One section's refusal (a year with no tax rates, say) should not lose
      // the rest of the document. A real fault still throws.
      if (err instanceof Refusal) return { error: err.message };
      throw err;
    }
  };

  return {
    currency: CURRENCY,
    generated_at: nowIST(),
    as_of: today,
    member_name: member.name,
    months_covered: { from: monthList[0], to: current, count: monthList.length },
    about: "Pathayam analysis snapshot: read-only figures as this member sees them on screen. " +
      "Amounts are rupees; negative activity is spending. Other members' private accounts, loans, " +
      "policies and personal budgets are not included anywhere, totals included.",
    overview: sectionOf(() => aiOverview(db, viewerMemberId, {}, opts)),
    accounts: sectionOf(() => aiAccounts(db, viewerMemberId, {}, opts).accounts),
    budget_current_month: sectionOf(() => aiBudgetMonth(db, viewerMemberId, { month: current }, opts).budgets),
    budget_by_month: sectionOf(() => budgets.map((b) => {
      /*
       * td-12-01 P-C · Each budget folded once, through the latest month asked
       * for, and every month read from that one result. Folding the whole
       * history again for each of 13 (or 37) months held the server for
       * seconds on a large household, every other request waiting behind it.
       */
      const computed = inReach.length > 0 ? computeBudgetThrough(db, inReach[inReach.length - 1]!, b.id) : undefined;
      return {
        ...budgetRef(b),
        months: inReach.map((m) => {
          const { budget_id: _i, budget_name: _n, budget_kind: _k, ...rest } =
            budgetMonth(db, viewerMemberId, b, m, hidden, false, computed);
          return rest;
        }),
      };
    })),
    spending_by_month: spendingByMonth,
    loans: sectionOf(() => aiLoans(db, viewerMemberId, {}, opts)),
    portfolio: sectionOf(() => aiPortfolio(db, viewerMemberId, {}, opts)),
    net_worth: sectionOf(() => aiNetWorth(db, viewerMemberId, {}, opts)),
    cashflow_30_days: sectionOf(() => aiCashflow(db, viewerMemberId, { days: 30 }, opts)),
    goals: sectionOf(() => { const g = aiGoals(db, viewerMemberId, {}, opts); return "goals" in g ? g.goals : g; }),
    insurance: sectionOf(() => { const p = aiInsurance(db, viewerMemberId, {}, opts); return "policies" in p ? p.policies : p; }),
    /*
     * FAMILY-1 · Only what is missing: the values are under accounts, net
     * worth and insurance already, and the whole book (with each holding) is
     * the family_handbook tool. Carrying it all here took a 36-month snapshot
     * past what pastes into a chat.
     */
    family_handbook: sectionOf(() => {
      const h = aiHandbook(db, viewerMemberId, {}, opts);
      return {
        as_of: h.as_of,
        missing_nominees: h.missing_nominees,
        missing_papers: h.missing_papers,
        gaps: h.sections.flatMap((s) => s.entries
          .filter((e) => e.needs_nominee || !e.papers_location_recorded || !e.contact_recorded)
          .map((e) => ({
            section: s.section, kind: e.kind, id: e.id, name: e.name,
            needs_nominee: e.needs_nominee,
            papers_location_recorded: e.papers_location_recorded,
            contact_recorded: e.contact_recorded,
          }))),
        full_book: "The family_handbook tool.",
      };
    }),
    tax_estimate_current_fy: sectionOf(() => aiTaxEstimate(db, viewerMemberId, {}, opts)),
  };
}
