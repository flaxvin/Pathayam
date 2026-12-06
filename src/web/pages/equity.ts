/**
 * RSU-1 · Shares from an employer (grants, vests, sell-to-cover), SBI's TT
 * buying rates, a foreign dividend, and the Schedule FA helper.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate, type IsoDate } from "../../core/dates.ts";
import { formatPrice } from "../../portfolio/holdings.ts";
import { formatForeign, isCurrency } from "../../core/currency.ts";
import {
  GRANT_KINDS, GRANT_KIND_LABELS, unitsText, describeRate,
  type GrantView, type VestPreview, type ScheduleFa, type FaValue,
} from "../../domain/equity-comp.ts";

export interface EquityPageProps {
  grants: GrantView[];
  accounts: { id: string; name: string }[];
  instruments: { id: string; name: string; currency: string; symbol: string | null }[];
  /** Whether US prices can be fetched here (an Alpha Vantage key is set). */
  priceFeed: boolean;
  today: IsoDate;
}

function money(currency: string, micro: number): string {
  return `${currency === "INR" ? "₹" : `${currency} `}${formatPrice(micro)}`;
}

export function renderEquity(p: EquityPageProps): SafeHtml {
  const unvestedTotal = p.grants.reduce((s, g) => s + (g.unvestedValue ?? 0), 0);
  return html`
    <h1>Shares from your employer</h1>
    <p>
      RSUs, stock options and ESPP purchases. Each vest adds the shares to your
      portfolio at the fair market value your employer used, which is also their
      cost when you sell. Unvested units are shown here and are not counted in
      net worth until they vest.
    </p>
    <p class="row" style="gap:.5rem;flex-wrap:wrap">
      <a class="button" href="/portfolio/rates/sbi">SBI TT buying rates</a>
      <a class="button" href="/portfolio/schedule-fa">Schedule FA helper</a>
    </p>
    ${when(!p.priceFeed, () => html`
      <p class="notice">
        US share prices are not fetched on this copy: no Alpha Vantage key is set
        (ALPHA_VANTAGE_KEY, which has a free tier). Enter prices by hand on each
        share's page; the unvested value and Schedule FA use what you enter.
      </p>
    `)}
    ${when(unvestedTotal > 0, () => html`
      <p><strong>Unvested, not in net worth:</strong> ${formatPaise(unvestedTotal)}</p>
    `)}

    ${p.grants.map((g) => grantCard(g, p.today))}

    ${addGrantForm(p)}
  `;
}

function grantCard(v: GrantView, today: IsoDate): SafeHtml {
  const g = v.grant;
  const cur = v.instrument.currency;
  return html`
    <section class="card" id="grant-${g.id}">
      <h2>${g.employer} · ${GRANT_KIND_LABELS[g.kind]}</h2>
      <p class="faint">
        ${unitsText(g.units)} units of ${v.instrument.name} granted ${formatDate(g.grant_date)}, into ${v.accountName}.
        ${g.exercise_price > 0 ? `Exercise price ${money(cur, g.exercise_price)}.` : ""}
        ${g.cancelled_at ? `Unvested units forfeited from ${formatDate(g.cancelled_at)}.` : ""}
      </p>
      <p>
        Vested ${unitsText(v.vestedUnits)} · Unvested ${unitsText(v.unvestedUnits)}
        ${v.unvestedValue !== null ? html` · worth about ${formatPaise(v.unvestedValue)}` : html``}
      </p>
      ${when(Boolean(v.unvestedNote), () => html`<p class="field-hint">${v.unvestedNote}</p>`)}
      ${when(v.overdue.length > 0, () => html`
        <p class="notice">
          ${v.overdue.length === 1 ? "A vest" : `${v.overdue.length} vests`} due by ${formatDate(today)}
          ${v.overdue.length === 1 ? "is" : "are"} not recorded yet.
          <a href="/portfolio/equity/${g.id}/vest?date=${v.overdue[0]!.date}&units=${v.overdue[0]!.units / 1000}">Record it</a>
        </p>
      `)}
      <details>
        <summary>Schedule (${v.schedule.length} dates)</summary>
        <div class="table-scroll">
        <table>
          <thead><tr><th>Date</th><th class="amount">Units</th><th></th></tr></thead>
          <tbody>
            ${v.schedule.map((t) => html`
              <tr><td>${formatDate(t.date)}</td><td class="amount">${unitsText(t.units)}</td>
                <td class="faint">${t.recorded ? "recorded" : g.cancelled_at ? "forfeited" : t.date <= today ? "due" : ""}</td></tr>`)}
          </tbody>
        </table></div>
      </details>
      ${when(v.vests.length > 0, () => html`
        <div class="table-scroll">
        <table>
          <thead><tr><th>Vested</th><th class="amount">Units</th><th class="amount">FMV</th>
            <th class="amount">Sold to cover</th><th class="amount">Perquisite</th><th></th></tr></thead>
          <tbody>
            ${v.vests.map((x) => html`
              <tr>
                <td>${formatDate(x.vest_date)}<div class="faint">${describeRate({ rate: x.rate, asOf: x.rate_date, source: x.rate_source }, cur)}</div></td>
                <td class="amount">${unitsText(x.units)}</td>
                <td class="amount">${money(cur, x.fmv)}</td>
                <td class="amount">${x.cover_units > 0 ? unitsText(x.cover_units) : "–"}</td>
                <td class="amount">${formatPaise(x.perquisite)}</td>
                <td>
                  <form method="post" action="/portfolio/equity/vest/${x.id}/delete" class="inline">
                    <button class="button button-quiet" type="submit">Delete</button>
                  </form>
                </td>
              </tr>`)}
          </tbody>
        </table></div>
      `)}
      <p class="row" style="gap:.5rem;flex-wrap:wrap">
        ${when(!g.cancelled_at && v.unvestedUnits > 0, () => html`
          <a class="button button-primary" href="/portfolio/equity/${g.id}/vest${v.overdue[0] || v.nextVest
            ? `?date=${(v.overdue[0] ?? v.nextVest)!.date}&units=${(v.overdue[0] ?? v.nextVest)!.units / 1000}` : ""}">Record a vest</a>
          <form method="post" action="/portfolio/equity/${g.id}/cancel" class="inline">
            <button class="button" type="submit">Left the company: forfeit unvested</button>
          </form>
        `)}
        ${when(v.vests.length === 0, () => html`
          <form method="post" action="/portfolio/equity/${g.id}/delete" class="inline">
            <button class="button button-quiet" type="submit">Delete grant</button>
          </form>
        `)}
      </p>
    </section>
  `;
}

function addGrantForm(p: EquityPageProps): SafeHtml {
  if (p.accounts.length === 0) {
    return html`
      <section class="card">
        <h2>Add a grant</h2>
        <p>First <a href="/portfolio/asset/new">add an investment account</a> for the broker your shares land in.</p>
      </section>
    `;
  }
  return html`
    <section class="card">
      <h2>Add a grant</h2>
      <form method="post" action="/portfolio/equity">
        <div class="grid-2">
          <div class="field">
            <label for="kind">Kind</label>
            <select id="kind" name="kind">
              ${GRANT_KINDS.map((k) => html`<option value="${k}">${GRANT_KIND_LABELS[k]}</option>`)}
            </select>
          </div>
          <div class="field">
            <label for="employer">Employer</label>
            <input id="employer" name="employer" required maxlength="120" autocomplete="organization">
          </div>
          <div class="field">
            <label for="account_id">Shares land in</label>
            <select id="account_id" name="account_id">
              ${p.accounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
            </select>
          </div>
          <div class="field">
            <label for="instrument_id">Share</label>
            <select id="instrument_id" name="instrument_id">
              <option value="">A new one (below)</option>
              ${p.instruments.map((i) => html`<option value="${i.id}">${i.name}${i.symbol ? ` (${i.symbol})` : ""} · ${i.currency}</option>`)}
            </select>
          </div>
          <div class="field">
            <label for="share_name">New share's name</label>
            <input id="share_name" name="share_name" maxlength="120" placeholder="Acme Inc.">
          </div>
          <div class="field">
            <label for="symbol">Ticker</label>
            <input id="symbol" name="symbol" maxlength="20" placeholder="ACME" autocapitalize="characters">
          </div>
          <div class="field">
            <label for="currency">Currency</label>
            <input id="currency" name="currency" maxlength="3" value="USD" autocapitalize="characters">
          </div>
          <div class="field">
            <label for="units">Units granted</label>
            <input id="units" name="units" inputmode="decimal" required>
          </div>
          <div class="field">
            <label for="grant_date">Grant date</label>
            <input id="grant_date" name="grant_date" type="date" required value="${p.today}">
          </div>
          <div class="field">
            <label for="vest_start">Vesting starts</label>
            <input id="vest_start" name="vest_start" type="date">
            <p class="field-hint">Blank is the grant date.</p>
          </div>
          <div class="field">
            <label for="cliff_months">Cliff, months</label>
            <input id="cliff_months" name="cliff_months" inputmode="numeric" value="12">
          </div>
          <div class="field">
            <label for="every_months">Then every, months</label>
            <input id="every_months" name="every_months" inputmode="numeric" value="3">
          </div>
          <div class="field">
            <label for="total_months">Over, months</label>
            <input id="total_months" name="total_months" inputmode="numeric" value="48">
          </div>
          <div class="field">
            <label for="exercise_price">Exercise or purchase price per unit</label>
            <input id="exercise_price" name="exercise_price" inputmode="decimal" placeholder="0 for an RSU">
          </div>
        </div>
        <button class="button-primary" type="submit">Add grant</button>
      </form>
    </section>
  `;
}

export interface VestFormProps {
  view: GrantView;
  input: { date: string; units: string; fmv: string; rate: string; coverUnits: string; coverPrice: string };
  preview: VestPreview | null;
  error: string | null;
}

export function renderVestForm(p: VestFormProps): SafeHtml {
  const g = p.view.grant;
  const cur = p.view.instrument.currency;
  const action = `/portfolio/equity/${g.id}/vest`;
  const fields = html`
    <div class="grid-2">
      <div class="field">
        <label for="date">${g.kind === "rsu" ? "Vest date" : g.kind === "esop" ? "Exercise date" : "Purchase date"}</label>
        <input id="date" name="date" type="date" required value="${p.input.date}">
      </div>
      <div class="field">
        <label for="units">Units</label>
        <input id="units" name="units" inputmode="decimal" required value="${p.input.units}">
      </div>
      <div class="field">
        <label for="fmv">Fair market value per unit (${cur})</label>
        <input id="fmv" name="fmv" inputmode="decimal" required value="${p.input.fmv}">
        <p class="field-hint">The one your employer used: on the payslip, Form 16 or the broker's release note.</p>
      </div>
      <div class="field">
        <label for="rate">Rupees for one ${cur}</label>
        <input id="rate" name="rate" inputmode="decimal" value="${p.input.rate}">
        <p class="field-hint">Blank uses SBI's TT buying rate for the last day of the month before, if you have entered it.</p>
      </div>
      <div class="field">
        <label for="cover_units">Units sold to cover tax</label>
        <input id="cover_units" name="cover_units" inputmode="decimal" value="${p.input.coverUnits}">
      </div>
      <div class="field">
        <label for="cover_price">Sold at, per unit (${cur})</label>
        <input id="cover_price" name="cover_price" inputmode="decimal" value="${p.input.coverPrice}">
        <p class="field-hint">Blank is the fair market value.</p>
      </div>
    </div>
  `;
  return html`
    <h1>Record a vest</h1>
    <p class="faint">${g.employer} · ${GRANT_KIND_LABELS[g.kind]} · ${p.view.instrument.name} ·
      ${unitsText(p.view.unvestedUnits)} units still to vest</p>
    ${when(Boolean(p.error), () => html`<p class="notice error">${p.error}</p>`)}
    <form method="get" action="${action}" class="card">
      ${fields}
      <button class="button" type="submit">Check the figures</button>
    </form>
    ${when(p.preview !== null, () => {
      const pv = p.preview!;
      return html`
        <section class="card">
          <h2>What this records</h2>
          <div class="table-scroll">
          <table><tbody>
            <tr><td>Rate</td><td class="amount">${describeRate(pv.rate, cur)}</td></tr>
            <tr><td>Perquisite, taxed as salary</td><td class="amount">${formatPaise(pv.perquisite)}</td></tr>
            <tr><td>Units kept</td><td class="amount">${unitsText(pv.keptUnits)}</td></tr>
            <tr><td>Their cost for capital gains</td><td class="amount">${formatPaise(pv.lotCost)}</td></tr>
            ${pv.coverProceeds > 0 ? html`
              <tr><td>Sold to cover tax, for</td><td class="amount">${formatPaise(pv.coverProceeds)}</td></tr>
              <tr><td>Gain on those</td><td class="amount">${formatPaise((pv.coverProceeds - pv.coverCost) as Paise)}</td></tr>` : html``}
          </tbody></table></div>
          <form method="post" action="/portfolio/equity/${g.id}/vest">
            ${raw(Object.entries({
              date: p.input.date, units: p.input.units, fmv: p.input.fmv, rate: p.input.rate,
              cover_units: p.input.coverUnits, cover_price: p.input.coverPrice,
            }).map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeAttr(v)}">`).join(""))}
            <button class="button-primary" type="submit">Record the vest</button>
            <a class="button button-quiet" href="/portfolio/equity">Cancel</a>
          </form>
        </section>
      `;
    })}
  `;
}

function escapeAttr(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderTtRates(p: {
  rates: { currency: string; asOf: IsoDate; rate: number }[];
  currencies: string[];
  today: IsoDate;
  skipped?: string[];
}): SafeHtml {
  const options = (p.currencies.length ? p.currencies : ["USD"]);
  return html`
    <h1>SBI TT buying rates</h1>
    <p>
      The Income-tax Rules turn foreign income into rupees at State Bank of
      India's telegraphic transfer buying rate: for a vest, a dividend or a
      sale, the rate on the last day of the month before. SBI publishes these
      in its daily forex card rates; there is no free feed, so enter the ones
      you need here. Until you do, figures use the reference rate the app
      fetches each morning, and say so.
    </p>
    ${when((p.skipped?.length ?? 0) > 0, () => html`
      <p class="notice">These lines did not read as a date and a rate: ${p.skipped!.join("; ")}</p>
    `)}
    <section class="card">
      <h2>Add rates</h2>
      <form method="post" action="/portfolio/rates/sbi">
        <div class="grid-2">
          <div class="field">
            <label for="currency">Currency</label>
            <select id="currency" name="currency">
              ${options.map((c) => html`<option value="${c}">${c}</option>`)}
            </select>
          </div>
          <div class="field">
            <label for="as_of">Date</label>
            <input id="as_of" name="as_of" type="date" value="${p.today}">
          </div>
          <div class="field">
            <label for="rate">Rupees for one unit</label>
            <input id="rate" name="rate" inputmode="decimal">
          </div>
        </div>
        <div class="field">
          <label for="paste">Or paste several, one per line</label>
          <textarea id="paste" name="paste" rows="5" placeholder="31-03-2026, 94.12"></textarea>
        </div>
        <button class="button-primary" type="submit">Save</button>
      </form>
    </section>
    ${when(p.rates.length > 0, () => html`
      <section class="card">
        <h2>Entered</h2>
        <div class="table-scroll">
        <table>
          <thead><tr><th>Currency</th><th>Date</th><th class="amount">Rate</th><th></th></tr></thead>
          <tbody>
            ${p.rates.map((r) => html`
              <tr><td>${r.currency}</td><td>${formatDate(r.asOf)}</td><td class="amount">₹${r.rate.toFixed(4)}</td>
                <td><form method="post" action="/portfolio/rates/sbi/delete" class="inline">
                  <input type="hidden" name="currency" value="${r.currency}">
                  <input type="hidden" name="as_of" value="${r.asOf}">
                  <button class="button button-quiet" type="submit">Delete</button>
                </form></td></tr>`)}
          </tbody>
        </table></div>
      </section>
    `)}
  `;
}

export function renderForeignDividend(p: {
  holdingId: string; instrumentName: string; currency: string;
  budgetAccounts: { id: string; name: string }[]; today: IsoDate;
}): SafeHtml {
  return html`
    <h1>Dividend on ${p.instrumentName}</h1>
    <p class="faint">
      In ${p.currency}, as the broker shows it. It is turned into rupees at SBI's
      TT buying rate for the last day of the month before it was paid, and the
      tax withheld abroad is kept with it for the tax page.
    </p>
    <form method="post" action="/portfolio/${p.holdingId}/foreign-dividend" class="card">
      <div class="grid-2">
        <div class="field">
          <label for="date">Paid on</label>
          <input id="date" name="date" type="date" required value="${p.today}">
        </div>
        <div class="field">
          <label for="gross">Dividend before tax (${p.currency})</label>
          <input id="gross" name="gross" inputmode="decimal" required>
        </div>
        <div class="field">
          <label for="withheld">Tax withheld abroad (${p.currency})</label>
          <input id="withheld" name="withheld" inputmode="decimal" placeholder="0.00">
        </div>
        <div class="field">
          <label for="rate">Rupees for one ${p.currency}</label>
          <input id="rate" name="rate" inputmode="decimal">
          <p class="field-hint">Blank looks the rate up.</p>
        </div>
        <div class="field">
          <label for="to_account_id">Paid into</label>
          <select id="to_account_id" name="to_account_id">
            <option value="">Stayed with the broker</option>
            ${p.budgetAccounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
          </select>
        </div>
      </div>
      <button class="button-primary" type="submit">Save dividend</button>
      <a class="button button-quiet" href="/portfolio/${p.holdingId}">Cancel</a>
    </form>
  `;
}

function faCell(v: FaValue, currency: string): SafeHtml {
  if (v.inr === null) return html`<td class="amount"><span class="faint">missing</span><div class="faint">${v.rateNote}</div></td>`;
  return html`<td class="amount">${formatPaise(v.inr)}
    ${v.native ? html`<div class="faint">${currency} ${isCurrency(currency) ? formatForeign(v.native, currency, { symbol: false, alwaysDecimals: true }) : (v.native / 100).toFixed(2)} on ${formatDate(v.date)}</div>` : html``}
    ${v.rateNote ? html`<div class="faint">${v.rateNote}</div>` : html``}</td>`;
}

export function renderScheduleFa(p: { fa: ScheduleFa; years: number[]; memberName: string }): SafeHtml {
  const fa = p.fa;
  return html`
    <h1>Schedule FA helper, calendar year ${String(fa.year)}</h1>
    <form method="get" action="/portfolio/schedule-fa" class="row no-print" style="gap:.5rem">
      <label for="year">Calendar year</label>
      <select id="year" name="year">
        ${p.years.map((y) => html`<option value="${String(y)}" ${raw(y === fa.year ? "selected" : "")}>${String(y)}</option>`)}
      </select>
      <button class="button" type="submit">Show</button>
    </form>
    <p>
      For ${p.memberName}. Schedule FA in the return asks for foreign assets held
      at any time in the calendar year, 1 January to 31 December, not the
      financial year: the return for the tax year that starts in April ${String(fa.year)}
      reports calendar year ${String(fa.year)}. These are working figures to copy
      from, not a filing. Check them against your broker's statements.
    </p>
    <p class="field-hint">
      Each figure is converted at SBI's TT buying rate for its own date where you
      have entered one (<a href="/portfolio/rates/sbi">SBI TT buying rates</a>), and
      otherwise at the reference rate, which is labelled. We have not been able to
      confirm the rate rule in the ITR instructions themselves; check it with
      your adviser.
    </p>
    ${when(fa.partial, () => html`<p class="notice">${String(fa.year)} is not over: closing figures are as of ${formatDate(fa.to)}.</p>`)}
    ${when(fa.missing.length > 0, () => html`
      <section class="card">
        <h2>What is missing</h2>
        <ul class="checks">${fa.missing.map((m) => html`<li>${m}</li>`)}</ul>
      </section>
    `)}
    ${when(fa.unplaced > 0, () => html`
      <p class="notice">${fa.unplaced} foreign holding${fa.unplaced === 1 ? " is" : "s are"} in an account with no holder named, so not here. Name the holder on the account.</p>
    `)}

    <section class="card">
      <h2>Foreign equity and debt interest (table A3)</h2>
      ${fa.holdings.length === 0
        ? html`<p>No foreign shares held in ${String(fa.year)}.</p>`
        : html`
          <div class="table-scroll">
          <table>
            <thead><tr>
              <th>Holding</th><th>Acquired</th><th class="amount">Initial value</th><th class="amount">Peak value</th>
              <th class="amount">Closing value</th><th class="amount">Gross paid or credited</th><th class="amount">Gross proceeds from sale</th>
            </tr></thead>
            <tbody>
              ${fa.holdings.map((h) => html`
                <tr>
                  <td>${h.instrument}${h.symbol ? ` (${h.symbol})` : ""}<div class="faint">${h.accountName}</div>
                    ${h.notes.map((n) => html`<div class="faint">${n}</div>`)}</td>
                  <td>${h.acquired ? formatDate(h.acquired) : "before the year"}</td>
                  <td class="amount">${formatPaise(h.initial)}<div class="faint">what the units cost, at the rate when acquired</div></td>
                  ${faCell(h.peak, h.currency)}
                  ${faCell(h.closing, h.currency)}
                  <td class="amount">${formatPaise(h.dividends)}</td>
                  <td class="amount">${formatPaise(h.proceeds)}</td>
                </tr>`)}
            </tbody>
          </table></div>
        `}
      <p class="field-hint">Country, entity address and nature of entity are asked for too; they are not stored here.</p>
    </section>

    <section class="card">
      <h2>Foreign accounts (table A2)</h2>
      ${fa.accounts.length === 0
        ? html`<p>No foreign-currency accounts in ${String(fa.year)}.</p>`
        : html`
          <div class="table-scroll">
          <table>
            <thead><tr><th>Account</th><th class="amount">Peak balance</th><th class="amount">Closing balance</th></tr></thead>
            <tbody>
              ${fa.accounts.map((a) => html`
                <tr>
                  <td>${a.name}${a.institution ? html`<div class="faint">${a.institution}</div>` : html``}
                    ${a.notes.map((n) => html`<div class="faint">${n}</div>`)}</td>
                  ${faCell(a.peak, a.currency)}
                  ${faCell(a.closing, a.currency)}
                </tr>`)}
            </tbody>
          </table></div>
        `}
    </section>
  `;
}
