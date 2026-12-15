/**
 * UI-51 · A second prepayment is previewed on the instalment the loan pays.
 *
 * ₹6,00,000 at 9.5% over 48 months asks ₹15,073.88. ₹1,00,000 prepaid keeping
 * the instalment leaves ₹5,00,000 and 39 instalments at ₹15,073.88 (the loan's
 * page says so). The prepay page then rebuilt a fresh EMI over 39 months and
 * showed "Instalment after ₹14,951.64 unchanged", with the months and interest
 * beside it worked out on that instalment.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { createLoan, projectLoan } from "../domain/loans.ts";
import { buildSchedule } from "../loans/amortisation.ts";
import { formatPaise, rupees, type Paise } from "../core/money.ts";
import { todayIST } from "../core/dates.ts";
import type { Actor } from "../core/events.ts";

const ravi: Actor = { memberId: "m-ravi", source: "ui" };

test("after a tenure-reducing prepayment the next preview keeps ₹15,073.88", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const bank = createAccount(db, ravi, {
    name: "ZZ Bank", kind: "budget", subtype: "savings",
    openingDate: "2025-01-01", openingBalance: rupees(50_00_000) as Paise,
  }).id;
  const loan = createLoan(db, ravi, {
    lender: "ZZ Finance", loanType: "car", sanctioned: rupees(6_00_000) as Paise,
    sanctionDate: todayIST(), interestModel: "reducing", annualRatePct: 9.5, tenureMonths: 48,
    currentOutstanding: rupees(6_00_000) as Paise, repaymentAccountId: bank,
  });
  const app = await startTestApp(db, { memberId: "m-ravi" });
  try {
    assert.equal(projectLoan(db, loan.id)!.emi, 1507388);
    const res = await app.post(`/loans/${loan.id}/prepay`, { amount: "100000", mode: "tenure" });
    assert.equal(res.status, 303);
    const after = projectLoan(db, loan.id)!;
    assert.equal(after.emi, 1507388, "the loan keeps its instalment");

    const page = await (await app.get(`/loans/${loan.id}/prepay?amount=5000000&at_month=1`)).text();
    const cell = /<td class="num amount">([^<]*)<span class="faint">unchanged<\/span>/.exec(page)?.[1]?.trim();
    assert.equal(cell, formatPaise(1507388 as Paise), "Instalment after, reducing the tenure");

    // The months left beside it are the loan's own run-down at that instalment.
    const kept = buildSchedule({
      principal: after.outstanding, annualRatePct: 9.5, months: after.schedule.months, emi: 1507388 as Paise,
      prepayments: new Map([[1, rupees(50_000) as Paise]]),
    });
    assert.match(page, new RegExp(`<td class="num">${kept.months} <span class="faint">−${after.schedule.months - kept.months}`));
  } finally { await app.close(); }
});
