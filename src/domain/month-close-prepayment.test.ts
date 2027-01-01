/**
 * DEC-W30-15 (weekly 30-12-2026) · A loan prepayment has its own "Paid down
 * debt" line in the month close. A ₹50,000 prepayment was ₹50,000 more "Went
 * out" and "Where it went: Car loan ₹50,000": "ended ₹32,749.50 ahead, 27%"
 * for a month that spent ₹17,250.50 of ₹1,00,000.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { todayIST, monthOf, addMonths, firstDayOfMonth, addDays } from "../core/dates.ts";
import { createAccount } from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import { createGroup, createCategory, setAssigned } from "./budget.ts";
import { createLoan, recordPrepayment, recordInstalment } from "./loans.ts";
import { monthCloseView } from "./month-close.ts";
import { renderMonthClose } from "../web/pages/month-close.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";

const actor: Actor = { memberId: RAVI, source: "ui" };

describe("DEC-W30-15 · a loan prepayment in the month close", () => {
  test("its own line, out of Went out and Where it went; an instalment stays spending", () => {
    const db = freshHousehold();
    const today = todayIST();
    const month = monthOf(today);
    const bank = createAccount(db, actor, {
      name: "Bank", kind: "budget", subtype: "savings", openingBalance: rupees(2_00_000),
      openingDate: addDays(firstDayOfMonth(month), -40),
    });
    const g = createGroup(db, actor, "Living");
    const food = createCategory(db, actor, { groupId: g.id, name: "Food" });
    createTransaction(db, actor, { accountId: bank.id, amount: rupees(1_00_000), date: today, payeeName: "Employer" });
    setAssigned(db, actor, month, food.id, rupees(20_000));
    createTransaction(db, actor, { accountId: bank.id, amount: -rupees(17_250.5), date: today, categoryId: food.id, payeeName: "Grocer" });
    const loan = createLoan(db, actor, {
      lender: "Car loan", loanType: "personal", sanctioned: rupees(6_00_000), sanctionDate: today,
      interestModel: "reducing", annualRatePct: 9.5, tenureMonths: 48,
      repaymentAccountId: bank.id, disbursementDestination: "third-party",
    });
    recordInstalment(db, actor, {
      loanId: loan.id, date: today, amount: rupees(15_000), principal: rupees(10_000), interest: rupees(5_000), fromAccountId: bank.id,
    });
    recordPrepayment(db, actor, {
      loanId: loan.id, date: today, amount: rupees(50_000), mode: "tenure", fromAccountId: bank.id, fromReadyToAssign: true,
    });

    const view = monthCloseView(db, month, addDays(firstDayOfMonth(addMonths(month, 1)), 14));
    assert.equal(view.outcome.paidDownDebt, rupees(50_000));
    assert.equal(view.outcome.spending, rupees(17_250.5) + rupees(15_000), "food and the instalment, not the prepayment");
    assert.equal(view.outcome.net, rupees(1_00_000) - rupees(32_250.5));
    assert.ok(
      view.outcome.biggestCategories.every((c) => c.amount !== rupees(65_000) && c.amount !== rupees(50_000)),
      "the loan's envelope shows the instalment only",
    );
    const page = String(renderMonthClose(view)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(page, /Paid down debt ₹50,000/);
    assert.match(page, /Went out ₹32,250\.50/);
  });

  test("a month with no prepayment has no such line", () => {
    const db = freshHousehold();
    const month = monthOf(todayIST());
    const view = monthCloseView(db, month, todayIST());
    assert.equal(view.outcome.paidDownDebt, 0);
    assert.ok(!String(renderMonthClose(view)).includes("Paid down debt"));
  });
});
