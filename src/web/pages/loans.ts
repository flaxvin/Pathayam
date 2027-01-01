/**
 * S12 · Loans.
 *
 * `06` §1: "expose one number the household actually acts on: what a rupee of
 * prepayment buys". So the prepayment comparison is the centrepiece, not a
 * tab three levels down.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, formatCompact, type Paise } from "../../core/money.ts";
import { formatDate, heldMoreThanMonths, type IsoDate } from "../../core/dates.ts";
import type { LoanProjection, Loan, LoanPayment, Disbursement, DebtRow } from "../../domain/loans.ts";
import { LOAN_TYPE_LABELS, GST_PCT, gstOnInterest, isMoratoriumCapitalisation, firstInstalmentOf } from "../../domain/loans.ts";
import type { PrepaymentComparison, Schedule, RateResetOptions } from "../../loans/amortisation.ts";
import { lineChart, horizontalBars } from "../charts.ts";
import { renderHolderFields } from "./portfolio.ts";

/** TAX-1 · The kinds of loan a house can be bought or built with. */
const HOUSE_LOAN_TYPES = new Set<Loan["loan_type"]>([
  "home", "home-under-construction", "loan-against-property", "personal", "other",
]);

export function renderLoanList(
  rows: LoanProjection[],
  debt: DebtRow[],
  /**
   * H2 / H2.2 · Whose each loan is, keyed by loan id.
   *
   * Always shown, including "Joint" for the household's. A chip only when somebody
   * holds it meant a household loan displayed nothing at all, which is
   * indistinguishable from the feature being absent — and was read that way.
   */
  ownership: Map<string, { holderName: string | null; isPrivate: boolean }> = new Map(),
): SafeHtml {
  if (rows.length === 0 && debt.length === 0) {
    return html`
      <div class="row-between" style="margin-bottom:1rem">
        <h1>Loans</h1>
        <a class="button" href="/loans/what-if">Prepayment calculator</a>
      </div>
      <div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">▽</div>
        <h2>No loans yet</h2>
        <p>
          Add one to see what it really costs, and what a rupee of prepayment buys.
        </p>
        <p>
          <a class="button button-primary" href="/loans/new">Add a loan</a>
          <a class="button" href="/loans/what-if">Try the calculator first</a>
        </p>
      </div>
    `;
  }

  const totalOwed = rows.reduce((sum, r) => sum + r.outstanding, 0);
  const monthly = rows.reduce((sum, r) => sum + (r.preEmi ?? r.emi), 0);

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <h1>Loans</h1>
      <div class="row">
        <a class="button" href="/loans/what-if">Prepayment calculator</a>
        <a class="button button-primary" href="/loans/new">Add a loan</a>
      </div>
    </div>

    <div class="card">
      <div class="row" style="gap:2rem;flex-wrap:wrap">
        <div>
          <div class="faint">Total owed</div>
          <strong class="amount amount-negative" style="font-size:1.3rem">${formatPaise(totalOwed)}</strong>
        </div>
        <div>
          <div class="faint">Every month</div>
          <strong class="amount" style="font-size:1.3rem">${formatPaise(monthly)}</strong>
        </div>
      </div>
      ${when(rows.filter((r) => r.outstanding > 0).length > 1, () => html`
        <!-- h2: the card it sits in has no heading of its own, so h3 skipped a level. -->
        <h2 style="margin:.75rem 0 .25rem;font-size:.95rem">Outstanding by loan</h2>
        ${horizontalBars({
          title: "Outstanding balance by loan",
          items: rows
            .filter((r) => r.outstanding > 0)
            .map((r) => ({ label: r.loan.nickname || r.loan.lender, value: r.outstanding, color: "var(--danger)" })),
        })}
      `)}
    </div>

    ${rows.map((r) => renderLoanCard(r, ownership))}

    ${when(debt.length > 0, () => html`
      <section class="card">
        <h2>Everything you owe</h2>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">What</th>
                <!-- H2 · Whose debt it is. On a household with two people, "who
                     is paying this" is half the question the table is asked. -->
                ${when(ownership.size > 0, () => html`<th scope="col">Whose</th>`)}
                <th scope="col" class="num">Balance</th>
                <th scope="col" class="num">Rate</th>
                <th scope="col" class="num">Monthly</th>
                <th scope="col" class="num">Left</th>
              </tr>
            </thead>
            <tbody>
              ${debt.map(
                (d) => html`
                  <tr>
                    <td>${d.name} <span class="chip">${d.kind === "loan" ? "loan" : "card"}</span></td>
                    ${when(ownership.size > 0, () => html`
                      <td class="faint">${d.holderName ?? "Joint"}</td>
                    `)}
                    <td class="num amount amount-negative">${formatPaise(d.balance)}</td>
                    <td class="num">${d.ratePct !== null ? `${d.ratePct}%` : "—"}</td>
                    <td class="num amount">${d.monthlyObligation ? formatPaise(d.monthlyObligation) : "—"}</td>
                    <td class="num">${d.monthsRemaining ?? "—"}</td>
                  </tr>
                `,
              )}
            </tbody>
          </table>
        </div>
      </section>
    `)}
  `;
}

function renderLoanCard(
  p: LoanProjection,
  ownership: Map<string, { holderName: string | null; isPrivate: boolean }> = new Map(),
): SafeHtml {
  const loan = p.loan;
  return html`
    <section class="card">
      <div class="row-between">
        <div>
          <h2 style="margin-bottom:.15rem">
            <a href="/loans/${loan.id}" style="color:inherit">
              ${loan.nickname || loan.lender}
            </a>
          </h2>
          <p style="margin:.2rem 0 0">
            ${when(ownership.size > 0, () => html`
              <span class="chip">${ownership.get(loan.id)?.holderName ?? "Joint"}</span>
            `)}
            ${when(Boolean(ownership.get(loan.id)?.isPrivate), () => html`
              <span class="chip">private</span>
            `)}
          </p>
          <p class="faint" style="margin:0">
            ${LOAN_TYPE_LABELS[loan.loan_type]} · ${p.ratePct}%
            ${when(p.equivalentReducingRatePct !== null, () => html`
              <!-- R16 M2: the headline rate is not the rate that matters. -->
              <span class="chip chip-warning">
                quoted flat — really ${p.equivalentReducingRatePct!.toFixed(2)}% reducing
              </span>
            `)}
          </p>
        </div>
        <div style="text-align:right">
          <strong class="amount amount-negative" style="font-size:1.2rem">
            ${formatPaise(p.outstanding)}
          </strong>
          <div class="faint">${p.schedule.months} instalments left</div>
        </div>
      </div>

      ${when(p.undrawn > 0, () => html`
        <p class="notice notice-info">
          ${formatPaise(p.disbursed)} drawn of ${formatPaise(loan.sanctioned)} sanctioned.
          ${formatPaise(p.undrawn)} undrawn — not a liability, and not money you hold.
          ${when(p.preEmi !== null, () => html`
            The monthly obligation is pre-EMI of <strong>${formatPaise(p.preEmi!)}</strong>,
            interest only.
          `)}
        </p>
      `)}

      ${driftNotice(p)}

      <div class="row" style="gap:2rem;flex-wrap:wrap;margin-top:.5rem">
        ${figure("Monthly", p.preEmi ?? p.emi)}
        ${figure("Interest paid so far", p.metrics.interestPaid, "actual")}
        ${figure("Interest still to pay", p.schedule.totalInterest, "projected")}
        ${when(p.interestGst !== null, () =>
          figure(`${GST_PCT}% GST on that interest`, p.interestGst!.remaining, "projected"))}
        ${when(p.metrics.interestSaved !== 0, () => interestSavedFigure(p))}
      </div>

      ${moratoriumNotice(p)}

      <div class="row" style="flex-wrap:wrap;margin-top:.75rem">
        <a class="button button-small" href="/loans/${loan.id}">Schedule</a>
        <!-- UI-PASS-13 · A closed loan refuses all three; it offers none. -->
        ${when(!loan.closed_at, () => html`
          <a class="button button-small" href="/loans/${loan.id}/pay">Record an instalment</a>
          <a class="button button-small button-primary" href="/loans/${loan.id}/prepay">Prepay</a>
        `)}
      </div>
    </section>
  `;
}

/**
 * B51 · R16's moratorium notice — shared by the list card and the loan detail
 * page. It used to live only in the card, so the loan's own page, where a
 * household goes to read about the loan, showed neither the moratorium state
 * nor the capitalisation warning that makes M4 expensive.
 */
/**
 * The lender's latest statement against the app's figure. UI-PASS-5: it was on
 * the loans list only, so "Statement recorded." landed on the loan's own page
 * with no sign of what the statement had found.
 */
function driftNotice(p: LoanProjection, opts: { confirmMatch?: boolean } = {}): SafeHtml {
  if (p.driftAmount === null || p.driftAsOf === null) return html``;
  if (!p.driftMaterial) {
    return opts.confirmMatch
      ? html`<p class="notice notice-success">The lender's statement of ${formatDate(p.driftAsOf)} matches this app.</p>`
      : html``;
  }
  return html`
    <p class="notice notice-warning">
      The lender's statement of ${formatDate(p.driftAsOf)} differs from this app by
      ${formatPaise(Math.abs(p.driftAmount))} — the app is
      ${p.driftAmount > 0 ? "higher" : "lower"}.
      Common and legitimate causes: a mid-cycle rate reset, value-date versus
      due-date differences, part-month interest on the first instalment,
      rounding conventions, or fees added to principal.
      <a href="/loans/${p.loan.id}/statement">Resolve it</a>
    </p>
  `;
}

/**
 * UI-PASS-7 · Against the original schedule a loan can cost more, not less — a
 * rate rise, a moratorium, a part-drawn home loan's pre-EMI. "Interest saved
 * −₹41,725.94" asked the reader to undo a double negative; say it plainly.
 */
function interestSavedFigure(p: LoanProjection): SafeHtml {
  return p.metrics.interestSaved < 0
    ? figure("Extra interest", Math.abs(p.metrics.interestSaved) as Paise, "projected")
    : figure("Interest saved", p.metrics.interestSaved, "projected");
}

function moratoriumNotice(p: LoanProjection): SafeHtml {
  return when(p.moratorium !== null, () => html`
    <p class="notice ${p.moratorium!.capitalised ? "notice-warning" : "notice-info"}"
       style="margin-top:.75rem">
      ${p.moratorium!.capitalised
        ? html`
            In its <strong>${p.moratorium!.months}-month moratorium</strong>, with
            interest <strong>capitalised</strong>. You pay nothing now, but
            <strong>${formatPaise(p.moratorium!.capitalisedInterest)}</strong> of
            interest is rolling into what you owe — repayment will start against
            <strong>${formatPaise(p.moratorium!.balanceAtRepaymentStart)}</strong>,
            not the original amount. Servicing the interest instead would avoid all
            of that.
          `
        : html`
            In its <strong>${p.moratorium!.months}-month moratorium</strong>, interest
            <strong>serviced</strong> monthly — the principal stays put and nothing
            is capitalised. Interest of
            <strong>${formatPaise(p.moratorium!.totalServiced)}</strong> is paid
            across the moratorium before full instalments begin.
          `}
    </p>
  `);
}

/**
 * S15 · The amortisation curve — how the outstanding balance falls to zero over
 * the projected schedule. Sampled so a 240-month loan stays a smooth line, not
 * 240 points of markup.
 */
function loanBalanceSection(p: LoanProjection): SafeHtml {
  const rows = p.schedule.instalments;
  if (rows.length < 2 || p.outstanding <= 0) return raw("");

  const step = Math.max(1, Math.ceil(rows.length / 48));
  const sampled = rows.filter((_, i) => i % step === 0 || i === rows.length - 1);
  // Prepend today's outstanding as the starting point.
  const points = [p.outstanding / 100, ...sampled.map((r) => r.closing / 100)];
  const labelFor = (r: (typeof rows)[number]) =>
    r.dueDate ? formatDate(r.dueDate).slice(3) : `#${r.number}`;
  const xLabels = ["now", ...sampled.map(labelFor)];

  return html`
    <section class="card">
      <h2>How it pays down</h2>
      <p class="faint" style="margin-top:-.25rem">
        The projected balance from today to close, if nothing changes.
        ${when(p.schedule.months > 0, () => html`
          About ${p.schedule.months} instalments left.
        `)}
      </p>
      ${lineChart({
        title: "Projected outstanding balance over the remaining schedule",
        xLabels,
        series: [{ label: "Outstanding", color: "var(--accent)", points, fill: true }],
      })}
    </section>
  `;
}

/**
 * S15 · The drawdown — cumulative disbursed against the sanction, for a loan
 * that draws in tranches. Only shown when there is more than one draw or an
 * undrawn balance remains, since a single-shot loan has nothing to plot.
 */
/**
 * td-UI-9 · Where a disbursement went, in words. A card EMI is credited to
 * the card — it pays that balance down and Ready to Assign never sees it —
 * and the screen said "arrived as money to assign" for it all the same.
 */
function disbursementDestination(d: Disbursement): string {
  if (d.destination === "third-party") return "Paid directly to a third party — never entered your budget";
  if (d.destination_kind && d.destination_kind !== "budget") {
    return `Credited to ${d.destination_name ?? "a card or tracking account"} — it paid that balance down and never entered Ready to Assign`;
  }
  return d.destination_name
    ? `Credited to ${d.destination_name} — arrived as money to assign`
    : "Credited to an account — arrived as money to assign";
}

function loanDrawdownSection(p: LoanProjection, disbursements: Disbursement[]): SafeHtml {
  if (disbursements.length < 2 && p.undrawn <= 0) return raw("");
  if (disbursements.length === 0) return raw("");

  const sorted = [...disbursements].sort((a, b) => a.date.localeCompare(b.date));
  let cum = 0;
  const drawn: number[] = [];
  const labels: string[] = [];
  for (const d of sorted) {
    cum += d.amount;
    drawn.push(cum / 100);
    labels.push(formatDate(d.date).slice(3));
  }
  // A trailing "today" point so an undrawn balance is visible as a flat line
  // below the sanction ceiling.
  if (p.undrawn > 0) { drawn.push(cum / 100); labels.push("now"); }
  const sanctionLine = drawn.map(() => p.loan.sanctioned / 100);

  return html`
    <section class="card">
      <h2>Drawdown</h2>
      <p class="faint" style="margin-top:-.25rem">
        ${formatPaise(p.disbursed)} drawn of ${formatPaise(p.loan.sanctioned)} sanctioned
        ${when(p.undrawn > 0, () => html`· ${formatPaise(p.undrawn)} still undrawn`)}.
      </p>
      ${lineChart({
        title: "Cumulative amount drawn against the sanction",
        xLabels: labels,
        series: [
          { label: "Sanctioned", color: "var(--text-faint)", points: sanctionLine },
          { label: "Drawn", color: "var(--chart-3)", points: drawn, fill: true },
        ],
      })}
    </section>
  `;
}

/** R22.1 · Every metric says whether it is actual or projected, in the label. */
function figure(label: string, amount: Paise, basis?: "actual" | "projected"): SafeHtml {
  return html`
    <div>
      <div class="faint">
        ${label}
        ${when(basis, () => html`<span class="chip">${basis}</span>`)}
      </div>
      <strong class="amount">${formatPaise(amount)}</strong>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Loan detail
// ---------------------------------------------------------------------------

/**
 * UI-12 · Sanctioned more than a month before it was added to the app. A card
 * EMI plan is left out: it is dated from the charge it replaces, and the
 * issuer's plan does start when the charge is converted.
 */
function startedBeforeAdded(loan: Loan): boolean {
  return loan.loan_type !== "credit-card-emi" && !loan.closed_at &&
    heldMoreThanMonths(loan.sanction_date, loan.created_at.slice(0, 10) as IsoDate, 1);
}

export function renderLoanDetail(opts: {
  projection: LoanProjection;
  payments: LoanPayment[];
  disbursements: Disbursement[];
  rates: { effective_from: IsoDate; annual_rate_pct: number }[];
  budgetAccounts: { id: string; name: string }[];
  /**
   * H2 / H2.2 · Whose loan it is, and who can see it. Settable at creation since
   * the form was written, and changeable nowhere — so a loan entered before the
   * household separated its money was stuck as everybody's.
   */
  members?: { id: string; name: string }[];
  holderMemberId?: string | null;
  isPrivate?: boolean;
  /** Where a foreclosure charge can be budgeted from (R19.5). */
  categories?: { id: string; name: string }[];
  /** DEC-T31-3 · The payments the page can remove (paymentRemovals), by id. */
  removable?: Map<string, string>;
}): SafeHtml {
  const p = opts.projection;
  const loan = p.loan;
  const removable = opts.removable ?? new Map<string, string>();
  const cardEmi = loan.loan_type === "credit-card-emi";
  /*
   * UI-9 · A loan sanctioned ₹8 lakh in 2025 and added today owing ₹6.3 lakh
   * read "0.0% of the principal is repaid", "Interest paid ₹0" — lifetime
   * figures silently starting the day it was added. When what is owed was
   * given (the instalments before it counted as gone, not run on schedule) and
   * no "history known from" date says otherwise, they are labelled "since"
   * that day, and what is repaid is what was sanctioned less what is owed.
   */
  const addedOn = loan.created_at.slice(0, 10) as IsoDate;
  const owedWhenAdded = (p.beforeAdded !== null && !p.beforeAdded.assumed) ||
    (p.beforeAdded === null && startedBeforeAdded(loan));
  const partway = !loan.history_from && owedWhenAdded;
  /*
   * UI-31 · With "history known from" also given, the lifetime figures start
   * at that date, but what is repaid is still sanctioned less owed: a ₹50 lakh
   * loan added owing ₹44.5 lakh read "0.0% of the principal is repaid".
   */
  /*
   * UI-32 · Only what was drawn can be repaid. A home loan under construction,
   * ₹45 lakh sanctioned and ₹9 lakh drawn, owing ₹7.95 lakh, read "About 82%
   * of the principal is repaid (₹37,04,787.88 of ₹45,00,000)": the undrawn
   * ₹36 lakh counted as paid back.
   */
  const partDrawn = p.disbursed > 0 && p.disbursed < loan.sanctioned;
  const repaidBase = partDrawn ? p.disbursed : loan.sanctioned;
  const repaidSinceSanction = owedWhenAdded && repaidBase > 0 && p.outstanding <= repaidBase
    ? repaidBase - p.outstanding
    : null;

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <div>
        <h1 style="margin-bottom:.15rem">${loan.nickname || loan.lender}</h1>
        <p class="faint" style="margin:0">
          ${LOAN_TYPE_LABELS[loan.loan_type]} · sanctioned ${formatPaise(loan.sanctioned)}
          on ${formatDate(loan.sanction_date)}
        </p>
        <p style="margin:.3rem 0 0">
          ${when((opts.members ?? []).length > 1, () => html`
            <span class="chip">${holderNameOf(opts) ?? "Joint"}</span>
          `)}
          ${when(Boolean(opts.isPrivate), () => html`<span class="chip">private</span>`)}
        </p>
      </div>
      <div class="row">
        <!--
          Whose it is was behind a collapsed line called "Whose loan this is",
          which is the same mistake as an account's edit form hiding behind
          "Rename or close": people reported the control as missing. It gets a
          button beside the other actions.
        -->
        ${when((opts.members ?? []).length > 1, () => html`
          <a class="button" href="#edit">Whose it is</a>
        `)}
        ${when(!loan.closed_at, () => html`
          <a class="button" href="/loans/${loan.id}/pay">Record an instalment</a>
          <a class="button" href="/loans/${loan.id}/rate">Rate change</a>
          <a class="button button-primary" href="/loans/${loan.id}/prepay">Prepay</a>
        `)}
      </div>
    </div>

    ${when((opts.members ?? []).length > 1, () => html`
      <details class="card" id="edit">
        <summary class="linkish">Whose loan this is, and who can see it</summary>
        <form method="post" action="/loans/${loan.id}/holder" style="margin-top:.75rem">
          ${renderHolderFields(opts.members ?? [], {
            holder: opts.holderMemberId ?? null,
            visibility: opts.isPrivate ? "private" : "household",
          })}
          <button type="submit">Save</button>
        </form>
      </details>
    `)}

    ${when(HOUSE_LOAN_TYPES.has(loan.loan_type), () => html`
      <!--
        TAX-1 · Section 24(b) turns on what the house is used for, which the
        loan cannot know. Said here, the tax estimate carries the interest.
      -->
      <details class="card" id="property" ${loan.property_use ? "open" : ""}>
        <summary class="linkish">The house it paid for, for the tax estimate</summary>
        <form method="post" action="/loans/${loan.id}/property" style="margin-top:.75rem">
          <div class="field">
            <label for="property_use">The house is</label>
            <select id="property_use" name="property_use">
              <option value="" ${loan.property_use === null ? "selected" : ""}>Not a house, or not saying</option>
              <option value="self-occupied" ${loan.property_use === "self-occupied" ? "selected" : ""}>Lived in by its owner</option>
              <option value="let-out" ${loan.property_use === "let-out" ? "selected" : ""}>Let out</option>
            </select>
            <p class="field-hint">
              Lived in: the interest accrued each financial year goes into the
              holder's tax estimate under section 24(b), old regime only, capped at
              ₹2,00,000. Let out: it is shown there and not deducted, because the
              rent it is set against is not something this app knows.
            </p>
          </div>
          <button type="submit">Save</button>
        </form>
      </details>
    `)}

    <!--
      R21 · A loan that reaches zero used to sit in the list for ever, with
      nothing said and nothing to do: closeLoan was written and reachable from
      nowhere. Closing is a statement about attention, like a month close — it
      files the loan away and keeps every figure.
      W18-UI-1 · Only once something was drawn: a loan added before the dealer
      is paid owes nothing yet either, and was offered "Close it" at birth.
    -->
    ${when(p.outstanding <= 0 && p.disbursed > 0 && !loan.closed_at, () => html`
      <div class="notice notice-good row-between" style="align-items:center">
        <span>
          <strong>This is paid off.</strong> Closing it files it away and keeps
          everything — what it cost, and what you paid.
        </span>
        <form method="post" action="/loans/${loan.id}/close">
          <button class="button-small" type="submit">Close it</button>
        </form>
      </div>
    `)}

    ${when(loan.closed_at !== null, () => html`
      <p class="notice notice-info">
        Closed on ${formatDate(loan.closed_at!.slice(0, 10) as never)}. Every figure
        below is kept as it stood.
      </p>
    `)}

    <!--
      06 §7.4 / R19.5 · Foreclosing usually costs something — a percentage of the
      outstanding on a personal loan, a flat fee on a card EMI. Without somewhere
      to record it, the prepayment decision is made against a saving larger than
      the one actually available.
    -->
    ${when(p.outstanding > 0 && !loan.closed_at, () => html`
      <details class="card" id="settle">
        <summary class="linkish">Settle it early and close it</summary>
        <p class="muted" style="margin-top:.75rem">
          Pay off the ${formatPaise(p.outstanding)} outstanding and finish the loan.
          Most lenders charge for this; record what they charged, or the saving
          will look bigger than it was.
        </p>
        <form method="post" action="/loans/${loan.id}/settle">
          <div class="grid-2">
            <div class="field">
              <label for="settle-amount">Settlement amount</label>
              <input id="settle-amount" name="settlement" class="amount-input" type="text"
                     inputmode="decimal" value="${(p.outstanding / 100).toFixed(2)}"
                     ${raw(cardEmi ? 'aria-describedby="settle-amount-hint"' : "")}>
              ${when(cardEmi, () => html`
                <!-- DEC-W23-13 · Which figure carries GST was not said on either box. -->
                <p class="field-hint" id="settle-amount-hint">
                  The principal and interest, before GST. Anything above the
                  ${formatPaise(p.outstanding)} outstanding is recorded as interest, and ${GST_PCT}% GST on
                  that interest is added as a line of its own on the card.
                </p>
              `)}
            </div>
            <div class="field">
              <label for="settle-charge">${cardEmi ? "Foreclosure fee, including GST" : "Foreclosure charge"}</label>
              <input id="settle-charge" name="charge" class="amount-input" type="text"
                     inputmode="decimal" placeholder="0.00"
                     ${raw(cardEmi ? 'aria-describedby="settle-charge-hint"' : "")}>
              ${when(cardEmi, () => html`
                <p class="field-hint" id="settle-charge-hint">
                  As the statement shows it, with its GST: nothing is added to this figure.
                </p>
              `)}
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="settle-account">Paid from</label>
              <select id="settle-account" name="charge_account_id">
                <option value="">—</option>
                ${opts.budgetAccounts.map(
                  (acc) => html`<option value="${acc.id}">${acc.name}</option>`,
                )}
              </select>
            </div>
            <div class="field">
              <label for="settle-category">Budget the charge from</label>
              <select id="settle-category" name="charge_category_id">
                <option value="">—</option>
                ${(opts.categories ?? []).map(
                  (c) => html`<option value="${c.id}">${c.name}</option>`,
                )}
              </select>
            </div>
          </div>
          <button class="button-danger" type="submit">Settle and close</button>
        </form>
      </details>
    `)}

    ${when(loan.history_from, () => html`
      <!-- R22.3: never presented as complete when history predates the app. -->
      <p class="notice notice-info">
        This loan was created part-way through its life. Lifetime figures below are
        <strong>from ${formatDate(loan.history_from!)}</strong>, not from origination.
      </p>
    `)}

    ${when(p.beforeAdded !== null, () => html`
      <!-- LOAN-1 · A loan added after its instalments began: the schedule runs
           from the first instalment, and those due before it was added are
           counted as gone, so what is owed, the instalments left and net worth
           all come from one schedule. Said, with what it assumed. -->
      <p class="notice notice-info">
        The first instalment was due on ${formatDate(firstInstalmentOf(loan))}, before you added
        this loan on ${formatDate(loan.created_at.slice(0, 10) as IsoDate)}.
        ${p.beforeAdded!.assumed
          ? html`The ${p.beforeAdded!.instalments} instalments due before you added it are taken
              as paid on schedule (${formatPaise(p.beforeAdded!.principal)} of principal), so what
              you owe, the instalments left and the monthly figure below follow that schedule.
              Your lender's figures will differ a little;
              <a href="/loans/${loan.id}/statement">record a statement</a> to match them.`
          : html`The ${p.beforeAdded!.instalments} instalments due before you added it are counted
              as gone, and what you owe is the figure you gave; the instalments left and the
              monthly figure below spread it over the rest of the tenure.`}
      </p>
    `)}
    ${when(p.beforeAdded === null && startedBeforeAdded(loan), () => html`
      <!-- UI-12 · A loan added part-way through whose schedule is not run
           from its first instalment (a moratorium, say): the projection runs
           the whole tenure from today on what is owed today, so its figures
           are not the lender's. -->
      <p class="notice notice-info">
        This loan was sanctioned on ${formatDate(loan.sanction_date)} and added on
        ${formatDate(loan.created_at.slice(0, 10) as IsoDate)}, so the instalments left and the
        monthly figure below assume its full ${loan.tenure_months}-month tenure starts now, on
        what you owe today. Your lender's figures will differ.
      </p>
    `)}

    <section class="card">
      <h2>Where it stands</h2>
      <div class="row" style="gap:2rem;flex-wrap:wrap">
        ${figure("Sanctioned", loan.sanctioned)}
        ${figure("Disbursed", p.disbursed)}
        ${figure("Undrawn", p.undrawn)}
        ${figure("Outstanding", p.outstanding, "actual")}
        ${figure("Monthly", p.preEmi ?? p.emi)}
        ${when(p.interestGst !== null, () =>
          figure(`Plus ${GST_PCT}% GST on its interest`, p.interestGst!.next, "projected"))}
      </div>
      <p class="field-hint">
        Only what has been disbursed is a liability. The undrawn balance is neither
        money you owe nor money you hold.
      </p>
      ${when(p.preEmi !== null, () => html`
        <!-- B51: the actual current obligation, absent from this page before. -->
        <p class="notice notice-info">
          While the loan is part-drawn the monthly obligation is a pre-EMI of
          <strong>${formatPaise(p.preEmi!)}</strong>, interest only — full instalments
          of ${formatPaise(p.emi)} begin once it is fully disbursed.
        </p>
      `)}
      ${moratoriumNotice(p)}
      ${driftNotice(p, { confirmMatch: true })}
    </section>

    ${loanBalanceSection(p)}
    ${loanDrawdownSection(p, opts.disbursements)}

    <section class="card">
      <!-- UI-9 · A loan added part-way whose past is not on record: its
           lifetime figures start the day it was added, and say so. -->
      <h2>Lifetime${partway ? html`, since ${formatDate(addedOn)}` : ""}</h2>
      ${when(partway, () => html`
        <p class="field-hint">
          Nothing before ${formatDate(addedOn)} is on record, so the interest figures count
          from then; record past instalments to count further back.
        </p>
      `)}
      <div class="row" style="gap:2rem;flex-wrap:wrap">
        ${figure("Interest paid", p.metrics.interestPaid, "actual")}
        ${figure("Interest projected", p.metrics.interestProjected, "projected")}
        ${figure("If nothing had changed", p.metrics.baselineInterest, "projected")}
        ${interestSavedFigure(p)}
      </div>
      ${when(p.interestGst !== null, () => html`
        <!--
          EMI-GST-1 · A card EMI's interest carries ${GST_PCT}% GST, charged beside
          each instalment. What is already charged is in the charges; what the
          schedule has still to charge is below, and both are in the total.
        -->
        <div class="row" style="gap:2rem;flex-wrap:wrap;margin-top:.75rem">
          ${figure(`${GST_PCT}% GST on interest still to come`, p.interestGst!.remaining, "projected")}
          ${figure("Total cost of borrowing", p.metrics.totalCostOfBorrowing, "projected")}
        </div>
      `)}
      ${when(p.metrics.savedByRateMovement !== 0, () => html`
        <p class="field-hint">
          <!-- R22.4: a rate cut is not the household's achievement. -->
          Of that, ${formatPaise(p.metrics.savedByAction)} came from what you did —
          extra payments and prepayments — and
          ${formatPaise(p.metrics.savedByRateMovement)} from the rate moving.
        </p>
      `)}
      <p class="field-hint">
        ${repaidSinceSanction !== null
          ? html`About ${(repaidSinceSanction * 100 / repaidBase).toFixed(0)}% of the principal is
              repaid (${formatPaise(repaidSinceSanction as Paise)} of ${formatPaise(repaidBase as Paise)}), from
              what was ${partDrawn ? "drawn" : "sanctioned"} less what you owe now.`
          : html`${p.metrics.progressPercent.toFixed(1)}% of the principal is repaid.`}
        ${when(p.metrics.emisSaved > 0 && p.outstanding > 0, () => html`
          You are ${p.metrics.emisSaved} instalments ahead of the original schedule.
        `)}
      </p>
    </section>

    ${when(opts.disbursements.length > 0, () => html`
      <section class="card">
        <h2>Disbursements</h2>
        ${opts.disbursements.map(
          (d) => html`
            <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
              <div>
                <strong>${formatPaise(d.amount)}</strong>
                <span class="faint"> · ${formatDate(d.date)}</span>
                <div class="faint">
                  ${disbursementDestination(d)}
                </div>
              </div>
            </div>
          `,
        )}
      </section>
    `)}

    ${when(p.undrawn > 0 && !loan.closed_at, () => html`
      <!-- PRINT-1 · A form with a heading; the undrawn figure is printed above. -->
      <section class="card no-print">
        <h2>Record a disbursement</h2>
        <p class="faint" style="margin-top:-.25rem">
          ${formatPaise(p.undrawn)} of the sanction is still undrawn. A tranche
          paid to a builder or dealer raises what you owe but never touches your
          budget; one credited to your account arrives as money to assign (R15).
        </p>
        <form method="post" action="/loans/${loan.id}/disburse">
          <div class="grid-2">
            <div class="field">
              <label for="d-amount">Amount</label>
              <input id="d-amount" name="amount" class="amount-input" type="text"
                     inputmode="decimal" required>
            </div>
            <div class="field">
              <label for="d-date">Date</label>
              <input id="d-date" name="date" placeholder="Today">
            </div>
          </div>
          <div class="field">
            <label for="d-dest">Where did it go?</label>
            <select id="d-dest" name="destination"
                    data-reveal="d-acct-field" data-reveal-when="budget-account">
              <option value="third-party">Paid directly to a third party (builder, dealer, institution)</option>
              <option value="budget-account">Credited to one of my accounts</option>
            </select>
          </div>
          <div class="field" id="d-acct-field" style="display:none">
            <label for="d-acct">Into which account?</label>
            <select id="d-acct" name="destination_account_id">
              ${opts.budgetAccounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
            </select>
          </div>
          <button class="button-primary" type="submit">Record it</button>
        </form>
      </section>
    `)}

    ${when(opts.rates.length > 1, () => html`
      <section class="card">
        <h2>Rate history</h2>
        ${opts.rates.map(
          (r) => html`
            <div class="row-between" style="padding:.4rem 0;border-top:1px solid var(--border)">
              <span>${r.annual_rate_pct}%</span>
              <span class="faint">from ${formatDate(r.effective_from)}</span>
            </div>
          `,
        )}
      </section>
    `)}

    <section class="card" id="payments">
      <h2>Payments</h2>
      ${opts.payments.length === 0
        ? html`<p class="faint">Nothing recorded yet.</p>`
        : html`
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col" class="num">Paid</th>
                    <th scope="col" class="num">Principal</th>
                    <th scope="col" class="num">Interest</th>
                    <th scope="col">Kind</th>
                    ${when(removable.size > 0, () => html`<th scope="col"><span class="sr-only">Remove</span></th>`)}
                  </tr>
                </thead>
                <tbody>
                  ${opts.payments.map(
                    (payment) => html`
                      <tr>
                        <td>${formatDate(payment.date)}</td>
                        <td class="num amount">${formatPaise(payment.amount)}</td>
                        <td class="num amount">
                          ${formatPaise(payment.principal)}
                          ${when(payment.estimated === 1, () => html`
                            <!-- R18.3: estimated splits are distinct everywhere. -->
                            <span class="chip chip-warning">estimated</span>
                          `)}
                        </td>
                        <td class="num amount">${formatPaise(payment.interest)}</td>
                        <td>${isMoratoriumCapitalisation(payment) ? "moratorium interest added" : payment.kind}</td>
                        ${when(removable.size > 0, () => html`
                          <td>
                            ${when(removable.has(payment.id), () => html`
                              <!-- DEC-T31-3: at any age; Activity's undo ends after thirty days. -->
                              <form method="post" action="/loans/${loan.id}/payments/${payment.id}/remove">
                                <button type="submit" class="button-small"
                                  aria-label="Remove the ${formatPaise(payment.amount)} ${payment.kind} of ${formatDate(payment.date)}">Remove</button>
                              </form>
                            `)}
                          </td>
                        `)}
                      </tr>
                    `,
                  )}
                </tbody>
              </table>
            </div>
            ${when(removable.size > 0, () => html`
              <p class="faint">
                Remove takes a payment back with the money it moved in the bank or on the card (and any
                GST line recorded with it), so you can record it again correctly. It works however old
                the payment is.
              </p>
            `)}
          `}
    </section>

    ${renderSchedule(p.schedule, loan.id, { gst: p.interestGst })}
  `;
}

/**
 * R17.2 · The schedule viewable in full, not just summarised, and exportable.
 *
 * EMI-GST-1 · For a card EMI, each row also shows the GST charged on its
 * interest — a line of its own on the statement, not part of the instalment,
 * so the amortisation columns are the bank's as they were.
 */
function renderSchedule(
  schedule: Schedule, loanId: string,
  opts: { gst?: LoanProjection["interestGst"] } = {},
): SafeHtml {
  if (schedule.instalments.length === 0) return raw("");
  const gst = opts.gst ?? null;
  return html`
    <section class="card">
      <div class="row-between">
        <h2>Projected schedule</h2>
        <a class="button button-small" href="/loans/${loanId}/schedule.csv">Export CSV</a>
      </div>
      <p class="faint" style="margin-top:-.25rem">
        ${schedule.months} instalments to closure, ${formatCompact(schedule.totalInterest)} of
        interest still to pay${when(gst, () => html`, and ${formatCompact(gst!.remaining)} of ${GST_PCT}% GST
        on it, charged beside each instalment`)}. Every row is projected until the lender confirms it.
      </p>
      <div class="table-scroll" style="max-height:24rem;overflow-y:auto">
        <table>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Due</th>
              <th scope="col" class="num">Opening</th>
              <th scope="col" class="num">Instalment</th>
              <th scope="col" class="num">Principal</th>
              <th scope="col" class="num">Interest</th>
              ${when(gst !== null, () => html`<th scope="col" class="num">GST ${GST_PCT}%</th>`)}
              <th scope="col" class="num">Closing</th>
            </tr>
          </thead>
          <tbody>
            ${schedule.instalments.slice(0, 360).map(
              (i) => html`
                <tr>
                  <td>${i.number}</td>
                  <td>${i.dueDate ? formatDate(i.dueDate) : "—"}</td>
                  <td class="num amount">${formatPaise(i.opening)}</td>
                  <td class="num amount">${formatPaise(i.payment)}</td>
                  <td class="num amount">${formatPaise(i.principal)}</td>
                  <td class="num amount">${formatPaise(i.interest)}</td>
                  ${when(gst !== null, () => html`
                    <td class="num amount">${formatPaise(gstOnInterest(i.interest))}</td>
                  `)}
                  <td class="num amount">${formatPaise(i.closing)}</td>
                </tr>
              `,
            )}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// R19 · The prepayment comparison — the centrepiece
// ---------------------------------------------------------------------------

export function renderPrepaymentComparison(opts: {
  /** Null when what was typed could not be priced; `error` says why. */
  comparison: PrepaymentComparison | null;
  loan?: Loan | null;
  amount: Paise;
  atMonth: number;
  /**
   * DEC-W30-13 · On a loan's own page: the date the prepayment will be
   * recorded on, which is the date the figures are worked out at. The
   * calculator keeps "at instalment number".
   */
  recordedOn?: IsoDate;
  action: string;
  /**
   * UI-PASS-12 · The calculator's own loan, as shown in the table. The three
   * fields were left empty and required while the table priced ₹50,00,000 at
   * 8.5% over 240 months, so changing only the prepayment was refused by the
   * browser — and a refusal from the server was a bare error page that threw
   * every typed figure away. `typed` echoes what was entered, as entered.
   */
  calculator?: { principal: Paise; rate: number; months: number };
  typed?: Partial<Record<"amount" | "at_month" | "principal" | "rate" | "months", string>>;
  error?: string | null;
  /** R19.4: a lump sum cannot silently drain envelopes. */
  fundingSources?: { id: string; name: string; balance: Paise }[];
  /** LOANS-40 · Shown beside the "Ready to Assign" source. */
  readyToAssign?: Paise;
  emergencyFundWarning?: string | null;
}): SafeHtml {
  const c = opts.comparison;

  return html`
    <h1>${opts.loan ? `Prepay ${opts.loan.nickname || opts.loan.lender}` : "What would a prepayment buy?"}</h1>

    <div class="card">
      <form method="post" action="${opts.action}" data-no-retry="true">
        <input type="hidden" name="preview" value="1">
        <div class="grid-2">
          <div class="field">
            <label for="amount">Prepayment</label>
            <input id="amount" name="amount" class="amount-input" type="text" inputmode="decimal"
                   value="${opts.typed?.amount ?? (opts.amount / 100).toFixed(2)}">
          </div>
          ${opts.recordedOn
            ? html`<p class="field-hint" style="align-self:end">
                Worked out as paid on ${formatDate(opts.recordedOn)}, the date it will be recorded on,
                before the next instalment.
              </p>`
            : html`<div class="field">
                <label for="at_month">At instalment number</label>
                <input id="at_month" name="at_month" type="number" min="1"
                       value="${opts.typed?.at_month ?? String(opts.atMonth)}">
              </div>`}
        </div>
        ${when(!opts.loan, () => html`
          <div class="grid-2">
            <div class="field">
              <label for="principal">Loan amount</label>
              <input id="principal" name="principal" class="amount-input" type="text" inputmode="decimal" required
                     value="${opts.typed?.principal ?? (opts.calculator ? (opts.calculator.principal / 100).toFixed(2) : "")}">
            </div>
            <div class="field">
              <label for="rate">Rate (% per year)</label>
              <input id="rate" name="rate" type="text" inputmode="decimal" required
                     value="${opts.typed?.rate ?? (opts.calculator ? String(opts.calculator.rate) : "")}">
            </div>
          </div>
          <div class="field">
            <label for="months">Tenure in months</label>
            <input id="months" name="months" type="number" min="1" required
                   value="${opts.typed?.months ?? (opts.calculator ? String(opts.calculator.months) : "")}">
          </div>
        `)}
        ${when(opts.error, () => html`<p class="notice notice-error" role="alert">${opts.error}</p>`)}
        <button type="submit">Recalculate</button>
      </form>
    </div>
    ${when(c, () => comparisonBody(opts, c!))}
  `;
}

function comparisonBody(
  opts: Parameters<typeof renderPrepaymentComparison>[0],
  c: PrepaymentComparison,
): SafeHtml {
  return html`

    <!-- R19.2: both outcomes side by side, before anything is committed. -->
    <div class="card">
      <h2>What this buys</h2>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col"></th>
              <th scope="col" class="num">
                ${when(opts.loan, () => html`
                  <input type="radio" id="mode-tenure" name="mode" value="tenure"
                         form="prepay-record" checked>
                `)}
                <label for="mode-tenure">Reduce the tenure</label>
                <span class="chip chip-positive">default</span>
              </th>
              <th scope="col" class="num">
                ${when(opts.loan, () => html`
                  <input type="radio" id="mode-emi" name="mode" value="emi" form="prepay-record">
                `)}
                <label for="mode-emi">Reduce the EMI</label>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Instalment after</th>
              <td class="num amount">${formatPaise(c.reduceTenure.emiAfter)} <span class="faint">unchanged</span></td>
              <td class="num amount">${formatPaise(c.reduceEmi.emiAfter)}</td>
            </tr>
            <tr>
              <th scope="row">Instalments left</th>
              <td class="num">${c.reduceTenure.months} <span class="faint">−${c.reduceTenure.emisSaved}</span></td>
              <td class="num">${c.reduceEmi.months} <span class="faint">unchanged</span></td>
            </tr>
            <tr>
              <th scope="row">Lifetime interest</th>
              <td class="num amount">${formatPaise(c.reduceTenure.lifetimeInterest)}</td>
              <td class="num amount">${formatPaise(c.reduceEmi.lifetimeInterest)}</td>
            </tr>
            <tr>
              <th scope="row">Interest saved</th>
              <td class="num amount amount-positive"><strong>${formatPaise(c.reduceTenure.interestSaved)}</strong></td>
              <td class="num amount amount-positive">${formatPaise(c.reduceEmi.interestSaved)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- R19.3: the reason, in one line, with the household's own numbers. -->
      <p class="notice notice-success" style="margin-top:1rem">${c.recommendation}</p>

      ${when(opts.emergencyFundWarning, () => html`
        <!-- R19.6: warn, never block (P2). -->
        <p class="notice notice-warning">${opts.emergencyFundWarning}</p>
      `)}
    </div>

    ${when(opts.loan, () => html`
      <form method="post" action="${opts.action}" class="card" id="prepay-record">
        <input type="hidden" name="amount" value="${(opts.amount / 100).toFixed(2)}">

        <!--
          B115 · The choice is made in the table above, against the column that
          prices it — the radios belong to this form through their form-id
          attribute. It used to be a dropdown here, repeating both options in
          words, and then the answer was written into the note and thrown away:
          every prepayment reduced the instalment, including the one the app had
          just recommended taking as months.
        -->
        <p class="field-hint">
          Pick a column above. Reducing the tenure closes
          ${c.reduceTenure.emisSaved} instalments early; reducing the EMI pays
          ${formatPaise(c.reduceTenure.emiAfter - c.reduceEmi.emiAfter)} less each
          month and keeps the closure date.
        </p>

        <!--
          LOANS-40 · Always asked: "Ready to Assign" now assigns the lump sum to
          the loan's envelope (it used to move nothing and leave that envelope
          overspent), so it is a real choice even when no envelope holds money.
        -->
        <div class="field">
          <label for="funding">Where is the money coming from?</label>
          <select id="funding" name="funding_category_id">
            <option value="">Ready to Assign${opts.readyToAssign !== undefined
              ? html` — ${formatPaise(opts.readyToAssign)}` : ""}</option>
            ${(opts.fundingSources ?? []).map(
              (s) => html`<option value="${s.id}">${s.name} — ${formatPaise(s.balance)}</option>`,
            )}
          </select>
          <p class="field-hint">
            Say where it comes from, so no envelope is drained without a
            record. Ready to Assign is assigned to the loan's envelope first,
            and refused if it holds less than the prepayment.
          </p>
        </div>

        <div class="field">
          <label for="charge">Prepayment charge <span class="faint">(if any)</span></label>
          <input id="charge" name="charge" class="amount-input" type="text" inputmode="decimal" placeholder="0.00">
        </div>

        <button class="button-primary" type="submit">Record this prepayment</button>
        <a class="button button-quiet" href="/loans/${opts.loan!.id}">Cancel</a>
      </form>
    `)}
  `;
}

// ---------------------------------------------------------------------------
// R20 · Rate reset
// ---------------------------------------------------------------------------

export function renderRateReset(opts: {
  loan: Loan;
  options: RateResetOptions;
  effectiveFrom: IsoDate;
  /** Which option is selected, so a preview round-trip does not lose it. */
  keep: "tenure" | "emi";
}): SafeHtml {
  const o = opts.options;
  const changed = o.newRatePct !== o.oldRatePct;
  return html`
    <h1>Rate change &middot; ${opts.loan.nickname || opts.loan.lender}</h1>
    <p class="muted">
      ${o.oldRatePct}% → ${o.newRatePct}% on an outstanding balance of
      ${formatPaise(o.outstanding)}.
    </p>

    <!--
      B71 · This comparison was built and rendered by nobody: recordRateChange
      existed, rateResetOptions existed, this component existed, and no route
      tied them together. A repo-linked home loan resets several times a year,
      so the app modelled the most common event in an Indian loan and offered no
      way to enter it.

      B114 · Then the route existed and the screen still could not be used. The
      options were priced off the rate in the query string, which nothing on the
      page could change, so typing the new rate into the form left the table
      answering a question about the old one. And the two options were a table,
      not a choice — there was no way to say which you had taken, and recording
      the change always did the same thing. A screen whose entire purpose is a
      decision has to let you make it.
    -->
    <form method="post" action="/loans/${opts.loan.id}/rate">
      <div class="card">
        <h2>The new rate</h2>
        <div class="grid-2">
          <div class="field">
            <label for="rate-new">New rate (% a year)</label>
            <input id="rate-new" name="annual_rate_pct" inputmode="decimal" required
                   value="${o.newRatePct}">
          </div>
          <div class="field">
            <label for="rate-from">Effective from</label>
            <input type="date" id="rate-from" name="effective_from" required
                   value="${opts.effectiveFrom}">
          </div>
        </div>
        <div class="row">
          <button class="button" type="submit" formmethod="get">Work out what it does</button>
        </div>
        <p class="field-hint">
          ${changed
            ? html`The options below are worked out at ${o.newRatePct}%.`
            : html`The options below are worked out at the rate you are on now — put the
                   new one in and work it out before choosing.`}
        </p>
      </div>

      <div class="card">
        <h2>Your options</h2>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col"></th>
                <th scope="col">Option</th>
                <th scope="col" class="num">Instalment</th>
                <th scope="col" class="num">Instalments left</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <input type="radio" id="keep-emi" name="keep" value="emi"
                         ${opts.keep === "emi" ? "checked" : ""}>
                </td>
                <th scope="row">
                  <label for="keep-emi">Keep the instalment, let the tenure move</label>
                </th>
                <td class="num amount">${formatPaise(o.keepEmi.emi)} <span class="faint">unchanged</span></td>
                <td class="num">
                  ${o.keepEmi.months}
                  <span class="faint">${o.keepEmi.monthsDelta >= 0 ? "+" : ""}${o.keepEmi.monthsDelta}</span>
                </td>
              </tr>
              <tr>
                <td>
                  <input type="radio" id="keep-tenure" name="keep" value="tenure"
                         ${opts.keep === "tenure" ? "checked" : ""}>
                </td>
                <th scope="row">
                  <label for="keep-tenure">Keep the tenure, let the instalment move</label>
                </th>
                <td class="num amount">
                  ${formatPaise(o.keepTenure.emi)}
                  <span class="faint">${o.keepTenure.emiDelta >= 0 ? "+" : ""}${formatPaise(o.keepTenure.emiDelta)}</span>
                </td>
                <td class="num">${o.keepTenure.months} <span class="faint">unchanged</span></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="field-hint">
          Lenders are required to offer both, plus switching to a fixed rate and
          prepaying. Whichever you pick, the instalment must always cover the
          month's interest — and the loan's envelope is re-targeted to match.
        </p>
      </div>

      <div class="card">
        <h2>Record it</h2>
        <div class="field">
          <label for="rate-note">Note (optional)</label>
          <input id="rate-note" name="note" placeholder="Repo rate cut, letter dated 3 Sept">
        </div>
        <p class="field-hint">
          Recording the change re-derives the schedule from that date. What you
          actually owe does not change — only how the remaining instalments split,
          and how many of them there are.
        </p>
        <div class="row">
          <button class="button-primary" type="submit">Record the rate change</button>
          <a class="button button-quiet" href="/loans/${opts.loan.id}">Cancel</a>
        </div>
      </div>
    </form>
  `;
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

export function renderNewLoanForm(opts: {
  members?: { id: string; name: string }[];
  accounts: { id: string; name: string }[];
  error?: string | null;
}): SafeHtml {
  return html`
    <h1>Add a loan</h1>
    ${when(opts.error, () => html`<p class="notice notice-error">${opts.error}</p>`)}

    <form method="post" action="/loans/new" class="card">
      ${renderHolderFields(opts.members ?? [])}
      <div class="grid-2">
        <div class="field">
          <label for="lender">Lender</label>
          <input id="lender" name="lender" required placeholder="Axis Bank">
        </div>
        <div class="field">
          <label for="nickname">What you call it <span class="faint">(optional)</span></label>
          <input id="nickname" name="nickname" placeholder="Personal loan">
        </div>
      </div>

      <div class="field">
        <label for="loan_type">Type</label>
        <select id="loan_type" name="loan_type" required>
          ${Object.entries(LOAN_TYPE_LABELS).map(
            ([value, label]) => html`<option value="${value}">${label}</option>`,
          )}
        </select>
      </div>

      <fieldset>
        <legend>How the interest is charged</legend>
        <div class="field">
          <label for="interest_model">Interest model</label>
          <select id="interest_model" name="interest_model" required
                  data-reveal="moratorium-field" data-reveal-when="moratorium" data-reveal-prefix>
            <option value="reducing">Reducing balance — interest on what you still owe</option>
            <option value="flat">Flat rate — interest on the original amount, for the whole term</option>
            <option value="moratorium-serviced">Moratorium, interest serviced — pay interest during, principal later</option>
            <option value="moratorium-capitalised">Moratorium, interest capitalised — pay nothing during, it rolls into principal</option>
          </select>
          <p class="field-hint">
            <strong>Check your sanction letter.</strong> Personal, car and gold loans
            are often quoted flat, and a flat rate is close to double what it sounds
            like — 9% flat is about 15.7% in reducing-balance terms. A moratorium is
            common on education loans and under-construction homes: servicing the
            interest keeps the principal flat, while capitalising it rolls the unpaid
            interest into what you owe — far more expensive, and worth seeing before
            you choose it.
          </p>
        </div>
        <div class="field" id="moratorium-field" style="display:none">
          <label for="moratorium_months">Moratorium length in months</label>
          <input id="moratorium_months" name="moratorium_months" type="text"
                 inputmode="numeric" placeholder="e.g. 48">
        </div>
      </fieldset>

      <div class="grid-2">
        <div class="field">
          <label for="sanctioned">Sanctioned amount</label>
          <input id="sanctioned" name="sanctioned" class="amount-input" type="text" inputmode="decimal" required>
        </div>
        <div class="field">
          <label for="annual_rate">Rate (% per year)</label>
          <input id="annual_rate" name="annual_rate" type="text" inputmode="decimal" required placeholder="8.5">
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label for="tenure_months">Tenure in months</label>
          <input id="tenure_months" name="tenure_months" type="number" min="1" required>
        </div>
        <div class="field">
          <label for="sanction_date">Sanctioned on</label>
          <input id="sanction_date" name="sanction_date" type="date">
        </div>
      </div>

      <fieldset>
        <legend>Already part-way through?</legend>
        <div class="grid-2">
          <div class="field">
            <label for="current_outstanding">What you owe today</label>
            <input id="current_outstanding" name="current_outstanding" class="amount-input"
                   type="text" inputmode="decimal">
          </div>
          <div class="field">
            <label for="history_from">History known from</label>
            <input id="history_from" name="history_from" type="date">
          </div>
        </div>
        <p class="field-hint">
          If you don't have the full history, lifetime figures will be labelled
          "from" that date rather than presented as complete.
        </p>
        <p class="field-hint">
          <!-- UI-12 / LOAN-1 · Said before the loan is saved, not discovered after. -->
          <strong>Started before today?</strong> Needed if the first instalment is already
          past (or, with no first instalment date, the loan was sanctioned more than a month
          ago): take it from your lender's app or latest statement. Enter the tenure as the
          full tenure on the sanction letter; the instalments already due are counted as gone,
          and what you owe is spread over the rest.
        </p>
      </fieldset>

      <!--
        R15 · Where the money went. The two cases are genuinely different and the
        household knows which it had: a car or education loan is paid straight to
        the dealer or the institution and the budget never sees a rupee, while a
        personal loan lands in an account and is income to assign.
      -->
      <fieldset>
        <legend>Where did the money go?</legend>
        <div class="grid-2">
          <div class="field">
            <label for="disbursement_destination">It was paid</label>
            <select id="disbursement_destination" name="disbursement_destination">
              <option value="">Don't record it</option>
              <option value="third-party">Straight to the seller or institution</option>
              <option value="budget-account">Into one of our accounts</option>
            </select>
          </div>
          <div class="field">
            <label for="disbursement_account_id">Into which account</label>
            <select id="disbursement_account_id" name="disbursement_account_id">
              <option value="">—</option>
              ${opts.accounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
            </select>
          </div>
        </div>
        <p class="field-hint">
          Paid to a seller, the debt goes up and your budget is untouched. Paid
          into an account, the money arrives in Ready to Assign like any income.
          Only recorded if you said what you owe today, above.
        </p>
      </fieldset>

      <div class="grid-2">
        <div class="field">
          <label for="first_instalment_date">First instalment due</label>
          <input id="first_instalment_date" name="first_instalment_date" type="date">
        </div>
        <div class="field">
          <label for="repayment_account_id">Paid from</label>
          <select id="repayment_account_id" name="repayment_account_id">
            <option value="">Choose later</option>
            ${opts.accounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
          </select>
        </div>
      </div>

      <button class="button-primary" type="submit">Add the loan</button>
    </form>
  `;
}

export function renderRecordInstalment(opts: {
  projection: LoanProjection;
  accounts: { id: string; name: string; isCard?: boolean }[];
  today: IsoDate;
}): SafeHtml {
  const p = opts.projection;
  const next = p.schedule.instalments[0];

  return html`
    <h1>Record an instalment</h1>
    <p class="muted">${p.loan.nickname || p.loan.lender} · ${formatPaise(p.outstanding)} outstanding</p>

    ${when(next, () => html`
      <p class="notice notice-info">
        The projection expects ${formatPaise(next!.payment)} —
        ${formatPaise(next!.principal)} principal and ${formatPaise(next!.interest)} interest.
        Enter the lender's own split if you have it; otherwise this one is used and
        marked estimated until confirmed.
        ${when(p.interestGst !== null, () => html`
          The bank also charges ${GST_PCT}% GST on the interest —
          ${formatPaise(gstOnInterest(next!.interest))} on this one — and it is recorded
          as its own line beside the instalment.
        `)}
      </p>
    `)}

    <form method="post" action="/loans/${p.loan.id}/pay" class="card">
      <div class="grid-2">
        <div class="field">
          <label for="amount">Amount paid</label>
          <input id="amount" name="amount" class="amount-input" type="text" inputmode="decimal"
                 required value="${next ? (next.payment / 100).toFixed(2) : ""}">
        </div>
        <div class="field">
          <label for="date">Date</label>
          <input id="date" name="date" type="text" value="${formatDate(opts.today)}">
        </div>
      </div>

      <fieldset>
        <legend>The lender's split <span class="faint">(optional)</span></legend>
        <div class="grid-2">
          <div class="field">
            <label for="principal">Principal</label>
            <input id="principal" name="principal" class="amount-input" type="text" inputmode="decimal">
          </div>
          <div class="field">
            <label for="interest">Interest</label>
            <input id="interest" name="interest" class="amount-input" type="text" inputmode="decimal">
          </div>
        </div>
        <p class="field-hint">
          Leave both blank to use the projection. With only one, the other is the
          rest of the payment. The lender's figures are always authoritative where
          you have them.
        </p>
      </fieldset>

      <div class="field">
        <label for="from_account_id">
          ${p.loan.loan_type === "credit-card-emi" ? "Charged to" : "Paid from"}
        </label>
        <select id="from_account_id" name="from_account_id">
          <option value="">Don't record the money moving</option>
          ${opts.accounts.map(
            (a) => html`
              <option value="${a.id}" ${raw(a.id === p.loan.repayment_account_id ? "selected" : "")}>
                ${a.name}${a.isCard ? " (on the card)" : ""}
              </option>
            `,
          )}
        </select>
        ${when(p.loan.loan_type === "credit-card-emi", () => html`
          <!--
            06 §7.4 · The instalment is on the card statement, not a bank debit.
            Recording it against the card spends this plan's envelope and moves
            the money into the card's payment envelope, so it is budgeted once.
          -->
          <p class="field-hint">
            The bank charges this to the card, so record it there. It comes out of
            this plan's envelope and lands in the card's, ready to clear the bill —
            you fund it once.
          </p>
        `)}
      </div>

      <button class="button-primary" type="submit">Record it</button>
      <a class="button button-quiet" href="/loans/${p.loan.id}">Cancel</a>
    </form>
  `;
}

/**
 * B51 · Record a lender's statement to resolve drift (R18.8).
 *
 * The drift warning's "Resolve it" link pointed at `/loans/:id/statement`,
 * which had no route. `recordLoanStatement` already existed — this is the form
 * it needed. Entering the lender's own outstanding recomputes the drift.
 */
export function renderLoanStatementForm(opts: {
  projection: LoanProjection;
  today: IsoDate;
}): SafeHtml {
  const p = opts.projection;
  return html`
    <h1>Record a lender statement</h1>
    <p class="muted">${p.loan.nickname || p.loan.lender}</p>
    <p class="notice notice-info">
      This app currently computes <strong>${formatPaise(p.outstanding)}</strong> outstanding.
      Enter what the lender's latest statement says, and the difference (if any) is shown
      as drift with its likely causes — a mid-cycle rate reset, part-month interest, fees
      added to principal, or a value-date difference.
    </p>
    <form method="post" action="/loans/${p.loan.id}/statement" class="card">
      <div class="grid-2">
        <div class="field">
          <label for="lender_outstanding">Lender's outstanding</label>
          <input id="lender_outstanding" name="lender_outstanding" class="amount-input"
                 type="text" inputmode="decimal" autocomplete="off" required autofocus
                 placeholder="0.00">
        </div>
        <div class="field">
          <label for="as_of">Statement date</label>
          <input id="as_of" name="as_of" type="date" autocomplete="off"
                 value="${opts.today}">
        </div>
      </div>
      <fieldset>
        <legend>If the statement shows them <span class="faint">(optional)</span></legend>
        <div class="grid-2">
          <div class="field">
            <label for="interest_paid_ytd">Interest paid this financial year</label>
            <input id="interest_paid_ytd" name="interest_paid_ytd" class="amount-input"
                   type="text" inputmode="decimal" autocomplete="off">
          </div>
          <div class="field">
            <label for="instalments_remaining">Instalments remaining</label>
            <input id="instalments_remaining" name="instalments_remaining" type="text"
                   inputmode="numeric" autocomplete="off">
          </div>
        </div>
      </fieldset>
      <button class="button-primary" type="submit">Record statement</button>
      <a class="button button-quiet" href="/loans/${p.loan.id}">Cancel</a>
    </form>
  `;
}

/** The holder's name, when the household has more than one person to distinguish. */
function holderNameOf(opts: {
  members?: { id: string; name: string }[];
  holderMemberId?: string | null;
}): string | null {
  if ((opts.members ?? []).length < 2 || !opts.holderMemberId) return null;
  return (opts.members ?? []).find((m) => m.id === opts.holderMemberId)?.name ?? null;
}
