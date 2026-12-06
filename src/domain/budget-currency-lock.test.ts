/**
 * BUDGET-2 · A budget's currency is fixed once another budget's account has
 * spending filed to one of its envelopes. The lock looked only at the budget's
 * own accounts and assignments, so a personal budget holding nothing but
 * household-account spending could still be switched to dollars: the rupees
 * were read as dollars, the envelope that carries what the two budgets owe
 * each other was removed, and both budgets stopped adding up.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, identityProblems, RAVI } from "../engine/identity.test-data.ts";
import { createAccount } from "./accounts.ts";
import { createTransaction, deleteTransaction } from "./transactions.ts";
import { ensurePersonalBudget, setBudgetCurrency, budgetCurrencyLock, getBudget } from "./budgets.ts";
import { createGroup, createCategory, startPersonalBudget } from "./budget.ts";

const actor = { memberId: RAVI, source: "ui" as const };

function household() {
  const db = freshHousehold();
  const ravi = ensurePersonalBudget(db, RAVI, "Ravi").id;
  startPersonalBudget(db, actor, ravi);
  const group = createGroup(db, actor, "Mine", "normal", ravi);
  const fun = createCategory(db, actor, { groupId: group.id, name: "Fun" });
  const other = createCategory(db, actor, { groupId: group.id, name: "Books" });
  const joint = createAccount(db, actor, {
    name: "Fictional joint account", kind: "budget", subtype: "savings",
    openingBalance: 1_00_000_00, openingDate: "2026-11-01",
  });
  return { db, ravi, fun, other, joint };
}

test("household spending filed to a personal envelope fixes that budget's currency", () => {
  const { db, ravi, fun, joint } = household();
  assert.equal(budgetCurrencyLock(db, ravi), null);
  createTransaction(db, actor, { accountId: joint.id, amount: -500_00, date: "2026-11-10", categoryId: fun.id });
  assert.match(budgetCurrencyLock(db, ravi) ?? "", /filed to its envelopes/);
  assert.throws(() => setBudgetCurrency(db, actor, ravi, "USD"), /currency can't change now/);
  assert.equal(getBudget(db, ravi)!.currency, "INR");
  assert.deepEqual(identityProblems(db, "2026-12"), []);
});

test("one line of a split is enough, and deleting the spending frees the currency again", () => {
  const { db, ravi, fun, other, joint } = household();
  const t = createTransaction(db, actor, {
    accountId: joint.id, amount: -900_00, date: "2026-11-10",
    splits: [{ categoryId: fun.id, amount: -400_00 }, { categoryId: other.id, amount: -500_00 }],
  });
  assert.throws(() => setBudgetCurrency(db, actor, ravi, "USD"), /currency can't change now/);
  deleteTransaction(db, actor, t.id);
  assert.equal(setBudgetCurrency(db, actor, ravi, "USD").currency, "USD");
  assert.deepEqual(identityProblems(db, "2026-12"), []);
});
