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
import { monthOf, todayIST, addMonths, formatMonth } from "../core/dates.ts";
import { setHeld } from "./budget.ts";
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

/*
 * MONEY-64 · Weekly 16-12-2026: the check read Ready to Assign only in the
 * prepayment's month. A month after it can hold less (money held for next
 * month, a cash overspend carried in), so a prepayment dated two months back
 * passed on that month's ₹2,00,000 while this month held ₹1,00,000 back, and
 * this month's Ready to Assign went to -₹50,000.
 */
describe("MONEY-64 · a backdated prepayment from Ready to Assign", () => {
  test("is refused when a later month would go below zero, naming that month", () => {
    const { db, loan, month, state } = setup(rupees(2_00_000));
    setHeld(db, actor, month, rupees(1_00_000) as Paise, "budget-household");
    const before = state().readyToAssign;
    assert.equal(before, rupees(1_00_000));
    const earlier = addMonths(month, -2);
    assert.throws(
      () => recordPrepayment(db, actor, {
        loanId: loan.id, date: `${earlier}-10`, amount: rupees(1_50_000), mode: "tenure", fromReadyToAssign: true,
      }),
      (err: unknown) => err instanceof Refusal
        && err.message.includes(`Ready to Assign in ${formatMonth(month)} has ₹1,00,000`),
    );
    assert.equal(state().readyToAssign, before, "nothing moved");
    recordPrepayment(db, actor, {
      loanId: loan.id, date: `${earlier}-10`, amount: rupees(1_00_000), mode: "tenure", fromReadyToAssign: true,
    });
    assert.equal(state().readyToAssign, 0, "up to what every month can spare still goes");
    db.close();
  });
});

/*
 * MONEY-65 · Weekly UI pass 16-12-2026: after a ₹1,00,000 prepayment from Ready
 * to Assign (plus a ₹2,000 charge) the loan's row read "Car loan · Funded ·
 * ₹1,02,000 of ₹15,073.88" with ₹0 in it. A prepayment is not the instalment.
 */
describe("MONEY-65 · a prepayment does not fund the instalment target", () => {
  test("the loan envelope's target still asks for the instalment, then counts what is assigned for it", async () => {
    const { buildBudgetView } = await import("../web/viewmodel.ts");
    const { setAssigned, getAssigned } = await import("./budget.ts");
    const { db, loan, month, envelope } = setup(rupees(10_00_000));
    recordPrepayment(db, actor, {
      loanId: loan.id, date: todayIST(), amount: rupees(1_00_000), mode: "tenure",
      charge: rupees(2_000), fromReadyToAssign: true,
    });
    const row = () => buildBudgetView(db, month, "budget-household").categories.get(envelope)!;
    const progress = row().progress!;
    assert.ok(progress.needed > 0, "the instalment is the target");
    assert.equal(progress.underfunded, progress.needed, "nothing assigned for the instalment yet");
    assert.equal(progress.state, "unfunded");

    setAssigned(db, actor, month, envelope, (getAssigned(db, month, envelope) + progress.needed) as Paise);
    assert.equal(row().progress!.state, "funded");
    db.close();
  });

  /*
   * DEC-W23-14 · Weekly 23-12-2026: the whole prepayment was taken off this
   * month's assigned even when it was paid from what the loan's own envelope
   * had saved in earlier months (funding_category_id = the loan's envelope).
   */
  test("DEC-W23-14 · a prepayment from the envelope's own savings leaves this month's instalment funded", async () => {
    const { buildBudgetView } = await import("../web/viewmodel.ts");
    const { setAssigned } = await import("./budget.ts");
    const { db, loan, month, envelope } = setup(rupees(10_00_000));
    const row = () => buildBudgetView(db, month, "budget-household").categories.get(envelope)!;
    const instalment = row().progress!.needed;
    // ₹1,00,000 saved in the envelope last month; this month the instalment.
    setAssigned(db, actor, addMonths(month, -1), envelope, rupees(1_00_000) as Paise);
    setAssigned(db, actor, month, envelope, instalment as Paise);
    assert.equal(row().progress!.state, "funded");
    recordPrepayment(db, actor, {
      loanId: loan.id, date: todayIST(), amount: rupees(1_00_000), mode: "tenure", fundingCategoryId: envelope,
    });
    const after = row();
    assert.equal(after.state.balance, instalment, "the savings paid the prepayment; the instalment is still in it");
    assert.ok(["funded", "over-funded"].includes(after.progress!.state), `and the target says so (${after.progress!.state})`);
    assert.equal(after.progress!.underfunded, 0);
    db.close();
  });
});
