/**
 * REVIEW-2 · A bank alert already filed, and the statement line for the same
 * money arriving later, are offered as one merge: never merged silently, the
 * alert's envelope and notes kept, the statement's date and words taken, and
 * the whole thing undone from Activity.
 *
 * Fictional rows throughout.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne, type DB } from "../db/db.ts";
import { undoEvent, type Actor } from "../core/events.ts";
import "../domain/transactions.ts";
import { nowIST, type IsoDate } from "../core/dates.ts";
import { rupees, type Paise } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { parseStatement } from "./csv.ts";
import { approveStaged, ingest, listStaged, mergeStaged, rejectStaged, undoBatch } from "./pipeline.ts";
import { findDuplicate, similarPayee } from "./dedupe.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

function setup(): { db: DB; account: string; food: string } {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m-ravi", "ravi@example.com", "Ravi", nowIST());
  const account = createAccount(db, actor, {
    name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01",
  }).id;
  const food = createCategory(db, actor, { groupId: createGroup(db, actor, "ZZ").id, name: "ZZ Food" }).id;
  return { db, account, food };
}

/** An alert as Gmail or a forwarded mail brings it, approved into an envelope with a note. */
function fileAlert(db: DB, account: string, food: string, date: IsoDate, amount: Paise, merchant: string): string {
  ingest(db, actor, {
    accountId: account, source: "email", adapter: "zz-alert",
    records: [{
      rowNumber: 1, date, amount, narration: merchant, reference: null,
      raw: { date: "", amount: "", narration: `Rs ${-amount / 100} spent at ${merchant}` },
      sourceKey: `msg-${merchant}-${date}`,
    }],
  });
  const row = listStaged(db).find((r) => r.raw_narration?.includes(merchant))!;
  const id = approveStaged(db, actor, row.id, { categoryId: food });
  execute(db, `UPDATE transactions SET memo = 'dinner with Asha' WHERE id = ?`, id);
  return id;
}

function importCsv(db: DB, account: string, text: string) {
  const { result } = parseStatement(text);
  return ingest(db, actor, {
    accountId: account, source: "csv", adapter: "csv", fileName: "zz.csv",
    records: result.records, errors: result.errors, rowsRead: result.rowsRead,
  });
}

test("similarPayee: a shared word or a squashed name, not a bank or channel word", () => {
  assert.equal(similarPayee("Swiggy", "UPI-SWIGGY LIMITED-swiggy@icici-412345678901"), true);
  assert.equal(similarPayee("Big Basket", "POS 1234 BIGBASKET BLR"), true);
  assert.equal(similarPayee("Zomato", "UPI-SWIGGY LIMITED-swiggy@icici"), false);
  assert.equal(similarPayee("HDFC Bank", "NEFT HDFC BANK SALARY"), false, "a bank's name is not a payee");
  assert.equal(similarPayee(null, "SWIGGY"), false);
});

test("a statement line for a filed alert is offered as a merge, not merged and not a fresh row", () => {
  const { db, account, food } = setup();
  const alertId = fileAlert(db, account, food, "2026-08-03", rupees(-450), "SWIGGY");

  const outcome = importCsv(db, account,
    "Date,Narration,Amount\n05-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678901,-450.00");
  assert.equal(outcome.autoApproved, 0);
  const row = listStaged(db).find((r) => r.raw_narration?.startsWith("UPI-SWIGGY"))!;
  assert.equal(row.duplicate_of_id, alertId, "the pair is put to the household");
  assert.match(row.duplicate_reason!, /bank alert/);
  assert.match(row.duplicate_reason!, /keeps the envelope and notes/);
  // Nothing changed on the alert yet.
  const untouched = queryOne<{ date: string; cleared: number }>(db,
    `SELECT date, cleared FROM transactions WHERE id = ?`, alertId)!;
  assert.equal(untouched.date, "2026-08-03");
  db.close();
});

test("merging keeps the alert's envelope, note and payee, and takes the statement's date and words", () => {
  const { db, account, food } = setup();
  const alertId = fileAlert(db, account, food, "2026-08-03", rupees(-450), "SWIGGY");
  importCsv(db, account, "Date,Narration,Amount\n05-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678901,-450.00");
  const row = listStaged(db).find((r) => r.duplicate_of_id === alertId)!;
  const payeeBefore = queryOne<{ payee_id: string }>(db, `SELECT payee_id FROM transactions WHERE id = ?`, alertId)!;

  mergeStaged(db, actor, row.id);

  const tx = queryOne<{
    date: string; category_id: string; memo: string; cleared: number; raw_narration: string; payee_id: string;
  }>(db, `SELECT * FROM transactions WHERE id = ?`, alertId)!;
  assert.equal(tx.date, "2026-08-05", "the statement's date");
  assert.equal(tx.raw_narration, "UPI-SWIGGY LIMITED-swiggy@icici-412345678901", "the statement's words");
  assert.equal(tx.category_id, food, "the envelope chosen on the alert");
  assert.equal(tx.memo, "dinner with Asha", "the note written on the alert");
  assert.equal(tx.payee_id, payeeBefore.payee_id);
  assert.equal(tx.cleared, 1);
  assert.equal(queryOne<{ n: number }>(db,
    `SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL AND amount = ?`, rupees(-450))!.n, 1);

  // Re-importing the same statement adds nothing (I5), merged row included.
  const again = importCsv(db, account,
    "Date,Narration,Amount\n05-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678901,-450.00");
  assert.equal(again.staged, 0);
  assert.equal(again.skipped, 1);
  db.close();
});

test("undoing the merge from Activity puts the alert back as it was and the line back in Review", () => {
  const { db, account, food } = setup();
  const alertId = fileAlert(db, account, food, "2026-08-03", rupees(-450), "SWIGGY");
  importCsv(db, account, "Date,Narration,Amount\n05-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678901,-450.00");
  const row = listStaged(db).find((r) => r.duplicate_of_id === alertId)!;
  mergeStaged(db, actor, row.id);

  const merge = queryOne<{ id: string }>(db,
    `SELECT id FROM events WHERE entity = 'transaction' AND entity_id = ? AND action = 'merge'`, alertId)!;
  const result = undoEvent(db, merge.id, actor);
  assert.equal(result.ok, true, result.reason);
  const tx = queryOne<{ date: string; raw_narration: string; cleared: number; category_id: string }>(db,
    `SELECT * FROM transactions WHERE id = ?`, alertId)!;
  assert.equal(tx.date, "2026-08-03");
  assert.equal(tx.raw_narration, "Rs 450 spent at SWIGGY");
  assert.equal(tx.category_id, food);
  assert.equal(queryOne<{ status: string }>(db,
    `SELECT status FROM staged_transactions WHERE id = ?`, row.id)!.status, "pending");
  db.close();
});

test("a different merchant for the same amount is not offered as the alert's line", () => {
  const { db, account, food } = setup();
  fileAlert(db, account, food, "2026-08-03", rupees(-450), "SWIGGY");
  importCsv(db, account, "Date,Narration,Amount\n05-08-2026,UPI-ZOMATO LTD-zomato@hdfcbank-412345678902,-450.00");
  const row = listStaged(db).find((r) => r.raw_narration?.includes("ZOMATO"))!;
  assert.equal(row.duplicate_of_id, null);
  db.close();
});

test("an alert with no payee is offered only within two days", () => {
  const ledger = (date: IsoDate) => [{
    id: "t1", accountId: "a", date, amount: rupees(-450), payee: null, reference: null,
    source: "email", sourceId: "e:1",
  }];
  const incoming = {
    accountId: "a", date: "2026-08-05" as IsoDate, amount: rupees(-450), payee: "SWIGGY",
    reference: null, source: "csv", sourceId: "csv:1", narration: "UPI-SWIGGY",
  };
  assert.equal(findDuplicate(incoming, ledger("2026-08-03"))?.alertStatement, true);
  assert.equal(findDuplicate(incoming, ledger("2026-08-01"))?.alertStatement, undefined);
});

test("a dismissed imported row comes back to Review when the dismissal is undone", () => {
  const { db, account } = setup();
  importCsv(db, account, "Date,Narration,Amount\n05-08-2026,ZZ SHOP,-120.00");
  const row = listStaged(db)[0]!;
  rejectStaged(db, actor, row.id);
  const ev = queryOne<{ id: string }>(db,
    `SELECT id FROM events WHERE entity = 'staged-transaction' AND entity_id = ? AND action = 'reject'`, row.id)!;
  assert.equal(undoEvent(db, ev.id, actor).ok, true);
  assert.equal(listStaged(db).length, 1);
  db.close();
});

test("td 06-12 · two lines of one statement cannot both be merged into the one alert", () => {
  const { db, account, food } = setup();
  // One alert reached the ledger; the statement has two real ₹450 orders.
  const alertId = fileAlert(db, account, food, "2026-08-03", rupees(-450), "SWIGGY");
  importCsv(db, account, [
    "Date,Narration,Amount",
    "03-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678901,-450.00",
    "04-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678902,-450.00",
  ].join("\n"));
  const rows = listStaged(db).filter((r) => r.raw_narration?.startsWith("UPI-SWIGGY"));
  assert.equal(rows.length, 2);
  // The import offers the alert to one line only now; the guard stays as the
  // safety net for a row that points at it all the same.
  execute(db, `UPDATE staged_transactions SET duplicate_of_id = ?, duplicate_tier = 'probable' WHERE id IN (?, ?)`,
    alertId, rows[0]!.id, rows[1]!.id);

  mergeStaged(db, actor, rows[0]!.id);
  // Merging the second would leave one ₹450 in the ledger for two on the statement.
  assert.throws(() => mergeStaged(db, actor, rows[1]!.id), /same file|already merged/i);
  assert.equal(queryOne<{ s: string }>(db, `SELECT status AS s FROM staged_transactions WHERE id = ?`, rows[1]!.id)!.s, "pending");
  // Approved instead, it is the second ₹450.
  approveStaged(db, actor, rows[1]!.id, { categoryId: food });
  assert.equal(queryOne<{ n: number }>(db,
    `SELECT COUNT(*) AS n FROM transactions WHERE account_id = ? AND amount = ? AND deleted_at IS NULL`,
    account, rupees(-450))!.n, 2);
});

test("td 06-12 · an alert matched by an earlier line of the file is not offered again", () => {
  const { db, account, food } = setup();
  // Two alerts in the ledger, two ₹450 lines on the statement a day apart.
  const first = fileAlert(db, account, food, "2026-08-03", rupees(-450), "SWIGGY");
  const second = fileAlert(db, account, food, "2026-08-04", rupees(-450), "Swiggy Instamart");
  importCsv(db, account, [
    "Date,Narration,Amount",
    "03-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678901,-450.00",
    "04-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678902,-450.00",
  ].join("\n"));
  const rows = listStaged(db).filter((r) => r.raw_narration?.startsWith("UPI-SWIGGY"))
    .sort((a, b) => a.date.localeCompare(b.date));
  assert.equal(rows.length, 2);
  const offered = rows.map((r) => r.duplicate_of_id);
  assert.notEqual(offered[0], offered[1], "each line is offered its own alert");
  assert.deepEqual(new Set(offered), new Set([first, second]));
});

test("td 06-12 · with one alert, only the first line of the file is offered it", () => {
  const { db, account, food } = setup();
  const alertId = fileAlert(db, account, food, "2026-08-03", rupees(-450), "SWIGGY");
  importCsv(db, account, [
    "Date,Narration,Amount",
    "03-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678901,-450.00",
    "04-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678902,-450.00",
  ].join("\n"));
  const rows = listStaged(db).filter((r) => r.raw_narration?.startsWith("UPI-SWIGGY"));
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((r) => r.duplicate_of_id === alertId).length, 1, "the alert is offered once");
  assert.equal(rows.filter((r) => r.duplicate_of_id === null).length, 1, "the other line stands as new");
});

test("weekly 09-12 · undoing the statement's import puts a merged alert back on its own date", () => {
  const { db, account, food } = setup();
  // The alert is July's spending; the statement line is dated 2 August.
  const alertId = fileAlert(db, account, food, "2026-07-31", rupees(-450), "SWIGGY");
  const imported = importCsv(db, account,
    "Date,Narration,Amount\n02-08-2026,UPI-SWIGGY LIMITED-swiggy@icici-412345678901,-450.00");
  const row = listStaged(db).find((r) => r.duplicate_of_id === alertId)!;
  const alertPayee = queryOne<{ raw_payee: string | null }>(db, `SELECT raw_payee FROM transactions WHERE id = ?`, alertId)!.raw_payee;
  mergeStaged(db, actor, row.id);
  assert.equal(queryOne<{ date: string }>(db, `SELECT date FROM transactions WHERE id = ?`, alertId)!.date, "2026-08-02");

  undoBatch(db, actor, imported.batch.id);

  const tx = queryOne<{ date: string; raw_narration: string; raw_payee: string | null; cleared: number; deleted_at: string | null }>(db,
    `SELECT * FROM transactions WHERE id = ?`, alertId)!;
  assert.equal(tx.deleted_at, null, "the alert stays");
  assert.equal(tx.date, "2026-07-31", "back in July, where its envelope spent it");
  assert.equal(tx.raw_narration, "Rs 450 spent at SWIGGY");
  assert.equal(tx.raw_payee, alertPayee, "the alert's own payee text");
  db.close();
});
