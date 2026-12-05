/**
 * F2.3 / R6 · The cards, in the order they fall due.
 *
 * This household carries seven credit cards, each on its own billing cycle, and
 * the question they ask most often has no screen: *which card do I pay next, how
 * much, and is the money already set aside?* Accounts groups by kind and sorts
 * by name, which answers none of that; the loan pages answer it for loans and
 * nothing answered it for cards.
 *
 * Everything here is already in the app — the statement, the envelope, the
 * funding shortfall. It had never been put on one page in due-date order.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate, type IsoDate } from "../../core/dates.ts";
import type { InterestFreeNote } from "../../domain/card-shortfall.ts";

export interface CardDue {
  accountId: string;
  name: string;
  last4: string | null;
  /** What the card owes right now, positive when money is owed. */
  owed: Paise;
  /** What the bank owes back when the card has been overpaid; 0 otherwise. */
  credit?: Paise;
  /** What its payment envelope holds. */
  funded: Paise;
  /** UI-14 · Of that, what is really set aside: less the credit overspending in it. */
  setAside?: Paise;
  /** R6 · Of what it owes, how much has nothing behind it. */
  unfunded: Paise;
  /** N7 · Why part of the shortfall has no spending behind it, or null. */
  startingDebtNote?: string | null;
  /** The most recent statement, when one has been recorded. */
  statement: { amount: Paise; date: IsoDate; due: IsoDate; minimum: Paise | null } | null;
  /** UI-9 · With no statement, the next due date by the card's stored due day. */
  dueByDay?: IsoDate | null;
  /** UI-10 · With no statement, what is owed split by the card's billing cycle. */
  byCycle?: {
    billed: Paise; billedDue: IsoDate; lastClose: IsoDate;
    next: Paise; nextCloses: IsoDate; nextDue: IsoDate;
  } | null;
  /** Days until the statement's due date (or, with none, `dueByDay`); negative once it has passed. */
  daysToDue: number | null;
  /** B127 · What has come off the card since the statement was issued. */
  paidSinceStatement: Paise;
  paymentCategoryId: string | null;
  /** CARDS-REG-2 · The interest-free period gone, or about to go; null otherwise. */
  interestFree?: InterestFreeNote | null;
}

/**
 * D8c · What "Pay it off" fills in.
 *
 * The whole balance offered to pay spending the bank has not billed yet. With
 * a statement recorded it is what is left of that statement (never more than
 * the card owes now); with none, or one already settled, the balance.
 */
function payItOffAmount(card: CardDue): Paise {
  if (card.statement) {
    const left = card.statement.amount - card.paidSinceStatement;
    if (left > 0) return Math.min(left, card.owed) as Paise;
  }
  return card.owed;
}

function urgency(card: CardDue): { label: string; chip: string } | null {
  if (card.daysToDue === null) return null;
  /*
   * B127 · Settled first, before anything about dates. A statement that has been
   * paid is not late however long ago it was due, and saying otherwise on the
   * screen whose whole job is "which card is due next" trains people to ignore
   * the one that matters.
   */
  if (card.statement && card.paidSinceStatement >= card.statement.amount) {
    return { label: "Paid", chip: "chip-positive" };
  }
  // WEBUX-7 · One day is a day: "Due in 1 days" and "1 days overdue" were what
  // a card due tomorrow, or paid a day late, read as.
  if (card.daysToDue === -1) return { label: "1 day overdue", chip: "chip-danger" };
  if (card.daysToDue < 0) {
    return { label: `${Math.abs(card.daysToDue)} days overdue`, chip: "chip-danger" };
  }
  if (card.daysToDue === 0) return { label: "Due today", chip: "chip-danger" };
  if (card.daysToDue === 1) return { label: "Due tomorrow", chip: "chip-warning" };
  if (card.daysToDue <= 3) return { label: `Due in ${card.daysToDue} days`, chip: "chip-warning" };
  return { label: `Due in ${card.daysToDue} days`, chip: "" };
}

export function renderCards(opts: { cards: CardDue[]; month: string }): SafeHtml {
  const { cards } = opts;

  if (cards.length === 0) {
    return html`
      <h1>Cards</h1>
      <div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">▤</div>
        <h2>No credit cards yet</h2>
        <p>Add one and its spending will reserve the cash to clear it (R6).</p>
        <p><a class="button button-primary" href="/accounts/new">Add an account</a></p>
      </div>
    `;
  }

  const owed = cards.reduce((sum, c) => sum + c.owed, 0) as Paise;
  const unfunded = cards.reduce((sum, c) => sum + c.unfunded, 0) as Paise;
  // A statement already paid is not due, however recently it fell due (B127).
  const dueSoon = cards.filter((c) =>
    c.daysToDue !== null && c.daysToDue <= 7 && urgency(c)?.label !== "Paid");

  return html`
    <h1>Cards</h1>
    <p class="muted">
      In the order they fall due. Spending on a card reserves the cash to clear
      it, so a card is only a surprise if something was spent without an
      envelope behind it.
    </p>

    <section class="card">
      <div class="row" style="gap:2rem;flex-wrap:wrap">
        <div>
          <div class="faint">Owed across ${cards.length} ${cards.length === 1 ? "card" : "cards"}</div>
          <strong class="amount amount-negative" style="font-size:1.25rem">${formatPaise(owed)}</strong>
        </div>
        <div>
          <div class="faint">Not funded</div>
          <strong class="amount ${unfunded > 0 ? "amount-negative" : ""}" style="font-size:1.25rem">
            ${formatPaise(unfunded)}
          </strong>
        </div>
        <div>
          <div class="faint">Due within a week</div>
          <strong style="font-size:1.25rem">${dueSoon.length}</strong>
        </div>
      </div>
      ${when(unfunded === 0, () => html`
        <p class="faint" style="margin-bottom:0">
          Every rupee on these cards has an envelope behind it. Paying them all
          today would take nothing you had not already set aside.
        </p>
      `)}
    </section>

    ${cards.map((card) => renderCard(card, opts.month))}
  `;
}

function renderCard(card: CardDue, month: string): SafeHtml {
  const state = urgency(card);
  return html`
    <section class="card">
      <div class="row-between" style="gap:1rem;align-items:flex-start">
        <div style="min-width:0">
          <h2 style="margin-bottom:.15rem">
            <a href="/accounts/${card.accountId}">${card.name}</a>
            ${when(card.last4, () => html`<span class="faint">····${card.last4}</span>`)}
          </h2>
          <div class="faint">
            ${card.statement
              ? html`
                  Statement ${formatPaise(card.statement.amount)} on
                  ${formatDate(card.statement.date)}, due ${formatDate(card.statement.due)}${
                    card.statement.minimum !== null
                      ? html` · minimum ${formatPaise(card.statement.minimum)}`
                      : raw("")
                  }
                `
              : card.byCycle && card.byCycle.next > 0
                ? html`
                    No statement recorded yet. By the card's billing cycle,
                    ${card.byCycle.billed > 0
                      ? html`${formatPaise(card.byCycle.billed)}, spent up to ${formatDate(card.byCycle.lastClose)},
                          is due ${formatDate(card.byCycle.billedDue)};`
                      : ""}
                    ${formatPaise(card.byCycle.next)} spent since goes on the statement of
                    ${formatDate(card.byCycle.nextCloses)}, due ${formatDate(card.byCycle.nextDue)}.
                    Enter the statement to confirm what the bank asks for.
                  `
              : card.dueByDay
                ? html`
                    No statement recorded yet — due ${formatDate(card.dueByDay)} by the card's due day.
                    Enter the statement to confirm what the bank asks for.
                  `
                : html`
                    No statement recorded yet — the due date is whatever the bank
                    says until you enter one.
                  `}
          </div>
        </div>
        <div style="text-align:right">
          <!-- An overpaid card read "₹0" in red: nothing owed, shown as debt,
               and the rupees the bank now owes back nowhere. -->
          ${card.owed > 0
            ? html`<div class="amount amount-negative" style="font-size:1.15rem">${formatPaise(card.owed)}</div>`
            : (card.credit ?? 0) > 0
              ? html`<div class="amount amount-positive" style="font-size:1.15rem">${formatPaise(card.credit!)} in credit</div>`
              : html`<div class="amount" style="font-size:1.15rem">${formatPaise(card.owed)}</div>`}
          ${when(state, () => html`<span class="chip ${state!.chip}">${state!.label}</span>`)}
        </div>
      </div>

      <div class="row" style="gap:2rem;flex-wrap:wrap;margin-top:.75rem">
        <div>
          <!-- The payment envelope's balance. Below zero it is not money put by
               at all (a minus figure under that heading read as savings) but
               payments to the card beyond what was set aside for it. UI-11:
               calling the envelope overspent, on a card that owed nothing, read
               as money still owed on it, so it says what happened instead. -->
          ${card.funded < 0
            ? html`
                <div class="faint">Paid beyond what was set aside</div>
                <span class="amount amount-negative">${formatPaise(-card.funded as Paise)}</span>
              `
            : html`
                <div class="faint">Set aside</div>
                <span class="amount">${formatPaise(card.setAside ?? card.funded)}</span>
              `}
        </div>
        ${when(card.unfunded > 0, () => html`
          <div>
            <div class="faint">Not funded</div>
            <span class="amount amount-negative">${formatPaise(card.unfunded)}</span>
          </div>
        `)}
      </div>

      ${when(card.funded < 0, () => html`
        <p class="notice notice-warning" style="margin-top:.75rem">
          Paid ${formatPaise(-card.funded as Paise)} more than was set aside for this card — cover it from another envelope.
          ${when(card.owed <= 0, () => html`The card itself owes nothing.`)}
          ${when(card.paymentCategoryId, () => html`
            <a href="/move?to=${card.paymentCategoryId}&amount=${(-card.funded / 100).toFixed(2)}&month=${month}">Cover it</a>
          `)}
        </p>
      `)}

      ${when(card.unfunded > 0, () => html`
        <p class="notice notice-warning" style="margin-top:.75rem">
          ${formatPaise(card.unfunded)} of this balance has nothing behind it.
          <!-- N7: ...and if the reason is that it came with the card, say so:
               there is no spending to find, and looking for it is how a warning
               becomes wallpaper. -->
          ${when(card.startingDebtNote, () => html`${card.startingDebtNote!}`)}
          ${when(card.paymentCategoryId, () => html`
            <a href="/move?to=${card.paymentCategoryId}&amount=${(card.unfunded / 100).toFixed(2)}&month=${month}">Fund it</a>
          `)}
        </p>
      `)}

      ${when(card.interestFree, () => html`
        <p class="notice ${card.interestFree!.kind === "lost" ? "notice-error" : "notice-warning"}"
           style="margin-top:.75rem" data-interest-free="${card.interestFree!.kind}">
          ${card.interestFree!.text}
        </p>
      `)}

      <div class="row" style="gap:.5rem;margin-top:.75rem;flex-wrap:wrap">
        ${when(card.owed > 0, () => html`
          <a class="button button-small button-primary"
             href="/transfer?to=${card.accountId}&amount=${(payItOffAmount(card) / 100).toFixed(2)}">Pay it off</a>
        `)}
        <a class="button button-small" href="/accounts/${card.accountId}/statement">Record a statement</a>
        <a class="button button-small button-quiet" href="/accounts/${card.accountId}">Register</a>
      </div>
    </section>
  `;
}
