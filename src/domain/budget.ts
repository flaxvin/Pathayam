/**
 * F3 · Category groups, categories, and the budgeting acts themselves:
 * assigning (R7), moving money (R5) and holding income (R11).
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import {
  appendEvent, registerUndoHandler, undoEvent, getEvent, type Actor, type LoggedEvent,
} from "../core/events.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { nowIST, todayIST, monthOf, addMonths, formatMonth, formatDate, type MonthKey, type IsoDate } from "../core/dates.ts";
import { ENGINE_WINDOW_MONTHS } from "../engine/types.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { householdBudgetId, budgetsFor } from "./budgets.ts";
import { dependantsOf } from "./dependants.ts";
import { monthInReach } from "../engine/repository.ts";

export interface CategoryGroup {
  id: string;
  name: string;
  kind: "normal" | "credit-payments" | "loan-payments" | "internal";
  sort: number;
  hidden_at: string | null;
  /** 15 · Which budget this group and its envelopes belong to. */
  budget_id: string | null;
}

export interface Category {
  id: string;
  group_id: string;
  name: string;
  sort: number;
  hidden_at: string | null;
  deleted_at: string | null;
  note: string | null;
  payment_account_id: string | null;
  /** 15 · Which budget this envelope belongs to. */
  budget_id: string | null;
  /**
   * 15 §3 · Set when this envelope's purpose is another budget: what it holds is
   * money committed there. The receiving budget reads the balance as a claim.
   */
  commits_to_budget_id: string | null;
}

export function createGroup(
  db: DB, actor: Actor, name: string,
  kind: "normal" | "internal" = "normal",
  /**
   * 15 · Which budget the group — and so every envelope in it — belongs to.
   * Defaults to the household's, so a household that never opens a personal
   * budget behaves exactly as it did.
   */
  budgetId?: string,
): CategoryGroup {
  return transact(db, () => {
    const id = newId();
    const sort =
      queryOne<{ n: number }>(db, `SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM category_groups`)?.n ?? 1;
    execute(
      db,
      `INSERT INTO category_groups (id,name,kind,sort,created_at,budget_id)
         VALUES (?,?,?,?,?,?)`,
      id, name, kind, sort, nowIST(), budgetId ?? householdBudgetId(db),
    );
    const group = queryOne<CategoryGroup>(db, `SELECT * FROM category_groups WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "category-group", entityId: id, action: "create", after: group,
      summary: `Added the group "${name}"`,
    });
    return group;
  });
}

export function renameGroup(db: DB, actor: Actor, id: string, name: string): CategoryGroup {
  return transact(db, () => {
    const before = queryOne<CategoryGroup>(db, `SELECT * FROM category_groups WHERE id = ?`, id);
    if (!before) throw new Missing("That group does not exist.");
    execute(db, `UPDATE category_groups SET name = ? WHERE id = ?`, name, id);
    const after = queryOne<CategoryGroup>(db, `SELECT * FROM category_groups WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "category-group", entityId: id, action: "rename", before, after,
      summary: `Renamed the group "${before.name}" to "${name}"`,
    });
    return after;
  });
}

/**
 * Delete a category group, which must be empty.
 *
 * Empty because the alternative is worse in both directions: deleting the
 * envelopes with it would destroy balances and history at one click, and
 * orphaning them would leave money in envelopes no screen renders. Emptying it
 * first is one drag per envelope and is a decision about each of them.
 *
 * App-managed groups — a card's payment envelopes, a loan's, a goal's — are not
 * the household's to delete: the app puts them back the moment the thing they
 * belong to still exists.
 */
export function deleteGroup(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = queryOne<CategoryGroup>(db, `SELECT * FROM category_groups WHERE id = ?`, id);
    if (!before) throw new Refusal("That group does not exist.");
    if (before.kind !== "normal") {
      throw new Refusal(
        `"${before.name}" is kept by the app — it holds the envelopes for cards, ` +
        `loans or goals — so it cannot be deleted by hand. It goes when the last ` +
        `of those does.`,
      );
    }

    const held = queryAll<{ name: string }>(
      db, `SELECT name FROM categories WHERE group_id = ? AND deleted_at IS NULL`, id,
    );
    if (held.length > 0) {
      throw new Refusal(
        `"${before.name}" still holds ${held.length === 1 ? "an envelope" : `${held.length} envelopes`} ` +
        `(${held.slice(0, 3).map((c) => c.name).join(", ")}${held.length > 3 ? "…" : ""}). ` +
        `Move or delete ${held.length === 1 ? "it" : "them"} first — deleting a group ` +
        `should never be a way to lose money you had put aside.`,
      );
    }

    /*
     * The envelopes that were deleted are still here.
     *
     * `deleteCategory` soft-deletes — the row stays so that transactions filed
     * against it keep meaning something — and the row still points at this
     * group. The check above only counts live envelopes, so a group whose last
     * envelope had been deleted looked empty, and the DELETE below hit a
     * foreign key and reached the household as "Something went wrong". That is
     * the most ordinary sequence there is: delete the envelope, then delete the
     * group it was the only thing in. It meant such a group could never be
     * deleted at all.
     *
     * A tombstone nothing refers to any more is just a tombstone, so it goes
     * with the group. One that still has transactions behind it is history, and
     * history is the thing this app does not throw away — so that is refused,
     * by name, with something the household can actually do about it.
     */
    const tombstones = queryAll<{ id: string; name: string }>(
      db, `SELECT id, name FROM categories WHERE group_id = ? AND deleted_at IS NOT NULL`, id,
    );

    /*
     * BUDGET-21 · Everything that can point at an envelope, not just spending.
     * Only transactions and split lines were counted, so a tombstone a schedule
     * or an even-call still named passed the check and the DELETE below hit a
     * foreign key — "Something went wrong". categoryDependants reads the
     * schema's own foreign keys, so a table added later is covered too.
     */
    const stillUsed = tombstones
      .map((c) => ({ ...c, by: categoryDependants(db, c.id).filter((w) => w !== STAGED_WORDS) }))
      .filter((c) => c.by.length > 0);
    if (stillUsed.length > 0) {
      const by = [...new Set(stillUsed.flatMap((c) => c.by))];
      throw new Refusal(
        `"${before.name}" holds ${stillUsed.length === 1 ? "a deleted envelope" : "deleted envelopes"} ` +
        `(${stillUsed.slice(0, 3).map((c) => c.name).join(", ")}${stillUsed.length > 3 ? "…" : ""}) ` +
        `that ${by.join(", ")} still point at. Point those somewhere else first — the ` +
        `group is the last thing saying where they used to go.`,
      );
    }

    /*
     * BUDGET-21 · An import's proposed envelope is a suggestion (N9), and one
     * for an envelope that no longer exists suggests nothing. A row stays in
     * staged_transactions after it is approved or rejected, so without this a
     * tombstone any import had ever proposed kept its group for good. What is
     * cleared is written down, and the group's undo puts it back.
     */
    const proposals = tombstones.flatMap((c) =>
      queryAll<{ id: string; category_id: string }>(
        db, `SELECT id, category_id FROM staged_transactions WHERE category_id = ?`, c.id,
      ),
    );
    for (const p of proposals) {
      execute(db, `UPDATE staged_transactions SET category_id = NULL WHERE id = ?`, p.id);
    }

    /*
     * BUDGET-9 · The tombstones are written down before they go. An envelope's
     * delete stays undoable from the log after its group has gone, and undoing
     * it then UPDATEd a row that no longer existed — "Restored" over nothing,
     * or, with its assignments to put back, a foreign key and a 500. Undoing
     * this delete puts them back with the group, and the envelope's own undo
     * works again from there.
     */
    const purged = queryAll<Record<string, unknown>>(
      db, `SELECT * FROM categories WHERE group_id = ? AND deleted_at IS NOT NULL`, id,
    );
    for (const c of tombstones) {
      execute(db, `DELETE FROM categories WHERE id = ?`, c.id);
    }

    execute(db, `DELETE FROM category_groups WHERE id = ?`, id);
    appendEvent(db, actor, {
      entity: "category-group", entityId: id, action: "delete", before,
      after: { tombstones: purged, proposals },
      summary: `Deleted the empty group "${before.name}"`,
    });
  });
}

export function createCategory(
  db: DB, actor: Actor, input: { groupId: string; name: string; note?: string },
): Category {
  return transact(db, () => {
    // A missing group is a 404, not the foreign key's 500 (BUDGET-7).
    const group = queryOne<{ budget_id: string | null }>(
      db, `SELECT budget_id FROM category_groups WHERE id = ?`, input.groupId,
    );
    if (!group) throw new Missing("That group does not exist.");
    const id = newId();
    const sort =
      queryOne<{ n: number }>(
        db, `SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM categories WHERE group_id = ?`, input.groupId,
      )?.n ?? 1;
    execute(
      db,
      `INSERT INTO categories (id,group_id,name,sort,note,created_at,budget_id)
         VALUES (?,?,?,?,?,?,?)`,
      id, input.groupId, input.name, sort, input.note ?? null, nowIST(),
      // 15 · A new envelope joins the budget its group is in, which is the
      // household's unless somebody moved the group.
      group.budget_id ?? householdBudgetId(db),
    );
    const category = queryOne<Category>(db, `SELECT * FROM categories WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "category", entityId: id, action: "create", after: category,
      summary: `Added the category "${input.name}"`,
    });
    return category;
  });
}

export function listCategories(
  db: DB,
  opts: {
    includeHidden?: boolean;
    budgetId?: string;
    /**
     * 15 · Who is asking. "Nobody sees anybody else's accounts, balances or
     * other envelopes" is what the household screen promises in those words,
     * and an envelope list that offers another member's private categories
     * breaks it — the review queue was offering Ravi's "Books and courses" to
     * everybody, and the payees screen was naming it as where a payee's money
     * usually goes.
     *
     * Visible means the household's budget and the viewer's own. Omitted means
     * every budget, which is what the engine, the month close and an export
     * want.
     */
    viewerMemberId?: string | null;
  } = {},
): Category[] {
  const visible = opts.viewerMemberId === undefined
    ? null
    : budgetsFor(db, opts.viewerMemberId ?? null).map((b) => b.id);

  return queryAll<Category>(
    db,
    `SELECT c.* FROM categories c JOIN category_groups g ON g.id = c.group_id
      WHERE c.deleted_at IS NULL ${opts.includeHidden ? "" : "AND c.hidden_at IS NULL"}
        ${opts.budgetId ? "AND c.budget_id = ?" : ""}
        ${visible ? `AND (c.budget_id IS NULL OR c.budget_id IN (${visible.map(() => "?").join(",")}))` : ""}
      ORDER BY g.sort, c.sort, c.name`,
    ...(opts.budgetId ? [opts.budgetId] : []),
    ...(visible ?? []),
  );
}

/** The budgets a member may see at all: the household's, and their own. */
export function visibleBudgetIds(db: DB, viewerMemberId: string | null): Set<string> {
  return new Set(budgetsFor(db, viewerMemberId).map((b) => b.id));
}

export function listGroups(db: DB, budgetId?: string): CategoryGroup[] {
  return queryAll<CategoryGroup>(
    db,
    `SELECT * FROM category_groups
       ${budgetId ? "WHERE budget_id = ?" : ""}
      ORDER BY sort, name`,
    ...(budgetId ? [budgetId] : []),
  );
}

export function getCategory(db: DB, id: string): Category | null {
  return queryOne<Category>(db, `SELECT * FROM categories WHERE id = ?`, id);
}

/** Move a category into another group (used to un-manage a goal's envelope). */
export function moveCategoryToGroup(db: DB, actor: Actor, id: string, groupId: string): void {
  transact(db, () => {
    const before = getCategory(db, id);
    if (!before) throw new Missing("That category does not exist.");

    /*
     * D16 · A group decides which budget its envelopes are shown in, but the
     * envelope's own budget_id decides whose money it is. Moving the
     * household's A (₹400 assigned, ₹300 spent) into a group in Ravi's budget
     * kept it the household's: the household grid lost the row while its Ready
     * to Assign still netted A's ₹100, and Ravi's grid showed an envelope that
     * was not his. Moving an envelope between budgets is a transfer of money,
     * not a regrouping.
     */
    const group = queryOne<{ budget_id: string | null }>(
      db, `SELECT budget_id FROM category_groups WHERE id = ?`, groupId,
    );
    if (!group) throw new Missing("That group does not exist.");
    const from = queryOne<{ budget_id: string | null }>(
      db, `SELECT budget_id FROM category_groups WHERE id = ?`, before.group_id,
    );
    const household = householdBudgetId(db);
    if ((group.budget_id ?? household) !== (from?.budget_id ?? household)) {
      throw new Refusal(
        `That group is in a different budget. An envelope stays in its own budget — ` +
        `move the money instead, then use an envelope over there.`,
      );
    }

    execute(db, `UPDATE categories SET group_id = ? WHERE id = ?`, groupId, id);
    appendEvent(db, actor, {
      entity: "category", entityId: id, action: "move",
      before, after: getCategory(db, id),
      summary: `Moved "${before.name}" to another group`,
    });
  });
}

/**
 * F3.6 · Move a category one place up or down within its group. Renumbers the
 * group to a clean sequence and swaps the two positions, so the order is always
 * well-defined and a repeated nudge keeps working. Undoes as one step.
 */
export function reorderCategory(
  db: DB, actor: Actor, id: string, direction: "up" | "down",
): void {
  transact(db, () => {
    const cat = getCategory(db, id);
    if (!cat) throw new Missing("That category does not exist.");
    const sibs = queryAll<{ id: string }>(
      db, `SELECT id FROM categories WHERE group_id = ? AND deleted_at IS NULL ORDER BY sort, name`,
      cat.group_id,
    ).map((r) => r.id);
    const i = sibs.indexOf(id);
    const j = direction === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= sibs.length) return; // at the edge — nothing to do
    const a = sibs[i]!, b = sibs[j]!;
    sibs.forEach((cid, k) => execute(db, `UPDATE categories SET sort = ? WHERE id = ?`, k, cid));
    execute(db, `UPDATE categories SET sort = ? WHERE id = ?`, j, a);
    execute(db, `UPDATE categories SET sort = ? WHERE id = ?`, i, b);
    appendEvent(db, actor, {
      entity: "category-order", entityId: id, action: "reorder",
      before: { a, aSort: i, b, bSort: j },
      summary: `Moved "${cat.name}" ${direction}`,
    });
  });
}

/** F3.6 · Move a category group one place up or down. */
export function reorderGroup(
  db: DB, actor: Actor, id: string, direction: "up" | "down",
): void {
  transact(db, () => {
    /*
     * 15 · Renumber within the group's own budget. Renumbering across all of
     * them would let one budget's groups take sort values that interleave with
     * another's, and a nudge in one grid would shuffle the other.
     */
    const budget = queryOne<{ budget_id: string | null }>(
      db, `SELECT budget_id FROM category_groups WHERE id = ?`, id,
    )?.budget_id ?? householdBudgetId(db);
    const groups = queryAll<{ id: string; name: string }>(
      db,
      `SELECT id, name FROM category_groups WHERE budget_id = ? ORDER BY sort, name`,
      budget,
    );
    const i = groups.findIndex((g) => g.id === id);
    const j = direction === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= groups.length) return;
    groups.forEach((g, k) => execute(db, `UPDATE category_groups SET sort = ? WHERE id = ?`, k, g.id));
    execute(db, `UPDATE category_groups SET sort = ? WHERE id = ?`, j, groups[i]!.id);
    execute(db, `UPDATE category_groups SET sort = ? WHERE id = ?`, i, groups[j]!.id);
    appendEvent(db, actor, {
      entity: "group-order", entityId: id, action: "reorder",
      before: { a: groups[i]!.id, aSort: i, b: groups[j]!.id, bSort: j },
      summary: `Moved the group "${groups[i]!.name}" ${direction}`,
    });
  });
}

export function renameCategory(db: DB, actor: Actor, id: string, name: string): Category {
  return transact(db, () => {
    const before = getCategory(db, id);
    if (!before) throw new Missing("That category does not exist.");
    execute(db, `UPDATE categories SET name = ? WHERE id = ?`, name, id);
    const after = getCategory(db, id)!;
    appendEvent(db, actor, {
      entity: "category", entityId: id, action: "rename", before, after,
      summary: `Renamed "${before.name}" to "${name}"`,
    });
    return after;
  });
}

/** F3.2: a hidden category keeps its balance and history but leaves the totals. */
export function setCategoryHidden(db: DB, actor: Actor, id: string, hidden: boolean): void {
  transact(db, () => {
    const before = getCategory(db, id);
    if (!before) throw new Missing("That category does not exist.");
    if (before.payment_account_id && hidden) {
      throw new Refusal("A card's payment category cannot be hidden while the account is open.");
    }
    execute(db, `UPDATE categories SET hidden_at = ? WHERE id = ?`, hidden ? nowIST() : null, id);
    appendEvent(db, actor, {
      entity: "category", entityId: id, action: hidden ? "hide" : "unhide", before,
      after: getCategory(db, id),
      summary: `${hidden ? "Hid" : "Unhid"} "${before.name}"`,
    });
  });
}

/**
 * D2 · Where a deleted envelope's history may go.
 *
 * The remap target was not checked at all. ₹1,000 of spending remapped onto a
 * card's payment envelope disappeared from the budget — that envelope's
 * activity is derived from the card (R6), so spending filed to it is read by
 * nothing — and the identity was out by −₹1,000 from 2025-02. A commitment
 * envelope is the same (its balance is the claim between two budgets), and a
 * deleted envelope, another budget's, or the envelope itself are no better.
 */
function refuseHistoryTarget(db: DB, from: Category, targetId: string): void {
  const target = getCategory(db, targetId);
  if (!target || target.deleted_at || targetId === from.id) {
    throw new Refusal("Pick another envelope, still in use, to move the history to.");
  }
  if (target.payment_account_id) {
    throw new Refusal(
      `"${target.name}" is a card's payment envelope — it fills itself from spending on ` +
      `that card, so history moved into it would be counted nowhere. Pick another envelope.`,
    );
  }
  if (target.commits_to_budget_id) {
    throw new Refusal(
      `"${target.name}" holds what one budget has set aside for another, so spending ` +
      `is not filed to it. Pick another envelope.`,
    );
  }
  const budgetOf = (groupId: string) =>
    queryOne<{ budget_id: string | null }>(
      db, `SELECT budget_id FROM category_groups WHERE id = ?`, groupId,
    )?.budget_id ?? null;
  if (budgetOf(from.group_id) !== budgetOf(target.group_id)) {
    throw new Refusal(
      "That envelope belongs to a different budget. Move the history to one in the same budget.",
    );
  }
}

/** D11 · Recorded on a delete event: everything the delete removed or moved. */
/** BUDGET-8 · What a merge moved from the loser to the winner, by id. */
interface MergeTaken {
  assignments: { month: string; amount: number }[];
  target: Record<string, unknown> | null;
  /** True when the loser's target became the winner's (the winner had none). */
  targetMoved: boolean;
  transactionIds: string[];
  splitIds: string[];
  stagedIds: string[];
  scheduleIds: string[];
  /** ENG-4 · Optional: merges logged before it was recorded have none. */
  scheduleSplitIds?: string[];
  /** ENG-4 · The rules as they read before the merge repointed them. */
  rules?: RuleJson[];
  loanIds: string[];
  /** ENG-10 · Insurance policies paid from the loser. Absent on older events. */
  insurancePolicyIds?: string[];
  evenCallEnvelopeIds: string[];
  evenCallGivingIds: string[];
  goalIds: string[];
  /** Goals the merge newly linked to the winner. */
  goalIdsAdded: string[];
}

interface DeleteTaken {
  remapTo: string | null;
  assignments: { month: string; amount: number }[];
  target: Record<string, unknown> | null;
  transactionIds: string[];
  splitIds: string[];
  /** Rules re-pointed at `remapTo`, as they were. Absent on older events. */
  rules?: RuleJson[];
  /** Schedules, schedule lines and waiting imported rows moved to `remapTo`. Absent on older events. */
  scheduleIds?: string[];
  scheduleSplitIds?: string[];
  stagedIds?: string[];
  /** Balances called even that were spent from it, moved to `remapTo`. Absent on older events. */
  evenCallIds?: string[];
  /**
   * ENG-10 · Insurance policies paid from it: moved to `remapTo`, or cleared
   * when there is none. Absent on older events.
   */
  insurancePolicyIds?: string[];
}

interface RuleJson { id: string; name: string; conditions_json: string; actions_json: string }

/** Rules whose conditions or actions name this envelope. Ids are UUIDs, so a quoted match is exact. */
function rulesNaming(db: DB, categoryId: string): RuleJson[] {
  const needle = `"${categoryId}"`;
  return queryAll<RuleJson>(
    db,
    `SELECT id, name, conditions_json, actions_json FROM rules
      WHERE instr(actions_json, ?) > 0 OR instr(conditions_json, ?) > 0`,
    needle, needle,
  );
}

const renameIn = (json: string, from: string, to: string): string =>
  json.split(`"${from}"`).join(`"${to}"`);

/**
 * A rule follows its envelope, the way the envelope's history does.
 *
 * Merging and remapping moved transactions, splits, queued rows and schedules
 * and left `rules.actions_json` naming the envelope that was gone. /rules hides
 * a rule whose envelope is not in the live view, so it vanished from the one
 * page that could remove it — and went on filing every Swiggy import into the
 * dead envelope, where approving it was refused, and "Apply to existing" wrote
 * the dead id straight onto transactions and broke the identity.
 */
function repointRules(db: DB, fromId: string, toId: string): RuleJson[] {
  const rules = rulesNaming(db, fromId);
  for (const r of rules) {
    execute(
      db, `UPDATE rules SET conditions_json = ?, actions_json = ? WHERE id = ?`,
      renameIn(r.conditions_json, fromId, toId), renameIn(r.actions_json, fromId, toId), r.id,
    );
  }
  return rules;
}

/**
 * F3.3: deleting requires reassigning the balance and offers to remap history.
 * The balance must be dealt with by the caller first — this refuses rather than
 * silently stranding money.
 */
export function deleteCategory(
  db: DB, actor: Actor, id: string,
  opts: { remapTo?: string | null; currentBalance: Paise },
): void {
  transact(db, () => {
    const before = getCategory(db, id);
    if (!before) throw new Missing("That category does not exist.");
    if (before.payment_account_id) {
      throw new Refusal("A card's payment category cannot be deleted while the account exists (R6).");
    }
    /*
     * The route guards a commitment envelope (guardCommitmentEnvelope) but the
     * domain did not, so any other caller could delete the envelope that
     * carries the claim between two budgets — the D12 hole by another door.
     */
    if (before.commits_to_budget_id) {
      throw new Refusal(
        `"${before.name}" is what the other budget is counting on, so it cannot be ` +
        `deleted. Move money out of it instead.`,
      );
    }
    if (opts.currentBalance !== 0) {
      throw new Refusal(
        `"${before.name}" still holds ${formatPaise(opts.currentBalance)}. Move it somewhere else first.`,
      );
    }

    /*
     * D1 · "Holds nothing" is not "has no history".
     *
     * Deleting purges the envelope's assignments, and the engine stops reading a
     * deleted envelope — but spending filed to it stays filed to it. ₹1,000
     * assigned and ₹1,000 spent left a balance of ₹0, so the delete went through;
     * Ready to Assign then got the ₹1,000 back (the assignment was gone) while
     * the bank still showed it spent, and the identity was out by −₹1,000 in
     * every month from then on. With history the spending has to go somewhere:
     * a remap names where, and Merge does the same with the money and target
     * too. Trashed rows count — restoring one would file it to nothing.
     */
    /*
     * A rule filing into the envelope needs somewhere to file once it is gone.
     * A remap is that somewhere; without one the rule would be left naming a
     * deleted envelope, hidden from /rules and still firing on every import.
     */
    if (!opts.remapTo) {
      const rules = rulesNaming(db, id);
      if (rules.length > 0) {
        throw new Refusal(
          `The rule${rules.length === 1 ? "" : "s"} ${rules.map((r) => `"${r.name}"`).join(", ")} ` +
          `file${rules.length === 1 ? "s" : ""} into "${before.name}". Choose an envelope for ` +
          `its history to move to, and ${rules.length === 1 ? "that rule follows" : "they follow"} ` +
          `it — or delete ${rules.length === 1 ? "the rule" : "them"} first.`,
        );
      }
    }
    /*
     * IMPORTS-SCHEDULES-31 · A schedule filed into the envelope, the same.
     * Left behind, it named a deleted envelope and every "Mark paid" after
     * was refused ('"Streaming old" has been deleted.'). With a remap it
     * follows the history below; without one there is nowhere for it to go.
     */
    if (!opts.remapTo) {
      const schedules = queryAll<{ name: string }>(
        db,
        `SELECT name FROM schedules WHERE category_id = ?
          UNION SELECT s.name FROM schedule_splits l JOIN schedules s ON s.id = l.schedule_id
                WHERE l.category_id = ?
          ORDER BY name`,
        id, id,
      );
      if (schedules.length > 0) {
        throw new Refusal(
          `The schedule${schedules.length === 1 ? "" : "s"} ${schedules.map((r) => `"${r.name}"`).join(", ")} ` +
          `${schedules.length === 1 ? "is" : "are"} filed to "${before.name}". Choose an envelope for its ` +
          `history to move to, and ${schedules.length === 1 ? "that schedule follows" : "they follow"} it — ` +
          `or file ${schedules.length === 1 ? "it" : "them"} elsewhere first.`,
        );
      }
    }
    if (!opts.remapTo) {
      // A balance called even is spent from an envelope with no transaction
      // behind it, so it is history the same as one (squaring-up.ts).
      const history = queryOne<{ n: number }>(
        db,
        `SELECT (SELECT COUNT(*) FROM transactions WHERE category_id = ?)
              + (SELECT COUNT(*) FROM transaction_splits WHERE category_id = ?)
              + (SELECT COUNT(*) FROM even_calls WHERE giving_category_id = ?) AS n`,
        id, id, id,
      )?.n ?? 0;
      if (history > 0) {
        throw new Refusal(
          `"${before.name}" has spending filed to it, so deleting it would hand back ` +
          `every rupee ever assigned to it while the spending stayed. Merge it into ` +
          `another envelope instead — its history goes with it.`,
        );
      }
    }

    /*
     * D11 · What the delete takes, recorded so its undo can give it back.
     * Undo used to reset the category's columns and say "Restored" while its
     * assignments stayed purged and its remapped history stayed in the other
     * envelope: ₹50 assigned and ₹50 spent in A, deleted with a remap to B, came
     * back as A ₹0 and B overspent by ₹50 in 2025-03.
     */
    const taken: DeleteTaken = {
      remapTo: opts.remapTo ?? null,
      assignments: queryAll<{ month: string; amount: number }>(
        db, `SELECT month, amount FROM assignments WHERE category_id = ?`, id,
      ),
      target: queryOne<Record<string, unknown>>(db, `SELECT * FROM targets WHERE category_id = ?`, id),
      transactionIds: [],
      splitIds: [],
    };

    if (opts.remapTo) {
      refuseHistoryTarget(db, before, opts.remapTo);
      taken.transactionIds = queryAll<{ id: string }>(
        db, `SELECT id FROM transactions WHERE category_id = ?`, id,
      ).map((r) => r.id);
      taken.splitIds = queryAll<{ id: string }>(
        db, `SELECT id FROM transaction_splits WHERE category_id = ?`, id,
      ).map((r) => r.id);
      execute(db, `UPDATE transactions SET category_id = ? WHERE category_id = ?`, opts.remapTo, id);
      execute(db, `UPDATE transaction_splits SET category_id = ? WHERE category_id = ?`, opts.remapTo, id);
      taken.rules = repointRules(db, id, opts.remapTo);

      const ids = (sql: string) => queryAll<{ id: string }>(db, sql, id).map((r) => r.id);
      taken.scheduleIds = ids(`SELECT id FROM schedules WHERE category_id = ?`);
      taken.scheduleSplitIds = ids(`SELECT id FROM schedule_splits WHERE category_id = ?`);
      taken.stagedIds = ids(`SELECT id FROM staged_transactions WHERE category_id = ? AND status = 'pending'`);
      execute(db, `UPDATE schedules SET category_id = ? WHERE category_id = ?`, opts.remapTo, id);
      execute(db, `UPDATE schedule_splits SET category_id = ? WHERE category_id = ?`, opts.remapTo, id);
      execute(db, `UPDATE staged_transactions SET category_id = ? WHERE category_id = ? AND status = 'pending'`,
        opts.remapTo, id);
      taken.evenCallIds = ids(`SELECT id FROM even_calls WHERE giving_category_id = ?`);
      execute(db, `UPDATE even_calls SET giving_category_id = ? WHERE giving_category_id = ?`, opts.remapTo, id);
    }
    /*
     * ENG-10 · A policy paid from it would name a deleted envelope. It follows
     * the remap, or with none is left with no envelope (the field is optional).
     */
    taken.insurancePolicyIds = queryAll<{ id: string }>(
      db, `SELECT id FROM insurance_policies WHERE category_id = ?`, id,
    ).map((r) => r.id);
    execute(db, `UPDATE insurance_policies SET category_id = ? WHERE category_id = ?`, opts.remapTo ?? null, id);
    execute(db, `DELETE FROM assignments WHERE category_id = ?`, id);
    execute(db, `DELETE FROM targets WHERE category_id = ?`, id);
    execute(db, `UPDATE categories SET deleted_at = ? WHERE id = ?`, nowIST(), id);

    appendEvent(db, actor, {
      entity: "category", entityId: id, action: "delete", before, after: taken,
      summary: opts.remapTo
        ? `Deleted "${before.name}" and moved its history to another category`
        : `Deleted "${before.name}"`,
    });
  });
}

/**
 * F3.4 · Set (or replace) a category's target — what it should hold. Two shapes
 * cover almost everything a household sets by hand: a flat **monthly** amount,
 * and **by a date** (put aside X by then). The target drives the underfunded
 * figure, auto-assign and the target bar; before this it could only be set by
 * the first-run template and never edited.
 */
export function setTarget(
  db: DB, actor: Actor, categoryId: string,
  input: { type: "monthly" | "refill" | "by-date"; amount: Paise; targetDate?: IsoDate | null },
): void {
  transact(db, () => {
    const category = getCategory(db, categoryId);
    if (!category) throw new Missing("That category does not exist.");
    if (input.amount <= 0) throw new Refusal("A target needs an amount above zero.");
    if (input.type === "by-date" && !input.targetDate) {
      throw new Refusal("A by-date target needs a date.");
    }
    const before = queryOne(db, `SELECT * FROM targets WHERE category_id = ?`, categoryId);
    execute(
      db,
      `INSERT INTO targets (category_id,type,amount,target_date,created_at,updated_at)
       VALUES (?,?,?,?,?,?)
         ON CONFLICT(category_id) DO UPDATE SET type = excluded.type,
           amount = excluded.amount, target_date = excluded.target_date,
           updated_at = excluded.updated_at`,
      categoryId, input.type, input.amount, input.targetDate ?? null, nowIST(), nowIST(),
    );
    appendEvent(db, actor, {
      entity: "target", entityId: categoryId, action: before ? "update" : "create",
      before, after: queryOne(db, `SELECT * FROM targets WHERE category_id = ?`, categoryId),
      summary:
        `Set ${category.name}'s target to ${formatPaise(input.amount)}` +
        (input.type === "by-date" ? ` by ${formatDate(input.targetDate!)}`
          : input.type === "refill" ? ", refilled up to" : " a month"),
    });
  });
}

/**
 * Merge one category into another: everything the loser holds, did and was
 * promised becomes the winner's, and the loser goes away.
 *
 * This is not `deleteCategory` with a remap. Delete insists the balance is
 * already zero and only moves transactions; a merge is what you reach for when
 * two envelopes turned out to be the same envelope, and the balance is exactly
 * the thing that has to survive.
 *
 * ## Why the assignments are summed rather than updated
 *
 * `assignments` is keyed `(month, category_id)`. If both categories were
 * assigned to in the same month — which is the normal case for two categories
 * anyone would want to merge — a plain `UPDATE ... SET category_id` either
 * violates that key or, with the wrong conflict clause, silently keeps one row
 * and drops the other. Dropping it would take money out of the ledger without
 * taking it out of any account, and the identity
 *
 *   accounts = categories + ready-to-assign + held
 *
 * would break by exactly the amount discarded. So the two rows are added.
 *
 * ## What it refuses
 *
 * A card's payment category, on either side. Its activity is derived from the
 * card account rather than stored (R6), so a merged one would either lose that
 * link or give the winner a second one.
 *
 * A merge across budgets. Categories belong to groups, groups belong to a
 * budget, and two budgets are two people's money — moving a balance between
 * them is not a rename, it is a transfer, and it would move a private
 * envelope's contents into the shared budget where everybody can see it.
 */
export function mergeCategories(db: DB, actor: Actor, loserId: string, winnerId: string): void {
  if (loserId === winnerId) throw new Refusal("Pick two different categories.");

  transact(db, () => {
    const loser = getCategory(db, loserId);
    const winner = getCategory(db, winnerId);
    if (!loser || loser.deleted_at) throw new Refusal("That category does not exist.");
    if (!winner || winner.deleted_at) throw new Refusal("That category does not exist.");

    if (loser.payment_account_id || winner.payment_account_id) {
      throw new Refusal(
        "A card's payment category cannot be merged. Its balance is what funds that card, and the app derives it from the account (R6).",
      );
    }
    // D2 / D8 · Merging into a commitment envelope files the loser's spending
    // to it, which the claim between the budgets cannot absorb; merging one
    // away deletes it (the route guards that side; the domain now does too).
    if (winner.commits_to_budget_id || loser.commits_to_budget_id) {
      throw new Refusal(
        `"${(winner.commits_to_budget_id ? winner : loser).name}" holds what one budget ` +
        `has set aside for another, so it cannot be merged. Pick another envelope.`,
      );
    }

    const budgetOf = (groupId: string) =>
      queryOne<{ budget_id: string | null }>(
        db, `SELECT budget_id FROM category_groups WHERE id = ?`, groupId,
      )?.budget_id ?? null;
    if (budgetOf(loser.group_id) !== budgetOf(winner.group_id)) {
      throw new Refusal(
        "Those two categories belong to different budgets. Merging them would move one person's money into another's.",
      );
    }

    /*
     * BUDGET-8 · What the merge moves, written down so undoing it can move it
     * back. Undo used to reset the loser's row and say "Restored": Eating out
     * came back empty — no money, no transactions, no target — while
     * Groceries kept its ₹300 on top of its own ₹500.
     */
    const ids = (sql: string) => queryAll<{ id: string }>(db, sql, loserId).map((r) => r.id);
    const merged: MergeTaken = {
      assignments: queryAll<{ month: string; amount: number }>(
        db, `SELECT month, amount FROM assignments WHERE category_id = ?`, loserId,
      ),
      target: queryOne<Record<string, unknown>>(db, `SELECT * FROM targets WHERE category_id = ?`, loserId),
      targetMoved: false,
      transactionIds: ids(`SELECT id FROM transactions WHERE category_id = ?`),
      splitIds: ids(`SELECT id FROM transaction_splits WHERE category_id = ?`),
      stagedIds: ids(`SELECT id FROM staged_transactions WHERE category_id = ?`),
      scheduleIds: ids(`SELECT id FROM schedules WHERE category_id = ?`),
      scheduleSplitIds: ids(`SELECT id FROM schedule_splits WHERE category_id = ?`),
      loanIds: ids(`SELECT id FROM loans WHERE payment_category_id = ?`),
      insurancePolicyIds: ids(`SELECT id FROM insurance_policies WHERE category_id = ?`),
      evenCallEnvelopeIds: ids(`SELECT id FROM even_calls WHERE envelope_id = ?`),
      evenCallGivingIds: ids(`SELECT id FROM even_calls WHERE giving_category_id = ?`),
      goalIds: ids(`SELECT goal_id AS id FROM goal_categories WHERE category_id = ?`),
      goalIdsAdded: queryAll<{ id: string }>(
        db,
        `SELECT goal_id AS id FROM goal_categories WHERE category_id = ?
           AND goal_id NOT IN (SELECT goal_id FROM goal_categories WHERE category_id = ?)`,
        loserId, winnerId,
      ).map((r) => r.id),
    };

    /*
     * Assignments: added, month by month. ON CONFLICT is what keeps the
     * identity — see above.
     */
    execute(
      db,
      `INSERT INTO assignments (month, category_id, amount, updated_at)
       SELECT month, ?, amount, ? FROM assignments WHERE category_id = ?
         ON CONFLICT(month, category_id)
         DO UPDATE SET amount = assignments.amount + excluded.amount,
                       updated_at = excluded.updated_at`,
      winnerId, nowIST(), loserId,
    );
    execute(db, `DELETE FROM assignments WHERE category_id = ?`, loserId);

    // History, and anything that merely points at a category.
    execute(db, `UPDATE transactions SET category_id = ? WHERE category_id = ?`, winnerId, loserId);
    execute(db, `UPDATE transaction_splits SET category_id = ? WHERE category_id = ?`, winnerId, loserId);
    execute(db, `UPDATE staged_transactions SET category_id = ? WHERE category_id = ?`, winnerId, loserId);
    execute(db, `UPDATE schedules SET category_id = ? WHERE category_id = ?`, winnerId, loserId);
    // A split schedule's lines too, or its next Mark paid files into the loser.
    execute(db, `UPDATE schedule_splits SET category_id = ? WHERE category_id = ?`, winnerId, loserId);
    execute(db, `UPDATE loans SET payment_category_id = ? WHERE payment_category_id = ?`, winnerId, loserId);
    // ENG-10 · A policy's premium envelope, or it names the merged-away one.
    execute(db, `UPDATE insurance_policies SET category_id = ? WHERE category_id = ?`, winnerId, loserId);
    execute(db, `UPDATE even_calls SET envelope_id = ? WHERE envelope_id = ?`, winnerId, loserId);
    execute(db, `UPDATE even_calls SET giving_category_id = ? WHERE giving_category_id = ?`, winnerId, loserId);
    merged.rules = repointRules(db, loserId, winnerId);

    // A goal can name both; (goal_id, category_id) is a key, so insert what is
    // missing and drop the rest rather than colliding.
    execute(
      db,
      `INSERT OR IGNORE INTO goal_categories (goal_id, category_id)
       SELECT goal_id, ? FROM goal_categories WHERE category_id = ?`,
      winnerId, loserId,
    );
    execute(db, `DELETE FROM goal_categories WHERE category_id = ?`, loserId);

    /*
     * Targets: the winner's stands. Two targets cannot both apply, and the
     * category being kept is the one whose intent was meant to survive — so
     * the loser's is taken only when the winner has none.
     */
    const winnerTarget = queryOne(db, `SELECT category_id FROM targets WHERE category_id = ?`, winnerId);
    if (!winnerTarget) {
      merged.targetMoved = merged.target !== null;
      execute(db, `UPDATE targets SET category_id = ? WHERE category_id = ?`, winnerId, loserId);
    }
    execute(db, `DELETE FROM targets WHERE category_id = ?`, loserId);

    /*
     * The rollup cache is keyed by category and is now wrong for both of them.
     * It is derived from the ledger, so throwing the whole thing away costs one
     * rebuild — which is what the migration that introduced it does too.
     */
    execute(db, `DELETE FROM month_rollups`);
    execute(db, `DELETE FROM month_rollup_state`);

    execute(db, `UPDATE categories SET deleted_at = ? WHERE id = ?`, nowIST(), loserId);

    appendEvent(db, actor, {
      entity: "category", entityId: loserId, action: "merge", before: loser, after: { ...winner, merged },
      summary: `Merged "${loser.name}" into "${winner.name}"`,
    });
  });
}

export function clearTarget(db: DB, actor: Actor, categoryId: string): void {
  transact(db, () => {
    const before = queryOne(db, `SELECT * FROM targets WHERE category_id = ?`, categoryId);
    if (!before) return;
    const category = getCategory(db, categoryId);
    execute(db, `DELETE FROM targets WHERE category_id = ?`, categoryId);
    appendEvent(db, actor, {
      entity: "target", entityId: categoryId, action: "delete", before,
      summary: `Removed ${category?.name ?? "a category"}'s target`,
    });
  });
}

/** The stored target for a category, if any (for the edit form). */
export function getTarget(db: DB, categoryId: string): {
  type: string; amount: Paise | null; target_date: IsoDate | null;
} | null {
  return queryOne(db, `SELECT type, amount, target_date FROM targets WHERE category_id = ?`, categoryId);
}

// ---------------------------------------------------------------------------
// Assigning — R7
// ---------------------------------------------------------------------------

export function getAssigned(db: DB, month: MonthKey, categoryId: string): Paise {
  return (
    queryOne<{ amount: number }>(
      db, `SELECT amount FROM assignments WHERE month = ? AND category_id = ?`, month, categoryId,
    )?.amount ?? 0
  );
}

function writeAssignment(db: DB, month: MonthKey, categoryId: string, amount: Paise): void {
  if (amount === 0) {
    execute(db, `DELETE FROM assignments WHERE month = ? AND category_id = ?`, month, categoryId);
    return;
  }
  execute(
    db,
    `INSERT INTO assignments (month, category_id, amount, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(month, category_id) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at`,
    month, categoryId, amount, nowIST(),
  );
}

/**
 * WEBUX-3 · The first month the budget has anything in: the earliest account
 * opening, transaction or assignment, or this month when there is none yet. The
 * budget page's ‹ link stops here — an assignment counts, so a stray one in an
 * old month can still be reached and set back to zero.
 */
export function firstBudgetMonth(db: DB): MonthKey {
  const now = monthOf(todayIST());
  const first = queryOne<{ m: string | null }>(
    db,
    `SELECT MIN(m) AS m FROM (
       SELECT substr(MIN(date),1,7) AS m FROM transactions WHERE deleted_at IS NULL
       UNION ALL SELECT MIN(month) FROM assignments
       UNION ALL SELECT substr(MIN(opening_date),1,7) FROM accounts
     )`,
  )?.m as MonthKey | null | undefined;
  return first && first < now ? first : now;
}

/**
 * WEBUX-3 · A month the engine can never show is not one money can be given a
 * job in. The ‹ link used to walk back without end, and ₹1,000 assigned to
 * Groceries in January 1900 was accepted — and, because the engine's cap was
 * counted from that row, threw every figure in the present off for everyone.
 *
 * The bound is the engine's own window rather than the first month with data:
 * setting up accounts today and then budgeting last month, before its
 * transactions are imported, is ordinary.
 */
function refuseBeyondHorizon(month: MonthKey): void {
  const floor = addMonths(monthOf(todayIST()), -(ENGINE_WINDOW_MONTHS - 1));
  if (month < floor) {
    throw new Refusal(
      `${formatMonth(month)} is too far back for a budget — the earliest month ` +
      `that can take an assignment is ${formatMonth(floor)}.`,
    );
  }
}

/**
 * Set the amount assigned to a category for a month (R7).
 *
 * Q5: **any** past month is editable. Where that collides with a reconciliation
 * checkpoint, the caller must have taken the confirmation and marked it broken
 * (`09` §5) — see `reconciliation.ts`. The checkpoint is not refused here; only
 * a month older than the engine can show is (WEBUX-3, `refuseBeyondHorizon`).
 */
export function setAssigned(
  db: DB, actor: Actor, month: MonthKey, categoryId: string, amount: Paise,
): Paise {
  return transact(db, () => {
    const before = getAssigned(db, month, categoryId);
    if (before === amount) return amount;

    const category = getCategory(db, categoryId);
    if (!category) throw new Missing("That category does not exist.");
    // Setting a stray row back to zero is how it is repaired, so only a
    // non-zero amount is held to the horizon.
    if (amount !== 0) refuseBeyondHorizon(month);
    /*
     * DEBUG-ENGINE-3 · The engine reads every envelope's assignments but walks
     * only the live ones, so money assigned to a deleted envelope left Ready to
     * Assign and arrived nowhere — the books out by it in every month after.
     */
    if (amount !== 0) refuseGoneEnvelope(db, categoryId);
    /*
     * BUDGET-13 · Money assigned where the engine's walk does not reach is money
     * nothing reads: "Assigned ₹600 to Rent." for June 2150, and the page as it
     * was. Clearing such a row is always allowed — it is how one written before
     * this refusal goes away.
     */
    if (amount !== 0 && !monthInReach(db, month, { writing: true })) {
      throw new Refusal(
        `${formatMonth(month)} is too far from the rest of this budget for it to reach — ` +
        `a budget spans at most a hundred years.`,
      );
    }

    writeAssignment(db, month, categoryId, amount);
    appendEvent(db, actor, {
      entity: "assignment",
      entityId: `${month}:${categoryId}`,
      action: "assign",
      before: { amount: before },
      after: { amount },
      summary:
        before === 0
          ? `Assigned ${formatPaise(amount)} to ${category.name} for ${formatMonth(month)}`
          : `Changed ${category.name} for ${formatMonth(month)} from ${formatPaise(before)} to ${formatPaise(amount)}`,
    });
    return amount;
  });
}

/** Add to what is already assigned, rather than replacing it. */
export function addAssigned(
  db: DB, actor: Actor, month: MonthKey, categoryId: string, delta: Paise,
): Paise {
  return setAssigned(db, actor, month, categoryId, getAssigned(db, month, categoryId) + delta);
}

/**
 * F3.9 · Fill this month's still-empty categories with what they were assigned
 * last month — "budget like last month", then adjust.
 *
 * Only categories currently at zero are touched, so it never overwrites work
 * already done this month; each fill is an ordinary assignment (so it is
 * undoable and explains itself), and the count of categories filled is
 * returned. Recorded as one logical action by the caller's forward-recompute
 * batch (R7.g).
 */
export function copyAssignmentsFromMonth(
  db: DB, actor: Actor, month: MonthKey, fromMonth: MonthKey,
  /**
   * BUDGET-3 · The budget whose envelopes are filled. The button sits on one
   * budget's page, and filling every budget's envelopes gave another member's
   * private "Therapy" ₹3,000 from somebody else's click — taking her Ready to
   * Assign negative and reporting her private total in his notice. Omitted
   * means every budget, which only the simulator asks for.
   */
  budgetId?: string,
): { filled: number; total: Paise } {
  let filled = 0;
  let total = 0 as Paise;
  for (const category of listCategories(db, { budgetId })) {
    if (getAssigned(db, month, category.id) !== 0) continue; // don't clobber
    const prior = getAssigned(db, fromMonth, category.id);
    if (prior <= 0) continue;
    setAssigned(db, actor, month, category.id, prior);
    filled++;
    total = (total + prior) as Paise;
  }
  return { filled, total };
}

/**
 * R5 · Move money between categories.
 *
 * Two assignment deltas in one month, so RTA does not change (J4). Recorded as
 * a single "move" event rather than two assignment edits, which is what lets
 * J22 answer with "₹1,850 moved out to Eating Out on 14-08 by Priya".
 */
export function moveMoney(
  db: DB, actor: Actor,
  input: { month: MonthKey; fromCategoryId: string; toCategoryId: string; amount: Paise },
): void {
  const { month, fromCategoryId, toCategoryId, amount } = input;
  if (amount <= 0) throw new Refusal("Enter an amount greater than zero to move.");
  if (fromCategoryId === toCategoryId) throw new Refusal("Pick two different categories.");

  transact(db, () => {
    const from = getCategory(db, fromCategoryId);
    const to = getCategory(db, toCategoryId);
    if (!from || !to) throw new Missing("That category does not exist.");
    refuseBeyondHorizon(month);
    // DEBUG-ENGINE-3 · Neither end may be an envelope the engine no longer reads.
    refuseGoneEnvelope(db, fromCategoryId);
    refuseGoneEnvelope(db, toCategoryId);
    /*
     * BUDGET-5 · Within one budget only. Two envelopes in two budgets are two
     * Ready to Assigns: moving ₹400 from the household's Groceries to Ravi's
     * Fun left the household ₹400 unassigned and Ravi ₹400 over-assigned, with
     * no account moving — under a form that says moving never changes Ready to
     * Assign. Merge and regroup already refuse this; money between budgets is a
     * transfer.
     */
    if ((from.budget_id ?? null) !== (to.budget_id ?? null)) {
      throw new Refusal(
        "Those two categories belong to different budgets. Moving money between budgets " +
        "is a transfer between their accounts, not a move between envelopes.",
      );
    }

    const fromBefore = getAssigned(db, month, fromCategoryId);
    const toBefore = getAssigned(db, month, toCategoryId);

    writeAssignment(db, month, fromCategoryId, fromBefore - amount);
    writeAssignment(db, month, toCategoryId, toBefore + amount);

    appendEvent(db, actor, {
      entity: "assignment",
      entityId: `${month}:${toCategoryId}`,
      action: "move",
      // BUDGET-4 · Both envelopes are named, so the undo restores them by id.
      before: { from: fromBefore, to: toBefore, fromCategoryId },
      after: { from: fromBefore - amount, to: toBefore + amount, fromCategoryId },
      summary: `Moved ${formatPaise(amount)} from ${from.name} to ${to.name}`,
    });
    // Logged against both categories so either one's history tells the story.
    appendEvent(db, actor, {
      entity: "assignment",
      entityId: `${month}:${fromCategoryId}`,
      action: "move-out",
      before: { amount: fromBefore },
      after: { amount: fromBefore - amount },
      summary: `Moved ${formatPaise(amount)} out to ${to.name}`,
    });
  });
}

// ---------------------------------------------------------------------------
// R11 · Hold income for next month
// ---------------------------------------------------------------------------

/*
 * D4 · Held money belongs to one budget.
 *
 * Since budgets were scoped the engine reads `held_for_next_month` for one
 * budget at a time (`budget_id = ?`), but this wrote every row with budget_id
 * NULL: "Held ₹500 for next month" was reported, the row was written, and the
 * budget page's Ready to Assign did not move — only the combined view saw it.
 * And the table was keyed by month alone, so two budgets could never each hold
 * money in the same month.
 *
 * The rows now carry the budget. A row left NULL by the old code reads as the
 * household's, which is what the column's own backfill decided. Until the table
 * is rebuilt keyed by (month, budget) — a migration the release adds — a second
 * budget holding money in a month another already holds in is refused rather
 * than failing on the old primary key.
 */
function heldKeyedByBudget(db: DB): boolean {
  return (queryOne<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM pragma_table_info('held_for_next_month') WHERE pk > 0`,
  )?.n ?? 1) > 1;
}

function writeHeld(db: DB, month: MonthKey, budgetId: string, amount: Paise): void {
  const household = householdBudgetId(db);
  execute(
    db, `DELETE FROM held_for_next_month WHERE month = ? AND COALESCE(budget_id, ?) = ?`,
    month, household, budgetId,
  );
  if (amount === 0) return;
  if (!heldKeyedByBudget(db) &&
      queryOne(db, `SELECT 1 FROM held_for_next_month WHERE month = ?`, month)) {
    throw new Refusal(
      `Another budget is already holding money back in ${formatMonth(month)}, and ` +
      `this database can only record one per month until it is upgraded.`,
    );
  }
  execute(
    db,
    `INSERT INTO held_for_next_month (month, budget_id, amount, updated_at) VALUES (?,?,?,?)`,
    month, budgetId, amount, nowIST(),
  );
}

export function getHeld(db: DB, month: MonthKey, budgetId = householdBudgetId(db)): Paise {
  return (
    queryOne<{ amount: number }>(
      db,
      `SELECT amount FROM held_for_next_month WHERE month = ? AND COALESCE(budget_id, ?) = ?`,
      month, householdBudgetId(db), budgetId,
    )?.amount ?? 0
  );
}

export function setHeld(
  db: DB, actor: Actor, month: MonthKey, amount: Paise, budgetId = householdBudgetId(db),
): void {
  if (amount < 0) throw new Refusal("You cannot hold a negative amount.");
  transact(db, () => {
    const before = getHeld(db, month, budgetId);
    if (before === amount) return;

    writeHeld(db, month, budgetId, amount);

    appendEvent(db, actor, {
      entity: "held", entityId: month, action: "set",
      before: { amount: before, budgetId }, after: { amount, budgetId },
      summary:
        amount === 0
          ? `Released the money held for next month`
          : `Held ${formatPaise(amount)} for next month`,
    });
  });
}

// ---------------------------------------------------------------------------
// Undo handlers
// ---------------------------------------------------------------------------

/*
 * An assignment's undo writes to the envelope it names. Once that envelope has
 * been merged away or deleted, writing there puts money in a row the engine
 * never reads: assign ₹300 then ₹500, merge the envelope into another, undo the
 * ₹500, and ₹300 sat in the dead envelope — the household's accounts and its
 * envelopes out by that much in every month after. Refused instead, by name.
 */
function refuseGoneEnvelope(db: DB, categoryId: string): void {
  const row = queryOne<{ name: string; deleted_at: string | null }>(
    db, `SELECT name, deleted_at FROM categories WHERE id = ?`, categoryId,
  );
  /*
   * ENGINE-94 · Or removed outright: undoing a card-EMI conversion (or a
   * loan's creation) takes the plan's envelope with it, row and all. A move
   * made by hand out of that envelope stayed in Activity, and its Undo wrote
   * the old figure onto the missing envelope: FOREIGN KEY constraint failed,
   * a server error, from either half of the move.
   */
  if (!row) {
    throw new Refusal("One of the envelopes has been removed since, so there is nowhere to put this back.");
  }
  const gone = row.deleted_at ? row : null;
  if (gone) {
    throw new Refusal(
      `"${gone.name}" has been merged or deleted since, so there is nowhere to put this back. ` +
      `Undo that first, or assign the money by hand.`,
    );
  }
}

/*
 * UI-1 · A move is logged twice, once against each envelope, and Activity
 * offered Undo on both. The source's entry ("Moved ₹2,000 out to Fun") was
 * undone as a plain assignment: the source got its ₹2,000 back, the
 * destination kept it, and Ready to Assign went ₹2,000 below zero under "Set
 * the assignment back". It now reverses the move it belongs to, both sides,
 * and says so once that move is already reversed.
 */
function moveOfMoveOut(db: DB, event: LoggedEvent): LoggedEvent | null {
  const [, sourceId] = (event.entityId ?? "").split(":");
  // moveMoney appends the two in one unit of work, the move first.
  const row = queryOne<{ id: string }>(
    db, `SELECT id FROM events WHERE seq = ? AND entity = 'assignment' AND action = 'move'`,
    event.seq - 1,
  );
  const move = row ? getEvent(db, row.id) : null;
  const named = (move?.after as { fromCategoryId?: string } | undefined)?.fromCategoryId;
  return move && (named === undefined || named === sourceId) ? move : null;
}

const MOVE_ALREADY_REVERSED = "That move has already been reversed.";

registerUndoHandler("assignment", (db, event, actor) => {
  const [month, categoryId] = (event.entityId ?? "").split(":") as [MonthKey, string];
  refuseGoneEnvelope(db, categoryId);

  if (event.action === "move-out") {
    const move = moveOfMoveOut(db, event);
    if (move) {
      if (move.undoneByEventId) throw new Refusal(MOVE_ALREADY_REVERSED);
      const whole = undoEvent(db, move.id, actor, { force: true });
      if (!whole.ok) throw new Refusal(whole.reason ?? "That move cannot be reversed.");
      return whole.undoEvent?.summary ?? "Reversed the move";
    }
  }

  if (event.action === "move") {
    const before = event.before as { from: Paise; to: Paise; fromCategoryId?: string };
    const after = event.after as { from: Paise; to: Paise; fromCategoryId?: string };
    const moved = after.to - before.to;
    /*
     * BUDGET-4 · The source envelope, by id.
     *
     * The event used to name only the destination, and the source was guessed
     * as "the envelope now holding `after.from`". Moving everything out of A
     * left A at ₹0, which has no row, so nothing matched: B was restored, A was
     * not, and ₹500 went quietly back to Ready to Assign under "Reversed the
     * move of ₹500". And when another envelope happened to hold the same amount
     * as A, either might be picked. Events written since carry the id; older
     * ones still have only the guess, and are refused rather than guessed at
     * when it is ambiguous.
     */
    let fromId = before.fromCategoryId ?? after.fromCategoryId ?? null;
    if (!fromId) {
      const candidates = queryAll<{ category_id: string }>(
        db,
        `SELECT category_id FROM assignments WHERE month = ? AND category_id != ? AND amount = ?`,
        month, categoryId, after.from,
      );
      if (candidates.length !== 1) {
        throw new Refusal(
          "This move was recorded before it named the envelope the money came from, " +
          "and that envelope can no longer be told apart. Move the money back by hand.",
        );
      }
      fromId = candidates[0]!.category_id;
    }
    refuseGoneEnvelope(db, fromId);
    writeAssignment(db, month, categoryId, before.to);
    writeAssignment(db, month, fromId, before.from);
    return `Reversed the move of ${formatPaise(moved)}`;
  }

  const before = (event.before as { amount: Paise } | undefined)?.amount ?? 0;
  writeAssignment(db, month, categoryId, before);
  return `Set the assignment back to ${formatPaise(before)}`;
}, undefined, (db, event) => {
  // Activity offers no Undo on the half of a move whose move is already back.
  if (event.action !== "move-out") return null;
  return moveOfMoveOut(db, event)?.undoneByEventId ? MOVE_ALREADY_REVERSED : null;
});

registerUndoHandler("held", (db, event) => {
  const recorded = event.before as { amount: Paise; budgetId?: string } | undefined;
  const before = recorded?.amount ?? 0;
  // Events from before D4 name no budget; theirs was the household's.
  writeHeld(db, event.entityId as MonthKey, recorded?.budgetId ?? householdBudgetId(db), before);
  return `Set the held amount back to ${formatPaise(before)}`;
});

/**
 * D12 · What still leans on a commitment envelope, beyond rows that name it.
 *
 * The envelope carries the claim between two budgets, but the filings that
 * raise the claim name the *other* budget's category, not the envelope — so no
 * foreign key stops it being deleted. Priya's ₹500.03 filed to a household
 * envelope opened hers automatically; undoing that "opened" event deleted it,
 * claimLinks found no link any more, and the household was +₹500.03 and Priya
 * −₹500.03 in every month after. Anything that crosses the two budgets — a
 * filing, a split line, a card payment — needs the envelope to exist.
 */
function commitmentCrossings(db: DB, id: string): string[] {
  const envelope = queryOne<{ budget_id: string | null; commits_to_budget_id: string | null }>(
    db, `SELECT budget_id, commits_to_budget_id FROM categories WHERE id = ?`, id,
  );
  if (!envelope?.budget_id || !envelope.commits_to_budget_id) return [];
  const pair = [envelope.budget_id, envelope.commits_to_budget_id, envelope.commits_to_budget_id, envelope.budget_id];
  const crosses = `((a.budget_id = ? AND c.budget_id = ?) OR (a.budget_id = ? AND c.budget_id = ?))`;
  const found: string[] = [];
  const count = (sql: string) => queryOne<{ n: number }>(db, sql, ...pair)?.n ?? 0;
  if (count(
    `SELECT COUNT(*) AS n FROM transactions t
       JOIN accounts a ON a.id = t.account_id JOIN categories c ON c.id = t.category_id
      WHERE ${crosses}`,
  ) + count(
    `SELECT COUNT(*) AS n FROM transaction_splits s JOIN transactions t ON t.id = s.transaction_id
       JOIN accounts a ON a.id = t.account_id JOIN categories c ON c.id = s.category_id
      WHERE ${crosses}`,
  ) > 0) found.push("spending filed across the two budgets");
  // `c` is the card here: a payment onto the other budget's card.
  if (count(
    `SELECT COUNT(*) AS n FROM transactions t JOIN accounts a ON a.id = t.account_id
       JOIN transactions o ON o.transfer_pair_id = t.transfer_pair_id AND o.id <> t.id
       JOIN accounts c ON c.id = o.account_id AND c.kind = 'credit'
      WHERE ${crosses}`,
  ) > 0) found.push("card payments between the two budgets");
  return found;
}

/**
 * D10 · Everything but its own target and empty assignment rows that still
 * points at a category. A ₹0 assignment is what the grid writes when a figure
 * is cleared; it carries no money and goes with the envelope.
 */
const STAGED_WORDS = "imported rows waiting for review";
function categoryDependants(db: DB, id: string): string[] {
  const found = dependantsOf(db, "categories", id, {
    own: ["targets.category_id", "assignments.category_id"],
    words: {
      transactions: "transactions", transaction_splits: "split lines",
      schedules: "schedules", schedule_splits: "schedule lines",
      staged_transactions: STAGED_WORDS,
      even_calls: "a balance called even", loans: "a loan",
    },
  });
  const assigned = queryOne<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM assignments WHERE category_id = ? AND amount <> 0`, id,
  )?.n ?? 0;
  if (assigned > 0) found.unshift("money assigned to it");
  return found;
}

function removeCategoryRow(db: DB, id: string): void {
  execute(db, `DELETE FROM assignments WHERE category_id = ?`, id);
  execute(db, `DELETE FROM targets WHERE category_id = ?`, id);
  execute(db, `DELETE FROM categories WHERE id = ?`, id);
}

registerUndoHandler("category", (db, event) => {
  const before = event.before as Category | undefined;
  if (!before) {
    /*
     * MONEY-CORE-9 · A card's payment envelope is created with the card
     * ("Created the payment category for Card") and the card is what needs it,
     * not anything recorded against the envelope itself — so the dependants
     * check below found nothing and let the undo remove it from a live card.
     * The card then worked with no payment envelope: every later charge moved
     * its debt and nothing in any budget, and the "all" scope was out by the
     * charge in every month after. The envelope goes when the card goes.
     */
    const card = queryOne<{ name: string }>(
      db,
      `SELECT a.name FROM categories c JOIN accounts a ON a.id = c.payment_account_id WHERE c.id = ?`,
      event.entityId!,
    );
    if (card) {
      throw new Refusal(
        `This is the payment envelope of ${card.name}, which needs it for as long as the card ` +
        `exists. Close the card, or undo adding it, instead.`,
      );
    }
    const crossings = commitmentCrossings(db, event.entityId!);
    if (crossings.length > 0) {
      throw new Refusal(
        `This envelope carries what the two budgets owe each other, and is still needed by ` +
        `${crossings.join(" and ")}. Removing it would lose track of ` +
        `that — undo those first, or leave it in place.`,
      );
    }
    const dependants = categoryDependants(db, event.entityId!);
    if (dependants.length > 0) {
      throw new Refusal(
        `This envelope already has ${dependants.join(", ")}, so removing it would ` +
        `leave those pointing at nothing. Delete or merge it instead — its history stays.`,
      );
    }
    removeCategoryRow(db, event.entityId!);
    return `Removed the category that was added`;
  }
  /*
   * BUDGET-9 · Every other undo writes to the row, so the row has to be there.
   * A deleted envelope's tombstone goes when its group is deleted (deleteGroup),
   * and without this the UPDATE below touched nothing and said "Restored" — or,
   * with the delete's assignments to put back, hit a foreign key and was a 500.
   */
  if (!queryOne(db, `SELECT 1 FROM categories WHERE id = ?`, event.entityId!)) {
    const group = queryOne<{ id: string }>(db, `SELECT id FROM category_groups WHERE id = ?`, before.group_id);
    throw new Refusal(
      group
        ? `"${before.name}" was cleared away when its group was deleted, so there is ` +
          `nothing left to put back.`
        : `"${before.name}" went with its group when that was deleted. Undo the ` +
          `group's delete first, then this.`,
    );
  }
  /*
   * BUDGET-8 · A merge is undone only by giving back what it moved. One logged
   * before the merge wrote that down cannot be, and saying "Restored" over an
   * empty envelope was worse than saying so.
   */
  const merged = event.action === "merge"
    ? (event.after as { id?: string; merged?: MergeTaken } | undefined)
    : undefined;
  if (event.action === "merge") {
    if (!merged?.merged || !merged.id) {
      throw new Refusal(
        `This merge was made before the app kept a record of what it moved, so it ` +
        `cannot be taken apart. Move the money and re-file the history by hand.`,
      );
    }
    const winner = getCategory(db, merged.id);
    if (!winner || winner.deleted_at) {
      throw new Refusal(
        `"${before.name}" was merged into an envelope that has since been deleted, so ` +
        `there is nothing to take it back from.`,
      );
    }
  }

  execute(
    db,
    `UPDATE categories SET name=?, group_id=?, sort=?, hidden_at=?, deleted_at=?, note=? WHERE id=?`,
    before.name, before.group_id, before.sort, before.hidden_at, before.deleted_at, before.note,
    event.entityId!,
  );

  if (merged?.merged && merged.id) undoMerge(db, event.entityId!, merged.id, merged.merged);

  // D11 · A delete gives back what it took. Events from before D11 recorded
  // nothing, and restore only the row, as they always did.
  const taken = event.action === "delete" ? event.after as DeleteTaken | undefined : undefined;
  if (taken?.assignments) {
    const id = event.entityId!;
    for (const a of taken.assignments) {
      execute(
        db,
        `INSERT INTO assignments (month, category_id, amount, updated_at) VALUES (?,?,?,?)
           ON CONFLICT(month, category_id) DO UPDATE SET amount = excluded.amount,
             updated_at = excluded.updated_at`,
        a.month, id, a.amount, nowIST(),
      );
    }
    if (taken.target && !queryOne(db, `SELECT 1 FROM targets WHERE category_id = ?`, id)) {
      const cols = Object.keys(taken.target);
      execute(
        db,
        `INSERT INTO targets (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
        ...cols.map((c) => taken.target![c] as string | number | null),
      );
    }
    // ENG-10 · Policies, from the remap or from no envelope, where still there.
    for (const pid of taken.insurancePolicyIds ?? []) {
      execute(db, `UPDATE insurance_policies SET category_id = ? WHERE id = ? AND category_id IS ?`,
        id, pid, taken.remapTo ?? null);
    }
    // Only what still sits where the delete put it: anything re-filed since is
    // the household's later decision, the same rule a payee merge's undo keeps.
    for (const tid of taken.transactionIds) {
      execute(db, `UPDATE transactions SET category_id = ? WHERE id = ? AND category_id = ?`,
        id, tid, taken.remapTo);
    }
    for (const sid of taken.splitIds) {
      execute(db, `UPDATE transaction_splits SET category_id = ? WHERE id = ? AND category_id = ?`,
        id, sid, taken.remapTo);
    }
    for (const [table, list] of [
      ["schedules", taken.scheduleIds], ["schedule_splits", taken.scheduleSplitIds],
      ["staged_transactions", taken.stagedIds],
    ] as const) {
      for (const rowId of list ?? []) {
        execute(db, `UPDATE ${table} SET category_id = ? WHERE id = ? AND category_id = ?`,
          id, rowId, taken.remapTo);
      }
    }
    for (const callId of taken.evenCallIds ?? []) {
      execute(db, `UPDATE even_calls SET giving_category_id = ? WHERE id = ? AND giving_category_id = ?`,
        id, callId, taken.remapTo);
    }
    // A rule goes back only if it still says what the delete made it say.
    for (const r of taken.rules ?? []) {
      execute(
        db,
        `UPDATE rules SET conditions_json = ?, actions_json = ?
          WHERE id = ? AND conditions_json = ? AND actions_json = ?`,
        r.conditions_json, r.actions_json, r.id,
        renameIn(r.conditions_json, id, taken.remapTo!), renameIn(r.actions_json, id, taken.remapTo!),
      );
    }
  }
  return `Restored "${before.name}"`;
});

/**
 * BUDGET-8 · Move back what a merge moved. Only what still sits where the merge
 * put it: anything re-filed since is the household's later decision, the rule
 * the delete's undo keeps.
 */
function undoMerge(db: DB, loserId: string, winnerId: string, m: MergeTaken): void {
  for (const a of m.assignments) {
    const winnerNow = getAssigned(db, a.month as MonthKey, winnerId);
    writeAssignment(db, a.month as MonthKey, winnerId, (winnerNow - a.amount) as Paise);
    writeAssignment(db, a.month as MonthKey, loserId, a.amount as Paise);
  }
  const back = (table: string, column: string, idsToMove: string[]) => {
    for (const id of idsToMove) {
      execute(db, `UPDATE ${table} SET ${column} = ? WHERE id = ? AND ${column} = ?`, loserId, id, winnerId);
    }
  };
  back("transactions", "category_id", m.transactionIds);
  back("transaction_splits", "category_id", m.splitIds);
  back("staged_transactions", "category_id", m.stagedIds);
  back("schedules", "category_id", m.scheduleIds);
  /*
   * ENG-4 · And a split schedule's lines and the rules, which the merge moved
   * and did not record: undone, the lines went on posting into the winner on
   * every Mark paid and the rules filed every import there. A rule goes back
   * only if it still says what the merge made it say.
   */
  back("schedule_splits", "category_id", m.scheduleSplitIds ?? []);
  for (const r of m.rules ?? []) {
    execute(
      db,
      `UPDATE rules SET conditions_json = ?, actions_json = ?
        WHERE id = ? AND conditions_json = ? AND actions_json = ?`,
      r.conditions_json, r.actions_json, r.id,
      renameIn(r.conditions_json, loserId, winnerId), renameIn(r.actions_json, loserId, winnerId),
    );
  }
  back("loans", "payment_category_id", m.loanIds);
  back("insurance_policies", "category_id", m.insurancePolicyIds ?? []);
  back("even_calls", "envelope_id", m.evenCallEnvelopeIds);
  back("even_calls", "giving_category_id", m.evenCallGivingIds);

  for (const goalId of m.goalIds) {
    execute(db, `INSERT OR IGNORE INTO goal_categories (goal_id, category_id) VALUES (?,?)`, goalId, loserId);
  }
  for (const goalId of m.goalIdsAdded) {
    execute(db, `DELETE FROM goal_categories WHERE goal_id = ? AND category_id = ?`, goalId, winnerId);
  }

  if (m.target) {
    if (m.targetMoved) execute(db, `DELETE FROM targets WHERE category_id = ?`, winnerId);
    if (!queryOne(db, `SELECT 1 FROM targets WHERE category_id = ?`, loserId)) {
      const cols = Object.keys(m.target);
      execute(
        db,
        `INSERT INTO targets (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
        ...cols.map((c) => m.target![c] as string | number | null),
      );
    }
  }

  // Keyed by category, and wrong for both again — as the merge found it.
  execute(db, `DELETE FROM month_rollups`);
  execute(db, `DELETE FROM month_rollup_state`);
}

interface TargetRow { category_id: string; type: string; amount: number | null; target_date: string | null; created_at: string; updated_at: string }
registerUndoHandler("target", (db, event) => {
  const before = event.before as TargetRow | undefined;
  if (!before) {
    execute(db, `DELETE FROM targets WHERE category_id = ?`, event.entityId!);
    return `Removed the target that was set`;
  }
  /*
   * ENGINE-83 · The envelope has to still be there. Undoing a card-EMI
   * conversion (or a loan's creation) removes the plan's envelope, and the
   * "Set … EMI's target to ₹10,577.03 a month" entry it logged stayed in
   * Activity with an Undo that wrote the old target onto the missing envelope:
   * a FOREIGN KEY failure, a server error, Undo anyway or not.
   */
  if (!queryOne(db, `SELECT 1 FROM categories WHERE id = ?`, before.category_id)) {
    throw new Refusal("That envelope has been removed since, so there is no target to put back.");
  }
  execute(
    db,
    `INSERT INTO targets (category_id,type,amount,target_date,created_at,updated_at)
     VALUES (?,?,?,?,?,?)
       ON CONFLICT(category_id) DO UPDATE SET type=excluded.type, amount=excluded.amount,
         target_date=excluded.target_date, updated_at=excluded.updated_at`,
    before.category_id, before.type, before.amount, before.target_date, before.created_at, before.updated_at,
  );
  return `Restored the previous target`;
});

// B61 · Groups logged create and rename events from the start but had no undo
// handler, so every one of them was refused — an event that looks undoable in
// the log and is not is worse than no event at all.
registerUndoHandler("category-group", (db, event) => {
  const before = event.before as CategoryGroup | undefined;
  if (!before) {
    /*
     * D10 · The group has to be empty. A live envelope in it is refused by
     * name; a deleted one with nothing behind it is a tombstone and goes with
     * the group (deleteGroup's rule), and one with history is refused.
     */
    const inside = queryAll<{ id: string; name: string; deleted_at: string | null }>(
      db, `SELECT id, name, deleted_at FROM categories WHERE group_id = ?`, event.entityId!,
    );
    const live = inside.filter((c) => !c.deleted_at);
    const used = inside.filter((c) => c.deleted_at && categoryDependants(db, c.id).length > 0);
    if (live.length > 0 || used.length > 0) {
      const names = [...live, ...used].slice(0, 3).map((c) => c.name).join(", ");
      throw new Refusal(
        `This group already holds envelopes (${names}${live.length + used.length > 3 ? "…" : ""}), ` +
        `so removing it would leave them in no group. Move or delete them first, ` +
        `then delete the group.`,
      );
    }
    for (const c of inside) removeCategoryRow(db, c.id);
    execute(db, `DELETE FROM category_groups WHERE id = ?`, event.entityId!);
    return `Removed the group that was added`;
  }
  // A deleted group has to come back, not be updated in place.
  if (event.action === "delete") {
    execute(
      db,
      `INSERT INTO category_groups (id,name,kind,sort,created_at,budget_id)
       VALUES (?,?,?,?,?,?)`,
      event.entityId!, before.name, before.kind, before.sort,
      nowIST(), before.budget_id ?? null,
    );
    // BUDGET-9 · And the deleted envelopes that went with it, so their own
    // deletes can still be undone. Events from before this recorded none.
    const after = event.after as {
      tombstones?: Record<string, unknown>[];
      proposals?: { id: string; category_id: string }[];
    } | undefined;
    for (const row of after?.tombstones ?? []) {
      if (queryOne(db, `SELECT 1 FROM categories WHERE id = ?`, row.id as string)) continue;
      const cols = Object.keys(row);
      execute(
        db,
        `INSERT INTO categories (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
        ...cols.map((c) => row[c] as string | number | null),
      );
    }
    // BUDGET-21 · An import's proposal the delete cleared, where nothing has
    // been proposed for that row since.
    for (const p of after?.proposals ?? []) {
      execute(
        db, `UPDATE staged_transactions SET category_id = ? WHERE id = ? AND category_id IS NULL`,
        p.category_id, p.id,
      );
    }
    return `Put the group "${before.name}" back`;
  }
  execute(
    db,
    `UPDATE category_groups SET name = ?, kind = ?, sort = ? WHERE id = ?`,
    before.name, before.kind, before.sort, event.entityId!,
  );
  return `Restored the group "${before.name}"`;
});

// F3.6 · A reorder swaps two `sort` values (after a clean renumber). Undo puts
// exactly those two back where they were; the renumber of the untouched rows is
// order-preserving, so nothing else moves.
interface SwapBefore { a: string; aSort: number; b: string; bSort: number }
registerUndoHandler("category-order", (db, event) => {
  const b = event.before as SwapBefore;
  execute(db, `UPDATE categories SET sort = ? WHERE id = ?`, b.aSort, b.a);
  execute(db, `UPDATE categories SET sort = ? WHERE id = ?`, b.bSort, b.b);
  return `Restored the order`;
});
registerUndoHandler("group-order", (db, event) => {
  const b = event.before as SwapBefore;
  execute(db, `UPDATE category_groups SET sort = ? WHERE id = ?`, b.aSort, b.a);
  execute(db, `UPDATE category_groups SET sort = ? WHERE id = ?`, b.bSort, b.b);
  return `Restored the order`;
});

/**
 * A starting shape for a new personal budget.
 *
 * `03` J1 is emphatic that the empty state is where budgeting apps lose people,
 * and a personal budget opened with no groups at all was exactly that: a bare
 * grid, and an "add a category" picker with nothing to add it to. Two groups and
 * four envelopes is enough to be usable on the first afternoon and few enough
 * that nobody feels lectured about how to spend their own money.
 *
 * Idempotent, and skipped entirely if the budget already has anything in it.
 */
export function startPersonalBudget(db: DB, actor: Actor, budgetId: string): void {
  const existing = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM category_groups WHERE budget_id = ? AND kind = 'normal'`,
    budgetId,
  )?.n ?? 0;
  if (existing > 0) return;

  transact(db, () => {
    const mine = createGroup(db, actor, "Mine", "normal", budgetId);
    for (const name of ["Personal", "Eating out", "Subscriptions"]) {
      createCategory(db, actor, { groupId: mine.id, name });
    }
    const saving = createGroup(db, actor, "Putting away", "normal", budgetId);
    createCategory(db, actor, { groupId: saving.id, name: "Savings" });
  });
}
