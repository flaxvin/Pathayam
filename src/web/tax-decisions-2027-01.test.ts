/**
 * Decisions built on 01-01-2027 on the Tax page: the 80D senior box filled
 * from the date of birth, and (below) the "salary TDS only" tick box.
 * Synthetic figures only.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { getDeclaration, saveDeclaration } from "../domain/tax.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import { setIdentity } from "../import/identity.ts";
import { startTestApp } from "./harness.test-data.ts";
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

/*
 * DEC-W23-8 · With ₹50,000 of salary TDS saved and ₹7,000 projected at the
 * bank, the "Use it" offer never showed (it needs the projection to exceed the
 * whole saved figure) and the balance due stayed ₹7,000 too high.
 */
describe("DEC-W23-8 · \"this figure is salary TDS only\" adds the projected bank TDS on top", () => {
  function household() {
    const db = freshHousehold();
    // ₹10,00,000 at 7% paid out from 01-04-2026: ₹70,000 in 2026-27, over the bank's ₹50,000, so ₹7,000 of TDS.
    const id = createAccount(db, ravi, {
      name: "Fictional Bank FD", kind: "tracking", subtype: "fixed-deposit", openingBalance: rupees(10_00_000), holderMemberId: RAVI,
    }).id;
    setDepositTerms(db, ravi, id, {
      kind: "fd", principal: rupees(10_00_000), rateBp: 700, compounding: "quarterly", payout: "periodic",
      startDate: "2026-04-01", maturityDate: "2029-04-01",
    }, "2026-04-01");
    saveDeclaration(db, RAVI, 2026, { ...getDeclaration(db, RAVI, 2026), gross: rupees(12_00_000), tds: rupees(50_000) });
    return db;
  }

  test("offered beside a saved TDS the projection does not exceed, and saved as the sum", async () => {
    const db = household();
    const before = taxPageModel(db, RAVI, 2026, false);
    assert.equal(before.depositTds.tds, rupees(7_000));
    assert.equal(before.depositTdsOffer, null, "the raise-only offer does not show under a larger saved figure");
    assert.equal(before.depositTdsOnTop, rupees(7_000));
    const due = before.settlement!.new.balance;

    const app = await startTestApp(db, { memberId: RAVI });
    try {
      const page = (await (await app.get("/tax?fy=2026")).text()).replace(/\s+/g, " ");
      assert.match(page, /data-testid="tds-salary-only"> <input type="checkbox" name="tds_salary_only" value="1"> This figure is salary TDS only: add the ₹7,000 my banks/);
      // Saved without the tick: the figure as typed.
      await app.post("/tax", { fy: "2026", gross: "1200000", tds: "50000" });
      assert.equal(getDeclaration(db, RAVI, 2026).tds, rupees(50_000));
      // With it: 50,000 + 7,000, whatever the form claims the bank TDS is.
      const r = await app.post("/tax", { fy: "2026", gross: "1200000", tds: "50000", tds_salary_only: "1", deposit_tds: "999999" });
      assert.equal(r.status, 303);
      assert.equal(getDeclaration(db, RAVI, 2026).tds, rupees(57_000));
    } finally {
      await app.close();
    }
    const after = taxPageModel(db, RAVI, 2026, false);
    assert.equal(after.paid.tds, rupees(57_000));
    assert.equal(after.settlement!.new.balance, due - rupees(7_000), "the balance due falls by the bank TDS");
  });

  test("not offered with nothing projected, and ignored when ticked anyway", async () => {
    const db = freshHousehold();
    saveDeclaration(db, RAVI, 2026, { ...getDeclaration(db, RAVI, 2026), gross: rupees(12_00_000), tds: rupees(50_000) });
    assert.equal(taxPageModel(db, RAVI, 2026, false).depositTdsOnTop, null);
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      assert.doesNotMatch(await (await app.get("/tax?fy=2026")).text(), /tds_salary_only/);
      await app.post("/tax", { fy: "2026", gross: "1200000", tds: "50000", tds_salary_only: "1" });
      assert.equal(getDeclaration(db, RAVI, 2026).tds, rupees(50_000));
    } finally {
      await app.close();
    }
  });
});
