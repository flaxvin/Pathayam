/**
 * FX · The screens and forms of multi-currency, end to end over HTTP: a dollar
 * account in a rupee budget, entered, shown in both figures, transferred into,
 * reconciled in dollars and revalued; a budget in dollars shown in dollars;
 * and every currency field refused with the module off.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp, type TestApp } from "./harness.test-data.ts";
import { recordFxRate } from "../domain/assets.ts";
import { createAccount, listAccounts } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { ensurePersonalBudget, setBudgetCurrency, HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { queryAll, queryOne, type DB } from "../db/db.ts";
import { todayIST } from "../core/dates.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };
const flat = (s: string) => s.replace(/\s+/g, " ");

function seed(): { db: DB; foodId: string; bankId: string } {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  seedMember(db, "m-priya", "Priya");
  recordFxRate(db, { base: "USD", quote: "INR", rate: 84, asOf: "2026-01-01", source: "t" });
  const group = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const food = createCategory(db, actor, { groupId: group.id, name: "Food" });
  const bank = createAccount(db, actor, {
    name: "Fictional savings", kind: "budget", subtype: "savings", openingBalance: 5_00_000_00, openingDate: "2026-01-01",
  });
  return { db, foodId: food.id, bankId: bank.id };
}

describe("FX · with the module on", () => {
  let app: TestApp;
  let db: DB;
  let foodId: string;
  let bankId: string;
  before(async () => {
    ({ db, foodId, bankId } = seed());
    app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
  });
  after(async () => { await app.close(); });

  test("a dollar account is opened with its balance in dollars", async () => {
    const form = await (await app.get("/accounts/new")).text();
    assert.match(form, /name="currency"/);
    const res = await app.post("/accounts/new", {
      name: "Fictional US checking", subtype: "budget:savings", currency: "USD",
      opening_balance: "1,000", opening_date: "2026-11-01",
    });
    assert.equal(res.status, 303);
    const usd = listAccounts(db).find((a) => a.currency === "USD")!;
    assert.equal(usd.opening_balance_native, 1_000_00);
    assert.equal(usd.opening_balance, 84_000_00);
  });

  test("a spend is typed in dollars and shown in both", async () => {
    const usd = listAccounts(db).find((a) => a.currency === "USD")!;
    const add = await (await app.get(`/add?account=${usd.id}`)).text();
    assert.match(add, /id="fx-entry"/);
    const res = await app.post("/add", {
      account_id: usd.id, amount: "12.50", direction: "out", split_category_0: foodId, date: todayIST(),
    });
    assert.equal(res.status, 303);
    const row = queryOne<{ amount: number; native_amount: number }>(
      db, `SELECT amount, native_amount FROM transactions WHERE account_id = ?`, usd.id,
    )!;
    assert.equal(row.native_amount, -12_50);
    assert.equal(row.amount, -1_050_00);
    const page = flat(await (await app.get(`/accounts/${usd.id}`)).text());
    assert.match(page, /-\$12\.50/);
    assert.match(page, /-₹1,050/);
    assert.match(page, /id="exchange-rate"/);
    assert.match(page, /\$987\.50/, "the working balance in dollars");
  });

  test("a typed rate is used and kept", async () => {
    const usd = listAccounts(db).find((a) => a.currency === "USD")!;
    await app.post("/add", {
      account_id: usd.id, amount: "10", direction: "out", split_category_0: foodId, date: todayIST(), fx_rate: "83.5",
    });
    const row = queryAll<{ amount: number; fx_rate_source: string }>(
      db, `SELECT amount, fx_rate_source FROM transactions WHERE account_id = ? ORDER BY created_at DESC`, usd.id,
    )[0]!;
    assert.equal(row.amount, -835_00);
    assert.equal(row.fx_rate_source, "manual");
  });

  test("a transfer between currencies needs both amounts, and keeps both", async () => {
    const usd = listAccounts(db).find((a) => a.currency === "USD")!;
    const form = await (await app.get("/transfer")).text();
    assert.match(form, /name="from_amount"/);
    const refused = await app.post("/transfer", { from_account_id: bankId, to_account_id: usd.id, amount: "100", date: todayIST() });
    assert.equal(refused.status, 422);
    const ok = await app.post("/transfer", {
      from_account_id: bankId, to_account_id: usd.id, amount: "100", from_amount: "8,450", date: todayIST(),
    });
    assert.equal(ok.status, 303);
    const leg = queryOne<{ amount: number; native_amount: number; fx_rate: number }>(
      db, `SELECT amount, native_amount, fx_rate FROM transactions WHERE account_id = ? AND transfer_pair_id IS NOT NULL`, usd.id,
    )!;
    assert.deepEqual({ ...leg }, { amount: 8_450_00, native_amount: 100_00, fx_rate: 84.5 });
  });

  test("reconciling is in dollars, and revaluing settles the difference", async () => {
    const usd = listAccounts(db).find((a) => a.currency === "USD")!;
    const start = flat(await (await app.get(`/accounts/${usd.id}/reconcile`)).text());
    assert.match(start, /\$1,000<\/strong> cleared/, "the opening balance, in dollars");
    const done = await app.post(`/accounts/${usd.id}/reconcile`, { as_of: todayIST(), bank_balance: "1,077.50" });
    assert.equal(done.status, 200);
    assert.match(flat(await done.text()), /\$77\.50/, "the uncleared difference, in dollars");
    recordFxRate(db, { base: "USD", quote: "INR", rate: 86, asOf: todayIST(), source: "t" });
    const revalued = await app.post(`/accounts/${usd.id}/revalue`, {});
    assert.equal(revalued.status, 303);
    const page = flat(await (await app.get(`/accounts/${usd.id}`)).text());
    assert.doesNotMatch(page, /Revalue Fictional US checking/, "nothing left to settle");
    assert.deepEqual(app.failures, []);
  });

  test("a budget kept in dollars shows its figures in dollars", async () => {
    const own = ensurePersonalBudget(db, "m-ravi", "Ravi");
    setBudgetCurrency(db, actor, own.id, "USD");
    createAccount(db, actor, {
      name: "Fictional US savings", kind: "budget", subtype: "savings", budgetId: own.id,
      openingBalance: 2_500_00, openingDate: "2026-11-01",
    });
    const grid = flat(await (await app.get(`/?budget=${own.id}`)).text());
    assert.match(grid, /\$2,500/);
    assert.doesNotMatch(grid, /₹2,500/);
    const household = flat(await (await app.get(`/?budget=${HOUSEHOLD_BUDGET_ID}`)).text());
    assert.match(household, /₹/);
    assert.deepEqual(app.failures, []);
  });
});

describe("FX · with the module off, every currency field is refused", () => {
  test("nothing foreign can be made by a crafted post", async () => {
    const { db, bankId } = seed();
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      assert.doesNotMatch(await (await app.get("/accounts/new")).text(), /name="currency"/);
      assert.equal((await app.post("/accounts/new", {
        name: "x", subtype: "budget:savings", currency: "USD",
      })).status, 400);
      assert.doesNotMatch(await (await app.get("/add")).text(), /fx-entry/);
      assert.equal((await app.post("/add", {
        account_id: bankId, amount: "1", direction: "in", fx_rate: "2",
      })).status, 400);
      const other = createAccount(db, actor, { name: "Other", kind: "budget", subtype: "savings" });
      assert.equal((await app.post("/transfer", {
        from_account_id: bankId, to_account_id: other.id, amount: "1", from_amount: "2",
      })).status, 400);
      assert.equal((await app.post(`/accounts/${bankId}/revalue`, {})).status, 404);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });
});
