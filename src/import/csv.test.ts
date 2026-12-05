import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  parseDelimited, detectDelimiter, guessMapping, applyMapping, parseStatement,
  headerSignature,
} from "./csv.ts";
import { rupees } from "../core/money.ts";
import { mappingFromSelections } from "./profiles.ts";

describe("parseDelimited", () => {
  test("handles quotes, embedded delimiters and doubled quotes", () => {
    assert.deepEqual(parseDelimited('a,"b,c",d\n1,2,3'), [["a", "b,c", "d"], ["1", "2", "3"]]);
    assert.deepEqual(parseDelimited('"say ""hi""",x'), [['say "hi"', "x"]]);
  });

  test("keeps a multi-line narration inside its cell (04 §3.2)", () => {
    const rows = parseDelimited('date,narration\n01-08-2026,"UPI/P2M/4213/\nSWIGGY*ORDER"');
    assert.equal(rows.length, 2);
    assert.equal(rows[1]![1], "UPI/P2M/4213/\nSWIGGY*ORDER");
  });

  test("handles CRLF and a trailing newline", () => {
    assert.deepEqual(parseDelimited("a,b\r\n1,2\r\n"), [["a", "b"], ["1", "2"]]);
  });

  test("strips a BOM, which survives every Excel export", () => {
    assert.equal(parseDelimited("﻿Date,Narration\n")[0]![0], "Date");
  });

  test("detects the delimiter", () => {
    assert.equal(detectDelimiter("a,b,c\n1,2,3"), ",");
    assert.equal(detectDelimiter("a\tb\tc\n1\t2\t3"), "\t");
    assert.equal(detectDelimiter("a;b;c\n1;2;3"), ";");
  });

  test("a tab-separated file whose figures and narrations carry more commas than tabs is still tab-separated", () => {
    // Lakh grouping and comma-laden narrations gave the first lines more
    // commas than tabs, so the file split on commas, the header became one
    // cell, and nothing could be mapped (the screen cannot change delimiter).
    const text = "Txn Date\tNarration\tDebit\tCredit\tBalance\n" +
      "01/08/2026\tUPI/FICTIONAL CAFE, KOCHI, KL, IN\t1,250.00\t\t1,23,456.78\n" +
      "02/08/2026\tNEFT/EXAMPLE TRADERS, PVT, LTD\t\t1,50,000.00\t2,73,456.78\n";
    assert.equal(detectDelimiter(text), "\t");
    const { mapping, result } = parseStatement(text);
    assert.ok(mapping);
    assert.equal(result.records.length, 2);
    assert.equal(result.records[0]!.amount, -rupees(1250));
  });

  test("a CSV with quoted commas and a preamble stays comma-separated", () => {
    const text = "Account Name:,FICTIONAL PERSON\n" +
      "Date,Narration,Amount\n" +
      '01-08-2026,"SHOP, ONE",100.00\n' +
      '02-08-2026,"SHOP; TWO; THREE",200.00\n';
    assert.equal(detectDelimiter(text), ",");
  });
});

describe("guessMapping", () => {
  test("finds an HDFC-shaped header with separate debit and credit columns", () => {
    const rows = parseDelimited(
      `Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
01-08-26,SALARY CREDIT,,01-08-26,,145000.00,145000.00`,
    );
    const mapping = guessMapping(rows)!;
    assert.equal(mapping.headerRow, 0);
    assert.equal(mapping.date, 0);
    assert.equal(mapping.narration, 1);
    assert.equal(mapping.debit, 4);
    assert.equal(mapping.credit, 5);
    assert.equal(mapping.balance, 6);
  });

  test("finds a header that is not row 1 (04 §3.2)", () => {
    const rows = parseDelimited(
      `Statement of Account
Account No: XXXXXXXX6612
Period: 01-08-2026 to 31-08-2026

Transaction Date,Transaction Remarks,Withdrawal Amount,Deposit Amount,Balance
02-08-2026,UPI/DMART,1450.00,,143550.00`,
    );
    const mapping = guessMapping(rows)!;
    assert.equal(mapping.headerRow, 4);
    assert.equal(mapping.narration, 1);
  });

  test("handles a single signed amount column", () => {
    const rows = parseDelimited(`Date,Description,Amount\n01-08-2026,SWIGGY,-450.00`);
    const mapping = guessMapping(rows)!;
    assert.equal(mapping.amount, 2);
    assert.equal(mapping.debit, undefined);
  });

  // "Description" contains "cr", and hints matched substrings — so this file's
  // narration column was taken as Credit, the ₹5,000 salary row was refused
  // as "SALARY is not an amount", and that mapping was saved as the profile.
  test("matches whole words: Description is not the Credit column", () => {
    const text = `Date,Description,Debit,Credit,Balance
03-08-2026,SHOP,450.00,,1000.00
04-08-2026,SALARY,,5000.00,6000.00`;
    const mapping = guessMapping(parseDelimited(text))!;
    assert.equal(mapping.narration, 1);
    assert.equal(mapping.debit, 2);
    assert.equal(mapping.credit, 3);
    const { result } = parseStatement(text);
    assert.deepEqual(result.records.map((r) => r.amount), [rupees(-450), rupees(5000)]);
    assert.equal(result.errors.length, 0);
  });

  test("returns null when nothing looks like a statement", () => {
    // An unrecognised file is a mapping task, not an error — the caller shows
    // the raw rows and asks.
    assert.equal(guessMapping(parseDelimited("foo,bar\n1,2")), null);
  });
});

describe("applyMapping", () => {
  test("signs debits negative and credits positive", () => {
    const { result } = parseStatement(
      `Date,Narration,Withdrawal Amt.,Deposit Amt.
01-08-2026,SALARY,,"1,45,000.00"
02-08-2026,DMART,"1,450.50",`,
    );
    assert.equal(result.records.length, 2);
    assert.equal(result.records[0]!.amount, rupees(145_000));
    assert.equal(result.records[1]!.amount, rupees(-1_450.5));
  });

  test("reads Indian grouping and Cr/Dr suffixes", () => {
    const { result } = parseStatement(
      `Date,Particulars,Amount
01-08-2026,SALARY,"1,45,000.00 Cr"
02-08-2026,RENT,"41,000.00 Dr"`,
    );
    assert.equal(result.records[0]!.amount, rupees(145_000));
    assert.equal(result.records[1]!.amount, rupees(-41_000));
  });

  test("retains the raw values unchanged (P4, I1)", () => {
    const { result } = parseStatement(
      `Date,Narration,Withdrawal Amt.,Deposit Amt.
02-08-2026,UPI/P2M/4213/SWIGGY*ORDER,"1,450.50",`,
    );
    const record = result.records[0]!;
    assert.equal(record.raw.date, "02-08-2026");
    assert.equal(record.raw.amount, "1,450.50");
    assert.equal(record.raw.narration, "UPI/P2M/4213/SWIGGY*ORDER");
  });

  test("skips footer rows without reporting them as errors", () => {
    const { result } = parseStatement(
      `Date,Narration,Withdrawal Amt.,Deposit Amt.
01-08-2026,SALARY,,145000.00

Total,,0.00,145000.00
This is a computer generated statement and does not require a signature.`,
    );
    assert.equal(result.records.length, 1);
    assert.equal(result.errors.length, 0, "footers are noise, not defects");
  });

  test("reports a genuinely broken row with the offending cells (IL3)", () => {
    const { result } = parseStatement(
      `Date,Narration,Withdrawal Amt.,Deposit Amt.
01-08-2026,SALARY,,145000.00
02-08-2026,MYSTERY,not-an-amount,`,
    );
    assert.equal(result.records.length, 1);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.rowNumber, 3);
    assert.match(result.errors[0]!.reason, /not an amount I can read/);
    assert.ok(result.errors[0]!.cells.includes("MYSTERY"), "the raw row is shown, never swallowed");
  });

  test("captures a reference number, which the strong dedupe tier needs", () => {
    const { result } = parseStatement(
      `Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.
02-08-2026,UPI/DMART,431202847592,1450.00,`,
    );
    assert.equal(result.records[0]!.reference, "431202847592");
  });

  test("handles a two-digit year", () => {
    const { result } = parseStatement(
      `Date,Narration,Withdrawal Amt.,Deposit Amt.\n01-08-26,SALARY,,145000.00`,
    );
    assert.equal(result.records[0]!.date, "2026-08-01");
  });
});

/*
 * With separate Debit and Credit columns, a non-zero debit always won:
 * "100.00 | 50.00" staged a ₹100 debit and the ₹50 credit disappeared;
 * "abc | 50.00" ignored the unreadable debit and staged a ₹50 credit; and
 * "0.00 | 0.00" was refused as '"0.00" is not an amount I can read'.
 */
describe("a Debit and Credit pair that disagrees is refused, with the reason", () => {
  const mapping = { headerRow: 0, date: 0, narration: 1, debit: 2, credit: 3 };
  const run = (debit: string, credit: string) =>
    applyMapping(parseDelimited(`Date,Narration,Debit,Credit\n01-09-2026,ROW,${debit},${credit}`), mapping);

  test("both columns carrying money is an error row, not the debit", () => {
    const result = run("100.00", "50.00");
    assert.equal(result.records.length, 0);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0]!.reason, /both a debit \(100\.00\) and a credit \(50\.00\)/);
  });

  test("an unreadable debit is not ignored because the credit reads", () => {
    const result = run("abc", "50.00");
    assert.equal(result.records.length, 0);
    assert.match(result.errors[0]!.reason, /debit "abc" is not an amount/);
    assert.match(run("50.00", "abc").errors[0]!.reason, /credit "abc" is not an amount/);
  });

  test("zero on both sides says so", () => {
    const result = run("0.00", "0.00");
    assert.equal(result.records.length, 0);
    assert.match(result.errors[0]!.reason, /both zero|are zero/);
  });

  test("a zero or dash in the unused column is still an ordinary row", () => {
    assert.equal(run("450.00", "0.00").records[0]!.amount, rupees(-450));
    assert.equal(run("0.00", "450.00").records[0]!.amount, rupees(450));
    assert.equal(run("-", "450.00").records[0]!.amount, rupees(450));
    assert.equal(run("450.00", "").records[0]!.amount, rupees(-450));
    assert.equal(run("450.00", "").records[0]!.raw.amount, "450.00");
  });
});

/*
 * CSV read dates more narrowly than PDF and alerts: "15-Jan-2026",
 * "15 Jan 2026", "2026/01/15" and "15-01-2026 10:32" were all refused. Worse,
 * a refused row whose cells held "*" or "total" was taken for a footer and
 * skipped without a word — so "15-Jan-2026,SWIGGY*ORDER,450.00" vanished and
 * the import said nothing was wrong. And the mapping's `dateFormat` was
 * stored and never read.
 */
describe("dates in a statement file", () => {
  test("named months, year-first slashes and a trailing time all read", () => {
    const { result } = parseStatement(
      `Date,Narration,Amount
15-Jan-2026,SWIGGY*ORDER,-450.00
15 Jan 2026,TOTAL GAS STATION,-1200.00
2026/01/15,RENT,-41000.00
15-01-2026 10:32,UPI/KAVYA,-600.00
15-01-2026 10:32:05 AM,UPI/ARJUN,-50.00
2026-01-15T10:32:00,NEFT/SALARY,145000.00`,
    );
    assert.equal(result.errors.length, 0, JSON.stringify(result.errors));
    assert.equal(result.records.length, 6);
    for (const r of result.records) assert.equal(r.date, "2026-01-15");
    assert.equal(result.records[0]!.raw.date, "15-Jan-2026", "the raw text is kept as written");
  });

  test("a row whose date cannot be read is reported, not taken for a footer", () => {
    const { result } = parseStatement(
      `Date,Narration,Amount
01-08-2026,SALARY,145000.00
15/Jnu/2026,SWIGGY*ORDER,-450.00
32-08-2026,TOTAL GAS STATION,-1200.00
Total,,143350.00
,Closing Balance,143350.00`,
    );
    assert.equal(result.records.length, 1);
    assert.equal(result.errors.length, 2, "both unreadable dates are reported");
    assert.deepEqual(result.errors.map((e) => e.rowNumber), [3, 4]);
    assert.equal(result.rowsRead, 3, "footers are not counted, the two bad rows are");
  });

  test("the mapping's dateFormat decides a two-digit year-first date", () => {
    const text = `Date,Narration,Amount
26-08-15,SALARY,145000.00`;
    const base = { headerRow: 0, date: 0, narration: 1, amount: 2 };
    assert.equal(parseStatement(text, base).result.records[0]!.date, "2015-08-26");
    assert.equal(
      parseStatement(text, { ...base, dateFormat: "yyyy-mm-dd" }).result.records[0]!.date,
      "2026-08-15",
    );
  });
});

/*
 * A statement's "1,200.00Cr" is a ₹1,200 credit. CSV read the attached "Cr"
 * as crore and staged 12,00,00,00,00,000 paise — ₹120 crore — for a row the
 * bank printed as twelve hundred rupees. A statement never uses shorthand, so
 * "3Cr" in a bank file is ₹3, and "1.2L" is refused.
 */
describe("amounts in a statement file", () => {
  test("an attached Cr or Dr is the bank's marker, never crore", () => {
    const { result } = parseStatement(
      "Date,Narration,Amount\n01-08-2026,SALARY,\"1,200.00Cr\"\n02-08-2026,SHOP,1200DR\n03-08-2026,CASHBACK,3Cr",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [rupees(1200), rupees(-1200), rupees(3)]);
  });

  test("where only the money in is marked, a bare figure is money out (IMPORTS-SCHEDULES-28)", () => {
    // A card's CSV: the payment says Cr, the purchases say nothing.
    const { result } = parseStatement(
      "Date,Transaction Details,Amount (in Rs.)\n03/09/2026,ZZ FICTIONAL STORE,\"1,299.00\"\n" +
      "05/09/2026,PAYMENT RECEIVED,\"5,000.00 Cr\"\n07/09/2026,ZZ CAFE,240.00\n08/09/2026,ZZ REFUND,+99.00",
    );
    assert.deepEqual(result.records.map((r) => r.amount),
      [rupees(-1299), rupees(5000), rupees(-240), rupees(99)]);
  });

  test("a footer's marker does not decide which way the purchases went (IMP-3)", () => {
    // The card's "Total ... Dr" footer is skipped as a row, but it used to
    // count as a figure marked money out, and so every bare purchase above it
    // imported as money in.
    const { result } = parseStatement(
      "Date,Transaction Details,Amount (in Rs.)\n03/09/2026,ZZ FICTIONAL STORE,\"1,299.00\"\n" +
      "05/09/2026,PAYMENT RECEIVED,\"5,000.00 Cr\"\n,Total Amount Due,\"799.00 Dr\"",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [rupees(-1299), rupees(5000)]);
  });

  test("a closing-balance footer marked Cr does not turn bare deposits into money out (IMP-3)", () => {
    const { result } = parseStatement(
      "Date,Narration,Amount\n01-08-2026,SALARY,\"1,45,000.00\"\n31-08-2026,INTEREST,120.00\n" +
      ",Closing Balance,\"2,45,120.00 Cr\"",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [rupees(145000), rupees(120)]);
  });

  test("a file that marks its money out too keeps a bare figure as money in", () => {
    const { result } = parseStatement(
      "Date,Narration,Amount\n01-08-2026,SALARY,\"1,200.00Cr\"\n02-08-2026,SHOP,-40.00\n03-08-2026,INTEREST,12.00",
    );
    assert.deepEqual(result.records.map((r) => r.amount), [rupees(1200), rupees(-40), rupees(12)]);
  });

  test("lakh shorthand in a bank file is an error, not ₹1,20,000", () => {
    const { result } = parseStatement("Date,Narration,Amount\n01-08-2026,ODD,1.2L");
    assert.equal(result.records.length, 0);
    assert.equal(result.errors.length, 1);
  });
});

/*
 * A stray quote inside an unquoted field opened a quoted field that never
 * closed, and every later row disappeared into that one cell: a 10-row file
 * with `12" PIZZA` on row 5 staged 5 rows and reported no error at all.
 */
describe("a stray quote cannot swallow the rest of the file", () => {
  const rows = [
    "01-09-2026,SHOP A,-100.00",
    '02-09-2026,12" PIZZA,-200.00',
    "03-09-2026,SHOP C,-300.00",
    "04-09-2026,SHOP D,-400.00",
  ];

  test("a quote in the middle of a field is an ordinary character", () => {
    const { result } = parseStatement(`Date,Narration,Amount\n${rows.join("\n")}`);
    assert.equal(result.records.length, 4);
    assert.equal(result.records[1]!.narration, '12" PIZZA');
    assert.deepEqual(result.records.map((r) => r.amount), [-10000, -20000, -30000, -40000]);
  });

  test("a quote that opens a field and never closes is read as a literal", () => {
    const text = `Date,Narration,Amount\n01-09-2026,"SHOP A,-100.00\n${rows.slice(2).join("\n")}`;
    const { result } = parseStatement(text);
    assert.equal(result.records.length + result.errors.length, 3, "every row accounted for");
    assert.equal(result.records.length, 3);
    assert.equal(result.records[0]!.narration, '"SHOP A');
  });

  /*
   * IMPORT-1 (td 01-12) · The mid-field quote still opened a quoted field; it
   * only looked fixed because nothing closed it. A quoted cell further down
   * closed it, and the rows between were merged into one narration.
   */
  test("a mid-field quote is not closed by a quoted cell further down", () => {
    const text = [
      "Date,Narration,Amount",
      '01-09-2026,12" PIZZA,-200.00',
      "02-09-2026,SHOP B,-300.00",
      '03-09-2026,"CAFE, KOCHI",-400.00',
      "04-09-2026,SHOP D,-500.00",
    ].join("\n");
    const { result } = parseStatement(text);
    assert.deepEqual(result.records.map((r) => r.narration), ['12" PIZZA', "SHOP B", "CAFE, KOCHI", "SHOP D"]);
    assert.deepEqual(result.records.map((r) => r.amount), [-20000, -30000, -40000, -50000]);
    assert.deepEqual(parseDelimited('a,PIZZA "BIG" X,3'), [["a", 'PIZZA "BIG" X', "3"]]);
    // A space before an opening quote has always been allowed.
    assert.deepEqual(parseDelimited('a, "x,y",3'), [["a", " x,y", "3"]]);
  });

  test("a properly quoted multi-line narration still works", () => {
    const parsed = parseDelimited('a,b\n1,"x\ny"\n2,z');
    assert.deepEqual(parsed, [["a", "b"], ["1", "x\ny"], ["2", "z"]]);
  });
});

describe("headerSignature", () => {
  test("is stable across whitespace, case and punctuation", () => {
    assert.equal(
      headerSignature(["Date", "Narration", "Withdrawal Amt."]),
      headerSignature([" date ", "NARRATION", "withdrawal amt"]),
    );
  });

  test("differs between banks, so the right profile is picked", () => {
    assert.notEqual(
      headerSignature(["Date", "Narration", "Withdrawal Amt."]),
      headerSignature(["Transaction Date", "Transaction Remarks", "Withdrawal Amount"]),
    );
  });
});

describe("an unsigned amount with a Dr / Cr column beside it (IMPORTS-SCHEDULES-19)", () => {
  test("a Dr / Cr column decides the sign, and the balance's own Dr / Cr is left alone", () => {
    const { result, mapping } = parseStatement(`Sl. No.,Transaction Date,Value Date,Description,Chq / Ref No.,Amount,Dr / Cr,Balance,Dr / Cr
1,01-08-2026,01-08-2026,UPI/ZZFOOD/4312,UPI-4312,450.00,DR,99550.00,CR
2,02-08-2026,02-08-2026,NEFT SALARY ZZCORP,NEFT-1,85000.00,CR,184550.00,CR`);
    assert.equal(mapping?.direction, 6);
    assert.deepEqual(result.records.map((r) => r.amount), [-45000, 8500000]);
    assert.equal(result.records[0]!.raw.amount, "450.00 DR", "the word the bank wrote is kept");
  });

  test("a card file's Debit / Credit column", () => {
    const { result } = parseStatement(`Date,Transaction Description,Amount,Debit / Credit
03/08/2026,ZZ STORE,1299.00,Debit
05/08/2026,PAYMENT RECEIVED THANK YOU,5000.00,Credit`);
    assert.deepEqual(result.records.map((r) => r.amount), [-129900, 500000]);
  });

  test("a row whose Dr / Cr cell says neither is reported, not guessed", () => {
    const { result } = parseStatement(`Date,Description,Amount,Dr / Cr
03/08/2026,ZZ STORE,1299.00,Debit
04/08/2026,ZZ CAFE,240.00,`);
    assert.equal(result.records.length, 1);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0]!.reason, /money out \(Dr\) or in \(Cr\)/);
  });

  test("a signed amount column is left to its own signs", () => {
    const { result, mapping } = parseStatement(`Date,Narration,Amount,Balance,Dr / Cr
03-08-2026,ZZ SHOP,-450.00,1000.00,CR
04-08-2026,ZZ REFUND,120.00,1120.00,CR`);
    assert.equal(mapping?.direction, undefined);
    assert.deepEqual(result.records.map((r) => r.amount), [-45000, 12000]);
  });

  test("the mapping screen can name the column", () => {
    const mapping = mappingFromSelections({ headerRow: 0, date: 0, narration: 1, amount: 2, direction: 3 });
    assert.equal(mapping.direction, 3);
  });
});

describe("the transaction date over the value date (IMPORTS-SCHEDULES-20)", () => {
  test("a Value Date column before the Transaction Date column is not the date", () => {
    const { result, mapping } = parseStatement(`S No.,Value Date,Transaction Date,Cheque Number,Transaction Remarks,Withdrawal Amount (INR ),Deposit Amount (INR ),Balance (INR )
1,31/07/2026,01/08/2026,-,UPI/ZZFOOD/1234,450.00,0.00,"1,00,000.00"
2,02/08/2026,02/08/2026,-,NEFT/ZZSAL,0.00,"1,45,000.00","2,45,000.00"`);
    assert.equal(mapping?.date, 2);
    assert.equal(result.records[0]!.date, "2026-08-01");
  });

  test("a plain Date column wins over a value date, and a value date alone still serves", () => {
    assert.equal(guessMapping([["Value Date", "Date", "Narration", "Amount"]])?.date, 1);
    assert.equal(guessMapping([["Value Date", "Narration", "Amount"]])?.date, 0);
  });
});

describe("td 03-12 · a row wider than its header is refused, not read shifted", () => {
  test("an amount with unquoted lakh commas is an error row, not ₹1", () => {
    const { result } = parseStatement("Date,Narration,Amount\r\n15-11-2026,ZZ RENT,-1,23,456.78\r\n16-11-2026,ZZ TEA,-20.00\r\n");
    assert.deepEqual(result.records.map((r) => r.amount), [-2000], "only the well-formed row is read");
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0]!.reason, /more columns than the header/);
  });

  test("an amount column before the balance does not take the first fragment", () => {
    const { result } = parseStatement("Date,Narration,Amount,Balance\n15-11-2026,ZZ RENT,-1,500.00,98,500.00\n");
    assert.equal(result.records.length, 0);
    assert.equal(result.errors.length, 1);
  });

  test("trailing empty cells past the header are still read", () => {
    const { result } = parseStatement("Date,Narration,Amount\n15-11-2026,ZZ TEA,-20.00,,\n");
    assert.deepEqual(result.records.map((r) => r.amount), [-2000]);
    assert.equal(result.errors.length, 0);
  });
});

describe("td 03-12 · a date before 1950 is an error row", () => {
  test("15/11/1900 is not staged; 01/01/1950 and later still are", () => {
    const { result } = parseStatement(
      "Date,Narration,Amount\n15/11/1900,ZZ OLD,-10.00\n01/01/1950,ZZ EDGE,-5.00\n16/11/2026,ZZ TEA,-20.00\n",
    );
    assert.deepEqual(result.records.map((r) => r.date), ["1950-01-01", "2026-11-16"]);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0]!.reason, /"15\/11\/1900" is before 1950/);
  });
});
