/**
 * ENGINE-P2 · The old regime's age tables.
 *
 * A resident aged 60 to 79 at any time in the year pays nothing on the first
 * ₹3,00,000 under the old regime, and at 80 or over nothing on the first
 * ₹5,00,000 with no 5% slab [verified 02-12-2026, incometaxindia.gov.in "Tax
 * Rates", AY 2026-27]. The estimate used the under-60 table for everyone: a
 * 61-year-old with ₹8,00,000 taxable was shown ₹75,400 against ₹72,800, and
 * an 85-year-old ₹13,000 too much. The date of birth already saved in
 * Settings now picks the table. Synthetic figures only.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import { setIdentity } from "../import/identity.ts";
import { estimateUnder, estimateTax, saveDeclaration, getDeclaration, type Deductions } from "./tax.ts";
import { ageBandInYear, seniorInYear } from "./ais.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { taxPageModel } from "../web/screen-data.ts";
import { renderTax } from "../web/pages/tax.ts";
import { aiTaxEstimate } from "../ai/analysis.ts";

const none: Deductions = {
  s80c: rupees(0), s80d: rupees(0), s80dSenior: false, other: rupees(0), hra: null,
};

/** Taxable ₹8,00,000 under the old regime: gross less the ₹50,000 standard deduction. */
const gross = rupees(8_50_000);

describe("ENGINE-P2 · the old regime's slabs by age", () => {
  test("60 to 79: nothing on the first ₹3,00,000", () => {
    const e = estimateUnder(2026, "old", gross, { ...none, ageBand: "senior" });
    assert.equal(e.taxable, rupees(8_00_000));
    assert.equal(e.total, rupees(72_800));
    assert.equal(e.ageBand, "senior");
  });

  test("80 and over: nothing on the first ₹5,00,000, no 5% slab", () => {
    const e = estimateUnder(2026, "old", gross, { ...none, ageBand: "very-senior" });
    assert.equal(e.total, rupees(62_400));
    assert.equal(e.ageBand, "very-senior");
  });

  test("under 60, or no date of birth: the general table, as before", () => {
    assert.equal(estimateUnder(2026, "old", gross, { ...none, ageBand: "under-60" }).total, rupees(75_400));
    const unknown = estimateUnder(2026, "old", gross, none);
    assert.equal(unknown.total, rupees(75_400));
    assert.equal(unknown.ageBand, null);
  });

  test("FY 2025-26 has the same tables", () => {
    assert.equal(estimateUnder(2025, "old", gross, { ...none, ageBand: "senior" }).total, rupees(72_800));
  });

  test("the new regime has one table for every age", () => {
    const a = estimateUnder(2026, "new", rupees(14_00_000), none);
    const b = estimateUnder(2026, "new", rupees(14_00_000), { ...none, ageBand: "very-senior" });
    assert.equal(b.total, a.total);
    assert.equal(b.ageBand, null);
  });

  test("the unused basic exemption set against gains is the band's", () => {
    // No other income, a ₹6,00,000 long-term gain at 12.5% under s112.
    const gains = {
      addToSlabIncome: rupees(0), specialRateTax: rupees(0),
      special: {
        s111a: rupees(0), s111aBp: 2000, s112a: rupees(0), s112aBp: 1250,
        s112aExemption: rupees(1_25_000), s112: rupees(6_00_000), s112Bp: 1250,
      },
    };
    const young = estimateUnder(2026, "old", rupees(0), none, gains);
    const senior = estimateUnder(2026, "old", rupees(0), { ...none, ageBand: "senior" }, gains);
    assert.equal(young.basicExemptionAgainstGains, rupees(2_50_000));
    assert.equal(young.total, rupees(45_500));
    assert.equal(senior.basicExemptionAgainstGains, rupees(3_00_000));
    assert.equal(senior.total, rupees(39_000));
  });

  test("it can change which regime is lower", () => {
    const d: Deductions = {
      ...none, s80c: rupees(1_50_000), s80d: rupees(50_000), s80dSenior: true,
      other: rupees(50_000), s24b: rupees(2_00_000),
    };
    const unknown = estimateTax(2026, rupees(13_50_000), d);
    assert.equal(unknown.better, "new");
    const known = estimateTax(2026, rupees(13_50_000), { ...d, ageBand: "very-senior" });
    assert.equal(known.old.total, rupees(72_800));
    assert.equal(known.new.total, rupees(74_100));
    assert.equal(known.better, "old");
  });
});

describe("ENGINE-P2 · the band from a date of birth", () => {
  test("60 and 80 at any time in the year, a 1 April birthday the year before", () => {
    // FY 2026-27 ends 31-03-2027.
    assert.equal(ageBandInYear("02041967", 2026), "under-60");
    assert.equal(ageBandInYear("01041967", 2026), "senior"); // Circular 28/2016
    assert.equal(ageBandInYear("31031967", 2026), "senior");
    assert.equal(ageBandInYear("02041947", 2026), "senior");
    assert.equal(ageBandInYear("01041947", 2026), "very-senior");
    assert.equal(ageBandInYear("15081940", 2026), "very-senior");
    assert.equal(ageBandInYear(null, 2026), null);
    assert.equal(ageBandInYear("1967", 2026), null);
    // 80TTB's test is unchanged: 60 or over, at 80 too.
    assert.equal(seniorInYear("15081940", 2026), true);
    assert.equal(seniorInYear("02041967", 2026), false);
  });
});

describe("ENGINE-P2 · the Tax page uses the date of birth in Settings", () => {
  function page(dob: string | null) {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    if (dob) setIdentity(db, { memberId: "m", source: "ui" }, { name: "Ravi", dob });
    saveDeclaration(db, "m", 2026, { ...getDeclaration(db, "m", 2026), gross });
    return { db, model: taxPageModel(db, "m", 2026, false) };
  }

  test("born 1965: the 60 to 79 table, and the card says so", () => {
    const { db, model } = page("10061965");
    assert.equal(model.estimate!.old.total, rupees(72_800));
    assert.match(renderTax(model).value, /Slabs for 60 to 79 in the year/);
    const ai = aiTaxEstimate(db, "m", { fy: 2026 }) as { estimate: { old_regime: { slab_age_band: string } } };
    assert.equal(ai.estimate.old_regime.slab_age_band, "senior");
  });

  test("born 1944: the 80 and over table", () => {
    const { model } = page("10061944");
    assert.equal(model.estimate!.old.total, rupees(62_400));
    assert.match(renderTax(model).value, /Slabs for 80 or over in the year/);
  });

  test("no date of birth: the under-60 table, and the card asks for it", () => {
    const { model } = page(null);
    assert.equal(model.estimate!.old.total, rupees(75_400));
    assert.match(renderTax(model).value, /No date of birth is saved/);
  });
});
