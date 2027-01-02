import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseCasText } from "./cas.ts";
import { maskDigits } from "./cas-sections.ts";

/*
 * CAS-NPS / CAS-DEP · The NPS and bank-deposit sections of a depository CAS.
 *
 * No official sample of either is published. The CDSL NPS fixture follows the
 * layout an independent parser's fixtures were built from (see
 * cas-sections.ts): a CRA and PRAN line, a transaction block, then a holding
 * table whose scheme names wrap over two lines with the units and NAV between
 * them. The deposits fixtures are the shapes this reader accepts, not copies
 * of a real statement, because none exists yet. Every figure, name and number
 * here is invented.
 */

const CDSL_NPS = [
  "NPS-SP : PROT                PRAN ID : 110099887766",
  "            STATEMENT OF TRANSACTIONS FOR THE PERIOD FROM 01-04-2026 TO 31-10-2026",
  "02-May-2026   NPS TRUST- A/C ALPHA PENSION FUND MANAGEMENT LIMITED SCHEME G - TIER I   CR   17,828.64",
  "                          HOLDING STATEMENT AS ON 31-10-2026",
  "      Scheme Name                               Fund Manager                     Units           NAV",
  "NPS TRUST- A/C ALPHA PENSION FUND                ALPHA PENSION FUND MANAGEMENT",
  "                                                                            45,982.3138      27.6140",
  "MANAGEMENT LIMITED SCHEME G - TIER I             LIMITED",
  "NPS TRUST- A/C ALPHA PENSION FUND                ALPHA PENSION FUND MANAGEMENT",
  "                                                                            12,000.0000      50.0000",
  "MANAGEMENT LIMITED SCHEME E - TIER I             LIMITED",
  "NPS TRUST- A/C BETA PENSION FUND                 BETA PENSION FUND MANAGEMENT",
  "                                                                             2,000.0000      40.0000",
  "MANAGEMENT LIMITED SCHEME E - TIER II            LIMITED",
  "Portfolio Value ` 19,49,755.61 as on 31-10-2026",
].join("\n");

const DEMAT_AFTER = [
  "                       31-10-2026 HOLDING STATEMENT AS ON 31-10-2026",
  "      ISIN              Security                    Current Bal     Free Bal    Price      Value",
  "               ALPHA AMC LTD# ALPHA MF -",
  "INF000A01AA1   ALPHA GOLD FUND                1000.000      --     --        -- 1000.000  45.5230  45,523.00",
  "Portfolio Value ` 45,523.00 as on 31-10-2026",
].join("\n");

describe("CAS-NPS · a CDSL NPS section", () => {
  const s = parseCasText(`${CDSL_NPS}\n${DEMAT_AFTER}`);
  const nps = s.nps![0]!;

  test("one PRAN, three schemes across two tiers", () => {
    assert.equal(s.nps!.length, 1);
    assert.equal(nps.pranLast4, "7766");
    assert.equal(nps.cra, "PROT");
    assert.equal(nps.asOn, "2026-10-31");
    assert.deepEqual(nps.schemes.map((x) => [x.schemeClass, x.tier]), [["G", "I"], ["E", "I"], ["E", "II"]]);
  });

  test("units and NAV to four places, value from them, and the PFM named", () => {
    const g = nps.schemes[0]!;
    assert.equal(g.units, 459_823_138);
    assert.equal(g.nav, 27_614_000);
    assert.equal(g.value, 12_69_755_61, "45,982.3138 × 27.6140 = 12,69,755.61");
    assert.equal(g.pfm, "ALPHA PENSION FUND MANAGEMENT LIMITED");
    assert.equal(nps.schemes.reduce((t, x) => t + x.value, 0), nps.reportedValue);
  });

  test("the demat table after it, under the same heading, is still read as demat", () => {
    assert.deepEqual(s.schemes.map((x) => x.isin), ["INF000A01AA1"]);
  });

  test("its transactions are shown as not read, with the reason, never imported", () => {
    const txn = s.notRead!.filter((n) => /transactions are not imported/.test(n.reason));
    assert.equal(txn.length, 1);
  });

  test("the full PRAN is not kept anywhere in what the parser returns", () => {
    assert.ok(!JSON.stringify(s).includes("110099887766"));
  });
});

describe("CAS-NPS · what it will not guess", () => {
  test("a scheme with no tier is not read, and says why", () => {
    const s = parseCasText([
      "PRAN : 110011112222",
      "HOLDING STATEMENT AS ON 31-10-2026",
      "NPS TRUST- A/C GAMMA PENSION FUND SCHEME C        100.0000     20.0000",
      "Portfolio Value ` 2,000.00 as on 31-10-2026",
    ].join("\n"));
    assert.equal(s.nps![0]!.schemes.length, 0);
    assert.ok(s.notRead!.some((n) => /No tier/.test(n.reason)));
    assert.ok(s.notRead!.some((n) => /no scheme in it could be read/.test(n.reason)));
  });

  test("a one-line row whose value disagrees with units × NAV is not read", () => {
    const s = parseCasText([
      "National Pension System",
      "PRAN : XXXXXXXX2222",
      "HOLDING STATEMENT AS ON 31-10-2026",
      "GAMMA PENSION FUND SCHEME E - TIER I      100.0000     20.0000     9,999.00",
      "GAMMA PENSION FUND SCHEME C - TIER I      100.0000     20.0000     2,000.00",
      "Portfolio Value ` 2,000.00 as on 31-10-2026",
    ].join("\n"));
    const nps = s.nps![0]!;
    assert.equal(nps.pranLast4, "2222");
    assert.deepEqual(nps.schemes.map((x) => x.schemeClass), ["C"]);
    assert.ok(s.notRead!.some((n) => /does not come to the value/.test(n.reason)));
  });
});

describe("CAS-DEP · a bank deposits section (layout assumed)", () => {
  test("a table under a header row: every column by its heading", () => {
    const s = parseCasText([
      "BANK DEPOSITS AS ON 31-01-2027",
      "Bank                 Account No.        Type              Principal        Rate     Maturity       Balance",
      "Fictional Bank       XXXXXXXX4321       Fixed Deposit     1,00,000.00      7.10     15-06-2028     1,03,512.40",
      "Other Bank Ltd       XXXXXX9876         Savings                                                     52,310.00",
      "Total                                                                                              1,55,822.40",
    ].join("\n"));
    assert.equal(s.deposits!.length, 2);
    const [fd, sb] = s.deposits!;
    assert.deepEqual(fd, {
      bank: "Fictional Bank", type: "fd", last4: "4321", balance: 1_03_512_40,
      principal: 1_00_000_00, rateBp: 710, maturity: "2028-06-15", asOn: "2027-01-31",
    });
    assert.equal(sb!.type, "savings");
    assert.equal(sb!.balance, 52_310_00);
    assert.equal(sb!.bank, "Other Bank Ltd");
    assert.deepEqual(s.notRead, []);
  });

  test("Label : value blocks", () => {
    const s = parseCasText([
      "Deposit Accounts",
      "As on 31-01-2027",
      "Bank Name : Fictional Bank        Account Type : Recurring Deposit",
      "Account No : XX-5555              Balance : 24,000.00",
      "Bank Name : Fictional Bank        Account Type : Term Deposit",
      "Account No : ****6666             Balance : 2,00,000.00      Maturity Date : 01-Apr-2027",
    ].join("\n"));
    assert.deepEqual(s.deposits!.map((d) => [d.type, d.last4, d.balance, d.maturity]), [
      ["rd", "5555", 24_000_00, null],
      ["fd", "6666", 2_00_000_00, "2027-04-01"],
    ]);
  });

  test("several figures with no headings are not read rather than guessed", () => {
    const s = parseCasText([
      "BANK DEPOSITS",
      "Fictional Bank   FD   XXXX4321   1,00,000.00   1,03,512.40",
    ].join("\n"));
    assert.equal(s.deposits!.length, 0);
    assert.equal(s.notRead!.length, 1);
    assert.match(s.notRead![0]!.reason, /which is the balance/);
  });

  test("a deposit with no type, or no account digits, is not read", () => {
    const s = parseCasText([
      "Bank Deposits",
      "Bank            Account            Balance",
      "Fictional Bank  XXXX1234           5,000.00",
      "Fictional Bank  Savings            5,000.00",
    ].join("\n"));
    assert.equal(s.deposits!.length, 0);
    assert.deepEqual(s.notRead!.map((n) => n.reason), [
      "The kind of deposit (FD, RD, savings or current) is not printed.",
      "No account number (or its last four digits) could be read.",
    ]);
  });

  test("WEALTH-71 (23-12-2026) · a deposit row printed in whole rupees is shown as not read, not dropped", () => {
    const s = parseCasText([
      "BANK DEPOSITS AS ON 31-01-2027",
      "Bank                 Account No.        Type              Principal        Rate     Maturity       Balance",
      "Fictional Bank       XXXXXXXX4321       Fixed Deposit     100000           7        15-06-2028     103512",
      "Other Bank Ltd       XXXXXX9876         Savings                                                     52,310",
      "Deposits are reported by your banks through an Account Aggregator.",
    ].join("\n"));
    assert.equal(s.deposits!.length, 0);
    assert.equal(s.notRead!.length, 2, "both deposits are named; the wording under the table is not");
    assert.match(s.notRead![0]!.line, /Fictional Bank/);
    assert.match(s.notRead![0]!.reason, /balance could not be read/);
    assert.match(s.notRead![1]!.line, /Other Bank Ltd/);
  });

  test("WEALTH-80 (30-12-2026) · with no headings, a rate is not taken for the balance of a row printed in whole rupees", () => {
    const s = parseCasText([
      "BANK DEPOSITS AS ON 31-01-2027",
      "Fictional Bank       XXXXXXXX4321       Fixed Deposit     100000     7.10%     15-06-2028     103512",
      "Other Bank Ltd       XXXXXX9876         Savings     7.25     52310",
      "Third Bank           123456789012       Savings Account     52,310.00",
    ].join("\n"));
    assert.equal(s.deposits!.length, 1, "only the row whose one figure can be the balance is read");
    assert.equal(s.deposits![0]!.bank, "Third Bank");
    assert.equal(s.deposits![0]!.balance, 5231000);
    assert.equal(s.notRead!.length, 2);
    assert.match(s.notRead![0]!.line, /Fictional Bank/);
    assert.match(s.notRead![1]!.line, /Other Bank Ltd/);
    assert.match(s.notRead![0]!.reason, /which figure is the balance is not clear/);
  });

  test("WEALTH-90 (31-12-2026) · a whole-rupee amount beside a labelled account number, or written Rs. 52310 or 52310/-, is not passed over for the rate", () => {
    const s = parseCasText([
      "BANK DEPOSITS AS ON 31-01-2027",
      "Other Bank Ltd       A/c 123456789012       Savings     3.50     52310",
      "Fictional Bank       XXXXXX9876       Fixed Deposit     7.25     Rs. 52310",
      "Second Bank          ending 9876       Fixed Deposit     7.25     52310/-",
      "Third Bank           A/c 123456789012       Savings Account     52,310.00",
      "Fourth Bank          XXXXXX4321       Fixed Deposit     1,03,512.00     15 Jun 2028",
    ].join("\n"));
    assert.deepEqual(
      s.deposits!.map((d) => [d.bank, d.balance]),
      [["Third Bank", 5231000], ["Fourth Bank", 10351200]],
      "only a row whose one figure can be the balance is read; a date is not an amount",
    );
    assert.equal(s.notRead!.length, 3);
    for (const n of s.notRead!) assert.match(n.reason, /which figure is the balance is not clear/);
  });

  test("a fund with Deposit in its name is not a deposits heading", () => {
    const s = parseCasText("Fictional Banking and PSU Deposit Fund - Direct Growth\n");
    assert.equal(s.deposits!.length, 0);
  });

  test("long digit runs are masked in what is shown as not read", () => {
    assert.equal(maskDigits("A/c 001122334455 PRAN 110099887766"), "A/c ••••4455 PRAN ••••7766");
  });
});

describe("W23-15 · an NPS row with two figures under headings that name a value", () => {
  const section = (headings: string) => [
    "NPS-SP : PROT                PRAN ID : 110099887766",
    "                          HOLDING STATEMENT AS ON 31-10-2026",
    headings,
    "NPS TRUST- A/C ALPHA PENSION FUND MANAGEMENT LIMITED SCHEME E - TIER I   ALPHA PENSION FUND MANAGEMENT LIMITED     100.0000      2,000.00",
    "Portfolio Value ` 2,000.00 as on 31-10-2026",
  ].join("\n");

  test("Units and Value headings: the row is not read as units x NAV (Rs 2,00,000), and is listed with the reason", () => {
    const s = parseCasText(section("      Scheme Name                               Fund Manager                     Units           Value"));
    assert.deepEqual(s.nps![0]!.schemes, []);
    const row = s.notRead!.find((n) => /value and no NAV/.test(n.reason));
    assert.ok(row, "listed under not read");
    assert.match(row!.line, /SCHEME E - TIER I/);
  });

  test("Units and NAV headings, and no headings at all: two figures are units and NAV, as before", () => {
    for (const headings of ["      Scheme Name                               Fund Manager                     Units           NAV", ""]) {
      const s = parseCasText(section(headings));
      assert.deepEqual(s.nps![0]!.schemes.map((x) => x.value), [2_00_000_00]);
    }
  });

  test("Units, NAV and Value headings with all three figures still read", () => {
    const s = parseCasText([
      "NPS-SP : PROT                PRAN ID : 110099887766",
      "                          HOLDING STATEMENT AS ON 31-10-2026",
      "      Scheme Name                               Fund Manager                     Units     NAV     Value",
      "NPS TRUST- A/C ALPHA PENSION FUND MANAGEMENT LIMITED SCHEME E - TIER I   ALPHA PENSION FUND MANAGEMENT LIMITED     100.0000   20.0000   2,000.00",
      "Portfolio Value ` 2,000.00 as on 31-10-2026",
    ].join("\n"));
    assert.deepEqual(s.nps![0]!.schemes.map((x) => x.value), [2_000_00]);
  });
});
