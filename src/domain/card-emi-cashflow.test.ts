/**
 * DEC-W23-1 (weekly 23-12-2026) · A card-EMI plan's instalments are in "Will
 * you make it?" and the forecast.
 *
 * Converting a ₹60,000 card charge to twelve instalments at 15% took the
 * ₹60,000 "card due" out of the projection (right) and put nothing back: the
 * plan has no first instalment date, so its schedule rows were undated and
 * dropped. ₹65,883.44 of instalments and GST were invisible.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { addDays, monthOf, todayIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { shiftMonths } from "../loans/amortisation.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory, setAssigned } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { convertToEmi } from "./card-emi.ts";
import { recordInstalment, projectLoan } from "./loans.ts";
import { cashflowItems, cardPaymentDate } from "./schedules.ts";
import { projectForecast } from "./forecast.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";

const actor: Actor = { memberId: RAVI, source: "ui" };
// The plan is priced at today's rate, so the charge is dated from today.
const today = todayIST();

function converted() {
  const db = freshHousehold();
  createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings", openingBalance: rupees(3_00_000), openingDate: addDays(today, -40),
  });
  const card = createAccount(db, actor, {
    name: "Card", kind: "credit", subtype: "credit-card", institution: "HDFC",
    openingDate: addDays(today, -40), statementDay: 18, dueDay: 5,
  });
  const g = createGroup(db, actor, "Spending");
  const elec = createCategory(db, actor, { groupId: g.id, name: "Electronics" });
  setAssigned(db, actor, monthOf(addDays(today, -3)), elec.id, rupees(60_000));
  const charge = createTransaction(db, actor, {
    accountId: card.id, amount: -rupees(60_000), date: addDays(today, -3), categoryId: elec.id, payeeName: "Croma",
  });
  const conv = convertToEmi(db, actor, { transactionId: charge.id, tenureMonths: 12, annualRatePct: 15 });
  return { db, card, loanId: conv.loan.id, charged: addDays(today, -3) };
}

describe("DEC-W23-1 · card-EMI instalments in the cash projection", () => {
  test("all twelve, each with its GST, on the card's payment dates", () => {
    const { db, loanId, charged } = converted();
    const items = cashflowItems(db, { today, days: 500 }).items.filter((i) => i.source?.kind === "loan");
    assert.equal(items.length, 12);
    assert.equal(items.reduce((s, i) => s + i.amount, 0), -65_883_44, "12 × ₹5,415.50 and ₹897.44 of GST");
    // ₹5,415.50 and 18% of the first month's ₹750 interest.
    assert.equal(items[0]!.amount, -(5_415_50 + 135_00));
    // Charged to the card a month after the plan's date and then a month
    // apart; each leaves the bank when the statement that takes it in is paid.
    const cycle = { due_day: 5, statement_day: 18 };
    assert.deepEqual(
      items.map((i) => i.date),
      Array.from({ length: 12 }, (_, k) => cardPaymentDate(cycle, shiftMonths(charged, k + 1))),
    );
    assert.ok(items[0]!.date > addDays(today, 25), "not before the first statement that carries one");
    assert.equal(items[0]!.accountId, null, "cash, through the card's bill");
    assert.match(items[0]!.label, /EMI instalment \(Card\)/);
    assert.equal(projectLoan(db, loanId)!.schedule.instalments[0]!.dueDate, null, "the plan itself stays undated");
  });

  test("an instalment recorded on the card moves to the card's own due, not counted twice", () => {
    const { db, card, loanId, charged } = converted();
    recordInstalment(db, actor, {
      loanId, date: shiftMonths(charged, 1), amount: 5_415_50 as never, principal: null, interest: null, fromAccountId: card.id,
    });
    const later = addDays(shiftMonths(charged, 1), 1);
    const all = cashflowItems(db, { today: later, days: 500 }).items;
    const plan = all.filter((i) => i.source?.kind === "loan");
    assert.equal(plan.length, 11);
    assert.equal(plan[0]!.date, cardPaymentDate({ due_day: 5, statement_day: 18 }, shiftMonths(charged, 2)));
    const due = all.filter((i) => i.source?.kind === "card");
    assert.equal(due.reduce((s, i) => s + i.amount, 0), -(5_415_50 + 135_00), "the recorded one is the card's bill now");
  });

  test("the forecast carries them too", () => {
    const { db } = converted();
    const forecast = projectForecast(db, { today, months: 3, viewerMemberId: null });
    const text = JSON.stringify(forecast);
    assert.ok(text.includes("EMI instalment (Card)"));
  });
});
