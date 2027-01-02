/**
 * DEC-W23-11 (weekly 23-12-2026) · The loan account's side of a draw is not
 * deleted, undone or edited on its own: the account then read nil (or any
 * figure) against an outstanding of the full draw. The bank side may still be
 * deleted (ENG-22/23), and the draw's own undo takes both.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne } from "../db/db.ts";
import { undoEvent, type Actor } from "../core/events.ts";
import { nowIST, todayIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import { deleteTransaction, updateTransaction, getTransaction } from "./transactions.ts";
import { accountBalances } from "../engine/repository.ts";
import { createLoan, outstandingPrincipal } from "./loans.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

function drawnLoan() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m-ravi", "ravi@example.com", "Ravi", nowIST());
  const bank = createAccount(db, actor, {
    name: "ZZ current", kind: "budget", subtype: "savings", openingBalance: rupees(10_000), openingDate: todayIST(),
  });
  const loan = createLoan(db, actor, {
    lender: "ZZ Bank", loanType: "personal", sanctioned: rupees(2_00_000), sanctionDate: todayIST(),
    interestModel: "reducing", annualRatePct: 12, tenureMonths: 24,
    repaymentAccountId: bank.id, disbursementDestination: "budget-account", disbursementAccountId: bank.id,
  });
  const leg = queryOne<{ id: string }>(db, `SELECT id FROM transactions WHERE account_id = ? AND amount < 0`, loan.account_id)!;
  const cash = queryOne<{ id: string }>(db, `SELECT id FROM transactions WHERE account_id = ? AND amount = ?`, bank.id, rupees(2_00_000))!;
  const balance = (id: string) => accountBalances(db).get(id)?.working ?? 0;
  return { db, bank, loan, leg: leg.id, cash: cash.id, balance };
}

describe("DEC-W23-11 · the loan account's side of a draw", () => {
  test("deleting it alone is refused, with the loan's page", () => {
    const { db, loan, leg, balance } = drawnLoan();
    assert.throws(
      () => deleteTransaction(db, actor, leg),
      (e: unknown) => e instanceof Refusal && /loan account's side of a draw on "ZZ Bank"/.test(e.message) &&
        e.link?.href === `/loans/${loan.id}`,
    );
    assert.equal(-balance(loan.account_id), outstandingPrincipal(db, loan.id));
  });

  test("changing its amount is refused; its memo still edits", () => {
    const { db, loan, leg, balance } = drawnLoan();
    assert.throws(() => updateTransaction(db, actor, leg, { amount: -rupees(1) }), Refusal);
    updateTransaction(db, actor, leg, { memo: "first tranche" });
    assert.equal(getTransaction(db, leg)!.memo, "first tranche");
    assert.equal(-balance(loan.account_id), rupees(2_00_000));
  });

  test("undoing its own entry in Activity is refused; the bank side still deletes; the draw's undo takes the leg", () => {
    const { db, loan, leg, cash, balance } = drawnLoan();
    const own = queryOne<{ id: string }>(
      db, `SELECT id FROM events WHERE entity = 'transaction' AND action = 'create' AND entity_id = ?`, leg,
    )!;
    let refused = "";
    try { const r = undoEvent(db, own.id, actor, { force: true }); refused = r.ok ? "" : r.reason ?? "refused"; }
    catch (e) { refused = (e as Error).message; }
    assert.match(refused, /loan account's side of a draw/);
    assert.ok(getTransaction(db, leg));

    deleteTransaction(db, actor, cash);
    assert.equal(-balance(loan.account_id), rupees(2_00_000));

    const draw = queryOne<{ id: string }>(db, `SELECT id FROM events WHERE entity = 'loan' AND action = 'disburse'`)!;
    assert.equal(undoEvent(db, draw.id, actor, { force: true }).ok, true);
    assert.equal(getTransaction(db, leg), null);
    assert.equal(balance(loan.account_id), 0);
  });
});
