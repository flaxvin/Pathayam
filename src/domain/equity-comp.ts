/**
 * RSU-1 · Shares from an employer: RSU, ESOP and ESPP grants, their vests, the
 * perquisite each vest adds to salary, foreign dividends with the tax withheld
 * abroad, and a Schedule FA helper for the calendar year.
 *
 * ## What the law says, and where it was read (04-12-2026)
 *
 * - The perquisite is the fair market value on the date of exercise less what
 *   the employee paid, and that same FMV is the cost of acquisition when the
 *   shares are later sold; the holding period runs from allotment.
 *   incometaxindia.gov.in/w/taxation-of-employee-stock-option-plan-esop-
 *   For a share not listed in India the Rules take a merchant banker's value,
 *   so the app does not work an FMV out: it asks for the one the employer used
 *   (the payslip, Form 16 or the broker's release confirmation).
 * - Foreign income is turned into rupees at SBI's telegraphic transfer buying
 *   rate on a "specified date": for salary, dividends and capital gains alike,
 *   the last day of the month before the month the income is due, paid or the
 *   asset transferred. Income-tax Rules 2026 r.206 and r.207(3)
 *   (incometaxindia.gov.in/w/rule-206-1, /w/rule-207-1), the same table as
 *   r.115 of the 1962 Rules (/w/rule-115-2).
 * - Schedule FA in the return filed in 2026 asks for the "calendar year ending
 *   as on 31st December, 2025", and for each foreign equity holding the date
 *   acquired, initial value, peak value during the period, closing value, gross
 *   amount paid or credited, and gross proceeds from sale (ITR-2 2026 form,
 *   incometaxindia.gov.in). So a tax year starting in April of Y reports the
 *   calendar year Y.
 *
 * Not verified, so not stated as fact on screen: which rate and date the ITR
 * instructions want for each Schedule FA figure. The helper converts each
 * figure at the SBI TT buying rate for that figure's own date when one has
 * been entered, falls back to the stored reference rate, and labels which.
 *
 * ## Why SBI rates are typed in
 *
 * fx_rates holds the ECB reference rate the daily job fetches (fx-daily.ts).
 * SBI publishes its card rates as a daily PDF with no free feed, so its TT
 * buying rate is entered by hand (one date, or a pasted list) and kept in its
 * own table. A figure resting on the reference rate says so.
 *
 * Everything here works with FEATURE_MULTI_CURRENCY on or off: holdings are
 * valued in rupees through stored rates either way (fx.ts, currenciesInUse).
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { Refusal, Missing } from "../core/refusal.ts";
import { appendEvent, type Actor } from "../core/events.ts";
import {
  nowIST, todayIST, formatDate, isIsoDate, addDays, monthOf, addMonths, lastDayOfMonth,
  fiscalYearRange, parseDate, type IsoDate,
} from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { getAccount } from "./accounts.ts";
import {
  ASSET_SUBTYPES, findOrCreateHolding, getInstrument, latestPrice, recordDividend,
  type Instrument,
} from "./assets.ts";
import { rateOn } from "./fx.ts";
import { exponentOf, isCurrency } from "../core/currency.ts";
import { formatUnits, valueOf, UNIT_SCALE, type Milliunits, type MicroRupees } from "../portfolio/holdings.ts";
import { fullMemberCount } from "./member-scope.ts";

export const GRANT_KINDS = ["rsu", "esop", "espp"] as const;
export type GrantKind = (typeof GRANT_KINDS)[number];
export const GRANT_KIND_LABELS: Record<GrantKind, string> = {
  rsu: "RSU", esop: "Stock option (ESOP)", espp: "ESPP purchase",
};

/** How far back an SBI rate may sit when none is entered for the exact day (a holiday). */
export const TT_LOOKBACK_DAYS = 7;

// ---------------------------------------------------------------------------
// Rates
// ---------------------------------------------------------------------------

/**
 * r.206 · The last day of the month before the month of `date`: the specified
 * date for salary, dividends and capital gains alike.
 */
export function specifiedDate(date: IsoDate): IsoDate {
  return lastDayOfMonth(addMonths(monthOf(date), -1));
}

export type RateSource = "sbi-tt" | "reference" | "identity" | "given";

export interface RupeeRate {
  /** Rupees for one unit of the currency. */
  rate: number;
  /** The date the rate is for, which may be before the date asked about. */
  asOf: IsoDate;
  source: RateSource;
}

export function recordTtRate(
  db: DB, input: { currency: string; asOf: IsoDate; rate: number; source?: string },
): void {
  const currency = input.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || currency === "INR") {
    throw new Refusal("Choose the foreign currency the rate is for, such as USD.");
  }
  if (!isIsoDate(input.asOf)) throw new Refusal("Give the date the rate was published for.");
  if (!(Number.isFinite(input.rate) && input.rate > 0 && input.rate < 100_000)) {
    throw new Refusal("The rate is rupees for one unit of the currency, a number above zero.");
  }
  execute(
    db,
    `INSERT INTO tt_buying_rates (currency, as_of, rate, source, created_at) VALUES (?,?,?,?,?)
       ON CONFLICT(currency, as_of) DO UPDATE SET rate = excluded.rate, source = excluded.source`,
    currency, input.asOf, input.rate, input.source ?? "manual", nowIST(),
  );
}

export function deleteTtRate(db: DB, currency: string, asOf: IsoDate): void {
  execute(db, `DELETE FROM tt_buying_rates WHERE currency = ? AND as_of = ?`, currency, asOf);
}

export function listTtRates(db: DB, currency?: string): { currency: string; asOf: IsoDate; rate: number }[] {
  return queryAll<{ currency: string; as_of: string; rate: number }>(
    db,
    `SELECT currency, as_of, rate FROM tt_buying_rates ${currency ? "WHERE currency = ?" : ""}
      ORDER BY currency, as_of DESC`,
    ...(currency ? [currency] : []),
  ).map((r) => ({ currency: r.currency, asOf: r.as_of, rate: r.rate }));
}

/**
 * A pasted list of rates, one per line: a date and a rate, separated by a
 * comma, tab or spaces ("31-03-2026, 94.12"). Lines that do not read are
 * returned so the page can say which.
 */
export function parseTtRates(text: string): { rows: { asOf: IsoDate; rate: number }[]; skipped: string[] } {
  const rows: { asOf: IsoDate; rate: number }[] = [];
  const skipped: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/[,\t;]|\s{1,}/).map((p) => p.trim()).filter(Boolean);
    const rateText = parts.pop() ?? "";
    const date = parseDate(parts.join(" "));
    const rate = Number(rateText.replace(/[^\d.]/g, ""));
    if (date && Number.isFinite(rate) && rate > 0 && /\d/.test(rateText)) rows.push({ asOf: date, rate });
    else skipped.push(line);
  }
  return { rows, skipped };
}

/**
 * Rupees for one unit of `currency` on `date`: SBI's TT buying rate entered
 * for that day or up to a week before it (a bank holiday), else the stored
 * reference rate on or before it, else null.
 */
export function rupeeRate(db: DB, currency: string, date: IsoDate): RupeeRate | null {
  if (currency === "INR") return { rate: 1, asOf: date, source: "identity" };
  const tt = queryOne<{ rate: number; as_of: string }>(
    db,
    `SELECT rate, as_of FROM tt_buying_rates WHERE currency = ? AND as_of <= ? AND as_of >= ?
      ORDER BY as_of DESC LIMIT 1`,
    currency, date, addDays(date, -TT_LOOKBACK_DAYS),
  );
  if (tt) return { rate: tt.rate, asOf: tt.as_of, source: "sbi-tt" };
  const ref = rateOn(db, currency, "INR", date);
  if (ref) return { rate: ref.rate, asOf: ref.asOf, source: "reference" };
  return null;
}

export function describeRate(r: RupeeRate | null, currency: string): string {
  if (!r) return `no ${currency} rate stored`;
  const rate = `₹${r.rate.toFixed(4)}`;
  switch (r.source) {
    case "identity": return "in rupees";
    case "sbi-tt": return `${rate}, SBI TT buying rate of ${formatDate(r.asOf)}`;
    case "given": return `${rate}, as entered`;
    case "reference": return `${rate}, reference rate of ${formatDate(r.asOf)} (not SBI's: enter SBI's for this date)`;
  }
}

// ---------------------------------------------------------------------------
// Grants and their schedule
// ---------------------------------------------------------------------------

export interface Grant {
  id: string;
  account_id: string;
  instrument_id: string;
  kind: GrantKind;
  employer: string;
  grant_date: IsoDate;
  units: Milliunits;
  exercise_price: MicroRupees;
  vest_start: IsoDate;
  cliff_months: number;
  every_months: number;
  total_months: number;
  note: string | null;
  cancelled_at: string | null;
  created_at: string;
}

export interface Vest {
  id: string;
  grant_id: string;
  account_id: string;
  vest_date: IsoDate;
  units: Milliunits;
  fmv: MicroRupees;
  rate: number;
  rate_date: IsoDate;
  rate_source: RateSource;
  perquisite: Paise;
  cover_units: Milliunits;
  cover_price: MicroRupees | null;
  lot_id: string | null;
  cover_event_id: string | null;
}

export interface Tranche {
  date: IsoDate;
  units: Milliunits;
}

/** The same day `months` later, pulled back to the month's end where it has no such day. */
export function addMonthsToDate(date: IsoDate, months: number): IsoDate {
  const month = addMonths(monthOf(date), months);
  const day = Number(date.slice(8, 10));
  const last = lastDayOfMonth(month);
  return Number(last.slice(8, 10)) < day ? last : `${month}-${date.slice(8, 10)}`;
}

/**
 * The vesting schedule: nothing until the cliff, then the share of the grant
 * the months so far earn, every `every` months to the end. Whole shares only;
 * the rounding catches up on the next date and the last takes what is left.
 */
export function vestSchedule(g: {
  units: Milliunits; vest_start: IsoDate; cliff_months: number; every_months: number; total_months: number;
}): Tranche[] {
  const wholeShares = g.units % UNIT_SCALE === 0;
  const out: Tranche[] = [];
  let given = 0;
  const first = Math.max(g.cliff_months, g.every_months);
  for (let m = first; ; m += g.every_months) {
    const month = Math.min(m, g.total_months);
    const due = month >= g.total_months
      ? g.units
      : wholeShares
        ? Math.floor((g.units / UNIT_SCALE) * month / g.total_months) * UNIT_SCALE
        : Math.floor(g.units * month / g.total_months);
    if (due > given) out.push({ date: addMonthsToDate(g.vest_start, month), units: due - given });
    given = due;
    if (month >= g.total_months) break;
  }
  return out;
}

function assertGrantShape(input: {
  units: number; cliffMonths: number; everyMonths: number; totalMonths: number; exercisePrice: number;
}): void {
  if (!(Number.isSafeInteger(input.units) && input.units > 0)) {
    throw new Refusal("Say how many units were granted, a number above zero.");
  }
  if (!(Number.isInteger(input.totalMonths) && input.totalMonths >= 1 && input.totalMonths <= 240)) {
    throw new Refusal("The vesting period is in months, between 1 and 240.");
  }
  if (!(Number.isInteger(input.everyMonths) && input.everyMonths >= 1 && input.everyMonths <= input.totalMonths)) {
    throw new Refusal("Units vest every so many months: at least 1, and no more than the whole period.");
  }
  if (!(Number.isInteger(input.cliffMonths) && input.cliffMonths >= 0 && input.cliffMonths <= input.totalMonths)) {
    throw new Refusal("The cliff is in months, from 0 up to the whole period.");
  }
  if (!(Number.isSafeInteger(input.exercisePrice) && input.exercisePrice >= 0)) {
    throw new Refusal("The exercise or purchase price is zero or more.");
  }
}

function assertBrokerAccount(db: DB, accountId: string): void {
  const account = getAccount(db, accountId);
  if (!account || account.kind !== "tracking" || !(ASSET_SUBTYPES as readonly string[]).includes(account.subtype)) {
    throw new Refusal("Choose the investment account the shares land in, such as your broker account.");
  }
  if (account.closed_at) throw new Refusal("That account is closed. Choose an open one.");
}

export function createGrant(
  db: DB, actor: Actor,
  input: {
    accountId: string; instrumentId: string; kind: GrantKind; employer: string; grantDate: IsoDate;
    units: Milliunits; exercisePrice?: MicroRupees; vestStart?: IsoDate | null;
    cliffMonths: number; everyMonths: number; totalMonths: number; note?: string | null;
  },
): Grant {
  if (!(GRANT_KINDS as readonly string[]).includes(input.kind)) throw new Refusal("Choose RSU, ESOP or ESPP.");
  const employer = input.employer.trim();
  if (!employer) throw new Refusal("Name the employer whose shares these are.");
  if (!isIsoDate(input.grantDate)) throw new Refusal("Give the grant date.");
  const vestStart = input.vestStart || input.grantDate;
  if (!isIsoDate(vestStart)) throw new Refusal("Give the date vesting starts from.");
  const exercisePrice = input.kind === "rsu" ? 0 : input.exercisePrice ?? 0;
  assertGrantShape({ ...input, exercisePrice });
  assertBrokerAccount(db, input.accountId);
  if (!getInstrument(db, input.instrumentId)) throw new Missing("That share is not in the app.");
  const id = newId();
  return transact(db, () => {
    execute(
      db,
      `INSERT INTO equity_grants (id,account_id,instrument_id,kind,employer,grant_date,units,exercise_price,
         vest_start,cliff_months,every_months,total_months,note,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, input.accountId, input.instrumentId, input.kind, employer.slice(0, 120), input.grantDate,
      input.units, exercisePrice, vestStart, input.cliffMonths, input.everyMonths, input.totalMonths,
      input.note?.trim().slice(0, 500) || null, nowIST(), actor.memberId,
    );
    const grant = getGrant(db, id)!;
    appendEvent(db, actor, {
      entity: "equity-grant", entityId: id, action: "create",
      after: { ...grant },
      summary: `Added a grant of ${unitsText(grant.units)} ${GRANT_KIND_LABELS[grant.kind]} units from ${employer}`,
    });
    return grant;
  });
}

export function getGrant(db: DB, id: string): Grant | null {
  return queryOne<Grant>(db, `SELECT * FROM equity_grants WHERE id = ?`, id);
}

export function vestsFor(db: DB, grantId: string): Vest[] {
  return queryAll<Vest>(db, `SELECT * FROM equity_vests WHERE grant_id = ? ORDER BY vest_date, created_at`, grantId);
}

/** Left the company, or the grant lapsed: whatever has not vested is gone. */
export function cancelGrant(db: DB, actor: Actor, grantId: string, on: IsoDate = todayIST()): void {
  const grant = getGrant(db, grantId);
  if (!grant) throw new Missing("That grant does not exist.");
  if (grant.cancelled_at) return;
  execute(db, `UPDATE equity_grants SET cancelled_at = ? WHERE id = ?`, on, grantId);
  appendEvent(db, actor, {
    entity: "equity-grant", entityId: grantId, action: "cancel",
    before: { cancelled_at: null, account_id: grant.account_id }, after: { cancelled_at: on, account_id: grant.account_id },
    summary: `Marked the unvested units of the ${grant.employer} grant as forfeited`,
  });
}

/** A grant can be deleted while nothing has vested from it. */
export function deleteGrant(db: DB, actor: Actor, grantId: string): void {
  const grant = getGrant(db, grantId);
  if (!grant) throw new Missing("That grant does not exist.");
  if (vestsFor(db, grantId).length > 0) {
    throw new Refusal("Units have vested from this grant. Delete those vests first, or mark the rest forfeited.");
  }
  execute(db, `DELETE FROM equity_grants WHERE id = ?`, grantId);
  appendEvent(db, actor, {
    entity: "equity-grant", entityId: grantId, action: "delete", before: { ...grant },
    summary: `Deleted the ${grant.employer} grant`,
  });
}

// ---------------------------------------------------------------------------
// Vests
// ---------------------------------------------------------------------------

export interface VestInput {
  grantId: string;
  date: IsoDate;
  units: Milliunits;
  /** FMV per unit in the share's own currency, as the employer used it. */
  fmv: MicroRupees;
  /** Rupees for one unit, as the employer converted; blank looks up r.206's date. */
  rate?: number | null;
  /** Sell-to-cover: units sold on the day for the tax withheld, and their price. */
  coverUnits?: Milliunits;
  coverPrice?: MicroRupees | null;
}

export interface VestPreview {
  rate: RupeeRate;
  rateDate: IsoDate;
  perquisite: Paise;
  /** Units kept after sell-to-cover. */
  keptUnits: Milliunits;
  lotCost: Paise;
  coverProceeds: Paise;
  coverCost: Paise;
}

/** The figures a vest will record, without writing anything. */
export function previewVest(db: DB, input: VestInput): VestPreview {
  const grant = getGrant(db, input.grantId);
  if (!grant) throw new Missing("That grant does not exist.");
  const instrument = getInstrument(db, grant.instrument_id)!;
  if (!isIsoDate(input.date)) throw new Refusal("Give the date the units vested.");
  if (!(Number.isSafeInteger(input.units) && input.units > 0)) throw new Refusal("Say how many units vested.");
  if (!(Number.isSafeInteger(input.fmv) && input.fmv > 0)) {
    throw new Refusal("Give the fair market value per unit that your employer used.");
  }
  const vested = vestsFor(db, grant.id).reduce((s, v) => s + v.units, 0);
  if (vested + input.units > grant.units) {
    throw new Refusal(
      `Only ${unitsText(grant.units - vested)} units of this grant are still to vest.`,
    );
  }
  if (grant.exercise_price > input.fmv) {
    throw new Refusal("The fair market value is below the exercise price, so nothing would be gained by exercising.");
  }
  const cover = input.coverUnits ?? 0;
  if (!(Number.isSafeInteger(cover) && cover >= 0 && cover <= input.units)) {
    throw new Refusal("Units sold to cover tax are zero or more, and no more than vested.");
  }
  const coverPrice = cover > 0 ? (input.coverPrice ?? input.fmv) : null;
  if (coverPrice !== null && !(Number.isSafeInteger(coverPrice) && coverPrice > 0)) {
    throw new Refusal("The sell-to-cover price is above zero.");
  }

  const rateDate = specifiedDate(input.date);
  let rate: RupeeRate | null;
  if (input.rate !== undefined && input.rate !== null) {
    if (!(Number.isFinite(input.rate) && input.rate > 0)) throw new Refusal("The rate is rupees for one unit, above zero.");
    rate = { rate: input.rate, asOf: rateDate, source: "given" };
  } else {
    rate = rupeeRate(db, instrument.currency, rateDate);
  }
  if (!rate) {
    throw new Refusal(
      `No ${instrument.currency} rate is stored for ${formatDate(rateDate)}, the last day of the month before the vest. ` +
        `Enter SBI's TT buying rate for that date, or the rate your employer used.`,
    );
  }
  const inRupees = (micro: MicroRupees, u: Milliunits) => Math.round(valueOf(u, micro) * rate!.rate) as Paise;
  const kept = input.units - cover;
  return {
    rate, rateDate,
    perquisite: inRupees(input.fmv - grant.exercise_price, input.units),
    keptUnits: kept,
    lotCost: inRupees(input.fmv, kept),
    coverProceeds: coverPrice ? inRupees(coverPrice, cover) : 0,
    coverCost: inRupees(input.fmv, cover),
  };
}

/**
 * A vest (or an exercise, or an ESPP purchase). Writes a lot at the FMV into
 * the grant's account, so the portfolio, net worth and capital gains read it
 * like any purchase; the cost of acquisition is the FMV in rupees. Units sold
 * to cover the tax are a sale of these units only, on the same day, at the
 * same r.206 rate (the capital-gains date falls on the same month end), so the
 * gain on them is the sale price less the FMV, and older lots are untouched.
 */
export function recordVest(db: DB, actor: Actor, input: VestInput): Vest {
  return transact(db, () => {
    const p = previewVest(db, input);
    const grant = getGrant(db, input.grantId)!;
    const instrument = getInstrument(db, grant.instrument_id)!;
    const holding = findOrCreateHolding(db, actor, grant.account_id, grant.instrument_id);
    const fxRate = instrument.currency === "INR" ? null : p.rate.rate;
    const cover = input.coverUnits ?? 0;

    let lotId: string | null = null;
    if (p.keptUnits > 0) {
      lotId = newId();
      execute(
        db,
        `INSERT INTO lots (id,holding_id,trade_date,units,price,fees,cost,fx_rate,created_at)
         VALUES (?,?,?,?,?,0,?,?,?)`,
        lotId, holding.id, input.date, p.keptUnits, input.fmv, p.lotCost, fxRate, nowIST(),
      );
    }
    let coverEventId: string | null = null;
    if (cover > 0) {
      coverEventId = newId();
      const coverPrice = input.coverPrice ?? input.fmv;
      execute(
        db,
        `INSERT INTO holding_events (id,holding_id,date,kind,units,price,amount,realised_gain,detail_json,created_at,created_by)
         VALUES (?,?,?,'sale',?,?,?,?,?,?,?)`,
        coverEventId, holding.id, input.date, cover, coverPrice, p.coverProceeds, p.coverProceeds - p.coverCost,
        JSON.stringify({
          parcels: [{ tradeDate: input.date, units: cover, cost: p.coverCost, proceeds: p.coverProceeds, holdingPeriodDays: 0 }],
          sellToCover: true,
        }),
        nowIST(), actor.memberId,
      );
    }
    const id = newId();
    execute(
      db,
      `INSERT INTO equity_vests (id,grant_id,account_id,vest_date,units,fmv,rate,rate_date,rate_source,perquisite,
         cover_units,cover_price,lot_id,cover_event_id,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, grant.id, grant.account_id, input.date, input.units, input.fmv, p.rate.rate, p.rate.asOf, p.rate.source,
      p.perquisite, cover, cover > 0 ? (input.coverPrice ?? input.fmv) : null, lotId, coverEventId,
      nowIST(), actor.memberId,
    );
    const vest = queryOne<Vest>(db, `SELECT * FROM equity_vests WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "equity-grant", entityId: grant.id, action: "vest",
      after: { ...vest },
      summary:
        `${unitsText(input.units)} ${instrument.name} units vested on ${formatDate(input.date)}: ` +
        `perquisite ${formatPaise(p.perquisite)}` + (cover > 0 ? `, ${unitsText(cover)} sold to cover tax` : ""),
    });
    return vest;
  });
}

/**
 * Takes a vest back, while its lot is still as it was written: nothing sold
 * from it, split or merged since. Otherwise the sale would lose its cost.
 */
export function deleteVest(db: DB, actor: Actor, vestId: string): void {
  transact(db, () => {
    const vest = queryOne<Vest>(db, `SELECT * FROM equity_vests WHERE id = ?`, vestId);
    if (!vest) throw new Missing("That vest does not exist.");
    if (vest.lot_id) {
      const lot = queryOne<{ units: number; closed_at: string | null; holding_id: string }>(
        db, `SELECT units, closed_at, holding_id FROM lots WHERE id = ?`, vest.lot_id,
      );
      if (!lot || lot.closed_at || lot.units !== vest.units - vest.cover_units) {
        throw new Refusal(
          "Some of these units have been sold, split or merged since. Undo that first, then delete the vest.",
        );
      }
      /*
       * WEALTH-91 (31-12-2026) · A bonus issue leaves the lots it was sized
       * from as they were and adds a lot of its own, so the check above did
       * not see it (WEALTH-72 closed the same gap for a purchase's undo). Two
       * vests of 100 and a 1:1 bonus (200 bonus units), one vest deleted: 300
       * units where 200 are held, the extra 100 in net worth.
       */
      const bonus = queryOne<{ date: IsoDate }>(
        db,
        `SELECT date FROM holding_events WHERE holding_id = ? AND kind = 'bonus' AND date > ? ORDER BY date LIMIT 1`,
        lot.holding_id, vest.vest_date,
      );
      if (bonus) {
        throw new Refusal(
          `A bonus issue on ${formatDate(bonus.date)} was sized from the units held then, these among them, ` +
          "so deleting this vest would leave bonus units for shares that never vested. Undo the bonus first, from Activity, which can be done while its units are unsold.",
        );
      }
    }
    execute(db, `DELETE FROM equity_vests WHERE id = ?`, vestId);
    if (vest.lot_id) execute(db, `DELETE FROM lots WHERE id = ?`, vest.lot_id);
    if (vest.cover_event_id) execute(db, `DELETE FROM holding_events WHERE id = ?`, vest.cover_event_id);
    appendEvent(db, actor, {
      entity: "equity-grant", entityId: vest.grant_id, action: "delete-vest", before: { ...vest },
      summary: `Deleted the vest of ${unitsText(vest.units)} units on ${formatDate(vest.vest_date)}`,
    });
  });
}

// ---------------------------------------------------------------------------
// What the grants page shows
// ---------------------------------------------------------------------------

export interface GrantView {
  grant: Grant;
  instrument: Instrument;
  accountName: string;
  schedule: (Tranche & { recorded: boolean })[];
  vests: Vest[];
  vestedUnits: Milliunits;
  /** Zero once the grant is cancelled. */
  unvestedUnits: Milliunits;
  /** Scheduled tranches on or before today with nothing recorded for them. */
  overdue: Tranche[];
  nextVest: Tranche | null;
  /** Unvested units at the latest price, in rupees; never in net worth. */
  unvestedValue: Paise | null;
  unvestedNote: string;
}

export function listGrantViews(db: DB, opts: { viewerMemberId: string | null; today?: IsoDate }): GrantView[] {
  const today = opts.today ?? todayIST();
  const grants = queryAll<Grant & { account_name: string }>(
    db,
    `SELECT g.*, COALESCE(a.nickname, a.name) AS account_name
       FROM equity_grants g JOIN accounts a ON a.id = g.account_id
      WHERE (a.visibility = 'household' OR a.holder_member_id IS ?)
      ORDER BY g.grant_date, g.created_at`,
    opts.viewerMemberId,
  );
  return grants.map((g) => grantView(db, g, g.account_name, today));
}

function grantView(db: DB, grant: Grant, accountName: string, today: IsoDate): GrantView {
  const instrument = getInstrument(db, grant.instrument_id)!;
  const vests = vestsFor(db, grant.id);
  const vestedUnits = vests.reduce((s, v) => s + v.units, 0);
  const schedule = vestSchedule(grant);
  // Tranches are matched to recorded vests in order, by units, so an early or
  // late vest still ticks the tranche it belongs to.
  let covered = vestedUnits;
  const marked = schedule.map((t) => {
    const recorded = covered >= t.units;
    covered = Math.max(0, covered - t.units);
    return { ...t, recorded };
  });
  const open = grant.cancelled_at ? [] : marked.filter((t) => !t.recorded);
  const unvestedUnits = grant.cancelled_at ? 0 : Math.max(0, grant.units - vestedUnits);
  const quote = latestPrice(db, instrument.id, today);
  const rate = rupeeRate(db, instrument.currency, today);
  let unvestedValue: Paise | null = null;
  let unvestedNote: string;
  if (unvestedUnits === 0) unvestedNote = "";
  else if (!quote) unvestedNote = "No price yet. Enter one on the share's page to see what the unvested units are worth.";
  else if (!rate) unvestedNote = `No ${instrument.currency} rate stored, so no rupee value.`;
  else {
    unvestedValue = Math.round(valueOf(unvestedUnits, quote.price) * rate.rate);
    unvestedNote = `At ${formatDate(quote.asOf)}'s price. Not counted in net worth until the units vest.`;
  }
  return {
    grant, instrument, accountName, schedule: marked, vests, vestedUnits, unvestedUnits,
    overdue: open.filter((t) => t.date <= today),
    nextVest: open.find((t) => t.date > today) ?? null,
    unvestedValue, unvestedNote,
  };
}

// ---------------------------------------------------------------------------
// Whose it is (the account's holder, as capital gains decide it)
// ---------------------------------------------------------------------------

function soleMember(db: DB): boolean {
  return fullMemberCount(db) <= 1;
}

function owns(holder: string | null, memberId: string, sole: boolean): boolean {
  return holder === memberId || (holder === null && sole);
}

// ---------------------------------------------------------------------------
// The tax year: perquisite and foreign dividends
// ---------------------------------------------------------------------------

export interface PerquisiteLine {
  vestDate: IsoDate;
  employer: string;
  instrument: string;
  kind: GrantKind;
  units: Milliunits;
  perquisite: Paise;
  rateNote: string;
}

export interface ForeignDividendLine {
  date: IsoDate;
  instrument: string;
  currency: string;
  /** Gross, before tax withheld abroad, in rupees. */
  gross: Paise;
  /** Tax withheld abroad, in rupees; null when it was not recorded. */
  withheld: Paise | null;
  rateNote: string;
}

export interface ForeignIncome {
  perquisite: Paise;
  perquisiteLines: PerquisiteLine[];
  dividends: Paise;
  withheld: Paise;
  dividendLines: ForeignDividendLine[];
  /** Grants or dividends in an account with no holder named, in a household of several. */
  unplaced: number;
  choices: { addPerquisite: boolean; addDividends: boolean };
  /** What the estimate adds to gross under these choices. */
  added: Paise;
}

export function foreignIncomeChoices(db: DB, memberId: string, fy: number): { addPerquisite: boolean; addDividends: boolean } {
  const row = queryOne<{ add_perquisite: number; add_dividends: number }>(
    db, `SELECT add_perquisite, add_dividends FROM foreign_income_choices WHERE member_id = ? AND fy = ?`, memberId, fy,
  );
  return { addPerquisite: row ? row.add_perquisite === 1 : false, addDividends: row ? row.add_dividends === 1 : true };
}

export function setForeignIncomeChoices(
  db: DB, memberId: string, fy: number, choices: { addPerquisite: boolean; addDividends: boolean },
): void {
  execute(
    db,
    `INSERT INTO foreign_income_choices (member_id, fy, add_perquisite, add_dividends) VALUES (?,?,?,?)
       ON CONFLICT(member_id, fy) DO UPDATE SET add_perquisite = excluded.add_perquisite,
         add_dividends = excluded.add_dividends`,
    memberId, fy, choices.addPerquisite ? 1 : 0, choices.addDividends ? 1 : 0,
  );
}

export function foreignIncomeForYear(db: DB, fy: number, memberId: string): ForeignIncome {
  const { from, to } = fiscalYearRange(fy);
  const sole = soleMember(db);
  let unplaced = 0;

  const perquisiteLines: PerquisiteLine[] = [];
  for (const v of queryAll<Vest & { employer: string; kind: GrantKind; instrument: string; currency: string; holder: string | null }>(
    db,
    `SELECT v.*, g.employer, g.kind, i.name AS instrument, i.currency, a.holder_member_id AS holder
       FROM equity_vests v JOIN equity_grants g ON g.id = v.grant_id
       JOIN instruments i ON i.id = g.instrument_id JOIN accounts a ON a.id = v.account_id
      WHERE v.vest_date BETWEEN ? AND ? ORDER BY v.vest_date`,
    from, to,
  )) {
    if (v.holder === null && !sole) { unplaced++; continue; }
    if (!owns(v.holder, memberId, sole)) continue;
    perquisiteLines.push({
      vestDate: v.vest_date, employer: v.employer, instrument: v.instrument, kind: v.kind, units: v.units,
      perquisite: v.perquisite,
      rateNote: describeRate({ rate: v.rate, asOf: v.rate_date, source: v.rate_source }, v.currency),
    });
  }

  const dividendLines: ForeignDividendLine[] = [];
  for (const d of queryAll<{ date: string; amount: number; detail_json: string | null; instrument: string; currency: string; holder: string | null }>(
    db,
    `SELECT e.date, e.amount, e.detail_json, i.name AS instrument, i.currency, a.holder_member_id AS holder
       FROM holding_events e JOIN holdings h ON h.id = e.holding_id
       JOIN instruments i ON i.id = h.instrument_id JOIN accounts a ON a.id = h.account_id
      WHERE e.kind IN ('dividend', 'dividend-reinvested') AND i.currency <> 'INR' AND e.date BETWEEN ? AND ?
      ORDER BY e.date`,
    from, to,
  )) {
    if (d.holder === null && !sole) { unplaced++; continue; }
    if (!owns(d.holder, memberId, sole)) continue;
    const detail = parseDetail(d.detail_json);
    dividendLines.push({
      date: d.date, instrument: d.instrument, currency: d.currency, gross: d.amount,
      withheld: typeof detail.withheld === "number" ? detail.withheld : null,
      rateNote: typeof detail.rate === "number"
        ? describeRate({ rate: detail.rate, asOf: String(detail.rateDate ?? d.date), source: (detail.rateSource as RateSource) ?? "given" }, d.currency)
        : "converted when it was recorded",
    });
  }

  const perquisite = perquisiteLines.reduce((s, l) => s + l.perquisite, 0);
  const dividends = dividendLines.reduce((s, l) => s + l.gross, 0);
  const withheld = dividendLines.reduce((s, l) => s + (l.withheld ?? 0), 0);
  const choices = foreignIncomeChoices(db, memberId, fy);
  return {
    perquisite, perquisiteLines, dividends, withheld, dividendLines, unplaced, choices,
    added: (choices.addPerquisite ? perquisite : 0) + (choices.addDividends ? dividends : 0),
  };
}

/** Minor units of `currency` to paise at `rate` rupees a unit. */
function toPaise(minor: number, currency: string, rate: number): Paise {
  const exponent = isCurrency(currency) ? exponentOf(currency) : 2;
  return Math.round((minor / 10 ** exponent) * rate * 100);
}

function parseDetail(json: string | null): Record<string, unknown> {
  if (!json) return {};
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" ? v as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * A dividend on a foreign share: the gross and the tax withheld abroad in the
 * share's currency, turned into rupees at r.206's rate for dividends (the last
 * day of the month before it was paid) unless a rate is given.
 */
export function recordForeignDividend(
  db: DB, actor: Actor,
  input: {
    holdingId: string; date: IsoDate; grossMinor: number; withheldMinor?: number;
    rate?: number | null; toAccountId?: string | null;
  },
): { gross: Paise; withheld: Paise; rate: RupeeRate } {
  const holding = queryOne<{ instrument_id: string }>(db, `SELECT instrument_id FROM holdings WHERE id = ?`, input.holdingId);
  if (!holding) throw new Missing("That holding does not exist.");
  const instrument = getInstrument(db, holding.instrument_id)!;
  if (!isIsoDate(input.date)) throw new Refusal("Give the date the dividend was paid.");
  if (!(Number.isSafeInteger(input.grossMinor) && input.grossMinor > 0)) throw new Refusal("Give the dividend before tax, above zero.");
  const withheldMinor = input.withheldMinor ?? 0;
  if (!(Number.isSafeInteger(withheldMinor) && withheldMinor >= 0 && withheldMinor <= input.grossMinor)) {
    throw new Refusal("The tax withheld is zero or more, and no more than the dividend.");
  }
  const rateDate = specifiedDate(input.date);
  let rate: RupeeRate | null;
  if (input.rate !== undefined && input.rate !== null) {
    if (!(Number.isFinite(input.rate) && input.rate > 0)) throw new Refusal("The rate is rupees for one unit, above zero.");
    rate = { rate: input.rate, asOf: rateDate, source: "given" };
  } else {
    rate = rupeeRate(db, instrument.currency, rateDate);
  }
  if (!rate) {
    throw new Refusal(
      `No ${instrument.currency} rate is stored for ${formatDate(rateDate)}, the last day of the month before the dividend. ` +
        `Enter SBI's TT buying rate for that date.`,
    );
  }
  const gross = toPaise(input.grossMinor, instrument.currency, rate.rate);
  const withheld = toPaise(withheldMinor, instrument.currency, rate.rate);
  recordDividend(db, actor, {
    holdingId: input.holdingId, date: input.date, amount: gross, toAccountId: input.toAccountId ?? null,
    detail: {
      currency: instrument.currency, grossMinor: input.grossMinor, withheldMinor, withheld,
      rate: rate.rate, rateDate: rate.asOf, rateSource: rate.source,
    },
  });
  return { gross, withheld, rate };
}

// ---------------------------------------------------------------------------
// Schedule FA
// ---------------------------------------------------------------------------

/** A tax year starting in April of `fy` reports the calendar year `fy` (ITR-2 2026: CY 2025 for 2025-26). */
export function scheduleFaYearFor(fy: number): number {
  return fy;
}

export interface FaValue {
  inr: Paise | null;
  date: IsoDate;
  /** In the currency's own minor units (cents, fils, yen), as an account's balance is kept. */
  native: number | null;
  rateNote: string;
}

export interface FaHolding {
  holdingId: string;
  instrument: string;
  symbol: string | null;
  currency: string;
  accountName: string;
  acquired: IsoDate | null;
  /** What the units held in the year cost, in rupees (the lots' frozen cost). */
  initial: Paise;
  peak: FaValue;
  closing: FaValue;
  dividends: Paise;
  proceeds: Paise;
  /** Price points in the year the peak was searched over. */
  pricePoints: number;
  notes: string[];
}

export interface FaAccount {
  accountId: string;
  name: string;
  institution: string | null;
  currency: string;
  peak: FaValue;
  closing: FaValue;
  notes: string[];
}

export interface ScheduleFa {
  year: number;
  from: IsoDate;
  to: IsoDate;
  /** The year is still running: closing figures are as of today. */
  partial: boolean;
  holdings: FaHolding[];
  accounts: FaAccount[];
  /** Anything in an account with no holder named, in a household of several. */
  unplaced: number;
  missing: string[];
}

/** Roughly the trading days in a year; fewer price points than this make the peak approximate. */
const DAILY_POINTS = 240;

export function scheduleFa(db: DB, year: number, memberId: string, today: IsoDate = todayIST()): ScheduleFa {
  const from = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const partial = today < yearEnd;
  const to = partial ? today : yearEnd;
  const sole = soleMember(db);
  let unplaced = 0;
  const missing = new Set<string>();

  const holdings: FaHolding[] = [];
  for (const h of queryAll<{ id: string; instrument_id: string; name: string; symbol: string | null; currency: string; account_name: string; holder: string | null; visibility: string }>(
    db,
    `SELECT h.id, h.instrument_id, i.name, i.symbol, i.currency, COALESCE(a.nickname, a.name) AS account_name,
            a.holder_member_id AS holder, a.visibility
       FROM holdings h JOIN instruments i ON i.id = h.instrument_id JOIN accounts a ON a.id = h.account_id
      WHERE i.currency <> 'INR' ORDER BY i.name`,
  )) {
    if (h.visibility === "private" && h.holder !== memberId) continue;
    if (h.holder === null && !sole) { unplaced++; continue; }
    if (!owns(h.holder, memberId, sole)) continue;
    const row = faHolding(db, h, from, to, missing);
    if (row) holdings.push(row);
  }

  const accounts: FaAccount[] = [];
  for (const a of queryAll<{ id: string; name: string; institution: string | null; currency: string; holder: string | null; visibility: string; opening: number; opening_date: string }>(
    db,
    `SELECT a.id, COALESCE(a.nickname, a.name) AS name, a.institution, a.currency, a.holder_member_id AS holder,
            a.visibility, COALESCE(a.opening_balance_native, a.opening_balance) AS opening, a.opening_date
       FROM accounts a
      WHERE a.currency <> 'INR' AND a.kind IN ('budget', 'tracking')
        AND NOT EXISTS (SELECT 1 FROM holdings h WHERE h.account_id = a.id)
        AND (a.closed_at IS NULL OR a.closed_at >= ?)
      ORDER BY a.name`,
    from,
  )) {
    if (a.visibility === "private" && a.holder !== memberId) continue;
    if (a.holder === null && !sole) { unplaced++; continue; }
    if (!owns(a.holder, memberId, sole)) continue;
    accounts.push(faAccount(db, a, from, to, missing));
  }

  return { year, from, to, partial, holdings, accounts, unplaced, missing: [...missing] };
}

function rateNoteFor(r: RupeeRate | null, currency: string, missing: Set<string>): string {
  if (!r) missing.add(`No ${currency} rate at all for some dates: those figures are left blank.`);
  else if (r.source === "reference") {
    missing.add(`Some ${currency} figures use the reference rate, not SBI's TT buying rate. Enter SBI's rates for the dates shown.`);
  }
  return describeRate(r, currency);
}

function faHolding(
  db: DB, h: { id: string; instrument_id: string; name: string; symbol: string | null; currency: string; account_name: string },
  from: IsoDate, to: IsoDate, missing: Set<string>,
): FaHolding | null {
  // Units held on a day = acquired by then − sold by then. Acquired is every
  // open lot plus every unit a sale consumed, each by its own trade date
  // (a sale's parcels carry them); that survives FIFO rewriting partial lots.
  const acquisitions: { date: IsoDate; units: number; cost: number }[] = queryAll<{ trade_date: string; units: number; cost: number }>(
    db, `SELECT trade_date, units, cost FROM lots WHERE holding_id = ? AND closed_at IS NULL`, h.id,
  ).map((l) => ({ date: l.trade_date, units: l.units, cost: l.cost }));
  const sales: { date: IsoDate; units: number; proceeds: number }[] = [];
  const notes: string[] = [];
  let dividends = 0;
  let reshaped = false;
  for (const e of queryAll<{ date: string; kind: string; units: number | null; amount: number | null; detail_json: string | null }>(
    db, `SELECT date, kind, units, amount, detail_json FROM holding_events WHERE holding_id = ? ORDER BY date`, h.id,
  )) {
    if (e.kind === "sale") {
      sales.push({ date: e.date, units: e.units ?? 0, proceeds: e.amount ?? 0 });
      const parcels = parseDetail(e.detail_json).parcels;
      if (Array.isArray(parcels)) {
        for (const p of parcels as { tradeDate: string; units: number; cost: number }[]) {
          acquisitions.push({ date: p.tradeDate, units: p.units, cost: p.cost });
        }
      } else {
        // An old sale without its parcels: its units were held from before the year.
        acquisitions.push({ date: "0000-01-01", units: e.units ?? 0, cost: 0 });
      }
    } else if ((e.kind === "dividend" || e.kind === "dividend-reinvested") && e.date >= from && e.date <= to) {
      dividends += e.amount ?? 0;
    } else if (["split", "bonus", "merger"].includes(e.kind)) {
      reshaped = true;
    }
  }
  if (reshaped) notes.push("A split, bonus or merger changed the units: counts before it may be off.");

  const heldOn = (d: IsoDate) =>
    acquisitions.filter((a) => a.date <= d).reduce((s, a) => s + a.units, 0) -
    sales.filter((s) => s.date <= d).reduce((s, x) => s + x.units, 0);
  const heldInYear = heldOn(from) > 0 || acquisitions.some((a) => a.date >= from && a.date <= to);
  if (!heldInYear) return null;

  const firstAcquired = acquisitions.map((a) => a.date).filter((d) => d !== "0000-01-01").sort()[0] ?? null;
  // Initial value: what the units held during the year cost (bought before
  // the year's end and not sold before it began).
  const initial = acquisitions.filter((a) => a.date <= to).reduce((s, a) => s + a.cost, 0);
  const soldBefore = sales.filter((s) => s.date < from);
  if (soldBefore.length > 0) notes.push("Units sold before the year are left in the initial value: take them out if your adviser reads it as cost of units held.");

  const prices = queryAll<{ as_of: string; price: number }>(
    db, `SELECT as_of, price FROM prices WHERE instrument_id = ? AND as_of <= ? ORDER BY as_of`, h.instrument_id, to,
  );
  const priceOn = (d: IsoDate) => {
    let found: { as_of: string; price: number } | null = null;
    for (const p of prices) { if (p.as_of <= d) found = p; else break; }
    return found;
  };
  const inYear = prices.filter((p) => p.as_of >= from);
  const valueOn = (d: IsoDate): FaValue => {
    const units = heldOn(d);
    const p = priceOn(d);
    if (units <= 0) return { inr: 0, date: d, native: 0, rateNote: "" };
    if (!p) return { inr: null, date: d, native: null, rateNote: "no price on or before this date" };
    // valueOf gives hundredths of the currency's unit, whatever its minor unit.
    const hundredths = valueOf(units, p.price);
    const exponent = isCurrency(h.currency) ? exponentOf(h.currency) : 2;
    const native = Math.round(hundredths * 10 ** (exponent - 2));
    const r = rupeeRate(db, h.currency, d);
    return { inr: r ? Math.round(hundredths * r.rate) : null, date: d, native, rateNote: rateNoteFor(r, h.currency, missing) };
  };

  const candidates = new Set<IsoDate>([from, to]);
  for (const p of inYear) candidates.add(p.as_of);
  for (const a of acquisitions) if (a.date >= from && a.date <= to) candidates.add(a.date);
  for (const s of sales) if (s.date >= from && s.date <= to) candidates.add(addDays(s.date, -1) < from ? from : addDays(s.date, -1));
  let peak: FaValue = { inr: null, date: from, native: null, rateNote: "" };
  for (const d of [...candidates].sort()) {
    const v = valueOn(d);
    if (v.inr !== null && (peak.inr === null || v.inr > peak.inr)) peak = v;
  }
  if (inYear.length === 0) {
    notes.push("No prices in the year: the peak and closing values cannot be worked out. Enter prices, or a month-end price at least.");
    missing.add(`${h.name} has no prices in the year.`);
  } else if (inYear.length < DAILY_POINTS) {
    notes.push(`Peak is approximate: searched over ${inYear.length} price${inYear.length === 1 ? "" : "s"} in the year, not every trading day.`);
    missing.add(`${h.name} has no daily prices, so its peak is approximate.`);
  }

  return {
    holdingId: h.id, instrument: h.name, symbol: h.symbol, currency: h.currency, accountName: h.account_name,
    acquired: firstAcquired, initial, peak, closing: valueOn(to), dividends,
    proceeds: sales.filter((s) => s.date >= from && s.date <= to).reduce((s, x) => s + x.proceeds, 0),
    pricePoints: inYear.length, notes,
  };
}

function faAccount(
  db: DB, a: { id: string; name: string; institution: string | null; currency: string; opening: number; opening_date: string },
  from: IsoDate, to: IsoDate, missing: Set<string>,
): FaAccount {
  const rows = queryAll<{ date: string; amount: number }>(
    db,
    `SELECT date, SUM(COALESCE(native_amount, amount)) AS amount FROM transactions
      WHERE account_id = ? AND deleted_at IS NULL AND date <= ? GROUP BY date ORDER BY date`,
    a.id, to,
  );
  // End-of-day balance in the account's own currency, as its bank shows it.
  const balanceOn = (d: IsoDate) =>
    (a.opening_date <= d ? a.opening : 0) + rows.filter((r) => r.date <= d).reduce((s, r) => s + r.amount, 0);
  const days = new Set<IsoDate>([from, to]);
  for (const r of rows) if (r.date >= from) days.add(r.date);
  if (a.opening_date >= from && a.opening_date <= to) days.add(a.opening_date);
  const series = [...days].sort().map((date) => ({ date, balance: balanceOn(date) }));
  const toValue = (date: IsoDate, minor: number): FaValue => {
    const r = rupeeRate(db, a.currency, date);
    return {
      inr: r ? toPaise(minor, a.currency, r.rate) : null, date, native: minor,
      rateNote: rateNoteFor(r, a.currency, missing),
    };
  };
  const top = series.reduce((m, s) => (s.balance > m.balance ? s : m), series[0]!);
  return {
    accountId: a.id, name: a.name, institution: a.institution, currency: a.currency,
    peak: toValue(top.date, top.balance),
    closing: toValue(to, balanceOn(to)),
    notes: ["Peak is the highest end-of-day balance in the ledger; interest credited is not picked out, so take it from the statement."],
  };
}

/** Units for a sentence: whole shares without the ".000". */
export function unitsText(u: Milliunits): string {
  return formatUnits(u).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}
