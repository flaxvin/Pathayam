/**
 * DEBUG-ENGINE-15 · A schedule that has not been ticked off for a long while
 * still costs money in the days ahead.
 *
 * The projection walked each schedule forward from its next due date, at most
 * 400 steps. A daily milk delivery nobody marks paid fell behind by 400 days
 * after thirteen months — and from then on it was gone from "Will you make
 * it?" entirely: ₹60 a day, ₹3,600 over the 60-day window, not projected.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createSchedule, projectCashflow } from "./schedules.ts";
import { rupees, type Paise } from "../core/money.ts";
import { addDays, type IsoDate } from "../core/dates.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };

test("a daily schedule 500 days behind is still projected every day ahead", () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const today = "2026-10-22" as IsoDate;
  const bank = createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings",
    openingDate: "2024-01-01", openingBalance: rupees(50_000) as Paise,
  }).id;
  const group = createGroup(db, actor, "Everyday");
  const milk = createCategory(db, actor, { groupId: group.id, name: "Milk" }).id;
  createSchedule(db, actor, {
    name: "Milk", accountId: bank, categoryId: milk, amount: -rupees(60) as Paise,
    recurrence: "daily", nextDue: addDays(today, -500),
  });

  const cashflow = projectCashflow(db, { today, days: 10 });
  const milkDays = cashflow.days.filter((d) => d.outflows.some((o) => o.label === "Milk"));
  assert.equal(milkDays.length, 11, "today and each of the next ten days");
  // MONEY-63 · Plus yesterday's, the most recent one missed, projected today.
  assert.equal(cashflow.lowestBalance, rupees(50_000 - 60 * 12));
  db.close();
});

/*
 * MONEY-63 · A bill just missed is still owed. Weekly UI pass 16-12-2026: rent
 * ₹30,000 due 14-12, not ticked off by 16-12, was dropped from "Will you make
 * it?" by the catch-up, so the lowest point read ₹30,000 too high and the list
 * said "next 14-12-2026" with no mark.
 */
test("rent missed two days ago is projected today, overdue since its due date", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const today = "2026-12-16" as IsoDate;
  const bank = createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings",
    openingDate: "2026-01-01", openingBalance: rupees(1_00_000) as Paise,
  }).id;
  const group = createGroup(db, actor, "Home");
  const rent = createCategory(db, actor, { groupId: group.id, name: "Rent" }).id;
  createSchedule(db, actor, {
    name: "Rent", accountId: bank, categoryId: rent, amount: -rupees(30_000) as Paise,
    recurrence: "monthly", nextDue: "2026-12-14",
  });
  createSchedule(db, actor, {
    name: "Salary", accountId: bank, amount: rupees(50_000) as Paise,
    recurrence: "monthly", nextDue: "2026-12-01",
  });

  const cashflow = projectCashflow(db, { today, days: 20 });
  const first = cashflow.days[0]!;
  assert.equal(first.date, today);
  assert.deepEqual(first.outflows, [
    { label: "Rent", amount: rupees(30_000), confirmed: true, overdueSince: "2026-12-14" },
  ]);
  assert.deepEqual(first.inflows, [], "a salary not ticked off is not counted on a guess");
  assert.equal(cashflow.lowestBalance, rupees(70_000));

  const { renderSchedules } = await import("../web/pages/analysis.ts");
  const { listSchedules, describeCashflow } = await import("./schedules.ts");
  const page = String(renderSchedules({
    schedules: listSchedules(db), detected: [], cashflow, cashflowReading: describeCashflow(cashflow),
    subscriptions: [], horizon: 20, categoryNames: new Map(), today,
  })).replace(/\s+/g, " ");
  assert.equal(page.match(/overdue since 14-12-2026/g)?.length, 2, "on the schedule and on today's line");
  assert.ok(!page.includes("overdue since 01-12-2026"), "money coming in is not marked overdue");
  db.close();
});

test("only the most recent missed occurrence, not every month behind", () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const today = "2026-12-16" as IsoDate;
  const bank = createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings",
    openingDate: "2026-01-01", openingBalance: rupees(1_00_000) as Paise,
  }).id;
  const rent = createCategory(db, actor, { groupId: createGroup(db, actor, "Home").id, name: "Rent" }).id;
  createSchedule(db, actor, {
    name: "Rent", accountId: bank, categoryId: rent, amount: -rupees(30_000) as Paise,
    recurrence: "monthly", nextDue: "2026-09-14",
  });
  const first = projectCashflow(db, { today, days: 5 }).days[0]!;
  assert.deepEqual(first.outflows, [
    { label: "Rent", amount: rupees(30_000), confirmed: true, overdueSince: "2026-09-14" },
  ]);
  db.close();
});
