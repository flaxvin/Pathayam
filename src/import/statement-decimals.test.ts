/**
 * td 03-12 · A statement for an account in a three-decimal currency (KWD,
 * BHD, OMR) is read with three decimals. Every row of a KWD CSV ("-12.345")
 * was an error row, and a KWD PDF was read to the hundredth and multiplied by
 * ten (12.345 became 12.340).
 */

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { recordFxRate } from "../domain/assets.ts";
import { parseDelimited, guessMapping } from "./csv.ts";
import { parseWith } from "./profiles.ts";
import { parseStatementText } from "./pdf-statements.ts";
import { parseBudgetApp } from "./budget-apps.ts";
import { ingest, listStaged } from "./pipeline.ts";
import { parseAmount } from "../core/money.ts";
import { queryAll } from "../db/db.ts";
import { startTestApp, seedMember, freshDb } from "../web/harness.test-data.ts";

const actor = { memberId: RAVI, source: "ui" as const };

function household() {
  const db = freshHousehold();
  recordFxRate(db, { base: "KWD", quote: "INR", rate: 273.4567, asOf: "2026-11-01", source: "t" });
  const kwd = createAccount(db, actor, {
    name: "Fictional dinar account", kind: "budget", subtype: "savings", currency: "KWD",
    openingBalance: 0, openingDate: "2026-11-01",
  });
  return { db, kwd };
}

describe("td 03-12 · three-decimal statements", () => {
  test("parseAmount reads fils with decimals 3 and still refuses a fourth", () => {
    assert.equal(parseAmount("-12.345", "statement", 3), -12345);
    assert.equal(parseAmount("1,250.5", "statement", 3), 1250500);
    assert.equal(parseAmount("12.3456", "statement", 3), null);
    assert.equal(parseAmount("12.345", "statement"), null, "a rupee figure still has two decimals");
  });

  test("a KWD CSV is staged in fils, not refused", () => {
    const { db, kwd } = household();
    const rows = parseDelimited("Date,Narration,Amount\n15-11-2026,FICTIONAL GROCER,-12.345\n16-11-2026,FICTIONAL SALARY,250.5");
    const result = parseWith(rows, guessMapping(rows)!, 3);
    assert.equal(result.errors.length, 0);
    ingest(db, actor, {
      accountId: kwd.id, source: "csv", adapter: "csv", fileName: "fictional.csv",
      records: result.records, errors: result.errors, rowsRead: result.rowsRead, decimals: result.decimals,
    });
    assert.deepEqual(listStaged(db).map((r) => r.amount).sort((a, b) => a - b), [-12345, 250500]);
  });

  test("a KWD PDF statement is read to the fils and reconciles", () => {
    const text = [
      "Fictional Gulf Bank",
      "Statement of account",
      "Date          Description               Debit          Credit         Balance",
      "Opening Balance                                                       100.000",
      "15/11/2026    FICTIONAL GROCER          12.345                        87.655",
      "16/11/2026    FICTIONAL SALARY                         250.500        338.155",
      "Closing Balance                                                       338.155",
    ].join("\n");
    const parse = parseStatementText(text, undefined, { decimals: 3 });
    assert.equal(parse.decimals, 3);
    assert.deepEqual(parse.records.map((r) => r.amount), [-12345, 250500]);
    assert.equal(parse.reconciliation?.ok, true);
  });

  test("a budgeting app's export read for a KWD account keeps its fils", () => {
    const csv = "Account,Flag,Date,Payee,Category Group/Category,Category Group,Category,Memo,Outflow,Inflow,Cleared\n" +
      "Dinar,,15/11/2026,Fictional Grocer,Living: Food,Living,Food,,12.345,0.000,Cleared\n" +
      "Dinar,,16/11/2026,Fictional Shop,Living: Food,Living,Food,,1.000,0.000,Cleared\n";
    const parse = parseBudgetApp(csv, { dateOrder: "dd-mm-yyyy", decimalsOf: () => 3 })!;
    assert.equal(parse.errors.length, 0);
    assert.deepEqual(parse.transactions.map((t) => t.amount), [-12345, -1000]);
    assert.deepEqual(parse.decimals, { Dinar: 3 });
  });
});

describe("td 03-12 · the CSV form reads a KWD account's file in fils", () => {
  const closers: (() => Promise<void>)[] = [];
  after(async () => { for (const close of closers) await close(); });

  test("POST /import stages -12.345 KWD as 12,345 fils", async () => {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    const kwd = createAccount(db, { memberId: "m", source: "ui" }, {
      name: "Fictional dinar account", kind: "budget", subtype: "savings", currency: "KWD",
      openingBalance: 0, openingDate: "2026-11-01",
    }).id;
    const app = await startTestApp(db, { memberId: "m" });
    closers.push(() => app.close());
    const res = await app.post("/import", {
      account_id: kwd, csv: "Date,Narration,Amount\n15-11-2026,FICTIONAL GROCER,-12.345",
    });
    assert.equal(res.status, 303);
    const rows = queryAll<{ amount: number }>(db, `SELECT amount FROM staged_transactions`);
    assert.deepEqual(rows.map((r) => r.amount), [-12345]);
    assert.deepEqual(app.failures, []);
  });
});
