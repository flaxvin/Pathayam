/**
 * UI-10 · Before a statement is recorded, a card with a billing cycle splits
 * what it owes: what was spent up to the last statement date is due on the
 * coming due date; what was spent since goes on the next statement.
 *
 * Weekly UI pass 03-12-2026: a card added that day with statement day 15 and
 * due day 5 read "₹15,450 · Due in 2 days", though ₹3,450 of it was spent that
 * morning, in the cycle closing 15-12 and due 05-01. Every figure is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember } from "./harness.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { rupees, type Paise } from "../core/money.ts";
import { cycleSplit } from "./screen-data.ts";
import { renderCards, type CardDue } from "./pages/cards.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };

function card() {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const id = createAccount(db, actor, {
    name: "Fictional Card", kind: "credit", subtype: "credit-card",
    openingDate: "2026-11-01", openingBalance: -rupees(12_000), statementDay: 15, dueDay: 5,
  }).id;
  createTransaction(db, actor, { accountId: id, amount: -rupees(3_450), date: "2026-12-03" });
  return { db, id };
}

describe("UI-10 · a card's dues by its billing cycle", () => {
  test("today's spend belongs to the statement of 15-12, due 05-01", () => {
    const { db, id } = card();
    const s = cycleSplit(db, id, rupees(15_450) as Paise, 15, 5, "2026-12-03")!;
    assert.deepEqual({ ...s }, {
      billed: rupees(12_000), billedDue: "2026-12-05", lastClose: "2026-11-15",
      next: rupees(3_450), nextCloses: "2026-12-15", nextDue: "2027-01-05",
    });
  });

  test("once the billed part's due date has passed, no split is guessed", () => {
    const { db, id } = card();
    assert.equal(cycleSplit(db, id, rupees(15_450) as Paise, 15, 5, "2026-12-10"), null);
  });

  test("the Cards screen says what is due now and what is next", () => {
    const { db, id } = card();
    const byCycle = cycleSplit(db, id, rupees(15_450) as Paise, 15, 5, "2026-12-03")!;
    const c: CardDue = {
      accountId: id, name: "Fictional Card", last4: null, owed: rupees(15_450) as Paise,
      funded: 0 as Paise, unfunded: 0 as Paise, statement: null, dueByDay: byCycle.billedDue,
      byCycle, daysToDue: 2, paidSinceStatement: 0 as Paise, paymentCategoryId: null,
    };
    const page = String(renderCards({ cards: [c], month: "2026-12" })).replace(/\s+/g, " ");
    assert.match(page, /₹12,000, spent up to 15-11-2026, is due 05-12-2026; ₹3,450 spent since goes on the statement of 15-12-2026, due 05-01-2027\./);
  });
});
