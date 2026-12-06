/**
 * FORM121-1 · TDS a bank is likely to deduct from a member's deposit interest
 * in a tax year, and Form 121, which stops it.
 *
 * ## The rules, as read on incometaxindia.gov.in on 03-12-2026
 *
 *  - A bank, co-operative bank or post office deducts tax from interest on a
 *    time deposit only where what it pays or credits in the year is more than
 *    ₹50,000, or ₹1,00,000 for a resident senior citizen (s393(1), Table
 *    S. No. 5(ii); "FAQs on tax deducted at source"), counted per bank ("FAQs
 *    for senior citizens", tax year 2026-27, "applies to each bank
 *    separately"). The rate is 10% ("TDS rates", tax year 2026-27, s393(1)
 *    Table S. No. 5(ii) & (iii)); 20% without a PAN, which is not modelled.
 *  - From tax year 2026-27 Form 121 replaces 15G and 15H (s393(6) and (7);
 *    "Form 121 FAQs"). Given to a payer, it asks that no tax be deducted. It
 *    is a declaration that the tax on the year's estimated total income is
 *    nil, and, for someone under 60, also that the year's income of the kinds
 *    it covers is within the amount not chargeable to tax. It is given to
 *    each payer separately, for one tax year at a time.
 *
 * ## What is projected
 *
 * Interest accruing in the year on each fixed and recurring deposit the
 * member holds, from its terms: a cumulative deposit's growth over the part
 * of the year it runs, a periodic-payout one's simple interest on its
 * principal. Banks deduct on interest credited or accrued, so a cumulative
 * deposit is taxed as it accrues, not at maturity. Deposits at one bank are
 * added together under the bank's name on the account (its institution, or
 * the account's own name where none is set). Savings-bank interest, a PPF,
 * EPF and every other kind are left out. Whether interest the bank paid in
 * earlier months already crossed the line is not known; this is the year as
 * a whole.
 */

import type { DB } from "../db/db.ts";
import { execute, queryAll, queryOne } from "../db/db.ts";
import type { Paise } from "../core/money.ts";
import type { IsoDate } from "../core/dates.ts";
import { addDays, fiscalYearRange } from "../core/dates.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { depositValueOn, grow, instalmentDates, type DepositTerms } from "../deposits/accrual.ts";
import { getDepositTerms } from "./deposits.ts";
import { residenceTagOf, treatmentOf } from "./nri-accounts.ts";
import { getResidencyProfile, residenceFor } from "./residency.ts";

/** s393(1) Table S. No. 5(ii): per bank, per year. */
export const DEPOSIT_TDS_THRESHOLD = (50_000 * 100) as Paise;
export const DEPOSIT_TDS_THRESHOLD_SENIOR = (1_00_000 * 100) as Paise;
/** s393(1) Table S. No. 5(ii) & (iii), with a PAN. */
export const DEPOSIT_TDS_RATE_BP = 1000;
/** Form 121 is the 2025 Act's; before tax year 2026-27 it was 15G or 15H. */
export const FORM121_FROM_FY = 2026;

/** Interest accruing on `terms` in the tax year starting 1 April `fy`, up to maturity. */
export function depositInterestInYear(terms: DepositTerms, fy: number): Paise {
  const { from, to } = fiscalYearRange(fy);
  const begin = terms.startDate > from ? terms.startDate : from;
  const end = terms.maturityDate && terms.maturityDate < to ? terms.maturityDate : to;
  if (end <= begin) return 0 as Paise;
  if (terms.kind === "fd") {
    if (terms.payout === "periodic") {
      return Math.max(0, Math.round(grow(terms.principal, begin, end, terms.rateBp, "simple") - terms.principal)) as Paise;
    }
    const opening = terms.startDate >= from ? terms.principal : depositValueOn(terms, addDays(from, -1));
    return Math.max(0, depositValueOn(terms, end) - opening) as Paise;
  }
  if (terms.kind === "rd") {
    const opening = terms.startDate >= from ? 0 : depositValueOn(terms, addDays(from, -1));
    const paidIn = instalmentDates(terms, end).filter((d) => d >= from).length * (terms.instalment ?? 0);
    return Math.max(0, depositValueOn(terms, end) - opening - paidIn) as Paise;
  }
  return 0 as Paise;
}

export interface DepositTdsLine {
  accountId: string;
  name: string;
  interest: Paise;
  form121: boolean;
  /** 10% of its interest where the bank's total crosses the line and no Form 121 was given; else nil. */
  tds: Paise;
}

export interface PayerTds {
  payer: string;
  interest: Paise;
  crosses: boolean;
  tds: Paise;
  deposits: DepositTdsLine[];
}

export interface DepositTdsProjection {
  fy: number;
  threshold: Paise;
  senior: boolean | null;
  payers: PayerTds[];
  tds: Paise;
}

/**
 * The member's own fixed and recurring deposits (accounts they are named
 * holder of; with no holder named, only in a one-member household), by bank.
 */
export function projectedDepositTds(db: DB, memberId: string, fy: number, senior: boolean | null): DepositTdsProjection {
  const soleMember = (queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM members WHERE removed_at IS NULL`)?.n ?? 0) <= 1;
  const rows = queryAll<{ id: string; name: string; nickname: string | null; institution: string | null; form121_fy: number | null }>(
    db,
    `SELECT a.id, a.name, a.nickname, a.institution, d.form121_fy
       FROM deposit_terms d JOIN accounts a ON a.id = d.account_id
      WHERE a.closed_at IS NULL AND d.kind IN ('fd', 'rd')
        AND (a.holder_member_id = ? OR (a.holder_member_id IS NULL AND ? = 1 AND a.visibility = 'household'))
      ORDER BY a.name`,
    memberId, soleMember ? 1 : 0,
  );
  const threshold = senior === true ? DEPOSIT_TDS_THRESHOLD_SENIOR : DEPOSIT_TDS_THRESHOLD;
  /*
   * TD6-ENGINE-2 · An NRE or FCNR deposit whose interest the Act exempts for
   * this member and year (nri-accounts.ts, the same reading the estimate
   * uses) has nothing for a bank to deduct from, and no Form 121 to give:
   * it was projected at 10% and drove the Form 121 hint for a member living
   * abroad.
   */
  const profile = getResidencyProfile(db, memberId);
  let status: ReturnType<typeof residenceFor> | undefined;
  const exempt = (accountId: string): boolean => {
    const tag = residenceTagOf(db, accountId);
    if (!tag) return false;
    if (status === undefined) status = residenceFor(db, memberId, fy);
    return treatmentOf(tag, status?.status ?? null, profile, fy).treatment === "exempt";
  };
  const byPayer = new Map<string, PayerTds>();
  for (const r of rows) {
    if (exempt(r.id)) continue;
    const terms = getDepositTerms(db, r.id)!;
    const interest = depositInterestInYear(terms, fy);
    if (interest <= 0) continue;
    const payer = (r.institution ?? "").trim() || r.nickname || r.name;
    const key = payer.toLowerCase();
    const p = byPayer.get(key) ?? { payer, interest: 0 as Paise, crosses: false, tds: 0 as Paise, deposits: [] };
    p.interest = (p.interest + interest) as Paise;
    p.deposits.push({ accountId: r.id, name: r.nickname || r.name, interest, form121: r.form121_fy === fy, tds: 0 as Paise });
    byPayer.set(key, p);
  }
  const payers = [...byPayer.values()];
  for (const p of payers) {
    p.crosses = p.interest > threshold;
    for (const d of p.deposits) {
      d.tds = (p.crosses && !d.form121 ? Math.round((d.interest * DEPOSIT_TDS_RATE_BP) / 10_000) : 0) as Paise;
    }
    p.tds = p.deposits.reduce((t, d) => t + d.tds, 0) as Paise;
  }
  return { fy, threshold, senior, payers, tds: payers.reduce((t, p) => t + p.tds, 0) as Paise };
}

/**
 * Marks (or, with `fy` null, unmarks) a Form 121 given for `fy` on a deposit
 * the member holds. Another member's deposit is refused as missing, the way a
 * tax payment is.
 */
export function setForm121(db: DB, memberId: string, accountId: string, fy: number | null): void {
  if (fy !== null && fy < FORM121_FROM_FY) {
    throw new Refusal("Form 121 is for tax year 2026-27 on. Before that it was Form 15G or 15H, which this does not record.");
  }
  const soleMember = (queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM members WHERE removed_at IS NULL`)?.n ?? 0) <= 1;
  const row = queryOne<{ holder: string | null; visibility: string }>(
    db,
    `SELECT a.holder_member_id AS holder, a.visibility FROM deposit_terms d JOIN accounts a ON a.id = d.account_id
      WHERE d.account_id = ? AND d.kind IN ('fd', 'rd')`,
    accountId,
  );
  if (!row || !(row.holder === memberId || (row.holder === null && soleMember && row.visibility === "household"))) {
    throw new Missing("That deposit is not one of yours.");
  }
  execute(db, `UPDATE deposit_terms SET form121_fy = ? WHERE account_id = ?`, fy, accountId);
}

/** Every deposit of the member's at one bank, as one Form 121 per payer would cover. */
export function setForm121ForPayer(db: DB, memberId: string, fy: number, payer: string, filed: boolean): number {
  const p = projectedDepositTds(db, memberId, fy, null).payers.find((x) => x.payer.toLowerCase() === payer.trim().toLowerCase());
  if (!p) throw new Missing("No deposit of yours is at that bank.");
  for (const d of p.deposits) setForm121(db, memberId, d.accountId, filed ? fy : null);
  return p.deposits.length;
}

/**
 * The hint: tax on the estimate is nil, and a bank's interest crosses the
 * line on a deposit with no Form 121 marked. Null otherwise, and before
 * tax year 2026-27.
 */
export function form121Hint(fy: number, estimatedTax: Paise | null, projection: DepositTdsProjection): string | null {
  if (fy < FORM121_FROM_FY || estimatedTax === null || estimatedTax > 0) return null;
  const open = projection.payers.filter((p) => p.crosses && p.tds > 0);
  if (open.length === 0) return null;
  const names = open.map((p) => p.payer).join(", ");
  const tds = open.reduce((t, p) => t + p.tds, 0);
  const rupees = `₹${Math.round(tds / 100).toLocaleString("en-IN")}`;
  const who = projection.senior === true
    ? "As you are 60 or over, a nil estimate of tax is the condition."
    : "Under 60, it also asks that the year's interest and other income of the kinds it covers be within the amount not chargeable to tax, so check that before you give it.";
  return `The estimate comes to nil tax, but the interest from ${names} crosses the line at which a bank deducts tax, ` +
    `so about ${rupees} may be deducted and only come back as a refund. A Form 121 given to each bank for this tax year ` +
    `asks it not to deduct (s393(6), which replaced Forms 15G and 15H). ${who} Mark it on the deposit once given.`;
}
