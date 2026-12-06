/**
 * NRI-1/2 · The residence screen (/tax/residence), and the residence card on
 * the tax estimate.
 *
 * The screen is the member's own: their stays in India, the few answers the
 * tests need, and the result year by year with the clause each step rests on.
 * It is an estimate and says so at the top, the same way the tax page does.
 */

import { html, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { fiscalYearOf, formatDate, type IsoDate } from "../../core/dates.ts";
import { formatTaxYear } from "../../domain/tax-year.ts";
import {
  STATUS_LABELS, stayDays, type ResidencyProfile, type Stay, type YearResidence,
} from "../../domain/residency.ts";
import { RESIDENCE_TAG_LABELS, type TaggedInterest } from "../../domain/nri-accounts.ts";
import type { PfInterestEstimate } from "../../domain/epf.ts";

const SOURCES = {
  act2025: "https://www.incometaxindia.gov.in/w/section-6-1",
  act1961: "https://www.incometaxindia.gov.in/w/section-6-65",
};

export interface ResidencePageProps {
  profile: ResidencyProfile | null;
  defaults: ResidencyProfile;
  stays: Stay[];
  years: YearResidence[];
  today: IsoDate;
}

function check(name: string, on: boolean, label: SafeHtml | string, hint?: string): SafeHtml {
  return html`
    <label class="row" style="gap:.5rem;align-items:flex-start;margin-top:.5rem">
      <input type="checkbox" name="${name}" value="1" ${on ? "checked" : ""}>
      <span>${label}${hint ? html`<br><span class="faint">${hint}</span>` : html``}</span>
    </label>
  `;
}

/** TD6-P5b · Tax years to choose the year of leaving from: the last 15, and a saved one older than that. */
function leftYears(today: IsoDate, saved: number | null): number[] {
  const current = fiscalYearOf(today);
  const years: number[] = [];
  for (let y = current; y > current - 15; y--) years.push(y);
  if (saved !== null && !years.includes(saved)) years.push(saved);
  return years;
}

export function renderResidencePage(p: ResidencePageProps): SafeHtml {
  const f = p.profile ?? p.defaults;
  return html`
    <p class="faint"><a href="/tax">← Tax estimate</a></p>
    <h1>Days in India</h1>

    <div class="notice notice-warning">
      <strong>An estimate, not a ruling.</strong>
      It applies section 6 of the Income-tax Act as written to the dates you give.
      The Act does not say how a day is counted: this counts the day you arrive and
      the day you leave as days in India, which is the usual practice, and a few days
      either side of 60, 120 or 182 can change the answer. Your answers below are
      applied to every year shown. If any of that is close, ask an adviser.
      Sources: <a href="${SOURCES.act2025}" rel="noopener noreferrer" target="_blank">Income-tax Act, 2025, s6</a>
      (tax year 2026-27 on) and
      <a href="${SOURCES.act1961}" rel="noopener noreferrer" target="_blank">Income-tax Act, 1961, s6</a>
      (before), read 04-12-2026.
    </div>

    ${p.years.length > 0
      ? html`
          <section class="card">
            <h2>Year by year</h2>
            <div class="table-scroll">
              <table>
                <thead><tr><th>Year</th><th class="amount">Days in India</th><th class="amount">Four years before</th><th>Result</th></tr></thead>
                <tbody>
                  ${p.years.map((y) => html`
                    <tr>
                      <td>${formatTaxYear(y.fy)}${y.inProgress ? html` <span class="chip">so far</span>` : html``}</td>
                      <td class="amount">${y.days}</td>
                      <td class="amount">${y.previous4}</td>
                      <td>
                        <strong>${STATUS_LABELS[y.status]}</strong>
                        <details><summary class="linkish">Why</summary>
                          <ul class="faint">${y.reasons.map((r) => html`<li>${r}</li>`)}</ul>
                        </details>
                      </td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>
            <p class="faint">
              The year in progress counts the days so far. The tax estimate uses each
              year's result once you have saved your answers below.
            </p>
          </section>
        `
      : html``}

    <section class="card">
      <h2>Your stays in India</h2>
      ${p.stays.length > 0
        ? html`
            <div class="table-scroll">
              <table>
                <thead><tr><th>Arrived</th><th>Left</th><th class="amount">Days</th><th></th></tr></thead>
                <tbody>
                  ${p.stays.map((s) => html`
                    <tr>
                      <td>${formatDate(s.arrivedOn)}</td>
                      <td>${s.leftOn ? formatDate(s.leftOn) : html`<span class="faint">still here</span>`}</td>
                      <td class="amount">${stayDays(s, p.today)}</td>
                      <td>
                        <form method="post" action="/tax/residence/stays/${s.id}/delete">
                          <button class="button-small" type="submit">Remove</button>
                        </form>
                      </td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>
          `
        : html`<p class="faint">None yet. Add each stay from your passport stamps or tickets.</p>`}
      <form method="post" action="/tax/residence/stays" style="margin-top:.75rem">
        <div class="row" style="gap:1rem;flex-wrap:wrap;align-items:flex-end">
          <div class="field">
            <label for="stay-arrived">Arrived in India</label>
            <input id="stay-arrived" name="arrived" placeholder="DD-MM-YYYY" required>
          </div>
          <div class="field">
            <label for="stay-left">Left India</label>
            <input id="stay-left" name="left" placeholder="Blank if still here">
          </div>
          <button type="submit">Add the stay</button>
        </div>
      </form>
    </section>

    <form class="card" method="post" action="/tax/residence">
      <h2>What the tests ask</h2>
      ${when(!p.profile, () => html`<p class="faint">Until you save these, the tax estimate assumes you are resident.</p>`)}
      <div class="field">
        <label for="before-log">Before the first stay above, you lived</label>
        <select id="before-log" name="before_log">
          <option value="india" ${f.beforeLog === "india" ? "selected" : ""}>in India</option>
          <option value="abroad" ${f.beforeLog === "abroad" ? "selected" : ""}>outside India</option>
        </select>
        <p class="field-hint">The tests look back four, seven and ten years, so earlier years need an answer too.</p>
      </div>
      ${check("citizen", f.citizen, "I am a citizen of India")}
      ${check("citizen_or_pio", f.citizenOrPio, "I am a citizen of India or a person of Indian origin")}
      ${check("employment_abroad", f.employmentAbroad, "I left India for a job abroad, or as crew of an Indian ship")}
      <div class="field" style="margin-left:1.5rem">
        <label for="left-for-job-fy">The tax year I left</label>
        <select id="left-for-job-fy" name="left_for_job_fy">
          <option value="" ${f.leftForJobFy == null ? "selected" : ""}>Not given</option>
          ${leftYears(p.today, f.leftForJobFy ?? null).map((y) => html`
            <option value="${y}" ${f.leftForJobFy === y ? "selected" : ""}>${formatTaxYear(y)}</option>`)}
        </select>
        <p class="field-hint">
          The 60-day test is lifted only in the year you left. In later years, coming to India
          is a visit: no 60-day test, or 120 days where your Indian income is over ₹15 lakh.
        </p>
      </div>
      ${check("visiting", f.visiting, "I live outside India and come here on visits")}
      ${check("income_over_15l", f.incomeOver15l, "My total income, other than from foreign sources, is over ₹15 lakh",
        "This is what changes the 60-day test to 120 days for a visitor, and what deemed residence turns on.")}
      ${check("taxed_elsewhere", f.taxedElsewhere, "I am liable to tax in another country because I live or am domiciled there")}
      ${check("fema_outside_india", f.femaOutsideIndia, "I am a person resident outside India under FEMA",
        "FEMA's test, not the Income-tax Act's: it is what makes NRE interest exempt. Somebody who has come back to live in India usually is not.")}
      <button type="submit" style="margin-top:1rem">Save the answers</button>
    </form>

    <section class="card">
      <h2>What this does not do</h2>
      <ul class="checks">
        <li>Answers that change from year to year. The ones above apply to every year, but for the year you left for a job.</li>
        <li>The rules for days on a foreign-bound ship, which the Act leaves to be prescribed.</li>
        <li>A tie-breaker under a tax treaty, for somebody resident in two countries.</li>
        <li>What a non-resident is taxed on beyond the estimate's own changes: foreign income is never read here.</li>
      </ul>
    </section>
  `;
}

export interface ResidenceTaxProps {
  fy: number;
  residence: YearResidence | null;
  tagged: TaggedInterest[];
  /** Exempt interest taken off the ledger's starting figure (only when nothing was saved). */
  exemptFromLedger: Paise;
  /** Whether the gross came from a saved declaration, so exempt interest is the member's to leave out. */
  declared: boolean;
  pf: { name: string; estimate: PfInterestEstimate | null }[];
  uans: string[];
}

/** The tax page's residence card: status, NRE/NRO/FCNR interest, PF interest over the limit. */
export function renderResidenceTax(p: ResidenceTaxProps): SafeHtml {
  const exempt = p.tagged.filter((t) => t.treatment === "exempt").reduce((s, t) => s + t.interest, 0);
  const pfTaxable = p.pf.reduce((s, x) => s + (x.estimate?.taxableInterest ?? 0), 0);
  const pfUnknown = p.pf.filter((x) => x.estimate === null);
  return html`
    <section class="card" data-testid="residence-card">
      <h2>Residence${p.tagged.length > 0 ? " and NRI accounts" : ""}${p.pf.length > 0 ? ", and PF interest" : ""}</h2>
      ${p.residence
        ? html`
            <p style="margin-top:0">
              On your days in India, ${formatTaxYear(p.fy)}${p.residence.inProgress ? " so far" : ""}:
              <strong>${STATUS_LABELS[p.residence.status]}</strong> (${p.residence.days} days).
              <a href="/tax/residence">See why or change it</a>.
            </p>
            ${when(p.residence.status === "non-resident", () => html`
              <p class="faint">
                As a non-resident the estimate gives no rebate under section 87A and no
                marginal relief on it, uses the under-60 table whatever your age, and sets
                no unused basic exemption against gains. Those are a resident's.
              </p>
            `)}
          `
        : html`
            <p style="margin-top:0" class="faint">
              The estimate assumes you are resident. If you live abroad for part of the year,
              <a href="/tax/residence">count your days in India</a>.
            </p>
          `}
      ${p.tagged.length > 0
        ? html`
            <div class="table-scroll">
              <table>
                <thead><tr><th>Account</th><th class="amount">Interest</th><th>Treatment</th></tr></thead>
                <tbody>
                  ${p.tagged.map((t) => html`
                    <tr>
                      <td>${t.name}<br><span class="faint">${RESIDENCE_TAG_LABELS[t.tag]}</span></td>
                      <td class="amount">${formatPaise(t.interest)}</td>
                      <td><strong>${t.treatment === "exempt" ? "Exempt" : "Taxable"}</strong><br><span class="faint">${t.why}</span></td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>
            ${exempt > 0
              ? p.declared
                ? html`<p class="field-hint" data-testid="exempt-interest-hint">${formatPaise(exempt as Paise)} of this is exempt for you: leave it out of the gross income you enter below.</p>`
                : html`<p class="field-hint" data-testid="exempt-interest-hint">${formatPaise(p.exemptFromLedger)} of exempt interest credited to these accounts is left out of the ledger's starting figure.</p>`
              : html``}
            <p class="faint">
              Interest on a savings account is the money in whose memo or payee says "interest";
              on a deposit with terms, what the terms accrue in the year. A deposit paying out
              interest is counted where the payout lands. Tag an account NRE, NRO or FCNR on its own page.
            </p>
          `
        : html``}
      ${p.pf.length > 0
        ? html`
            <h3>EPF interest over the limit</h3>
            <p class="faint">
              Interest on your own contributions above ₹2,50,000 a year (₹5,00,000 where the employer
              puts in nothing), made from 01-04-2021, is taxable (Income-tax Act, 2025, Schedule II,
              Sl. No. 4; Rule 277).
            </p>
            ${pfTaxable > 0
              ? html`<p data-testid="pf-taxable"><strong>${formatPaise(pfTaxable as Paise)}</strong> of PF interest this year is taxable on these figures. It is not in the estimate by itself: add it to your gross income.</p>`
              : html``}
            <ul class="faint">
              ${p.pf.map((x) => html`<li>${x.name}: ${x.estimate
                ? html`${formatPaise(x.estimate.contributed)} paid in, ${formatPaise(x.estimate.overThreshold)} over ${formatPaise(x.estimate.threshold)}, ${formatPaise(x.estimate.taxableInterest)} taxable interest.`
                : html`not checked. Say on its page whether its register is your own share.`}</li>`)}
            </ul>
            ${when(pfUnknown.length === 0 && p.pf.length > 0, () => html`
              <p class="faint">Withdrawals are not taken off the taxable part, and contributions before the account's start date are not seen.</p>
            `)}
          `
        : html``}
      ${when(p.uans.length > 1, () => html`
        <p class="notice notice-warning">
          Your EPF member IDs are under ${p.uans.length} UANs (${p.uans.join(", ")}). One person
          should have one: ask EPFO to merge them so the balances come together.
        </p>
      `)}
    </section>
  `;
}
