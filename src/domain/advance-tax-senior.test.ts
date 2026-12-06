/**
 * ENGINE-P3 · A resident senior citizen with no business income pays no
 * advance tax (s207; s403 of the Income-tax Act, 2025). The Tax page listed
 * four instalments and what was "short" of each for a member whose date of
 * birth in Settings made them 60 or over. Synthetic figures only.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import { setIdentity } from "../import/identity.ts";
import { saveDeclaration, getDeclaration } from "./tax.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { taxPageModel } from "../web/screen-data.ts";
import { renderTax } from "../web/pages/tax.ts";
import { aiTaxEstimate } from "../ai/analysis.ts";
import { saveResidencyProfile } from "./residency.ts";

function member(fy: number, dob: string | null) {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  if (dob) setIdentity(db, { memberId: "m", source: "ui" }, { name: "Ravi", dob });
  // Well over the ₹10,000 threshold under either regime.
  saveDeclaration(db, "m", fy, { ...getDeclaration(db, "m", fy), gross: rupees(20_00_000) });
  return { db, model: taxPageModel(db, "m", fy, false) };
}

describe("ENGINE-P3 · advance tax for a senior citizen", () => {
  test("60 or over: one sentence in place of the instalments", () => {
    const { db, model } = member(2026, "10061962");
    assert.deepEqual(model.advance, []);
    assert.equal(model.advanceSeniorExempt, "403 of the Income-tax Act, 2025");
    const page = renderTax(model).value;
    assert.match(page, /A resident senior citizen with no business income pays no advance\s+tax \(section 403 of the Income-tax Act, 2025\)/);
    assert.doesNotMatch(page, /15 September/);
    const ai = aiTaxEstimate(db, "m", { fy: 2026 }) as { advance_tax: unknown[]; advance_tax_note: string | null };
    assert.deepEqual(ai.advance_tax, []);
    assert.match(ai.advance_tax_note ?? "", /pays no advance tax/);
  });

  test("80 or over, FY 2025-26: section 207", () => {
    const { model } = member(2025, "10061940");
    assert.deepEqual(model.advance, []);
    assert.equal(model.advanceSeniorExempt, "207");
  });

  test("under 60: the four instalments, as before", () => {
    const { model } = member(2026, "10061980");
    assert.equal(model.advance.length, 4);
    assert.equal(model.advanceSeniorExempt, null);
    assert.doesNotMatch(renderTax(model).value, /pays no advance/);
  });

  test("no date of birth: the instalments, since age is not known", () => {
    const { model } = member(2026, null);
    assert.equal(model.advance.length, 4);
    assert.equal(model.advanceSeniorExempt, null);
  });

  test("TD6-ENGINE-1 · a non-resident aged 60 or over owes advance tax, and interest on it", () => {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    setIdentity(db, { memberId: "m", source: "ui" }, { name: "Ravi", dob: "10061962" });
    // Lived abroad throughout: no days in India, so non-resident for the year.
    saveResidencyProfile(db, "m", {
      citizenOrPio: true, citizen: true, employmentAbroad: true, visiting: false,
      incomeOver15l: false, taxedElsewhere: true, femaOutsideIndia: true, beforeLog: "abroad",
    });
    saveDeclaration(db, "m", 2025, { ...getDeclaration(db, "m", 2025), gross: rupees(20_00_000) });
    const model = taxPageModel(db, "m", 2025, false);
    assert.equal(model.advance.length, 4);
    assert.equal(model.advanceSeniorExempt, null);
    // Nothing paid in advance: 234C on every instalment and 234B from April.
    assert.ok(model.interest, "interest is worked out");
    assert.ok(model.interest!.s234c > 0, "234C is charged to a non-resident senior");
    assert.ok(model.interest!.s234b !== null, "234B is charged to a non-resident senior");
  });
});
