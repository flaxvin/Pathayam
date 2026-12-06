/**
 * MONEY-1 · Undoing an edit recorded before a budget's currency change.
 *
 * CUR-1 rewrites a budget's typed figures when its currency changes (₹3,000 =
 * 300000 paise becomes ¥3,000 = 3000). The events recorded before the change
 * still hold the old minor units, and undoing one wrote them into the yen
 * budget as they were: a ₹3,000 target came back as ¥3,00,000, ₹1,000 held as
 * ¥1,00,000. Such an undo is now refused, naming the change. The same holds
 * the other way: an edit made in yen, after a change that was itself undone.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { createAccount, updateAccount } from "./accounts.ts";
import { ensurePersonalBudget, householdBudgetId, setBudgetCurrency } from "./budgets.ts";
import { createGroup, createCategory, setTarget, setHeld, setAssigned, startPersonalBudget } from "./budget.ts";
import { createGoal, updateGoal } from "./goals.ts";
import { createSchedule, updateSchedule } from "./schedules.ts";
import { checkUndo, queryEvents, undoEvent, type LoggedEvent } from "../core/events.ts";
import { queryOne, type DB } from "../db/db.ts";

const actor = { memberId: RAVI, source: "ui" as const };

function setUp() {
  const db = freshHousehold();
  const ravi = ensurePersonalBudget(db, RAVI, "Ravi").id;
  startPersonalBudget(db, actor, ravi);
  const group = createGroup(db, actor, "Mine", "normal", ravi);
  const fun = createCategory(db, actor, { groupId: group.id, name: "Fun" });
  const bank = createAccount(db, actor, {
    name: "Fictional own account", kind: "budget", subtype: "savings", budgetId: ravi, openingDate: "2026-11-01",
  });
  const card = createAccount(db, actor, {
    name: "Fictional own card", kind: "credit", subtype: "credit-card", budgetId: ravi,
    openingDate: "2026-11-01", creditLimit: 1_00_000_00,
  });
  return { db, ravi, fun, bank, card };
}

function newest(db: DB, entity: string, entityId?: string): LoggedEvent {
  return queryEvents(db, { entity, ...(entityId ? { entityId } : {}) })
    .filter((e) => e.action !== "undo").sort((a, b) => b.seq - a.seq)[0]!;
}

const value = (db: DB, sql: string, ...p: string[]): number => queryOne<{ v: number }>(db, sql, ...p)!.v;

test("a target, held money, a goal and an assignment edited in rupees are not undone into a yen budget", () => {
  const { db, ravi, fun } = setUp();
  setTarget(db, actor, fun.id, { type: "monthly", amount: 3_000_00 });
  setTarget(db, actor, fun.id, { type: "monthly", amount: 5_000_00 });
  setHeld(db, actor, "2026-12", 1_000_00, ravi);
  setHeld(db, actor, "2026-12", 2_000_00, ravi);
  const goal = createGoal(db, actor, { name: "Trip", targetAmount: 40_000_00, budgetId: ravi });
  updateGoal(db, actor, goal.id, { name: "Trip", targetAmount: 50_000_00 });
  setAssigned(db, actor, "2026-12", fun.id, 500_00);
  setAssigned(db, actor, "2026-12", fun.id, 0 as never);
  const events = [
    newest(db, "target", fun.id), newest(db, "held"), newest(db, "goal", goal.id),
    newest(db, "assignment"),
  ];
  setBudgetCurrency(db, actor, ravi, "JPY");
  for (const e of events) {
    const r = undoEvent(db, e.id, actor, { force: true });
    assert.equal(r.ok, false, `${e.entity} undo should be refused`);
    assert.match(r.reason ?? "", /currency was changed from INR to JPY after this/);
  }
  assert.equal(value(db, `SELECT amount AS v FROM targets WHERE category_id = ?`, fun.id), 5_000);
  assert.equal(value(db, `SELECT amount AS v FROM held_for_next_month WHERE budget_id = ?`, ravi), 2_000);
  assert.equal(value(db, `SELECT target_amount AS v FROM goals WHERE id = ?`, goal.id), 50_000);
  assert.equal(value(db, `SELECT COALESCE(SUM(amount), 0) AS v FROM assignments WHERE category_id = ?`, fun.id), 0);
});

test("a schedule's amount and a card's limit, on accounts that followed the budget, are not undone either", () => {
  const { db, ravi, bank, card, fun } = setUp();
  const rent = createSchedule(db, actor, {
    name: "Rent", accountId: bank.id, categoryId: fun.id, amount: -15_000_00,
    recurrence: "monthly", nextDue: "2026-12-10",
  });
  updateSchedule(db, actor, rent.id, { amount: -16_000_00 as never });
  updateAccount(db, actor, card.id, { credit_limit: 2_00_000_00 as never });
  const events = [newest(db, "schedule", rent.id), newest(db, "account", card.id)];
  setBudgetCurrency(db, actor, ravi, "JPY");
  for (const e of events) assert.equal(checkUndo(db, e.id).ok, false, `${e.entity} undo should be refused`);
  assert.equal(value(db, `SELECT amount AS v FROM schedules WHERE id = ?`, rent.id), -16_000);
  assert.equal(value(db, `SELECT credit_limit AS v FROM accounts WHERE id = ?`, card.id), 2_00_000);
});

test("an edit made in yen is not undone after the currency change itself was undone", () => {
  const { db, ravi, fun } = setUp();
  setBudgetCurrency(db, actor, ravi, "JPY");
  setTarget(db, actor, fun.id, { type: "monthly", amount: 3_000 });
  setTarget(db, actor, fun.id, { type: "monthly", amount: 5_000 });
  const edit = newest(db, "target", fun.id);
  const change = queryEvents(db, { entity: "budget", entityId: ravi }).find((e) => e.action === "currency")!;
  assert.equal(undoEvent(db, change.id, actor).ok, true);
  assert.equal(value(db, `SELECT amount AS v FROM targets WHERE category_id = ?`, fun.id), 5_000_00);
  const r = undoEvent(db, edit.id, actor, { force: true });
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /from JPY to INR/);
  assert.equal(value(db, `SELECT amount AS v FROM targets WHERE category_id = ?`, fun.id), 5_000_00);
});

test("still undone: the same decimals (rupees to dollars), and another budget's figures", () => {
  const { db, ravi, fun } = setUp();
  setTarget(db, actor, fun.id, { type: "monthly", amount: 3_000_00 });
  setTarget(db, actor, fun.id, { type: "monthly", amount: 5_000_00 });
  const household = createCategory(db, actor, {
    groupId: createGroup(db, actor, "House", "normal", householdBudgetId(db)).id,
    name: "Groceries",
  });
  setTarget(db, actor, household.id, { type: "monthly", amount: 1_000_00 });
  setTarget(db, actor, household.id, { type: "monthly", amount: 2_000_00 });
  const mine = newest(db, "target", fun.id);
  const theirs = newest(db, "target", household.id);
  setBudgetCurrency(db, actor, ravi, "USD");
  assert.equal(undoEvent(db, mine.id, actor, { force: true }).ok, true);
  assert.equal(value(db, `SELECT amount AS v FROM targets WHERE category_id = ?`, fun.id), 3_000_00);
  setBudgetCurrency(db, actor, ravi, "JPY");
  assert.equal(undoEvent(db, theirs.id, actor, { force: true }).ok, true);
  assert.equal(value(db, `SELECT amount AS v FROM targets WHERE category_id = ?`, household.id), 1_000_00);
});
