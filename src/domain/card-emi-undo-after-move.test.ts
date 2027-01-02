/**
 * DEC-W23-12 (weekly 23-12-2026) · A conversion can be undone after its
 * envelope move was undone on its own. The undo moved the whole amount back
 * again, took the plan's envelope below nil, and was refused as "This loan
 * already has money assigned to its envelope" with nothing assigned.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { undoEvent, type Actor } from "../core/events.ts";
import { addDays, monthOf, todayIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { queryAll, queryOne } from "../db/db.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory, setAssigned } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { convertToEmi } from "./card-emi.ts";
import { accountBalances } from "../engine/repository.ts";
import { freshHousehold, identityProblems, RAVI } from "../engine/identity.test-data.ts";

const actor: Actor = { memberId: RAVI, source: "ui" };

function converted() {
  const db = freshHousehold();
  const today = todayIST();
  const card = createAccount(db, actor, {
    name: "Card", kind: "credit", subtype: "credit-card", institution: "HDFC",
    openingDate: addDays(today, -40), statementDay: 18, dueDay: 5,
  });
  const g = createGroup(db, actor, "Spending");
  const elec = createCategory(db, actor, { groupId: g.id, name: "Electronics" });
  setAssigned(db, actor, monthOf(today), elec.id, rupees(60_000));
  const charge = createTransaction(db, actor, {
    accountId: card.id, amount: -rupees(60_000), date: today, categoryId: elec.id, payeeName: "Croma",
  });
  const assignments = () => queryAll<{ category_id: string; month: string; amount: number }>(
    db, `SELECT category_id, month, amount FROM assignments WHERE amount <> 0 ORDER BY category_id, month`,
  ).map((r) => ({ ...r }));
  const before = assignments();
  convertToEmi(db, actor, { transactionId: charge.id, tenureMonths: 12, annualRatePct: 15 });
  return { db, card, before, assignments };
}

describe("DEC-W23-12 · undoing a conversion after its envelope move was undone", () => {
  test("moves back only what the plan's envelope still holds, and the conversion goes", () => {
    const { db, card, before, assignments } = converted();
    const move = queryAll<{ id: string }>(
      db, `SELECT id FROM events WHERE entity = 'assignment' AND action = 'move' ORDER BY seq`,
    );
    assert.ok(move.length > 0, "the conversion moved money to the plan's envelope");
    for (const m of move) {
      const r = undoEvent(db, m.id, actor, { force: true });
      assert.ok(r.ok || /already been undone/.test(r.reason ?? ""), r.reason);
    }
    const conversion = queryOne<{ id: string }>(db, `SELECT id FROM events WHERE entity = 'loan' AND action = 'convert-to-emi'`)!;
    const result = undoEvent(db, conversion.id, actor, { force: true });
    assert.equal(result.ok, true, result.reason);
    assert.equal(queryAll(db, `SELECT id FROM loans`).length, 0);
    assert.deepEqual(assignments(), before, "every envelope is assigned what it was before the conversion");
    assert.equal(accountBalances(db).get(card.id)?.working, -rupees(60_000), "the card owes the purchase again");
    assert.deepEqual(identityProblems(db, monthOf(todayIST())), []);
  });

  test("with the move untouched, the undo still moves all of it back", () => {
    const { db, before, assignments } = converted();
    const conversion = queryOne<{ id: string }>(db, `SELECT id FROM events WHERE entity = 'loan' AND action = 'convert-to-emi'`)!;
    assert.equal(undoEvent(db, conversion.id, actor, { force: true }).ok, true);
    assert.deepEqual(assignments(), before);
  });
});
