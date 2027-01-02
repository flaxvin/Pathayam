/**
 * DEC-T31-13 (top-down 31-12-2026) · A reconciliation adjustment on a card is
 * not converted to an EMI plan. Converted, undoing the reconciliation deleted
 * the "charge" from under the plan: the card ₹60,000 in credit, the plan
 * owing ₹60,000.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne, queryAll } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST, todayIST, monthOf, addDays } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory, setAssigned } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { convertToEmi } from "./card-emi.ts";
import { reconcile } from "./reconciliation.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

function base() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`, "m-ravi", "ravi@example.com", "Ravi", nowIST());
  const card = createAccount(db, actor, {
    name: "ZZ Card", kind: "credit", subtype: "credit-card", institution: "ZZ Bank",
    openingDate: addDays(todayIST(), -60), statementDay: 18, dueDay: 5,
  });
  const g = createGroup(db, actor, "Spending");
  const el = createCategory(db, actor, { groupId: g.id, name: "ZZ Insurance" });
  setAssigned(db, actor, monthOf(todayIST()), el.id, rupees(60_000));
  return { db, card, el };
}

describe("DEC-T31-13 · a reconciliation adjustment is not converted to EMI", () => {
  test("refused, and nothing is made", () => {
    const { db, card, el } = base();
    reconcile(db, actor, {
      accountId: card.id, bankBalance: -rupees(60_000), asOf: todayIST(), allowAdjustment: true, adjustmentCategoryId: el.id,
    });
    const adjustment = queryOne<{ id: string }>(db, `SELECT id FROM transactions WHERE account_id = ? AND amount < 0`, card.id)!;
    assert.throws(
      () => convertToEmi(db, actor, { transactionId: adjustment.id, tenureMonths: 6, annualRatePct: 15 }),
      (e: unknown) => e instanceof Refusal && /reconciliation adjustment, not a purchase/.test(e.message),
    );
    assert.equal(queryAll(db, `SELECT id FROM loans`).length, 0);
    assert.equal(queryAll(db, `SELECT id FROM transactions WHERE account_id = ?`, card.id).length, 1);
  });

  test("a purchase on the same card still converts", () => {
    const { db, card, el } = base();
    const charge = createTransaction(db, actor, {
      accountId: card.id, amount: -rupees(60_000), date: todayIST(), categoryId: el.id, payeeName: "ZZ Shop",
    });
    const plan = convertToEmi(db, actor, { transactionId: charge.id, tenureMonths: 6, annualRatePct: 15 }).loan;
    assert.equal(plan.sanctioned, rupees(60_000));
  });
});
