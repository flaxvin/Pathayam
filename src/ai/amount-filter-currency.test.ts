/**
 * CUR-8 · The transactions tool's min_amount and max_amount in a budget kept
 * in yen or dinars. The tool answers each row in its budget's own currency
 * (¥1,200 as 1200), but the filter multiplied what was asked by a hundred
 * whatever the currency: "at least 1000" in a yen budget looked for ¥1,00,000
 * and up, and found nothing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { ensurePersonalBudget, HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { aiTransactions } from "./analysis.ts";

const ravi = { memberId: RAVI, source: "ui" as const };

function household(code: string, amounts: number[]) {
  const db = freshHousehold();
  const own = ensurePersonalBudget(db, RAVI, "Ravi's own", code);
  const trip = createGroup(db, ravi, "Trip", "normal", own.id);
  const food = createCategory(db, ravi, { groupId: trip.id, name: "Food" });
  const wallet = createAccount(db, ravi, {
    name: "Fictional wallet", kind: "budget", subtype: "savings", currency: code, budgetId: own.id, openingDate: "2026-11-01",
  });
  for (const amount of amounts) {
    createTransaction(db, ravi, { accountId: wallet.id, amount: -amount, date: "2026-11-10", categoryId: food.id });
  }
  // A rupee row in the household budget, to show the filter is per row.
  const home = createGroup(db, ravi, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const rent = createCategory(db, ravi, { groupId: home.id, name: "Rent" });
  const bank = createAccount(db, ravi, { name: "Fictional bank", kind: "budget", subtype: "savings", openingDate: "2026-11-01", openingBalance: 1_00_000_00 });
  createTransaction(db, ravi, { accountId: bank.id, amount: -1_500_00, date: "2026-11-11", categoryId: rent.id });
  return db;
}

const amounts = (db: ReturnType<typeof freshHousehold>, args: { min_amount?: number; max_amount?: number }) =>
  aiTransactions(db, RAVI, args, { features: { multiCurrency: true } }).transactions.map((t) => t.amount).sort((a, b) => a! - b!);

test("in a yen budget, min_amount and max_amount are in yen, as the rows are", () => {
  const db = household("JPY", [1_200, 90_000, 500]);
  assert.deepEqual(amounts(db, {}), [-90_000, -1_500, -1_200, -500]);
  assert.deepEqual(amounts(db, { min_amount: 1000 }), [-90_000, -1_500, -1_200]);
  assert.deepEqual(amounts(db, { max_amount: 1300 }), [-1_200, -500]);
  assert.deepEqual(amounts(db, { min_amount: 1000, max_amount: 2000 }), [-1_500, -1_200]);
});

test("in a dinar budget they are in dinars, to three places", () => {
  const db = household("KWD", [1_250, 12_000, 400]);
  assert.deepEqual(amounts(db, { min_amount: 1.25, max_amount: 12 }), [-12, -1.25]);
  assert.deepEqual(amounts(db, { max_amount: 0.4 }), [-0.4]);
});
