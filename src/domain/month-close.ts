/**
 * `08` S5 · The month-close ritual. Adopted at P1 by Q26.
 *
 * S5's argument is behavioural, not technical: "budgeting works when it is a
 * ritual; the app currently has no moment that feels like one." Everything
 * here is computable at any time from the event log — the point is that there
 * is *a moment*, once a month, where the household looks at what happened and
 * says so.
 *
 * Three parts, in the order S5 gives them:
 *
 *   1. **What the month did** — income, spending, what was assigned, what went
 *      over, and the savings rate.
 *   2. **A net worth snapshot** (R29.2), so the trend is recorded rather than
 *      reconstructed later from today's prices.
 *   3. **Is the new month funded** — Ready to Assign, underfunded categories,
 *      unfunded cards.
 *
 * The one rule that shapes the code: **closing a month changes nothing about
 * it.** R13's rollover is derived, not a job (see `engine.ts`), so there is no
 * state to advance. A close records that a human looked, and takes a snapshot.
 * A month can be reopened, and closing it again is harmless — which is what
 * makes it safe to make it a habit.
 */

import type { DB } from "../db/db.ts";
import { transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import {
  nowIST, todayIST, monthOf, addMonths, formatMonth,
  firstDayOfMonth, lastDayOfMonth, type MonthKey, type IsoDate,
} from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { buildBudgetView } from "../web/viewmodel.ts";
import { householdBudgetId } from "./budgets.ts";
import { buildHouseholdView } from "./household-view.ts";
import { queryTransactions, hiddenSourceRows, spendingAndIncome } from "./reports.ts";
import { UndoRefused } from "./transactions.ts";
import { snapshotNetWorth, netWorthChange, type NetWorthChange } from "./networth.ts";

export interface MonthOutcome {
  month: MonthKey;
  income: Paise;
  spending: Paise;
  /** Income less spending. Not the same as what was *saved* into anything. */
  net: Paise;
  assigned: Paise;
  /** R6: what the month ended with unassigned. */
  leftToAssign: Paise;
  overspent: { name: string; amount: Paise }[];
  biggestCategories: { name: string; amount: Paise }[];
  transactionCount: number;
  /**
   * Net ÷ income. Null when there was no income, because a rate against zero
   * is not a number — N9 forbids showing one anyway.
   */
  savingsRate: number | null;
  /**
   * P-6 · Spending on this budget's envelopes that was paid from an account
   * outside it — a member paying the household's rent from their own salary
   * account. It is this budget's spending, but none of this budget's money
   * went out for it, so it is the first thing that separates "came in less
   * went out" from the money net worth says was saved.
   */
  paidFromOutside: Paise;
  /**
   * DEC-W30-15 · Loan prepayments made in the month: money that paid a debt
   * down ahead of schedule. Left out of `spending` and the envelopes under
   * "Where it went", and shown on a line of its own: a ₹50,000 prepayment
   * read as ₹50,000 more "Went out", under "Car loan".
   */
  paidDownDebt: Paise;
}

export interface NextMonthReadiness {
  month: MonthKey;
  readyToAssign: Paise;
  underfunded: { amount: Paise; categoryCount: number };
  unfundedCards: { name: string; shortfall: Paise }[];
  fullyFunded: boolean;
}

export interface MonthCloseView {
  month: MonthKey;
  /** 15 §6.1 · Which budget's month this is. */
  budgetId: string;
  /** What each member had committed, for the household's close (15 §3). */
  commitments: { name: string; committed: Paise; spent: Paise; standing: string }[];
  outcome: MonthOutcome;
  next: NextMonthReadiness;
  netWorth: NetWorthChange | null;
  closedAt: string | null;
  closedBy: string | null;
  /** True when the month being closed is not yet over. */
  stillRunning: boolean;
}

/** The most recent month that is over and not yet closed, if there is one. */
export function monthAwaitingClose(
  db: DB, today: IsoDate = todayIST(), budgetId?: string,
): MonthKey | null {
  const lastComplete = addMonths(monthOf(today), -1);
  if (isClosed(db, lastComplete, budgetId ?? householdBudgetId(db))) return null;

  // Only nudge about a month the household actually used. A fresh install
  // should not open on "you have not closed March".
  // DEBUG-ENGINE-14 · Used by *this* budget — its accounts or its envelopes,
  // the same rule the close itself counts by.
  const used = queryTransactions(db, {
    from: firstDayOfMonth(lastComplete), to: lastDayOfMonth(lastComplete),
    budgetId: budgetId ?? householdBudgetId(db), limit: 1,
  });
  return used.length > 0 ? lastComplete : null;
}

export function isClosed(db: DB, month: MonthKey, budgetId?: string): boolean {
  return queryOne(
    db,
    `SELECT month FROM month_closes WHERE month = ? AND budget_id = ?`,
    month, budgetId ?? "budget-household",
  ) !== null;
}

/** What the month did, and whether the next one is ready. Reads only. */
export function monthCloseView(
  db: DB, month: MonthKey, today: IsoDate = todayIST(), budgetId?: string,
  /**
   * BUDGET-25 · Who is reading. Omitted means the whole of this budget, which
   * is what closeMonth stores — the figures on record should not depend on
   * which member pressed the button. The page passes the member looking at it.
   */
  viewerMemberId?: string | null,
): MonthCloseView {
  const from = firstDayOfMonth(month);
  const to = lastDayOfMonth(month);
  const budget = budgetId ?? householdBudgetId(db);
  const view = buildBudgetView(db, month, budget, viewerMemberId);

  /*
   * BUDGET-25 · This budget's money, read as the viewer. The query had neither,
   * so every budget's close counted every budget: Ravi closing the household's
   * August saw Priya's ₹90,000 salary into her private account as "Came in",
   * her private "Divorce lawyer" envelope under "Where it went" — and closeMonth
   * wrote those figures into month_closes, where /months printed them for good.
   * A row belongs to the budget through either end, as it does in the reports:
   * her paying for household groceries from her own account is the household's
   * spending too.
   */
  const seen = queryTransactions(db, { from, to, budgetId: budget, viewerMemberId });
  /*
   * REPORTS-1 · With what another member paid from a private account into one
   * of this budget's envelopes, as one unnamed total per envelope (UI-12).
   * Without it the close a member read differed from the one on record, and
   * from their own Overview: "Went out ₹3,000" where both said ₹3,700.
   */
  const everyRow = [...seen, ...hiddenSourceRows(db, { from, to, budgetId: budget, viewerMemberId })];
  // DEC-W30-15 · A prepayment is a debt paid down, not the month's spending.
  const prepaid = new Set(queryAll<{ id: string }>(
    db,
    `SELECT transaction_id AS id FROM loan_payments
      WHERE kind = 'prepayment' AND transaction_id IS NOT NULL AND date >= ? AND date <= ?`,
    from, to,
  ).map((r) => r.id));
  const isPrepayment = (r: { id: string; isTransfer: number; amount: number }) =>
    prepaid.has(r.id) && !r.isTransfer && r.amount < 0;
  const paidDownDebt = everyRow.filter(isPrepayment).reduce((sum, r) => sum - r.amount, 0);
  const rows = everyRow.filter((r) => !isPrepayment(r));

  /*
   * ENG-22/23, REV-21, ENGINE-3 · Came in and spent on the basis Reports and
   * the Overview use (`spendingAndIncome`): a loan's money paid in and a
   * sale's proceeds are not income; a converted card EMI's principal repays a
   * purchase already spent; a refund nets against its envelope, floored at 0,
   * and is never "came in".
   */
  const { income, spending, byCategory } = spendingAndIncome(db, rows, from, to);
  const own = new Set(queryAll<{ id: string }>(
    db, `SELECT id FROM accounts WHERE budget_id = ?`, budget,
  ).map((a) => a.id));
  const ownSpending = spendingAndIncome(
    db, rows.filter((r) => own.has(r.accountId)), from, to,
  ).spending;

  const assigned = [...view.categories.values()].reduce((sum, c) => sum + c.state.assigned, 0);

  const outcome: MonthOutcome = {
    month,
    income: income as Paise,
    spending: spending as Paise,
    net: (income - spending) as Paise,
    assigned: assigned as Paise,
    leftToAssign: view.monthState.readyToAssign,
    overspent: view.overspentCategories.map((c) => ({
      name: c.name, amount: Math.abs(c.state.balance) as Paise,
    })),
    biggestCategories: [...byCategory.values()]
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5)
      .map((c) => ({ name: c.name, amount: c.amount as Paise })),
    // A hidden source's total is not a transaction the reader can see.
    transactionCount: seen.filter((r) => !r.isTransfer).length,
    savingsRate: income > 0 ? (income - spending) / income : null,
    paidFromOutside: Math.max(0, spending - ownSpending) as Paise,
    paidDownDebt: paidDownDebt as Paise,
  };

  const following = addMonths(month, 1);
  // BUDGET-25 · The same budget's next month. Unscoped, "Is September funded?"
  // answered with every budget's Ready to Assign added together.
  const nextView = buildBudgetView(db, following, budget, viewerMemberId);
  const cardNames = new Map(
    queryAll<{ id: string; name: string }>(
      db, `SELECT id, name FROM accounts WHERE kind = 'credit'`,
    ).map((a) => [a.id, a.name]),
  );

  const next: NextMonthReadiness = {
    month: following,
    readyToAssign: nextView.monthState.readyToAssign,
    underfunded: nextView.underfunded,
    unfundedCards: nextView.cards
      .filter((c) => c.unfunded > 0)
      .map((c) => ({
        name: cardNames.get(c.accountId) ?? "A card",
        shortfall: c.unfunded,
      })),
    fullyFunded: nextView.fullyFunded,
  };

  const closed = queryOne<{ closed_at: string; member_name: string | null }>(
    db,
    `SELECT c.closed_at, m.name AS member_name
       FROM month_closes c LEFT JOIN members m ON m.id = c.closed_by
      WHERE c.month = ? AND c.budget_id = ?`,
    month, budget,
  );

  /*
   * 15 §6.1 · The household's close reports what each member committed and how
   * much of it was spent. A personal close has nobody to report on, so the list
   * is empty rather than a section saying so.
   */
  const commitments =
    budget === householdBudgetId(db)
      ? buildHouseholdView(db, month).members.map((m) => ({
          name: m.name,
          committed: m.assignedThisMonth,
          spent: m.spentThisMonth,
          standing: m.standing as string,
        }))
      : [];

  return {
    month,
    budgetId: budget,
    commitments,
    outcome,
    next,
    // The month's own movement: where net worth stood entering it, against
    // where it stood leaving.
    netWorth: safeNetWorthChange(db, from, to),
    closedAt: closed?.closed_at ?? null,
    closedBy: closed?.member_name ?? null,
    stillRunning: month >= monthOf(today),
  };
}

/**
 * R30/FW-adjacent: the close must work with the assets module absent or its
 * tables empty. A ritual that fails because there is no portfolio is a ritual
 * nobody performs.
 */
function safeNetWorthChange(db: DB, from: IsoDate, to: IsoDate): NetWorthChange | null {
  try {
    return netWorthChange(db, from, to);
  } catch {
    return null;
  }
}

export interface MonthCloseResult {
  month: MonthKey;
  snapshotTaken: boolean;
}

/**
 * Close a month.
 *
 * Records that it happened and takes a net worth snapshot. It does not touch a
 * transaction, an assignment, or any derived figure — R13's rollover already
 * happened by arithmetic, and R7.g still lets any past month be edited
 * afterwards. Closing is a statement about attention, not a lock.
 */
export function closeMonth(
  db: DB, actor: Actor, month: MonthKey, note?: string | null, budgetId?: string,
): MonthCloseResult {
  return transact(db, () => {
    const budget = budgetId ?? householdBudgetId(db);
    const view = monthCloseView(db, month, todayIST(), budget);
    // DEBUG-ENGINE-12 · A close already recorded, so undoing this one restores it.
    const previous = closeRecord(db, month, budget);

    let snapshotTaken = false;
    try {
      // R29.2: dated, so the trend is real rather than reconstructed from
      // today's prices later.
      snapshotNetWorth(db, actor, lastDayOfMonth(month));
      snapshotTaken = true;
    } catch {
      // No assets configured. The rest of the close still stands.
    }

    execute(
      db,
      `INSERT INTO month_closes
         (month, budget_id, closed_at, closed_by, note, income, spending, assigned, commitments)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(month, budget_id) DO UPDATE SET
         closed_at = excluded.closed_at, closed_by = excluded.closed_by,
         note = excluded.note, income = excluded.income,
         spending = excluded.spending, assigned = excluded.assigned,
         commitments = excluded.commitments`,
      month, budget, nowIST(), actor.memberId, note ?? null,
      view.outcome.income, view.outcome.spending, view.outcome.assigned,
      view.commitments.length > 0 ? JSON.stringify(view.commitments) : null,
    );

    appendEvent(db, actor, {
      // The month stays the id, so the history of a month is still one lookup.
      // Which budget was closed goes in the payload, where undo reads it.
      entity: "month-close", entityId: month, action: "close",
      before: previous ?? undefined,
      after: { income: view.outcome.income, spending: view.outcome.spending, budgetId: budget },
      summary:
        `Closed ${formatMonth(month)} — ${formatPaise(view.outcome.income)} in, ` +
        `${formatPaise(view.outcome.spending)} out` +
        (snapshotTaken ? ", net worth snapshotted" : ""),
    });

    return { month, snapshotTaken };
  });
}

/** Reopen a closed month. Nothing was locked; this only clears the record. */
export function reopenMonth(db: DB, actor: Actor, month: MonthKey, budgetId?: string): void {
  transact(db, () => {
    const budget = budgetId ?? householdBudgetId(db);
    // DEBUG-ENGINE-12 · Kept on the event, so undoing the reopen closes it again.
    const record = closeRecord(db, month, budget);
    execute(db, `DELETE FROM month_closes WHERE month = ? AND budget_id = ?`, month, budget);
    appendEvent(db, actor, {
      entity: "month-close", entityId: month, action: "reopen",
      before: record ?? undefined, after: { budgetId: budget },
      summary: `Reopened ${formatMonth(month)}`,
    });
  });
}

type CloseRecord = Record<string, string | number | null>;

function closeRecord(db: DB, month: MonthKey, budget: string): CloseRecord | null {
  return queryOne<CloseRecord>(
    db, `SELECT * FROM month_closes WHERE month = ? AND budget_id = ?`, month, budget,
  ) ?? null;
}

function putBack(db: DB, record: CloseRecord): void {
  const columns = Object.keys(record).filter((c) => /^[a-z_]+$/.test(c));
  execute(
    db,
    `INSERT OR REPLACE INTO month_closes (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    ...columns.map((c) => record[c] ?? null),
  );
}

export interface ClosedMonth {
  month: MonthKey;
  closed_at: string;
  note: string | null;
  income: Paise;
  spending: Paise;
  assigned: Paise;
}

export function closedMonths(db: DB, limit = 24, budgetId?: string): ClosedMonth[] {
  return queryAll<ClosedMonth>(
    db,
    `SELECT * FROM month_closes
      ${budgetId ? "WHERE budget_id = ?" : ""}
      ORDER BY month DESC LIMIT ?`,
    ...(budgetId ? [budgetId] : []), limit,
  );
}

// R37: every action undoes, including this one.
registerUndoHandler("month-close", (db, event) => {
  if (event.action === "close") {
    /*
     * 15 §6.1 · Which budget was closed comes from the payload. An event written
     * before budgets existed has none, and it was the household's — because the
     * household's was the only budget there was.
     */
    const budget = (event.after as { budgetId?: string } | undefined)?.budgetId
      ?? "budget-household";
    execute(
      db, `DELETE FROM month_closes WHERE month = ? AND budget_id = ?`,
      event.entityId, budget,
    );
    /*
     * DEBUG-ENGINE-12 · A second close of a closed month only refreshed the
     * record; undoing it puts the first close back rather than reopening.
     */
    const previous = event.before as CloseRecord | undefined;
    if (previous && previous.month) {
      putBack(db, previous);
      return `Put back the earlier close of ${formatMonth(event.entityId as MonthKey)}`;
    }
    return `Reopened ${formatMonth(event.entityId as MonthKey)}`;
  }
  if (event.action === "reopen") {
    /*
     * DEBUG-ENGINE-12 · This answered "Nothing to undo." and the event was
     * marked undone, while the month stayed open with its record gone.
     */
    const record = event.before as CloseRecord | undefined;
    if (!record || !record.month) {
      throw new UndoRefused(
        "That reopen was recorded without the close it removed, so it cannot be put back. Close the month again instead.",
      );
    }
    putBack(db, record);
    return `Closed ${formatMonth(event.entityId as MonthKey)} again`;
  }
  return "Nothing to undo.";
});
