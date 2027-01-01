/**
 * DEPOSITS · A deposit's terms, and what they make it worth.
 *
 * A fixed or recurring deposit, a PPF or an EPF was worth its register or a
 * figure somebody retyped from a passbook. Given its terms — principal or
 * instalment, rate, compounding, start, maturity, payout — it is worth what
 * the arithmetic in `deposits/accrual.ts` says on whatever day is asked about,
 * and net worth, allocation, FIRE and the valuations screen all read that.
 *
 * ## The figure, or a hand valuation
 *
 * The computed figure rests on what it was computed from: the terms (as last
 * saved), the start date and, for the kinds that read the register (PPF, EPF,
 * other), the latest contribution. The latest of those dates is the **basis
 * date**. A hand valuation dated on or after it is newer information and wins;
 * one dated before it is superseded. So a passbook figure typed in today beats
 * the arithmetic, and the next contribution — or saving the terms again —
 * hands the account back to the arithmetic. `assets.ts#standingValuation`
 * applies the rule; this module supplies the computed side.
 *
 * Terms belong to a plain tracking asset account (fixed deposit, recurring
 * deposit, other asset), because those are the accounts whose register can
 * hold contributions. Nothing here posts a transaction: a maturity is shown on
 * the calendar and the overview, and the money is recorded when it moves.
 */

import type { DB } from "../db/db.ts";
import { transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import { nowIST, todayIST, formatDate, formatMonth, monthOf, type IsoDate } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { getAccount, hiddenAccountIds } from "./accounts.ts";
import { fullMemberCount } from "./member-scope.ts";
import {
  checkTerms, depositValueOn, maturity, payoutsBetween, READS_REGISTER, DEPOSIT_KIND_LABELS, COMPOUNDING_LABELS,
  type DepositTerms, type Contribution, type DepositKind, type Compounding, type Payout,
  assumedRateMonths,
} from "../deposits/accrual.ts";
import { canFollowGovernment, governmentRateFor, staleTableNote, tableCoverage } from "../deposits/rate-lookup.ts";

/** The account subtypes a deposit's terms can be attached to. */
export const DEPOSIT_SUBTYPES: ReadonlySet<string> = new Set(["fixed-deposit", "recurring-deposit", "asset"]);

/**
 * DEC-W30-2 · Who the deposit is with: a bank, co-operative bank or post
 * office, or a company (an NBFC, a housing finance company, a corporate
 * deposit). Decides 80TTA/80TTB and the line at which tax is deducted.
 */
export type DepositPayerType = "bank" | "company";
export const DEPOSIT_PAYER_TYPES: readonly DepositPayerType[] = ["bank", "company"];
export const DEPOSIT_PAYER_LABELS: Record<DepositPayerType, string> = {
  bank: "A bank, co-operative bank or post office",
  company: "A company (an NBFC or housing finance company)",
};

export interface StoredTerms extends DepositTerms {
  accountId: string;
  payerType: DepositPayerType;
  /** The day the terms were last saved. */
  basisDate: IsoDate;
}

interface TermsRow {
  account_id: string; kind: string; principal: number; instalment: number | null; rate_bp: number;
  compounding: string; start_date: string; maturity_date: string | null; payout: string;
  basis_date: string; created_at: string; created_by: string | null; updated_at: string;
  /** RATES-1 · Absent in an event recorded before migration 0083. */
  rate_source?: string;
  /** FORM121-1 · Absent in an event recorded before migration 0087. */
  form121_fy?: number | null;
  /** DEC-W30-2 · Absent in an event recorded before migration 0098. */
  payer_type?: string;
}

function hydrate(row: TermsRow): StoredTerms {
  return {
    accountId: row.account_id,
    kind: row.kind as DepositKind,
    principal: row.principal,
    instalment: row.instalment,
    rateBp: row.rate_bp,
    compounding: row.compounding as Compounding,
    startDate: row.start_date,
    maturityDate: row.maturity_date,
    payout: row.payout as Payout,
    rateSource: row.rate_source === "government" ? "government" : "own",
    payerType: row.payer_type === "company" ? "company" : "bank",
    basisDate: row.basis_date,
  };
}

function rowFor(db: DB, accountId: string): TermsRow | null {
  return queryOne<TermsRow>(db, `SELECT * FROM deposit_terms WHERE account_id = ?`, accountId);
}

/**
 * FORM121-1 · Whether `memberId` holds the deposit: named its holder, or, with
 * no holder named, the household's only member on a household account.
 */
export function depositHeldBy(db: DB, memberId: string | null, accountId: string): boolean {
  if (!memberId) return false;
  const soleMember = fullMemberCount(db) <= 1;
  const row = queryOne<{ holder: string | null; visibility: string }>(
    db,
    `SELECT a.holder_member_id AS holder, a.visibility FROM deposit_terms d JOIN accounts a ON a.id = d.account_id
      WHERE d.account_id = ? AND d.kind IN ('fd', 'rd')`,
    accountId,
  );
  return !!row && (row.holder === memberId || (row.holder === null && soleMember && row.visibility === "household"));
}

export function getDepositTerms(db: DB, accountId: string): StoredTerms | null {
  const row = rowFor(db, accountId);
  return row ? hydrate(row) : null;
}

/**
 * "₹1,00,000 at 7.00% compounded quarterly from 01-01-2026, maturing 01-01-2027".
 * A PPF or EPF following the government: "₹2,00,000 at the government's rate
 * (7.10% now) compounded yearly from …".
 */
export function describeTerms(terms: DepositTerms): string {
  const what = terms.kind === "rd"
    ? `${formatPaise(terms.instalment ?? 0)} a month`
    : formatPaise(terms.principal);
  const rate = terms.rateSource === "government" && canFollowGovernment(terms.kind)
    ? `the government's rate (${(governmentRateFor(terms.kind, monthOf(todayIST())).rateBp / 100).toFixed(2)}% now)`
    : `${(terms.rateBp / 100).toFixed(2)}%`;
  return `${what} at ${rate} ${COMPOUNDING_LABELS[terms.compounding]}` +
    ` from ${formatDate(terms.startDate)}` +
    (terms.maturityDate ? `, maturing ${formatDate(terms.maturityDate)}` : "") +
    (terms.payout === "periodic" ? ", interest paid out" : "") +
    ((terms as { payerType?: DepositPayerType }).payerType === "company" ? ", with a company" : "");
}

export interface DepositTermsInput {
  kind: string;
  principal?: Paise | null;
  instalment?: Paise | null;
  rateBp: number;
  compounding?: string | null;
  startDate: string;
  maturityDate?: string | null;
  payout?: string | null;
  /** RATES-1 · 'own' (the default) or 'government', for a PPF or EPF. */
  rateSource?: string | null;
  /**
   * DEC-W30-2 · 'bank' or 'company'. Left out (a caller that does not ask:
   * the CAS importer, an older API client), a deposit keeps what it had, and
   * a new one is with a bank. Only a fixed or recurring deposit can be with
   * a company; any other kind is stored as 'bank'.
   */
  payerType?: string | null;
}

/** Refuses an account that cannot carry terms. */
function refuseIneligible(account: { name: string; kind: string; subtype: string; closed_at: string | null }): void {
  if (account.kind !== "tracking" || !DEPOSIT_SUBTYPES.has(account.subtype)) {
    throw new Refusal(
      `${account.name} is not a deposit. Terms go on a tracking account that is a fixed deposit, ` +
      "a recurring deposit or an other asset.",
    );
  }
  if (account.closed_at) throw new Refusal(`${account.name} is closed. Reopen it to change its terms.`);
}

/** Set or replace an account's deposit terms. One event, undoable. */
export function setDepositTerms(
  db: DB, actor: Actor, accountId: string, input: DepositTermsInput, today = todayIST(),
): StoredTerms {
  const terms = checkTerms(input);
  const payerPosted = input.payerType?.trim() || null;
  if (payerPosted !== null && !(DEPOSIT_PAYER_TYPES as readonly string[]).includes(payerPosted)) {
    throw new Refusal("Say who the deposit is with: a bank, co-operative bank or post office, or a company.");
  }
  return transact(db, () => {
    const account = getAccount(db, accountId);
    if (!account) throw new Missing("That account does not exist.");
    refuseIneligible(account);
    const before = rowFor(db, accountId);
    const now = nowIST();
    const payerType = terms.kind === "fd" || terms.kind === "rd"
      ? payerPosted ?? (before?.payer_type === "company" ? "company" : "bank")
      : "bank";
    execute(
      db,
      `INSERT INTO deposit_terms
         (account_id,kind,principal,instalment,rate_bp,compounding,start_date,maturity_date,payout,
          basis_date,created_at,created_by,updated_at,rate_source,payer_type)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(account_id) DO UPDATE SET
         kind = excluded.kind, principal = excluded.principal, instalment = excluded.instalment,
         rate_bp = excluded.rate_bp, compounding = excluded.compounding,
         start_date = excluded.start_date, maturity_date = excluded.maturity_date,
         payout = excluded.payout, basis_date = excluded.basis_date, updated_at = excluded.updated_at,
         rate_source = excluded.rate_source, payer_type = excluded.payer_type`,
      accountId, terms.kind, terms.principal, terms.instalment, terms.rateBp, terms.compounding,
      terms.startDate, terms.maturityDate, terms.payout, today, now, actor.memberId, now,
      terms.rateSource ?? "own", payerType,
    );
    const after = rowFor(db, accountId)!;
    appendEvent(db, actor, {
      entity: "deposit-terms", entityId: accountId, action: "set",
      before: before ?? undefined,
      after,
      summary: `${before ? "Changed" : "Set"} the terms of ${account.name}: ${describeTerms(hydrate(after))}`,
    });
    return hydrate(after);
  });
}

/** Take an account's terms off; it goes back to its balance or its hand valuations. */
export function removeDepositTerms(db: DB, actor: Actor, accountId: string): void {
  transact(db, () => {
    const account = getAccount(db, accountId);
    if (!account) throw new Missing("That account does not exist.");
    const before = rowFor(db, accountId);
    if (!before) throw new Refusal(`${account.name} has no deposit terms to remove.`);
    execute(db, `DELETE FROM deposit_terms WHERE account_id = ?`, accountId);
    appendEvent(db, actor, {
      entity: "deposit-terms", entityId: accountId, action: "remove",
      before,
      summary: `Removed the terms of ${account.name}; it is worth its balance again`,
    });
  });
}

function restoreRow(db: DB, row: TermsRow): void {
  execute(db, `DELETE FROM deposit_terms WHERE account_id = ?`, row.account_id);
  execute(
    db,
    `INSERT INTO deposit_terms
       (account_id,kind,principal,instalment,rate_bp,compounding,start_date,maturity_date,payout,
        basis_date,created_at,created_by,updated_at,rate_source,form121_fy,payer_type)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    row.account_id, row.kind, row.principal, row.instalment, row.rate_bp, row.compounding,
    row.start_date, row.maturity_date, row.payout, row.basis_date, row.created_at, row.created_by,
    row.updated_at, row.rate_source ?? "own", row.form121_fy ?? null, row.payer_type === "company" ? "company" : "bank",
  );
}

registerUndoHandler("deposit-terms", (db, event, actor) => {
  const id = event.entityId!;
  /*
   * TAX-62 · A Form 121 mark (deposit-tds.ts setForm121) is logged on the
   * deposit's terms, so a later change to the terms shows as superseding it
   * and the other way round. Undoing it puts back the year that was marked,
   * and only the deposit's holder may, as only they may mark it.
   */
  if (event.action === "form121") {
    const was = (event.before as { form121_fy?: number | null } | undefined)?.form121_fy ?? null;
    if (!rowFor(db, id)) throw new Refusal("That deposit no longer has terms.");
    if (!depositHeldBy(db, actor.memberId, id)) throw new Refusal("Only the deposit's holder can change its Form 121.");
    execute(db, `UPDATE deposit_terms SET form121_fy = ? WHERE account_id = ?`, was, id);
    return was === null ? "Took the Form 121 mark off again" : "Put back the Form 121 mark as it was";
  }
  const before = event.before as TermsRow | undefined;
  if (before) {
    if (!getAccount(db, id)) throw new Refusal("That account no longer exists.");
    restoreRow(db, before);
    return event.action === "remove" ? "Put the deposit terms back" : "Put back the terms as they were";
  }
  execute(db, `DELETE FROM deposit_terms WHERE account_id = ?`, id);
  return "Removed the deposit terms that were set";
}, ["set", "remove", "form121"]);

/**
 * The register's movements a kind reads: every live transaction from the start date.
 *
 * ENG-9 · `skipInterestCredits` is for a PPF or EPF, whose terms credit the
 * year's interest themselves on 31 March. A register that also held that credit
 * (an imported passbook's "Interest" line) counted the year's interest twice.
 * Money in whose memo or payee says "interest" is that credit, and is left out.
 */
export function contributionsFor(
  db: DB, accountId: string, from: IsoDate, through: IsoDate, skipInterestCredits = false,
): Contribution[] {
  const skip = skipInterestCredits
    ? ` AND NOT (t.amount > 0 AND (LOWER(COALESCE(t.memo, '')) LIKE '%interest%'
                                   OR LOWER(COALESCE(p.name, '')) LIKE '%interest%'))`
    : "";
  return queryAll<{ date: string; amount: number }>(
    db,
    `SELECT t.date AS date, SUM(t.amount) AS amount FROM transactions t
       LEFT JOIN payees p ON p.id = t.payee_id
      WHERE t.account_id = ? AND t.deleted_at IS NULL AND t.date >= ? AND t.date <= ?${skip}
      GROUP BY t.date ORDER BY t.date`,
    accountId, from, through,
  ).map((r) => ({ date: r.date, amount: r.amount }));
}

export interface ComputedDeposit {
  terms: StoredTerms;
  value: Paise;
  /** A hand valuation dated on or after this wins over `value`. */
  basisDate: IsoDate;
  maturity: { date: IsoDate; amount: Paise } | null;
  /**
   * RATES-1 · For a PPF or EPF following the government's rate, sentences on
   * the months whose rate was assumed (the table does not cover them) and on
   * a table whose last quarter has passed. Empty otherwise.
   */
  rateNotes: string[];
}

/** RATES-1 · What a page says about assumed government rates for these terms. */
export function governmentRateNotes(terms: DepositTerms, asOf: IsoDate, today = todayIST()): string[] {
  if (terms.rateSource !== "government" || !canFollowGovernment(terms.kind)) return [];
  const notes: string[] = [];
  // Through maturity when it is still ahead, so the maturity figure's assumption shows too.
  const through = terms.maturityDate && terms.maturityDate > asOf ? terms.maturityDate : asOf;
  for (const run of assumedRateMonths(terms, through)) {
    const bp = governmentRateFor(terms.kind, run.from).rateBp;
    const span = run.from === run.to ? formatMonth(run.from) : `${formatMonth(run.from)} to ${formatMonth(run.to)}`;
    const rate = `${(bp / 100).toFixed(2)}%`;
    notes.push(run.to < monthOf(tableCoverage(terms.kind).from)
      ? `${span}: earlier than the rate table reaches, so its earliest rate, ${rate}, is assumed.`
      : `${span}: no published rate in the table yet, so ${rate} is assumed` +
        (terms.kind === "epf" ? " (EPFO declares each year's rate after the year ends)." : "."));
  }
  if (terms.kind === "ppf") {
    const stale = staleTableNote(today);
    if (stale) notes.push(stale);
  }
  return notes;
}

/** The account's value on `asOf` from its terms, or null if it has none. */
export function computedDepositValue(db: DB, accountId: string, asOf = todayIST()): ComputedDeposit | null {
  const terms = getDepositTerms(db, accountId);
  if (!terms) return null;
  const reads = READS_REGISTER.has(terms.kind);
  const horizon = terms.maturityDate && terms.maturityDate > asOf ? terms.maturityDate : asOf;
  const register = reads
    ? contributionsFor(db, accountId, terms.startDate, horizon, terms.kind === "ppf" || terms.kind === "epf")
    : [];
  const known = register.filter((c) => c.date <= asOf);

  let basisDate = terms.basisDate > terms.startDate ? terms.basisDate : terms.startDate;
  const lastPaid = known.at(-1)?.date;
  if (lastPaid && lastPaid > basisDate) basisDate = lastPaid;

  return {
    terms,
    value: depositValueOn(terms, asOf, known),
    basisDate,
    maturity: maturity(terms, known),
    rateNotes: governmentRateNotes(terms, asOf),
  };
}

export interface Maturing {
  accountId: string;
  name: string;
  date: IsoDate;
  amount: Paise;
  kind: DepositKind;
}

/**
 * Deposits maturing between `from` and `to`, both inclusive, that the viewer
 * may see. Open accounts only: a closed deposit has already been dealt with.
 */
export function listMaturities(
  db: DB, opts: { from: IsoDate; to: IsoDate; viewerMemberId?: string | null },
): Maturing[] {
  const hidden = opts.viewerMemberId === undefined
    ? new Set<string>()
    : hiddenAccountIds(db, opts.viewerMemberId ?? null);
  return queryAll<{ account_id: string; name: string; nickname: string | null }>(
    db,
    `SELECT d.account_id, a.name, a.nickname FROM deposit_terms d
       JOIN accounts a ON a.id = d.account_id
      WHERE a.closed_at IS NULL AND d.maturity_date IS NOT NULL
        AND d.maturity_date >= ? AND d.maturity_date <= ?
      ORDER BY d.maturity_date, a.name`,
    opts.from, opts.to,
  )
    .filter((r) => !hidden.has(r.account_id))
    .flatMap((r) => {
      const computed = computedDepositValue(db, r.account_id, opts.from);
      if (!computed?.maturity) return [];
      return [{
        accountId: r.account_id, name: r.nickname || r.name,
        date: computed.maturity.date, amount: computed.maturity.amount, kind: computed.terms.kind,
      }];
    });
}

export interface InterestPayout {
  accountId: string;
  /** The deposit's own budget, so a projection scoped to one budget can keep it or not. */
  budgetId: string | null;
  name: string;
  date: IsoDate;
  amount: Paise;
}

/**
 * FORECAST-1 · Interest that deposits paying out will pay between `from` and
 * `to`, both inclusive, for the deposits the viewer may see. The principal is
 * what the deposit holds on `from` (its terms, plus what its register says
 * was paid in for an "other" deposit). Nothing is posted: this is for the
 * cashflow calendar and the forecast.
 */
export function listInterestPayouts(
  db: DB, opts: { from: IsoDate; to: IsoDate; viewerMemberId?: string | null },
): InterestPayout[] {
  const hidden = opts.viewerMemberId === undefined
    ? new Set<string>()
    : hiddenAccountIds(db, opts.viewerMemberId ?? null);
  return queryAll<{ account_id: string; name: string; nickname: string | null; budget_id: string | null }>(
    db,
    `SELECT d.account_id, a.name, a.nickname, a.budget_id FROM deposit_terms d
       JOIN accounts a ON a.id = d.account_id
      WHERE a.closed_at IS NULL AND d.payout = 'periodic'
      ORDER BY a.name`,
  )
    .filter((r) => !hidden.has(r.account_id))
    .flatMap((r) => {
      const terms = getDepositTerms(db, r.account_id);
      if (!terms) return [];
      // A deposit not yet started pays on what goes in at its start.
      const computed = computedDepositValue(db, r.account_id, terms.startDate > opts.from ? terms.startDate : opts.from);
      if (!computed) return [];
      return payoutsBetween(computed.terms, computed.value, opts.from, opts.to).map((p) => ({
        accountId: r.account_id, budgetId: r.budget_id, name: r.nickname || r.name, date: p.date, amount: p.amount,
      }));
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export { DEPOSIT_KIND_LABELS };
