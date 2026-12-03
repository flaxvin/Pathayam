/**
 * LOSSES-1 · Capital losses set off within the year (s108(2) of the
 * Income-tax Act, 2025; old s70) and carried forward eight tax years (s111;
 * old s74), each checked against the arithmetic by hand.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import { estimateTax, type GainsContribution } from "./tax.ts";
import { taxOnGains, type GainsBuckets } from "./capital-gains-tax.ts";
import { setOff, carriedInto, inTime, ALL_ORDERS, lastYearUsable } from "./tax-losses.ts";

const FY = 2026;
const none = { s80c: 0 as Paise, s80d: 0 as Paise, s80dSenior: false, other: 0 as Paise, hra: null };

function buckets(b: Partial<Record<"equityLong" | "equityShort" | "otherLong" | "slabRated", number>>): GainsBuckets {
  return {
    equityLong: rupees(b.equityLong ?? 0), equityShort: rupees(b.equityShort ?? 0),
    otherLong: rupees(b.otherLong ?? 0), slabRated: rupees(b.slabRated ?? 0),
    unclassified: 0 as Paise, unclassifiedReasons: [],
  } as GainsBuckets;
}

function contribution(b: Parameters<typeof buckets>[0], broughtForward: GainsContribution["broughtForward"] = []): GainsContribution {
  const g = taxOnGains(FY, buckets(b));
  return { ...g, broughtForward };
}

describe("the losses a year's heads report", () => {
  test("a head below zero is a loss of its term; the heads themselves are floored", () => {
    const g = taxOnGains(FY, buckets({ equityShort: -2_00_000, slabRated: -10_000, otherLong: -50_000, equityLong: 3_00_000 }));
    assert.equal(g.currentLosses.stcl, rupees(2_10_000));
    assert.equal(g.currentLosses.ltcl, rupees(50_000));
    assert.equal(g.special!.s111a, 0);
    assert.equal(g.special!.s112a, rupees(3_00_000));
  });
});

describe("set-off within the year", () => {
  test("a short-term loss goes against a long-term gain when that is all there is", () => {
    // ₹10,00,000 salary (new regime); 112 gain ₹3,00,000; STCL ₹2,00,000.
    // ₹1,00,000 of the 112 gain is left, at 12.5%: ₹12,500 more than salary alone.
    const e = estimateTax(FY, rupees(10_00_000), none, contribution({ equityShort: -2_00_000, otherLong: 3_00_000 }));
    const salaryOnly = estimateTax(FY, rupees(10_00_000), none, null);
    const w = e.new.lossSetOff!;
    assert.deepEqual(w.lines.map((l) => [l.kind, l.against, l.amount]), [["stcl", "s112", rupees(2_00_000)]]);
    assert.equal(w.after.s112, rupees(1_00_000));
    assert.ok(e.new.total > salaryOnly.new.total);
    assert.equal(e.new.specialRateTax, rupees(12_500));
    assert.deepEqual(w.carryForward, []);
  });

  test("a short-term loss goes against the gain taxed highest: a 30% slab-rated gain before a 20% 111A one", () => {
    const e = estimateTax(FY, rupees(30_00_000), none, contribution({ equityShort: 1_00_000, slabRated: 1_00_000 }));
    // No loss here: the two are gains. Now with an extra ₹1,00,000 short-term loss on a third holding.
    const g = taxOnGains(FY, buckets({ equityShort: 1_00_000, slabRated: 1_00_000 }));
    const withLoss: GainsContribution = { ...g, currentLosses: { stcl: rupees(1_00_000), ltcl: 0 as Paise } };
    const e2 = estimateTax(FY, rupees(30_00_000), none, withLoss);
    assert.deepEqual(e2.new.lossSetOff!.lines.map((l) => l.against), ["slab"]);
    // ₹1,00,000 less slab income at 30% plus cess.
    assert.equal(e.new.total - e2.new.total, rupees(31_200));
  });

  test("a long-term loss never goes against a short-term gain, and is carried forward", () => {
    const e = estimateTax(FY, rupees(5_00_000), none, contribution({ otherLong: -1_00_000, equityShort: 2_00_000 }));
    const w = e.new.lossSetOff!;
    assert.deepEqual(w.lines, []);
    assert.deepEqual(w.carryForward, [{ originFy: FY, stcl: 0, ltcl: rupees(1_00_000) }]);
  });

  test("a long-term loss goes against a 112 gain before a 112A gain inside its exemption", () => {
    const e = estimateTax(FY, rupees(20_00_000), none, contribution({ otherLong: 50_000, equityLong: 1_00_000 }, [
      { originFy: 2024, stcl: 0, ltcl: rupees(50_000) },
    ]));
    const w = e.new.lossSetOff!;
    assert.deepEqual(w.lines.map((l) => [l.originFy, l.current, l.against, l.amount]), [[2024, false, "s112", rupees(50_000)]]);
    assert.equal(e.new.specialRateTax, 0);
  });

  test("current-year losses go first, then brought-forward ones oldest first", () => {
    const r = setOff(FY, { slab: 0, s111a: rupees(1_00_000), s112: 0, s112a: 0 }, { stcl: rupees(40_000), ltcl: 0 }, [
      { originFy: 2025, stcl: rupees(50_000), ltcl: 0 },
      { originFy: 2020, stcl: rupees(30_000), ltcl: 0 },
    ]);
    assert.deepEqual(r.lines.map((l) => [l.originFy, l.amount]), [
      [FY, rupees(40_000)], [2020, rupees(30_000)], [2025, rupees(30_000)],
    ]);
    assert.deepEqual(carriedInto(FY + 1, r.left), [{ originFy: 2025, stcl: rupees(20_000), ltcl: 0 }]);
  });

  test("how much is set off never depends on the order, only where it lands", () => {
    const gains = { slab: rupees(10_000), s111a: rupees(20_000), s112: rupees(30_000), s112a: rupees(40_000) };
    const used = new Set(ALL_ORDERS.map((o) => setOff(FY, gains, { stcl: rupees(50_000), ltcl: rupees(45_000) }, [], o)
      .lines.reduce((t, l) => t + l.amount, 0)));
    assert.equal(used.size, 1);
  });
});

describe("eight years", () => {
  test("a loss may be set off in the eighth year after it arose and not the ninth", () => {
    assert.equal(lastYearUsable(2018), 2026);
    assert.deepEqual(inTime(2026, [{ originFy: 2017, stcl: 1, ltcl: 0 }, { originFy: 2018, stcl: 1, ltcl: 0 }])
      .map((p) => p.originFy), [2018]);
    assert.deepEqual(carriedInto(2027, [{ originFy: 2018, stcl: 5, ltcl: 0 }, { originFy: 2019, stcl: 5, ltcl: 0 }])
      .map((p) => p.originFy), [2019]);
  });

  test("an expired loss is not used by the estimate", () => {
    const e = estimateTax(FY, rupees(10_00_000), none, contribution({ otherLong: 1_00_000 }, [
      { originFy: 2017, stcl: rupees(1_00_000), ltcl: 0 },
    ]));
    assert.equal(e.new.lossSetOff ?? null, null);
    assert.equal(e.new.specialRateTax, rupees(12_500));
  });
});
