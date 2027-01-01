/**
 * 01-01-2027 · A statement printed newest-first.
 *
 * A row's amount is how the balance moved from the row read before it. Read
 * top to bottom, a table whose newest row is on top gave each row its
 * neighbour's amount with the sign reversed: a ₹10,000 withdrawal imported as
 * ₹1,234.50 in, an ₹85,000 salary as ₹10,000.00 in, a ₹450 spend as
 * ₹85,000.00 out, every one flagged "check it". When most rows disagree with
 * the row above and agree with the row below, the table is read bottom to top.
 *
 * Synthetic statements.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseStatementText } from "./pdf-statements.ts";

const HEAD = "ZZ Bank\n\nDate        Narration              Withdrawal    Deposit      Closing Balance\n";
const ROWS = [
  "02/01/27    UPI/ZZ SHOP            1,234.50                   83,315.50",
  "31/12/26    ATM WDL KOCHI          10,000.00                  84,550.00",
  "30/12/26    NEFT-ZZ CORP SALARY                  85,000.00    94,550.00",
  "28/12/26    UPI/SWIGGY             450.00                     9,550.00",
];

describe("01-01-2027 · a statement printed newest-first", () => {
  test("each row gets its own amount, and keeps its place on the page", () => {
    const result = parseStatementText(HEAD + ROWS.join("\n") + "\n");
    assert.deepEqual(result.records.map((r) => [r.rowNumber, r.date, r.amount]), [
      [1, "2027-01-02", -123_450],
      [2, "2026-12-31", -1_000_000],
      [3, "2026-12-30", 8_500_000],
      [4, "2026-12-28", -45_000],
    ]);
    // Only the earliest row, which has no balance before it, is still flagged.
    assert.deepEqual(result.errors.map((e) => e.rowNumber), [4]);
  });

  test("with an opening and a closing balance nothing is flagged and it reconciles", () => {
    const result = parseStatementText(
      "ZZ Bank\nOpening Balance   10,000.00\n" + HEAD.slice(9) + ROWS.join("\n") + "\nClosing Balance   83,315.50\n",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [-123_450, -1_000_000, 8_500_000, -45_000]);
    assert.deepEqual(result.errors, []);
    assert.equal(result.reconciliation?.ok, true);
  });

  test("the same rows oldest-first read as they always did", () => {
    const result = parseStatementText(HEAD + [...ROWS].reverse().join("\n") + "\n");
    assert.deepEqual(result.records.map((r) => r.amount), [-45_000, 8_500_000, -1_000_000, -123_450]);
    assert.deepEqual(result.errors.map((e) => e.rowNumber), [1]);
  });

  test("one misprinted row in an oldest-first statement does not turn the table over", () => {
    const rows = [...ROWS].reverse();
    rows[2] = rows[2]!.replace("10,000.00", "10,100.00");
    const result = parseStatementText("ZZ Bank\nOpening Balance   10,000.00\n" + HEAD.slice(9) + rows.join("\n") + "\n");
    assert.deepEqual(result.records.map((r) => r.amount), [-45_000, 8_500_000, -1_000_000, -123_450]);
    assert.deepEqual(result.errors.map((e) => e.rowNumber), [3]);
  });

  test("two rows of one day, newest on top, are read upward too", () => {
    const result = parseStatementText(
      HEAD +
      "30/12/26    ATM WDL KOCHI          10,000.00                  84,550.00\n" +
      "30/12/26    NEFT-ZZ CORP SALARY                  85,000.00    94,550.00\n",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [-1_000_000, 8_500_000]);
  });

  test("two payments of one amount on one day, newest on top, under an opening balance", () => {
    const result = parseStatementText(
      "ZZ Bank\nOpening Balance   2,000.00\n" + HEAD.slice(9) +
      "30/12/26    ZZ RECHARGE            500.00                     1,000.00\n" +
      "30/12/26    ZZ RECHARGE            500.00                     1,500.00\n",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [-50_000, -50_000]);
    assert.deepEqual(result.errors, []);
  });

  test("a misprint in a statement whose dates run oldest-first never turns it over", () => {
    const result = parseStatementText(
      HEAD +
      "29/12/26    ZZ RECHARGE            500.00                     9,500.00\n" +
      "30/12/26    ZZ RECHARGE            600.00                     9,000.00\n",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [-50_000, -50_000]);
  });

  test("two rows, or one amount throughout, are settled by the dates", () => {
    const two = parseStatementText(HEAD + ROWS.slice(1, 3).join("\n") + "\n");
    assert.deepEqual(two.records.map((r) => r.amount), [-1_000_000, 8_500_000]);
    const same = parseStatementText(
      "ZZ Bank\nOpening Balance   2,000.00\n" + HEAD.slice(9) +
      "30/12/26    ZZ RECHARGE            500.00                     500.00\n" +
      "29/12/26    ZZ RECHARGE            500.00                     1,000.00\n" +
      "28/12/26    ZZ RECHARGE            500.00                     1,500.00\n",
    );
    assert.deepEqual(same.records.map((r) => r.amount), [-50_000, -50_000, -50_000]);
    assert.deepEqual(same.errors, []);
  });

  test("an Amount and Balance table newest-first reports its earliest row, at the bottom", () => {
    const result = parseStatementText(
      "ZZ Bank\n\nDate        Narration                 Amount        Balance\n" +
      "02/01/27    ATM WDL KOCHI             10,000.00     84,550.00\n" +
      "30/12/26    NEFT-ZZ CORP SALARY       85,000.00     94,550.00\n" +
      "28/12/26    UPI/400111222333/SWIGGY   450.00        9,550.00\n",
    );
    assert.deepEqual(result.records.map((r) => [r.rowNumber, r.amount]), [[1, -1_000_000], [2, 8_500_000]]);
    assert.deepEqual(result.errors.map((e) => e.rowNumber), [3]);
    assert.match(result.errors[0]!.reason, /no opening balance/);
  });
});
