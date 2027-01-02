/**
 * DEC-W30-2 / DEC-T31-16 · Who a deposit is with. A company's (an NBFC's)
 * interest takes no 80TTB, and it deducts tax over ₹10,000 a year, not the
 * bank's ₹50,000 / ₹1,00,000. Synthetic figures only.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { queryEvents, undoEvent, type Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { migrate } from "../db/db.ts";
import { MIGRATIONS } from "../db/schema.ts";
import { freshHousehold, RAVI } from "../engine/identity.test-data.ts";
import type { AisLine } from "../import/ais.ts";
import { setIdentity } from "../import/identity.ts";
import { renderTax } from "../web/pages/tax.ts";
import { taxPageModel } from "../web/screen-data.ts";
import { createAccount } from "./accounts.ts";
import { aisSummary, replaceAis } from "./ais.ts";
import { projectedDepositTds } from "./deposit-tds.ts";
import { describeTerms, getDepositTerms, setDepositTerms } from "./deposits.ts";
import { getDeclaration, saveDeclaration } from "./tax.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };
type Db = ReturnType<typeof freshHousehold>;

/** A payout FD from 01-04-2026: its interest in 2026-27 is principal × rate, 365 days. */
function fd(db: Db, name: string, principal: number, opts: { institution?: string; payer?: string | null; rateBp?: number } = {}) {
  const id = createAccount(db, ravi, {
    name, kind: "tracking", subtype: "fixed-deposit", openingBalance: rupees(principal), holderMemberId: RAVI,
  }).id;
  if (opts.institution) db.prepare(`UPDATE accounts SET institution = ? WHERE id = ?`).run(opts.institution, id);
  setDepositTerms(db, ravi, id, {
    kind: "fd", principal: rupees(principal), rateBp: opts.rateBp ?? 800, compounding: "quarterly", payout: "periodic",
    startDate: "2026-04-01", maturityDate: "2029-04-01", ...(opts.payer !== undefined ? { payerType: opts.payer } : {}),
  }, "2026-04-01");
  return id;
}

describe("migration 0098 · who a deposit is with", () => {
  test("deposits saved before it are with a bank; only the two values are stored", () => {
    const db = new DatabaseSync(":memory:");
    const at = MIGRATIONS.findIndex((m) => m.name === "0098-who-holds-a-deposit");
    assert.ok(at > 0);
    migrate(db, false, at);
    db.exec(`
      INSERT INTO accounts (id,name,kind,subtype,opening_balance,opening_date,created_at)
        VALUES ('fd1','Old FD','tracking','fixed-deposit',0,'2026-01-01','2026-01-01T00:00:00+05:30');
      INSERT INTO deposit_terms (account_id,kind,principal,rate_bp,compounding,start_date,payout,basis_date,created_at,updated_at)
        VALUES ('fd1','fd',10000000,700,'quarterly','2026-01-01','cumulative','2026-01-01','2026-01-01T00:00:00+05:30','2026-01-01T00:00:00+05:30');
    `);
    migrate(db, false);
    assert.equal((db.prepare(`SELECT payer_type FROM deposit_terms WHERE account_id = 'fd1'`).get() as { payer_type: string }).payer_type, "bank");
    db.exec(`UPDATE deposit_terms SET payer_type = 'company' WHERE account_id = 'fd1'`);
    assert.throws(() => db.exec(`UPDATE deposit_terms SET payer_type = 'nbfc' WHERE account_id = 'fd1'`), /CHECK/);
    db.close();
  });
});

describe("DEC-W30-2 · the deposit's terms carry who it is with", () => {
  test("saved, kept when a later save does not say, put back by undo, and only for an FD or RD", () => {
    const db = freshHousehold();
    const id = fd(db, "Company FD", 5_00_000, { payer: "company" });
    assert.equal(getDepositTerms(db, id)!.payerType, "company");
    assert.match(describeTerms(getDepositTerms(db, id)!), /with a company$/);
    // A caller that does not send it (the CAS importer, an older client) changes the rate, not the payer.
    setDepositTerms(db, ravi, id, { kind: "fd", principal: rupees(5_00_000), rateBp: 850, startDate: "2026-04-01" }, "2026-04-02");
    assert.equal(getDepositTerms(db, id)!.payerType, "company");
    setDepositTerms(db, ravi, id, { kind: "fd", principal: rupees(5_00_000), rateBp: 850, startDate: "2026-04-01", payerType: "bank" }, "2026-04-03");
    assert.equal(getDepositTerms(db, id)!.payerType, "bank");
    assert.equal(undoEvent(db, queryEvents(db, { entity: "deposit-terms", entityId: id })[0]!.id, ravi).ok, true);
    assert.equal(getDepositTerms(db, id)!.payerType, "company");
    // A new deposit that does not say is with a bank; a PPF is never with a company.
    assert.equal(getDepositTerms(db, fd(db, "Plain FD", 1_00_000))!.payerType, "bank");
    const ppf = createAccount(db, ravi, { name: "PPF", kind: "tracking", subtype: "asset", openingBalance: 0 as Paise, holderMemberId: RAVI }).id;
    setDepositTerms(db, ravi, ppf, { kind: "ppf", principal: rupees(1_00_000), rateBp: 710, startDate: "2026-04-01", payerType: "company" });
    assert.equal(getDepositTerms(db, ppf)!.payerType, "bank");
    assert.throws(() => setDepositTerms(db, ravi, id, { kind: "fd", principal: rupees(1), rateBp: 700, startDate: "2026-04-01", payerType: "nbfc" }), Refusal);
  });
});

describe("DEC-T31-16 · a company deducts over ₹10,000, whatever the age", () => {
  test("₹40,000 of interest: nothing at a bank, ₹4,000 at a company, senior or not", () => {
    const db = freshHousehold();
    // ₹5,00,000 at 8% paid out: ₹40,000 in 2026-27.
    fd(db, "Bank FD", 5_00_000, { institution: "Fictional Bank" });
    fd(db, "Company FD", 5_00_000, { institution: "Fictional Finance", payer: "company" });
    for (const senior of [false, true]) {
      const p = projectedDepositTds(db, RAVI, 2026, senior);
      const bank = p.payers.find((x) => x.payer === "Fictional Bank")!;
      const company = p.payers.find((x) => x.payer === "Fictional Finance")!;
      assert.equal(bank.interest, rupees(40_000));
      assert.equal(bank.threshold, rupees(senior ? 1_00_000 : 50_000));
      assert.equal(bank.tds, 0);
      assert.equal(company.company, true);
      assert.equal(company.threshold, rupees(10_000));
      assert.equal(company.crosses, true);
      assert.equal(company.tds, rupees(4_000), "10% of ₹40,000");
      assert.equal(p.tds, rupees(4_000));
    }
  });

  test("₹10,000 exactly is not over the line; before 01-04-2025 the line was ₹5,000", () => {
    const db = freshHousehold();
    // ₹1,25,000 at 8% = ₹10,000 a year.
    fd(db, "Small company FD", 1_25_000, { institution: "Fictional Finance", payer: "company" });
    const p = projectedDepositTds(db, RAVI, 2026, false).payers[0]!;
    assert.equal(p.interest, rupees(10_000));
    assert.equal(p.crosses, false);
    assert.equal(p.tds, 0);
    const db2 = freshHousehold();
    const id = createAccount(db2, ravi, { name: "Old company FD", kind: "tracking", subtype: "fixed-deposit", openingBalance: rupees(1_00_000), holderMemberId: RAVI }).id;
    setDepositTerms(db2, ravi, id, { kind: "fd", principal: rupees(1_00_000), rateBp: 800, payout: "periodic", startDate: "2024-04-01", maturityDate: "2027-04-01", payerType: "company" }, "2024-04-01");
    // ₹8,000 a year: over ₹5,000 in 2024-25 (TDS ₹800), under ₹10,000 in 2025-26.
    assert.equal(projectedDepositTds(db2, RAVI, 2024, false).tds, rupees(800));
    assert.equal(projectedDepositTds(db2, RAVI, 2025, false).tds, 0);
  });
});

/** A member of 66 with ₹7,50,000 of pension saved as gross for 2026-27. */
function senior(db: Db) {
  setIdentity(db, ravi, { name: "Ravi", dob: "01011960" });
  saveDeclaration(db, RAVI, 2026, { ...getDeclaration(db, RAVI, 2026), gross: rupees(7_50_000) });
}

describe("DEC-W30-2 · 80TTB is for a bank's, co-operative bank's or post office's deposits", () => {
  test("no AIS: ₹50,000 of company FD interest takes no 80TTB (₹62,400, not ₹52,000); a bank's still does", () => {
    // 7,50,000 + 50,000 − 50,000 standard deduction = 7,50,000. Senior slabs: 10,000 + 20% of 2,50,000 = 60,000; × 1.04 = ₹62,400.
    // With 80TTB ₹50,000: 7,00,000 → 10,000 + 40,000 = 50,000; × 1.04 = ₹52,000.
    const company = freshHousehold();
    senior(company);
    fd(company, "Company FD", 6_25_000, { institution: "Fictional Finance", payer: "company" });
    const c = taxPageModel(company, RAVI, 2026, false);
    assert.equal(c.depositInterest!.used, rupees(50_000));
    assert.equal(c.estimate!.old.interestDeduction, 0);
    assert.equal(c.estimate!.old.total, rupees(62_400));
    assert.match(String(renderTax(c)), /data-testid="company-tds-note"/);

    const bank = freshHousehold();
    senior(bank);
    fd(bank, "Bank FD", 6_25_000, { institution: "Fictional Bank" });
    const b = taxPageModel(bank, RAVI, 2026, false);
    assert.equal(b.estimate!.old.interestDeduction, rupees(50_000));
    assert.equal(b.estimate!.old.interestSection, "80TTB");
    assert.equal(b.estimate!.old.total, rupees(52_000));
    assert.doesNotMatch(String(renderTax(b)), /data-testid="company-tds-note"/);
  });

  test("no AIS, one of each: only the bank's ₹20,000 is the base", () => {
    const db = freshHousehold();
    senior(db);
    fd(db, "Bank FD", 2_50_000, { institution: "Fictional Bank" });           // ₹20,000
    fd(db, "Company FD", 6_25_000, { institution: "Fictional Finance", payer: "company" }); // ₹50,000
    const m = taxPageModel(db, RAVI, 2026, false);
    assert.equal(m.depositInterest!.used, rupees(70_000));
    assert.equal(m.estimate!.old.interestDeduction, rupees(20_000));
  });

  const aisLine = (code: string, section: "tds" | "sft", source: string, amount: number): AisLine => ({
    section, category: "interest-deposit", code, label: "Interest", source, amount: rupees(amount), tds: 0 as Paise,
  });
  function withAis(lines: AisLine[], setup: (db: Db) => void = () => {}) {
    const db = freshHousehold();
    senior(db);
    setup(db);
    const salary: AisLine = { section: "tds", category: "salary", code: "TDS-192", label: "Salary", source: "Fictional Pensions", amount: rupees(7_50_000), tds: 0 as Paise };
    replaceAis(db, RAVI, 2026, { fy: 2026, pan: "ABCDE1234F", lines: [salary, ...lines], notRead: [] }, { panChecked: false, warnings: [] });
    saveDeclaration(db, RAVI, 2026, { ...getDeclaration(db, RAVI, 2026), gross: rupees(8_00_000) });
    return { db, s: aisSummary(db, RAVI, 2026)!, model: taxPageModel(db, RAVI, 2026, false) };
  }

  test("AIS: a TDS-194A line with no interest statement behind it is other interest: ₹62,400, not ₹52,000", () => {
    const { s, model } = withAis([aisLine("TDS-194A", "tds", "FICTIONAL FINANCE LIMITED (MUMF00000A)", 50_000)]);
    assert.equal(s.interestDeposit, 0);
    assert.equal(s.interestOther, rupees(50_000));
    assert.deepEqual(s.companyDepositInterest.map((x) => [x.amount, x.why]), [[rupees(50_000), "tds-only"]]);
    assert.equal(s.incomeOffer, rupees(8_00_000), "the income offered is the same");
    assert.equal(model.estimate!.old.interestDeduction, 0);
    assert.equal(model.estimate!.old.total, rupees(62_400));
    assert.match(String(renderTax(model)), /data-testid="ais-company-interest"/);
  });

  test("AIS: a bank's 194A line stays deposit interest, by its statement or by its name", () => {
    const both = withAis([
      aisLine("TDS-194A", "tds", "FICTIONAL CREDIT (MUMF00000A)", 50_000),
      aisLine("SFT-016(TD)", "sft", "FICTIONAL CREDIT (AAAAA0000A.AB000)", 50_000),
    ]);
    assert.equal(both.s.interestDeposit, rupees(50_000));
    assert.equal(both.model.estimate!.old.total, rupees(52_000));
    const named = withAis([aisLine("TDS-194A", "tds", "FICTIONAL BANK LIMITED (MUMF00000A)", 50_000)]);
    assert.equal(named.s.interestDeposit, rupees(50_000));
    assert.deepEqual(named.s.companyDepositInterest, []);
    assert.equal(named.model.estimate!.old.total, rupees(52_000));
  });

  test("AIS: an NBFC that does send a statement is caught once its deposit is marked as with a company", () => {
    const lines = [
      aisLine("TDS-194A", "tds", "FICTIONAL FINANCE LIMITED (MUMF00000A)", 50_000),
      aisLine("SFT-016(TD)", "sft", "FICTIONAL FINANCE LIMITED (AAAAA0000A.AB000)", 50_000),
    ];
    assert.equal(withAis(lines).model.estimate!.old.total, rupees(52_000), "nothing tells it from a bank");
    const marked = withAis(lines, (db) => { fd(db, "Company FD", 6_25_000, { institution: "Fictional Finance", payer: "company" }); });
    assert.deepEqual(marked.s.companyDepositInterest.map((x) => x.why), ["marked"]);
    assert.equal(marked.model.estimate!.old.total, rupees(62_400));
  });
});
