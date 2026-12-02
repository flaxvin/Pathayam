/**
 * Dates — civil dates in IST, no wall-clock arithmetic.
 *
 * A date in this app is a civil date: the day something happened, with no time
 * and no zone attached. It is stored and passed around as "YYYY-MM-DD" so it
 * sorts lexically, compares with ===, and cannot drift across a zone boundary.
 *
 * "Today" is always evaluated in IST regardless of the device's setting (L12).
 * A member in another zone entering a spend at 01:00 local must not book it to
 * a different day than the household sees.
 *
 * Implements L3, L4, L12 of `02` §6.
 */

/** A civil date, "YYYY-MM-DD". */
export type IsoDate = string;

/** A budget month, "YYYY-MM". The unit assignments belong to (R7). */
export type MonthKey = string;

/** IST is UTC+5:30 with no daylight saving, which makes this a fixed offset. */
const IST_OFFSET_MINUTES = 5 * 60 + 30;

export function todayIST(now: Date = new Date()): IsoDate {
  const shifted = new Date(now.getTime() + IST_OFFSET_MINUTES * 60_000);
  return shifted.toISOString().slice(0, 10);
}

export function nowIST(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + IST_OFFSET_MINUTES * 60_000);
  return shifted.toISOString().replace("Z", "+05:30");
}

export function isIsoDate(v: unknown): v is IsoDate {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number) as [number, number, number];
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth(y, m);
}

export function isMonthKey(v: unknown): v is MonthKey {
  if (typeof v !== "string" || !/^\d{4}-\d{2}$/.test(v)) return false;
  const m = Number(v.slice(5));
  return m >= 1 && m <= 12;
}

export function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

export function monthOf(date: IsoDate): MonthKey {
  return date.slice(0, 7);
}

export function firstDayOfMonth(month: MonthKey): IsoDate {
  return `${month}-01`;
}

export function lastDayOfMonth(month: MonthKey): IsoDate {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5));
  return `${month}-${String(daysInMonth(year, m)).padStart(2, "0")}`;
}

/** Shift a month key by `delta` months. addMonths("2026-12", 1) === "2027-01". */
export function addMonths(month: MonthKey, delta: number): MonthKey {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5));
  const total = year * 12 + (m - 1) + delta;
  const newYear = Math.floor(total / 12);
  const newMonth = total - newYear * 12 + 1;
  return `${String(newYear).padStart(4, "0")}-${String(newMonth).padStart(2, "0")}`;
}

/** Whole months from `a` to `b`. monthsBetween("2026-08", "2026-11") === 3. */
export function monthsBetween(a: MonthKey, b: MonthKey): number {
  const ay = Number(a.slice(0, 4));
  const am = Number(a.slice(5));
  const by = Number(b.slice(0, 4));
  const bm = Number(b.slice(5));
  return (by * 12 + bm) - (ay * 12 + am);
}

export function addDays(date: IsoDate, delta: number): IsoDate {
  const t = Date.parse(`${date}T00:00:00Z`) + delta * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * Whether an asset bought on `from` and sold on `to` was held for MORE than
 * `months` calendar months — the test the Income-tax Act actually states for
 * long-term capital gains ("more than twelve months", "more than twenty-four").
 *
 * Counted in months, not days, because the two disagree at the edges: bought
 * 2024-02-28 and sold 2025-02-28 is 366 days (a leap year sits between them),
 * which a `> 365` test calls long-term, but it is exactly twelve months, which
 * is not more than twelve — short-term, at 20% rather than 12.5%. A month-end
 * purchase anniversaries on the last day of a shorter month: 2024-02-29 plus
 * twelve months is 2025-02-28.
 */
export function heldMoreThanMonths(from: IsoDate, to: IsoDate, months: number): boolean {
  const target = addMonths(from.slice(0, 7) as MonthKey, months);
  const day = Math.min(
    Number(from.slice(8, 10)),
    daysInMonth(Number(target.slice(0, 4)), Number(target.slice(5))),
  );
  const anniversary = `${target}-${String(day).padStart(2, "0")}`;
  return to > anniversary;
}

/** Sunday is 0, matching `Date.prototype.getUTCDay`. */
export const WEEKDAY_NAMES = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
] as const;

/** 1st through 4th, or the last one in the month. */
export type WeekdayOrdinal = 1 | 2 | 3 | 4 | -1;

export const WEEKDAY_ORDINAL_NAMES: Record<WeekdayOrdinal, string> = {
  1: "first", 2: "second", 3: "third", 4: "fourth", [-1]: "last",
};

export function weekdayOf(date: IsoDate): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/**
 * "The first Sunday of October", as a date.
 *
 * Ordinals stop at the fourth, and "last" is a separate value rather than a
 * fifth. A fifth Sunday exists in some months and not others, so offering it
 * would mean a schedule that silently skips four months a year — or a policy
 * for what to do instead, which is a question nobody wants to answer about
 * their rent. "Last" always exists and is what people mean anyway.
 */
export function nthWeekdayOfMonth(
  month: MonthKey,
  weekday: number,
  ordinal: WeekdayOrdinal,
): IsoDate {
  if (ordinal === -1) {
    const last = lastDayOfMonth(month);
    return addDays(last, -((weekdayOf(last) - weekday + 7) % 7));
  }
  const first = firstDayOfMonth(month);
  const offset = (weekday - weekdayOf(first) + 7) % 7;
  return addDays(first, offset + (ordinal - 1) * 7);
}

/**
 * Clamp a day-of-month to a month that may not have it. A schedule due on the
 * 31st in February resolves by policy (F7.3).
 */
export function resolveDayOfMonth(
  month: MonthKey,
  day: number,
  policy: "last-day" | "skip" | "next-day" = "last-day",
): IsoDate | null {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5));
  const max = daysInMonth(year, m);
  if (day <= max) return `${month}-${String(day).padStart(2, "0")}`;
  if (policy === "skip") return null;
  if (policy === "last-day") return `${month}-${String(max).padStart(2, "0")}`;
  return addDays(`${month}-${String(max).padStart(2, "0")}`, 1);
}

// ---------------------------------------------------------------------------
// Display and entry — L3
// ---------------------------------------------------------------------------

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export interface StatementPeriod {
  /** First day the cycle covers. */
  start: IsoDate;
  /** The statement date itself — the last day the cycle covers. */
  end: IsoDate;
  /** "19 Sep – 18 Oct", for a column or a heading. */
  label: string;
}

/**
 * Which statement cycle a card transaction falls in, given the card's statement
 * day.
 *
 * A statement dated the 18th covers everything after the previous 18th up to and
 * including this one, so a charge on the 19th belongs to *next* month's
 * statement. Getting that boundary wrong by a day is the difference between a
 * cycle that reconciles against the paper statement and one that does not, which
 * is the whole reason to derive this rather than eyeball it.
 *
 * Short months clamp, the same way a due date does: with a statement day of 31,
 * February's statement is dated the 28th (or the 29th).
 */
export function statementPeriodOf(
  date: IsoDate, statementDay: number,
  /** CARDS-REG-1 · The card's billing-cycle changes, oldest first; see cycleStatementDates. */
  changes: readonly CycleChange[] = [],
): StatementPeriod {
  if (changes.length > 0) return periodAcrossChanges(date, statementDay, changes);
  const month = monthOf(date);
  const thisMonths = resolveDayOfMonth(month, statementDay, "last-day")!;

  // On or before this month's statement date, the cycle ends here; after it, the
  // charge belongs to next month's.
  const end = date <= thisMonths
    ? thisMonths
    : resolveDayOfMonth(addMonths(month, 1), statementDay, "last-day")!;

  const previous = resolveDayOfMonth(addMonths(monthOf(end), -1), statementDay, "last-day")!;
  const start = addDays(previous, 1);

  return { start, end, label: `${shortDate(start)} – ${shortDate(end)}` };
}

/**
 * CARDS-REG-1 · One change of a card's billing cycle: statements dated on or
 * after `from` fall on the newer day; before it, on `oldDay`.
 */
export interface CycleChange {
  from: IsoDate;
  oldDay: number;
}

/**
 * The statement day in force on a date: the old day of the first change still
 * ahead of it, or the card's current day once every change is behind it.
 */
function statementDayOn(date: IsoDate, current: number, changes: readonly CycleChange[]): number {
  for (const change of changes) if (date < change.from) return change.oldDay;
  return current;
}

/**
 * CARDS-REG-1 · The statement dates a card has in one month, across its
 * billing-cycle changes.
 *
 * A date is a statement date when it is the resolved day-of-month of a day
 * that was in force on that very date. So the month a change takes effect can
 * hold two statements (old day 5 before a change from the 10th, new day 20
 * after it: a short cycle) or none (old day 18 on or after a change from the
 * 10th, new day 5 before it: one long cycle). Both are what a bank does when
 * it moves a cycle, which is why neither is smoothed over.
 */
function cycleStatementDates(month: MonthKey, current: number, changes: readonly CycleChange[]): IsoDate[] {
  const days = new Set([current, ...changes.map((c) => c.oldDay)]);
  const dates: IsoDate[] = [];
  for (const day of days) {
    const date = resolveDayOfMonth(month, day, "last-day")!;
    if (statementDayOn(date, current, changes) === day && !dates.includes(date)) dates.push(date);
  }
  return dates.sort();
}

function periodAcrossChanges(date: IsoDate, current: number, changes: readonly CycleChange[]): StatementPeriod {
  const month = monthOf(date);
  let end: IsoDate | null = null;
  // A long transition cycle spans at most two months; three is a safe bound.
  for (let m = 0; m <= 3 && !end; m++) {
    end = cycleStatementDates(addMonths(month, m), current, changes).find((d) => d >= date) ?? null;
  }
  let previous: IsoDate | null = null;
  for (let m = 0; m >= -3 && !previous; m--) {
    previous = cycleStatementDates(addMonths(monthOf(end!), m), current, changes)
      .filter((d) => d < end!).at(-1) ?? null;
  }
  const start = addDays(previous!, 1);
  return { start, end: end!, label: `${shortDate(start)} – ${shortDate(end!)}` };
}

/** "19 Sep" — compact enough for a table column. */
function shortDate(date: IsoDate): string {
  return `${Number(date.slice(8, 10))} ${MONTH_NAMES[Number(date.slice(5, 7)) - 1]!.slice(0, 3)}`;
}

/** DD-MM-YYYY (L3). */
export function formatDate(date: IsoDate): string {
  return `${date.slice(8, 10)}-${date.slice(5, 7)}-${date.slice(0, 4)}`;
}

/**
 * "11-09-2026 14:52" — a logged timestamp, in the same DD-MM-YYYY order as
 * every other date the app shows (L3).
 *
 * Takes the stored string as written rather than parsing it into a `Date`:
 * every timestamp is already recorded in IST by `nowIST`, and re-parsing would
 * reinterpret it in whatever zone the server happens to run in.
 */
export function formatDateTime(at: string): string {
  const date = at.slice(0, 10);
  const time = at.slice(11, 16);
  if (!isIsoDate(date)) return at;
  return time ? `${formatDate(date)} ${time}` : formatDate(date);
}

/** "26th" — a day of the month, said the way a person says it. */
export function ordinal(day: number): string {
  const tail = day % 100 >= 11 && day % 100 <= 13
    ? "th"
    : day % 10 === 1 ? "st" : day % 10 === 2 ? "nd" : day % 10 === 3 ? "rd" : "th";
  return `${day}${tail}`;
}

/** "August 2026" — the budget screen's month heading. */
export function formatMonth(month: MonthKey): string {
  const name = MONTH_NAMES[Number(month.slice(5)) - 1] ?? month;
  return `${name} ${month.slice(0, 4)}`;
}

/** "Aug 2026" — where space is tight. */
export function formatMonthShort(month: MonthKey): string {
  const name = MONTH_NAMES[Number(month.slice(5)) - 1]?.slice(0, 3) ?? month;
  return `${name} ${month.slice(0, 4)}`;
}

/**
 * The years a date in this app can plausibly carry. "15-01-0026" is a typo
 * for 2026, not a transaction in the first century — and accepted, it sorted
 * 2,000 years before everything else and no dedupe tier would ever see it.
 */
const EARLIEST_YEAR = 1900;
const LATEST_YEAR = 2199;

/**
 * A four-digit year from what a statement or keyboard wrote. Two digits are
 * this century below 70 and the last one above: "26" is 2026, "85" is 1985.
 */
export function fullYear(raw: string): number {
  const n = Number(raw);
  if (raw.length !== 2) return n;
  return n < 70 ? 2000 + n : 1900 + n;
}

/**
 * The one calendar check every date reader shares — typed, CSV, PDF and
 * alert. Month 1–12, a day that month actually has, a plausible year.
 * "31/02/2026" is null here, where the PDF and alert readers used to accept
 * any day up to 31 and emit "2026-02-31".
 */
export function calendarDate(year: number, month: number, day: number): IsoDate | null {
  if (!Number.isInteger(year) || year < EARLIEST_YEAR || year > LATEST_YEAR) return null;
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isIsoDate(iso) ? iso : null;
}

/** A month named in words — "Jan", "January", "Sept" — or null. */
export function monthFromName(name: string): number | null {
  const lower = name.toLowerCase();
  if (lower.length < 3) return null;
  const index = MONTH_NAMES.findIndex((m) => m.toLowerCase().startsWith(lower));
  return index < 0 ? null : index + 1;
}

/**
 * Parse a date the user typed or a statement printed. Accepts DD-MM-YYYY,
 * DD/MM/YYYY, DD.MM.YY, the DD-MM and DD/MM shorthands (L3), the ISO form the
 * app itself emits and its YYYY/MM/DD cousin, a named month ("15-Jan-2026",
 * "15 Jan 2026", "15 January 26"), and any of those followed by a time
 * ("15-01-2026 10:32", "28-08-26, 00:01:28 IST"), which is dropped.
 *
 * Shorthand resolves against `reference`'s year, choosing the nearest
 * interpretation: typing "31-12" on 02-01-2027 means last December, not a year
 * away. Returns null rather than guessing when the input is not a date — or
 * not a real one, or not in a plausible year.
 */
/** Weekly 25-11 · The longest text read as a date ("15 September 2026 at 10:32:00 a.m. IST" is 38). */
export const DATE_TEXT_MAX = 64;

export function parseDate(input: string, reference: IsoDate = todayIST()): IsoDate | null {
  // Weekly 25-11 · The time-of-day and named-month patterns backtrack over a
  // run of spaces or commas: one 200 KB date cell in a CSV held the server
  // for 43 s. No date, with its time, is this long.
  if (input.length > DATE_TEXT_MAX && input.trim().length > DATE_TEXT_MAX) return null;
  // A trailing time of day is common in bank exports and says nothing about
  // which day it was.
  const s = input.trim()
    .replace(/(?:[,\s]+(?:at\s+)?|T)\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?(?:\s*(?:IST|hrs?))?$/i, "")
    .trim();
  if (s === "") return null;

  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (iso) return calendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const full = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (full) return calendarDate(fullYear(full[3]!), Number(full[2]), Number(full[1]));

  const named = /^(\d{1,2})(?:[-/.\s]+|(?=[a-z]))([a-z]{3,9})\.?[-/.,\s]+(\d{2}|\d{4})$/i.exec(s);
  if (named) {
    const month = monthFromName(named[2]!);
    return month === null ? null : calendarDate(fullYear(named[3]!), month, Number(named[1]));
  }

  const short = /^(\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (short) {
    const d = Number(short[1]);
    const m = Number(short[2]);
    const refYear = Number(reference.slice(0, 4));
    const candidates = [refYear - 1, refYear, refYear + 1]
      .map((y) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`)
      .filter(isIsoDate);
    if (candidates.length === 0) return null;
    let best = candidates[0]!;
    for (const c of candidates) {
      if (Math.abs(daysBetween(reference, c)) < Math.abs(daysBetween(reference, best))) best = c;
    }
    // A real day-month always has an occurrence within half a year. Only
    // 29-02 outside a leap year lands further off ("29-02" on 02-01-2027 would
    // be 29-02-2028, fourteen months ahead) — that is a guess, not the
    // nearest date, so refuse it.
    if (Math.abs(daysBetween(reference, best)) > 183) return null;
    return best;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Fiscal year — L4, L14
// ---------------------------------------------------------------------------

/**
 * The Indian financial year runs 1 April to 31 March. FY 2026-27 starts
 * 01-04-2026. Reports offer this alongside the calendar year (L4). Nothing in
 * this module computes a tax liability — that lives in `domain/tax.ts`, which
 * Q31 added after reversing L14 and N15.
 */
export function fiscalYearOf(date: IsoDate): number {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return month >= 4 ? year : year - 1;
}

export function fiscalYearRange(startYear: number): { from: IsoDate; to: IsoDate } {
  return { from: `${startYear}-04-01`, to: `${startYear + 1}-03-31` };
}

/** "FY 2026-27" */
export function formatFiscalYear(startYear: number): string {
  return `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}
