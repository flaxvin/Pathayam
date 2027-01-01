/**
 * Decisions built on 01-01-2027 on the Tax page: the 80D senior box filled
 * from the date of birth, and (below) the "salary TDS only" tick box.
 * Synthetic figures only.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { getDeclaration, saveDeclaration } from "../domain/tax.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { setIdentity } from "../import/identity.ts";
import { renderTax } from "./pages/tax.ts";
import { taxPageModel } from "./screen-data.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };

describe("DEC-W30-16 · the 80D senior box is filled from the date of birth", () => {
  function member(dob: string | null) {
    const db = freshHousehold();
    if (dob) setIdentity(db, ravi, { name: "Ravi", dob });
    saveDeclaration(db, RAVI, 2026, { ...getDeclaration(db, RAVI, 2026), gross: rupees(12_00_000), s80d: rupees(40_000) });
    return { db, model: taxPageModel(db, RAVI, 2026, false) };
  }

  test("at 66 with the box never ticked, a ₹40,000 premium is deducted in full: ₹1,48,720, not ₹1,53,400", () => {
    const { db, model } = member("01011960");
    assert.equal(getDeclaration(db, RAVI, 2026).s80dSenior, false, "nothing was saved for it");
    assert.equal(model.s80dSeniorFromDob, true);
    assert.equal(model.deductions.s80dSenior, true);
    // 12,00,000 − 50,000 − 40,000 = 11,10,000; 60-79 slabs: 10,000 + 1,00,000 + 30% of 1,10,000 = 1,43,000; × 1.04.
    assert.equal(model.estimate!.old.chapterViA, rupees(40_000));
    assert.equal(model.estimate!.old.total, rupees(1_48_720));
    const page = String(renderTax(model));
    assert.match(page, /name="s80d_senior" value="1" checked/);
    assert.match(page, /data-testid="s80d-senior-from-dob"/);
  });

  test("under 60, or with no date of birth, the box stays as saved and the ceiling is ₹25,000", () => {
    for (const dob of ["01011990", null]) {
      const { model } = member(dob);
      assert.equal(model.s80dSeniorFromDob, false);
      assert.equal(model.deductions.s80dSenior, false);
      assert.equal(model.estimate!.old.chapterViA, rupees(25_000));
      assert.doesNotMatch(String(renderTax(model)), /s80d-senior-from-dob/);
    }
  });

  test("a box the member ticked themselves (a senior spouse) is theirs, and is not said to come from the date of birth", () => {
    const db = freshHousehold();
    setIdentity(db, ravi, { name: "Ravi", dob: "01011990" });
    saveDeclaration(db, RAVI, 2026, { ...getDeclaration(db, RAVI, 2026), gross: rupees(12_00_000), s80d: rupees(40_000) as Paise, s80dSenior: true });
    const model = taxPageModel(db, RAVI, 2026, false);
    assert.equal(model.s80dSeniorFromDob, false);
    assert.equal(model.estimate!.old.chapterViA, rupees(40_000));
  });
});
