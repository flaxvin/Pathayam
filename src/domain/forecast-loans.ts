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
import type { IsoDate } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";
import { emiFor, toPaise } from "../loans/amortisation.ts";
import { listRatePeriods, type Loan, type LoanProjection } from "./loans.ts";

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

function byDate(a: { date: IsoDate }, b: { date: IsoDate }): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
}
