/**
 * td 03-12 · Import nits in the CAS and AIS readers.
 *
 * P3 · A bracketed or minus figure in a CAS deposit or NPS row is negative,
 * and no deposit or holding is: it is shown as not read. "(12,345.00)" was
 * read as +₹12,345.
 * P4 · A figure past what paise hold exactly ("99999999999999999999", 1e22
 * paise) is not an amount. It was stored as a REAL. Every figure is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseCasText } from "./cas.ts";
import { parseAisText } from "./ais.ts";
import { aisText, sampleAis } from "./ais.test-data.ts";

const deposits = (balance: string) => parseCasText([
  "BANK DEPOSITS AS ON 31-01-2027",
  "Bank                 Account No.        Type              Balance",
  `Fictional Bank       XXXXXXXX4321       Fixed Deposit     ${balance}`,
].join("\n"));

describe("td 03-12 · CAS deposit and NPS figures", () => {
  test("a bracketed deposit balance is not read as a positive one", () => {
    const s = deposits("(12,345.00)");
    assert.equal(s.deposits!.length, 0);
    assert.match(s.notRead![0]!.reason, /negative/);
  });

  test("a deposit balance too large for paise is not read", () => {
    const s = deposits("99999999999999999999.00");
    assert.equal(s.deposits!.length, 0);
    assert.match(s.notRead![0]!.reason, /too large/);
  });

  test("an ordinary balance still reads", () => {
    assert.equal(deposits("12,345.00").deposits![0]!.balance, 12_345_00);
  });

  test("an NPS scheme with a bracketed figure is not read", () => {
    const s = parseCasText([
      "NPS-SP : PROT                PRAN ID : 110099887766",
      "                          HOLDING STATEMENT AS ON 31-10-2026",
      "      Scheme Name                               Fund Manager                     Units           NAV",
      "NPS TRUST- A/C ALPHA PENSION FUND                ALPHA PENSION FUND MANAGEMENT",
      "                                                                            (2,000.0000)     40.0000",
      "MANAGEMENT LIMITED SCHEME E - TIER I             LIMITED",
      "Portfolio Value ` 80,000.00 as on 31-10-2026",
    ].join("\n"));
    assert.equal(s.nps![0]!.schemes.length, 0);
    assert.ok(s.notRead!.some((n) => /negative/.test(n.reason)));
  });
});

describe("td 03-12 · AIS figures", () => {
  test("an amount too large for paise is not read as one", () => {
    const s = parseAisText(aisText(sampleAis({ extra: [["6", "SFT-005", "Time deposits", "SAMPLE BANK", "1", "99999999999999999999"]] })));
    assert.equal(s.lines.find((l) => l.code === "SFT-005"), undefined);
    assert.deepEqual(s.notRead.find((n) => n.part === "SFT information"), { part: "SFT information", lines: 1 });
  });
});
