/**
 * td 31-12 · A number two payments share is not the bank's reference.
 *
 * The strong dedupe tier joins two rows of one account with the same amount
 * and the same "reference" within five days, without asking. The reference
 * read out of a narration is its longest digit run, which is as often a
 * phone, FASTag, consumer or policy number as the bank's own id. A second
 * ₹500 "FASTAG RECHARGE 9876543210" three days after the first was folded
 * into it: not staged, not in the ledger, counted only as "1 possible
 * duplicate". Two statements, or two alerts, date one event alike; dated
 * apart they are two events and are asked about. An alert and its statement
 * line, which the bank does date days apart, still join.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { queryOne } from "../db/db.ts";
import { parseStatement } from "./csv.ts";
import { ingest, listStaged, approveStaged, undoBatch } from "./pipeline.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";

const actor: Actor = { memberId: RAVI, source: "ui" };

function household() {
  const db = freshHousehold();
  const account = createAccount(db, actor, {
    name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
  }).id;
  const cat = createCategory(db, actor, { groupId: createGroup(db, actor, "ZZ G").id, name: "ZZ E" }).id;
  const imp = (csv: string, source: "csv" | "pdf" | "email" = "csv") => {
    const { result } = parseStatement(csv);
    return ingest(db, actor, {
      accountId: account, source, adapter: source, fileName: "zz.csv",
      records: result.records, errors: result.errors, rowsRead: result.rowsRead,
    });
  };
  const approveAll = () => {
    for (const r of listStaged(db)) approveStaged(db, actor, r.id, { categoryId: cat });
  };
  const inLedger = () =>
    queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL`)!.n;
  return { db, imp, approveAll, inLedger };
}

const FIRST = "Date,Narration,Amount\n26-12-2026,FASTAG RECHARGE 9876543210,-500.00";
const SECOND = "Date,Narration,Amount\n29-12-2026,FASTAG RECHARGE 9876543210,-500.00";

describe("td 31-12 · two payments that share a number", () => {
  test("a second payment days later, the first approved, waits in Review", () => {
    const { db, imp, approveAll, inLedger } = household();
    imp(FIRST);
    approveAll();
    const next = imp(SECOND);
    assert.equal(next.staged, 1, "the second recharge is staged, not folded into the first");
    const row = listStaged(db)[0]!;
    assert.equal(row.date, "2026-12-29");
    assert.equal(row.duplicate_tier, "strong");
    assert.match(row.duplicate_reason ?? "", /3 days apart/);
    assert.equal(inLedger(), 1);
  });

  test("a second payment days later, the first still in Review, is staged too", () => {
    const { db, imp } = household();
    imp(FIRST);
    assert.equal(imp(SECOND).staged, 1);
    assert.equal(listStaged(db).length, 2);
  });

  test("across the year end, and for two alerts", () => {
    const { db, imp, approveAll } = household();
    imp("Date,Narration,Amount\n30-12-2026,FASTAG RECHARGE 9876543210,-500.00", "email");
    approveAll();
    assert.equal(imp("Date,Narration,Amount\n02-01-2027,FASTAG RECHARGE 9876543210,-500.00", "email").staged, 1);
    assert.equal(listStaged(db)[0]!.date, "2027-01-02");
  });

  test("the same row from a CSV and then a PDF of one statement is still one", () => {
    const { imp, approveAll, inLedger } = household();
    imp(FIRST);
    approveAll();
    // Another wording, so not the exact row: same day, same number.
    const again = imp("Date,Narration,Amount\n26-12-2026,FASTAG RECHARGE/9876543210/NETC,-500.00", "pdf");
    assert.equal(again.staged, 0);
    assert.equal(inLedger(), 1);
  });

  test("an alert and its statement line days apart still join unasked", () => {
    const { imp, approveAll, inLedger } = household();
    imp(FIRST, "email");
    approveAll();
    assert.equal(imp("Date,Narration,Amount\n28-12-2026,FASTAG RECHARGE/9876543210/NETC,-500.00", "pdf").staged, 0);
    assert.equal(inLedger(), 1);
  });

  test("the same two payments from a CSV and then a PDF of one statement are still two, unasked", () => {
    const { imp, approveAll, inLedger } = household();
    imp(FIRST + "\n29-12-2026,FASTAG RECHARGE 9876543210,-500.00");
    approveAll();
    assert.equal(inLedger(), 2);
    // Each line joins the row of its own day, not the first one that shares the number.
    const again = imp(
      "Date,Narration,Amount\n26-12-2026,FASTAG RECHARGE/9876543210/NETC,-500.00\n29-12-2026,FASTAG RECHARGE/9876543210/NETC,-500.00",
      "pdf",
    );
    assert.equal(again.staged, 0);
    assert.equal(inLedger(), 2);
  });
});

/**
 * 01-01-2027 · An alert joins one statement line, not every one after it.
 *
 * An alert and its statement line are dated days apart, so that pair is still
 * joined unasked. But an alert of 26-12 whose line had already been imported
 * took a second ₹500 line of 29-12 from the next statement as well: staged 0,
 * one ₹500 in the ledger for two on the bank's books.
 */
describe("01-01-2027 · an alert that has already met its statement line", () => {
  const LINE = "Date,Narration,Amount\n26-12-2026,FASTAG RECHARGE/9876543210/NETC,-500.00";
  const LATER = "Date,Narration,Amount\n29-12-2026,FASTAG RECHARGE/9876543210/NETC,-500.00";

  test("a later statement's line of another day waits in Review", () => {
    const { db, imp, approveAll, inLedger } = household();
    imp(FIRST, "email");
    approveAll();
    assert.equal(imp(LINE).staged, 0, "the alert's own line joins it unasked");
    const next = imp(LATER);
    assert.equal(next.staged, 1, "the second payment is staged, not folded into the alert");
    const row = listStaged(db)[0]!;
    assert.equal(row.date, "2026-12-29");
    assert.equal(row.duplicate_tier, "strong");
    assert.match(row.duplicate_reason ?? "", /a statement line dated 26-12-2026 was already matched/);
    assert.equal(inLedger(), 1);
  });

  test("the alert's own line again, from a PDF of the same statement, still joins", () => {
    const { imp, approveAll, inLedger } = household();
    imp(FIRST, "email");
    approveAll();
    imp(LINE);
    assert.equal(imp("Date,Narration,Amount\n26-12-2026,NETC FASTAG RECHARGE 9876543210,-500.00", "pdf").staged, 0);
    assert.equal(inLedger(), 1);
  });

  test("a line dated after the alert, the first to reach it, joins as before", () => {
    const { imp, approveAll, inLedger } = household();
    imp(FIRST, "email");
    approveAll();
    assert.equal(imp(LATER).staged, 0);
    assert.equal(inLedger(), 1);
  });

  test("once the first statement is undone the alert has met none", () => {
    const { db, imp, approveAll } = household();
    imp(FIRST, "email");
    approveAll();
    const first = imp(LINE);
    undoBatch(db, actor, first.batch.id);
    assert.equal(imp(LATER).staged, 0);
  });

  test("a second alert of another day, after the first alert met its line, is asked about", () => {
    const { db, imp, approveAll } = household();
    imp(FIRST, "email");
    approveAll();
    imp(LINE);
    assert.equal(imp("Date,Narration,Amount\n28-12-2026,FASTAG RECHARGE 9876543210,-500.00", "email").staged, 1);
    assert.equal(listStaged(db)[0]!.duplicate_tier, "strong");
  });
});
