/**
 * CUR-1 · Changing an empty budget's currency keeps every figure as typed.
 *
 * A budget with no money in it can already hold a target, a goal, a schedule,
 * held money and a card's limit. They are stored as whole minor units, so a
 * rupee budget set to yen read its ₹5,000 target as ¥500,000, and set to
 * dinars as KWD 500. The budget's own accounts also stayed in rupees, each one
 * a foreign account in its own budget. Now 5,000 stays 5,000, the empty
 * accounts follow the budget, a figure the new currency can't hold refuses the
 * change by name, and undo puts every row back.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, identityProblems, RAVI } from "../engine/identity.test-data.ts";
import { createAccount, getAccount } from "./accounts.ts";
import { ensurePersonalBudget, setBudgetCurrency, getBudget } from "./budgets.ts";
import { createGroup, createCategory, setTarget, setHeld, startPersonalBudget } from "./budget.ts";
import { createGoal } from "./goals.ts";
import { createSchedule, setScheduleSplits } from "./schedules.ts";
import { createTransaction, deleteTransaction } from "./transactions.ts";
import { ensureCommitmentEnvelope } from "./commitments.ts";
import { queryEvents, undoEvent } from "../core/events.ts";
import { isForeignAccount } from "./fx.ts";
import { queryAll, queryOne, type DB } from "../db/db.ts";

const actor = { memberId: RAVI, source: "ui" as const };

function setUp() {
  const db = freshHousehold();
  const ravi = ensurePersonalBudget(db, RAVI, "Ravi").id;
  startPersonalBudget(db, actor, ravi);
  ensureCommitmentEnvelope(db, actor, ravi);
  const group = createGroup(db, actor, "Mine", "normal", ravi);
  const fun = createCategory(db, actor, { groupId: group.id, name: "Fun" });
  const books = createCategory(db, actor, { groupId: group.id, name: "Books" });
  const bank = createAccount(db, actor, {
    name: "Fictional own account", kind: "budget", subtype: "savings", budgetId: ravi, openingDate: "2026-11-01",
  });
  const card = createAccount(db, actor, {
    name: "Fictional own card", kind: "credit", subtype: "credit-card", budgetId: ravi,
    openingDate: "2026-11-01", creditLimit: 2_00_000_00,
  });
  setTarget(db, actor, fun.id, { type: "monthly", amount: 5_000_00 });
  const rent = createSchedule(db, actor, {
    name: "Rent", accountId: bank.id, categoryId: fun.id, amount: -15_000_00,
    recurrence: "monthly", nextDue: "2026-12-10",
  });
  const split = createSchedule(db, actor, {
    name: "Loan EMI", accountId: bank.id, amount: -3_000_00, splitsFollow: true,
    recurrence: "monthly", nextDue: "2026-12-12",
  });
  setScheduleSplits(db, actor, split.id, [
    { categoryId: fun.id, amount: -2_000_00 }, { categoryId: books.id, amount: -1_000_00 },
  ]);
  const goal = createGoal(db, actor, { name: "Trip", targetAmount: 50_000_00, budgetId: ravi });
  setHeld(db, actor, "2026-12", 1_000_00, ravi);
  return { db, ravi, fun, books, bank, card, rent, split, goal };
}

const one = (db: DB, sql: string, ...p: string[]): number =>
  (queryOne<{ v: number }>(db, sql, ...p))!.v;

/** Every row of the tables a currency change may write, for a before/after compare. */
function snapshot(db: DB): string {
  const tables = [
    "budgets", "accounts", "targets", "goals", "held_for_next_month", "schedules",
    "schedule_splits", "month_closes", "categories", "assignments",
  ];
  return JSON.stringify(tables.map((t) => [t, queryAll(db, `SELECT * FROM ${t} ORDER BY 1, 2`)]));
}

function lastCurrencyEvent(db: DB, budgetId: string): string {
  return queryEvents(db, { entity: "budget", entityId: budgetId })
    .filter((e) => e.action === "currency").sort((a, b) => b.seq - a.seq)[0]!.id;
}

test("rupees to yen: 5,000 stays 5,000 in every table, and the empty accounts follow", () => {
  const { db, ravi, fun, bank, card, rent, split, goal } = setUp();
  setBudgetCurrency(db, actor, ravi, "JPY");
  assert.equal(one(db, `SELECT amount AS v FROM targets WHERE category_id = ?`, fun.id), 5_000);
  assert.equal(one(db, `SELECT amount AS v FROM schedules WHERE id = ?`, rent.id), -15_000);
  assert.equal(one(db, `SELECT amount AS v FROM schedules WHERE id = ?`, split.id), -3_000);
  assert.deepEqual(
    queryAll<{ amount: number }>(db, `SELECT amount FROM schedule_splits WHERE schedule_id = ? ORDER BY amount`, split.id)
      .map((l) => l.amount),
    [-2_000, -1_000],
  );
  assert.equal(one(db, `SELECT target_amount AS v FROM goals WHERE id = ?`, goal.id), 50_000);
  assert.equal(one(db, `SELECT amount AS v FROM held_for_next_month WHERE budget_id = ?`, ravi), 1_000);
  for (const id of [bank.id, card.id]) {
    const account = getAccount(db, id)!;
    assert.equal(account.currency, "JPY");
    assert.equal(isForeignAccount(db, account), false, "not foreign inside its own budget");
  }
  assert.equal(getAccount(db, card.id)!.credit_limit, 2_00_000);
  assert.deepEqual(identityProblems(db, "2026-12"), []);
});

test("rupees to dinars goes up a decimal place, and dollars change nothing but the code", () => {
  const kwd = setUp();
  setBudgetCurrency(kwd.db, actor, kwd.ravi, "KWD");
  assert.equal(one(kwd.db, `SELECT amount AS v FROM targets WHERE category_id = ?`, kwd.fun.id), 5_000_000);
  assert.equal(one(kwd.db, `SELECT amount AS v FROM schedules WHERE id = ?`, kwd.rent.id), -15_000_000);
  assert.equal(one(kwd.db, `SELECT target_amount AS v FROM goals WHERE id = ?`, kwd.goal.id), 50_000_000);
  assert.equal(one(kwd.db, `SELECT amount AS v FROM held_for_next_month WHERE budget_id = ?`, kwd.ravi), 1_000_000);

  const usd = setUp();
  setBudgetCurrency(usd.db, actor, usd.ravi, "USD");
  assert.equal(one(usd.db, `SELECT amount AS v FROM targets WHERE category_id = ?`, usd.fun.id), 5_000_00);
  assert.equal(getAccount(usd.db, usd.bank.id)!.currency, "USD");
});

test("a figure the new currency cannot hold refuses the change by name, and nothing is written", () => {
  const { db, ravi, books } = setUp();
  setTarget(db, actor, books.id, { type: "monthly", amount: 10_50 });
  const before = snapshot(db);
  assert.throws(
    () => setBudgetCurrency(db, actor, ravi, "JPY"),
    /can't change to JPY: the target of ₹10\.50 on "Books" can't be written in JPY, which has no decimal places/,
  );
  assert.equal(snapshot(db), before);
  // A currency with as many places, or more, still takes it.
  assert.equal(setBudgetCurrency(db, actor, ravi, "KWD").currency, "KWD");
  assert.equal(one(db, `SELECT amount AS v FROM targets WHERE category_id = ?`, books.id), 10_500);
});

test("undo puts back the currency, every figure, the accounts and the household envelope", () => {
  for (const code of ["JPY", "KWD", "USD"]) {
    const { db, ravi } = setUp();
    const before = snapshot(db);
    setBudgetCurrency(db, actor, ravi, code);
    assert.notEqual(snapshot(db), before);
    const undone = undoEvent(db, lastCurrencyEvent(db, ravi), actor);
    assert.equal(undone.ok, true, undone.reason);
    assert.equal(snapshot(db), before, code);
    assert.equal(getBudget(db, ravi)!.currency, "INR");
  }
});

test("an account with something recorded keeps its currency, and its schedule with it", () => {
  const { db, ravi, bank, card, rent, fun } = setUp();
  const spend = createTransaction(db, actor, { accountId: bank.id, amount: -500_00, date: "2026-11-10", categoryId: fun.id });
  deleteTransaction(db, actor, spend.id);
  setBudgetCurrency(db, actor, ravi, "JPY");
  // The deleted spend can still be restored, in rupees, so the account stays in rupees.
  assert.equal(getAccount(db, bank.id)!.currency, "INR");
  assert.equal(one(db, `SELECT amount AS v FROM schedules WHERE id = ?`, rent.id), -15_000_00);
  assert.equal(getAccount(db, card.id)!.currency, "JPY");
});

test("a tracking account and an account already in another currency are left alone", () => {
  const { db, ravi } = setUp();
  const tracking = createAccount(db, actor, {
    name: "Fictional deposit", kind: "tracking", subtype: "fixed-deposit", budgetId: ravi, openingDate: "2026-11-01",
  });
  const dollars = createAccount(db, actor, {
    name: "Fictional dollar account", kind: "budget", subtype: "savings", budgetId: ravi,
    openingDate: "2026-11-01", currency: "USD",
  });
  setBudgetCurrency(db, actor, ravi, "JPY");
  assert.equal(getAccount(db, tracking.id)!.currency, "INR");
  assert.equal(getAccount(db, dollars.id)!.currency, "USD");
  const undone = undoEvent(db, lastCurrencyEvent(db, ravi), actor);
  assert.equal(undone.ok, true, undone.reason);
  assert.equal(getAccount(db, dollars.id)!.currency, "USD");
});
