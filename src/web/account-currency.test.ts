/**
 * FX2 · An account's currency can change while the account is empty, as a
 * budget's can, and is refused once anything is recorded in it: on the
 * account's page, over HTTP, and in the domain. With multi-currency off the
 * route is not there and the page shows nothing new.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { recordFxRate } from "../domain/assets.ts";
import { accountCurrencyLock, createAccount, getAccount, setAccountCurrency } from "../domain/accounts.ts";
import { createTransaction, deleteTransaction } from "../domain/transactions.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { ensurePersonalBudget, setBudgetCurrency, HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { undoEvent } from "../core/events.ts";
import { Refusal } from "../core/refusal.ts";
import { queryOne } from "../db/db.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };

function seed() {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  recordFxRate(db, { base: "USD", quote: "INR", rate: 84, asOf: "2026-01-01", source: "t" });
  const group = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const food = createCategory(db, actor, { groupId: group.id, name: "Food" });
  const empty = createAccount(db, actor, {
    name: "Fictional new account", kind: "budget", subtype: "savings", openingDate: "2026-11-01",
  });
  const funded = createAccount(db, actor, {
    name: "Fictional funded account", kind: "budget", subtype: "savings", openingBalance: 1_000_00,
    openingDate: "2026-11-01",
  });
  return { db, food, empty, funded };
}

describe("FX2 · an account's currency", () => {
  test("changes while the account is empty, and the change can be undone", () => {
    const { db, empty } = seed();
    assert.equal(accountCurrencyLock(db, getAccount(db, empty.id)!), null);
    const after = setAccountCurrency(db, actor, empty.id, "USD");
    assert.equal(after.currency, "USD");
    const event = queryOne<{ id: string }>(db,
      `SELECT id FROM events WHERE entity = 'account' AND action = 'currency' ORDER BY rowid DESC LIMIT 1`)!;
    undoEvent(db, event.id, actor);
    assert.equal(getAccount(db, empty.id)!.currency, "INR");
  });

  test("is refused with an opening balance, a transaction, or a deleted one undo could bring back", () => {
    const { db, food, empty, funded } = seed();
    assert.throws(() => setAccountCurrency(db, actor, funded.id, "USD"),
      (e: unknown) => e instanceof Refusal && /opening balance/.test(e.message));
    const t = createTransaction(db, actor, { accountId: empty.id, amount: -100_00, date: "2026-11-05", categoryId: food.id });
    assert.throws(() => setAccountCurrency(db, actor, empty.id, "USD"),
      (e: unknown) => e instanceof Refusal && /transactions/.test(e.message));
    deleteTransaction(db, actor, t.id);
    assert.throws(() => setAccountCurrency(db, actor, empty.id, "USD"), Refusal);
    assert.equal(getAccount(db, empty.id)!.currency, "INR");
  });

  test("an unknown code is refused", () => {
    const { db, empty } = seed();
    assert.throws(() => setAccountCurrency(db, actor, empty.id, "XYZ"), Refusal);
  });

  test("over HTTP: the page offers it while empty, says why when not, and the server refuses", async () => {
    const { db, empty, funded } = seed();
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const open = await (await app.get(`/accounts/${empty.id}`)).text();
      assert.match(open, /action="\/accounts\/[^"]+\/currency"/);
      const fixed = (await (await app.get(`/accounts/${funded.id}`)).text()).replace(/\s+/g, " ");
      assert.match(fixed, /fixed, because it has an opening balance/);
      assert.doesNotMatch(fixed, new RegExp(`action="/accounts/${funded.id}/currency"`));

      const ok = await app.post(`/accounts/${empty.id}/currency`, { currency: "EUR" });
      assert.equal(ok.status, 303);
      assert.equal(getAccount(db, empty.id)!.currency, "EUR");

      const refused = await app.post(`/accounts/${funded.id}/currency`, { currency: "USD" });
      assert.equal(refused.status, 422);
      assert.equal(getAccount(db, funded.id)!.currency, "INR");
    } finally {
      await app.close();
    }
  });

  test("an account in a dollar budget reads in dollars on its own page", async () => {
    const { db } = seed();
    const own = ensurePersonalBudget(db, "m-ravi", "Ravi");
    setBudgetCurrency(db, actor, own.id, "USD");
    const wallet = createAccount(db, actor, {
      name: "Fictional US wallet", kind: "budget", subtype: "savings", budgetId: own.id,
      openingBalance: 250_00, openingDate: "2026-11-01",
    });
    const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
    try {
      const page = (await (await app.get(`/accounts/${wallet.id}`)).text()).replace(/\s+/g, " ");
      assert.match(page, /\$250/);
      assert.doesNotMatch(page, /₹250/);
    } finally {
      await app.close();
    }
  });

  test("with the module off the route is not there and the page shows nothing new", async () => {
    const { db, empty } = seed();
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      const page = await (await app.get(`/accounts/${empty.id}`)).text();
      assert.doesNotMatch(page, /account-currency/);
      const res = await app.post(`/accounts/${empty.id}/currency`, { currency: "USD" });
      assert.equal(res.status, 404);
      assert.equal(getAccount(db, empty.id)!.currency, "INR");
    } finally {
      await app.close();
    }
  });
});
