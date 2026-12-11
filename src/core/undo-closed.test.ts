/**
 * UNDO-40 (11-12-2026) · One guard in undoEvent: an undo that would move money
 * on an account closed since is refused, whichever handler does it.
 *
 * The transaction, loan and family-arrangement handlers each refused this on
 * their own (WEALTH-30/31). Others did not: converting a ₹60,000 card purchase
 * to EMI, closing the card, then undoing the conversion took the card's credit
 * back — a closed card, out of net worth, owing ₹60,000 that showed nowhere.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne } from "../db/db.ts";
import { nowIST } from "./dates.ts";
import { rupees, type Paise } from "./money.ts";
import { queryEvents, undoEvent, UndoRefused, type Actor } from "./events.ts";
import { UndoRefused as ReExported } from "../domain/transactions.ts";
import { createAccount, closeAccount, reopenAccount } from "../domain/accounts.ts";
import { createTransaction } from "../domain/transactions.ts";
import { convertToEmi } from "../domain/card-emi.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "m@example.com", "Ravi", nowIST());
  const card = createAccount(db, actor, {
    name: "Imaginary Card", kind: "credit", subtype: "credit-card", openingDate: "2026-01-01",
  }).id;
  const phone = createTransaction(db, actor, {
    accountId: card, amount: -rupees(60_000) as Paise, date: "2026-11-10", payeeName: "Phone shop", cleared: true,
  });
  const plan = convertToEmi(db, actor, { transactionId: phone.id, tenureMonths: 6, annualRatePct: 15 });
  const conversion = queryEvents(db, { entity: "loan", entityId: plan.loan.id })
    .find((e) => e.action === "convert-to-emi")!;
  const balance = () => queryOne<{ b: number }>(
    db, `SELECT COALESCE(SUM(amount),0) AS b FROM transactions WHERE account_id = ? AND deleted_at IS NULL`, card,
  )!.b;
  return { db, card, conversion, balance };
}

describe("UNDO-40 · undo does not move money on a closed account", () => {
  test("undoing an EMI conversion after the card was closed is refused, and nothing moves", () => {
    const { db, card, conversion, balance } = setup();
    assert.equal(balance(), 0, "the conversion cleared the card");
    closeAccount(db, actor, card);
    assert.throws(
      () => undoEvent(db, conversion.id, actor),
      (err: unknown) => err instanceof UndoRefused && /Imaginary Card, which has been closed since/.test(err.message),
    );
    assert.equal(balance(), 0);
    db.close();
  });

  test("once the card is reopened, the same undo goes through", () => {
    const { db, card, conversion, balance } = setup();
    closeAccount(db, actor, card);
    reopenAccount(db, actor, card);
    assert.equal(undoEvent(db, conversion.id, actor).ok, true);
    assert.equal(balance(), -rupees(60_000));
    db.close();
  });

  test("undoing the close itself still works", () => {
    const { db, card } = setup();
    closeAccount(db, actor, card);
    const close = queryEvents(db, { entity: "account", entityId: card }).find((e) => e.action === "close")!;
    assert.equal(undoEvent(db, close.id, actor).ok, true);
    db.close();
  });

  test("the class the routes catch is the same one", () => {
    assert.equal(ReExported, UndoRefused);
  });
});
