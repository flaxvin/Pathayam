/**
 * FIRE-40 (11-12-2026) · A loan prepayment is not a year's living cost.
 *
 * A ₹1 lakh prepayment counted as spending and was annualised with everything
 * else: on a two-month window the target read ₹2.47 crore. It is left out of
 * the spending now and shown as a one-off line.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute } from "../db/db.ts";
import { nowIST } from "../core/dates.ts";
import { rupees, type Paise } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { createLoan, recordPrepayment, recordInstalment } from "./loans.ts";
import { fireProjection } from "./fire.ts";
import { startTestApp } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };
const ASOF = "2026-09-30";

function household() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "f@e.com", "Ravi", nowIST());
  const bank = createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings",
    openingDate: "2025-09-01", openingBalance: rupees(5_00_000),
  }).id;
  const groceries = createCategory(db, actor, {
    groupId: createGroup(db, actor, "Flexible").id, name: "Groceries",
  }).id;
  for (let m = 1; m <= 9; m++) {
    createTransaction(db, actor, {
      accountId: bank, amount: -rupees(10_000), date: `2026-0${m}-05`, categoryId: groceries,
    });
  }
  const loan = createLoan(db, actor, {
    lender: "Imaginary Bank", nickname: "Car loan", loanType: "car", sanctioned: rupees(3_00_000),
    sanctionDate: "2025-09-01", interestModel: "reducing", annualRatePct: 9, tenureMonths: 36,
    currentOutstanding: rupees(3_00_000), repaymentAccountId: bank,
  });
  execute(db, `UPDATE loans SET created_at = ? WHERE id = ?`, "2025-09-01T10:00:00+05:30", loan.id);
  return { db, bank, loan };
}

describe("FIRE-40 · a loan prepayment in the FIRE window", () => {
  test("is left out of the annualised spending and listed as a one-off", () => {
    const { db, bank, loan } = household();
    const before = fireProjection(db, { asOf: ASOF });
    recordPrepayment(db, actor, {
      loanId: loan.id, date: "2026-06-10", amount: rupees(1_00_000) as Paise, mode: "tenure",
      fromAccountId: bank,
    });
    const after = fireProjection(db, { asOf: ASOF });
    assert.equal(after.annualExpenses, before.annualExpenses, "the lakh is not a year's cost");
    assert.equal(after.fireNumber, before.fireNumber);
    assert.deepEqual(
      after.oneOffPrepayments.map((o) => [o.label, o.date, o.amount]),
      [["Car loan", "2026-06-10", rupees(1_00_000)]],
    );
    assert.equal(after.oneOffPrepaymentsTotal, rupees(1_00_000));
  });

  test("an ordinary instalment is still spending", () => {
    const { db, bank, loan } = household();
    const before = fireProjection(db, { asOf: ASOF }).annualExpenses;
    recordInstalment(db, actor, {
      loanId: loan.id, date: "2026-06-05", amount: rupees(9_540) as Paise,
      principal: rupees(7_290) as Paise, interest: rupees(2_250) as Paise, fromAccountId: bank,
    });
    const after = fireProjection(db, { asOf: ASOF });
    assert.ok(after.annualExpenses > before, "the instalment counts");
    assert.deepEqual(after.oneOffPrepayments, []);
  });
});

describe("FIRE-40 · on the page", () => {
  test("the prepayment is shown as a one-off line", async () => {
    const { db, bank, loan } = household();
    const today = nowIST().slice(0, 10);
    recordPrepayment(db, actor, {
      loanId: loan.id, date: today, amount: rupees(1_00_000) as Paise, mode: "tenure", fromAccountId: bank,
    });
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await (await app.get("/fire")).text();
      assert.match(page, /One-off: prepaid <a href="\/loans\/[^"]+">Car loan<\/a>/);
    } finally { await app.close(); }
  });
});
