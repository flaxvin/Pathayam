/**
 * REPORTS-1 · The household's month close counts spending another member paid
 * from a private account into a household envelope.
 *
 * Ravi buys ₹700 of the household's food from his own private account. The
 * budget, the Overview's "Spent this month", Reports and Query all count it
 * for Priya as one unnamed total (UI-12). The month close left the row out
 * with everything else about that account: her page said "Went out ₹3,000"
 * and "Food ₹3,000" while Ravi's, the stored close and her own Overview said
 * ₹3,700.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import { createGroup, createCategory, startPersonalBudget } from "./budget.ts";
import { ensurePersonalBudget, HOUSEHOLD_BUDGET_ID } from "./budgets.ts";
import { monthCloseView } from "./month-close.ts";
import { envelopeSpendByMonth } from "./reports.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";

const ravi: Actor = { memberId: "m", source: "ui" };

function seed() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  seedMember(db, "p", "Priya");
  const own = ensurePersonalBudget(db, "m", "Ravi").id;
  startPersonalBudget(db, ravi, own);
  const food = createCategory(db, ravi, {
    groupId: createGroup(db, ravi, "Living", "normal", HOUSEHOLD_BUDGET_ID).id, name: "Food",
  }).id;
  const bank = createAccount(db, ravi, {
    name: "Household bank", kind: "budget", subtype: "savings",
    openingBalance: rupees(100_000), openingDate: "2026-01-01",
  }).id;
  const secret = createAccount(db, ravi, {
    name: "Ravi private bank", kind: "budget", subtype: "savings",
    openingBalance: rupees(100_000), openingDate: "2026-01-01",
    holderMemberId: "m", visibility: "private", budgetId: own,
  }).id;
  createTransaction(db, ravi, { accountId: bank, amount: -rupees(3_000), date: "2026-10-05", categoryId: food, payeeName: "Grocer" });
  createTransaction(db, ravi, { accountId: secret, amount: -rupees(700), date: "2026-10-06", categoryId: food, payeeName: "Hidden Payee" });
  return db;
}

describe("REPORTS-1 · month close and another member's private account", () => {
  test("the other member's close counts the spending, as her Overview does", () => {
    const db = seed();
    const whole = monthCloseView(db, "2026-10", "2026-11-15").outcome;
    const priya = monthCloseView(db, "2026-10", "2026-11-15", undefined, "p").outcome;
    assert.equal(whole.spending, rupees(3_700));
    assert.equal(priya.spending, rupees(3_700), "the same month, the same budget, the same figure");
    assert.deepEqual(priya.biggestCategories, [{ name: "Food", amount: rupees(3_700) }]);
    assert.equal(priya.net, whole.net);
    assert.equal(priya.paidFromOutside, rupees(700), "and it was paid from outside the budget's accounts");
    // The Overview's "Spent this month", for her.
    const [point] = envelopeSpendByMonth(db, "2026-10-01", "2026-10-31", HOUSEHOLD_BUDGET_ID, "p");
    assert.equal(point!.spent, priya.spending);
    // A total is not a transaction she can see.
    assert.equal(priya.transactionCount, 1);
    db.close();
  });

  test("the holder's own close is unchanged", () => {
    const db = seed();
    const own = monthCloseView(db, "2026-10", "2026-11-15", undefined, "m").outcome;
    assert.equal(own.spending, rupees(3_700));
    assert.equal(own.transactionCount, 2);
    db.close();
  });
});
