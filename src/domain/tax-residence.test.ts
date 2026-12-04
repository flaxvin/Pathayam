/**
 * NRI-2 · A non-resident's estimate: no 87A rebate or its marginal relief
 * (s156(1), Income-tax Act, 2025: "an individual resident in India",
 * incometaxindia.gov.in/w/section-156-84), the old regime's under-60 table
 * whatever the age (Finance Act 2026, First Schedule: the senior tables are for
 * "every individual, being a resident in India", /w/first-schedule-104), and
 * no basic exemption set against special-rate gains. Read 04-12-2026.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import { estimateUnder, type Deductions } from "./tax.ts";

const none: Deductions = { s80c: 0, s80d: 0, s80dSenior: false, other: 0, hra: null };

describe("NRI-2 · residence in the estimate", () => {
  test("₹10,00,000 of salary under the new regime: nil for a resident, slab tax for a non-resident", () => {
    const resident = estimateUnder(2026, "new", rupees(10_00_000), none);
    assert.equal(resident.total, 0);
    const nr = estimateUnder(2026, "new", rupees(10_00_000), { ...none, residentStatus: "non-resident" });
    assert.equal(nr.rebate, 0);
    assert.ok(nr.total > 0);
  });

  test("an RNOR keeps the rebate", () => {
    assert.equal(estimateUnder(2026, "new", rupees(10_00_000), { ...none, residentStatus: "rnor" }).total, 0);
  });

  test("no marginal relief just over ₹12,00,000 for a non-resident", () => {
    const r = estimateUnder(2026, "new", rupees(12_85_000), { ...none, residentStatus: "non-resident" });
    assert.equal(r.marginalRelief, 0);
  });

  test("a non-resident aged 65 is taxed on the under-60 table under the old regime", () => {
    const senior = estimateUnder(2026, "old", rupees(8_50_000), { ...none, ageBand: "senior" });
    const nr = estimateUnder(2026, "old", rupees(8_50_000), { ...none, ageBand: "senior", residentStatus: "non-resident" });
    assert.equal(nr.ageBand, null);
    assert.ok(nr.total > senior.total);
  });

  test("a non-resident senior gets 80TTA on savings interest, not 80TTB", () => {
    const r = estimateUnder(2026, "old", rupees(8_00_000), {
      ...none, senior: true, interestSavings: rupees(20_000), interestDeposits: rupees(40_000), residentStatus: "non-resident",
    });
    assert.equal(r.interestSection, "80TTA");
    assert.equal(r.interestDeduction, rupees(10_000));
  });
});
