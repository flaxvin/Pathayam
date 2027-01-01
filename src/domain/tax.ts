/**
 * An income tax estimate, under both regimes, for one person.
 *
 * ## This reverses a stated non-goal
 *
 * `02` N15 said the app must never "compute a tax liability or deduction", and
 * L14 said the same in more words. That was a deliberate decision and it is now
 * deliberately reversed — see `docs/archive/09-decisions-log.md` Q31. The
 * reasoning that retired it: a household that has already told this app every
 * rupee it earned and spent is one screen away from the question it actually
 * wants answered in January, and sending it to a spreadsheet to answer that is
 * not restraint, it is an omission.
 *
 * What has not changed is that this is **arithmetic on numbers you supply**,
 * not advice, and not a return. Every screen that shows it says so.
 *
 * ## Why the rates are data
 *
 * Slabs, the rebate ceiling, the standard deduction and the surcharge bands all
 * change with a Finance Act, usually every February. Written as code they would
 * be a yearly hunt through `if` statements; written as a table keyed by
 * financial year, last year's return still computes with last year's rules
 * while this year's uses this year's — which is what somebody comparing two
 * years actually needs.
 *
 * A year this table does not know is refused rather than guessed. Quietly
 * applying the previous year's slabs to a new one produces a confident number
 * that is wrong, which is worse than no number at all.
 *
 * ## What is deliberately not modelled
 *
 * Clubbing, losses under heads other than capital gains and a lived-in
 * house's interest (capital losses are set off and carried forward,
 * LOSSES-1), presumptive income, foreign income and relief under a treaty.
 * (Marginal relief on the new regime's 87A cliff is modelled — TAX-4 — and
 * on the surcharge — ENGINE-2 and DEC-T31-4, below.) Each of those changes the answer and none of them is
 * here. The screen lists them, because an estimate that hides what it ignores
 * is the kind that gets trusted too far.
 */

import { notIncomeRowSql } from "./borrowed.ts";
import type { Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import {
  ALL_ORDERS, carriedInto, inTime, setOff, type HeadGains, type LossPool, type SetOffLine,
} from "./tax-losses.ts";

export type Regime = "old" | "new";

/** A slab is "everything above `from`, up to `to`, at `rate`". */
export interface Slab {
  /** Inclusive lower bound, in paise. */
  from: Paise;
  /** Exclusive upper bound, or null for the top slab. */
  to: Paise | null;
  /** Basis points, so 5% is 500 and there are no floats in the table. */
  rateBp: number;
}

export interface RegimeRules {
  slabs: Slab[];
  /** Salaried standard deduction. */
  standardDeduction: Paise;
  /**
   * Section 87A: below this taxable income, tax is reduced by at most
   * `rebateCap`. Expressed as the two numbers the Act uses rather than as an
   * effective "no tax below X", because the cap is what actually binds.
   */
  rebateCeiling: Paise;
  rebateCap: Paise;
  /**
   * TAX-4 · Whether income just over `rebateCeiling` gets marginal relief: the
   * tax on slab income is cut so it is no more than the income over the
   * ceiling. The new regime has it (s87A, proviso for 115BAC(1A), as amended
   * by the Finance Act 2025; s156(2)(b) of the Income-tax Act, 2025). The old
   * regime has none: its ₹5,00,000 ceiling stays a cliff.
   */
  rebateMarginalRelief: boolean;
  /** Whether Chapter VI-A deductions (80C, 80D) and HRA apply at all. */
  allowsDeductions: boolean;
  /** Surcharge bands, highest first. */
  surcharge: { above: Paise; rateBp: number }[];
  /**
   * TAX-1 · Section 24(b): the most interest on a loan for a self-occupied
   * house that may be set against other income, across every such house the
   * person has. Null where the regime allows none of it.
   *
   * Keyed by year with the slabs because it is the Act's number, not ours: it
   * was ₹1,50,000 until FY 2013-14 and could move again.
   */
  s24bSelfOccupiedCap: Paise | null;
  /**
   * ENG-7 · Section 80CCD(2): the most of the employer's NPS contribution that
   * may be deducted, as basis points of basic + DA — for a private employer,
   * and for a central or state government one. Allowed under both regimes;
   * 115BAC keeps it when it takes away the rest of Chapter VI-A.
   */
  s80ccd2CapBp: number;
  s80ccd2GovernmentCapBp: number;
  /**
   * DECA-1 · Interest deductions, Chapter VI-A, so null under the new regime
   * (115BAC; 202(1) of the 2025 Act). 80TTA: savings-bank interest, for
   * anyone who is not a resident senior citizen. 80TTB: interest on bank,
   * post-office and co-operative deposits, savings and fixed alike, for a
   * resident senior citizen, in place of 80TTA.
   */
  s80ttaCap: Paise | null;
  s80ttbCap: Paise | null;
  /**
   * ENGINE-P2 · The slabs for a resident aged 60 to 79 and 80 or over at any
   * time in the year, where the regime has them (the old regime only; 115BAC
   * has one table for every age). Absent means the age changes nothing.
   */
  ageSlabs?: { senior: Slab[]; verySenior: Slab[] };
}

/**
 * ENGINE-P2 · Which of the old regime's age tables applies: under 60, 60 to
 * 79 ("senior") or 80 and over ("very senior"), at any time in the year.
 */
export type AgeBand = "under-60" | "senior" | "very-senior";

const RUPEE = 100;
const L = (lakhs: number): Paise => Math.round(lakhs * 100_000 * RUPEE) as Paise;
const R = (rupees: number): Paise => Math.round(rupees * RUPEE) as Paise;

/**
 * Health and education cess, on tax plus surcharge. 4% since FY 2018-19 and
 * unchanged since, so it is one number rather than a column.
 */
const CESS_BP = 400;

/**
 * Section 288B: tax payable is rounded to the nearest ten rupees. Applied once,
 * to the final figure, rather than at each step — rounding the slab tax and
 * again after cess would compound.
 *
 * Without this the screen reports things like ₹3,92,898.48, which is arithmetic
 * nobody will ever pay: the amount actually payable is ₹3,92,900.
 */
const ROUND_TO = 10 * RUPEE;
function roundPayable(amount: Paise): Paise {
  return (Math.round(amount / ROUND_TO) * ROUND_TO) as Paise;
}

/**
 * ENGINE-1 · s288A (1961 Act) and s516 (Income-tax Act, 2025): total income
 * to the nearest multiple of ₹10, any paise being ignored first, a last digit
 * of five or more going up [verified 02-12-2026, incometaxindia.gov.in "How
 * to round off total income before computing tax liability?" and "Section
 * 516"]. ₹2,52,845 and ₹2,52,846.01 are ₹2,52,850; ₹2,52,844.99 is ₹2,52,840.
 */
function roundTotalIncome(amount: number): number {
  if (amount <= 0) return amount;
  const wholeRupees = Math.floor(amount / RUPEE);
  const last = wholeRupees % 10;
  return (wholeRupees - last + (last >= 5 ? 10 : 0)) * RUPEE;
}

const OLD_SLABS: Slab[] = [
  { from: R(0),      to: L(2.5), rateBp: 0 },
  { from: L(2.5),    to: L(5),   rateBp: 500 },
  { from: L(5),      to: L(10),  rateBp: 2000 },
  { from: L(10),     to: null,   rateBp: 3000 },
];

/*
 * ENGINE-P2 · The old regime's age tables. Resident senior citizen (60 or more
 * but under 80 at any time in the year): nil to ₹3,00,000, 5% to ₹5,00,000,
 * then as below 60. Resident super senior (80 or more): nil to ₹5,00,000, no
 * 5% slab. [verified 02-12-2026, incometaxindia.gov.in "Tax Rates" (normal
 * tax regime, AY 2026-27 and AY 2025-26) and incometax.gov.in "Senior
 * Citizens and Super Senior Citizens for AY 2026-2027"] for FY 2025-26.
 * FY 2026-27 shares this table through RULES[2026]: the Finance Bill 2026
 * memorandum keeps the rates (checked by the 01-12-2026 engine pass; the
 * memorandum could not be fetched again on 02-12-2026) [unverified this
 * session].
 */
const OLD_SENIOR_SLABS: Slab[] = [
  { from: R(0),      to: L(3),   rateBp: 0 },
  { from: L(3),      to: L(5),   rateBp: 500 },
  { from: L(5),      to: L(10),  rateBp: 2000 },
  { from: L(10),     to: null,   rateBp: 3000 },
];

const OLD_VERY_SENIOR_SLABS: Slab[] = [
  { from: R(0),      to: L(5),   rateBp: 0 },
  { from: L(5),      to: L(10),  rateBp: 2000 },
  { from: L(10),     to: null,   rateBp: 3000 },
];

const OLD_SURCHARGE = [
  { above: L(200), rateBp: 2500 },
  { above: L(100), rateBp: 1500 },
  { above: L(50),  rateBp: 1000 },
];

/**
 * Financial year → the rules that applied to it.
 *
 * FY 2025-26 is the Finance Act 2025 position: the new regime's slabs were
 * widened, its standard deduction is ₹75,000, and the 87A rebate reaches
 * ₹12,00,000 of taxable income with a cap of ₹60,000.
 *
 * FY 2026-27 is the same table, and that is a checked fact rather than a
 * carry-forward: the Union Budget 2026 announced no change to the slabs, the
 * rebate or the standard deduction under either regime.
 *
 * `RATES_VERIFIED_ON` is the date somebody last confirmed that against the
 * source. A stale table is the dangerous case — worse than a missing one,
 * because it answers — so the screen shows the date, and `staleRatesWarning`
 * below reports when the app is being asked about a year newer than anything
 * in this table.
 */
export const RATES_VERIFIED_ON = "2026-09-19";

/** Where to check them, which is not a blog. */
export const RATES_SOURCE = "https://incometaxindia.gov.in";

export const RULES: Record<number, Record<Regime, RegimeRules>> = {
  2025: {
    old: {
      slabs: OLD_SLABS,
      standardDeduction: R(50_000),
      rebateCeiling: L(5),
      rebateCap: R(12_500),
      rebateMarginalRelief: false,
      allowsDeductions: true,
      surcharge: [{ above: L(500), rateBp: 3700 }, ...OLD_SURCHARGE],
      /*
       * TAX-1 · ₹2,00,000 for a self-occupied house (s24(b), second proviso;
       * carried into the Income-tax Act, 2025 as the cap in its house-property
       * section, in force from 1 April 2026). Retrieved 22-10-2026 by web
       * search — taxguru.in/?p=1026138, angelone.in "Section 24(b) of Income
       * Tax", taxheal.com on clause 22 of the Bill — the department's own site
       * was not reachable to check against; RATES_SOURCE is where to.
       */
      s24bSelfOccupiedCap: L(2),
      /*
       * ENG-7 · 10% of basic + DA, or 14% for a central or state government
       * employer (s80CCD(2) proviso; 14% for state government from FY 2022-23).
       * From the Act as last read for these notes, not re-checked against the
       * department's site, which was not reachable; RATES_SOURCE is where to.
       */
      s80ccd2CapBp: 1000,
      s80ccd2GovernmentCapBp: 1400,
      /*
       * DECA-1 · 80TTA ₹10,000 (savings-bank interest, non-senior citizens)
       * and 80TTB ₹50,000 (deposit interest, resident senior citizens), old
       * regime only. [verified 21-11-2026] for FY 2025-26 (AY 2026-27):
       * incometax.gov.in/iec/foportal/help/individual/return-applicable-1
       * (salaried) and -2 (senior citizens), which also list the only
       * deductions the new regime keeps — neither of these. FY 2026-27, under
       * the Income-tax Act, 2025: the ₹50,000 senior-citizen deduction is
       * s153(1)(b) [verified 21-11-2026, incometaxindia.gov.in "FAQs for
       * senior citizens", tax year 2026-27, "available only under the normal
       * tax regime"]; the ₹10,000 savings-interest deduction carried into the
       * same Act is [unverified] — the Act's text could not be fetched.
       */
      s80ttaCap: R(10_000),
      s80ttbCap: R(50_000),
      ageSlabs: { senior: OLD_SENIOR_SLABS, verySenior: OLD_VERY_SENIOR_SLABS },
    },
    new: {
      slabs: [
        { from: R(0),  to: L(4),  rateBp: 0 },
        { from: L(4),  to: L(8),  rateBp: 500 },
        { from: L(8),  to: L(12), rateBp: 1000 },
        { from: L(12), to: L(16), rateBp: 1500 },
        { from: L(16), to: L(20), rateBp: 2000 },
        { from: L(20), to: L(24), rateBp: 2500 },
        { from: L(24), to: null,  rateBp: 3000 },
      ],
      standardDeduction: R(75_000),
      rebateCeiling: L(12),
      rebateCap: R(60_000),
      rebateMarginalRelief: true,
      allowsDeductions: false,
      // The new regime's surcharge stops at 25%; there is no 37% band.
      surcharge: OLD_SURCHARGE,
      /*
       * TAX-1 · None. Section 115BAC(2) takes away the interest on a
       * self-occupied house under the new regime, and a let-out house's loss
       * may not be set against other heads either. Same sources and date as
       * the old regime's cap above.
       */
      s24bSelfOccupiedCap: null,
      /*
       * ENG-7 · 14% for every employer under 115BAC since the Finance Act 2024
       * (FY 2024-25 on). Same caveat as the old regime's figure.
       */
      s80ccd2CapBp: 1400,
      s80ccd2GovernmentCapBp: 1400,
      // DECA-1 · Neither under the new regime; sources with the old regime's.
      s80ttaCap: null,
      s80ttbCap: null,
    },
  },
};
// Budget 2026 left the slabs, the rebate and the standard deduction unchanged
// under both regimes, so this is the same table rather than a copy that has
// drifted.
RULES[2026] = RULES[2025]!;

/**
 * The newest year this app has rates for. Compared against the year being
 * asked about, so an install that has not been updated in two years says so
 * instead of refusing with no explanation.
 */
export const NEWEST_KNOWN_FY = Math.max(...Object.keys(RULES).map(Number));

/**
 * Null when the rates cover the year in question, otherwise the sentence to
 * put in front of the person.
 *
 * Deliberately not a silent fallback to the previous year's rules: a Finance
 * Act changes these, and applying last year's to this year produces a
 * confident wrong answer, which is the one failure mode a tax screen must not
 * have.
 */
export function staleRatesWarning(fy: number): string | null {
  if (fy <= NEWEST_KNOWN_FY) return null;
  return `This app's rates go up to ${NEWEST_KNOWN_FY}-${String((NEWEST_KNOWN_FY + 1) % 100).padStart(2, "0")}, ` +
    `last checked on ${formatDate(RATES_VERIFIED_ON)}. Slabs change with each Finance Act, so update the app before relying on a later year.`;
}

/** Ceilings on the deductions this models, under the old regime. */
export const LIMITS = {
  s80c: L(1.5),
  /**
   * 80D, for each of its two groups separately — self, spouse and children;
   * and parents: ₹25,000, or ₹50,000 where someone in that group is a senior
   * citizen. So ₹50,000, ₹75,000 or ₹1,00,000 in all.
   */
  s80dStandard: R(25_000),
  s80dSenior: R(50_000),
  /** 80D: preventive health check-ups, across both groups, within their ceilings. */
  s80dCheckup: R(5_000),
};

/**
 * EXTRA-6 · Section 80D, as the Act has it.
 *
 * One figure against one ceiling of ₹25,000 or ₹50,000 was the rule for a
 * household that insures only itself. Premiums for parents are a second
 * deduction with a ceiling of their own: ₹25,000 for yourself and ₹25,000 for
 * your parents is ₹50,000 allowed, not ₹25,000; with a senior parent it is
 * ₹75,000, and with seniors on both sides ₹1,00,000 — where the single box
 * allowed ₹50,000 at most.
 *
 * Preventive check-ups count up to ₹5,000 across the family, inside those
 * ceilings rather than on top: each group's check-up uses that group's room
 * left after its premiums.
 */
export function deduction80D(d: Deductions): Paise {
  const selfCap = d.s80dSenior ? LIMITS.s80dSenior : LIMITS.s80dStandard;
  const parentsCap = d.s80dParentsSenior ? LIMITS.s80dSenior : LIMITS.s80dStandard;
  const self = Math.min(d.s80d, selfCap);
  const parents = Math.min(d.s80dParents ?? 0, parentsCap);
  const checkups = Math.min(
    LIMITS.s80dCheckup,
    Math.min(d.s80dCheckup ?? 0, selfCap - self) + Math.min(d.s80dParentsCheckup ?? 0, parentsCap - parents),
  );
  return (self + parents + checkups) as Paise;
}

export function assertKnownYear(fy: number): void {
  if (!RULES[fy]) {
    throw new Refusal(
      `The rates for ${fy}-${String((fy + 1) % 100).padStart(2, "0")} are not in this app. ` +
      "Slabs change with each Finance Act, and applying another year's would give a confident wrong answer.",
    );
  }
}

/** Tax on an amount, slab by slab. No rounding until the end. */
export function taxOnSlabs(taxable: Paise, slabs: Slab[]): Paise {
  let tax = 0;
  for (const slab of slabs) {
    if (taxable <= slab.from) break;
    const upper = slab.to === null ? taxable : Math.min(taxable, slab.to);
    tax += ((upper - slab.from) * slab.rateBp) / 10_000;
  }
  return Math.round(tax) as Paise;
}

export interface Deductions {
  /** 80C: PF, ELSS, life premium, principal on a home loan, tuition. */
  s80c: Paise;
  /** 80D: health insurance premiums for yourself, your spouse and children. */
  s80d: Paise;
  /** Whether one of them is a senior citizen, which raises that ceiling. */
  s80dSenior: boolean;
  /** EXTRA-6 · 80D: premiums for parents, a deduction with its own ceiling. */
  s80dParents?: Paise;
  /** Whether a parent covered is a senior citizen. */
  s80dParentsSenior?: boolean;
  /** Preventive health check-ups for yourself and family, and for parents. */
  s80dCheckup?: Paise;
  s80dParentsCheckup?: Paise;
  /** Anything else under Chapter VI-A, entered as one figure. */
  other: Paise;
  hra: HraInput | null;
  /**
   * TAX-1 · Interest on loans for a self-occupied house, for the year, before
   * the cap: what the ledger accrued, or the person's own figure. Not Chapter
   * VI-A — it is a loss under "house property" set against other income — so
   * it is its own field and its own line.
   */
  s24b?: Paise;
  /**
   * ENG-7 · Section 80CCD(2): the employer's contribution to the person's NPS
   * account, for the year, before the cap. Capped at a share of basic + DA,
   * which is the figure in `hra.basic`.
   */
  s80ccd2?: Paise;
  /** The employer is a central or state government, which raises the old regime's cap. */
  s80ccd2Government?: boolean;
  /**
   * DECA-1 · How much of `gross` is salary, when the app knows (from the
   * member's AIS). The standard deduction is capped at it rather than at the
   * whole gross: interest and dividends get none. Omitted or null treats the
   * whole gross as salary, as before.
   */
  salary?: Paise | null;
  /**
   * DECA-1 · Savings-bank interest, and interest on other bank, post-office
   * and co-operative deposits, already inside `gross` — the base for 80TTA
   * and 80TTB under the old regime. Omitted is none known.
   */
  interestSavings?: Paise;
  interestDeposits?: Paise;
  /**
   * TAX-64 · Dividends already inside `gross` (from the member's AIS). Taxed
   * at slab rates like the rest, but the surcharge on the tax on them is
   * capped at 15% and they are left out of the 25%/37% band test, as the
   * special-rate gains are. Omitted is none known.
   */
  dividends?: Paise;
  /**
   * DECA-1 · Whether the person is a senior citizen in the year: true takes
   * 80TTB, false or null (not known) 80TTA. Null never takes 80TTB, so an
   * unknown age can only understate the deduction, never overstate it.
   */
  senior?: boolean | null;
  /**
   * ENGINE-P2 · The age band in the year, from the date of birth in Settings.
   * Chooses the old regime's slabs; omitted or null (no date of birth) uses
   * the under-60 table, which can only overstate the tax of somebody older.
   */
  ageBand?: AgeBand | null;
  /**
   * NRI-2 · Residence in the year, from the member's days in India
   * (domain/residency.ts). Omitted or null is resident, as before. A
   * non-resident gets no 87A rebate (s156(1): "an individual resident in
   * India", incometaxindia.gov.in/w/section-156-84), none of the old regime's
   * senior tables (Finance Act 2026, First Schedule, Part I, A(II) and (III):
   * "every individual, being a resident in India", /w/first-schedule-104),
   * so no 80TTB either, and no unused basic exemption set against special-rate
   * gains (the provisos below are a resident's). Read 04-12-2026. An RNOR is
   * resident for all of these.
   */
  residentStatus?: "resident" | "rnor" | "non-resident" | null;
}

export interface HraInput {
  /** HRA actually received in the year. */
  received: Paise;
  /** Rent actually paid in the year. */
  rentPaid: Paise;
  /** Basic salary plus dearness allowance, for the year. */
  basic: Paise;
  /** Rented in one of `hraFiftyPercentCities(fy)`. */
  metro: boolean;
}

/**
 * The cities whose HRA share is half of basic rather than 40%. Income-tax
 * Rules 2026 (CBDT Notification 22/2026, in force 1 April 2026) added
 * Bengaluru, Hyderabad, Pune and Ahmedabad; years before keep the four.
 */
export function hraFiftyPercentCities(fy: number): string[] {
  const four = ["Delhi", "Mumbai", "Kolkata", "Chennai"];
  return fy >= 2026 ? [...four, "Bengaluru", "Hyderabad", "Pune", "Ahmedabad"] : four;
}

/**
 * The HRA exemption: the least of three figures, which is the part people get
 * wrong. Paying no rent exempts nothing, however much HRA was received.
 */
export function hraExemption(hra: HraInput): Paise {
  if (hra.rentPaid <= 0 || hra.received <= 0) return 0 as Paise;
  const tenPercentOfBasic = Math.round(hra.basic * 0.1);
  const overTenPercent = Math.max(0, hra.rentPaid - tenPercentOfBasic);
  const cityShare = Math.round(hra.basic * (hra.metro ? 0.5 : 0.4));
  return Math.max(0, Math.min(hra.received, overTenPercent, cityShare)) as Paise;
}

export interface RegimeEstimate {
  regime: Regime;
  gross: Paise;
  standardDeduction: Paise;
  hraExempt: Paise;
  /** TAX-1 · Section 24(b), after the cap; zero where the regime allows none. */
  homeLoanInterest: Paise;
  /**
   * DEC-W30-1 · The part of `homeLoanInterest` that slab income could not
   * absorb and was set against special-rate gains (111A, then 112, then
   * 112A). Zero where slab income took it all.
   */
  homeLoanInterestAgainstGains: Paise;
  chapterViA: Paise;
  /** ENG-7 · Employer NPS, s80CCD(2), after the cap. Allowed under both regimes. */
  employerNps: Paise;
  /** DECA-1 · 80TTA or 80TTB, after the cap; zero under the new regime. */
  interestDeduction: Paise;
  /** Which of the two `interestDeduction` is, or null when it is zero. */
  interestSection: "80TTA" | "80TTB" | null;
  /** LOSSES-1 · Capital losses set off this year and carried forward; absent where there are none. */
  lossSetOff?: LossWorking | null;
  /**
   * ENGINE-P2 · The age table the slabs came from: null where the regime has
   * one table for every age (new), or no date of birth is known (old, which
   * then uses the under-60 table).
   */
  ageBand: AgeBand | null;
  taxable: Paise;
  taxBeforeRebate: Paise;
  rebate: Paise;
  /**
   * TAX-4 · New-regime marginal relief on the 87A ceiling: how much of the
   * slab tax is taken off so it does not exceed the income over ₹12,00,000.
   * Zero under the old regime and whenever the full rebate applies.
   */
  marginalRelief: Paise;
  /** Tax on capital gains at their own rates, before any rebate taken from it. */
  specialRateTax: Paise;
  surcharge: Paise;
  /**
   * ENGINE-2 · Marginal relief on the surcharge, already taken off
   * `surcharge`: tax and surcharge together never exceed the tax and
   * surcharge on income at the band's threshold by more than the income
   * above it. Zero below every band.
   */
  surchargeRelief: Paise;
  cess: Paise;
  total: Paise;
  /** Total as a percentage of gross plus every gain, to one decimal. */
  effectiveRatePct: number;
  /** Slab income plus special-rate gains: what 87A and the surcharge test. */
  totalIncome: Paise;
  /** Unused basic exemption set against special-rate gains. */
  basicExemptionAgainstGains: Paise;
}

export interface GainsContribution {
  /** Gains taxed at slab rates, which join ordinary income. */
  addToSlabIncome: Paise;
  /** Gains taxed at their own rates, added after the slabs are applied. */
  specialRateTax: Paise;
  /**
   * The special-rate gains themselves, section by section. When present, the
   * estimate computes their tax itself — it has to, because three things the
   * Act does with them depend on the rest of the person's income, which only
   * the estimate knows: the unused basic exemption is set against them, the
   * 87A ceiling and the surcharge band are tested on total income including
   * them, and the surcharge on them is capped at 15%. `specialRateTax` alone
   * is only a fallback for a caller that has nothing more.
   */
  special?: SpecialRateGains;
  /**
   * LOSSES-1 · The part of `addToSlabIncome` that is slab-rated short-term
   * gain (not a buyback's dividend), which a capital loss may reduce.
   */
  slabRatedGain?: Paise;
  /** LOSSES-1 · This year's own capital losses, short- and long-term. */
  currentLosses?: { stcl: Paise; ltcl: Paise };
  /** LOSSES-1 · Losses brought forward from earlier years, by the year they arose. */
  broughtForward?: readonly LossPool[];
}

/**
 * LOSSES-1 · How the year's capital losses were set off under one regime, and
 * what is left to carry into the next year.
 */
export interface LossWorking {
  /** Each head's gain before any loss. */
  before: HeadGains;
  /** And after. */
  after: HeadGains;
  lines: SetOffLine[];
  /** Into the next tax year, by the year each loss arose; expired ones dropped. */
  carryForward: LossPool[];
  /**
   * DEC-T31-5 · Where a short-term loss was split: the slab income (a slab
   * boundary) at which the loss stopped coming off slab-rated gains and went
   * against the other gains. Null or absent where a whole order was kept.
   */
  splitAtSlabIncome?: Paise | null;
}

export interface SpecialRateGains {
  /** s111A: listed equity held short. Positive gain, floored at zero. */
  s111a: Paise;
  s111aBp: number;
  /** s112A: listed equity held long, before the annual exemption. */
  s112a: Paise;
  s112aBp: number;
  s112aExemption: Paise;
  /** s112: gold, property and the rest, held long. */
  s112: Paise;
  s112Bp: number;
}

/**
 * The surcharge on tax at special rates — 111A, 112A and 112 — is capped at
 * 15% whatever the band (Finance Act 2022 extended the 111A/112A cap to 112).
 */
const GAINS_SURCHARGE_CAP_BP = 1500;

export function estimateUnder(
  fy: number, regime: Regime, gross: Paise, deductions: Deductions,
  gains: GainsContribution | null = null,
): RegimeEstimate {
  assertKnownYear(fy);
  const rules = RULES[fy]![regime];
  const nonResident = deductions.residentStatus === "non-resident";

  const hraExempt = rules.allowsDeductions && deductions.hra
    ? hraExemption(deductions.hra)
    : 0 as Paise;

  /*
   * Each Chapter VI-A head is capped separately before they are added. Adding
   * first and capping the total would let an ₹80,000 health premium absorb
   * unused 80C room, which the Act does not permit.
   */
  const chapterViA = rules.allowsDeductions
    ? (Math.min(deductions.s80c, LIMITS.s80c)
      + deduction80D(deductions)
      + deductions.other) as Paise
    : 0 as Paise;

  /*
   * ENG-7 · The employer's NPS contribution, under either regime, capped at a
   * share of basic + DA. Outside 80C's ceiling (80CCE leaves 80CCD(2) out).
   */
  const npsCapBp = deductions.s80ccd2Government ? rules.s80ccd2GovernmentCapBp : rules.s80ccd2CapBp;
  const employerNps = Math.min(
    Math.max(0, deductions.s80ccd2 ?? 0),
    Math.round(((deductions.hra?.basic ?? 0) * npsCapBp) / 10_000),
  ) as Paise;

  /*
   * TAX-1 · Interest on a self-occupied house, capped as the Act caps it. The
   * cap is across every such house, so it applies to the total, not per loan.
   */
  const homeLoanInterest = rules.s24bSelfOccupiedCap === null
    ? 0 as Paise
    : Math.min(Math.max(0, deductions.s24b ?? 0), rules.s24bSelfOccupiedCap) as Paise;

  /*
   * Slab-rated gains — debt, short-term property — are ordinary income and go
   * in before the deductions, because Chapter VI-A reduces gross total income
   * and that includes them.
   */
  const grossWithGains = (gross + (gains?.addToSlabIncome ?? 0)) as Paise;
  const spIn = gains?.special ?? null;

  /*
   * WEALTH-8 · The standard deduction (s16(ia)) is a deduction from salary, up
   * to the salary. It was taken from gross plus slab-rated gains whatever the
   * gross, so a retiree with no salary and ₹20,00,000 of debt-fund gains was
   * taxed on ₹19,25,000 — ₹15,600 understated — and every card printed
   * "Standard deduction −₹75,000" against a gross of ₹0. The declared gross is
   * the only salary this knows of, so the deduction is capped at it.
   *
   * DECA-1 · Unless the caller knows how much of gross is salary (the AIS
   * reports it): then it is capped at that. "₹75,000 [₹50,000 old] or the
   * amount of salary, whichever is lower" — the cap [verified 21-11-2026,
   * incometax.gov.in "FAQs on New Tax vs Old Tax Regime", FAQ 5]; the
   * amounts [verified 21-11-2026, incometaxindia.gov.in "Deductions from
   * Salary": ₹50,000, ₹75,000 under 115BAC(1A)] for FY 2025-26; FY 2026-27
   * unchanged per Budget 2026 (above), not re-read against the 2025 Act
   * [unverified]. Without this an interest-only retiree's ₹12,50,000 took
   * ₹75,000 off and showed ₹0 under the new regime, against ₹52,000.
   */
  const salaryPart = deductions.salary === undefined || deductions.salary === null
    ? gross
    : Math.min(gross, deductions.salary);
  const standardDeduction = Math.min(rules.standardDeduction, Math.max(0, salaryPart)) as Paise;

  /*
   * DECA-1 · 80TTB for a known senior citizen; otherwise 80TTA, on savings
   * interest alone. Old regime only (the caps are null under the new).
   */
  let interestDeduction = 0;
  let interestSection: "80TTA" | "80TTB" | null = null;
  const savingsInterest = Math.max(0, deductions.interestSavings ?? 0);
  const depositInterest = Math.max(0, deductions.interestDeposits ?? 0);
  if (rules.allowsDeductions) {
    if (deductions.senior === true && !nonResident && rules.s80ttbCap !== null) {
      interestDeduction = Math.min(savingsInterest + depositInterest, rules.s80ttbCap);
      if (interestDeduction > 0) interestSection = "80TTB";
    } else if ((deductions.senior !== true || nonResident) && rules.s80ttaCap !== null) {
      interestDeduction = Math.min(savingsInterest, rules.s80ttaCap);
      if (interestDeduction > 0) interestSection = "80TTA";
    }
  }

  /*
   * DEC-W30-1 · The 24(b) interest is a loss under "Income from house
   * property", set off against income under any other head, capital gains
   * included, up to ₹2,00,000 (the cap above): s71(2) and (3A) of the 1961
   * Act for 2025-26, s109(1)(b) of the Income-tax Act, 2025 for 2026-27
   * [verified 01-01-2027, incometaxindia.gov.in/w/section-71-64 and
   * /w/section-109-98]. It was taken from slab income alone and what slab
   * income could not absorb was lost: with no other income, ₹1,50,000 of
   * interest and a ₹10,00,000 111A gain showed ₹1,56,000, the same as with
   * no home loan, against ₹1,24,800.
   *
   * The Act fixes no order among the heads. Slab income takes it first, then
   * the gain with the highest rate (111A, then 112, then 112A, whose
   * exemption applies to what is left). Where Chapter VI-A deductions are
   * then left with no slab income to come off, another order could be
   * lower, so this can only overstate. A loss beyond every income is carried
   * forward against house-property income only (s71B, s110), which this does
   * not model. Capital losses are set off within their own head first
   * (estimateWithLosses), so this sees the gains they leave.
   */
  const beforeHouseProperty = Math.max(0, grossWithGains - standardDeduction - hraExempt);
  let houseLossLeft = spIn ? Math.max(0, homeLoanInterest - beforeHouseProperty) : 0;
  const houseLossTakes = (gain: number): number => {
    const used = Math.min(houseLossLeft, Math.max(0, gain));
    houseLossLeft -= used;
    return used;
  };
  const house111a = spIn ? houseLossTakes(spIn.s111a) : 0;
  const house112 = spIn ? houseLossTakes(spIn.s112) : 0;
  const house112a = spIn ? houseLossTakes(spIn.s112a) : 0;
  const homeLoanInterestAgainstGains = (house111a + house112 + house112a) as Paise;
  const sp = spIn && homeLoanInterestAgainstGains > 0
    ? {
      ...spIn, s111a: (spIn.s111a - house111a) as Paise, s112: (spIn.s112 - house112) as Paise,
      s112a: (spIn.s112a - house112a) as Paise,
    }
    : spIn;

  const slabIncome = Math.max(
    0, grossWithGains - standardDeduction - hraExempt - homeLoanInterest - chapterViA - employerNps
      - interestDeduction,
  );
  /*
   * ENGINE-1 · s288A (s516 of the Income-tax Act, 2025): total income is
   * rounded to the nearest ₹10 — paise dropped, then 5 and up goes up — and
   * tax is worked out on that. The difference is taken off (or added to) the
   * slab income, which is where it sits on a return. Without it ₹5,00,004 of
   * total income under the old regime missed the 87A ceiling and showed
   * ₹13,000 of tax where the Act asks none.
   */
  const unroundedTotal = slabIncome + (sp
    ? Math.max(0, sp.s111a) + Math.max(0, sp.s112) + Math.max(0, sp.s112a)
    : 0);
  const taxable = Math.max(0, slabIncome + roundTotalIncome(unroundedTotal) - unroundedTotal) as Paise;

  /*
   * ENGINE-P2 · The old regime's age tables. Without them a 61-year-old with
   * ₹8,00,000 taxable was shown ₹75,400 under the old regime against ₹72,800,
   * and an 85-year-old ₹13,000 too much, which could tip the comparison to
   * the new regime. The unused basic exemption set against gains below is the
   * same table's nil slab.
   */
  const ageBand = rules.ageSlabs && deductions.ageBand && !nonResident ? deductions.ageBand : null;
  const slabs = ageBand === "very-senior" ? rules.ageSlabs!.verySenior
    : ageBand === "senior" ? rules.ageSlabs!.senior
    : rules.slabs;
  const taxBeforeRebate = taxOnSlabs(taxable, slabs);

  /*
   * Special-rate gains, with the unused basic exemption set against them.
   *
   * A resident whose other income is below the basic exemption sets the
   * shortfall against 111A, 112A and 112 gains before those are taxed (the
   * provisos to 111A(1), 112(1) and 112A(2)). Without it a retiree with no
   * salary and a ₹4,00,000 long-term equity gain was shown ₹35,750 of tax —
   * ₹2,75,000 over the exemption at 12.5%, plus cess — when the new regime's
   * ₹4,00,000 nil slab leaves nothing to pay. It is applied to the 20% gains
   * first, because the Act fixes no order and this one is the person's best.
   */
  const basicExemption = slabs[0]?.rateBp === 0 ? (slabs[0].to ?? 0) : 0;
  let shortfall = nonResident ? 0 : Math.max(0, basicExemption - taxable);
  const setOff = (gain: number): number => {
    const used = Math.min(shortfall, gain);
    shortfall -= used;
    return used;
  };
  let tax111a = 0, tax112 = 0, tax112a = 0, basicExemptionAgainstGains = 0, gainsIncome = 0;
  if (sp) {
    const s111a = Math.max(0, sp.s111a), s112 = Math.max(0, sp.s112), s112a = Math.max(0, sp.s112a);
    gainsIncome = s111a + s112 + s112a;
    const off111a = setOff(s111a);
    const off112 = setOff(s112);
    // The 112A exemption applies to what is left after the shortfall.
    const off112a = setOff(s112a);
    basicExemptionAgainstGains = off111a + off112 + off112a;
    tax111a = Math.round(((s111a - off111a) * sp.s111aBp) / 10_000);
    tax112 = Math.round(((s112 - off112) * sp.s112Bp) / 10_000);
    tax112a = Math.round((Math.max(0, s112a - off112a - sp.s112aExemption) * sp.s112aBp) / 10_000);
  } else {
    // A caller with only a figure: it can only be added as it came.
    tax112a = gains?.specialRateTax ?? 0;
  }

  /*
   * Total income — slab income plus the special-rate gains — is what the 87A
   * ceiling and the surcharge bands are tested against. Testing slab income
   * alone let ₹11,00,000 of salary plus a ₹6,25,000 112A gain (₹17,25,000 in
   * all) take the new regime's rebate as if it were under ₹12,00,000, showing
   * ₹65,000 against ₹1,17,000 actually payable.
   */
  // ENGINE-1 · Already a multiple of ₹10 unless the slab income was too
  // small to take the rounding (deductions above gross, gains in paise).
  const totalIncome = roundTotalIncome(taxable + gainsIncome) as Paise;

  /*
   * What 87A may relieve. Never 112A tax, under either regime. Under the new
   * regime, from 2025-26, no special-rate tax at all; under the old, it does
   * relieve 111A and 112 — so a pensioner with ₹1,00,000 of slab income and a
   * ₹3,00,000 short-term equity gain pays ₹18,200.
   */
  const relievable = regime === "old" ? taxBeforeRebate + tax111a + tax112 : taxBeforeRebate;
  const rebate = !nonResident && totalIncome <= rules.rebateCeiling
    ? Math.min(relievable, rules.rebateCap) as Paise
    : 0 as Paise;

  /*
   * TAX-4 · Marginal relief, new regime only. Just over the ₹12,00,000
   * ceiling the full rebate is gone, and without relief ₹12,10,000 of taxable
   * salary paid ₹63,960 where the Act asks ₹10,400. The relief cuts the tax so
   * that it is no more than the income over the ceiling: ₹61,500 on slabs
   * becomes ₹10,000, plus 4% cess. It runs out at about ₹12,70,588, where the
   * slab tax and the income over the ceiling meet.
   *
   * Source: s87A, the proviso for income under 115BAC(1A) and the further
   * proviso added by the Finance Act 2025 (no deduction beyond the tax at
   * 115BAC(1A) rates), incometaxindia.gov.in/w/section-87a-26; carried into the
   * Income-tax Act, 2025 as s156(2)(b) and s156(3) with the same ₹12,00,000,
   * so FY 2026-27 is unchanged, incometaxindia.gov.in/w/section-156-88; CBDT's
   * Budget 2025 FAQ (Q15-Q20: resident individuals only, the ₹12,10,000 →
   * ₹10,000 example, no rebate on capital gains). All retrieved 11-11-2026.
   *
   * With special-rate gains the Act is not explicit, so this takes the reading
   * that never understates: total income (gains included) sets how far over
   * the ceiling the person is, and only the slab tax is compared with that and
   * relieved. Gains tax is never reduced. This is also how filing software
   * describes its steps (slab tax, excess over ₹12 lakh, the lower of the two).
   * The other reading — compare slab plus gains tax with the excess, then cap
   * the relief at the slab tax — gives more relief when gains are large. Like
   * the basic-exemption adjustment, this assumes a resident.
   */
  const marginalRelief = !nonResident && rules.rebateMarginalRelief && totalIncome > rules.rebateCeiling
    ? Math.max(0, taxBeforeRebate - (totalIncome - rules.rebateCeiling)) as Paise
    : 0 as Paise;

  // The rebate comes off slab tax first, then off 111A, then 112.
  let rebateLeft: number = rebate;
  const takeRebate = (tax: number): number => {
    const used = Math.min(rebateLeft, tax);
    rebateLeft -= used;
    return tax - used;
  };
  const afterRebate = takeRebate(taxBeforeRebate) - marginalRelief;
  const specialAfter = takeRebate(tax111a) + takeRebate(tax112) + tax112a;

  /*
   * Special-rate tax is shown before the rebate, so the rows read slab tax −
   * rebate + special tax. The rebate is never taken from 112A tax (nor, under
   * the new regime, from any of it): folding the two together first is the
   * mistake that makes a calculator tell somebody with a modest salary and a
   * large equity gain that they owe nothing.
   */
  const specialRateTax = (tax111a + tax112 + tax112a) as Paise;
  const taxBeforeSurcharge = (afterRebate + specialAfter) as Paise;

  /*
   * The band is chosen on total income, and the rate on special-rate tax is
   * capped at 15%. Choosing it on slab income alone put ₹45,00,000 of salary
   * plus a ₹20,00,000 111A gain (₹65,00,000) below the 10% band: ₹13,83,200
   * shown against ₹15,21,520 payable.
   */
  /*
   * Except the bands above that cap (25%, 37%): those are tested on income
   * *without* the special-rate gains, and income that crosses ₹2 crore only
   * because of them takes 15% (First Schedule, Part I, Paragraph A). Testing
   * total income put ₹1,50,00,000 of salary plus a ₹1,00,00,000 111A gain in
   * the 25% band: ₹76,96,000 shown against ₹72,71,680.
   */
  /*
   * TAX-64 · Dividends are slab income, but the same paragraph treats them as
   * it treats 111A/112/112A gains: "the rate of surcharge on the amount of
   * income-tax computed in respect of that part of income shall not exceed
   * 15 per cent", and the 25% and 37% bands test "total income (excluding
   * dividend income or capital gains under ... sections 111A, 112 and 112A)"
   * [verified 19-12-2026: Finance Act 2026, First Schedule, Part I, Paragraph
   * F, Table 1, Sl. No. 1, clauses (iii) to (vi), incometaxindia.gov.in/w/
   * first-schedule-104 (stored copy); the same structure was in the 2025
   * Act's First Schedule, Paragraph A]. Without it ₹1.9 crore of salary and
   * ₹20 lakh of dividends bore 25% on the whole slab tax.
   *
   * The Act does not say how much of the slab tax is "in respect of" the
   * dividends. This takes its share of the slab tax in proportion to its
   * share of slab income, the reading that never understates: the other one,
   * the tax the dividends add at the top slab, puts more of the tax under
   * the 15% cap.
   */
  const dividendPart = Math.min(Math.max(0, deductions.dividends ?? 0), taxable);
  const band = rules.surcharge.find((b) =>
    (b.rateBp > GAINS_SURCHARGE_CAP_BP ? taxable - dividendPart : totalIncome) > b.above);
  const surchargeAt = (
    b: { rateBp: number } | undefined, slabTax: number, slabBase: number, specialTax: number = specialAfter,
  ): number => {
    if (!b) return 0;
    const capped = Math.min(b.rateBp, GAINS_SURCHARGE_CAP_BP);
    const gainsBp = sp ? capped : b.rateBp;
    const onDividends = slabBase > 0 ? Math.round((slabTax * Math.min(dividendPart, slabBase)) / slabBase) : 0;
    return Math.round(((slabTax - onDividends) * b.rateBp + onDividends * capped + specialTax * gainsBp) / 10_000);
  };
  const fullSurcharge = surchargeAt(band, afterRebate, taxable);

  /*
   * ENGINE-2 · Marginal relief (Finance Act, First Schedule, Part I): where
   * income crosses ₹50 lakh, ₹1 crore, ₹2 crore or ₹5 crore, tax and
   * surcharge together may exceed what they would be on income of exactly
   * that amount by no more than the income above it [verified 03-12-2026,
   * incometaxindia.gov.in "Tax rates" for individuals, AY 2025-26 and AY
   * 2026-27]. Without it ₹100 of salary over ₹50 lakh under the new regime
   * cost ₹1,12,350 more tax.
   *
   * The income above the threshold is measured as the band measures it, and
   * taken off slab income: the tax at the threshold is the slab tax on what
   * is left, special-rate tax as it is, and the surcharge of the band below.
   *
   * DEC-T31-4 · Where slab income above the nil slab cannot take all of the
   * income above the threshold (the line is crossed by gains, in whole or in
   * part), the rest is taken off the gains, lowest-taxed first: 112A, then
   * 112, then 111A, each taxed again as it would be at that size (the unused
   * basic exemption and the 112A exemption included). The Schedule's formula
   * makes no exception for gains [verified 31-12-2026, Finance Act 2026,
   * First Schedule, incometaxindia.gov.in/w/first-schedule-104] but does not
   * say which income "exceeds" the threshold; taking off the lowest-taxed
   * gain leaves the highest tax at the threshold and so the least relief of
   * any reading. No relief was worked out at all: a 111A gain of ₹50,01,000
   * and nothing else showed ₹10,52,710 under the new regime, ₹95,910 more
   * than at ₹50,00,000; it is ₹9,57,840.
   */
  let surchargeRelief = 0;
  if (band) {
    const basis = band.rateBp > GAINS_SURCHARGE_CAP_BP ? taxable - dividendPart : totalIncome;
    const excess = basis - band.above;
    const slabAtThreshold = taxable - excess;
    const below = rules.surcharge.find((b) => band.above > b.above);
    const actual = afterRebate + specialAfter + fullSurcharge;
    if (excess > 0 && slabAtThreshold >= basicExemption) {
      const slabTaxAtThreshold = taxOnSlabs(slabAtThreshold as Paise, slabs);
      const atThreshold = slabTaxAtThreshold + specialAfter + surchargeAt(below, slabTaxAtThreshold, slabAtThreshold);
      surchargeRelief = Math.min(fullSurcharge, Math.max(0, actual - (atThreshold + excess)));
    } else if (excess > 0 && sp) {
      // Over ₹50 lakh no rebate is left, so the special-rate tax is the tax of each part as it stands.
      const slabAt = Math.min(taxable, basicExemption);
      let rest = excess - (taxable - slabAt);
      const takeOff = (gain: number): number => {
        const used = Math.min(rest, gain);
        rest -= used;
        return gain - used;
      };
      const at112a = takeOff(Math.max(0, sp.s112a));
      const at112 = takeOff(Math.max(0, sp.s112));
      const at111a = takeOff(Math.max(0, sp.s111a));
      let shortfallAt = nonResident ? 0 : Math.max(0, basicExemption - slabAt);
      const exempt = (gain: number): number => {
        const used = Math.min(shortfallAt, gain);
        shortfallAt -= used;
        return gain - used;
      };
      const specialAt = Math.round((exempt(at111a) * sp.s111aBp) / 10_000)
        + Math.round((exempt(at112) * sp.s112Bp) / 10_000)
        + Math.round((Math.max(0, exempt(at112a) - sp.s112aExemption) * sp.s112aBp) / 10_000);
      const slabTaxAt = taxOnSlabs(slabAt as Paise, slabs);
      const atThreshold = slabTaxAt + specialAt + surchargeAt(below, slabTaxAt, slabAt, specialAt);
      surchargeRelief = Math.min(fullSurcharge, Math.max(0, actual - (atThreshold + excess)));
    }
  }
  const surcharge = (fullSurcharge - surchargeRelief) as Paise;
  const cess = Math.round(((taxBeforeSurcharge + surcharge) * CESS_BP) / 10_000) as Paise;
  const total = roundPayable((taxBeforeSurcharge + surcharge + cess) as Paise);
  const incomeTaxed = grossWithGains + gainsIncome + homeLoanInterestAgainstGains;

  return {
    regime, gross: grossWithGains,
    standardDeduction,
    hraExempt, homeLoanInterest, homeLoanInterestAgainstGains, chapterViA, employerNps,
    interestDeduction: interestDeduction as Paise, interestSection, ageBand, taxable,
    taxBeforeRebate, rebate, marginalRelief, specialRateTax, surcharge,
    surchargeRelief: surchargeRelief as Paise, cess, total,
    totalIncome, basicExemptionAgainstGains: basicExemptionAgainstGains as Paise,
    // WEALTH-10 · Over all the income the total is tax on, special-rate gains
    // included. Dividing by gross plus slab-rated gains alone put ₹23,02,300
    // of tax on a ₹1,00,000 salary and a ₹1 crore 111A gain at "2302.3%".
    effectiveRatePct: incomeTaxed > 0 ? Math.round((total / incomeTaxed) * 1000) / 10 : 0,
  };
}

export interface TaxEstimate {
  fy: number;
  old: RegimeEstimate;
  new: RegimeEstimate;
  /** The cheaper one, or null where they are identical to the rupee. */
  better: Regime | null;
  /** How much the cheaper one saves. */
  saves: Paise;
}

/**
 * LOSSES-1 · Whether `gains` carries any capital loss, this year's or brought
 * forward in time for `fy`.
 */
function hasLosses(fy: number, gains: GainsContribution | null): boolean {
  if (!gains) return false;
  const c = gains.currentLosses;
  if (c && (c.stcl > 0 || c.ltcl > 0)) return true;
  return inTime(fy, gains.broughtForward ?? []).some((p) => p.stcl > 0 || p.ltcl > 0);
}

/**
 * LOSSES-1 · One regime's estimate with the year's capital losses set off.
 *
 * Every order the Act allows is tried (`tax-losses.ts`), each run through
 * `estimateUnder` with the gains it leaves, and the one with the least tax is
 * kept; of equal tax, the one that leaves the most to carry forward. The
 * search is per regime because the best order depends on the slab rate a
 * slab-rated gain would bear, and on the basic exemption left for gains.
 */
export function estimateWithLosses(
  fy: number, regime: Regime, gross: Paise, deductions: Deductions,
  gains: GainsContribution | null = null,
): RegimeEstimate {
  if (!gains || !hasLosses(fy, gains)) return estimateUnder(fy, regime, gross, deductions, gains);
  const sp = gains.special ?? null;
  const before: HeadGains = {
    slab: Math.max(0, gains.slabRatedGain ?? 0),
    s111a: Math.max(0, sp?.s111a ?? 0),
    s112: Math.max(0, sp?.s112 ?? 0),
    s112a: Math.max(0, sp?.s112a ?? 0),
  };
  const current = gains.currentLosses ?? { stcl: 0, ltcl: 0 };
  const broughtForward = inTime(fy, gains.broughtForward ?? []);
  const leftOf = (pools: readonly LossPool[]): number => pools.reduce((t, p) => t + p.stcl + p.ltcl, 0);

  /*
   * DEC-T31-5 · A short-term loss may be split between a slab-rated gain and
   * the others (tax-losses.ts). The splits tried: the loss against slab-rated
   * gains stopped where slab income, coming down from its figure with no
   * loss, reaches each slab boundary. Whole orders only showed ₹2,65,200 for
   * a ₹20,00,000 slab-rated gain, a ₹20,00,000 112 gain and a ₹15,00,000
   * short-term loss under the new regime (all of it against the slab-rated
   * gain); ₹8,00,000 there and ₹7,00,000 against the 112 gain is ₹2,31,400.
   */
  const caps: (number | null)[] = [null];
  let slabIncomeUntouched = 0;
  if (sp && before.slab > 0 && before.s111a + before.s112 + before.s112a > 0) {
    const rules = RULES[fy]?.[regime];
    const untouched = estimateUnder(fy, regime, gross, deductions, gains);
    slabIncomeUntouched = untouched.taxable;
    const band = rules?.ageSlabs && untouched.ageBand;
    const slabs = band === "very-senior" ? rules!.ageSlabs!.verySenior
      : band === "senior" ? rules!.ageSlabs!.senior : rules?.slabs ?? [];
    for (const slab of slabs) {
      const cap = untouched.taxable - slab.from;
      if (slab.from > 0 && cap > 0 && cap < before.slab) caps.push(cap);
    }
  }

  let best: { e: RegimeEstimate; working: LossWorking; left: number } | null = null;
  const tried = new Set<string>();
  // Without special-rate gains (a caller with only a figure) only slab-rated gains can take a loss.
  for (const cap of caps) for (const order of sp ? ALL_ORDERS : ALL_ORDERS.slice(0, 1)) {
    const r = setOff(fy, sp ? before : { ...before, s111a: 0, s112: 0, s112a: 0 }, current, broughtForward, order, cap);
    const key = JSON.stringify(r.lines);
    if (tried.has(key)) continue;
    tried.add(key);
    const adjusted: GainsContribution = {
      ...gains,
      addToSlabIncome: (gains.addToSlabIncome - (before.slab - r.gains.slab)) as Paise,
      ...(sp ? { special: { ...sp, s111a: r.gains.s111a as Paise, s112: r.gains.s112 as Paise, s112a: r.gains.s112a as Paise } } : {}),
    };
    const e = estimateUnder(fy, regime, gross, deductions, adjusted);
    const left = leftOf(r.left);
    if (!best || e.total < best.e.total || (e.total === best.e.total && left > best.left)) {
      best = {
        e, left,
        working: {
          before, after: r.gains, lines: r.lines, carryForward: carriedInto(fy + 1, r.left),
          // Only where the cap is what stopped the loss: a split no whole order gives.
          splitAtSlabIncome: cap !== null && before.slab - r.gains.slab === cap ? (slabIncomeUntouched - cap) as Paise : null,
        },
      };
    }
  }
  // The rows show the gains as they came, the loss as its own working.
  return { ...best!.e, lossSetOff: best!.working };
}

export function estimateTax(
  fy: number, gross: Paise, deductions: Deductions,
  gains: GainsContribution | null = null,
): TaxEstimate {
  const oldR = estimateWithLosses(fy, "old", gross, deductions, gains);
  const newR = estimateWithLosses(fy, "new", gross, deductions, gains);
  const diff = Math.abs(oldR.total - newR.total) as Paise;
  return {
    fy, old: oldR, new: newR,
    better: oldR.total === newR.total ? null : (oldR.total < newR.total ? "old" : "new"),
    saves: diff,
  };
}

// ---------------------------------------------------------------------------
// Advance tax
// ---------------------------------------------------------------------------

export interface AdvanceTaxRules {
  /** Advance tax is due only where the year's tax, less TDS, is this or more. */
  threshold: Paise;
  /** The instalments, as cumulative percentages of that tax. */
  instalments: readonly { due: string; cumulativePct: number; label: string }[];
  /**
   * ENGINE-P3 · The section that frees a resident senior citizen with no
   * income from business or profession from advance tax.
   */
  seniorExemptSection: string;
}

/**
 * TAX-3 · The four instalments and the ₹10,000 threshold, keyed by year like
 * the slabs.
 *
 * Section 208 (1961 Act) asks for advance tax where the tax payable for the
 * year, after tax deducted or collected at source, is ₹10,000 or more; section
 * 211 sets 15%, 45%, 75% and 100% by 15 June, 15 September, 15 December and
 * 15 March. The Income-tax Act, 2025, in force from 1 April 2026, carries the
 * same threshold and dates in its advance-tax sections (403 to 408), so FY
 * 2026-27 is the same table. Retrieved 22-10-2026 by web search: the
 * department's "Payment of Advance Tax" tax-calendar page and tutorial,
 * taxguru.in/?p=1077501 and taxtmi.com on the 2025 Act. The department's site
 * itself was not reachable to read directly.
 *
 * ENGINE-P3 · A resident senior citizen (60 or over at any time in the year)
 * with no income under "Profits and gains of business or profession" owes no
 * advance tax: s207 [verified 02-12-2026, incometaxindia.gov.in tutorial
 * "Exemption from payment of advance tax to resident senior citizen", as
 * amended by the Finance Act 2025, and incometax.gov.in "Senior Citizens and
 * Super Senior Citizens for AY 2026-2027"]; s403 of the Income-tax Act, 2025
 * for FY 2026-27 (read on incometaxindia "FAQs for senior citizens" by the
 * 01-12-2026 engine pass; not reachable on 02-12-2026) [unverified this
 * session]. The page drops the instalments for a known senior and says so.
 *
 * Not modelled: presumptive income under 44AD/44ADA is paid in one
 * instalment by 15 March. Interest for paying late or short — 234B on
 * paying under 90% by the year's end, 234C on each instalment — is named on
 * the screen and never computed.
 */
const ADVANCE_2025: AdvanceTaxRules = {
  threshold: R(10_000),
  seniorExemptSection: "207",
  instalments: [
    { due: "06-15", cumulativePct: 15, label: "15 June" },
    { due: "09-15", cumulativePct: 45, label: "15 September" },
    { due: "12-15", cumulativePct: 75, label: "15 December" },
    { due: "03-15", cumulativePct: 100, label: "15 March" },
  ],
};
export const ADVANCE_TAX_RULES: Record<number, AdvanceTaxRules> = {
  2025: ADVANCE_2025,
  // The Income-tax Act, 2025: the same threshold and dates, renumbered.
  2026: { ...ADVANCE_2025, seniorExemptSection: "403 of the Income-tax Act, 2025" },
};

/** The current years' figures, for callers that do not name one. */
export const ADVANCE_TAX_INSTALMENTS = ADVANCE_2025.instalments;
export const ADVANCE_TAX_THRESHOLD = ADVANCE_2025.threshold;

export interface AdvanceInstalment {
  label: string;
  date: string;
  cumulativePct: number;
  cumulativeAmount: Paise;
  /** Payable at this instalment, net of the earlier ones. */
  instalmentAmount: Paise;
  /** TAX-3 · Advance tax paid on or before this date, as entered. */
  paidByThen: Paise;
  /** How far `paidByThen` falls short of `cumulativeAmount`; zero when it does not. */
  shortBy: Paise;
}

/**
 * The instalments on `liability`, which is the year's tax less TDS — the
 * figure section 208 tests. Empty below the threshold, rather than four rows
 * of zero. `payments` are the advance tax paid, dated, so each row can say
 * what has been paid against it.
 */
export function advanceTaxSchedule(
  fy: number, liability: Paise, payments: readonly { date: string; amount: Paise }[] = [],
): AdvanceInstalment[] {
  assertKnownYear(fy);
  const rules = ADVANCE_TAX_RULES[fy]!;
  if (liability < rules.threshold) return [];
  let dueSoFar = 0;
  return rules.instalments.map((i) => {
    const cumulative = Math.round((liability * i.cumulativePct) / 100);
    const instalment = cumulative - dueSoFar;
    dueSoFar = cumulative;
    // The March instalment falls in the calendar year after the FY starts.
    const year = i.due.startsWith("03") ? fy + 1 : fy;
    const date = `${year}-${i.due}`;
    const paidByThen = payments.filter((p) => p.date <= date).reduce((t, p) => t + p.amount, 0);
    return {
      label: i.label,
      date,
      cumulativePct: i.cumulativePct,
      cumulativeAmount: cumulative as Paise,
      instalmentAmount: instalment as Paise,
      paidByThen: paidByThen as Paise,
      shortBy: Math.max(0, cumulative - paidByThen) as Paise,
    };
  });
}

// ---------------------------------------------------------------------------
// TAX-2 · What has been paid already, and what is left
// ---------------------------------------------------------------------------

export interface TaxPaid {
  /** Deducted at source, from Form 16 or 26AS, entered as one figure. */
  tds: Paise;
  advance: Paise;
  selfAssessment: Paise;
}

export interface Settlement {
  regime: Regime;
  total: Paise;
  paid: Paise;
  /** Positive is still to pay; negative is a refund due. */
  balance: Paise;
}

/**
 * The estimate less everything already paid, under one regime. Signed, so a
 * refund reads as one: ₹1,00,000 of tax against ₹1,20,000 deducted is −₹20,000.
 */
export function settle(e: RegimeEstimate, paid: TaxPaid): Settlement {
  const total = paid.tds + paid.advance + paid.selfAssessment;
  return { regime: e.regime, total: e.total, paid: total as Paise, balance: (e.total - total) as Paise };
}

// ---------------------------------------------------------------------------
// Storage, and what the ledger can contribute
// ---------------------------------------------------------------------------

import type { DB } from "../db/db.ts";
import { execute, queryAll, queryOne, newId } from "../db/db.ts";
import { nowIST, fiscalYearRange, formatDate, isIsoDate, type IsoDate } from "../core/dates.ts";

export interface Declaration extends Deductions {
  gross: Paise;
  /**
   * TAX-1 · The person's own figure for 24(b) interest on a self-occupied
   * house, before the cap. Null uses what the ledger accrued.
   */
  s24bOverride?: Paise | null;
  /** TAX-2 · Tax deducted at source for the year, from Form 16 or 26AS. */
  tds?: Paise;
  /** TAX-5 · The day the return was or will be filed, for 234A and 234B; null not known. */
  filingDate?: IsoDate | null;
  /**
   * TAX-40 · The member's own figure for FD/RD interest in the year, income
   * from other sources. Null (or absent) uses what the deposits' terms
   * project. Not used for a year with an AIS imported: its figures win.
   */
  depositInterest?: Paise | null;
}

const EMPTY: Declaration = {
  gross: 0 as Paise, s80c: 0 as Paise, s80d: 0 as Paise,
  s80dSenior: false, s80dParents: 0 as Paise, s80dParentsSenior: false,
  s80dCheckup: 0 as Paise, s80dParentsCheckup: 0 as Paise, other: 0 as Paise, hra: null,
  s24bOverride: null, tds: 0 as Paise, s80ccd2: 0 as Paise, s80ccd2Government: false,
};

export function getDeclaration(db: DB, memberId: string, fy: number): Declaration {
  const row = queryOne<{
    gross: number; s80c: number; s80d: number; s80d_senior: number; other: number;
    s80d_parents: number; s80d_parents_senior: number; s80d_checkup: number; s80d_parents_checkup: number;
    hra_received: number; hra_rent_paid: number; hra_basic: number; hra_metro: number;
    s24b_override: number | null; tds: number; s80ccd2: number; s80ccd2_government: number;
    filing_date: string | null; deposit_interest: number | null;
  }>(
    db,
    `SELECT gross, s80c, s80d, s80d_senior, other,
            s80d_parents, s80d_parents_senior, s80d_checkup, s80d_parents_checkup,
            hra_received, hra_rent_paid, hra_basic, hra_metro, s24b_override, tds,
            s80ccd2, s80ccd2_government, filing_date, deposit_interest
       FROM tax_declarations WHERE member_id = ? AND fy = ?`,
    memberId, fy,
  );
  if (!row) return EMPTY;
  return {
    gross: row.gross as Paise,
    s80c: row.s80c as Paise,
    s80d: row.s80d as Paise,
    s80dSenior: row.s80d_senior === 1,
    s80dParents: row.s80d_parents as Paise,
    s80dParentsSenior: row.s80d_parents_senior === 1,
    s80dCheckup: row.s80d_checkup as Paise,
    s80dParentsCheckup: row.s80d_parents_checkup as Paise,
    other: row.other as Paise,
    s24bOverride: row.s24b_override as Paise | null,
    tds: row.tds as Paise,
    s80ccd2: row.s80ccd2 as Paise,
    s80ccd2Government: row.s80ccd2_government === 1,
    filingDate: row.filing_date,
    depositInterest: row.deposit_interest as Paise | null,
    hra: (row.hra_received || row.hra_rent_paid || row.hra_basic)
      ? {
          received: row.hra_received as Paise,
          rentPaid: row.hra_rent_paid as Paise,
          basic: row.hra_basic as Paise,
          metro: row.hra_metro === 1,
        }
      : null,
  };
}

/**
 * WEALTH-6 · Whether this member has saved anything for the year.
 *
 * The page used `gross > 0` to mean "declared", so a gross income declared as
 * ₹0 — somebody whose only receipt was a gift — fell back to the ledger's
 * receipts and was taxed on the gift, with no way to correct it. A saved row
 * is a declaration, whatever its gross.
 */
export function hasDeclaration(db: DB, memberId: string, fy: number): boolean {
  return queryOne(
    db, `SELECT 1 FROM tax_declarations WHERE member_id = ? AND fy = ?`, memberId, fy,
  ) !== null;
}

export function saveDeclaration(db: DB, memberId: string, fy: number, d: Declaration): void {
  assertKnownYear(fy);
  for (const [label, value] of [
    ["Gross income", d.gross], ["Section 80C", d.s80c], ["Section 80D", d.s80d],
    ["Section 80D for parents", d.s80dParents ?? 0], ["A preventive check-up", d.s80dCheckup ?? 0],
    ["A parents' preventive check-up", d.s80dParentsCheckup ?? 0],
    ["Other deductions", d.other],
    ["Home loan interest", d.s24bOverride ?? 0], ["Tax deducted at source", d.tds ?? 0],
    ["Employer NPS", d.s80ccd2 ?? 0], ["Deposit interest", d.depositInterest ?? 0],
  ] as const) {
    if (value < 0) throw new Refusal(`${label} cannot be negative.`);
  }
  // ENG-7 · The cap is a share of basic + DA; without it nothing could be allowed.
  if ((d.s80ccd2 ?? 0) > 0 && !((d.hra?.basic ?? 0) > 0)) {
    throw new Refusal("Employer NPS is capped at a share of basic + DA. Enter Basic + DA under house rent allowance too.");
  }
  execute(
    db,
    `INSERT INTO tax_declarations
       (member_id, fy, gross, s80c, s80d, s80d_senior, other,
        s80d_parents, s80d_parents_senior, s80d_checkup, s80d_parents_checkup,
        hra_received, hra_rent_paid, hra_basic, hra_metro, s24b_override, tds,
        s80ccd2, s80ccd2_government, deposit_interest, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(member_id, fy) DO UPDATE SET
         gross = excluded.gross, s80c = excluded.s80c, s80d = excluded.s80d,
         s80d_senior = excluded.s80d_senior, other = excluded.other,
         s80d_parents = excluded.s80d_parents, s80d_parents_senior = excluded.s80d_parents_senior,
         s80d_checkup = excluded.s80d_checkup, s80d_parents_checkup = excluded.s80d_parents_checkup,
         hra_received = excluded.hra_received, hra_rent_paid = excluded.hra_rent_paid,
         hra_basic = excluded.hra_basic, hra_metro = excluded.hra_metro,
         s24b_override = excluded.s24b_override, tds = excluded.tds,
         s80ccd2 = excluded.s80ccd2, s80ccd2_government = excluded.s80ccd2_government,
         deposit_interest = excluded.deposit_interest,
         updated_at = excluded.updated_at`,
    memberId, fy, d.gross, d.s80c, d.s80d, d.s80dSenior ? 1 : 0, d.other,
    d.s80dParents ?? 0, d.s80dParentsSenior ? 1 : 0, d.s80dCheckup ?? 0, d.s80dParentsCheckup ?? 0,
    d.hra?.received ?? 0, d.hra?.rentPaid ?? 0, d.hra?.basic ?? 0, d.hra?.metro ? 1 : 0,
    d.s24bOverride ?? null, d.tds ?? 0,
    d.s80ccd2 ?? 0, d.s80ccd2Government ? 1 : 0, d.depositInterest ?? null,
    nowIST(),
  );
}

/**
 * TAX-5 · The day the return was or will be filed. Kept on the declaration,
 * so it needs one: saving it alone would make a saved ₹0 gross out of
 * nothing (WEALTH-6), so with none saved yet it is refused.
 */
export function setFilingDate(db: DB, memberId: string, fy: number, date: IsoDate | null): void {
  assertKnownYear(fy);
  if (date !== null && !isIsoDate(date)) throw new Refusal("That is not a date.");
  if (date !== null && date <= fiscalYearRange(fy).to) {
    throw new Refusal("A return is filed after the year ends, on or after 1 April.");
  }
  if (!hasDeclaration(db, memberId, fy)) {
    throw new Refusal("Save the figures above first; the filing date is kept with them.");
  }
  execute(db, `UPDATE tax_declarations SET filing_date = ? WHERE member_id = ? AND fy = ?`, date, memberId, fy);
}

/**
 * Money that arrived in this financial year, as a starting point only.
 *
 * This is emphatically not taxable income and the screen says so: it counts
 * what landed in accounts the viewer can see, which misses a salary paid into
 * an account this app does not hold, and includes receipts — a refund, a
 * transfer in from outside, a gift — that are not income at all. It is offered
 * because typing a year's salary from memory is worse than correcting a number
 * that is nearly right.
 *
 * ENG-22 · A loan's money paid in is left out: borrowing is never income, and
 * a ₹5,00,000 personal loan made the figure ₹5,00,000 wrong. ENG-23 · So are
 * a sale's proceeds: the gain in them is added from the gains section.
 */
export function incomeInFinancialYear(db: DB, fy: number, visibleAccountIds: string[]): Paise {
  if (visibleAccountIds.length === 0) return 0 as Paise;
  const { from, to } = fiscalYearRange(fy);
  const placeholders = visibleAccountIds.map(() => "?").join(",");
  const row = queryOne<{ total: number }>(
    db,
    `SELECT COALESCE(SUM(t.amount), 0) AS total
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
      WHERE t.deleted_at IS NULL
        AND t.amount > 0
        AND t.transfer_pair_id IS NULL
        AND NOT ${notIncomeRowSql("t")}
        AND a.kind = 'budget'
        AND t.account_id IN (${placeholders})
        AND t.date BETWEEN ? AND ?`,
    ...visibleAccountIds, from, to,
  );
  return (row?.total ?? 0) as Paise;
}

/**
 * E5 · The same receipts as incomeInFinancialYear, account by account, so the
 * tax page can say which accounts its starting figure was summed from — a
 * joint account's salary is counted there, and the member should see that.
 * Only the accounts passed in (those the member can already see), and only
 * the ones with something in them, largest first. The amounts add up to
 * incomeInFinancialYear for the same accounts.
 */
export function incomeByAccountInFinancialYear(
  db: DB, fy: number, visibleAccountIds: string[],
): { accountId: string; name: string; amount: Paise }[] {
  if (visibleAccountIds.length === 0) return [];
  const { from, to } = fiscalYearRange(fy);
  const placeholders = visibleAccountIds.map(() => "?").join(",");
  return queryAll<{ accountId: string; name: string; amount: Paise }>(
    db,
    `SELECT a.id AS accountId, COALESCE(NULLIF(a.nickname, ''), a.name) AS name,
            SUM(t.amount) AS amount
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
      WHERE t.deleted_at IS NULL
        AND t.amount > 0
        AND t.transfer_pair_id IS NULL
        AND NOT ${notIncomeRowSql("t")}
        AND a.kind = 'budget'
        AND t.account_id IN (${placeholders})
        AND t.date BETWEEN ? AND ?
      GROUP BY a.id
     HAVING SUM(t.amount) > 0
      ORDER BY amount DESC, name`,
    ...visibleAccountIds, from, to,
  );
}

// ---------------------------------------------------------------------------
// TAX-2 · Advance and self-assessment tax paid
// ---------------------------------------------------------------------------

/*
 * Dated, one row a challan, because advance tax is measured against dates:
 * what was paid by 15 September is what the September instalment is checked
 * against. TDS is one figure on the declaration instead — Form 16 and 26AS
 * give it as a total, and nothing here turns on when it was deducted.
 *
 * No event is written, the same as a declaration: the activity log is read by
 * the household, and what one member paid in tax is theirs. Every read and
 * every delete is by member, so another member's id finds nothing.
 */

export type TaxPaymentKind = "advance" | "self-assessment";

export interface TaxPayment {
  id: string;
  member_id: string;
  fy: number;
  kind: TaxPaymentKind;
  date: IsoDate;
  amount: Paise;
  note: string | null;
}

export function listTaxPayments(db: DB, memberId: string, fy: number): TaxPayment[] {
  return queryAll<TaxPayment>(
    db,
    `SELECT id, member_id, fy, kind, date, amount, note FROM tax_payments
      WHERE member_id = ? AND fy = ? ORDER BY date, created_at`,
    memberId, fy,
  );
}

export function addTaxPayment(
  db: DB, memberId: string,
  input: { fy: number; kind: TaxPaymentKind; date: IsoDate; amount: Paise; note?: string | null },
): TaxPayment {
  assertKnownYear(input.fy);
  if (input.kind !== "advance" && input.kind !== "self-assessment") {
    throw new Refusal("Say whether it was advance tax or self-assessment tax.");
  }
  if (!isIsoDate(input.date)) throw new Refusal("A tax payment needs the date on its challan.");
  if (!(input.amount > 0)) throw new Refusal("A tax payment needs an amount above zero.");
  const { from, to } = fiscalYearRange(input.fy);
  /*
   * Advance tax for a year is paid inside it — that is what makes it advance.
   * Self-assessment tax is paid once the year's income is known, so any time
   * from its start; most of it in the July after.
   */
  if (input.kind === "advance" && (input.date < from || input.date > to)) {
    throw new Refusal(
      `Advance tax for ${formatFiscalYearShort(input.fy)} is paid between ${formatDate(from)} and ${formatDate(to)}. ` +
      "Paid after that, it is self-assessment tax.",
    );
  }
  if (input.date < from) {
    throw new Refusal(`Tax for ${formatFiscalYearShort(input.fy)} cannot be paid before the year began.`);
  }
  const row: TaxPayment = {
    id: newId(), member_id: memberId, fy: input.fy, kind: input.kind,
    date: input.date, amount: input.amount, note: input.note?.trim() || null,
  };
  execute(
    db,
    `INSERT INTO tax_payments (id, member_id, fy, kind, date, amount, note, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    row.id, row.member_id, row.fy, row.kind, row.date, row.amount, row.note, nowIST(),
  );
  return row;
}

/** Removes one of this member's payments; another member's id is refused as missing. */
export function deleteTaxPayment(db: DB, memberId: string, id: string): TaxPayment {
  const row = queryOne<TaxPayment>(
    db,
    `SELECT id, member_id, fy, kind, date, amount, note FROM tax_payments WHERE id = ? AND member_id = ?`,
    id, memberId,
  );
  if (!row) throw new Missing("That tax payment does not exist.");
  execute(db, `DELETE FROM tax_payments WHERE id = ?`, id);
  return row;
}

/** TDS, advance and self-assessment tax, for the year. */
export function taxPaid(db: DB, memberId: string, fy: number): TaxPaid {
  const payments = listTaxPayments(db, memberId, fy);
  const sum = (kind: TaxPaymentKind) =>
    payments.filter((p) => p.kind === kind).reduce((t, p) => t + p.amount, 0) as Paise;
  return {
    tds: (getDeclaration(db, memberId, fy).tds ?? 0) as Paise,
    advance: sum("advance"),
    selfAssessment: sum("self-assessment"),
  };
}

function formatFiscalYearShort(fy: number): string {
  return `${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
}

