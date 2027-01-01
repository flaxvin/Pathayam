/**
 * How long until the household could stop earning.
 *
 * The arithmetic is not the hard part. A corpus that throws off enough to cover
 * a year's spending, forever, is expenses divided by a withdrawal rate, and the
 * years to reach it are compound interest solved for time. What makes this
 * worth writing carefully is that every input is a place to be quietly wrong in
 * a direction that flatters the reader.
 *
 * Three of those are handled here rather than left to the screen:
 *
 * **Expenses are what left the envelopes, not what left the bank.** B77 is the
 * standing warning: the same household spent ₹22,010 in a month the app
 * reported ₹1,060, because the measure counted cash leaving budget accounts and
 * the card did the rest. A FIRE number is that measure multiplied by twenty-five
 * or more, so the error is not a wrong tile — it is telling somebody they can
 * retire on a fifth of what they need. `envelopeSpendBetween` is the one
 * definition, and this uses it.
 *
 * **A house is not a retirement.** The net worth page is right to count the
 * property, the car and the money a cousin owes. None of them pay for
 * groceries: you cannot sell a tenth of the flat you live in every year. Only
 * assets that can actually be drawn down are counted, and everything excluded is
 * named on the page so the gap against net worth is visible rather than
 * mysterious.
 *
 * **EPF and NPS are not available to somebody retiring at forty.** This is the
 * Indian-specific trap, and the one a spreadsheet copied from an American blog
 * gets wrong. A provident fund balance is real money that is genuinely part of
 * the plan at sixty and genuinely unreachable before it, so it is counted
 * separately and the years between are reported as what they are: a bridge the
 * liquid corpus has to cover alone.
 *
 * **Nothing further is earned.** The corpus grows at its own real return and by
 * no other means — no salary, no continued saving. It answers "when is what I
 * already hold enough", not "when could I stop if I keep saving at this rate",
 * because the second question needs a contribution assumed decades forward and
 * that is the easiest promise on this screen to make and not keep.
 *
 * Everything here is a projection, so it is arithmetic on assumptions rather
 * than a fact about the household. `terms.html` already says no figure in this
 * app is advice; this is the screen where that matters most.
 */

import type { DB } from "../db/db.ts";
import { todayIST, addDays, addMonths, monthOf, daysBetween, type IsoDate, type MonthKey } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";
import { accountBalances, envelopeSpendBetween } from "../engine/repository.ts";
import { queryAll } from "../db/db.ts";
import { hiddenAccountIds, DERIVED_VALUE_SUBTYPES, type HolderScope } from "./accounts.ts";
import { getDepositTerms } from "./deposits.ts";
import { hiddenTransactionSql } from "./member-scope.ts";
import { rateOn } from "./fx.ts";
import { convertMinor, isCurrency } from "../core/currency.ts";
import {
  listValuableAccounts, listHoldings, viewHolding, valuationInBase,
  type AssetSubtype,
} from "./assets.ts";
import { incomeVsExpense } from "./reports.ts";
import { getNpsAccount, latestNpsSnapshot, looksLikeNps, npsExitSplit, type NpsSector } from "./nps.ts";

/**
 * Assets a person can actually spend in the year they stop working.
 *
 * Deposits are in because an Indian household's safety is often an FD rather
 * than a fund, and leaving them out would understate the corpus of exactly the
 * conservative saver most likely to be reading this.
 */
const DRAWABLE_NOW: ReadonlySet<string> = new Set([
  "investment", "deposit", "commodity", "fixed-deposit", "recurring-deposit",
  // DEMO-2 · A savings or current account kept only to watch is money in a
  // bank, as drawable as the budget accounts above. It was in no list, so it
  // dropped out of FIRE without a line saying so.
  "savings", "current",
]);

/** Real money, genuinely part of the plan, genuinely locked until 58-60. */
const LOCKED_UNTIL_RETIREMENT: ReadonlySet<string> = new Set(["retirement"]);

/**
 * Counted by the net worth page, not by this one, and each for its own reason:
 * `physical` is the roof over their head, which you cannot sell a tenth of each
 * year, and `asset` is the untyped catch-all that could be anything. (There was
 * a `receivable` here too — somebody else's intention to pay — until it was
 * retired for duplicating family lending, which tracks the same thing from the
 * transfers rather than from a figure somebody remembers to update.)
 */
const NOT_A_RETIREMENT: ReadonlySet<string> = new Set([
  "physical", "asset",
]);

export interface CorpusLine {
  label: string;
  accountId: string;
  value: Paise;
  subtype: string;
  /**
   * ENGINE-P3 (td 06-12) · The currency of a figure in this line that had no
   * stored rate and was counted one for one in the base currency. Absent when
   * every figure had a rate.
   */
  countedAtOne?: string;
}

/**
 * CAS-NPS · How an NPS account was counted, for the page to say so.
 *
 * FIRE used to put an NPS balance in "locked until 60" whole, as if every rupee
 * could be spent from sixty. It cannot: part of Tier I must buy an annuity.
 */
export interface NpsTreatment {
  accountId: string;
  label: string;
  sector: NpsSector;
  /** True when nothing says which sector, and non-government was assumed. */
  sectorAssumed: boolean;
  tierI: Paise;
  tierII: Paise;
  lumpSum: Paise;
  annuity: Paise;
  rule: string;
  /**
   * ENGINE-P2 · Tier I grown to the unlock age at the real return assumed,
   * in today's rupees. Null when no age is given, and the rule then falls
   * back to today's Tier I.
   */
  projectedTierI: Paise | null;
  /**
   * ENGINE-P1 (td 06-12) · The same projection in the rupees of the exit year,
   * at the inflation assumed: what the exit rule is applied to.
   */
  projectedTierINominal: Paise | null;
  /** Years from now to the unlock age, when the age is known. */
  projectedYears: number | null;
}

export interface FireAssumptions {
  /**
   * The share of the corpus drawn in the first year, in basis points.
   *
   * 4% is the number everyone has heard, and it comes from US data: a 30-year
   * horizon, a 50/50 domestic portfolio, and US inflation. Indian inflation has
   * run higher for most of living memory, and somebody retiring early is asking
   * the corpus to last fifty years rather than thirty. Both push the safe rate
   * down, so the default here is 3.5% and the page shows what 4% would claim
   * instead — the gap between them is the honest uncertainty, and hiding it
   * would be the only real mistake.
   */
  withdrawalRateBp: number;
  /**
   * Expected return *after* inflation, in basis points. Working in real terms is
   * what lets today's expenses stand in for the future's without a separate
   * inflation figure quietly compounding somewhere out of sight.
   */
  realReturnBp: number;
  /**
   * ENGINE-P1 (td 06-12) · Inflation assumed, in basis points. Used for one
   * thing only: the NPS exit rule's ₹8 lakh and ₹12 lakh lines are fixed sums
   * of rupees, so Tier I is grown to the unlock age at the real return *and*
   * this, and the rule is picked from that nominal figure. Everything else on
   * the page stays in today's rupees.
   */
  inflationBp: number;
  /** Whether a provident fund counts toward the target at all. */
  includeLocked: boolean;
  /** Age now and the age the locked corpus unlocks, for the bridge. */
  currentAge: number | null;
  unlockAge: number;
}

export const DEFAULT_ASSUMPTIONS: FireAssumptions = {
  withdrawalRateBp: 350,
  realReturnBp: 500,
  inflationBp: 600,
  includeLocked: true,
  currentAge: null,
  unlockAge: 60,
};

export interface FireProjection {
  asOf: IsoDate;
  windowDays: number;
  /** True when the history is too short for the trailing year to mean anything. */
  windowIsShort: boolean;
  /** Days of history the annual figures are scaled from: the window, or less. */
  observedDays: number;
  /**
   * UI-12 · Days of history on asOf, counted from the same start FIRE-1 uses
   * (first transaction, or first budget or card account opened) and not capped
   * at the window. 0 when there is none yet.
   */
  historyDays: number;
  /**
   * UI-12 · Whether there is enough history (FIRE_MIN_HISTORY_DAYS) for the
   * estimate to be shown at all. Two days of spending times 182 is not a
   * target; every screen and export hides the figures until this is true.
   */
  estimateReady: boolean;
  /** UI-12 · The day the estimate first appears, or null with no history at all. */
  estimateReadyOn: IsoDate | null;
  /**
   * UI-12 · What history the estimate rests on, said for a person — "4 months
   * of spending", "the last 12 months of spending (2 years 3 months of
   * history)" — or null when it is not ready, or once there are five years of
   * history and the caveat has stopped earning its place.
   */
  basedOn: string | null;

  annualExpenses: Paise;
  /**
   * FIRE-40 · Loan prepayments in the window, left out of annualExpenses: a
   * one-off lump sum is not a year's living cost. Listed so it is not hidden.
   */
  oneOffPrepayments: { loanId: string; label: string; date: IsoDate; amount: Paise }[];
  oneOffPrepaymentsTotal: Paise;
  annualIncome: Paise;
  annualSavings: Paise;
  savingsRatePct: number | null;

  drawableNow: Paise;
  lockedUntilRetirement: Paise;
  corpus: Paise;
  excluded: Paise;

  drawableLines: CorpusLine[];
  lockedLines: CorpusLine[];
  excludedLines: CorpusLine[];
  /** CAS-NPS · Each NPS account, split by tier and by what can come out as a lump sum. */
  nps: NpsTreatment[];
  /**
   * ENGINE-P3 (td 06-12) · Currencies with no stored rate whose figures were
   * counted one for one, sorted. The owner's decision: keep counting them, and say
   * so wherever it happens.
   */
  countedAtOne: string[];

  /** Expenses ÷ withdrawal rate. */
  fireNumber: Paise;
  /** What the familiar 4% rule would claim instead, for comparison. */
  fireNumberAtFourPercent: Paise;
  progressPct: number;
  shortfall: Paise;

  yearsToFire: number | null;
  /*
   * A month, not a day. The projection rests on a trailing average and an
   * assumed real return, so naming the 14th of September would be precision the
   * inputs cannot support — and a reader believes a date far more readily than
   * a range.
   */
  fireMonth: MonthKey | null;
  /** Years the liquid corpus must cover alone before a provident fund unlocks. */
  bridgeYears: number | null;
  bridgeCovered: boolean | null;

  assumptions: FireAssumptions;
}

/** UI-12 · Below this many days of history no FIRE figure is shown. */
export const FIRE_MIN_HISTORY_DAYS = 30;
/** UI-12 · From this many whole months of history the "based on" line is dropped. */
const BASED_ON_UNTIL_MONTHS = 60;

/** Whole calendar months from `start` to the end of `asOf` (both days counted). */
function wholeMonths(start: IsoDate, asOf: IsoDate): number {
  const end = addDays(asOf, 1);
  const [sy, sm, sd] = start.split("-").map(Number) as [number, number, number];
  const [ey, em, ed] = end.split("-").map(Number) as [number, number, number];
  return Math.max(0, (ey - sy) * 12 + (em - sm) - (ed < sd ? 1 : 0));
}

/** "30 days", "1 month", "4 months", "1 year", "2 years 3 months". */
export function historyLength(start: IsoDate, asOf: IsoDate): string {
  const months = wholeMonths(start, asOf);
  if (months < 1) {
    const d = Math.max(1, daysBetween(start, asOf) + 1);
    return `${d} ${d === 1 ? "day" : "days"}`;
  }
  const y = Math.floor(months / 12);
  const m = months % 12;
  const ys = y > 0 ? `${y} ${y === 1 ? "year" : "years"}` : "";
  const ms = m > 0 ? `${m} ${m === 1 ? "month" : "months"}` : "";
  return [ys, ms].filter(Boolean).join(" ");
}

/**
 * Years for `current` to reach `target`, saving `annual` a year at `rate`.
 *
 * Solved rather than iterated: with a constant contribution the balance after n
 * years is `P(1+r)^n + C·((1+r)^n − 1)/r`, and setting that equal to the target
 * gives n directly. Returns null when it never arrives — which is the true
 * answer for a household saving nothing, and much better than a number.
 */
export function yearsToTarget(
  current: number, annual: number, rate: number, target: number,
): number | null {
  if (current >= target) return 0;
  if (annual <= 0 && rate <= 0) return null;

  let years: number;
  if (rate <= 0) {
    if (annual <= 0) return null;
    years = (target - current) / annual;
  } else {
    const numerator = target * rate + annual;
    const denominator = current * rate + annual;
    // Saving nothing into an empty pot, or the contribution exactly cancelling
    // the growth — either way the balance never climbs to the target.
    if (denominator <= 0 || numerator <= 0) return null;
    years = Math.log(numerator / denominator) / Math.log(1 + rate);
  }

  // The guards belong to both branches, not just the compounding one. Saving ₹1
  // a year towards ₹10,00,000 is not a plan that takes 999,999 years; it is not
  // a plan, and the difference matters because the first renders as a date.
  if (!Number.isFinite(years) || years < 0) return null;
  return years > 100 ? null : years;
}

export function fireProjection(
  db: DB,
  opts: {
    asOf?: IsoDate;
    windowDays?: number;
    viewerMemberId?: string | null;
    scope?: HolderScope;
    assumptions?: Partial<FireAssumptions>;
    baseCurrency?: string;
  } = {},
): FireProjection {
  const asOf = opts.asOf ?? todayIST();
  const windowDays = opts.windowDays ?? 365;
  const baseCurrency = opts.baseCurrency ?? "INR";
  const assumptions: FireAssumptions = { ...DEFAULT_ASSUMPTIONS, ...opts.assumptions };
  /*
   * FIRE-1 · The window is `windowDays` days ending on asOf, both ends counted
   * — every query reads `from` and `to` inclusively. asOf − 365 made it 366
   * days, so rent or salary on the same day of the month as asOf was counted
   * thirteen times in a "year".
   */
  const from = addDays(asOf, -(windowDays - 1));

  /*
   * Is there enough history for a trailing year to be a year? History starts
   * with the first transaction or the first budget or card account opened,
   * whichever is earlier: an account open since last September with a quiet
   * spring has a year of history, and its quiet months are real. Only rows in
   * those accounts: a loan's disbursement, written to its tracking account on
   * a sanction date years back, is not spending history. Nor is a row dated
   * before its own account's opening date: a share bought on 10-11-2024 and
   * recorded today as "paid from" a bank account opened in the app this month
   * made a month-old household read "2 years 1 month of history", and its one
   * month of spending was annualised as a year's (a target about 12x low).
   */
  const earliest = queryAll<{ d: string | null }>(
    db,
    `SELECT MIN(d) AS d FROM (
       SELECT MIN(t.date) AS d FROM transactions t
         JOIN accounts a ON a.id = t.account_id
        WHERE t.deleted_at IS NULL AND a.kind IN ('budget','credit')
          AND t.date >= a.opening_date
       UNION ALL
       SELECT MIN(opening_date) FROM accounts WHERE kind IN ('budget','credit')
     )`,
  )[0]?.d ?? null;
  const windowIsShort = earliest === null || earliest > from;

  /*
   * Annualise over the days of history that exist, not the window asked for.
   * Three months of ₹30,000 was divided by 365 days and multiplied by 365 —
   * ₹90,000 a year, a quarter of the ₹3,60,000 actually being spent — while
   * the screen said the short window had been "scaled up to a year". It had
   * not been scaled at all.
   */
  const observedDays = windowIsShort && earliest !== null && earliest <= asOf
    ? Math.max(1, daysBetween(earliest, asOf) + 1)
    : windowDays;

  /*
   * UI-12 · the owner's decision 8. A household two days old was told it needed
   * ₹46 crore. Nothing is shown before FIRE_MIN_HISTORY_DAYS of history, and
   * until five years the estimate says what it rests on. The window itself is
   * unchanged (FIRE-1): at most `windowDays`, annualised over the days seen.
   */
  const historyDays = earliest !== null && earliest <= asOf ? daysBetween(earliest, asOf) + 1 : 0;
  const estimateReady = historyDays >= FIRE_MIN_HISTORY_DAYS;
  const estimateReadyOn = earliest === null ? null : addDays(earliest, FIRE_MIN_HISTORY_DAYS - 1);
  let basedOn: string | null = null;
  if (estimateReady && earliest !== null && wholeMonths(earliest, asOf) < BASED_ON_UNTIL_MONTHS) {
    const history = historyLength(earliest, asOf);
    basedOn = windowIsShort
      ? `${history} of spending`
      : `the last ${windowDays === 365 ? "12 months" : `${windowDays} days`} of spending (${history} of history)`;
  }

  // --- What a year costs ----------------------------------------------------
  /*
   * FIRE-40 · A loan prepayment is left out of the spending that is annualised.
   * A ₹1 lakh lump sum two months into the history was multiplied up to six
   * lakh a year and the target read ₹2.47 crore. It is shown as a one-off line.
   */
  const spend = envelopeSpendBetween(
    db, from, asOf, opts.viewerMemberId, undefined, { leaveOutLoanPrepayments: true },
  );
  const annualExpenses = Math.round((spend / observedDays) * 365);
  const hiddenRow = opts.viewerMemberId === undefined ? null : hiddenTransactionSql("t", opts.viewerMemberId);
  const oneOffPrepayments = queryAll<{ loanId: string; label: string; date: IsoDate; amount: Paise }>(
    db,
    `SELECT l.id AS loanId, COALESCE(NULLIF(l.nickname, ''), l.lender) AS label,
            t.date AS date, -t.amount AS amount
       FROM loan_payments lp
       JOIN loans l ON l.id = lp.loan_id
       JOIN transactions t ON t.id = lp.transaction_id
      WHERE lp.kind = 'prepayment' AND t.deleted_at IS NULL
        AND t.date >= ? AND t.date <= ?${hiddenRow ? ` AND NOT ${hiddenRow.sql}` : ""}
      ORDER BY t.date, l.id`,
    from, asOf, ...(hiddenRow?.params ?? []),
  );
  const oneOffPrepaymentsTotal = oneOffPrepayments.reduce((sum, p) => sum + p.amount, 0) as Paise;

  const income = incomeVsExpense(db, from, asOf, undefined, opts.viewerMemberId)
    .reduce((sum, point) => sum + point.income, 0);
  const annualIncome = Math.round((income / observedDays) * 365);
  const annualSavings = annualIncome - annualExpenses;
  const savingsRatePct = annualIncome > 0
    ? (annualSavings / annualIncome) * 100
    : null;

  // --- What the household holds ---------------------------------------------
  const balances = accountBalances(db);
  const hidden = opts.viewerMemberId === undefined
    ? new Set<string>()
    : hiddenAccountIds(db, opts.viewerMemberId ?? null, opts.scope ?? "household");

  const drawableLines: CorpusLine[] = [];
  const lockedLines: CorpusLine[] = [];
  const excludedLines: CorpusLine[] = [];
  const nps: NpsTreatment[] = [];
  const atOneCurrencies = new Set<string>();

  // Cash in the budget accounts is drawable by definition — it is already being
  // drawn from. Credit balances are not netted off here: the card is settled
  // out of this month's envelopes, and it is this month's spending, not a claim
  // against the retirement corpus.
  // Named as everywhere else, by nickname first: the list read "ICICI Current"
  // for the account every other screen calls "Business current".
  for (const a of queryAll<{ id: string; name: string }>(
    db, `SELECT id, COALESCE(NULLIF(nickname, ''), name) AS name FROM accounts
          WHERE kind = 'budget' AND closed_at IS NULL ORDER BY name`,
  )) {
    if (hidden.has(a.id)) continue;
    const value = balances.get(a.id)?.working ?? 0;
    if (value === 0) continue;
    drawableLines.push({ label: a.name, accountId: a.id, value, subtype: "cash" });
  }

  for (const account of listValuableAccounts(db)) {
    if (hidden.has(account.id)) continue;

    // Valued the same way the net worth page values it, so the two pages can
    // never disagree about what a holding is worth.
    let value = 0;
    // ENGINE-P3 (td 06-12) · Set when a figure here had no rate and went in at 1.
    let atOne: string | undefined;
    const holdings = listHoldings(db, account.id);
    if (holdings.length > 0) {
      for (const holding of holdings) {
        const view = viewHolding(db, holding.id, asOf, baseCurrency);
        if (!view) continue;
        value += view.marketValue;
        if (view.quote && view.fx === null && view.instrument.currency !== baseCurrency) {
          atOne = view.instrument.currency;
        }
      }
    } else {
      /*
       * WEALTH-31 · A deposit is worth its balance unless a value is stated,
       * as on the net worth page (B56). This read stated valuations only, and
       * a fixed or recurring deposit never has one — /revalue refuses them,
       * because a stated figure would freeze the interest out — so ₹10 lakh in
       * an FD was in neither the counted nor the excluded list, and the FIRE
       * number was measured against a corpus missing most of the money.
       */
      const valuation = valuationInBase(db, account, asOf, baseCurrency);
      if (valuation) {
        value = valuation.value;
        if (valuation.fx === null && account.currency !== baseCurrency && value !== 0) {
          atOne = account.currency;
        }
      } else if (!DERIVED_VALUE_SUBTYPES.has(account.subtype)) {
        value = balances.get(account.id)?.working ?? 0;
        // DEMO-2 · A tracking account's balance is in its own currency.
        if (value !== 0 && account.currency && account.currency !== baseCurrency && isCurrency(account.currency)) {
          const rate = rateOn(db, account.currency, baseCurrency, asOf);
          // ENGINE-P3 · Still counted at 1 with no rate, as net worth does, but named.
          if (!rate) atOne = account.currency;
          value = convertMinor(value, account.currency, baseCurrency, rate?.rate ?? 1);
        }
      } else continue;
    }
    // A liability ("other liability") is not a corpus, and not a negative one.
    if (value <= 0) continue;
    if (atOne) atOneCurrencies.add(atOne);

    const line: CorpusLine = {
      label: account.nickname || account.name, accountId: account.id, value, subtype: account.subtype,
      ...(atOne ? { countedAtOne: atOne } : {}),
    };

    /*
     * CAS-NPS · An NPS account is not one locked lump. Tier II can be withdrawn
     * at any time, so it is available now. Of Tier I, only the lump-sum share
     * of the exit rules (src/domain/nps.ts: up to 80%, or 60% for a government
     * employee; all of it up to ₹8 lakh) is counted at sixty; the rest buys a
     * pension and is named under "Not counted".
     *
     * ENGINE-P2 · The rule is about the corpus at exit, not today's: ₹5 lakh
     * today was counted 100% as lump sum, though grown to sixty it is well past
     * ₹12 lakh and only 80% of it can be taken. So Tier I is grown to the
     * unlock age (in the rupees of that year, ENGINE-P1 below), the rule picks
     * its share from that, and the share is applied to today's Tier I (the
     * page works in today's rupees). With no age given, today's Tier I is all there is.
     */
    const npsAccount = account.subtype === "retirement" ? getNpsAccount(db, account.id) : null;
    if (npsAccount || (account.subtype === "retirement" && looksLikeNps(account))) {
      const snapshot = latestNpsSnapshot(db, account.id, asOf);
      const snapshotTotal = snapshot ? snapshot.tierI + snapshot.tierII : 0;
      // The tiers' shares from the latest statement, applied to today's value.
      const tierII = snapshot && snapshotTotal > 0 ? Math.round((value * snapshot.tierII) / snapshotTotal) : 0;
      const tierI = value - tierII;
      const sector = npsAccount?.sector ?? "non-government";
      const projectedYears = assumptions.currentAge !== null
        ? Math.max(0, assumptions.unlockAge - assumptions.currentAge)
        : null;
      const projectedTierI = projectedYears !== null
        ? Math.round(tierI * Math.pow(1 + assumptions.realReturnBp / 10_000, projectedYears))
        : null;
      /*
       * ENGINE-P1 (td 06-12) · The ₹8 lakh and ₹12 lakh lines are nominal: they
       * do not rise with prices. Measured against a balance in today's rupees
       * they read too generously (₹3 lakh at fifty is ₹4.9 lakh today's but
       * ₹8.7 lakh at exit, past the all-lump-sum line). So the rule is picked
       * from Tier I grown at the real return and the inflation assumed.
       */
      const projectedTierINominal = projectedYears !== null
        ? Math.round(tierI * Math.pow(
          (1 + assumptions.realReturnBp / 10_000) * (1 + assumptions.inflationBp / 10_000), projectedYears,
        ))
        : null;
      const atExit = npsExitSplit((projectedTierINominal ?? tierI) as Paise, sector);
      const exitTotal = atExit.lumpSum + atExit.annuity;
      const lumpSum = exitTotal > 0 ? Math.round((tierI * atExit.lumpSum) / exitTotal) : tierI;
      const split = { lumpSum: lumpSum as Paise, annuity: (tierI - lumpSum) as Paise, rule: atExit.rule };
      // "NPS Tier I · Tier I lump sum" said Tier I twice.
      const base = line.label.replace(/\s*[-·]?\s*tier\s*i$/i, "") || line.label;
      if (tierII > 0) drawableLines.push({ ...line, label: `${base} · Tier II`, value: tierII as Paise });
      if (split.lumpSum > 0) lockedLines.push({ ...line, label: `${base} · Tier I lump sum`, value: split.lumpSum });
      if (split.annuity > 0) {
        excludedLines.push({ ...line, label: `${base} · Tier I share that buys a pension`, value: split.annuity });
      }
      nps.push({
        accountId: account.id, label: line.label, sector, sectorAssumed: npsAccount === null,
        tierI: tierI as Paise, tierII: tierII as Paise, lumpSum: split.lumpSum, annuity: split.annuity, rule: split.rule,
        projectedTierI: projectedTierI as Paise | null,
        projectedTierINominal: projectedTierINominal as Paise | null, projectedYears,
      });
      continue;
    }
    // DEPOSITS · Terms say what a deposit is, whatever account holds it: a PPF
    // or EPF is locked like any provident fund, an FD or RD can be broken.
    const kind = getDepositTerms(db, account.id)?.kind;
    if (kind === "ppf" || kind === "epf") lockedLines.push(line);
    else if (kind === "fd" || kind === "rd") drawableLines.push(line);
    else if (DRAWABLE_NOW.has(account.subtype)) drawableLines.push(line);
    else if (LOCKED_UNTIL_RETIREMENT.has(account.subtype)) lockedLines.push(line);
    else if (NOT_A_RETIREMENT.has(account.subtype)) excludedLines.push(line);
  }

  const sum = (lines: CorpusLine[]) => lines.reduce((t, l) => t + l.value, 0);
  const drawableNow = sum(drawableLines);
  const lockedUntilRetirement = sum(lockedLines);
  const excluded = sum(excludedLines);
  const corpus = drawableNow + (assumptions.includeLocked ? lockedUntilRetirement : 0);

  // --- The target -----------------------------------------------------------
  const rate = assumptions.withdrawalRateBp / 10_000;
  const fireNumber = rate > 0 ? Math.round(annualExpenses / rate) : 0;
  const fireNumberAtFourPercent = Math.round(annualExpenses / 0.04);
  const progressPct = fireNumber > 0 ? (corpus / fireNumber) * 100 : 0;
  const shortfall = Math.max(0, fireNumber - corpus);

  /*
   * Nothing further is added.
   *
   * The corpus grows on its own return and on nothing else: no salary, no
   * continued saving, no raise. That is a deliberately harsher question than
   * the usual one — not "when could I retire if I keep working and saving at
   * this rate", but "when does what I already hold become enough on its own".
   *
   * It is the honest question for a plan whose whole premise is that the
   * earning stops, and it cannot flatter the reader the way a projected
   * contribution does: a savings rate assumed twenty years forward is the
   * single easiest place for this screen to promise something it has no way to
   * know. Income is still measured and shown, as context for the gap; it is
   * just not spent twice.
   */
  const yearsToFire = fireNumber > 0
    ? yearsToTarget(corpus, 0, assumptions.realReturnBp / 10_000, fireNumber)
    : null;

  const fireMonth = yearsToFire === null
    ? null
    : addMonths(monthOf(asOf), Math.round(yearsToFire * 12));

  // --- The bridge -----------------------------------------------------------
  // Only meaningful once we know how old they are and when they would stop.
  let bridgeYears: number | null = null;
  let bridgeCovered: boolean | null = null;
  if (
    assumptions.currentAge !== null && yearsToFire !== null && lockedUntilRetirement > 0
  ) {
    const ageAtFire = assumptions.currentAge + yearsToFire;
    bridgeYears = Math.max(0, assumptions.unlockAge - ageAtFire);
    // What the liquid side alone has to carry until the fund opens. Growth
    // during the bridge is deliberately ignored: a drawdown that depends on a
    // good decade is not a bridge, it is a hope.
    bridgeCovered = bridgeYears === 0
      || drawableNow >= Math.round(annualExpenses * bridgeYears);
  }

  return {
    asOf, windowDays, windowIsShort, observedDays,
    historyDays, estimateReady, estimateReadyOn, basedOn,
    annualExpenses, oneOffPrepayments, oneOffPrepaymentsTotal, annualIncome, annualSavings, savingsRatePct,
    drawableNow, lockedUntilRetirement, corpus, excluded,
    drawableLines, lockedLines, excludedLines, nps,
    countedAtOne: [...atOneCurrencies].sort(),
    fireNumber, fireNumberAtFourPercent, progressPct, shortfall,
    yearsToFire, fireMonth, bridgeYears, bridgeCovered,
    assumptions,
  };
}
