/**
 * REPORTS-4 · Query, its CSV and Reports across currencies.
 *
 * With FEATURE_MULTI_CURRENCY on, a row is kept in its account's ledger
 * currency: a yen tracking account's in yen, a dollar budget's in dollars.
 * Query, /query.csv and Reports added those minor units to rupee paise, so a
 * ¥5,000 spend read "-₹50" and a personal dollar budget's $10 was ₹10 under
 * scope "Everything". Every figure is now in the base currency at the stored
 * rate, a listed row shows its own amount, the rate is named, and a currency
 * with no rate is left out and said to be, never counted 1:1. With the module
 * off, or nothing foreign, the output is what it was.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { recordFxRate } from "../domain/assets.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { ensurePersonalBudget, setBudgetCurrency, HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { addDays, todayIST, formatDate } from "../core/dates.ts";
import { queryTransactions, rowsToCsv } from "../domain/reports.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };
const flat = (s: string) => s.replace(/\s+/g, " ");
const today = todayIST();
const month = today.slice(0, 7);
const day = `${month}-01`;

function household(opts: { jpyRate?: number | null } = {}) {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  recordFxRate(db, { base: "USD", quote: "INR", rate: 84, asOf: addDays(today, -2), source: "t" });
  if (opts.jpyRate !== null) {
    recordFxRate(db, { base: "JPY", quote: "INR", rate: opts.jpyRate ?? 0.55, asOf: addDays(today, -2), source: "t" });
  }
  const g = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const food = createCategory(db, actor, { groupId: g.id, name: "Food" });
  const bank = createAccount(db, actor, {
    name: "Fictional savings", kind: "budget", subtype: "savings", openingBalance: 10_000_00, openingDate: addDays(day, -30),
  });
  createTransaction(db, actor, { accountId: bank.id, amount: -500_00, date: day, categoryId: food.id });
  return { db, food, bank };
}

/** A yen tracking account with a ¥5,000 spend (yen has no minor unit). */
function withYenAccount(db: ReturnType<typeof household>["db"]) {
  const yen = createAccount(db, actor, {
    name: "Fictional yen wallet", kind: "tracking", subtype: "savings", currency: "JPY",
    openingBalance: 0, openingDate: addDays(day, -30),
  });
  createTransaction(db, actor, { accountId: yen.id, amount: -5_000, date: day });
  return yen;
}

/** Ravi's own budget in dollars, with $10 of books. */
function withDollarBudget(db: ReturnType<typeof household>["db"]) {
  const own = ensurePersonalBudget(db, "m-ravi", "Ravi");
  setBudgetCurrency(db, actor, own.id, "USD");
  const g = createGroup(db, actor, "Mine", "normal", own.id);
  const books = createCategory(db, actor, { groupId: g.id, name: "Books" });
  const wallet = createAccount(db, actor, {
    name: "Fictional US wallet", kind: "budget", subtype: "savings", budgetId: own.id,
    openingBalance: 200_00, openingDate: addDays(day, -30),
  });
  createTransaction(db, actor, { accountId: wallet.id, amount: -10_00, date: day, categoryId: books.id });
  return { own, wallet };
}

const ON = { config: { features: { multiCurrency: true } } } as const;

describe("REPORTS-4 · Query across currencies", () => {
  test("a ¥5,000 spend is ₹2,750 in Out, shown as ¥5,000 on its row, with the rate named", async () => {
    const { db } = household();
    withYenAccount(db);
    const app = await startTestApp(db, { memberId: "m-ravi", ...ON });
    try {
      const page = flat(await (await app.get("/query?period=this-month&group_by=account")).text());
      assert.match(page, /<div class="faint">Out<\/div> <strong[^>]*>-₹3,250<\/strong>/, "Out is not 500 + 2,750");
      assert.doesNotMatch(page, />\s*-₹50\s*</, "the yen row is still read as paise");
      assert.match(page, /-¥5,000<div class="faint">-₹2,750<\/div>/);
      const note = page.slice(page.indexOf('data-testid="report-currency-note"')).split("</p>")[0]!;
      assert.match(note, /are in INR\./);
      assert.match(note, new RegExp(`1 JPY = 0\\.55 INR <span class="faint">\\(${formatDate(addDays(today, -2))}\\)`));
      // Grouped by account, the wallet's total is the converted one.
      assert.match(page, /Fictional yen wallet<\/span> <span class="amount amount-negative"> -₹2,750/);
    } finally {
      await app.close();
    }
  });

  test("scope Everything converts a dollar budget; the CSV carries both figures", async () => {
    const { db } = household();
    withDollarBudget(db);
    const app = await startTestApp(db, { memberId: "m-ravi", ...ON });
    try {
      const page = flat(await (await app.get("/query?period=this-month")).text());
      assert.match(page, /<div class="faint">Out<\/div> <strong[^>]*>-₹1,340<\/strong>/);
      assert.match(page, /-\$10<div class="faint">-₹840<\/div>/);

      const csv = (await (await app.get("/query.csv?period=this-month")).text()).split("\n");
      assert.equal(csv[0], "date,account,payee,category,memo,amount,owner,cleared,raw_narration,currency,own_amount,own_currency");
      const books = csv.find((l) => l.includes("Books"))!.split(",");
      assert.deepEqual([books[5], books[9], books[10], books[11]], ["-840", "INR", "-10", "USD"]);
      const food = csv.find((l) => l.includes("Food"))!.split(",");
      assert.deepEqual([food[5], food[9], food[10], food[11]], ["-500", "INR", "-500", "INR"]);
    } finally {
      await app.close();
    }
  });

  test("a currency with no rate is listed, left out of the totals, and said to be", async () => {
    const { db } = household({ jpyRate: null });
    withYenAccount(db);
    const app = await startTestApp(db, { memberId: "m-ravi", ...ON });
    try {
      const page = flat(await (await app.get("/query?period=this-month")).text());
      assert.match(page, /<div class="faint">Out<\/div> <strong[^>]*>-₹500<\/strong>/, "the yen was counted without a rate");
      assert.match(page, /-¥5,000<div class="faint">no rate, not in the totals<\/div>/);
      const note = page.slice(page.indexOf('data-testid="report-currency-note"')).split("</p>")[0]!;
      assert.match(note, /No JPY rate is stored, so 1 row in JPY is listed in its own currency and not in these figures/);
      const csv = (await (await app.get("/query.csv?period=this-month")).text()).split("\n");
      const yen = csv.find((l) => l.includes("Fictional yen wallet"))!.split(",");
      assert.deepEqual([yen[5], yen[10], yen[11]], ["", "-5000", "JPY"]);
    } finally {
      await app.close();
    }
  });
});

describe("REPORTS-4 · Reports across currencies", () => {
  test("Out, the category chart and the note are in rupees at the stored rate", async () => {
    const { db } = household();
    withDollarBudget(db);
    withYenAccount(db);
    const app = await startTestApp(db, { memberId: "m-ravi", ...ON });
    try {
      const page = await (await app.get("/reports?period=this-month")).text();
      const basis = flat(page.slice(page.indexOf('data-testid="category-spend-basis"')).split("</p>")[0]!);
      assert.match(basis, /the chart adds up to ₹1,340, the Out for the period/);
      const unfiled = flat(page.slice(page.indexOf('data-testid="category-spend-unfiled"')).split("</p>")[0]!);
      assert.match(unfiled, /Not in the chart: ₹2,750/);
      const chart = [...page.slice(page.indexOf("<h2>Spending by category</h2>"), page.indexOf("<h2>Spending map</h2>"))
        .matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1]).join(" | ");
      assert.match(chart, /Books[^|]*₹840/, chart);
      const note = flat(page.slice(page.indexOf('data-testid="report-currency-note"')).split("</p>")[0]!);
      assert.match(note, /1 JPY = 0\.55 INR/);
      assert.match(note, /1 USD = 84\.00 INR|1 USD = 84 INR/);
    } finally {
      await app.close();
    }
  });
});

describe("REPORTS-4 · nothing changes without another currency", () => {
  test("module off: Query, its CSV and Reports read the rows exactly as before", async () => {
    const { db } = household();
    withYenAccount(db);
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: false } } });
    try {
      const page = flat(await (await app.get("/query?period=this-month")).text());
      assert.match(page, /<div class="faint">Out<\/div> <strong[^>]*>-₹550<\/strong>/);
      assert.doesNotMatch(page, /report-currency-note|¥/);
      const csv = await (await app.get("/query.csv?period=this-month")).text();
      assert.equal(csv, rowsToCsv(queryTransactions(db, { from: day, to: today, viewerMemberId: "m-ravi" })));
      assert.equal(csv.split("\n")[0], "date,account,payee,category,memo,amount,owner,cleared,raw_narration");
      const reports = await (await app.get("/reports?period=this-month")).text();
      assert.doesNotMatch(reports, /report-currency-note/);
    } finally {
      await app.close();
    }
  });

  test("module on, everything in rupees: no note and the plain CSV", async () => {
    const { db } = household();
    const app = await startTestApp(db, { memberId: "m-ravi", ...ON });
    try {
      const page = await (await app.get("/query?period=this-month")).text();
      assert.doesNotMatch(page, /report-currency-note/);
      const csv = await (await app.get("/query.csv?period=this-month")).text();
      assert.equal(csv, rowsToCsv(queryTransactions(db, { from: day, to: today, viewerMemberId: "m-ravi" })));
    } finally {
      await app.close();
    }
  });
});
