/**
 * CASJAN · What the January statement needs, built before it arrives: folios
 * with nothing left folded away, deposits linked rather than duplicated, NPS
 * schemes under PFRDA's new names, and solution-oriented schemes merged
 * without a sale. Every name and figure here is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { createAssetAccount } from "../domain/assets.ts";
import { parseCasText } from "./cas.ts";
import { planCasImport } from "./cas-plan.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };

function household() {
  const db = freshHousehold();
  const funds = createAssetAccount(db, ravi, { name: "Mutual funds", subtype: "investment", openingDate: "2026-01-01" }).id;
  return { db, funds };
}

describe("CASJAN-4 · folios with no units left", () => {
  const FOLIOS = `
Folio No: 1111
Sold Out Fund - Direct Plan - Growth
ISIN: INF000A01ZZ9
Closing Unit Balance: 0.000
Folio No: 2222
Still Held Fund - Direct Plan - Growth
ISIN: INF000A01YY8
05/12/2026  Purchase  5,000.00  100.000  50.0000  100.000
Closing Unit Balance: 100.000
Folio No: 3333
Emptied This Month Fund - Direct Plan - Growth
ISIN: INF000A01XX7
05/12/2026  Purchase  5,000.00  100.000  50.0000  100.000
20/12/2026  Redemption  5,100.00  100.000  51.0000  0.000
Closing Unit Balance: 0.000
`;

  test("a folio at nil with nothing new is marked; one emptied by this statement is not", () => {
    const { db, funds } = household();
    const plan = planCasImport(db, parseCasText(FOLIOS), funds, RAVI);
    assert.deepEqual(plan.schemes.map((s) => [s.scheme.folio, s.zeroBalance]), [
      ["1111", true], ["2222", false], ["3333", false],
    ]);
  });
});

describe("CASJAN-3 · the deposits reader, for a layout nobody has published", () => {
  test("headings in the plain ways of saying it, with a date or Account Aggregator note in either order", () => {
    for (const heading of [
      "Bank Deposits", "BANK DEPOSIT ACCOUNTS", "Fixed Deposits", "Term Deposits as on 31-01-2027",
      "Deposits held with Banks", "Summary of Bank Deposits",
      "Bank Deposits (through Account Aggregator)", "Deposit Accounts as on 31-01-2027 - via Account Aggregator",
      "Bank Deposits via Account Aggregator as on 31-01-2027",
    ]) {
      const s = parseCasText([
        heading,
        "Bank                 Account No.        Type              Balance",
        "Fictional Bank       XXXXXXXX4321       Fixed Deposit     1,00,000.00",
      ].join("\n"));
      assert.equal(s.deposits!.length, 1, heading);
    }
  });

  test("a fund or a sentence that mentions deposits is still not a heading", () => {
    for (const line of [
      "Fictional Banking and PSU Deposit Fund - Direct Growth",
      "Fixed Deposits are not covered by this statement",
    ]) {
      assert.equal(parseCasText(`${line}\n`).deposits!.length, 0, line);
    }
  });

  test("Account Aggregator's own words for the kinds, and its ISO dates", () => {
    const s = parseCasText([
      "Bank Deposits",
      "FIP Name           Masked Account Number   Account Type          Current Balance   Maturity Date",
      "Fictional Bank     XXXXXXXX4321            TERM_DEPOSIT          1,03,512.40       2028-06-15",
      "Fictional Bank     XXXXXXXX5555            RECURRING_DEPOSIT        24,000.00      2027-12-01",
      "Fictional Bank     XXXXXXXX7777            SAVINGS                  52,310.00",
    ].join("\n"));
    assert.deepEqual(s.deposits!.map((d) => [d.type, d.last4, d.balance, d.maturity]), [
      ["fd", "4321", 1_03_512_40, "2028-06-15"],
      ["rd", "5555", 24_000_00, "2027-12-01"],
      ["savings", "7777", 52_310_00, null],
    ]);
    assert.deepEqual(s.notRead, []);
  });

  test("what a deposit pays at maturity is never taken for its balance or its maturity date", () => {
    const s = parseCasText([
      "Bank Deposits as on 31-01-2027",
      "Bank            Account No.     Type            Principal      Maturity Date   Maturity Amount   Balance",
      "Fictional Bank  XXXXXX4321      Fixed Deposit   1,00,000.00    15-06-2028      1,15,860.00       1,03,512.40",
    ].join("\n"));
    const [fd] = s.deposits!;
    assert.equal(fd!.balance, 1_03_512_40);
    assert.equal(fd!.principal, 1_00_000_00);
    assert.equal(fd!.maturity, "2028-06-15");
  });

  test("a column this reader does not know keeps its cells to itself", () => {
    const s = parseCasText([
      "Bank Deposits as on 31-01-2027",
      "Bank            Account Holder        Account No.     Type            Balance",
      "Fictional Bank  RAVI KUMAR            XXXXXX4321      Fixed Deposit   1,03,512.40",
    ].join("\n"));
    assert.equal(s.deposits![0]!.bank, "Fictional Bank", "the holder's name is not part of the bank's");
  });

  test("Label : value blocks with AA's labels and a bracketed unit in the label", () => {
    const s = parseCasText([
      "Deposit Accounts (through Account Aggregator)",
      "FIP Name : Fictional Bank         Deposit Type : TERM_DEPOSIT",
      "Masked Account Number : XXXXXXXX6666",
      "Balance (₹) : 2,00,000.00         Maturity Amount : 2,31,000.00",
      "Maturity Date : 01-Apr-2027       Opening Date : 01-Apr-2025",
    ].join("\n"));
    assert.deepEqual(s.deposits!.map((d) => [d.bank, d.type, d.last4, d.balance, d.maturity]), [
      ["Fictional Bank", "fd", "6666", 2_00_000_00, "2027-04-01"],
    ]);
  });
});
