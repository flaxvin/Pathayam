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
import { isCurrency, exponentOf, formatIn } from "../core/currency.ts";
import { Refusal } from "../core/refusal.ts";
import { appendEvent, registerUndoGuard, registerUndoHandler, type Actor } from "../core/events.ts";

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
  /*
   * CUR-1 · A balance called even between two budgets is one figure both of
   * them hold. It can outlive the spending it settled (the spending deleted
   * afterwards), and would then be read in the new currency by one side only.
   */
  const even = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM even_calls e JOIN categories c ON c.id = e.envelope_id
      WHERE e.giving_budget_id = ? OR c.budget_id = ? OR c.commits_to_budget_id = ?`,
    budgetId, budgetId, budgetId,
  )?.n ?? 0;
  if (even > 0) return "a balance between it and another budget has been called even";
  return null;
}

/*
 * CUR-1 · What a budget keeps in its currency before it has any money.
 *
 * A budget with no transactions, opening balances or assignments can still
 * hold figures somebody typed: a target, a goal, money held for next month,
 * a schedule, a card's limit. Each is stored as whole minor units, so setting
 * a rupee budget to yen read ₹5,000 (500000 paise) as ¥500,000, and to dinars
 * as KWD 500. The change now keeps the figure as typed: 5,000 stays 5,000.
 * It is not a conversion at a rate; the person is saying which currency the
 * numbers were in all along.
 *
 * The tables that hold an amount in a budget's currency, and what happens to
 * each on a change:
 *   targets.amount                      rescaled (envelopes of the budget)
 *   goals.target_amount                 rescaled
 *   held_for_next_month.amount          rescaled
 *   month_closes.income/spending/assigned and the figures in `commitments`
 *                                       rescaled (a month closed before its
 *                                       spending was deleted)
 *   schedules.amount, schedule_splits.amount
 *                                       rescaled with their account (below)
 *   accounts.credit_limit               rescaled with the account
 *   accounts.currency                   an account with nothing recorded in it
 *                                       follows the budget, so it is not left
 *                                       as a foreign account in its own budget
 *   assignments, transactions, transaction_splits, accounts.opening_balance,
 *   even_calls                          nothing to rescale: any of them fixes
 *                                       the currency (budgetCurrencyLock)
 *   month_rollups                       derived; rebuilt by the accounts trigger
 * A schedule is kept in its account's currency, so it is rescaled exactly when
 * its account follows the budget. An account that has anything else recorded
 * (a statement, a reconciliation, a deleted transaction that can be restored)
 * keeps its currency, and its schedules with it, as before.
 */
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December",
];

function monthInWords(month: string): string {
  const [y, m] = month.split("-");
  return `${MONTH_NAMES[Number(m) - 1] ?? month} ${y}`;
}

/** Tables that point at an account without recording money in it. */
const FOLLOWS_ITS_ACCOUNT = new Set([
  "cards.account_id", "categories.payment_account_id", "card_number_digits.account_id",
  "schedules.account_id", "payees.default_account_id", "import_profiles.account_id",
  "import_batches.account_id", "account_residence_tags.account_id",
]);

/** Whether anything is recorded in the account that is kept in its currency. */
function accountHoldsFigures(db: DB, accountId: string): boolean {
  const tables = queryAll<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type = 'table'`);
  for (const { name } of tables) {
    const fks = queryAll<{ table: string; from: string }>(db, `PRAGMA foreign_key_list(${name})`);
    for (const fk of fks) {
      if (fk.table !== "accounts") continue;
      if (FOLLOWS_ITS_ACCOUNT.has(`${name}.${fk.from}`)) continue;
      if (name === "payees" || name === "import_profiles" || name === "import_batches") continue;
      if (queryOne(db, `SELECT 1 FROM ${name} WHERE ${fk.from} = ? LIMIT 1`, accountId)) return true;
    }
  }
  return false;
}

/**
 * CUR-1 · The budget's accounts that follow it from `from` to another
 * currency: kept in the budget's own currency and with nothing recorded.
 * A tracking account is never foreign to its budget, so it stays as it is.
 */
function accountsThatFollow(db: DB, budgetId: string, from: string): string[] {
  return queryAll<{ id: string }>(
    db,
    `SELECT id FROM accounts
      WHERE budget_id = ? AND kind <> 'tracking' AND currency = ?
        AND opening_balance = 0 AND COALESCE(opening_balance_native, 0) = 0
      ORDER BY id`,
    budgetId, from,
  ).map((a) => a.id).filter((id) => !accountHoldsFigures(db, id));
}

/**
 * CUR-1 · Rewrite every figure typed in the budget from one currency's minor
 * units to another's, the typed figure unchanged, and move `accountIds` to the
 * new currency. Refuses, before anything is written, when a figure has more
 * decimal places than the new currency keeps (₹10.50 into yen).
 */
function retypeBudgetFigures(
  db: DB, budget: Budget, from: string, to: string, accountIds: string[],
): void {
  const shift = exponentOf(to) - exponentOf(from);
  const places = exponentOf(to);
  const scale = (value: number, what: () => string): number => {
    if (shift === 0 || value === 0) return value;
    if (shift > 0) {
      const scaled = value * 10 ** shift;
      if (!Number.isSafeInteger(scaled)) {
        throw new Refusal(`${budget.name}'s currency can't change to ${to}: ${what()} is too large to keep in ${to}.`);
      }
      return scaled;
    }
    const divisor = 10 ** -shift;
    if (value % divisor !== 0) {
      throw new Refusal(
        `${budget.name}'s currency can't change to ${to}: ${what()} can't be written in ${to}, which has ` +
        `${places === 0 ? "no decimal places" : `${places} decimal places`}. ` +
        "Change it to an amount that can, or remove it, and try again.",
      );
    }
    return value / divisor;
  };
  const shown = (v: number): string => formatIn(Math.abs(v), from);
  const writes: (() => void)[] = [];
  const set = (sql: string, ...params: (string | number | null)[]): void => {
    writes.push(() => { execute(db, sql, ...params); });
  };

  if (shift !== 0) {
    for (const t of queryAll<{ category_id: string; amount: number; name: string }>(
      db,
      `SELECT t.category_id, t.amount, c.name FROM targets t JOIN categories c ON c.id = t.category_id
        WHERE c.budget_id = ? AND t.amount IS NOT NULL AND t.amount <> 0`,
      budget.id,
    )) {
      set(`UPDATE targets SET amount = ? WHERE category_id = ?`,
        scale(t.amount, () => `the target of ${shown(t.amount)} on "${t.name}"`), t.category_id);
    }
    for (const g of queryAll<{ id: string; name: string; target_amount: number }>(
      db,
      `SELECT id, name, target_amount FROM goals
        WHERE budget_id = ? OR (budget_id IS NULL AND ? = (SELECT id FROM budgets WHERE kind = 'household'))`,
      budget.id, budget.id,
    )) {
      set(`UPDATE goals SET target_amount = ? WHERE id = ?`,
        scale(g.target_amount, () => `the goal "${g.name}" of ${shown(g.target_amount)}`), g.id);
    }
    for (const h of queryAll<{ month: string; amount: number }>(
      db, `SELECT month, amount FROM held_for_next_month WHERE budget_id = ? AND amount <> 0`, budget.id,
    )) {
      set(`UPDATE held_for_next_month SET amount = ? WHERE month = ? AND budget_id = ?`,
        scale(h.amount, () => `the ${shown(h.amount)} held in ${monthInWords(h.month)}`), h.month, budget.id);
    }
    for (const c of queryAll<{
      month: string; income: number; spending: number; assigned: number; commitments: string | null;
    }>(db, `SELECT month, income, spending, assigned, commitments FROM month_closes WHERE budget_id = ?`, budget.id)) {
      const what = (): string => `a figure in the close of ${monthInWords(c.month)}`;
      let commitments = c.commitments;
      if (commitments) {
        try {
          const list = JSON.parse(commitments) as Record<string, unknown>[];
          commitments = JSON.stringify(list.map((m) => ({
            ...m,
            ...(typeof m.committed === "number" ? { committed: scale(m.committed, what) } : {}),
            ...(typeof m.spent === "number" ? { spent: scale(m.spent, what) } : {}),
          })));
        } catch (err) {
          if (err instanceof Refusal) throw err;
          // Not a list this code wrote: a record of the day, left as it is.
        }
      }
      set(
        `UPDATE month_closes SET income = ?, spending = ?, assigned = ?, commitments = ?
          WHERE month = ? AND budget_id = ?`,
        scale(c.income, what), scale(c.spending, what), scale(c.assigned, what), commitments,
        c.month, budget.id,
      );
    }
  }

  for (const id of accountIds) {
    const account = queryOne<{ name: string; nickname: string | null; credit_limit: number | null }>(
      db, `SELECT name, nickname, credit_limit FROM accounts WHERE id = ?`, id,
    );
    if (!account) continue;
    const label = account.nickname || account.name;
    const limit = account.credit_limit === null
      ? null
      : scale(account.credit_limit, () => `${label}'s limit of ${shown(account.credit_limit!)}`);
    set(`UPDATE accounts SET currency = ?, credit_limit = ? WHERE id = ?`, to, limit, id);
    if (shift === 0) continue;
    for (const s of queryAll<{ id: string; name: string; amount: number | null }>(
      db, `SELECT id, name, amount FROM schedules WHERE account_id = ?`, id,
    )) {
      if (s.amount !== null) {
        set(`UPDATE schedules SET amount = ? WHERE id = ?`,
          scale(s.amount, () => `the schedule "${s.name}" of ${shown(s.amount!)}`), s.id);
      }
      for (const line of queryAll<{ id: string; amount: number }>(
        db, `SELECT id, amount FROM schedule_splits WHERE schedule_id = ?`, s.id,
      )) {
        set(`UPDATE schedule_splits SET amount = ? WHERE id = ?`,
          scale(line.amount, () => `a line of ${shown(line.amount)} in the schedule "${s.name}"`), line.id);
      }
    }
  }
  for (const write of writes) write();
}

/** The commitment envelopes of a budget whose two budgets no longer share a currency. */
function partedEnvelopes(db: DB, budgetId: string): string[] {
  return queryAll<{ id: string }>(
    db,
    `SELECT id FROM categories
      WHERE deleted_at IS NULL AND commits_to_budget_id IS NOT NULL
        AND (budget_id = ? OR commits_to_budget_id = ?)
        AND (SELECT currency FROM budgets WHERE id = categories.budget_id)
         <> (SELECT currency FROM budgets WHERE id = categories.commits_to_budget_id)
      ORDER BY id`,
    budgetId, budgetId,
  ).map((c) => c.id);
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
    const accounts = accountsThatFollow(db, budgetId, budget.currency);
    retypeBudgetFigures(db, budget, budget.currency, currency, accounts);
    execute(db, `UPDATE budgets SET currency = ? WHERE id = ?`, currency, budgetId);
    const envelopes = partedEnvelopes(db, budgetId);
    for (const id of envelopes) {
      execute(db, `UPDATE categories SET deleted_at = ? WHERE id = ?`, nowIST(), id);
    }
    appendEvent(db, actor, {
      entity: "budget", entityId: budgetId, action: "currency",
      // What undo needs: which accounts followed, and which envelopes went.
      before: { currency: budget.currency, accounts, envelopes },
      after: { currency },
      summary: `Set ${budget.name}'s currency to ${currency}`,
    });
    return getBudget(db, budgetId)!;
  });
}

interface CurrencyChangeBefore {
  currency?: string;
  accounts?: string[];
  envelopes?: string[];
}

/*
 * CUR-1 · Undoing a currency change puts back the currency, every figure as it
 * was typed, the accounts that followed the budget and the envelope the two
 * budgets shared. A figure typed since is kept as typed, in the old currency;
 * when it can't be written there, the undo is refused with its name.
 */
registerUndoHandler(
  "budget",
  (db, event) => {
    const before = (event.before ?? {}) as CurrencyChangeBefore;
    const after = (event.after ?? {}) as { currency?: string };
    const budget = getBudget(db, event.entityId!);
    if (!budget) throw new Refusal("That budget no longer exists.");
    if (!before.currency || !isCurrency(before.currency) || !after.currency) {
      throw new Refusal("That change can't be undone.");
    }
    if (budget.currency !== after.currency) {
      throw new Refusal(`${budget.name}'s currency has been changed again since, so this change can't be undone.`);
    }
    const lock = budgetCurrencyLock(db, budget.id);
    if (lock) throw new Refusal(`The currency can't go back to ${before.currency} now: ${lock}.`);
    // Only the accounts that followed the budget go back, and only while they
    // are still empty and still in the currency the change gave them.
    const stillEmpty = new Set(accountsThatFollow(db, budget.id, budget.currency));
    const accounts = (before.accounts ?? []).filter((id) => stillEmpty.has(id));
    retypeBudgetFigures(db, budget, budget.currency, before.currency, accounts);
    execute(db, `UPDATE budgets SET currency = ? WHERE id = ?`, before.currency, budget.id);
    for (const id of before.envelopes ?? []) {
      execute(
        db,
        `UPDATE categories SET deleted_at = NULL
          WHERE id = ? AND commits_to_budget_id IS NOT NULL
            AND (SELECT currency FROM budgets WHERE id = categories.budget_id)
              = (SELECT currency FROM budgets WHERE id = categories.commits_to_budget_id)
            AND NOT EXISTS (SELECT 1 FROM categories o
                             WHERE o.id <> categories.id AND o.deleted_at IS NULL
                               AND o.budget_id = categories.budget_id
                               AND o.commits_to_budget_id = categories.commits_to_budget_id)`,
        id,
      );
    }
    for (const id of partedEnvelopes(db, budget.id)) {
      execute(db, `UPDATE categories SET deleted_at = ? WHERE id = ?`, nowIST(), id);
    }
    return `Set ${budget.name}'s currency back to ${before.currency}`;
  },
  ["currency"],
  // A change recorded before figures were kept as typed has nothing to go back by.
  (_db, event) =>
    event.action === "currency" && !Array.isArray((event.before as CurrencyChangeBefore | undefined)?.accounts)
      ? "Changes to budget cannot be undone."
      : null,
);

/*
 * MONEY-1 (06-12-2026) · An event recorded before a currency change holds its
 * figures in the old currency's minor units. The change rewrote the rows
 * (₹3,000 = 300000 paise became ¥3,000 = 3000), but the event still carries
 * 300000, and undoing it wrote that into the yen budget as ¥3,00,000. The
 * same for an event recorded after a change that was itself undone later.
 * Such an undo is refused, naming the change; the figure can be typed again.
 */
const RETYPED_ENTITIES = new Set(["target", "held", "goal", "month-close", "assignment", "schedule", "account"]);

interface RetypeChange { budgetId: string; from: string; to: string; accounts: string[] }

function currencyChangesAfter(db: DB, seq: number): RetypeChange[] {
  const out: RetypeChange[] = [];
  for (const row of queryAll<{ entity_id: string; action: string; before_json: string | null; after_json: string | null }>(
    db,
    `SELECT entity_id, action, before_json, after_json FROM events
      WHERE entity = 'budget' AND seq > ? AND action IN ('currency', 'undo') ORDER BY seq`,
    seq,
  )) {
    let old: CurrencyChangeBefore | undefined;
    let next: { currency?: string } | undefined;
    try {
      const before = row.before_json ? JSON.parse(row.before_json) : undefined;
      const after = row.after_json ? JSON.parse(row.after_json) : undefined;
      // An undo of a change records the change's two sides the other way round.
      [old, next] = row.action === "currency" ? [before, after] : [after, before];
    } catch {
      continue;
    }
    if (!old || !Array.isArray(old.accounts) || !old.currency || !next?.currency) continue;
    const [from, to] = row.action === "currency" ? [old.currency, next.currency] : [next.currency, old.currency];
    out.push({ budgetId: row.entity_id, from, to, accounts: old.accounts });
  }
  return out;
}

function eventBudget(db: DB, entity: string, entityId: string, payload: Record<string, unknown>): string | null {
  const named = (payload.budgetId ?? payload.budget_id) as string | null | undefined;
  switch (entity) {
    case "target":
      return queryOne<{ budget_id: string }>(db, `SELECT budget_id FROM categories WHERE id = ?`, entityId)?.budget_id ?? null;
    case "assignment": {
      const categoryId = entityId.split(":")[1] ?? "";
      return queryOne<{ budget_id: string }>(db, `SELECT budget_id FROM categories WHERE id = ?`, categoryId)?.budget_id ?? null;
    }
    case "goal":
      return named
        ?? queryOne<{ budget_id: string | null }>(db, `SELECT budget_id FROM goals WHERE id = ?`, entityId)?.budget_id
        ?? householdBudgetId(db);
    case "held":
    case "month-close":
      return named ?? householdBudgetId(db);
    default:
      return null;
  }
}

registerUndoGuard((db, event) => {
  if (!RETYPED_ENTITIES.has(event.entity) || !event.entityId || event.before === undefined || event.before === null) {
    return null;
  }
  const changes = currencyChangesAfter(db, event.seq);
  if (changes.length === 0) return null;
  const payload = { ...(event.after ?? {}), ...(event.before ?? {}) } as Record<string, unknown>;
  let accountId: string | null = null;
  if (event.entity === "account") {
    if (event.action === "handbook") return null;
    accountId = event.entityId;
  } else if (event.entity === "schedule") {
    accountId = (payload.account_id as string | undefined)
      ?? queryOne<{ account_id: string | null }>(db, `SELECT account_id FROM schedules WHERE id = ?`, event.entityId)?.account_id
      ?? null;
  }
  const budgetId = accountId ? null : eventBudget(db, event.entity, event.entityId, payload);
  for (const c of changes) {
    const touched = accountId
      ? c.accounts.includes(accountId) && (event.entity === "account" || exponentOf(c.from) !== exponentOf(c.to))
      : c.budgetId === budgetId && exponentOf(c.from) !== exponentOf(c.to);
    if (!touched) continue;
    const name = getBudget(db, c.budgetId)?.name ?? "The budget";
    return `${name}'s currency was changed from ${c.from} to ${c.to} after this, and this change recorded its ` +
      `figures in ${c.from}. Undoing it would read them as ${c.to}, so it can't be undone. Type the figure again instead.`;
  }
  return null;
});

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
