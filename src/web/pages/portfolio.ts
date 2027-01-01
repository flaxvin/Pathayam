/**
 * S13 · Portfolio · S14 · Net worth.
 *
 * `07` §8: XIRR is the headline return, every value carries its price date
 * (R26.2 — "a portfolio value with no as-of date is not a number, it is a
 * rumour"), and a foreign holding states its FX split in words.
 *
 * Deliberately absent from the budget screen. FW3 forbids it there.
 */

import { renderRateNotes, renderForeignValue } from "./currency.ts";
import type { RateNote } from "../../domain/fx.ts";
import { offers } from "../offers.ts";
import type { Features } from "../../features.ts";
import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, formatCompact, type Paise } from "../../core/money.ts";
import { formatDate, type IsoDate } from "../../core/dates.ts";
import { formatUnits, formatPrice } from "../../portfolio/holdings.ts";
import type { HarvestHint } from "../../domain/ltcg-harvest.ts";
import type { PlannedNps, PlannedDeposit } from "../../import/cas-plan.ts";
import type { CasNotRead } from "../../import/cas.ts";
import { NPS_SECTOR_LABELS, type NpsSector } from "../../domain/nps.ts";
import type { HoldingView, AssetEvent, SaleRate } from "../../domain/assets.ts";
import { ASSET_LABELS, ASSET_SUBTYPES, exchangeTraded, sgbKind, describeSaleRate, type AssetSubtype } from "../../domain/assets.ts";
import { SUBTYPE_LABELS, REVALUABLE_SUBTYPES } from "../../domain/accounts.ts";
import { donutChart, lineChart, seriesColor, waterfall } from "../charts.ts";
import { digitalGoldNote, isDigitalGold } from "./safegold.ts";
import type {
  NetWorthStatement, NetWorthChange, NetWorthGroup, Snapshot,
} from "../../domain/networth.ts";

/**
 * UI-70 · The sign a unit price is written with: an instrument's price is in
 * its own currency, so a US share at $150 is not "₹150.00". The holding page,
 * its lots and price history, and the sale preview wrote the rupee sign on
 * every price; only the list on Portfolio chose by currency.
 */
function priceSign(currency: string): string {
  return currency === "INR" ? "₹" : currency === "USD" ? "$" : `${currency} `;
}

/**
 * UI-71 · A priced holding in another currency with no exchange rate on
 * record: its value is its foreign price counted one for one (the owner,
 * 06-12: keep counting it, and say so wherever it happens). An unpriced one
 * is carried at its rupee cost and needs no rate.
 */
function countedAtOne(v: HoldingView): boolean {
  return v.instrument.currency !== "INR" && v.quote !== null && v.fx === null;
}

export interface PortfolioRow {
  view: HoldingView;
  accountName: string;
}

/**
 * UI-3 (weekly 25-11) · A return as a percentage, two places. A portfolio
 * whose prices had not moved yet showed "XIRR -0.00%": the solver lands a hair
 * below zero and toFixed keeps the sign of a value that rounds to nothing.
 */
export function formatReturnPct(pct: number): string {
  const shown = pct.toFixed(2);
  return Number(shown) === 0 ? "0.00%" : `${shown}%`;
}

/**
 * UI-6 · Under a year, the return since the first purchase stands in for XIRR.
 * Annualised over four days, a 1.5% dip read as "XIRR -85.13%".
 */
function youngReturn(pct: number, since: IsoDate): SafeHtml {
  return html`
    <div>
      <div class="faint">Return <span class="chip">since ${formatDate(since)}</span></div>
      <strong class="amount" style="font-size:1.15rem">${formatReturnPct(pct)}</strong>
    </div>
  `;
}

function youngHint(): SafeHtml {
  return html`
    <p class="field-hint" style="margin-bottom:0">
      XIRR, the yearly rate, appears once the money has been in for a year.
      Before that it stretches a few days' or months' movement into a year's
      and reads far bigger than it is.
    </p>
  `;
}

export function renderPortfolio(opts: {
  rows: PortfolioRow[];
  manualAssets: {
    id: string; name: string; subtype: string; value: Paise;
    /** Null until the first valuation is recorded (B101). */
    asOf: IsoDate | null;
    stale: boolean;
    valued: boolean;
  }[];
  portfolioXirr: number | null;
  /** UI-6 · When the money first went in; the return is shown since then until XIRR applies. */
  portfolioSince?: IsoDate | string | null;
  /** HARVEST-1 · The viewer's own s112A exemption left this year; absent when tax is off. */
  harvest?: HarvestHint | null;
}): SafeHtml {
  const invested = opts.rows.reduce((sum, r) => sum + r.view.costBasis, 0);
  const value = opts.rows.reduce((sum, r) => sum + r.view.marketValue, 0);
  const gain = value - invested;

  if (opts.rows.length === 0 && opts.manualAssets.length === 0) {
    return html`
      <div class="row-between" style="margin-bottom:1rem"><h1>Portfolio</h1></div>
      <div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">△</div>
        <h2>Nothing tracked yet</h2>
        <p>
          Holdings are recorded as <strong>units</strong>, not as a rupee balance you
          retype each month — that is what makes cost basis, realised gains and
          XIRR computable at all.
        </p>
        <p>
          <!-- Q17: the CAS is the primary route in, so it leads. -->
          <a class="button button-primary" href="/portfolio/cas">Import a CAS</a>
          <a class="button" href="/portfolio/safegold">Import SafeGold</a>
          <a class="button" href="/portfolio/jewellery">Gold jewellery</a>
          <a class="button" href="/portfolio/add">Add a holding by hand</a>
        </p>
      </div>
    `;
  }

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <h1>Portfolio</h1>
      <div class="row">
        <form method="post" action="/portfolio/refresh">
          <button class="button-small" type="submit">Refresh prices</button>
        </form>
        <a class="button" href="/portfolio/allocation">Allocation</a>
        <a class="button" href="/portfolio/equity">Employer shares</a>
        <a class="button" href="/portfolio/schedule-fa">Schedule FA</a>
        <!--
          Three exports, three questions: holdings is what you hold, lots is what
          each parcel cost and when — the one a capital-gains return is built
          from — and prices is the history behind every valuation. Two of the
          three were routed, tested and linked from nowhere.
        -->
        <a class="button" href="/portfolio/holdings.csv">Holdings CSV</a>
        <a class="button" href="/portfolio/lots.csv">Lots CSV</a>
        <a class="button" href="/portfolio/prices.csv">Prices CSV</a>
        <a class="button" href="/portfolio/cas">Import a CAS</a>
        <a class="button" href="/portfolio/safegold">Import SafeGold</a>
        <a class="button" href="/portfolio/jewellery">Gold jewellery</a>
        <a class="button" href="/portfolio/asset/new">Add an asset</a>
        <a class="button button-primary" href="/portfolio/add">Add a holding</a>
      </div>
    </div>

    <div class="card">
      <div class="row" style="gap:2rem;flex-wrap:wrap">
        ${figure("Invested", invested)}
        ${figure("Market value", value)}
        ${figure("Unrealised gain", gain)}
        ${when(opts.portfolioXirr !== null, () => html`
          <div>
            <div class="faint">XIRR <span class="chip">money-weighted</span></div>
            <strong class="amount" style="font-size:1.15rem">
              ${formatReturnPct(opts.portfolioXirr!)}
            </strong>
          </div>
        `)}
        ${when(opts.portfolioXirr === null && Boolean(opts.portfolioSince) && invested > 0, () =>
          youngReturn((gain / invested) * 100, opts.portfolioSince as IsoDate))}
      </div>
      ${when(opts.portfolioXirr === null && Boolean(opts.portfolioSince) && invested > 0, () => youngHint())}
    </div>

    ${when(opts.harvest && opts.harvest.lines.some((l) => l.longTermGain > 0), () => {
      const h = opts.harvest!;
      const held = h.lines.reduce((sum, l) => sum + Math.max(0, l.longTermGain), 0);
      return html`
        <section class="card harvest-summary">
          <h2>Tax-free long-term gains</h2>
          <p>
            ${formatPaise(h.unused)} of your ${formatPaise(h.exemption)} s112A exemption is unused
            this year, ${h.daysLeft} ${h.daysLeft === 1 ? "day" : "days"} before ${formatDate(h.fyEnd)}.
            Your long-term listed equity holds ${formatPaise(held as Paise)} of unrealised gain.
            <a href="/tax#harvest">What could be sold, oldest lots first</a>
            <span class="faint">· an estimate at stored prices, not advice</span>
          </p>
        </section>
      `;
    })}

    ${when(opts.rows.length > 1, () => html`
      <section class="card">
        <h2>By holding</h2>
        ${donutChart({
          title: "Portfolio by holding",
          slices: opts.rows.map((r) => ({ label: r.view.instrument.name, value: r.view.marketValue })),
          centerLabel: formatCompact(value),
        })}
      </section>
    `)}

    ${when(opts.rows.length > 0, () => html`
      <section class="card">
        <h2>Holdings</h2>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Instrument</th>
                <th scope="col" class="num">Units</th>
                <th scope="col" class="num">Avg cost</th>
                <th scope="col" class="num">Price</th>
                <th scope="col" class="num">Value</th>
                <th scope="col" class="num">Gain</th>
              </tr>
            </thead>
            <tbody>
              ${opts.rows.map((r) => renderHoldingRow(r))}
            </tbody>
          </table>
        </div>
      </section>
    `)}

    ${when(opts.manualAssets.length > 0, () => html`
      <section class="card">
        <div class="row-between">
          <h2>Other assets</h2>
          ${when(opts.manualAssets.length > 1, () => html`
            <a class="button button-small" href="/portfolio/valuations">Update all</a>
          `)}
        </div>
        <p class="faint" style="margin-top:-.25rem">
          Valued by hand. Each keeps a dated history, so net worth over time is
          real rather than today's figure applied backwards.
        </p>
        ${opts.manualAssets.map(
          (a) => html`
            <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
              <div>
                <strong>${a.name}</strong>
                <!-- UI-2 (td 03-12) · A deposit read "fixed-deposit", the stored slug. -->
                <span class="chip">${ASSET_LABELS[a.subtype as AssetSubtype] ?? SUBTYPE_LABELS[a.subtype] ?? a.subtype}</span>
                <div class="faint">
                  ${!REVALUABLE_SUBTYPES.has(a.subtype)
                    ? html`
                        <!--
                          Worth its balance, so there is nothing to state. What
                          happens to it — interest credited, money paid in — is
                          a transaction on the account.
                        -->
                        <a href="/accounts/${a.id}">History</a>
                      `
                    : a.valued
                    ? html`
                        as of ${formatDate(a.asOf!)}
                        ${when(a.stale, () => html`
                          <span class="chip chip-warning">not valued recently</span>
                        `)}
                        · <a href="/accounts/${a.id}">History</a>
                        · <a href="/portfolio/asset/${a.id}/add">Add to it</a>
                        · <a href="/portfolio/asset/${a.id}/revalue">Revalue</a>
                        · <a href="/portfolio/asset/${a.id}/dispose">Sell</a>
                      `
                    : html`
                        <!-- B101 · Created and never valued. It used to vanish. -->
                        <span class="chip chip-warning">no value yet</span>
                        · <a href="/portfolio/asset/${a.id}/revalue">Say what it's worth</a>
                        · <a href="/accounts/${a.id}">History</a>
                        · <a href="/portfolio/asset/${a.id}/add">Add to it</a>
                        · <a href="/portfolio/asset/${a.id}/dispose">Sell</a>
                      `}
                </div>
              </div>
              <strong class="amount ${a.valued ? "" : "faint"}">
                ${a.valued ? formatPaise(a.value) : "—"}
              </strong>
            </div>
          `,
        )}
      </section>
    `)}
  `;
}

/**
 * B51 · Add a hand-valued asset (a flat, gold, a deposit, a receivable).
 *
 * `createAssetAccount` was reachable only through `POST /assets/new`, which the
 * `/assets/` static-asset guard shadowed — so the whole non-market half of net
 * worth was seed-only. The route moved to `/portfolio/asset/new`; this is its
 * form.
 */
/** H2 / H2.2 · Whose it is, and whether the household sees it. */
export function renderHolderFields(
  members: { id: string; name: string }[],
  current: { holder?: string | null; visibility?: string | null } = {},
): SafeHtml {
  if (members.length < 2) return raw("");
  return html`
    <div class="grid-2">
      <div class="field">
        <label for="holder_member_id">Whose is it</label>
        <select id="holder_member_id" name="holder_member_id">
          <option value="">The household's, jointly</option>
          ${members.map(
            (m) => html`
              <option value="${m.id}" ${raw(current.holder === m.id ? "selected" : "")}>
                ${m.name}
              </option>
            `,
          )}
        </select>
      </div>
      <div class="field">
        <label for="visibility">Who can see it</label>
        <select id="visibility" name="visibility">
          <option value="household" ${raw(current.visibility !== "private" ? "selected" : "")}>
            Shared with the household
          </option>
          <option value="private" ${raw(current.visibility === "private" ? "selected" : "")}>
            Private to me
          </option>
        </select>
        <p class="field-hint">
          <strong>Shared</strong> means everyone in the household sees it, with
          whoever holds it shown as a tag. <strong>Private</strong> means nobody
          else sees it at all — it is left out of everyone else's screens and out
          of their totals, because a total that included it would give it away.
          It needs it to be yours, so with "The household's, jointly" above,
          picking Private makes it yours.
        </p>
      </div>
    </div>
  `;
}

export function renderNewAssetForm(opts: {
  /** PLAN-1 · Omitted is everything on. */
  features?: Features;
  today: IsoDate;
  members?: { id: string; name: string }[];
  /** Budget accounts the money could have come from, if it was bought now. */
  payFrom?: { id: string; name: string }[];
  categories?: { id: string; name: string }[];
  error?: string | null;
  /** UI-4 · The kind to offer first, from a link that already knows it. */
  subtype?: string | null;
}): SafeHtml {
  return html`
    <h1>Add an asset</h1>
    <p class="faint">
      Something valued by hand — property, gold, a fixed deposit, money owed to you.
      It counts towards net worth and keeps a dated history; it never touches the budget.
    </p>
    ${when(opts.error, () => html`<p class="notice notice-error">${opts.error}</p>`)}
    <form method="post" action="/portfolio/asset/new" class="card">
      <div class="field">
        <label for="name">Name</label>
        <input id="name" name="name" autocomplete="off" required autofocus
               placeholder="Flat in Kochi, Sovereign gold, SBI FD…">
      </div>
      ${renderHolderFields(opts.members ?? [])}
      <div class="grid-2">
        <div class="field">
          <label for="subtype">Kind</label>
          <select id="subtype" name="subtype">
            ${ASSET_SUBTYPES.filter((s) => s !== "investment").map(
              (s) => html`<option value="${s}">${ASSET_LABELS[s]}</option>`,
            )}
            <!-- UI-4 · The one kind "Add a holding" needs, which nothing else
                 in the app could make. Worth its holdings, not a typed value. -->
            <option value="investment" ${raw(opts.subtype === "investment" ? "selected" : "")}>${ASSET_LABELS.investment} — demat or fund folio, worth its holdings</option>
          </select>
          <p class="field-hint">
            For something valued by hand, where there is no balance to count —
            property, gold, a pension pot. A <strong>fixed or recurring
            deposit</strong> is not one of these: add it from
            <a href="/accounts">Accounts</a> as a tracking account, so interest
            credited to it is a transaction like any other and its balance stays
            the truth.${when(offers(opts.features, "/loans"), () => html` A debt with a rate and an EMI is a
            <a href="/loans">loan</a>.`)}${when(offers(opts.features, "/family"), () => html` Money between you and somebody you
            know belongs in <a href="/family">lending</a>.`)}
          </p>
        </div>
        <div class="field">
          <label for="value">Current value</label>
          <input id="value" name="value" class="amount-input" type="text"
                 inputmode="decimal" autocomplete="off" placeholder="0.00">
        </div>
      </div>
      <div class="field">
        <label for="as_of">Valued as of</label>
        <input id="as_of" name="as_of" type="date" autocomplete="off"
               value="${opts.today}">
      </div>

      ${(opts.payFrom?.length ?? 0) > 0
        ? html`
            <details class="field">
              <summary>Did you just pay for this?</summary>
              <p class="field-hint">
                Leave this alone if you already owned it — recording a flat you
                have lived in for years moves no money, and net worth simply
                gains an asset it did not know about.
              </p>
              <p class="field-hint">
                If you bought it just now, say where the money came from and the
                app records that payment too. Otherwise net worth rises by the
                value of the asset with nothing on the other side, which is the
                one thing a ledger must never do quietly.
              </p>
              <div class="row" style="gap:1rem;flex-wrap:wrap">
                <div class="field" style="margin:0">
                  <label for="paid_from">Paid from</label>
                  <select id="paid_from" name="paid_from">
                    <option value="">Nothing moved — I already owned it</option>
                    ${(opts.payFrom ?? []).map((a) => html`<option value="${a.id}">${a.name}</option>`)}
                  </select>
                </div>
                <div class="field" style="margin:0">
                  <label for="paid_category">From envelope</label>
                  <select id="paid_category" name="paid_category">
                    <option value="">No envelope</option>
                    ${(opts.categories ?? []).map((c) => html`<option value="${c.id}">${c.name}</option>`)}
                  </select>
                </div>
              </div>
            </details>
          `
        : html``}

      <button class="button-primary" type="submit">Add asset</button>
      <a class="button button-quiet" href="/portfolio">Cancel</a>
    </form>
  `;
}

/** B51 · Record a fresh dated valuation for a hand-valued asset (R23.2). */
/**
 * B101 · R23.2 · Update every hand-valued pot in one sitting.
 *
 * Gold with one provider, gold with another, a pension balance — three pots
 * that each send a monthly statement and none of which any feed can price. One
 * at a time through the single-asset form is three round trips for what is
 * really one monthly chore, which is how valuations come to be six months old.
 *
 * Each row keeps its own date, because the statements do not all arrive on the
 * same day, and a valuation dated wrongly is worse than one left alone: R23.2
 * keeps dated history so net worth over time is real.
 */
export function renderValuations(opts: {
  assets: {
    id: string; name: string; subtype: string;
    value: Paise; asOf: IsoDate | null; stale: boolean; valued: boolean;
    /** R32 · The currency the number is in, when it is not the base one. */
    currency?: string;
    /**
     * DEPOSITS · Where the figure came from: a deposit's terms, or a hand
     * valuation (which, on a deposit with terms, is one dated on or after the
     * computed figure's basis and so wins over it). Null with no value yet.
     */
    source?: "hand" | "terms" | null;
  }[];
  today: IsoDate;
}): SafeHtml {
  if (opts.assets.length === 0) {
    return html`
      <h1>Update valuations</h1>
      <div class="card empty-state">
        <p>Nothing here is valued by hand — everything is priced from a feed.</p>
        <p><a class="button" href="/portfolio">Back to the portfolio</a></p>
      </div>
    `;
  }

  const needing = opts.assets.filter((a) => !a.valued || a.stale).length;

  return html`
    <h1>Update valuations</h1>
    <p class="muted">
      What each of these is worth today. Leave a box empty to leave that one
      alone — nothing is changed unless you put a number in it.
      ${when(needing > 0, () => html`
        <strong>${needing}</strong> ${needing === 1 ? "needs" : "need"} attention.
      `)}
    </p>

    <form method="post" action="/portfolio/valuations" class="card">
      ${opts.assets.map(
        (a) => html`
          <div style="padding:.7rem 0;border-top:1px solid var(--border)">
            <div class="row-between" style="gap:1rem;flex-wrap:wrap;align-items:flex-end">
              <div style="min-width:0">
                <strong>${a.name}</strong>
                <span class="chip">${ASSET_LABELS[a.subtype as AssetSubtype] ?? SUBTYPE_LABELS[a.subtype] ?? a.subtype}</span>
                <div class="faint">
                  ${a.source === "terms"
                    ? html`
                        ${formatPaise(a.value)} today
                        <span class="chip">computed from terms</span>
                        <br>A figure typed here, dated today or later, is used instead
                        until the next contribution or change of terms.
                      `
                    : a.valued
                    ? html`
                        last ${formatPaise(a.value)} on ${formatDate(a.asOf!)}
                        <span class="chip">valued by hand</span>
                        ${when(a.stale, () => html`<span class="chip chip-warning">not valued recently</span>`)}
                      `
                    : html`<span class="chip chip-warning">no value yet</span>`}
                </div>
              </div>
              <div class="row" style="gap:.5rem;align-items:flex-end">
                <div class="field" style="margin:0">
                  <!-- R32 · Whose unit. Net worth converts a foreign account at
                       the dated rate, so the number typed here has to be in the
                       account's own currency and the label has to say so. -->
                  <label style="font-size:.75rem" for="val-${a.id}">
                    Worth now${when(a.currency && a.currency !== "INR", () => html` (${a.currency})`)}
                  </label>
                  <input id="val-${a.id}" name="value-${a.id}" class="amount-input"
                         type="text" inputmode="decimal" autocomplete="off"
                         style="max-width:9rem" placeholder="leave blank to skip">
                </div>
                <div class="field" style="margin:0">
                  <label style="font-size:.75rem" for="asof-${a.id}">As of</label>
                  <input type="date" id="asof-${a.id}" name="asof-${a.id}" style="max-width:8rem"
                         value="${opts.today}">
                </div>
              </div>
            </div>
          </div>
        `,
      )}
      <button class="button-primary" type="submit" style="margin-top:.75rem">Save valuations</button>
      <a class="button button-quiet" href="/portfolio">Cancel</a>
    </form>
  `;
}

export function renderRevalueAsset(opts: {
  asset: { id: string; name: string; value: Paise; asOf: IsoDate; currency?: string };
  today: IsoDate;
  /** UI-40 · Set for an asset kept in another currency. */
  foreign?: ForeignFigure | null;
}): SafeHtml {
  return html`
    <h1>Revalue ${opts.asset.name}</h1>
    <p class="faint">
      Last valued at ${lastValueText(opts.asset.value, opts.foreign)} as of ${formatDate(opts.asset.asOf)}.
      A new valuation is added to the history — the old one is kept, so net
      worth over time stays accurate.
    </p>
    <form method="post" action="/portfolio/asset/${opts.asset.id}/revalue" class="card">
      <div class="grid-2">
        <div class="field">
          <!-- R32 · In the account's own currency; net worth converts it. -->
          <label for="value">
            New value${when(opts.asset.currency && opts.asset.currency !== "INR",
                            () => html` (${opts.asset.currency})`)}
          </label>
          <input id="value" name="value" class="amount-input" type="text"
                 inputmode="decimal" autocomplete="off" required autofocus placeholder="0.00">
        </div>
        <div class="field">
          <label for="as_of">As of</label>
          <input id="as_of" name="as_of" type="date" autocomplete="off"
                 value="${opts.today}">
        </div>
      </div>
      <button class="button-primary" type="submit">Save valuation</button>
      <a class="button button-quiet" href="/portfolio">Cancel</a>
    </form>
  `;
}

/**
 * B51 · Enter a price for a market instrument by hand (R26).
 *
 * The holding page's "Enter one" link pointed at `/portfolio/:id/price`, which
 * did not exist. Useful when a feed has no quote — an unlisted bond, a fund the
 * provider does not carry.
 */
export function renderManualPrice(opts: {
  holdingId: string;
  instrumentName: string;
  currentPrice: string;
  today: IsoDate;
}): SafeHtml {
  return html`
    <h1>Price ${opts.instrumentName}</h1>
    <p class="faint">
      Enter the price per unit in the instrument's own currency. It is stored against
      the date, exactly like a fetched price, and never silently overwritten.
    </p>
    <form method="post" action="/portfolio/${opts.holdingId}/price" class="card">
      <div class="grid-2">
        <div class="field">
          <label for="price">Price per unit</label>
          <input id="price" name="price" class="amount-input" type="text"
                 inputmode="decimal" autocomplete="off" required autofocus
                 value="${opts.currentPrice}" placeholder="0.00">
        </div>
        <div class="field">
          <label for="as_of">As of</label>
          <input id="as_of" name="as_of" type="date" autocomplete="off"
                 value="${opts.today}">
        </div>
      </div>
      <button class="button-primary" type="submit">Save price</button>
      <a class="button button-quiet" href="/portfolio/${opts.holdingId}">Cancel</a>
    </form>
  `;
}

function renderHoldingRow(row: PortfolioRow): SafeHtml {
  const v = row.view;
  return html`
    <tr>
      <td>
        <a href="/portfolio/${v.holding.id}">${v.instrument.name}</a>
        <div class="faint">${row.accountName}</div>
      </td>
      <td class="num">${formatUnits(v.units)}</td>
      <td class="num">
        <!-- The price paid in the instrument's own currency, as a broker shows
             it. For a foreign holding the base-currency cost per unit would
             mean something different and read as wrong. -->
        ${priceSign(v.instrument.currency)}${formatPrice(v.averageUnitPrice)}
      </td>
      <td class="num">
        ${v.quote
          ? html`${priceSign(v.instrument.currency)}${formatPrice(v.quote.price)}`
          : html`<span class="faint">—</span>`}
        ${when(v.quote, () => html`
          <!-- R26.2: a value with no as-of date is a rumour, not a number. -->
          <div class="faint">
            ${formatDate(v.quote!.asOf)}
            ${when(v.quote!.stale, () => html`<span class="chip chip-warning">stale</span>`)}
          </div>
        `)}
      </td>
      <td class="num amount">
        ${formatPaise(v.marketValue)}
        ${when(countedAtOne(v), () => html`
          <!-- UI-71 · Net worth and Allocation said so; this list did not. -->
          <div><span class="chip chip-warning">no ${v.instrument.currency} rate stored · counted 1:1</span></div>
        `)}
      </td>
      <td class="num amount ${v.unrealisedGain < 0 ? "amount-negative" : "amount-positive"}">
        ${formatPaise(v.unrealisedGain)}
        <div class="faint">${v.absoluteReturn.toFixed(1)}%</div>
      </td>
    </tr>
  `;
}

function figure(label: string, amount: Paise): SafeHtml {
  return html`
    <div>
      <div class="faint">${label}</div>
      <strong class="amount ${amount < 0 ? "amount-negative" : ""}" style="font-size:1.15rem">
        ${formatPaise(amount)}
      </strong>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// S13a · Holding detail
// ---------------------------------------------------------------------------

/**
 * B72 · R28.2 · A split or a bonus issue.
 *
 * `recordSplit` adjusts every lot and the price history together, so a chart
 * does not show a cliff where no value was lost. It was written and tested and
 * had no screen, which meant a 1:5 split left the portfolio reporting a fifth
 * of its real units until someone edited the database by hand.
 */
export function renderSplitForm(opts: {
  holdingId: string;
  instrumentName: string;
  units: string;
  today: IsoDate;
}): SafeHtml {
  return html`
    <h1>Split or bonus · ${opts.instrumentName}</h1>
    <p class="faint">
      You hold ${opts.units} units. A split or a bonus changes how many units
      you hold and what each one cost — never what the holding is worth. Every lot and the whole price history move together, so the chart stays
      accurate. It is recorded once for ${opts.instrumentName}, and applies to
      every account that holds it.
    </p>
    <form method="post" action="/portfolio/${opts.holdingId}/split" class="card">
      <div class="grid-2">
        <div class="field">
          <label for="ratio">New units for each one held</label>
          <input id="ratio" name="ratio" class="amount-input" type="text"
                 inputmode="decimal" autocomplete="off" required autofocus placeholder="5">
          <p class="field-hint">
            A 1:5 split is 5. A 1:1 bonus is 2 — one new unit alongside the one
            you held. A split re-divides what you hold; bonus units are a new
            lot that cost nothing and are held from the date below.
          </p>
        </div>
        <div class="field">
          <label for="split-date">Effective from</label>
          <input id="split-date" name="date" type="date" autocomplete="off"
                 value="${opts.today}">
        </div>
      </div>
      <div class="field">
        <label for="split-kind">Which is it?</label>
        <select id="split-kind" name="kind">
          <option value="split">A split</option>
          <option value="bonus">A bonus issue</option>
        </select>
      </div>
      <button class="button-primary" type="submit">Record it</button>
      <a class="button button-quiet" href="/portfolio/${opts.holdingId}">Cancel</a>
    </form>
  `;
}

/**
 * R28 · A merger, which is the corporate action Indian fund investors actually
 * meet — two schemes amalgamate and the units are reissued at a ratio.
 *
 * `applyMerger` was written and called by nothing, and the events table had
 * allowed the kind since the day it was created. Without a screen the household
 * had to choose between a wrong unit count and recording a sale that never
 * happened — which would manufacture a capital gain and restart the clock on
 * long-term treatment.
 */
export function renderMergerForm(opts: {
  holdingId: string;
  instrumentName: string;
  units: string;
  today: IsoDate;
  instruments: { id: string; name: string }[];
}): SafeHtml {
  return html`
    <h1>Merger &middot; ${opts.instrumentName}</h1>
    <p class="faint">
      You hold ${opts.units} units. When a scheme merges into another, your units
      are reissued at a ratio — and your <strong>original cost and purchase dates
      carry forward</strong>. Nothing is sold, so nothing is realised and the
      holding period is not reset.
    </p>
    <form method="post" action="/portfolio/${opts.holdingId}/merge" class="card">
      <div class="grid-2">
        <div class="field">
          <label for="merge-ratio">New units for each one held</label>
          <input id="merge-ratio" name="ratio" class="amount-input" type="text"
                 inputmode="decimal" autocomplete="off" required autofocus placeholder="0.8">
          <p class="field-hint">
            The letter states it as an exchange ratio: 8 units of the new scheme
            for every 10 held is 0.8.
          </p>
        </div>
        <div class="field">
          <label for="merge-date">Effective from</label>
          <input id="merge-date" name="date" type="date" autocomplete="off"
                 value="${opts.today}">
        </div>
      </div>
      <div class="field">
        <label for="merge-into">Merged into</label>
        <select id="merge-into" name="into_instrument_id">
          <option value="">Keep it under its own name</option>
          ${opts.instruments.map((i) => html`<option value="${i.id}">${i.name}</option>`)}
        </select>
        <p class="field-hint">
          Pick the surviving scheme if you already track it. Otherwise add it
          first, or leave this alone and rename the instrument later — the units
          and the cost are what matter here.
        </p>
      </div>
      <button class="button-primary" type="submit">Record the merger</button>
      <a class="button button-quiet" href="/portfolio/${opts.holdingId}">Cancel</a>
    </form>
  `;
}

export function renderHoldingDetail(opts: {
  /** PLAN-1 · Omitted is everything on. */
  features?: Features;
  view: HoldingView;
  accountName: string;
  history: { asOf: IsoDate; price: number; source: string }[];
  today: IsoDate;
  /** PRICES-1 · Whether the exchanges' closing files are read (BHAVCOPY_PRICES). Omitted is on. */
  bhavcopy?: boolean;
  /** PRICES-3 · The exchanges list its symbol under a new ISIN; its price was not updated. */
  isinChange?: { newIsin: string } | null;
  /** WEALTH-40 · Some of it was bought before 1 February 2018. Omitted is no. */
  heldBefore2018?: boolean;
}): SafeHtml {
  const v = opts.view;
  const exchangePriced = exchangeTraded(v.instrument.kind) &&
    v.instrument.currency === "INR" && v.instrument.provider !== "mfapi";

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <div>
        <h1 style="margin-bottom:.15rem">${v.instrument.name}</h1>
        <p class="faint" style="margin:0">
          ${opts.accountName} · ${formatUnits(v.units)} units
          ${when(v.instrument.isin, () => html` · ${v.instrument.isin}`)}
        </p>
      </div>
      <div class="row">
        <!-- WEALTH-11 · A second purchase of this, into this account: one
             holding with two lots, not a second holding of the same name. -->
        <a class="button" href="/portfolio/add?instrument=${v.instrument.id}&account=${v.holding.account_id}">Buy more</a>
        <a class="button" href="/portfolio/${v.holding.id}/split">Split or bonus</a>
        <a class="button" href="/portfolio/${v.holding.id}/merge">Merger</a>
        ${v.instrument.currency !== "INR"
          ? html`<a class="button" href="/portfolio/${v.holding.id}/foreign-dividend">Dividend</a>`
          : html``}
        <a class="button button-primary" href="/portfolio/${v.holding.id}/sell">Sell units</a>
      </div>
    </div>

    <section class="card">
      <h2>Where it stands</h2>
      <div class="row" style="gap:2rem;flex-wrap:wrap">
        ${figure("Invested", v.costBasis)}
        ${figure("Market value", v.marketValue)}
        ${figure("Unrealised gain", v.unrealisedGain)}
        ${v.xirr === null && v.heldSince
          ? youngReturn(v.absoluteReturn, v.heldSince)
          : html`
            <div>
              <!-- R27.1: XIRR is the headline for anything with more than one lot. -->
              <div class="faint">XIRR <span class="chip">money-weighted</span></div>
              <strong class="amount" style="font-size:1.15rem">
                ${v.xirr !== null ? formatReturnPct(v.xirr) : "—"}
              </strong>
            </div>
          `}
      </div>
      ${when(v.xirr === null && Boolean(v.heldSince), () => youngHint())}

      <p class="field-hint">
        ${v.quote
          ? html`Priced at ${priceSign(v.instrument.currency)}${formatPrice(v.quote.price)} as of
                 <strong>${formatDate(v.quote.asOf)}</strong> from ${v.quote.source}.
                 ${when(v.quote.stale, () => html`
                   That price is older than expected — the figures above still stand,
                   they are just as of that date.
                 `)}`
          : html`No price recorded yet, so the value above uses average cost.
                 <a href="/portfolio/${v.holding.id}/price">Enter one</a>`}
      </p>

      ${when(countedAtOne(v), () => html`
        <!-- UI-71 · Counted one for one, and said so here as on Net worth. -->
        <p class="notice notice-warning">
          No ${v.instrument.currency} rate is stored yet, so the market value and gain above
          count 1 ${v.instrument.currency} as ₹1. The cost is right: it uses the rate of each
          purchase. A rate is fetched with the evening's prices, or by
          <em>Refresh prices</em> on <a href="/portfolio">Portfolio</a>.
        </p>
      `)}

      ${when(isDigitalGold(v.instrument), () => digitalGoldNote())}

      ${when(opts.isinChange, () => html`
        <!-- PRICES-3 · Priced by symbol after an ISIN change, a split would show as a crash. -->
        <p class="notice notice-warning">
          <strong>This share now trades under a new ISIN, ${opts.isinChange!.newIsin}.</strong>
          That usually follows a split or another change in face value, and the
          units here may be from before it, so the latest price was not recorded.
          Check the units against your broker or depository statement (use
          <a href="/portfolio/${v.holding.id}/split">Split or bonus</a> if they need
          adjusting), then put the new ISIN under <em>Where its price comes from</em>.
        </p>
      `)}

      ${when(v.xirr !== null && Math.abs(v.absoluteReturn - v.xirr!) >= 2, () => html`
        <p class="field-hint">
          Absolute return says ${formatReturnPct(v.absoluteReturn)}, XIRR says
          ${formatReturnPct(v.xirr!)}. The difference is time: absolute return treats
          money you invested last month as though it had been in since the start.
        </p>
      `)}

      ${when(v.decomposition?.sentence, () => html`
        <!-- R34.1: required above 20%, because "+38%" would be true and useless. -->
        <p class="notice notice-info">
          <strong>${v.decomposition!.sentence}</strong><br>
          ${formatPaise(v.decomposition!.assetGain)} came from the price and
          ${formatPaise(v.decomposition!.fxGain)} from the exchange rate,
          totalling ${formatPaise(v.decomposition!.totalGain)}.
        </p>
      `)}

      ${when(v.realisedGain !== 0 || v.dividends !== 0, () => html`
        <div class="row" style="gap:2rem;flex-wrap:wrap;margin-top:.5rem">
          <!-- R27.4: realised and unrealised are never summed unlabelled. -->
          ${when(v.realisedGain !== 0, () => figure("Realised gain", v.realisedGain))}
          ${when(v.dividends !== 0, () => figure("Dividends received", v.dividends))}
        </div>
      `)}
    </section>

    ${when(v.instrument.kind === "equity", () => html`
      <!-- ENG-15 · A share's tax turns on whether it is listed (s111A/s112A, or s112 and slab). -->
      <section class="card">
        <h2>How a sale is taxed</h2>
        <form method="post" action="/portfolio/instrument/${v.instrument.id}/listed">
          <input type="hidden" name="holding_id" value="${v.holding.id}">
          <div class="field">
            <label class="row">
              <input type="checkbox" name="listed" value="1" ${raw(v.instrument.listed !== 0 ? "checked" : "")}>
              Listed on a recognised stock exchange
            </label>
            <p class="field-hint">
              ${v.instrument.listed !== 0
                ? "Held over 12 months, a gain above ₹1.25 lakh a year is taxed at 12.5% (s112A); sooner, at 20% (s111A). Untick it for a share of an unlisted company."
                : "An unlisted share is long-term after 24 months: then 12.5% without indexation and no ₹1.25 lakh exemption (s112); sooner, at your slab rate."}
            </p>
          </div>
          <button type="submit" class="button-small">Save</button>
        </form>
      </section>
    `)}

    ${when((opts.heldBefore2018 === true || v.instrument.gf_price !== null)
      && v.instrument.kind !== "bond" && v.instrument.kind !== "commodity", () => {
      const fund = v.instrument.kind === "mutual-fund";
      const label = fund ? "NAV on 31-01-2018" : "Highest price on 31-01-2018";
      return html`
      <!-- WEALTH-40 · s55(2)(ac): the day's highest price, not its close. -->
      <section class="card" data-testid="grandfathered-price">
        <h2>Bought before 1 February 2018</h2>
        <p class="faint">
          ${fund
            ? "A long-term gain on units bought before 1 February 2018 is counted from their NAV on 31-01-2018, when that is higher than what was paid (s112A with s55(2)(ac))."
            : "A long-term gain on shares bought before 1 February 2018 is counted from the highest price quoted on the exchange on 31-01-2018, when that is higher than what was paid (s112A with s55(2)(ac)). The day's high, not its close: the close would overstate the gain."}
          ${v.instrument.gf_price !== null
            ? html` Recorded: ${v.instrument.currency === "INR" ? "₹" : ""}${formatPrice(v.instrument.gf_price)}${v.instrument.gf_price_date !== "2018-01-31" ? html`, quoted ${formatDate(v.instrument.gf_price_date!)}` : html``}.`
            : html` Not entered yet, so a sale of those units is reported as unplaced.`}
        </p>
        <form method="post" action="/portfolio/instrument/${v.instrument.id}/grandfathered">
          <input type="hidden" name="holding_id" value="${v.holding.id}">
          <div class="grid-2">
            <div class="field">
              <label for="gf_price">${label}</label>
              <input id="gf_price" name="gf_price" class="amount-input" type="text" inputmode="decimal"
                     autocomplete="off" placeholder="0.00"
                     value="${v.instrument.gf_price !== null ? String(v.instrument.gf_price / 1_000_000) : ""}">
              <p class="field-hint">Per unit, as quoted that day, before any later split or bonus. Leave empty to clear it.</p>
            </div>
            ${fund ? html`<input type="hidden" name="gf_price_date" value="2018-01-31">` : html`
            <div class="field">
              <label for="gf_price_date">Day it was quoted</label>
              <input id="gf_price_date" name="gf_price_date" type="date" max="2018-01-31"
                     value="${v.instrument.gf_price_date ?? "2018-01-31"}">
              <p class="field-hint">31-01-2018; if it did not trade that day, the last day before it when it did.</p>
            </div>`}
          </div>
          <button type="submit" class="button-small">Save</button>
        </form>
      </section>`;
    })}

    ${when(exchangePriced, () => html`
      <!-- PRICES-1 · What the exchanges know it by, so its closing price can be fetched. -->
      <section class="card">
        <h2>Where its price comes from</h2>
        <p class="faint">
          ${v.instrument.manual_only
            ? "Pinned to the prices you enter; nothing is fetched for it."
            : opts.bhavcopy === false
              ? "Fetching closing prices from the exchanges is switched off on this server, so enter its price by hand."
              : v.instrument.isin || v.instrument.symbol
                ? "Priced each evening from NSE's closing prices, or BSE's when NSE does not list it, dated the trading day they are for."
                : "Add its ISIN or NSE symbol and it is priced each evening from the exchanges' closing prices. Until then, enter its price by hand."}
        </p>
        <form method="post" action="/portfolio/instrument/${v.instrument.id}/identifier">
          <input type="hidden" name="holding_id" value="${v.holding.id}">
          <div class="grid-2">
            <div class="field">
              <label for="isin">ISIN</label>
              <input id="isin" name="isin" value="${v.instrument.isin ?? ""}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="INE002A01018">
            </div>
            <div class="field">
              <label for="symbol">NSE symbol or BSE code</label>
              <input id="symbol" name="symbol" value="${v.instrument.symbol ?? ""}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="RELIANCE or 500325">
              ${when(v.instrument.provider === "alphavantage", () => html`
                <p class="field-hint">Also what Alpha Vantage is asked for when the exchanges' files cannot price it, so it is kept as a BSE ticker (RELIANCE.BSE).</p>
              `)}
            </div>
          </div>
          <button type="submit" class="button-small">Save</button>
        </form>
      </section>
    `)}

    ${when(sgbKind(v.instrument), () => html`
      <!-- BUDGET26-1 · An SGB's redemption is exempt only if bought at issue and held to maturity. -->
      <section class="card" id="sgb">
        <h2>Sovereign Gold Bond</h2>
        <form method="post" action="/portfolio/${v.holding.id}/sgb">
          <div class="field">
            <label for="sgb_origin">Is this a Sovereign Gold Bond?</label>
            <select id="sgb_origin" name="sgb_origin">
              <option value="" ${raw(!v.holding.sgb_origin ? "selected" : "")}>No, or not recorded</option>
              <option value="issue" ${raw(v.holding.sgb_origin === "issue" ? "selected" : "")}>Yes, bought at issue from the RBI</option>
              <option value="exchange" ${raw(v.holding.sgb_origin === "exchange" ? "selected" : "")}>Yes, bought on the exchange</option>
            </select>
            <p class="field-hint">
              From 01-04-2026 the gain on redemption is tax-free only for a bond bought
              at issue and held to maturity, eight years after issue. A bond bought on
              the exchange, or redeemed early, is taxed like other listed securities:
              12.5% after 12 months, your slab rate before.
            </p>
          </div>
          <button type="submit" class="button-small">Save</button>
        </form>
      </section>
    `)}

    ${when(v.instrument.kind === "bond", () => html`
      <!-- BONDS-1 · A bond's tax turns on whether it is listed (s112 or s50AA). -->
      <section class="card">
        <h2>How a sale is taxed</h2>
        <form method="post" action="/portfolio/instrument/${v.instrument.id}/listed">
          <input type="hidden" name="holding_id" value="${v.holding.id}">
          <div class="field">
            <label class="row">
              <input type="checkbox" name="listed" value="1" ${raw(v.instrument.listed === 1 ? "checked" : "")}>
              Listed on an exchange
            </label>
            <p class="field-hint">
              ${v.instrument.listed === null
                ? "Not recorded yet, so a gain is taxed at your slab rate, as an unlisted bond's is."
                : v.instrument.listed === 1
                  ? "Held over 12 months, a gain is taxed at 12.5% without indexation (s112); sooner, at your slab rate."
                  : "An unlisted bond's gain is taxed at your slab rate however long it is held (s50AA)."}
            </p>
          </div>
          <button type="submit" class="button-small">Save</button>
        </form>
      </section>
    `)}

    <section class="card">
      <h2>Lots</h2>
      <p class="faint" style="margin-top:-.25rem">
        Oldest first — the order a sale consumes them in. Holding periods are shown
        so you can see what is long-term; this app classifies nothing.${when(offers(opts.features, "/tax"), () => html` Capital
        gains are taxed at their own rates and the <a href="/tax">tax estimate</a>
        deliberately leaves them out, so nothing here is carried into it.`)}
      </p>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Bought</th>
              <th scope="col" class="num">Units</th>
              <th scope="col" class="num">Price</th>
              <th scope="col" class="num">Cost</th>
              <th scope="col" class="num">Held</th>
            </tr>
          </thead>
          <tbody>
            ${v.lots.map(
              (lot) => html`
                <tr>
                  <td>${formatDate(lot.tradeDate)}</td>
                  <td class="num">${formatUnits(lot.units)}</td>
                  <td class="num">${priceSign(v.instrument.currency)}${formatPrice(lot.price)}</td>
                  <td class="num amount">${formatPaise(lot.cost)}</td>
                  <td class="num faint">${daysLabel(lot.tradeDate, opts.today)}</td>
                </tr>
              `,
            )}
          </tbody>
        </table>
      </div>
    </section>

    ${when(opts.history.length > 0, () => html`
      <section class="card">
        <h2>Price history</h2>
        <div class="table-scroll" style="max-height:18rem;overflow-y:auto">
          <table>
            <thead>
              <tr><th scope="col">Date</th><th scope="col" class="num">Price</th><th scope="col">Source</th></tr>
            </thead>
            <tbody>
              ${opts.history.map(
                (h) => html`
                  <tr>
                    <td>${formatDate(h.asOf)}</td>
                    <td class="num">${priceSign(v.instrument.currency)}${formatPrice(h.price)}</td>
                    <td class="faint">${h.source}</td>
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

function daysLabel(from: IsoDate, to: IsoDate): string {
  const days = Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  );
  if (days < 365) return `${days}d`;
  return `${Math.floor(days / 365)}y ${days % 365}d`;
}

// ---------------------------------------------------------------------------
// S13c · The FIFO sale preview
// ---------------------------------------------------------------------------

export function renderSalePreview(opts: {
  view: HoldingView;
  preview: {
    consumed: { tradeDate: IsoDate; units: number; price: number; cost: Paise; holdingPeriodDays: number }[];
    proceeds: Paise;
    costOfUnitsSold: Paise;
    realisedGain: Paise;
    unitsRemaining: number;
    description: string;
    /** W23-7 · The rate a foreign sale dated today is converted at, and its source. */
    rateUsed?: SaleRate | null;
  } | null;
  unitsToSell: string;
  priceInput: string;
  /** R33 · Only asked for a foreign instrument; blank uses the stored rate. */
  fxInput?: string;
  /** Why no preview could be made — a missing exchange rate, say. */
  error?: string | null;
  accounts: { id: string; name: string }[];
  today: IsoDate;
}): SafeHtml {
  const v = opts.view;
  const foreign = v.instrument.currency !== "INR";

  return html`
    <h1>Sell ${v.instrument.name}</h1>
    <p class="muted">${formatUnits(v.units)} units held.</p>

    <form method="get" action="/portfolio/${v.holding.id}/sell" class="card">
      <div class="grid-2">
        <div class="field">
          <label for="units">Units to sell</label>
          <input id="units" name="units" type="text" inputmode="decimal"
                 value="${opts.unitsToSell}" required>
        </div>
        <div class="field">
          <label for="price">Price per unit</label>
          <input id="price" name="price" type="text" inputmode="decimal"
                 value="${opts.priceInput}" required>
        </div>
      </div>
      ${when(foreign, () => html`
        <div class="field">
          <label for="fx_rate">Rupees per ${v.instrument.currency} on the sale date</label>
          <input id="fx_rate" name="fx_rate" type="text" inputmode="decimal"
                 value="${opts.fxInput ?? ""}" placeholder="the stored rate">
          <p class="field-hint">
            The price is in ${v.instrument.currency}; the proceeds reach the bank in rupees.
            Leave it blank to use SBI's TT buying rate for the last day of the month
            before the sale, which is the rate the Income-tax Rules convert a capital
            gain at, when one is <a href="/portfolio/rates/sbi">entered</a>; otherwise
            the reference rate recorded for the sale date. Type the rate your bank
            gave you to use that instead.
          </p>
        </div>
      `)}
      <button type="submit">Preview</button>
    </form>

    ${when(opts.error, () => html`<p class="notice notice-warning">${opts.error}</p>`)}

    ${when(opts.preview, () => html`
      <div class="card">
        <h2>What this sells</h2>
        <!-- S13c: exactly which lots are consumed, before confirming. -->
        <p class="notice notice-info">${opts.preview!.description}</p>
        ${when(opts.preview!.rateUsed, () => html`
          <p class="field-hint" data-testid="sale-rate">
            Dated today, converted at ${describeSaleRate(opts.preview!.rateUsed!, v.instrument.currency)}.
            A sale dated in another month takes that month's rate.
          </p>`)}

        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">From</th>
                <th scope="col" class="num">Units</th>
                <th scope="col" class="num">Bought at</th>
                <th scope="col" class="num">Cost</th>
                <th scope="col" class="num">Held</th>
              </tr>
            </thead>
            <tbody>
              ${opts.preview!.consumed.map(
                (c) => html`
                  <tr>
                    <td>${formatDate(c.tradeDate)}</td>
                    <td class="num">${formatUnits(c.units)}</td>
                    <td class="num">${priceSign(v.instrument.currency)}${formatPrice(c.price)}</td>
                    <td class="num amount">${formatPaise(c.cost)}</td>
                    <td class="num faint">${c.holdingPeriodDays}d</td>
                  </tr>
                `,
              )}
            </tbody>
          </table>
        </div>

        <div class="row" style="gap:2rem;flex-wrap:wrap;margin-top:1rem">
          ${figure("Proceeds", opts.preview!.proceeds)}
          ${figure("Cost of those units", opts.preview!.costOfUnitsSold)}
          ${figure("Realised gain", opts.preview!.realisedGain)}
        </div>

        <form method="post" action="/portfolio/${v.holding.id}/sell" style="margin-top:1rem">
          <input type="hidden" name="units" value="${opts.unitsToSell}">
          <input type="hidden" name="price" value="${opts.priceInput}">
          ${when(foreign, () => html`<input type="hidden" name="fx_rate" value="${opts.fxInput ?? ""}">`)}
          <div class="grid-2">
            <div class="field">
              <label for="sale_date">Date of sale</label>
              <input id="sale_date" name="date" type="text" value="${formatDate(opts.today)}">
              <p class="field-hint">
                <!-- Realised gains are reported by financial year, so a sale
                     recorded a week late under today's date lands in the
                     wrong year's figure. -->
                Which financial year the realised gain belongs to follows this.
              </p>
            </div>
            <div class="field">
              <label for="charges">Brokerage and charges</label>
              <input id="charges" name="charges" class="amount-input" type="text"
                     inputmode="decimal" placeholder="0">
              <p class="field-hint">Taken off the proceeds and added to the cost.</p>
            </div>
          </div>
          ${when(v.instrument.kind === "equity", () => html`
            <!-- BUDGET26-2 · A buyback is taxed by its date's rules, not always as a sale. -->
            <div class="field">
              <label class="row" style="gap:.5rem">
                <input type="checkbox" name="buyback" value="1">
                The company bought these shares back (a buyback)
              </label>
              <p class="field-hint">
                From 01-04-2026 a buyback is taxed as a capital gain, like a sale. From
                01-10-2024 to 31-03-2026 the whole amount was a dividend, taxed at your
                slab rate, and the shares' cost a capital loss. A promoter pays more,
                which this app does not work out.
              </p>
            </div>
          `)}
          <div class="field">
            <label for="to_account">Where do the proceeds land?</label>
            <select id="to_account" name="to_account_id">
              <option value="">Leave the cash outside the budget</option>
              ${opts.accounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
            </select>
            <p class="field-hint">
              The <strong>full proceeds</strong> arrive as money to assign, not just the
              gain. Cash is cash — the gain is a separate fact about the past.
            </p>
          </div>
          <button class="button-primary" type="submit">Record the sale</button>
          <a class="button button-quiet" href="/portfolio/${v.holding.id}">Cancel</a>
        </form>
      </div>
    `)}
  `;
}

/**
 * W23-3 · A purchase or sale dated behind a sale already recorded: what it
 * will not change, and a button to record it anyway with what was typed.
 */
export function renderTradeOrderConfirmation(opts: {
  message: string;
  action: string;
  hiddenFields: Record<string, string>;
  cancelHref: string;
}): SafeHtml {
  return html`
    <h1>This is dated before a sale already recorded</h1>
    <div class="card">
      <p>${opts.message.replace(/ Confirm to record it anyway\.$/, "")}</p>
      <p class="muted">
        So a capital gain already worked out for that sale stays as it is, and may
        differ from what selling the oldest units by date would give. If the sale
        was the one typed wrongly, nothing here can re-match it; the gain for the
        year is yours to correct in your return.
      </p>
      <form method="post" action="${opts.action}">
        ${Object.entries(opts.hiddenFields).map(
          ([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`,
        )}
        <input type="hidden" name="confirm_trade_order" value="1">
        <button class="button-danger" type="submit">Record it anyway</button>
        <a class="button button-quiet" href="${opts.cancelHref}">Leave it</a>
      </form>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// S14 · Net worth
// ---------------------------------------------------------------------------

export function renderNetWorth(opts: {
  /** PLAN-1 · Omitted is everything on. */
  features?: Features;
  /** H2.3 · Whose figures these are. */
  scope?: "household" | "mine" | "joint";
  members?: { id: string; name: string }[];
  statement: NetWorthStatement;
  change: NetWorthChange | null;
  history: Snapshot[];
}): SafeHtml {
  const s = opts.statement;

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <h1>Net worth</h1>
      <div class="row">
        <!--
          F15 · The export existed and nothing linked to it, so the one figure
          people take to an accountant could only be got at by typing the URL.
        -->
        <a class="button button-small" href="/net-worth.csv">Export CSV</a>
        <form method="post" action="/net-worth/snapshot">
          <button class="button-small" type="submit">Snapshot today</button>
        </form>
      </div>
    </div>

    ${when((opts.members ?? []).length > 1, () => html`
      <div class="scope-tabs" style="margin-bottom:1rem">
        ${(["household", "mine", "joint"] as const).map(
          (v) => html`
            <a class="button button-small ${(opts.scope ?? "household") === v ? "button-primary" : ""}"
               href="/net-worth?whose=${v}">
              ${v === "household" ? "Everything I can see" : v === "mine" ? "Mine" : "Joint"}
            </a>
          `,
        )}
      </div>
      ${when(opts.scope === "household", () => html`
        <p class="faint" style="margin-top:-.5rem">
          Anything another member has marked private is left out — of the lines and
          of the total, because a total that included it would give it away.
        </p>
      `)}
    `)}

    <div class="card">
      <div class="faint">As of ${formatDate(s.asOf)}</div>
      <div class="rta-figure ${s.netWorth < 0 ? "amount-negative" : ""}">
        ${formatPaise(s.netWorth)}
      </div>
      ${when(s.hasStaleInputs && s.worstInputDate !== null, () => html`
        <!-- R29.1: the figure carries the staleness of its worst input. -->
        <p class="faint">
          Some inputs haven't been updated recently — the oldest is from
          ${formatDate(s.worstInputDate!)}. The figure is still the best available;
          it is just as of those dates.
        </p>
      `)}
      ${renderRateNotes(s.fxRates ?? [], { lead: `Accounts in other currencies are counted in ${s.fxRates?.[0]?.base ?? ""} at the rate for ${formatDate(s.asOf)}:` })}
    </div>

    ${s.untrackedAssetWarnings.map(
      (warning) => html`<p class="notice notice-warning">${warning}</p>`,
    )}

    ${s.drifts.map((drift) => html`
      <div class="notice notice-warning">
        <strong>${drift.accountName}: the ledger and this figure disagree.</strong>
        ${drift.explanation}
        <a href="${drift.fixHref}">Put it right</a>.
      </div>
    `)}

    ${when(opts.change, () => renderWaterfall(opts.change!))}

    <section class="card">
      <h2>Assets <span class="amount">${formatPaise(s.totalAssets)}</span></h2>
      ${when(s.assetGroups.filter((g) => g.total > 0).length > 1, () => donutChart({
        title: "What your assets are made of",
        slices: s.assetGroups.map((g) => ({ label: g.name, value: g.total })),
        centerLabel: formatCompact(s.totalAssets),
        centerSub: "assets",
      }))}
      ${s.assetGroups.map((g) => renderGroup(g, opts))}
    </section>

    <section class="card">
      <h2>Liabilities <span class="amount">${formatPaise(s.totalLiabilities)}</span></h2>
      ${s.liabilityGroups.map((g) => renderGroup(g, opts))}
    </section>

    ${when(opts.history.length > 1, () => renderHistory(opts.history))}
  `;
}

/**
 * R29.4 · Numbers that mean different things.
 *
 * NW-1 · Every part of the change, not four of them: other assets, money owed
 * to family and other liabilities were left out, so the steps did not reach
 * the net change they claimed to explain. `parts` always sums to the total.
 */
function renderWaterfall(change: NetWorthChange): SafeHtml {
  const parts: [string, Paise, string][] = change.parts
    .filter((p) => p.value !== 0)
    .map((p) => [p.label, p.value, p.blurb]);

  return html`
    <section class="card">
      <h2>Since ${formatDate(change.from)}</h2>
      <p class="muted">${change.reading}</p>
      ${when(parts.length > 0, () => waterfall({
        title: "What moved net worth over the period",
        opening: 0 as Paise,
        openingLabel: "",
        includeOpening: false,
        steps: parts.map(([label, value]) => ({ label, value })),
        closingLabel: "Net change",
      }))}
      ${parts.map(
        ([label, value, blurb]) => html`
          <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
            <div>
              <strong>${label}</strong>
              <div class="faint">${blurb}</div>
            </div>
            <strong class="amount ${value < 0 ? "amount-negative" : "amount-positive"}">
              ${value > 0 ? "+" : ""}${formatPaise(value)}
            </strong>
          </div>
        `,
      )}
      <p class="field-hint">
        A net worth that rose because the rupee weakened is not the same
        achievement as one that rose because you repaid principal.
      </p>
    </section>
  `;
}

function renderGroup(group: NetWorthGroup, opts: { features?: Features } = {}): SafeHtml {
  return html`
    <details ${raw(group.lines.length <= 6 ? "open" : "")}>
      <summary style="min-height:44px;display:flex;align-items:center;cursor:pointer;gap:.75rem">
        <strong style="flex:1">${group.name}</strong>
        <span class="amount">${formatPaise(group.total)}</span>
      </summary>
      ${group.lines.map(
        (line) => html`
          <div class="row-between" style="padding:.4rem 0 .4rem 1rem;border-top:1px solid var(--border)">
            <span>
              <!--
                Every figure here comes from somewhere it can be changed — a
                register, a revaluation, a loan. A hand-valued asset said so
                and the rest did not, which left a fixed deposit or an "other
                asset" as a number with no way back to its own screen.
              -->
              ${line.href && offers(opts.features, line.href)
                ? html`<a href="${line.href}">${line.label}</a>`
                : html`${line.label}`}
              ${when(line.stale, () => html`<span class="chip chip-warning">stale</span>`)}
              ${when(line.asOf, () => html`<span class="faint"> ${formatDate(line.asOf!)}</span>`)}
            </span>
            <span class="amount">${formatPaise(line.value)}</span>
          </div>
        `,
      )}
    </details>
  `;
}

function renderHistory(history: Snapshot[]): SafeHtml {
  const peak = Math.max(...history.map((h) => Math.abs(h.net_worth)), 1);
  const chrono = [...history].sort((a, b) => a.as_of.localeCompare(b.as_of)); // oldest → newest
  return html`
    <section class="card">
      <h2>Over time</h2>
      ${lineChart({
        title: "Net worth over time",
        xLabels: chrono.map((h) => formatDate(h.as_of).slice(3)),
        zeroBaseline: false,
        series: [{
          label: "Net worth",
          color: "var(--accent)",
          points: chrono.map((h) => h.net_worth / 100),
          fill: true,
        }],
      })}
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">As of</th>
              <th scope="col" class="num">Assets</th>
              <th scope="col" class="num">Liabilities</th>
              <th scope="col" class="num">Net worth</th>
              <th scope="col" style="width:35%"></th>
            </tr>
          </thead>
          <tbody>
            ${history.map(
              (h) => html`
                <tr>
                  <td>${formatDate(h.as_of)}</td>
                  <td class="num amount">
                    ${formatCompact(h.cash + h.investments + h.other_assets)}
                  </td>
                  <td class="num amount amount-negative">
                    ${formatCompact(h.credit_cards + h.loans)}
                  </td>
                  <td class="num amount"><strong>${formatCompact(h.net_worth)}</strong></td>
                  <td>
                    <span class="target-bar" style="max-width:100%;height:8px" aria-hidden="true">
                      <span style="width:${Math.round((Math.abs(h.net_worth) / peak) * 100)}%"></span>
                    </span>
                  </td>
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
// S13b · Add a holding
// ---------------------------------------------------------------------------

export function renderAddHolding(opts: {
  assetAccounts: { id: string; name: string }[];
  budgetAccounts: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  searchResults: { schemeCode: string; schemeName: string }[];
  query: string;
  today: IsoDate;
  /**
   * WEALTH-12 · An instrument already chosen — a scheme picked from the
   * search — which the purchase goes to instead of a new one typed by hand.
   */
  chosen?: { id: string; name: string; kind: string; currency: string; assetClass?: string | null } | null;
  /** The account to offer first — the holding's own, from its "Buy more". */
  accountId?: string | null;
}): SafeHtml {
  const chosen = opts.chosen ?? null;
  return html`
    <h1>Add a holding</h1>
    ${when(opts.assetAccounts.length === 0, () => html`
      <!-- UI-4 · "Held in" was an empty required dropdown, and Save answered
           only the browser's "Please select an item in the list". -->
      <p class="notice notice-warning">
        A holding is held in an account — a demat, or a fund house's folio — and
        there is none yet.
        <a href="/portfolio/asset/new?subtype=investment">Add the investment account</a>
        first, then come back here.
      </p>
    `)}

    <form method="get" action="/portfolio/add" class="card">
      <div class="field">
        <label for="q">Find a mutual fund</label>
        <input id="q" name="q" value="${opts.query}" placeholder="parag parikh flexi cap">
        <p class="field-hint">
          Searches AMFI's scheme list. <strong>Direct and Regular are different
          schemes with different NAVs</strong>, so pick the exact plan — the full
          name is shown for that reason.
        </p>
      </div>
      <button type="submit">Search</button>
    </form>

    ${when(opts.searchResults.length > 0, () => html`
      <section class="card">
        <h2>Pick the exact plan</h2>
        ${opts.searchResults.map(
          (r) => html`
            <form method="post" action="/portfolio/add" style="padding:.5rem 0;border-top:1px solid var(--border)">
              <input type="hidden" name="scheme_code" value="${r.schemeCode}">
              <input type="hidden" name="name" value="${r.schemeName}">
              <div class="row-between">
                <span>${r.schemeName} <span class="faint">${r.schemeCode}</span></span>
                <button class="button-small" type="submit" name="step" value="details">Choose</button>
              </div>
            </form>
          `,
        )}
      </section>
    `)}

    <section class="card">
      ${chosen
        ? html`
            <h2>Buy ${chosen.name}</h2>
            <p class="faint">
              The purchase goes to this instrument.
              <a href="/portfolio/add">Enter a different one</a>
            </p>`
        : html`<h2>Or enter it by hand</h2>`}
      <form method="post" action="/portfolio/add">
        <input type="hidden" name="step" value="create">
        ${chosen
          ? html`<input type="hidden" name="instrument_id" value="${chosen.id}">`
          : html`
              <div class="grid-2">
                <div class="field">
                  <label for="name">Instrument</label>
                  <input id="name" name="name" required placeholder="Parag Parikh Flexi Cap - Direct - Growth">
                </div>
                <div class="field">
                  <label for="kind">Kind</label>
                  <select id="kind" name="kind">
                    <option value="mutual-fund">Mutual fund</option>
                    <option value="equity">Equity</option>
                    <option value="etf">ETF</option>
                    <option value="business-trust">REIT or InvIT unit</option>
                    <option value="bond">Bond</option>
                    <option value="commodity">Commodity</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>
              <!-- PRICES-1 · Either one lets the evening refresh price a share or ETF. -->
              <div class="grid-2">
                <div class="field">
                  <label for="isin">ISIN <span class="faint">(shares and ETFs, optional)</span></label>
                  <input id="isin" name="isin" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="INE002A01018">
                </div>
                <div class="field">
                  <label for="symbol">NSE symbol or BSE code <span class="faint">(optional)</span></label>
                  <input id="symbol" name="symbol" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="RELIANCE or 500325">
                </div>
              </div>
              <p class="field-hint">
                With either, a share or ETF bought in rupees is priced each evening
                from NSE's and BSE's published closing prices. No key or account is
                needed, and nothing about your holding is sent.
              </p>
              <!--
                RATES-3 · A gold ETF is an ETF here and is priced like one; set its
                class to gold on the holding. An Electronic Gold Receipt trades in
                NSE's separate EGR segment (from 04-05-2026, circular NSE/EGR/73891),
                whose closing prices are in a file of their own, not the
                capital-market file read above; that file's address and layout are
                not verified, so an EGR is priced by hand for now.
              -->
              <p class="field-hint" data-egr-hint>
                A gold ETF: choose ETF and give its ISIN, then set its class to gold.
                An Electronic Gold Receipt (EGR): choose Commodity, which counts as
                gold, and enter its price by hand. EGR prices are published in a
                separate exchange file that is not read yet.
              </p>
              <div class="field">
                <label class="row">
                  <input type="checkbox" name="listed" value="1">
                  Listed on an exchange <span class="faint">(bonds only)</span>
                </label>
                <p class="field-hint">
                  A bond listed on NSE or BSE and held over 12 months is taxed at
                  12.5% on the gain. An unlisted one is taxed at your slab rate
                  however long it is held, and so is one this is left unticked for.
                </p>
              </div>
              <!-- ENG-15 · A share of an unlisted company is taxed as property is, not under s112A. -->
              <input type="hidden" name="share_listed_asked" value="1">
              <div class="field">
                <label class="row">
                  <input type="checkbox" name="share_listed" value="1" checked>
                  Listed on a recognised stock exchange <span class="faint">(shares only)</span>
                </label>
                <p class="field-hint">
                  Untick it for a share of an unlisted company: its gain is long-term
                  only after 24 months, then 12.5% with no ₹1.25 lakh exemption, and
                  at your slab rate before that.
                </p>
              </div>`}

        ${when(!chosen || ((chosen.kind === "mutual-fund" || chosen.kind === "etf") && !chosen.assetClass), () => html`
          <!-- W23-5 · A fund typed by hand was never asked its type, so its
               first sale landed in Tax's "could not be placed". -->
          <div class="field">
            <label for="fund_type">Fund type <span class="faint">(mutual funds and ETFs)</span></label>
            <select id="fund_type" name="fund_type">
              <option value="">Not sure yet</option>
              <option value="equity">Equity: mostly Indian shares</option>
              <option value="debt">Debt: bonds, liquid, gilt, money market</option>
              <option value="hybrid">Hybrid: a mix of shares and debt</option>
              <option value="gold">Gold or silver</option>
            </select>
            <p class="field-hint">
              What the fund invests in decides how a gain on it is taxed and where
              it sits in Allocation; the app cannot read it from the name. Left at
              "Not sure yet", an ETF counts as equity and a mutual fund waits to be
              classified on Allocation.
            </p>
          </div>`)}

        <div class="grid-2">
          <div class="field">
            <label for="account_id">Held in</label>
            <select id="account_id" name="account_id" required>
              ${opts.assetAccounts.map((a) => html`
                <option value="${a.id}" ${a.id === opts.accountId ? "selected" : ""}>${a.name}</option>`)}
            </select>
          </div>
          ${chosen
            ? html``
            : html`
                <div class="field">
                  <label for="currency">Currency</label>
                  <select id="currency" name="currency">
                    <option value="INR">₹ Indian rupee</option>
                    <option value="USD">$ US dollar</option>
                  </select>
                </div>`}
        </div>
        <div class="field">
          <label for="fx_rate">Exchange rate <span class="faint">(foreign currency only)</span></label>
          <input id="fx_rate" name="fx_rate" type="text" inputmode="decimal" placeholder="the stored rate">
          <p class="field-hint">
            Rupees for one unit of the currency on the day you bought — what the
            bank charged. The amount and price are in the instrument's currency;
            this is what turns them into what left your account. Leave it blank to
            use the rate recorded for that day.
          </p>
        </div>

        <fieldset>
          <legend>The purchase</legend>
          <div class="grid-2">
            <div class="field">
              <label for="amount">Amount invested</label>
              <input id="amount" name="amount" class="amount-input" type="text" inputmode="decimal">
              <p class="field-hint">Units are worked out from the price — how a SIP works.</p>
            </div>
            <div class="field">
              <label for="unit_price">Price per unit</label>
              <input id="unit_price" name="unit_price" type="text" inputmode="decimal" required>
            </div>
          </div>
          <!-- W30-14 · A share is bought as a count at a price; from an amount
               alone ₹50 at ₹1,500 was recorded as 0.033 units. -->
          <div class="field">
            <label for="units">Units bought <span class="faint">(shares, ETFs, REIT and InvIT units)</span></label>
            <input id="units" name="units" type="text" inputmode="decimal" autocomplete="off">
            <p class="field-hint">
              A share, an ETF unit or a REIT or InvIT unit is bought as a number of
              units at a price, so say how many and leave the amount blank. For a
              mutual fund, give the amount or the units.
            </p>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="trade_date">Bought on</label>
              <input id="trade_date" name="trade_date" value="${formatDate(opts.today)}">
            </div>
            <div class="field">
              <label for="fees">Fees and charges</label>
              <input id="fees" name="fees" class="amount-input" type="text" inputmode="decimal" placeholder="0.00">
              <p class="field-hint">Added to what the units cost you, by default.</p>
            </div>
          </div>
        </fieldset>

        <fieldset>
          <legend>Where the money came from</legend>
          <div class="grid-2">
            <div class="field">
              <label for="from_account_id">Paid from</label>
              <select id="from_account_id" name="from_account_id">
                <option value="">Don't record a payment</option>
                ${opts.budgetAccounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
              </select>
            </div>
            <div class="field">
              <label for="category_id">Category</label>
              <select id="category_id" name="category_id">
                <option value="">None</option>
                ${opts.categories.map((c) => html`<option value="${c.id}">${c.name}</option>`)}
              </select>
            </div>
          </div>
          <p class="field-hint">
            Buying is money <strong>leaving</strong> the budget. Recording the category
            it came from keeps your envelope arithmetic whole, and stops reports
            counting an investment as spending.
          </p>
        </fieldset>

        <button class="button-primary" type="submit">Add it</button>
      </form>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// `07` F19.14 · CAS import
// ---------------------------------------------------------------------------

/**
 * The upload form.
 *
 * PR5 is the thing to notice: the password field is `autocomplete="off"` and
 * the form never round-trips it. It is used to open one file and then it is
 * gone — there is no field on any record that could hold it.
 */
export function renderCasUpload(opts: {
  accounts: { id: string; name: string }[];
  error?: string | null;
}): SafeHtml {
  return html`
    <h1>Import a CAS</h1>
    <p class="muted">
      A CDSL or NSDL Consolidated Account Statement covers every folio you hold,
      across every registrar, and your NPS if you asked your CRA to include it. Import the PDF exactly as it arrived — it stays
      password-protected, and the password is used to open it and then
      forgotten.
    </p>

    ${when(opts.error, () => html`<p class="notice notice-error">${opts.error}</p>`)}

    <section class="card">
      <form method="post" action="/portfolio/cas" enctype="multipart/form-data">
        <div class="field">
          <label for="statement">The statement</label>
          <input id="statement" name="statement" type="file" accept="application/pdf,.pdf" required>
          <p class="field-hint">The PDF as the registrar sent it. Nothing is uploaded anywhere else.</p>
        </div>

        <div class="field">
          <label for="password">Its password</label>
          <input id="password" name="password" type="password"
                 autocomplete="off" spellcheck="false">
          <p class="field-hint">
            Usually your PAN in capitals. Leave it empty if the file opens
            without one. It is never saved.
          </p>
        </div>

        ${opts.accounts.length === 0
          ? html`
              <!-- CAS-NPS · NPS and deposits need no investment account; funds do. -->
              <p class="field-hint">
                There is no investment account for funds and shares yet, so only
                the statement's NPS and bank deposits can be imported.
                <!-- UI-4 · This went to the account form, which has no investment kind. -->
                <a href="/portfolio/asset/new?subtype=investment">Add one</a> first to bring in funds too.
              </p>
            `
          : html`
              <div class="field">
                <label for="cas-account">Where new holdings go</label>
                <select id="cas-account" name="account_id" required>
                  ${opts.accounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
                </select>
                <p class="field-hint">
                  Anything you already hold stays in the account it is already in.
                  NPS and bank deposits have their own accounts.
                </p>
              </div>
            `}

        <button class="button-primary" type="submit">Read it</button>
        <a class="button button-quiet" href="/portfolio">Cancel</a>
      </form>
    </section>
  `;
}

export interface CasReviewRow {
  date: IsoDate;
  kind: string;
  description: string;
  amount: Paise;
  units: number;
  nav: number;
  status: "new" | "already-held" | "skipped" | "check" | "merge";
  note: string | null;
}

export interface CasReviewScheme {
  index: number;
  name: string;
  folio: string;
  amc: string;
  isin: string | null;
  newInstrument: boolean;
  destination: string | null;
  rows: CasReviewRow[];
  newLots: number;
  invested: Paise;
  unitsDisagreement: number | null;
  /** CASJAN-4 · No units left and nothing new: folded away by default. */
  zeroBalance?: boolean;
  /** CASJAN-6 · A Life Cycle Fund, and the year in its name. */
  lifeCycle?: { year: number | null } | null;
}

/**
 * What the statement would do, before it does anything (`04` I2).
 *
 * Every row is shown, including the ones already held — a review that hides
 * what it decided to ignore is asking to be trusted rather than checked.
 */
export function renderCasReview(opts: {
  period: { from: IsoDate; to: IsoDate } | null;
  schemes: CasReviewScheme[];
  unparsed: string[];
  totals: { newLots: number; alreadyHeld: number; invested: Paise; toCheck: number };
  token: string;
  /** CAS-NPS / CAS-DEP · The statement's NPS holding, deposits, and what in them was not read. */
  nps?: PlannedNps[];
  deposits?: PlannedDeposit[];
  notRead?: CasNotRead[];
}): SafeHtml {
  const nps = opts.nps ?? [];
  const deposits = opts.deposits ?? [];
  const notRead = opts.notRead ?? [];
  const statusChip = (status: CasReviewRow["status"]) =>
    status === "new"
      ? html`<span class="chip chip-positive">New</span>`
      : status === "already-held"
        ? html`<span class="chip">Already held</span>`
        // IMP-13 · recorded by an import before CAS-1 / CAS-2, with other figures.
        : status === "check"
          ? html`<span class="chip chip-warning">Check</span>`
          // CASJAN-6 · A scheme merger: carried across, not bought or sold.
          : status === "merge"
            ? html`<span class="chip chip-positive">Merger</span>`
          : html`<span class="chip chip-warning">Skipped</span>`;

  const renderScheme = (scheme: CasReviewScheme): SafeHtml => html`
          <section class="card">
            <div class="row-between">
              <div>
                <strong>${scheme.name}</strong>
                ${when(scheme.newInstrument, () => html`<span class="chip chip-positive">New scheme</span>`)}
                <div class="faint">
                  ${scheme.amc} · Folio ${scheme.folio}
                  ${when(scheme.isin, () => html` · ISIN ${scheme.isin}`)}
                </div>
              </div>
              <label class="row">
                <input type="checkbox" name="scheme" value="${scheme.index}"
                       ${raw((scheme.newLots > 0 || scheme.rows.some((r) => r.status === "merge")) && scheme.unitsDisagreement === null ? "checked" : "")}>
                Import this one
              </label>
            </div>

            ${when(scheme.unitsDisagreement !== null, () => html`
              <!-- N9: a discrepancy is stated, never absorbed. -->
              <p class="notice notice-warning">
                This statement closes at a different number of units than its own
                rows add up to — off by
                ${formatUnits(Math.abs(scheme.unitsDisagreement!))}.
                A row is probably missing. Importing it would leave this holding
                disagreeing with your statement, so it is unticked by default.
              </p>
            `)}

            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">What</th>
                    <th scope="col" class="numeric">Amount</th>
                    <th scope="col" class="numeric">Units</th>
                    <th scope="col" class="numeric">NAV</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  ${scheme.rows.map(
                    (row) => html`
                      <tr class="${row.status === "new" ? "" : "faint"}">
                        <td>${formatDate(row.date)}</td>
                        <td>
                          ${row.description}
                          ${when(row.note, () => html`<div class="faint">${row.note}</div>`)}
                        </td>
                        <td class="numeric">${formatPaise(row.amount)}</td>
                        <td class="numeric">${formatUnits(row.units)}</td>
                        <td class="numeric">${formatPrice(row.nav)}</td>
                        <td>${statusChip(row.status)}</td>
                      </tr>
                    `,
                  )}
                </tbody>
              </table>
            </div>

            ${when(scheme.destination, () => html`
              <p class="field-hint">Lands in ${scheme.destination}.</p>
            `)}
            ${when(scheme.lifeCycle, () => html`
              <p class="field-hint">
                A Life Cycle Fund${scheme.lifeCycle!.year ? html` maturing in ${scheme.lifeCycle!.year}` : ""}:
                it holds less in shares as that date nears, so its tax class is yours to set on Allocation.
              </p>
            `)}
          </section>
        `;
  const shown = opts.schemes.filter((s) => !s.zeroBalance);
  const emptied = opts.schemes.filter((s) => s.zeroBalance);

  return html`
    <h1>What this statement says</h1>
    <p class="muted">
      ${when(opts.period, () => html`
        Covering ${formatDate(opts.period!.from)} to ${formatDate(opts.period!.to)}.
      `)}
      Nothing is recorded until you confirm it below.
    </p>

    <section class="card">
      <div class="row-between">
        <div>
          <strong>${opts.totals.newLots}</strong>
          ${opts.totals.newLots === 1 ? "new entry" : "new entries"}
          ${when(opts.totals.alreadyHeld > 0, () => html`
            <span class="faint">
              · ${opts.totals.alreadyHeld} already recorded by an earlier statement
            </span>
          `)}
          ${when(opts.totals.toCheck > 0, () => html`
            <span class="faint">
              · ${opts.totals.toCheck} imported earlier with different figures — check
              ${opts.totals.toCheck === 1 ? "it" : "them"} below
            </span>
          `)}
        </div>
        <div><strong>${formatPaise(opts.totals.invested)}</strong> invested</div>
      </div>
    </section>

    ${when(opts.unparsed.length > 0, () => html`
      <section class="card">
        <!-- IL3: never swallow a row that could not be read. -->
        <h2>Lines that did not parse <span class="chip chip-warning">${opts.unparsed.length}</span></h2>
        <p class="faint" style="margin-top:-.25rem">
          These looked like transactions but could not be read. Nothing was
          guessed from them — add anything that matters by hand.
        </p>
        <pre class="raw-block">${opts.unparsed.join("\n")}</pre>
      </section>
    `)}

    ${when(notRead.length > 0, () => html`
      <section class="card">
        <!-- CAS-NPS / CAS-DEP · IL3 again: shown with the reason, never guessed. -->
        <h2>Not read <span class="chip chip-warning">${notRead.length}</span></h2>
        <p class="faint" style="margin-top:-.25rem">
          These lines are in the statement's NPS or bank deposit section, but
          could not be read with confidence, so nothing was taken from them.
          Long account numbers are shortened to their last four digits here.
        </p>
        <div class="table-scroll">
          <table>
            <thead><tr><th scope="col">Section</th><th scope="col">Line</th><th scope="col">Why</th></tr></thead>
            <tbody>
              ${notRead.map((n) => html`
                <tr>
                  <td>${n.section === "nps" ? "NPS" : "Bank deposits"}</td>
                  <td><code>${n.line}</code></td>
                  <td>${n.reason}</td>
                </tr>
              `)}
            </tbody>
          </table>
        </div>
      </section>
    `)}

    <form method="post" action="/portfolio/cas/confirm">
      <input type="hidden" name="token" value="${opts.token}">

      ${nps.map((p, index) => renderCasNps(p, index))}
      ${when(deposits.length > 0, () => renderCasDeposits(deposits))}

      ${shown.map(renderScheme)}

      ${when(emptied.length > 0, () => html`
        <!-- CASJAN-4 · Folios with no units left and nothing new: there, but out of the way. -->
        <details class="card cas-empty-folios">
          <summary>
            ${emptied.length} ${emptied.length === 1 ? "folio has" : "folios have"} no units left
            and nothing new, so ${emptied.length === 1 ? "it is" : "they are"} hidden
          </summary>
          <p class="faint">
            A fund you have sold out of keeps appearing on the statement. Nothing
            from ${emptied.length === 1 ? "it" : "these"} is recorded unless you tick it.
          </p>
          ${emptied.map(renderScheme)}
        </details>
      `)}

      <div class="card">
        <button class="button-primary" type="submit">
          ${nps.length + deposits.length > 0
            ? html`Record what is ticked`
            : html`Record ${opts.totals.newLots} ${opts.totals.newLots === 1 ? "entry" : "entries"}`}
        </button>
        <a class="button button-quiet" href="/portfolio">Discard this statement</a>
        <p class="field-hint">
          The whole import undoes in one action. The statement itself is not
          kept, and neither is its password.
        </p>
      </div>
    </form>
  `;
}

/** NPS units are printed, and stored, to four places. */
function formatNpsUnits(units: number): string {
  return (units / 10_000).toLocaleString("en-IN", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
}

/**
 * CAS-NPS · One PRAN's schemes, and where they will go.
 *
 * The PRAN is never shown whole: the parser keeps only its last four digits.
 */
function renderCasNps(p: PlannedNps, index: number): SafeHtml {
  const importable = p.status === "new" || p.status === "update";
  return html`
    <section class="card">
      <div class="row-between">
        <div>
          <strong>NPS${p.account.pranLast4 ? html` · PRAN ending ${p.account.pranLast4}` : ""}</strong>
          ${when(p.status === "new", () => html`<span class="chip chip-positive">New account</span>`)}
          ${when(p.status === "already-held", () => html`<span class="chip">Already recorded</span>`)}
          ${when(p.status === "not-imported", () => html`<span class="chip chip-warning">Not imported</span>`)}
          <div class="faint">
            ${p.account.cra ? html`CRA ${p.account.cra} · ` : ""}
            ${p.asOn ? html`As on ${formatDate(p.asOn)}` : html`No date given`}
          </div>
        </div>
        ${when(importable, () => html`
          <label class="row">
            <input type="checkbox" name="nps" value="${index}" ${raw(p.disagreement === null ? "checked" : "")}>
            Import this one
          </label>
        `)}
      </div>

      ${when(p.note, () => html`<p class="field-hint">${p.note}</p>`)}
      ${when(p.disagreement !== null, () => html`
        <p class="notice notice-warning">
          The statement's own NPS total differs from its schemes by
          ${formatPaise(Math.abs(p.disagreement!) as Paise)}. A scheme is probably
          missing (see "Not read" above), so it is unticked.
        </p>
      `)}

      ${when(p.account.schemes.length > 0, () => html`
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Scheme</th>
                <th scope="col">Tier</th>
                <th scope="col" class="numeric">Units</th>
                <th scope="col" class="numeric">NAV</th>
                <th scope="col" class="numeric">Value</th>
              </tr>
            </thead>
            <tbody>
              ${p.account.schemes.map((s, i) => html`
                <tr>
                  <td>
                    ${s.name}${when(s.pfm, () => html`<div class="faint">${s.pfm}</div>`)}
                    ${when(p.renamedFrom?.[i], () => html`
                      <!-- CASJAN-2 · PFRDA's renaming: the same scheme, not a new one. -->
                      <div class="faint">Was ${p.renamedFrom![i]}: the same scheme under its new name.</div>
                    `)}
                  </td>
                  <td>${s.tier}</td>
                  <td class="numeric">${formatNpsUnits(s.units)}</td>
                  <td class="numeric">${formatPrice(s.nav)}</td>
                  <td class="numeric">${formatPaise(s.value)}</td>
                </tr>
              `)}
            </tbody>
            <tfoot>
              <tr><td colspan="4"><strong>Total</strong></td>
                <td class="numeric"><strong>${formatPaise(p.total)}</strong></td></tr>
            </tfoot>
          </table>
        </div>
      `)}

      ${when(importable, () => html`
        <div class="grid-2">
          <div class="field">
            <label for="nps-target-${index}">Record it in</label>
            <select id="nps-target-${index}" name="nps_target_${index}">
              <option value="new" ${raw(p.accountId === null ? "selected" : "")}>A new NPS account</option>
              ${p.candidates.map((c) => html`
                <option value="${c.id}" ${raw(c.id === p.accountId ? "selected" : "")}>${c.name}</option>
              `)}
            </select>
            <p class="field-hint">
              Pick your existing NPS balance if it is listed, or it will be counted twice.
            </p>
          </div>
          <div class="field">
            <label for="nps-sector-${index}">Whose NPS is it</label>
            <select id="nps-sector-${index}" name="nps_sector_${index}">
              ${(Object.keys(NPS_SECTOR_LABELS) as NpsSector[]).map((sector) => html`
                <option value="${sector}" ${raw(sector === p.sector ? "selected" : "")}>${NPS_SECTOR_LABELS[sector]}</option>
              `)}
            </select>
            <p class="field-hint">
              It decides how much can come out as a lump sum at sixty: up to 80%
              for most people, 60% for a government employee.
            </p>
          </div>
        </div>
      `)}
    </section>
  `;
}

const DEPOSIT_LABELS = { fd: "Fixed deposit", rd: "Recurring deposit", savings: "Savings", current: "Current" } as const;

/** CAS-DEP · The statement's bank deposits, each with what importing it would do. */
function renderCasDeposits(deposits: PlannedDeposit[]): SafeHtml {
  return html`
    <section class="card">
      <h2>Bank deposits</h2>
      <p class="faint" style="margin-top:-.25rem">
        A deposit already here, with the same bank and last four digits, is
        never added again, so your net worth does not count it twice. One
        entered without its account number is offered as a link when the bank
        and its amount or maturity date agree.
      </p>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Bank</th>
              <th scope="col">Kind</th>
              <th scope="col">Account</th>
              <th scope="col" class="numeric">Balance</th>
              <th scope="col">Rate · matures</th>
              <th scope="col">What happens</th>
              <th scope="col"><span class="sr-only">Import</span></th>
            </tr>
          </thead>
          <tbody>
            ${deposits.map((p, index) => html`
              <tr class="${p.action === "none" ? "faint" : ""}">
                <td>${p.deposit.bank}</td>
                <td>${DEPOSIT_LABELS[p.deposit.type]}</td>
                <td>••${p.deposit.last4}</td>
                <td class="numeric">${formatPaise(p.deposit.balance)}${when(p.asOn, () => html`<div class="faint">${formatDate(p.asOn!)}</div>`)}</td>
                <td>
                  ${p.deposit.rateBp !== null ? `${(p.deposit.rateBp / 100).toFixed(2)}%` : "—"}
                  ${when(p.deposit.maturity, () => html` · ${formatDate(p.deposit.maturity!)}`)}
                </td>
                <td>
                  ${p.note}
                  ${when(p.action === "link", () => html`
                    <!-- CASJAN-1 · A link, not a duplicate; the person can still say it is another deposit. -->
                    <label class="sr-only" for="deposit-as-${index}">What to do with it</label>
                    <select id="deposit-as-${index}" name="deposit_as_${index}">
                      <option value="link" selected>Link to ${p.accountName}</option>
                      <option value="new">It is a different deposit: add it</option>
                    </select>
                  `)}
                </td>
                <td>
                  ${when(p.action !== "none", () => html`
                    <label class="row">
                      <input type="checkbox" name="deposit" value="${index}" checked>
                      <span class="sr-only">Import this one</span>
                    </label>
                  `)}
                </td>
              </tr>
            `)}
          </tbody>
        </table>
      </div>
      <p class="field-hint">
        A rate or maturity date printed here is shown, not saved: add the
        deposit's terms on its account page to have its value worked out.
      </p>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// F19.11 · Asset allocation
// ---------------------------------------------------------------------------

interface AllocSlice { key: string; label: string; value: Paise; share: number }

/**
 * The allocation report.
 *
 * The unclassified figure leads when it is non-zero, because a percentage that
 * silently omits a third of the portfolio is worse than one that says so (N9).
 * Each unclassified holding carries its own one-tap classifier.
 */
export function renderAllocation(opts: {
  byClass: AllocSlice[];
  byRegion: AllocSlice[];
  byCurrency: AllocSlice[];
  total: Paise;
  unclassified: { value: Paise; holdings: { instrumentId: string; name: string; value: Paise }[] };
  classes: { key: string; label: string }[];
  hasForeign: boolean;
  /** FX2 · The rates balances in other currencies were counted at. */
  fxRates?: RateNote[];
}): SafeHtml {
  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <h1>Allocation</h1>
      <a class="button" href="/portfolio">Back to portfolio</a>
    </div>
    ${when((opts.fxRates ?? []).length > 0, () => html`
      <div class="card">${renderRateNotes(opts.fxRates!, { lead: `Balances in other currencies are counted in ${opts.fxRates![0]!.base} at today's rates:` })}</div>`)}

    ${when(opts.total === 0 && opts.unclassified.holdings.length === 0, () => html`
      <div class="card empty-state">
        <p>Nothing to allocate yet. Add a holding and it appears here.</p>
      </div>
    `)}

    ${when(opts.unclassified.holdings.length > 0, () => html`
      <section class="card" id="unclassified">
        <h2>Not yet classified <span class="chip chip-warning">${formatPaise(opts.unclassified.value)}</span></h2>
        <p class="faint" style="margin-top:-.25rem">
          A mutual fund's type is not something the app can read from its name,
          so the percentages below leave these out until you set them. Nothing
          is guessed into a bucket.
        </p>
        ${opts.unclassified.holdings.map(
          (h) => html`
            <form method="post" action="/portfolio/instrument/${h.instrumentId}/classify"
                  class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border);gap:.6rem;flex-wrap:wrap">
              <span><strong>${h.name}</strong> <span class="faint">${h.value > 0 ? formatPaise(h.value) : "sold; its gain waits on this for Tax"}</span></span>
              <span class="row" style="gap:.4rem">
                <label class="sr-only" for="class-${h.instrumentId}">
                  What kind of thing is ${h.name}?
                </label>
                <select id="class-${h.instrumentId}" name="asset_class" required>
                  <option value="">Classify as…</option>
                  ${opts.classes.map((c) => html`<option value="${c.key}">${c.label}</option>`)}
                </select>
                <button class="button-small button-primary" type="submit">Set</button>
              </span>
            </form>
          `,
        )}
      </section>
    `)}

    ${when(opts.total > 0, () => html`
      <section class="card">
        <h2>By class</h2>
        ${donutChart({
          title: "Portfolio allocation by asset class",
          slices: opts.byClass.map((s) => ({ label: s.label, value: s.value })),
          centerLabel: formatCompact(opts.total),
          centerSub: "classified",
        })}
        <p class="field-hint">Percentages are of ${formatPaise(opts.total)} classified.</p>
      </section>

      ${when(opts.hasForeign, () => html`
        <section class="card">
          <h2>By geography</h2>
          ${donutChart({
            title: "Portfolio allocation by geography",
            slices: opts.byRegion.map((s) => ({ label: s.label, value: s.value })),
          })}
        </section>

        <section class="card">
          <h2>By currency</h2>
          ${donutChart({
            title: "Portfolio allocation by currency",
            slices: opts.byCurrency.map((s) => ({ label: s.label, value: s.value })),
          })}
        </section>
      `)}
    `)}
  `;
}

/** UI-40 · A foreign asset's value: own currency, rupees beside it. */
export interface ForeignFigure { currency: string; native: number; baseCurrency: string; base: number | null }

/** UI-40 · The last value as the screen states it: in the asset's currency when it is foreign. */
function lastValueText(value: Paise, foreign: ForeignFigure | null | undefined): SafeHtml {
  return foreign ? renderForeignValue(foreign) : html`${formatPaise(value)}`;
}

/** UI-40 · " (USD)" after a label, for an amount in a foreign asset's own currency. */
function inCurrency(foreign: ForeignFigure | null | undefined, code?: string): SafeHtml {
  const c = code ?? foreign?.currency;
  return foreign && c ? html` (${c})` : html``;
}

/**
 * Disposing of a hand-valued asset.
 *
 * It could be created and revalued but never sold, so gold that paid for a
 * wedding stayed on the net worth statement forever and the only way out was
 * revaluing it to zero — which loses both the proceeds and the fact that
 * anything happened at all.
 */
export function renderDisposeAsset(opts: {
  account: { id: string; name: string };
  lastValue: Paise;
  lastAsOf: IsoDate | null;
  today: IsoDate;
  intoAccounts: { id: string; name: string }[];
  /** UI-40 · Set for an asset kept in another currency; `paidIn` is the proceeds' currency. */
  foreign?: ForeignFigure | null;
  paidIn?: string;
}): SafeHtml {
  const f = opts.foreign ?? null;
  // UI-40 · The proceeds land in a rupee account, so a foreign asset's are prefilled in rupees.
  const proceedsPrefill = f
    ? (f.base === null ? "" : (f.base / 100).toFixed(2))
    : (opts.lastValue / 100).toFixed(2);
  return html`
    <h1>Sell ${opts.account.name}</h1>
    <p class="faint">
      ${opts.lastAsOf
        ? html`Last valued at ${lastValueText(opts.lastValue, f)} on ${formatDate(opts.lastAsOf)}.`
        : html`This asset has never been valued.`}
    </p>
    <p>
      Selling part of it is the ordinary case — a few grams of gold, not the
      whole holding — so say what is left afterwards. Only when nothing is left
      is the account closed, and even then its dated history stays: closed, not
      deleted.
    </p>

    <form class="card" method="post" action="/portfolio/asset/${opts.account.id}/dispose">
      <div class="field">
        <label for="proceeds">What you got for it${inCurrency(f, opts.paidIn ?? f?.baseCurrency)}</label>
        <input id="proceeds" name="proceeds" inputmode="decimal"
               value="${proceedsPrefill}">
        <p class="field-hint">
          Prefilled with the last valuation, which is a guess at the price and
          rarely the price. Zero is a valid answer for something given away,
          written off, or lost.
        </p>
      </div>

      <div class="field">
        <label for="into_account">Paid into</label>
        <select id="into_account" name="into_account">
          <option value="">Nowhere — record no money arriving</option>
          ${opts.intoAccounts.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
        </select>
        <p class="field-hint">
          Leave this if the proceeds have not landed yet, or landed somewhere
          this app does not track. The asset still goes.
        </p>
      </div>

      <div class="field">
        <label for="remaining">What is left afterwards${inCurrency(f)}</label>
        <input id="remaining" name="remaining" inputmode="decimal" value="0.00">
        <p class="field-hint">
          Zero sells all of it and closes the account. Anything else keeps the
          account open at that value — so selling ₹40,000 of a ₹2,00,000 holding
          means ₹1,60,000 here, or whatever it is really worth now.${f
            ? html` In ${f.currency}, the currency it is valued in.`
            : html``}
        </p>
      </div>

      <div class="field">
        <label for="on">Date</label>
        <input id="on" name="on" type="date" value="${opts.today}">
      </div>

      <button class="button-primary" type="submit">Record the sale</button>
      <a class="button button-quiet" href="/portfolio">Cancel</a>
    </form>
  `;
}

/**
 * Buying more of something valued by hand.
 *
 * Gold, mostly. Revaluing says what the pot is worth now; it does not say that
 * ₹50,000 left the savings account to make it bigger. Doing it with a
 * revaluation alone loses the payment, and net worth rises with nothing on the
 * other side — the same hole that creating an asset had.
 */
export function renderAddToAsset(opts: {
  account: { id: string; name: string };
  lastValue: Paise;
  lastAsOf: IsoDate | null;
  today: IsoDate;
  payFrom: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  /** UI-40 · Set for an asset kept in another currency; `paidIn` is what was paid in. */
  foreign?: ForeignFigure | null;
  paidIn?: string;
}): SafeHtml {
  const f = opts.foreign ?? null;
  return html`
    <h1>Add to ${opts.account.name}</h1>
    <p class="faint">
      ${opts.lastAsOf
        ? html`Currently ${lastValueText(opts.lastValue, f)}, as of ${formatDate(opts.lastAsOf)}.`
        : html`This asset has no value recorded yet.`}
    </p>

    <form class="card" method="post" action="/portfolio/asset/${opts.account.id}/add">
      <div class="field">
        <label for="spent">What you paid${inCurrency(f, opts.paidIn ?? f?.baseCurrency)}</label>
        <input id="spent" name="spent" inputmode="decimal" placeholder="0.00" required>
      </div>

      <div class="field">
        <label for="paid_from">Paid from</label>
        <select id="paid_from" name="paid_from">
          <option value="">Nothing moved — record the value only</option>
          ${opts.payFrom.map((a) => html`<option value="${a.id}">${a.name}</option>`)}
        </select>
      </div>

      <div class="field">
        <label for="paid_category">From envelope</label>
        <select id="paid_category" name="paid_category">
          <option value="">No envelope</option>
          ${opts.categories.map((c) => html`<option value="${c.id}">${c.name}</option>`)}
        </select>
      </div>

      <div class="field">
        <label for="new_value">What the whole thing is worth now${inCurrency(f)}</label>
        <input id="new_value" name="new_value" inputmode="decimal"
               value="${((opts.lastValue) / 100).toFixed(2)}">
        <p class="field-hint">
          Prefilled with what it was worth before — add what you paid, or put the
          real figure if you have one. What you paid and what it is worth are not
          the same number, and this app will not pretend they are: gold bought at
          a premium is worth the market rate the moment you own it.
        </p>
      </div>

      <div class="field">
        <label for="on">Date</label>
        <input id="on" name="on" type="date" value="${opts.today}">
      </div>

      <button class="button-primary" type="submit">Record it</button>
      <a class="button button-quiet" href="/portfolio">Cancel</a>
    </form>
  `;
}

