/**
 * CARDS-REG-2 · RBI's card Directions, para 23(3): the interest-free period is
 * suspended while any of a previous bill is outstanding. A card whose last
 * statement is unpaid past its due date says so, and so does one whose
 * envelope cannot clear it in time.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { todayIST, addDays } from "../core/dates.ts";
import { rupees, type Paise } from "../core/money.ts";
import { createAccount, recordCardStatement } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction, createTransfer } from "./transactions.ts";
import { householdBudgetId } from "./budgets.ts";
import { digestFor } from "./digest.ts";
import { interestFreeNote } from "./card-shortfall.ts";
import { freshHousehold, PRIYA } from "../engine/identity.test-data.ts";
import { renderCards, type CardDue } from "../web/pages/cards.ts";

const st = (amount: number, due: string) => ({ amount: rupees(amount), due });

describe("interestFreeNote", () => {
  test("past due and not paid in full: lost, with what is left and the purchase-date consequence", () => {
    const note = interestFreeNote(
      { statement: st(10_000, "2026-11-20"), paidSinceStatement: rupees(4_000), setAside: rupees(0) },
      "2026-11-21",
    );
    assert.equal(note?.kind, "lost");
    assert.match(note!.text, /₹6,000 of the statement due 20-11-2026 is still unpaid/);
    assert.match(note!.text, /may attract interest from the date of purchase/);
  });

  test("paid in full, on time or late, says nothing", () => {
    for (const today of ["2026-11-19", "2026-11-25"]) {
      assert.equal(interestFreeNote(
        { statement: st(10_000, "2026-11-20"), paidSinceStatement: rupees(10_000), setAside: 0 as Paise },
        today,
      ), null);
    }
  });

  test("on the due date itself it is not yet lost", () => {
    const note = interestFreeNote(
      { statement: st(10_000, "2026-11-20"), paidSinceStatement: 0 as Paise, setAside: rupees(10_000) },
      "2026-11-20",
    );
    assert.equal(note, null);
  });

  test("before the due date, an envelope short of what is left is at risk", () => {
    const note = interestFreeNote(
      { statement: st(10_000, "2026-11-20"), paidSinceStatement: rupees(2_000), setAside: rupees(5_000) },
      "2026-11-15",
    );
    assert.equal(note?.kind, "at-risk");
    assert.match(note!.text, /less than the ₹8,000 left on the statement due 20-11-2026/);
  });

  test("before the due date, an envelope holding the rest says nothing", () => {
    assert.equal(interestFreeNote(
      { statement: st(10_000, "2026-11-20"), paidSinceStatement: rupees(2_000), setAside: rupees(8_000) },
      "2026-11-15",
    ), null);
  });

  test("no statement, or a nil one, says nothing", () => {
    assert.equal(interestFreeNote({ statement: null, paidSinceStatement: 0 as Paise, setAside: 0 as Paise }, "2026-11-15"), null);
    assert.equal(interestFreeNote({ statement: st(0, "2026-11-20"), paidSinceStatement: 0 as Paise, setAside: 0 as Paise }, "2026-11-25"), null);
  });
});

describe("where it is shown", () => {
  test("the Cards page carries the note on the card", () => {
    const card: CardDue = {
      accountId: "c1", name: "Card", last4: null, owed: rupees(6_000), funded: 0 as Paise,
      unfunded: 0 as Paise, statement: { amount: rupees(10_000), date: "2026-10-28", due: "2026-11-20", minimum: null },
      daysToDue: -1, paidSinceStatement: rupees(4_000), paymentCategoryId: null,
      interestFree: { kind: "lost", text: "Plain words." },
    };
    const page = String(renderCards({ cards: [card], month: "2026-11" }));
    assert.match(page, /data-interest-free="lost"/);
    assert.match(page, /Plain words\./);
    assert.doesNotMatch(String(renderCards({ cards: [{ ...card, interestFree: null }], month: "2026-11" })), /data-interest-free/);
  });

  test("the digest names a card whose last statement is unpaid past its due date", () => {
    const db = freshHousehold();
    const priya: Actor = { memberId: PRIYA, source: "ui" };
    const today = todayIST();
    const household = householdBudgetId(db);
    const group = createGroup(db, priya, "Shared", "normal", household);
    const food = createCategory(db, priya, { groupId: group.id, name: "Food" });
    const bank = createAccount(db, priya, {
      name: "Joint", kind: "budget", subtype: "savings", budgetId: household,
      openingBalance: rupees(1_00_000), openingDate: addDays(today, -90),
    });
    const card = createAccount(db, priya, {
      name: "Zebra Card", kind: "credit", subtype: "credit-card", budgetId: household,
      openingBalance: 0 as Paise, openingDate: addDays(today, -90),
    });
    createTransaction(db, priya, {
      accountId: card.id, amount: -rupees(10_000), date: addDays(today, -40), categoryId: food.id,
    });
    recordCardStatement(db, priya, {
      accountId: card.id, statementDate: addDays(today, -30), dueDate: addDays(today, -10), amount: rupees(10_000),
    });
    createTransfer(db, priya, {
      fromAccountId: bank.id, toAccountId: card.id, amount: rupees(4_000), date: addDays(today, -12),
    });
    const items = digestFor(db, PRIYA, today).filter((i) => i.text.startsWith("Zebra Card:"));
    assert.equal(items.length, 1);
    assert.equal(items[0]!.kind, "card-due");
    assert.equal(items[0]!.urgent, true);
    assert.match(items[0]!.text, /₹6,000 of the statement due .* is still unpaid/);
  });
});
