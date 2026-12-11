/**
 * ENGINE-1 (weekly 09-12-2026) · A deposit kept in a currency with other than
 * two decimals (KWD, BHD, OMR with three; JPY with none) and valued from its
 * terms is counted at the right rupee figure.
 *
 * Its terms are worked out in the account's own minor units (fils, yen), as
 * its opening balance and register are, but the figure was multiplied by the
 * rate as if it were hundredths: a KWD 1,000 fixed deposit at 275 counted as
 * ₹27,50,000 in net worth, FIRE and the allocation, and ¥10,00,000 at 0.56 as
 * ₹5,600. A principal typed on the deposit form was also read with two
 * decimals whatever the account's currency, so "1000.000" for a KWD deposit
 * was refused and ¥10,00,000 was stored as 10,00,00,000 yen.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { setDepositTerms, getDepositTerms } from "../domain/deposits.ts";
import { recordFxRate, valuationInBase } from "../domain/assets.ts";
import { netWorthStatement, assetAllocation } from "../domain/networth.ts";

const ravi = { memberId: "m-ravi", source: "ui" as const };

const CASES = [
  // code, rate, native minor units of 1,000 / 10,00,000, rupees in paise
  ["KWD", 275, 1_000_000, "1000.000", 2_75_000_00],
  ["JPY", 0.56, 1_000_000, "1000000", 5_60_000_00],
  ["USD", 85, 1_000_00, "1000.00", 85_000_00],
] as const;

for (const [code, rate, native, typed, paise] of CASES) {
  describe(`ENGINE-1 · a ${code} deposit valued from its terms`, () => {
    test("net worth, the allocation and valuationInBase count it at the rate, once", () => {
      const db = freshDb();
      seedMember(db, "m-ravi", "Ravi");
      recordFxRate(db, { base: code, quote: "INR", rate, asOf: "2026-01-01", source: "t" });
      const before = netWorthStatement(db, "2026-06-15").netWorth;
      const fd = createAccount(db, ravi, {
        name: "Fictional foreign FD", kind: "tracking", subtype: "fixed-deposit", currency: code,
        openingDate: "2026-06-15", openingBalance: native,
      });
      setDepositTerms(db, ravi, fd.id, {
        kind: "fd", principal: native, rateBp: 710, startDate: "2026-06-15", maturityDate: "2028-06-15",
      }, "2026-06-15");
      const valued = valuationInBase(db, { id: fd.id, currency: code }, "2026-06-15")!;
      assert.equal(valued.source, "terms");
      assert.equal(valued.value, paise, "the terms' figure in rupees");
      assert.equal(netWorthStatement(db, "2026-06-15").netWorth - before, paise, "net worth");
      const cash = assetAllocation(db, "2026-06-15", "INR", { multiCurrency: true })
        .byClass.find((s) => s.key === "cash")!;
      assert.equal(cash.value, paise, "allocation");
    });

    test(`a principal typed as ${typed} on the deposit form is ${native} minor units`, async () => {
      const db = freshDb();
      seedMember(db, "m-ravi", "Ravi");
      seedMember(db, "m-priya", "Priya");
      const fd = createAccount(db, ravi, {
        name: "Fictional foreign FD", kind: "tracking", subtype: "fixed-deposit", currency: code,
        openingDate: "2026-06-15", openingBalance: native,
      });
      const app = await startTestApp(db, { memberId: "m-ravi", config: { features: { multiCurrency: true } } });
      try {
        const r = await app.post(`/accounts/${fd.id}/deposit`, {
          deposit_kind: "fd", deposit_principal: typed, deposit_rate: "7",
          deposit_start_date: "2026-06-15", deposit_maturity_date: "2028-06-15",
          deposit_compounding: "", deposit_payout: "cumulative",
        });
        assert.equal(r.status, 303, await r.text());
        assert.equal(getDepositTerms(db, fd.id)!.principal, native);
      } finally {
        await app.close();
      }
    });
  });
}
