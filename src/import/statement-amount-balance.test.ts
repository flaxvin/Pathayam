/**
 * 01-01-2027 · A statement table with one Amount column and a Balance column.
 *
 * The reader knew a running balance only under a debit and a credit heading
 * (or Canara's card, by name). Under "Date  Narration  Amount  Balance" it
 * took the last figure of each row, the balance, for the amount and called it
 * a payment out: ₹9,550.00 out for a ₹450 spend, ₹94,550.00 out for an
 * ₹85,000 salary, and no row error to say so.
 *
 * Now the heading is read: the amount is the figure before the balance, and
 * which way it went is how the balance moved. A first row with no opening
 * balance before it, and no Cr / Dr of its own, is reported, not guessed.
 *
 * Synthetic statements; no bank is known to print exactly this.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseStatementText, hasAmountBalanceHeading } from "./pdf-statements.ts";

const HEAD = "ZZ Bank\n\nDate        Narration                 Amount        Balance\n";
const amounts = (text: string) => parseStatementText(text).records.map((r) => [r.date, r.amount]);

describe("01-01-2027 · one Amount column and a Balance column", () => {
  test("the amount is the figure before the balance, signed by its own Dr / Cr on the first row", () => {
    const result = parseStatementText(
      HEAD +
      "28/12/26    UPI/400111222333/SWIGGY   450.00 Dr     9,550.00\n" +
      "30/12/26    NEFT-ZZ CORP SALARY       85,000.00 Cr  94,550.00\n",
    );
    assert.deepEqual(result.records.map((r) => [r.date, r.amount, r.raw.amount]), [
      ["2026-12-28", -45_000, "450.00 Dr"],
      ["2026-12-30", 8_500_000, "85,000.00 Cr"],
    ]);
    assert.deepEqual(result.errors, []);
    assert.equal(result.records[0]!.narration, "UPI/400111222333/SWIGGY");
  });

  test("bare amounts take their sign from the balance, and the statement reconciles", () => {
    const result = parseStatementText(
      "ZZ Bank\nOpening Balance   10,000.00\n" + HEAD.slice(9) +
      "28/12/26    UPI/400111222333/SWIGGY   450.00        9,550.00\n" +
      "30/12/26    NEFT-ZZ CORP SALARY       85,000.00     94,550.00\n" +
      "02/01/27    ATM WDL KOCHI             10,000.00     84,550.00\n" +
      "Closing Balance   84,550.00\n",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [-45_000, 8_500_000, -1_000_000]);
    assert.deepEqual(result.errors, []);
    assert.equal(result.reconciliation?.ok, true);
  });

  test("a first row with no opening balance and no marker is reported, not guessed", () => {
    const result = parseStatementText(
      HEAD +
      "28/12/26    UPI/400111222333/SWIGGY   450.00        9,550.00\n" +
      "30/12/26    NEFT-ZZ CORP SALARY       85,000.00     94,550.00\n" +
      "02/01/27    ATM WDL KOCHI             10,000.00     84,550.00\n",
    );
    assert.deepEqual(result.records.map((r) => [r.rowNumber, r.amount]), [[2, 8_500_000], [3, -1_000_000]]);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.rowNumber, 1);
    assert.match(result.errors[0]!.reason, /no opening balance is printed.*has not been imported/);
    assert.equal(result.rowsRead, 3);
  });

  test("an overdrawn balance, other heading words, a serial number and a reference column", () => {
    assert.deepEqual(amounts(
      "ZZ Bank\nOpening Balance   2,000.00 Dr\n" +
      "Sr No  Txn Date    Value Date  Transaction Details    Ref No        Amount (INR)  Closing Balance (INR)\n" +
      "1      28/12/2026  28/12/2026  POS ZZ STORES          400111222333  500.00        2,500.00 Dr\n" +
      "2      30/12/2026  30/12/2026  CASH DEPOSIT           400111222444  3,000.00      500.00 Cr\n",
    ), [["2026-12-28", -50_000], ["2026-12-30", 300_000]]);
  });

  test("a row whose amount does not match the balance's movement is imported at the movement and flagged", () => {
    const result = parseStatementText(
      "ZZ Bank\nOpening Balance   10,000.00\n" + HEAD.slice(9) +
      "28/12/26    UPI/400111222333/SWIGGY   450.00        9,550.00\n" +
      "30/12/26    NEFT-ZZ CORP SALARY       85,000.00     94,000.00\n",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [-45_000, 8_445_000]);
    assert.match(result.errors[0]!.reason, /does not match how the balance moved/);
  });

  test("a row with one figure is reported: it cannot be told from its balance", () => {
    const result = parseStatementText(
      "ZZ Bank\nOpening Balance   10,000.00\n" + HEAD.slice(9) +
      "28/12/26    UPI/400111222333/SWIGGY   450.00        9,550.00\n" +
      "30/12/26    ZZ REVERSAL                             9,550.00\n",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [-45_000]);
    assert.match(result.errors[0]!.reason, /columns could not be read/);
  });

  test("only a line made of column headings qualifies", () => {
    for (const line of [
      "Date  Narration  Amount  Balance",
      "Date Particulars Amount Balance",
      "Txn Date  Value Date  Description  Chq/Ref No  Amount (Rs.)  Dr/Cr  Running Balance",
      "DATE   TRANSACTION DETAILS   AMOUNT (₹)   BALANCE (₹)",
    ]) assert.equal(hasAmountBalanceHeading([line]), true, line);
    for (const line of [
      "Statement Date  Payment Due Date  Total Amount Due  Previous Balance",
      "Date  Description  Amount  Available Balance",
      "Date  Details  Minimum Amount Due  Balance",
      "Date  Description  Amount  Credit Limit  Balance",
      "Date  Transaction Details  Amount",
      "Date  Narration  Balance  Amount",
      "Date  Narration  Amount  Amount  Balance",
      "Narration  Amount  Balance",
      "Date  Amount  Balance",
      "The amount and balance shown are as on the date of this statement, details overleaf.",
      "Date  Narration  Outstanding Amount  Balance",
      "Date  Description  Amount  Opening Balance",
    ]) assert.equal(hasAmountBalanceHeading([line]), false, line);
  });

  test("a card statement whose summary names an amount and a balance still reads its single amount column", () => {
    const result = parseStatementText(
      "ZZ Card\n" +
      "Statement Date  Payment Due Date  Total Amount Due  Previous Balance\n" +
      "Date        Transaction Details            Amount\n" +
      "28/12/2026  ZZ STORES KOCHI                1,299.00\n" +
      "30/12/2026  PAYMENT RECEIVED               5,000.00 Cr\n",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [-129_900, 500_000]);
    assert.deepEqual(result.errors, []);
  });
});
