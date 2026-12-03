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
import { loadEngineInput, averageDailySpend } from "./repository.ts";
import { incomeAndSpending } from "../domain/reports.ts";
import { monthCloseView } from "../domain/month-close.ts";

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

/** A full scan of `table` (by alias) nested inside a correlated subquery. */
function scansPerRow(rows: PlanRow[], alias: string): boolean {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return rows.some((r) => {
    if (!new RegExp(`^SCAN ${alias}\\b`).test(r.detail)) return false;
    for (let p = byId.get(r.parent); p; p = byId.get(p.parent)) {
      if (p.detail.startsWith("CORRELATED")) return true;
    }
    return false;
  });
}

/** A list subquery (built once per statement) that scans `alias`. */
function guardedByList(rows: PlanRow[], alias: string): boolean {
  const lists = new Set(rows.filter((r) => r.detail.startsWith("LIST SUBQUERY")).map((r) => r.id));
  return rows.some((r) => lists.has(r.parent) && new RegExp(`^SCAN ${alias}\\b`).test(r.detail));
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

test("PERF-2 · the spending average never scans lots or loan payments once per row", () => {
  const db = fresh();
  const sqls = statementsRunBy(db, () => { averageDailySpend(db, "2026-06-30"); });
  assert.ok(sqls.length >= 1);
  for (const sql of sqls) {
    const rows = plan(db, sql);
    const text = rows.map((r) => r.detail).join("\n");
    assert.equal(scansPerRow(rows, "l"), false, text);
    // The instalment sum is still correlated, but only reached for a row the
    // list (built once) says is a converted instalment.
    if (scansPerRow(rows, "lp")) assert.ok(guardedByList(rows, "lp"), text);
  }
});

test("ENGINE-2..4 · Reports' and the close's spending never scan lots, loan payments or splits once per row", () => {
  const db = fresh();
  const sqls = statementsRunBy(db, () => {
    incomeAndSpending(db, "2026-01-01", "2026-06-30");
    monthCloseView(db, "2026-06", "2026-07-15");
  });
  assert.ok(sqls.length >= 2);
  for (const sql of sqls) {
    const rows = plan(db, sql);
    const text = rows.map((r) => r.detail).join("\n");
    assert.equal(scansPerRow(rows, "l"), false, text);
    assert.equal(scansPerRow(rows, "s"), false, text);
    if (scansPerRow(rows, "lp")) assert.ok(guardedByList(rows, "lp"), text);
  }
});

test("P-B (0078) · an instalment and a lot are found by their transaction through an index", () => {
  const db = fresh();
  const sqls = statementsRunBy(db, () => { averageDailySpend(db, "2026-06-30"); });
  for (const sql of sqls) {
    const rows = plan(db, sql);
    const text = rows.map((r) => r.detail).join("\n");
    // Not even behind the list: the instalment sum searches the new index.
    assert.equal(scansPerRow(rows, "lp"), false, text);
  }
  const lookups = [
    "SELECT SUM(principal) FROM loan_payments WHERE transaction_id = ?",
    "SELECT 1 FROM lots WHERE transaction_id = ?",
  ];
  for (const sql of lookups) {
    const details = plan(db, sql).map((r) => r.detail).join("\n");
    assert.match(details, /USING (COVERING )?INDEX idx_(loan_payments|lots)_transaction\b/, details);
  }
});
