/**
 * TAX-40 · FD/RD interest the app projects for the TDS table is income from
 * other sources in the estimate, editable, unless an AIS is imported for the
 * year (then the AIS's figures win).
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { projectedDepositTds } from "../domain/deposit-tds.ts";
import { getDeclaration, saveDeclaration } from "../domain/tax.ts";
import { checkAis, replaceAis } from "../domain/ais.ts";
import { parseAisText } from "../import/ais.ts";
import { aisText, sampleAis } from "../import/ais.test-data.ts";
import { taxPageModel } from "./screen-data.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const ravi: Actor = { memberId: "m", source: "ui" };
const FY = 2025;

function setup(gross: number) {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const id = createAccount(db, ravi, {
    name: "Fictional Bank FD", kind: "tracking", subtype: "fixed-deposit", openingDate: "2025-04-01",
    holderMemberId: "m",
  }).id;
  setDepositTerms(db, ravi, id, {
    kind: "fd", principal: rupees(10_00_000), rateBp: 700, compounding: "quarterly",
    startDate: "2025-04-01", maturityDate: "2028-04-01",
  }, "2025-04-01");
  saveDeclaration(db, "m", FY, { ...getDeclaration(db, "m", FY), gross: rupees(gross) });
  const projected = projectedDepositTds(db, "m", FY, false).payers.reduce((t, p) => t + p.interest, 0) as Paise;
  return { db, projected };
}

describe("TAX-40 · deposit interest in gross income", () => {
  test("the projected interest is added to gross income in both regimes", () => {
    const { db, projected } = setup(12_00_000);
    assert.ok(projected > rupees(60_000));
    const m = taxPageModel(db, "m", FY, false);
    assert.deepEqual(m.depositInterest, { projected, used: projected, own: false });
    assert.equal(m.estimate!.new.gross, rupees(12_00_000) + projected);
    assert.equal(m.estimate!.old.gross, rupees(12_00_000) + projected);
  });

  test("the member's own figure replaces it, and 0 leaves it out", () => {
    const { db } = setup(12_00_000);
    saveDeclaration(db, "m", FY, { ...getDeclaration(db, "m", FY), depositInterest: rupees(5_000) });
    assert.equal(taxPageModel(db, "m", FY, false).estimate!.new.gross, rupees(12_05_000));
    saveDeclaration(db, "m", FY, { ...getDeclaration(db, "m", FY), depositInterest: 0 as Paise });
    assert.equal(taxPageModel(db, "m", FY, false).estimate!.new.gross, rupees(12_00_000));
  });

  test("interest is not salary: no standard deduction against it", () => {
    const { db, projected } = setup(0);
    const m = taxPageModel(db, "m", FY, false);
    assert.equal(m.estimate!.new.gross, projected);
    assert.equal(m.estimate!.new.standardDeduction, 0);
  });

  test("with an AIS imported for the year, the AIS wins and the line is not added", () => {
    const { db } = setup(12_00_000);
    const statement = parseAisText(aisText(sampleAis()));
    replaceAis(db, "m", FY, statement, checkAis(db, "m", FY, statement));
    const m = taxPageModel(db, "m", FY, false);
    assert.equal(m.depositInterest, null);
    assert.equal(m.estimate!.new.gross, rupees(12_00_000));
  });

  test("the page asks for it, and a typed figure is saved; blank goes back to the projection", async () => {
    const { db, projected } = setup(12_00_000);
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await (await app.get(`/tax?fy=${FY}`)).text();
      assert.match(page, /Deposit interest projected from terms/);
      assert.match(page, /data-testid="deposit-interest-note"/);
      const base = { fy: String(FY), gross: "1200000", tds: "0" };
      assert.equal((await app.post("/tax", { ...base, deposit_interest: "4500" })).status, 303);
      assert.equal(getDeclaration(db, "m", FY).depositInterest, rupees(4_500));
      await app.post("/tax", { ...base, deposit_interest: "" });
      assert.equal(getDeclaration(db, "m", FY).depositInterest, null);
      assert.equal(taxPageModel(db, "m", FY, false).depositInterest!.used, projected);
    } finally {
      await app.close();
    }
  });
});
