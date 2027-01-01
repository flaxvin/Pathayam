/**
 * DEC-W30-5 (weekly 30-12-2026) · Overview's "Due soon" lists an unpaid card
 * statement past its due date first. With a ₹18,000 statement five days
 * overdue it read "Nothing due in the next two weeks" while Cards and the
 * budget warned; the cash projection pays it today and says since when.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { addDays, todayIST, formatDate } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { createAccount, recordCardStatement } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { createTransaction, createTransfer } from "../domain/transactions.ts";
import { cashflowItems, createSchedule } from "../domain/schedules.ts";
import { freshHousehold, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";

const priya: Actor = { memberId: PRIYA, source: "ui" };

function overdueCard() {
  const db = freshHousehold();
  const today = todayIST();
  const bank = createAccount(db, priya, {
    name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: addDays(today, -80), openingBalance: rupees(1_00_000),
  });
  const card = createAccount(db, priya, {
    name: "ZZ Regalia", kind: "credit", subtype: "credit-card", institution: "HDFC", openingDate: addDays(today, -80),
  });
  const g = createGroup(db, priya, "Spending");
  const shop = createCategory(db, priya, { groupId: g.id, name: "Shopping" });
  createTransaction(db, priya, {
    accountId: card.id, amount: -rupees(18_000), date: addDays(today, -40), categoryId: shop.id, payeeName: "Shop",
  });
  recordCardStatement(db, priya, {
    accountId: card.id, statementDate: addDays(today, -25), dueDate: addDays(today, -5), amount: rupees(18_000),
  });
  createSchedule(db, priya, {
    name: "Rent", accountId: bank.id, categoryId: shop.id, amount: -rupees(30_000), recurrence: "monthly", nextDue: addDays(today, 3),
  });
  return { db, bank, card, today };
}

describe("DEC-W30-5 · an overdue card statement in Due soon and the projection", () => {
  test("listed first on Overview, with since when and the way to pay it", async () => {
    const { db, today } = overdueCard();
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      const page = await (await app.get("/overview")).text();
      const dueSoon = page.slice(page.indexOf(">Due soon</h2>"), page.indexOf(">Worth noticing</h2>"));
      assert.ok(!dueSoon.includes("Nothing due in the next two weeks"));
      const text = dueSoon.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      assert.match(text, new RegExp(`ZZ Regalia statement overdue since ${formatDate(addDays(today, -5))}`));
      assert.ok(text.indexOf("ZZ Regalia") < text.indexOf("Rent"), "before the bills still to come");
      assert.ok(dueSoon.includes('href="/cards"'));
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("the projection pays it today and marks it overdue; paid, it leaves both", async () => {
    const { db, bank, card, today } = overdueCard();
    const item = () => cashflowItems(db, { today, days: 60 }).items.filter((i) => i.source.kind === "card");
    assert.deepEqual(
      item().map((i) => [i.date, i.amount, i.overdueSince]),
      [[today, -rupees(18_000), addDays(today, -5)]],
    );
    createTransfer(db, priya, { fromAccountId: bank.id, toAccountId: card.id, amount: rupees(18_000), date: today });
    assert.deepEqual(item(), []);
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      const page = await (await app.get("/overview")).text();
      assert.ok(!page.includes("ZZ Regalia statement"));
    } finally { await app.close(); }
  });
});
