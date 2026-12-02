/**
 * FX-8 · A statement for an account in another currency is read in that
 * currency: its rows are the bank's figures, matched against the bank's
 * figures already entered, and converted once when they are approved.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, identityProblems, RAVI } from "../engine/identity.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { createTransaction, getTransaction } from "../domain/transactions.ts";
import { recordFxRate } from "../domain/assets.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { HOUSEHOLD_BUDGET_ID } from "../domain/budgets.ts";
import { Refusal } from "../core/refusal.ts";
import { queryOne } from "../db/db.ts";
import { parseStatement } from "./csv.ts";
import { ingest, listStaged, approveStaged, approveStagedAsTransfer } from "./pipeline.ts";

const actor = { memberId: RAVI, source: "ui" as const };

function household() {
  const db = freshHousehold();
  recordFxRate(db, { base: "USD", quote: "INR", rate: 84.12, asOf: "2026-11-01", source: "t" });
  recordFxRate(db, { base: "JPY", quote: "INR", rate: 0.55, asOf: "2026-11-01", source: "t" });
  const group = createGroup(db, actor, "Living", "normal", HOUSEHOLD_BUDGET_ID);
  const food = createCategory(db, actor, { groupId: group.id, name: "Food" });
  const bank = createAccount(db, actor, {
    name: "Fictional savings", kind: "budget", subtype: "savings", openingBalance: 1_00_000_00,
    openingDate: "2026-11-01",
  });
  const usd = createAccount(db, actor, {
    name: "Fictional US checking", kind: "budget", subtype: "savings", currency: "USD",
    openingBalance: 1_000_00, openingDate: "2026-11-01",
  });
  const jpy = createAccount(db, actor, {
    name: "Fictional yen wallet", kind: "budget", subtype: "savings", currency: "JPY",
    openingBalance: 0, openingDate: "2026-11-01",
  });
  return { db, food, bank, usd, jpy };
}

function importCsv(db: ReturnType<typeof freshHousehold>, accountId: string, csv: string) {
  const { result } = parseStatement(csv);
  return ingest(db, actor, {
    accountId, source: "csv", adapter: "csv", fileName: "fictional.csv",
    records: result.records, errors: result.errors, rowsRead: result.rowsRead,
  });
}

describe("FX-8 · importing into a foreign account", () => {
  test("a dollar statement is staged in cents and converted once on approval", () => {
    const { db, usd, food } = household();
    importCsv(db, usd.id, "Date,Narration,Amount\n15-11-2026,FICTIONAL DINER,-12.34");
    const [row] = listStaged(db);
    assert.equal(row!.amount, -12_34);
    const id = approveStaged(db, actor, row!.id, { categoryId: food.id });
    const t = getTransaction(db, id)!;
    assert.equal(t.native_amount, -12_34);
    assert.equal(t.fx_rate, 84.12);
    assert.equal(t.amount, -1_038_04);
    assert.deepEqual(identityProblems(db, "2026-11"), []);
  });

  test("a line already typed in is found by its bank figure", () => {
    const { db, usd, food } = household();
    createTransaction(db, actor, { accountId: usd.id, amount: -40_00, date: "2026-11-15", categoryId: food.id });
    importCsv(db, usd.id, "Date,Narration,Amount\n15-11-2026,FICTIONAL GROCER,-40.00");
    const staged = queryOne<{ duplicate_of_id: string | null }>(db,
      `SELECT duplicate_of_id FROM staged_transactions WHERE account_id = ?`, usd.id);
    assert.ok(staged?.duplicate_of_id, "the $40 already entered is offered as the match");
  });

  test("a yen statement is read in whole yen", () => {
    const { db, jpy } = household();
    importCsv(db, jpy.id, "Date,Narration,Amount\n15-11-2026,FICTIONAL RAMEN,-1500.00\n16-11-2026,FICTIONAL STAMP,-0.50");
    const amounts = listStaged(db).map((r) => r.amount).sort((a, b) => a - b);
    assert.deepEqual(amounts, [-1500, 0], "half a yen rounds to the even whole yen");
  });

  test("approving one side of a transfer between two currencies is refused", () => {
    const { db, usd, bank } = household();
    importCsv(db, usd.id, "Date,Narration,Amount\n15-11-2026,FICTIONAL WIRE OUT,-100.00");
    const [row] = listStaged(db);
    assert.throws(() => approveStagedAsTransfer(db, actor, row!.id, bank.id), (e: unknown) =>
      e instanceof Refusal && /different currencies \(USD and INR\)/.test(e.message));
  });
});
