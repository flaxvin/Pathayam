/**
 * ENGINE-2 · Marginal relief on the surcharge. Where income crosses ₹50 lakh,
 * ₹1 crore, ₹2 crore or ₹5 crore, tax and surcharge together may exceed those
 * on income of exactly that amount by no more than the income above it
 * [verified 03-12-2026, incometaxindia.gov.in "Tax rates", individuals, AY
 * 2025-26 and AY 2026-27]. ₹100 over ₹50 lakh of new-regime income cost
 * ₹1,12,350 more tax before.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import { estimateUnder } from "./tax.ts";

const none = { s80c: 0 as Paise, s80d: 0 as Paise, s80dSenior: false, other: 0 as Paise, hra: null };
// New-regime salary: the ₹75,000 standard deduction comes off.
const salaryFor = (taxable: number) => rupees(taxable + 75_000);

describe("ENGINE-2 · marginal relief on surcharge", () => {
  for (const fy of [2025, 2026]) {
    test(`FY ${fy}: ₹100 over ₹50 lakh costs ₹100 of tax and surcharge, not ₹1,08,103`, () => {
      const at = estimateUnder(fy, "new", salaryFor(50_00_000), none);
      const over = estimateUnder(fy, "new", salaryFor(50_00_100), none);
      assert.equal(at.surcharge, 0);
      assert.equal(over.taxable, rupees(50_00_100));
      assert.equal(over.taxBeforeRebate + over.surcharge, at.taxBeforeRebate + rupees(100));
      assert.equal(over.surcharge, rupees(70));
      assert.equal(over.surchargeRelief, rupees(1_07_933));
      assert.equal(over.total, rupees(11_23_300));
    });

    test(`FY ${fy}: ₹100 over ₹1 crore is held to the 10% band's figure plus ₹100`, () => {
      const at = estimateUnder(fy, "new", salaryFor(1_00_00_000), none);
      const over = estimateUnder(fy, "new", salaryFor(1_00_00_100), none);
      assert.equal(
        over.taxBeforeRebate + over.surcharge,
        at.taxBeforeRebate + at.surcharge + rupees(100),
      );
    });

    test(`FY ${fy}: well above a threshold there is no relief, and tax never falls as income rises`, () => {
      const far = estimateUnder(fy, "new", salaryFor(60_00_000), none);
      assert.equal(far.surchargeRelief, 0);
      let last = 0;
      for (let t = 49_90_000; t <= 53_00_000; t += 1_000) {
        const e = estimateUnder(fy, "new", salaryFor(t), none);
        assert.ok(e.total >= last, `total fell at ₹${t}`);
        last = e.total;
      }
    });
  }
});
