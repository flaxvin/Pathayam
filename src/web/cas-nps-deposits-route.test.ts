/**
 * CAS-NPS / CAS-DEP · The CAS import screens with an NPS holding, bank deposits
 * and lines that could not be read. Every figure and name is invented.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryAll } from "../db/db.ts";
import { safeGoldPdf } from "../import/safegold.test-data.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const CAS = `
NPS-SP : PROT                PRAN ID : 110099887766
HOLDING STATEMENT AS ON 31-10-2026
ALPHA PENSION FUND SCHEME G - TIER I      10,000.0000     20.0000
BETA PENSION FUND SCHEME E - TIER II       1,000.0000     50.0000
GAMMA PENSION FUND SCHEME C               100.0000     10.0000
BANK DEPOSITS AS ON 31-10-2026
Bank                 Account No.        Type              Balance
Fictional Bank       XXXXXX9876         Fixed Deposit     2,00,000.00
`;

describe("CAS-NPS · importing a statement with only NPS and deposits", () => {
  test("no investment account is needed; the review shows both, and what was not read", async () => {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const upload = await (await app.get("/portfolio/cas")).text();
      assert.match(upload, /only\s+the statement's NPS and bank deposits can be imported/);

      const form = new FormData();
      form.set("statement", new Blob([safeGoldPdf(CAS)], { type: "application/pdf" }), "cas.pdf");
      const page = await (await app.get("/portfolio/cas", {
        method: "POST", body: form, headers: { Origin: app.baseUrl },
      })).text();
      assert.match(page, /PRAN ending 7766/);
      assert.doesNotMatch(page, /110099887766/, "the PRAN is never shown whole");
      assert.match(page, /Not read/);
      assert.match(page, /No tier \(I or II\) is printed/);
      assert.match(page, /A new FD account will be added/);
      const token = /name="token" value="([^"]+)"/.exec(page)?.[1];
      assert.ok(token);

      const ok = await app.post("/portfolio/cas/confirm", {}, {
        body: new URLSearchParams([
          ["token", token], ["nps", "0"], ["nps_target_0", "new"], ["nps_sector_0", "government"], ["deposit", "0"],
        ]).toString(),
      });
      assert.equal(ok.status, 303);
      assert.deepEqual(queryAll(db, `SELECT pran_last4, sector FROM nps_accounts`).map((r) => ({ ...r })), [
        { pran_last4: "7766", sector: "government" },
      ]);
      assert.equal(queryAll(db, `SELECT 1 FROM nps_scheme_balances`).length, 2);
      assert.equal(queryAll(db, `SELECT 1 FROM accounts WHERE subtype = 'fixed-deposit' AND last4 = '9876'`).length, 1);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});
