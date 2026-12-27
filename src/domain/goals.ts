/**
 * F11 · Goals (piggy banks).
 *
 * F11.2 is the design decision: goals live on their **own screen**, outside
 * the monthly budget grid. A long-horizon savings intention and a monthly
 * envelope answer different questions, and mixing them makes the budget screen
 * about aspiration rather than about this month.
 *
 * Progress is measured by the balance of the linked categories — a goal never
 * holds money of its own, so there is nothing to reconcile and no way for the
 * two figures to disagree.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import {
  nowIST, todayIST, monthOf, monthsBetween, addMonths, formatMonth, type IsoDate, type MonthKey,
} from "../core/dates.ts";
import { formatPaise, allocate, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { householdBudgetId } from "./budgets.ts";
import {
  listGroups, createGroup, renameGroup, createCategory, moveCategoryToGroup, renameCategory,
  getAssigned, setAssigned, type Category,
} from "./budget.ts";
import { loadEngineInput } from "../engine/repository.ts";
import { computeBudget } from "../engine/engine.ts";

export interface Goal {
  id: string;
  name: string;
  target_amount: Paise;
  target_date: IsoDate | null;
  note: string | null;
  completed_at: string | null;
  created_at: string;
  /** 15 · The budget the goal (and its envelope) belongs to; null on goals from before budgets. */
  budget_id: string | null;
}

export interface GoalProgress {
  goal: Goal;
  categories: { id: string; name: string; balance: Paise }[];
  /** Combined balance of every linked category. */
  saved: Paise;
  remaining: Paise;
  percent: number;
  /** F11.2: what it takes each month to arrive on time. */
  requiredMonthly: Paise | null;
  /** How many months `requiredMonthly` is asked for, starting at `monthlyFrom`. */
  monthsRemaining: number | null;
  /**
   * Decision 5 (E1) · The month the monthly figure starts: this month, or next
   * month once this month's share is already in.
   */
  monthlyFrom: MonthKey | null;
  /** What is still to go in this month to keep its share; 0 once covered. */
  stillThisMonth: Paise;
  /** True once the linked categories hold the target. */
  reached: boolean;
  /** Stated plainly, because a bare percentage does not tell you what to do. */
  reading: string;
}


/**
 * B61 · The app-managed group that holds one envelope per goal.
 *
 * It used to be called "Savings goals", which is also what the starting template
 * calls its ordinary savings group — so a household that ran the template and then
 * added a goal saw *two* sections with the same heading on the Categories page,
 * one editable and one not. The managed group is called "Goals" instead, and an
 * existing one is renamed rather than abandoned, because abandoning it would split
 * goal envelopes across two groups.
 *
 * 15 §6B · One group per budget: a goal's envelope has to be in the goal's own
 * budget, or its progress would be two households' money added together.
 */
export const GOAL_GROUP = "Goals";
export const LEGACY_GOAL_GROUP = "Savings goals";

/**
 * B58 · A goal owns exactly one savings envelope, created and managed here.
 *
 * This used to live in the route that handles the form, which meant it was only
 * true of goals created through that form. The demo seed created goals pointing at
 * ordinary envelopes — a trip fund measured by the household's general "Travel
 * home" envelope, with the app's manual controls still on it — and nothing
 * stopped it, because the rule was in the wrong layer. It is an invariant of
 * making a goal, so it lives with making a goal.
 */
export function ensureGoalEnvelope(
  db: DB, actor: Actor, goalName: string, budgetId: string,
): Category {
  return createCategory(db, actor, { groupId: goalGroup(db, actor, budgetId).id, name: goalName });
}

/** The budget's app-managed "Goals" group, made (or renamed from B61's old name) on first use. */
function goalGroup(db: DB, actor: Actor, budgetId: string): { id: string } {
  const groups = listGroups(db, budgetId);
  const existing = groups.find(
    (g) => g.kind === "internal" && (g.name === GOAL_GROUP || g.name === LEGACY_GOAL_GROUP),
  );
  return !existing
    ? createGroup(db, actor, GOAL_GROUP, "internal", budgetId)
    : existing.name !== GOAL_GROUP
      ? renameGroup(db, actor, existing.id, GOAL_GROUP)
      : existing;
}

export function createGoal(
  db: DB, actor: Actor,
  input: {
    name: string; targetAmount: Paise; targetDate?: IsoDate | null;
    note?: string | null;
    /**
     * B58 · Omit this and the goal gets its own app-managed envelope, which is
     * what every caller should do. Passing categories is for the one case that
     * needs it: re-linking a goal to envelopes it already owns.
     */
    categoryIds?: string[];
    /**
     * 15 §6B · Whose goal it is, decided here and only here. There is no edit
     * path: a goal is measured by its categories' balances, so moving it between
     * budgets would change what months of history meant. Closing one and opening
     * another says honestly what happened.
     */
    budgetId?: string;
  },
): Goal {
  if (input.targetAmount <= 0) throw new Refusal("A goal needs a target above zero.");

  return transact(db, () => {
    const id = newId();
    const budget = input.budgetId ?? householdBudgetId(db);
    // B58 · Its own envelope, in its own budget, unless the caller supplied one.
    const categoryIds = input.categoryIds?.length
      ? input.categoryIds
      : [ensureGoalEnvelope(db, actor, input.name, budget).id];
    execute(
      db,
      `INSERT INTO goals (id,name,target_amount,target_date,note,created_at,created_by,budget_id)
       VALUES (?,?,?,?,?,?,?,?)`,
      id, input.name, input.targetAmount, input.targetDate ?? null,
      input.note ?? null, nowIST(), actor.memberId,
      input.budgetId ?? householdBudgetId(db),
    );

    /*
     * The envelope a goal saves into has to be in the goal's own budget, or the
     * figure on the goal and the figure on the grid would be two different
     * households' money added together.
     */
    for (const categoryId of categoryIds) {
      const category = queryOne<{ budget_id: string | null; name: string }>(
        db, `SELECT budget_id, name FROM categories WHERE id = ?`, categoryId,
      );
      if (category && category.budget_id && category.budget_id !== budget) {
        throw new Refusal(
          `"${category.name}" is an envelope in another budget, and a goal can ` +
          `only be measured by envelopes in its own.`,
        );
      }
    }

    for (const categoryId of categoryIds) {
      execute(
        db, `INSERT OR IGNORE INTO goal_categories (goal_id, category_id) VALUES (?,?)`,
        id, categoryId,
      );
    }

    const goal = getGoal(db, id)!;
    appendEvent(db, actor, {
      entity: "goal", entityId: id, action: "create", after: goal,
      summary: `Added the goal "${input.name}" — ${formatPaise(input.targetAmount)}`,
    });
    return goal;
  });
}

export function getGoal(db: DB, id: string): Goal | null {
  return queryOne<Goal>(db, `SELECT * FROM goals WHERE id = ?`, id);
}

/** The category ids a goal is measured against (B58: exactly one per goal). */
export function goalCategoryIds(db: DB, goalId: string): string[] {
  return queryAll<{ category_id: string }>(
    db, `SELECT category_id FROM goal_categories WHERE goal_id = ?`, goalId,
  ).map((r) => r.category_id);
}

export function listGoals(
  db: DB, opts: { includeCompleted?: boolean; budgetIds?: string[] } = {},
): Goal[] {
  /*
   * 15 §6B · A goal in somebody else's personal budget is theirs to see. Passing
   * the viewer's budgets is how a caller says which those are; omitting it means
   * every goal, which is what the export and a one-budget household want.
   */
  const where: string[] = [];
  const params: string[] = [];
  if (!opts.includeCompleted) where.push("completed_at IS NULL");
  if (opts.budgetIds) {
    where.push(`(budget_id IS NULL OR budget_id IN (${opts.budgetIds.map(() => "?").join(",")}))`);
    params.push(...opts.budgetIds);
  }
  return queryAll<Goal>(
    db,
    `SELECT * FROM goals
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY target_date IS NULL, target_date, created_at`,
    ...params,
  );
}

/**
 * Progress for every goal, given the current category balances.
 *
 * Balances are passed in rather than fetched, so this stays a pure reading of
 * the same figures the budget screen shows — the two can never disagree.
 *
 * Decision 5 (E1) · The monthly figure is worked out from what was saved at
 * the start of this month (the envelope's opening), the by-date target's own
 * rule. It used to count this month's assignment as already saved and still
 * spread the rest over this month too: ₹1,20,000 due in December with ₹60,000
 * assigned in November read "₹30,000 aside each month for the next 2", and
 * following it left December ₹30,000 short. Now November's share is ₹60,000;
 * once it is in, the rest is spread from next month: "₹60,000 in December".
 * A caller without openings (`opening` left out) is read as if everything was
 * there at the start of the month.
 */
export function goalProgress(
  db: DB, categoryBalances: Map<string, { name: string; balance: Paise; opening?: Paise }>,
  today = todayIST(), budgetIds?: string[],
): GoalProgress[] {
  return listGoals(db, { budgetIds }).map((goal) => {
    const linked = queryAll<{ category_id: string }>(
      db, `SELECT category_id FROM goal_categories WHERE goal_id = ?`, goal.id,
    );

    const categories = linked
      .map((l) => {
        const entry = categoryBalances.get(l.category_id);
        return entry
          ? { id: l.category_id, name: entry.name, balance: entry.balance, opening: entry.opening ?? entry.balance }
          : null;
      })
      .filter((c): c is { id: string; name: string; balance: Paise; opening: Paise } => c !== null);

    const saved = categories.reduce((sum, c) => sum + Math.max(0, c.balance), 0);
    const savedAtStart = categories.reduce((sum, c) => sum + Math.max(0, c.opening), 0);
    const remaining = Math.max(0, goal.target_amount - saved);
    const percent = goal.target_amount > 0 ? Math.min(100, (saved / goal.target_amount) * 100) : 0;
    const reached = saved >= goal.target_amount;

    const month = monthOf(today);
    let monthsRemaining: number | null = null;
    let requiredMonthly: Paise | null = null;
    let monthlyFrom: MonthKey | null = null;
    let stillThisMonth: Paise = 0;
    if (goal.target_date) {
      const monthsLeft = Math.max(0, monthsBetween(month, monthOf(goal.target_date)) + 1);
      monthsRemaining = monthsLeft;
      if (monthsLeft > 0 && remaining > 0) {
        // allocate() so the monthly figures sum back to exactly the target.
        const remainingAtStart = Math.max(0, goal.target_amount - savedAtStart);
        const thisMonthShare = allocate(remainingAtStart, monthsLeft)[0] ?? 0;
        const putInThisMonth = saved - savedAtStart;
        if (monthsLeft > 1 && putInThisMonth >= thisMonthShare) {
          // This month's share is covered: the rest goes from next month.
          monthsRemaining = monthsLeft - 1;
          requiredMonthly = allocate(remaining, monthsRemaining)[0] ?? 0;
          monthlyFrom = addMonths(month, 1);
        } else if (thisMonthShare === 0 || putInThisMonth < 0) {
          /*
           * The month opened with the target held, and some has gone since.
           *
           * WEALTH-70 (23-12-2026) · Or it opened short and the envelope holds
           * less now than it did then: money was spent or moved out of it this
           * month. The share was worked out from the opening figure, so what
           * left was in nobody's month: ₹1,20,000 due in six months with
           * ₹60,000 held and ₹5,000 spent read "₹65,000 to go. Putting ₹10,000
           * aside each month for the next 6 gets you there", which ends ₹5,000
           * short. What is left now is spread over the months left instead.
           */
          requiredMonthly = allocate(remaining, monthsLeft)[0] ?? 0;
          monthlyFrom = month;
          stillThisMonth = requiredMonthly;
        } else {
          requiredMonthly = thisMonthShare;
          monthlyFrom = month;
          stillThisMonth = Math.min(remaining, Math.max(0, thisMonthShare - Math.max(0, putInThisMonth)));
        }
      }
    }

    return {
      goal, categories: categories.map(({ id, name, balance }) => ({ id, name, balance })),
      saved, remaining, percent, requiredMonthly, monthsRemaining, monthlyFrom, stillThisMonth, reached,
      reading: describe(goal, saved, remaining, requiredMonthly, monthsRemaining, monthlyFrom, stillThisMonth, month, reached),
    };
  });
}

function describe(
  goal: Goal, saved: Paise, remaining: Paise,
  requiredMonthly: Paise | null, monthsRemaining: number | null, monthlyFrom: MonthKey | null,
  stillThisMonth: Paise, month: MonthKey, reached: boolean,
): string {
  if (reached) {
    return `Done — ${formatPaise(saved)} set aside. Spend it, roll it into something else, or send it back to Ready to Assign.`;
  }
  if (requiredMonthly !== null && monthsRemaining !== null && monthlyFrom !== null) {
    const monthName = (m: MonthKey) => formatMonth(m).split(" ")[0];
    if (monthlyFrom !== month) {
      // This month's share is already in.
      const plan = monthsRemaining === 1
        ? `${formatPaise(requiredMonthly)} in ${monthName(monthlyFrom)}`
        : `${formatPaise(requiredMonthly)} a month from ${monthName(monthlyFrom)}, for ${monthsRemaining} months,`;
      return `${formatPaise(remaining)} to go. This month's share is in; ${plan} gets you there on time.`;
    }
    const more = stillThisMonth > 0 && stillThisMonth < requiredMonthly
      ? ` ${formatPaise(stillThisMonth)} more this month keeps you on track.`
      : "";
    if (monthsRemaining === 1) {
      return `${formatPaise(remaining)} to go, and it's due this month.`;
    }
    return (
      `${formatPaise(remaining)} to go. Putting ${formatPaise(requiredMonthly)} aside each month ` +
      `for the next ${monthsRemaining} gets you there on time.${more}`
    );
  }
  if (goal.target_date && monthsRemaining === 0) {
    return `${formatPaise(remaining)} short, and the date has arrived.`;
  }
  return `${formatPaise(remaining)} to go. No date set, so there is no monthly figure to aim at yet.`;
}

/**
 * F11.4 · Completing a goal offers three things, because the money is real and
 * has to go somewhere: spend it, roll it into a new goal, or return it to
 * Ready to Assign.
 */
export function completeGoal(
  db: DB, actor: Actor, goalId: string,
  resolution: "spend" | "roll" | "release",
  /** What "roll" rolls into: the new goal, measured by the same envelope. */
  next?: { name: string; targetAmount: Paise; targetDate?: IsoDate | null },
): Goal | null {
  return transact(db, () => {
    const goal = getGoal(db, goalId);
    if (!goal) throw new Missing("That goal does not exist.");
    if (goal.completed_at) throw new Refusal(`"${goal.name}" is already completed.`);
    if (resolution === "roll" && !next) throw new Refusal("Name the goal it rolls into, and how much.");

    /*
     * BUDGET-14 · Each choice does what its button says. All three only set
     * completed_at, so "Back to Ready to Assign" left ₹3,000 in the goal's
     * app-managed envelope and Ready to Assign where it was, "Roll into a new
     * goal" made no goal — and the activity log said both had happened.
     */
    const budgetId = goal.budget_id ?? householdBudgetId(db);
    const envelopes = goalCategoryIds(db, goalId);

    // Back to Ready to Assign: un-assign this month what the envelope holds.
    if (resolution === "release") {
      const month = monthOf(todayIST());
      const state = computeBudget(loadEngineInput(db, { through: month, budgetId })).get(month);
      for (const categoryId of envelopes) {
        const balance = state?.categories.get(categoryId)?.balance ?? 0;
        if (balance > 0) {
          setAssigned(db, actor, month, categoryId, (getAssigned(db, month, categoryId) - balance) as Paise);
        }
      }
    }

    execute(db, `UPDATE goals SET completed_at = ? WHERE id = ?`, nowIST(), goalId);
    appendEvent(db, actor, {
      entity: "goal", entityId: goalId, action: "complete",
      before: goal, after: { ...goal, completed_at: nowIST() },
      summary:
        `Completed "${goal.name}" — ` +
        (resolution === "spend" ? "keeping the money where it is to spend"
        : resolution === "roll" ? `rolling the balance into "${next!.name}"`
        : "returning the balance to Ready to Assign"),
    });

    // Roll: the new goal starts from the same envelope, and so from its balance.
    if (resolution === "roll") {
      const rolled = createGoal(db, actor, {
        name: next!.name, targetAmount: next!.targetAmount, targetDate: next!.targetDate ?? null,
        budgetId, categoryIds: envelopes,
      });
      // Kept in step with the goal's name, as editing a goal does.
      if (envelopes.length === 1) renameCategory(db, actor, envelopes[0]!, next!.name);
      return rolled;
    }
    return null;
  });
}

/** F11 · Edit a goal's name, target and (optional) date. Links are unchanged. */
export function updateGoal(
  db: DB, actor: Actor, goalId: string,
  input: { name: string; targetAmount: Paise; targetDate?: IsoDate | null; note?: string | null },
): Goal {
  if (input.targetAmount <= 0) throw new Refusal("A goal needs a target above zero.");
  return transact(db, () => {
    const before = getGoal(db, goalId);
    if (!before) throw new Missing("That goal does not exist.");
    execute(
      db,
      `UPDATE goals SET name = ?, target_amount = ?, target_date = ?, note = ? WHERE id = ?`,
      input.name, input.targetAmount, input.targetDate ?? null, input.note ?? before.note, goalId,
    );
    const after = getGoal(db, goalId)!;
    appendEvent(db, actor, {
      entity: "goal", entityId: goalId, action: "update", before, after,
      summary: `Edited the goal "${input.name}" — ${formatPaise(input.targetAmount)}`,
    });
    return after;
  });
}

export function deleteGoal(db: DB, actor: Actor, goalId: string): void {
  transact(db, () => {
    const goal = getGoal(db, goalId);
    if (!goal) throw new Missing("That goal does not exist.");
    // BUDGET-15 · Recorded so undoing this can link the envelope back.
    const categoryIds = goalCategoryIds(db, goalId);
    execute(db, `DELETE FROM goal_categories WHERE goal_id = ?`, goalId);
    execute(db, `DELETE FROM goals WHERE id = ?`, goalId);
    appendEvent(db, actor, {
      entity: "goal", entityId: goalId, action: "delete", before: { ...goal, categoryIds },
      summary: `Removed the goal "${goal.name}". The money stays in its categories.`,
    });
  });
}

registerUndoHandler("goal", (db, event, actor) => {
  const before = event.before as
    | (Goal & { created_by?: string | null; categoryIds?: string[] })
    | undefined;
  if (!before) {
    execute(db, `DELETE FROM goal_categories WHERE goal_id = ?`, event.entityId!);
    execute(db, `DELETE FROM goals WHERE id = ?`, event.entityId!);
    return `Removed the goal that was added`;
  }
  /*
   * Restore every field, so undoing an edit (name/target/date) or a completion
   * both land back exactly where they were — not just completed_at.
   *
   * BUDGET-15 · And undoing a delete restores whose goal it was. The row came
   * back with no budget_id, which listGoals reads as the household's: Ravi's
   * personal "Secret ring" appeared on Priya's /goals. A goal from before
   * budgets had none and is the household's, as createGoal would have made it.
   */
  const budgetId = before.budget_id ?? householdBudgetId(db);
  execute(
    db,
    `INSERT INTO goals (id,name,target_amount,target_date,note,completed_at,created_at,created_by,budget_id)
     VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name,
         target_amount = excluded.target_amount, target_date = excluded.target_date,
         note = excluded.note, completed_at = excluded.completed_at`,
    before.id, before.name, before.target_amount, before.target_date,
    before.note, before.completed_at, before.created_at, before.created_by ?? null, budgetId,
  );

  /*
   * BUDGET-15 · …and what it was measured by. The links were deleted with the
   * goal and never recorded, so the restored goal read "₹0 of ₹5,000" beside
   * an envelope still holding ₹2,000. The delete route handed that envelope
   * back as an ordinary category in "Savings"; it goes back to being the goal's
   * app-managed envelope. One deleted since, or now in another budget, stays
   * where it is.
   */
  for (const categoryId of before.categoryIds ?? []) {
    const category = queryOne<{ budget_id: string | null; kind: string }>(
      db,
      `SELECT c.budget_id, g.kind FROM categories c JOIN category_groups g ON g.id = c.group_id
        WHERE c.id = ? AND c.deleted_at IS NULL`,
      categoryId,
    );
    if (!category || (category.budget_id ?? householdBudgetId(db)) !== budgetId) continue;
    execute(
      db, `INSERT OR IGNORE INTO goal_categories (goal_id, category_id) VALUES (?,?)`,
      before.id, categoryId,
    );
    if (category.kind !== "internal") {
      moveCategoryToGroup(db, actor, categoryId, goalGroup(db, actor, budgetId).id);
    }
  }
  return `Restored the goal "${before.name}"`;
});
