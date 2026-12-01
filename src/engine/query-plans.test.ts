/**
 * PERF-1, PERF-2 · The queries every page runs read an index, not the ledger.
 *
 * Measured on a synthetic household of 55,000 transactions, the nav's review
 * badge alone cost ~250 ms on every page, and an Overview ~1.5 s. Three
 * statements were most of it, and none of them got slower in a way a small
 * test household would notice — they got slower with the ledger:
 *
 * - The claim raised by paying another budget's card (whole history, eight
 *   times per Overview) and the payments made to each card since it was added
 *   (every page) walked the date index and looked up every transaction to find
 *   the few that are transfers. They now read the transfer index.
 * - What a transaction "spent" asked loan_payments, and the spending average
 *   asked lots, about every row with a correlated subquery; neither table has
 *   an index on transaction_id, so each row was a full scan of the table.
 *
 * Plans depend on the schema, not on the rows, so an empty database shows them.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, type DB } from "../db/db.ts";
import { householdBudgetId } from "../domain/budgets.ts";
import { cardPaymentsSinceOpening } from "../domain/card-shortfall.ts";
import { loadEngineInput } from "./repository.ts";

interface PlanRow { id: number; parent: number; detail: string }

/** Every SQL text prepared while `fn` runs. */
function statementsRunBy(db: DB, fn: () => void): string[] {
  const seen: string[] = [];
  const prepare = db.prepare.bind(db);
  (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
    seen.push(sql);
    return prepare(sql);
  };
  try {
    fn();
  } finally {
    (db as unknown as { prepare: unknown }).prepare = prepare;
  }
  return seen;
}

function plan(db: DB, sql: string): PlanRow[] {
  const params = (sql.match(/\?/g) ?? []).map(() => "2026-01-01");
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as unknown as PlanRow[];
}

function fresh(): DB {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  return db;
}

test("PERF-1 · the cross-budget card claim reads the transfer index", () => {
  const db = fresh();
  const sqls = statementsRunBy(db, () => {
    loadEngineInput(db, { through: "2026-06", budgetId: householdBudgetId(db) });
  }).filter((s) => s.includes("card.budget_id AS card_budget"));
  assert.equal(sqls.length, 1, "the claim query ran once");
  const details = plan(db, sqls[0]!).map((r) => r.detail);
  assert.ok(
    details.some((d) => /^SEARCH t USING (COVERING )?INDEX idx_tx_transfer\b/.test(d)),
    details.join("\n"),
  );
});

test("PERF-1 · card payments since opening read the transfer index", () => {
  const db = fresh();
  const sqls = statementsRunBy(db, () => { cardPaymentsSinceOpening(db, "2026-06-30"); });
  assert.equal(sqls.length, 1);
  const details = plan(db, sqls[0]!).map((r) => r.detail);
  assert.ok(
    details.some((d) => /^SEARCH t USING (COVERING )?INDEX idx_tx_transfer\b/.test(d)),
    details.join("\n"),
  );
});
