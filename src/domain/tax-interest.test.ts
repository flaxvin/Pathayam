/**
 * TAX-5 · Interest under 234A, 234B and 234C (s423, s424 and s425 of the
 * Income-tax Act, 2025), checked against the department's own worked figures
 * where it gives them.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import { taxInterest, filingDueDate, type InterestInput } from "./tax-interest.ts";
import { ADVANCE_TAX_RULES } from "./tax.ts";

const rules = ADVANCE_TAX_RULES[2026]!;
const base = (over: Partial<InterestInput>): InterestInput => ({
  fy: 2026, tax: rupees(1_00_000), tds: 0 as Paise, advance: [], selfAssessment: [],
  threshold: rules.threshold, instalments: rules.instalments, advanceExempt: false, filingDate: null,
  ...over,
});
const paid = (date: string, r: number) => ({ date, amount: rupees(r) });

describe("234C / s425", () => {
  test("the department's example: ₹45,500 of tax, only December short, ₹3,125 taken as ₹3,100, ₹93", () => {
    const i = taxInterest(base({
      tax: rupees(45_500),
      advance: [paid("2026-06-15", 8_000), paid("2026-09-15", 11_000), paid("2026-12-15", 12_000), paid("2027-03-15", 14_500)],
    }));
    assert.deepEqual(i.instalments.map((x) => x.interest), [0, 0, rupees(93), 0]);
    assert.equal(i.instalments[2]!.shortfall, rupees(3_100));
    // September was short by ₹1,475 but 36% had been paid, so nothing is charged.
    assert.equal(i.instalments[1]!.shortfall, 0);
    assert.equal(i.s234c, rupees(93));
    assert.equal(i.s234b, null);
  });

  test("June below 12%: 3% on the shortfall against 15% (the FAQ's ₹1,00,000 and ₹10,000: ₹150)", () => {
    const i = taxInterest(base({ advance: [paid("2026-06-15", 10_000), paid("2026-09-15", 35_000), paid("2026-12-15", 30_000), paid("2027-03-15", 25_000)] }));
    assert.equal(i.instalments[0]!.interest, rupees(150));
    assert.equal(i.s234c, rupees(150));
  });

  test("nothing paid: 3% three times and 1% in March", () => {
    const i = taxInterest(base({ tax: rupees(50_000) }));
    assert.deepEqual(i.instalments.map((x) => x.interest), [rupees(225), rupees(675), rupees(1_125), rupees(500)]);
  });

  test("TDS comes off first, and below ₹10,000 there is no advance tax and no interest on it", () => {
    const i = taxInterest(base({ tax: rupees(60_000), tds: rupees(55_000) }));
    assert.deepEqual(i.instalments, []);
    assert.equal(i.s234b, null);
    assert.equal(i.total, 0);
  });

  test("a resident senior citizen with no business income owes none", () => {
    const i = taxInterest(base({ advanceExempt: true }));
    assert.equal(i.s234c, 0);
    assert.equal(i.s234b, null);
  });
});

describe("234B / s424", () => {
  test("under 90% paid: 1% a month from 1 April on the shortfall, to the due date when no filing date is given", () => {
    const i = taxInterest(base({}));
    assert.equal(i.until, "2027-07-31");
    assert.equal(i.s234b!.months, 4);
    assert.equal(i.s234b!.interest, rupees(4_000));
  });

  test("self-assessment tax stops it from the month after it is paid", () => {
    const i = taxInterest(base({ selfAssessment: [paid("2027-05-10", 60_000)], filingDate: "2027-07-20" }));
    // April and May on ₹1,00,000, June and July on ₹40,000.
    assert.equal(i.s234b!.interest, rupees(1_000 + 1_000 + 400 + 400));
  });

  test("90% paid in advance by 31 March: none", () => {
    const i = taxInterest(base({ advance: [paid("2027-03-10", 90_000)] }));
    assert.equal(i.s234b, null);
  });
});

describe("234A / s423", () => {
  test("filed after 31 July: 1% a month from 1 August on what was unpaid, part of a month a month", () => {
    assert.equal(filingDueDate(2026), "2027-07-31");
    const i = taxInterest(base({ tax: rupees(50_000), filingDate: "2027-09-10" }));
    assert.equal(i.s234a!.months, 2);
    assert.equal(i.s234a!.interest, rupees(1_000));
    assert.equal(i.s234b!.months, 6);
    assert.equal(i.total, rupees(2_525 + 3_000 + 1_000));
  });

  test("filed on time, or with the tax paid by the due date: none", () => {
    assert.equal(taxInterest(base({ filingDate: "2027-07-31" })).s234a, null);
    assert.equal(taxInterest(base({ filingDate: "2027-10-01", selfAssessment: [paid("2027-07-30", 1_00_000)] })).s234a, null);
  });
});

import { taxYearDeadlines } from "./tax-interest.ts";

describe("TAX-6 · the year's dates", () => {
  test("tax year 2026-27: four instalments, the return on 31-07-2027, belated or revised by 31-12-2027", () => {
    assert.deepEqual(taxYearDeadlines(2026).map((d) => d.date), [
      "2026-06-15", "2026-09-15", "2026-12-15", "2027-03-15", "2027-07-31", "2027-12-31",
    ]);
  });
  test("none before the 2025 Act, whose dates were not read again", () => {
    assert.deepEqual(taxYearDeadlines(2025), []);
  });
});
