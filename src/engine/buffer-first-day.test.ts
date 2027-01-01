/**
 * UI-8 · A household on its first day, with one ₹3,450 card spend, read
 * "You have more than 13 years of typical spending already assigned" and
 * "₹5,10,315.06 is unassigned — about 443.8 months of typical spending": one
 * day's spending divided over 90. Under a month of ledger there is no typical
 * spending to measure against, and nothing is said in its terms.
 * Every figure is invented.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST, addDays } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { createTransaction } from "../domain/transactions.ts";
import { averageDailySpend } from "./repository.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function household(openedDaysAgo: number) {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`, "m", "m@example.com", "Meera", nowIST());
  const today = "2026-12-03";
  const bank = createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings",
    openingDate: addDays(today, -openedDaysAgo), openingBalance: rupees(5_10_315),
  }).id;
  const food = createCategory(db, actor, { groupId: createGroup(db, actor, "Living").id, name: "Food" }).id;
  createTransaction(db, actor, { accountId: bank, amount: -rupees(3_450), date: today, categoryId: food });
  return { db, today };
}

test("day one: no typical spending yet", () => {
  const { db, today } = household(0);
  assert.equal(averageDailySpend(db, today, 90), 0);
});

test("a month in, the 90-day rate as before", () => {
  const { db, today } = household(40);
  assert.equal(averageDailySpend(db, today, 90), Math.round(rupees(3_450) / 90));
});

test("a row dated before the account opened is not a month of ledger", () => {
  const { db, today } = household(0);
  const bank = queryOne<{ id: string }>(db, `SELECT id FROM accounts WHERE name = 'Bank'`)!.id;
  // An old purchase recorded today as paid from the bank, two years back.
  createTransaction(db, actor, { accountId: bank, amount: -rupees(75_020), date: addDays(today, -750) });
  assert.equal(averageDailySpend(db, today, 90), 0);
});
