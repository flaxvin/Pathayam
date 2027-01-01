/**
 * FORECAST-1 · A loan's instalments ahead, as cash leaving on dated days.
 *
 * `projectLoan` prices what is left at today's rate, which is right for the
 * loan page's "as it stands" figures and wrong for a calendar that looks months
 * ahead: a reset already recorded for next quarter, dated ahead, moved nothing
 * on the calendar until the day it applied. Here a rate period dated after
 * today re-prices the instalments from the first one due on or after it,
 * keeping the tenure (the only choice the app lets a future-dated change take,
 * see `recordRateChange`), and a what-if prepayment takes its lump off the
 * balance on its date.
 *
 * With neither, the projection's own instalments are returned untouched, so a
 * loan with nothing ahead reads exactly as the loan page does.
 *
 * Simplification, said in docs/limitations.md: a new rate applies from the
 * first instalment due on or after its date, not pro rata within the month.
 */

import type { DB } from "../db/db.ts";
import { queryOne } from "../db/db.ts";
import type { IsoDate } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";
import { emiFor, toPaise, shiftMonths } from "../loans/amortisation.ts";
import { listRatePeriods, gstOnInterest, type Loan, type LoanProjection } from "./loans.ts";

export interface LoanPrepaymentPlan {
  date: IsoDate;
  amount: Paise;
  /** "tenure" keeps the instalment and closes early; "emi" keeps the closure date and lowers it. */
  mode: "tenure" | "emi";
}

export interface LoanFlow {
  date: IsoDate;
  amount: Paise;
  kind: "instalment" | "prepayment";
}

export function loanFlowsAhead(
  db: DB, loan: Loan, projection: LoanProjection, from: IsoDate, to: IsoDate,
  opts: { prepayments?: readonly LoanPrepaymentPlan[]; withoutRateChanges?: boolean } = {},
): LoanFlow[] {
  const instalments = projection.schedule.instalments.filter((i) => i.dueDate !== null);
  const inWindow = (d: IsoDate) => d >= from && d <= to;
  const prepayments = [...(opts.prepayments ?? [])]
    .filter((p) => p.amount > 0 && p.date >= from)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const rates = opts.withoutRateChanges
    ? []
    : listRatePeriods(db, loan.id).filter((p) => p.effective_from > from)
      .sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1));

  const verbatim = (): LoanFlow[] => instalments
    .filter((i) => inWindow(i.dueDate!))
    .map((i) => ({ date: i.dueDate!, amount: i.payment, kind: "instalment" as const }));

  // Only a reducing-balance loan is re-priced; a flat or moratorium loan keeps
  // its schedule and a what-if lump is shown as the cash it is.
  if (instalments.length === 0 || loan.interest_model !== "reducing" || (rates.length === 0 && prepayments.length === 0)) {
    return [
      ...verbatim(),
      ...prepayments.filter((p) => inWindow(p.date)).map((p) => ({ date: p.date, amount: p.amount, kind: "prepayment" as const })),
    ].sort(byDate);
  }

  const flows: LoanFlow[] = [];
  const n = instalments.length;
  let balance: number = instalments[0]!.opening;
  let rate = projection.ratePct;
  let emi: number = instalments[0]!.payment;
  let p = 0;
  let previousDue: IsoDate = from;

  for (let i = 0; i < n && balance > 0.5; i++) {
    const due = instalments[i]!.dueDate!;
    // Lumps paid before this instalment.
    while (p < prepayments.length && prepayments[p]!.date <= due) {
      const lump = prepayments[p]!;
      p++;
      if (lump.date < previousDue && i > 0) continue;
      const paid = Math.min(lump.amount, Math.round(balance));
      if (paid <= 0) continue;
      balance -= paid;
      if (inWindow(lump.date)) flows.push({ date: lump.date, amount: paid as Paise, kind: "prepayment" });
      if (lump.mode === "emi" && balance > 0.5) emi = emiFor(Math.round(balance) as Paise, rate, n - i);
    }
    if (balance <= 0.5) break;

    // A rate period dated on or before this instalment, after the last one applied.
    const inForce = rates.filter((r) => r.effective_from <= due).at(-1);
    if (inForce && inForce.annual_rate_pct !== rate) {
      rate = inForce.annual_rate_pct;
      emi = emiFor(Math.round(balance) as Paise, rate, n - i);
    }

    const interest = balance * (rate / 1200);
    const pay = Math.min(emi, balance + interest);
    balance = balance + interest - pay;
    if (inWindow(due)) flows.push({ date: due, amount: toPaise(pay), kind: "instalment" });
    previousDue = due;
    if (due > to && p >= prepayments.length) break;
  }
  return flows.sort(byDate);
}

/**
 * DEC-W23-1 · A card-EMI plan's instalments ahead, each with the GST on its
 * interest, on the day the card's bill that carries it is paid.
 *
 * A plan has no first instalment date (it is dated from the charge it
 * replaced), so its schedule rows are undated and `loanFlowsAhead` keeps only
 * dated ones: converting a ₹60,000 charge to twelve instalments at 15% took
 * the ₹60,000 "card due" out of "Will you make it?" and the forecast and put
 * nothing back, ₹65,883.44 of instalments and GST in all. The issuer charges
 * one instalment to the card a month, starting a month after the plan's date;
 * `paidOn` says when a charge made on a day leaves the bank (the card's
 * statement cycle and due day). One already charged but not yet recorded is
 * owed now.
 */
export function cardEmiFlowsAhead(
  db: DB, loan: Loan, projection: LoanProjection, from: IsoDate, to: IsoDate,
  paidOn: (charged: IsoDate) => IsoDate,
): LoanFlow[] {
  const recorded = queryOne<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM loan_payments WHERE loan_id = ? AND kind = 'instalment' AND principal > 0`, loan.id,
  )?.n ?? 0;
  const flows: LoanFlow[] = [];
  projection.schedule.instalments.forEach((row, k) => {
    const leaves = paidOn(shiftMonths(loan.sanction_date, recorded + k + 1));
    const date = leaves < from ? from : leaves;
    if (date > to) return;
    flows.push({ date, amount: (row.payment + gstOnInterest(row.interest)) as Paise, kind: "instalment" });
  });
  return flows;
}

/** The card a card-EMI plan's instalments are charged to: the one its conversion credited. */
export function cardOfEmiPlan(db: DB, loanId: string): string | null {
  return queryOne<{ id: string | null }>(
    db,
    `SELECT destination_account_id AS id FROM loan_disbursements
      WHERE loan_id = ? AND destination_account_id IS NOT NULL ORDER BY date, created_at LIMIT 1`,
    loanId,
  )?.id ?? null;
}

function byDate(a: { date: IsoDate }, b: { date: IsoDate }): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
}
