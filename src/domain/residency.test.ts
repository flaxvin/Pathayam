/**
 * NRI-2 · Days in India and the residence tests of section 6.
 *
 * Sources (read 04-12-2026): incometaxindia.gov.in/w/section-6-1 (Income-tax
 * Act, 2025, s6) and /w/section-6-65 (Income-tax Act, 1961, s6).
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import {
  DEFAULT_PROFILE, daysInIndia, residenceByYear, residenceFor, addStay, deleteStay, listStays,
  saveResidencyProfile, getResidencyProfile, type ResidencyProfile, type Stay,
} from "./residency.ts";

const abroad: ResidencyProfile = { ...DEFAULT_PROFILE, beforeLog: "abroad", visiting: true };
const stay = (arrivedOn: string, leftOn: string | null): Stay => ({ id: arrivedOn, arrivedOn, leftOn });

describe("NRI-2 · counting days", () => {
  test("both the day of arrival and the day of departure count", () => {
    assert.equal(daysInIndia([stay("2026-05-01", "2026-05-10")], abroad, "2026-04-01", "2027-03-31", "2027-06-01"), 10);
  });

  test("a stay across 31 March is split between the two years", () => {
    const s = [stay("2026-03-30", "2026-04-02")];
    assert.equal(daysInIndia(s, abroad, "2025-04-01", "2026-03-31", "2027-01-01"), 2);
    assert.equal(daysInIndia(s, abroad, "2026-04-01", "2027-03-31", "2027-01-01"), 2);
  });

  test("an open stay counts to today, not the year's end", () => {
    assert.equal(daysInIndia([stay("2026-12-01", null)], abroad, "2026-04-01", "2027-03-31", "2026-12-04"), 4);
  });

  test("living in India before the first stay counts every day before it", () => {
    const p = { ...DEFAULT_PROFILE, beforeLog: "india" as const };
    // Left on 30-06-2025 for good: 1 April to 30 June is 91 days.
    const s = [stay("2025-06-30", "2025-06-30")];
    assert.equal(daysInIndia(s, p, "2025-04-01", "2026-03-31", "2027-01-01"), 91);
  });
});

describe("NRI-2 · the residence tests", () => {
  test("182 days or more is resident", () => {
    const [y] = residenceByYear(abroad, [stay("2026-04-01", "2026-09-29")], 2026, 2026, "2027-04-10");
    assert.equal(y!.days, 182);
    assert.notEqual(y!.status, "non-resident");
    assert.match(y!.reasons[0]!, /s6\(2\)\(a\)/);
  });

  test("a visiting citizen with 150 days is non-resident: the 60-day test does not apply to them", () => {
    const [y] = residenceByYear(abroad, [stay("2026-04-01", "2026-08-28")], 2026, 2026, "2027-04-10");
    assert.equal(y!.days, 150);
    assert.equal(y!.status, "non-resident");
    assert.ok(y!.reasons.some((r) => /s6\(4\)/.test(r)));
  });

  test("somebody living in India who spends 90 days here and 365 in the four years before is resident", () => {
    const p = { ...DEFAULT_PROFILE, beforeLog: "india" as const };
    // In India throughout until 30-06-2026 (91 days of 2026-27), then away.
    const [y] = residenceByYear(p, [stay("2026-06-30", "2026-06-30")], 2026, 2026, "2027-04-10");
    assert.equal(y!.days, 91);
    assert.equal(y!.status, "resident");
    assert.ok(y!.reasons.some((r) => /s6\(2\)\(b\)/.test(r)));
  });

  test("a citizen who left for a job abroad with 91 days is non-resident", () => {
    const p = { ...DEFAULT_PROFILE, beforeLog: "india" as const, employmentAbroad: true, leftForJobFy: 2026 };
    const [y] = residenceByYear(p, [stay("2026-06-30", "2026-06-30")], 2026, 2026, "2027-04-10");
    assert.equal(y!.status, "non-resident");
    assert.ok(y!.reasons.some((r) => /s6\(3\)/.test(r)));
  });

  test("a visitor with Indian income over ₹15 lakh, 130 days and 365 before is RNOR by the 120-day test", () => {
    const p = { ...abroad, incomeOver15l: true };
    const stays = [
      stay("2022-04-01", "2023-03-31"), // 365 days in 2022-23
      stay("2026-04-01", "2026-08-08"), // 130 days
    ];
    const [y] = residenceByYear(p, stays, 2026, 2026, "2027-04-10");
    assert.equal(y!.days, 130);
    assert.equal(y!.status, "rnor");
    assert.ok(y!.reasons.some((r) => /s6\(5\)/.test(r)));
  });

  test("a citizen with Indian income over ₹15 lakh not taxed anywhere else is deemed resident, and RNOR", () => {
    const p = { ...abroad, incomeOver15l: true, taxedElsewhere: false };
    const [y] = residenceByYear(p, [stay("2026-05-01", "2026-05-20")], 2026, 2026, "2027-04-10");
    assert.equal(y!.status, "rnor");
    assert.equal(y!.deemed, true);
    assert.ok(y!.reasons.some((r) => /s6\(7\)/.test(r)));
  });

  test("a returning NRI after ten years abroad is RNOR in the year they come back", () => {
    const [y] = residenceByYear(abroad, [stay("2026-04-01", null)], 2026, 2026, "2027-04-10");
    assert.equal(y!.status, "rnor");
    assert.equal(y!.nonResidentOf10, 10);
  });

  test("somebody who always lived in India is resident and ordinarily resident", () => {
    const [y] = residenceByYear(DEFAULT_PROFILE, [], 2026, 2026, "2027-04-10");
    assert.equal(y!.status, "resident");
  });

  test("a year before tax year 2026-27 cites the 1961 Act's clauses", () => {
    const [y] = residenceByYear(abroad, [stay("2025-04-01", "2025-12-31")], 2025, 2025, "2026-06-01");
    assert.match(y!.reasons[0]!, /s6\(1\)\(a\)/);
  });

  test("the year in progress says so", () => {
    const [y] = residenceByYear(abroad, [], 2026, 2026, "2026-12-04");
    assert.equal(y!.inProgress, true);
  });
});

describe("TD6-P5b · a job abroad lifts the 60-day test only in the year of leaving", () => {
  // Lived in India to 2022-23, left for a job abroad on 10-05-2023 (tax year 2023-24).
  const job: ResidencyProfile = {
    ...DEFAULT_PROFILE, beforeLog: "india", employmentAbroad: true, incomeOver15l: true, leftForJobFy: 2023,
  };
  const stays = [
    stay("2018-04-01", "2023-05-10"),
    stay("2026-04-01", "2026-08-08"), // 130 days on a visit in 2026-27
  ];
  test("the year of leaving: no 60-day (or 120-day) test, s6(3)", () => {
    const [y] = residenceByYear(job, stays, 2023, 2023, "2027-04-10");
    assert.equal(y!.status, "non-resident");
    assert.ok(y!.reasons.some((r) => /s6, Explanation 1\(a\)/.test(r)));
  });
  test("a later year: a visit, so with Indian income over ₹15 lakh the 120-day test applies, s6(5)", () => {
    const [y] = residenceByYear(job, stays, 2026, 2026, "2027-04-10");
    assert.equal(y!.days, 130);
    assert.equal(y!.status, "rnor");
    assert.ok(y!.reasons.some((r) => /s6\(5\)/.test(r)));
    assert.ok(!y!.reasons.some((r) => /s6\(3\)/.test(r)));
  });
  test("a later year with income under ₹15 lakh: a visitor, so no 60-day test, s6(4)", () => {
    const [y] = residenceByYear({ ...job, incomeOver15l: false }, stays, 2026, 2026, "2027-04-10");
    assert.equal(y!.status, "non-resident");
    assert.ok(y!.reasons.some((r) => /s6\(4\)/.test(r)));
  });
  test("with no year of leaving given, no year gets s6(3), and the reason asks for it", () => {
    const [y] = residenceByYear({ ...job, leftForJobFy: null }, stays, 2026, 2026, "2027-04-10");
    assert.equal(y!.status, "rnor");
    assert.ok(y!.reasons.some((r) => /which tax year/.test(r)));
  });
  test("the year of leaving is saved with the answers, and cleared without a job abroad", () => {
    const db = freshHousehold();
    saveResidencyProfile(db, RAVI, job);
    assert.equal(getResidencyProfile(db, RAVI)!.leftForJobFy, 2023);
    saveResidencyProfile(db, RAVI, { ...job, employmentAbroad: false });
    assert.equal(getResidencyProfile(db, RAVI)!.leftForJobFy, null);
  });
});

describe("NRI-2 · stays are the member's own", () => {
  test("another member sees none of them and cannot delete them", () => {
    const db = freshHousehold();
    const s = addStay(db, RAVI, "2026-05-01", "2026-05-10", "2026-12-04");
    assert.equal(listStays(db, PRIYA).length, 0);
    assert.throws(() => deleteStay(db, PRIYA, s.id), /not one of yours/);
    deleteStay(db, RAVI, s.id);
    assert.equal(listStays(db, RAVI).length, 0);
  });

  test("an overlapping stay is refused", () => {
    const db = freshHousehold();
    addStay(db, RAVI, "2026-05-01", "2026-05-10", "2026-12-04");
    assert.throws(() => addStay(db, RAVI, "2026-05-10", "2026-05-20", "2026-12-04"), /overlaps/);
  });

  test("with no answers saved there is no residence, so the estimate assumes resident", () => {
    const db = freshHousehold();
    assert.equal(residenceFor(db, RAVI, 2026, "2026-12-04"), null);
    saveResidencyProfile(db, RAVI, abroad);
    assert.equal(getResidencyProfile(db, RAVI)!.visiting, true);
    assert.equal(residenceFor(db, RAVI, 2026, "2026-12-04")!.status, "non-resident");
    assert.equal(getResidencyProfile(db, PRIYA), null);
  });
});
