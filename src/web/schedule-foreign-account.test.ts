/**
 * DEC-T31-2 (top-down 31-12-2026) · Schedules on an account kept in another
 * currency. A schedule's amount is in its account's currency and Mark paid
 * posts it as that, but detection suggested the budget's (rupee) figure,
 * /schedules printed the amount with the rupee sign, and "Will you make it?"
 * projected it unconverted.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Paise } from "../core/money.ts";
import { addDays, todayIST } from "../core/dates.ts";
import { queryAll } from "../db/db.ts";
import { recordFxRate } from "../domain/assets.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { createSchedule, markPaid, detectSchedules, cashflowItems, subscriptions } from "../domain/schedules.ts";
import { createTransaction } from "../domain/transactions.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };

function seed() {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-01-01", source: "t" });
  const g = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const subs = createCategory(db, actor, { groupId: g.id, name: "Subs" });
  const usd = createAccount(db, actor, {
    name: "US checking", kind: "budget", subtype: "savings", currency: "USD",
    openingBalance: 10_000_00 as Paise, openingDate: "2026-01-01",
  });
  return { db, usd, subs };
}

describe("DEC-T31-2 · a schedule on a foreign-currency account", () => {
  test("detection suggests the account's own figure, and marking it paid posts that", () => {
    const { db, usd, subs } = seed();
    for (let i = 5; i >= 1; i--) {
      createTransaction(db, actor, {
        accountId: usd.id, amount: -15_99 as Paise, date: addDays(todayIST(), -30 * i),
        categoryId: subs.id, payeeName: "ZZ Streaming",
      });
    }
    const found = detectSchedules(db);
    assert.equal(found.length, 1);
    assert.equal(found[0]!.amount, -15_99, "$15.99, not the ₹1,359.15 the budget was charged");
    const s = createSchedule(db, actor, {
      name: "ZZ Streaming", accountId: usd.id, categoryId: subs.id, amount: found[0]!.amount,
      recurrence: "monthly", nextDue: todayIST(),
    });
    markPaid(db, actor, s.id, todayIST());
    const posted = queryAll<{ amount: number; native_amount: number | null }>(
      db, `SELECT amount, native_amount FROM transactions WHERE account_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`, usd.id,
    )[0]!;
    assert.equal(posted.native_amount ?? posted.amount, -15_99);
    assert.equal(posted.amount, -1_359_15, "₹1,359.15 in the budget at 85");
  });

  test("the projection and the subscriptions total convert at the latest stored rate", () => {
    const { db, usd, subs } = seed();
    createSchedule(db, actor, {
      name: "Netflix", accountId: usd.id, categoryId: subs.id, amount: -1_000_00 as Paise,
      recurrence: "monthly", nextDue: addDays(todayIST(), 5), isSubscription: true,
    });
    const items = cashflowItems(db, { days: 20 }).items.filter((i) => i.source?.kind === "schedule");
    assert.deepEqual(items.map((i) => i.amount), [-85_000_00], "$1,000 leaves as ₹85,000, not ₹1,000");
    assert.equal(subscriptions(db)[0]!.annualised, 12 * 85_000_00);
  });

  test("/schedules prints the schedule and the suggestion in the account's currency", async () => {
    const { db, usd, subs } = seed();
    createSchedule(db, actor, {
      name: "Netflix", accountId: usd.id, categoryId: subs.id, amount: -1_000_00 as Paise,
      recurrence: "monthly", nextDue: addDays(todayIST(), 5),
    });
    for (let i = 5; i >= 1; i--) {
      createTransaction(db, actor, {
        accountId: usd.id, amount: -15_99 as Paise, date: addDays(todayIST(), -30 * i),
        categoryId: subs.id, payeeName: "ZZ Streaming",
      });
    }
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const page = (await (await app.get(`/schedules`)).text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      assert.match(page, /Netflix[^₹]*\$1,000/, "the schedule's own figure, in dollars");
      assert.ok(!page.includes("₹1,000.00"), "nowhere as rupees");
      assert.match(page, /ZZ Streaming.{0,80}\$15\.99 going out/);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });
});
