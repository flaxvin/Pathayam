/**
 * The tax estimate screen.
 *
 * Reverses `02` N15 deliberately (decisions log Q31), and the whole design of
 * this page is about making that reversal safe. It shows both regimes side by
 * side, every figure that went into each, and — prominently, not in a footer —
 * what it does not model. An estimate that hides its own limits is the kind
 * that gets trusted past them.
 */

import { offers } from "../offers.ts";
import type { Features } from "../../features.ts";
import { html, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatFiscalYear, formatDate } from "../../core/dates.ts";
import type {
  TaxEstimate, RegimeEstimate, Deductions, AdvanceInstalment, TaxPayment, TaxPaid, Settlement,
} from "../../domain/tax.ts";
import { hraFiftyPercentCities } from "../../domain/tax.ts";
import { formatTaxYear, sectionLabel as sec, formLabel, itrFormHint } from "../../domain/tax-year.ts";
import type { GainsTax } from "../../domain/capital-gains-tax.ts";
import type { HarvestHint } from "../../domain/ltcg-harvest.ts";
import { formatPrice, UNIT_SCALE } from "../../portfolio/holdings.ts";
import type { HomeLoanInterest } from "../../domain/home-loan-interest.ts";
import type { PolicyTaxSuggestion } from "../../domain/insurance.ts";
import { renderPolicySuggestion } from "./insurance.ts";
import type { AisSummary } from "../../domain/ais.ts";
import type { BroughtForward } from "../../domain/tax-losses-store.ts";
import { lastYearUsable, type GainHead } from "../../domain/tax-losses.ts";
import type { TaxInterest, Deadline, MonthlyInterest } from "../../domain/tax-interest.ts";
import type { DepositTdsProjection } from "../../domain/deposit-tds.ts";
import { GRANT_KIND_LABELS, unitsText, type ForeignIncome } from "../../domain/equity-comp.ts";
import { renderResidenceTax, type ResidenceTaxProps } from "./residence.ts";

export interface TaxPageProps {
  /** PLAN-1 · Omitted is everything on. */
  features?: Features;
  fy: number;
  gross: Paise;
  /** What the ledger has, before the person overrode it. */
  ledgerIncome: Paise;
  /**
   * E5 · The accounts that figure was summed from, with what each brought in —
   * only accounts the member can see. Omitted or empty shows no list.
   */
  ledgerIncomeAccounts?: { name: string; amount: Paise }[];
  deductions: Deductions;
  estimate: TaxEstimate | null;
  advance: AdvanceInstalment[];
  /**
   * ENGINE-P3 · The section that frees a resident senior citizen with no
   * business income from advance tax, when the date of birth in Settings
   * makes the member one and the instalments would otherwise show; else null.
   */
  advanceSeniorExempt?: string | null;
  /** Null when the year's gains rates are not in the app; `gainsRefusal` says so. */
  gains: GainsTax | null;
  /** TAX-FY25-1 · Why gains could not be computed for this year. */
  gainsRefusal?: string | null;
  /** TAX-FY25-1 · Why there is no estimate for an older year whose slabs are not in the app. */
  slabsRefusal?: string | null;
  staleWarning: string | null;
  ratesVerifiedOn: string;
  ratesSource: string;
  availableYears: number[];
  /** INSURANCE-1 · What the member's policies put toward 80C and 80D this year. */
  fromPolicies?: PolicyTaxSuggestion;
  /** Whether the figures below were filled in from them (not yet saved). */
  applyPolicies?: boolean;
  /** DEC-W30-16 · The 80D senior box is ticked from the member's date of birth, not from a saved tick. */
  s80dSeniorFromDob?: boolean;
  /** TAX-1 · Home loan interest the ledger accrued in the year, loan by loan. */
  homeLoan: HomeLoanInterest;
  /** The person's own 24(b) figure, or null to use the ledger's. */
  s24bOverride: Paise | null;
  /** TAX-2 · Advance and self-assessment tax paid, and the totals. */
  payments: TaxPayment[];
  paid: TaxPaid;
  settlement: { old: Settlement; new: Settlement } | null;
  /** TAX-3 · The year's advance-tax threshold. */
  advanceThreshold: Paise;
  /** HARVEST-1 · The s112A exemption left this year; null for any other year. */
  harvest?: HarvestHint | null;
  /** TAX-AIS · The member's own AIS for the year, as figures, or null. */
  fromAis?: AisSummary | null;
  /** Whether the gross and TDS below were raised to the AIS's (not yet saved). */
  applyAis?: boolean;
  /**
   * TAX-61 · With no AIS, the TDS banks are projected to deduct from deposit
   * interest, when it is more than the saved TDS; null otherwise.
   */
  depositTdsOffer?: Paise | null;
  /** TAX-61 · Whether the TDS box below was raised to that figure (not yet saved). */
  applyDepositTds?: boolean;
  /** DEC-W23-8 · The projected bank TDS the "salary TDS only" tick box adds on saving; null when it is not offered. */
  depositTdsOnTop?: Paise | null;
  /** What the form's gross and TDS boxes show: the saved figures, or the AIS's when applied. */
  formGross?: Paise;
  formTds?: Paise;
  /**
   * DECA-1 · With an AIS, how the saved gross was split for the estimate:
   * salary (what the standard deduction is capped at), the AIS's interest and
   * dividends, and whether the member is a senior citizen (null: no date of
   * birth saved).
   */
  aisSplit?: { salary: Paise; other: Paise; senior: boolean | null } | null;
  /** Why the last upload was not imported. */
  aisError?: string | null;
  /** Why uploading is off here (the demo), or null. */
  aisDisabled?: string | null;
  /** LOSSES-1 · Capital losses brought into the year, entered and worked out. */
  lossesBroughtForward?: BroughtForward;
  /** TAX-5 · Interest under 234A/B/C on the lower regime's figure; null with no estimate. */
  interest?: TaxInterest | null;
  /** TAX-5 · The filing date saved for the year, or null. */
  filingDate?: string | null;
  /** FORM121-1 · Projected TDS on deposit interest, by bank. */
  depositTds?: DepositTdsProjection | null;
  /**
   * TAX-40 · FD/RD interest in gross income: projected from the deposits'
   * terms, and the figure used (the member's own when saved). Null with an
   * AIS imported for the year, whose figures win.
   */
  depositInterest?: {
    projected: Paise; used: Paise; own: boolean;
    /** TAX-60 · Periodic-payout deposits left out because the ledger gross already holds their payouts. */
    inLedger?: { interest: Paise; names: string[] };
  } | null;
  /** PRIV-64 · Deposits held jointly, whose interest is in nobody's estimate. */
  jointDeposits?: { accountId: string; name: string; interest: Paise }[];
  form121Hint?: string | null;
  /** TAX-6 · The year's dates. */
  deadlines?: Deadline[];
  /** RSU-1 · Perquisite on employee shares, and foreign dividends, for the year. */
  foreignIncome?: ForeignIncome | null;
  /** NRI-1/2, EPF-2 · Residence, NRE/NRO/FCNR interest and PF interest over the limit. */
  residenceTax?: ResidenceTaxProps | null;
}

/**
 * TAX-FY25-1 · The rate a head was taxed at, from the rules that taxed it. In
 * a year split by sale date (2024-25, on 23 July 2024) each side that had a
 * gain is named with its own rate.
 */
function rateOf(
  g: GainsTax, head: "equityLong" | "equityShort" | "otherLong",
  bp: "equityLongBp" | "equityShortBp" | "otherLongBp",
): string {
  const pct = (n: number): string => `${n / 100}%`;
  if (g.byPeriod.length === 1) return pct(g.byPeriod[0]!.rules[bp]);
  const used = g.byPeriod.map((p, i) => ({ p, next: g.byPeriod[i + 1] })).filter(({ p }) => p[head] !== 0);
  return used.map(({ p, next }) => next
    ? `${pct(p.rules[bp])} sold before ${formatDate(next.from)}`
    : `${pct(p.rules[bp])} sold from ${formatDate(p.from)}`).join(", ");
}

function row(label: string, value: Paise, opts: { muted?: boolean; strong?: boolean } = {}): SafeHtml {
  return html`
    <tr>
      <td class="${opts.muted ? "faint" : ""}">${opts.strong ? html`<strong>${label}</strong>` : label}</td>
      <td class="amount">
        ${opts.strong ? html`<strong>${formatPaise(value)}</strong>` : formatPaise(value)}
      </td>
    </tr>
  `;
}

/**
 * ENGINE-P2 · Which of the old regime's age tables the card used, and what an
 * unknown age costs.
 */
function ageBandNote(e: RegimeEstimate): SafeHtml {
  const text = e.ageBand === "very-senior"
    ? html`Slabs for 80 or over in the year, from the date of birth saved in Settings: nothing is due on the first ₹5,00,000.`
    : e.ageBand === "senior"
      ? html`Slabs for 60 to 79 in the year, from the date of birth saved in Settings: nothing is due on the first ₹3,00,000.`
      : e.ageBand === "under-60"
        ? html`Slabs for under 60 in the year, from the date of birth saved in Settings.`
        : html`Slabs for under 60. No date of birth is saved in
            <a href="/settings#statements">Settings</a>; at 60 or over the old regime asks
            less, so save it to have it used.`;
  return html`<p class="field-hint" data-testid="age-band">${text}</p>`;
}

function regimeCard(fy: number, e: RegimeEstimate, isBetter: boolean): SafeHtml {
  return html`
    <div class="card" style="${isBetter ? "border-color:var(--good)" : ""}">
      <h2>
        ${e.regime === "new" ? "New regime" : "Old regime"}
        ${isBetter ? html`<span class="pill pill-good">Lower</span>` : html``}
      </h2>
      <p class="amount" style="font-size:1.6rem;margin:.25rem 0">
        <strong>${formatPaise(e.total)}</strong>
      </p>
      <p class="faint">${e.effectiveRatePct}% of income, gains included</p>
      <div class="table-scroll">
        <table>
          <tbody>
            ${row("Gross income", e.gross)}
            ${e.standardDeduction > 0 ? row("Standard deduction", -e.standardDeduction as Paise, { muted: true }) : html``}
            ${e.hraExempt > 0 ? row("HRA exempt", -e.hraExempt as Paise, { muted: true }) : html``}
            ${e.homeLoanInterest > 0 ? row(`Home loan interest, s${sec(fy, "24(b)")}`, -e.homeLoanInterest as Paise, { muted: true }) : html``}
            ${e.chapterViA > 0 ? row(`${sec(fy, "80C")}, ${sec(fy, "80D")} and other`, -e.chapterViA as Paise, { muted: true }) : html``}
            ${e.employerNps > 0 ? row(`Employer NPS, ${sec(fy, "80CCD(2)")}`, -e.employerNps as Paise, { muted: true }) : html``}
            ${e.interestDeduction > 0 ? row(e.interestSection === "80TTB" ? `Deposit interest, ${sec(fy, "80TTB")}` : `Savings interest, ${sec(fy, "80TTA")}`, -e.interestDeduction as Paise, { muted: true }) : html``}
            ${row("Taxable income", e.taxable, { strong: true })}
            ${row("Tax on slabs", e.taxBeforeRebate)}
            ${e.rebate > 0 ? row(`Section ${sec(fy, "87A")} rebate`, -e.rebate as Paise, { muted: true }) : html``}
            ${e.marginalRelief > 0 ? row(`Marginal relief, ${sec(fy, "87A")}`, -e.marginalRelief as Paise, { muted: true }) : html``}
            ${e.specialRateTax > 0 ? row("Capital gains, at their own rates", e.specialRateTax) : html``}
            ${e.surcharge + e.surchargeRelief > 0 ? row("Surcharge", (e.surcharge + e.surchargeRelief) as Paise) : html``}
            ${e.surchargeRelief > 0 ? row("Marginal relief on surcharge", -e.surchargeRelief as Paise, { muted: true }) : html``}
            ${row("Health and education cess", e.cess)}
            ${row("Total", e.total, { strong: true })}
          </tbody>
        </table>
      </div>
      ${e.lossSetOff && e.lossSetOff.lines.length > 0
        ? html`<p class="field-hint" data-testid="loss-set-off-note">Capital gains here are after
            ${formatPaise(e.lossSetOff.lines.reduce((t, l) => t + l.amount, 0) as Paise)} of capital losses set off;
            the working is under <a href="#losses">Capital losses</a>.</p>`
        : html``}
      ${e.homeLoanInterestAgainstGains > 0
        ? html`<p class="field-hint" data-testid="house-loss-against-gains">The home loan interest is more than
            the other income can take, so ${formatPaise(e.homeLoanInterestAgainstGains)} of it is set against
            capital gains before they are taxed (a house-property loss goes against any other income, up to
            ₹2,00,000 a year, s${fy >= 2026 ? "109" : "71"}).</p>`
        : html``}
      ${e.regime === "old" ? ageBandNote(e) : html``}
      ${e.regime === "new" && (e.chapterViA === 0)
        ? html`<p class="field-hint">The new regime allows no 80C, 80D, HRA or interest on a home you live in. Anything entered for those is ignored here, by design; employer NPS is not.</p>`
        : html``}
    </div>
  `;
}

/**
 * DECA-1 · What the estimate took from the AIS: the standard deduction capped
 * at its salary, and 80TTA or 80TTB under the old regime — saying when the
 * age was not known.
 */
function aisSplitNote(
  split: { salary: Paise; other: Paise; senior: boolean | null }, old: RegimeEstimate,
): SafeHtml {
  const interestLine = old.interestSection === "80TTB"
    ? html` Under the old regime, ${formatPaise(old.interestDeduction)} of bank and post-office
        deposit interest is deducted under 80TTB (up to ₹50,000), as the date of birth saved
        in Settings makes you 60 or over this year.`
    : old.interestSection === "80TTA"
      ? split.senior === null
        ? html` Under the old regime, ${formatPaise(old.interestDeduction)} of savings-bank
            interest is deducted under 80TTA (up to ₹10,000). No date of birth is saved in
            Settings, so the app cannot tell whether you are 60 or over; if you are, 80TTB
            allows up to ₹50,000 on all deposit interest instead — save your date of birth to
            have it used.`
        : html` Under the old regime, ${formatPaise(old.interestDeduction)} of savings-bank
            interest is deducted under 80TTA (up to ₹10,000).`
      : html``;
  return html`
    <p class="field-hint" data-testid="ais-split">
      ${split.other > 0
        ? html`From your AIS, ${formatPaise(split.salary)} of your gross income is salary and
            ${formatPaise(split.other)} is the interest and dividends it reports. The standard
            deduction is for salary only, so it is ${split.salary > 0 ? html`capped at that salary` : html`not given`}.`
        : html`Your AIS's interest and dividends are not inside your gross income, so all of it is taken as salary.`}${interestLine}
      The new regime allows neither 80TTA nor 80TTB.
    </p>
  `;
}

/** The page's own caveat, in words the printed footer repeats on paper (PRINT-1). */
const TAX_CAVEAT = "An estimate, not a return, and not advice.";

/**
 * PRINT-1 · The line the printed footer carries. The notice at the top of the
 * screen is on the first sheet only, and the second sheet of a printed estimate
 * — the capital gains, the advance tax — is the one most likely to be handed to
 * somebody on its own.
 */
export const TAX_PRINT_CAVEAT =
  `${TAX_CAVEAT} Arithmetic on the figures shown, not a computation of what is owed; check anything that matters with the Income Tax Department or an accountant.`;

export function renderTax(p: TaxPageProps): SafeHtml {
  const d = p.deductions;
  return html`
    <h1>Tax estimate · ${formatTaxYear(p.fy)}</h1>

    <div class="notice notice-warning">
      <strong>${TAX_CAVEAT}</strong>
      This is arithmetic on the figures below, under the slabs as last checked on
      ${formatDate(p.ratesVerifiedOn)}. It is not a computation of what you owe, it does not
      file anything, and it is not a substitute for an accountant. Check anything
      that matters against
      <a href="${p.ratesSource}" rel="noopener noreferrer" target="_blank">the department</a>.
    </div>

    ${p.staleWarning
      ? html`<div class="notice notice-danger"><strong>Rates may be out of date.</strong> ${p.staleWarning}</div>`
      : html``}
    ${p.slabsRefusal
      ? html`<div class="notice notice-warning"><strong>No estimate for this year.</strong> ${p.slabsRefusal}</div>`
      : html``}
    ${p.gainsRefusal
      ? html`<div class="notice notice-danger"><strong>Capital gains not computed.</strong> ${p.gainsRefusal}</div>`
      : html``}

    <form class="card" method="get" action="/tax">
      <div class="row" style="gap:1rem;align-items:flex-end;flex-wrap:wrap">
        <div class="field" style="margin:0">
          <label for="fy">Year</label>
          <select id="fy" name="fy">
            ${p.availableYears.map((y) => html`
              <option value="${y}" ${y === p.fy ? "selected" : ""}>${formatTaxYear(y)}</option>
            `)}
          </select>
        </div>
        <button type="submit">Change year</button>
      </div>
    </form>

    ${p.estimate
      ? html`
          <div class="cards-2">
            ${regimeCard(p.fy, p.estimate.old, p.estimate.better === "old")}
            ${regimeCard(p.fy, p.estimate.new, p.estimate.better === "new")}
          </div>
          <p class="lede">
            ${p.estimate.better === null
              ? html`The two come to the same figure.`
              : html`
                  The <strong>${p.estimate.better === "new" ? "new" : "old"} regime</strong>
                  is lower by <strong>${formatPaise(p.estimate.saves)}</strong> on these
                  numbers.
                `}
          </p>
          ${p.depositInterest && p.depositInterest.used > 0
            ? html`<p class="field-hint" data-testid="deposit-interest-note">
                Gross income includes ${formatPaise(p.depositInterest.used)} of interest on your fixed and
                recurring deposits${p.depositInterest.own ? ", as you entered it" : ", projected from their terms"}
                (<a href="#deposit_interest">change it</a>).
              </p>`
            : html``}
          ${p.aisSplit ? aisSplitNote(p.aisSplit, p.estimate.old) : html``}
          ${(() => {
            const hint = itrFormHint(p.fy, p.estimate, p.gains);
            return hint ? html`<p class="field-hint" data-testid="itr-hint">${hint}</p>` : html``;
          })()}
        `
      : html`<p class="muted">Enter a gross income to see an estimate.</p>`}

    ${renderAis(p)}
    ${p.residenceTax ? renderResidenceTax(p.residenceTax) : html``}

    <!--
      PRINT-1 · The one form that prints. Its inputs are the figures the
      estimate is arithmetic on, and a printed estimate without them is a total
      with nothing to check it against; on paper they read as values, not boxes.
    -->
    <form class="card print-keep" method="post" action="/tax">
      <h2>What it is working from</h2>
      <input type="hidden" name="fy" value="${p.fy}">

      <div class="field">
        <label for="gross">Gross income for the year</label>
        <input id="gross" name="gross" inputmode="decimal" value="${((p.formGross ?? p.gross) / 100).toFixed(2)}">
        ${p.applyAis && (p.formGross ?? p.gross) !== p.gross
          ? html`<p class="field-hint"><strong>Raised from ${formatPaise(p.gross)} to your AIS's salary, interest and dividends.</strong> Not saved until you press Save.</p>`
          : html``}
        <p class="field-hint">
          Your ledger shows ${formatPaise(p.ledgerIncome)} of income in this
          financial year across accounts you can see. That is money that arrived,
          which is not the same as taxable salary — it misses anything paid into
          an account this app does not hold, and it includes receipts that are
          not income at all. Money a loan paid in, and what a sale brought in,
          are already left out. A sale from your portfolio has its gain counted
          with your gains below; gold, property or anything else valued by hand
          has no cost on record here, so if you sold one at a gain, add its gain
          yourself. Correct it here; this figure is what the estimate uses.
        </p>
        ${(p.ledgerIncomeAccounts?.length ?? 0) > 0
          ? html`<p class="field-hint" data-testid="ledger-income-accounts">
              Summed from:
              ${p.ledgerIncomeAccounts!.map((a, i) => html`${i > 0 ? "; " : ""}${a.name} ${formatPaise(a.amount)}`)}.
              A shared account's money is counted in full, so take out anything
              that was not yours.
            </p>`
          : html``}
      </div>

      ${p.depositInterest === null
        ? p.fromAis
          ? html`<p class="field-hint" data-testid="deposit-interest-ais">
              Deposit interest comes from your AIS for this year, not from your deposits' terms.
            </p>`
          : html``
        : p.depositInterest && (p.depositInterest.projected > 0 || p.depositInterest.own || p.depositInterest.inLedger)
          ? html`
            <div class="field">
              <label for="deposit_interest">Deposit interest projected from terms</label>
              <input id="deposit_interest" name="deposit_interest" inputmode="decimal"
                     value="${p.depositInterest.own ? (p.depositInterest.used / 100).toFixed(2) : ""}"
                     placeholder="${(p.depositInterest.projected / 100).toFixed(2)}">
              <p class="field-hint">
                Interest on your fixed and recurring deposits in this year, worked out from
                their terms: ${formatPaise(p.depositInterest.projected)}, the figure the TDS table
                below uses. It is income from other sources under both regimes, added to the gross
                income above. Empty uses that projection; type your bank's figure to replace it,
                or 0 if your gross income above already includes it. Importing your AIS replaces it.
              </p>
              ${p.depositInterest.inLedger
                ? html`<p class="field-hint" data-testid="deposit-interest-in-ledger">
                    Left out: ${formatPaise(p.depositInterest.inLedger.interest)} from
                    ${p.depositInterest.inLedger.names.join(", ")}, which
                    ${p.depositInterest.inLedger.names.length === 1 ? "pays" : "pay"} interest out as it
                    falls due. Those payouts arrive in your accounts, so the ledger's income above already
                    holds them. Once you save a gross income of your own, every deposit is counted here
                    again; enter 0 then if your figure includes the interest.
                  </p>`
                : html``}
            </div>`
          : html``}

      ${(p.jointDeposits?.length ?? 0) > 0
        ? html`<p class="field-hint" data-testid="joint-deposits">
            ${p.jointDeposits!.map((d, i) => html`${i > 0 ? "; " : ""}<a href="/accounts/${d.accountId}">${d.name}</a> (${formatPaise(d.interest)} this year)`)}
            ${p.jointDeposits!.length === 1 ? "is" : "are"} held jointly, so ${p.jointDeposits!.length === 1 ? "its" : "their"} interest is not in anyone's
            estimate, including this one. Name a holder on the account's page, under Whose name is on it.
          </p>`
        : html``}

      <h3>Deductions</h3>
      <p class="faint">
        These apply under the old regime only. The new regime ignores them, which
        is the trade the comparison above is showing you.
      </p>

      ${p.fromPolicies ? renderPolicySuggestion({ fy: p.fy, suggestion: p.fromPolicies, applied: p.applyPolicies ?? false }) : html``}

      <div class="field">
        <label for="s80c">Section ${sec(p.fy, "80C")}</label>
        <input id="s80c" name="s80c" inputmode="decimal" value="${(d.s80c / 100).toFixed(2)}">
        <p class="field-hint">PF, ELSS, life premium, home loan principal, tuition. Capped at ₹1,50,000.</p>
      </div>

      <div class="field">
        <label for="s80d">Section ${sec(p.fy, "80D")} — yourself, spouse and children</label>
        <input id="s80d" name="s80d" inputmode="decimal" value="${(d.s80d / 100).toFixed(2)}">
        <label for="s80d_checkup" class="faint">Preventive health check-ups for them</label>
        <input id="s80d_checkup" name="s80d_checkup" inputmode="decimal" value="${((d.s80dCheckup ?? 0) / 100).toFixed(2)}">
        <label class="row" style="gap:.5rem;margin-top:.5rem">
          <input type="checkbox" name="s80d_senior" value="1" ${d.s80dSenior ? "checked" : ""}>
          One of them is a senior citizen
        </label>
        <p class="field-hint">
          Health insurance premiums. ₹25,000, or ₹50,000 where one of them is a senior
          citizen (whose medical bills count, if they are not insured).
          ${p.s80dSeniorFromDob
            ? html`<span data-testid="s80d-senior-from-dob">Ticked because the date of birth saved in
                <a href="/settings#statements">Settings</a> makes you 60 or over this year.</span>`
            : html``}
        </p>
      </div>

      <div class="field">
        <label for="s80d_parents">Section ${sec(p.fy, "80D")} — parents</label>
        <input id="s80d_parents" name="s80d_parents" inputmode="decimal" value="${((d.s80dParents ?? 0) / 100).toFixed(2)}">
        <label for="s80d_parents_checkup" class="faint">Preventive health check-ups for them</label>
        <input id="s80d_parents_checkup" name="s80d_parents_checkup" inputmode="decimal" value="${((d.s80dParentsCheckup ?? 0) / 100).toFixed(2)}">
        <label class="row" style="gap:.5rem;margin-top:.5rem">
          <input type="checkbox" name="s80d_parents_senior" value="1" ${d.s80dParentsSenior ? "checked" : ""}>
          A parent is a senior citizen
        </label>
        <p class="field-hint">
          A second ceiling of its own: ₹25,000, or ₹50,000 where a parent is a senior
          citizen. For a senior parent with no insurance, their medical bills count
          here instead. Check-ups count up to ₹5,000 in all, inside these ceilings.
        </p>
      </div>

      <div class="field">
        <label for="other">Other deductions</label>
        <input id="other" name="other" inputmode="decimal" value="${(d.other / 100).toFixed(2)}">
        <p class="field-hint">
          Anything else you claim — ${sec(p.fy, "80CCD(1B)")}, 80G, and ${sec(p.fy, "80TTA")} or ${sec(p.fy, "80TTB")} if you
          have not imported your AIS (with one, they are worked out from its
          interest: do not add them here too). Entered as one figure
          because this app does not know which is which. Home loan interest is
          not one of them any more: it has its own line below.
        </p>
      </div>

      <div class="field">
        <label for="s80ccd2">Employer NPS · section ${sec(p.fy, "80CCD(2)")}</label>
        <input id="s80ccd2" name="s80ccd2" inputmode="decimal" value="${((d.s80ccd2 ?? 0) / 100).toFixed(2)}">
        <label class="row" style="gap:.5rem;margin-top:.5rem">
          <input type="checkbox" name="s80ccd2_government" value="1" ${d.s80ccd2Government ? "checked" : ""}>
          My employer is a central or state government
        </label>
        <p class="field-hint">
          What your employer paid into your NPS account, from your ${formLabel(p.fy, "16")}. Allowed under
          both regimes: up to 14% of basic + DA under the new, 10% under the old
          (14% for a government employer). Enter Basic + DA under house rent
          allowance below, even with no HRA. Your own NPS, ${sec(p.fy, "80CCD(1B)")}, goes in other deductions.
        </p>
      </div>

      <h3>Home loan interest · section ${sec(p.fy, "24(b)")}</h3>
      ${homeLoanFields(p)}

      <h3>Tax deducted at source</h3>
      <div class="field">
        <label for="tds">TDS for the year</label>
        <input id="tds" name="tds" inputmode="decimal" value="${((p.formTds ?? p.paid.tds) / 100).toFixed(2)}">
        ${p.applyAis && (p.formTds ?? p.paid.tds) !== p.paid.tds
          ? html`<p class="field-hint"><strong>Raised from ${formatPaise(p.paid.tds)} to the TDS in your AIS.</strong> Not saved until you press Save.</p>`
          : html``}
        ${p.applyDepositTds && (p.formTds ?? p.paid.tds) !== p.paid.tds
          ? html`<p class="field-hint" data-testid="deposit-tds-applied"><strong>Raised from ${formatPaise(p.paid.tds)} to the TDS your banks are projected to deduct from deposit interest.</strong> Not saved until you press Save.</p>`
          : p.depositTdsOffer
            ? html`<p class="field-hint no-print" data-testid="deposit-tds-offer">
                Your banks are projected to deduct ${formatPaise(p.depositTdsOffer)} from your deposit
                interest this year (the <em>TDS on deposit interest</em> table).
                <a href="/tax?fy=${p.fy}&amp;from=deposit-tds#tds">Use it</a> — raises this box to at
                least that, never lowers it, and saves nothing on its own. If your figure already
                holds the banks' TDS, leave it.
              </p>`
            : html``}
        ${p.depositTdsOnTop && p.features?.deposits !== false
          ? html`
            <label class="row no-print" style="gap:.5rem;margin-top:.5rem" data-testid="tds-salary-only">
              <input type="checkbox" name="tds_salary_only" value="1">
              This figure is salary TDS only: add the ${formatPaise(p.depositTdsOnTop)} my banks are projected
              to deduct from deposit interest
            </label>
            <p class="field-hint no-print">
              Saving with it ticked stores the two added together, so tick it once: afterwards the box holds
              both, and ticking again would add the banks' TDS a second time.
            </p>`
          : html``}
        <p class="field-hint">
          The total from your ${formLabel(p.fy, "16")}, or from ${formLabel(p.fy, "26AS")} where more than one employer
          or bank deducted — or read from your Annual Information Statement,
          above. It is netted against the estimate below, and comes off before
          the advance-tax threshold is tested.
        </p>
      </div>

      <h3>House rent allowance</h3>
      <p class="faint">
        Exempt to the least of three: the HRA received, rent paid less 10% of
        basic, and half of basic in the cities named below (40% elsewhere). Leave the rent at
        zero if you do not pay any — no rent exempts nothing, whatever the HRA.
      </p>
      <div class="row" style="gap:1rem;flex-wrap:wrap">
        <div class="field">
          <label for="hra_received">HRA received</label>
          <input id="hra_received" name="hra_received" inputmode="decimal"
                 value="${((d.hra?.received ?? 0) / 100).toFixed(2)}">
        </div>
        <div class="field">
          <label for="hra_rent">Rent paid</label>
          <input id="hra_rent" name="hra_rent" inputmode="decimal"
                 value="${((d.hra?.rentPaid ?? 0) / 100).toFixed(2)}">
        </div>
        <div class="field">
          <label for="hra_basic">Basic + DA</label>
          <input id="hra_basic" name="hra_basic" inputmode="decimal"
                 value="${((d.hra?.basic ?? 0) / 100).toFixed(2)}">
        </div>
      </div>
      <label class="row" style="gap:.5rem">
        <input type="checkbox" name="hra_metro" value="1" ${d.hra?.metro ? "checked" : ""}>
        ${hraFiftyPercentCities(p.fy).slice(0, -1).join(", ")} or ${hraFiftyPercentCities(p.fy).at(-1)}
      </label>

      <button class="button-primary" type="submit" style="margin-top:1rem">Save and recalculate</button>
    </form>

    ${p.gains && (p.gains.buckets.equityLong || p.gains.buckets.equityShort || p.gains.buckets.otherLong
       || p.gains.buckets.slabRated || p.gains.buckets.unclassified || p.gains.buckets.exempt
       || p.gains.buckets.buybackDividend || (p.gains.buckets.buybacks?.length ?? 0) > 0)
      ? html`
          <section class="card">
            <h2>Capital gains</h2>
            <p>
              Taken from sales recorded in your portfolio this financial year.
              The rate depends on what was sold and how long it was held, so
              these are separated rather than totalled.
            </p>
            <div class="table-scroll">
              <table>
                <thead>
                  <tr><th>Head</th><th class="amount">Gain</th><th class="amount">Tax</th></tr>
                </thead>
                <tbody>
                  ${p.gains.buckets.equityLong !== 0 ? html`
                    <tr>
                      <td>
                        Listed equity, over 12 months <span class="faint">· s${sec(p.fy, "112A")}, ${rateOf(p.gains, "equityLong", "equityLongBp")}</span>
                        ${p.gains.exemptionUsed > 0
                          ? html`<br><span class="faint">less ${formatPaise(p.gains.exemptionUsed)} exempt</span>`
                          : html``}
                      </td>
                      <td class="amount">${formatPaise(p.gains.buckets.equityLong)}</td>
                      <td class="amount">${formatPaise(p.gains.equityLongTax)}</td>
                    </tr>` : html``}
                  ${p.gains.buckets.equityShort !== 0 ? html`
                    <tr>
                      <td>Listed equity, 12 months or less <span class="faint">· s${sec(p.fy, "111A")}, ${rateOf(p.gains, "equityShort", "equityShortBp")}</span></td>
                      <td class="amount">${formatPaise(p.gains.buckets.equityShort)}</td>
                      <td class="amount">${formatPaise(p.gains.equityShortTax)}</td>
                    </tr>` : html``}
                  ${p.gains.buckets.otherLong !== 0 ? html`
                    <tr>
                      <td>Gold, property, foreign shares, older debt funds and gold bonds, held long <span class="faint">· s${sec(p.fy, "112")}, ${rateOf(p.gains, "otherLong", "otherLongBp")}</span></td>
                      <td class="amount">${formatPaise(p.gains.buckets.otherLong)}</td>
                      <td class="amount">${formatPaise(p.gains.otherLongTax)}</td>
                    </tr>` : html``}
                  ${p.gains.buckets.slabRated !== 0 ? html`
                    <tr>
                      <td>Debt, and short-held gold, property or foreign shares <span class="faint">· at your slab rate</span></td>
                      <td class="amount">${formatPaise(p.gains.buckets.slabRated)}</td>
                      <td class="amount faint">added to income above</td>
                    </tr>` : html``}
                  ${(p.gains.buckets.buybackDividend ?? 0) !== 0 ? html`
                    <tr>
                      <td>Buybacks from 01-10-2024 to 31-03-2026, received as a dividend <span class="faint">· at your slab rate</span></td>
                      <td class="amount">${formatPaise(p.gains.buckets.buybackDividend!)}</td>
                      <td class="amount faint">added to income above</td>
                    </tr>` : html``}
                  ${(p.gains.buckets.exempt ?? 0) !== 0 ? html`
                    <tr>
                      <td>Exempt <span class="faint">· not taxed</span>
                        ${p.gains.buckets.exemptReasons!.map((r) => html`<br><span class="faint">${r.instrument} — ${formatPaise(r.gain)}: ${r.reason}</span>`)}
                      </td>
                      <td class="amount">${formatPaise(p.gains.buckets.exempt!)}</td>
                      <td class="amount faint">none</td>
                    </tr>` : html``}
                </tbody>
              </table>
            </div>
            ${p.gains.buckets.unclassified !== 0
              ? html`
                  <div class="notice notice-warning">
                    <strong>${formatPaise(p.gains.buckets.unclassified)} could not be placed, and is not in the figures above.</strong>
                    Its rate depends on something this app does not know, and
                    guessing would put it in the wrong column at the wrong rate.
                    <ul>
                      ${p.gains.buckets.unclassifiedReasons.map((r) => html`
                        <li>${r.instrument} — ${formatPaise(r.gain)}: ${r.reason}</li>
                      `)}
                    </ul>
                    ${when(offers(p.features, "/portfolio"), () => html`Setting the fund's type on
                    <a href="/portfolio/allocation#unclassified">Allocation</a> resolves most of these;
                    a fund already sold is listed there too.`)}
                  </div>
                `
              : html``}
            ${(p.gains.buckets.buybacks?.length ?? 0) > 0 ? html`
              <p class="field-hint" data-testid="buyback-note">
                Buybacks this year:
                ${p.gains.buckets.buybacks!.map((b, i) => html`${i > 0 ? "; " : ""}${b.instrument} on ${formatDate(b.date)}, ${b.treatment === "capital-gain"
                  ? "a capital gain like a sale (from 01-04-2026)"
                  : b.treatment === "dividend-and-loss"
                    ? "the amount received a dividend, the shares' cost a capital loss"
                    : "exempt in your hands"}`)}.
                A promoter pays an additional tax on a buyback, which is not worked out here.
              </p>` : html``}
            <p class="field-hint">
              Listed equity bought before 1 February 2018 is taxed only on its
              gain since 31 January 2018, using the highest price quoted that day
              (the trading day before, if it did not trade; a fund's NAV) entered
              on its holding page — not the day's close.
            </p>
            <p class="field-hint">
              The ₹1,25,000 exemption is annual and applies only to long-held
              listed equity. It does not extend to short-term gains, to gold, or
              to property.
            </p>
            <p class="field-hint">
              The tax column is each gain on its own. The estimate above goes
              further: where your other income is below the basic exemption,
              the unused part is set against these gains first; the 87A
              ceiling and the surcharge band are tested on your income
              including them; and surcharge on them stops at 15%.
            </p>
          </section>
        `
      : html``}

    ${lossesSection(p)}
    ${p.foreignIncome && p.features?.assets !== false ? foreignIncomeCard(p.fy, p.foreignIncome) : html``}

    ${p.harvest && p.features?.assets !== false ? harvestCard(p.harvest) : html``}

    ${paidSection(p)}

    ${p.advanceSeniorExempt
      ? html`
          <section class="card" id="advance">
            <h2>Advance tax</h2>
            <p data-testid="advance-senior">
              A resident senior citizen with no business income pays no advance
              tax (section ${p.advanceSeniorExempt}).
            </p>
          </section>
        `
      : html``}
    ${p.advance.length > 0
      ? html`
          <section class="card" id="advance">
            <h2>Advance tax</h2>
            <p>
              The ${p.estimate!.better === "old" ? "old" : "new"} regime's
              ${formatPaise(p.estimate!.better === "old" ? p.estimate!.old.total : p.estimate!.new.total)},
              less ${formatPaise(p.paid.tds)} deducted at source, leaves
              <strong>${formatPaise(p.advance.at(-1)!.cumulativeAmount)}</strong> — at or above
              the ${formatPaise(p.advanceThreshold)} at which advance tax is due. It is paid in
              four instalments, each a share of the year's whole.
            </p>
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Due</th><th>Cumulative</th><th class="amount">Due by then</th>
                    <th class="amount">This instalment</th><th class="amount">Paid by then</th><th class="amount">Short</th>
                  </tr>
                </thead>
                <tbody>
                  ${p.advance.map((i) => html`
                    <tr>
                      <td>${formatDate(i.date)}</td>
                      <td>${i.cumulativePct}%</td>
                      <td class="amount">${formatPaise(i.cumulativeAmount)}</td>
                      <td class="amount">${formatPaise(i.instalmentAmount)}</td>
                      <td class="amount">${formatPaise(i.paidByThen)}</td>
                      <td class="amount">${i.shortBy > 0 ? formatPaise(i.shortBy) : html`<span class="faint">—</span>`}</td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>
            <p class="field-hint">
              Paying late or short costs interest: under section ${sec(p.fy, "234C")} on each
              instalment, and under ${sec(p.fy, "234B")} if less than 90% is paid by the year's end.
              Both are worked out under <a href="#interest">Interest</a> below. Income under 44AD
              or 44ADA is paid in one instalment by 15 March, which is not
              modelled here.
            </p>
            <p class="field-hint">
              The table spreads the year's whole tax, capital gains included. Tax on a
              capital gain that arose after an instalment's due date is not owed in that
              instalment, so long as it is paid in the ones that remain (the proviso to
              section ${sec(p.fy, "234C")}); a "short" before the gain arose may be that tax alone.
            </p>
          </section>
        `
      : html``}

    ${interestSection(p)}

    ${p.features?.deposits !== false ? form121Section(p) : html``}

    ${deadlinesSection(p)}

    <section class="card">
      <h2>What this does not do</h2>
      <p>
        Each of these changes the answer, and none of them is here. The list is
        on the screen rather than in a footnote because an estimate that hides
        what it ignores is one that gets trusted too far.
      </p>
      <ul class="checks">
        <li><strong>Losses under other heads</strong>, and clubbing. Capital losses are set off and carried forward; a let-out house's loss, and its rent, are not here at all.</li>
        <li><strong>Home loan interest beyond the plain case.</strong> Interest before a house is finished (claimed in five parts afterwards), the ₹30,000 limit on a loan taken before April 1999 or for repairs, and a joint loan's split between borrowers — each needs the figure entered by hand.</li>
        <li><strong>TDS line by line.</strong> It is one figure, as entered or offered from your AIS; nothing is read from ${formLabel(p.fy, "16")} or ${formLabel(p.fy, "26AS")}, and the AIS's TCS, its tax payments and its demands and refunds are not read.</li>
        <li><strong>Relief for tax paid abroad.</strong> Foreign dividends and the perquisite on shares that vested are shown (and added if you choose), with the tax withheld abroad, but the credit for it under a tax treaty, claimed with Form 67, is not worked out or taken off. Other foreign income is not here. A foreign share's gain is taxed as the Act taxes an unlisted one: slab rates up to 24 months, s112 after. Schedule FA has its own helper under Portfolio.</li>
        <li><strong>Presumptive schemes</strong> under 44AD or 44ADA.</li>
      </ul>
    </section>
  `;
}

/**
 * TAX-1 · What the ledger accrued, loan by loan, and the box to override it.
 */
function homeLoanFields(p: TaxPageProps): SafeHtml {
  const h = p.homeLoan;
  const selfOccupied = h.lines.filter((x) => x.use === "self-occupied");
  const letOut = h.lines.filter((x) => x.use === "let-out");
  return html`
    <p class="faint">
      Carried from your loans, now, rather than typed into "other deductions":
      interest accrued in ${formatTaxYear(p.fy)} on a loan for a house you live
      in, old regime only, capped at ₹2,00,000 across every such house. Mark a loan
      as for a house on its own page.
    </p>
    ${h.lines.length > 0
      ? html`
          <div class="table-scroll">
            <table>
              <thead><tr><th>Loan</th><th>House</th><th class="amount">Accrued in the year</th><th></th></tr></thead>
              <tbody>
                ${h.lines.map((x) => html`
                  <tr>
                    <td>${offers(p.features, "/loans") ? html`<a href="/loans/${x.loanId}">${x.name}</a>` : x.name}</td>
                    <td>${x.use === "self-occupied" ? "lived in" : "let out"}</td>
                    <td class="amount">
                      ${formatPaise(x.accrued)}
                      ${x.estimatedPart > 0 || x.incomplete
                        ? html`<span class="chip chip-warning">estimated</span>`
                        : html``}
                    </td>
                    <td class="faint">${x.carried ? "carried" : html`not carried: ${x.reason}`}</td>
                  </tr>
                `)}
              </tbody>
            </table>
          </div>
          ${selfOccupied.some((x) => x.estimatedPart > 0)
            ? html`<p class="field-hint">
                Estimated: ${formatPaise(selfOccupied.reduce((t, x) => t + x.estimatedPart, 0) as Paise)} of it
                is not the lender's own figure — an instalment whose split the app worked
                out, or one not yet recorded, taken from the projected schedule. The
                lender's interest certificate is the number for the return; enter it below.
              </p>`
            : html``}
          ${h.lines.some((x) => x.incomplete)
            ? html`<p class="field-hint">
                Some instalments in this year are not recorded, so their interest is
                missing and the figure is low. Record them, or enter the certificate's figure.
              </p>`
            : html``}
          ${letOut.length > 0
            ? html`<p class="field-hint">
                ${formatPaise(h.letOut)} on a let-out house is shown for information and
                not deducted: it is set against the rent, which this app does not model.
              </p>`
            : html``}
        `
      : html`<p class="muted">No loan held by you is marked as for a house you live in or let out.</p>`}
    <div class="field">
      <label for="s24b">Your own figure, if different</label>
      <input id="s24b" name="s24b" inputmode="decimal"
             value="${p.s24bOverride === null ? "" : (p.s24bOverride / 100).toFixed(2)}"
             placeholder="${(h.selfOccupied / 100).toFixed(2)}">
      <p class="field-hint">
        ${p.s24bOverride === null
          ? html`Blank uses the ${formatPaise(h.selfOccupied)} carried above.`
          : html`Your figure is used instead of the ${formatPaise(h.selfOccupied)} carried above. Clear it to go back.`}
        Accrued interest for the year, before the cap: the certificate's figure, or
        your share of a loan taken jointly.
      </p>
    </div>
  `;
}

/**
 * TAX-2 · Tax already paid, and what is left under each regime.
 */
function paidSection(p: TaxPageProps): SafeHtml {
  const line = (s: Settlement): SafeHtml => html`
    <tr>
      <td>${s.regime === "old" ? "Old regime" : "New regime"}</td>
      <td class="amount">${formatPaise(s.total)}</td>
      <td class="amount">${formatPaise(s.paid)}</td>
      <td class="amount">
        <strong>${s.balance >= 0
          ? html`${formatPaise(s.balance)} to pay`
          : html`${formatPaise(-s.balance as Paise)} refund`}</strong>
      </td>
    </tr>
  `;
  return html`
    <section class="card" id="paid">
      <h2>Tax already paid</h2>
      <p>
        ${formatPaise(p.paid.tds)} deducted at source,
        ${formatPaise(p.paid.advance)} of advance tax and
        ${formatPaise(p.paid.selfAssessment)} of self-assessment tax, set against each
        regime's figure.
      </p>
      ${p.settlement
        ? html`
            <div class="table-scroll">
              <table>
                <thead><tr><th>Regime</th><th class="amount">Estimate</th><th class="amount">Paid</th><th class="amount">Balance</th></tr></thead>
                <tbody>${line(p.settlement.old)}${line(p.settlement.new)}</tbody>
              </table>
            </div>
          `
        : html``}
      ${p.payments.length > 0
        ? html`
            <div class="table-scroll">
              <table>
                <thead><tr><th>Date</th><th>Kind</th><th class="amount">Amount</th><th>Note</th><th></th></tr></thead>
                <tbody>
                  ${p.payments.map((x) => html`
                    <tr>
                      <td>${formatDate(x.date)}</td>
                      <td>${x.kind === "advance" ? "Advance tax" : "Self-assessment tax"}</td>
                      <td class="amount">${formatPaise(x.amount)}</td>
                      <td class="faint">${x.note ?? ""}</td>
                      <td>
                        <form method="post" action="/tax/payments/${x.id}/delete">
                          <button class="button-small" type="submit">Remove</button>
                        </form>
                      </td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>
          `
        : html``}
      <form method="post" action="/tax/payments" style="margin-top:.75rem">
        <input type="hidden" name="fy" value="${p.fy}">
        <div class="row" style="gap:1rem;flex-wrap:wrap;align-items:flex-end">
          <div class="field">
            <label for="tp-kind">Kind</label>
            <select id="tp-kind" name="kind">
              <option value="advance">Advance tax</option>
              <option value="self-assessment">Self-assessment tax</option>
            </select>
          </div>
          <div class="field">
            <label for="tp-date">Date on the challan</label>
            <input id="tp-date" name="date" placeholder="Today">
          </div>
          <div class="field">
            <label for="tp-amount">Amount</label>
            <input id="tp-amount" name="amount" inputmode="decimal" required placeholder="0.00">
          </div>
          <div class="field">
            <label for="tp-note">Note</label>
            <input id="tp-note" name="note" placeholder="Challan 280, BSR code">
          </div>
        </div>
        <button type="submit">Record a payment</button>
      </form>
    </section>
  `;
}

/** Shares and ETF units are whole; fund units carry three decimals. */
function showUnits(u: number, kind: string): string {
  const n = u / UNIT_SCALE;
  return kind === "mutual-fund"
    ? n.toLocaleString("en-IN", { minimumFractionDigits: 3, maximumFractionDigits: 3 })
    : n.toLocaleString("en-IN", { maximumFractionDigits: 3 });
}

/**
 * HARVEST-1 · What is left of the s112A exemption this year, and what could be
 * sold, oldest lots first, to use it. Arithmetic on stored prices; the caveats
 * are on the card, not in a footnote, for the reason the page gives at its foot.
 */
export function harvestCard(h: HarvestHint): SafeHtml {
  const anyStale = h.lines.some((l) => l.priceStale);
  return html`
    <section class="card harvest" id="harvest">
      <h2>Tax-free long-term gains left this year</h2>
      <p>
        Long-term gains on listed shares and equity funds are exempt up to
        <strong>${formatPaise(h.exemption)}</strong> a year (s${sec(h.fy, "112A")}). So far in
        ${formatTaxYear(h.fy)} you have realised <strong>${formatPaise(h.realised)}</strong> of them${h.realisedAfterSetOff !== h.realised
          ? html`, ${formatPaise(h.realisedAfterSetOff)} after capital losses are set off`
          : html``}, which leaves <strong>${formatPaise(h.unused)}</strong> unused.
        ${h.daysLeft >= 0
          ? html`<strong>${h.daysLeft}</strong> ${h.daysLeft === 1 ? "day" : "days"} to ${formatDate(h.fyEnd)}; what is unused then does not carry over.`
          : html``}
      </p>
      ${when(h.unabsorbed > 0, () => html`
        <p data-testid="harvest-unabsorbed">
          You also have <strong>${formatPaise(h.unabsorbed)}</strong> of capital losses that no gain has
          absorbed yet. A long-term gain realised now would take them first, so up to
          <strong>${formatPaise(h.room)}</strong> could be realised this year without tax.
          A loss not used is still carried forward, so this only brings its use earlier.
        </p>
      `)}
      ${when(h.unplaced !== 0, () => html`
        <div class="notice notice-warning">
          ${formatPaise(h.unplaced)} of this year's gains could not be placed (see Capital gains above).
          If any of it is long-term listed equity, less of the exemption is left than shown.
        </div>
      `)}
      ${h.lines.length > 0
        ? html`
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Holding</th>
                    <th scope="col" class="amount">Price</th>
                    <th scope="col" class="amount">Long-term units</th>
                    <th scope="col" class="amount">Their gain</th>
                    <th scope="col" class="amount">Short-term units</th>
                    <th scope="col" class="amount">Sell up to</th>
                    <th scope="col" class="amount">Gain realised</th>
                  </tr>
                </thead>
                <tbody>
                  ${h.lines.map((l) => html`
                    <tr>
                      <td>${l.instrument}<br><span class="faint">${l.accountName}</span></td>
                      <td class="amount">
                        ₹${formatPrice(l.price)}<br>
                        <span class="faint">${formatDate(l.priceAsOf)}</span>
                        ${when(l.priceStale, () => html`<span class="chip chip-warning">stale</span>`)}
                      </td>
                      <td class="amount">${showUnits(l.longTermUnits, l.kind)}</td>
                      <td class="amount">${formatPaise(l.longTermGain)}</td>
                      <td class="amount">
                        ${showUnits(l.shortTermUnits, l.kind)}
                        ${l.nextLongTermOn
                          ? html`<br><span class="faint">first long-term ${formatDate(l.nextLongTermOn)}</span>`
                          : html``}
                      </td>
                      <td class="amount">${l.suggestUnits > 0 ? html`<strong>${showUnits(l.suggestUnits, l.kind)}</strong>` : html`<span class="faint">—</span>`}</td>
                      <td class="amount">${l.suggestUnits > 0 ? formatPaise(l.suggestGain) : html`<span class="faint">—</span>`}</td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>
            <p class="field-hint">
              Taken together the suggestions realise ${formatPaise(h.suggestedGain)}, within what
              is left${h.unabsorbed > 0 ? " and the losses beside it" : ""}. Each counts lots held more than ${h.longTermMonths} months, and is the
              number of units a sale here would take oldest first — so it stops before any
              short-term lot, and takes a long-term lot at a loss in its turn.
            </p>
          `
        : html`<p class="muted">You hold no listed shares, equity funds or REIT/InvIT units of your own that this can work out.</p>`}
      ${when(h.excluded.length > 0, () => html`
        <h3>Left out</h3>
        <ul>
          ${h.excluded.map((e) => html`<li><strong>${e.instrument}</strong> <span class="faint">(${e.accountName})</span>: ${e.reason}.</li>`)}
        </ul>
      `)}
      ${when(h.lossLines.length > 0, () => html`
        <h3>Holdings at a loss</h3>
        <p>
          ${formatPaise(h.taxableShort)} of short-term and ${formatPaise(h.taxableLong)} of long-term gains
          are still taxable this year after set-off. Selling a holding at a loss before 31 March would set
          that loss against them: a short-term loss against any gain, a long-term one against long-term
          gains only.
        </p>
        <div class="table-scroll">
          <table data-testid="loss-harvest">
            <thead><tr><th scope="col">Holding</th><th scope="col" class="amount">Price</th><th scope="col" class="amount">Sell, oldest first</th>
              <th scope="col" class="amount">Short-term loss</th><th scope="col" class="amount">Long-term loss</th></tr></thead>
            <tbody>
              ${h.lossLines.map((l) => html`
                <tr>
                  <td>${l.instrument}<br><span class="faint">${l.accountName}</span></td>
                  <td class="amount">₹${formatPrice(l.price)}<br><span class="faint">${formatDate(l.priceAsOf)}</span>
                    ${when(l.priceStale, () => html`<span class="chip chip-warning">stale</span>`)}</td>
                  <td class="amount">${showUnits(l.units, l.kind)}</td>
                  <td class="amount">${l.shortTermLoss > 0 ? formatPaise(l.shortTermLoss) : html`<span class="faint">—</span>`}</td>
                  <td class="amount">${l.longTermLoss > 0 ? formatPaise(l.longTermLoss) : html`<span class="faint">—</span>`}</td>
                </tr>`)}
            </tbody>
          </table>
        </div>
        <p class="field-hint">
          The units are what a sale here takes, oldest lots first, to reach the deepest loss; earlier lots
          at a gain come with it and are netted in. Buying the same holding back is your choice and the
          app says nothing about it.
        </p>
      `)}
      <ul class="checks harvest-caveats">
        <li><strong>An estimate, not advice.</strong> Whether to sell, and whether to buy back, is your choice.</li>
        <li><strong>At the last stored price${anyStale ? ", and some are stale" : ""}.</strong> The price on the day you sell will differ; each row shows its price's date.</li>
        <li><strong>Exit loads, STT and brokerage are not included.</strong></li>
        <li><strong>Losses are set off first</strong>, this year's and those brought forward, highest rate first and against these gains last.</li>
        <li><strong>Only holdings in accounts you are named holder of.</strong> Unlisted shares, hybrid funds, international holdings and anything without a price are never suggested.</li>
      </ul>
    </section>
  `;
}

/**
 * TAX-AIS · The member's own Annual Information Statement: the upload, and
 * what was read from it. Shown only to the member it belongs to — the page is
 * always the signed-in member's own (Q31), and so is this.
 */
function renderAis(p: TaxPageProps): SafeHtml {
  const s = p.fromAis ?? null;
  const fy = formatFiscalYear(p.fy);
  const upload = p.aisDisabled
    ? html`<p class="faint">${p.aisDisabled}</p>`
    : html`
        <form method="post" action="/tax/ais" enctype="multipart/form-data" class="no-print">
          <input type="hidden" name="fy" value="${p.fy}">
          <div class="row" style="gap:1rem;align-items:flex-end;flex-wrap:wrap">
            <div class="field" style="margin:0">
              <label for="ais-file">${s ? "Replace it with a newer one" : `Your AIS for ${fy}, as PDF`}</label>
              <input id="ais-file" name="statement" type="file" accept="application/pdf,.pdf" required>
            </div>
            <div class="field" style="margin:0">
              <label for="ais-password">Its password</label>
              <input id="ais-password" name="password" type="password" autocomplete="off" spellcheck="false">
            </div>
            <button type="submit">Read it</button>
          </div>
          <p class="field-hint">
            From the e-filing portal: AIS, then Annual Information Statement, then
            download as PDF. Its password is your PAN in small letters followed by
            your date of birth as DDMMYYYY; leave it empty if your PAN and date of
            birth are saved in Settings. The file is read and thrown away — only the
            figures are kept, and only for you.
          </p>
        </form>
      `;

  return html`
    <section class="card" id="ais">
      <h2>Annual Information Statement</h2>
      ${p.aisError ? html`<div class="notice notice-danger">${p.aisError}</div>` : html``}
      ${s ? renderAisSummary(p, s) : html`
        <p class="faint">
          What the Income Tax Department already knows about your year — TDS,
          interest and dividends banks and companies reported, salary from your
          employer's TDS return — read from your own AIS instead of typed.
        </p>`}
      ${upload}
    </section>
  `;
}

function renderAisSummary(p: TaxPageProps, s: AisSummary): SafeHtml {
  const interest = (s.interestSavings + s.interestDeposit + s.interestOther) as Paise;
  const diff = (s.securitiesSold - s.appSaleProceeds) as Paise;
  return html`
    <p class="faint">
      Read ${formatDate(s.importedAt.slice(0, 10))}.
      ${s.panChecked ? "Its PAN matched the one saved for you." : "No PAN was saved for you, so it was not checked as yours."}
    </p>

    <div class="table-scroll">
      <table>
        <thead><tr><th>Deducted at source by</th><th class="amount">Paid or credited</th><th class="amount">TDS</th></tr></thead>
        <tbody>
          ${s.tdsBySource.length === 0
            ? html`<tr><td colspan="3" class="faint">No TDS was read from it.</td></tr>`
            : s.tdsBySource.map((t) => html`
                <tr><td>${t.source}</td><td class="amount">${formatPaise(t.amount)}</td><td class="amount">${formatPaise(t.tds)}</td></tr>
              `)}
          <tr><td><strong>Total TDS</strong></td><td></td><td class="amount"><strong>${formatPaise(s.tdsTotal)}</strong></td></tr>
        </tbody>
      </table>
    </div>

    <div class="table-scroll">
      <table>
        <tbody>
          ${row("Salary reported", s.salary)}
          ${row("Interest, savings bank", s.interestSavings, { muted: true })}
          ${row("Interest, deposits", s.interestDeposit, { muted: true })}
          ${s.interestOther > 0 ? row("Interest, other", s.interestOther, { muted: true }) : html``}
          ${row("Interest in all", interest)}
          ${row("Dividends", s.dividends)}
          ${row("Salary, interest and dividends", s.incomeOffer, { strong: true })}
        </tbody>
      </table>
    </div>
    ${s.companyDepositInterest.length > 0
      ? html`<p class="field-hint" data-testid="ais-company-interest">
          ${formatPaise(s.companyDepositInterest.reduce((t, x) => t + x.amount, 0) as Paise)} of deposit interest
          (${s.companyDepositInterest.map((x) => x.source).join(", ")}) is counted under "Interest, other":
          ${s.companyDepositInterest.some((x) => x.why === "marked") ? "you marked a deposit there as with a company" : ""}${s.companyDepositInterest.some((x) => x.why === "marked") && s.companyDepositInterest.some((x) => x.why === "tds-only") ? ", or " : ""}${s.companyDepositInterest.some((x) => x.why === "tds-only") ? "the payer deducted tax but sent no bank interest statement and is not named as a bank or post office" : ""}.
          The ${sec(p.fy, "80TTB")} deduction is for deposits with a bank, a co-operative bank or a post
          office, so none is taken on it. If it is a bank, the estimate is a little high; an NBFC that does
          send an interest statement is caught only once its deposit is marked as with a company.
        </p>`
      : html``}
    <p class="field-hint">
      Where a bank or company reported the same income twice — once with its TDS
      and once in its SFT return — the higher of the two is counted, as the
      department's own AIS Handbook does, not both.
    </p>

    ${s.securitiesSold > 0 || s.appSaleProceeds > 0 ? html`
      <h3>Securities and fund units sold</h3>
      <p>
        The AIS reports ${formatPaise(s.securitiesSold)} of sales; this app recorded
        ${formatPaise(s.appSaleProceeds)} of sale proceeds in your own holdings this year.
        ${diff === 0 ? html`They agree.` : html`
          A difference of ${formatPaise(Math.abs(diff) as Paise)} is worth a look: a sale not
          recorded here, or one recorded in the wrong year or under someone else's account.
          Proceeds here are after charges, so a small gap is expected.`}
      </p>
      <p class="field-hint">For information only. Your capital gains below come from the sales recorded here, not from the AIS.</p>
    ` : html``}

    ${s.unread.length > 0 || s.notRead.length > 0 ? html`
      <h3>Not used</h3>
      <ul>
        ${s.unread.map((u) => html`<li>${u.label} — ${u.source}, ${formatPaise(u.amount)}. Not part of this estimate; add it to your gross income yourself if it is taxable.</li>`)}
        ${s.notRead.map((n) => html`<li>${n.part}: ${n.lines} ${n.lines === 1 ? "line" : "lines"} not read.</li>`)}
      </ul>
    ` : html``}

    ${p.applyAis
      ? html`<div class="notice notice-warning">Filled in below where they were higher than your figures. Nothing is saved until you press Save.</div>`
      : html`
          <p>
            <a href="/tax?fy=${p.fy}&amp;from=ais#gross">Use these figures</a>
            <span class="faint">— raises your gross income to at least ${formatPaise(s.incomeOffer)} and your
            TDS to at least ${formatPaise(s.tdsTotal)}, never lowers either, and saves nothing on its own.</span>
          </p>`}

    <form method="post" action="/tax/ais/delete" class="no-print" style="margin:.5rem 0 1rem">
      <input type="hidden" name="fy" value="${p.fy}">
      <button class="button-small button-danger" type="submit">Forget this AIS</button>
    </form>
  `;
}

const HEAD_LABEL: Record<GainHead, string> = {
  slab: "slab-rated short-term gains",
  s111a: "listed equity, short-term",
  s112: "gold, property and the rest, long-term",
  s112a: "listed equity, long-term",
};

function headLabel(fy: number, head: GainHead): string {
  const section = head === "s111a" ? `, s${sec(fy, "111A")}` : head === "s112" ? `, s${sec(fy, "112")}` : head === "s112a" ? `, s${sec(fy, "112A")}` : "";
  return `${HEAD_LABEL[head]}${section}`;
}

/** "2023-24", the short form of a year a loss came from. */
function yearSpan(fy: number): string {
  return `${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
}

/**
 * LOSSES-1 · Capital losses: how this year's and earlier years' were set off,
 * what carries into next year, and the figures brought forward, by year.
 */
function lossesSection(p: TaxPageProps): SafeHtml {
  const bf = p.lossesBroughtForward;
  const e = p.estimate ? (p.estimate.better === "old" ? p.estimate.old : p.estimate.new) : null;
  const w = e?.lossSetOff ?? null;
  const current = p.gains?.currentLosses ?? null;
  const origins = [...new Set([...(bf?.entered ?? []), ...(bf?.derived ?? [])].map((x) => x.originFy))].sort();
  const entered = new Map((bf?.entered ?? []).map((x) => [x.originFy, x]));
  const derived = new Map((bf?.derived ?? []).map((x) => [x.originFy, x]));
  const choices = Array.from({ length: 8 }, (_, i) => p.fy - 1 - i);
  return html`
    <section class="card" id="losses">
      <h2>Capital losses</h2>
      <p>
        A short-term capital loss is set off against any capital gain, a long-term one only against
        long-term gains (section ${sec(p.fy, "70")}), and what is left is carried into the next
        ${8} tax years on the same terms (${sec(p.fy, "74")}). The Act does not say which gain a loss
        comes off first, so the estimate tries each order and keeps the one with the least tax:
        a loss goes against gains taxed at 20% or your slab rate before 12.5%, and against
        long-term listed equity last, because of its ₹1,25,000 exemption. Nor does it ask that a
        loss finish one gain before starting another, so a short-term loss is also tried split:
        against slab-rated gains only down to where a lower slab rate starts, the rest against the
        other gains.
      </p>
      ${current && (current.stcl > 0 || current.ltcl > 0)
        ? html`<p>This year's own losses: ${formatPaise(current.stcl)} short-term and ${formatPaise(current.ltcl)} long-term.</p>`
        : html``}
      ${w && w.lines.length > 0 ? html`
        <h3>Set off this year${p.estimate?.better ? html` <span class="faint">(${p.estimate.better} regime)</span>` : html``}</h3>
        <div class="table-scroll">
          <table data-testid="loss-working">
            <thead><tr><th>Loss</th><th>Set against</th><th class="amount">Amount</th></tr></thead>
            <tbody>
              ${w.lines.map((l) => html`
                <tr>
                  <td>${l.kind === "stcl" ? "Short-term" : "Long-term"}, ${l.current ? "this year's" : html`from ${yearSpan(l.originFy)}`}</td>
                  <td>${headLabel(p.fy, l.against)}</td>
                  <td class="amount">${formatPaise(l.amount)}</td>
                </tr>`)}
            </tbody>
          </table>
        </div>
        ${w.splitAtSlabIncome != null
          ? html`<p class="field-hint" data-testid="loss-split">The short-term loss is split: it comes off the
              slab-rated gains until slab income is down to ${formatPaise(w.splitAtSlabIncome)}, where a lower
              slab rate starts, and the rest comes off the other gains. That is less tax than setting all of it
              against either; your return may split it the same way.</p>`
          : html``}` : html``}
      ${w && w.carryForward.length > 0 ? html`
        <h3>Carried into ${formatTaxYear(p.fy + 1)}</h3>
        <div class="table-scroll">
          <table data-testid="loss-carry-forward">
            <thead><tr><th>From</th><th class="amount">Short-term</th><th class="amount">Long-term</th><th>Last year it can be used</th></tr></thead>
            <tbody>
              ${w.carryForward.map((c) => html`
                <tr><td>${yearSpan(c.originFy)}</td><td class="amount">${formatPaise(c.stcl as Paise)}</td>
                  <td class="amount">${formatPaise(c.ltcl as Paise)}</td><td>${yearSpan(lastYearUsable(c.originFy))}</td></tr>`)}
            </tbody>
          </table>
        </div>
        <p class="field-hint">A loss is carried forward only if that year's return is filed by its due date.</p>` : html``}

      <h3>Brought forward into ${formatTaxYear(p.fy)}</h3>
      ${origins.length > 0 ? html`
        <div class="table-scroll">
          <table data-testid="loss-brought-forward">
            <thead><tr><th>From</th><th class="amount">Worked out here</th><th class="amount">Your figure</th><th></th></tr></thead>
            <tbody>
              ${origins.map((o) => {
                const d = derived.get(o);
                const m = entered.get(o);
                return html`
                  <tr>
                    <td>${yearSpan(o)}</td>
                    <td class="amount">${d ? html`${formatPaise(d.stcl as Paise)} short<br>${formatPaise(d.ltcl as Paise)} long` : html`<span class="faint">—</span>`}</td>
                    <td class="amount">${m ? html`<strong>${formatPaise(m.stcl as Paise)} short<br>${formatPaise(m.ltcl as Paise)} long</strong>` : html`<span class="faint">—</span>`}</td>
                    <td>${m ? html`
                      <form method="post" action="/tax/losses/delete" class="no-print">
                        <input type="hidden" name="fy" value="${p.fy}"><input type="hidden" name="origin_fy" value="${o}">
                        <button class="button-small" type="submit">Remove</button>
                      </form>` : html``}</td>
                  </tr>`;
              })}
            </tbody>
          </table>
        </div>` : html`<p class="muted">None worked out from earlier years here, and none entered.</p>`}
      ${(bf?.notes.length ?? 0) > 0 ? html`<ul>${bf!.notes.map((n) => html`<li class="faint">${n}</li>`)}</ul>` : html``}
      <p class="field-hint">
        Worked out from the sales recorded here in earlier years (2024-25 on), as if each loss
        year's return was filed on time and nothing else was brought into it. Your last return's
        schedule of losses carried forward is the figure to use: enter it per year, and it
        replaces the one worked out here for that year. Enter zero for a year with none.
      </p>
      <form method="post" action="/tax/losses" class="no-print">
        <input type="hidden" name="fy" value="${p.fy}">
        <div class="row" style="gap:1rem;flex-wrap:wrap;align-items:flex-end">
          <div class="field">
            <label for="loss-origin">Year the loss arose</label>
            <select id="loss-origin" name="origin_fy">
              ${choices.map((y) => html`<option value="${y}">${yearSpan(y)}</option>`)}
            </select>
          </div>
          <div class="field">
            <label for="loss-stcl">Short-term, still unused</label>
            <input id="loss-stcl" name="stcl" inputmode="decimal" placeholder="0.00">
          </div>
          <div class="field">
            <label for="loss-ltcl">Long-term, still unused</label>
            <input id="loss-ltcl" name="ltcl" inputmode="decimal" placeholder="0.00">
          </div>
        </div>
        <button type="submit">Save this year's figure</button>
      </form>
    </section>
  `;
}

function monthlyRow(label: string, m: MonthlyInterest | null): SafeHtml {
  if (!m) return html``;
  return html`
    <tr>
      <td>${label}<br><span class="faint">${m.months} ${m.months === 1 ? "month" : "months"} from ${formatDate(m.from)} to ${formatDate(m.to)}, 1% a month on ${formatPaise(m.firstShortfall)} at the start</span></td>
      <td class="amount">${formatPaise(m.interest)}</td>
    </tr>`;
}

/** TAX-5 · Interest under 234C, 234B and 234A, and the filing date. */
function interestSection(p: TaxPageProps): SafeHtml {
  const i = p.interest;
  if (!i) return html``;
  return html`
    <section class="card" id="interest">
      <h2>Interest</h2>
      ${i.total > 0
        ? html`<p>On these figures, <strong>${formatPaise(i.total)}</strong> of interest is added to what is owed.</p>`
        : html`<p>On these figures, no interest is due for paying late or short.</p>`}
      <div class="table-scroll">
        <table data-testid="interest-table">
          <tbody>
            ${i.instalments.filter((x) => x.interest > 0).map((x) => html`
              <tr>
                <td>Section ${sec(p.fy, "234C")}, ${formatDate(x.date)}<br>
                  <span class="faint">${x.cumulativePct}% due ${formatPaise(x.due)}, paid ${formatPaise(x.paid)}: ${x.months === 1 ? "1%" : "3%"} on ${formatPaise(x.shortfall)}</span></td>
                <td class="amount">${formatPaise(x.interest)}</td>
              </tr>`)}
            ${monthlyRow(`Section ${sec(p.fy, "234B")}, less than 90% paid in advance`, i.s234b)}
            ${monthlyRow(`Section ${sec(p.fy, "234A")}, filed after ${formatDate(i.dueDate)}`, i.s234a)}
            ${row("Interest in all", i.total, { strong: true })}
          </tbody>
        </table>
      </div>
      <p class="field-hint">
        Worked on the ${p.estimate?.better === "old" ? "old" : "new"} regime's figure less TDS. Each shortfall is
        taken down to a multiple of ₹100 and part of a month counts as a month (Rule 119A).
        ${i.untilFiling
          ? html`Section ${sec(p.fy, "234B")} runs to the filing date below.`
          : html`With no filing date, ${sec(p.fy, "234B")} is worked as if the return is filed on ${formatDate(i.dueDate)}.`}
        No ${sec(p.fy, "234C")} is due on a shortfall caused by a capital gain or dividend that arose after an
        instalment, if its tax is paid in the instalments left; that is not applied here, so a year with a
        late gain may show too much.
      </p>
      <form method="post" action="/tax/filing-date" class="no-print">
        <input type="hidden" name="fy" value="${p.fy}">
        <div class="row" style="gap:1rem;flex-wrap:wrap;align-items:flex-end">
          <div class="field">
            <label for="filing-date">Return filed, or to be filed, on</label>
            <input id="filing-date" name="date" value="${p.filingDate ? formatDate(p.filingDate) : ""}" placeholder="DD-MM-YYYY">
          </div>
          <button type="submit">Save the date</button>
        </div>
        <p class="field-hint">Leave it empty and save to clear it.</p>
      </form>
    </section>
  `;
}

/** FORM121-1 · Projected TDS on deposit interest, by bank, with Form 121 per deposit. */
function form121Section(p: TaxPageProps): SafeHtml {
  const t = p.depositTds;
  if (!t || t.payers.length === 0) return html``;
  // TD6-P5a · Form 121 is a resident's: no column, and no button on an NRO deposit.
  const newAct = p.fy >= 2026 && !t.nonResident;
  const anyNro = t.payers.some((b) => b.nro);
  const companies = t.payers.filter((b) => b.company);
  return html`
    <section class="card" id="form121">
      <h2>TDS on deposit interest</h2>
      ${p.form121Hint ? html`<div class="notice notice-warning" data-testid="form121-hint">${p.form121Hint}</div>` : html``}
      <p>
        A bank deducts 10% from interest on your deposits once what it pays or credits you in the year
        passes ${formatPaise(t.threshold)}${t.senior === true ? " (the line for a senior citizen)" : ""},
        counting all your deposits there together.
        ${newAct ? html`A Form 121 given to the bank for the year stops it (section ${sec(p.fy, "197A")}).` : html``}
      </p>
      ${when(companies.length > 0, () => html`
        <p data-testid="company-tds-note">
          A company (an NBFC, a housing finance company) deducts once the year's interest passes
          ${formatPaise(companies[0]!.threshold)}, whatever your age, and its interest does not count for
          the ${sec(p.fy, "80TTA")} or ${sec(p.fy, "80TTB")} deduction, which is for banks, co-operative
          banks and post offices. Who a deposit is with is set in its terms, on the account's page.
        </p>
      `)}
      ${when(anyNro, () => html`
        <p data-testid="nro-tds-note">
          From interest on an NRO deposit a bank deducts 30%, plus surcharge and 4% cess, from the first
          rupee (${p.fy >= 2026 ? "section 393(2), Table S. No. 17" : "section 195"}), unless you give it a
          lower treaty rate. A Form 121 does not stop it.
        </p>
      `)}
      <div class="table-scroll">
        <table data-testid="deposit-tds">
          <thead><tr><th>Bank and deposit</th><th class="amount">Interest this year</th><th class="amount">TDS likely</th>${newAct ? html`<th>Form 121</th>` : html``}</tr></thead>
          <tbody>
            ${t.payers.map((b) => html`
              <tr>
                <td><strong>${b.payer}</strong>${b.nro
                  ? html` <span class="chip">NRO</span>`
                  : html`${b.company ? html` <span class="chip">company</span>` : html``}${b.crosses ? html` <span class="chip chip-warning">over the line</span>` : html``}`}</td>
                <td class="amount"><strong>${formatPaise(b.interest)}</strong></td>
                <td class="amount"><strong>${formatPaise(b.tds)}</strong></td>
                ${newAct && b.nro ? html`<td class="faint">not for NRO</td>` : html``}
                ${newAct && !b.nro ? html`<td>
                  <form method="post" action="/tax/form121/payer" class="no-print">
                    <input type="hidden" name="fy" value="${p.fy}"><input type="hidden" name="payer" value="${b.payer}">
                    <input type="hidden" name="filed" value="${b.deposits.every((d) => d.form121) ? "0" : "1"}">
                    <button class="button-small" type="submit">${b.deposits.every((d) => d.form121) ? "Unmark all" : "Given for all"}</button>
                  </form></td>` : html``}
              </tr>
              ${b.deposits.map((d) => html`
                <tr>
                  <td class="faint">${d.name}</td>
                  <td class="amount">${formatPaise(d.interest)}</td>
                  <td class="amount">${d.form121 ? html`<span class="faint">nil, Form 121</span>` : formatPaise(d.tds)}</td>
                  ${newAct && b.nro ? html`<td></td>` : html``}
                  ${newAct && !b.nro ? html`<td>
                    <form method="post" action="/tax/form121" class="no-print">
                      <input type="hidden" name="fy" value="${p.fy}"><input type="hidden" name="account_id" value="${d.accountId}">
                      <input type="hidden" name="filed" value="${d.form121 ? "0" : "1"}">
                      <button class="button-small" type="submit">${d.form121 ? "Unmark" : "Given"}</button>
                    </form></td>` : html``}
                </tr>`)}
            `)}
          </tbody>
        </table>
      </div>
      <p class="field-hint">
        Projected from each fixed and recurring deposit's terms for the whole year; deposits you
        are named holder of only. Savings-bank interest is not counted. The bank's own name comes from
        the account's institution, or the account's name where none is set. TDS is not extra tax: it is
        credited against what you owe, and any excess comes back as a refund after you file.
      </p>
    </section>
  `;
}

/** TAX-6 · The year's dates, with their sections. */
function deadlinesSection(p: TaxPageProps): SafeHtml {
  const d = p.deadlines ?? [];
  if (d.length === 0) return html``;
  return html`
    <section class="card" id="deadlines">
      <h2>Dates for ${formatTaxYear(p.fy)}</h2>
      <div class="table-scroll">
        <table data-testid="deadlines">
          <thead><tr><th>By</th><th>What</th><th>Section</th></tr></thead>
          <tbody>
            ${d.map((x) => html`<tr><td>${formatDate(x.date)}</td><td>${x.what}</td><td class="faint">s${x.section}</td></tr>`)}
          </tbody>
        </table>
      </div>
      <p class="field-hint">
        From the Income-tax Act, 2025 as published on
        <a href="https://www.incometaxindia.gov.in/w/section-408-6" rel="noopener noreferrer" target="_blank">incometaxindia.gov.in</a>
        (sections 408 and 263), read 03-12-2026. The return date is for someone whose accounts need no
        audit. The Finance Bill, 2026 proposed allowing a revised return up to twelve months after the
        year; that is not shown until it is confirmed. A date the department extends is not known here.
      </p>
    </section>
  `;
}

/**
 * RSU-1 · Shares from an employer and dividends on foreign shares. The
 * perquisite is shown and not added unless asked, because an employer's
 * Form 16 already has it in salary; adding it twice is the usual mistake.
 */
function foreignIncomeCard(fy: number, f: ForeignIncome): SafeHtml {
  if (f.perquisiteLines.length === 0 && f.dividendLines.length === 0 && f.unplaced === 0) return html``;
  const form16 = formLabel(fy, "16");
  return html`
    <section class="card" id="foreign-income">
      <h2>Shares from your employer, and foreign dividends</h2>
      ${when(f.perquisiteLines.length > 0, () => html`
        <h3>Perquisite on shares that vested</h3>
        <p>
          The fair market value on the day, less anything you paid, is salary.
          It is converted at SBI's TT buying rate on the last day of the month
          before the vest. Your employer usually reports it in ${form16} already,
          so it is in your gross above unless you left it out.
        </p>
        <div class="table-scroll">
        <table>
          <thead><tr><th>Vested</th><th>Grant</th><th class="amount">Units</th><th class="amount">Perquisite</th></tr></thead>
          <tbody>
            ${f.perquisiteLines.map((l) => html`
              <tr>
                <td>${formatDate(l.vestDate)}</td>
                <td>${l.employer} ${GRANT_KIND_LABELS[l.kind]}<div class="faint">${l.rateNote}</div></td>
                <td class="amount">${unitsText(l.units)}</td>
                <td class="amount">${formatPaise(l.perquisite)}</td>
              </tr>`)}
          </tbody>
          <tfoot>${row("Perquisite for the year", f.perquisite, { strong: true })}</tfoot>
        </table></div>
      `)}
      ${when(f.dividendLines.length > 0, () => html`
        <h3>Dividends on foreign shares</h3>
        <p>
          Taxed at your slab rate. Converted at SBI's TT buying rate on the last
          day of the month before each was paid.
        </p>
        <div class="table-scroll">
        <table>
          <thead><tr><th>Paid</th><th>Share</th><th class="amount">Gross</th><th class="amount">Tax withheld abroad</th></tr></thead>
          <tbody>
            ${f.dividendLines.map((l) => html`
              <tr>
                <td>${formatDate(l.date)}</td>
                <td>${l.instrument}<div class="faint">${l.rateNote}</div></td>
                <td class="amount">${formatPaise(l.gross)}</td>
                <td class="amount">${l.withheld === null ? html`<span class="faint">not recorded</span>` : formatPaise(l.withheld)}</td>
              </tr>`)}
          </tbody>
          <tfoot>
            <tr><td colspan="2"><strong>For the year</strong></td>
              <td class="amount"><strong>${formatPaise(f.dividends)}</strong></td>
              <td class="amount"><strong>${formatPaise(f.withheld)}</strong></td></tr>
          </tfoot>
        </table></div>
        <p class="field-hint">
          Tax withheld abroad can usually be claimed as a credit under the tax
          treaty with that country, by filing Form 67 before your return. This
          estimate does not work that credit out or take it off.
        </p>
      `)}
      ${when(f.unplaced > 0, () => html`
        <p class="notice">
          ${f.unplaced} ${f.unplaced === 1 ? "item is" : "items are"} in an account with no holder named, so
          ${f.unplaced === 1 ? "it is" : "they are"} in nobody's estimate. Name the holder on the account.
        </p>
      `)}
      <form method="post" action="/tax/foreign-income" class="stack">
        <input type="hidden" name="fy" value="${String(fy)}">
        <label class="row" style="gap:.5rem;margin-top:.5rem">
          <input type="checkbox" name="add_perquisite" value="1" ${f.choices.addPerquisite ? "checked" : ""}>
          Add the perquisite to my income. Tick only if it is not already in ${form16} or in the gross above.
        </label>
        <label class="row" style="gap:.5rem;margin-top:.5rem">
          <input type="checkbox" name="add_dividends" value="1" ${f.choices.addDividends ? "checked" : ""}>
          Add foreign dividends to my income
        </label>
        <button class="button" type="submit" style="margin-top:.75rem">Recalculate</button>
      </form>
      <p class="faint">Added to the gross for the estimate: ${formatPaise(f.added)}.</p>
    </section>
  `;
}
