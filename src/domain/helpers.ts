/**
 * LEDGERS-1 · Pay for domestic help.
 *
 * A cook, a driver or a nanny is paid monthly, and the money between the
 * household and them is rarely just the pay: an advance in a hard month comes
 * back out of later pay, there is a Diwali bonus, and days off beyond what was
 * agreed may be cut. People keep it in a notebook. This is that notebook:
 *
 *   · **rate** · the monthly pay from a date on. A raise is a new rate.
 *   · **paid** · pay handed over. It can be brought in from the register, from
 *     payments to the helper's payee, so nothing is typed twice.
 *   · **advance** · money lent ahead of pay.
 *   · **recovery** · part of an advance kept back from pay. It settles both:
 *     the advance is smaller and that much pay counts as paid.
 *   · **bonus** · owed on top of pay, a Diwali bonus usually.
 *   · **deduction** · pay cut, for leave beyond what was agreed.
 *
 * Pay falls due on the pay day of each month from the start, at the rate in
 * force that day. The balance is pay due plus bonuses, less deductions, pay
 * handed over and advances: positive, the household owes the helper; negative,
 * the helper owes the household. The advance still out is shown on its own,
 * because that is the figure people argue about.
 *
 * Nothing is posted. The money left an account the register already has.
 * Privacy is the policy register's rule (member-scope.ts).
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import {
  nowIST, todayIST, isIsoDate, monthOf, addMonths, daysInMonth, formatDate, daysBetween,
  type IsoDate, type MonthKey,
} from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { hiddenTransactionSql } from "./member-scope.ts";

export const ENTRY_KINDS = ["rate", "paid", "advance", "recovery", "bonus", "deduction"] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const ENTRY_LABELS: Record<EntryKind, string> = {
  rate: "Monthly pay from",
  paid: "Pay handed over",
  advance: "Advance given",
  recovery: "Advance kept back from pay",
  bonus: "Bonus",
  deduction: "Deducted (leave)",
};

export interface Helper {
  id: string;
  name: string;
  role: string | null;
  payee_id: string | null;
  pay_day: number;
  started_on: IsoDate;
  ended_on: IsoDate | null;
  holder_member_id: string | null;
  visibility: "household" | "private";
  note: string | null;
  created_at: string;
  created_by: string | null;
  deleted_at: string | null;
}

export interface HelperEntry {
  id: string;
  helper_id: string;
  date: IsoDate;
  kind: EntryKind;
  amount: Paise;
  note: string | null;
  transaction_id: string | null;
  created_at: string;
  created_by: string | null;
}

export interface HelperInput {
  name: string;
  role?: string | null;
  payeeId?: string | null;
  payDay?: number;
  startedOn: IsoDate;
  endedOn?: IsoDate | null;
  /** The pay from the start; only read when the helper is added. */
  monthlyPay?: Paise | null;
  holderMemberId?: string | null;
  visibility?: "household" | "private";
  note?: string | null;
}

const text = (v: string | null | undefined): string | null => {
  const t = String(v ?? "").trim();
  return t ? t : null;
};

function checked(db: DB, input: HelperInput) {
  const name = text(input.name);
  if (!name) throw new Refusal("Say who this is.");
  const payDay = input.payDay ?? 1;
  if (!Number.isInteger(payDay) || payDay < 1 || payDay > 31) throw new Refusal("The pay day is a day of the month, 1 to 31.");
  if (!isIsoDate(input.startedOn)) throw new Refusal("Enter the day they started.");
  if (input.endedOn && !isIsoDate(input.endedOn)) throw new Refusal("The last day is not a date.");
  if (input.endedOn && input.endedOn < input.startedOn) throw new Refusal("The last day cannot be before the first.");
  if (input.payeeId && !queryOne(db, `SELECT 1 FROM payees WHERE id = ?`, input.payeeId)) throw new Missing("That payee does not exist.");
  const holder = input.holderMemberId ?? null;
  const visibility = input.visibility ?? "household";
  if (visibility === "private" && !holder) throw new Refusal("Private needs somebody it is private to. Say whose it is.");
  return {
    name, role: text(input.role), payeeId: input.payeeId ?? null, payDay, startedOn: input.startedOn,
    endedOn: input.endedOn ?? null, holder, visibility, note: text(input.note),
  };
}

function snapshot(db: DB, id: string): Helper {
  return queryOne<Helper>(db, `SELECT * FROM helpers WHERE id = ?`, id)!;
}

export function getHelper(db: DB, id: string): Helper | null {
  return queryOne<Helper>(db, `SELECT * FROM helpers WHERE id = ? AND deleted_at IS NULL`, id);
}

const VISIBLE = `(h.visibility <> 'private' OR h.holder_member_id IS ?)`;

export function listHelpers(db: DB, opts: { viewerMemberId?: string | null } = {}): Helper[] {
  const where = ["h.deleted_at IS NULL"];
  const params: (string | null)[] = [];
  if (opts.viewerMemberId !== undefined) {
    where.push(VISIBLE);
    params.push(opts.viewerMemberId);
  }
  return queryAll<Helper>(db, `SELECT h.* FROM helpers h WHERE ${where.join(" AND ")} ORDER BY h.ended_on IS NOT NULL, h.name`, ...params);
}

export function canSeeHelper(db: DB, id: string, viewerMemberId: string | null): boolean {
  return queryOne(db, `SELECT 1 FROM helpers h WHERE h.id = ? AND h.deleted_at IS NULL AND ${VISIBLE}`, id, viewerMemberId) !== null;
}

export function createHelper(db: DB, actor: Actor, input: HelperInput): Helper {
  const v = checked(db, input);
  if (input.monthlyPay !== undefined && input.monthlyPay !== null
      && (!Number.isSafeInteger(input.monthlyPay) || input.monthlyPay <= 0)) {
    throw new Refusal("The monthly pay is above zero.");
  }
  return transact(db, () => {
    const id = newId();
    execute(
      db,
      `INSERT INTO helpers (id, name, role, payee_id, pay_day, started_on, ended_on, holder_member_id,
         visibility, note, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, v.name, v.role, v.payeeId, v.payDay, v.startedOn, v.endedOn, v.holder, v.visibility, v.note,
      nowIST(), actor.memberId,
    );
    if (input.monthlyPay) insertEntry(db, actor, id, { date: v.startedOn, kind: "rate", amount: input.monthlyPay });
    const after = snapshot(db, id);
    appendEvent(db, actor, { entity: "helper", entityId: id, action: "create", after, summary: `Added ${v.name} to domestic help` });
    return after;
  });
}

export function updateHelper(db: DB, actor: Actor, id: string, input: HelperInput): Helper {
  const v = checked(db, input);
  return transact(db, () => {
    const before = getHelper(db, id);
    if (!before) throw new Missing("That person is not in the register.");
    execute(
      db,
      `UPDATE helpers SET name = ?, role = ?, payee_id = ?, pay_day = ?, started_on = ?, ended_on = ?,
         holder_member_id = ?, visibility = ?, note = ? WHERE id = ?`,
      v.name, v.role, v.payeeId, v.payDay, v.startedOn, v.endedOn, v.holder, v.visibility, v.note, id,
    );
    const after = snapshot(db, id);
    appendEvent(db, actor, { entity: "helper", entityId: id, action: "update", before, after, summary: `Changed ${after.name}'s details` });
    return after;
  });
}

export function deleteHelper(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = getHelper(db, id);
    if (!before) throw new Missing("That person is not in the register.");
    execute(db, `UPDATE helpers SET deleted_at = ? WHERE id = ?`, nowIST(), id);
    appendEvent(db, actor, { entity: "helper", entityId: id, action: "delete", before, after: snapshot(db, id), summary: `Removed ${before.name} from domestic help` });
  });
}

function insertEntry(
  db: DB, actor: Actor, helperId: string,
  e: { date: IsoDate; kind: EntryKind; amount: Paise; note?: string | null; transactionId?: string | null },
): HelperEntry {
  const id = newId();
  execute(
    db,
    `INSERT INTO helper_entries (id, helper_id, date, kind, amount, note, transaction_id, created_at, created_by)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    id, helperId, e.date, e.kind, e.amount, text(e.note), e.transactionId ?? null, nowIST(), actor.memberId,
  );
  return queryOne<HelperEntry>(db, `SELECT * FROM helper_entries WHERE id = ?`, id)!;
}

export function addHelperEntry(
  db: DB, actor: Actor, helperId: string,
  input: { date: IsoDate; kind: string; amount: Paise; note?: string | null; transactionId?: string | null },
): HelperEntry {
  return transact(db, () => {
    const helper = getHelper(db, helperId);
    if (!helper) throw new Missing("That person is not in the register.");
    if (!(ENTRY_KINDS as readonly string[]).includes(input.kind)) throw new Refusal("Pick what kind of entry it is.");
    const kind = input.kind as EntryKind;
    if (!isIsoDate(input.date)) throw new Refusal("Enter the date.");
    if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new Refusal("Enter the amount, above zero.");
    if (kind === "recovery") {
      const out = helperBalance(db, helper).advanceOutstanding;
      if (input.amount > out) {
        throw new Refusal(`Only ${formatPaise(out)} of advances is still out, so no more than that can be kept back.`);
      }
    }
    if (input.transactionId && queryOne(db, `SELECT 1 FROM helper_entries WHERE transaction_id = ?`, input.transactionId)) {
      throw new Refusal("That payment is already in the register for somebody.");
    }
    const entry = insertEntry(db, actor, helperId, { ...input, kind });
    appendEvent(db, actor, {
      entity: "helper", entityId: helperId, action: "entry", after: entry,
      summary: `${ENTRY_LABELS[kind]} ${formatPaise(input.amount)} for ${helper.name}, ${formatDate(input.date)}`,
    });
    return entry;
  });
}

export function deleteHelperEntry(db: DB, actor: Actor, helperId: string, entryId: string): void {
  transact(db, () => {
    const entry = queryOne<HelperEntry>(db, `SELECT * FROM helper_entries WHERE id = ? AND helper_id = ?`, entryId, helperId);
    if (!entry) throw new Missing("That entry does not exist.");
    execute(db, `DELETE FROM helper_entries WHERE id = ?`, entryId);
    appendEvent(db, actor, {
      entity: "helper", entityId: helperId, action: "entry-delete", before: entry,
      summary: `Removed an entry: ${ENTRY_LABELS[entry.kind]} ${formatPaise(entry.amount)}, ${formatDate(entry.date)}`,
    });
  });
}

registerUndoHandler("helper", (db, event) => {
  const id = event.entityId!;
  if (event.action === "create") {
    execute(db, `UPDATE helpers SET deleted_at = ? WHERE id = ?`, nowIST(), id);
    return "Removed the person who was added";
  }
  if (event.action === "entry") {
    execute(db, `DELETE FROM helper_entries WHERE id = ?`, (event.after as HelperEntry).id);
    return "Removed the entry that was added";
  }
  if (event.action === "entry-delete") {
    const e = event.before as HelperEntry;
    /*
     * weekly 16-12 · A removed payment is offered again by "Bring in payments",
     * and once brought in again, putting the old entry back counted the same
     * bank payment twice: ₹8,000 handed over read as ₹16,000. addHelperEntry
     * refuses a second link; the undo now does too.
     */
    if (e.transaction_id && queryOne(db, `SELECT 1 FROM helper_entries WHERE transaction_id = ?`, e.transaction_id)) {
      throw new Refusal("That payment is already in the register again, so putting this entry back would count it twice.");
    }
    execute(
      db,
      `INSERT INTO helper_entries (id, helper_id, date, kind, amount, note, transaction_id, created_at, created_by)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      e.id, e.helper_id, e.date, e.kind, e.amount, e.note, e.transaction_id, e.created_at, e.created_by,
    );
    return "Put the entry back";
  }
  const b = event.before as Helper;
  execute(
    db,
    `UPDATE helpers SET name = ?, role = ?, payee_id = ?, pay_day = ?, started_on = ?, ended_on = ?,
       holder_member_id = ?, visibility = ?, note = ?, deleted_at = ? WHERE id = ?`,
    b.name, b.role, b.payee_id, b.pay_day, b.started_on, b.ended_on, b.holder_member_id, b.visibility, b.note,
    b.deleted_at, id,
  );
  return `Put ${b.name} back as they were`;
}, ["create", "update", "delete", "entry", "entry-delete"]);

/**
 * The helper's entries. With `viewerMemberId` (null is nobody in particular),
 * only those that member may see.
 *
 * PRIV-60 (weekly 16-12) · Pay brought in from a payment in a member's private
 * account is private to that member, as a gift linked to one is: the household
 * saw the payment's amount and date on the helper's page. The entry is left
 * out for anybody who may not see the payment it names, and so is its share of
 * the balance.
 */
export function helperEntries(db: DB, helperId: string, viewerMemberId?: string | null): HelperEntry[] {
  if (viewerMemberId === undefined) {
    return queryAll<HelperEntry>(db, `SELECT * FROM helper_entries WHERE helper_id = ? ORDER BY date, created_at`, helperId);
  }
  const hidden = hiddenTransactionSql("t", viewerMemberId);
  return queryAll<HelperEntry>(
    db,
    `SELECT e.* FROM helper_entries e
      WHERE e.helper_id = ?
        AND NOT (e.transaction_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM transactions t WHERE t.id = e.transaction_id AND ${hidden.sql}))
      ORDER BY e.date, e.created_at`,
    helperId, ...hidden.params,
  );
}

/**
 * PRIV-60 · What `viewerMemberId` sees of the helper's ledger: her entries,
 * which of them are private to her (they name a payment the household may not
 * see), and how many are private to somebody else and left out.
 */
export function helperLedgerFor(
  db: DB, helperId: string, viewerMemberId: string | null,
): { entries: HelperEntry[]; privateIds: Set<string>; notShown: number } {
  const entries = helperEntries(db, helperId, viewerMemberId);
  const household = new Set(helperEntries(db, helperId, null).map((e) => e.id));
  const all = helperEntries(db, helperId).length;
  return {
    entries,
    privateIds: new Set(entries.filter((e) => !household.has(e.id)).map((e) => e.id)),
    notShown: all - entries.length,
  };
}

/** One month's pay falling due, or a part month's by the days worked. */
export interface PayDue {
  date: IsoDate;
  amount: Paise;
  /** ENGINE-P5 · Set for a part month: days worked of the days in its period. */
  days?: { worked: number; of: number };
}

/**
 * The pay days from the start to `asOf` (or the last day), each with the rate
 * in force. A month's work is paid for at its end, on the pay day.
 *
 * ENGINE-P5 (td 06-12) · A part month is paid by the days worked (the owner,
 * 06-12). Pay was whole months only: a start on the 10th with pay on the 7th
 * was paid a full month on 7 February, and the days after the last pay day
 * up to the last day worked were never due at all. Now the first period pays
 * the days from the start to its pay day, and a period cut short by the last
 * day falls due on that day for the days from the pay day before it. A
 * period's length is the days between its two pay days (28 to 31).
 */
export function payDue(helper: Helper, entries: HelperEntry[], asOf: IsoDate): PayDue[] {
  const rates = entries.filter((e) => e.kind === "rate").sort((a, b) => (a.date < b.date ? -1 : 1));
  const rateBefore = (date: IsoDate) => [...rates].reverse().find((r) => r.date < date);
  const ended = helper.ended_on !== null && helper.ended_on <= asOf;
  const until = ended ? helper.ended_on! : asOf;
  const payDayOf = (month: MonthKey): IsoDate => {
    const y = Number(month.slice(0, 4));
    const m = Number(month.slice(5, 7));
    return `${month}-${String(Math.min(helper.pay_day, daysInMonth(y, m))).padStart(2, "0")}`;
  };
  const share = (amount: number, worked: number, of: number) => Math.round((amount * worked) / of) as Paise;
  const out: PayDue[] = [];
  let month = monthOf(helper.started_on);
  // The pay day on or before the start opens the first period.
  if (payDayOf(month) > helper.started_on) month = addMonths(month, -1);
  for (let guard = 0; guard < 1200; guard++) {
    const opens = payDayOf(month);
    const date = payDayOf(addMonths(month, 1));
    const of = daysBetween(opens, date);
    const from = opens < helper.started_on ? helper.started_on : opens;
    if (date > until) {
      // The last day falls inside this period: the days up to it are due on it.
      const worked = ended ? daysBetween(from, until) : 0;
      const rate = worked > 0 ? rateBefore(until) : undefined;
      if (rate) {
        out.push({ date: until, amount: share(rate.amount, worked, of), days: { worked, of } });
      }
      break;
    }
    const rate = rateBefore(date);
    if (rate) {
      const worked = daysBetween(from, date);
      out.push(worked < of
        ? { date, amount: share(rate.amount, worked, of), days: { worked, of } }
        : { date, amount: rate.amount });
    }
    month = addMonths(month, 1);
  }
  return out;
}

export interface HelperBalance {
  payDue: Paise;
  bonus: Paise;
  deductions: Paise;
  paid: Paise;
  advances: Paise;
  recovered: Paise;
  /** Advances not yet kept back from pay. */
  advanceOutstanding: Paise;
  /** Positive: the household owes the helper. Negative: the helper owes the household. */
  balance: Paise;
  currentRate: Paise | null;
}

export function helperBalance(
  db: DB, helper: Helper, asOf: IsoDate = todayIST(), viewerMemberId?: string | null,
): HelperBalance {
  const entries = helperEntries(db, helper.id, viewerMemberId);
  const dated = entries.filter((e) => e.date <= asOf);
  const sum = (kind: EntryKind) => dated.filter((e) => e.kind === kind).reduce((n, e) => n + e.amount, 0);
  const due = payDue(helper, entries, asOf).reduce((n, p) => n + p.amount, 0);
  const bonus = sum("bonus");
  const deductions = sum("deduction");
  const paid = sum("paid");
  const advances = sum("advance");
  const recovered = sum("recovery");
  const rates = entries.filter((e) => e.kind === "rate" && e.date <= asOf);
  return {
    payDue: due as Paise, bonus: bonus as Paise, deductions: deductions as Paise, paid: paid as Paise,
    advances: advances as Paise, recovered: recovered as Paise,
    advanceOutstanding: (advances - recovered) as Paise,
    // A recovery is pay settled by keeping back an advance, so it counts on
    // both sides and drops out: owed is due + bonus − deductions − paid − recovered,
    // the advance still out is advances − recovered, and the balance is their difference.
    balance: (due + bonus - deductions - paid - advances) as Paise,
    currentRate: rates.length ? rates[rates.length - 1]!.amount : null,
  };
}

/**
 * Payments to the helper's payee in the register that are not in this
 * ledger yet, newest first: what "Bring in payments" offers. Only those the
 * viewer can see.
 */
export function unlinkedPayments(
  db: DB, helper: Helper, viewerMemberId: string | null,
): { id: string; date: IsoDate; amount: Paise; account: string }[] {
  if (!helper.payee_id) return [];
  const hidden = hiddenTransactionSql("t", viewerMemberId);
  return queryAll<{ id: string; date: string; amount: number; account: string }>(
    db,
    `SELECT t.id, t.date, -t.amount AS amount, a.name AS account FROM transactions t
       JOIN accounts a ON a.id = t.account_id
      WHERE t.payee_id = ? AND t.amount < 0 AND t.deleted_at IS NULL
        AND t.transfer_pair_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM helper_entries e WHERE e.transaction_id = t.id)
        AND NOT ${hidden.sql}
      ORDER BY t.date DESC LIMIT 24`,
    helper.payee_id, ...hidden.params,
  );
}
