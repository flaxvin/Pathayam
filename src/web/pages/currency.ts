/**
 * FX · The currency controls, shown only with FEATURE_MULTI_CURRENCY on.
 */

import { html, raw, type SafeHtml } from "../../http/html.ts";
import { CURRENCIES, formatIn, isCurrency, speakForeign } from "../../core/currency.ts";
import { formatDate } from "../../core/dates.ts";
import type { RateNote } from "../../domain/fx.ts";

/** `<option>`s for every currency the app knows, the given one selected. */
export function currencyOptions(selected: string): SafeHtml {
  return html`${CURRENCIES.map((c) => html`
    <option value="${c.code}" ${raw(c.code === selected ? "selected" : "")}>${c.code} · ${c.name}</option>`)}`;
}

/** A labelled currency picker, for a create form. */
export function currencyField(
  id: string, label: string, selected: string, hint?: string,
): SafeHtml {
  return html`
    <div class="field">
      <label for="${id}">${label}</label>
      <select id="${id}" name="currency">${currencyOptions(selected)}</select>
      ${hint ? html`<p class="faint field-hint">${hint}</p>` : ""}
    </div>`;
}

export interface BudgetCurrencyRow {
  id: string;
  name: string;
  currency: string;
  /** Why it can no longer change, or null while it can. */
  lock: string | null;
}

/** Settings · each budget the reader can see, with its currency. */
export function renderBudgetCurrencies(rows: BudgetCurrencyRow[], base: string): SafeHtml {
  return html`
    <section class="card" id="currencies">
      <h2>Currencies</h2>
      <p class="faint" style="margin-top:-.25rem">
        Every figure in a budget is in its currency: envelopes, Ready to Assign
        and targets. It can be changed while the budget is empty; targets,
        goals and schedules already typed keep their figures.
        An account can be in another currency than its budget; its transactions
        then keep both figures, at the rate on their date. Net worth, Reports
        and Query are in ${base}.
      </p>
      ${rows.map((b) => b.lock
        ? html`<p><strong>${b.name}</strong>: ${b.currency}
            <span class="faint">· fixed, because ${b.lock}</span></p>`
        : html`
          <form method="post" action="/budgets/${b.id}/currency" class="row-between">
            <div class="field">
              <label for="currency-${b.id}">${b.name}</label>
              <select id="currency-${b.id}" name="currency">${currencyOptions(b.currency)}</select>
            </div>
            <button type="submit">Save</button>
          </form>`)}
    </section>`;
}

/**
 * FX2 · What a total across budgets was converted at: one line naming each
 * rate and its date, with the same "stale" mark net worth puts on a line. A
 * missing rate says the figure was counted at 1. Nothing when nothing was
 * converted.
 */
export function renderRateNotes(notes: RateNote[], opts: { lead?: string } = {}): SafeHtml {
  if (notes.length === 0) return html``;
  const base = notes[0]!.base;
  return html`
    <p class="faint rate-notes" style="margin:.35rem 0 0">
      ${opts.lead ?? `In ${base} at today's rates:`}
      ${notes.map((n, i) => html`${i > 0 ? "; " : " "}${n.missing
        ? n.atBook
          ? html`no ${n.currency} rate stored, so it is carried at what it was worth in ${base} when recorded <span class="chip chip-warning">stale</span>`
          : html`no ${n.currency} rate stored, counted at 1 <span class="chip chip-warning">stale</span>`
        : html`1 ${n.currency} = ${formatRate(n.rate!)} ${base} <span class="faint">(${formatDate(n.rateDate!)})</span>${
          n.stale ? html` <span class="chip chip-warning">stale</span>` : ""}`}`)}.
    </p>`;
}

/** A rate as a person reads it: two places from 100 up, four from 1, four significant figures below. */
export function formatRate(rate: number): string {
  return rate >= 100 ? rate.toFixed(2) : rate >= 1 ? String(Number(rate.toFixed(4))) : String(Number(rate.toPrecision(4)));
}

/**
 * UI-40 · A foreign asset's value: its own currency first, the rupee figure
 * beside it, or a plain "no rate" when none is stored. `native` is in the
 * asset's own minor units, `base` in the base currency's.
 */
export function renderForeignValue(f: {
  currency: string; native: number; baseCurrency: string; base: number | null;
}): SafeHtml {
  if (!isCurrency(f.currency) || !isCurrency(f.baseCurrency)) return html``;
  const beside = f.base === null
    ? html`(no ${f.currency} to ${f.baseCurrency} rate stored)`
    : html`(${formatIn(f.base, f.baseCurrency)})`;
  return html`<span class="amount" data-testid="foreign-value"><span aria-hidden="true">${formatIn(f.native, f.currency)}</span><span class="sr-only">${speakForeign(f.native, f.currency)}</span></span> <span class="faint">${beside}</span>`;
}
