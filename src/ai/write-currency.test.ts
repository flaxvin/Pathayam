/**
 * AI-1 (td 06-12b) · The change tools and money that is not in rupees: an
 * amount is read with its own currency's decimals, split lines are in the
 * account's own currency, and a transfer between two currencies is refused
 * rather than written as one figure on both sides.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { queryAll, queryOne } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { recordFxRate } from "../domain/assets.ts";
import { createGroup, createCategory, getAssigned } from "../domain/budget.ts";
import { ensurePersonalBudget, HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { PLAN_PRESETS } from "../features.ts";
import { monthOf, todayIST } from "../core/dates.ts";
import { Refusal } from "../core/refusal.ts";
import { aiSuggestedWrite, aiSplitTransaction, aiSetMemo, approveSuggestion, type AiWriteContext } from "./writes.ts";

const ravi = { memberId: RAVI, source: "ui" as const };

function household() {
  const db = freshHousehold();
  for (const [base, rate] of [["USD", 84.12], ["JPY", 0.55], ["KWD", 275]] as const) {
    recordFxRate(db, { base, quote: "INR", rate, asOf: "2026-11-01", source: "t" });
  }
  const group = createGroup(db, ravi, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const food = createCategory(db, ravi, { groupId: group.id, name: "Food" });
  const travel = createCategory(db, ravi, { groupId: group.id, name: "Travel" });
  const open = { kind: "budget" as const, subtype: "savings" as const, openingDate: "2026-11-01" as const };
  const inr = createAccount(db, ravi, { ...open, name: "Fictional bank", openingBalance: 1_00_000_00 });
  const usd = createAccount(db, ravi, { ...open, name: "Fictional US checking", currency: "USD", openingBalance: 1_000_00 });
  const jpy = createAccount(db, ravi, { ...open, name: "Fictional yen account", currency: "JPY", openingBalance: 1_00_000 });
  const kwd = createAccount(db, ravi, { ...open, name: "Fictional dinar account", currency: "KWD", openingBalance: 1_000_000 });
  const own = ensurePersonalBudget(db, RAVI, "Ravi's own", "JPY");
  const trip = createGroup(db, ravi, "Trip", "normal", own.id);
  const ramen = createCategory(db, ravi, { groupId: trip.id, name: "Ramen" });
  const trains = createCategory(db, ravi, { groupId: trip.id, name: "Trains" });
  const wallet = createAccount(db, ravi, { ...open, name: "Fictional yen wallet", currency: "JPY", budgetId: own.id, openingBalance: 50_000 });
  const ctx: AiWriteContext = {
    db, memberId: RAVI, mode: "full", features: { ...PLAN_PRESETS.selfhost.features, multiCurrency: true },
    connection: { id: "conn-1", name: "Claude", tokenId: "tok-1" },
  };
  return { db, ctx, food, travel, ramen, trains, inr, usd, jpy, kwd, wallet };
}

function newest(db: ReturnType<typeof freshHousehold>, accountId: string) {
  return queryOne<{ id: string; amount: number; native_amount: number | null }>(
    db, `SELECT id, amount, native_amount FROM transactions WHERE account_id = ? ORDER BY rowid DESC LIMIT 1`, accountId,
  )!;
}

describe("AI-1 · change tools read an amount in its own currency", () => {
  test("1200 on a yen account is ¥1,200, not ¥1,20,000", () => {
    const w = household();
    const said = aiSuggestedWrite(w.ctx, "add_transaction", {
      account_id: w.jpy.id, amount: 1200, direction: "out", category_id: w.food.id, why: "asked",
    }) as { changed: string };
    assert.equal(newest(w.db, w.jpy.id).native_amount, -1200);
    assert.equal(newest(w.db, w.jpy.id).amount, -660_00, "¥1,200 at 0.55 is ₹660");
    assert.match(said.changed, /¥1,200 /);
    assert.throws(() => aiSuggestedWrite(w.ctx, "add_transaction", {
      account_id: w.jpy.id, amount: 12.5, direction: "out", category_id: w.food.id, why: "asked",
    }), Refusal, "half a yen is not an amount of yen");
  });

  test("1.255 on a dinar account is 1,255 fils, and 1.25 is 1,250", () => {
    const w = household();
    aiSuggestedWrite(w.ctx, "add_transaction", { account_id: w.kwd.id, amount: 1.255, direction: "out", category_id: w.food.id, why: "asked" });
    assert.equal(newest(w.db, w.kwd.id).native_amount, -1255);
    aiSuggestedWrite(w.ctx, "add_transaction", { account_id: w.kwd.id, amount: 1.25, direction: "out", category_id: w.food.id, why: "asked" });
    assert.equal(newest(w.db, w.kwd.id).native_amount, -1250);
  });

  test("a budget kept in yen: spending and an assignment are whole yen", () => {
    const w = household();
    aiSuggestedWrite(w.ctx, "add_transaction", { account_id: w.wallet.id, amount: 800, direction: "out", category_id: w.ramen.id, why: "asked" });
    assert.equal(newest(w.db, w.wallet.id).amount, -800);
    const said = aiSuggestedWrite(w.ctx, "assign_to_envelope", { category_id: w.ramen.id, amount: 5000, why: "asked" }) as { changed: string };
    assert.equal(getAssigned(w.db, monthOf(todayIST()), w.ramen.id), 5000);
    assert.match(said.changed, /¥5,000/);
    // And the rupee budget is as it was.
    aiSuggestedWrite(w.ctx, "assign_to_envelope", { category_id: w.food.id, amount: 5000.5, why: "asked" });
    assert.equal(getAssigned(w.db, monthOf(todayIST()), w.food.id), 5000_50);
  });

  test("split lines are in the account's own currency and add up to the bank's figure", () => {
    const w = household();
    const t = createTransaction(w.db, ravi, { accountId: w.usd.id, amount: -12_34, date: "2026-11-15", categoryId: w.food.id });
    // The budget's figure (₹1,038.04) is not what the lines add up to.
    assert.throws(() => aiSplitTransaction(w.ctx, {
      transaction_id: t.id, lines: [{ category_id: w.food.id, amount: 500 }, { category_id: w.travel.id, amount: 538.04 }],
    }), /add up/);
    aiSplitTransaction(w.ctx, {
      transaction_id: t.id, lines: [{ category_id: w.food.id, amount: 5 }, { category_id: w.travel.id, amount: 7.34 }],
    });
    const splits = queryAll<{ amount: number }>(w.db, `SELECT amount FROM transaction_splits WHERE transaction_id = ? ORDER BY sort`, t.id);
    assert.equal(splits.length, 2);
    assert.equal(splits[0]!.amount + splits[1]!.amount, -1_038_04, "the lines are the budget's ₹1,038.04 between them");
    assert.ok(splits.every((s) => s.amount < 0), "no line of spending turned into money in");
    assert.equal(splits[0]!.amount, -420_60, "$5 at 84.12");

    const y = createTransaction(w.db, ravi, { accountId: w.wallet.id, amount: -800, date: "2026-11-15", categoryId: w.ramen.id });
    aiSplitTransaction(w.ctx, {
      transaction_id: y.id, lines: [{ category_id: w.ramen.id, amount: 300 }, { category_id: w.trains.id, amount: 500 }],
    });
    assert.deepEqual(
      queryAll<{ amount: number }>(w.db, `SELECT amount FROM transaction_splits WHERE transaction_id = ? ORDER BY sort`, y.id).map((s) => s.amount),
      [-300, -500],
    );
    assert.match((aiSetMemo(w.ctx, { transaction_id: t.id, memo: "lunch" }) as { changed: string }).changed, /\$12\.34/);
  });

  test("a transfer between two currencies with one amount is refused, not written as one figure on both sides", () => {
    const w = household();
    const before = queryOne<{ n: number }>(w.db, `SELECT COUNT(*) AS n FROM transactions`)!.n;
    assert.throws(() => aiSuggestedWrite(w.ctx, "transfer", {
      from_account_id: w.inr.id, to_account_id: w.usd.id, amount: 100, why: "asked",
    }), /two\s+currencies/);
    assert.equal(queryOne<{ n: number }>(w.db, `SELECT COUNT(*) AS n FROM transactions`)!.n, before);
    // Two accounts in one currency still move, in that currency.
    aiSuggestedWrite(w.ctx, "transfer", { from_account_id: w.jpy.id, to_account_id: w.wallet.id, amount: 100, why: "asked" });
    assert.equal(newest(w.db, w.wallet.id).amount, 100);
  });

  test("CUR-3 · a transfer between two currencies is recorded with both amounts, as the page takes them", () => {
    const w = household();
    const said = aiSuggestedWrite(w.ctx, "transfer", {
      from_account_id: w.inr.id, to_account_id: w.usd.id, from_amount: 8450, amount: 100, date: "2026-11-20", why: "asked",
    }) as { changed: string };
    assert.match(said.changed, /₹8,450 from Fictional bank to Fictional US checking, where \$100 arrived \(1 USD = 84\.5 INR\)/);
    assert.equal(newest(w.db, w.inr.id).amount, -8_450_00);
    const arrived = newest(w.db, w.usd.id);
    assert.equal(arrived.native_amount, 100_00);
    assert.equal(arrived.amount, 8_450_00, "the budget's figure is what left the rupee account");

    // Each figure is read in its own account's currency: fils out, whole yen in.
    aiSuggestedWrite(w.ctx, "transfer", {
      from_account_id: w.kwd.id, to_account_id: w.jpy.id, from_amount: 10.125, amount: 5000, date: "2026-11-20", why: "asked",
    });
    assert.equal(newest(w.db, w.kwd.id).native_amount, -10_125);
    assert.equal(newest(w.db, w.jpy.id).native_amount, 5_000);
    assert.equal(newest(w.db, w.kwd.id).amount, -newest(w.db, w.jpy.id).amount);

    const before = queryOne<{ n: number }>(w.db, `SELECT COUNT(*) AS n FROM transactions`)!.n;
    // Yen has no decimals, the dinar has three, and each is refused in its own words.
    assert.throws(() => aiSuggestedWrite(w.ctx, "transfer", {
      from_account_id: w.jpy.id, to_account_id: w.inr.id, from_amount: 100.5, amount: 55, why: "asked",
    }), /"from_amount" has more decimal places than JPY has/);
    assert.throws(() => aiSuggestedWrite(w.ctx, "transfer", {
      from_account_id: w.inr.id, to_account_id: w.usd.id, from_amount: 0, amount: 100, why: "asked",
    }), /"from_amount" must be a number of rupees above zero/);
    // The ceiling is on each figure, as on a transfer in one currency.
    assert.throws(() => aiSuggestedWrite(w.ctx, "transfer", {
      from_account_id: w.inr.id, to_account_id: w.usd.id, from_amount: 2e11, amount: 100, why: "asked",
    }), /₹100 crore/);
    // In one currency a second figure that differs is named, never dropped; the same figure is fine.
    assert.throws(() => aiSuggestedWrite(w.ctx, "transfer", {
      from_account_id: w.jpy.id, to_account_id: w.wallet.id, from_amount: 120, amount: 100, why: "asked",
    }), /Leave "from_amount" out/);
    assert.equal(queryOne<{ n: number }>(w.db, `SELECT COUNT(*) AS n FROM transactions`)!.n, before);
    aiSuggestedWrite(w.ctx, "transfer", { from_account_id: w.jpy.id, to_account_id: w.wallet.id, from_amount: 100, amount: 100, why: "asked" });
    assert.equal(newest(w.db, w.wallet.id).amount, 100);
  });

  test("CUR-3 · in standard mode the suggestion keeps both amounts, and approving it records them", () => {
    const w = household();
    const ctx = { ...w.ctx, mode: "standard" as const };
    const before = queryOne<{ n: number }>(w.db, `SELECT COUNT(*) AS n FROM transactions`)!.n;
    aiSuggestedWrite(ctx, "transfer", {
      from_account_id: w.usd.id, to_account_id: w.inr.id, from_amount: 100, amount: 8400, date: "2026-11-20", why: "asked",
    });
    assert.equal(queryOne<{ n: number }>(w.db, `SELECT COUNT(*) AS n FROM transactions`)!.n, before, "nothing written yet");
    const row = queryOne<{ id: string; summary: string }>(w.db, `SELECT id, summary FROM ai_suggestions ORDER BY rowid DESC LIMIT 1`)!;
    assert.match(row.summary, /\$100 from Fictional US checking to Fictional bank, where ₹8,400 arrived \(1 USD = 84 INR\)/);
    approveSuggestion(w.db, RAVI, row.id);
    assert.equal(newest(w.db, w.usd.id).native_amount, -100_00);
    assert.equal(newest(w.db, w.inr.id).amount, 8_400_00);
  });

  test("AI-2 · more than ₹100 crore in one transaction or transfer is refused, as the page refuses it", () => {
    const w = household();
    const second = createAccount(w.db, ravi, { name: "Fictional second bank", kind: "budget", subtype: "savings", openingDate: "2026-11-01", openingBalance: 0 });
    const before = queryOne<{ n: number }>(w.db, `SELECT COUNT(*) AS n FROM transactions`)!.n;
    assert.throws(() => aiSuggestedWrite(w.ctx, "add_transaction", {
      account_id: w.inr.id, amount: 2e11, direction: "in", why: "asked",
    }), /₹100 crore/);
    assert.throws(() => aiSuggestedWrite(w.ctx, "transfer", {
      from_account_id: w.inr.id, to_account_id: second.id, amount: 1_000_000_000.01, why: "asked",
    }), /₹100 crore/);
    assert.equal(queryOne<{ n: number }>(w.db, `SELECT COUNT(*) AS n FROM transactions`)!.n, before);
    // Exactly ₹100 crore is still taken.
    aiSuggestedWrite(w.ctx, "add_transaction", { account_id: w.inr.id, amount: 1_000_000_000, direction: "in", why: "asked" });
    assert.equal(newest(w.db, w.inr.id).amount, 1_000_000_000_00);
  });
});
