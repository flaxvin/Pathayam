/**
 * FAMILY-1 · The family handbook: everything the household holds, who holds
 * it, who is nominated, where its papers are and whom to call.
 *
 * Families who lose the person who kept the money cannot find it, and a
 * missing or outdated nominee is the most common reason money is hard to
 * claim (docs/archive and the forum notes behind the proposal). This module
 * gathers what the app already knows into one list, flags what has no
 * nominee, and is printed from /handbook as an "If I'm not around" document.
 *
 * Privacy is the accounts rule, unchanged: the handbook lists what its reader
 * can see today. A private account, holding or policy is in its holder's
 * handbook and nobody else's, and is not counted into any total another
 * member is shown.
 */

import type { DB } from "../db/db.ts";
import { queryOne, queryAll, transact, execute } from "../db/db.ts";
import { appendEvent, type Actor } from "../core/events.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { nowIST, todayIST, type IsoDate } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";
import { listAccounts, SUBTYPE_LABELS, getAccount, type Account } from "./accounts.ts";
import { ASSET_LABELS, listHoldings, viewHolding, type AssetSubtype } from "./assets.ts";
import { listPolicies, canSeePolicy, KIND_LABELS, type Policy } from "./insurance.ts";
import { netWorthStatement } from "./networth.ts";
import { getDepositTerms } from "./deposits.ts";
import { handbookText, HANDBOOK_TABLES, type HandbookEntity } from "./handbook-fields.ts";

export { handbookText } from "./handbook-fields.ts";

export type HandbookSectionId = "banks" | "deposits" | "investments" | "property" | "insurance" | "owed";

export const HANDBOOK_SECTIONS: { id: HandbookSectionId; title: string }[] = [
  { id: "banks", title: "Bank accounts and cash" },
  { id: "deposits", title: "Deposits and savings schemes" },
  { id: "investments", title: "Investments" },
  { id: "property", title: "Property and other assets" },
  { id: "insurance", title: "Insurance" },
  { id: "owed", title: "Loans, cards and what is owed" },
];

export interface HandbookHolding {
  id: string;
  name: string;
  value: Paise;
  /** Its own nominee, when the folio was nominated differently. */
  nominee: string | null;
  papersKept: string | null;
  /** The nominee that applies: its own, or the account's. */
  effectiveNominee: string | null;
}

export interface HandbookEntry {
  /** Which kind of row this is, and so which form edits it. */
  entity: "account" | "insurance-policy";
  id: string;
  section: HandbookSectionId;
  name: string;
  kind: string;
  institution: string | null;
  /** The last four characters of the number, when known: never the whole of it. */
  last4: string | null;
  holderName: string;
  holderMemberId: string | null;
  private: boolean;
  nominee: string | null;
  papersKept: string | null;
  contact: string | null;
  /** What it is worth today (an asset), or owes (a liability, negative), or covers (a policy's sum assured). */
  value: Paise | null;
  valueLabel: "worth" | "owes" | "cover";
  /** A nominee is how this money reaches the family, and none is recorded. */
  needsNominee: boolean;
  holdings: HandbookHolding[];
  /** Where to edit it in the app. */
  href: string;
}

export interface Handbook {
  asOf: IsoDate;
  sections: { id: HandbookSectionId; title: string; entries: HandbookEntry[] }[];
  /** Entries (and holdings whose account has none) with no nominee where one matters. */
  missingNominees: number;
  /** Entries with nowhere recorded for their papers. */
  missingPapers: number;
  notes: { memberId: string; memberName: string; text: string }[];
  entryCount: number;
}

/** Subtypes where a nominee is how the money reaches the family. */
const NOMINATED_SUBTYPES = new Set([
  "savings", "current", "fixed-deposit", "recurring-deposit", "investment", "retirement", "commodity",
]);
/** Policies that pay out on a death, so a nominee matters. */
const NOMINATED_POLICIES = new Set(["term-life", "life"]);

function sectionFor(db: DB, a: Account): HandbookSectionId {
  if (["loan", "emi", "credit-card", "charge-card", "liability", "family-loan"].includes(a.subtype)) return "owed";
  if (["fixed-deposit", "recurring-deposit"].includes(a.subtype) || getDepositTerms(db, a.id)) return "deposits";
  if (["investment", "retirement", "commodity"].includes(a.subtype)) return "investments";
  if (["physical", "asset"].includes(a.subtype)) return "property";
  return "banks";
}

function kindLabel(a: Account): string {
  return SUBTYPE_LABELS[a.subtype] ?? ASSET_LABELS[a.subtype as AssetSubtype] ?? a.subtype;
}

function hrefFor(db: DB, a: Account): string {
  if (a.subtype === "loan" || a.subtype === "emi") {
    const loan = queryOne<{ id: string }>(db, `SELECT id FROM loans WHERE account_id = ?`, a.id);
    if (loan) return `/loans/${loan.id}`;
  }
  if (a.subtype === "family-loan") {
    const f = queryOne<{ id: string }>(db, `SELECT id FROM family_loans WHERE account_id = ?`, a.id);
    if (f) return `/family/${f.id}`;
  }
  return `/handbook/account/${a.id}`;
}

const memberNames = (db: DB): Map<string, string> =>
  new Map(queryAll<{ id: string; name: string }>(db, `SELECT id, name FROM members`).map((m) => [m.id, m.name]));

/**
 * The handbook as `viewerMemberId` may read it. Null is nobody in particular:
 * the household's shared things only.
 */
export function buildHandbook(db: DB, viewerMemberId: string | null, asOf: IsoDate = todayIST()): Handbook {
  const names = memberNames(db);
  const holderName = (id: string | null) => (id ? names.get(id) ?? "A former member" : "Joint (household)");

  // What each account is worth, from the same statement the net worth screen shows.
  const statement = netWorthStatement(db, asOf, "INR", { viewerMemberId });
  const worth = new Map<string, number>();
  for (const g of statement.assetGroups) {
    for (const l of g.lines) if (l.accountId) worth.set(l.accountId, (worth.get(l.accountId) ?? 0) + l.value);
  }
  for (const g of statement.liabilityGroups) {
    for (const l of g.lines) if (l.accountId) worth.set(l.accountId, (worth.get(l.accountId) ?? 0) - l.value);
  }

  const entries: HandbookEntry[] = [];
  for (const a of listAccounts(db, { viewerMemberId })) {
    const section = sectionFor(db, a);
    const holdings: HandbookHolding[] = listHoldings(db, a.id).map((h) => {
      const view = viewHolding(db, h.id, asOf);
      const own = (h as { nominee?: string | null }).nominee ?? null;
      return {
        id: h.id,
        name: view?.instrument.name ?? "Holding",
        value: (view?.marketValue ?? 0) as Paise,
        nominee: own,
        papersKept: (h as { papers_kept?: string | null }).papers_kept ?? null,
        effectiveNominee: own ?? a.nominee ?? null,
      };
    });
    const value = worth.has(a.id) ? worth.get(a.id)! : null;
    entries.push({
      entity: "account",
      id: a.id,
      section,
      name: a.nickname || a.name,
      kind: kindLabel(a),
      institution: a.institution,
      last4: a.last4,
      holderName: holderName(a.holder_member_id),
      holderMemberId: a.holder_member_id,
      private: a.visibility === "private",
      nominee: a.nominee ?? null,
      papersKept: a.papers_kept ?? null,
      contact: a.contact ?? null,
      value: value as Paise | null,
      valueLabel: section === "owed" && (value ?? 0) < 0 ? "owes" : "worth",
      needsNominee: NOMINATED_SUBTYPES.has(a.subtype)
        && !a.nominee
        && (holdings.length === 0 || holdings.some((h) => !h.effectiveNominee)),
      holdings,
      href: hrefFor(db, a),
    });
  }

  const policies = listPolicies(db, { viewerMemberId }).filter((p) => p.status === "active");
  for (const p of policies) entries.push(policyEntry(p, holderName));

  const sections = HANDBOOK_SECTIONS.map((s) => ({
    ...s,
    entries: entries.filter((e) => e.section === s.id),
  }));

  return {
    asOf,
    sections,
    missingNominees: entries.filter((e) => e.needsNominee).length,
    missingPapers: entries.filter((e) => !e.papersKept && e.section !== "owed").length,
    notes: handbookNotes(db),
    entryCount: entries.length,
  };
}

function policyEntry(p: Policy, holderName: (id: string | null) => string): HandbookEntry {
  return {
    entity: "insurance-policy",
    id: p.id,
    section: "insurance",
    name: `${p.insurer} ${KIND_LABELS[p.kind].toLowerCase()}`,
    kind: `${KIND_LABELS[p.kind]} insurance${p.covered ? `, covers ${p.covered}` : ""}`,
    institution: p.insurer,
    last4: p.policy_last4,
    holderName: holderName(p.holder_member_id),
    holderMemberId: p.holder_member_id,
    private: p.visibility === "private",
    nominee: p.nominee,
    papersKept: p.papers_kept ?? null,
    contact: p.contact ?? null,
    value: p.sum_assured,
    valueLabel: "cover",
    needsNominee: NOMINATED_POLICIES.has(p.kind) && !p.nominee,
    holdings: [],
    href: `/insurance/${p.id}`,
  };
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

export interface HandbookDetails {
  nominee?: string | null;
  papersKept?: string | null;
  contact?: string | null;
}

/** May this member see (and so edit the handbook details of) this row? */
export function canSeeHandbookRow(db: DB, entity: HandbookEntity, id: string, viewerMemberId: string | null): boolean {
  if (entity === "insurance-policy") return canSeePolicy(db, id, viewerMemberId);
  const accountId = entity === "account"
    ? id
    : queryOne<{ account_id: string }>(db, `SELECT account_id FROM holdings WHERE id = ?`, id)?.account_id;
  const a = accountId ? getAccount(db, accountId) : null;
  return !!a && (a.visibility === "household" || a.holder_member_id === viewerMemberId);
}

/**
 * Sets the nominee, where the papers are and whom to contact on one account,
 * holding or policy. A field left undefined is left as it is; an empty one is
 * cleared. Logged under the row's own kind, so Activity shows it only to the
 * people who can see the row, and undo puts back what was there.
 */
export function setHandbookDetails(
  db: DB, actor: Actor, entity: HandbookEntity, id: string, details: HandbookDetails,
): void {
  const spec = HANDBOOK_TABLES[entity];
  if (!spec) throw new Refusal("That cannot carry a nominee.");
  transact(db, () => {
    const extra = entity === "insurance-policy" ? " AND deleted_at IS NULL" : "";
    const row = queryOne<Record<string, string | null>>(
      db, `SELECT ${spec.columns.join(", ")} FROM ${spec.table} WHERE id = ?${extra}`, id,
    );
    if (!row) throw new Missing("That is not in the household any more.");
    const next: Record<string, string | null> = {};
    if (details.nominee !== undefined) next.nominee = handbookText(details.nominee, "nominee");
    if (details.papersKept !== undefined) next.papers_kept = handbookText(details.papersKept, "papers");
    if (details.contact !== undefined && (spec.columns as readonly string[]).includes("contact")) {
      next.contact = handbookText(details.contact, "contact");
    }
    const changed = Object.keys(next).filter((k) => next[k] !== row[k]);
    if (changed.length === 0) return;
    execute(
      db,
      `UPDATE ${spec.table} SET ${changed.map((c) => `${c} = ?`).join(", ")}${entity === "insurance-policy" ? ", updated_at = ?" : ""} WHERE id = ?`,
      ...changed.map((c) => next[c]!),
      ...(entity === "insurance-policy" ? [nowIST()] : []),
      id,
    );
    const before: Record<string, string | null> = {};
    const after: Record<string, string | null> = {};
    for (const c of changed) { before[c] = row[c] ?? null; after[c] = next[c]!; }
    appendEvent(db, actor, {
      entity, entityId: id, action: "handbook", before, after,
      // The summary names no nominee: Activity is read by the whole household.
      summary: changed.includes("nominee")
        ? (next.nominee ? "Recorded a nominee in the family handbook" : "Cleared a nominee in the family handbook")
        : "Updated the family handbook",
    });
  });
}

// ---------------------------------------------------------------------------
// A member's own note to the family
// ---------------------------------------------------------------------------

export const HANDBOOK_NOTE_MAX = 4000;
const noteKey = (memberId: string) => `handbook.note.${memberId}`;

/** Each current member's note, for the whole household: they wrote it to be read. */
export function handbookNotes(db: DB): { memberId: string; memberName: string; text: string }[] {
  return queryAll<{ id: string; name: string; value: string }>(
    db,
    `SELECT m.id, m.name, s.value FROM members m JOIN settings_kv s ON s.key = 'handbook.note.' || m.id
      WHERE m.removed_at IS NULL ORDER BY m.name`,
  ).map((r) => ({ memberId: r.id, memberName: r.name, text: r.value }));
}

export function handbookNote(db: DB, memberId: string): string {
  return queryOne<{ value: string }>(db, `SELECT value FROM settings_kv WHERE key = ?`, noteKey(memberId))?.value ?? "";
}

/** A member writes only their own note. Empty removes it. */
export function setHandbookNote(db: DB, actor: Actor, memberId: string, text: string): void {
  const t = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (t.length > HANDBOOK_NOTE_MAX) {
    throw new Refusal(`The note can be at most ${HANDBOOK_NOTE_MAX} characters.`);
  }
  transact(db, () => {
    if (t) {
      execute(
        db,
        `INSERT INTO settings_kv (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        noteKey(memberId), t, nowIST(),
      );
    } else {
      execute(db, `DELETE FROM settings_kv WHERE key = ?`, noteKey(memberId));
    }
    appendEvent(db, actor, {
      entity: "settings", entityId: null, action: "handbook-note",
      summary: t ? "Updated their note in the family handbook" : "Removed their note from the family handbook",
    });
  });
}
