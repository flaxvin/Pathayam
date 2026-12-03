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
import { incomeAndSpending } from "./reports.ts";
import { monthCloseView } from "./month-close.ts";
import { householdBudgetId } from "./budgets.ts";
import { household, tx, salaryAndGroceries } from "./spending-basis.test-data.ts";

describe("ENGINE-3 · the month close treats a card refund as a refund, not income", () => {
  test("Came in leaves the refund out, and spending nets it", () => {
    const { db, bank, card, groceries, electronics } = household();
    salaryAndGroceries(db, bank, groceries, "2026-10");
    tx(db, card, -rupees(50_000), "2026-10-10", electronics);
    tx(db, card, rupees(50_000), "2026-10-20", electronics);

    const { outcome } = monthCloseView(db, "2026-10", "2026-11-15");
    assert.equal(outcome.income, rupees(1_00_000));
    assert.equal(outcome.spending, rupees(30_000));
    assert.equal(outcome.net, rupees(70_000));
    assert.equal(outcome.savingsRate, 0.7);
    assert.deepEqual(outcome.biggestCategories, [{ name: "Groceries", amount: rupees(30_000) }]);
    // The same figures as Reports.
    const [point] = incomeAndSpending(db, "2026-10-01", "2026-10-31", householdBudgetId(db));
    assert.equal(point!.income, outcome.income);
    assert.equal(point!.spending, outcome.spending);
    db.close();
  });

  test("a bank refund filed to an envelope is not income either", () => {
    const { db, bank, groceries } = household();
    salaryAndGroceries(db, bank, groceries, "2026-10");
    tx(db, bank, rupees(5_000), "2026-10-15", groceries);
    const { outcome } = monthCloseView(db, "2026-10", "2026-11-15");
    assert.equal(outcome.income, rupees(1_00_000));
    assert.equal(outcome.spending, rupees(25_000));
    db.close();
  });
});

