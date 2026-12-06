/**
 * 15 · Budgets — the unit that owns money.
 *
 * One household budget always exists; personal budgets are created per member.
 * Everything that belongs to a budget — accounts that hold money, and the
 * envelopes that money is assigned to — defaults to the household one, so a
 * household that never uses the feature keeps exactly the app it had.
 */

import type { DB } from "../db/db.ts";
import { queryOne, queryAll, execute } from "../db/db.ts";
import { nowIST } from "../core/dates.ts";
import { newId, transact } from "../db/db.ts";
import { isCurrency } from "../core/currency.ts";
import { Refusal } from "../core/refusal.ts";
import { appendEvent, type Actor } from "../core/events.ts";

export interface Budget {
  id: string;
  kind: "household" | "personal";
  member_id: string | null;
  name: string;
  created_at: string;
  /** FX · Every figure in the budget is in this currency. INR unless chosen. */
  currency: string;
}

export const HOUSEHOLD_BUDGET_ID = "budget-household";

export function householdBudgetId(db: DB): string {
  const row = queryOne<{ id: string }>(db, `SELECT id FROM budgets WHERE kind = 'household'`);
  return row?.id ?? HOUSEHOLD_BUDGET_ID;
}

export function listBudgets(db: DB): Budget[] {
  return queryAll<Budget>(
    db,
    `SELECT * FROM budgets ORDER BY CASE kind WHEN 'household' THEN 0 ELSE 1 END, name`,
  );
}

export function getBudget(db: DB, id: string): Budget | null {
  return queryOne<Budget>(db, `SELECT * FROM budgets WHERE id = ?`, id);
}

/** The budgets a member may look at: the household's, and their own. */
export function budgetsFor(db: DB, memberId: string | null): Budget[] {
  return listBudgets(db).filter((b) => b.kind === "household" || b.member_id === memberId);
}

export function personalBudgetFor(db: DB, memberId: string): Budget | null {
  return queryOne<Budget>(db, `SELECT * FROM budgets WHERE member_id = ?`, memberId);
}

/** Idempotent: a member has at most one personal budget, enforced by an index. */
export function ensurePersonalBudget(
  db: DB, memberId: string, name: string, currency = "INR",
): Budget {
  const existing = personalBudgetFor(db, memberId);
  if (existing) return existing;
  if (!isCurrency(currency)) throw new Refusal("Pick a currency from the list.");
  const id = newId();
  execute(
    db,
    `INSERT INTO budgets (id, kind, member_id, name, created_at, currency) VALUES (?, 'personal', ?, ?, ?, ?)`,
    id, memberId, name, nowIST(), currency,
  );
  return getBudget(db, id)!;
}

/**
 * FX · What stops a budget's currency changing, or null when nothing does.
 *
 * Every figure in a budget is in its currency, so changing it is only honest
 * while there are no figures: no transaction on any of its accounts, no
 * opening balance, and nothing assigned. Converting a budget's history at
 * today's rate would rewrite every month it ever had.
 */
export function budgetCurrencyLock(db: DB, budgetId: string): string | null {
  const tx = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE a.budget_id = ? AND t.deleted_at IS NULL`,
    budgetId,
  )?.n ?? 0;
  if (tx > 0) return "it already has transactions";
  const opening = queryOne<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM accounts WHERE budget_id = ? AND opening_balance <> 0`, budgetId,
  )?.n ?? 0;
  if (opening > 0) return "one of its accounts has an opening balance";
  const assigned = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM assignments s JOIN categories c ON c.id = s.category_id
      WHERE (c.budget_id = ? OR c.commits_to_budget_id = ?) AND s.amount <> 0`,
    budgetId, budgetId,
  )?.n ?? 0;
  if (assigned > 0) return "money has already been assigned in it";
  /*
   * BUDGET-2 · Spending from another budget's account, filed to one of this
   * budget's envelopes, is in this budget's figures as well. ₹500 from the
   * joint account filed to Ravi's "Fun" left his budget free to become a
   * dollar one: the ₹500 read as $500, the envelope carrying what the two
   * budgets owe each other was removed, and both stopped adding up by ₹500.
   */
  const filed = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM transactions t
       LEFT JOIN transaction_splits s ON s.transaction_id = t.id
       JOIN categories c ON c.id = COALESCE(s.category_id, t.category_id)
      WHERE t.deleted_at IS NULL AND c.budget_id = ?`,
    budgetId,
  )?.n ?? 0;
  if (filed > 0) return "spending from another budget's account is filed to its envelopes";
  return null;
}

/**
 * FX · Change a budget's currency, while it has no figures (see the lock).
 *
 * A personal budget's envelope for the household is a claim the two budgets
 * share, and a claim is one figure in one currency, so it goes when the two
 * currencies part (it is empty, or the lock would have refused) and comes
 * back if they meet again.
 */
export function setBudgetCurrency(db: DB, actor: Actor, budgetId: string, currency: string): Budget {
  if (!isCurrency(currency)) throw new Refusal("Pick a currency from the list.");
  return transact(db, () => {
    const budget = getBudget(db, budgetId);
    if (!budget) throw new Refusal("That budget does not exist.");
    if (budget.currency === currency) return budget;
    const lock = budgetCurrencyLock(db, budgetId);
    if (lock) {
      throw new Refusal(
        `${budget.name}'s currency can't change now: ${lock}. A budget's currency is ` +
        "chosen while it is empty, because every figure in it is kept in that currency.",
      );
    }
    execute(db, `UPDATE budgets SET currency = ? WHERE id = ?`, currency, budgetId);
    execute(
      db,
      `UPDATE categories SET deleted_at = ?
        WHERE deleted_at IS NULL AND commits_to_budget_id IS NOT NULL
          AND (budget_id = ? OR commits_to_budget_id = ?)
          AND (SELECT currency FROM budgets WHERE id = categories.budget_id)
           <> (SELECT currency FROM budgets WHERE id = categories.commits_to_budget_id)`,
      nowIST(), budgetId, budgetId,
    );
    appendEvent(db, actor, {
      entity: "budget", entityId: budgetId, action: "currency",
      before: { currency: budget.currency }, after: { currency },
      summary: `Set ${budget.name}'s currency to ${currency}`,
    });
    return getBudget(db, budgetId)!;
  });
}

/**
 * FX · A claim between two budgets is one figure both of them hold — a
 * commitment, a filing into the other's envelope, a payment to the other's
 * card — so both have to keep it in the same currency.
 */
export function refuseCrossCurrencyClaim(db: DB, a: string, b: string): void {
  const one = getBudget(db, a);
  const two = getBudget(db, b);
  if (!one || !two || one.currency === two.currency) return;
  throw new Refusal(
    `${one.name}'s budget is in ${one.currency} and ${two.name}'s is in ${two.currency}, ` +
    "so one can't owe the other through an envelope: the claim would be one figure " +
    "in two currencies. Move the money between their accounts as a transfer instead, " +
    "with both amounts.",
  );
}

/**
 * Which budget this member was last looking at.
 *
 * Kept per member rather than per session, so switching to your own budget on
 * the laptop does not leave the phone on the household's. It is a preference,
 * not state the engine reads.
 */
export function lastBudget(db: DB, memberId: string | null): string | null {
  if (!memberId) return null;
  const row = queryOne<{ value: string }>(
    db, `SELECT value FROM settings_kv WHERE key = ?`, `budget.last.${memberId}`,
  );
  if (!row) return null;
  // A budget can be removed with its member; a stale pointer must not stick.
  return getBudget(db, row.value) ? row.value : null;
}

export function rememberBudget(db: DB, memberId: string | null, budgetId: string): void {
  if (!memberId) return;
  execute(
    db,
    `INSERT INTO settings_kv (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    `budget.last.${memberId}`, budgetId, nowIST(),
  );
}
