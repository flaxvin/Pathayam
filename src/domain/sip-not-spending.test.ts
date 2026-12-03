/**
 * ENGINE-P1 · A SIP is saving, on every screen.
 *
 * Since 7682152 FIRE and the R12 buffer left a portfolio purchase out of
 * spending, while Reports (Out, net saved), the Overview ("Spent this month"
 * and the months of runway) and the month close still counted it. ₹1,00,000
 * in, ₹30,000 of groceries and a ₹50,000 SIP filed to an "Investments"
 * envelope read as ₹80,000 out and ₹20,000 saved; the household saved ₹70,000.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute } from "../db/db.ts";
import { nowIST, todayIST, addMonths, monthOf } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase } from "./assets.ts";
import { price } from "../portfolio/holdings.ts";
import { incomeAndSpending } from "./reports.ts";
import { monthCloseView } from "./month-close.ts";
import { householdBudgetId } from "./budgets.ts";
import { overviewData } from "../web/screen-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function household() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "ravi@example.com", "Ravi", nowIST());
  const bank = createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings",
    openingDate: "2025-01-01", openingBalance: rupees(0),
  }).id;
  const group = createGroup(db, actor, "Living");
  const groceries = createCategory(db, actor, { groupId: group.id, name: "Groceries" }).id;
  const investments = createCategory(db, actor, { groupId: group.id, name: "Investments" }).id;
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const fund = findOrCreateInstrument(db, actor, {
    name: "Fictional Index Fund", kind: "mutual-fund", symbol: "F", provider: "manual",
  }).id;
  /** ₹1,00,000 in, ₹30,000 of groceries, a ₹50,000 SIP, in the month of `day`. */
  const month = (day: string) => {
    createTransaction(db, actor, { accountId: bank, amount: rupees(100_000), date: day, cleared: true });
    createTransaction(db, actor, {
      accountId: bank, amount: -rupees(30_000), date: day, categoryId: groceries, cleared: true,
    });
    recordPurchase(db, actor, {
      accountId: demat, instrumentId: fund, tradeDate: day, price: price(100),
      amount: rupees(50_000), fromAccountId: bank, categoryId: investments,
    });
  };
  return { db, month };
}

describe("ENGINE-P1 · a portfolio purchase is not spending", () => {
  test("Reports: Out ₹30,000, net saved ₹70,000", () => {
    const { db, month } = household();
    month("2026-10-10");
    const [oct] = incomeAndSpending(db, "2026-10-01", "2026-10-31");
    assert.equal(oct.income, rupees(100_000));
    assert.equal(oct.spending, rupees(30_000), "the SIP was counted as spending");
    assert.equal(oct.net, rupees(70_000));
  });

  test("the month close: spent ₹30,000, the SIP not among where it went", () => {
    const { db, month } = household();
    month("2026-10-10");
    const view = monthCloseView(db, "2026-10", "2026-11-15");
    assert.equal(view.outcome.income, rupees(100_000));
    assert.equal(view.outcome.spending, rupees(30_000));
    assert.equal(view.outcome.net, rupees(70_000));
    assert.deepEqual(view.outcome.biggestCategories.map((c) => c.name), ["Groceries"]);
  });

  test("the Overview: spent this month and the runway on ₹30,000 a month", () => {
    const { db, month } = household();
    const now = monthOf(todayIST());
    for (const m of [addMonths(now, -3), addMonths(now, -2), addMonths(now, -1), now]) {
      month(`${m}-01`);
    }
    const o = overviewData(db, {
      budgetId: householdBudgetId(db), viewerMemberId: null, assets: true,
    }) as unknown as { monthSpend: number; runwayMonths: number | null };
    assert.equal(o.monthSpend, rupees(30_000));
    // Four months of ₹20,000 kept in the bank: ₹80,000 against ₹30,000 a month.
    assert.ok(o.runwayMonths !== null);
    assert.equal(Math.round(o.runwayMonths * 100), Math.round((80_000 / 30_000) * 100));
  });
});
