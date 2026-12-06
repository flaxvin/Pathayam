/**
 * BUDGET-1 · A card in one budget paid from an account in another, with both
 * kept in foreign currencies that differ (a euro account paying a dollar card,
 * two rupee budgets). Each leg was priced at its own currency's rate for the
 * day, so the payer's budget recorded one rupee figure and the card's budget
 * another. The claim between the budgets carries the payer's figure and the
 * card's payment envelope moves by the card's, so the card's budget stopped
 * adding up by the difference from that month on.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, identityProblems, RAVI } from "../engine/identity.test-data.ts";
import { createAccount, createCard } from "./accounts.ts";
import { createTransaction, createTransfer } from "./transactions.ts";
import { recordFxRate } from "./assets.ts";
import { ensurePersonalBudget, HOUSEHOLD_BUDGET_ID } from "./budgets.ts";
import { createGroup, createCategory, startPersonalBudget } from "./budget.ts";

const actor = { memberId: RAVI, source: "ui" as const };

function household() {
  const db = freshHousehold();
  recordFxRate(db, { base: "USD", quote: "INR", rate: 84.1, asOf: "2026-11-01", source: "t" });
  recordFxRate(db, { base: "EUR", quote: "INR", rate: 91.3, asOf: "2026-11-01", source: "t" });
  const ravi = ensurePersonalBudget(db, RAVI, "Ravi").id;
  startPersonalBudget(db, actor, ravi);
  const group = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const travel = createCategory(db, actor, { groupId: group.id, name: "Travel" });
  const card = createAccount(db, actor, {
    name: "Fictional dollar card", kind: "credit", subtype: "credit-card", currency: "USD",
    openingBalance: 0, openingDate: "2026-11-01",
  });
  createCard(db, actor, { accountId: card.id, label: "Main", holderMemberId: RAVI });
  const euro = createAccount(db, actor, {
    name: "Fictional euro account", kind: "budget", subtype: "savings", currency: "EUR",
    openingBalance: 5_000_00, openingDate: "2026-11-01", budgetId: ravi, holderMemberId: RAVI,
  });
  return { db, ravi, travel, card, euro };
}

test("a euro account in one budget pays a dollar card in another: both budgets record one rupee figure", () => {
  const { db, travel, card, euro } = household();
  createTransaction(db, actor, { accountId: card.id, amount: -1_000_00, date: "2026-11-05", categoryId: travel.id });
  const [out, back] = createTransfer(db, actor, {
    fromAccountId: euro.id, toAccountId: card.id, fromAmount: 920_00, amount: 1_000_00, date: "2026-11-20",
  });
  assert.deepEqual(identityProblems(db, "2026-12"), []);
  // The banks' own figures are kept as typed.
  assert.equal(out.native_amount, -920_00);
  assert.equal(back.native_amount, 1_000_00);
  // One budget figure for both sides: the card's $1,000 at 84.1.
  assert.equal(back.amount, 84_100_00);
  assert.equal(out.amount, -84_100_00);
  assert.deepEqual(identityProblems(db, "2026-12"), []);
});

test("the same the other way: a dollar card in one budget sends money to a euro account in another", () => {
  const { db, card, euro } = household();
  const [out, back] = createTransfer(db, actor, {
    fromAccountId: card.id, toAccountId: euro.id, fromAmount: 1_000_00, amount: 920_00, date: "2026-11-20",
  });
  assert.deepEqual(identityProblems(db, "2026-12"), []);
  assert.equal(out.amount, -back.amount);
});
