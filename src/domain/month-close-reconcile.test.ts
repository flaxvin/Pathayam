/**
 * P-6 · November's close said "You spent ₹37,960 more than came in" and,
 * below, "Money you actually saved ₹39,940". Neither figure was wrong: the
 * first is this budget's income against this budget's spending (including
 * household spending a member paid from their own account), the second the
 * change in every shared account's cash plus what was invested. The page now
 * says how much they differ and why, and the parts add up to the gap.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, type DB } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees, type Paise } from "../core/money.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction, createTransfer } from "./transactions.ts";
import { ensurePersonalBudget } from "./budgets.ts";
import { snapshotNetWorth } from "./networth.ts";
import { monthCloseView } from "./month-close.ts";
import { reconcileSaved } from "../web/pages/month-close.ts";

const RAVI = "m-ravi";
const actor: Actor = { memberId: RAVI, source: "ui" };

function household(): DB {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    RAVI, "ravi@example.com", "Ravi", nowIST());
  const bank = createAccount(db, actor, {
    name: "HDFC Savings", kind: "budget", subtype: "savings",
    openingDate: "2026-10-01", openingBalance: rupees(1_00_000),
  }).id;
  const card = createAccount(db, actor, {
    name: "Card", kind: "credit", subtype: "credit-card",
    openingDate: "2026-10-01", openingBalance: -rupees(20_000) as Paise,
  }).id;
  const own = ensurePersonalBudget(db, RAVI, "Ravi's own");
  const ravisBank = createAccount(db, actor, {
    name: "Ravi's Axis", kind: "budget", subtype: "savings", budgetId: own.id,
    openingDate: "2026-10-01", openingBalance: rupees(50_000),
  }).id;
  const group = createGroup(db, actor, "Bills");
  const rent = createCategory(db, actor, { groupId: group.id, name: "Rent" }).id;
  const food = createCategory(db, actor, { groupId: group.id, name: "Groceries" }).id;
  snapshotNetWorth(db, actor, "2026-10-31");

  createTransaction(db, actor, { accountId: bank, amount: rupees(60_000), date: "2026-11-01" });
  createTransaction(db, actor, { accountId: bank, amount: rupees(-30_000), date: "2026-11-03", categoryId: food });
  // Ravi pays the household's rent from his own account: household spending,
  // none of the household's money.
  createTransaction(db, actor, { accountId: ravisBank, amount: rupees(-40_000), date: "2026-11-05", categoryId: rent });
  // His salary goes to his own account: not the household's income.
  createTransaction(db, actor, { accountId: ravisBank, amount: rupees(45_000), date: "2026-11-01" });
  // Paying ₹15,000 of the card down.
  createTransfer(db, actor, { fromAccountId: bank, toAccountId: card, amount: rupees(15_000), date: "2026-11-10" });
  snapshotNetWorth(db, actor, "2026-11-30");
  return db;
}

test("the close says why spent-more-than-came-in and money saved differ, and the parts add up", () => {
  const db = household();
  const view = monthCloseView(db, "2026-11", "2026-12-04");
  // This budget: ₹60,000 in; ₹30,000 groceries + ₹40,000 rent out.
  assert.equal(view.outcome.net, -rupees(10_000));
  assert.equal(view.outcome.paidFromOutside, rupees(40_000));
  // Shared cash: HDFC −₹(30,000 + 15,000) + 60,000 = +15,000; Axis +5,000.
  const saved = view.netWorth!.moneySaved;
  assert.equal(saved, rupees(20_000));
  assert.equal(view.netWorth!.cardsRepaid, rupees(15_000));

  const line = String(reconcileSaved(view)).replace(/\s+/g, " ");
  assert.match(line, /\(−₹10,000\)/);
  assert.match(line, /so it is ₹30,000 more/);
  assert.match(line, /₹40,000 of this budget's spending was paid from accounts outside it/);
  assert.match(line, /₹15,000 went to paying card balances down/);
  // 40,000 − 15,000 + 5,000 = 30,000: the rest is Ravi's own account.
  assert.match(line, /₹5,000 is money that reached shared accounts outside this budget/);
  db.close();
});

test("nothing to reconcile, no line", () => {
  const db = household();
  const view = monthCloseView(db, "2026-11", "2026-12-04");
  const same = { ...view, netWorth: { ...view.netWorth!, moneySaved: view.outcome.net,
    parts: view.netWorth!.parts.map((p) => p.key === "saved" ? { ...p, value: view.outcome.net } : p) } };
  assert.equal(String(reconcileSaved(same)).trim(), "");
  db.close();
});
