/**
 * LEDGERS-1 · The gift register: what was given and received at weddings,
 * housewarmings and other functions, so a return gift can be matched.
 *
 * Families keep this as a notebook (moi, shagun, mothavaru): who came, what
 * they gave, and, years later, what to give back at their child's wedding. A
 * gift is a person (and the family it came from, which is how people look it
 * up), an occasion, a day, and an amount, an item, or both: a gold coin is an
 * item, ₹1,001 in an envelope an amount. A cash gift can point at the
 * transaction it arrived or left in, so the register and the bank agree.
 *
 * The summary groups by family, or by person when no family is given, with
 * what went each way and the latest of each, which is the question at the next
 * invitation.
 *
 * Privacy is the policy register's rule (member-scope.ts): a gift is the
 * household's, or one member's alone.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import { nowIST, isIsoDate, type IsoDate } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";

export type GiftDirection = "given" | "received";

export interface Gift {
  id: string;
  direction: GiftDirection;
  person: string;
  family: string | null;
  occasion: string | null;
  date: IsoDate;
  amount: Paise | null;
  item: string | null;
  transaction_id: string | null;
  holder_member_id: string | null;
  visibility: "household" | "private";
  note: string | null;
  created_at: string;
  created_by: string | null;
  deleted_at: string | null;
}

export interface GiftInput {
  direction: string;
  person: string;
  family?: string | null;
  occasion?: string | null;
  date: IsoDate;
  amount?: Paise | null;
  item?: string | null;
  transactionId?: string | null;
  holderMemberId?: string | null;
  visibility?: "household" | "private";
  note?: string | null;
}

const text = (v: string | null | undefined): string | null => {
  const t = String(v ?? "").trim().replace(/\s+/g, " ");
  return t ? t : null;
};

function checked(db: DB, input: GiftInput) {
  if (input.direction !== "given" && input.direction !== "received") throw new Refusal("Say whether it was given or received.");
  const person = text(input.person);
  if (!person) throw new Refusal("Say who it was from or for.");
  if (!isIsoDate(input.date)) throw new Refusal("Enter the date of the function.");
  const amount = input.amount ?? null;
  if (amount !== null && (!Number.isSafeInteger(amount) || amount <= 0)) throw new Refusal("The amount is above zero, or left blank for an item.");
  const item = text(input.item);
  if (amount === null && !item) throw new Refusal("Enter an amount, or what the gift was, or both.");
  const transactionId = input.transactionId ?? null;
  if (transactionId) {
    const t = queryOne<{ amount: number }>(db, `SELECT amount FROM transactions WHERE id = ? AND deleted_at IS NULL`, transactionId);
    if (!t) throw new Missing("That transaction does not exist.");
    if (input.direction === "given" ? t.amount >= 0 : t.amount <= 0) {
      throw new Refusal(input.direction === "given"
        ? "A gift given links to money going out, not coming in."
        : "A gift received links to money coming in, not going out.");
    }
  }
  const holder = input.holderMemberId ?? null;
  const visibility = input.visibility ?? "household";
  if (visibility === "private" && !holder) throw new Refusal("A private entry needs somebody it is private to.");
  return {
    direction: input.direction as GiftDirection, person, family: text(input.family), occasion: text(input.occasion),
    date: input.date, amount, item, transactionId, holder, visibility, note: text(input.note),
  };
}

function snapshot(db: DB, id: string): Gift {
  return queryOne<Gift>(db, `SELECT * FROM gifts WHERE id = ?`, id)!;
}

export function getGift(db: DB, id: string): Gift | null {
  return queryOne<Gift>(db, `SELECT * FROM gifts WHERE id = ? AND deleted_at IS NULL`, id);
}

const VISIBLE = `(g.visibility <> 'private' OR g.holder_member_id IS ?)`;

export function listGifts(
  db: DB, opts: { viewerMemberId?: string | null; search?: string | null } = {},
): Gift[] {
  const where = ["g.deleted_at IS NULL"];
  const params: (string | null)[] = [];
  if (opts.viewerMemberId !== undefined) {
    where.push(VISIBLE);
    params.push(opts.viewerMemberId);
  }
  const q = text(opts.search);
  if (q) {
    where.push(`(lower(g.person) LIKE ? OR lower(COALESCE(g.family,'')) LIKE ? OR lower(COALESCE(g.occasion,'')) LIKE ?)`);
    const like = `%${q.toLowerCase().replace(/[%_]/g, "")}%`;
    params.push(like, like, like);
  }
  return queryAll<Gift>(db, `SELECT g.* FROM gifts g WHERE ${where.join(" AND ")} ORDER BY g.date DESC, g.created_at DESC`, ...params);
}

export function canSeeGift(db: DB, id: string, viewerMemberId: string | null): boolean {
  return queryOne(db, `SELECT 1 FROM gifts g WHERE g.id = ? AND g.deleted_at IS NULL AND ${VISIBLE}`, id, viewerMemberId) !== null;
}

function describe(g: { direction: GiftDirection; person: string; amount: number | null; item: string | null }): string {
  const what = [g.amount !== null ? formatPaise(g.amount) : null, g.item].filter(Boolean).join(" and ");
  return g.direction === "given" ? `Gave ${g.person} ${what}` : `Received ${what} from ${g.person}`;
}

export function createGift(db: DB, actor: Actor, input: GiftInput): Gift {
  const v = checked(db, input);
  return transact(db, () => {
    const id = newId();
    execute(
      db,
      `INSERT INTO gifts (id, direction, person, family, occasion, date, amount, item, transaction_id,
         holder_member_id, visibility, note, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, v.direction, v.person, v.family, v.occasion, v.date, v.amount, v.item, v.transactionId,
      v.holder, v.visibility, v.note, nowIST(), actor.memberId,
    );
    const after = snapshot(db, id);
    appendEvent(db, actor, { entity: "gift", entityId: id, action: "create", after, summary: describe(after) });
    return after;
  });
}

export function updateGift(db: DB, actor: Actor, id: string, input: GiftInput): Gift {
  const v = checked(db, input);
  return transact(db, () => {
    const before = getGift(db, id);
    if (!before) throw new Missing("That gift is not in the register.");
    execute(
      db,
      `UPDATE gifts SET direction = ?, person = ?, family = ?, occasion = ?, date = ?, amount = ?, item = ?,
         transaction_id = ?, holder_member_id = ?, visibility = ?, note = ? WHERE id = ?`,
      v.direction, v.person, v.family, v.occasion, v.date, v.amount, v.item, v.transactionId,
      v.holder, v.visibility, v.note, id,
    );
    const after = snapshot(db, id);
    appendEvent(db, actor, { entity: "gift", entityId: id, action: "update", before, after, summary: `Changed: ${describe(after)}` });
    return after;
  });
}

export function deleteGift(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = getGift(db, id);
    if (!before) throw new Missing("That gift is not in the register.");
    execute(db, `UPDATE gifts SET deleted_at = ? WHERE id = ?`, nowIST(), id);
    appendEvent(db, actor, { entity: "gift", entityId: id, action: "delete", before, after: snapshot(db, id), summary: `Deleted: ${describe(before)}` });
  });
}

registerUndoHandler("gift", (db, event) => {
  const id = event.entityId!;
  if (event.action === "create") {
    execute(db, `UPDATE gifts SET deleted_at = ? WHERE id = ?`, nowIST(), id);
    return "Removed the gift that was added";
  }
  const b = event.before as Gift;
  execute(
    db,
    `UPDATE gifts SET direction = ?, person = ?, family = ?, occasion = ?, date = ?, amount = ?, item = ?,
       transaction_id = ?, holder_member_id = ?, visibility = ?, note = ?, deleted_at = ? WHERE id = ?`,
    b.direction, b.person, b.family, b.occasion, b.date, b.amount, b.item, b.transaction_id,
    b.holder_member_id, b.visibility, b.note, b.deleted_at, id,
  );
  return "Put the gift back as it was";
}, ["create", "update", "delete"]);

export interface GiftParty {
  /** The family, or the person when no family was given. */
  name: string;
  people: string[];
  given: Paise;
  received: Paise;
  givenItems: string[];
  receivedItems: string[];
  lastGiven: Gift | null;
  lastReceived: Gift | null;
  count: number;
}

/**
 * Per family (or person): what went each way. Grouped ignoring case and
 * spacing, so "Menon family" and "menon  family" are one; shown as first written.
 */
export function giftSummary(gifts: Gift[]): GiftParty[] {
  const parties = new Map<string, GiftParty>();
  for (const g of [...gifts].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const name = g.family ?? g.person;
    const key = name.toLowerCase().replace(/\s+/g, " ");
    const p = parties.get(key) ?? {
      name, people: [], given: 0 as Paise, received: 0 as Paise, givenItems: [], receivedItems: [],
      lastGiven: null, lastReceived: null, count: 0,
    };
    if (!p.people.some((x) => x.toLowerCase() === g.person.toLowerCase())) p.people.push(g.person);
    p.count += 1;
    if (g.direction === "given") {
      p.given = (p.given + (g.amount ?? 0)) as Paise;
      if (g.item) p.givenItems.push(g.item);
      p.lastGiven = g;
    } else {
      p.received = (p.received + (g.amount ?? 0)) as Paise;
      if (g.item) p.receivedItems.push(g.item);
      p.lastReceived = g;
    }
    parties.set(key, p);
  }
  return [...parties.values()].sort((a, b) => a.name.localeCompare(b.name));
}
