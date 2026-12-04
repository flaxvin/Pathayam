/**
 * TAX-5 · Interest for paying advance tax late or short, and for filing late.
 *
 * TAX-3 already measured each instalment's shortfall; this turns it into the
 * interest the Act charges. Old and new section numbers, read on
 * incometaxindia.gov.in on 03-12-2026:
 *
 *  - 234C, s425 of the Income-tax Act, 2025 (/w/section-425-5): on the
 *    shortfall at each due date against 15%, 45%, 75% and 100% of the tax due
 *    on returned income less TDS, 3% (three months at 1%) for June, September
 *    and December and 1% for March. Nothing for June if 12% was paid by then,
 *    nothing for September if 36% was.
 *  - 234B, s424 (/w/section-424-6): where the advance tax paid is less than
 *    90% of the assessed tax (tax less TDS), 1% for every month or part of a
 *    month from 1 April after the tax year to the day the income is
 *    determined, on the shortfall; tax paid in between (self-assessment tax)
 *    stops it running on what was paid.
 *  - 234A, s423 ("faqs-on-interest-under-section-423-424-425-426", which
 *    maps 234A to 423): 1% for every month or part of a month from the day
 *    after the due date to the day the return is filed, on the tax still
 *    unpaid; self-assessment tax paid by the due date bears none.
 *  - Rule 119A, as the department's page "Interest payable by the taxpayer
 *    under the Income-tax Act" gives it: the amount interest is worked on is
 *    taken down to a multiple of ₹100, any fraction of ₹100 ignored, and part
 *    of a month counts as a whole month. The Income-tax Rules, 2026 number
 *    for it was not read.
 *
 * ## What it assumes
 *
 * The estimate's tax is taken as the tax on returned income and as the
 * assessed tax: the two the Act uses are the same here, since the app files
 * nothing. 234B is worked up to the filing date if one is given, otherwise up
 * to the due date, as if the return were filed on time. The proviso that
 * excuses an instalment's shortfall caused by a capital gain or dividend that
 * arose after it (s425(4)) is named, not applied, so 234C may be overstated
 * for a year with a late gain. Business income under 44AD/44ADA (one
 * instalment in March) is not modelled anywhere in the app.
 */

import type { Paise } from "../core/money.ts";
import type { IsoDate } from "../core/dates.ts";
import { monthOf, monthsBetween } from "../core/dates.ts";

const HUNDRED = 100 * 100;
/** Rule 119A: the amount is taken down to a multiple of ₹100. */
function floorHundred(amount: number): number {
  return amount <= 0 ? 0 : Math.floor(amount / HUNDRED) * HUNDRED;
}

/** The return's due date for a person with no business income: 31 July after the year (s263(1); old 139(1)). */
export function filingDueDate(fy: number): IsoDate {
  return `${fy + 1}-07-31`;
}

export interface DatedPayment {
  date: IsoDate;
  amount: Paise;
}

export interface InstalmentInterest {
  date: IsoDate;
  cumulativePct: number;
  /** What was due by then, and paid by then. */
  due: Paise;
  paid: Paise;
  /** The shortfall interest is worked on, after Rule 119A; zero where none is charged. */
  shortfall: Paise;
  months: number;
  interest: Paise;
}

export interface MonthlyInterest {
  from: IsoDate;
  to: IsoDate;
  months: number;
  /** Sum over the months of 1% on each month's shortfall. */
  interest: Paise;
  /** The shortfall in the first month, for the sentence that explains it. */
  firstShortfall: Paise;
}

export interface TaxInterest {
  /** Tax less TDS: what the advance-tax rules measure. */
  assessed: Paise;
  /** 234C / s425. Empty where no advance tax was due. */
  instalments: InstalmentInterest[];
  s234c: Paise;
  /** 234B / s424; null where none is charged. */
  s234b: MonthlyInterest | null;
  /** 234A / s423; null where none is charged (filed on time, no date, or nothing left to pay). */
  s234a: MonthlyInterest | null;
  /** The day 234B was worked up to, and whether it is the filing date given. */
  until: IsoDate;
  untilFiling: boolean;
  dueDate: IsoDate;
  total: Paise;
}

export interface InterestInput {
  fy: number;
  /** The year's tax under the regime the estimate prefers. */
  tax: Paise;
  tds: Paise;
  advance: readonly DatedPayment[];
  selfAssessment: readonly DatedPayment[];
  /** Advance tax is due only at or above this, tax less TDS (₹10,000). */
  threshold: Paise;
  /** The instalments, cumulative %, keyed "MM-DD" (ADVANCE_TAX_RULES). */
  instalments: readonly { due: string; cumulativePct: number }[];
  /** A resident senior citizen with no business income owes no advance tax (s207; s403). */
  advanceExempt: boolean;
  filingDate: IsoDate | null;
}

/**
 * 1% a month on what is outstanding, month by month from `from` through the
 * month containing `to`. A payment counts from the month after it was made,
 * as interest runs up to the day of payment and part of a month is a month.
 */
function monthly(owed: number, from: IsoDate, to: IsoDate, payments: readonly DatedPayment[]): MonthlyInterest | null {
  if (to < from || owed <= 0) return null;
  const start = monthOf(from);
  const months = monthsBetween(start, monthOf(to)) + 1;
  let interest = 0;
  let first = -1;
  for (let k = 0; k < months; k++) {
    const monthStart = addMonthKey(start, k);
    const paidBefore = payments.filter((p) => p.date < monthStart).reduce((t, p) => t + p.amount, 0);
    const base = floorHundred(owed - paidBefore);
    if (first < 0) first = base;
    interest += base / 100;
  }
  if (interest <= 0) return null;
  return { from, to, months, interest: Math.round(interest) as Paise, firstShortfall: Math.max(0, first) as Paise };
}

function addMonthKey(month: string, k: number): IsoDate {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1 + k;
  return `${y + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-01`;
}

export function taxInterest(i: InterestInput): TaxInterest {
  const assessed = Math.max(0, i.tax - i.tds);
  const dueDate = filingDueDate(i.fy);
  const until = i.filingDate ?? dueDate;
  const liable = !i.advanceExempt && assessed >= i.threshold;

  // 234C / s425: each instalment.
  const instalments: InstalmentInterest[] = [];
  if (liable) {
    for (const inst of i.instalments) {
      const year = inst.due.startsWith("03") ? i.fy + 1 : i.fy;
      const date = `${year}-${inst.due}`;
      const paid = i.advance.filter((p) => p.date <= date).reduce((t, p) => t + p.amount, 0);
      const due = Math.round((assessed * inst.cumulativePct) / 100);
      // s425(2): nothing for June at 12% paid, nothing for September at 36%.
      const tolerance = inst.cumulativePct === 15 ? 12 : inst.cumulativePct === 45 ? 36 : inst.cumulativePct;
      const charged = paid * 100 < assessed * tolerance;
      const shortfall = charged ? floorHundred(due - paid) : 0;
      const months = inst.cumulativePct === 100 ? 1 : 3;
      instalments.push({
        date, cumulativePct: inst.cumulativePct, due: due as Paise, paid: paid as Paise,
        shortfall: shortfall as Paise, months, interest: Math.round((shortfall * months) / 100) as Paise,
      });
    }
  }
  const s234c = instalments.reduce((t, x) => t + x.interest, 0) as Paise;

  // 234B / s424: under 90% paid in advance by 31 March.
  const advancePaid = i.advance.filter((p) => p.date <= `${i.fy + 1}-03-31`).reduce((t, p) => t + p.amount, 0);
  const s234b = liable && advancePaid * 100 < assessed * 90
    ? monthly(assessed - advancePaid, `${i.fy + 1}-04-01`, until, i.selfAssessment)
    : null;

  // 234A / s423: filed after the due date, on what was still unpaid by it.
  let s234a: MonthlyInterest | null = null;
  if (i.filingDate && i.filingDate > dueDate) {
    const paidByDue = i.selfAssessment.filter((p) => p.date <= dueDate).reduce((t, p) => t + p.amount, 0);
    const after = i.selfAssessment.filter((p) => p.date > dueDate);
    const dayAfter = `${i.fy + 1}-08-01`;
    s234a = monthly(assessed - advancePaid - paidByDue, dayAfter, i.filingDate, after);
  }

  return {
    assessed: assessed as Paise, instalments, s234c, s234b, s234a,
    until, untilFiling: i.filingDate !== null, dueDate,
    total: (s234c + (s234b?.interest ?? 0) + (s234a?.interest ?? 0)) as Paise,
  };
}

export interface Deadline {
  date: IsoDate;
  what: string;
  /** The section, under the Income-tax Act, 2025. */
  section: string;
}

/**
 * TAX-6 · The year's dates, each read on incometaxindia.gov.in on 03-12-2026:
 * the advance-tax instalments (s408(1), /w/section-408-6: not less than 15%,
 * 45%, 75% and the whole by 15 June, 15 September, 15 December and 15 March);
 * the return's due date for a person whose accounts need no audit, 31 July
 * (s263(1), Table, "any other assessee", /w/section-263-72); and a belated or
 * revised return within nine months of the year's end (s263(4) and (5), the
 * same page). The e-filing portal's FAQ says the Finance Bill, 2026 proposed
 * twelve months for a revised return; that was not confirmed as enacted, so
 * the Act's nine months stand here. Only for tax years under the 2025 Act;
 * an empty list before it.
 */
export function taxYearDeadlines(fy: number): Deadline[] {
  if (fy < 2026) return [];
  const next = fy + 1;
  return [
    { date: `${fy}-06-15`, what: "Advance tax: 15% of the year's tax, less TDS", section: "408(1)" },
    { date: `${fy}-09-15`, what: "Advance tax: 45%", section: "408(1)" },
    { date: `${fy}-12-15`, what: "Advance tax: 75%", section: "408(1)" },
    { date: `${next}-03-15`, what: "Advance tax: the whole", section: "408(1)" },
    { date: filingDueDate(fy), what: "Return due, where no audit is needed", section: "263(1)" },
    { date: `${next}-12-31`, what: "Last day for a belated return, or to revise one", section: "263(4), 263(5)" },
  ];
}
