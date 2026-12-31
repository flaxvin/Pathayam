/**
 * ENGINE-94 (top-down 31-12-2026) · Undoing a move of money on an envelope
 * that has been removed since is refused with a sentence, not a server error.
 *
 * A card-EMI plan's envelope is removed when the conversion is undone. A move
 * made by hand out of that envelope while it existed ("Moved ₹5,000 from ZZ
 * Card EMI to ZZ Electronics") stays in Activity, and its Undo wrote the old
 * figure back onto the missing envelope: FOREIGN KEY constraint failed, a
 * 500, from either half of the move. ENGINE-83 held the plan's target entry;
 * this is the move beside it. Found by the seeded undo-order fuzz.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryAll } from "../db/db.ts";
import { undoEvent, type Actor } from "../core/events.ts";
import { nowIST, todayIST, monthOf } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory, setAssigned, moveMoney } from "./budget.ts";
import { paymentCategoryForLoan } from "./loans.ts";
import { createTransaction } from "./transactions.ts";
import { convertToEmi } from "./card-emi.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

test("the conversion's envelope move, after the conversion is undone: refused, nothing written", () => {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m-ravi", "ravi@example.com", "Ravi", nowIST());
  createAccount(db, actor, {
    name: "ZZ current", kind: "budget", subtype: "savings", openingBalance: rupees(2_00_000), openingDate: todayIST(),
  });
  const card = createAccount(db, actor, {
    name: "ZZ Card", kind: "credit", subtype: "credit-card",
    institution: "ZZ Bank", openingDate: todayIST(), statementDay: 18, dueDay: 5,
  });
  const g = createGroup(db, actor, "Spending");
  const electronics = createCategory(db, actor, { groupId: g.id, name: "ZZ Electronics" });
  setAssigned(db, actor, monthOf(todayIST()), electronics.id, rupees(60_000));
  const charge = createTransaction(db, actor, {
    accountId: card.id, amount: -rupees(60_000), date: todayIST(), categoryId: electronics.id,
  });
  const plan = convertToEmi(db, actor, { transactionId: charge.id, tenureMonths: 6, annualRatePct: 15 }).loan;
  const envelope = paymentCategoryForLoan(db, plan.id)!.id;
  const month = monthOf(todayIST());
  // ₹5,000 borrowed from the plan's envelope for a week, then put back.
  moveMoney(db, actor, { month, fromCategoryId: envelope, toCategoryId: electronics.id, amount: rupees(5_000) });
  moveMoney(db, actor, { month, fromCategoryId: electronics.id, toCategoryId: envelope, amount: rupees(5_000) });
  const events = queryAll<{ id: string; entity: string; action: string }>(
    db, `SELECT id, entity, action FROM events ORDER BY seq`,
  );
  const conversion = events.find((e) => e.action === "convert-to-emi")!;
  const moves = events.filter((e) => e.entity === "assignment" && (e.action === "move" || e.action === "move-out"));
  assert.equal(moves.length, 6, "the conversion's move and the two by hand, each logged on both envelopes");
  assert.equal(undoEvent(db, conversion.id, actor).ok, true);

  const assignments = () => JSON.stringify(queryAll(db, `SELECT * FROM assignments ORDER BY month, category_id`));
  const before = assignments();
  for (const move of moves) {
    for (const force of [false, true]) {
      let outcome: unknown;
      try { outcome = undoEvent(db, move.id, actor, { force }); } catch (e) { outcome = e; }
      assert.ok(
        !(outcome instanceof Error) || outcome instanceof Refusal,
        `undoing a ${move.action} failed with ${String(outcome)}`,
      );
    }
  }
  assert.equal(assignments(), before);
});
