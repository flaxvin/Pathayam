/**
 * LOANS-40 (11-12-2026) · A prepayment funded "from Ready to Assign".
 *
 * The prepay form offered "Ready to Assign" as the source and moved nothing:
 * the lump sum left through the loan's envelope, which holds one instalment, so
 * the budget read "Car loan is over by ₹1,00,000" and Reports and FIRE counted
 * a lakh of spending. It is assigned to the loan's envelope first now, and
 * refused when Ready to Assign is short.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { startTestApp } from "../web/harness.test-data.ts";
import { createAccount } from "./accounts.ts";
import { createLoan, recordPrepayment, paymentCategoryForLoan } from "./loans.ts";
import { execute } from "../db/db.ts";
import { loadEngineInput } from "../engine/repository.ts";
import { computeBudget } from "../engine/engine.ts";
import { monthOf, todayIST } from "../core/dates.ts";
import { Refusal } from "../core/refusal.ts";
import { rupees, type Paise } from "../core/money.ts";

const actor = { memberId: RAVI, source: "ui" as const };

function setup(opening: Paise) {
  const db = freshHousehold();
  const bank = createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: opening,
  }).id;
  const loan = createLoan(db, actor, {
    lender: "Imaginary Bank", loanType: "car", sanctioned: rupees(5_00_000), sanctionDate: "2026-01-01",
    interestModel: "reducing", annualRatePct: 9, tenureMonths: 60,
    currentOutstanding: rupees(5_00_000), repaymentAccountId: bank,
  });
  execute(db, `UPDATE loans SET created_at = ? WHERE id = ?`, "2026-01-01T10:00:00+05:30", loan.id);
  const month = monthOf(todayIST());
  const state = () => computeBudget(loadEngineInput(db, { through: month, budgetId: "budget-household" })).get(month)!;
  const envelope = paymentCategoryForLoan(db, loan.id)!.id;
  return { db, bank, loan, month, state, envelope };
}

describe("LOANS-40 · prepaying from Ready to Assign", () => {
  test("assigns the amount to the loan's envelope, so it is not overspent", () => {
    const { db, loan, state, envelope } = setup(rupees(10_00_000));
    const before = state();
    const envBefore = before.categories.get(envelope)!.balance;
    recordPrepayment(db, actor, {
      loanId: loan.id, date: todayIST(), amount: rupees(1_00_000), mode: "tenure",
      charge: rupees(1_000), fromReadyToAssign: true,
    });
    const after = state();
    assert.equal(after.categories.get(envelope)!.balance, envBefore,
      "the envelope is where it was: the lump sum was assigned to it, then paid out of it");
    assert.equal(after.readyToAssign, before.readyToAssign - rupees(1_01_000),
      "Ready to Assign paid for it, charge included");
    db.close();
  });

  test("is refused with the figure when Ready to Assign is short, and nothing moves", () => {
    const { db, loan, state } = setup(rupees(50_000));
    const before = state().readyToAssign;
    assert.throws(
      () => recordPrepayment(db, actor, {
        loanId: loan.id, date: todayIST(), amount: rupees(1_00_000), mode: "tenure", fromReadyToAssign: true,
      }),
      (err: unknown) => err instanceof Refusal && /Ready to Assign has ₹/.test(err.message),
    );
    assert.equal(state().readyToAssign, before);
    db.close();
  });

  test("the prepay form's default source does the same", async () => {
    const { db, loan, state, envelope } = setup(rupees(10_00_000));
    const envBefore = state().categories.get(envelope)!.balance;
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      const page = await (await app.get(`/loans/${loan.id}/prepay`)).text();
      assert.match(page, /Ready to Assign — ₹/);
      const res = await app.post(`/loans/${loan.id}/prepay`, {
        amount: "100000.00", at_month: "1", mode: "tenure", funding_category_id: "",
      });
      assert.ok(res.status < 400, `posted: ${res.status}`);
      assert.equal(state().categories.get(envelope)!.balance, envBefore);
    } finally { await app.close(); }
  });
});
