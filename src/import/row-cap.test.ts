/**
 * IMPORT-2 · One import has a row limit.
 *
 * POST /import had no limit but the 12 MB body cap. A 98,120-row CSV held the
 * server for about 9 s and left a Review page of 257 MB for every member (on
 * the demo, every visitor). `ingest()` is the one place every importer stages
 * rows through, so the limit is checked there, before anything is written.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { queryOne } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import type { RawRecord } from "./csv.ts";
import {
  ingest, ImportTooLarge, importRowLimit, IMPORT_ROW_LIMIT, DEMO_IMPORT_ROW_LIMIT,
} from "./pipeline.ts";
import { importBudgetApp } from "./budget-app-import.ts";
import { parseBudgetApp } from "./budget-apps.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = freshDb();
  seedMember(db);
  const bank = createAccount(db, actor, {
    name: "HDFC", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
  }).id;
  return { db, bank };
}

function records(n: number): RawRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    rowNumber: i + 2, date: "2026-09-08", amount: -(100 + i),
    narration: `SHOP ${i}`, reference: null,
    raw: { date: "08/09/2026", amount: String(1 + i), narration: `SHOP ${i}` },
  }));
}

const count = (db: ReturnType<typeof setup>["db"], table: string) =>
  queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n;

test("the limits are 20,000 rows, and 2,000 on the demo", () => {
  assert.equal(IMPORT_ROW_LIMIT, 20_000);
  assert.equal(DEMO_IMPORT_ROW_LIMIT, 2_000);
  assert.equal(importRowLimit({ demoMode: false }), 20_000);
  assert.equal(importRowLimit({ demoMode: true }), 2_000);
});

test("a file over the limit is refused before anything is staged", () => {
  const { db, bank } = setup();
  assert.throws(
    () => ingest(db, actor, {
      accountId: bank, source: "csv", adapter: "csv", fileName: "big.csv",
      records: records(11), maxRows: 10,
    }),
    (err: unknown) => {
      assert.ok(err instanceof ImportTooLarge);
      assert.match((err as Error).message, /11 rows/);
      assert.match((err as Error).message, /at most 10 rows/);
      assert.match((err as Error).message, /date range/);
      return true;
    },
  );
  assert.equal(count(db, "import_batches"), 0);
  assert.equal(count(db, "staged_transactions"), 0);
});

test("unreadable rows count toward the limit too", () => {
  const { db, bank } = setup();
  assert.throws(() => ingest(db, actor, {
    accountId: bank, source: "csv", adapter: "csv",
    records: records(5),
    errors: Array.from({ length: 6 }, (_, i) => ({ rowNumber: i, cells: ["x"], reason: "bad" })),
    maxRows: 10,
  }), ImportTooLarge);
  assert.equal(count(db, "import_batches"), 0);
});

test("a file at the limit imports", () => {
  const { db, bank } = setup();
  const outcome = ingest(db, actor, {
    accountId: bank, source: "csv", adapter: "csv", records: records(10), maxRows: 10,
  });
  assert.equal(outcome.staged, 10);
});

test("with no limit given, ingest still applies the self-hosted one", () => {
  const { db, bank } = setup();
  assert.throws(() => ingest(db, actor, {
    accountId: bank, source: "csv", adapter: "csv", records: records(IMPORT_ROW_LIMIT + 1),
  }), ImportTooLarge);
  assert.equal(count(db, "import_batches"), 0);
});

test("a budget app's export is limited over the whole file, not per account", () => {
  const { db, bank } = setup();
  const card = createAccount(db, actor, {
    name: "Card", kind: "credit", subtype: "credit-card", openingDate: "2026-01-01",
  }).id;
  const header =
    '"Account","Flag","Date","Payee","Category Group/Category","Category Group","Category","Memo","Outflow","Inflow","Cleared"';
  const line = (account: string, i: number) =>
    `"${account}","","14/09/2026","Shop ${i}","","","","","₹${10 + i}.00","₹0.00","Cleared"`;
  // Six rows in each of two accounts: neither alone is over 10, the file is.
  const csv = [header, ...Array.from({ length: 6 }, (_, i) => line("A", i)),
    ...Array.from({ length: 6 }, (_, i) => line("B", i))].join("\n");
  const parse = parseBudgetApp(csv)!;
  assert.ok(parse);
  assert.throws(() => importBudgetApp(db, actor, {
    parse, accounts: new Map([["A", bank], ["B", card]]), viewerMemberId: "m",
    fileName: "ynab.csv", maxRows: 10,
  }), ImportTooLarge);
  assert.equal(count(db, "import_batches"), 0);
});
