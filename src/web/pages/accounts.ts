/**
 * S2 · Accounts, the account register, and the credit-card panel.
 */

import { renderEpfPanel, renderResidenceTagPanel, type EpfPanelProps } from "./epf-nri-panels.ts";
import type { ResidenceTag } from "../../domain/nri-accounts.ts";
import { offers } from "../offers.ts";
import type { Features } from "../../features.ts";
import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, speakPaise, type Paise } from "../../core/money.ts";
import { formatDate, daysBetween, todayIST, ordinal, type IsoDate } from "../../core/dates.ts";
import { cameWithTheCard } from "../../domain/card-shortfall.ts";
import type { Account, Card, CardStatement, CardCycleChange } from "../../domain/accounts.ts";
import { ACCOUNT_SUBTYPES, SUBTYPE_LABELS, MANAGED_SUBTYPES } from "../../domain/accounts.ts";
import type { AssetEvent } from "../../domain/assets.ts";
import {
  DEPOSIT_KINDS, DEPOSIT_KIND_LABELS, COMPOUNDINGS, COMPOUNDING_LABELS, DEFAULT_COMPOUNDING,
  READS_REGISTER, type DepositTerms,
} from "../../deposits/accrual.ts";
import { quarterOn, ratesKnownNote } from "../../deposits/rate-lookup.ts";
import { SCHEME_LABELS } from "../../deposits/government-rates.ts";
import { DEPOSIT_PAYER_TYPES, DEPOSIT_PAYER_LABELS, type DepositPayerType } from "../../domain/deposits.ts";
import type { AccountKind } from "../../domain/accounts.ts";

/** What each kind means, said once, where the choice is made. */
const KIND_LABELS: Record<AccountKind, string> = {
  budget: "Funds your envelopes — money you budget from",
  credit: "Spending creates a liability",
  tracking: "Tracked only, never funds the budget",
};
import { sparkline } from "../charts.ts";
import type { AccountBalances } from "../../engine/repository.ts";
import type { CardFunding } from "../../engine/engine.ts";
import type { FxPosition } from "../../domain/revalue.ts";
import { formatIn, speakForeign } from "../../core/currency.ts";
import { currencyField, currencyOptions, formatRate, renderForeignValue } from "./currency.ts";

export interface AccountRow {
  account: Account;
  /** H2 · Whose account it is, when the household has said. */
  holderName?: string | null;
  balances: AccountBalances;
  unclearedCount: number;
  lastReconciled: IsoDate | null;
  checkpointBroken: boolean;
  funding?: CardFunding | null;
  dueDate?: IsoDate | null;
  /** S15 · Recent running balance, oldest→newest, for an inline sparkline. */
  balanceSeries?: number[];
  /**
   * For an account whose worth is derived somewhere else — a demat account, a
   * loan, a hand-valued asset — the figure that screen shows, and where to go
   * and see it.
   *
   * Without this the row printed the transaction balance, which for these is
   * usually zero: a loan of ₹18 lakh and a demat account holding ₹60 lakh both
   * read "₹0", beside a button offering to add a transaction that would then
   * appear nowhere.
   */
  derived?: { value: Paise; label: string; href: string } | null;
  /**
   * DEPOSITS · For a deposit with terms, what it is worth today and where that
   * figure came from. Its register balance is not its worth any more.
   */
  deposit?: { value: Paise; source: "hand" | "terms" } | null;
  /** FX · Set on an account in another currency than its budget's. */
  fx?: FxPosition | null;
  /** UI-40 · A foreign asset or deposit: its value in its own currency and in rupees. */
  foreignValue?: { currency: string; native: number; baseCurrency: string; base: number | null } | null;
}

/**
 * 15 · How to name the budget on a row, for the render in progress.
 *
 * Module-level because the row helper is reached through renderSection, which has
 * no business knowing about budgets — and threading it through two signatures to
 * reach one chip is worse than this.
 */
let budgetName: (id: string | null) => string | null = () => null;

export function renderAccountList(
  rows: AccountRow[],
  /**
   * 15 · What each budget is called, so a row can say which one funds it. Empty
   * for a household with one budget, where saying so would be noise.
   */
  budgets: { id: string; name: string; kind: string }[] = [],
): SafeHtml {
  budgetName = (id: string | null): string | null => {
    if (budgets.length < 2 || !id) return null;
    const budget = budgets.find((b) => b.id === id);
    if (!budget) return null;
    // Not a bare name: the holder chip next to this one is also a name, and two
    // chips reading "Ravi" for different reasons is worse than no chip at all.
    return budget.kind === "household" ? "Household budget" : `${budget.name}'s budget`;
  };
  const budget = rows.filter((r) => r.account.kind === "budget");
  const credit = rows.filter((r) => r.account.kind === "credit");
  const tracking = rows.filter((r) => r.account.kind === "tracking");

  const budgetTotal = budget.reduce((sum, r) => sum + r.balances.working, 0);
  const owed = [...credit, ...tracking].reduce(
    (sum, r) => sum + Math.min(0, r.balances.working), 0,
  );

  if (rows.length === 0) {
    return html`
      <div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">▤</div>
        <h2>No accounts yet</h2>
        <p>Add the account your salary lands in first — everything else can follow.</p>
        <p><a class="button button-primary" href="/accounts/new">Add an account</a></p>
      </div>
    `;
  }

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <h1>Accounts</h1>
      <a class="button button-primary" href="/accounts/new">Add an account</a>
    </div>

    ${renderSection("Budget accounts", budget, "These fund your envelopes.")}
    ${renderSection("Credit accounts", credit, "Spending here creates a liability and reserves envelope money.")}
    ${renderSection("Tracking accounts", tracking, "Balances you want to see. These never fund the budget.")}

    <div class="card">
      <div class="row-between">
        <span class="muted">Total in budget accounts</span>
        <strong class="amount">${formatPaise(budgetTotal)}</strong>
      </div>
      <div class="row-between">
        <span class="muted">Total owed</span>
        <strong class="amount amount-negative">${formatPaise(owed)}</strong>
      </div>
    </div>
  `;
}

function renderSection(title: string, rows: AccountRow[], blurb: string): SafeHtml {
  if (rows.length === 0) return raw("");
  return html`
    <section class="card">
      <h2>${title}</h2>
      <p class="faint" style="margin-top:-.25rem">${blurb}</p>
      ${rows.map(renderAccountRow)}
    </section>
  `;
}

function renderAccountRow(row: AccountRow): SafeHtml {
  const { account, balances } = row;
  return html`
    <div class="row-between" style="padding:.6rem 0;border-top:1px solid var(--border)">
      <div>
        <a href="/accounts/${account.id}" style="font-weight:600">
          ${account.nickname || account.name}
        </a>
        ${when(account.last4, () => html`<span class="faint"> ····${account.last4}</span>`)}
        <div style="margin-top:.25rem;display:flex;gap:.4rem;flex-wrap:wrap">
          <span class="chip">${SUBTYPE_LABELS[account.subtype] ?? account.subtype}</span>
          ${when(row.holderName, () => html`<span class="chip">${row.holderName}</span>`)}
          <!--
            15 · Which budget funds it is the fact that changes the figures, so a
            list of accounts has to show it once there is more than one budget.
            Private says what it says: nobody else sees this row at all.
          -->
          ${when(budgetName(row.account.budget_id), () => html`
            <span class="chip">${budgetName(row.account.budget_id)}</span>
          `)}
          ${when(row.account.visibility === "private", () => html`
            <span class="chip">private</span>
          `)}
          <!-- Reconciling means comparing against a statement. There is no
               statement for gold, a flat, or a loan's schedule. -->
          ${when(!row.derived, () => renderStateChip(row))}
          ${when(row.deposit, () => html`
            <span class="chip">${row.deposit!.source === "terms" ? "computed from terms" : "valued by hand"}</span>
          `)}
          ${when(row.funding && row.funding.unfunded > 0, () => html`
            <span class="chip chip-warning">
              ${formatPaise(row.funding!.unfunded)} unfunded
            </span>
          `)}
        </div>
      </div>
      <div style="text-align:right;display:flex;align-items:center;gap:.6rem">
        ${when((row.balanceSeries?.length ?? 0) >= 2, () => sparkline({
          points: row.balanceSeries!,
          title: `${account.nickname || account.name} recent balance`,
          color: balances.working < 0 ? "var(--danger)" : "var(--accent)",
        }))}
        <div>
          <!--
            An account whose worth is derived elsewhere shows that figure, not
            its transaction balance. The balance on a loan or a demat account
            is usually zero, so the row read "₹0" for eighteen lakh of debt.
          -->
          ${row.fx ? renderFxFigure(row.fx) : row.foreignValue ? renderForeignValue(row.foreignValue) : html`
          <strong class="amount ${(row.derived?.value ?? row.deposit?.value ?? balances.working) < 0 ? "amount-negative" : ""}">
            <span aria-hidden="true">${formatPaise(row.derived?.value ?? row.deposit?.value ?? balances.working)}</span>
            <span class="sr-only">${speakPaise(row.derived?.value ?? row.deposit?.value ?? balances.working)}</span>
          </strong>
          ${when(balances.uncleared !== 0, () => html`
            <div class="faint">${formatPaise(balances.uncleared)} uncleared</div>
          `)}`}
        </div>
      </div>
    </div>
  `;
}

/**
 * FX · A foreign account's figure: the bank's, in its own currency, and under
 * it what the budget holds for it. The budget's figure is what the totals and
 * Ready to Assign add up, so it is never left out.
 */
function renderFxFigure(fx: FxPosition): SafeHtml {
  return html`
    <strong class="amount ${fx.native < 0 ? "amount-negative" : ""}">
      <span aria-hidden="true">${formatIn(fx.native, fx.currency)}</span>
      <span class="sr-only">${speakForeign(fx.native, fx.currency)}</span>
    </strong>
    <div class="faint">${formatIn(fx.book, fx.ledgerCurrency)} in the budget</div>`;
}

function renderStateChip(row: AccountRow): SafeHtml {
  // R7.c: a broken checkpoint says so until the account is reconciled again.
  if (row.checkpointBroken) {
    return html`<span class="chip chip-danger">
      reconciled ${row.lastReconciled ? formatDate(row.lastReconciled) : ""} — changed since
    </span>`;
  }
  if (row.lastReconciled) {
    const days = daysBetween(row.lastReconciled, todayIST());
    return html`<span class="chip chip-positive">
      reconciled ${days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"} ago`}
    </span>`;
  }
  if (row.unclearedCount > 0) {
    return html`<span class="chip">${row.unclearedCount} uncleared</span>`;
  }
  return html`<span class="chip">never reconciled</span>`;
}

// ---------------------------------------------------------------------------
// S2a · Register, and S2b · the credit card panel
// ---------------------------------------------------------------------------

export interface RegisterRow {
  id: string;
  date: IsoDate;
  payee: string | null;
  category: string | null;
  memo: string | null;
  tags: string[];
  amount: Paise;
  cleared: boolean;
  isTransfer: boolean;
  /** UI-10 · What the category cell says for a transfer: "Card payment" or "Transfer". */
  transferLabel?: string | null;
  /** UI-2 · The envelopes are on the split lines, not the row. */
  isSplit?: boolean;
  /**
   * UI-2 · Whether Review would ask for a category for this row. Only these
   * get the warning chip; the rest of the rows without one need none.
   */
  needsCategory?: boolean;
  cardLabel: string | null;
  ownerName: string | null;
  runningBalance: Paise;
  /** FX · On a foreign account: the budget's figure for this row, and its rate. */
  ledger?: { amount: Paise; currency: string; rate: number | null } | null;
  /**
   * R6 · Which statement cycle this charge falls in, derived from the card's
   * statement day. Null for anything that is not on a card with one set.
   *
   * Statement cycles are not calendar months, which is exactly why the register
   * needs to say so: "what is on this cycle so far" is otherwise a question you
   * answer by counting rows against a paper statement.
   */
  statementPeriod: string | null;
}

export function renderAccountDetail(opts: {
  account: Account;
  /** IMP-18 · A card account's longer digits on file, masked: how many, and the last two. */
  cardNumberOnFile?: { count: number; tail: string } | null;
  /** H2 · Who this account could belong to. Empty for a one-person household. */
  members?: { id: string; name: string }[];
  /** PRIV-64 · With two or more full members: who may hold a deposit, and who is adding it. */
  depositHolder?: DepositHolderChoice | null;
  /** 15 · The budgets this account could live in. */
  budgets?: { id: string; name: string; kind: string }[];
  balances: AccountBalances;
  rows: RegisterRow[];
  cards: Card[];
  funding: CardFunding | null;
  paymentCategoryName: string | null;
  /** N7 · Where "fund the shortfall" should put the money. */
  paymentCategoryId?: string | null;
  lastStatement: { amount: Paise; date: IsoDate; due: IsoDate } | null;
  /** UI-9 · With no statement, the next due date by the card's due day. */
  dueByDay?: IsoDate | null;
  /** CARDS-REG-1 · The card's billing-cycle changes, oldest first. */
  cycleChanges?: CardCycleChange[];
  lastReconciled: IsoDate | null;
  checkpointBroken: boolean;
  /** See AccountRow.derived — the figure this account is actually worth. */
  derived?: { value: Paise; label: string; href: string } | null;
  /** PLAN-1 · Omitted is everything on. */
  features?: Features;
  /**
   * For a hand-valued asset, every valuation it has had.
   *
   * This account has no transactions and never will — its worth is stated, not
   * counted — so the register below would be permanently empty. R23.2 has been
   * writing a dated series with a note on each entry all along; this is where
   * somebody can finally read it, on the screen they reached from Accounts.
   */
  assetEvents?: AssetEvent[] | null;
  /**
   * DEPOSITS · For an account that can carry deposit terms: the terms, if
   * set, what they make it worth, and the figure that stands — which is a hand
   * valuation instead when one is dated on or after the basis date.
   */
  deposit?: {
    terms: DepositTerms | null;
    description: string | null;
    computed: Paise | null;
    basisDate: IsoDate | null;
    maturity: { date: IsoDate; amount: Paise } | null;
    standing: { value: Paise; asOf: IsoDate; source: "hand" | "terms" } | null;
    today: IsoDate;
    /** RATES-1 · Assumed government rates and a stale rate table, as sentences. */
    rateNotes: string[];
    /** FORM121-1 · This tax year's interest and likely TDS, shown to the deposit's holder only. */
    tds?: {
      fy: number; payer: string; payerInterest: Paise; crosses: boolean; threshold: Paise;
      interest: Paise; tds: Paise; form121: boolean; form121Applies: boolean; nro?: boolean; company?: boolean;
    } | null;
  } | null;
  /**
   * FX · On a foreign account: the balances in its own currency (`balances`
   * are then the bank's), and its position against the budget's figure.
   */
  fx?: FxPosition | null;
  /**
   * UI-90 · A tracking account kept in another currency and worth its register:
   * the balance in that currency and in rupees. Its balances and register rows
   * are in that currency, and are written in it.
   */
  registerValue?: { currency: string; native: number; baseCurrency: string; base: number | null } | null;
  /**
   * FX2 · With multi-currency on: the account's currency and why it can no
   * longer change (null while it is empty and still can). Omitted with the
   * module off, and nothing is shown.
   */
  currencyLock?: { currency: string; lock: string | null } | null;
  /** EPF-2 · An EPF's member IDs and PF-interest settings. */
  epf?: EpfPanelProps | null;
  /** NRI-1 · A bank account or deposit's NRE / NRO / FCNR tag; omitted where it cannot have one. */
  residenceTag?: { tag: ResidenceTag | null } | null;
}): SafeHtml {
  const { account, balances, rows, cards, funding } = opts;
  const ownCurrency = opts.fx?.currency ?? opts.registerValue?.currency ?? null;
  const money = (v: Paise): string => ownCurrency ? formatIn(v, ownCurrency) : formatPaise(v);

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <div>
        <h1 style="margin-bottom:.15rem">${account.nickname || account.name}</h1>
        <p class="faint" style="margin:0">
          ${SUBTYPE_LABELS[account.subtype] ?? account.subtype}
          ${when(account.last4, () => html` · ····${account.last4}`)}
        </p>
      </div>
      <div class="row">
        <!--
          The edit form was reachable only by noticing a collapsed line at the
          bottom of the page labelled "Rename or close" — which stopped being what
          it does once it held whose money this is, whether it is private, and the
          card's statement and due days. So it gets a control where the other
          account actions are.
        -->
        <a class="button" href="#edit">Edit</a>
        ${opts.derived
          ? html`
              ${when(offers(opts.features, opts.derived.href), () => html`
                <a class="button button-primary" href="${opts.derived!.href}">
                  ${opts.derived!.label}
                </a>
              `)}
            `
          : html`
              <a class="button" href="/accounts/${account.id}/reconcile">Reconcile</a>
              <a class="button button-primary" href="/add?account=${account.id}">Add transaction</a>
            `}
      </div>
    </div>

    ${when(opts.checkpointBroken, () => html`
      <p class="notice notice-warning">
        Something dated on or before the last reconciliation has changed since, so that
        checkpoint no longer holds. Reconcile again to re-assert the balance.
      </p>
    `)}

    ${when(account.closed_at, () => html`
      <p class="notice notice-info">
        This account is closed. Its history and balances are kept, and it no
        longer appears when you add a transaction.
      </p>
    `)}

    <div class="card">
      <div class="row" style="gap:2rem;flex-wrap:wrap">
        ${balanceFigure("Cleared", balances.cleared, money)}
        ${balanceFigure("Uncleared", balances.uncleared, money)}
        ${balanceFigure("Working", balances.working, money)}
      </div>
      ${when(opts.registerValue, () => html`
        <p class="faint" style="margin:.6rem 0 0" data-testid="register-value">
          Kept in ${opts.registerValue!.currency}. ${opts.registerValue!.base === null
            ? html`No ${opts.registerValue!.currency} to ${opts.registerValue!.baseCurrency} rate is stored for it.`
            : html`Net worth counts it as ${formatIn(opts.registerValue!.base, opts.registerValue!.baseCurrency)}, at today's rate.`}
        </p>
      `)}
    </div>
    ${when(opts.fx, () => renderFxPanel(account.id, opts.fx!, account.nickname || account.name, offers(opts.features, `/accounts/${account.id}/revalue`)))}

    <!--
      B70 · F2.7 has said an account is "closeable without deletion" from the
      start, and closeAccount, reopenAccount and updateAccount were all written.
      None of them had a route, so in practice an account could be created and
      never renamed or closed — and over a decade every account the household
      has ever held stays in every dropdown for good.
    -->
    <details class="card" id="edit">
      <summary class="linkish">Edit this account</summary>

      <form method="post" action="/accounts/${account.id}/edit" style="margin-top:.75rem">
        <div class="grid-2">
          <div class="field">
            <label for="acc-name">Name</label>
            <input id="acc-name" name="name" value="${account.name}" required>
          </div>
          <div class="field">
            <label for="acc-nickname">What you call it (optional)</label>
            <input id="acc-nickname" name="nickname" value="${account.nickname ?? ""}">
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="acc-institution">Institution</label>
            <input id="acc-institution" name="institution" value="${account.institution ?? ""}">
          </div>
          ${account.kind === "credit"
            ? html`
                <div class="field">
                  <label for="acc-last4">The card number's last digits</label>
                  <input id="acc-last4" name="last4" inputmode="numeric" maxlength="11"
                         autocomplete="off" value="${account.last4 ?? ""}">
                  <p class="field-hint">
                    Four to eight. The last four match bank SMS to this card; a
                    statement locked with more of the number (HSBC uses six)
                    opens with the rest.
                    ${when(opts.cardNumberOnFile, () => html`
                      ${opts.cardNumberOnFile!.count} digits on file, ending
                      ••${opts.cardNumberOnFile!.tail} — leave the four as they
                      are to keep them.
                    `)}
                  </p>
                </div>
              `
            : html`
                <div class="field">
                  <label for="acc-last4">Last four digits</label>
                  <input id="acc-last4" name="last4" inputmode="numeric" maxlength="4"
                         value="${account.last4 ?? ""}">
                  <p class="field-hint">Used to match bank SMS and statements to this account.</p>
                </div>
              `}
        </div>
        ${when(account.kind === "credit", () => html`
          <!--
            The statement and due days were settable at creation and nowhere
            afterwards, so a card whose cycle moved could never be corrected
            without deleting the account.
          -->
          <div class="grid-2">
            ${dayOfMonthField("acc-statement-day", "statement_day", "Statement day", account.statement_day, {
              hint: "Tags each charge with the cycle it bills in, on the register below. A cycle runs from the day after one statement to the next. Changing it here re-reads every past cycle; if the bank moved the cycle, use Billing cycle on the card instead.",
              shortMonth: true,
            })}
            ${dayOfMonthField("acc-due-day", "due_day", "Payment due day", account.due_day, {
              shortMonth: true,
              hint: "Used to project the payment on the cashflow calendar. In a month that is too short, it falls on the last day.",
            })}
          </div>
        `)}
        ${when((opts.budgets ?? []).length > 1 && account.kind !== "tracking", () => html`
          <div class="field">
            <label for="acc-budget">Which budget this account funds</label>
            <select id="acc-budget" name="budget_id">
              ${(opts.budgets ?? []).map(
                (b) => html`
                  <option value="${b.id}" ${raw(account.budget_id === b.id ? "selected" : "")}>
                    ${b.kind === "household" ? "The household budget" : `${b.name}'s budget`}
                  </option>
                `,
              )}
            </select>
            <p class="field-hint">
              <strong>This is the one that changes the figures.</strong> The balance
              counts toward that budget's Ready to Assign, and spending from the
              account lands in that budget's envelopes.
            </p>
          </div>
          <!--
            An account could be moved into a personal budget here and then never
            made private, because the only visibility control was on the create
            form — so the one thing a member moved it for was unreachable.
          -->
          <div class="field">
            <label for="acc-visibility">Who can see it</label>
            <select id="acc-visibility" name="visibility">
              <option value="household"
                      ${raw(account.visibility === "private" ? "" : "selected")}>
                Shared with the household
              </option>
              <option value="private"
                      ${raw(account.visibility === "private" ? "selected" : "")}>
                Private to me
              </option>
            </select>
            <p class="field-hint">
              Private means nobody else sees the account or its balance, and it
              needs the account to be in your own budget rather than the
              household's.
            </p>
          </div>
        `)}
        ${when((opts.members ?? []).length > 1, () => html`<div class="grid-2">
          <div class="field">
            <label for="acc-holder">Whose name is on it</label>
            <select id="acc-holder" name="holder_member_id">
              <option value="">The household's, jointly</option>
              ${(opts.members ?? []).map(
                (m) => html`
                  <option value="${m.id}" ${raw(account.holder_member_id === m.id ? "selected" : "")}>
                    ${m.name}
                  </option>
                `,
              )}
            </select>
            <p class="field-hint">
              A label, used to say whose it is and to match bank alerts to the right
              person. It changes no figure — which budget the money belongs to is
              the setting above.
            </p>
          </div>
        </div>`)}
        <button type="submit">Save</button>
      </form>

      <form method="post" action="/accounts/${account.id}/${account.closed_at ? "reopen" : "close"}"
            style="margin-top:1rem;border-top:1px solid var(--border);padding-top:1rem">
        ${account.closed_at
          ? html`<button class="button-small" type="submit">Reopen this account</button>`
          : html`
              <p class="faint" style="margin-top:0">
                Closing keeps every transaction and every balance. It only takes
                the account out of the lists you pick from.
              </p>
              <button class="button-small button-danger" type="submit">Close this account</button>
            `}
      </form>
    </details>
    ${when(opts.currencyLock, () => renderAccountCurrency(account.id, opts.currencyLock!))}

    ${when(opts.deposit, () => renderDepositPanel(account, opts.deposit!, opts.depositHolder))}
    ${when(opts.epf, () => renderEpfPanel(opts.epf!))}
    ${when(opts.residenceTag, () => renderResidenceTagPanel(account.id, opts.residenceTag!.tag))}
    ${when(account.kind === "credit", () => renderCardPanel(opts))}
    ${when(cards.length > 1, () => renderCardBreakdown(cards, account.id))}

    ${opts.assetEvents
      ? html`
          <section class="card">
            <h2>History</h2>
            <p class="faint" style="margin-top:-.25rem">
              This is valued by hand rather than counted from transactions, so
              what it holds is a series of valuations. Nothing is overwritten — a
              correction is another entry, so what you thought it was worth in
              March is still there in December.
            </p>
            ${opts.assetEvents.length === 0
              ? html`<p class="faint">Nothing recorded yet.</p>`
              : html`
                  <div class="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">As of</th>
                          <th scope="col">What happened</th>
                          <th scope="col" class="num">Change</th>
                          <th scope="col" class="num">Worth</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${[...opts.assetEvents].reverse().map((e) => html`
                          <tr>
                            <td>${formatDate(e.asOf)}</td>
                            <td>
                              ${e.note ?? html`<span class="faint">Valued</span>`}
                              ${e.recordedBy
                                ? html`<br><span class="faint">recorded by ${e.recordedBy}</span>`
                                : html``}
                            </td>
                            <td class="num ${e.change < 0 ? "amount-negative" : ""}">
                              ${e.change === 0
                                ? html`<span class="faint">—</span>`
                                : html`${e.change > 0 ? "+" : ""}${formatPaise(e.change)}`}
                            </td>
                            <td class="num">${formatPaise(e.value)}</td>
                          </tr>
                        `)}
                      </tbody>
                    </table>
                  </div>
                  <p class="field-hint">
                    The money that moved alongside these — what you paid, what you
                    were paid — is on the account it moved through. This one has
                    no balance of its own; it has a worth.
                  </p>
                `}
          </section>
        `
      : html`
    <section class="card">
      <h2>Transactions</h2>
      ${rows.length === 0
        ? html`<p class="faint">Nothing recorded in this account yet.</p>`
        : html`
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Payee</th>
                    <th scope="col">Category</th>
                    <!-- H2 · Who spent it. The register is the screen a household
                         actually reads, and on a joint account this is the column
                         that answers the question being asked. -->
                    <th scope="col">Who</th>
                    ${when(rows.some((r) => r.statementPeriod), () => html`
                      <th scope="col">Statement</th>
                    `)}
                    <th scope="col" class="num">Amount</th>
                    <th scope="col" class="num">Balance</th>
                    <th scope="col">Cleared</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map(
                    (r) => html`
                      <tr class="${r.cleared ? "" : "row-uncleared"}">
                        <td>${formatDate(r.date)}</td>
                        <td>
                          <a href="/transaction/${r.id}">${r.payee ?? (r.isTransfer ? "Transfer" : "—")}</a>
                          ${when(r.cardLabel, () => html`<div class="faint">${r.cardLabel}</div>`)}
                          ${when(r.memo, () => html`<div class="faint">${r.memo}</div>`)}
                        </td>
                        <td>
                          ${r.category
                            ?? (r.isSplit
                              ? html`<a class="faint" href="/transaction/${r.id}">Split</a>`
                              : r.needsCategory === false
                                ? html`<span class="faint">${r.transferLabel ?? "—"}</span>`
                                : html`<span class="chip chip-warning">Uncategorised</span>`)}
                          ${r.tags.map((t) => html`<span class="chip">#${t}</span>`)}
                        </td>
                        <td class="faint">${r.ownerName ?? "—"}</td>
                        ${when(rows.some((x) => x.statementPeriod), () => html`
                          <td class="faint">${r.statementPeriod ?? "—"}</td>
                        `)}
                        <td class="num amount ${r.amount < 0 ? "amount-negative" : "amount-positive"}">
                          ${money(r.amount)}
                          ${when(r.ledger, () => html`<div class="faint">${formatIn(r.ledger!.amount, r.ledger!.currency)}${r.ledger!.rate ? html` · ${formatRate(r.ledger!.rate)}` : ""}</div>`)}
                        </td>
                        <td class="num amount">${money(r.runningBalance)}</td>
                        <td>${r.cleared ? "✓" : "—"}</td>
                      </tr>
                    `,
                  )}
                </tbody>
              </table>
            </div>
          `}
    </section>
  `}
  `;
}

/**
 * DEPOSITS · The fields of a deposit's terms, shared by the account page and
 * the new-account form. `prefix` keeps the ids apart; the names are the same
 * everywhere, because one route reads them.
 */
export function depositTermsFields(
  prefix: string, terms: (DepositTerms & { payerType?: DepositPayerType }) | null, opts: { optional?: boolean } = {},
): SafeHtml {
  // RATES-1 · A PPF or EPF following the government shows an empty rate: that is how it is chosen.
  const rate = terms && terms.rateSource !== "government" ? (terms.rateBp / 100).toString() : "";
  const amount = (p: number | null | undefined) => (p ? (p / 100).toFixed(2) : "");
  return html`
    <div class="grid-2">
      <div class="field">
        <label for="${prefix}-kind">What kind of deposit</label>
        <select id="${prefix}-kind" name="deposit_kind" ${raw(opts.optional ? "" : "required")}>
          ${when(opts.optional, () => html`<option value="">No terms — worth its balance</option>`)}
          ${DEPOSIT_KINDS.map((k) => html`
            <option value="${k}" ${raw(terms?.kind === k ? "selected" : "")}>${DEPOSIT_KIND_LABELS[k]}</option>
          `)}
        </select>
      </div>
      <div class="field">
        <label for="${prefix}-rate">Interest rate, % a year</label>
        <input id="${prefix}-rate" name="deposit_rate" inputmode="decimal" autocomplete="off"
               placeholder="7.1" value="${rate}" aria-describedby="${prefix}-rate-hint">
        <p class="field-hint" id="${prefix}-rate-hint">${governmentRateHint()}</p>
      </div>
    </div>
    <div class="grid-2">
      <div class="field">
        <label for="${prefix}-principal">Principal <span class="faint">(an FD, PPF, EPF or other)</span></label>
        <input id="${prefix}-principal" name="deposit_principal" class="amount-input" inputmode="decimal"
               autocomplete="off" value="${amount(terms?.principal)}">
        <p class="field-hint">
          For a PPF or EPF already running, the balance on the start date.${when(opts.optional, () => html`
          Left empty, the current balance above is the principal and its as-of date the start.`)}
        </p>
      </div>
      <div class="field">
        <label for="${prefix}-instalment">Monthly instalment <span class="faint">(an RD)</span></label>
        <input id="${prefix}-instalment" name="deposit_instalment" class="amount-input" inputmode="decimal"
               autocomplete="off" value="${amount(terms?.instalment)}">
      </div>
    </div>
    <div class="grid-2">
      <div class="field">
        <label for="${prefix}-start">Started on</label>
        <input id="${prefix}-start" name="deposit_start_date" type="date" value="${terms?.startDate ?? ""}">
      </div>
      <div class="field">
        <label for="${prefix}-maturity">Matures on <span class="faint">(optional)</span></label>
        <input id="${prefix}-maturity" name="deposit_maturity_date" type="date" value="${terms?.maturityDate ?? ""}">
      </div>
    </div>
    <div class="grid-2">
      <div class="field">
        <label for="${prefix}-compounding">Interest</label>
        <select id="${prefix}-compounding" name="deposit_compounding">
          <option value="">The usual for the kind</option>
          ${COMPOUNDINGS.map((c) => html`
            <option value="${c}" ${raw(terms?.compounding === c ? "selected" : "")}>${COMPOUNDING_LABELS[c]}</option>
          `)}
        </select>
        <p class="field-hint">
          The usual: an FD or RD ${COMPOUNDING_LABELS[DEFAULT_COMPOUNDING.fd]}; a PPF or EPF
          credited once a year on 31 March.
        </p>
      </div>
      <div class="field">
        <label for="${prefix}-payout">The interest</label>
        <select id="${prefix}-payout" name="deposit_payout">
          <option value="cumulative" ${raw(terms?.payout === "periodic" ? "" : "selected")}>Stays in, paid at maturity</option>
          <option value="periodic" ${raw(terms?.payout === "periodic" ? "selected" : "")}>Paid out as it is earned</option>
        </select>
      </div>
    </div>
    <div class="field">
      <label for="${prefix}-payer">Who it is with <span class="faint">(an FD or RD)</span></label>
      <select id="${prefix}-payer" name="deposit_payer" aria-describedby="${prefix}-payer-hint">
        ${DEPOSIT_PAYER_TYPES.map((t) => html`
          <option value="${t}" ${raw((terms?.payerType ?? "bank") === t ? "selected" : "")}>${DEPOSIT_PAYER_LABELS[t]}</option>
        `)}
      </select>
      <p class="field-hint" id="${prefix}-payer-hint">
        For the tax estimate: a company's interest gets no 80TTA or 80TTB deduction, and it deducts
        tax once the year's interest passes ₹10,000, where a bank's line is ₹50,000 (₹1,00,000 at 60 or over).
      </p>
    </div>
  `;
}

/**
 * RATES-1 · Under the rate field: how to follow the government's rate, and
 * this quarter's published small-savings rates, because a post-office
 * deposit keeps the rate it was opened at and that is the one to type in.
 */
function governmentRateHint(today = todayIST()): SafeHtml {
  const quarter = quarterOn(today);
  const listed = quarter
    ? (["ppf", "ssy", "scss", "nsc", "kvp", "mis", "td1", "td5", "rd"] as const)
      .map((k) => `${SCHEME_LABELS[k]} ${(quarter.rates[k] / 100).toFixed(1)}%`).join(", ")
    : null;
  return html`
    For a PPF or EPF, leave it empty to follow the government's rate: each quarter (EPF:
    each year) earns its own published rate.
    ${listed ? html`Published rates from ${formatDate(quarter!.from)}: ${listed}.` : html``}
    ${ratesKnownNote()}
  `;
}

/**
 * UI-6 · A PPF, EPF or other deposit added with its current balance and no
 * principal takes that balance as its principal and the as-of date as its
 * start (see POST /accounts/new). Said on the page, because the start date
 * typed into the terms was replaced.
 */
function grewFromOpening(account: Account, terms: DepositTerms): boolean {
  return READS_REGISTER.has(terms.kind) && terms.principal > 0
    && terms.principal === account.opening_balance && terms.startDate === account.opening_date;
}

/**
 * PRIV-64 · "Whose name is on it", offered with deposit terms when two or more
 * full members could hold it, set to whoever is adding them. Its interest
 * counts in that person's tax estimate; held jointly, in nobody's.
 */
export interface DepositHolderChoice { members: { id: string; name: string }[]; me: string }
function depositHolderField(prefix: string, choice: DepositHolderChoice | null | undefined): SafeHtml {
  if (!choice) return raw("");
  return html`
    <div class="field">
      <label for="${prefix}-holder">Whose name is on it</label>
      <select id="${prefix}-holder" name="deposit_holder">
        ${choice.members.map((m) => html`<option value="${m.id}" ${raw(m.id === choice.me ? "selected" : "")}>${m.name}</option>`)}
        <option value="">The household's, jointly</option>
      </select>
      <p class="field-hint">Its interest counts in this person's tax estimate. Held jointly, it is in nobody's, and the tax page says so.</p>
    </div>`;
}

/** DEPOSITS · What the terms make the account worth, and the forms to change them. */
function renderDepositPanel(
  account: Account,
  deposit: NonNullable<Parameters<typeof renderAccountDetail>[0]["deposit"]>,
  holderChoice?: DepositHolderChoice | null,
): SafeHtml {
  const { terms, standing } = deposit;
  return html`
    <section class="card" id="terms">
      <h2>Deposit terms</h2>
      ${terms && standing
        ? html`
            <p style="margin-top:0">
              <strong class="amount">${formatPaise(standing.value)}</strong>
              ${standing.source === "terms"
                ? html`today, <span class="chip">computed from terms</span>`
                : html`
                    as of ${formatDate(standing.asOf)}, <span class="chip">valued by hand</span>
                    <br><span class="faint">
                      Your valuation is dated on or after ${formatDate(deposit.basisDate!)}, when the
                      figure was last computed from, so it stands. The terms make it
                      ${formatPaise(deposit.computed!)} today; the next contribution or change
                      of terms hands it back to them.
                    </span>
                  `}
            </p>
            <p class="faint">${deposit.description}.</p>
            ${when(deposit.rateNotes.length > 0, () => html`
              <ul class="faint" data-rate-notes>
                ${deposit.rateNotes.map((n) => html`<li>${n}</li>`)}
              </ul>
            `)}
            ${when(grewFromOpening(account, terms), () => html`
              <p class="faint">
                It was
                worth ${formatPaise(terms.principal)} on ${formatDate(terms.startDate)}, growing from there:
                no principal was given, so the balance it was added with is the principal and
                its as-of date the start.
              </p>
            `)}
            ${when(Boolean(deposit.tds), () => {
              const t = deposit.tds!;
              return html`
                <p class="field-hint" data-testid="deposit-tds-hint">
                  ${t.nro ? html`About ${formatPaise(t.interest)} of interest this tax year. On an NRO deposit a bank
                  deducts 30%, plus surcharge and cess, from the first rupee, so about ${formatPaise(t.tds)} may be
                  deducted, unless you give it a lower treaty rate. A Form 121 does not stop it.` : html`
                  About ${formatPaise(t.interest)} of interest this tax year;
                  ${formatPaise(t.payerInterest)} from ${t.payer} in all, which is
                  ${t.crosses ? html`over` : html`within`} the ${formatPaise(t.threshold)} at which a ${t.company ? "company" : "bank"} deducts tax.
                  ${t.form121
                    ? html`A Form 121 is marked as given, so no TDS is expected on it.`
                    : t.crosses
                      ? html`About ${formatPaise(t.tds)} may be deducted.${t.form121Applies
                          ? html` If your tax for the year will be nil, a Form 121 given to the bank stops it: see
                              <a href="/tax#form121">the tax page</a>.`
                          : html``}`
                      : html``}`}
                </p>`;
            })}
            ${deposit.maturity
              ? html`
                  <p>
                    ${deposit.maturity.date < deposit.today ? "Matured" : "Matures"} on
                    <strong>${formatDate(deposit.maturity.date)}</strong>, paying
                    <strong>${formatPaise(deposit.maturity.amount)}</strong>.
                    Nothing is posted for you: record the money where it lands, then close this
                    account or set new terms if it was renewed.
                  </p>
                `
              : html``}
            <details>
              <summary class="linkish">Change the terms</summary>
              <form method="post" action="/accounts/${account.id}/deposit" style="margin-top:.75rem">
                ${depositTermsFields("dep-edit", terms)}
                <button type="submit">Save the terms</button>
              </form>
            </details>
            <form method="post" action="/accounts/${account.id}/deposit/remove"
                  style="margin-top:1rem;border-top:1px solid var(--border);padding-top:1rem">
              <p class="faint" style="margin-top:0">
                Without terms it is worth its balance again, or its latest valuation.
              </p>
              <button class="button-small button-danger" type="submit">Remove the terms</button>
            </form>
          `
        : html`
            <p class="faint" style="margin-top:0">
              Give the terms and this is worth what they say on any day — net worth, the
              allocation and FIRE use that figure, and the maturity shows on the cashflow
              calendar. Until then it is worth its balance.
            </p>
            <form method="post" action="/accounts/${account.id}/deposit">
              ${depositTermsFields("dep-new", null)}
              ${depositHolderField("dep-new", account.holder_member_id === null && account.visibility === "household" ? holderChoice : null)}
              <button type="submit">Value it from these terms</button>
            </form>
          `}
    </section>
  `;
}

function balanceFigure(label: string, amount: Paise, money: (v: Paise) => string = formatPaise): SafeHtml {
  return html`
    <div>
      <div class="faint">${label}</div>
      <strong class="amount ${amount < 0 ? "amount-negative" : ""}" style="font-size:1.15rem">
        ${money(amount)}
      </strong>
    </div>
  `;
}

/**
 * FX · The two balances of a foreign account and the difference between them,
 * with the one action that settles it. Nothing about the difference is left
 * to be worked out.
 */
function renderFxPanel(accountId: string, fx: FxPosition, name: string, canRevalue = true): SafeHtml {
  const diff = fx.difference;
  return html`
    <section class="card" id="exchange-rate">
      <h2>In the budget</h2>
      <div class="row" style="gap:2rem;flex-wrap:wrap">
        ${balanceFigure(`Held for it in ${fx.ledgerCurrency}`, fx.book, (v) => formatIn(v, fx.ledgerCurrency))}
        ${fx.value === null
          ? html`<div><div class="faint">At today's rate</div><strong>no rate stored</strong></div>`
          : balanceFigure(`At ${fx.rate == null ? "" : formatRate(fx.rate)} (${fx.rateDate ? formatDate(fx.rateDate) : ""})`, fx.value, (v) => formatIn(v, fx.ledgerCurrency))}
        ${diff === null ? "" : balanceFigure("Exchange-rate difference", diff, (v) => formatIn(v, fx.ledgerCurrency))}
      </div>
      <p class="faint">
        Each transaction here is kept in ${fx.currency}, as the bank shows it, and in
        ${fx.ledgerCurrency} at the rate on its date. The budget uses only the ${fx.ledgerCurrency}
        figures, so rates moving never changes an envelope or Ready to Assign.
        ${fx.stale ? html`<strong>The rate is more than five days old.</strong>` : ""}
      </p>
      ${when(canRevalue && diff !== null && diff !== 0, () => html`
        <form method="post" action="/accounts/${accountId}/revalue" class="row" style="gap:.5rem;align-items:flex-end">
          <div class="field">
            <label for="revalue-rate">Rate (${fx.ledgerCurrency} for one ${fx.currency})</label>
            <input id="revalue-rate" name="rate" inputmode="decimal" placeholder="${fx.rate == null ? "" : formatRate(fx.rate)}">
          </div>
          <button type="submit">Revalue ${name} at this rate</button>
        </form>
        <p class="faint">
          Revaluing adds one transaction with nothing in ${fx.currency} and the difference in
          ${fx.ledgerCurrency}, which lands in Ready to Assign (a gain) or comes out of it (a loss).
        </p>`)}
    </section>`;
}

/** S2b. The shortfall is stated in words, per 03 §7. */
function renderCardPanel(opts: {
  account: Account;
  funding: CardFunding | null;
  paymentCategoryName: string | null;
  /** N7 · Where "fund the shortfall" should put the money. */
  paymentCategoryId?: string | null;
  lastStatement: { amount: Paise; date: IsoDate; due: IsoDate } | null;
  dueByDay?: IsoDate | null;
  cycleChanges?: CardCycleChange[];
}): SafeHtml {
  const { funding, account } = opts;
  if (!funding) return raw("");

  return html`
    <section class="card">
      <h2>This card</h2>
      <div class="row" style="gap:2rem;flex-wrap:wrap">
        ${balanceFigure("Outstanding", funding.outstanding)}
        ${balanceFigure("Funded", funding.funded < 0 ? funding.funded : funding.setAside)}
        ${balanceFigure("Unfunded", -funding.unfunded)}
      </div>

      ${funding.unfunded > 0
        ? html`<p class="notice notice-warning">
            <strong>${formatPaise(funding.unfunded)}</strong> of this balance isn't funded yet.
            <!-- N7 · This is the page a household lands on looking for the
                 spending behind the figure, and for an opening balance there is
                 none to find. -->
            ${when(cameWithTheCard(funding), () => html`${cameWithTheCard(funding)!}`)}
          </p>`
        : html`<p class="notice notice-success">
            This whole balance is funded — the cash to clear it is already set aside.
          </p>`}

      ${opts.lastStatement
        ? html`
            <p>
              Last statement <strong>${formatPaise(opts.lastStatement.amount)}</strong>
              on ${formatDate(opts.lastStatement.date)},
              due ${formatDate(opts.lastStatement.due)}.
              <a href="/accounts/${account.id}/statement">Record a new one</a>
            </p>
          `
        : html`
            <!-- R6/F2.3: statement cycles are not calendar months, so the app
                 cannot infer them — the statement is entered. -->
            <p class="faint">
              ${when(opts.dueByDay, () => html`
                No statement recorded yet — due ${formatDate(opts.dueByDay!)} by the card's due day.
              `)}
              ${when(!opts.dueByDay, () => html`No statement recorded yet.`)}
              Statement cycles don't follow calendar months,
              so funding advice keys off the statement rather than the month boundary.
              <a href="/accounts/${account.id}/statement">Record a statement</a>
            </p>
          `}

      <div class="row" style="flex-wrap:wrap">
        <a class="button" href="/transfer?to=${account.id}">Record a payment</a>
        ${when(funding.unfunded > 0, () => html`
          <!-- N7 · With the envelope named. Without it the button opened a Move
               form that knew the amount and not the destination, on the one
               screen where the destination is not in question. -->
          <a class="button button-primary"
             href="/move?${opts.paymentCategoryId ? `to=${opts.paymentCategoryId}&` : ""}amount=${(funding.unfunded / 100).toFixed(2)}">
            Fund the shortfall
          </a>
        `)}
        <a class="button" href="/accounts/${account.id}/cards">Manage cards</a>
      </div>
      ${when(account.statement_day !== null && !account.closed_at, () => renderBillingCycle(account, opts.cycleChanges ?? []))}
    </section>
  `;
}

/**
 * CARDS-REG-1 · Changing the billing cycle from a date, with the changes so
 * far. RBI's card Directions (para 29) let a cardholder ask the bank for this
 * at least once; once the bank has done it, this is where it is recorded.
 */
function renderBillingCycle(account: Account, changes: CardCycleChange[]): SafeHtml {
  return html`
    <details style="margin-top:.75rem" ${raw(changes.length > 0 ? "open" : "")}>
      <summary>Billing cycle: statement on the ${ordinal(account.statement_day!)}${
        account.due_day ? `, due on the ${ordinal(account.due_day)}` : ""}</summary>
      ${when(changes.length > 0, () => html`
        <ul class="faint" data-cycle-changes>
          ${changes.map((c) => html`
            <li>From ${formatDate(c.effective_from)}: the ${ordinal(c.new_day)}, was the ${ordinal(c.old_day)}</li>
          `)}
        </ul>
      `)}
      <p class="faint">
        If your bank has moved this card's billing cycle, record it here. Charges
        before the date keep the cycle they billed in; only statements from the
        date on fall on the new day. To fix a day that was entered wrong, edit
        the account instead.
      </p>
      <form method="post" action="/accounts/${account.id}/billing-cycle">
        <div class="grid-2">
          ${dayOfMonthField("cycle-statement-day", "statement_day", "New statement day", null, { shortMonth: true })}
          ${dayOfMonthField("cycle-due-day", "due_day", "New due day", null, {
            shortMonth: true, hint: "Leave as Not set to keep the current due day.",
          })}
        </div>
        <div class="field">
          <label for="cycle-from">From</label>
          <input id="cycle-from" name="from" type="date" required value="${todayIST()}">
          <p class="field-hint">The first statement on the new day is the first one dated on or after this.</p>
        </div>
        <button class="button" type="submit">Change billing cycle</button>
      </form>
    </details>
  `;
}

/** R6.d: "what did the add-on spend this cycle" must be one filter. */
function renderCardBreakdown(cards: Card[], accountId: string): SafeHtml {
  return html`
    <section class="card">
      <h2>Cards on this account</h2>
      <p class="faint" style="margin-top:-.25rem">
        Add-on cards share this account's limit, statement and payment — but each
        transaction records which card it was made on.
      </p>
      ${cards.map(
        (card) => html`
          <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
            <div>
              <strong>${card.label}</strong>
              ${when(card.last4, () => html`<span class="faint"> ····${card.last4}</span>`)}
              ${when(card.is_primary === 1, () => html`<span class="chip chip-info">Primary</span>`)}
            </div>
            <a class="button button-small" href="/accounts/${accountId}?card=${card.id}">
              See its spending
            </a>
          </div>
        `,
      )}
    </section>
  `;
}

// ---------------------------------------------------------------------------
// New account form (F2)
// ---------------------------------------------------------------------------

export function renderNewAccountForm(opts: {
  /** PLAN-1 · Omitted is everything on. */
  features?: Features;
  error?: string | null;
  members?: { id: string; name: string }[];
  /** PRIV-64 · With two or more full members: who may hold a deposit, and who is adding it. */
  depositHolder?: DepositHolderChoice | null;
  budgets?: { id: string; name: string; kind: string }[];
  /** FX · With multi-currency on: the currency to preselect (the budget's). */
  currency?: { budget: string } | null;
} = {}): SafeHtml {
  return html`
    <h1>Add an account</h1>
    ${when(opts.error, () => html`<p class="notice notice-error">${opts.error}</p>`)}

    <form method="post" action="/accounts/new" class="card">
      ${when((opts.budgets ?? []).length > 1, () => html`
        <div class="grid-2">
          <div class="field">
            <label for="new-budget">Which budget it funds</label>
            <select id="new-budget" name="budget_id">
              ${(opts.budgets ?? []).map(
                (b) => html`
                  <option value="${b.id}">
                    ${b.kind === "household" ? "The household budget" : `${b.name}'s budget`}
                  </option>
                `,
              )}
            </select>
          </div>
          <div class="field">
            <label for="new-visibility">Who can see it</label>
            <select id="new-visibility" name="visibility">
              <option value="household">Shared with the household</option>
              <option value="private">Private to me</option>
            </select>
            <p class="field-hint">
              Private means nobody else sees the account or its balance. It needs
              the account to be in your own budget: the household's Ready to Assign
              sums every account in it, so a private one there would be published
              by subtraction anyway.
            </p>
          </div>
        </div>
      `)}
      <div class="field">
        <label for="name">Name</label>
        <input id="name" name="name" required autocomplete="off" placeholder="HDFC Savings">
      </div>
      ${when(opts.currency, () => html`
        <div class="grid-2">
          ${currencyField("new-currency", "Its currency", opts.currency!.budget,
            "The currency the bank keeps it in. If it is not its budget's, each transaction keeps both figures, at the rate on its date.")}
          <div class="field">
            <label for="new-opening-rate">Rate for the opening balance (optional)</label>
            <input id="new-opening-rate" name="opening_rate" inputmode="decimal" autocomplete="off">
            <p class="faint field-hint">The budget's currency for one unit of the account's. Blank uses the stored rate for the opening date.</p>
          </div>
        </div>`)}

      <fieldset>
        <legend>What kind of account is this?</legend>
        <!--
          One choice carrying both halves, not two that can contradict.

          This asked for a kind and a type as unconnected questions, offering
          every type of every kind in one flat list — so "budget" plus "credit
          card" was one click away, and produced a 500 with no message, which
          reads as the save hanging.

          It is still a real choice, because a savings account can be either:
          one you assign every rupee of, or a parent's you only keep an eye on.
          So the option carries the pair, and the group heading says what the
          difference means. An impossible combination cannot be chosen.
        -->
        <div class="field">
          <label for="subtype">What kind of account is this?</label>
          <select id="subtype" name="subtype" required>
            ${Object.entries(ACCOUNT_SUBTYPES).map(([kind, subtypes]) => html`
              <optgroup label="${KIND_LABELS[kind as AccountKind]}">
                ${subtypes
                // B56: a family loan or a loan carries a companion record, so it
                // is created on its own screen, not here — offering it here made
                // an orphan that never showed on Lending or Loans.
                .filter((s) => !(s in MANAGED_SUBTYPES))
                  .map(
                    (sub) => html`
                      <option value="${kind}:${sub}">${SUBTYPE_LABELS[sub] ?? sub}</option>
                    `,
                  )}
              </optgroup>
            `)}
          </select>
        </div>
        ${when(offers(opts.features, "/family") || offers(opts.features, "/loans") || offers(opts.features, "/portfolio"), () => html`
          <p class="field-hint">
            ${when(offers(opts.features, "/family"), () => html`Lending to family? Use <a href="/family">the Lending page</a>.`)}
            ${when(offers(opts.features, "/loans"), () => html`A loan or EMI? Use <a href="/loans">the Loans page</a>.`)}
            ${when(offers(opts.features, "/portfolio"), () => html`Investments go through <a href="/portfolio">Portfolio</a>.`)}
            Each sets up more than a bare balance, which is why it lives on its own screen.
          </p>
        `)}
        <p class="field-hint">
          <!--
            The two asset doors used to be a trap: an account made here could
            never be marked to its real worth, and a PPF entered on this form
            stayed at the figure it opened with forever.
          -->
          A tracking account is worth whatever its register adds up to — until
          you say otherwise.
          ${when(offers(opts.features, "/accounts/x/deposit"), () => html`
            A fixed or recurring deposit, a PPF or an EPF can value itself: give its
            terms below and it is worth what they say on any day.
          `)}
          ${when(offers(opts.features, "/portfolio/valuations"), () => html`
            Anything else that grows on its own, record from time to time on
            <a href="/portfolio/valuations">Update valuations</a>, and that figure
            is the one net worth uses.
          `)}
        </p>
      </fieldset>

      <div class="grid-2">
        <div class="field">
          <label for="opening_balance">Current balance</label>
          <input id="opening_balance" name="opening_balance" class="amount-input"
                 type="text" inputmode="decimal" placeholder="0.00">
          <p class="field-hint">
            For a credit card, enter what you currently owe — it will be recorded as a
            negative balance, and shown as debt rather than as a budgeting error.
          </p>
        </div>
        <div class="field">
          <label for="opening_date">As of</label>
          <input id="opening_date" name="opening_date" type="date" autocomplete="off">
          <p class="field-hint">Defaults to today. DD-MM also works.</p>
        </div>
      </div>

      <!--
        DEPOSITS · Offered where a deposit is created, so an FD or PPF entered
        here values itself from the start. Ignored for any other kind.
      -->
      ${when(offers(opts.features, "/accounts/x/deposit"), () => html`
      <details class="card">
        <summary class="linkish">A deposit? Give its terms <span class="faint">(optional)</span></summary>
        <p class="field-hint">
          For a fixed or recurring deposit, or an other asset that is a PPF, EPF or similar.
          With terms, it is worth what they say on any day rather than its balance.
        </p>
        ${depositTermsFields("new-dep", null, { optional: true })}
        ${depositHolderField("new-dep", opts.depositHolder)}
      </details>
      `)}

      <div class="grid-2">
        <div class="field">
          <label for="last4">Last four digits <span class="faint">(optional)</span></label>
          <input id="last4" name="last4" inputmode="numeric" maxlength="11" autocomplete="off">
          <p class="field-hint">
            Used to match bank alerts to the right account. A card may have up
            to its last eight, for statements locked with more of the number.
          </p>
        </div>
        <div class="field">
          <label for="institution">Bank <span class="faint">(optional)</span></label>
          <input id="institution" name="institution" autocomplete="off" placeholder="HDFC Bank">
        </div>
      </div>

      <fieldset>
        <legend>Credit cards only</legend>
        <div class="grid-2">
          ${dayOfMonthField("statement_day", "statement_day", "Statement day", null, { shortMonth: true })}
          ${dayOfMonthField("due_day", "due_day", "Payment due day", null, { shortMonth: true })}
        </div>
        <p class="field-hint">
          Statement cycles rarely line up with calendar months, so these are recorded
          separately from the budget month.
        </p>
      </fieldset>

      <button class="button-primary" type="submit">Add account</button>
    </form>
  `;
}

/**
 * B51 · Manage the cards on an account (F2.9), including add-on cards.
 *
 * `createCard`/`listCards`/`closeCard` all existed, but the "Manage cards"
 * button linked to `/accounts/:id/cards`, which had no route. This is the page:
 * the cards on the account, and a form to add an add-on card held by another
 * member — the mechanic Q-decisions made first-class.
 */
/**
 * F2.3 · Record a credit-card statement. The billing cycle is not the calendar
 * month, so the statement date, due date and statemented balance are entered
 * from the statement — funding advice then keys off the due date.
 */
export function renderCardStatementForm(opts: {
  account: Account;
  last: CardStatement | null;
  today: IsoDate;
}): SafeHtml {
  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <h1>Statement — ${opts.account.nickname || opts.account.name}</h1>
      <a class="button button-quiet" href="/accounts/${opts.account.id}">Back to account</a>
    </div>
    ${when(opts.last, () => html`
      <p class="faint">
        Last recorded: ${formatPaise(opts.last!.amount)} on
        ${formatDate(opts.last!.statement_date)}, due ${formatDate(opts.last!.due_date)}.
      </p>
    `)}
    <form method="post" action="/accounts/${opts.account.id}/statement" class="card">
      <div class="grid-2">
        <div class="field">
          <label for="amount">Statement balance</label>
          <input id="amount" name="amount" class="amount-input" type="text"
                 inputmode="decimal" autocomplete="off" required autofocus placeholder="0.00">
          <p class="field-hint">The total shown on the statement — what is owed, not the minimum.</p>
        </div>
        <div class="field">
          <label for="minimum_due">Minimum due <span class="faint">(optional)</span></label>
          <input id="minimum_due" name="minimum_due" class="amount-input" type="text"
                 inputmode="decimal" autocomplete="off" placeholder="0.00">
        </div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="statement_date">Statement date</label>
          <input id="statement_date" name="statement_date" type="date" autocomplete="off"
                 value="${opts.today}">
          <p class="field-hint">Payments dated on this day are on the statement already;
            only later ones count as paying it.</p>
        </div>
        <div class="field">
          <label for="due_date">Due date</label>
          <input id="due_date" name="due_date" type="date" autocomplete="off"
                 required>
        </div>
      </div>
      <button class="button-primary" type="submit">Record statement</button>
      <a class="button button-quiet" href="/accounts/${opts.account.id}">Cancel</a>
    </form>
  `;
}

export function renderManageCards(opts: {
  account: Account;
  cards: Card[];
  members: { id: string; name: string }[];
  error?: string | null;
}): SafeHtml {
  const memberName = (id: string | null) =>
    id ? (opts.members.find((m) => m.id === id)?.name ?? "someone") : null;

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <h1>Cards on ${opts.account.nickname || opts.account.name}</h1>
      <a class="button button-quiet" href="/accounts/${opts.account.id}">Back to account</a>
    </div>
    ${when(opts.error, () => html`<p class="notice notice-error">${opts.error}</p>`)}

    <section class="card">
      <h2>Cards</h2>
      ${opts.cards.length === 0
        ? html`<p class="faint">No cards recorded yet.</p>`
        : opts.cards.map(
            (c) => html`
              <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
                <div>
                  <strong>${c.label}</strong>
                  ${when(c.last4, () => html`<span class="faint"> · ending ${c.last4}</span>`)}
                  ${c.is_primary
                    ? html`<span class="chip">primary</span>`
                    : html`<span class="chip">add-on</span>`}
                  ${when(memberName(c.holder_member_id), () => html`
                    <div class="faint">held by ${memberName(c.holder_member_id)}</div>
                  `)}
                </div>
                ${when(!c.is_primary, () => html`
                  <form method="post" action="/accounts/${opts.account.id}/cards/${c.id}/close">
                    <button class="button-small" type="submit">Close</button>
                  </form>
                `)}
              </div>
            `,
          )}
    </section>

    <section class="card">
      <h2>Add an add-on card</h2>
      <p class="faint" style="margin-top:-.25rem">
        A card on this account held by another member — it shares this account's limit,
        statement and single payment. Spending on it defaults to its holder (R6.e).
      </p>
      <form method="post" action="/accounts/${opts.account.id}/cards">
        <div class="grid-2">
          <div class="field">
            <label for="label">Label</label>
            <input id="label" name="label" autocomplete="off" required
                   placeholder="Axis Atlas — Priya">
          </div>
          <div class="field">
            <label for="last4">Last four digits</label>
            <input id="last4" name="last4" inputmode="numeric" autocomplete="off"
                   maxlength="4" placeholder="1234">
          </div>
        </div>
        <div class="field">
          <label for="holder_member_id">Held by</label>
          <select id="holder_member_id" name="holder_member_id">
            <option value="">Not set</option>
            ${opts.members.map((m) => html`<option value="${m.id}">${m.name}</option>`)}
          </select>
        </div>
        <button class="button-primary" type="submit">Add card</button>
      </form>
    </section>
  `;
}

/**
 * A day-of-month picker.
 *
 * A statement day is not a date — it is the 18th of every month — so a date
 * picker would be the wrong control and a free-text box is a way to type 45.
 * Thirty-one options is the whole domain.
 *
 * `shortMonth` says what a day past 28 means in February. Both fields clamp to
 * the last day, and both say so — the due day because the cashflow projection
 * resolves it to a real date, the statement day because it decides which cycle a
 * charge bills in (`statementPeriodOf`).
 */
function dayOfMonthField(
  id: string, name: string, label: string, selected: number | null,
  opts: { hint?: string; shortMonth?: boolean } = {},
): SafeHtml {
  const { hint, shortMonth = false } = opts;
  return html`
    <div class="field">
      <label for="${id}">${label}</label>
      <select id="${id}" name="${name}">
        <option value="">Not set</option>
        ${Array.from({ length: 31 }, (_, i) => i + 1).map(
          (d) => html`
            <option value="${String(d)}" ${raw(d === selected ? "selected" : "")}>
              ${ordinal(d)}${shortMonth && d > 28 ? " (or the last day, in a short month)" : ""}
            </option>
          `,
        )}
      </select>
      ${when(hint, () => html`<p class="field-hint">${hint}</p>`)}
    </div>
  `;
}

/** FX2 · The account's currency: a picker while it is empty, a sentence after. */
function renderAccountCurrency(accountId: string, c: { currency: string; lock: string | null }): SafeHtml {
  return html`
    <section class="card" id="account-currency">
      <h2>Currency</h2>
      ${c.lock
        ? html`<p><strong>${c.currency}</strong>
            <span class="faint">· fixed, because ${c.lock}. An account's currency is chosen
            while it is empty.</span></p>`
        : html`
          <p class="faint" style="margin-top:-.25rem">
            The currency the bank keeps this account in. It can change until the
            first transaction or opening balance goes in.
          </p>
          <form method="post" action="/accounts/${accountId}/currency" class="row-between" style="gap:.6rem;flex-wrap:wrap">
            <div class="field">
              <label for="account-currency-pick">Its currency</label>
              <select id="account-currency-pick" name="currency">${currencyOptions(c.currency)}</select>
            </div>
            <button type="submit">Save</button>
          </form>`}
    </section>`;
}
