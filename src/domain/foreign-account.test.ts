/**
 * FX-4 · A foreign account: the bank's figure and the budget's, the rate
 * frozen at the date, splits that add up exactly, edits at the frozen rate,
 * undo, transfers with both amounts, and the identity exact throughout.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, identityProblems, RAVI } from "../engine/identity.test-data.ts";
import { createAccount, getAccount, updateAccount } from "./accounts.ts";
import { createTransaction, createTransfer, getSplits, getTransaction, updateTransaction } from "./transactions.ts";
import { recordFxRate } from "./assets.ts";
import { ensurePersonalBudget, setBudgetCurrency, HOUSEHOLD_BUDGET_ID } from "./budgets.ts";
import { createGroup, createCategory } from "./budget.ts";
import { undoEvent } from "../core/events.ts";
import { queryOne } from "../db/db.ts";

const actor = { memberId: RAVI, source: "ui" as const };

function household() {
  const db = freshHousehold();
  recordFxRate(db, { base: "USD", quote: "INR", rate: 84.12, asOf: "2026-11-01", source: "t" });
  recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-12-01", source: "t" });
  const group = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const food = createCategory(db, actor, { groupId: group.id, name: "Food" });
  const travel = createCategory(db, actor, { groupId: group.id, name: "Travel" });
  const bank = createAccount(db, actor, {
    name: "Fictional savings", kind: "budget", subtype: "savings", openingBalance: 1_00_000_00,
    openingDate: "2026-11-01",
  });
  const usd = createAccount(db, actor, {
    name: "Fictional US checking", kind: "budget", subtype: "savings", currency: "USD",
    openingBalance: 1_000_00, openingDate: "2026-11-01",
  });
  return { db, food, travel, bank, usd };
}

describe("FX-4 · a foreign account", () => {
  test("its opening balance is converted once, at the rate for its date, and both are kept", () => {
    const { db, usd } = household();
    const account = getAccount(db, usd.id)!;
    assert.equal(account.currency, "USD");
    assert.equal(account.opening_balance_native, 1_000_00);
    assert.equal(account.opening_fx_rate, 84.12);
    assert.equal(account.opening_balance, 84_120_00);
  });

  test("a spend keeps the bank's figure, the rate and the budget's figure", () => {
    const { db, usd, food } = household();
    const t = createTransaction(db, actor, {
      accountId: usd.id, amount: -12_34, date: "2026-11-15", categoryId: food.id,
    });
    assert.equal(t.native_amount, -12_34);
    assert.equal(t.fx_rate, 84.12);
    assert.equal(t.fx_rate_source, "market");
    assert.equal(t.amount, -1_038_04);
    assert.deepEqual(identityProblems(db, "2026-12"), []);
  });

  test("the rate is frozen: a newer rate changes nothing already entered", () => {
    const { db, usd, food } = household();
    const t = createTransaction(db, actor, { accountId: usd.id, amount: -10_00, date: "2026-11-15", categoryId: food.id });
    recordFxRate(db, { base: "USD", quote: "INR", rate: 90, asOf: "2026-11-15", source: "t" });
    assert.equal(getTransaction(db, t.id)!.amount, -841_20);
  });

  test("a typed rate is kept as manual, and no rate at all is a refusal", () => {
    const { db, usd, food } = household();
    const t = createTransaction(db, actor, {
      accountId: usd.id, amount: -10_00, date: "2026-11-15", categoryId: food.id, fx: { rate: 83 },
    });
    assert.equal(t.amount, -830_00);
    assert.equal(t.fx_rate_source, "manual");
    assert.throws(
      () => createTransaction(db, actor, { accountId: usd.id, amount: -10_00, date: "2026-10-01", categoryId: food.id }),
      /no USD to INR rate stored for 2026-10-01/,
    );
  });

  test("split lines are typed in dollars and add up exactly in rupees", () => {
    const { db, usd, food, travel } = household();
    const t = createTransaction(db, actor, {
      accountId: usd.id, amount: -10_01, date: "2026-11-15",
      splits: [{ categoryId: food.id, amount: -3_33 }, { categoryId: travel.id, amount: -6_68 }],
    });
    const lines = getSplits(db, t.id);
    assert.equal(lines.reduce((sum, l) => sum + l.amount, 0), t.amount);
    assert.deepEqual(identityProblems(db, "2026-12"), []);
  });

  test("an edited amount is converted at the frozen rate, and undo puts all of it back", () => {
    const { db, usd, food } = household();
    const t = createTransaction(db, actor, { accountId: usd.id, amount: -10_00, date: "2026-11-15", categoryId: food.id });
    updateTransaction(db, actor, t.id, { amount: -20_00 });
    const edited = getTransaction(db, t.id)!;
    assert.equal(edited.native_amount, -20_00);
    assert.equal(edited.amount, -1_682_40);
    updateTransaction(db, actor, t.id, { fxRate: 80 });
    assert.equal(getTransaction(db, t.id)!.amount, -1_600_00);
    assert.equal(getTransaction(db, t.id)!.fx_rate_source, "manual");
    const last = queryOne<{ id: string }>(db, `SELECT id FROM events WHERE entity = 'transaction' AND action = 'update' ORDER BY rowid DESC`)!;
    const undone = undoEvent(db, last.id, actor, { today: "2026-12-02" });
    assert.ok(undone.ok, JSON.stringify(undone));
    const back = getTransaction(db, t.id)!;
    assert.equal(back.native_amount, -20_00);
    assert.equal(back.amount, -1_682_40);
    assert.equal(back.fx_rate, 84.12);
    assert.deepEqual(identityProblems(db, "2026-12"), []);
  });

  test("an account moves only between budgets in the same currency", () => {
    const { db, bank } = household();
    const own = ensurePersonalBudget(db, RAVI, "Ravi");
    setBudgetCurrency(db, actor, own.id, "USD");
    assert.throws(() => updateAccount(db, actor, bank.id, { budget_id: own.id }), /same currency/);
  });
});

describe("FX-4 · transfers between currencies", () => {
  test("rupees into the dollar account: both figures typed, one budget figure for both legs", () => {
    const { db, bank, usd } = household();
    const [out, back] = createTransfer(db, actor, {
      fromAccountId: bank.id, toAccountId: usd.id, fromAmount: 8_500_00, amount: 100_00, date: "2026-11-20",
    });
    assert.equal(out.amount, -8_500_00);
    assert.equal(out.native_amount ?? null, null);
    assert.equal(back.native_amount, 100_00);
    assert.equal(back.amount, 8_500_00);
    assert.equal(back.fx_rate, 85);
    assert.equal(back.fx_rate_source, "implied");
    assert.deepEqual(identityProblems(db, "2026-12"), []);
  });

  test("its amount is not edited one leg at a time", () => {
    const { db, bank, usd } = household();
    const [out, back] = createTransfer(db, actor, {
      fromAccountId: bank.id, toAccountId: usd.id, fromAmount: 8_500_00, amount: 100_00, date: "2026-11-20",
    });
    assert.throws(() => updateTransaction(db, actor, back.id, { amount: 200_00 }), /delete the transfer/);
    assert.throws(() => updateTransaction(db, actor, out.id, { amount: -9_000_00 }), /delete the transfer/);
  });

  test("a dollar card paid from rupees is a card payment in both figures", () => {
    const { db, bank, food } = household();
    const card = createAccount(db, actor, {
      name: "Fictional dollar card", kind: "credit", subtype: "credit-card", currency: "USD", openingDate: "2026-11-01",
    });
    createTransaction(db, actor, { accountId: card.id, amount: -50_00, date: "2026-11-10", categoryId: food.id });
    createTransfer(db, actor, {
      fromAccountId: bank.id, toAccountId: card.id, fromAmount: 4_250_00, amount: 50_00, date: "2026-11-25",
    });
    assert.deepEqual(identityProblems(db, "2026-12"), []);
  });

  test("between a rupee budget and a dollar budget, each side keeps its own figure", () => {
    const { db, bank } = household();
    const own = ensurePersonalBudget(db, RAVI, "Ravi");
    setBudgetCurrency(db, actor, own.id, "USD");
    const mine = createAccount(db, actor, {
      name: "Fictional US savings", kind: "budget", subtype: "savings", budgetId: own.id, openingDate: "2026-11-01",
    });
    const [out, back] = createTransfer(db, actor, {
      fromAccountId: bank.id, toAccountId: mine.id, fromAmount: 8_412_00, amount: 100_00, date: "2026-11-20",
    });
    assert.equal(out.amount, -8_412_00);
    assert.equal(back.amount, 100_00, "the dollar budget's own figure, in cents");
    assert.equal(back.native_amount ?? null, null, "not foreign to its own budget");
    assert.deepEqual(identityProblems(db, "2026-12"), []);
  });
});

test("FX-4 · re-splitting a foreign row in dollars keeps its rupee total", () => {
  const { db, usd, food, travel } = household();
  const t = createTransaction(db, actor, { accountId: usd.id, amount: -10_00, date: "2026-11-15", categoryId: food.id });
  updateTransaction(db, actor, t.id, {
    amount: -10_00,
    splits: [{ categoryId: food.id, amount: -4_00 }, { categoryId: travel.id, amount: -6_00 }],
  });
  const lines = getSplits(db, t.id);
  assert.deepEqual(lines.map((l) => l.amount), [-336_48, -504_72]);
  assert.equal(getTransaction(db, t.id)!.amount, -841_20);
  assert.deepEqual(identityProblems(db, "2026-12"), []);
});
