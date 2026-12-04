/**
 * NRI-1 · NRE, NRO and FCNR(B) accounts, and how their interest is taxed.
 *
 * An Indian bank account held by somebody living abroad is one of three kinds
 * under FEMA, and the Income-tax Act treats their interest differently:
 *
 *   - NRE: interest is exempt for an individual who is a person resident
 *     outside India under FEMA (s2(w)), or whom RBI has allowed to keep the
 *     account. Income-tax Act, 2025, Schedule IV, Sl. No. 1
 *     (incometaxindia.gov.in/w/schedule-iv-4); Income-tax Act, 1961,
 *     s10(4)(ii) (/w/section-10-65). The test is FEMA's residence, not the
 *     Act's, so it is the member's own answer on the residence page.
 *   - FCNR(B): interest paid by a scheduled bank on foreign-currency deposits
 *     is exempt for a non-resident or a person not ordinarily resident.
 *     1961 Act s10(15)(iv)(fa) (/w/section-10-65), carried into the 2025 Act
 *     by Schedule IV, Sl. No. 14, "subject to the conditions as specified
 *     therein" (/w/schedule-iv-4).
 *   - NRO: taxable like any other interest. Banks deduct tax at source on it:
 *     for tax year 2026-27, s393(2) Table S. No. 17 ("any other income" of a
 *     non-resident) at 30%, plus surcharge and cess (/w/tds-rates); s195 of
 *     the 1961 Act before. A treaty rate may be lower; that is not modelled.
 *
 * All read 04-12-2026.
 *
 * ## The interest
 *
 * For a savings or current account, a year's interest is the money in whose
 * memo or payee says "interest" — the same reading the deposits use for a
 * passbook's interest line. For a deposit with terms, it is what the terms
 * accrue in the year (to today, for the year in progress). A deposit paying
 * out interest periodically accrues nothing here: the payout lands in another
 * account, which is where to tag it.
 */

import type { DB } from "../db/db.ts";
import { execute, queryAll, queryOne, transact } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import { addDays, fiscalYearRange, nowIST, todayIST, type IsoDate } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { getAccount, listAccounts, type Account } from "./accounts.ts";
import { computedDepositValue, contributionsFor, getDepositTerms } from "./deposits.ts";
import { READS_REGISTER } from "../deposits/accrual.ts";
import type { ResidentStatus, ResidencyProfile } from "./residency.ts";

export const RESIDENCE_TAGS = ["nre", "nro", "fcnr"] as const;
export type ResidenceTag = (typeof RESIDENCE_TAGS)[number];

export const RESIDENCE_TAG_LABELS: Record<ResidenceTag, string> = {
  nre: "NRE (Non-Resident External)",
  nro: "NRO (Non-Resident Ordinary)",
  fcnr: "FCNR(B) (Foreign Currency Non-Resident)",
};

/** The account types an NRE, NRO or FCNR tag belongs on: Indian bank accounts and deposits. */
export const TAGGABLE_SUBTYPES: ReadonlySet<string> = new Set(["savings", "current", "fixed-deposit", "recurring-deposit"]);

export function isResidenceTag(v: unknown): v is ResidenceTag {
  return typeof v === "string" && (RESIDENCE_TAGS as readonly string[]).includes(v);
}

export function residenceTagOf(db: DB, accountId: string): ResidenceTag | null {
  const r = queryOne<{ tag: string }>(db, `SELECT tag FROM account_residence_tags WHERE account_id = ?`, accountId);
  return r && isResidenceTag(r.tag) ? r.tag : null;
}

interface TagRow { account_id: string; tag: string; updated_at: string }

/** Tag an account NRE, NRO or FCNR, or clear it (null). One event, undoable. */
export function setResidenceTag(db: DB, actor: Actor, accountId: string, tag: ResidenceTag | null): void {
  transact(db, () => {
    const account = getAccount(db, accountId);
    if (!account) throw new Missing("That account does not exist.");
    if (tag !== null && !TAGGABLE_SUBTYPES.has(account.subtype)) {
      throw new Refusal("Only a bank account or a deposit can be NRE, NRO or FCNR.");
    }
    const before = queryOne<TagRow>(db, `SELECT * FROM account_residence_tags WHERE account_id = ?`, accountId);
    if ((before?.tag ?? null) === tag) return;
    if (tag === null) {
      execute(db, `DELETE FROM account_residence_tags WHERE account_id = ?`, accountId);
    } else {
      execute(
        db,
        `INSERT INTO account_residence_tags (account_id, tag, updated_at) VALUES (?,?,?)
         ON CONFLICT(account_id) DO UPDATE SET tag = excluded.tag, updated_at = excluded.updated_at`,
        accountId, tag, nowIST(),
      );
    }
    const after = queryOne<TagRow>(db, `SELECT * FROM account_residence_tags WHERE account_id = ?`, accountId);
    const name = account.nickname || account.name;
    appendEvent(db, actor, {
      entity: "account-residence", entityId: accountId, action: "set",
      before: before ?? undefined, after: after ?? undefined,
      summary: tag ? `Marked ${name} as ${tag.toUpperCase()}` : `Marked ${name} as an ordinary resident account`,
    });
  });
}

registerUndoHandler("account-residence", (db, event) => {
  const id = event.entityId!;
  const before = event.before as TagRow | undefined;
  execute(db, `DELETE FROM account_residence_tags WHERE account_id = ?`, id);
  if (before) {
    if (!getAccount(db, id)) throw new Refusal("That account no longer exists.");
    execute(
      db, `INSERT INTO account_residence_tags (account_id, tag, updated_at) VALUES (?,?,?)`,
      before.account_id, before.tag, before.updated_at,
    );
    return `Put back the ${before.tag.toUpperCase()} tag`;
  }
  return "Took the tag off";
}, ["set"]);

export type InterestTreatment = "exempt" | "taxable";

export interface TaggedInterest {
  accountId: string;
  name: string;
  tag: ResidenceTag;
  /** Interest in the year: credited (savings) or accrued (a deposit with terms). */
  interest: Paise;
  /** Whether it is part of the ledger's income (a budget account), which the estimate starts from. */
  inLedgerIncome: boolean;
  /** Taxable too while the member has not said where they live, which never understates the tax. */
  treatment: InterestTreatment;
  /** Why, in a sentence. */
  why: string;
}

/** Money in, in the year, whose memo or payee says interest. */
function creditedInterest(db: DB, accountId: string, from: IsoDate, to: IsoDate): number {
  return queryOne<{ total: number }>(
    db,
    `SELECT COALESCE(SUM(t.amount), 0) AS total FROM transactions t
       LEFT JOIN payees p ON p.id = t.payee_id
      WHERE t.account_id = ? AND t.deleted_at IS NULL AND t.amount > 0
        AND t.transfer_pair_id IS NULL AND t.date BETWEEN ? AND ?
        AND (LOWER(COALESCE(t.memo, '')) LIKE '%interest%' OR LOWER(COALESCE(p.name, '')) LIKE '%interest%')`,
    accountId, from, to,
  )?.total ?? 0;
}

/** What a deposit's terms accrue in the year, net of what was paid in. */
function accruedInterest(db: DB, accountId: string, from: IsoDate, to: IsoDate, today: IsoDate): number {
  const terms = getDepositTerms(db, accountId);
  if (!terms) return 0;
  const end = to < today ? to : today;
  if (end < from) return 0;
  const startValue = computedDepositValue(db, accountId, addDays(from, -1))?.value ?? 0;
  const endValue = computedDepositValue(db, accountId, end)?.value ?? 0;
  const paidIn = READS_REGISTER.has(terms.kind)
    ? contributionsFor(db, accountId, from, end, true)
      .filter((c) => c.date >= terms.startDate)
      .reduce((s, c) => s + c.amount, 0)
    : 0;
  const atStart = from <= terms.startDate ? terms.principal : 0;
  return Math.max(0, endValue - startValue - paidIn - atStart);
}

/**
 * How the Act treats a tagged account's interest for this member and year.
 * `status` null means the member has not given their residence: treated as
 * resident, which never understates the tax.
 */
export function treatmentOf(
  tag: ResidenceTag, status: ResidentStatus | null, profile: ResidencyProfile | null, fy: number,
): { treatment: InterestTreatment; why: string } {
  const act2025 = fy >= 2026;
  if (tag === "nro") {
    return {
      treatment: "taxable",
      why: act2025
        ? "NRO interest is taxable. A bank deducts 30% plus surcharge and cess from a non-resident's (s393(2), Table S. No. 17), unless a treaty rate is claimed."
        : "NRO interest is taxable. A bank deducts tax from a non-resident's under s195.",
    };
  }
  if (tag === "nre") {
    if (profile?.femaOutsideIndia) {
      return {
        treatment: "exempt",
        why: `Exempt: you are a person resident outside India under FEMA (${act2025 ? "Schedule IV, Sl. No. 1" : "s10(4)(ii)"}).`,
      };
    }
    return {
      treatment: "taxable",
      why: profile
        ? "Taxable: NRE interest is exempt only for a person resident outside India under FEMA, and your residence page says you are not. Banks expect an NRE account to be redesignated when you return."
        : "Counted as taxable until you say where you live on the residence page.",
    };
  }
  if (status === "non-resident" || status === "rnor") {
    return {
      treatment: "exempt",
      why: `Exempt for a non-resident or a person not ordinarily resident (${act2025 ? "Schedule IV, Sl. No. 14, carrying s10(15)(iv)(fa) of the 1961 Act" : "s10(15)(iv)(fa)"}).`,
    };
  }
  return {
    treatment: "taxable",
    why: status
      ? "Taxable: FCNR interest is exempt only while you are non-resident or not ordinarily resident."
      : "Counted as taxable until you give your days in India on the residence page.",
  };
}

/**
 * The member's NRE, NRO and FCNR accounts with their interest in the year:
 * the ones they can see and that are theirs or held jointly.
 */
export function taggedInterest(
  db: DB, memberId: string, fy: number,
  residence: { status: ResidentStatus | null; profile: ResidencyProfile | null },
  today: IsoDate = todayIST(),
): TaggedInterest[] {
  const tags = new Map(
    queryAll<{ account_id: string; tag: string }>(db, `SELECT account_id, tag FROM account_residence_tags`)
      .map((r) => [r.account_id, r.tag]),
  );
  if (tags.size === 0) return [];
  const { from, to } = fiscalYearRange(fy);
  return listAccounts(db, { viewerMemberId: memberId, includeClosed: true })
    .filter((a: Account) => tags.has(a.id) && (a.holder_member_id === null || a.holder_member_id === memberId))
    .map((a) => {
      const tag = tags.get(a.id) as ResidenceTag;
      const interest = a.kind === "tracking"
        ? accruedInterest(db, a.id, from, to, today)
        : creditedInterest(db, a.id, from, to < today ? to : today);
      const t = treatmentOf(tag, residence.status, residence.profile, fy);
      return {
        accountId: a.id, name: a.nickname || a.name, tag, interest: interest as Paise,
        inLedgerIncome: a.kind === "budget", ...t,
      };
    });
}
