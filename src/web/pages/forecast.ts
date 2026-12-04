/**
 * FORECAST-1 · The cash-flow forecast screen.
 *
 * One question first, per account: does anything run dry, and when. The
 * lowest point and the first day below zero or the floor lead; the chart,
 * the month-end table and the day-by-day list are there to check it against.
 * A what-if sits beside the baseline rather than replacing it, so the
 * difference is what is read.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate, formatMonth, monthOf, type IsoDate } from "../../core/dates.ts";
import { lineChart } from "../charts.ts";
import {
  FORECAST_MONTHS, SCENARIO_EVERY,
  type Forecast, type ForecastComparison, type Scenario, type ScenarioChange, type ForecastItem,
} from "../../domain/forecast.ts";

export interface ForecastPage {
  forecast: Forecast;
  /** The forecast with the chosen scenario laid over it. */
  withScenario: Forecast | null;
  comparison: ForecastComparison | null;
  scenarios: Scenario[];
  scenario: Scenario | null;
  /** Whether the viewer may change the chosen scenario. */
  canEdit: boolean;
  viewerMemberId: string | null;
  floorRupees: string;
  budget: string | null;
  schedules: { id: string; name: string; amount: Paise }[];
  loans: { id: string; name: string }[];
  today: IsoDate;
}

const EVERY_LABEL: Record<string, string> = {
  weekly: "Weekly", fortnightly: "Fortnightly", monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly",
};

function query(p: ForecastPage, over: Record<string, string | null> = {}): string {
  const q = new URLSearchParams();
  const values: Record<string, string | null> = {
    months: String(p.forecast.months), floor: p.floorRupees || null,
    scenario: p.scenario?.id ?? null, budget: p.budget, ...over,
  };
  for (const [k, v] of Object.entries(values)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `/forecast?${s}` : "/forecast";
}

function signed(amount: Paise): SafeHtml {
  return html`<span class="amount ${amount > 0 ? "amount-positive" : amount < 0 ? "amount-negative" : ""}">${formatPaise(amount)}</span>`;
}

function describeChange(c: ScenarioChange, p: ForecastPage): string {
  const acc = (id: string | null) =>
    id ? ` · ${p.forecast.accounts.find((a) => a.accountId === id)?.name ?? "an account"}` : "";
  switch (c.kind) {
    case "one-off":
      return `${c.label}: ${formatPaise(c.amount)} on ${formatDate(c.date)}${acc(c.accountId)}`;
    case "recurring":
      return `${c.label}: ${formatPaise(c.amount)} ${EVERY_LABEL[c.every]?.toLowerCase()} from ${formatDate(c.from)}` +
        `${c.until ? ` to ${formatDate(c.until)}` : ""}${acc(c.accountId)}`;
    case "remove":
      return `${c.label}${c.from ? `, from ${formatDate(c.from)}` : ""}`;
    case "change-amount":
      return `${c.label}, from ${formatDate(c.from)}`;
    case "prepayment":
      return `${c.label}: ${formatPaise(c.amount)} on ${formatDate(c.date)}, ` +
        (c.mode === "emi" ? "lowering the instalment" : "keeping the instalment and closing sooner");
    case "new-loan":
      return `${c.label}: ${formatPaise(c.principal)} at ${c.ratePct}% over ${c.months} months, ` +
        `first instalment ${formatDate(c.firstInstalment)}${acc(c.accountId)}`;
  }
}

function summaryTable(p: ForecastPage): SafeHtml {
  const f = p.forecast;
  const cmp = p.comparison;
  const rows = [...f.accounts, f.total];
  const scenarioRow = (id: string) => cmp?.rows.find((r) => r.accountId === id);
  return html`
    <div class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Account</th>
            <th class="amount">Today</th>
            <th class="amount">Lowest</th>
            <th>On</th>
            <th>Below zero from</th>
            <th class="amount">On ${formatDate(f.to)}</th>
            ${when(!!cmp, () => html`
              <th class="amount">Lowest, what if</th>
              <th class="amount">Change at the end</th>
            `)}
          </tr>
        </thead>
        <tbody>
          ${rows.map((a) => {
            const total = a === f.total;
            const s = scenarioRow(a.accountId);
            return html`
              <tr class="${a.firstBelowZero ? "state-overspent" : ""}">
                <td>${total ? html`<strong>${a.name}</strong>` : html`<a href="/accounts/${a.accountId}">${a.name}</a>`}</td>
                <td class="amount">${formatPaise(a.opening)}</td>
                <td class="amount ${a.lowest < 0 ? "amount-negative" : ""}">${formatPaise(a.lowest)}</td>
                <td>${formatDate(a.lowestOn)}</td>
                <td>${a.firstBelowZero
                  ? html`<span class="chip chip-danger">${formatDate(a.firstBelowZero)}</span>`
                  : f.floor > 0 && a.firstBelowFloor
                    ? html`<span class="chip chip-warning">under the floor ${formatDate(a.firstBelowFloor)}</span>`
                    : html`<span class="faint">no</span>`}</td>
                <td class="amount">${formatPaise(a.closing)}</td>
                ${when(!!cmp, () => html`
                  <td class="amount ${s && s.scenarioLowest < 0 ? "amount-negative" : ""}">
                    ${s ? formatPaise(s.scenarioLowest) : "—"}
                    ${when(!!s?.becomesNegative, () => html`<span class="chip chip-danger">goes below zero</span>`)}
                    ${when(!!s?.stopsBeingNegative, () => html`<span class="chip chip-positive">stays above zero</span>`)}
                  </td>
                  <td class="amount">${s ? signed(s.closingChange) : "—"}</td>
                `)}
              </tr>
            `;
          })}
        </tbody>
      </table>
    </div>
  `;
}

function chart(p: ForecastPage): SafeHtml {
  const f = p.forecast;
  if (f.total.daily.length < 2) return raw("");
  const dates = f.total.daily.map((_, i) => i);
  const step = Math.max(1, Math.floor(dates.length / 60));
  const pick = <T>(xs: T[]) => xs.filter((_, i) => i % step === 0 || i === xs.length - 1);
  const xLabels = pick(f.total.daily.map((_, i) => {
    const d = new Date(Date.parse(`${f.from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    return formatDate(d).slice(0, 5);
  }));
  const series = [{
    label: "All accounts",
    color: f.total.firstBelowZero ? "var(--danger)" : "var(--accent)",
    points: pick(f.total.daily).map((v) => v / 100), fill: true,
  }];
  if (p.withScenario) {
    series.push({
      label: `What if: ${p.scenario?.name ?? ""}`, color: "var(--warning)",
      points: pick(p.withScenario.total.daily).map((v) => v / 100), fill: false,
    });
  }
  if (f.floor > 0) {
    series.push({ label: "Floor", color: "var(--text-faint)", points: xLabels.map(() => f.floor / 100), fill: false });
  }
  return lineChart({ title: "All accounts together, day by day", xLabels, series });
}

function monthEnds(p: ForecastPage): SafeHtml {
  const f = p.forecast;
  // The last day of each month in the window, and the window's last day.
  const ends: { label: string; index: number }[] = [];
  for (let i = 0; i < f.total.daily.length; i++) {
    const d = new Date(Date.parse(`${f.from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    const next = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    if (monthOf(next) !== monthOf(d) || i === f.total.daily.length - 1) ends.push({ label: formatMonth(monthOf(d)), index: i });
  }
  return html`
    <div class="table-scroll">
      <table>
        <thead><tr><th>At the end of</th>${ends.map((e) => html`<th class="amount">${e.label}</th>`)}</tr></thead>
        <tbody>
          ${[...f.accounts, f.total].map((a) => html`
            <tr>
              <td>${a === f.total ? html`<strong>${a.name}</strong>` : a.name}</td>
              ${ends.map((e) => html`<td class="amount ${a.daily[e.index]! < 0 ? "amount-negative" : ""}">${formatPaise(a.daily[e.index]!)}</td>`)}
            </tr>
          `)}
        </tbody>
      </table>
    </div>
  `;
}

function dayByDay(p: ForecastPage): SafeHtml {
  const f = p.withScenario ?? p.forecast;
  const name = (i: ForecastItem) =>
    i.accountId ? f.accounts.find((a) => a.accountId === i.accountId)?.name ?? "" : "Not tied to one account";
  const byMonth = new Map<string, ForecastItem[]>();
  for (const i of f.items) (byMonth.get(monthOf(i.date)) ?? byMonth.set(monthOf(i.date), []).get(monthOf(i.date))!).push(i);
  if (byMonth.size === 0) return html`<p class="faint">Nothing is due in this window.</p>`;
  return html`${[...byMonth].map(([month, items], n) => html`
    <details ${raw(n === 0 ? "open" : "")} class="forecast-month">
      <summary><strong>${formatMonth(month)}</strong>
        <span class="faint">· ${items.length} ${items.length === 1 ? "item" : "items"}</span></summary>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Date</th><th>What</th><th>Account</th><th class="amount">Amount</th><th class="amount">All accounts after</th></tr></thead>
          <tbody>
            ${items.map((i) => {
              const idx = Math.round((Date.parse(`${i.date}T00:00:00Z`) - Date.parse(`${f.from}T00:00:00Z`)) / 86_400_000);
              const after = f.total.daily[idx]!;
              return html`
                <tr>
                  <td>${formatDate(i.date)}</td>
                  <td>${i.label}
                    ${when(!i.confirmed && i.source.kind !== "what-if", () => html`<span class="chip chip-warning">detected</span>`)}
                    ${when(i.source.kind === "what-if", () => html`<span class="chip">what if</span>`)}
                  </td>
                  <td class="${i.accountId ? "" : "faint"}">${name(i)}</td>
                  <td class="amount">${signed(i.amount)}</td>
                  <td class="amount ${after < 0 ? "amount-negative" : ""}">${formatPaise(after)}</td>
                </tr>
              `;
            })}
          </tbody>
        </table>
      </div>
    </details>
  `)}`;
}

function accountSelect(p: ForecastPage, id: string): SafeHtml {
  return html`
    <div class="field" style="margin:0">
      <label for="${id}">Account</label>
      <select id="${id}" name="account_id">
        <option value="">Not tied to one</option>
        ${p.forecast.accounts.map((a) => html`<option value="${a.accountId}">${a.name}</option>`)}
      </select>
    </div>
  `;
}

function amountFields(prefix: string, label = "Amount"): SafeHtml {
  return html`
    <div class="field" style="margin:0">
      <label for="${prefix}-amount">${label}</label>
      <input id="${prefix}-amount" name="amount" class="amount-input" inputmode="decimal" required style="max-width:9rem">
    </div>
    <div class="field" style="margin:0">
      <label for="${prefix}-dir">In or out</label>
      <select id="${prefix}-dir" name="direction">
        <option value="out">Out</option>
        <option value="in">In</option>
      </select>
    </div>
  `;
}

function changeForms(p: ForecastPage): SafeHtml {
  const s = p.scenario!;
  const form = (kind: string, title: string, body: SafeHtml) => html`
    <details class="forecast-add">
      <summary class="linkish">${title}</summary>
      <form method="post" action="/forecast/scenarios/${s.id}/changes" class="row" style="gap:.5rem;align-items:flex-end;flex-wrap:wrap;margin:.5rem 0">
        <input type="hidden" name="kind" value="${kind}">
        ${budgetField(p)}
        ${body}
        <button class="button-small" type="submit">Add</button>
      </form>
    </details>
  `;
  const removable = new Map<string, string>();
  for (const i of p.forecast.items) {
    if (i.source.kind === "what-if") continue;
    const key = `${i.source.kind}:${i.source.id}`;
    if (!removable.has(key)) removable.set(key, i.label);
  }
  return html`
    ${form("one-off", "A one-off amount in or out", html`
      <div class="field" style="margin:0"><label for="fo-label">What</label><input id="fo-label" name="label" placeholder="Laptop" style="max-width:12rem"></div>
      ${amountFields("fo")}
      <div class="field" style="margin:0"><label for="fo-date">On</label><input id="fo-date" name="date" type="date" value="${p.today}" required></div>
      ${accountSelect(p, "fo-acc")}
    `)}
    ${form("recurring", "A recurring amount in or out", html`
      <div class="field" style="margin:0"><label for="fr-label">What</label><input id="fr-label" name="label" placeholder="School fees" style="max-width:12rem"></div>
      ${amountFields("fr")}
      <div class="field" style="margin:0"><label for="fr-every">How often</label>
        <select id="fr-every" name="every">${SCENARIO_EVERY.map((e) => html`<option value="${e}" ${raw(e === "monthly" ? "selected" : "")}>${EVERY_LABEL[e]}</option>`)}</select></div>
      <div class="field" style="margin:0"><label for="fr-date">From</label><input id="fr-date" name="date" type="date" value="${p.today}" required></div>
      <div class="field" style="margin:0"><label for="fr-until">Until (optional)</label><input id="fr-until" name="until" type="date"></div>
      ${accountSelect(p, "fr-acc")}
    `)}
    ${when(p.schedules.length > 0, () => form("change-amount", "Change a salary or any schedule from a date", html`
      <div class="field" style="margin:0"><label for="fc-s">Schedule</label>
        <select id="fc-s" name="schedule_id">${p.schedules.map((sc) => html`<option value="${sc.id}">${sc.name} (${formatPaise(Math.abs(sc.amount))} ${sc.amount > 0 ? "in" : "out"})</option>`)}</select></div>
      ${amountFields("fc", "New amount")}
      <div class="field" style="margin:0"><label for="fc-date">From</label><input id="fc-date" name="date" type="date" value="${p.today}" required></div>
    `))}
    ${when(removable.size > 0, () => form("remove", "Take something out", html`
      <div class="field" style="margin:0"><label for="fx-item">What</label>
        <select id="fx-item" name="item">${[...removable].map(([k, label]) => html`<option value="${k}">${label}</option>`)}</select></div>
      <div class="field" style="margin:0"><label for="fx-date">From (optional)</label><input id="fx-date" name="date" type="date"></div>
    `))}
    ${when(p.loans.length > 0, () => form("prepayment", "Prepay a loan", html`
      <div class="field" style="margin:0"><label for="fp-l">Loan</label>
        <select id="fp-l" name="loan_id">${p.loans.map((l) => html`<option value="${l.id}">${l.name}</option>`)}</select></div>
      <div class="field" style="margin:0"><label for="fp-amount">Prepayment</label><input id="fp-amount" name="amount" class="amount-input" inputmode="decimal" required style="max-width:9rem"></div>
      <div class="field" style="margin:0"><label for="fp-date">On</label><input id="fp-date" name="date" type="date" value="${p.today}" required></div>
      <div class="field" style="margin:0"><label for="fp-mode">Afterwards</label>
        <select id="fp-mode" name="mode"><option value="tenure">Keep the instalment, close sooner</option><option value="emi">Lower the instalment</option></select></div>
    `))}
    ${form("new-loan", "A new loan", html`
      <div class="field" style="margin:0"><label for="fl-label">What</label><input id="fl-label" name="label" placeholder="Car loan" style="max-width:12rem"></div>
      <div class="field" style="margin:0"><label for="fl-amount">Borrowed</label><input id="fl-amount" name="amount" class="amount-input" inputmode="decimal" required style="max-width:9rem"></div>
      <div class="field" style="margin:0"><label for="fl-rate">Rate, % a year</label><input id="fl-rate" name="rate" inputmode="decimal" required style="max-width:6rem"></div>
      <div class="field" style="margin:0"><label for="fl-months">Months</label><input id="fl-months" name="months" inputmode="numeric" required style="max-width:5rem"></div>
      <div class="field" style="margin:0"><label for="fl-first">First instalment</label><input id="fl-first" name="first_instalment" type="date" required></div>
      <div class="field" style="margin:0"><label for="fl-paid">Money arrives (optional)</label><input id="fl-paid" name="disbursed_on" type="date"></div>
      ${accountSelect(p, "fl-acc")}
    `)}
  `;
}

/** The budget being looked at, so a what-if form comes back to it. */
function budgetField(p: ForecastPage): SafeHtml {
  return p.budget ? html`<input type="hidden" name="budget" value="${p.budget}">` : raw("");
}

function scenarioSection(p: ForecastPage): SafeHtml {
  const s = p.scenario;
  return html`
    <section class="card no-print">
      <h2>What if</h2>
      <p class="faint">
        A what-if is laid over the forecast and compared with it. It never posts anything or changes
        your schedules, loans or accounts.
      </p>
      ${when(p.scenarios.length > 0, () => html`
        <div class="row" style="flex-wrap:wrap;gap:.4rem">
          <a class="button button-small ${s ? "" : "button-primary"}" href="${query(p, { scenario: null })}">No what-if</a>
          ${p.scenarios.map((sc) => html`
            <a class="button button-small ${sc.id === s?.id ? "button-primary" : ""}" href="${query(p, { scenario: sc.id })}">
              ${sc.name}${sc.visibility === "household" ? " · shared" : ""}
            </a>
          `)}
        </div>
      `)}

      ${when(!!s, () => html`
        <h3 style="margin-top:1rem">${s!.name}</h3>
        <p class="faint">${s!.visibility === "household"
          ? "Shared with the household. Everybody can see and change it."
          : "Yours alone. Nobody else in the household sees it."}</p>
        ${s!.changes.length === 0
          ? html`<p class="faint">No changes yet. Add one below.</p>`
          : html`<ul class="plain-list">${s!.changes.map((c) => html`
              <li class="row-between" style="padding:.3rem 0;border-top:1px solid var(--border)">
                <span>${describeChange(c, p)}</span>
                ${when(p.canEdit, () => html`
                  <form method="post" action="/forecast/scenarios/${s!.id}/remove-change">${budgetField(p)}
                    <input type="hidden" name="change" value="${c.id}">
                    <button class="button-small button-quiet" type="submit">Take out</button>
                  </form>
                `)}
              </li>
            `)}</ul>`}
        ${when(p.canEdit, () => html`
          ${changeForms(p)}
          <div class="row" style="gap:.5rem;flex-wrap:wrap;margin-top:.75rem">
            <form method="post" action="/forecast/scenarios/${s!.id}/edit" class="row" style="gap:.4rem;align-items:flex-end;flex-wrap:wrap">
              ${budgetField(p)}
              <div class="field" style="margin:0"><label for="sc-name">Name</label><input id="sc-name" name="name" value="${s!.name}" style="max-width:14rem"></div>
              <div class="field" style="margin:0"><label for="sc-vis">Who sees it</label>
                <select id="sc-vis" name="visibility">
                  <option value="private" ${raw(s!.visibility === "private" ? "selected" : "")}>Only me</option>
                  <option value="household" ${raw(s!.visibility === "household" ? "selected" : "")}>The household</option>
                </select></div>
              <button class="button-small" type="submit">Save</button>
            </form>
            <form method="post" action="/forecast/scenarios/${s!.id}/delete" data-confirm="Remove this what-if? Your records are not affected.">
              ${budgetField(p)}
              <button class="button-small button-danger" type="submit">Remove what-if</button>
            </form>
          </div>
        `)}
      `)}

      <form method="post" action="/forecast/scenarios" class="row" style="gap:.5rem;align-items:flex-end;flex-wrap:wrap;margin-top:1rem">
        <div class="field" style="margin:0">
          <label for="new-scenario">Start a new what-if</label>
          <input id="new-scenario" name="name" placeholder="A new job from April" required style="max-width:16rem">
        </div>
        <input type="hidden" name="months" value="${String(p.forecast.months)}">
        ${budgetField(p)}
        <button class="button-small" type="submit">Start</button>
      </form>
    </section>
  `;
}

export function renderForecast(p: ForecastPage): SafeHtml {
  const f = p.forecast;
  const shown = p.withScenario ?? f;
  return html`
    <h1>Cash-flow forecast</h1>
    <p class="faint">
      Where each account is heading, day by day, from what the app already knows: schedules (SIPs
      among them), loan instalments, card bills by billing cycle, deposit interest paid out,
      insurance premiums and your advance tax. Spending nobody scheduled is not in it.
    </p>

    <section class="card">
      <form method="get" action="/forecast" class="row" style="gap:.5rem;align-items:flex-end;flex-wrap:wrap">
        ${when(!!p.budget, () => html`<input type="hidden" name="budget" value="${p.budget!}">`)}
        ${when(!!p.scenario, () => html`<input type="hidden" name="scenario" value="${p.scenario!.id}">`)}
        <div class="field" style="margin:0">
          <label for="fc-months">Look ahead</label>
          <select id="fc-months" name="months">
            ${FORECAST_MONTHS.map((m) => html`<option value="${String(m)}" ${raw(m === f.months ? "selected" : "")}>${m} months</option>`)}
          </select>
        </div>
        <div class="field" style="margin:0">
          <label for="fc-floor">Warn me below</label>
          <input id="fc-floor" name="floor" class="amount-input" inputmode="decimal" value="${p.floorRupees}" placeholder="0" style="max-width:9rem">
        </div>
        <button class="button-small" type="submit">Show</button>
      </form>

      ${shown.warnings.length > 0
        ? html`<div class="notice notice-warning" style="margin-top:.75rem">
            ${p.withScenario ? html`<strong>With “${p.scenario!.name}”:</strong> ` : ""}
            ${shown.warnings.map((w) => html`<div>${w}</div>`)}
          </div>`
        : html`<p class="notice notice-success" style="margin-top:.75rem">
            ${p.withScenario ? html`<strong>With “${p.scenario!.name}”:</strong> ` : ""}
            No account goes below ${f.floor > 0 ? `your floor of ${formatPaise(f.floor)}` : "zero"} before ${formatDate(f.to)}.
          </p>`}
    </section>

    <section class="card">
      <h2>Lowest point, per account</h2>
      ${f.accounts.length === 0
        ? html`<p class="faint">No Budget accounts here yet.</p>`
        : summaryTable(p)}
      ${when(f.unplaced.inflow > 0 || f.unplaced.outflow > 0, () => html`
        <p class="faint">
          ${formatPaise(f.unplaced.outflow)} going out and ${formatPaise(f.unplaced.inflow)} coming in are not tied to
          one account (card bills, deposit interest, premiums, advance tax, schedules with no account). They count in
          the total only.
        </p>
      `)}
    </section>

    <section class="card">
      <h2>The next ${String(f.months)} months</h2>
      ${chart(p)}
    </section>

    <section class="card">
      <h2>Month by month</h2>
      ${monthEnds(p)}
    </section>

    ${when(f.maturing.length > 0, () => html`
      <section class="card">
        <h2>Deposits maturing</h2>
        <p class="faint">Shown, not counted: the money stays in the deposit until you record where it went.</p>
        <ul class="plain-list">
          ${f.maturing.map((m) => html`<li>${formatDate(m.date)} · ${m.label} · ${formatPaise(m.amount)}</li>`)}
        </ul>
      </section>
    `)}

    ${scenarioSection(p)}

    <section class="card">
      <h2>Day by day${p.withScenario ? html`, with “${p.scenario!.name}”` : ""}</h2>
      ${dayByDay(p)}
    </section>
  `;
}
