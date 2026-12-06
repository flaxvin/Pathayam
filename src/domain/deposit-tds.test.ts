/**
 * FORM121-1 · Projected TDS on deposit interest, per bank, and Form 121,
 * which makes a deposit's projected TDS nil for the tax year it was given for.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { createAccount } from "./accounts.ts";
import { setDepositTerms } from "./deposits.ts";
import { setResidenceTag } from "./nri-accounts.ts";
import { saveResidencyProfile } from "./residency.ts";
import {
  depositInterestInYear, form121Hint, nroTdsRateBp, projectedDepositTds, setForm121, setForm121ForPayer,
} from "./deposit-tds.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };

function fd(db: ReturnType<typeof freshHousehold>, name: string, principal: number, opts: { holder?: string; institution?: string; start?: string } = {}) {
  const id = createAccount(db, ravi, {
    name, kind: "tracking", subtype: "fixed-deposit", openingDate: opts.start ?? "2026-04-01",
    holderMemberId: opts.holder ?? RAVI,
  }).id;
  if (opts.institution) db.prepare(`UPDATE accounts SET institution = ? WHERE id = ?`).run(opts.institution, id);
  setDepositTerms(db, ravi, id, {
    kind: "fd", principal: rupees(principal), rateBp: 700, compounding: "quarterly",
    startDate: opts.start ?? "2026-04-01", maturityDate: "2029-04-01",
  }, "2026-04-01");
  return id;
}

describe("interest accruing in the year", () => {
  test("a cumulative deposit from 1 April: three quarters compounded and 89 days simple to 31 March", () => {
    const db = freshHousehold();
    const id = fd(db, "Big FD", 10_00_000);
    const t = { kind: "fd", principal: rupees(10_00_000), instalment: null, rateBp: 700, compounding: "quarterly", startDate: "2026-04-01", maturityDate: "2029-04-01", payout: "cumulative" } as const;
    // 10,00,000 × 1.0175³ × (1 + 7% × 89/365) − 10,00,000 = ₹71,404.47: the fourth quarter ends on 1 April.
    const i = depositInterestInYear(t, 2026);
    assert.equal(i, 71_40_447);
    // The second year accrues on the grown balance, so more.
    assert.ok(depositInterestInYear(t, 2027) > i);
    assert.ok(id);
  });
});

describe("TDS per bank, and Form 121", () => {
  test("deposits at one bank are added: two of ₹4,00,000 cross ₹50,000 together, and 10% is projected", () => {
    const db = freshHousehold();
    fd(db, "FD one", 4_00_000, { institution: "Fictional Bank" });
    fd(db, "FD two", 4_00_000, { institution: "fictional bank" });
    fd(db, "Small FD", 1_00_000, { institution: "Other Bank" });
    const p = projectedDepositTds(db, RAVI, 2026, false);
    const big = p.payers.find((x) => x.payer === "Fictional Bank")!;
    assert.equal(big.deposits.length, 2);
    assert.ok(big.crosses);
    assert.equal(big.tds, Math.round(big.deposits[0]!.interest / 10) + Math.round(big.deposits[1]!.interest / 10));
    assert.equal(p.payers.find((x) => x.payer === "Other Bank")!.tds, 0);
  });

  test("a senior citizen's line is ₹1,00,000", () => {
    const db = freshHousehold();
    fd(db, "FD", 10_00_000);
    assert.ok(projectedDepositTds(db, RAVI, 2026, false).payers[0]!.crosses);
    fd(db, "Second FD", 2_00_000, { institution: "Elsewhere" });
    assert.equal(projectedDepositTds(db, RAVI, 2026, true).payers.filter((x) => x.crosses).length, 0);
  });

  test("Form 121 makes that deposit's TDS nil, for that tax year only", () => {
    const db = freshHousehold();
    const id = fd(db, "FD", 10_00_000);
    setForm121(db, RAVI, id, 2026);
    assert.equal(projectedDepositTds(db, RAVI, 2026, false).tds, 0);
    assert.ok(projectedDepositTds(db, RAVI, 2027, false).tds > 0);
    setForm121(db, RAVI, id, null);
    assert.ok(projectedDepositTds(db, RAVI, 2026, false).tds > 0);
  });

  test("per bank: every deposit there is marked at once", () => {
    const db = freshHousehold();
    fd(db, "FD one", 4_00_000, { institution: "Fictional Bank" });
    fd(db, "FD two", 4_00_000, { institution: "Fictional Bank" });
    assert.equal(setForm121ForPayer(db, RAVI, 2026, "fictional bank", true), 2);
    assert.equal(projectedDepositTds(db, RAVI, 2026, false).tds, 0);
  });

  test("another member's deposit is not theirs to mark or to see, and 15G/15H years are refused", () => {
    const db = freshHousehold();
    const priyas = fd(db, "Priya's FD", 10_00_000, { holder: PRIYA });
    assert.throws(() => setForm121(db, RAVI, priyas, 2026), Missing);
    assert.deepEqual(projectedDepositTds(db, RAVI, 2026, false).payers, []);
    assert.throws(() => setForm121(db, PRIYA, priyas, 2025), Refusal);
  });
});

describe("the hint", () => {
  test("nil tax and a bank over the line with no Form 121: the hint names the bank; otherwise none", () => {
    const db = freshHousehold();
    const id = fd(db, "FD", 10_00_000, { institution: "Fictional Bank" });
    const p = projectedDepositTds(db, RAVI, 2026, false);
    const hint = form121Hint(2026, 0 as Paise, p);
    assert.match(hint!, /Fictional Bank/);
    assert.match(hint!, /Form 121/);
    assert.match(hint!, /Under 60/);
    assert.equal(form121Hint(2026, rupees(10) as Paise, p), null);
    assert.equal(form121Hint(2025, 0 as Paise, p), null);
    setForm121(db, RAVI, id, 2026);
    assert.equal(form121Hint(2026, 0 as Paise, projectedDepositTds(db, RAVI, 2026, false)), null);
  });
});

describe("TD6-ENGINE-2 · interest the Act exempts draws no projected TDS", () => {
  const abroad = {
    citizenOrPio: true, citizen: true, employmentAbroad: true, visiting: false,
    incomeOver15l: false, taxedElsewhere: true, femaOutsideIndia: true, beforeLog: "abroad" as const,
  };
  test("an NRE deposit of a person resident outside India: no TDS, and no Form 121 hint", () => {
    const db = freshHousehold();
    const id = fd(db, "NRE FD", 12_00_000, { institution: "Fictional Bank" });
    setResidenceTag(db, ravi, id, "nre");
    saveResidencyProfile(db, RAVI, abroad);
    const p = projectedDepositTds(db, RAVI, 2026, false);
    assert.equal(p.tds, 0);
    assert.equal(form121Hint(2026, 0 as Paise, p), null);
  });
  test("the same deposit once back in India (FEMA resident): taxable, so TDS is still projected", () => {
    const db = freshHousehold();
    const id = fd(db, "NRE FD", 12_00_000, { institution: "Fictional Bank" });
    setResidenceTag(db, ravi, id, "nre");
    saveResidencyProfile(db, RAVI, { ...abroad, femaOutsideIndia: false, beforeLog: "india" });
    const p = projectedDepositTds(db, RAVI, 2026, false);
    assert.ok(p.tds > 0);
  });
});

describe("TD6-P5a · an NRO deposit, and a non-resident", () => {
  const abroad = {
    citizenOrPio: true, citizen: true, employmentAbroad: false, visiting: false,
    incomeOver15l: false, taxedElsewhere: true, femaOutsideIndia: true, beforeLog: "abroad" as const,
  };
  test("NRO interest is projected at 30% plus 4% cess from the first rupee, with no ₹50,000 line", () => {
    const db = freshHousehold();
    const id = fd(db, "NRO FD", 1_00_000, { institution: "Fictional Bank" });
    setResidenceTag(db, ravi, id, "nro");
    saveResidencyProfile(db, RAVI, abroad);
    const p = projectedDepositTds(db, RAVI, 2026, false);
    const b = p.payers[0]!;
    assert.ok(b.nro);
    assert.ok(b.interest < 50_000 * 100);
    assert.ok(b.crosses);
    // 30% × 1.04 = 31.2%: no surcharge on interest up to ₹50 lakh.
    assert.equal(b.tds, Math.round((b.interest * 3120) / 10_000));
  });
  test("surcharge by the bank's NRO interest: 10% over ₹50 lakh", () => {
    assert.equal(nroTdsRateBp(rupees(50_00_000) as Paise), 3120);
    assert.equal(nroTdsRateBp(rupees(50_00_001) as Paise), 3432);
    assert.equal(nroTdsRateBp(rupees(1_00_00_001) as Paise), 3588);
    assert.equal(nroTdsRateBp(rupees(2_00_00_001) as Paise), 3900);
    assert.equal(nroTdsRateBp(rupees(5_00_00_001) as Paise), 4274);
  });
  test("a Form 121 does not stop NRO TDS, and an NRO deposit is kept apart from the same bank's resident ones", () => {
    const db = freshHousehold();
    const nro = fd(db, "NRO FD", 4_00_000, { institution: "Fictional Bank" });
    fd(db, "Old FD", 1_00_000, { institution: "Fictional Bank" });
    setResidenceTag(db, ravi, nro, "nro");
    setForm121(db, RAVI, nro, 2026);
    const p = projectedDepositTds(db, RAVI, 2026, false);
    assert.equal(p.payers.length, 2);
    const n = p.payers.find((x) => x.nro)!;
    assert.ok(n.tds > 0);
    assert.equal(n.deposits[0]!.form121, false);
    const r = p.payers.find((x) => !x.nro)!;
    assert.ok(!r.crosses);
  });
  test("no Form 121 hint for a non-resident, even with a resident deposit over the line and nil tax", () => {
    const db = freshHousehold();
    fd(db, "FD", 10_00_000, { institution: "Fictional Bank" });
    const nro = fd(db, "NRO FD", 10_00_000, { institution: "Other Bank" });
    setResidenceTag(db, ravi, nro, "nro");
    // Resident (no answers saved): the hint names the resident bank, never the NRO one.
    const resident = form121Hint(2026, 0 as Paise, projectedDepositTds(db, RAVI, 2026, false));
    assert.match(resident!, /Fictional Bank/);
    assert.doesNotMatch(resident!, /Other Bank/);
    saveResidencyProfile(db, RAVI, abroad);
    const p = projectedDepositTds(db, RAVI, 2026, false);
    assert.ok(p.nonResident);
    assert.equal(form121Hint(2026, 0 as Paise, p), null);
  });
});
