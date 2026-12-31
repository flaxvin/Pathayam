/**
 * ENGINE-95 (top-down 31-12-2026) · Undoing an edit of a transaction that has
 * been removed since is refused with a sentence, not a server error.
 *
 * Undoing the entry that added a transaction ("Spent ₹100", with Undo anyway
 * once it has been edited) removes the row itself. The edit's own entry
 * stayed in Activity with an Undo. Where the edit had flattened a split, that
 * Undo wrote the ₹60 and ₹40 lines back under a transaction that no longer
 * exists: FOREIGN KEY constraint failed, a 500. Any other edit answered as
 * undone while restoring nothing. Found by the seeded undo-order fuzz.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryAll, queryOne } from "../db/db.ts";
import { undoEvent, type Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction, updateTransaction, UndoRefused } from "./transactions.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

for (const kind of ["a split flattened", "a memo changed"] as const) {
  test(`an edit (${kind}) of a transaction whose adding was undone since: refused, nothing written`, () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
      "m-ravi", "ravi@example.com", "Ravi", nowIST());
    const bank = createAccount(db, actor, {
      name: "ZZ current", kind: "budget", subtype: "savings", openingBalance: rupees(1_00_000), openingDate: "2026-12-01",
    });
    const g = createGroup(db, actor, "Spending");
    const food = createCategory(db, actor, { groupId: g.id, name: "ZZ Food" });
    const fuel = createCategory(db, actor, { groupId: g.id, name: "ZZ Fuel" });
    const spend = createTransaction(db, actor, {
      accountId: bank.id, amount: -rupees(100), date: "2026-12-05",
      splits: [{ categoryId: food.id, amount: -rupees(60) }, { categoryId: fuel.id, amount: -rupees(40) }],
    });
    updateTransaction(db, actor, spend.id, kind === "a split flattened" ? { categoryId: food.id } : { memo: "ZZ lunch" });
    const events = queryAll<{ id: string; action: string }>(
      db, `SELECT id, action FROM events WHERE entity = 'transaction' AND entity_id = ? ORDER BY seq`, spend.id,
    );
    const added = events.find((e) => e.action === "create")!;
    const edited = events.find((e) => e.action === "update")!;
    assert.equal(undoEvent(db, added.id, actor, { force: true }).ok, true);
    assert.equal(queryOne(db, `SELECT 1 FROM transactions WHERE id = ?`, spend.id), null, "the row is gone");

    for (const force of [false, true]) {
      let outcome: unknown;
      try { outcome = undoEvent(db, edited.id, actor, { force }); } catch (e) { outcome = e; }
      assert.ok(
        outcome instanceof Refusal || outcome instanceof UndoRefused || (outcome as { ok?: boolean }).ok === false,
        `expected a refusal, got ${outcome instanceof Error ? String(outcome) : JSON.stringify(outcome).slice(0, 120)}`,
      );
    }
    assert.equal(queryAll(db, `SELECT 1 FROM transaction_splits WHERE transaction_id = ?`, spend.id).length, 0);
  });
}
