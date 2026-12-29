/**
 * UI-81 · "Worth noticing" speaks about the budget being looked at.
 *
 * On the demo, looking at Ravi's own budget, the Overview's "Spent this month"
 * read ₹17,747.97 (his budget) while "Worth noticing" beside it said the
 * household's Groceries were at ₹42,820.01 "so far this month". Reports had the
 * same mix under its scoped Out figure.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execute, type DB } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST, todayIST, monthOf } from "../core/dates.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { ensurePersonalBudget } from "../domain/budgets.ts";
import { createGroup, createCategory, startPersonalBudget } from "../domain/budget.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };
const HH = "budget-household";
const NOW = monthOf(todayIST());

function household(): { db: DB; raviBudget: string } {
  const db = freshHousehold();
  const joint = createAccount(db, ravi, {
    name: "Joint", kind: "budget", subtype: "savings", openingDate: `${NOW}-01`, openingBalance: 10_000_000,
  });
  const raviBudget = ensurePersonalBudget(db, RAVI, "Ravi").id;
  startPersonalBudget(db, ravi, raviBudget);
  const own = createAccount(db, ravi, {
    name: "Ravi own", kind: "budget", subtype: "savings", openingDate: `${NOW}-01`,
    openingBalance: 5_000_000, budgetId: raviBudget,
  });
  execute(db, `UPDATE household SET setup_completed_at = ? WHERE id = 1`, nowIST());

  const g = createGroup(db, ravi, "Shared", "normal", HH);
  const groceries = createCategory(db, ravi, { groupId: g.id, name: "Groceries" });
  const mine = createGroup(db, ravi, "Mine", "normal", raviBudget);
  const books = createCategory(db, ravi, { groupId: mine.id, name: "Books" });
  createTransaction(db, ravi, { accountId: joint.id, amount: -4_282_001, date: todayIST(), categoryId: groceries.id });
  createTransaction(db, ravi, { accountId: own.id, amount: -177_500, date: todayIST(), categoryId: books.id });
  return { db, raviBudget };
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("UI-81 · insights follow the budget on screen", () => {
  test("Overview on Ravi's own budget speaks of Books, not the household's Groceries", async () => {
    const { db, raviBudget } = household();
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      const own = text(await (await app.get(`/overview?budget=${raviBudget}`)).text());
      assert.match(own, /Books is new this month/);
      assert.doesNotMatch(own, /Groceries is new this month/);

      const shared = text(await (await app.get(`/overview?budget=${HH}`)).text());
      assert.match(shared, /Groceries is new this month/);
      assert.doesNotMatch(shared, /Books is new this month/);
    } finally {
      await app.close();
    }
  });

  test("Reports on Ravi's own budget does the same", async () => {
    const { db, raviBudget } = household();
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      const own = text(await (await app.get(`/reports?scope=${raviBudget}`)).text());
      assert.match(own, /Books is new this month/);
      assert.doesNotMatch(own, /Groceries is new this month/);
    } finally {
      await app.close();
    }
  });
});
