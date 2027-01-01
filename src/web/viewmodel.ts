/**
 * Assembles everything the budget screen needs, in one place.
 *
 * Kept separate from rendering so the numbers can be asserted without parsing
 * HTML, and so a page never reaches past it into the engine or the database.
 */

import type { DB } from "../db/db.ts";
import { queryAll } from "../db/db.ts";
import type { Paise } from "../core/money.ts";
import type { MonthKey, IsoDate } from "../core/dates.ts";
import { todayIST, monthOf, formatMonth, lastDayOfMonth } from "../core/dates.ts";
import { cardPaymentsSinceOpening } from "../domain/card-shortfall.ts";
import { Refusal } from "../core/refusal.ts";
import { memo, memoActive, dataVersion } from "../core/request-memo.ts";
import { budgetsFor } from "../domain/budgets.ts";
import { listCategories, firstBudgetMonth } from "../domain/budget.ts";
import { hiddenTransactionSql, hiddenAccountSql } from "../domain/member-scope.ts";
import { countStaged } from "../import/pipeline.ts";
import { nextIncome, type NextIncome } from "../domain/schedules.ts";
import {
  computeBudget, targetProgress, totalUnderfunded, computeBuffer, isFullyFunded,
  cardFunding, futureMonthCaveat, type CardFunding, type Buffer,
} from "../engine/engine.ts";
import type { CategoryState, MonthState, TargetProgress, Target, EngineInput, BudgetState } from "../engine/types.ts";
import {
  loadEngineInput, loadCategoryGroups, loadTargets, averageDailySpend,
  creditOutstanding, householdSettings,
} from "../engine/repository.ts";

export interface CategoryView {
  id: string;
  name: string;
  groupId: string;
  hidden: boolean;
  isPaymentCategory: boolean;
  paymentAccountId: string | null;
  /**
   * 15 §3 · Set when this envelope is a commitment to another budget. It reads
   * differently from every other envelope: in the red it is not an overspend but
   * a bigger share than planned (15 §4A.2), and the words follow from that.
   */
  commitsToBudgetId: string | null;
  /** 15 · Which budget's envelope this is, so a picker can say whose. */
  budgetId: string | null;
  state: CategoryState;
  target: Target | null;
  progress: TargetProgress | null;
  /** A2: a word for the state, so colour is never the only signal. */
  stateLabel: string;
  stateClass: string;
  /** Only a cash overspend is the user's to cover from another envelope (R5). */
  needsCover: boolean;
}

export interface GroupView {
  id: string;
  name: string;
  kind: string;
  categories: CategoryView[];
  assigned: Paise;
  activity: Paise;
  balance: Paise;
}

export interface BudgetView {
  month: MonthKey;
  /**
   * BUDGET-2 · The budget this view is of, or null for every budget at once —
   * so the page's own links (explain, move, fill from last month) can say which
   * one they are about instead of leaving the next request to guess.
   */
  budgetId: string | null;
  currentMonth: MonthKey;
  /** WEBUX-3 · The earliest month the budget has anything in; ‹ stops here. */
  firstMonth: MonthKey;
  today: IsoDate;
  monthState: MonthState;
  groups: GroupView[];
  categories: Map<string, CategoryView>;
  underfunded: { amount: Paise; categoryCount: number };
  /**
   * N5 · When the money for the underfunded envelopes is expected, so a month
   * that is fully assigned and not yet funded reads as a schedule rather than
   * an alarm. Null when nothing is scheduled to arrive.
   */
  nextIncome: NextIncome | null;
  buffer: Buffer;
  fullyFunded: boolean;
  cards: CardFunding[];
  /** R10: "based on money you have today", or null in the present or past. */
  futureCaveat: string | null;
  overspentCategories: CategoryView[];
}

/**
 * td-12-01 P-C · One budget computed once, through its latest month.
 *
 * The engine folds month by month from the first, so the state it returns for
 * every month up to `through` is the same state a narrower run would stop at
 * (assignments are read in every month either way, BUDGET-1). A caller that
 * needs many months of one budget computes it here once and hands the result to
 * buildBudgetView for each, instead of folding the whole history again per month.
 */
export interface ComputedBudget {
  through: MonthKey;
  budgetId: string | undefined;
  input: EngineInput;
  budget: BudgetState;
}

export function computeBudgetThrough(db: DB, through: MonthKey, budgetId?: string): ComputedBudget {
  const input = loadEngineInput(db, { through, budgetId });
  return { through, budgetId, input, budget: computeBudget(input) };
}

/**
 * td-12-01 P-A · The budget view, built once per request for the same month,
 * budget and viewer.
 *
 * Every page's nav badge needs the current month's view, and the page itself
 * has usually just built the same one; the Overview built nine. Within one
 * request (see core/request-memo.ts) a second ask with the same arguments, and
 * no write in between, gets the view already built. The view is read-only to
 * every caller, which is what makes sharing it safe.
 */
export function buildBudgetView(
  db: DB, month?: MonthKey, budgetId?: string, viewerMemberId?: string | null, computed?: ComputedBudget,
): BudgetView {
  if (computed || !memoActive()) return buildBudgetViewNow(db, month, budgetId, viewerMemberId, computed);
  const today = todayIST();
  const target = month ?? monthOf(today);
  const viewer = viewerMemberId === undefined ? "*" : viewerMemberId === null ? "-" : `m:${viewerMemberId}`;
  return memo(
    `budget-view|${dataVersion(db)}|${today}|${target}|${budgetId ?? "*"}|${viewer}`,
    () => buildBudgetViewNow(db, target, budgetId, viewerMemberId),
  );
}

function buildBudgetViewNow(
  db: DB, month?: MonthKey, budgetId?: string,
  /**
   * 15 · Who is looking, so a picker never offers somebody else's envelopes.
   *
   * "Nobody sees anybody else's accounts, balances or other envelopes" is what
   * the household screen promises, in those words. An unscoped view carries
   * every budget's categories, and five screens handed that straight to a
   * dropdown — Add, Move, the transaction page, the prepayment funding list and
   * the review queue all offered one member's private envelopes to the rest of
   * the household, by name.
   *
   * Omitted means every budget, which is what the digest and the month close
   * want; a screen passes the authenticated member.
   */
  viewerMemberId?: string | null,
  /** P-C · The same budget already computed through this month or later. */
  computed?: ComputedBudget,
): BudgetView {
  const today = todayIST();
  const currentMonth = monthOf(today);
  const target = month ?? currentMonth;
  if (computed && (computed.budgetId !== budgetId || computed.through < target)) {
    throw new Error("buildBudgetView: the computed budget does not cover this month of this budget.");
  }

  /*
   * 15 · Which budget's grid this is. Omitted means every budget at once, which
   * is what a household with only the shared one has always seen — and what the
   * month-close ritual and the digest still ask for until P5 scopes them.
   */
  const { input, budget } = computed ?? computeBudgetThrough(db, target, budgetId);
  /*
   * BUDGET-13 · Never another month's figures under this month's name. The
   * fallback to the last month walked showed December 2099 as "June 2150";
   * the routes refuse a month out of reach before it gets here.
   */
  const monthState = budget.get(target);
  if (!monthState) {
    throw new Refusal(`${formatMonth(target)} is too far from the rest of this budget for it to reach.`);
  }

  const targets = new Map(loadTargets(db).map((t) => [t.categoryId, t]));
  const groupMetas = loadCategoryGroups(db).filter(
    (g) => budgetId === undefined || g.budgetId === undefined || g.budgetId === budgetId,
  );
  const groupById = new Map(groupMetas.map((g) => [g.id, g]));

  const visibleBudgets = viewerMemberId === undefined
    ? null
    : new Set(budgetsFor(db, viewerMemberId ?? null).map((b) => b.id));

  const categories = new Map<string, CategoryView>();
  const progressList: TargetProgress[] = [];
  let prepaid: Map<string, Paise> | null = null;
  const prepaidThisMonth = (): Map<string, Paise> => prepaid ??= new Map(
    queryAll<{ category_id: string; total: number }>(
      db,
      `SELECT l.payment_category_id AS category_id, SUM(p.amount) AS total
         FROM loan_payments p
         JOIN loans l ON l.id = p.loan_id
         JOIN transactions t ON t.id = p.transaction_id AND t.deleted_at IS NULL
        WHERE l.payment_category_id IS NOT NULL AND p.date >= ? AND p.date <= ?
          AND (p.kind = 'prepayment' OR (p.kind = 'charge' AND p.note = 'Prepayment charge'))
        GROUP BY l.payment_category_id`,
      `${target}-01`, lastDayOfMonth(target),
    ).map((r) => [r.category_id, r.total as Paise]),
  );

  for (const meta of input.categories) {
    const state = monthState.categories.get(meta.id);
    if (!state) continue;

    /*
     * 15 · Only this budget's envelopes.
     *
     * The engine is handed every category — it costs nothing, because a category
     * from another budget has no facts in this budget's input and computes to
     * zero — but the *view* is what screens read, and a screen that walks
     * `categories` looking for, say, a card's payment envelope would find another
     * budget's and show its bill. The grid was already filtered by group, which
     * hid the problem without fixing it.
     */
    // `groupById` is already this budget's groups, so a category whose group is
    // not in it belongs to another budget.
    if (budgetId !== undefined && !groupById.has(meta.groupId)) continue;

    // And whoever is looking sees the household's envelopes and their own.
    const owner = groupById.get(meta.groupId)?.budgetId ?? null;
    if (visibleBudgets && owner !== null && !visibleBudgets.has(owner)) continue;

    const t = targets.get(meta.id) ?? null;
    /*
     * MONEY-65 · A loan envelope's target is the instalment; a prepayment is
     * not the instalment funded. LOANS-40 assigns a prepayment from Ready to
     * Assign to the loan's envelope (and one from an envelope is moved in), so
     * the row read "Car loan · Funded · ₹1,02,000 of ₹15,073.88" with nothing
     * left in it for the EMI. What this month's prepayments (and their charges)
     * took out is left out of what the target counts as assigned.
     */
    /*
     * DEC-W23-14 · Only what was assigned (or moved in) this month for the
     * prepayment. One paid from what the loan's own envelope had saved in
     * earlier months took nothing from this month's assigned, yet the whole
     * of it was taken off: the instalment assigned, ₹1,00,000 saved last
     * month and prepaid, and the target read unfunded. What the envelope
     * carried in pays the prepayment first; the rest came from this month.
     */
    const prepaidInMonth = t ? prepaidThisMonth().get(meta.id) ?? 0 : 0;
    const prepaid = Math.min(state.assigned, Math.max(0, prepaidInMonth - Math.max(0, state.opening)));
    const forTarget = prepaid > 0
      ? { ...state, assigned: Math.max(0, state.assigned - prepaid) as Paise }
      : state;
    // F3.2: a hidden category leaves the underfunded totals.
    const progress = t && !meta.hidden ? targetProgress(t, forTarget, target, today) : null;
    if (progress) progressList.push(progress);

    const view: CategoryView = {
      id: meta.id,
      name: meta.name,
      groupId: meta.groupId,
      hidden: meta.hidden,
      isPaymentCategory: meta.paymentAccountId !== null,
      commitsToBudgetId: meta.commitsToBudgetId ?? null,
      budgetId: groupById.get(meta.groupId)?.budgetId ?? null,
      paymentAccountId: meta.paymentAccountId,
      state,
      target: t,
      progress,
      ...describeState(state, progress, Boolean(meta.commitsToBudgetId)),
    };
    categories.set(meta.id, view);
  }

  const groups: GroupView[] = [];
  for (const g of groupMetas) {
    if (g.hidden) continue;
    const members = [...categories.values()].filter((c) => c.groupId === g.id && !c.hidden);
    if (members.length === 0 && g.kind !== "normal") continue;
    groups.push({
      id: g.id,
      name: g.name,
      kind: g.kind,
      categories: members,
      assigned: members.reduce((sum, c) => sum + c.state.assigned, 0),
      activity: members.reduce((sum, c) => sum + c.state.activity, 0),
      balance: members.reduce((sum, c) => sum + c.state.balance, 0),
    });
  }

  // WEBUX-2 · The debt as it stood in the month being viewed, not today's.
  const outstanding = creditOutstanding(db, target);
  const paidSinceOpening = cardPaymentsSinceOpening(db, lastDayOfMonth(target));
  const cards: CardFunding[] = [];
  for (const c of categories.values()) {
    if (!c.paymentAccountId) continue;
    cards.push(
      cardFunding(
        c.paymentAccountId,
        outstanding.get(c.paymentAccountId) ?? 0,
        c.state.balance,
        monthState.unfundedByAccount[c.paymentAccountId] ?? 0,
        // N7 · So the warning can say which part of the shortfall came with the
        // card and therefore has no spending behind it to look at.
        input.creditOpeningBalances?.[c.paymentAccountId] ?? 0,
        // UI-7 · Payments since clear the opening balance first.
        paidSinceOpening.get(c.paymentAccountId) ?? 0,
      ),
    );
    /*
     * td-UI-5 · A card charged from an empty envelope put that charge in the
     * payment envelope, and the row read "Funded" with a balance, right under
     * "₹24,449 of your card balance isn't funded yet" — and the Cards page
     * said Set aside ₹0. The row says what the card says.
     */
    const card = cards[cards.length - 1]!;
    if (card.unfunded > 0 && c.state.balance >= 0) {
      c.stateLabel = card.setAside > 0 ? "Partly funded" : "Not funded";
    }
  }

  return {
    month: target,
    budgetId: budgetId ?? null,
    currentMonth,
    firstMonth: firstBudgetMonth(db),
    today,
    monthState,
    groups,
    categories,
    underfunded: totalUnderfunded(progressList),
    nextIncome: nextIncome(db, { today, budgetId, viewerMemberId }),
    /*
     * BUDGET-20 · Both halves read the same envelopes: what this view holds, over
     * what those budgets' envelopes spend, as the viewer may see them. The
     * denominator was every budget's spending, another member's private
     * spending included — a wrong figure, and one her rate could be read from.
     */
    buffer: computeBuffer(
      new Map([...categories].map(([id, c]) => [id, c.state])),
      input.categories,
      averageDailySpend(
        db, today, 90, viewerMemberId,
        budgetId !== undefined ? [budgetId] : visibleBudgets ? [...visibleBudgets] : undefined,
      ),
    ),
    /*
     * UI-PASS-11 · "Fully funded — every target met" sat above "Books and
     * courses is over by ₹2,300": an envelope without a target that has gone
     * below zero is not funded either.
     */
    /*
     * td-UI-2 · A household with no envelopes at all is not "fully funded":
     * the banner sat above "Nothing to budget yet" on the very first screen.
     */
    fullyFunded: categories.size > 0
      && isFullyFunded(progressList, monthState.readyToAssign)
      && ![...categories.values()].some((c) => c.state.balance < 0),
    cards,
    futureCaveat: futureMonthCaveat(target, currentMonth),
    overspentCategories: [...categories.values()].filter((c) => c.state.balance < 0),
  };
}

/**
 * A2: colour must never be the only signal for a funded or overspent state, so
 * every state carries a word as well as a class.
 */
function describeState(
  state: CategoryState,
  progress: TargetProgress | null,
  /** 15 §4A.1 · A commitment reads differently from every other envelope. */
  isCommitment = false,
): { stateLabel: string; stateClass: string; needsCover: boolean } {
  /*
   * A commitment envelope in the red has not been *overspent* — the word R6.n
   * rules out between partners, and the wrong one anyway. More has gone to the
   * household than was put aside for it, which is what the budget screen calls
   * underfunded everywhere else. Covering it is still the right action, so the
   * affordance stays; only the word changes.
   */
  if (isCommitment) {
    if (state.balance < 0) {
      return { stateLabel: "Underfunded", stateClass: "state-overspent", needsCover: true };
    }
    return {
      stateLabel: state.balance > 0 ? "Committed" : "Square",
      stateClass: "",
      needsCover: false,
    };
  }
  if (state.balance < 0) {
    // R6: a credit overspend created no cash, so it is not covered from
    // another envelope the way a cash overspend is — the two need different
    // words and different actions.
    if (state.creditOverspend > 0 && state.cashOverspend === 0) {
      return { stateLabel: "Overspent on a card", stateClass: "state-overspent", needsCover: false };
    }
    return { stateLabel: "Overspent", stateClass: "state-overspent", needsCover: true };
  }
  if (!progress) {
    return { stateLabel: state.balance > 0 ? "Funded" : "Empty", stateClass: "", needsCover: false };
  }
  /*
   * UI-11 · Rent holding ₹73,000 with a ₹36,300 target read "Not funded", and
   * an Education loan envelope holding ₹53,809 the same: nothing was assigned
   * this month, but what is in it already covers what the month asks for.
   */
  if ((progress.state === "unfunded" || progress.state === "partial") &&
      progress.needed > 0 && state.balance >= progress.needed) {
    return { stateLabel: "Covered by its balance", stateClass: "", needsCover: false };
  }
  switch (progress.state) {
    case "unfunded": return { stateLabel: "Not funded", stateClass: "", needsCover: false };
    case "partial": return { stateLabel: "Partly funded", stateClass: "", needsCover: false };
    /*
     * D8a · More assigned than the target asked for is only "over-funded"
     * while some of it is still there. An overspend covered back to ₹0 had
     * more assigned than the target because the extra went to the spending,
     * and nothing is spare in an envelope at zero.
     */
    case "over-funded":
      return state.balance > 0
        ? { stateLabel: "Over-funded", stateClass: "", needsCover: false }
        : { stateLabel: "Funded", stateClass: "", needsCover: false };
    default: return { stateLabel: "Funded", stateClass: "", needsCover: false };
  }
}

/**
 * S4's badge: everything that needs a human, counted in one place so the
 * number in the nav and the number on the page cannot disagree.
 */
/** How far before an account's opening date a date has to be for Review to ask about it. */
export const FAR_BACK_YEARS = 10;
/** For how long after it was last saved such a row is asked about. */
export const FAR_BACK_DAYS = 30;

export interface FarBackDate {
  id: string; date: IsoDate; amount: Paise; payee: string | null;
  accountName: string; openingDate: IsoDate;
}

/**
 * A transaction dated more than ten years before its account's opening date,
 * saved in the last thirty days: most likely a typed year (1926 or 2016 for
 * 2026). It is accepted, because history older than the account is a real
 * thing (a purchase recorded late), and it falls out of the budget's months
 * without a word, so Review asks while the entry is fresh. Nothing is refused,
 * and a row left as it is stops being asked about after thirty days.
 */
export function farBackDates(
  db: DB, viewerMemberId: string | null, today: IsoDate = todayIST(), limit = 20,
): { rows: FarBackDate[]; total: number } {
  const hidden = hiddenTransactionSql("t", viewerMemberId);
  const where =
    `t.deleted_at IS NULL AND t.date < date(a.opening_date, '-${FAR_BACK_YEARS} years')
       AND substr(t.updated_at, 1, 10) >= date(?, '-${FAR_BACK_DAYS} days') AND NOT ${hidden.sql}`;
  const total = queryAll<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE ${where}`,
    today, ...hidden.params,
  )[0]?.n ?? 0;
  if (total === 0) return { rows: [], total };
  const rows = queryAll<FarBackDate>(
    db,
    `SELECT t.id, t.date, t.amount, p.name AS payee,
            COALESCE(NULLIF(a.nickname, ''), a.name) AS accountName, a.opening_date AS openingDate
       FROM transactions t JOIN accounts a ON a.id = t.account_id
       LEFT JOIN payees p ON p.id = t.payee_id
      WHERE ${where} ORDER BY t.date, t.id LIMIT ?`,
    today, ...hidden.params, limit,
  );
  return { rows, total };
}

export function reviewCount(db: DB, viewerMemberId: string | null, opts: { ai?: boolean } = {}): number {
  /*
   * 15 · The same reader as the page. Counting the whole household put another
   * member's private statement lines and unfiled spending into everybody's
   * badge, and a badge that disagrees with the page it points at is B79 again.
   */
  // IMPORT-3 · Counted, not loaded: this runs on every page the app renders.
  const staged = countStaged(db, { viewerMemberId }).total;
  const hiddenTx = hiddenTransactionSql("t", viewerMemberId);
  const hiddenAccount = hiddenAccountSql("a", viewerMemberId);

  /*
   * B94 · Money *in* with no category is not a pending decision.
   *
   * In an envelope budget, income's job is to arrive in Ready to Assign and
   * wait to be given one — that is the model, and the engine already treats it
   * exactly so. Counting it as "uncategorised" then asked the household to
   * resolve something the app had already resolved correctly.
   *
   * Over three years of real data this was the *entire* queue: 109 items, every
   * one of them a salary or NEFT credit, and not a single piece of genuinely
   * uncategorised spending among them. The one thing the queue is for was
   * buried under the one thing it should never have contained.
   *
   * A refund that ought to go back to the category it came from is the real
   * exception, and it is a minority the app cannot pick out by itself. It stays
   * findable on Query rather than shouting here.
   */
  const uncategorised =
    queryAll<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM transactions t
         JOIN accounts a ON a.id = t.account_id
        WHERE t.deleted_at IS NULL AND t.is_split = 0 AND t.category_id IS NULL
          AND t.transfer_pair_id IS NULL AND a.kind != 'tracking'
          AND t.amount < 0 AND NOT ${hiddenTx.sql}`,
      ...hiddenTx.params,
    )[0]?.n ?? 0;

  const brokenCheckpoints =
    queryAll<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM reconciliations r JOIN accounts a ON a.id = r.account_id
        WHERE r.broken_at IS NOT NULL AND NOT ${hiddenAccount.sql}`,
      ...hiddenAccount.params,
    )[0]?.n ?? 0;

  // Review offers a proposal only to somebody who can see every envelope it files to.
  const visibleCategories = new Set(
    listCategories(db, { includeHidden: true, viewerMemberId }).map((c) => c.id),
  );
  const proposedRules = queryAll<{ actions_json: string }>(
    db, `SELECT actions_json FROM rules WHERE proposed = 1 AND dismissed_at IS NULL`,
  ).filter((rule) =>
    (JSON.parse(rule.actions_json) as { categoryId?: string }[])
      .every((a) => !a.categoryId || visibleCategories.has(a.categoryId)),
  ).length;

  /*
   * B79 · The badge counted four of the six things the Review page lists, so
   * the sidebar said "1" while the page it links to said "3". The two it missed
   * — an overspent category and a card balance with no money behind it — are
   * the two most worth acting on, and a household seeing "1" had no reason to
   * go and look.
   *
   * These need the month's derived state rather than a row count, which is why
   * they were left out. That is cheap now (B73–B75), and a badge that
   * disagrees with the page it points at is worse than the millisecond.
   */
  const view = buildBudgetView(db, undefined, undefined, viewerMemberId);
  const overspent = view.overspentCategories.length;

  // The same reckoning the Review page itself does — cardFunding weighs what
  // the card actually owes against what its envelope holds, and counting the
  // raw unfunded figure instead was how these two disagreed in the first place.
  const outstanding = creditOutstanding(db);
  const unfundedCards = [...view.categories.values()]
    .filter((c) => c.paymentAccountId)
    .filter(
      (c) =>
        cardFunding(
          c.paymentAccountId!,
          outstanding.get(c.paymentAccountId!) ?? 0,
          c.state.balance,
          view.monthState.unfundedByAccount[c.paymentAccountId!] ?? 0,
        ).unfunded > 0,
    ).length;

  // AIW · What this member's own AI connections suggested, as the page lists it.
  const aiSuggestions = opts.ai === false || !viewerMemberId ? 0 : queryAll<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM ai_suggestions WHERE member_id = ? AND status = 'pending'`, viewerMemberId,
  )[0]?.n ?? 0;

  const farBack = farBackDates(db, viewerMemberId, todayIST(), 0).total;

  return staged + uncategorised + brokenCheckpoints + proposedRules + overspent + unfundedCards + aiSuggestions + farBack;
}

export function isSetupComplete(db: DB): boolean {
  return householdSettings(db)?.setup_completed_at !== null;
}
