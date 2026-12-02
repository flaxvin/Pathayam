/**
 * ENGINE-2..4 · Reports, the Overview and the month close count spending and
 * income on one basis, the one FIRE and the buffer already use
 * (envelopeSpendBetween):
 *
 * - A refund nets against its envelope, per month, floored at 0. Reports
 *   counted only money leaving envelopes, so ₹50,000 bought and refunded on a
 *   card read as ₹50,000 spent; a refund into the bank was counted as income.
 * - The month close counted any inflow in scope as "Came in", card refunds
 *   included.
 * - A purchase recorded through the portfolio (a transaction named on a lot)
 *   is saving, not spending: ₹1,00,000 in, ₹30,000 of groceries and a ₹50,000
 *   SIP read as Out ₹80,000 and net saved ₹20,000.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import { createTransaction } from "./transactions.ts";
import { incomeAndSpending, envelopeSpendByMonth, incomeVsExpense } from "./reports.ts";
import { actor, household, tx, salaryAndGroceries } from "./spending-basis.test-data.ts";

describe("ENGINE-2 · Reports and the Overview net refunds against their envelope", () => {
  test("₹50,000 bought and refunded on a card is not spending", () => {
    const { db, bank, card, groceries, electronics } = household();
    salaryAndGroceries(db, bank, groceries, "2026-10");
    tx(db, card, -rupees(50_000), "2026-10-10", electronics);
    tx(db, card, rupees(50_000), "2026-10-20", electronics);

    assert.deepEqual(incomeAndSpending(db, "2026-10-01", "2026-10-31"), [
      { month: "2026-10", income: rupees(1_00_000), spending: rupees(30_000), net: rupees(70_000) },
    ]);
    assert.equal(envelopeSpendByMonth(db, "2026-10-01", "2026-10-31").at(-1)!.spent, rupees(30_000));
    db.close();
  });

  test("a refund into the bank nets against its envelope and is not income", () => {
    const { db, bank, groceries } = household();
    salaryAndGroceries(db, bank, groceries, "2026-10");
    tx(db, bank, rupees(5_000), "2026-10-15", groceries);

    const [point] = incomeAndSpending(db, "2026-10-01", "2026-10-31");
    assert.equal(point!.income, rupees(1_00_000), "the refund was counted as income");
    assert.equal(point!.spending, rupees(25_000));
    assert.equal(point!.net, rupees(75_000));
    assert.equal(incomeVsExpense(db, "2026-10-01", "2026-10-31").at(-1)!.income, rupees(1_00_000));
    db.close();
  });

  test("a split inflow counts only its unfiled part as income", () => {
    const { db, bank, groceries } = household();
    tx(db, bank, -rupees(30_000), "2026-10-05", groceries);
    createTransaction(db, actor, {
      accountId: bank, amount: rupees(1_05_000), date: "2026-10-01", cleared: true,
      splits: [{ amount: rupees(1_00_000), categoryId: null }, { amount: rupees(5_000), categoryId: groceries }],
    });
    const [point] = incomeAndSpending(db, "2026-10-01", "2026-10-31");
    assert.equal(point!.income, rupees(1_00_000));
    assert.equal(point!.spending, rupees(25_000));
    db.close();
  });

  test("a refund of an earlier month's purchase floors its envelope at 0, not other envelopes", () => {
    const { db, bank, card, groceries, electronics } = household();
    tx(db, card, -rupees(50_000), "2026-09-10", electronics);
    salaryAndGroceries(db, bank, groceries, "2026-10");
    tx(db, card, rupees(50_000), "2026-10-03", electronics);

    const byMonth = envelopeSpendByMonth(db, "2026-09-01", "2026-10-31");
    assert.deepEqual(byMonth, [
      { month: "2026-09", spent: rupees(50_000) },
      { month: "2026-10", spent: rupees(30_000) },
    ]);
    db.close();
  });
});

