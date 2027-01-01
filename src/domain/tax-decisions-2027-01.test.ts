/**
 * Decisions built on 01-01-2027 in the estimate: a house-property loss set
 * against capital gains, surcharge marginal relief where gains alone cross a
 * line, and a short-term loss split between slab-rated and special-rate gains.
 * Every figure is worked in the comment beside it.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import { estimateUnder, estimateWithLosses, type Deductions, type GainsContribution, type SpecialRateGains } from "./tax.ts";
import { setOff } from "./tax-losses.ts";

const none: Deductions = { s80c: 0 as Paise, s80d: 0 as Paise, s80dSenior: false, other: 0 as Paise, hra: null };
const special = (s111a: number, s112: number, s112a: number): SpecialRateGains => ({
  s111a: rupees(s111a), s111aBp: 2000, s112: rupees(s112), s112Bp: 1250,
  s112a: rupees(s112a), s112aBp: 1250, s112aExemption: rupees(1_25_000),
});
const gainsOf = (sp: SpecialRateGains, slab = 0): GainsContribution => ({
  addToSlabIncome: rupees(slab), slabRatedGain: rupees(slab), specialRateTax: 0 as Paise, special: sp,
});

describe("DEC-W30-1 · home loan interest beyond slab income is set against capital gains", () => {
  for (const fy of [2025, 2026]) {
    test(`${fy}: no other income, ₹1,50,000 of interest, a ₹10,00,000 111A gain`, () => {
      // 10,00,000 − 1,50,000 = 8,50,000; the unused ₹2,50,000 exemption leaves 6,00,000 at 20% = 1,20,000; + 4% = ₹1,24,800.
      const e = estimateUnder(fy, "old", 0 as Paise, { ...none, s24b: rupees(1_50_000) }, gainsOf(special(10_00_000, 0, 0)));
      assert.equal(e.total, rupees(1_24_800));
      assert.equal(e.homeLoanInterestAgainstGains, rupees(1_50_000));
      // It read ₹1,56,000, the figure with no home loan at all: (10,00,000 − 2,50,000) × 20% × 1.04.
      assert.equal(estimateUnder(fy, "old", 0 as Paise, none, gainsOf(special(10_00_000, 0, 0))).total, rupees(1_56_000));
    });
  }

  test("slab income takes it first, then 112 before 112A", () => {
    // ₹1,00,000 of interest income, ₹2,00,000 of home loan interest: slab income takes 1,00,000 and the other
    // 1,00,000 comes off the 112 gain (5,00,000 → 4,00,000). Unused exemption 2,50,000 → 1,50,000 at 12.5% = 18,750.
    // 112A: 3,00,000 − 1,25,000 = 1,75,000 at 12.5% = 21,875. 40,625 + 4% = ₹42,250 (it read ₹55,250).
    const e = estimateUnder(2026, "old", rupees(1_00_000), { ...none, salary: 0 as Paise, s24b: rupees(2_00_000) },
      gainsOf(special(0, 5_00_000, 3_00_000)));
    assert.equal(e.homeLoanInterestAgainstGains, rupees(1_00_000));
    assert.equal(e.taxable, 0);
    assert.equal(e.total, rupees(42_250));
    assert.equal(e.totalIncome, rupees(7_00_000));
  });

  test("interest over ₹2,00,000 stops at the cap, across slab income and gains together", () => {
    // ₹3,00,000 typed, ₹2,00,000 allowed; no other income: 111A 10,00,000 − 2,00,000 = 8,00,000; − 2,50,000 = 5,50,000 × 20% × 1.04 = ₹1,14,400.
    const e = estimateUnder(2026, "old", 0 as Paise, { ...none, s24b: rupees(3_00_000) }, gainsOf(special(10_00_000, 0, 0)));
    assert.equal(e.homeLoanInterest, rupees(2_00_000));
    assert.equal(e.homeLoanInterestAgainstGains, rupees(2_00_000));
    assert.equal(e.total, rupees(1_14_400));
  });

  test("slab income that covers the interest leaves the gains alone, and the new regime takes none", () => {
    const g = gainsOf(special(10_00_000, 0, 0));
    const d = { ...none, s24b: rupees(1_50_000) };
    const old = estimateUnder(2026, "old", rupees(10_00_000), d, g);
    assert.equal(old.homeLoanInterestAgainstGains, 0);
    // 10,00,000 − 50,000 − 1,50,000 = 8,00,000: 12,500 + 60,000 = 72,500; + 2,00,000 on the gain; × 1.04 = ₹2,83,400.
    assert.equal(old.total, rupees(2_83_400));
    const nw = estimateUnder(2026, "new", 0 as Paise, d, g);
    assert.equal(nw.homeLoanInterestAgainstGains, 0);
    // (10,00,000 − 4,00,000) × 20% × 1.04 = ₹1,24,800, the new regime's own figure with or without the loan.
    assert.equal(nw.total, estimateUnder(2026, "new", 0 as Paise, none, g).total);
  });

  test("a capital loss is set off inside its own head first; the interest meets what is left", () => {
    // 111A 10,00,000 less a ₹9,00,000 short-term loss = 1,00,000; the ₹1,50,000 of interest takes that, the rest is lost.
    const e = estimateWithLosses(2026, "old", 0 as Paise, { ...none, s24b: rupees(1_50_000) }, {
      ...gainsOf(special(10_00_000, 0, 0)), currentLosses: { stcl: rupees(9_00_000), ltcl: 0 as Paise },
    });
    assert.equal(e.homeLoanInterestAgainstGains, rupees(1_00_000));
    assert.equal(e.total, 0);
  });
});

describe("DEC-T31-4 · surcharge marginal relief where gains take income over a line", () => {
  const only = (fy: number, regime: "old" | "new", sp: SpecialRateGains, gross = 0) =>
    estimateUnder(fy, regime, rupees(gross), { ...none, salary: 0 as Paise }, gainsOf(sp));

  for (const fy of [2025, 2026]) {
    test(`${fy}: a 111A gain of ₹50,01,000 and nothing else costs ₹1,040 more than ₹50,00,000, not ₹95,910`, () => {
      // At ₹50,00,000: (50,00,000 − 4,00,000) × 20% = 9,20,000; × 1.04 = ₹9,56,800.
      assert.equal(only(fy, "new", special(50_00_000, 0, 0)).total, rupees(9_56_800));
      // At ₹50,01,000: tax 9,20,200, surcharge 10% = 92,020, together 10,12,220. Tax and surcharge may not pass
      // 9,20,000 + 1,000 = 9,21,000, so 91,220 of surcharge is relieved; 9,21,000 × 1.04 = ₹9,57,840.
      const e = only(fy, "new", special(50_01_000, 0, 0));
      assert.equal(e.surchargeRelief, rupees(91_220));
      assert.equal(e.surcharge, rupees(800));
      assert.equal(e.total, rupees(9_57_840));
    });
  }

  test("slab income gives what it has above the nil slab, the rest comes off the gain", () => {
    // ₹4,00,300 of interest and a ₹46,00,700 112 gain: ₹50,01,000. Slab tax 5% of 300 = 15; 112 tax 5,75,087.50;
    // surcharge 57,510.25. At ₹50,00,000 (slab 4,00,000, gain 46,00,000) the tax is 5,75,000, so tax and surcharge
    // stop at 5,76,000: × 1.04 = ₹5,99,040.
    const e = only(2026, "new", special(0, 46_00_700, 0), 4_00_300);
    assert.equal(e.total, rupees(5_99_040));
    assert.equal(e.surcharge + e.taxBeforeRebate + e.specialRateTax, rupees(5_76_000));
  });

  test("the ₹1 crore line under the old regime, crossed by a 112A gain", () => {
    // ₹1,00,01,000: less the unused ₹2,50,000 and the ₹1,25,000 exemption, 96,26,000 × 12.5% = 12,03,250; 15% = 1,80,487.50.
    // At ₹1 crore: 96,25,000 × 12.5% = 12,03,125, with 10% = 13,23,437.50. Limit 13,24,437.50; × 1.04 = 13,77,415 → ₹13,77,420 (s288B).
    const e = only(2026, "old", special(0, 0, 1_00_01_000));
    assert.equal(e.total, rupees(13_77_420));
    // Without relief: (12,03,250 + 1,80,487.50) × 1.04 = 14,39,087 → ₹14,39,090.
    assert.equal(e.surchargeRelief, rupees(59_300));
  });

  test("the lowest-taxed gain is the one taken off: 112A within its exemption gives no relief to lose", () => {
    // 111A ₹49,00,000 and 112A ₹1,01,000 with ₹4,00,000 of slab income: ₹54,01,000, which is 4,01,000 over.
    // The 112A gain, inside its ₹1,25,000 exemption, goes first and takes no tax with it.
    const e = only(2026, "new", special(49_00_000, 0, 1_01_000), 4_00_000);
    // Tax 9,80,000; surcharge 98,000. Excess 4,01,000: 1,01,000 off 112A (untaxed), 3,00,000 off 111A (60,000 less tax).
    // Limit = 9,20,000 + 4,01,000 = 13,21,000 > 10,78,000, so no relief.
    assert.equal(e.surchargeRelief, 0);
    assert.equal(e.total, rupees(11_21_120));
  });

  test("far above the line none is due", () => {
    assert.equal(only(2026, "new", special(80_00_000, 0, 0)).surchargeRelief, 0);
  });
});

describe("DEC-T31-5 · a short-term loss split between slab-rated and special-rate gains", () => {
  const input = (): GainsContribution => ({
    ...gainsOf(special(0, 20_00_000, 0), 20_00_000), currentLosses: { stcl: rupees(15_00_000), ltcl: 0 as Paise },
  });

  for (const fy of [2025, 2026]) {
    test(`${fy}, new regime: ₹8,00,000 against the slab-rated gain and ₹7,00,000 against the 112 gain`, () => {
      const e = estimateWithLosses(fy, "new", 0 as Paise, none, input());
      // Slab income 20,00,000 − 8,00,000 = 12,00,000: 20,000 + 40,000 = 60,000. 112: 13,00,000 × 12.5% = 1,62,500.
      // 2,22,500 × 1.04 = ₹2,31,400. (Total income is ₹25,00,000, so no rebate.)
      assert.equal(e.total, rupees(2_31_400));
      const w = e.lossSetOff!;
      assert.deepEqual(w.lines.map((l) => [l.kind, l.against, l.amount]), [
        ["stcl", "slab", rupees(8_00_000)], ["stcl", "s112", rupees(7_00_000)],
      ]);
      assert.equal(w.splitAtSlabIncome, rupees(12_00_000));
      assert.deepEqual(w.after, { slab: rupees(12_00_000), s111a: 0, s112: rupees(13_00_000), s112a: 0 });
      assert.deepEqual(w.carryForward, []);
      // Whole orders gave, at best, all of it against the slab-rated gain: slab 5,00,000 → 5,000; 112 2,50,000; × 1.04 = ₹2,65,200.
      assert.equal(estimateUnder(fy, "new", 0 as Paise, none, gainsOf(special(0, 20_00_000, 0), 5_00_000)).total, rupees(2_65_200));
    });
  }

  test("old regime: the whole loss against the slab-rated gain is already the least, and no split is named", () => {
    const e = estimateWithLosses(2026, "old", 0 as Paise, none, input());
    // Slab 5,00,000 → 12,500; 112 20,00,000 × 12.5% = 2,50,000; 2,62,500 × 1.04 = ₹2,73,000.
    assert.equal(e.total, rupees(2_73_000));
    assert.equal(e.lossSetOff!.splitAtSlabIncome, null);
    assert.deepEqual(e.lossSetOff!.after, { slab: rupees(5_00_000), s111a: 0, s112: rupees(20_00_000), s112a: 0 });
  });

  test("a split never leaves a loss unused while a gain remains, and never changes what is carried forward", () => {
    // Slab-rated ₹10,00,000, 112 ₹2,00,000, loss ₹8,00,000 stopped at ₹3,00,000 against the slab-rated gain:
    // 3,00,000 there, 2,00,000 against 112, and the other 3,00,000 has nowhere else to go.
    const r = setOff(2026, { slab: 10_00_000, s111a: 0, s112: 2_00_000, s112a: 0 }, { stcl: 8_00_000, ltcl: 0 }, [],
      { st: ["slab", "s112", "s111a", "s112a"], lt: ["s112", "s112a"] }, 3_00_000);
    assert.deepEqual(r.gains, { slab: 4_00_000, s111a: 0, s112: 0, s112a: 0 });
    assert.deepEqual(r.lines.map((l) => [l.against, l.amount]), [["slab", 6_00_000], ["s112", 2_00_000]]);
    assert.equal(r.left[0]!.stcl, 0);
    // This year's loss and a brought-forward one share the one limit.
    const two = setOff(2026, { slab: 10_00_000, s111a: 0, s112: 20_00_000, s112a: 0 }, { stcl: 2_00_000, ltcl: 0 },
      [{ originFy: 2024, stcl: 5_00_000, ltcl: 0 }], { st: ["slab", "s112", "s111a", "s112a"], lt: ["s112", "s112a"] }, 3_00_000);
    assert.deepEqual(two.gains, { slab: 7_00_000, s111a: 0, s112: 16_00_000, s112a: 0 });
  });

  test("losses larger than every gain: the split changes nothing and the carry-forward is the same", () => {
    const g: GainsContribution = { ...gainsOf(special(0, 5_00_000, 0), 20_00_000), currentLosses: { stcl: rupees(40_00_000), ltcl: 0 as Paise } };
    const e = estimateWithLosses(2026, "new", 0 as Paise, none, g);
    assert.equal(e.total, 0);
    assert.deepEqual(e.lossSetOff!.carryForward, [{ originFy: 2026, stcl: rupees(15_00_000), ltcl: 0 }]);
    assert.equal(e.lossSetOff!.splitAtSlabIncome, null);
  });
});
