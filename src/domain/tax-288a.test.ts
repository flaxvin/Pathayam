/**
 * ENGINE-1 · Total income is rounded to the nearest ₹10 before tax is worked
 * out on it: paise dropped first, then a last digit of 5 or more goes up, less
 * goes down. s288A of the 1961 Act (FY 2025-26) and s516 of the Income-tax
 * Act, 2025 (FY 2026-27) [verified 02-12-2026, incometaxindia.gov.in "How to
 * round off total income before computing tax liability?" and "Section 516"].
 *
 * Without it the old regime's ₹5,00,000 87A ceiling missed by a few rupees or
 * paise: total income ₹5,00,004 is ₹5,00,000 in law and pays nothing, but was
 * shown ₹13,000.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import { estimateUnder } from "./tax.ts";

const none = { s80c: 0 as Paise, s80d: 0 as Paise, s80dSenior: false, other: 0 as Paise, hra: null };

describe("s288A / s516: total income rounded to the nearest ten rupees", () => {
  for (const fy of [2025, 2026]) {
    test(`FY ${fy}: old regime, ₹5,00,004 of total income takes the 87A rebate`, () => {
      // Gross 5,50,004 less the ₹50,000 standard deduction.
      const e = estimateUnder(fy, "old", rupees(550_004), none);
      assert.equal(e.totalIncome, rupees(500_000));
      assert.equal(e.taxable, rupees(500_000));
      assert.equal(e.total, 0);
    });

    test(`FY ${fy}: paise are dropped before rounding (₹5,00,004.99 is ₹5,00,000)`, () => {
      const e = estimateUnder(fy, "old", (rupees(550_004) + 99) as Paise, none);
      assert.equal(e.totalIncome, rupees(500_000));
      assert.equal(e.total, 0);
    });

    test(`FY ${fy}: a last digit of 5 rounds up`, () => {
      const e = estimateUnder(fy, "old", rupees(750_005), none);
      assert.equal(e.totalIncome, rupees(700_010));
      // 12,500 + 20% of 2,00,010 = 52,502; + 4% cess = 54,602.08 → ₹54,600.
      assert.equal(e.taxBeforeRebate, rupees(52_502));
      assert.equal(e.total, rupees(54_600));
    });
  }

  test("special-rate gains: the rounding lands on total income, not on each part", () => {
    const gains = {
      addToSlabIncome: 0 as Paise,
      special: {
        s111a: rupees(100_003), s111aBp: 2000, s112: 0 as Paise, s112Bp: 1250,
        s112a: 0 as Paise, s112aBp: 1250, s112aExemption: rupees(125_000),
      },
    } as unknown as Parameters<typeof estimateUnder>[4];
    // Slab income 10,00,004 + 111A 1,00,003 = 11,00,007 → 11,00,010.
    const e = estimateUnder(2026, "old", rupees(1_050_004), none, gains);
    assert.equal(e.totalIncome, rupees(1_100_010));
  });
});

test("with no slab income left, the gains' total is still rounded (₹5,00,003 of 111A takes the old rebate)", () => {
  const gains = {
    addToSlabIncome: 0 as Paise,
    special: {
      s111a: rupees(500_003), s111aBp: 2000, s112: 0 as Paise, s112Bp: 1250,
      s112a: 0 as Paise, s112aBp: 1250, s112aExemption: rupees(125_000),
    },
  } as unknown as Parameters<typeof estimateUnder>[4];
  const e = estimateUnder(2026, "old", 0 as Paise, none, gains);
  assert.equal(e.totalIncome, rupees(500_000));
  // Total income ₹5,00,000 is within the old 87A ceiling, so the ₹12,500
  // rebate comes off the 111A tax (the old regime allows that).
  assert.equal(e.rebate, rupees(12_500));
});
