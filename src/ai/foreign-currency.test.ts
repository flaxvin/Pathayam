/**
 * FX-8 · What an AI tool, analysis.json and the CSV download say about money
 * in another currency: the currency beside every figure that is not in
 * rupees, the bank's figure beside the budget's, and nothing new at all for a
 * household that keeps only rupees. Another member's private budget stays out.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { recordFxRate } from "../domain/assets.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { ensurePersonalBudget, HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { exportTransactionsCsv } from "../ops/backup.ts";
import { aiAccounts, aiTransactions, aiBudgetMonth } from "./analysis.ts";

const ravi = { memberId: RAVI, source: "ui" as const };

function household() {
  const db = freshHousehold();
  recordFxRate(db, { base: "USD", quote: "INR", rate: 84.12, asOf: "2026-11-01", source: "t" });
  const group = createGroup(db, ravi, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const food = createCategory(db, ravi, { groupId: group.id, name: "Food" });
  const usd = createAccount(db, ravi, {
    name: "Fictional US checking", kind: "budget", subtype: "savings", currency: "USD",
    openingBalance: 1_000_00, openingDate: "2026-11-01",
  });
  createTransaction(db, ravi, { accountId: usd.id, amount: -12_34, date: "2026-11-15", categoryId: food.id });
  return { db, usd, food };
}

describe("FX-8 · currency in AI answers and downloads", () => {
  test("an account in another currency than its budget's gives the bank's figure beside the budget's", () => {
    const { db, usd } = household();
    const row = aiAccounts(db, RAVI).accounts.find((a) => a.account_id === usd.id)!;
    assert.equal(row.currency, "USD");
    assert.equal(row.amounts_in, "INR");
    assert.deepEqual(row.in_own_currency, { currency: "USD", balance: 987.66, cleared_balance: 1_000 });
    assert.equal(row.balance, 83_081.96, "the budget's figure: $1,000 and −$12.34, each at 84.12");
  });

  test("a transaction in it carries the bank's figure and the rate fixed on its date", () => {
    const { db } = household();
    const [t] = aiTransactions(db, RAVI, {}).transactions;
    assert.equal(t!.amount, -1_038.04);
    assert.deepEqual(t!.in_own_currency, {
      currency: "USD", amount: -12.34, rate: 84.12, rate_source: "market",
      rate_meaning: "INR per 1 USD, fixed on the transaction's date",
    });
  });

  test("a budget in yen says so, reads in whole yen, and stays out of another member's answer", () => {
    const { db } = household();
    const own = ensurePersonalBudget(db, RAVI, "Ravi's own", "JPY");
    const g = createGroup(db, ravi, "Trip", "normal", own.id);
    const ramen = createCategory(db, ravi, { groupId: g.id, name: "Ramen" });
    const wallet = createAccount(db, ravi, {
      name: "Fictional yen wallet", kind: "budget", subtype: "savings", currency: "JPY", budgetId: own.id,
      visibility: "private", holderMemberId: RAVI, openingBalance: 20_000, openingDate: "2026-11-01",
    });
    createTransaction(db, ravi, { accountId: wallet.id, amount: -1_500, date: "2026-11-16", categoryId: ramen.id });

    const month = aiBudgetMonth(db, RAVI, { month: "2026-11" });
    const yen = month.budgets.find((b) => b.budget_id === own.id)! as { currency?: string; activity: number };
    assert.equal(yen.currency, "JPY");
    assert.equal(yen.activity, -1_500);
    const house = month.budgets.find((b) => b.budget_id === HOUSEHOLD_BUDGET_ID)!;
    assert.equal("currency" in house, false, "a rupee budget's row is as it was");

    const accounts = aiAccounts(db, RAVI);
    assert.equal(accounts.accounts.find((a) => a.account_id === wallet.id)!.balance, 18_500);
    assert.ok(accounts.totals_by_kind.some((t) => "currency" in t && t.currency === "JPY" && t.total === 18_500),
      "yen are totalled on their own, not added to rupees");

    const priya = aiAccounts(db, PRIYA);
    assert.equal(priya.accounts.some((a) => a.account_id === wallet.id), false);
    assert.equal(priya.totals_by_kind.some((t) => "currency" in t), false);
    assert.equal(aiBudgetMonth(db, PRIYA, { month: "2026-11" }).budgets.some((b) => b.budget_id === own.id), false);
  });

  test("the CSV download adds the currency columns only when something is foreign", () => {
    const { db } = household();
    const [header, ...lines] = exportTransactionsCsv(db).split("\n");
    assert.ok(header!.endsWith(",currency,account_currency,account_amount,fx_rate"));
    assert.ok(lines.some((l) => l.endsWith(",INR,USD,-12.34,84.12")), "the bank's figure, in dollars and cents");
    assert.ok(lines.some((l) => l.includes(",-1038.04,")), "and the budget's, in rupees");
    assert.ok(lines.some((l) => l.includes(",Opening balance,") && l.includes(",INR,USD,1000.00,")),
      "the opening balance has its row, in both currencies");

    const plain = freshHousehold();
    assert.equal(exportTransactionsCsv(plain).split("\n")[0]!.includes("currency"), false);
  });
});
