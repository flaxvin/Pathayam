/**
 * DEC-W23-13 (weekly 23-12-2026), labelling only · Settling a card-EMI plan:
 * a settlement above the outstanding books the excess as interest and adds
 * 18% GST on it as a card line; a typed foreclosure fee gets nothing added.
 * Neither box said which figure carries GST. The form now does. What is
 * posted is unchanged (pinned below).
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { addDays, monthOf, todayIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { queryAll } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory, setAssigned } from "../domain/budget.ts";
import { createTransaction } from "../domain/transactions.ts";
import { convertToEmi } from "../domain/card-emi.ts";
import { createLoan } from "../domain/loans.ts";
import { freshHousehold, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp } from "./harness.test-data.ts";

const priya: Actor = { memberId: PRIYA, source: "ui" };
const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("DEC-W23-13 · the card-EMI settle form says which figure carries GST", () => {
  test("fee labelled including GST, the settlement before GST; an ordinary loan keeps its labels", async () => {
    const db = freshHousehold();
    const today = todayIST();
    const bank = createAccount(db, priya, {
      name: "Joint Bank", kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(5_00_000),
    });
    const card = createAccount(db, priya, {
      name: "Card", kind: "credit", subtype: "credit-card", institution: "HDFC",
      openingDate: addDays(today, -40), statementDay: 18, dueDay: 5,
    });
    const g = createGroup(db, priya, "Spending");
    const elec = createCategory(db, priya, { groupId: g.id, name: "Electronics" });
    const fees = createCategory(db, priya, { groupId: g.id, name: "Fees" });
    setAssigned(db, priya, monthOf(today), elec.id, rupees(60_000));
    const charge = createTransaction(db, priya, {
      accountId: card.id, amount: -rupees(60_000), date: today, categoryId: elec.id, payeeName: "Croma",
    });
    const plan = convertToEmi(db, priya, { transactionId: charge.id, tenureMonths: 12, annualRatePct: 15 }).loan;
    const loan = createLoan(db, priya, {
      lender: "ZZ Bank", loanType: "personal", sanctioned: rupees(1_00_000), sanctionDate: today,
      interestModel: "reducing", annualRatePct: 12, tenureMonths: 12,
      repaymentAccountId: bank.id, disbursementDestination: "third-party",
    });
    const app = await startTestApp(db, { memberId: PRIYA });
    try {
      const emi = text(await (await app.get(`/loans/${plan.id}`)).text());
      assert.match(emi, /Foreclosure fee, including GST/);
      assert.match(emi, /nothing is added to this figure/);
      assert.match(emi, /Anything above the ₹60,000(\.00)? outstanding is recorded as interest, and 18% GST/);
      const plain = text(await (await app.get(`/loans/${loan.id}`)).text());
      assert.match(plain, /Foreclosure charge/);
      assert.doesNotMatch(plain, /including GST/);

      // What the form describes is what is posted: ₹500 above the outstanding
      // gets a ₹90 GST line, the ₹590 fee is posted as typed.
      const res = await app.post(`/loans/${plan.id}/settle`, {
        settlement: "60,500", charge: "590", charge_account_id: card.id, charge_category_id: fees.id,
      });
      assert.equal(res.status, 303);
      const lines = queryAll<{ amount: number }>(
        db, `SELECT amount FROM transactions WHERE account_id = ? AND amount < 0 AND id <> ? AND deleted_at IS NULL ORDER BY amount`,
        card.id, charge.id,
      ).map((r) => r.amount);
      assert.deepEqual(lines, [-rupees(60_500), -rupees(590), -rupees(90)]);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });
});
