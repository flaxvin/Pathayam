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
import { createTransaction } from "../domain/transactions.ts";
import { setDepositTerms } from "../domain/deposits.ts";
import { projectedDepositTds } from "../domain/deposit-tds.ts";
import { getDeclaration, saveDeclaration } from "../domain/tax.ts";
import { checkAis, replaceAis } from "../domain/ais.ts";
import { parseAisText } from "../import/ais.ts";
import { aisText, sampleAis } from "../import/ais.test-data.ts";
import { setIdentity } from "../import/identity.ts";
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

  /*
   * TAX-50 (16-12-2026) · 80TTB covers a resident senior citizen's interest on
   * bank deposits, FDs and RDs included, up to ₹50,000 under the old regime.
   * The projected (or typed) FD/RD interest was added to gross income without
   * being passed as deposit interest, so without an AIS a senior got no 80TTB
   * on it: ₹6,00,000 of pension and ₹1,00,000 of FD interest was taxed on
   * ₹6,50,000 instead of ₹6,00,000.
   */
  test("TAX-50: a senior citizen's projected deposit interest takes 80TTB under the old regime", () => {
    const { db } = setup(6_00_000);
    setIdentity(db, ravi, { name: "Ravi", pan: "ABCDE1234F", dob: "01011950" });
    saveDeclaration(db, "m", FY, { ...getDeclaration(db, "m", FY), depositInterest: rupees(1_00_000) });
    const m = taxPageModel(db, "m", FY, false);
    assert.equal(m.estimate!.old.interestSection, "80TTB");
    assert.equal(m.estimate!.old.interestDeduction, rupees(50_000));
    // Standard deduction still on the pension alone.
    assert.equal(m.estimate!.old.standardDeduction, rupees(50_000));
    assert.equal(m.estimate!.old.taxable, rupees(6_00_000));
    // The new regime allows neither deduction.
    assert.equal(m.estimate!.new.interestDeduction, 0);
  });

  test("TAX-50: under 60, FD interest takes no 80TTA (savings interest only)", () => {
    const { db } = setup(6_00_000);
    setIdentity(db, ravi, { name: "Ravi", pan: "ABCDE1234F", dob: "01011990" });
    saveDeclaration(db, "m", FY, { ...getDeclaration(db, "m", FY), depositInterest: rupees(1_00_000) });
    const m = taxPageModel(db, "m", FY, false);
    assert.equal(m.estimate!.old.interestDeduction, 0);
  });

  /*
   * TAX-60 (19-12-2026) · Before a declaration is saved, gross is the
   * ledger's receipts. A periodic-payout FD's interest arrives in the bank as
   * one of them, and was projected again on the line: counted twice.
   */
  function periodicSetup() {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    const bank = createAccount(db, ravi, {
      name: "Savings", kind: "budget", subtype: "savings", openingDate: "2025-04-01", holderMemberId: "m",
    }).id;
    const fd = createAccount(db, ravi, {
      name: "Monthly FD", kind: "tracking", subtype: "fixed-deposit", openingDate: "2025-04-01", holderMemberId: "m",
    }).id;
    setDepositTerms(db, ravi, fd, {
      kind: "fd", principal: rupees(10_00_000), rateBp: 700, compounding: "quarterly", payout: "periodic",
      startDate: "2025-04-01", maturityDate: "2028-04-01",
    }, "2025-04-01");
    const cum = createAccount(db, ravi, {
      name: "Cumulative FD", kind: "tracking", subtype: "fixed-deposit", openingDate: "2025-04-01", holderMemberId: "m",
    }).id;
    setDepositTerms(db, ravi, cum, {
      kind: "fd", principal: rupees(1_00_000), rateBp: 700, compounding: "quarterly",
      startDate: "2025-04-01", maturityDate: "2028-04-01",
    }, "2025-04-01");
    // The year's payouts, as the bank credits them.
    createTransaction(db, ravi, { accountId: bank, amount: rupees(70_000), date: "2025-12-31", memo: "FD interest" });
    const lines = projectedDepositTds(db, "m", FY, false).payers.flatMap((p) => p.deposits);
    return { db, periodic: lines.find((d) => d.name === "Monthly FD")!, cumulative: lines.find((d) => d.name === "Cumulative FD")! };
  }

  test("TAX-60: with gross from the ledger, a periodic-payout deposit is left out of the line", async () => {
    const { db, periodic, cumulative } = periodicSetup();
    assert.equal(periodic.periodic, true);
    assert.equal(cumulative.periodic, false);
    const m = taxPageModel(db, "m", FY, false);
    assert.equal(m.gross, rupees(70_000));
    assert.equal(m.depositInterest!.projected, cumulative.interest);
    assert.deepEqual(m.depositInterest!.inLedger, { interest: periodic.interest, names: ["Monthly FD"] });
    assert.equal(m.estimate!.new.gross, rupees(70_000) + cumulative.interest);
    // The TDS table still projects the bank's deduction on it.
    assert.ok(m.depositTds.payers.some((p) => p.deposits.some((d) => d.name === "Monthly FD")));
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await (await app.get(`/tax?fy=${FY}`)).text();
      assert.match(page, /data-testid="deposit-interest-in-ledger"/);
      assert.match(page, /Monthly FD/);
    } finally {
      await app.close();
    }
  });

  test("TAX-60: once a gross is saved, every deposit is on the line again", () => {
    const { db, periodic, cumulative } = periodicSetup();
    saveDeclaration(db, "m", FY, { ...getDeclaration(db, "m", FY), gross: rupees(6_00_000) });
    const m = taxPageModel(db, "m", FY, false);
    assert.equal(m.depositInterest!.projected, periodic.interest + cumulative.interest);
    assert.equal(m.depositInterest!.inLedger, undefined);
  });

  /*
   * TAX-61 (19-12-2026) · The TDS the projection expects the banks to deduct
   * was not counted as paid without an AIS, so balance due and advance tax
   * were overstated by it. It is offered into the TDS box, raise-only.
   */
  test("TAX-61: the projected bank TDS is offered into the TDS box, raise-only, saved with the form", async () => {
    const { db } = setup(12_00_000);
    const tds = projectedDepositTds(db, "m", FY, false).tds;
    assert.ok(tds > 0);
    const m = taxPageModel(db, "m", FY, false);
    assert.equal(m.depositTdsOffer, tds);
    assert.equal(m.formTds, 0);
    const applied = taxPageModel(db, "m", FY, false, false, true, true);
    assert.equal(applied.applyDepositTds, true);
    assert.equal(applied.formTds, tds);
    // Nothing is saved by the offer itself.
    assert.equal(getDeclaration(db, "m", FY).tds, 0);
    const app = await startTestApp(db, { memberId: "m" });
    try {
      assert.match(await (await app.get(`/tax?fy=${FY}`)).text(), /data-testid="deposit-tds-offer"[\s\S]*from=deposit-tds/);
      const page = await (await app.get(`/tax?fy=${FY}&from=deposit-tds`)).text();
      assert.match(page, /data-testid="deposit-tds-applied"/);
      assert.match(page, new RegExp(`id="tds" name="tds" inputmode="decimal" value="${(tds / 100).toFixed(2)}"`));
    } finally {
      await app.close();
    }
    // A saved TDS already above it is never lowered, and no offer is made.
    saveDeclaration(db, "m", FY, { ...getDeclaration(db, "m", FY), tds: tds + rupees(1) });
    const higher = taxPageModel(db, "m", FY, false, false, true, true);
    assert.equal(higher.depositTdsOffer, null);
    assert.equal(higher.formTds, tds + rupees(1));
  });

  test("TAX-61: with an AIS for the year, its TDS is offered instead", () => {
    const { db } = setup(12_00_000);
    const statement = parseAisText(aisText(sampleAis()));
    replaceAis(db, "m", FY, statement, checkAis(db, "m", FY, statement));
    assert.equal(taxPageModel(db, "m", FY, false).depositTdsOffer, null);
  });
});
