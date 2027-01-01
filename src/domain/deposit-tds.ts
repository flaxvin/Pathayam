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
 * ## A non-resident, and an NRO deposit (TD6-P5a)
 *
 *  - Interest paid to a non-resident is deducted under s393(2) (s195 of the
 *    1961 Act before tax year 2026-27): Table S. No. 17, "any other income",
 *    at 30%, increased by surcharge and Health and Education cess, with no
 *    threshold ("TDS rates", tax year 2026-27, read 06-12-2026). The
 *    surcharge on tax deducted from a non-resident individual is 10% where
 *    the sum exceeds ₹50 lakh, 15% over ₹1 crore, 25% over ₹2 crore and 37%
 *    over ₹5 crore; the cess is 4% of tax and surcharge (Finance Bill 2026,
 *    s3(7) Table row 2 and s3(16), read 06-12-2026). An NRO deposit is
 *    projected that way, from its first rupee of interest, the surcharge band
 *    read from that bank's NRO interest for the year. A treaty rate, which can
 *    be lower, is not modelled; nor is the 1961 Act's rate for years before
 *    2026-27, which this applies too.
 *  - A declaration under s393(6) (Form 121) is, for an individual, one
 *    "being a resident" (s393(6) Table, Sl. No. 1, read 06-12-2026), and it
 *    stops deduction under s393(1), not under s393(2). So it changes nothing
 *    on an NRO deposit, and no hint to give one is shown to a member whose
 *    residence for the year is non-resident.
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
import { execute, queryAll, queryOne, transact } from "../db/db.ts";
import { appendEvent, type Actor } from "../core/events.ts";
import type { Paise } from "../core/money.ts";
import type { IsoDate } from "../core/dates.ts";
import { addDays, fiscalYearRange } from "../core/dates.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { depositValueOn, grow, instalmentDates, type DepositTerms } from "../deposits/accrual.ts";
import { depositHeldBy, getDepositTerms } from "./deposits.ts";
import { residenceTagOf, treatmentOf } from "./nri-accounts.ts";
import { getResidencyProfile, residenceFor } from "./residency.ts";
import { fullMemberCount } from "./member-scope.ts";

/** s393(1) Table S. No. 5(ii): per bank, per year. */
export const DEPOSIT_TDS_THRESHOLD = (50_000 * 100) as Paise;
export const DEPOSIT_TDS_THRESHOLD_SENIOR = (1_00_000 * 100) as Paise;
/**
 * DEC-T31-16 · Any other payer, a company (an NBFC, a housing finance
 * company, a corporate deposit) among them: ₹10,000 a year, senior or not
 * (s393(1) Table S. No. 5(iii) for tax year 2026-27; s194A(3)(i)(d) for
 * 2025-26), and ₹5,000 up to 31-03-2025 [verified 31-12-2026, "FAQs on tax
 * deducted at source"; 01-01-2027, incometaxindia.gov.in "Tax deducted at
 * source from interest..." tutorial, the table "On or after 01.04.2025"].
 * Every deposit was held to the bank's line: a company paying ₹40,000 of
 * interest was projected to deduct nothing, where it deducts ₹4,000.
 */
export const COMPANY_DEPOSIT_TDS_THRESHOLD = (10_000 * 100) as Paise;
export const COMPANY_DEPOSIT_TDS_THRESHOLD_BEFORE_2025 = (5_000 * 100) as Paise;
export function companyDepositTdsThreshold(fy: number): Paise {
  return fy >= 2025 ? COMPANY_DEPOSIT_TDS_THRESHOLD : COMPANY_DEPOSIT_TDS_THRESHOLD_BEFORE_2025;
}
/** s393(1) Table S. No. 5(ii) & (iii), with a PAN. */
export const DEPOSIT_TDS_RATE_BP = 1000;
/** s393(2) Table S. No. 17: a non-resident's "any other income". */
export const NRO_TDS_RATE_BP = 3000;
/** Finance Bill 2026, s3(7) Table row 2: surcharge on TDS from a non-resident individual, highest band first. */
const NR_SURCHARGE: { above: Paise; rateBp: number }[] = [
  { above: (5_00_00_000 * 100) as Paise, rateBp: 3700 },
  { above: (2_00_00_000 * 100) as Paise, rateBp: 2500 },
  { above: (1_00_00_000 * 100) as Paise, rateBp: 1500 },
  { above: (50_00_000 * 100) as Paise, rateBp: 1000 },
];
/** s3(16): Health and Education cess, on tax and surcharge. */
const CESS_BP = 400;

/** The rate, in basis points of the interest, a bank deducts from a non-resident's `interest` in the year. */
export function nroTdsRateBp(interest: Paise): number {
  const surcharge = NR_SURCHARGE.find((b) => interest > b.above)?.rateBp ?? 0;
  return Math.round((NRO_TDS_RATE_BP * (10_000 + surcharge) * (10_000 + CESS_BP)) / 1e8);
}

/** Form 121 is the 2025 Act's; before tax year 2026-27 it was 15G or 15H. */
export const FORM121_FROM_FY = 2026;

/**
 * Interest accruing on `terms` in the tax year starting 1 April `fy`, up to
 * maturity, or up to `closedOn` for a deposit closed (broken or paid out)
 * before then.
 */
export function depositInterestInYear(terms: DepositTerms, fy: number, closedOn: IsoDate | null = null): Paise {
  const { from, to } = fiscalYearRange(fy);
  /*
   * RECENT-72 (weekly 23-12-2026) · Each year's figures add up to the
   * deposit's whole interest: a periodic-payout deposit was measured over 364
   * days (₹10,00,000 at 7% read ₹69,808.22 for a whole year, not ₹70,000), and
   * one maturing or closed on 1 April lost its last day.
   *
   * DEC-W23-9 (01-01-2027) · A year is measured from the deposit's value on
   * 1 April to its value on the next 1 April, as a bank's interest
   * certificate has it: the interest of 31 March itself is in the year ending
   * that day. RECENT-72 measured from the value on 31 March to the next
   * 31 March, which left a deposit opened on 1 April one day short in its
   * first year (₹69,808.22 paid out, ₹71,404.47 cumulative, on ₹10,00,000 at
   * 7%, against ₹70,000 and ₹71,859.03) and gave that day to its last year.
   */
  const yearEnd = addDays(to, 1);
  const begin = terms.startDate >= from ? terms.startDate : from;
  let end = terms.maturityDate && terms.maturityDate < yearEnd ? terms.maturityDate : yearEnd;
  if (closedOn && closedOn < end) end = closedOn;
  if (end <= begin) return 0 as Paise;
  const startsInYear = terms.startDate >= from;
  if (terms.kind === "fd") {
    if (terms.payout === "periodic") {
      return Math.max(0, Math.round(grow(terms.principal, begin, end, terms.rateBp, "simple") - terms.principal)) as Paise;
    }
    const opening = startsInYear ? terms.principal : depositValueOn(terms, from);
    return Math.max(0, depositValueOn(terms, end) - opening) as Paise;
  }
  if (terms.kind === "rd") {
    // An instalment paid on 1 April is already in that day's opening value.
    const opening = startsInYear ? 0 : depositValueOn(terms, from);
    const paidIn = instalmentDates(terms, end).filter((d) => startsInYear || d > from).length * (terms.instalment ?? 0);
    return Math.max(0, depositValueOn(terms, end) - opening - paidIn) as Paise;
  }
  return 0 as Paise;
}

export interface DepositTdsLine {
  accountId: string;
  name: string;
  interest: Paise;
  form121: boolean;
  /**
   * TAX-60 · A fixed deposit that pays its interest out (monthly, quarterly):
   * the payouts land in an account as receipts, so a gross income read from
   * the ledger already holds this interest.
   */
  periodic: boolean;
  /** 10% of its interest where the bank's total crosses the line and no Form 121 was given (NRO: 30% plus surcharge and cess); else nil. */
  tds: Paise;
  /** DEC-W30-2 · With a company, not a bank, co-operative bank or post office: no 80TTA/80TTB on its interest. */
  company: boolean;
}

export interface PayerTds {
  payer: string;
  /** NRO deposits at this bank: 30% plus surcharge and cess from the first rupee, and no Form 121. */
  nro: boolean;
  /** DEC-T31-16 · A company: its line is `threshold`, ₹10,000, whatever the member's age. */
  company: boolean;
  /** The interest above which this payer deducts (the bank's line, or the company's). Nil for NRO. */
  threshold: Paise;
  interest: Paise;
  crosses: boolean;
  tds: Paise;
  deposits: DepositTdsLine[];
}

export interface DepositTdsProjection {
  fy: number;
  threshold: Paise;
  senior: boolean | null;
  /** The member's residence for the year is non-resident: no Form 121 hint. */
  nonResident: boolean;
  payers: PayerTds[];
  tds: Paise;
}

/**
 * The member's own fixed and recurring deposits (accounts they are named
 * holder of; with no holder named, only in a one-member household), by bank.
 */
export function projectedDepositTds(db: DB, memberId: string, fy: number, senior: boolean | null): DepositTdsProjection {
  const soleMember = fullMemberCount(db) <= 1;
  /*
   * TAX-63 · A deposit closed during the year (matured and paid out, or
   * broken) earned interest in it up to the day it closed. Open accounts only
   * dropped that interest from the TAX-40 line and the TDS table both: an FD
   * that matured in June and was closed lost its April-June interest.
   */
  const rows = queryAll<{
    id: string; name: string; nickname: string | null; institution: string | null; form121_fy: number | null;
    closed_at: string | null; payer_type: string;
  }>(
    db,
    `SELECT a.id, a.name, a.nickname, a.institution, d.form121_fy, a.closed_at, d.payer_type
       FROM deposit_terms d JOIN accounts a ON a.id = d.account_id
      WHERE (a.closed_at IS NULL OR substr(a.closed_at, 1, 10) >= ?) AND d.kind IN ('fd', 'rd')
        AND (a.holder_member_id = ? OR (a.holder_member_id IS NULL AND ? = 1 AND a.visibility = 'household'))
      ORDER BY a.name`,
    fiscalYearRange(fy).from, memberId, soleMember ? 1 : 0,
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
  const statusOf = () => {
    if (status === undefined) status = residenceFor(db, memberId, fy);
    return status?.status ?? null;
  };
  const byPayer = new Map<string, PayerTds>();
  for (const r of rows) {
    const tag = residenceTagOf(db, r.id);
    if (tag && treatmentOf(tag, statusOf(), profile, fy).treatment === "exempt") continue;
    const terms = getDepositTerms(db, r.id)!;
    const interest = depositInterestInYear(terms, fy, r.closed_at ? r.closed_at.slice(0, 10) : null);
    if (interest <= 0) continue;
    const nro = tag === "nro";
    // A company takes no NRO deposit of this kind; a tag wins over a stray mark.
    const company = !nro && r.payer_type === "company";
    const payer = (r.institution ?? "").trim() || r.nickname || r.name;
    // An NRO deposit is deducted under another rule, so it is kept apart from the same bank's resident deposits.
    const key = `${payer.toLowerCase()}${nro ? "\u0000nro" : ""}${company ? "\u0000company" : ""}`;
    const p = byPayer.get(key) ?? {
      payer, nro, company, threshold: nro ? 0 as Paise : company ? companyDepositTdsThreshold(fy) : threshold,
      interest: 0 as Paise, crosses: false, tds: 0 as Paise, deposits: [],
    };
    p.interest = (p.interest + interest) as Paise;
    p.deposits.push({
      accountId: r.id, name: r.nickname || r.name, interest, form121: !nro && r.form121_fy === fy,
      periodic: terms.kind === "fd" && terms.payout === "periodic", tds: 0 as Paise, company,
    });
    byPayer.set(key, p);
  }
  const payers = [...byPayer.values()];
  for (const p of payers) {
    p.crosses = p.nro ? p.interest > 0 : p.interest > p.threshold;
    const rateBp = p.nro ? nroTdsRateBp(p.interest) : DEPOSIT_TDS_RATE_BP;
    for (const d of p.deposits) {
      d.tds = (p.crosses && !d.form121 ? Math.round((d.interest * rateBp) / 10_000) : 0) as Paise;
    }
    p.tds = p.deposits.reduce((t, d) => t + d.tds, 0) as Paise;
  }
  return {
    fy, threshold, senior, nonResident: statusOf() === "non-resident", payers,
    tds: payers.reduce((t, p) => t + p.tds, 0) as Paise,
  };
}

/**
 * PRIV-64 (weekly 16-12) · Fixed and recurring deposits with nobody's name on
 * them, while two or more full members could hold them: their interest is in
 * nobody's estimate. The tax page names them, so somebody names a holder.
 */
export function jointDepositsLeftOut(db: DB, fy: number): { accountId: string; name: string; interest: Paise }[] {
  if (fullMemberCount(db) <= 1) return [];
  const rows = queryAll<{ id: string; name: string; nickname: string | null }>(
    db,
    `SELECT a.id, a.name, a.nickname FROM deposit_terms d JOIN accounts a ON a.id = d.account_id
      WHERE a.closed_at IS NULL AND d.kind IN ('fd', 'rd')
        AND a.holder_member_id IS NULL AND a.visibility = 'household'
      ORDER BY a.name`,
  );
  return rows
    .map((r) => ({ accountId: r.id, name: r.nickname || r.name, interest: depositInterestInYear(getDepositTerms(db, r.id)!, fy) }))
    .filter((r) => r.interest > 0);
}

/**
 * Marks (or, with `fy` null, unmarks) a Form 121 given for `fy` on a deposit
 * the member holds. Another member's deposit is refused as missing, the way a
 * tax payment is.
 *
 * TAX-62 · One event with the year before and after, undoable from Activity
 * (deposits.ts, the deposit-terms handler). It was a bare UPDATE: the mark
 * takes that deposit's projected TDS to nil, and nothing showed who set it or
 * let it be put back. A mark that changes nothing is not logged.
 */
export function setForm121(db: DB, actor: Actor, accountId: string, fy: number | null): void {
  if (fy !== null && fy < FORM121_FROM_FY) {
    throw new Refusal("Form 121 is for tax year 2026-27 on. Before that it was Form 15G or 15H, which this does not record.");
  }
  if (!depositHeldBy(db, actor.memberId, accountId)) throw new Missing("That deposit is not one of yours.");
  transact(db, () => {
    const before = queryOne<{ form121_fy: number | null }>(
      db, `SELECT form121_fy FROM deposit_terms WHERE account_id = ?`, accountId,
    )?.form121_fy ?? null;
    if (before === fy) return;
    execute(db, `UPDATE deposit_terms SET form121_fy = ? WHERE account_id = ?`, fy, accountId);
    const name = queryOne<{ name: string; nickname: string | null }>(
      db, `SELECT name, nickname FROM accounts WHERE id = ?`, accountId,
    );
    const label = name?.nickname || name?.name || "a deposit";
    appendEvent(db, actor, {
      entity: "deposit-terms", entityId: accountId, action: "form121",
      before: { form121_fy: before }, after: { form121_fy: fy },
      summary: fy !== null
        ? `Marked a Form 121 given for tax year ${taxYearLabel(fy)} on ${label}; its projected TDS for that year is nil`
        : `Took off the Form 121 marked for tax year ${taxYearLabel(before!)} on ${label}`,
    });
  });
}

function taxYearLabel(fy: number): string {
  return `${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
}

/** Every deposit of the member's at one bank, as one Form 121 per payer would cover. */
export function setForm121ForPayer(db: DB, actor: Actor, fy: number, payer: string, filed: boolean): number {
  const p = projectedDepositTds(db, actor.memberId ?? "", fy, null).payers
    .find((x) => !x.nro && x.payer.toLowerCase() === payer.trim().toLowerCase());
  if (!p) throw new Missing("No deposit of yours is at that bank.");
  transact(db, () => {
    for (const d of p.deposits) setForm121(db, actor, d.accountId, filed ? fy : null);
  });
  return p.deposits.length;
}

/**
 * The hint: tax on the estimate is nil, and a bank's interest crosses the
 * line on a deposit with no Form 121 marked. Null otherwise, before tax
 * year 2026-27, and for a non-resident; an NRO deposit never counts.
 */
export function form121Hint(fy: number, estimatedTax: Paise | null, projection: DepositTdsProjection): string | null {
  if (fy < FORM121_FROM_FY || estimatedTax === null || estimatedTax > 0 || projection.nonResident) return null;
  const open = projection.payers.filter((p) => !p.nro && p.crosses && p.tds > 0);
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
