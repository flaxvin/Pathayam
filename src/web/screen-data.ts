/**
 * The figures behind a handful of screens, without the screen.
 *
 * These were computed inline in their route handlers, which was fine while a
 * page was the only thing that read them. The analysis layer (`src/ai/`) and
 * its snapshot export read the same figures for somebody who is not looking at
 * a page, and a second copy of the arithmetic is the copy that drifts — the
 * Overview's net-worth headline once disagreed with the page behind it by
 * exactly the private money it should not have counted. So the route and the
 * analysis both call these, and the rules are identical by construction.
 *
 * Moved verbatim from `app.ts`: each takes, as arguments, what its route read
 * from the request, and nothing else changed.
 */

import { foreignIncomeForYear } from "../domain/equity-comp.ts";
import { residenceFor, getResidencyProfile } from "../domain/residency.ts";
import { taggedInterest } from "../domain/nri-accounts.ts";
import { pfTaxableInterestFor, uansNeedingMerger } from "../domain/epf.ts";
import type { DB } from "../db/db.ts";
import { queryAll, queryOne } from "../db/db.ts";
import type { Paise } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import {
  todayIST, fiscalYearOf, addDays, addMonths, monthOf, lastDayOfMonth, daysBetween, statementPeriodOf,
  type MonthKey, type IsoDate,
} from "../core/dates.ts";
import { convertMinor, exponentOf, isCurrency, type CurrencyCode } from "../core/currency.ts";
import { listMembers } from "../auth/sessions.ts";
import {
  listAccounts, paymentCategoryFor, lastCardStatement, creditedSinceStatement, nextDueByDay, hiddenAccountIds,
  cycleChangesFor,
  DERIVED_VALUE_SUBTYPES, type HolderScope,
} from "../domain/accounts.ts";
import { listCategories } from "../domain/budget.ts";
import { listLoans, projectLoan } from "../domain/loans.ts";
import {
  listHoldings, viewHolding, standingValuation, listAssetAccounts, listValuableAccounts,
  valuationInBase,
} from "../domain/assets.ts";
import { getDepositTerms, listMaturities } from "../domain/deposits.ts";
import { netWorthStatement, netWorthHistory } from "../domain/networth.ts";
import { listSchedules, projectCashflow, describeCashflow, cycleSplit, overdueCardStatements } from "../domain/schedules.ts";
// MONEY-62 · cycleSplit lives with the cashflow projection, which now uses it too.
export { cycleSplit };
import { policiesDueBy, policyTaxSuggestion, applyPolicySuggestion } from "../domain/insurance.ts";
import { aisSummary, applyAisSuggestion, aisIncomeSplit, seniorInYear, ageBandInYear } from "../domain/ais.ts";
import { getIdentity } from "../import/identity.ts";
import { envelopeSpendByMonth } from "../domain/reports.ts";
import { spendingInsights } from "../domain/insights.ts";
import { cameWithTheCard, cardPaymentsSinceOpening, interestFreeNote } from "../domain/card-shortfall.ts";
import {
  staleRatesWarning, assertKnownYear, RATES_VERIFIED_ON, RATES_SOURCE, RULES, ADVANCE_TAX_RULES,
  estimateTax, advanceTaxSchedule, getDeclaration, hasDeclaration,
  incomeInFinancialYear, incomeByAccountInFinancialYear, settle, taxPaid, listTaxPayments,
  type AdvanceInstalment,
} from "../domain/tax.ts";
import { homeLoanInterestFor } from "../domain/home-loan-interest.ts";
import { capitalGainsTaxFor, type GainsTax } from "../domain/capital-gains-tax.ts";
import { ltcgHarvestHint, type HarvestHint } from "../domain/ltcg-harvest.ts";
import { broughtForwardFor } from "../domain/tax-losses-store.ts";
import { taxInterest, taxYearDeadlines } from "../domain/tax-interest.ts";
import { projectedDepositTds, form121Hint, jointDepositsLeftOut } from "../domain/deposit-tds.ts";
import { accountBalances, creditOutstanding } from "../engine/repository.ts";
import { fxPosition } from "../domain/revalue.ts";
import { rateOn } from "../domain/fx.ts";
import { cardFunding } from "../engine/engine.ts";
import { xirr, heldSince, oldEnoughForXirr } from "../portfolio/holdings.ts";
import { buildBudgetView } from "./viewmodel.ts";
import type { AccountRow } from "./pages/accounts.ts";
import type { CardDue } from "./pages/cards.ts";
import type { PortfolioRow } from "./pages/portfolio.ts";
import type { renderOverview } from "./pages/overview.ts";
import type { TaxPageProps } from "./pages/tax.ts";
import { advanceTaxStillDue, type AdvanceTaxDue } from "../domain/forecast.ts";

/**
 * What an account is actually worth, when that is not its transaction balance.
 *
 * A loan's balance is whatever has been posted to the account, which is usually
 * nothing — the debt lives in its amortisation schedule. A demat account is the
 * same: the holdings carry the value. So a list of accounts showed "₹0" against
 * eighteen lakh of debt, next to a button offering to add a transaction that
 * would then appear on no screen.
 *
 * Returns null for accounts worth exactly what their transactions say, which is
 * most of them.
 */
export function derivedWorth(
  db: DB, account: { id: string; subtype: string },
  viewerMemberId: string | null,
): { value: Paise; label: string; href: string } | null {
  if (!DERIVED_VALUE_SUBTYPES.has(account.subtype)) return null;

  if (account.subtype === "loan" || account.subtype === "emi") {
    // Scoped, though the account itself is already one this viewer can see —
    // an unscoped read here would still be a read of the whole household.
    const loan = listLoans(db, { viewerMemberId }).find((l) => l.account_id === account.id);
    const projection = loan ? projectLoan(db, loan.id) : null;
    return {
      value: (projection ? -projection.outstanding : 0) as Paise,
      label: "Open the loan",
      href: loan ? `/loans/${loan.id}` : "/loans",
    };
  }

  if (account.subtype === "family-loan") {
    return { value: 0 as Paise, label: "Open lending", href: "/family" };
  }

  if (account.subtype === "investment") {
    const total = listHoldings(db, account.id).reduce((sum, h) => {
      const view = viewHolding(db, h.id);
      return sum + (view?.marketValue ?? 0);
    }, 0);
    return { value: total as Paise, label: "Open the portfolio", href: "/portfolio" };
  }

  const valuation = standingValuation(db, account.id);
  return {
    value: (valuation?.value ?? 0) as Paise,
    label: "Open the portfolio",
    href: "/portfolio",
  };
}

/**
 * UI-40 · A foreign asset's or deposit's value in its own currency, and its
 * rupee figure beside it.
 *
 * The screens formatted the stored figure with formatPaise, so a flat valued
 * at $2,00,000 read "₹2,00,000" on the accounts list and on its revalue, add
 * and sell screens, with no rupee figure anywhere but the portfolio. A hand
 * valuation is kept in hundredths of the asset's currency and a value worked
 * out from a deposit's terms in its own minor units (valuationInBase), so
 * both are put into minor units here before formatIn. `base` is null when no
 * rate is stored: the screen says so rather than showing an unconverted
 * figure as rupees.
 */
export interface ForeignAssetValue {
  currency: CurrencyCode;
  /** In the asset's own minor units. */
  native: number;
  baseCurrency: CurrencyCode;
  base: Paise | null;
  asOf: IsoDate;
}

export function foreignAssetValue(
  db: DB, account: { id: string; currency: string }, baseCurrency: string = "INR",
): ForeignAssetValue | null {
  if (account.currency === baseCurrency || !isCurrency(account.currency) || !isCurrency(baseCurrency)) return null;
  const standing = standingValuation(db, account.id);
  if (!standing) return null;
  const inBase = valuationInBase(db, account, todayIST(), baseCurrency);
  const native = standing.source === "terms"
    ? standing.value
    : Math.round((standing.value * 10 ** exponentOf(account.currency)) / 100);
  return {
    currency: account.currency, native, baseCurrency,
    base: inBase?.fx ? inBase.value : null, asOf: standing.asOf,
  };
}

/**
 * UI-90 · A tracking account kept in another currency and worth what its
 * register adds up to (a savings account abroad): that balance in its own
 * currency, and in rupees at today's rate, as net worth counts it. It has no
 * valuation, so `foreignAssetValue` gave it nothing and its balance was printed
 * with the rupee sign: SGD 42,609.05 read "₹42,609.05" on Accounts and on its
 * own page while net worth counted ₹30,63,207.21.
 */
export function foreignRegisterValue(
  db: DB, account: { id: string; kind: string; subtype: string; currency: string }, balance: number,
  baseCurrency: string = "INR",
): ForeignAssetValue | null {
  if (account.kind !== "tracking" || DERIVED_VALUE_SUBTYPES.has(account.subtype)) return null;
  if (account.currency === baseCurrency || !isCurrency(account.currency) || !isCurrency(baseCurrency)) return null;
  if (standingValuation(db, account.id)) return null;
  const today = todayIST();
  const quote = rateOn(db, account.currency, baseCurrency, today);
  return {
    currency: account.currency, native: balance, baseCurrency,
    base: quote ? convertMinor(balance, account.currency, baseCurrency, quote.rate) as Paise : null,
    asOf: today,
  };
}

/**
 * S2 · The rows of the accounts list: the accounts of one budget, plus the
 * tracking accounts, which fund no budget and so belong to the household's
 * picture whichever one is selected (FW1).
 */
export function accountRows(
  db: DB,
  opts: { budgetId: string; viewerMemberId: string | null; includeClosed?: boolean },
): AccountRow[] {
  const { budgetId: scope, viewerMemberId } = opts;
  const balances = accountBalances(db);
  const outstanding = creditOutstanding(db);
  const view = buildBudgetView(db, undefined, scope, viewerMemberId);

  const memberNames = new Map(listMembers(db).map((m) => [m.id, m.name]));
  return listAccounts(db, { viewerMemberId, includeClosed: opts.includeClosed })
    .filter((account) => account.kind === "tracking" || account.budget_id === scope)
    .map((account) => {
      const recon = queryOne<{ as_of: string; broken_at: string | null }>(
        db,
        `SELECT as_of, broken_at FROM reconciliations WHERE account_id = ? ORDER BY as_of DESC LIMIT 1`,
        account.id,
      );
      const paymentCategory = account.kind === "credit" ? paymentCategoryFor(db, account.id) : null;
      const funded = paymentCategory ? view.categories.get(paymentCategory.id)?.state.balance ?? 0 : 0;

      return {
        account,
        holderName: account.holder_member_id ? memberNames.get(account.holder_member_id) ?? null : null,
        balances: balances.get(account.id)!,
        derived: derivedWorth(db, account, viewerMemberId),
        // FX · A foreign account shows the bank's figure, with the budget's beside it.
        fx: fxPosition(db, account),
        // UI-40 · A foreign asset or deposit: its own currency, and rupees beside it.
        foreignValue: (getDepositTerms(db, account.id)
          || (DERIVED_VALUE_SUBTYPES.has(account.subtype)
            && !["loan", "emi", "family-loan", "investment"].includes(account.subtype)))
          ? foreignAssetValue(db, account)
          : foreignRegisterValue(db, account, balances.get(account.id)?.working ?? 0),
        // DEPOSITS · A deposit with terms is worth what they say, as on net worth.
        deposit: getDepositTerms(db, account.id)
          ? (() => {
              const v = standingValuation(db, account.id);
              return v ? { value: v.value, source: v.source } : null;
            })()
          : null,
        unclearedCount:
          queryOne<{ n: number }>(
            db,
            `SELECT COUNT(*) AS n FROM transactions WHERE account_id = ? AND cleared = 0 AND deleted_at IS NULL`,
            account.id,
          )?.n ?? 0,
        lastReconciled: recon?.as_of ?? null,
        checkpointBroken: Boolean(recon?.broken_at),
        funding:
          account.kind === "credit"
            ? cardFunding(
                account.id,
                outstanding.get(account.id) ?? 0,
                funded,
                view.monthState.unfundedByAccount[account.id] ?? 0,
              )
            : null,
        // S15 · A recent running-balance series for an inline sparkline. Walk
        // the last few dozen transactions back from the current balance.
        balanceSeries: (() => {
          const recent = queryAll<{ amount: number }>(
            db,
            `SELECT amount FROM transactions WHERE account_id = ? AND deleted_at IS NULL
              ORDER BY date DESC, created_at DESC LIMIT 24`,
            account.id,
          );
          if (recent.length < 2) return undefined;
          let bal = balances.get(account.id)!.working;
          const series = [bal];
          for (const t of recent) { bal -= t.amount; series.push(bal); }
          return series.reverse();
        })(),
      };
    });
}

/**
 * 15 §3A.5 · The cards of one budget and what each owes, soonest due first.
 * A card's debt, and the envelope funding it, belong to the budget that owns
 * the account.
 */
export function cardsDue(
  db: DB, opts: { month: MonthKey; budgetId: string; viewerMemberId: string | null },
): CardDue[] {
  const { month, budgetId: scope, viewerMemberId } = opts;
  const view = buildBudgetView(db, month, scope, viewerMemberId);
  // WEBUX-2 · The envelope is the viewed month's, so the debt it is weighed
  // against is too; what the card owes, beside its statement, is today's.
  const outstanding = creditOutstanding(db, month);
  const owedNow = month < monthOf(todayIST()) ? creditOutstanding(db) : outstanding;
  const today = todayIST();
  const paidSinceOpening = cardPaymentsSinceOpening(db, lastDayOfMonth(month));

  return listAccounts(db, { viewerMemberId })
    .filter((a) => a.kind === "credit" && a.budget_id === scope)
    .map((account) => {
      const payment = [...view.categories.values()]
        .find((c) => c.paymentAccountId === account.id) ?? null;
      const funded = payment?.state.balance ?? 0;
      const funding = cardFunding(
        account.id,
        outstanding.get(account.id) ?? 0,
        funded,
        view.monthState.unfundedByAccount[account.id] ?? 0,
        account.opening_balance,
        paidSinceOpening.get(account.id) ?? 0,
      );
      const statement = lastCardStatement(db, account.id);
      const owed = Math.max(0, -(owedNow.get(account.id) ?? 0)) as Paise;
      // UI-9 · With no statement, the due day stored on the card, as the
      // cashflow projection already pays it.
      let dueByDay = !statement && owed > 0 && account.due_day ? nextDueByDay(account.due_day, today) : null;
      // UI-10 · With no statement but a billing cycle, what is due on that day
      // is only what was spent up to the last statement date.
      const byCycle = !statement && owed > 0 && account.due_day && account.statement_day
        ? cycleSplit(db, account.id, owed, account.statement_day, account.due_day, today)
        : null;
      if (byCycle) dueByDay = byCycle.billed > 0 ? byCycle.billedDue : byCycle.nextDue;
      const paidSinceStatement = statement
        ? creditedSinceStatement(db, account.id, statement.statement_date)
        : (0 as Paise);

      return {
        accountId: account.id,
        name: account.nickname || account.name,
        last4: account.last4,
        startingDebtNote: cameWithTheCard(funding),
        owed,
        credit: Math.max(0, owedNow.get(account.id) ?? 0) as Paise,
        funded,
        setAside: funding.setAside,
        unfunded: funding.unfunded,
        statement: statement
          ? {
              amount: statement.amount, date: statement.statement_date,
              due: statement.due_date, minimum: statement.minimum_due,
            }
          : null,
        dueByDay,
        byCycle,
        daysToDue: statement ? daysBetween(today, statement.due_date)
          : dueByDay ? daysBetween(today, dueByDay) : null,
        paidSinceStatement,
        paymentCategoryId: payment?.id ?? null,
        // CARDS-REG-2 · Only for the month being lived in: the note is about
        // purchases made from today, not a month already behind us.
        interestFree: month === monthOf(today)
          ? interestFreeNote({
              statement: statement ? { amount: statement.amount, due: statement.due_date } : null,
              paidSinceStatement,
              setAside: funding.setAside,
            }, today)
          : null,
      };
    })
    /*
     * Soonest first. A card with no statement sorts by its stored due day
     * (UI-9); one with neither has no due date to sort by, so it goes last
     * rather than being guessed at — R6 never invents a cycle.
     */
    .sort((a, b) => {
      if (a.daysToDue === null && b.daysToDue === null) return b.owed - a.owed;
      if (a.daysToDue === null) return 1;
      if (b.daysToDue === null) return -1;
      return a.daysToDue - b.daysToDue;
    });
}

/**
 * S8 · Whether a schedule is listed under one budget on the Schedules screen.
 */
export function scheduleInScope(
  db: DB, opts: { budgetId: string; viewerMemberId: string | null },
): (s: { account_id: string | null; category_id: string | null }) => boolean {
  const { budgetId: scope, viewerMemberId } = opts;
  /*
   * 15 §3A.4 · A schedule belongs to a budget through **either** end: the
   * account the money comes out of, or the envelope it lands in. Those differ
   * exactly when one of you pays a shared bill from your own account, and the
   * rent is then a household schedule and hers at once — which is the same rule
   * Query uses for a transaction that crosses budgets.
   *
   * Scoping on the account alone made five household bills vanish from the
   * household's list the moment the account paying them moved into a personal
   * budget. The cashflow projection stays account-based, because that one is
   * about whose cash actually leaves.
   */
  const accountsInScope = new Set(
    listAccounts(db, { viewerMemberId })
      .filter((a) => a.budget_id === scope)
      .map((a) => a.id),
  );
  const categoriesInScope = new Set(
    listCategories(db, { includeHidden: true, budgetId: scope, viewerMemberId })
      .map((c) => c.id),
  );
  /*
   * A tracking account belongs to no budget, and money into it names no
   * envelope — so a "PPF deposit" schedule matched neither end in any scope:
   * "Schedule added.", then never listed, with no Paid, Skip, Edit or Remove
   * anywhere. With no envelope to place it, it shows wherever its account is
   * visible, the way a schedule with neither end always has.
   */
  const unbudgetedAccounts = new Set(
    listAccounts(db, { viewerMemberId })
      .filter((a) => a.budget_id === null)
      .map((a) => a.id),
  );
  return (s: { account_id: string | null; category_id: string | null }): boolean =>
    (!s.account_id && !s.category_id)
    || (s.account_id !== null && accountsInScope.has(s.account_id))
    || (s.category_id !== null && categoriesInScope.has(s.category_id))
    || (s.category_id === null && s.account_id !== null && unbudgetedAccounts.has(s.account_id));
}

/**
 * S16 · The Overview's figures for one budget: the five most-checked numbers
 * from the budget, cashflow, net worth and insight engine.
 */
export function overviewData(
  db: DB, opts: {
    budgetId: string; viewerMemberId: string | null; assets: boolean;
    /** PLAN-1 · A module that is off leaves its items out of "due soon". Omitted is on. */
    schedules?: boolean; insurance?: boolean; deposits?: boolean;
  },
): Parameters<typeof renderOverview>[0] {
  const { budgetId: scope, viewerMemberId } = opts;
  const view = buildBudgetView(db, undefined, scope, viewerMemberId);
  const month = view.month;
  // DEBUG-ENGINE-9 · The budget on screen, as the Schedules page asks it.
  const cashflow = projectCashflow(db, { days: 60, budgetId: scope, viewerMemberId });
  const outstanding = creditOutstanding(db);
  const unfundedCards = [...view.categories.values()]
    .filter((c) => c.paymentAccountId)
    .map((c) => ({
      name: c.name,
      amount: cardFunding(
        c.paymentAccountId!,
        outstanding.get(c.paymentAccountId!) ?? 0,
        c.state.balance,
        view.monthState.unfundedByAccount[c.paymentAccountId!] ?? 0,
      ).unfunded,
    }))
    .filter((c) => c.amount > 0);
  /*
   * B78 · Both figures below are envelope spend, not cash through budget
   * accounts. The tile read "Spent this month ₹1,060" on a month the
   * household spent ₹22,010, because 95% of it was on cards — and the runway
   * denominator had the same blind spot, which is the more dangerous of the
   * two: it reported months of safety the household did not have.
   */
  const monthSpend =
    (envelopeSpendByMonth(db, `${month}-01`, todayIST(), scope, viewerMemberId)
      .at(-1)?.spent ?? 0) as Paise;

  // #12 · Months of runway = liquid cash ÷ typical monthly spend (mean of the
  // three complete months before this one, so a partial month doesn't skew it).
  const bals = accountBalances(db);
  const cash = listAccounts(db, { viewerMemberId })
    .filter((acc) => acc.kind === "budget" && acc.budget_id === scope)
    .reduce((sum, acc) => sum + Math.max(0, bals.get(acc.id)?.working ?? 0), 0);
  const priorMonths = envelopeSpendByMonth(
    db, `${addMonths(month, -3)}-01`, lastDayOfMonth(addMonths(month, -1)), scope, viewerMemberId,
  );
  const avgMonthlySpend = priorMonths.length
    ? priorMonths.reduce((s, m) => s + m.spent, 0) / priorMonths.length
    : 0;
  const runwayMonths = avgMonthlySpend > 0 ? cash / avgMonthlySpend : null;

  // #13 · Bills due in the next fortnight, each with a one-tap "mark paid".
  const soon = addDays(todayIST(), 14);
  // 15 §3A.4 · Either end, the same as the schedules screen: a household bill
  // paid from somebody's own account is still a household bill.
  const budgetAccounts = new Set(
    listAccounts(db, { viewerMemberId })
      .filter((acc) => acc.budget_id === scope)
      .map((acc) => acc.id),
  );
  const budgetCategories = new Set(
    listCategories(db, { includeHidden: true, budgetId: scope, viewerMemberId })
      .map((c) => c.id),
  );
  const dueSoon = (opts.schedules === false ? [] : listSchedules(db, { viewerMemberId }))
    .filter((s) => s.next_due && s.next_due <= soon && (s.amount ?? 0) < 0)
    .filter((s) =>
      (!s.account_id && !s.category_id)
      || (s.account_id !== null && budgetAccounts.has(s.account_id))
      || (s.category_id !== null && budgetCategories.has(s.category_id)))
    .sort((x, y) => (x.next_due ?? "").localeCompare(y.next_due ?? ""))
    .map((s) => ({ id: s.id, name: s.name, amount: Math.abs(s.amount ?? 0) as Paise, nextDue: s.next_due! }))
    // INSURANCE-1 · Premiums and renewals, in the same fortnight.
    .concat((opts.insurance === false ? [] : policiesDueBy(db, { viewerMemberId, until: soon, budgetId: scope }))
      .map((p) => ({ ...p, policy: true })))
    .sort((x, y) => x.nextDue.localeCompare(y.nextDue))
    .slice(0, 6);
  // DEC-W30-5 · An unpaid card statement past its due date comes first.
  const overdueCards = overdueCardStatements(db, { budgetId: scope, viewerMemberId })
    .map((c) => ({ id: c.accountId, name: c.name, amount: c.amount, nextDue: c.due, overdueCard: true }));

  return {
    month,
    rta: view.monthState.readyToAssign,
    rtaState: view.monthState.rtaState,
    /*
     * H2.2 · With the viewer, the same as the net-worth page itself. Without
     * it this headline was the whole household's — so somebody saw ₹55.6L
     * here and ₹28.6L on the page behind it, and the difference was the
     * private money they could not see, published by subtraction.
     */
    ...(() => {
      if (!opts.assets) return { netWorth: 0 as Paise };
      const statement = netWorthStatement(db, undefined, "INR", { viewerMemberId });
      // FX2 · The one figure here across budgets: in the base currency, with
      // the rates it rests on when any account is in another.
      return { netWorth: statement.netWorth, netWorthCurrency: "INR", netWorthRates: statement.fxRates ?? [] };
    })(),
    netWorthHistory: opts.assets ? netWorthHistory(db) : [],
    cashflow,
    cashflowReading: describeCashflow(cashflow),
    unfundedCards,
    insights: spendingInsights(db, todayIST(), 4, viewerMemberId, scope),
    monthSpend,
    cash: cash as Paise,
    runwayMonths,
    dueSoon: [...overdueCards, ...dueSoon],
    // DEPOSITS · Maturities in the same fortnight, from accounts this
    // member can see. Shown, never posted.
    maturing: (opts.deposits === false ? [] : listMaturities(db, { from: todayIST(), to: soon, viewerMemberId }))
      .map((m) => {
        // FX2 · A deposit's figure is in its own account's currency.
        const currency = accountCurrency(db, m.accountId);
        return currency === "INR"
          ? { accountId: m.accountId, name: m.name, amount: m.amount, date: m.date }
          : { accountId: m.accountId, name: m.name, amount: m.amount, date: m.date, currency };
      }),
  };
}

/** S13 · The portfolio page's holdings, hand-valued assets and pooled XIRR. */
export function portfolioData(
  db: DB, opts: { viewerMemberId: string | null; scope: HolderScope },
): {
  rows: PortfolioRow[];
  manualAssets: {
    id: string; name: string; subtype: string; value: Paise;
    asOf: string | null; stale: boolean; valued: boolean;
  }[];
  portfolioXirr: number | null;
  /** UI-6 · The first purchase still held; under a year old there is no XIRR. */
  portfolioSince: string | null;
} {
  const { viewerMemberId, scope } = opts;
  const balances = accountBalances(db);
  const hidden = hiddenAccountIds(db, viewerMemberId, scope);
  const accounts = new Map(
    listAssetAccounts(db, { viewerMemberId })
      .filter((a) => !hidden.has(a.id))
      .map((a) => [a.id, a.name]),
  );

  const rows: PortfolioRow[] = listHoldings(db)
    .filter((h) => accounts.has(h.account_id))
    .map((h) => {
      const view = viewHolding(db, h.id);
      return view ? { view, accountName: accounts.get(view.holding.account_id) ?? "" } : null;
    })
    .filter((r): r is PortfolioRow => r !== null);

  // F19.16 · A portfolio-level XIRR, labelled money-weighted — pooled from
  // each holding's own flows, dividends included (WEALTH-25).
  const flows = rows.flatMap((r) => r.view.cashFlows);

  /*
   * B101 · An asset with no valuation yet is still an asset.
   *
   * This dropped them, so adding "SafeGold" and not immediately valuing it
   * made the account disappear from Portfolio and from Net worth both — the
   * account was in the database and nowhere on screen, with nothing
   * prompting for the number that would bring it back. A thing that vanishes
   * after you create it is the worst way to lose someone's trust in a ledger.
   */
  /*
   * listValuableAccounts, not listAssetAccounts.
   *
   * The first covers the six asset subtypes; the second adds the plain ones —
   * "other asset", "other liability", fixed and recurring deposits. The
   * revalue-everything screen already used the wider list, so those accounts
   * appeared there, could be revalued, and were then nowhere on this page.
   * The same account being on one screen and not the other is how a household
   * concludes the revaluation did nothing.
   */
  const manualAssets = listValuableAccounts(db, { viewerMemberId })
    // A portfolio is what you hold. A deposit belongs here — it is an
    // investment, and a household thinks of it as one — but "other
    // liability" does not: it is a debt, it belongs on net worth's other
    // side, and it is revaluable from the valuations screen without
    // appearing on a page headed Portfolio.
    .filter((a) => a.subtype !== "liability")
    .filter((a) => listHoldings(db, a.id).length === 0)
    .map((a) => {
      // DEPOSITS · Computed from terms where it has them (standingValuation).
      // In rupees: an SGD savings balance of 41,120 was printed "₹41,120"
      // here while net worth and FIRE counted it as ₹25 lakh.
      const valuation = valuationInBase(db, a, todayIST());
      /*
       * A deposit is worth its balance unless somebody has said otherwise
       * (B56), and that is the whole reason it is a tracking account: the
       * interest credited to it is a transaction, and the balance moves with
       * it. Reading only the stated valuation showed a fixed deposit holding
       * ₹5,32,000 as "no value yet", which is the app disbelieving its own
       * ledger.
       */
      const counted = !DERIVED_VALUE_SUBTYPES.has(a.subtype);
      const balance = counted ? (balances.get(a.id)?.working ?? 0) as Paise : (0 as Paise);
      return {
        id: a.id, name: a.name, subtype: a.subtype,
        value: valuation?.value ?? balance,
        asOf: valuation?.asOf ?? (counted ? todayIST() : null),
        // "not valued recently" is about the valuation; an exchange rate a day
        // or two old is not a reason to ask the household to revalue.
        stale: valuation ? standingValuation(db, a.id)?.stale ?? false : false,
        valued: valuation !== null || (counted && balance !== 0),
      };
    });

  const since = heldSince(flows);
  return {
    rows, manualAssets, portfolioSince: since,
    portfolioXirr: flows.length >= 2 && oldEnoughForXirr(since, todayIST()) ? xirr(flows) : null,
  };
}

/**
 * Q31 · Everything the tax page shows for one member and one financial year.
 *
 * Per member, because income tax in India is assessed on an individual — a
 * household figure would mix one member's salary into another's estimate.
 * `applyPolicies` is the page's "fill in from my policies" (INSURANCE-1), and
 * `applyAis` its "use these figures" from the member's own AIS (TAX-AIS).
 */
export function taxPageModel(
  db: DB, memberId: string, fy: number, applyPolicies: boolean, applyAis = false,
  /** RSU-1 · False with the assets module off: no holdings, so nothing foreign is added. */
  withHoldings = true,
  /** TAX-61 · The page's "use the projected bank TDS": raises the TDS box to it, saves nothing. */
  applyDepositTds = false,
): TaxPageProps {
  const savedDeclaration = getDeclaration(db, memberId, fy);
  // INSURANCE-1 · What the member's policies come to; filled in only when asked.
  const fromPolicies = policyTaxSuggestion(db, memberId, fy);
  const apply = applyPolicies && fromPolicies.lines.length > 0;
  const visible = listAccounts(db, { viewerMemberId: memberId })
    .filter((acc) => acc.kind === "budget")
    .map((acc) => acc.id);
  const ledgerIncome = incomeInFinancialYear(db, fy, visible);
  // E5 · Which of those accounts the figure came from, so a joint account's
  // salary counted here is visible (the owner's decision 4: list, do not rescope).
  const ledgerIncomeAccounts = incomeByAccountInFinancialYear(db, fy, visible)
    .map(({ name, amount }) => ({ name, amount }));
  // WEALTH-6 · A saved declaration is used as saved, ₹0 included; the
  // ledger's receipts are only the starting point before anything is saved.
  // NRI-2 · The member's residence for the year, from their days in India,
  // and their NRE/NRO/FCNR interest. With nothing saved yet, exempt interest
  // credited in the ledger is taken off the starting figure; a saved figure is
  // the member's own, and the card says what to leave out.
  const residence = residenceFor(db, memberId, fy);
  /*
   * DEC-W30-16 · 80D's higher ceiling (₹50,000) is for a group with a senior
   * citizen in it, "an individual resident in India who is of the age of
   * sixty years or more at any time during the relevant previous year"
   * [verified 01-01-2027, incometaxindia.gov.in/w/section-80d-58]. The member
   * is in their own group, so a date of birth in Settings that makes them 60
   * or over answers the box: it was left for them to tick, and a 65-year-old
   * who did not was held to ₹25,000. A non-resident is not one; a box the
   * member ticked (a senior spouse) stays ticked.
   */
  const s80dSeniorFromDob = !savedDeclaration.s80dSenior
    && seniorInYear(getIdentity(db, memberId)?.dob, fy) === true && residence?.status !== "non-resident";
  const stored = s80dSeniorFromDob ? { ...savedDeclaration, s80dSenior: true } : savedDeclaration;
  const residencyProfile = getResidencyProfile(db, memberId);
  const tagged = taggedInterest(db, memberId, fy, { status: residence?.status ?? null, profile: residencyProfile });
  const exemptFromLedger = tagged.filter((t) => t.inLedgerIncome && t.treatment === "exempt")
    .reduce((s, t) => s + t.interest, 0) as Paise;
  const declared = hasDeclaration(db, memberId, fy);
  const gross = declared ? stored.gross : Math.max(0, ledgerIncome - exemptFromLedger) as Paise;
  // EPF-2 · PF interest over the limit, and UANs needing a merger.
  const pf = pfTaxableInterestFor(db, memberId, fy);

  // Capital gains are taxed at their own rates and are scoped to this
  // member's own holdings — the accounts they are named holder of (WEALTH-7).
  // Another member's sale is not part of their assessment, however visible.
  //
  // TAX-FY25-1 · A year whose gains rates are not in the app is refused, not
  // taxed at the newest year's. The refusal is shown on the page in place of
  // the gains, so the rest of it — declarations, payments — still works.
  let gains: GainsTax | null = null;
  let gainsRefusal: string | null = null;
  try {
    gains = capitalGainsTaxFor(db, fy, memberId);
  } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    gainsRefusal = err.message;
  }
  // An older year with gains rates but no slabs (2024-25) shows its gains
  // and says why there is no estimate, instead of refusing the whole page.
  let slabsRefusal: string | null = null;
  if (!staleRatesWarning(fy)) {
    try {
      assertKnownYear(fy);
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      slabsRefusal = err.message;
    }
  }

  // LOSSES-1 · Capital losses brought into the year: the member's own
  // figures per year of origin, else what the app's earlier years carry.
  const lossesBroughtForward = broughtForwardFor(db, memberId, fy);
  const gainsWithLosses = gains ? { ...gains, broughtForward: lossesBroughtForward.pools } : null;

  // HARVEST-1 · Only the year in progress has an exemption left to use, and
  // only its prices mean anything for a sale that has not happened yet.
  let harvest: HarvestHint | null = null;
  if (fy === fiscalYearOf(todayIST()) && !gainsRefusal) {
    try {
      harvest = ltcgHarvestHint(db, memberId, todayIST(), lossesBroughtForward.pools);
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
    }
  }

  // TAX-1 · Interest on loans this member holds for a house they live in,
  // accrued in the year from the loan's ledger — unless they gave their own.
  const homeLoan = homeLoanInterestFor(db, fy, memberId);
  const s24b = (stored.s24bOverride ?? homeLoan.selfOccupied) as Paise;

  // TAX-2 · What has been paid already.
  const payments = listTaxPayments(db, memberId, fy);
  const paid = taxPaid(db, memberId, fy);

  // TAX-AIS · The member's own AIS for the year, if imported.
  const fromAis = aisSummary(db, memberId, fy);
  // DECA-1 · With an AIS, the saved gross is split into salary and the AIS's
  // interest and dividends: the standard deduction is capped at the salary,
  // and 80TTA/80TTB (old regime) are taken on the interest. Age comes from
  // the date of birth saved in Settings; without one, 80TTA only.
  const aisSplit = fromAis ? aisIncomeSplit(gross, fromAis) : null;
  const senior = aisSplit ? seniorInYear(getIdentity(db, memberId)?.dob, fy) : null;
  const fromAisDeductions = aisSplit
    ? {
        salary: aisSplit.salary, interestSavings: aisSplit.interestSavings,
        interestDeposits: aisSplit.interestDeposits, senior,
        // TAX-64 · Its own part: surcharge on it capped at 15%, and out of the 25%/37% band test.
        dividends: aisSplit.dividends,
      }
    : {};

  // ENGINE-P2 · The old regime's age table, from the date of birth in Settings.
  const ageBand = ageBandInYear(getIdentity(db, memberId)?.dob, fy);

  // RSU-1 · The perquisite on shares that vested, and dividends on foreign
  // shares, as the member chose to add them (perquisite off by default: it is
  // usually in Form 16 already, and so in the gross).
  const foreignIncome = withHoldings ? foreignIncomeForYear(db, fy, memberId) : null;
  const perquisiteSalary = foreignIncome?.choices.addPerquisite ? foreignIncome.perquisite : 0;

  // FORM121-1 · TDS the member's banks are likely to deduct from deposit interest.
  const depositTds = projectedDepositTds(db, memberId, fy, seniorInYear(getIdentity(db, memberId)?.dob, fy));
  /*
   * TAX-40 · The FD/RD interest that projection is built on is income from
   * other sources, and the estimate left it out unless an AIS was imported:
   * ₹7,098 of interest on the TDS table and none of it in gross income. It is
   * now a line of its own, the member's figure where they saved one. With an
   * AIS for the year the AIS's interest is what the gross is raised to, so
   * this line gives way to it rather than counting the interest twice.
   */
  /*
   * TAX-60 · Before a declaration is saved, gross is the ledger's receipts,
   * and a periodic-payout FD's interest arrives in a savings account as one
   * of them. Projecting it again counted it twice (₹6,00,000 of pension and
   * ₹70,000 of quarterly FD interest in the ledger, plus the same ₹70,000
   * from terms). While gross comes from the ledger those deposits are left
   * out of the line and named in its hint; once a gross is saved, the saved
   * figure is the member's own and the line holds every deposit again.
   */
  const lines = depositTds.payers.flatMap((b) => b.deposits);
  const ledgerHolds = (d: { periodic: boolean }) => !declared && d.periodic;
  const projectedInterest = lines.filter((d) => !ledgerHolds(d)).reduce((t, d) => t + d.interest, 0) as Paise;
  const periodicLeftOut = lines.filter(ledgerHolds);
  const depositInterest = fromAis
    ? null
    : {
        projected: projectedInterest,
        used: (stored.depositInterest ?? projectedInterest) as Paise,
        own: stored.depositInterest !== null && stored.depositInterest !== undefined,
        ...(periodicLeftOut.length > 0
          ? {
              inLedger: {
                interest: periodicLeftOut.reduce((t, d) => t + d.interest, 0) as Paise,
                names: periodicLeftOut.map((d) => d.name),
              },
            }
          : {}),
      };
  /*
   * DEC-W30-2 · 80TTB (s153) is for interest on deposits with a bank, a
   * co-operative bank or a post office [verified 01-01-2027,
   * incometaxindia.gov.in/w/section-80ttb-7 and /w/section-153-90]. Every FD
   * and RD in the line was its base, a company's (an NBFC's) among them. The
   * base is now the bank deposits' part; the member's own figure for the line,
   * which is not split, counts as bank interest only up to what the bank
   * deposits are projected to earn, which can only understate the deduction.
   */
  const projectedCompanyInterest = lines.filter((d) => !ledgerHolds(d) && d.company)
    .reduce((t, d) => t + d.interest, 0);
  const bankDepositInterest = Math.min(
    depositInterest?.used ?? 0,
    projectedCompanyInterest > 0 ? projectedInterest - projectedCompanyInterest : depositInterest?.used ?? 0,
  ) as Paise;
  const beforeInterest = (gross + (foreignIncome?.added ?? 0)) as Paise;
  const estimateGross = (beforeInterest + (depositInterest?.used ?? 0)) as Paise;

  let estimate = null;
  let advance: AdvanceInstalment[] = [];
  let advanceSeniorExempt: string | null = null;
  let settlement = null;
  // WEALTH-9 · Slab-rated gains are income too: a member whose only income
  // is a debt-fund gain was told to "enter a gross income" and shown nothing.
  if ((estimateGross > 0 || (gains?.addToSlabIncome ?? 0) > 0 || (gains?.specialRateTax ?? 0) > 0)
      && !staleRatesWarning(fy) && !gainsRefusal && !slabsRefusal) {
    // TAX-40 · Deposit interest is not salary: without an AIS the rest of the
    // gross is taken as salary, as before, and the interest is not.
    /*
     * TAX-50 · And it is deposit interest: the base for a resident senior
     * citizen's 80TTB (old regime), as the AIS's deposit interest is. It was
     * added to gross without being named, so without an AIS a senior got no
     * 80TTB on it. Age from the date of birth, as with an AIS; none saved
     * takes 80TTA, which is on savings interest only.
     */
    const salaryPart = "salary" in fromAisDeductions && fromAisDeductions.salary != null
      ? { salary: (fromAisDeductions.salary + perquisiteSalary) as Paise }
      : (depositInterest?.used ?? 0) > 0
        ? {
            salary: beforeInterest, interestDeposits: bankDepositInterest,
            senior: seniorInYear(getIdentity(db, memberId)?.dob, fy),
          }
        : {};
    estimate = estimateTax(fy, estimateGross, {
      ...stored, s24b, ...fromAisDeductions, ...salaryPart, ageBand, residentStatus: residence?.status ?? null,
    }, gainsWithLosses);
    settlement = { old: settle(estimate.old, paid), new: settle(estimate.new, paid) };
    // TAX-3 · Section 208 tests the year's tax after TDS, not before.
    const liability = Math.max(
      0, (estimate.better === "old" ? estimate.old.total : estimate.new.total) - paid.tds,
    ) as Paise;
    advance = advanceTaxSchedule(fy, liability, payments.filter((p) => p.kind === "advance"));
    /*
     * ENGINE-P3 · A resident senior citizen with no business income pays no
     * advance tax. The app knows the age (Settings) and models no business
     * income, so the instalments and their "short by" give way to one sentence.
     */
    if (advance.length > 0 && (ageBand === "senior" || ageBand === "very-senior")
        && residence?.status !== "non-resident") {
      advance = [];
      advanceSeniorExempt = (ADVANCE_TAX_RULES[fy] ?? ADVANCE_TAX_RULES[2025]!).seniorExemptSection;
    }
  }

  // TAX-5 · Interest under 234A/B/C (s423-425), on the lower regime's figure.
  const advanceRules = ADVANCE_TAX_RULES[fy] ?? ADVANCE_TAX_RULES[2025]!;
  const lower = estimate ? (estimate.better === "old" ? estimate.old.total : estimate.new.total) : null;
  const interest = estimate && lower !== null
    ? taxInterest({
        fy, tax: lower, tds: paid.tds,
        advance: payments.filter((x) => x.kind === "advance"),
        selfAssessment: payments.filter((x) => x.kind === "self-assessment"),
        threshold: advanceRules.threshold, instalments: advanceRules.instalments,
        // TD6-ENGINE-1 · Only a resident senior is spared advance tax (s207;
        // s403), as the instalments above already say: a non-resident of 60
        // or over owes it, and 234B/234C with it.
        advanceExempt: (ageBand === "senior" || ageBand === "very-senior") && residence?.status !== "non-resident",
        filingDate: stored.filingDate ?? null,
      })
    : null;

  const form121 = form121Hint(fy, lower as Paise | null, depositTds);

  // TAX-AIS · Offered into the form only when asked, and saved only when the form is.
  const aisApplied = applyAis && fromAis !== null;
  const offered = aisApplied ? applyAisSuggestion({ gross, tds: paid.tds }, fromAis) : null;
  /*
   * TAX-61 · The TDS the deposit projection expects banks to deduct is tax
   * paid as surely as the interest is income, but without an AIS it was not
   * counted: balance due and advance tax were overstated by it. It is
   * offered into the TDS box the way the AIS's figure is, raise-only and
   * saved only with the form. An AIS for the year gives way to its own TDS.
   */
  const depositTdsOffer = !fromAis && depositTds.tds > paid.tds ? depositTds.tds : null;
  const depositTdsApplied = applyDepositTds && depositTdsOffer !== null;
  /*
   * DEC-W23-8 · That offer only shows while the projection is more than the
   * whole saved figure, and replaces it: with ₹50,000 of salary TDS saved and
   * ₹7,000 projected at the banks it never appeared, and the balance due
   * stayed ₹7,000 too high. The form now has a tick box, "this figure is
   * salary TDS only", which adds the projected bank TDS on top when saving.
   * This is what it would add; null with an AIS (its TDS is the one offered)
   * or with nothing projected.
   */
  const depositTdsOnTop = !fromAis && depositTds.tds > 0 ? depositTds.tds : null;

  return {
    fy, gross, ledgerIncome, ledgerIncomeAccounts, foreignIncome, estimate, advance, advanceSeniorExempt, gains, gainsRefusal, slabsRefusal, fromPolicies, harvest,
    lossesBroughtForward, interest, filingDate: stored.filingDate ?? null, depositTds, form121Hint: form121,
    depositInterest,
    jointDeposits: fromAis ? [] : jointDepositsLeftOut(db, fy),
    deadlines: taxYearDeadlines(fy),
    applyPolicies: apply,
    fromAis, applyAis: aisApplied,
    aisSplit: aisSplit ? { salary: aisSplit.salary, other: aisSplit.other, senior } : null,
    formGross: offered?.gross ?? gross,
    formTds: offered?.tds ?? (depositTdsApplied ? depositTdsOffer! : paid.tds),
    depositTdsOffer, applyDepositTds: depositTdsApplied, depositTdsOnTop,
    deductions: apply ? applyPolicySuggestion(stored, fromPolicies) : stored,
    s80dSeniorFromDob,
    homeLoan, s24bOverride: stored.s24bOverride ?? null, payments, paid, settlement,
    advanceThreshold: (ADVANCE_TAX_RULES[fy] ?? ADVANCE_TAX_RULES[2025]!).threshold,
    staleWarning: staleRatesWarning(fy),
    ratesVerifiedOn: RATES_VERIFIED_ON,
    ratesSource: RATES_SOURCE,
    availableYears: Object.keys(RULES).map(Number).sort((x, y) => y - x),
    residenceTax: {
      fy, residence, tagged, exemptFromLedger, declared,
      pf: pf.map(({ name, estimate: e }) => ({ name, estimate: e })),
      uans: uansNeedingMerger(db, memberId),
    },
  };
}

/** FX2 · An account's own currency. */
function accountCurrency(db: DB, accountId: string): string {
  return queryOne<{ currency: string }>(db, `SELECT currency FROM accounts WHERE id = ?`, accountId)?.currency ?? "INR";
}

/**
 * FORECAST-1 · The member's own advance tax still to pay this financial year,
 * from the same estimate the Tax page shows. Empty when there is no estimate
 * (no income saved, rates out of date) or nothing is due; the forecast then
 * simply has no advance tax in it. Never another member's: tax is personal.
 */
export function forecastAdvanceTax(db: DB, memberId: string, today: IsoDate = todayIST()): AdvanceTaxDue[] {
  try {
    const model = taxPageModel(db, memberId, fiscalYearOf(today), false);
    return advanceTaxStillDue(model.advance, today);
  } catch {
    return [];
  }
}
