/**
 * DEC-W23-10 (weekly 23-12-2026) · A card-EMI plan's envelope target follows
 * the next instalment. The GST on the interest falls every month, and the
 * target stayed at the first month's figure: ₹5,550.50 asked when ₹5,540.00
 * was due next (₹60,000, 12 months, 15%).
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { undoEvent, type Actor } from "../core/events.ts";
import { addDays, monthOf, todayIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { queryOne } from "../db/db.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory, setAssigned, getTarget } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { convertToEmi } from "./card-emi.ts";
import { recordInstalment, paymentCategoryForLoan, createLoan } from "./loans.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";

const actor: Actor = { memberId: RAVI, source: "ui" };

describe("DEC-W23-10 · the card-EMI envelope target after each instalment", () => {
  test("asks for the next instalment and its GST, and undo puts the first figure back", () => {
    const db = freshHousehold();
    const today = todayIST();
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
    const plan = convertToEmi(db, actor, { transactionId: charge.id, tenureMonths: 12, annualRatePct: 15 }).loan;
    const envelope = paymentCategoryForLoan(db, plan.id)!;
    assert.equal(getTarget(db, envelope.id)!.amount, 5_550_50, "₹5,415.50 and ₹135.00 GST on ₹750 of interest");

    recordInstalment(db, actor, {
      loanId: plan.id, date: today, amount: 5_415_50 as never, principal: null, interest: null, fromAccountId: card.id,
    });
    // Next month's interest is ₹691.68, its GST ₹124.50.
    assert.equal(getTarget(db, envelope.id)!.amount, 5_540_00);

    const event = queryOne<{ id: string }>(db, `SELECT id FROM events WHERE entity = 'loan' AND action = 'instalment'`)!;
    assert.equal(undoEvent(db, event.id, actor, { force: true }).ok, true);
    assert.equal(getTarget(db, envelope.id)!.amount, 5_550_50);
  });

  test("an ordinary loan's target does not move on a part payment", () => {
    const db = freshHousehold();
    const today = todayIST();
    const bank = createAccount(db, actor, {
      name: "Bank", kind: "budget", subtype: "savings", openingBalance: rupees(3_00_000), openingDate: today,
    });
    const loan = createLoan(db, actor, {
      lender: "ZZ Bank", loanType: "personal", sanctioned: rupees(1_00_000), sanctionDate: today,
      interestModel: "reducing", annualRatePct: 12, tenureMonths: 12,
      repaymentAccountId: bank.id, disbursementDestination: "third-party",
    });
    const envelope = paymentCategoryForLoan(db, loan.id)!;
    const before = getTarget(db, envelope.id)!.amount;
    recordInstalment(db, actor, {
      loanId: loan.id, date: today, amount: rupees(2_000), principal: rupees(1_000), interest: rupees(1_000), fromAccountId: bank.id,
    });
    assert.equal(getTarget(db, envelope.id)!.amount, before);
  });
});
