/**
 * NRI-2 · Days in India, and what they make of a member's residence for tax.
 *
 * Residence decides what India taxes: a non-resident is taxed on Indian income
 * only, NRE interest is exempt for somebody living abroad, the 87A rebate is a
 * resident's alone. Somebody who lives part of the year abroad has to count
 * days, and the counting is fiddly — four years back for one test, seven and
 * ten for another. This counts from the stays a member enters (the day they
 * arrived, the day they left) and applies the tests as the Act states them.
 *
 * ## The tests, and where they are
 *
 * Section 6 of the Income-tax Act, 2025 for tax year 2026-27 on, and section 6
 * of the Income-tax Act, 1961 before it. The tests are the same; the clause
 * numbers differ, so each reason names the right one for its year.
 *
 *   - Resident: in India 182 days or more in the year [2025: 6(2)(a); 1961: 6(1)(a)],
 *     or 60 days or more in the year and 365 or more in the four years before
 *     [2025: 6(2)(b); 1961: 6(1)(c)].
 *   - The 60-day test does not apply, in the tax year they leave, to a citizen
 *     who leaves India for a job abroad or as crew of an Indian ship [2025:
 *     6(3), "leaves India in any tax year"; 1961: Expl. 1(a)], nor to
 *     a citizen or person of Indian origin living abroad who comes on a visit
 *     [2025: 6(4); 1961: Expl. 1(b)]. For the visitor whose total income other
 *     than from foreign sources is over ₹15 lakh, it applies with 120 days in
 *     place of 60 [2025: 6(5)].
 *   - Deemed resident: a citizen with that income over ₹15 lakh who is not
 *     liable to tax in any other country by domicile or residence
 *     [2025: 6(7); 1961: 6(1A)].
 *   - Not ordinarily resident (RNOR): a non-resident in 9 of the 10 years
 *     before, or in India 729 days or less in the 7 years before; or the
 *     visitor resident only by the 120-day test (120 to 181 days); or a deemed
 *     resident [2025: 6(13); 1961: 6(6)].
 *
 * Read 04-12-2026: incometaxindia.gov.in/w/section-6-1 (2025 Act) and
 * /w/section-6-65 (1961 Act).
 *
 * ## What is an estimate here
 *
 * The Act does not say how a day is counted. This counts both the day of
 * arrival and the day of departure as days in India, which is the common
 * practice; an adviser may count differently, and a stay of a few days near
 * 60, 120 or 182 can turn on it. The answers about citizenship, work abroad,
 * visiting, income and tax elsewhere are one set for the member and are applied
 * to every year shown, where in life they can change from year to year. The
 * screen says both.
 *
 * ## Privacy
 *
 * A member's stays are theirs, like their tax declaration: every read and
 * write here is by member, nothing is written to the household's activity
 * log, and another member's id finds nothing.
 */

import type { DB } from "../db/db.ts";
import { execute, queryAll, queryOne, newId, transact } from "../db/db.ts";
import {
  addDays, daysBetween, fiscalYearOf, fiscalYearRange, formatDate, isIsoDate, nowIST, todayIST, type IsoDate,
} from "../core/dates.ts";
import { Missing, Refusal } from "../core/refusal.ts";

export type ResidentStatus = "resident" | "rnor" | "non-resident";

export const STATUS_LABELS: Record<ResidentStatus, string> = {
  resident: "Resident (and ordinarily resident)",
  rnor: "Resident but not ordinarily resident (RNOR)",
  "non-resident": "Non-resident",
};

export interface ResidencyProfile {
  /** A citizen of India or a person of Indian origin (the visitor rule, 6(4)). */
  citizenOrPio: boolean;
  /** A citizen of India (the job-abroad rule 6(3), and deemed residence 6(7)). */
  citizen: boolean;
  /** Left India for a job abroad, or as crew of an Indian ship (and works abroad since). */
  employmentAbroad: boolean;
  /**
   * TD6-P5b · The tax year they left (its first calendar year): the only year
   * 6(3) lifts the 60-day test. Null or absent: not given, so no year has it.
   */
  leftForJobFy?: number | null;
  /** Lives abroad and comes to India on visits. */
  visiting: boolean;
  /** Total income other than from foreign sources is over ₹15 lakh. */
  incomeOver15l: boolean;
  /** Liable to tax in another country by domicile or residence. */
  taxedElsewhere: boolean;
  /** A person resident outside India under FEMA, which is what an NRE account's exemption asks. */
  femaOutsideIndia: boolean;
  /** Where they lived before the first stay entered. */
  beforeLog: "india" | "abroad";
}

export interface Stay {
  id: string;
  arrivedOn: IsoDate;
  /** Null while they are still in India. */
  leftOn: IsoDate | null;
}

export const DEFAULT_PROFILE: ResidencyProfile = {
  citizenOrPio: true, citizen: true, employmentAbroad: false, leftForJobFy: null, visiting: false,
  incomeOver15l: false, taxedElsewhere: true, femaOutsideIndia: false, beforeLog: "india",
};

/** The ₹15 lakh in 6(5), 6(7) and 6(13), for the sentence; the test is the member's yes or no. */
export const RESIDENCE_INCOME_LIMIT_RUPEES = 15_00_000;

/** Where the Act's tests are, by tax year. */
interface Clauses {
  act: string;
  days182: string;
  days60: string;
  jobAbroad: string;
  visitor: string;
  days120: string;
  deemed: string;
  rnor: string;
}

const ACT_2025: Clauses = {
  act: "Income-tax Act, 2025",
  days182: "s6(2)(a)", days60: "s6(2)(b)", jobAbroad: "s6(3)", visitor: "s6(4)",
  days120: "s6(5)", deemed: "s6(7)", rnor: "s6(13)",
};
const ACT_1961: Clauses = {
  act: "Income-tax Act, 1961",
  days182: "s6(1)(a)", days60: "s6(1)(c)", jobAbroad: "s6, Explanation 1(a)", visitor: "s6, Explanation 1(b)",
  days120: "s6, Explanation 1(b)", deemed: "s6(1A)", rnor: "s6(6)",
};

/** The 2025 Act governs tax year 2026-27 onwards. */
export function clausesFor(fy: number): Clauses {
  return fy >= 2026 ? ACT_2025 : ACT_1961;
}

/**
 * Days in India in [from, to], both counted, from the stays. Before the first
 * stay, every day counts when they lived in India then. An open stay runs to
 * `today` and no further: days not yet lived are not counted.
 */
export function daysInIndia(
  stays: Stay[], profile: Pick<ResidencyProfile, "beforeLog">, from: IsoDate, to: IsoDate, today: IsoDate,
): number {
  const end = to < today ? to : today;
  if (end < from) return 0;
  const sorted = [...stays].sort((a, b) => a.arrivedOn.localeCompare(b.arrivedOn));
  const days = new Set<string>();
  const add = (a: IsoDate, b: IsoDate) => {
    const lo = a > from ? a : from;
    const hi = b < end ? b : end;
    for (let d = lo; d <= hi; d = addDays(d, 1)) days.add(d);
  };
  const first = sorted[0]?.arrivedOn ?? null;
  if (profile.beforeLog === "india") add(from, first ? addDays(first, -1) : end);
  for (const s of sorted) add(s.arrivedOn, s.leftOn ?? end);
  return days.size;
}

export interface YearResidence {
  fy: number;
  status: ResidentStatus;
  /** Days in India in the year (so far, for the year in progress). */
  days: number;
  /** Days in the four years before (the 60-day test's look-back). */
  previous4: number;
  /** Days in the seven years before (the RNOR look-back). */
  previous7: number;
  /** Of the ten years before, how many were non-resident. */
  nonResidentOf10: number;
  /** The year has not ended yet: the result is so far, not final. */
  inProgress: boolean;
  /** Each step, in words, with the clause it rests on. */
  reasons: string[];
  /** Deemed resident under 6(7) / 6(1A). */
  deemed: boolean;
}

interface Basic { resident: boolean; deemed: boolean; by120: boolean; reasons: string[] }

/** Resident or not, before RNOR is asked. */
function basicResidence(
  fy: number, p: ResidencyProfile, days: number, previous4: number,
): Basic {
  const c = clausesFor(fy);
  const reasons: string[] = [];
  if (days >= 182) {
    reasons.push(`${days} days in India: 182 or more makes you resident (${c.days182}).`);
    return { resident: true, deemed: false, by120: false, reasons };
  }
  reasons.push(`${days} days in India: under 182 (${c.days182}).`);
  /*
   * TD6-P5b · 6(3) is for the citizen who "leaves India in any tax year" for a
   * job abroad: that year only. In a later year somebody working abroad who
   * comes to India comes on a visit, so 6(4) and 6(5) apply (120 days with
   * Indian income over ₹15 lakh). Before the year of leaving they lived here,
   * and the job abroad changes nothing.
   */
  const leftFy = p.leftForJobFy ?? null;
  const jobAbroad = p.employmentAbroad && p.citizen && leftFy === fy;
  const workingAbroad = p.employmentAbroad && (leftFy === null || fy > leftFy);
  const visitor = (p.visiting || workingAbroad) && p.citizenOrPio;
  if (p.employmentAbroad && p.citizen && leftFy === null) {
    reasons.push(
      `You left India for a job abroad, but not in which tax year: the 60-day test is lifted only in that year (${c.jobAbroad}), so no year has it until you give it below.`,
    );
  }
  let threshold: number | null = 60;
  if (jobAbroad) {
    reasons.push(`The 60-day test does not apply in the year a citizen leaves India for a job abroad (${c.jobAbroad}).`);
    threshold = null;
  } else if (visitor && p.incomeOver15l) {
    reasons.push(
      `As a visitor with Indian income over ₹15 lakh, the second test asks for 120 days, not 60 (${c.days120}).`,
    );
    threshold = 120;
  } else if (visitor) {
    reasons.push(`The 60-day test does not apply to a citizen or person of Indian origin living abroad who comes on a visit (${c.visitor}).`);
    threshold = null;
  }
  if (threshold !== null) {
    if (days >= threshold && previous4 >= 365) {
      reasons.push(
        `${days} days this year (${threshold} or more) and ${previous4} in the four years before (365 or more): resident (${c.days60}).`,
      );
      return { resident: true, deemed: false, by120: threshold === 120, reasons };
    }
    reasons.push(
      `${days} days this year and ${previous4} in the four years before: the ${threshold}-day test needs ${threshold} and 365 (${c.days60}).`,
    );
  }
  if (p.citizen && p.incomeOver15l && !p.taxedElsewhere) {
    reasons.push(
      `A citizen with Indian income over ₹15 lakh who is not liable to tax in any other country is deemed resident (${c.deemed}).`,
    );
    return { resident: true, deemed: true, by120: false, reasons };
  }
  reasons.push("Non-resident for the year.");
  return { resident: false, deemed: false, by120: false, reasons };
}

/**
 * The residence of every year from `fromFy` to `toFy`, with the look-backs
 * computed from the same stays. A year after `today` is not given.
 */
export function residenceByYear(
  profile: ResidencyProfile, stays: Stay[], fromFy: number, toFy: number, today: IsoDate = todayIST(),
): YearResidence[] {
  const lastFy = Math.min(toFy, fiscalYearOf(today));
  const daysCache = new Map<number, number>();
  const daysOf = (fy: number): number => {
    let d = daysCache.get(fy);
    if (d === undefined) {
      const { from, to } = fiscalYearRange(fy);
      d = daysInIndia(stays, profile, from, to, today);
      daysCache.set(fy, d);
    }
    return d;
  };
  const sumDays = (fy: number, n: number) => {
    let s = 0;
    for (let k = 1; k <= n; k++) s += daysOf(fy - k);
    return s;
  };
  const basicOf = (fy: number): Basic => basicResidence(fy, profile, daysOf(fy), sumDays(fy, 4));

  const out: YearResidence[] = [];
  for (let fy = fromFy; fy <= lastFy; fy++) {
    const c = clausesFor(fy);
    const basic = basicOf(fy);
    const previous4 = sumDays(fy, 4);
    const previous7 = sumDays(fy, 7);
    let nonResidentOf10 = 0;
    for (let k = 1; k <= 10; k++) if (!basicOf(fy - k).resident) nonResidentOf10++;
    const reasons = [...basic.reasons];
    let status: ResidentStatus = basic.resident ? "resident" : "non-resident";
    if (basic.resident) {
      if (basic.deemed) {
        status = "rnor";
        reasons.push(`A deemed resident is not ordinarily resident (${c.rnor}).`);
      } else if (basic.by120 && daysOf(fy) < 182) {
        status = "rnor";
        reasons.push(`Resident only by the 120-day test, so not ordinarily resident (${c.rnor}).`);
      } else if (nonResidentOf10 >= 9) {
        status = "rnor";
        reasons.push(`Non-resident in ${nonResidentOf10} of the 10 years before: not ordinarily resident (${c.rnor}).`);
      } else if (previous7 <= 729) {
        status = "rnor";
        reasons.push(`${previous7} days in India in the 7 years before, 729 or fewer: not ordinarily resident (${c.rnor}).`);
      } else {
        reasons.push(
          `Non-resident in ${nonResidentOf10} of the 10 years before and ${previous7} days in the 7 years before: ordinarily resident (${c.rnor}).`,
        );
      }
    }
    out.push({
      fy, status, days: daysOf(fy), previous4, previous7, nonResidentOf10,
      inProgress: fiscalYearRange(fy).to > today,
      reasons, deemed: basic.deemed,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Storage: the member's own, by member id only
// ---------------------------------------------------------------------------

interface ProfileRow {
  citizen_or_pio: number; citizen: number; employment_abroad: number; visiting: number;
  income_over_15l: number; taxed_elsewhere: number; fema_outside_india: number; before_log: string;
  left_for_job_fy: number | null;
}

export function getResidencyProfile(db: DB, memberId: string): ResidencyProfile | null {
  const r = queryOne<ProfileRow>(db, `SELECT * FROM member_residency WHERE member_id = ?`, memberId);
  if (!r) return null;
  return {
    citizenOrPio: r.citizen_or_pio === 1, citizen: r.citizen === 1,
    employmentAbroad: r.employment_abroad === 1,
    leftForJobFy: r.employment_abroad === 1 ? r.left_for_job_fy ?? null : null, visiting: r.visiting === 1,
    incomeOver15l: r.income_over_15l === 1, taxedElsewhere: r.taxed_elsewhere === 1,
    femaOutsideIndia: r.fema_outside_india === 1,
    beforeLog: r.before_log === "abroad" ? "abroad" : "india",
  };
}

export function saveResidencyProfile(db: DB, memberId: string, p: ResidencyProfile): void {
  const b = (v: boolean) => (v ? 1 : 0);
  execute(
    db,
    `INSERT INTO member_residency
       (member_id, citizen_or_pio, citizen, employment_abroad, left_for_job_fy, visiting, income_over_15l,
        taxed_elsewhere, fema_outside_india, before_log, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(member_id) DO UPDATE SET
       citizen_or_pio = excluded.citizen_or_pio, citizen = excluded.citizen,
       employment_abroad = excluded.employment_abroad, left_for_job_fy = excluded.left_for_job_fy,
       visiting = excluded.visiting,
       income_over_15l = excluded.income_over_15l, taxed_elsewhere = excluded.taxed_elsewhere,
       fema_outside_india = excluded.fema_outside_india, before_log = excluded.before_log,
       updated_at = excluded.updated_at`,
    memberId, b(p.citizen || p.citizenOrPio), b(p.citizen), b(p.employmentAbroad),
    p.employmentAbroad ? p.leftForJobFy ?? null : null, b(p.visiting),
    b(p.incomeOver15l), b(p.taxedElsewhere), b(p.femaOutsideIndia), p.beforeLog, nowIST(),
  );
}

export function listStays(db: DB, memberId: string): Stay[] {
  return queryAll<{ id: string; arrived_on: string; left_on: string | null }>(
    db,
    `SELECT id, arrived_on, left_on FROM member_stays WHERE member_id = ? ORDER BY arrived_on DESC`,
    memberId,
  ).map((r) => ({ id: r.id, arrivedOn: r.arrived_on, leftOn: r.left_on }));
}

/** A stay in India. Refused when it overlaps one already entered, so no day is counted twice by mistake. */
export function addStay(
  db: DB, memberId: string, arrivedOn: string, leftOn: string | null, today: IsoDate = todayIST(),
): Stay {
  if (!isIsoDate(arrivedOn)) throw new Refusal("Give the date you arrived in India.");
  if (leftOn !== null && !isIsoDate(leftOn)) throw new Refusal("Give the date you left, or leave it blank if you are still here.");
  if (leftOn !== null && leftOn < arrivedOn) throw new Refusal("The day you left is before the day you arrived.");
  if (arrivedOn > today) throw new Refusal("That arrival is in the future. Enter a stay once it has begun.");
  return transact(db, () => {
    const existing = listStays(db, memberId);
    const open = existing.find((s) => s.leftOn === null);
    if (leftOn === null && open) {
      throw new Refusal(`You are already in India from ${formatDate(open.arrivedOn)}. Give that stay a leaving date first.`);
    }
    const end = leftOn ?? "9999-12-31";
    const clash = existing.find((s) => s.arrivedOn <= end && (s.leftOn ?? "9999-12-31") >= arrivedOn);
    if (clash) {
      throw new Refusal(
        `That overlaps the stay from ${formatDate(clash.arrivedOn)}` +
        `${clash.leftOn ? ` to ${formatDate(clash.leftOn)}` : ""}. Change that one instead.`,
      );
    }
    const id = newId();
    execute(
      db,
      `INSERT INTO member_stays (id, member_id, arrived_on, left_on, created_at) VALUES (?,?,?,?,?)`,
      id, memberId, arrivedOn, leftOn, nowIST(),
    );
    return { id, arrivedOn, leftOn };
  });
}

export function deleteStay(db: DB, memberId: string, id: string): Stay {
  const row = queryOne<{ arrived_on: string; left_on: string | null }>(
    db, `SELECT arrived_on, left_on FROM member_stays WHERE id = ? AND member_id = ?`, id, memberId,
  );
  if (!row) throw new Missing("That stay is not one of yours.");
  execute(db, `DELETE FROM member_stays WHERE id = ?`, id);
  return { id, arrivedOn: row.arrived_on, leftOn: row.left_on };
}

/** The length of a stay in days, both ends counted; an open one to today. */
export function stayDays(s: Stay, today: IsoDate = todayIST()): number {
  const end = s.leftOn ?? today;
  return end < s.arrivedOn ? 0 : daysBetween(s.arrivedOn, end) + 1;
}

/**
 * The member's residence for one tax year, or null when they have told the
 * app nothing (no answers saved): the estimate then assumes a resident, as it
 * always has.
 */
export function residenceFor(db: DB, memberId: string, fy: number, today: IsoDate = todayIST()): YearResidence | null {
  const profile = getResidencyProfile(db, memberId);
  if (!profile) return null;
  if (fy > fiscalYearOf(today)) return null;
  return residenceByYear(profile, listStays(db, memberId), fy, fy, today)[0] ?? null;
}
