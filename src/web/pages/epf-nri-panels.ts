/**
 * EPF-2 and NRI-1 · Two small panels on an account's page: an EPF's member IDs
 * across employers, and a bank account's NRE / NRO / FCNR tag.
 */

import { html, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate } from "../../core/dates.ts";
import type { EpfFlag, EpfMemberId, EpfSettings, PfInterestEstimate } from "../../domain/epf.ts";
import { RESIDENCE_TAGS, RESIDENCE_TAG_LABELS, type ResidenceTag } from "../../domain/nri-accounts.ts";
import { formatTaxYear } from "../../domain/tax-year.ts";

export interface EpfPanelProps {
  accountId: string;
  ids: EpfMemberId[];
  flags: EpfFlag[];
  settings: EpfSettings;
  thisYear: PfInterestEstimate | null;
}

export function renderEpfPanel(p: EpfPanelProps): SafeHtml {
  const share = (v: number | null) => (v === null ? html`<span class="faint">—</span>` : formatPaise(v as Paise));
  return html`
    <section class="card" id="epf">
      <h2>Member IDs</h2>
      <p class="faint" style="margin-top:0">
        Each employer gives you a member ID under your UAN. A past employer's balance stays
        under its member ID until you transfer it, so list them all here.
      </p>
      ${p.flags.map((f) => html`<p class="notice notice-warning" data-testid="epf-flag">${f.message}</p>`)}
      ${p.ids.length > 0
        ? html`
            <div class="table-scroll">
              <table>
                <thead><tr>
                  <th>Member ID</th><th>Employer and dates</th>
                  <th class="amount">Employee</th><th class="amount">Employer</th><th class="amount">Pension (EPS)</th><th></th>
                </tr></thead>
                <tbody>
                  ${p.ids.map((m) => html`
                    <tr>
                      <td>${m.memberId}${m.uan ? html`<br><span class="faint">UAN ${m.uan}</span>` : html``}</td>
                      <td>
                        ${m.employer ?? html`<span class="faint">Employer not given</span>`}
                        <br><span class="faint">
                          ${m.joinedOn ? formatDate(m.joinedOn) : "?"} to ${m.leftOn ? formatDate(m.leftOn) : "now"}
                          ${m.leftOn ? (m.transferred ? " · transferred" : " · not transferred") : ""}
                        </span>
                      </td>
                      <td class="amount">${share(m.employeeShare)}</td>
                      <td class="amount">${share(m.employerShare)}</td>
                      <td class="amount">${share(m.pensionShare)}${m.sharesAsOf ? html`<br><span class="faint">at ${formatDate(m.sharesAsOf)}</span>` : html``}</td>
                      <td>
                        ${when(m.leftOn !== null, () => html`
                          <form method="post" action="/accounts/${p.accountId}/deposit/epf-ids/${m.id}/transferred">
                            <input type="hidden" name="transferred" value="${m.transferred ? "0" : "1"}">
                            <button class="button-small" type="submit">${m.transferred ? "Not transferred" : "Mark transferred"}</button>
                          </form>
                        `)}
                        <form method="post" action="/accounts/${p.accountId}/deposit/epf-ids/${m.id}/delete">
                          <button class="button-small" type="submit">Remove</button>
                        </form>
                      </td>
                    </tr>
                  `)}
                </tbody>
              </table>
            </div>
            <p class="faint">
              The pension (EPS) share is not part of this balance: it is paid as a pension or a
              withdrawal benefit under its own scheme.
            </p>
          `
        : html``}
      <details ${p.ids.length === 0 ? "open" : ""}>
        <summary class="linkish">Add a member ID</summary>
        <form method="post" action="/accounts/${p.accountId}/deposit/epf-ids" style="margin-top:.75rem">
          <div class="row" style="gap:1rem;flex-wrap:wrap;align-items:flex-end">
            <div class="field"><label for="epf-mid">Member ID</label><input id="epf-mid" name="member_id" required autocomplete="off"></div>
            <div class="field"><label for="epf-uan">UAN</label><input id="epf-uan" name="uan" inputmode="numeric" autocomplete="off"></div>
            <div class="field"><label for="epf-emp">Employer</label><input id="epf-emp" name="employer"></div>
            <div class="field"><label for="epf-joined">Joined</label><input id="epf-joined" name="joined" placeholder="DD-MM-YYYY"></div>
            <div class="field"><label for="epf-left">Left</label><input id="epf-left" name="left" placeholder="Blank if still there"></div>
          </div>
          <p class="faint">From the passbook, if you have it:</p>
          <div class="row" style="gap:1rem;flex-wrap:wrap;align-items:flex-end">
            <div class="field"><label for="epf-ee">Employee share</label><input id="epf-ee" name="employee_share" class="amount-input" inputmode="decimal"></div>
            <div class="field"><label for="epf-er">Employer share</label><input id="epf-er" name="employer_share" class="amount-input" inputmode="decimal"></div>
            <div class="field"><label for="epf-eps">Pension (EPS)</label><input id="epf-eps" name="pension_share" class="amount-input" inputmode="decimal"></div>
            <div class="field"><label for="epf-asof">Passbook date</label><input id="epf-asof" name="shares_as_of" placeholder="DD-MM-YYYY"></div>
          </div>
          <label class="row" style="gap:.5rem"><input type="checkbox" name="transferred" value="1"> Its balance has been transferred on</label>
          <button type="submit" style="margin-top:.75rem">Add the member ID</button>
        </form>
      </details>

      <h3>Tax on PF interest</h3>
      <form method="post" action="/accounts/${p.accountId}/deposit/epf-settings">
        <label class="row" style="gap:.5rem;align-items:flex-start">
          <input type="checkbox" name="register_own_share" value="1" ${p.settings.registerOwnShare ? "checked" : ""}>
          <span>This account's register holds only my own contributions (employee share and VPF)</span>
        </label>
        <label class="row" style="gap:.5rem;align-items:flex-start">
          <input type="checkbox" name="no_employer_contribution" value="1" ${p.settings.noEmployerContribution ? "checked" : ""}>
          <span>No employer contributes to it</span>
        </label>
        <button class="button-small" type="submit" style="margin-top:.5rem">Save</button>
      </form>
      ${p.thisYear
        ? html`
            <p data-testid="epf-taxable">
              ${formatTaxYear(p.thisYear.fy)} so far: ${formatPaise(p.thisYear.contributed)} paid in,
              ${formatPaise(p.thisYear.overThreshold)} over ${formatPaise(p.thisYear.threshold)},
              and <strong>${formatPaise(p.thisYear.taxableInterest)}</strong> of the year's interest taxable.
            </p>
          `
        : html``}
      <p class="faint">
        Interest on your own contributions above ₹2,50,000 a year, or ₹5,00,000 where the employer
        puts in nothing, made from 01-04-2021, is taxable (Income-tax Act, 2025, Schedule II,
        Sl. No. 4; Rule 277 of the 2026 Rules). It is worked out only when the register is your own
        share, because a register with the employer's share in it would overstate it.
      </p>
    </section>
  `;
}

export function renderResidenceTagPanel(accountId: string, tag: ResidenceTag | null): SafeHtml {
  return html`
    <section class="card" id="residence">
      <h2>Held as</h2>
      <form method="post" action="/accounts/${accountId}/residence" class="row" style="gap:1rem;flex-wrap:wrap;align-items:flex-end">
        <div class="field" style="margin:0">
          <label for="res-tag">For a non-resident's account</label>
          <select id="res-tag" name="tag">
            <option value="" ${tag === null ? "selected" : ""}>An ordinary resident account</option>
            ${RESIDENCE_TAGS.map((t) => html`<option value="${t}" ${tag === t ? "selected" : ""}>${RESIDENCE_TAG_LABELS[t]}</option>`)}
          </select>
        </div>
        <button class="button-small" type="submit">Save</button>
      </form>
      <p class="faint">
        The tax estimate treats NRE interest as exempt while you are a person resident outside
        India under FEMA, FCNR interest as exempt while you are non-resident or not ordinarily
        resident, and NRO interest as taxable, with tax deducted by the bank.
      </p>
    </section>
  `;
}
