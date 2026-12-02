/**
 * FX · The currency controls, shown only with FEATURE_MULTI_CURRENCY on.
 */

import { html, raw, type SafeHtml } from "../../http/html.ts";
import { CURRENCIES } from "../../core/currency.ts";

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
        Every figure in a budget is in its currency: envelopes, Ready to Assign,
        targets and its reports. It can be changed while the budget is empty.
        An account can be in another currency than its budget; its transactions
        then keep both figures, at the rate on their date. Net worth is in ${base}.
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
