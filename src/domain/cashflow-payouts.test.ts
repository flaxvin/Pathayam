/**
 * FORECAST-1 · The cashflow calendar counts what it used to leave out.
 *
 * Interest a deposit pays out was named in docs/limitations.md as missing:
 * the deposit is worth its principal, so the interest only exists as cash
 * arriving somewhere, and the calendar never showed it. And a loan's rate
 * change recorded ahead moved nothing on the calendar until the day it
 * applied, because the loan's projection prices what is left at today's rate.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees } from "../core/money.ts";
import { todayIST, addDays } from "../core/dates.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { payoutsBetween, addMonthsToDate, type DepositTerms } from "../deposits/accrual.ts";
import { createAccount } from "./accounts.ts";
import { setDepositTerms, listInterestPayouts } from "./deposits.ts";
import { createLoan, recordRateChange } from "./loans.ts";
import { projectCashflow, cashflowItems } from "./schedules.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };

const payingFd: DepositTerms = {
  kind: "fd", principal: rupees(1_00_000), instalment: null, rateBp: 700, compounding: "quarterly",
  startDate: "2025-01-01", maturityDate: "2026-01-01", payout: "periodic",
};

describe("FORECAST-1 · interest paid out, dated", () => {
  test("a quarterly payout pays a quarter of the year's interest on each compounding date", () => {
    // 1,00,000 × 7% ÷ 4 = 1,750 a quarter, four times, the last with the principal.
    assert.deepEqual(payoutsBetween(payingFd, rupees(1_00_000), "2025-01-01", "2026-12-31"), [
      { date: "2025-04-01", amount: rupees(1_750) },
      { date: "2025-07-01", amount: rupees(1_750) },
      { date: "2025-10-01", amount: rupees(1_750) },
      { date: "2026-01-01", amount: rupees(1_750) },
    ]);
  });

  test("a broken last period pays simple interest for its days", () => {
    // 01-10 to 15-11 is 45 days: 1,00,000 × 7% × 45 ÷ 365 = 863.01.
    const out = payoutsBetween({ ...payingFd, maturityDate: "2025-11-15" }, rupees(1_00_000), "2025-08-01", "2026-12-31");
    assert.deepEqual(out, [
      { date: "2025-10-01", amount: rupees(1_750) },
      { date: "2025-11-15", amount: 86_301 },
    ]);
  });

  test("a cumulative deposit pays nothing out", () => {
    assert.deepEqual(payoutsBetween({ ...payingFd, payout: "cumulative" }, rupees(1_00_000), "2025-01-01", "2026-12-31"), []);
  });

  test("the calendar counts the payout as money arriving, and a private deposit stays its holder's", () => {
    const db = freshHousehold();
    const today = todayIST();
    const start = addMonthsToDate(today, -1);
    const fd = createAccount(db, ravi, {
      name: "Fictional Bank FD", kind: "tracking", subtype: "fixed-deposit",
      openingDate: start, openingBalance: rupees(1_00_000), holderMemberId: RAVI, visibility: "private",
    }).id;
    setDepositTerms(db, ravi, fd, {
      kind: "fd", principal: rupees(1_00_000), rateBp: 700, compounding: "quarterly",
      startDate: start, maturityDate: addMonthsToDate(start, 24), payout: "periodic",
    }, start);

    const payouts = listInterestPayouts(db, { from: today, to: addDays(today, 120), viewerMemberId: RAVI });
    assert.equal(payouts[0]?.date, addMonthsToDate(start, 3));
    assert.equal(payouts[0]?.amount, rupees(1_750));

    const calendar = projectCashflow(db, { days: 120, viewerMemberId: RAVI });
    const day = calendar.days.find((d) => d.date === addMonthsToDate(start, 3))!;
    assert.deepEqual(day.inflows, [{ label: "Fictional Bank FD interest", amount: rupees(1_750), confirmed: true }]);
    assert.equal(calendar.days.at(-1)!.projectedBalance - calendar.openingBalance, rupees(1_750));

    assert.deepEqual(listInterestPayouts(db, { from: today, to: addDays(today, 120), viewerMemberId: PRIYA }), []);
    assert.ok(projectCashflow(db, { days: 120, viewerMemberId: PRIYA }).days.every((d) => d.inflows.length === 0));
  });
});

describe("FORECAST-1 · a rate change dated ahead moves the instalments from its date", () => {
  test("instalments after the reset are dearer, the ones before it are not", () => {
    const db = freshHousehold();
    const today = todayIST();
    const bank = createAccount(db, ravi, {
      name: "Bank", kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(5_00_000),
    }).id;
    const first = addDays(today, 10);
    const loan = createLoan(db, ravi, {
      lender: "Fictional Bank", loanType: "personal", sanctioned: rupees(1_00_000),
      sanctionDate: today, interestModel: "reducing", annualRatePct: 12,
      tenureMonths: 12, currentOutstanding: rupees(1_00_000), repaymentAccountId: bank,
      firstInstalmentDate: first,
    });
    const before = cashflowItems(db, { days: 200, viewerMemberId: RAVI }).items.filter((i) => i.source.kind === "loan");
    assert.ok(before.length >= 6);
    assert.ok(before.every((i) => Math.abs(i.amount - before[0]!.amount) <= 1), "one instalment throughout, to the paisa");
    assert.equal(before[0]!.accountId, bank);

    // Applies from the third instalment.
    recordRateChange(db, ravi, { loanId: loan.id, effectiveFrom: addMonthsToDate(first, 2), annualRatePct: 15 });
    const after = cashflowItems(db, { days: 200, viewerMemberId: RAVI }).items.filter((i) => i.source.kind === "loan");
    assert.equal(after[0]!.amount, before[0]!.amount);
    assert.equal(after[1]!.amount, before[1]!.amount);
    assert.ok(after[2]!.amount < before[2]!.amount, "a larger outflow from the reset on");
    assert.ok(Math.abs(after[3]!.amount - after[2]!.amount) <= 1);
    // 1,00,000 at 12% over 12 months is 8,884.88 a month.
    assert.equal(before[0]!.amount, -888_488);
  });
});
