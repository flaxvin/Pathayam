/**
 * FX-3 · A budget has a currency: chosen when it is opened, changeable only
 * while it is empty, refused on the server with the module off, and a claim
 * between two budgets in different currencies is refused.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { getBudget, personalBudgetFor, setBudgetCurrency, ensurePersonalBudget, HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { ensureCommitmentEnvelope } from "../domain/commitments.ts";
import { Refusal } from "../core/refusal.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };

describe("FX-3 · a budget's currency", () => {
  test("every budget starts in rupees", () => {
    const db = freshDb();
    assert.equal(getBudget(db, HOUSEHOLD_BUDGET_ID)!.currency, "INR");
  });

  test("changeable while empty, fixed once it has a transaction", () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const own = ensurePersonalBudget(db, "m-ravi", "Ravi");
    assert.equal(setBudgetCurrency(db, actor, own.id, "USD").currency, "USD");
    const bank = createAccount(db, actor, { name: "Fictional US checking", kind: "budget", subtype: "savings", budgetId: own.id });
    createTransaction(db, actor, { accountId: bank.id, amount: 5_000, date: "2026-12-01" });
    assert.throws(() => setBudgetCurrency(db, actor, own.id, "EUR"), /already has transactions/);
  });

  test("an empty commitment envelope goes when the currencies part, and claims are refused", () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const own = ensurePersonalBudget(db, "m-ravi", "Ravi");
    ensureCommitmentEnvelope(db, actor, own.id);
    setBudgetCurrency(db, actor, own.id, "USD");
    assert.throws(() => ensureCommitmentEnvelope(db, actor, own.id), (e) =>
      e instanceof Refusal && /in USD .* in INR/.test(e.message));
  });
});

describe("FX-3 · the routes", () => {
  test("with the module off, a posted currency other than the rupee is refused", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    seedMember(db, "m-priya", "Priya");
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      const refused = await app.post("/budgets/personal", { currency: "USD" });
      assert.equal(refused.status, 400);
      assert.equal(personalBudgetFor(db, "m-ravi"), null);
      assert.equal((await app.post(`/budgets/${HOUSEHOLD_BUDGET_ID}/currency`, { currency: "USD" })).status, 404);
      const settings = await (await app.get("/settings")).text();
      assert.doesNotMatch(settings, /id="currencies"/);
      const household = await (await app.get("/household")).text();
      assert.doesNotMatch(household, /name="currency"/);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("with it on, a member opens a budget in dollars, and settings shows it", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    seedMember(db, "m-priya", "Priya");
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      assert.match(await (await app.get("/household")).text(), /name="currency"/);
      const made = await app.post("/budgets/personal", { currency: "USD" });
      assert.equal(made.status, 303);
      const own = personalBudgetFor(db, "m-ravi")!;
      assert.equal(own.currency, "USD");
      const settings = await (await app.get("/settings")).text();
      assert.match(settings, /id="currencies"/);
      assert.equal((await app.post(`/budgets/${own.id}/currency`, { currency: "EUR" })).status, 303);
      assert.equal(getBudget(db, own.id)!.currency, "EUR");
      assert.equal((await app.post(`/budgets/${own.id}/currency`, { currency: "XYZ" })).status, 400);
      assert.deepEqual(app.failures, []);
    } finally { await app.close(); }
  });

  test("another member's budget cannot be changed by its id", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    seedMember(db, "m-priya", "Priya");
    const hers = ensurePersonalBudget(db, "m-priya", "Priya");
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      assert.equal((await app.post(`/budgets/${hers.id}/currency`, { currency: "USD" })).status, 404);
      assert.equal(getBudget(db, hers.id)!.currency, "INR");
    } finally { await app.close(); }
  });
});
