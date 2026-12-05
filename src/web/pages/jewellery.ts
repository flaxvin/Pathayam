/**
 * LEDGERS-1 · The gold jewellery register, under the portfolio.
 *
 * One list of pieces with their weights, karat, owner and where each is kept,
 * the day's rate above it and a form to change that rate. A piece's page has
 * its details, the sale form and, through its purchase transaction, its photo.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate, type IsoDate } from "../../core/dates.ts";
import {
  KARATS, KEPT_PLACES, KEPT_LABELS, jewelleryTotals, type GoldRate, type JewelleryView,
} from "../../domain/jewellery.ts";
import { renderHolderFields } from "./portfolio.ts";

type Named = { id: string; name: string };

const grams = (mg: number): string => (mg / 1000).toFixed(3);
const rupeesValue = (p: Paise | null | undefined): string =>
  p === null || p === undefined ? "" : (p / 100).toFixed(2);

function rateLine(rate: GoldRate | null): SafeHtml {
  if (!rate) {
    return html`<p class="notice notice-info">No gold rate yet. Enter today's 24-carat rate below and every piece is valued at it.</p>`;
  }
  return html`
    <p>
      <strong>${formatPaise(rate.rate)}</strong> a gram of 24-carat gold,
      as of ${formatDate(rate.asOf)}
      <span class="faint">(${rate.source === "safegold" ? "from your latest SafeGold statement" : "entered here"})</span>
      ${when(rate.stale, () => html`<span class="chip chip-warning">over a week old</span>`)}
    </p>
  `;
}

function rateForm(rate: GoldRate | null, today: IsoDate): SafeHtml {
  return html`
    <form method="post" action="/portfolio/jewellery/rate" class="grid-2">
      <div class="field">
        <label for="gold-rate">24-carat rate a gram (₹)</label>
        <input id="gold-rate" name="rate" inputmode="decimal" required value="${rupeesValue(rate?.source === "typed" ? rate.rate : null)}" placeholder="13,250">
      </div>
      <div class="field">
        <label for="gold-rate-date">As of</label>
        <input id="gold-rate-date" name="as_of" type="date" value="${today}">
      </div>
      <div><button type="submit">Save the rate</button></div>
    </form>
    <p class="field-hint">
      The app does not fetch an Indian gold rate. Take the day's 24-carat rate
      from your jeweller or a newspaper; a SafeGold statement, when newer, is
      used instead. A piece is valued at its net gold weight times the rate
      times its karat over 24. A jeweller buying it back deducts for wastage
      and making, so expect to be offered less.
    </p>
  `;
}

function pieceFields(opts: { piece?: JewelleryView; loans: Named[]; editing: boolean }): SafeHtml {
  const p = opts.piece;
  const sel = (on: boolean) => raw(on ? "selected" : "");
  return html`
    <div class="grid-2">
      <div class="field">
        <label for="jw-name">Piece</label>
        <input id="jw-name" name="name" required value="${p?.name ?? ""}" placeholder="Mango mala, wedding bangles (pair)">
      </div>
      <div class="field">
        <label for="jw-karat">Karat</label>
        <select id="jw-karat" name="karat" ${raw(opts.editing ? "disabled" : "")}>
          ${KARATS.map((k) => html`<option value="${k}" ${sel((p?.karat ?? 22) === k)}>${k}K</option>`)}
        </select>
        ${when(opts.editing, () => html`<input type="hidden" name="karat" value="${p!.karat}">`)}
      </div>
    </div>
    <div class="grid-2">
      <div class="field">
        <label for="jw-gross">Gross weight (g)</label>
        <input id="jw-gross" name="gross" inputmode="decimal" required value="${p ? grams(p.gross_mg) : ""}" placeholder="42.500">
      </div>
      <div class="field">
        <label for="jw-net">Net gold weight (g)</label>
        <input id="jw-net" name="net" inputmode="decimal" required value="${p ? grams(p.net_mg) : ""}" placeholder="40.000"
               ${raw(opts.editing ? "readonly" : "")}>
        <p class="field-hint">The gold alone, without stones, lac or beads. The bill or hallmark card states it.</p>
      </div>
    </div>
    <div class="grid-2">
      <div class="field">
        <label for="jw-kept">Kept</label>
        <select id="jw-kept" name="kept">
          ${KEPT_PLACES.map((k) => html`<option value="${k}" ${sel((p?.kept ?? "home") === k)}>${KEPT_LABELS[k]}</option>`)}
        </select>
      </div>
      <div class="field">
        <label for="jw-loan">Pledged against</label>
        <select id="jw-loan" name="pledged_loan_id">
          <option value="">No loan</option>
          ${opts.loans.map((l) => html`<option value="${l.id}" ${sel(p?.pledged_loan_id === l.id)}>${l.name}</option>`)}
        </select>
        <p class="field-hint">Only read when it is pledged. A gold loan is added under Loans as a bullet loan.</p>
      </div>
    </div>
    <div class="field">
      <label for="jw-note">Note</label>
      <input id="jw-note" name="note" value="${p?.note ?? ""}" placeholder="Optional: from Amma, hallmark number">
    </div>
  `;
}

export function renderJewellery(opts: {
  pieces: JewelleryView[];
  rate: GoldRate | null;
  members: Named[];
  loans: Named[];
  accounts: Named[];
  today: IsoDate;
}): SafeHtml {
  const t = jewelleryTotals(opts.pieces);
  const held = opts.pieces.filter((p) => !p.sold_on);
  const sold = opts.pieces.filter((p) => p.sold_on);
  const row = (p: JewelleryView) => html`
    <tr>
      <td><a href="/portfolio/jewellery/${p.id}">${p.name}</a>
        ${when(opts.members.length > 1 && p.owner, () => html` <span class="chip">${p.owner}</span>`)}
        ${when(p.private, () => html` <span class="chip">private</span>`)}
      </td>
      <td>${p.karat}K</td>
      <td class="num">${grams(p.net_mg)} g</td>
      <td>${p.sold_on ? `Sold ${formatDate(p.sold_on)}` : KEPT_LABELS[p.kept]}</td>
      <td class="num">${p.sold_on ? formatPaise(p.realisedGain) : p.value === null ? "—" : formatPaise(p.value)}</td>
    </tr>
  `;
  return html`
    <p><a href="/portfolio">Portfolio</a></p>
    <h1>Gold jewellery</h1>
    <p class="muted">
      Each piece, whose it is, where it is kept and what it is worth at the day's
      rate. It counts in net worth and the allocation as gold, and a piece sold
      goes on the capital gains statement like any gold.
    </p>

    <section class="card">
      <h2>Gold rate</h2>
      ${rateLine(opts.rate)}
      ${rateForm(opts.rate, opts.today)}
    </section>

    ${held.length + sold.length === 0
      ? html`<div class="card empty-state"><p>No jewellery recorded yet.</p></div>`
      : html`
        <section class="card">
          <div class="row-between">
            <h2>Held</h2>
            <span class="faint">${grams(t.netMg)} g, ${grams(t.fineMg)} g as 24-carat</span>
          </div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Piece</th><th>Karat</th><th class="num">Net</th><th>Kept</th><th class="num">Worth</th></tr></thead>
              <tbody>${held.map(row)}</tbody>
              <tfoot><tr><td colspan="4">Total, against ${formatPaise(t.cost)} paid</td><td class="num"><strong>${formatPaise(t.value)}</strong></td></tr></tfoot>
            </table>
          </div>
        </section>
        ${when(sold.length > 0, () => html`
          <section class="card">
            <h2>Sold</h2>
            <div class="table-scroll">
              <table>
                <thead><tr><th>Piece</th><th>Karat</th><th class="num">Net</th><th>When</th><th class="num">Gain</th></tr></thead>
                <tbody>${sold.map(row)}</tbody>
              </table>
            </div>
          </section>
        `)}
      `}

    <section class="card no-print">
      <h2>Add a piece</h2>
      <form method="post" action="/portfolio/jewellery/new">
        ${renderHolderFields(opts.members)}
        ${pieceFields({ loans: opts.loans, editing: false })}
        <div class="grid-2">
          <div class="field">
            <label for="jw-date">Bought or received on</label>
            <input id="jw-date" name="purchase_date" type="date" required>
          </div>
          <div class="field">
            <label for="jw-cost">What it cost (₹)</label>
            <input id="jw-cost" name="cost" inputmode="decimal" required placeholder="2,40,000">
            <p class="field-hint">Everything paid: gold, making charges and GST. For a piece you were given, your best figure.</p>
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="jw-making">Of which making charges (₹)</label>
            <input id="jw-making" name="making_charges" inputmode="decimal" placeholder="Optional">
          </div>
          <div class="field">
            <label for="jw-from">Paid from</label>
            <select id="jw-from" name="from_account_id">
              <option value="">Not recorded here, or already in the register</option>
              ${opts.accounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
            </select>
            <p class="field-hint">Records the payment, so the bill can be attached to it as a photo.</p>
          </div>
        </div>
        <button class="button-primary" type="submit">Add the piece</button>
      </form>
    </section>
  `;
}

export function renderPiece(opts: {
  piece: JewelleryView;
  rate: GoldRate | null;
  loanName: string | null;
  loans: Named[];
  accounts: Named[];
  attachmentCount: number;
  today: IsoDate;
}): SafeHtml {
  const p = opts.piece;
  return html`
    <p><a href="/portfolio/jewellery">Gold jewellery</a></p>
    <h1>${p.name} <span class="faint">${p.karat}K</span></h1>
    <section class="card">
      <div class="row-between">
        <div>
          <div class="faint">${p.sold_on ? `Sold ${formatDate(p.sold_on)}` : "Worth today"}</div>
          <div class="figure">${p.sold_on ? formatPaise(p.realisedGain) : p.value === null ? "No rate yet" : formatPaise(p.value)}</div>
          <div class="faint">${p.sold_on ? "Realised gain" : `Paid ${formatPaise(p.cost)}${p.making_charges ? `, of which ${formatPaise(p.making_charges)} making` : ""}`}</div>
        </div>
        <div class="faint" style="text-align:right">
          ${grams(p.gross_mg)} g gross · ${grams(p.net_mg)} g net<br>
          ${KEPT_LABELS[p.kept]}${opts.loanName ? html` · <a href="/loans/${p.pledged_loan_id}">${opts.loanName}</a>` : ""}
          ${when(p.owner, () => html`<br>${p.owner}'s`)}${when(p.private, () => html` · private`)}
        </div>
      </div>
      <p class="no-print" style="margin-top:.75rem">
        ${p.purchase_transaction_id
          ? html`<a href="/transaction/${p.purchase_transaction_id}">${opts.attachmentCount > 0 ? `Photos and bill (${opts.attachmentCount})` : "Add a photo or the bill"}</a>
              <span class="faint"> on its purchase</span>`
          : html`<span class="faint">A photo is attached to the purchase payment. This piece was added without one.</span>`}
      </p>
    </section>

    ${when(!p.sold_on, () => html`
      <section class="card no-print">
        <h2>Details</h2>
        <form method="post" action="/portfolio/jewellery/${p.id}/edit">
          ${pieceFields({ piece: p, loans: opts.loans, editing: true })}
          <button class="button-primary" type="submit">Save changes</button>
        </form>
        <p class="field-hint">The net weight and karat set its cost per gram; to correct them, delete the piece and add it again.</p>
      </section>

      <section class="card no-print">
        <h2>Sold or exchanged</h2>
        <form method="post" action="/portfolio/jewellery/${p.id}/sell" class="grid-2">
          <div class="field">
            <label for="jw-sold-on">On</label>
            <input id="jw-sold-on" name="date" type="date" value="${opts.today}" required>
          </div>
          <div class="field">
            <label for="jw-sold-for">For (₹)</label>
            <input id="jw-sold-for" name="amount" inputmode="decimal" required>
            <p class="field-hint">What you got, or the credit given against a new piece in an exchange.</p>
          </div>
          <div class="field">
            <label for="jw-to">Money went to</label>
            <select id="jw-to" name="to_account_id">
              <option value="">Not recorded here</option>
              ${opts.accounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
            </select>
          </div>
          <div><button type="submit">Record the sale</button></div>
        </form>
      </section>

      <form method="post" action="/portfolio/jewellery/${p.id}/delete" class="no-print">
        <button class="button-danger button-small" type="submit">Delete — recorded by mistake</button>
      </form>
    `)}
  `;
}
