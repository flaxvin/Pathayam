/**
 * LEDGERS-1 · Chit funds, pay for domestic help, and the gift register.
 *
 * Three small notebooks under one heading. Each list is the viewer's: a
 * private chit, helper or gift is its holder's alone.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate, formatMonth, type IsoDate } from "../../core/dates.ts";
import type { Features } from "../../features.ts";
import { commissionOf, dividendFromDiscount, type Chit, type ChitSummary } from "../../domain/chits.ts";
import {
  ENTRY_KINDS, ENTRY_LABELS, type Helper, type HelperBalance, type HelperEntry, type PayDue,
} from "../../domain/helpers.ts";
import type { Gift, GiftParty } from "../../domain/gifts.ts";
import { renderHolderFields } from "./portfolio.ts";

type Named = { id: string; name: string };

const rupeesValue = (p: Paise | null | undefined): string =>
  p === null || p === undefined ? "" : (p / 100).toFixed(2);
const privateChip = (v: string) => when(v === "private", () => html` <span class="chip">private</span>`);

function backLink(): SafeHtml {
  return html`<p class="no-print"><a href="/ledgers">Ledgers</a></p>`;
}

export function renderLedgersHub(opts: { features: Features; chits: number; helpers: number; gifts: number }): SafeHtml {
  const tile = (href: string, title: string, count: number, words: string) => html`
    <a class="card" href="${href}" style="display:block;text-decoration:none">
      <h2>${title}</h2>
      <p class="muted">${words}</p>
      <p class="faint">${count === 0 ? "Nothing recorded yet" : `${count} recorded`}</p>
    </a>
  `;
  return html`
    <h1>Ledgers</h1>
    <p class="muted">Small registers a household keeps by hand. Nothing here posts to the budget; the money moves where it always has.</p>
    ${when(opts.features.chitFunds, () => tile("/ledgers/chits", "Chit funds", opts.chits,
      "Instalments, dividends and the prize, with what the chit costs or earns a year."))}
    ${when(opts.features.domesticHelp, () => tile("/ledgers/help", "Domestic help", opts.helpers,
      "Monthly pay, advances and what has been kept back, bonuses and leave."))}
    ${when(opts.features.giftRegister, () => tile("/ledgers/gifts", "Gift register", opts.gifts,
      "Gifts given and received at weddings and functions, by family."))}
    ${when(opts.features.assets, () => html`
      <p class="faint">Gold jewellery is in the <a href="/portfolio/jewellery">portfolio</a>, where it is valued as gold.</p>
    `)}
  `;
}

// ---------------------------------------------------------------------------
// Chits
// ---------------------------------------------------------------------------

function chitForm(opts: { action: string; chit?: Chit; members: Named[]; submit: string }): SafeHtml {
  const c = opts.chit;
  return html`
    <form method="post" action="${opts.action}">
      ${renderHolderFields(opts.members, { holder: c?.holder_member_id, visibility: c?.visibility })}
      <div class="grid-2">
        <div class="field">
          <label for="ch-name">Name</label>
          <input id="ch-name" name="name" required value="${c?.name ?? ""}" placeholder="Group 14/B">
        </div>
        <div class="field">
          <label for="ch-foreman">Foreman or company</label>
          <input id="ch-foreman" name="foreman" value="${c?.foreman ?? ""}" placeholder="Optional">
        </div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="ch-value">Chit value (₹)</label>
          <input id="ch-value" name="chit_value" inputmode="decimal" required value="${rupeesValue(c?.chit_value)}" placeholder="1,00,000">
        </div>
        <div class="field">
          <label for="ch-members">Members</label>
          <input id="ch-members" name="members_count" inputmode="numeric" required value="${c?.members_count ?? ""}" placeholder="20">
        </div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="ch-months">Months</label>
          <input id="ch-months" name="months" inputmode="numeric" value="${c?.months ?? ""}" placeholder="As many as members">
        </div>
        <div class="field">
          <label for="ch-instalment">Full monthly instalment (₹)</label>
          <input id="ch-instalment" name="instalment" inputmode="decimal" value="${rupeesValue(c?.instalment)}" placeholder="Chit value over members">
        </div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="ch-start">First instalment</label>
          <input id="ch-start" name="start_month" type="month" required value="${c?.start_month ?? ""}">
        </div>
        <div class="field">
          <label for="ch-commission">Foreman's commission (% of chit value)</label>
          <input id="ch-commission" name="commission_pct" inputmode="decimal" value="${c ? (c.commission_bp / 100).toString() : ""}" placeholder="As your agreement states">
        </div>
      </div>
      <div class="field">
        <label for="ch-note">Note</label>
        <input id="ch-note" name="note" value="${c?.note ?? ""}" placeholder="Optional">
      </div>
      <button class="button-primary" type="submit">${opts.submit}</button>
    </form>
  `;
}

export function renderChits(opts: {
  chits: { chit: Chit; summary: ChitSummary }[];
  members: Named[];
}): SafeHtml {
  return html`
    ${backLink()}
    <h1>Chit funds</h1>
    <p class="muted">
      What each chit has taken and given back, and what it costs or earns a year.
      Before you win, what you have paid in counts in net worth as owed to you;
      after, the instalments still to come count as owed by you.
    </p>
    ${opts.chits.length === 0
      ? html`<div class="card empty-state"><p>No chits recorded yet.</p></div>`
      : html`<section class="card">
          <div class="table-scroll">
          <table>
            <thead><tr><th>Chit</th><th class="num">Value</th><th class="num">Paid</th><th class="num">Received</th><th>Standing</th></tr></thead>
            <tbody>${opts.chits.map(({ chit, summary }) => html`
              <tr>
                <td><a href="/ledgers/chits/${chit.id}">${chit.name}</a>${privateChip(chit.visibility)}</td>
                <td class="num">${formatPaise(chit.chit_value)}</td>
                <td class="num">${formatPaise(summary.paid)}</td>
                <td class="num">${formatPaise(summary.received)}</td>
                <td>${chit.won_month
                  ? summary.liability > 0 ? `Won; ${formatPaise(summary.liability)} to pay` : "Won; all paid"
                  : `${summary.monthsPaid} of ${chit.months} paid`}</td>
              </tr>`)}
            </tbody>
          </table></div>
        </section>`}
    <section class="card no-print">
      <h2>Add a chit</h2>
      ${chitForm({ action: "/ledgers/chits/new", members: opts.members, submit: "Add the chit" })}
    </section>
  `;
}

export function renderChit(opts: {
  chit: Chit; summary: ChitSummary; members: Named[]; today: IsoDate;
  /** PRIV-63 · Accounts the prize can be recorded into, and whether it already is. */
  prizeAccounts?: Named[];
  /** DEC-T31-15 · With its bank row, so the page can link to it (also after the win is cleared). */
  prizeRecorded?: { account: string; date: IsoDate; transactionId?: string } | null;
}): SafeHtml {
  const c = opts.chit;
  const s = opts.summary;
  const commission = commissionOf(c);
  /*
   * PRIV-63 (weekly 16-12) · The example discount was a fixed ₹20,000, which
   * on a ₹5,00,000 chit at 5% (₹25,000 commission) read "gives ₹0 each". The
   * commission plus a tenth of the chit value always leaves a dividend.
   */
  const exampleDiscount = (commission + Math.round(c.chit_value / 10)) as Paise;
  return html`
    <p class="no-print"><a href="/ledgers/chits">Chit funds</a></p>
    <h1>${c.name}${privateChip(c.visibility)}</h1>
    <section class="card">
      <div class="grid-2">
        <div>
          <div class="faint">Paid in</div><div class="figure">${formatPaise(s.paid)}</div>
          <div class="faint">over ${s.monthsPaid} month${s.monthsPaid === 1 ? "" : "s"}; dividends ${formatPaise(s.dividends)}</div>
        </div>
        <div>
          <div class="faint">${c.won_month ? `Prize, month ${c.won_month}` : "Not won yet"}</div>
          <div class="figure">${formatPaise(s.received)}</div>
          <div class="faint">${c.won_month && c.bid_discount !== null ? `${formatPaise(c.bid_discount)} discount bid` : `${formatPaise(c.chit_value)} chit, ${c.members_count} members`}</div>
        </div>
      </div>
      <p style="margin-top:.75rem">
        ${s.rate !== null
          ? html`<strong>${s.rateKind === "cost" ? "Costs" : "Earns"} ${Math.abs(s.rate).toFixed(1)}% a year</strong>
              <span class="faint"> (XIRR over every instalment and the prize${s.liability > 0 ? "; instalments to come at the full amount, so the most it can cost" : ""})</span>`
          : html`<span class="faint">${s.rateNote}</span>`}
      </p>
      <p class="faint">
        ${c.won_month
          ? s.liability > 0 ? html`Still to pay: <strong>${formatPaise(s.liability)}</strong>, before future dividends. Counted as a liability in net worth.` : "Nothing left to pay."
          : html`Counted in net worth as an asset of ${formatPaise(s.asset)}, what you have paid in.`}
      </p>
    </section>

    <section class="card">
      <h2>Month by month</h2>
      <div class="table-scroll">
          <table>
        <thead><tr><th>#</th><th>Month</th><th class="num">Dividend</th><th class="num">Due</th><th class="num">Paid</th><th class="no-print"></th></tr></thead>
        <tbody>${s.schedule.map((r) => html`
          <tr>
            <td>${r.monthNo}${r.won ? html` <span class="chip">won</span>` : ""}</td>
            <td>${formatMonth(r.month)}</td>
            <td class="num">${r.dividend ? formatPaise(r.dividend) : "—"}</td>
            <td class="num">${formatPaise(r.due)}</td>
            <td class="num">${r.paid !== null ? html`${formatPaise(r.paid)}<br><span class="faint">${formatDate(r.paidOn!)}</span>` : "—"}</td>
            <td class="no-print">
              <details><summary>Record</summary>
                <form method="post" action="/ledgers/chits/${c.id}/month">
                  <input type="hidden" name="month_no" value="${r.monthNo}">
                  <div class="field"><label>Auction discount that month (₹)
                    <input name="discount" inputmode="decimal" placeholder="Works out the dividend"></label></div>
                  <div class="field"><label>Or the dividend itself (₹)
                    <input name="dividend" inputmode="decimal" value="${rupeesValue(r.dividend || null)}"></label></div>
                  <div class="field"><label>Paid (₹)
                    <input name="paid" inputmode="decimal" value="${rupeesValue(r.paid)}" placeholder="${(r.due / 100).toFixed(2)}"></label></div>
                  <div class="field"><label>On <input name="paid_on" type="date" value="${r.paidOn ?? ""}"></label></div>
                  <button type="submit" class="button-small">Save month ${r.monthNo}</button>
                </form>
              </details>
            </td>
          </tr>`)}
        </tbody>
      </table></div>
      <p class="field-hint">
        A month's dividend is that month's winning discount less the foreman's
        commission (${formatPaise(commission)} here), shared among ${c.members_count} members:
        a ${formatPaise(exampleDiscount)} discount gives ${formatPaise(dividendFromDiscount(c, exampleDiscount))} each.
        Where the company's receipt states a different figure, enter that.
      </p>
      <p class="field-hint">This page tracks the chit's side only. Record each payment itself in the account it left from, as a transaction.</p>
    </section>

    ${when(c.won_month !== null && s.received > 0, () => html`
      <section class="card no-print">
        <h2>Record the prize</h2>
        ${opts.prizeRecorded
          ? html`<p>The prize is recorded in ${opts.prizeRecorded.account} on ${formatDate(opts.prizeRecorded.date)}.
              ${when(opts.prizeRecorded.transactionId, () => html`<a href="/transaction/${opts.prizeRecorded!.transactionId!}">Open that row</a>`)}</p>`
          : html`
            <p class="faint">The win above is the chit's side. Until the ${formatPaise(s.received)} is also recorded in the account it reached, net worth counts what is still to pay but not the money you received.</p>
            ${(opts.prizeAccounts ?? []).length === 0
              ? html`<p class="faint">Add the bank account it reached, then record it here.</p>`
              : html`
                <form method="post" action="/ledgers/chits/${c.id}/prize" class="grid-2">
                  <div class="field"><label for="prize-account">Into</label>
                    <select id="prize-account" name="account_id">${opts.prizeAccounts!.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select></div>
                  <div class="field"><label for="prize-amount">Amount (₹)</label>
                    <input id="prize-amount" name="amount" inputmode="decimal" required value="${rupeesValue(s.received)}"></div>
                  <div class="field"><label for="prize-date">On</label>
                    <input id="prize-date" name="date" type="date" value="${c.prize_date ?? opts.today}"></div>
                  <div><button class="button-primary" type="submit">Record the prize</button></div>
                </form>`}`}
      </section>
    `)}

    <section class="card no-print">
      <h2>${c.won_month ? "Your win" : "When you win"}</h2>
      ${when(c.won_month === null && opts.prizeRecorded, () => html`
        <!-- DEC-T31-15 · The win was cleared after its prize was recorded. -->
        <p class="notice notice-warning" data-prize-left>
          A prize for this chit is still recorded in ${opts.prizeRecorded!.account} on
          ${formatDate(opts.prizeRecorded!.date)}. Clearing the win does not remove it.
          ${when(opts.prizeRecorded!.transactionId, () => html`
            <a href="/transaction/${opts.prizeRecorded!.transactionId!}">Open that row</a> and delete it if the
            prize was not received; or save the win again below.
          `)}
        </p>
      `)}
      <form method="post" action="/ledgers/chits/${c.id}/win" class="grid-2">
        <div class="field"><label for="win-month">Month number</label>
          <input id="win-month" name="month_no" inputmode="numeric" required value="${c.won_month ?? ""}"></div>
        <div class="field"><label for="win-discount">Discount you bid (₹)</label>
          <input id="win-discount" name="bid_discount" inputmode="decimal" required value="${rupeesValue(c.bid_discount)}"></div>
        <div class="field"><label for="win-prize">Prize that reached you (₹)</label>
          <input id="win-prize" name="prize_received" inputmode="decimal" value="${rupeesValue(c.prize_received)}" placeholder="Chit value less the discount">
          <p class="field-hint">After anything the company kept back, such as documentation charges.</p></div>
        <div class="field"><label for="win-date">Received on</label>
          <input id="win-date" name="prize_date" type="date" value="${c.prize_date ?? ""}"></div>
        <div><button type="submit">Save the win</button></div>
      </form>
      <p class="field-hint">Saving the win records it in the chit only. The prize and every payment also need recording in the bank account, as transactions${c.won_month !== null ? "; Record the prize above does the prize" : ""}.</p>
      ${when(c.won_month !== null, () => html`
        <form method="post" action="/ledgers/chits/${c.id}/win"><input type="hidden" name="clear" value="1">
          <button class="button-small" type="submit">Clear the win</button></form>`)}
    </section>

    <section class="card no-print">
      <h2>Details</h2>
      ${chitForm({ action: `/ledgers/chits/${c.id}/edit`, chit: c, members: opts.members, submit: "Save changes" })}
      <form method="post" action="/ledgers/chits/${c.id}/delete" style="margin-top:1rem">
        <button class="button-danger button-small" type="submit">Delete — recorded by mistake</button>
      </form>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// Domestic help
// ---------------------------------------------------------------------------

function helperForm(opts: { action: string; helper?: Helper; members: Named[]; payees: Named[]; submit: string; firstPay: boolean }): SafeHtml {
  const h = opts.helper;
  const sel = (on: boolean) => raw(on ? "selected" : "");
  return html`
    <form method="post" action="${opts.action}">
      ${renderHolderFields(opts.members, { holder: h?.holder_member_id, visibility: h?.visibility })}
      <div class="grid-2">
        <div class="field"><label for="hp-name">Name</label>
          <input id="hp-name" name="name" required value="${h?.name ?? ""}" placeholder="Lakshmi"></div>
        <div class="field"><label for="hp-role">Work</label>
          <input id="hp-role" name="role" value="${h?.role ?? ""}" placeholder="Cook, driver, nanny"></div>
      </div>
      <div class="grid-2">
        ${when(opts.firstPay, () => html`
          <div class="field"><label for="hp-pay">Monthly pay (₹)</label>
            <input id="hp-pay" name="monthly_pay" inputmode="decimal" required placeholder="8,000"></div>`)}
        <div class="field"><label for="hp-day">Pay day</label>
          <input id="hp-day" name="pay_day" inputmode="numeric" value="${h?.pay_day ?? 1}">
          <p class="field-hint">The day of the month pay falls due.</p></div>
      </div>
      <div class="grid-2">
        <div class="field"><label for="hp-start">Started</label>
          <input id="hp-start" name="started_on" type="date" required value="${h?.started_on ?? ""}"></div>
        <div class="field"><label for="hp-end">Last day</label>
          <input id="hp-end" name="ended_on" type="date" value="${h?.ended_on ?? ""}"></div>
      </div>
      <div class="field"><label for="hp-payee">Payee in the register</label>
        <select id="hp-payee" name="payee_id">
          <option value="">None</option>
          ${opts.payees.map((p) => html`<option value="${p.id}" ${sel(h?.payee_id === p.id)}>${p.name}</option>`)}
        </select>
        <p class="field-hint">Payments to this payee can then be brought in as pay handed over, without typing them again.</p></div>
      <div class="field"><label for="hp-note">Note</label>
        <input id="hp-note" name="note" value="${h?.note ?? ""}" placeholder="Optional: leave agreed, phone"></div>
      <button class="button-primary" type="submit">${opts.submit}</button>
    </form>
  `;
}

function balanceWords(b: HelperBalance, name: string): SafeHtml {
  if (b.balance === 0) return html`All square.`;
  return b.balance > 0
    ? html`You owe ${name} <strong>${formatPaise(b.balance)}</strong>.`
    : html`${name} owes you <strong>${formatPaise(-b.balance as Paise)}</strong>.`;
}

export function renderHelpers(opts: {
  helpers: { helper: Helper; balance: HelperBalance }[];
  members: Named[];
  payees: Named[];
}): SafeHtml {
  return html`
    ${backLink()}
    <h1>Domestic help</h1>
    <p class="muted">Pay as it falls due, what has been handed over, advances and what has been kept back from pay, bonuses and leave.</p>
    ${opts.helpers.length === 0
      ? html`<div class="card empty-state"><p>Nobody recorded yet.</p></div>`
      : html`<section class="card">${opts.helpers.map(({ helper, balance }) => html`
          <div class="row-between" style="padding:.6rem 0;border-top:1px solid var(--border)">
            <div>
              <a href="/ledgers/help/${helper.id}"><strong>${helper.name}</strong></a>
              ${when(helper.role, () => html` <span class="faint">${helper.role}</span>`)}${privateChip(helper.visibility)}
              ${when(helper.ended_on, () => html` <span class="chip">left ${formatDate(helper.ended_on!)}</span>`)}
              <div class="faint">${balance.currentRate !== null ? `${formatPaise(balance.currentRate)} a month` : "No pay set"}
                ${when(balance.advanceOutstanding > 0, () => html` · advance out ${formatPaise(balance.advanceOutstanding)}`)}</div>
            </div>
            <div style="text-align:right">${balanceWords(balance, helper.name)}</div>
          </div>`)}
        </section>`}
    <section class="card no-print">
      <h2>Add someone</h2>
      ${helperForm({ action: "/ledgers/help/new", members: opts.members, payees: opts.payees, submit: "Add", firstPay: true })}
    </section>
  `;
}

export function renderHelper(opts: {
  helper: Helper;
  balance: HelperBalance;
  entries: HelperEntry[];
  /** PRIV-60 · Entries the viewer sees that are private to her. */
  privateIds?: Set<string>;
  /** PRIV-60 · Entries private to somebody else, left out here. */
  notShown?: number;
  due: PayDue[];
  unlinked: { id: string; date: IsoDate; amount: Paise; account: string }[];
  members: Named[];
  payees: Named[];
  today: IsoDate;
}): SafeHtml {
  const h = opts.helper;
  const b = opts.balance;
  // Pay due and entries, newest first, in one list.
  const lines = [
    // ENGINE-P5 (td 06-12) · A part month says the days it pays for.
    ...opts.due.map((d) => ({
      date: d.date, what: d.days ? `Pay due, ${d.days.worked} of ${d.days.of} days` : "Pay due",
      amount: d.amount, id: null as string | null, note: null as string | null,
    })),
    ...opts.entries.map((e) => ({
      date: e.date, what: ENTRY_LABELS[e.kind], amount: e.amount, id: e.id as string | null,
      note: opts.privateIds?.has(e.id) ? [e.note, "private to you: it came from a private account"].filter(Boolean).join(" · ") : e.note,
    })),
  ].sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0));
  return html`
    <p class="no-print"><a href="/ledgers/help">Domestic help</a></p>
    <h1>${h.name}${when(h.role, () => html` <span class="faint">${h.role}</span>`)}${privateChip(h.visibility)}</h1>
    <section class="card">
      <p style="font-size:1.1rem">${balanceWords(b, h.name)}</p>
      <div class="grid-2 faint">
        <div>Pay due so far ${formatPaise(b.payDue)}<br>Bonuses ${formatPaise(b.bonus)}<br>Leave deducted ${formatPaise(b.deductions)}</div>
        <div>Handed over ${formatPaise(b.paid)}<br>Advances ${formatPaise(b.advances)}, kept back ${formatPaise(b.recovered)}<br>
          <strong>Advance still out ${formatPaise(b.advanceOutstanding)}</strong></div>
      </div>
      ${when((opts.notShown ?? 0) > 0, () => html`<p class="faint">Some pay was handed over from a member's private account. It is private to that member, so it is not shown or counted here.</p>`)}
    </section>

    <section class="card no-print">
      <h2>Record</h2>
      <form method="post" action="/ledgers/help/${h.id}/entry" class="grid-2">
        <div class="field"><label for="he-kind">What</label>
          <select id="he-kind" name="kind">${ENTRY_KINDS.map((k) => html`<option value="${k}" ${raw(k === "paid" ? "selected" : "")}>${ENTRY_LABELS[k]}</option>`)}</select>
          <p class="field-hint">When pay is handed over less an advance, record both: what was handed over, and what was kept back. A raise is a new monthly pay from its date.</p></div>
        <div class="field"><label for="he-amount">Amount (₹)</label>
          <input id="he-amount" name="amount" inputmode="decimal" required></div>
        <div class="field"><label for="he-date">On</label>
          <input id="he-date" name="date" type="date" value="${opts.today}"></div>
        <div class="field"><label for="he-note">Note</label>
          <input id="he-note" name="note" placeholder="Optional: Diwali, 3 days' leave"></div>
        <div><button class="button-primary" type="submit">Save</button></div>
      </form>
    </section>

    ${when(opts.unlinked.length > 0, () => html`
      <section class="card no-print">
        <h2>Payments in the register</h2>
        <p class="faint">Payments to this payee not yet in ${h.name}'s ledger.</p>
        ${opts.unlinked.map((t) => html`
          <form method="post" action="/ledgers/help/${h.id}/bring-in" class="row-between" style="padding:.4rem 0;border-top:1px solid var(--border)">
            <span>${formatDate(t.date)} · ${formatPaise(t.amount)} <span class="faint">from ${t.account}</span></span>
            <input type="hidden" name="transaction_id" value="${t.id}">
            <button class="button-small" type="submit">Bring in as pay</button>
          </form>`)}
      </section>
    `)}

    <section class="card">
      <h2>Ledger</h2>
      ${lines.length === 0 ? html`<p class="faint">Nothing yet.</p>` : html`
        <div class="table-scroll">
          <table>
          <thead><tr><th>Date</th><th>What</th><th class="num">Amount</th><th class="no-print"></th></tr></thead>
          <tbody>${lines.map((l) => html`
            <tr><td>${formatDate(l.date)}</td><td>${l.what}${when(l.note, () => html` <span class="faint">${l.note}</span>`)}</td>
              <td class="num">${formatPaise(l.amount)}</td>
              <td class="no-print">${l.id ? html`<form method="post" action="/ledgers/help/${h.id}/entry/${l.id}/delete">
                <button class="button-small button-quiet" type="submit">Remove</button></form>` : ""}</td></tr>`)}
          </tbody>
        </table></div>`}
    </section>

    <section class="card no-print">
      <h2>Details</h2>
      ${helperForm({ action: `/ledgers/help/${h.id}/edit`, helper: h, members: opts.members, payees: opts.payees, submit: "Save changes", firstPay: false })}
      <form method="post" action="/ledgers/help/${h.id}/delete" style="margin-top:1rem">
        <button class="button-danger button-small" type="submit">Delete — recorded by mistake</button>
      </form>
    </section>
  `;
}

// ---------------------------------------------------------------------------
// Gifts
// ---------------------------------------------------------------------------

function giftForm(opts: { action: string; gift?: Gift; members: Named[]; submit: string }): SafeHtml {
  const g = opts.gift;
  const sel = (on: boolean) => raw(on ? "selected" : "");
  return html`
    <form method="post" action="${opts.action}">
      ${renderHolderFields(opts.members, { holder: g?.holder_member_id, visibility: g?.visibility })}
      <div class="grid-2">
        <div class="field"><label for="gf-dir">Given or received</label>
          <select id="gf-dir" name="direction">
            <option value="received" ${sel(g?.direction !== "given")}>Received</option>
            <option value="given" ${sel(g?.direction === "given")}>Given</option>
          </select></div>
        <div class="field"><label for="gf-date">Date of the function</label>
          <input id="gf-date" name="date" type="date" required value="${g?.date ?? ""}"></div>
      </div>
      <div class="grid-2">
        <div class="field"><label for="gf-person">Person</label>
          <input id="gf-person" name="person" required value="${g?.person ?? ""}" placeholder="Suresh uncle"></div>
        <div class="field"><label for="gf-family">Family</label>
          <input id="gf-family" name="family" value="${g?.family ?? ""}" placeholder="Menon family, Thrissur">
          <p class="field-hint">Gifts are summed by family, so the next invitation from anyone in it finds them.</p></div>
      </div>
      <div class="field"><label for="gf-occasion">Occasion</label>
        <input id="gf-occasion" name="occasion" value="${g?.occasion ?? ""}" placeholder="Anu's wedding, housewarming"></div>
      <div class="grid-2">
        <div class="field"><label for="gf-amount">Amount (₹)</label>
          <input id="gf-amount" name="amount" inputmode="decimal" value="${rupeesValue(g?.amount)}" placeholder="1,001"></div>
        <div class="field"><label for="gf-item">Or the item</label>
          <input id="gf-item" name="item" value="${g?.item ?? ""}" placeholder="Gold coin 2 g, silver lamp"></div>
      </div>
      <div class="field"><label for="gf-note">Note</label>
        <input id="gf-note" name="note" value="${g?.note ?? ""}" placeholder="Optional"></div>
      ${when(g?.transaction_id, () => html`<p class="faint">Linked to <a href="/transaction/${g!.transaction_id}">its transaction</a>.</p>
        <input type="hidden" name="transaction_id" value="${g!.transaction_id}">`)}
      <button class="button-primary" type="submit">${opts.submit}</button>
    </form>
  `;
}

export function renderGifts(opts: {
  gifts: Gift[];
  parties: GiftParty[];
  members: Named[];
  search: string;
}): SafeHtml {
  const what = (amount: Paise, items: string[]) =>
    [amount ? formatPaise(amount) : null, ...items].filter(Boolean).join(", ") || "—";
  return html`
    ${backLink()}
    <h1>Gift register</h1>
    <p class="muted">Gifts given and received at weddings and functions, summed by family so a return gift can be matched.</p>
    <form method="get" action="/ledgers/gifts" class="row no-print" style="gap:.5rem;margin-bottom:1rem">
      <label class="sr-only" for="gf-search">Find a person, family or occasion</label>
      <input id="gf-search" name="q" value="${opts.search}" placeholder="Find a person, family or occasion">
      <button type="submit">Find</button>
    </form>
    ${opts.parties.length === 0
      ? html`<div class="card empty-state"><p>${opts.search ? "Nothing matches." : "No gifts recorded yet."}</p></div>`
      : html`
        <section class="card">
          <h2>By family</h2>
          <div class="table-scroll">
          <table>
            <thead><tr><th>Family or person</th><th>Received</th><th>Given</th><th>Last</th></tr></thead>
            <tbody>${opts.parties.map((p) => {
              const last = [p.lastGiven, p.lastReceived].filter((g): g is Gift => g !== null)
                .sort((a, b) => (a.date < b.date ? 1 : -1))[0]!;
              return html`<tr>
                <td><strong>${p.name}</strong>${when(p.people.length > 1 || p.people[0] !== p.name, () => html`<br><span class="faint">${p.people.join(", ")}</span>`)}</td>
                <td>${what(p.received, p.receivedItems)}</td>
                <td>${what(p.given, p.givenItems)}</td>
                <td>${last.direction === "given" ? "Gave" : "Received"} ${formatDate(last.date)}${when(last.occasion, () => html`<br><span class="faint">${last.occasion}</span>`)}</td>
              </tr>`;
            })}</tbody>
          </table></div>
        </section>
        <section class="card">
          <h2>Every gift</h2>
          <div class="table-scroll">
          <table>
            <thead><tr><th>Date</th><th>Who</th><th>Occasion</th><th>Gift</th></tr></thead>
            <tbody>${opts.gifts.map((g) => html`<tr>
              <td>${formatDate(g.date)}</td>
              <td><a href="/ledgers/gifts/${g.id}">${g.direction === "given" ? "To" : "From"} ${g.person}</a>${privateChip(g.visibility)}</td>
              <td>${g.occasion ?? ""}</td>
              <td>${[g.amount !== null ? formatPaise(g.amount) : null, g.item].filter(Boolean).join(", ")}</td>
            </tr>`)}</tbody>
          </table></div>
        </section>`}
    <section class="card no-print">
      <h2>Record a gift</h2>
      ${giftForm({ action: "/ledgers/gifts/new", members: opts.members, submit: "Add the gift" })}
      <p class="field-hint">A cash gift that came or went through a bank account can be linked from the transaction's own page.</p>
    </section>
  `;
}

export function renderGift(opts: { gift: Gift; members: Named[] }): SafeHtml {
  const g = opts.gift;
  return html`
    <p class="no-print"><a href="/ledgers/gifts">Gift register</a></p>
    <h1>${g.direction === "given" ? `To ${g.person}` : `From ${g.person}`}${privateChip(g.visibility)}</h1>
    <section class="card">
      ${giftForm({ action: `/ledgers/gifts/${g.id}/edit`, gift: g, members: opts.members, submit: "Save changes" })}
      <form method="post" action="/ledgers/gifts/${g.id}/delete" style="margin-top:1rem" class="no-print">
        <button class="button-danger button-small" type="submit">Delete</button>
      </form>
    </section>
  `;
}

/** The transaction page's "This was a gift" form: a cash gift linked to its money. */
export function renderGiftFromTransaction(opts: { transactionId: string; amount: Paise; date: IsoDate }): SafeHtml {
  const given = opts.amount < 0;
  return html`
    <details class="card no-print">
      <summary>Record this as a gift ${given ? "given" : "received"}</summary>
      <form method="post" action="/ledgers/gifts/new">
        <input type="hidden" name="transaction_id" value="${opts.transactionId}">
        <input type="hidden" name="direction" value="${given ? "given" : "received"}">
        <input type="hidden" name="date" value="${opts.date}">
        <input type="hidden" name="amount" value="${(Math.abs(opts.amount) / 100).toFixed(2)}">
        <div class="grid-2">
          <div class="field"><label for="tg-person">Person</label><input id="tg-person" name="person" required></div>
          <div class="field"><label for="tg-family">Family</label><input id="tg-family" name="family"></div>
        </div>
        <div class="field"><label for="tg-occasion">Occasion</label><input id="tg-occasion" name="occasion"></div>
        <button type="submit">Add to the gift register</button>
      </form>
    </details>
  `;
}
