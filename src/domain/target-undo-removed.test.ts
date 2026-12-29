/**
 * ENGINE-83 (weekly 30-12-2026) · Undoing a target change on an envelope that
 * has been removed since is refused with a sentence, not a server error.
 *
 * A card-EMI conversion logs "Set … EMI's target to ₹10,577.03 a month" for
 * the plan's envelope. Undoing the conversion removes the envelope, and the
 * target entry stayed in Activity with an Undo that wrote the old target onto
 * the missing envelope: FOREIGN KEY constraint failed, a 500.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryAll } from "../db/db.ts";
import { undoEvent, type Actor } from "../core/events.ts";
import { nowIST, todayIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { convertToEmi } from "./card-emi.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

test("the plan's target entry, after the conversion is undone: refused, nothing written", () => {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m-ravi", "ravi@example.com", "Ravi", nowIST());
  const card = createAccount(db, actor, {
    name: "ZZ Card", kind: "credit", subtype: "credit-card",
    institution: "ZZ Bank", openingDate: todayIST(), statementDay: 18, dueDay: 5,
  });
  const g = createGroup(db, actor, "Spending");
  const electronics = createCategory(db, actor, { groupId: g.id, name: "ZZ Electronics" });
  const charge = createTransaction(db, actor, {
    accountId: card.id, amount: -rupees(60_000), date: todayIST(), categoryId: electronics.id,
  });
  convertToEmi(db, actor, { transactionId: charge.id, tenureMonths: 6, annualRatePct: 15 });
  const events = queryAll<{ id: string; entity: string; action: string }>(
    db, `SELECT id, entity, action FROM events ORDER BY seq`,
  );
  const conversion = events.find((e) => e.action === "convert-to-emi")!;
  const targetChange = events.find((e) => e.entity === "target" && e.action === "update")!;
  assert.equal(undoEvent(db, conversion.id, actor).ok, true);

  const targets = () => queryAll(db, `SELECT * FROM targets`).length;
  const before = targets();
  for (const force of [false, true]) {
    let outcome: unknown;
    try { outcome = undoEvent(db, targetChange.id, actor, { force }); } catch (e) { outcome = e; }
    assert.ok(
      outcome instanceof Refusal || (outcome as { ok?: boolean }).ok === false,
      `expected a refusal, got ${String(outcome)}`,
    );
  }
  assert.equal(targets(), before);
});
