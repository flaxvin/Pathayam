/**
 * RATES-1 · Reading the government rate table (`government-rates.ts`).
 *
 * A PPF's rate is set quarter by quarter, an EPF's year by year. For a month
 * the table covers, the rate is the one in force on that month's first day
 * (quarters and financial years both begin on the first of a month, so the
 * rate is the same all month). For a month outside the table the nearest
 * entry's rate is used and the month is **assumed**: after the table, because
 * the next quarter's rate is not announced yet (or not yet added here);
 * before it, because the table does not reach back that far. Callers say so
 * on the page rather than showing an assumed figure as fact.
 */

import { firstDayOfMonth, formatDate, type IsoDate, type MonthKey } from "../core/dates.ts";
import {
  EPF_YEARS, SMALL_SAVINGS_QUARTERS, type EpfYear, type Scheme, type SmallSavingsQuarter,
} from "./government-rates.ts";

/**
 * The table to read. Always the one in `government-rates.ts`, except in a
 * test that needs a rate to change between quarters to show each keeps its own.
 */
export interface RateTable {
  quarters: readonly SmallSavingsQuarter[];
  epfYears: readonly EpfYear[];
}
export const GOVERNMENT_RATES: RateTable = { quarters: SMALL_SAVINGS_QUARTERS, epfYears: EPF_YEARS };

/** The schemes whose rate changes during a deposit's life, and so can be followed. */
export const FOLLOWS_GOVERNMENT = ["ppf", "epf"] as const;
export type FollowingKind = (typeof FOLLOWS_GOVERNMENT)[number];

export function canFollowGovernment(kind: string): kind is FollowingKind {
  return (FOLLOWS_GOVERNMENT as readonly string[]).includes(kind);
}

export interface GovernmentRate {
  rateBp: number;
  /** True when the month lies outside the table and the nearest rate stands in. */
  assumed: boolean;
}

interface Span { from: IsoDate; to: IsoDate; rateBp: number }

function spansFor(kind: FollowingKind, table: RateTable): Span[] {
  return kind === "epf"
    ? table.epfYears.map((y) => ({ from: y.from, to: y.to, rateBp: y.rateBp }))
    : table.quarters.map((q) => ({ from: q.from, to: q.to, rateBp: q.rates.ppf }));
}

/** The rate for `month`, and whether it is assumed. */
export function governmentRateFor(
  kind: FollowingKind, month: MonthKey, table: RateTable = GOVERNMENT_RATES,
): GovernmentRate {
  const day = firstDayOfMonth(month);
  const spans = spansFor(kind, table);
  const hit = spans.find((s) => s.from <= day && day <= s.to);
  if (hit) return { rateBp: hit.rateBp, assumed: false };
  const nearest = day < spans[0]!.from ? spans[0]! : spans.at(-1)!;
  return { rateBp: nearest.rateBp, assumed: true };
}

/** The first and last day the table covers for a kind. */
export function tableCoverage(kind: FollowingKind, table: RateTable = GOVERNMENT_RATES): { from: IsoDate; to: IsoDate } {
  const spans = spansFor(kind, table);
  return { from: spans[0]!.from, to: spans.at(-1)!.to };
}

/** The small-savings quarter in force on `on`, or null once the table has run out. */
export function quarterOn(on: IsoDate) {
  return SMALL_SAVINGS_QUARTERS.find((q) => q.from <= on && on <= q.to) ?? null;
}

/** A scheme's rate on `on`, or null when the table does not cover the day. */
export function schemeRateOn(scheme: Scheme, on: IsoDate): number | null {
  return quarterOn(on)?.rates[scheme] ?? null;
}

/** "October to December 2026", from a quarter's first and last day. */
function quarterSpan(from: IsoDate, to: IsoDate): string {
  const month = (d: IsoDate) =>
    ["January", "February", "March", "April", "May", "June", "July", "August", "September",
      "October", "November", "December"][Number(d.slice(5, 7)) - 1];
  return `${month(from)} to ${month(to)} ${to.slice(0, 4)}`;
}

/**
 * Always shown beside the published rates: how far the table reaches. A
 * quarter is added only once its order is out, so the next one is never
 * guessed; this says where the known rates stop.
 */
export function ratesKnownNote(): string {
  const last = SMALL_SAVINGS_QUARTERS.at(-1)!;
  const epf = EPF_YEARS.at(-1)!;
  return `Small-savings rates are known up to ${quarterSpan(last.from, last.to)} (${last.quarter}), ` +
    `and the EPF rate up to ${epf.fy}. Later rates are added once the government announces them.`;
}

/**
 * The note a page shows once the small-savings table's last quarter has
 * passed: the next quarter's rates are due and nobody has added them. Null
 * while the table still covers `today`.
 */
export function staleTableNote(today: IsoDate): string | null {
  const last = SMALL_SAVINGS_QUARTERS.at(-1)!;
  if (today <= last.to) return null;
  return `The government rate table runs to ${formatDate(last.to)}. ` +
    `Until the next quarter's rates are added, later months use the last known rates, ` +
    `PPF at ${(last.rates.ppf / 100).toFixed(2)}%.`;
}
