/**
 * FORECAST-1 · The per-account forecast and its what-if scenarios.
 *
 * Built on the calendar's items, each moving the account it names; what the
 * app cannot place moves the total only. A scenario is laid over the baseline
 * and never posts anything. Private things stay their holder's.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { undoEvent, queryEvents } from "../core/events.ts";
import { queryValue } from "../db/db.ts";
import { rupees, type Paise } from "../core/money.ts";
import { todayIST, addDays } from "../core/dates.ts";
import { Refusal } from "../core/refusal.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { addMonthsToDate } from "../deposits/accrual.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { ensurePersonalBudget } from "./budgets.ts";
import { createSchedule } from "./schedules.ts";
import { createLoan } from "./loans.ts";
import { createPolicy } from "./insurance.ts";
import { eventVisibility } from "./event-visibility.ts";
import {
  projectForecast, compareForecasts, advanceTaxStillDue, parseMonths,
  createScenario, addScenarioChange, removeScenarioChange, deleteScenario, updateScenario,
  listScenarios, getScenario,
} from "./forecast.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };
const priya: Actor = { memberId: PRIYA, source: "ui" };

function household() {
  const db = freshHousehold();
  const today = todayIST();
  const savings = createAccount(db, ravi, {
    name: "Savings", kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(50_000),
  }).id;
  const salaryAc = createAccount(db, ravi, {
    name: "Salary account", kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(10_000),
  }).id;
  const g = createGroup(db, ravi, "Home");
  const rent = createCategory(db, ravi, { groupId: g.id, name: "Rent" }).id;
  const salary = createSchedule(db, ravi, {
    name: "Salary", accountId: salaryAc, amount: rupees(80_000), recurrence: "monthly", nextDue: addDays(today, 5),
  });
  createSchedule(db, ravi, {
    name: "Rent", accountId: savings, categoryId: rent, amount: -rupees(30_000) as Paise,
    recurrence: "monthly", nextDue: addDays(today, 2),
  });
  return { db, today, savings, salaryAc, salary, rent };
}

describe("FORECAST-1 · the baseline, per account", () => {
  test("each schedule moves its own account, and the lowest point is found", () => {
    const { db, today, savings, salaryAc } = household();
    const f = projectForecast(db, { months: 3, viewerMemberId: RAVI });
    assert.equal(f.to, addMonthsToDate(today, 3));
    const s = f.accounts.find((a) => a.accountId === savings)!;
    const pay = f.accounts.find((a) => a.accountId === salaryAc)!;
    // 50,000 less rent three times: below zero at the second rent.
    assert.equal(s.firstBelowZero, addMonthsToDate(addDays(today, 2), 1));
    assert.equal(s.lowest, rupees(50_000 - 90_000));
    assert.equal(s.closing, s.lowest);
    assert.equal(pay.lowest, rupees(10_000));
    assert.equal(pay.closing, rupees(10_000 + 3 * 80_000));
    assert.equal(f.total.closing, rupees(60_000 + 240_000 - 90_000));
    assert.equal(s.daily.length, f.total.daily.length);
    assert.ok(f.warnings.some((w) => w.startsWith("Savings goes below zero on")), f.warnings.join(" | "));
    assert.ok(!f.warnings.some((w) => w.startsWith("All accounts")), "the total stays above zero");
  });

  test("a floor warns before zero does", () => {
    const { db } = household();
    const f = projectForecast(db, { months: 3, viewerMemberId: RAVI, floor: rupees(60_000) as Paise });
    assert.ok(f.warnings.some((w) => /Salary account is already below your floor of ₹60,000/.test(w)), f.warnings.join(" | "));
  });

  test("months is 3, 6 or 12; anything else is 3", () => {
    assert.equal(parseMonths("12"), 12);
    assert.equal(parseMonths(7), 3);
    assert.equal(parseMonths("x"), 3);
  });

  test("a premium counts in the total only, unless a schedule already pays its envelope", () => {
    const { db, today, rent } = household();
    createPolicy(db, ravi, {
      insurer: "Fictional Health", kind: "health", premium: rupees(12_000) as Paise, frequency: "yearly",
      nextDue: addDays(today, 20), startDate: addDays(today, -345), taxGroup: "none",
    });
    let f = projectForecast(db, { months: 3, viewerMemberId: RAVI });
    const premium = f.items.find((i) => i.source.kind === "premium")!;
    assert.equal(premium.amount, -rupees(12_000));
    assert.equal(premium.accountId, null);
    assert.equal(f.unplaced.outflow, rupees(12_000));

    createPolicy(db, ravi, {
      insurer: "Fictional Life", kind: "term-life", premium: rupees(5_000) as Paise, frequency: "yearly",
      nextDue: addDays(today, 25), startDate: addDays(today, -340), taxGroup: "none", categoryId: rent,
    });
    f = projectForecast(db, { months: 3, viewerMemberId: RAVI });
    assert.equal(f.items.filter((i) => i.source.kind === "premium").length, 1, "the rent schedule pays that envelope");
  });

  test("advance tax still due asks for what is not yet paid", () => {
    const due = advanceTaxStillDue([
      { date: "2026-06-15", cumulativeAmount: rupees(15_000), paidByThen: rupees(20_000) },
      { date: "2026-09-15", cumulativeAmount: rupees(45_000), paidByThen: rupees(20_000) },
      { date: "2026-12-15", cumulativeAmount: rupees(75_000), paidByThen: rupees(20_000) },
      { date: "2027-03-15", cumulativeAmount: rupees(1_00_000), paidByThen: rupees(20_000) },
    ] as never, "2026-12-01");
    assert.deepEqual(due, [
      { date: "2026-12-15", amount: rupees(55_000) },
      { date: "2027-03-15", amount: rupees(25_000) },
    ]);
  });

  test("somebody else's private account is not in it", () => {
    const { db, today } = household();
    createAccount(db, priya, {
      name: "Priya's own", kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(7_000),
      holderMemberId: PRIYA, visibility: "private", budgetId: ensurePersonalBudget(db, PRIYA, "Priya").id,
    });
    assert.ok(!projectForecast(db, { months: 3, viewerMemberId: RAVI }).accounts.some((a) => a.name === "Priya's own"));
    assert.ok(projectForecast(db, { months: 3, viewerMemberId: PRIYA }).accounts.some((a) => a.name === "Priya's own"));
  });
});

describe("FORECAST-1 · what-if scenarios", () => {
  test("a salary rise, a one-off and a recurring outflow move the accounts they name, and nothing is posted", () => {
    const { db, today, savings, salaryAc, salary } = household();
    const transactions = queryValue<number>(db, `SELECT COUNT(*) FROM transactions`);
    const s = createScenario(db, ravi, { name: "New job" });
    addScenarioChange(db, ravi, s.id, {
      kind: "change-amount", scheduleId: salary.id, date: addDays(today, 30), amount: rupees(1_00_000), direction: "in",
    });
    addScenarioChange(db, ravi, s.id, {
      kind: "one-off", label: "Laptop", date: addDays(today, 10), amount: rupees(20_000), direction: "out", accountId: savings,
    });
    const scenario = addScenarioChange(db, ravi, s.id, {
      kind: "recurring", label: "Gym", date: addDays(today, 1), every: "monthly", amount: rupees(2_000), direction: "out", accountId: savings,
    });
    assert.equal(scenario.changes.length, 3);

    const base = projectForecast(db, { months: 3, viewerMemberId: RAVI });
    const what = projectForecast(db, { months: 3, viewerMemberId: RAVI, changes: scenario.changes });
    const pay = what.accounts.find((a) => a.accountId === salaryAc)!;
    // The first salary at 80,000, the next two at 1,00,000.
    assert.equal(pay.closing, rupees(10_000 + 80_000 + 2 * 1_00_000));
    const sav = what.accounts.find((a) => a.accountId === savings)!;
    const gyms = what.items.filter((i) => i.label === "Gym").length;
    assert.equal(sav.closing, base.accounts.find((a) => a.accountId === savings)!.closing - rupees(20_000) - gyms * rupees(2_000));

    const cmp = compareForecasts(base, what);
    assert.equal(cmp.rows.at(-1)!.closingChange, what.total.closing - base.total.closing);
    assert.equal(queryValue<number>(db, `SELECT COUNT(*) FROM transactions`), transactions, "nothing posted");
  });

  test("taking a schedule out from a date, and a new loan", () => {
    const { db, today, savings, salary } = household();
    const s = createScenario(db, ravi, { name: "Break" });
    addScenarioChange(db, ravi, s.id, { kind: "remove", item: `schedule:${salary.id}`, date: addDays(today, 30) });
    const sc = addScenarioChange(db, ravi, s.id, {
      kind: "new-loan", label: "Car loan", amount: rupees(1_00_000), ratePct: 12, months: 12,
      firstInstalment: addDays(today, 40), disbursedOn: addDays(today, 10), accountId: savings,
    });
    const f = projectForecast(db, { months: 3, viewerMemberId: RAVI, changes: sc.changes });
    assert.equal(f.items.filter((i) => i.source.kind === "schedule" && i.source.id === salary.id).length, 1);
    assert.ok(f.items.some((i) => i.label === "Car loan paid out (what if)" && i.amount === rupees(1_00_000)));
    const emis = f.items.filter((i) => i.label === "Car loan instalment (what if)");
    assert.ok(emis.length >= 1);
    assert.equal(emis[0]!.amount, -888_488, "8,884.88 a month");
  });

  test("a prepayment lowers the instalment when the instalment is what moves", () => {
    const { db, today, savings } = household();
    const loan = createLoan(db, ravi, {
      lender: "Fictional Bank", loanType: "personal", sanctioned: rupees(1_00_000),
      sanctionDate: today, interestModel: "reducing", annualRatePct: 12,
      tenureMonths: 12, currentOutstanding: rupees(1_00_000), repaymentAccountId: savings,
      firstInstalmentDate: addDays(today, 10),
    });
    const s = createScenario(db, ravi, { name: "Prepay" });
    const sc = addScenarioChange(db, ravi, s.id, {
      kind: "prepayment", loanId: loan.id, date: addDays(today, 15), amount: rupees(50_000), mode: "emi",
    });
    const f = projectForecast(db, { months: 3, viewerMemberId: RAVI, changes: sc.changes });
    const loanItems = f.items.filter((i) => i.source.kind === "loan");
    assert.equal(loanItems[0]!.amount, -888_488);
    assert.ok(-loanItems[1]!.amount < 888_488 * 0.6, "about half the instalment after half the loan is paid");
    const lump = f.items.find((i) => i.label.endsWith("prepayment (what if)"))!;
    assert.equal(lump.amount, -rupees(50_000));
    assert.equal(lump.accountId, savings);
  });

  test("a scenario is its maker's until shared, and a shared one may not name a private account", () => {
    const { db, today } = household();
    const mine = createAccount(db, ravi, {
      name: "Ravi's own", kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(1_000),
      holderMemberId: RAVI, visibility: "private", budgetId: ensurePersonalBudget(db, RAVI, "Ravi").id,
    }).id;
    const s = createScenario(db, ravi, { name: "Quiet plan" });
    addScenarioChange(db, ravi, s.id, {
      kind: "one-off", label: "Gift", date: addDays(today, 3), amount: rupees(5_000), direction: "out", accountId: mine,
    });
    assert.deepEqual(listScenarios(db, PRIYA), []);
    assert.equal(getScenario(db, s.id, PRIYA), null);
    assert.throws(() => addScenarioChange(db, priya, s.id, { kind: "one-off", date: today, amount: 1 }), /does not exist/);
    assert.throws(() => updateScenario(db, ravi, s.id, { visibility: "household" }), Refusal);

    const event = queryEvents(db, { entity: "forecast-scenario", entityId: s.id, limit: 1 })[0]!;
    assert.equal(eventVisibility(db, PRIYA)(event), false);
    assert.equal(eventVisibility(db, RAVI)(event), true);

    // Applied for somebody who cannot see the account, the change is dropped.
    const sc = getScenario(db, s.id, RAVI)!;
    const forPriya = projectForecast(db, { months: 3, viewerMemberId: PRIYA, changes: sc.changes });
    assert.ok(!forPriya.items.some((i) => i.label === "Gift"));

    const shared = createScenario(db, ravi, { name: "Family plan", visibility: "household" });
    assert.equal(listScenarios(db, PRIYA).length, 1);
    assert.throws(() => addScenarioChange(db, ravi, shared.id, {
      kind: "one-off", date: today, amount: rupees(1), direction: "out", accountId: mine,
    }), /private/);
  });

  test("a change can be taken out, a scenario removed, and the removal undone", () => {
    const { db, today } = household();
    const s = createScenario(db, ravi, { name: "Try" });
    const withOne = addScenarioChange(db, ravi, s.id, { kind: "one-off", date: addDays(today, 1), amount: rupees(10), direction: "in" });
    assert.equal(removeScenarioChange(db, ravi, s.id, withOne.changes[0]!.id).changes.length, 0);
    assert.throws(() => addScenarioChange(db, ravi, s.id, { kind: "one-off", date: "soon", amount: 1 }), /not a date/);
    assert.throws(() => addScenarioChange(db, ravi, s.id, { kind: "one-off", date: today, amount: 0 }), /greater than zero/);
    deleteScenario(db, ravi, s.id);
    assert.equal(listScenarios(db, RAVI).length, 0);
    const removal = queryEvents(db, { entity: "forecast-scenario", entityId: s.id, limit: 1 })[0]!;
    undoEvent(db, removal.id, ravi);
    assert.equal(listScenarios(db, RAVI).length, 1);
  });
});
