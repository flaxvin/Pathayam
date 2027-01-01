/**
 * DEC-W30-13 (weekly 30-12-2026) · The prepayment preview on a loan's page is
 * worked out at the date that will be recorded: today, before the next
 * instalment. It was worked out "at instalment number 1" (after it), so the
 * page promised ₹17,150.07 of interest saved and the prepayment it then
 * recorded saved ₹17,644.47.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees, formatPaise, type Paise } from "../core/money.ts";
import { todayIST, formatDate } from "../core/dates.ts";
import { createAccount } from "../domain/accounts.ts";
import { createLoan, projectLoan } from "../domain/loans.ts";
import { comparePrepayment } from "../loans/amortisation.ts";
import { freshHousehold, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";

const priya: Actor = { memberId: PRIYA, source: "ui" };
const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("DEC-W30-13 · the prepayment preview is at the recorded date", () => {
  test("what the page promises is what the recorded prepayment saves", async () => {
    const db = freshHousehold();
    const bank = createAccount(db, priya, {
      name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: todayIST(), openingBalance: rupees(5_00_000),
    });
    const loan = createLoan(db, priya, {
      lender: "ZZ Bank", loanType: "personal", sanctioned: rupees(6_00_000), sanctionDate: todayIST(),
      interestModel: "reducing", annualRatePct: 9.5, tenureMonths: 48,
      repaymentAccountId: bank.id, disbursementDestination: "third-party",
    });
    const before = projectLoan(db, loan.id)!;
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      const page = text(await (await app.get(`/loans/${loan.id}/prepay?amount=${rupees(1_00_000)}`)).text());
      assert.match(page, new RegExp(`Worked out as paid on ${formatDate(todayIST())}`));
      assert.doesNotMatch(page, /At instalment number/);
      const promised = comparePrepayment({
        principal: before.outstanding, annualRatePct: before.ratePct, months: before.schedule.months,
        prepayment: rupees(1_00_000) as Paise, atMonth: 0, allowNow: true, emi: before.emi,
      });
      const afterOne = comparePrepayment({
        principal: before.outstanding, annualRatePct: before.ratePct, months: before.schedule.months,
        prepayment: rupees(1_00_000) as Paise, atMonth: 1, emi: before.emi,
      });
      assert.ok(page.includes(formatPaise(promised.reduceTenure.interestSaved)), "the page shows the figure for today");
      assert.ok(!page.includes(formatPaise(afterOne.reduceTenure.interestSaved)), "not the one after instalment 1");

      const res = await app.post(`/loans/${loan.id}/prepay`, { amount: "1,00,000", mode: "tenure" });
      assert.equal(res.status, 303);
      const after = projectLoan(db, loan.id)!;
      const saved = before.schedule.totalInterest - after.schedule.totalInterest;
      assert.ok(
        Math.abs(saved - promised.reduceTenure.interestSaved) <= 100,
        `promised ${promised.reduceTenure.interestSaved}, recorded saves ${saved}`,
      );
      assert.ok(Math.abs(saved - afterOne.reduceTenure.interestSaved) > 100_00, "the old preview was hundreds of rupees off");
      assert.equal(after.schedule.months, promised.reduceTenure.months);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("the what-if calculator still asks at which instalment, and refuses month 0", () => {
    assert.throws(() => comparePrepayment({
      principal: rupees(6_00_000) as Paise, annualRatePct: 9.5, months: 48, prepayment: rupees(1_00_000) as Paise, atMonth: 0,
    }), /whole number from 1 to 48/);
  });
});
