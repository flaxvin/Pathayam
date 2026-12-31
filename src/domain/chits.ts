/**
 * LEDGERS-1 · Chit funds.
 *
 * A chit is a group of members who each pay an instalment every month for as
 * many months as there are members. Each month the pot (the chit value) is
 * auctioned: the member who bids the largest discount takes the pot less that
 * discount, and the discount, less the foreman's commission, is shared among
 * all the members as a dividend that comes off that month's instalment. So
 * the instalment actually paid changes every month, and whether the chit was a
 * loan or a saving depends on when you won it. Both are arithmetic that people
 * do by hand; this does it.
 *
 * What is recorded: the chit's terms, each month's dividend and what was paid,
 * and the month you won, your bid's discount and the prize that reached you.
 * What is worked out: money paid and received, the effective annual cost or
 * return (the portfolio's XIRR), and the position for net worth. Before you
 * win, what you have paid in is an asset: the prize is still owed to you. After
 * you win, the instalments still to come are a liability, counted in full
 * because future dividends are not known yet.
 *
 * Nothing is posted to the register. The instalments leave a bank account the
 * register already has; a second, invented copy would count them twice.
 *
 * Privacy is the policy register's rule: the household's, or one member's, and
 * a private chit is its holder's alone (member-scope.ts).
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import {
  nowIST, todayIST, isIsoDate, isMonthKey, addMonths, firstDayOfMonth, formatMonth, type IsoDate, type MonthKey,
} from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { xirr, type CashFlow } from "../portfolio/holdings.ts";

export interface Chit {
  id: string;
  name: string;
  foreman: string | null;
  chit_value: Paise;
  members_count: number;
  months: number;
  instalment: Paise;
  start_month: MonthKey;
  commission_bp: number;
  won_month: number | null;
  bid_discount: Paise | null;
  prize_received: Paise | null;
  prize_date: IsoDate | null;
  holder_member_id: string | null;
  visibility: "household" | "private";
  note: string | null;
  created_at: string;
  created_by: string | null;
  deleted_at: string | null;
}

export interface ChitMonth {
  chit_id: string;
  month_no: number;
  dividend: Paise;
  paid: Paise | null;
  paid_on: IsoDate | null;
}

export interface ChitInput {
  name: string;
  foreman?: string | null;
  chitValue: Paise;
  membersCount: number;
  months?: number | null;
  instalment?: Paise | null;
  startMonth: MonthKey;
  commissionBp?: number;
  holderMemberId?: string | null;
  visibility?: "household" | "private";
  note?: string | null;
}

const text = (v: string | null | undefined): string | null => {
  const t = String(v ?? "").trim();
  return t ? t : null;
};

function checked(input: ChitInput) {
  const name = text(input.name);
  if (!name) throw new Refusal("Give the chit a name, such as the foreman's and the group number.");
  if (!Number.isSafeInteger(input.chitValue) || input.chitValue <= 0) throw new Refusal("Enter the chit value.");
  if (!Number.isInteger(input.membersCount) || input.membersCount < 2 || input.membersCount > 1000) {
    throw new Refusal("Enter how many members the chit has.");
  }
  // A chit usually runs a month per member; it can be said otherwise.
  const months = input.months ?? input.membersCount;
  if (!Number.isInteger(months) || months < 2 || months > 1000) throw new Refusal("Enter how many months it runs.");
  const instalment = input.instalment ?? Math.round(input.chitValue / input.membersCount);
  if (!Number.isSafeInteger(instalment) || instalment <= 0) throw new Refusal("Enter the monthly instalment.");
  if (!isMonthKey(input.startMonth)) throw new Refusal("Enter the month of the first instalment.");
  const commissionBp = input.commissionBp ?? 0;
  if (!Number.isInteger(commissionBp) || commissionBp < 0 || commissionBp > 10_000) {
    throw new Refusal("The foreman's commission is a percentage of the chit value, from 0 to 100.");
  }
  const holder = input.holderMemberId ?? null;
  const visibility = input.visibility ?? "household";
  if (visibility === "private" && !holder) throw new Refusal("A private chit needs somebody to hold it. Say whose it is.");
  return {
    name, foreman: text(input.foreman), chitValue: input.chitValue, membersCount: input.membersCount,
    months, instalment, startMonth: input.startMonth, commissionBp, holder, visibility, note: text(input.note),
  };
}

function snapshot(db: DB, id: string): Chit {
  return queryOne<Chit>(db, `SELECT * FROM chits WHERE id = ?`, id)!;
}

export function getChit(db: DB, id: string): Chit | null {
  return queryOne<Chit>(db, `SELECT * FROM chits WHERE id = ? AND deleted_at IS NULL`, id);
}

const VISIBLE = `(c.visibility <> 'private' OR c.holder_member_id IS ?)`;

export function listChits(db: DB, opts: { viewerMemberId?: string | null } = {}): Chit[] {
  const where = ["c.deleted_at IS NULL"];
  const params: (string | null)[] = [];
  if (opts.viewerMemberId !== undefined) {
    where.push(VISIBLE);
    params.push(opts.viewerMemberId);
  }
  return queryAll<Chit>(db, `SELECT c.* FROM chits c WHERE ${where.join(" AND ")} ORDER BY c.start_month DESC, c.name`, ...params);
}

export function canSeeChit(db: DB, id: string, viewerMemberId: string | null): boolean {
  return queryOne(db, `SELECT 1 FROM chits c WHERE c.id = ? AND c.deleted_at IS NULL AND ${VISIBLE}`, id, viewerMemberId) !== null;
}

export function createChit(db: DB, actor: Actor, input: ChitInput): Chit {
  const v = checked(input);
  return transact(db, () => {
    const id = newId();
    execute(
      db,
      `INSERT INTO chits (id, name, foreman, chit_value, members_count, months, instalment, start_month,
         commission_bp, holder_member_id, visibility, note, created_at, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, v.name, v.foreman, v.chitValue, v.membersCount, v.months, v.instalment, v.startMonth,
      v.commissionBp, v.holder, v.visibility, v.note, nowIST(), actor.memberId,
    );
    const after = snapshot(db, id);
    appendEvent(db, actor, {
      entity: "chit", entityId: id, action: "create", after,
      summary: `Added the chit ${v.name}, ${formatPaise(v.chitValue)} over ${v.months} months`,
    });
    return after;
  });
}

export function updateChit(db: DB, actor: Actor, id: string, input: ChitInput): Chit {
  const v = checked(input);
  return transact(db, () => {
    const before = getChit(db, id);
    if (!before) throw new Missing("That chit does not exist.");
    const recorded = queryOne<{ n: number }>(db, `SELECT MAX(month_no) AS n FROM chit_months WHERE chit_id = ?`, id)?.n ?? 0;
    if (v.months < recorded || (before.won_month !== null && v.months < before.won_month)) {
      throw new Refusal("Months are already recorded beyond that. The chit cannot be shorter than what has happened.");
    }
    execute(
      db,
      `UPDATE chits SET name = ?, foreman = ?, chit_value = ?, members_count = ?, months = ?, instalment = ?,
         start_month = ?, commission_bp = ?, holder_member_id = ?, visibility = ?, note = ? WHERE id = ?`,
      v.name, v.foreman, v.chitValue, v.membersCount, v.months, v.instalment, v.startMonth, v.commissionBp,
      v.holder, v.visibility, v.note, id,
    );
    const after = snapshot(db, id);
    appendEvent(db, actor, { entity: "chit", entityId: id, action: "update", before, after, summary: `Changed the chit ${after.name}` });
    return after;
  });
}

export function deleteChit(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = getChit(db, id);
    if (!before) throw new Missing("That chit does not exist.");
    execute(db, `UPDATE chits SET deleted_at = ? WHERE id = ?`, nowIST(), id);
    appendEvent(db, actor, { entity: "chit", entityId: id, action: "delete", before, after: snapshot(db, id), summary: `Deleted the chit ${before.name}` });
  });
}

/** The calendar month instalment `n` falls in. */
export function monthOfInstalment(chit: Pick<Chit, "start_month">, n: number): MonthKey {
  return addMonths(chit.start_month, n - 1);
}

/** The foreman's commission on one auction, in paise. */
export function commissionOf(chit: Pick<Chit, "chit_value" | "commission_bp">): Paise {
  return Math.round((chit.chit_value * chit.commission_bp) / 10_000) as Paise;
}

/**
 * Each member's dividend from a month's auction: the winning discount less
 * the foreman's commission, shared equally. What the chit company states wins
 * over this; it is offered to save the division.
 */
export function dividendFromDiscount(
  chit: Pick<Chit, "chit_value" | "commission_bp" | "members_count">, discount: Paise,
): Paise {
  return Math.max(0, Math.floor((discount - commissionOf(chit)) / chit.members_count)) as Paise;
}

/** A month's auction and payment. Either may be left out; a blank paid clears it. */
export function recordChitMonth(
  db: DB, actor: Actor, chitId: string,
  input: { monthNo: number; dividend: Paise; paid: Paise | null; paidOn: IsoDate | null },
): void {
  transact(db, () => {
    const chit = getChit(db, chitId);
    if (!chit) throw new Missing("That chit does not exist.");
    if (!Number.isInteger(input.monthNo) || input.monthNo < 1 || input.monthNo > chit.months) {
      throw new Refusal(`Pick a month from 1 to ${chit.months}.`);
    }
    if (!Number.isSafeInteger(input.dividend) || input.dividend < 0) throw new Refusal("The dividend cannot be negative.");
    if (input.dividend > chit.instalment) throw new Refusal("A dividend larger than the instalment is not one. Check the figure.");
    if (input.paid !== null && (!Number.isSafeInteger(input.paid) || input.paid < 0)) throw new Refusal("What was paid cannot be negative.");
    if (input.paidOn !== null && !isIsoDate(input.paidOn)) throw new Refusal("The date paid is not a date.");
    const before = queryOne<ChitMonth>(db, `SELECT * FROM chit_months WHERE chit_id = ? AND month_no = ?`, chitId, input.monthNo);
    // Paid with no date given: the first of its month.
    const paidOn = input.paid === null ? null : input.paidOn ?? firstDayOfMonth(monthOfInstalment(chit, input.monthNo));
    execute(
      db,
      `INSERT INTO chit_months (chit_id, month_no, dividend, paid, paid_on) VALUES (?,?,?,?,?)
         ON CONFLICT(chit_id, month_no) DO UPDATE SET dividend = excluded.dividend,
           paid = excluded.paid, paid_on = excluded.paid_on`,
      chitId, input.monthNo, input.dividend, input.paid, paidOn,
    );
    appendEvent(db, actor, {
      entity: "chit", entityId: chitId, action: "month",
      before: before ?? undefined,
      after: { chit_id: chitId, month_no: input.monthNo, dividend: input.dividend, paid: input.paid, paid_on: paidOn },
      summary: `Recorded month ${input.monthNo} of the chit ${chit.name}` +
        (input.paid !== null ? `: paid ${formatPaise(input.paid)}` : ""),
    });
  });
}

/** You won the auction: the month, your bid's discount and what reached you. */
export function recordChitWin(
  db: DB, actor: Actor, chitId: string,
  input: { monthNo: number; bidDiscount: Paise; prizeReceived?: Paise | null; prizeDate?: IsoDate | null } | null,
): void {
  transact(db, () => {
    const before = getChit(db, chitId);
    if (!before) throw new Missing("That chit does not exist.");
    if (input === null) {
      execute(db, `UPDATE chits SET won_month = NULL, bid_discount = NULL, prize_received = NULL, prize_date = NULL WHERE id = ?`, chitId);
    } else {
      if (!Number.isInteger(input.monthNo) || input.monthNo < 1 || input.monthNo > before.months) {
        throw new Refusal(`Pick the month you won, from 1 to ${before.months}.`);
      }
      if (!Number.isSafeInteger(input.bidDiscount) || input.bidDiscount < 0 || input.bidDiscount >= before.chit_value) {
        throw new Refusal("The discount you bid is less than the chit value, and not negative.");
      }
      const prize = input.prizeReceived ?? (before.chit_value - input.bidDiscount);
      if (!Number.isSafeInteger(prize) || prize < 0 || prize > before.chit_value) {
        throw new Refusal("The prize received cannot be more than the chit value.");
      }
      if (input.prizeDate && !isIsoDate(input.prizeDate)) throw new Refusal("The date received is not a date.");
      const date = input.prizeDate ?? firstDayOfMonth(monthOfInstalment(before, input.monthNo));
      execute(
        db, `UPDATE chits SET won_month = ?, bid_discount = ?, prize_received = ?, prize_date = ? WHERE id = ?`,
        input.monthNo, input.bidDiscount, prize, date, chitId,
      );
    }
    const after = snapshot(db, chitId);
    appendEvent(db, actor, {
      entity: "chit", entityId: chitId, action: "update", before, after,
      summary: input ? `Won the chit ${before.name} in month ${input.monthNo}` : `Cleared the win on the chit ${before.name}`,
    });
  });
}

registerUndoHandler("chit", (db, event) => {
  const id = event.entityId!;
  if (event.action === "create") {
    execute(db, `UPDATE chits SET deleted_at = ? WHERE id = ?`, nowIST(), id);
    return "Removed the chit that was added";
  }
  if (event.action === "month") {
    const after = event.after as ChitMonth;
    const before = event.before as ChitMonth | undefined;
    if (!before) {
      execute(db, `DELETE FROM chit_months WHERE chit_id = ? AND month_no = ?`, id, after.month_no);
    } else {
      execute(db, `UPDATE chit_months SET dividend = ?, paid = ?, paid_on = ? WHERE chit_id = ? AND month_no = ?`,
        before.dividend, before.paid, before.paid_on, id, before.month_no);
    }
    return `Put month ${after.month_no} back as it was`;
  }
  const b = event.before as Chit;
  execute(
    db,
    `UPDATE chits SET name = ?, foreman = ?, chit_value = ?, members_count = ?, months = ?, instalment = ?,
       start_month = ?, commission_bp = ?, won_month = ?, bid_discount = ?, prize_received = ?, prize_date = ?,
       holder_member_id = ?, visibility = ?, note = ?, deleted_at = ? WHERE id = ?`,
    b.name, b.foreman, b.chit_value, b.members_count, b.months, b.instalment, b.start_month, b.commission_bp,
    b.won_month, b.bid_discount, b.prize_received, b.prize_date, b.holder_member_id, b.visibility, b.note,
    b.deleted_at, id,
  );
  return `Put the chit ${b.name} back as it was`;
}, ["create", "update", "delete", "month"]);

export function chitMonths(db: DB, chitId: string): ChitMonth[] {
  return queryAll<ChitMonth>(db, `SELECT * FROM chit_months WHERE chit_id = ? ORDER BY month_no`, chitId);
}

export interface ChitScheduleRow {
  monthNo: number;
  month: MonthKey;
  dividend: Paise;
  /** The instalment less the dividend. */
  due: Paise;
  paid: Paise | null;
  paidOn: IsoDate | null;
  won: boolean;
}

export interface ChitSummary {
  schedule: ChitScheduleRow[];
  paid: Paise;
  dividends: Paise;
  received: Paise;
  monthsPaid: number;
  /** Before winning: what has been paid in, which the prize will return. */
  asset: Paise;
  /** After winning: the instalments still to come, before future dividends. */
  liability: Paise;
  /** Percent a year, or null when it cannot be worked out yet. */
  rate: number | null;
  /** Whether the rate is what the chit cost you (you won early) or earned you. */
  rateKind: "cost" | "return" | null;
  /** Why there is no rate, when there is none. */
  rateNote: string | null;
}

/**
 * UI-91 · The yearly rate of a chit's flows.
 *
 * A prize taken part-way is money paid in, then the prize, then money paid in
 * again, and such flows are worth less than nothing at both a very low and a
 * very high rate: `xirr` looks for one change of sign between -99.99% and
 * 10,000%, found none, and gave no rate. So a chit won in month 9 of 25
 * (₹2,57,440 paid, ₹4,44,000 received, ₹2,20,000 to come) read "Not enough
 * dated payments to work out a rate" with fourteen dated payments; only a win
 * in the first months had one. Where the whole span has no answer, the rate
 * nearest nought is taken: about 26% a year there, not the 650% that also
 * balances the same flows.
 */
const RATE_STEPS = [0, 0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10, 20, 50, 100];
const RATE_STEPS_DOWN = [0, -0.02, -0.05, -0.1, -0.15, -0.2, -0.3, -0.4, -0.5, -0.7, -0.9, -0.9999];

function chitRate(flows: CashFlow[]): number | null {
  const whole = xirr(flows);
  if (whole !== null) return whole;
  for (let i = 1; i < Math.max(RATE_STEPS.length, RATE_STEPS_DOWN.length); i++) {
    const up = i < RATE_STEPS.length
      ? xirr(flows, { minRate: RATE_STEPS[i - 1]!, maxRate: RATE_STEPS[i]! }) : null;
    const down = i < RATE_STEPS_DOWN.length
      ? xirr(flows, { minRate: RATE_STEPS_DOWN[i]!, maxRate: RATE_STEPS_DOWN[i - 1]! }) : null;
    if (up !== null && down !== null) return Math.abs(down) < Math.abs(up) ? down : up;
    if (up !== null) return up;
    if (down !== null) return down;
  }
  return null;
}

/**
 * Everything the chit page shows, as of a day. Payments and the prize count
 * only when dated by then, so a past net worth statement sees the past.
 */
export function chitSummary(db: DB, chit: Chit, asOf: IsoDate = todayIST()): ChitSummary {
  const recorded = new Map(chitMonths(db, chit.id).map((m) => [m.month_no, m]));
  const schedule: ChitScheduleRow[] = [];
  for (let n = 1; n <= chit.months; n++) {
    const m = recorded.get(n);
    const dividend = (m?.dividend ?? 0) as Paise;
    schedule.push({
      monthNo: n, month: monthOfInstalment(chit, n), dividend,
      due: (chit.instalment - dividend) as Paise,
      paid: m?.paid ?? null, paidOn: m?.paid_on ?? null, won: chit.won_month === n,
    });
  }
  const paidRows = schedule.filter((r) => r.paid !== null && r.paidOn !== null && r.paidOn <= asOf);
  const paid = paidRows.reduce((n, r) => n + r.paid!, 0) as Paise;
  const dividends = schedule.reduce((n, r) => n + r.dividend, 0) as Paise;
  const won = chit.won_month !== null && chit.prize_date !== null && chit.prize_date <= asOf;
  const received = (won ? chit.prize_received ?? 0 : 0) as Paise;
  const unpaid = schedule.filter((r) => !paidRows.includes(r));
  const stillToPay = unpaid.reduce((n, r) => n + r.due, 0) as Paise;

  const flows: CashFlow[] = paidRows.map((r) => ({ date: r.paidOn!, amount: -r.paid! as Paise }));
  if (won) flows.push({ date: chit.prize_date!, amount: received });
  let rate: number | null = null;
  let rateNote: string | null = null;
  if (!won) {
    rateNote = "Shown once you have won the chit: until then, what it costs or earns depends on when you take the prize.";
  } else {
    // The instalments still to come, on the first of their months, at what is
    // due on each: the full instalment where no dividend is recorded yet. So
    // the cost is the most it can come to.
    for (const r of unpaid) flows.push({ date: firstDayOfMonth(r.month), amount: -r.due as Paise });
    rate = chitRate(flows);
    if (rate === null) rateNote = "Not enough dated payments to work out a rate.";
  }
  const totalOut = paid + stillToPay;
  return {
    schedule, paid, dividends, received, monthsPaid: paidRows.length,
    asset: (won ? 0 : paid) as Paise,
    liability: (won ? stillToPay : 0) as Paise,
    rate,
    rateKind: rate === null ? null : received >= totalOut ? "return" : "cost",
    rateNote,
  };
}

/** Net worth's chit lines, for what the viewer may see. Undefined viewer is everything. */
export function chitNetWorth(
  db: DB, opts: { viewerMemberId?: string | null; asOf?: IsoDate } = {},
): { assets: { label: string; chitId: string; value: Paise }[]; liabilities: { label: string; chitId: string; value: Paise }[] } {
  const asOf = opts.asOf ?? todayIST();
  const out = { assets: [] as { label: string; chitId: string; value: Paise }[], liabilities: [] as { label: string; chitId: string; value: Paise }[] };
  for (const chit of listChits(db, { viewerMemberId: opts.viewerMemberId })) {
    if (firstDayOfMonth(chit.start_month) > asOf) continue;
    const s = chitSummary(db, chit, asOf);
    if (s.asset > 0) out.assets.push({ label: `Chit: ${chit.name} (paid in)`, chitId: chit.id, value: s.asset });
    if (s.liability > 0) out.liabilities.push({ label: `Chit: ${chit.name} (instalments to come)`, chitId: chit.id, value: s.liability });
  }
  return out;
}

/** "March 2027", for the schedule. */
export function chitMonthLabel(chit: Chit, n: number): string {
  return formatMonth(monthOfInstalment(chit, n));
}
