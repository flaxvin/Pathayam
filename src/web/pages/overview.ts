/**
 * S16 · Overview — the one screen that answers "where do I stand?"
 *
 * Nothing here is new data; it is the five numbers a household checks most,
 * gathered from the budget, the cashflow projection, net worth and the insight
 * engine, each linking to the screen that owns it. The budget grid stays the
 * home for *doing*; this is the home for *seeing*.
 */

import { withDisplayCurrency } from "../../core/money.ts";
import { renderRateNotes } from "./currency.ts";
import type { RateNote } from "../../domain/fx.ts";
import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, formatCompact, type Paise } from "../../core/money.ts";
import { formatDate, formatMonth, type MonthKey, type IsoDate } from "../../core/dates.ts";
import type { Cashflow } from "../../domain/schedules.ts";
import type { Snapshot } from "../../domain/networth.ts";
import type { Insight } from "../../domain/insights.ts";
import { lineChart } from "../charts.ts";
import { offers } from "../offers.ts";
import type { Features } from "../../features.ts";

export function renderOverview(opts: {
  month: MonthKey;
  rta: Paise;
  rtaState: string;
  netWorth: Paise;
  /**
   * FX2 · Net worth is across every budget, so it is in the base currency
   * even when the budget on screen keeps another; the rates it rests on are
   * shown with it. Omitted: rupees, and nothing converted.
   */
  netWorthCurrency?: string;
  netWorthRates?: RateNote[];
  netWorthHistory: Snapshot[];
  cashflow: Cashflow;
  cashflowReading: string;
  unfundedCards: { name: string; amount: Paise }[];
  insights: Insight[];
  monthSpend: Paise;
  cash: Paise;
  runwayMonths: number | null;
  /** Schedules, and (INSURANCE-1) policy premiums — `policy` set — which post nothing when paid. */
  /** DEC-W30-5 · `overdueCard`: an unpaid card statement past its due date (id is the card's account). */
  dueSoon: { id: string; name: string; amount: Paise; nextDue: IsoDate; policy?: boolean; overdueCard?: boolean }[];
  /** DEPOSITS · Deposits maturing inside the same two weeks. Nothing to mark paid. */
  maturing?: { accountId: string; name: string; amount: Paise; date: IsoDate; currency?: string }[];
  /** PLAN-1 · Omitted is everything on. */
  features?: Features;
}): SafeHtml {
  const f = opts.features;
  // FX2 · Figures across budgets read in the base currency; the rest of the
  // page is the budget on screen, in its own.
  const inBase = <T,>(fn: () => T): T => opts.netWorthCurrency ? withDisplayCurrency(opts.netWorthCurrency, fn) : fn();
  const chrono = [...opts.netWorthHistory].sort((a, b) => a.as_of.localeCompare(b.as_of));
  const distinctMonths = new Set(chrono.map((h) => h.as_of.slice(0, 7))).size;

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <h1>Overview</h1>
      <span class="faint">${formatMonth(opts.month)}</span>
    </div>

    <div class="overview-grid">
      <!-- Ready to Assign -->
      <section class="card overview-tile">
        <div class="overview-label">Ready to assign</div>
        <div class="overview-figure rta-${opts.rtaState}">${formatPaise(opts.rta)}</div>
        <a class="faint" href="/">Open the budget →</a>
      </section>

      <!-- Net worth: PLAN-1 · not a tile at all without the module, rather than ₹0 -->
      ${when(offers(f, "/net-worth"), () => inBase(() => html`
        <section class="card overview-tile">
          <div class="overview-label">Net worth</div>
          <div class="overview-figure ${opts.netWorth < 0 ? "amount-negative" : ""}">
            ${formatPaise(opts.netWorth)}
          </div>
          ${renderRateNotes(opts.netWorthRates ?? [], { lead: `Every budget, in ${opts.netWorthCurrency ?? "INR"} at today's rates:` })}
          <a class="faint" href="/net-worth">Net-worth statement →</a>
        </section>
      `))}

      <!-- This month's spend -->
      <section class="card overview-tile">
        <div class="overview-label">Spent this month</div>
        <div class="overview-figure">${formatPaise(opts.monthSpend)}</div>
        ${when(offers(f, "/reports"), () => html`<a class="faint" href="/reports">Reports →</a>`)}
      </section>

      <!-- #12 · Months of runway -->
      ${when(opts.runwayMonths !== null, () => html`
        <section class="card overview-tile">
          <div class="overview-label">Months of runway</div>
          <div class="overview-figure">${opts.runwayMonths!.toFixed(1)}</div>
          <span class="faint">${formatCompact(opts.cash)} cash ÷ typical monthly spend</span>
        </section>
      `)}
    </div>

    <!-- Will you make it? PLAN-1 · The projection is made of schedules; without them it is a flat line. -->
    ${when(offers(f, "/schedules"), () => html`
    <section class="card">
      <div class="row-between">
        <h2>Will you make it?</h2>
        <a class="button button-small" href="/schedules">Cashflow</a>
      </div>
      <p class="${opts.cashflow.firstShortfall ? "notice notice-warning" : "notice notice-success"}">
        ${opts.cashflowReading}
      </p>
      ${when(opts.cashflow.days.length >= 2, () => lineChart({
        title: "Projected balance over the window",
        xLabels: ["now", ...opts.cashflow.days.map((d) => formatDate(d.date).slice(0, 5))],
        series: [{
          label: "Projected balance",
          color: opts.cashflow.firstShortfall ? "var(--danger)" : "var(--accent)",
          points: [opts.cashflow.openingBalance / 100, ...opts.cashflow.days.map((d) => d.projectedBalance / 100)],
          fill: true,
        }],
      }))}
    </section>
    `)}

    <div class="overview-grid-2">
      <!-- #13 · Bills due soon, each with a one-tap mark-paid -->
      <section class="card">
        <div class="row-between">
          <h2>Due soon</h2>
          ${when(offers(f, "/schedules"), () => html`<a class="button button-small" href="/schedules">All schedules</a>`)}
        </div>
        ${when((opts.maturing ?? []).length > 0, () => html`
          <ul class="overview-list">
            ${(opts.maturing ?? []).map((m) => html`
              <li>
                <span class="overview-date">${formatDate(m.date).slice(0, 5)}</span>
                <span class="overview-items"><a href="/accounts/${m.accountId}">${m.name}</a> matures</span>
                <span class="amount amount-positive">${m.currency
                  ? withDisplayCurrency(m.currency, () => formatCompact(m.amount))
                  : formatCompact(m.amount)}</span>
              </li>
            `)}
          </ul>
        `)}
        ${opts.dueSoon.length === 0
          ? ((opts.maturing ?? []).length > 0
              ? html``
              : html`<p class="faint">Nothing due in the next two weeks.</p>`)
          : html`
              <ul class="overview-list">
                ${opts.dueSoon.map((s) => html`
                  <li>
                    <span class="overview-date">${formatDate(s.nextDue).slice(0, 5)}</span>
                    <span class="overview-items">${s.overdueCard
                      ? html`${s.name} statement <span class="chip chip-danger">overdue since ${formatDate(s.nextDue)}</span>`
                      : s.name}</span>
                    <span class="amount amount-negative">${formatCompact(s.amount)}</span>
                    ${s.overdueCard
                      ? html`<a class="button button-small" href="/cards">Pay it</a>`
                      : s.policy
                      ? html`
                          <form method="post" action="/insurance/${s.id}/paid" style="display:inline">
                            <input type="hidden" name="back" value="/overview">
                            <button class="button-small" type="submit" title="Moves the due date on; posts nothing">Paid</button>
                          </form>
                        `
                      : html`
                          <form method="post" action="/schedules/${s.id}/paid" style="display:inline">
                            <button class="button-small" type="submit">Paid</button>
                          </form>
                        `}
                  </li>
                `)}
              </ul>
            `}
      </section>

      <!-- Attention: unfunded cards + insights -->
      <section class="card">
        <h2>Worth noticing</h2>
        ${when(opts.unfundedCards.length > 0, () => html`
          ${opts.unfundedCards.map((c) => html`
            <p class="notice notice-warning" style="margin:.35rem 0">
              ${c.name} has <strong>${formatPaise(c.amount)}</strong> of its balance unfunded.
              <a href="/accounts">Fund it</a>
            </p>
          `)}
        `)}
        ${when(opts.insights.length > 0, () => html`
          <ul class="overview-list">
            ${opts.insights.slice(0, 4).map((i) => html`<li><span>${i.text}</span></li>`)}
          </ul>
        `)}
        ${when(opts.unfundedCards.length === 0 && opts.insights.length === 0, () => html`
          <p class="faint">Nothing standing out. Every card is funded and spending is steady.</p>
        `)}
      </section>
    </div>

    <!--
      B81 · A trend needs something to trend across. Two snapshots ten days
      apart drew a confident diagonal under an axis reading "09-2026 → 09-2026",
      which looks like a year of growth and is a fortnight of rounding. Below
      two distinct months, say so — a household that has just set up should know
      the line is coming, not be shown a fake one.
    -->
    ${when(chrono.length > 1 && distinctMonths < 2, () => html`
      <section class="card">
        <h2>Net worth over time</h2>
        <p class="faint">
          ${chrono.length} snapshot${chrono.length === 1 ? "" : "s"} so far, all within
          one month. The trend appears once there are two months to compare.
        </p>
      </section>
    `)}

    ${when(chrono.length > 1 && distinctMonths >= 2, () => inBase(() => html`
      <section class="card">
        <h2>Net worth over time</h2>
        ${lineChart({
          title: "Net worth over time",
          xLabels: chrono.map((h) => formatDate(h.as_of).slice(3)),
          zeroBaseline: false,
          series: [{ label: "Net worth", color: "var(--accent)", points: chrono.map((h) => h.net_worth / 100), fill: true }],
        })}
      </section>
    `))}
  `;
}
