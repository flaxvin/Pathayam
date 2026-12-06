/**
 * EPF-2 · One EPF across several employers, the tax on PF interest over the
 * limit, and a place for EPFO's withdrawal rules once they change.
 *
 * ## Member IDs
 *
 * EPFO gives each employment its own member ID, all under one UAN. An old
 * employer's member ID keeps its balance until it is transferred, and a
 * second UAN (issued when a new employer did not use the old one) keeps its
 * own until the two are merged. Both are easy to lose track of. An EPF account
 * here can list its member IDs: employer, dates, transferred or not, and the
 * passbook's employee, employer and pension (EPS) figures when somebody has
 * them. This module only lists and flags; it moves no money and merges nothing.
 *
 * The UAN is checked as 12 digits, which is how EPFO writes it; a member ID is
 * kept as typed, upper-cased, because its layout (region, office, establishment,
 * member number) varies.
 *
 * ## Interest on contributions over the limit
 *
 * Interest on the part of a person's own contributions above ₹2,50,000 in a
 * year, or ₹5,00,000 where the employer contributes nothing, made on or after
 * 01-04-2021, is not exempt. Income-tax Act, 2025, Schedule II, Sl. No. 4,
 * column C, (a)(ii)(A) and (B) (incometaxindia.gov.in/w/schedule-ii-9); worked
 * out on a separate "taxable contribution account" by Rule 277 of the
 * Income-tax Rules, 2026 (/w/rule-277-1), as Rule 9D did under the 1961 Act
 * (/w/rule-9d). All read 04-12-2026.
 *
 * The register of an EPF here can hold the member's own contributions or the
 * whole monthly credit, employer's share included; only the member knows which.
 * So the estimate is made only when they say the register is their own share
 * (employee share and VPF). It runs the deposit's own arithmetic on the excess
 * alone: each year's contributions past the threshold, in date order, earning
 * the EPF's rate, so the interest in the year is what the taxable account
 * earned. Withdrawals are not taken from it, and contributions before the
 * terms' start date are not seen; the screen says so.
 *
 * ## Withdrawal rules: not in force
 *
 * EPFO's Central Board of Trustees approved, on 19-11-2026, a smaller balance
 * kept back after a partial withdrawal (10% in place of 25%), a 2-month wait
 * for final settlement in place of 12, and a systematic withdrawal plan for
 * retiring members. These need an amendment to the Employees' Provident Funds Scheme, 2026
 * (G.S.R. 525(E), 29-06-2026, which replaced the 1952 Scheme) to be notified. As of
 * 04-12-2026 it had not been: EPFO's circulars page lists nothing after
 * January 2026, and coverage dated 24-11-2026 says "none of the changes is in
 * force yet". `EPF_WITHDRAWAL_PROPOSAL` holds the reported figures with
 * `notifiedOn` null, and nothing reads them to show a figure until it is set
 * from the notification itself.
 */

import type { DB } from "../db/db.ts";
import { execute, newId, queryAll, queryOne, transact } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import { addDays, fiscalYearOf, fiscalYearRange, isIsoDate, nowIST, todayIST, type IsoDate } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { getAccount, listAccounts } from "./accounts.ts";
import { contributionsFor, getDepositTerms } from "./deposits.ts";
import { depositValueOn, type Contribution, type DepositTerms } from "../deposits/accrual.ts";

// ---------------------------------------------------------------------------
// Withdrawal rules: a dated hook, not a fact
// ---------------------------------------------------------------------------

export interface WithdrawalProposal {
  /** When the board decided, and which meeting. */
  decidedOn: IsoDate;
  body: string;
  /** As reported, not as notified. */
  retainedShareBp: number;
  finalSettlementWaitMonths: number;
  systematicWithdrawal: string;
  /** The date the amended scheme was notified, from the notification itself. Null: not in force. */
  notifiedOn: IsoDate | null;
  /** When somebody last looked for the notification. */
  checkedOn: IsoDate;
  sources: string[];
}

export const EPF_WITHDRAWAL_PROPOSAL: WithdrawalProposal = {
  decidedOn: "2026-11-19",
  body: "EPFO Central Board of Trustees, 240th meeting",
  retainedShareBp: 1000,
  finalSettlementWaitMonths: 2,
  systematicWithdrawal: "monthly, quarterly or half-yearly instalments for retiring members (reported as over 55)",
  notifiedOn: null,
  checkedOn: "2026-12-04",
  sources: [
    "https://www.epfindia.gov.in/site_en/circulars.php (nothing after January 2026, read 04-12-2026)",
    "https://www.legal500.com/intelligence/india/employment-and-hr/epfos-240th-board-meeting-what-the-new-pf-withdrawal-rules-mean-for-employers-and-exempted-pf-trusts (24-11-2026: not in force)",
    "https://calcguru.in/tax-updates/epfo-cbt-240th-meeting-pf-minimum-balance-10-percent-swp/ (to be notified after the Ministry's approval)",
  ],
};

/** Whether the proposal is in force on `on`. False until `notifiedOn` is set. */
export function withdrawalRulesInForce(on: IsoDate = todayIST(), p: WithdrawalProposal = EPF_WITHDRAWAL_PROPOSAL): boolean {
  return p.notifiedOn !== null && on >= p.notifiedOn;
}

// ---------------------------------------------------------------------------
// Member IDs
// ---------------------------------------------------------------------------

export interface EpfMemberId {
  id: string;
  accountId: string;
  uan: string | null;
  memberId: string;
  employer: string | null;
  joinedOn: IsoDate | null;
  leftOn: IsoDate | null;
  transferred: boolean;
  employeeShare: Paise | null;
  employerShare: Paise | null;
  pensionShare: Paise | null;
  sharesAsOf: IsoDate | null;
}

interface MemberIdRow {
  id: string; account_id: string; uan: string | null; member_id: string; employer: string | null;
  joined_on: string | null; left_on: string | null; transferred: number;
  employee_share: number | null; employer_share: number | null; pension_share: number | null;
  shares_as_of: string | null; created_at: string; created_by: string | null;
}

function hydrate(r: MemberIdRow): EpfMemberId {
  return {
    id: r.id, accountId: r.account_id, uan: r.uan, memberId: r.member_id, employer: r.employer,
    joinedOn: r.joined_on, leftOn: r.left_on, transferred: r.transferred === 1,
    employeeShare: r.employee_share as Paise | null, employerShare: r.employer_share as Paise | null,
    pensionShare: r.pension_share as Paise | null, sharesAsOf: r.shares_as_of,
  };
}

/** Whether the account is an EPF: deposit terms of kind 'epf'. */
export function isEpfAccount(db: DB, accountId: string): boolean {
  return getDepositTerms(db, accountId)?.kind === "epf";
}

export function listEpfMemberIds(db: DB, accountId: string): EpfMemberId[] {
  return queryAll<MemberIdRow>(
    db,
    `SELECT * FROM epf_member_ids WHERE account_id = ? ORDER BY COALESCE(joined_on, '9999'), created_at`,
    accountId,
  ).map(hydrate);
}

export interface EpfMemberIdInput {
  uan?: string | null;
  memberId: string;
  employer?: string | null;
  joinedOn?: string | null;
  leftOn?: string | null;
  transferred?: boolean;
  employeeShare?: Paise | null;
  employerShare?: Paise | null;
  pensionShare?: Paise | null;
  sharesAsOf?: string | null;
}

function cleanUan(uan: string | null | undefined): string | null {
  const v = (uan ?? "").replace(/\s+/g, "");
  if (!v) return null;
  if (!/^\d{12}$/.test(v)) throw new Refusal("A UAN is 12 digits. Check it against your passbook or leave it blank.");
  return v;
}

function cleanMemberId(id: string): string {
  const v = id.replace(/[\s/]+/g, "").toUpperCase();
  if (!/^[A-Z0-9]{5,30}$/.test(v)) {
    throw new Refusal("Give the member ID as it is on the passbook: letters and digits, like MHBAN00123450000012345.");
  }
  return v;
}

/** Add a member ID to an EPF account. One event, undoable. */
export function addEpfMemberId(db: DB, actor: Actor, accountId: string, input: EpfMemberIdInput): EpfMemberId {
  const memberId = cleanMemberId(input.memberId);
  const uan = cleanUan(input.uan);
  for (const [d, what] of [[input.joinedOn, "joining"], [input.leftOn, "leaving"], [input.sharesAsOf, "passbook"]] as const) {
    if (d && !isIsoDate(d)) throw new Refusal(`Give the ${what} date as a date.`);
  }
  if (input.joinedOn && input.leftOn && input.leftOn < input.joinedOn) {
    throw new Refusal("The leaving date is before the joining date.");
  }
  const anyShare = [input.employeeShare, input.employerShare, input.pensionShare].some((v) => v !== null && v !== undefined);
  if (anyShare && !input.sharesAsOf) throw new Refusal("Give the date of the passbook the shares are from.");
  return transact(db, () => {
    const account = getAccount(db, accountId);
    if (!account) throw new Missing("That account does not exist.");
    if (!isEpfAccount(db, accountId)) throw new Refusal(`${account.name} is not an EPF. Set its deposit terms to EPF first.`);
    if (queryOne(db, `SELECT 1 FROM epf_member_ids WHERE account_id = ? AND member_id = ?`, accountId, memberId)) {
      throw new Refusal(`${memberId} is already on ${account.name}.`);
    }
    const id = newId();
    execute(
      db,
      `INSERT INTO epf_member_ids
         (id, account_id, uan, member_id, employer, joined_on, left_on, transferred,
          employee_share, employer_share, pension_share, shares_as_of, created_at, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, accountId, uan, memberId, input.employer?.trim() || null, input.joinedOn || null, input.leftOn || null,
      input.transferred ? 1 : 0, input.employeeShare ?? null, input.employerShare ?? null,
      input.pensionShare ?? null, anyShare ? input.sharesAsOf! : null, nowIST(), actor.memberId,
    );
    const after = queryOne<MemberIdRow>(db, `SELECT * FROM epf_member_ids WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "epf-member-id", entityId: id, action: "add", after,
      summary: `Added member ID ${memberId}${after.employer ? ` (${after.employer})` : ""} to ${account.name}`,
    });
    return hydrate(after);
  });
}

/** Mark a member ID's balance as transferred on, or not. */
export function setEpfMemberIdTransferred(db: DB, actor: Actor, id: string, transferred: boolean): EpfMemberId {
  return transact(db, () => {
    const before = queryOne<MemberIdRow>(db, `SELECT * FROM epf_member_ids WHERE id = ?`, id);
    if (!before) throw new Missing("That member ID is not on this account.");
    execute(db, `UPDATE epf_member_ids SET transferred = ? WHERE id = ?`, transferred ? 1 : 0, id);
    const after = queryOne<MemberIdRow>(db, `SELECT * FROM epf_member_ids WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "epf-member-id", entityId: id, action: "update", before, after,
      summary: `Marked ${before.member_id} as ${transferred ? "transferred" : "not yet transferred"}`,
    });
    return hydrate(after);
  });
}

export function removeEpfMemberId(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = queryOne<MemberIdRow>(db, `SELECT * FROM epf_member_ids WHERE id = ?`, id);
    if (!before) throw new Missing("That member ID is not on this account.");
    execute(db, `DELETE FROM epf_member_ids WHERE id = ?`, id);
    appendEvent(db, actor, {
      entity: "epf-member-id", entityId: id, action: "remove", before,
      summary: `Removed member ID ${before.member_id}`,
    });
  });
}

function insertRow(db: DB, r: MemberIdRow): void {
  execute(db, `DELETE FROM epf_member_ids WHERE id = ?`, r.id);
  execute(
    db,
    `INSERT INTO epf_member_ids
       (id, account_id, uan, member_id, employer, joined_on, left_on, transferred,
        employee_share, employer_share, pension_share, shares_as_of, created_at, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    r.id, r.account_id, r.uan, r.member_id, r.employer, r.joined_on, r.left_on, r.transferred,
    r.employee_share, r.employer_share, r.pension_share, r.shares_as_of, r.created_at, r.created_by,
  );
}

registerUndoHandler("epf-member-id", (db, event) => {
  const before = event.before as MemberIdRow | undefined;
  if (before) {
    if (!getAccount(db, before.account_id)) throw new Refusal("That account no longer exists.");
    insertRow(db, before);
    return event.action === "remove" ? `Put back member ID ${before.member_id}` : "Put the member ID back as it was";
  }
  execute(db, `DELETE FROM epf_member_ids WHERE id = ?`, event.entityId!);
  return "Removed the member ID that was added";
}, ["add", "update", "remove"]);

// ---------------------------------------------------------------------------
// What needs doing: an old member ID not moved on, two UANs
// ---------------------------------------------------------------------------

export interface EpfFlag {
  accountId: string;
  kind: "not-transferred" | "several-uans";
  message: string;
}

/**
 * For one EPF account: member IDs of past employers not yet transferred, and
 * more than one UAN among its own member IDs.
 */
export function epfAccountFlags(db: DB, accountId: string): EpfFlag[] {
  const ids = listEpfMemberIds(db, accountId);
  const flags: EpfFlag[] = [];
  const open = ids.filter((m) => m.leftOn !== null && !m.transferred);
  for (const m of open) {
    flags.push({
      accountId, kind: "not-transferred",
      message: `${m.memberId}${m.employer ? ` (${m.employer})` : ""} has not been transferred. Its balance stays there until you claim a transfer to your current member ID.`,
    });
  }
  const uans = [...new Set(ids.map((m) => m.uan).filter((u): u is string => u !== null))];
  if (uans.length > 1) {
    flags.push({
      accountId, kind: "several-uans",
      message: `These member IDs are under ${uans.length} UANs (${uans.join(", ")}). One person should have one UAN: ask EPFO to merge them.`,
    });
  }
  return flags;
}

/**
 * Across a member's EPF accounts (held by them): more than one UAN means a
 * merger is needed even when each account has only one.
 */
export function uansNeedingMerger(db: DB, holderMemberId: string): string[] {
  const rows = queryAll<{ uan: string }>(
    db,
    `SELECT DISTINCT e.uan FROM epf_member_ids e JOIN accounts a ON a.id = e.account_id
      WHERE a.holder_member_id = ? AND a.closed_at IS NULL AND e.uan IS NOT NULL ORDER BY e.uan`,
    holderMemberId,
  );
  return rows.length > 1 ? rows.map((r) => r.uan) : [];
}

// ---------------------------------------------------------------------------
// Settings and the PF-interest note
// ---------------------------------------------------------------------------

export interface EpfSettings {
  /** The register holds only the member's own contributions (employee share and VPF). */
  registerOwnShare: boolean;
  /** No employer contributes: the threshold is ₹5,00,000, not ₹2,50,000. */
  noEmployerContribution: boolean;
}

interface SettingsRow { account_id: string; register_own_share: number; no_employer_contribution: number; updated_at: string }

export function getEpfSettings(db: DB, accountId: string): EpfSettings {
  const r = queryOne<SettingsRow>(db, `SELECT * FROM epf_accounts WHERE account_id = ?`, accountId);
  return { registerOwnShare: r?.register_own_share === 1, noEmployerContribution: r?.no_employer_contribution === 1 };
}

export function setEpfSettings(db: DB, actor: Actor, accountId: string, s: EpfSettings): void {
  transact(db, () => {
    const account = getAccount(db, accountId);
    if (!account) throw new Missing("That account does not exist.");
    if (!isEpfAccount(db, accountId)) throw new Refusal(`${account.name} is not an EPF.`);
    const before = queryOne<SettingsRow>(db, `SELECT * FROM epf_accounts WHERE account_id = ?`, accountId);
    execute(
      db,
      `INSERT INTO epf_accounts (account_id, register_own_share, no_employer_contribution, updated_at)
       VALUES (?,?,?,?)
       ON CONFLICT(account_id) DO UPDATE SET register_own_share = excluded.register_own_share,
         no_employer_contribution = excluded.no_employer_contribution, updated_at = excluded.updated_at`,
      accountId, s.registerOwnShare ? 1 : 0, s.noEmployerContribution ? 1 : 0, nowIST(),
    );
    const after = queryOne<SettingsRow>(db, `SELECT * FROM epf_accounts WHERE account_id = ?`, accountId)!;
    appendEvent(db, actor, {
      entity: "epf-settings", entityId: accountId, action: "set", before: before ?? undefined, after,
      summary: `Changed how ${account.name}'s PF interest is checked against the tax limit`,
    });
  });
}

registerUndoHandler("epf-settings", (db, event) => {
  const before = event.before as SettingsRow | undefined;
  execute(db, `DELETE FROM epf_accounts WHERE account_id = ?`, event.entityId!);
  if (before) {
    execute(
      db,
      `INSERT INTO epf_accounts (account_id, register_own_share, no_employer_contribution, updated_at) VALUES (?,?,?,?)`,
      before.account_id, before.register_own_share, before.no_employer_contribution, before.updated_at,
    );
  }
  return "Put the PF-interest settings back";
}, ["set"]);

/** The yearly threshold, in paise: Schedule II, Sl. No. 4, (a)(ii)(A) and (B). */
export function pfContributionThreshold(noEmployerContribution: boolean): Paise {
  return (noEmployerContribution ? 5_00_000_00 : 2_50_000_00) as Paise;
}

/** Contributions after 31-03-2021 count; the rule starts with 2021-22. */
export const PF_TAXABLE_FROM: IsoDate = "2021-04-01";

/**
 * The part of each contribution above the year's threshold, in date order.
 * Pure, so the arithmetic is tested without a database.
 */
export function excessContributions(contributions: Contribution[], threshold: Paise): Contribution[] {
  const byYear = new Map<number, number>();
  const out: Contribution[] = [];
  for (const c of [...contributions].sort((a, b) => a.date.localeCompare(b.date))) {
    if (c.amount <= 0 || c.date < PF_TAXABLE_FROM) continue;
    const fy = fiscalYearOf(c.date);
    const before = byYear.get(fy) ?? 0;
    const after = before + c.amount;
    byYear.set(fy, after);
    const excess = Math.min(c.amount, Math.max(0, after - threshold));
    if (excess > 0) out.push({ date: c.date, amount: excess as Paise });
  }
  return out;
}

export interface PfInterestEstimate {
  fy: number;
  threshold: Paise;
  /** Own contributions in the year, from the register. */
  contributed: Paise;
  /** How much of that is over the threshold. */
  overThreshold: Paise;
  /** Interest the taxable account earned in the year: taxable. */
  taxableInterest: Paise;
}

/**
 * The year's taxable PF interest on one EPF, or null when it cannot be
 * estimated: not an EPF, or the register is not known to be the member's own
 * share.
 */
export function pfTaxableInterest(db: DB, accountId: string, fy: number, today: IsoDate = todayIST()): PfInterestEstimate | null {
  const terms = getDepositTerms(db, accountId);
  if (!terms || terms.kind !== "epf") return null;
  const settings = getEpfSettings(db, accountId);
  if (!settings.registerOwnShare) return null;
  const threshold = pfContributionThreshold(settings.noEmployerContribution);
  const { from, to } = fiscalYearRange(fy);
  const end = to < today ? to : today;
  const own = contributionsFor(db, accountId, terms.startDate, end, true);
  const excess = excessContributions(own, threshold);
  const inYear = (c: Contribution) => c.date >= from && c.date <= end;
  const contributed = own.filter((c) => inYear(c) && c.amount > 0).reduce((s, c) => s + c.amount, 0);
  const overThreshold = excess.filter(inYear).reduce((s, c) => s + c.amount, 0);
  const start = terms.startDate > PF_TAXABLE_FROM ? terms.startDate : PF_TAXABLE_FROM;
  const taxable: DepositTerms = { ...terms, principal: 0 as Paise, startDate: start };
  const atEnd = depositValueOn(taxable, end, excess);
  const atStart = from > start ? depositValueOn(taxable, addDays(from, -1), excess) : 0;
  const taxableInterest = Math.max(0, atEnd - atStart - overThreshold);
  return {
    fy, threshold, contributed: contributed as Paise, overThreshold: overThreshold as Paise,
    taxableInterest: taxableInterest as Paise,
  };
}

/** Every EPF the member holds, with the year's estimate where one can be made. */
export function pfTaxableInterestFor(
  db: DB, memberId: string, fy: number, today: IsoDate = todayIST(),
): { accountId: string; name: string; estimate: PfInterestEstimate | null }[] {
  return listAccounts(db, { viewerMemberId: memberId })
    .filter((a) => a.holder_member_id === memberId && isEpfAccount(db, a.id))
    .map((a) => ({ accountId: a.id, name: a.nickname || a.name, estimate: pfTaxableInterest(db, a.id, fy, today) }));
}

/** "₹2,50,000" or "₹5,00,000", for sentences. */
export function thresholdLabel(noEmployerContribution: boolean): string {
  return formatPaise(pfContributionThreshold(noEmployerContribution));
}
