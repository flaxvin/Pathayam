/**
 * FX2 · Totals across budgets are in the base currency at today's rate, with
 * the rate and its date stated and a stale or missing rate flagged as net
 * worth flags it; one budget's own figures stay in its own currency. With
 * every budget in rupees, or multi-currency off, nothing changes.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { recordFxRate } from "../domain/assets.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { ensurePersonalBudget, setBudgetCurrency, HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { assetAllocation } from "../domain/networth.ts";
import { addDays, todayIST } from "../core/dates.ts";
import { aiSpending, aiCashflow } from "../ai/analysis.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };
const flat = (s: string) => s.replace(/\s+/g, " ");
const today = todayIST();
// Yesterday, except on the 1st, when yesterday is last month and "Spent this month" would miss it.
const day = today.endsWith("-01") ? today : addDays(today, -1);

function household(opts: { usdRate?: number | null; rateDate?: string } = {}) {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  if (opts.usdRate !== null) {
    recordFxRate(db, { base: "USD", quote: "INR", rate: opts.usdRate ?? 84, asOf: opts.rateDate ?? addDays(today, -2), source: "t" });
  }
  const g = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const food = createCategory(db, actor, { groupId: g.id, name: "Food" });
  const bank = createAccount(db, actor, {
    name: "Fictional savings", kind: "budget", subtype: "savings", openingBalance: 10_000_00, openingDate: addDays(today, -30),
  });
  createTransaction(db, actor, { accountId: bank.id, amount: -500_00, date: day, categoryId: food.id });
  return { db, food, bank };
}

function withDollarBudget(db: ReturnType<typeof household>["db"]) {
  const own = ensurePersonalBudget(db, "m-ravi", "Ravi");
  setBudgetCurrency(db, actor, own.id, "USD");
  const g = createGroup(db, actor, "Mine", "normal", own.id);
  const books = createCategory(db, actor, { groupId: g.id, name: "Books" });
  const wallet = createAccount(db, actor, {
    name: "Fictional US wallet", kind: "budget", subtype: "savings", budgetId: own.id,
    openingBalance: 200_00, openingDate: addDays(today, -30),
  });
  createTransaction(db, actor, { accountId: wallet.id, amount: -10_00, date: day, categoryId: books.id });
  return { own, wallet };
}

describe("FX2 · AI spending across budgets", () => {
  test("is added up in rupees at today's rate, naming the rate and its date", () => {
    const { db } = household();
    withDollarBudget(db);
    const out = aiSpending(db, "m-ravi", { from: addDays(today, -7), to: today, group_by: "category" }, { features: { multiCurrency: true } });
    assert.equal(out.total_spent, 500 + 840);
    assert.deepEqual(out.converted?.rates, [{ currency: "USD", rate: 84, rate_date: addDays(today, -2), stale: false, missing: false }]);
    assert.equal(out.groups.find((g) => g.name === "Books")!.spent, 840);
  });

  test("a missing rate counts the dollars at 1 and says so", () => {
    const { db } = household({ usdRate: null });
    withDollarBudget(db);
    const out = aiSpending(db, "m-ravi", { from: addDays(today, -7), to: today }, { features: { multiCurrency: true } });
    assert.equal(out.total_spent, 500 + 10);
    assert.equal(out.converted?.rates[0]?.missing, true);
    assert.equal(out.converted?.rates[0]?.stale, true);
  });

  test("a rupee household's answer has no conversion in it", () => {
    const { db } = household();
    const out = aiSpending(db, "m-ravi", { from: addDays(today, -7), to: today }, { features: { multiCurrency: true } });
    assert.equal(out.total_spent, 500);
    assert.equal("converted" in out, false);
  });
});

describe("FX2 · AI cashflow", () => {
  test("each budget stays in its own currency, with a total across budgets in rupees", () => {
    const { db } = household();
    const { own } = withDollarBudget(db);
    const out = aiCashflow(db, "m-ravi", { days: 14 }, { features: { multiCurrency: true } });
    if (!("budgets" in out)) throw new Error("cashflow is off");
    const dollars = out.budgets.find((b) => b.budget_id === own.id)! as { currency?: string; opening_balance: number };
    assert.equal(dollars.currency, "USD");
    assert.equal(dollars.opening_balance, 190);
    const all = (out as { all_budgets?: { opening_balance: number; converted?: unknown } }).all_budgets!;
    assert.equal(all.opening_balance, 9_500 + 190 * 84);
    assert.ok(all.converted);
  });

  test("with every budget in rupees there is no total block", () => {
    const { db } = household();
    const out = aiCashflow(db, "m-ravi", { days: 14 }, { features: { multiCurrency: true } });
    assert.equal("all_budgets" in out, false);
  });
});

describe("FX2 · allocation", () => {
  test("a tracking balance in dollars is counted in rupees with the module on, as before with it off", () => {
    const { db } = household();
    createAccount(db, actor, {
      name: "Fictional US deposit", kind: "tracking", subtype: "fixed-deposit", currency: "USD",
      openingBalance: 1_000_00, openingDate: addDays(today, -30),
    });
    const on = assetAllocation(db, today, "INR", { multiCurrency: true });
    assert.equal(on.total, 84_000_00);
    assert.equal(on.fxRates?.[0]?.rate, 84);
    const off = assetAllocation(db, today, "INR", {});
    assert.equal(off.total, 1_000_00);
    assert.equal("fxRates" in off, false);
  });
});

describe("FX2 · the Overview", () => {
  test("a dollar budget's figures are in dollars and net worth, across budgets, in rupees with its rate", async () => {
    const { db } = household();
    const { own } = withDollarBudget(db);
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const page = flat(await (await app.get(`/overview?budget=${own.id}`)).text());
      assert.match(page, /Spent this month<\/div> <div class="overview-figure">\$10/);
      assert.match(page, /1 USD = 84 INR/);
      assert.match(page, /Net worth<\/div> <div class="overview-figure[^"]*"> ₹/);
      const net = flat(await (await app.get("/net-worth")).text());
      assert.match(net, /1 USD = 84 INR/);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("UI-3 · a foreign account in a rupee budget with no rate stored is carried at book value, and the note says so, not 'counted at 1'", async () => {
    // A fresh box before its first rate run: $2,000 opened at a typed 84.5 is
    // ₹1,69,000 on net worth, and the note read "counted at 1".
    const { db } = household({ usdRate: null });
    createAccount(db, actor, {
      name: "Fictional Chase", kind: "budget", subtype: "savings", currency: "USD",
      openingBalance: 2_000_00, openingDate: today, openingFxRate: 84.5,
    });
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const net = flat(await (await app.get("/net-worth")).text());
      assert.match(net, /₹1,69,000/);
      assert.doesNotMatch(net, /counted at 1/);
      assert.match(net, /no USD rate stored, so it is carried at what it was worth in INR when recorded/);
      const overview = flat(await (await app.get("/overview")).text());
      assert.doesNotMatch(overview, /counted at 1/);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("with the module off the Overview says nothing about rates", async () => {
    const { db } = household();
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      const page = await (await app.get("/overview")).text();
      assert.doesNotMatch(page, /rate-notes/);
    } finally {
      await app.close();
    }
  });
});
