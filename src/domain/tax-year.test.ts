/**
 * TAXYEAR-1 and TAXYEAR-2 · The 2025 Act's year, sections and forms, and the
 * ITR-1 hint for AY 2026-27.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import {
  formatTaxYear, sectionLabel, newSection, formLabel, itrFormHint, SECTION_MAP,
} from "./tax-year.ts";
import { RULES } from "./tax.ts";

describe("TAXYEAR-1 · the year", () => {
  test("is a tax year from 2026-27 and FY with AY before it", () => {
    assert.equal(formatTaxYear(2026), "Tax year 2026-27");
    assert.equal(formatTaxYear(2027), "Tax year 2027-28");
    assert.equal(formatTaxYear(2025), "FY 2025-26 (AY 2026-27)");
    assert.equal(formatTaxYear(2099), "Tax year 2099-00");
  });
});

describe("TAXYEAR-1 · sections", () => {
  test("show the new number beside the old from TY 2026-27", () => {
    assert.equal(sectionLabel(2026, "80C"), "80C (s123)");
    assert.equal(sectionLabel(2026, "80D"), "80D (s126)");
    assert.equal(sectionLabel(2026, "87A"), "87A (s156)");
    assert.equal(sectionLabel(2026, "24(b)"), "24(b) (s22)");
    assert.equal(sectionLabel(2026, "112A"), "112A (s198)");
    assert.equal(sectionLabel(2026, "111A"), "111A (s196)");
    assert.equal(sectionLabel(2026, "112"), "112 (s197)");
    assert.equal(sectionLabel(2026, "80CCD(2)"), "80CCD(2) (s124(1))");
    assert.equal(newSection(2026, "139"), "263");
    assert.equal(newSection(2026, "115BAC"), "202");
  });

  test("a later year with no entry of its own uses the newest before it", () => {
    assert.equal(sectionLabel(2028, "80C"), "80C (s123)");
  });

  test("an earlier year shows the old number alone", () => {
    assert.equal(sectionLabel(2025, "80C"), "80C");
    assert.equal(newSection(2025, "87A"), null);
  });

  test("an unverified section shows the old number alone, even from TY 2026-27", () => {
    assert.equal(sectionLabel(2026, "80G"), "80G");
    assert.equal(sectionLabel(2026, "80E"), "80E");
    assert.equal(sectionLabel(2026, "10(13A)"), "10(13A)");
    for (const old of ["80G", "80E", "10(13A)"] as const) assert.equal(SECTION_MAP[2026]![old], undefined);
  });
});

describe("TAXYEAR-1 · forms", () => {
  test("Form 130 and Form 168 from TY 2026-27, Form 16 and 26AS before", () => {
    assert.equal(formLabel(2026, "16"), "Form 130 (was Form 16)");
    assert.equal(formLabel(2026, "26AS"), "Form 168 (was 26AS)");
    assert.equal(formLabel(2025, "16"), "Form 16");
    assert.equal(formLabel(2025, "26AS"), "26AS");
  });
});

describe("TAXYEAR-3 · TY 2026-27 rates", () => {
  test("exist and equal FY 2025-26's, under both regimes (Budget 2026: no change)", () => {
    assert.ok(RULES[2026]);
    assert.deepEqual(RULES[2026], RULES[2025]);
    // s202(1) as read on the department's page: nil to ₹4 lakh, then 5% steps to 30% above ₹24 lakh.
    assert.deepEqual(RULES[2026]!.new.slabs.map((s) => s.rateBp), [0, 500, 1000, 1500, 2000, 2500, 3000]);
    assert.equal(RULES[2026]!.new.slabs.at(-1)!.from, rupees(24_00_000));
    assert.equal(RULES[2026]!.new.standardDeduction, rupees(75_000));
    assert.equal(RULES[2026]!.new.rebateCeiling, rupees(12_00_000));
    assert.equal(RULES[2026]!.new.rebateCap, rupees(60_000));
  });
});

describe("TAXYEAR-2 · the ITR-1 hint", () => {
  const est = (income: number) => ({ old: { totalIncome: rupees(income) }, new: { totalIncome: rupees(income) } });
  const gains = (b: Partial<Record<string, number>>) => ({
    buckets: { equityLong: 0, equityShort: 0, otherLong: 0, slabRated: 0, unclassified: 0, ...b },
  });

  test("shows for AY 2026-27 with listed LTCG within ₹1.25 lakh, nothing else, income within ₹50 lakh", () => {
    const hint = itrFormHint(2025, est(18_00_000), gains({ equityLong: rupees(1_00_000) }));
    assert.match(hint!, /ITR-1 \(Sahaj\) may be the form for AY 2026-27/);
    assert.match(hint!, /check the form's own conditions/);
    assert.ok(itrFormHint(2025, est(50_00_000), gains({ equityLong: rupees(1_25_000) })));
  });

  test("does not show past either limit, with any other gain, or in any other year", () => {
    assert.equal(itrFormHint(2025, est(18_00_000), gains({ equityLong: rupees(1_25_001) })), null);
    assert.equal(itrFormHint(2025, est(50_00_001), gains({ equityLong: rupees(1_00_000) })), null);
    assert.equal(itrFormHint(2025, est(18_00_000), gains({ equityLong: rupees(1_00_000), equityShort: rupees(10) })), null);
    assert.equal(itrFormHint(2025, est(18_00_000), gains({ equityLong: rupees(1_00_000), exempt: rupees(10) })), null);
    assert.equal(itrFormHint(2025, est(18_00_000), gains({})), null);
    assert.equal(itrFormHint(2026, est(18_00_000), gains({ equityLong: rupees(1_00_000) })), null);
    assert.equal(itrFormHint(2025, null, gains({ equityLong: rupees(1_00_000) })), null);
  });

  test("tests income on the larger of the two regimes", () => {
    const split = { old: { totalIncome: rupees(49_00_000) }, new: { totalIncome: rupees(51_00_000) } };
    assert.equal(itrFormHint(2025, split, gains({ equityLong: rupees(1_00_000) })), null);
  });
});
