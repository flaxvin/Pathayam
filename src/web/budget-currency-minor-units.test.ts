/**
 * ENGINE-FX · Amounts typed in a budget kept in yen or dinars are read in that
 * budget's own minor units. A budget in JPY (no decimals) or KWD (three) holds
 * every figure in yen or fils, but Add, Assign and Move read what was typed as
 * if it had two decimals: ¥1,200 was stored as 1,20,000 yen and KWD 1.250 as
 * 125 fils (KWD 0.125).
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { ensurePersonalBudget, setBudgetCurrency, HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { recordFxRate } from "../domain/assets.ts";
import { getSplits } from "../domain/transactions.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { queryOne } from "../db/db.ts";
import { todayIST, monthOf } from "../core/dates.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };

for (const [code, typed, minor] of [["JPY", "1,200", 1_200], ["KWD", "1.250", 1_250], ["USD", "12.50", 1_250]] as const) {
  describe(`ENGINE-FX · a budget in ${code}`, () => {
    test(`Add, Assign and Move read ${typed} as ${minor} minor units`, async () => {
      const db = freshDb();
      seedMember(db, "m-ravi", "Ravi");
      seedMember(db, "m-priya", "Priya");
      const own = ensurePersonalBudget(db, "m-ravi", "Ravi");
      setBudgetCurrency(db, actor, own.id, code);
      const group = createGroup(db, actor, "Living", "normal", own.id);
      const food = createCategory(db, actor, { groupId: group.id, name: "Food" });
      const fuel = createCategory(db, actor, { groupId: group.id, name: "Fuel" });
      const bank = createAccount(db, actor, {
        name: "Fictional local account", kind: "budget", subtype: "savings", budgetId: own.id, currency: code,
      });
      const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
      try {
        const added = await app.post("/add", {
          account_id: bank.id, amount: typed, direction: "out", split_category_0: food.id, date: todayIST(),
        });
        assert.equal(added.status, 303, await added.text());
        const row = queryOne<{ amount: number }>(db, `SELECT amount FROM transactions WHERE account_id = ?`, bank.id)!;
        assert.equal(row.amount, -minor, "the spend");

        const month = monthOf(todayIST());
        const assigned = await app.post(`/assign?month=${month}`, { category_id: food.id, amount: typed });
        assert.equal(assigned.status, 303, await assigned.text());
        const a = queryOne<{ amount: number }>(
          db, `SELECT amount FROM assignments WHERE category_id = ? AND month = ?`, food.id, month,
        )!;
        assert.equal(a.amount, minor, "the assignment");
      } finally {
        await app.close();
      }
    });
  });
}

describe("ENGINE-FX · editing a row in a dollar account of a rupee budget", () => {
  test("saving the form unchanged but for the memo keeps both figures", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    seedMember(db, "m-priya", "Priya");
    recordFxRate(db, { base: "USD", quote: "INR", rate: 84, asOf: "2026-01-01", source: "t" });
    const group = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
    const food = createCategory(db, actor, { groupId: group.id, name: "Food" });
    const fuel = createCategory(db, actor, { groupId: group.id, name: "Fuel" });
    const usd = createAccount(db, actor, {
      name: "Fictional US checking", kind: "budget", subtype: "savings", currency: "USD",
      openingBalance: 1_000_00, openingDate: "2026-11-01",
    });
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const added = await app.post("/add", {
        account_id: usd.id, amount: "12.50", direction: "out", date: todayIST(),
        split_category_0: food.id, split_category_1: fuel.id, split_amount_1: "2.50",
      });
      assert.equal(added.status, 303, await added.text());
      const before = queryOne<{ id: string; amount: number; native_amount: number }>(
        db, `SELECT id, amount, native_amount FROM transactions WHERE account_id = ?`, usd.id,
      )!;
      assert.equal(before.native_amount, -12_50);
      assert.equal(before.amount, -1_050_00);
      const linesBefore = getSplits(db, before.id).map((s) => s.amount).sort((x, y) => x - y);

      // What the edit form offers, posted back as it stands with a new memo.
      const page = await (await app.get(`/transaction/${before.id}`)).text();
      const value = (name: string) => new RegExp(`name="${name}"[^>]*value="([^"]*)"`).exec(page)?.[1] ?? "";
      const saved = await app.post(`/transaction/${before.id}`, {
        amount: value("amount"), direction: "out", date: todayIST(), memo: "lunch",
        split_category_0: food.id, split_category_1: fuel.id, split_amount_1: value("split_amount_1"),
      });
      assert.equal(saved.status, 303, await saved.text());
      const after = queryOne<{ amount: number; native_amount: number }>(
        db, `SELECT amount, native_amount FROM transactions WHERE id = ?`, before.id,
      )!;
      assert.equal(after.native_amount, -12_50, "the bank's figure");
      assert.equal(after.amount, -1_050_00, "the budget's figure");
      assert.deepEqual(getSplits(db, before.id).map((s) => s.amount).sort((x, y) => x - y), linesBefore);
    } finally {
      await app.close();
    }
  });
});
