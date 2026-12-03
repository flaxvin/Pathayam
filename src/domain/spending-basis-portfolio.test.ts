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
import { todayIST, addMonths, monthOf, type IsoDate } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { incomeAndSpending } from "./reports.ts";
import { monthCloseView } from "./month-close.ts";
import { householdBudgetId } from "./budgets.ts";
import { overviewData } from "../web/screen-data.ts";
import { household, tx, salaryAndGroceries, sip } from "./spending-basis.test-data.ts";

describe("ENGINE-4 · a portfolio purchase is saving, not spending", () => {
  test("Reports: ₹1,00,000 in, ₹30,000 groceries, ₹50,000 SIP -> Out ₹30,000, net ₹70,000", () => {
    const { db, bank, groceries, investments } = household();
    salaryAndGroceries(db, bank, groceries, "2026-10");
    sip(db, bank, investments, "2026-10-10");

    assert.deepEqual(incomeAndSpending(db, "2026-10-01", "2026-10-31"), [
      { month: "2026-10", income: rupees(1_00_000), spending: rupees(30_000), net: rupees(70_000) },
    ]);
    db.close();
  });

  test("the month close leaves it out of spending and its biggest envelopes", () => {
    const { db, bank, groceries, investments } = household();
    salaryAndGroceries(db, bank, groceries, "2026-10");
    sip(db, bank, investments, "2026-10-10");

    const { outcome } = monthCloseView(db, "2026-10", "2026-11-15");
    assert.equal(outcome.income, rupees(1_00_000));
    assert.equal(outcome.spending, rupees(30_000));
    assert.equal(outcome.net, rupees(70_000));
    assert.deepEqual(outcome.biggestCategories, [{ name: "Groceries", amount: rupees(30_000) }]);
    db.close();
  });

  test("the Overview's spent this month and runway use spending without it", () => {
    const month = monthOf(todayIST());
    const { db, bank, groceries, investments } = household(`${addMonths(month, -3)}-01` as IsoDate);
    for (let i = 3; i >= 1; i--) {
      const m = addMonths(month, -i);
      salaryAndGroceries(db, bank, groceries, m);
      sip(db, bank, investments, `${m}-10` as IsoDate);
    }
    tx(db, bank, -rupees(30_000), `${month}-01` as IsoDate, groceries);
    sip(db, bank, investments, `${month}-01` as IsoDate);

    const o = overviewData(db, {
      budgetId: householdBudgetId(db), viewerMemberId: null, assets: false,
      schedules: false, insurance: false, deposits: false,
    });
    assert.equal(o.monthSpend, rupees(30_000));
    // Cash: 3 × (1,00,000 − 30,000 − 50,000) − 30,000 − 50,000 = −20,000 → 0 counted.
    // Runway needs cash, so give the bank some, then read it on ₹30,000 a month.
    tx(db, bank, rupees(90_000), `${month}-01` as IsoDate);
    const again = overviewData(db, {
      budgetId: householdBudgetId(db), viewerMemberId: null, assets: false,
      schedules: false, insurance: false, deposits: false,
    });
    assert.equal(again.cash, rupees(70_000));
    assert.equal(again.runwayMonths, rupees(70_000) / rupees(30_000));
    db.close();
  });
});
