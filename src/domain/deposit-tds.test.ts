/**
 * FORM121-1 · Projected TDS on deposit interest, per bank, and Form 121,
 * which makes a deposit's projected TDS nil for the tax year it was given for.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryEvents, undoEvent, type Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { createAccount } from "./accounts.ts";
import { getDepositTerms, setDepositTerms } from "./deposits.ts";
import { depositValueOn, instalmentDates } from "../deposits/accrual.ts";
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
  test("DEC-W23-9 · a cumulative deposit from 1 April: four quarters compounded to the next 1 April", () => {
    const db = freshHousehold();
    const id = fd(db, "Big FD", 10_00_000);
    const t = { kind: "fd", principal: rupees(10_00_000), instalment: null, rateBp: 700, compounding: "quarterly", startDate: "2026-04-01", maturityDate: "2029-04-01", payout: "cumulative" } as const;
    // 10,00,000 × 1.0175⁴ − 10,00,000 = ₹71,859.03: the fourth quarter ends on 1 April, the year's last moment.
    // (To the value on 31 March it read ₹71,404.47, a day short.)
    const i = depositInterestInYear(t, 2026);
    assert.equal(i, 71_85_903);
    // The second year accrues on the grown balance, so more.
    assert.ok(depositInterestInYear(t, 2027) > i);
    assert.ok(id);
  });
});

/*
 * RECENT-72 (weekly 23-12-2026) · The years of a deposit add up to all the
 * interest it pays. A periodic-payout deposit was measured over 364 days of
 * each year after its first (₹69,808.22 on ₹10,00,000 at 7%, not ₹70,000), and
 * a deposit maturing on 1 April lost its last day in every year.
 */
describe("RECENT-72 · each year's interest adds up to the deposit's whole interest", () => {
  const base = { kind: "fd", principal: rupees(10_00_000), instalment: null, rateBp: 700, compounding: "quarterly" } as const;
  const years = (t: Parameters<typeof depositInterestInYear>[0], closedOn: string | null = null) =>
    [2024, 2025, 2026, 2027, 2028, 2029].map((fy) => depositInterestInYear(t, fy, closedOn));
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  test("a periodic-payout deposit earns a full year's interest in a full year", () => {
    const t = { ...base, payout: "periodic", startDate: "2025-01-15", maturityDate: "2028-01-15" } as const;
    const ys = years(t);
    assert.equal(ys[1], rupees(70_000), "2025-26: 365 days at 7% on ₹10,00,000");
    assert.equal(ys[2], rupees(70_000));
    // 1,095 days in all: three years of ₹70,000.
    assert.equal(sum(ys), rupees(2_10_000));
  });

  test("a deposit maturing on 1 April keeps its last day, in the year ending then", () => {
    const periodic = { ...base, payout: "periodic", startDate: "2025-04-01", maturityDate: "2028-04-01" } as const;
    // 1,096 days (29 February 2028): 10,00,000 × 7% × 1096/365.
    assert.equal(sum(years(periodic)), 210_191_78);
    const cumulative = { ...base, payout: "cumulative", startDate: "2025-04-01", maturityDate: "2028-04-01" } as const;
    // 10,00,000 × 1.0175¹² − 10,00,000.
    assert.equal(sum(years(cumulative)), 231_439_31);
    // DEC-W23-9 · 1 April closes the year before: nothing is left for the year starting that day.
    assert.equal(depositInterestInYear(cumulative, 2028), 0);
    assert.equal(depositInterestInYear(periodic, 2028), 0);
  });

  test("DEC-W23-9 · a payout deposit opened on 1 April earns a whole year's interest in its first year", () => {
    const t = { ...base, payout: "periodic", startDate: "2026-04-01", maturityDate: "2029-04-01" } as const;
    // 01-04-2026 to 01-04-2027 is 365 days: 10,00,000 × 7%. It read ₹69,808.22 (364 days).
    assert.equal(depositInterestInYear(t, 2026), rupees(70_000));
    assert.equal(depositInterestInYear(t, 2027), Math.round(rupees(10_00_000) * 0.07 * 366 / 365), "2027-28 holds 29 February");
    assert.equal(depositInterestInYear(t, 2028), rupees(70_000));
    assert.equal(depositInterestInYear(t, 2029), 0);
  });

  test("DEC-W23-9 · a recurring deposit's years add up, an instalment on 1 April counted once", () => {
    const rd = { kind: "rd", principal: 0 as Paise, instalment: rupees(10_000), rateBp: 700, compounding: "quarterly", startDate: "2026-04-01", maturityDate: "2028-04-01", payout: "cumulative" } as const;
    const ys = years(rd);
    const paid = instalmentDates(rd, "2028-04-01").length * rupees(10_000);
    assert.equal(sum(ys), depositValueOn(rd, "2028-04-01") - paid);
    assert.ok(ys[2]! > 0 && ys[3]! > ys[2]! && ys[4] === 0);
  });

  test("closed part-way, the years add up to the interest to that day", () => {
    const t = { ...base, payout: "periodic", startDate: "2025-01-15", maturityDate: "2028-01-15" } as const;
    // 15-01-2025 to 30-06-2026 is 531 days.
    const whole = Math.round(rupees(10_00_000) * 0.07 * 531 / 365);
    assert.ok(Math.abs(sum(years(t, "2026-06-30")) - whole) <= 2, "to the paisa each year is rounded to");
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
    setForm121(db, ravi, id, 2026);
    assert.equal(projectedDepositTds(db, RAVI, 2026, false).tds, 0);
    assert.ok(projectedDepositTds(db, RAVI, 2027, false).tds > 0);
    setForm121(db, ravi, id, null);
    assert.ok(projectedDepositTds(db, RAVI, 2026, false).tds > 0);
  });

  test("per bank: every deposit there is marked at once", () => {
    const db = freshHousehold();
    fd(db, "FD one", 4_00_000, { institution: "Fictional Bank" });
    fd(db, "FD two", 4_00_000, { institution: "Fictional Bank" });
    assert.equal(setForm121ForPayer(db, ravi, 2026, "fictional bank", true), 2);
    assert.equal(projectedDepositTds(db, RAVI, 2026, false).tds, 0);
  });

  test("another member's deposit is not theirs to mark or to see, and 15G/15H years are refused", () => {
    const db = freshHousehold();
    const priyas = fd(db, "Priya's FD", 10_00_000, { holder: PRIYA });
    assert.throws(() => setForm121(db, ravi, priyas, 2026), Missing);
    assert.deepEqual(projectedDepositTds(db, RAVI, 2026, false).payers, []);
    assert.throws(() => setForm121(db, { memberId: PRIYA, source: "ui" }, priyas, 2025), Refusal);
  });
});

/*
 * TAX-63 (19-12-2026) · A deposit closed during the year earned interest in it
 * up to the closing day; open accounts only dropped it from the line and the
 * TDS table.
 */
describe("TAX-63 · a deposit closed during the year", () => {
  test("its interest counts up to the closing date; closed before the year, not at all", () => {
    const db = freshHousehold();
    const id = fd(db, "Closed FD", 10_00_000);
    const terms = getDepositTerms(db, id)!;
    db.prepare(`UPDATE accounts SET closed_at = ? WHERE id = ?`).run("2026-09-30T11:00:00.000+05:30", id);
    const p = projectedDepositTds(db, RAVI, 2026, false);
    const line = p.payers.flatMap((x) => x.deposits).find((d) => d.accountId === id);
    assert.ok(line, "a deposit closed in the year is still projected");
    assert.equal(line.interest, depositInterestInYear(terms, 2026, "2026-09-30"));
    assert.ok(line.interest > 0 && line.interest < depositInterestInYear(terms, 2026));
    // Closed before the year began: nothing in it.
    assert.deepEqual(projectedDepositTds(db, RAVI, 2027, false).payers, []);
  });
});

/*
 * TAX-62 (19-12-2026) · Marking a Form 121 zeroes that deposit's projected TDS,
 * and was a bare UPDATE: not in Activity and not undoable.
 */
describe("TAX-62 · a Form 121 mark is logged and undoable", () => {
  test("one event with the year before and after; undo puts the old mark back", () => {
    const db = freshHousehold();
    const id = fd(db, "FD", 10_00_000);
    setForm121(db, ravi, id, 2026);
    const [marked] = queryEvents(db, { entity: "deposit-terms", entityId: id, action: "form121" });
    assert.ok(marked);
    assert.deepEqual(marked.before, { form121_fy: null });
    assert.deepEqual(marked.after, { form121_fy: 2026 });
    assert.match(marked.summary ?? "", /Form 121 given for tax year 2026-27 on FD/);
    // The same mark again changes nothing and logs nothing.
    setForm121(db, ravi, id, 2026);
    assert.equal(queryEvents(db, { entity: "deposit-terms", entityId: id, action: "form121" }).length, 1);
    assert.equal(undoEvent(db, marked.id, ravi).ok, true);
    assert.ok(projectedDepositTds(db, RAVI, 2026, false).tds > 0);
    // Unmarking is undone back to the year that was marked.
    setForm121(db, ravi, id, 2026);
    setForm121(db, ravi, id, null);
    const [unmarked] = queryEvents(db, { entity: "deposit-terms", entityId: id, action: "form121" });
    assert.deepEqual(unmarked!.before, { form121_fy: 2026 });
    assert.equal(undoEvent(db, unmarked!.id, ravi).ok, true);
    assert.equal(projectedDepositTds(db, RAVI, 2026, false).tds, 0);
  });

  test("per bank: one event per deposit, each undoable; only the holder may undo", () => {
    const db = freshHousehold();
    fd(db, "FD one", 4_00_000, { institution: "Fictional Bank" });
    fd(db, "FD two", 4_00_000, { institution: "Fictional Bank" });
    setForm121ForPayer(db, ravi, 2026, "Fictional Bank", true);
    const events = queryEvents(db, { entity: "deposit-terms", action: "form121" });
    assert.equal(events.length, 2);
    assert.throws(() => undoEvent(db, events[0]!.id, { memberId: PRIYA, source: "ui" }), /holder/);
    for (const e of events) assert.equal(undoEvent(db, e.id, ravi).ok, true);
    assert.ok(projectedDepositTds(db, RAVI, 2026, false).tds > 0);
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
    setForm121(db, ravi, id, 2026);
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
    setForm121(db, ravi, nro, 2026);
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
