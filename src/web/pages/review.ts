/**
 * S4 · Review — the single destination for everything that needs a human, and
 * S10 · Import.
 *
 * 03 §3: "Everything corrective lives in one place. One badge, one destination."
 * Sections appear in the priority order given there.
 */

import { isEpfoCredit } from "../../import/epfo.ts";
import { isUpiLiteNarration } from "../../import/upi-lite.ts";
import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate, type IsoDate } from "../../core/dates.ts";
import type { StagedRow, ImportBatch } from "../../import/pipeline.ts";
import { prominenceOf, type DuplicateTier } from "../../import/dedupe.ts";
import type { CategoryView } from "../viewmodel.ts";
import type { Account } from "../../domain/accounts.ts";
import { renderProposals, type ProposedRule } from "./manage.ts";
import { renderWaitingImports } from "./import-preview.ts";

export interface ReviewData {
  /** IMPORT-3 · One page of the imported rows waiting (all of them, if not paged). */
  staged: StagedRow[];
  /**
   * IMPORT-3 · The whole queue, when `staged` is one page of it: how many are
   * waiting in all, how many of those are suspected duplicates, and where
   * this page sits. Optional so a caller that predates paging renders as before.
   */
  stagedPage?: { page: number; pages: number; offset: number; total: number; duplicates: number };
  /** IMPORTS-SCHEDULES-32 · The viewer's accounts a staged row can be a transfer with. */
  transferAccounts?: { id: string; name: string }[];
  uncategorised: {
    id: string; date: IsoDate; amount: Paise; payee: string | null; account: string;
    /** B93 · Where this payee's money usually goes, if it has been seen before. */
    usual_category_id?: string | null;
  }[];
  /** B93 · How many are waiting in total, when more than one page of them is. */
  uncategorisedTotal?: number;
  overspent: CategoryView[];
  unfundedCards: { accountId: string; name: string; unfunded: Paise; categoryId: string }[];
  brokenCheckpoints: { accountId: string; name: string; asOf: IsoDate; reason: string | null }[];
  proposedRules: ProposedRule[];
  categories: CategoryView[];
  /** B84 · Money fronted and not yet back. */
  claims: { id: string; date: IsoDate; amount: Paise; payee: string | null; category: string | null }[];
  bufferReading: string;
  month: string;
  /**
   * AIW · Changes an AI connection of this member's asked for and nothing has
   * made yet (AI_WRITE=standard). Optional so a caller that predates it
   * renders as before.
   */
  aiSuggestions?: { id: string; app: string; summary: string; why: string; at: string }[];
  /** Rows saved lately with a date long before their account opened: a typed year, most likely. */
  farBackDates?: {
    rows: { id: string; date: IsoDate; amount: Paise; payee: string | null; accountName: string; openingDate: IsoDate }[];
    total: number;
  };
  /** REVIEW-3 · This member's uploads read but not yet imported. */
  waitingImports?: { id: string; fileName: string | null; accountName: string; rowCount: number; createdAt: string }[];
}

export function renderReview(data: ReviewData): SafeHtml {
  const total =
    (data.stagedPage?.total ?? data.staged.length) + data.uncategorised.length + data.overspent.length +
    data.unfundedCards.length + data.brokenCheckpoints.length + data.proposedRules.length +
    (data.aiSuggestions?.length ?? 0) + (data.waitingImports?.length ?? 0) + (data.farBackDates?.total ?? 0);
  // Outstanding claims are shown but never counted: being owed money is a
  // standing fact, not a task waiting on a decision, and a badge that never
  // reaches zero stops meaning anything.

  if (total === 0) {
    // 03 §7: zero states are achievements, not emptiness.
    return html`
      <div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">✓</div>
        <h2>Nothing to review</h2>
        <p>${data.bufferReading}</p>
        <p><a class="button" href="/">Back to the budget</a></p>
      </div>
    `;
  }

  return html`
    <h1>Review <span class="chip chip-warning">${total}</span></h1>
    ${when((data.stagedPage?.total ?? data.staged.length) > 0, () => html`
      <p><a class="button button-small" href="/review/queue">Open the review queue</a>
        <span class="faint">one row at a time, with keys and batch filters</span></p>
    `)}
    ${when((data.waitingImports?.length ?? 0) > 0, () => renderWaitingImports(data.waitingImports!))}

    ${when(data.staged.length > 0, () => renderStaged(data))}
    ${when(data.uncategorised.length > 0, () => renderUncategorised(data))}
    ${when(data.claims.length > 0, () => renderClaims(data))}
    ${when(data.overspent.length > 0, () => renderOverspent(data))}
    ${when(data.unfundedCards.length > 0, () => renderUnfundedCards(data))}
    ${when(data.brokenCheckpoints.length > 0, () => renderBrokenCheckpoints(data))}
    ${when((data.farBackDates?.total ?? 0) > 0, () => renderFarBackDates(data.farBackDates!))}
    ${when((data.aiSuggestions?.length ?? 0) > 0, () => renderAiSuggestions(data))}
    ${when(data.proposedRules.length > 0, () => renderProposedRules(data))}
  `;
}

function renderStaged(data: ReviewData): SafeHtml {
  /*
   * S4 §2 · Not every suspected pair deserves the same alarm. A strong match —
   * same amount, same day, same reference — is almost certainly one purchase
   * arriving twice. A weak one is two people at the same restaurant, which `04`
   * §4 calls normal and D2 says must be easy to keep.
   *
   * `prominenceOf` has encoded that since the module was written and nothing
   * asked it, so every pair shouted equally: a weak coincidence carried the same
   * warning as a certain duplicate, which is how a queue teaches people to
   * dismiss it without reading. Strong matches lead, weak ones follow and say so.
   */
  const duplicates = data.staged
    .filter((r) => r.duplicate_of_id !== null)
    .sort((a, b) => rank(a) - rank(b));
  const weak = duplicates.filter((r) => prominence(r) === "low").length;
  const plain = data.staged.filter((r) => r.duplicate_of_id === null);
  // IMPORT-3 · The chips count the whole queue, not this page of it.
  const paging = data.stagedPage;
  const duplicateTotal = paging?.duplicates ?? duplicates.length;
  const plainTotal = paging ? paging.total - paging.duplicates : plain.length;
  const page = paging && paging.page > 1 ? paging.page : null;

  return html`
    ${when(paging && paging.pages > 1, () => renderStagedPager(paging!, data.staged.length))}

    ${when(plain.length > 0, () => html`
      <section class="card">
        <h2>Imported, needs confirmation <span class="chip">${plainTotal}</span></h2>
        ${plain.map((row) => renderStagedRow(row, data.categories, data.transferAccounts ?? [], page))}
      </section>
    `)}

    ${when(duplicates.length > 0, () => html`
      <section class="card">
        <h2>Suspected duplicates <span class="chip chip-warning">${duplicateTotal}</span></h2>
        <p class="faint" style="margin-top:-.25rem">
          Two people paying for two things at the same restaurant is normal —
          keeping both is one tap.${weak > 0
            ? ` ${weak} of these ${weak === 1 ? "is a weak match" : "are weak matches"}, ` +
              `shown last.`
            : ""}
        </p>
        ${duplicates.map((row) => renderDuplicateRow(row, data.categories, prominence(row), page))}
      </section>
    `)}

    ${when(paging && paging.pages > 1, () => renderStagedPager(paging!, data.staged.length, false))}
  `;
}

/**
 * IMPORT-3 · Where this page of imported rows sits, with plain links either
 * side, so it works without a script. There is no "approve all": every button
 * here acts on its own row, which the page says, so nobody reads a page as
 * the whole import.
 */
function renderStagedPager(
  paging: NonNullable<ReviewData["stagedPage"]>, shown: number, explain = true,
): SafeHtml {
  const n = (v: number) => v.toLocaleString("en-IN");
  const from = paging.offset + 1;
  const to = paging.offset + shown;
  return html`
    <nav class="card row-between" aria-label="Pages of imported rows" style="flex-wrap:wrap;gap:.5rem">
      <div>
        <strong>Showing ${n(from)}–${n(to)} of ${n(paging.total)}</strong> imported rows waiting
        <span class="faint">(page ${paging.page} of ${paging.pages})</span>
        ${when(explain, () => html`
          <p class="faint" style="margin:.25rem 0 0">
            Each Approve, Dismiss or Merge button acts on that row only. The rest
            wait on the other pages, and nothing reaches your ledger until you decide.
          </p>
        `)}
      </div>
      <div class="row" style="gap:.5rem">
        ${paging.page > 1
          ? html`<a class="button button-small" rel="prev" href="/review?page=${paging.page - 1}">← Previous page</a>`
          : raw("")}
        ${paging.page < paging.pages
          ? html`<a class="button button-small" rel="next" href="/review?page=${paging.page + 1}">Next page →</a>`
          : raw("")}
      </div>
    </nav>
  `;
}

function renderStagedRow(
  row: StagedRow, categories: CategoryView[], transferAccounts: { id: string; name: string }[],
  page: number | null = null,
): SafeHtml {
  const others = transferAccounts.filter((a) => a.id !== row.account_id);
  /*
   * IMPORT-1 · What a budgeting app's export already said: a transfer to one
   * of the household's accounts is chosen in the list, and a split is shown
   * line by line. Approving keeps the split; an envelope chosen fills the
   * lines that came without one.
   */
  const transferTo = others.some((a) => a.id === row.transfer_account_id) ? row.transfer_account_id : null;
  const upiLite = isUpiLiteNarration(row.raw_narration);
  const splits = row.splits_json
    ? (JSON.parse(row.splits_json) as { categoryId: string | null; amount: Paise; memo: string | null }[])
    : null;
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const splitNeedsEnvelope = splits?.some((l) => l.amount < 0 && !(l.categoryId && names.has(l.categoryId))) ?? false;
  const required = transferTo === null && row.amount < 0 && (!splits || splitNeedsEnvelope);
  return html`
    <form method="post" action="/review/approve"
          style="padding:.75rem 0;border-top:1px solid var(--border)">
      <input type="hidden" name="staged_id" value="${row.id}">
      ${pageField(page)}

      <div class="row-between" style="align-items:flex-start">
        <div style="flex:1;min-width:0">
          <strong>${row.proposed_payee ?? "Unknown payee"}</strong>
          <span class="faint"> · ${formatDate(row.date)}</span>
          <!-- P4: the raw string is always visible, never replaced. -->
          <div class="faint" style="word-break:break-all">${row.raw_narration}</div>
          ${when(row.applied_rules_json, () => html`
            <span class="chip chip-info">set by a rule</span>
          `)}
          <!--
            A match with a row still in this queue: there is no transaction to
            merge into, so it waits here with its reason, and approving one of
            the two and dismissing the other is the decision.
          -->
          ${when(row.duplicate_reason, () => html`
            <p class="notice notice-warning" style="margin:.5rem 0 0">${row.duplicate_reason}</p>
          `)}
          ${when(transferTo && !upiLite, () => isEpfoCredit(row.raw_narration, row.amount)
            // RATES-4 · Proposed by the importer, not the file: say why.
            ? html`<span class="chip chip-info" data-epfo>from EPFO: proposed as money out of your EPF, not income</span>`
            : html`<span class="chip chip-info">a transfer in the file it came from</span>`)}
          <!-- CARDS-REG-3 · Loading UPI Lite moves money; it does not spend it. -->
          ${when(upiLite && transferTo, () => html`
            <span class="chip chip-info">a UPI Lite top-up: a transfer to your Lite wallet</span>
          `)}
          ${when(upiLite && !transferTo, () => html`
            <p class="notice notice-info" style="margin:.5rem 0 0" data-upi-lite>
              This looks like a UPI Lite top-up: money moved into the Lite balance
              in your UPI app, not spent yet. If you keep a wallet account for it,
              choose "Transfer to" it below. Otherwise you can
              <a href="/accounts/new">add a wallet account</a> named UPI Lite,
              and top-ups like this will be offered as transfers to it.
            </p>
          `)}
          ${when(splits, () => html`
            <ul class="faint" style="margin:.4rem 0 0;padding-left:1.1rem">
              ${splits!.map((l) => html`
                <li>${l.categoryId && names.has(l.categoryId) ? names.get(l.categoryId)! : "No envelope yet"}
                  · ${formatPaise(l.amount)}${l.memo ? ` · ${l.memo}` : ""}</li>
              `)}
            </ul>
          `)}
        </div>
        <strong class="amount ${row.amount < 0 ? "amount-negative" : "amount-positive"}">
          ${formatPaise(row.amount)}
        </strong>
      </div>

      <div class="row" style="margin-top:.5rem;flex-wrap:wrap">
        <label class="sr-only" for="cat-${row.id}">Category</label>
        <!--
          B99 · Money out names its envelope before it enters the ledger. Money
          in does not: it lands in Ready to Assign, which is the model, so the
          requirement follows the sign rather than being asked of everything.
        -->
        <select id="cat-${row.id}" name="category_id" style="flex:1;min-width:12rem"
                ${raw(required ? "required" : "")}>
          <!--
            Money in with an envelope is a refund: it goes back where it was
            spent. Money in without one is new money for Ready to Assign. Both
            are right, and the difference is the whole model — so the list says
            which is which rather than offering every envelope unlabelled
            under "No category needed", where picking one looks like tidiness
            and quietly reads as un-spending.
          -->
          <option value="">
            ${splits
              ? splitNeedsEnvelope ? "Choose an envelope for the parts without one…" : "Keep the split as it is"
              : row.amount < 0 ? "Choose where it came from…" : "Ready to Assign — new money"}
          </option>
          ${when(row.amount >= 0, () => html`
            <optgroup label="Or put it back — a refund into…">
              ${categories
                .filter((c) => !c.isPaymentCategory && !c.commitsToBudgetId && !c.hidden)
                .map((c) => html`
                  <option value="${c.id}" ${raw(c.id === row.category_id ? "selected" : "")}>
                    ${c.name}
                  </option>
                `)}
            </optgroup>
          `)}
          ${when(row.amount < 0, () => html`
            ${categories
              .filter((c) => !c.isPaymentCategory && !c.commitsToBudgetId && !c.hidden)
              .map((c) => html`
                <option value="${c.id}" ${raw(c.id === row.category_id ? "selected" : "")}>
                  ${c.name}
                </option>
              `)}
          `)}
          <!--
            IMPORTS-SCHEDULES-32 · A card bill paid from the bank is neither
            spending nor new money: it is a transfer, and the other account's
            own imported row, if it is waiting here too, becomes its other leg.
          -->
          ${when(others.length > 0, () => html`
            <optgroup label="${row.amount < 0 ? "Or moved to your own account…" : "Or moved from your own account…"}">
              ${others.map((a) => html`
                <option value="transfer:${a.id}" ${raw(a.id === transferTo ? "selected" : "")}>
                  ${row.amount < 0 ? "Transfer to" : "Transfer from"} ${a.name}
                </option>
              `)}
            </optgroup>
          `)}
        </select>
        <button class="button-primary button-small" type="submit">Approve</button>
        <button class="button-small" type="submit" formaction="/review/reject">Dismiss</button>
      </div>
    </form>
  `;
}

/** IMPORT-3 · Brings the reader back to the page they acted on. */
function pageField(page: number | null): SafeHtml {
  return page ? html`<input type="hidden" name="page" value="${page}">` : raw("");
}

/** How loudly this pair should be put to the reader (S4 §2). */
function prominence(row: StagedRow): "high" | "low" {
  return row.duplicate_tier ? prominenceOf(row.duplicate_tier as DuplicateTier) : "high";
}

/** High first, so the pairs most likely to be real duplicates lead the queue. */
function rank(row: StagedRow): number {
  return prominence(row) === "high" ? 0 : 1;
}

/** S4 §2: pairs side by side, with the match reason stated. */
function renderDuplicateRow(
  row: StagedRow, categories: CategoryView[], loudness: "high" | "low" = "high",
  page: number | null = null,
): SafeHtml {
  return html`
    <form method="post" action="/review/merge"
          style="padding:.75rem 0;border-top:1px solid var(--border)">
      <input type="hidden" name="staged_id" value="${row.id}">
      ${pageField(page)}

      ${loudness === "high"
        ? html`<p class="notice notice-warning" style="margin-bottom:.5rem">${row.duplicate_reason}</p>`
        : html`
            <p class="faint" style="margin-bottom:.5rem">
              <span class="chip">Weak match</span> ${row.duplicate_reason}
            </p>
          `}

      <div class="row-between">
        <div>
          <strong>${row.proposed_payee ?? "Unknown payee"}</strong>
          <span class="faint"> · ${formatDate(row.date)}</span>
          <div class="faint" style="word-break:break-all">${row.raw_narration}</div>
        </div>
        <strong class="amount">${formatPaise(row.amount)}</strong>
      </div>

      <div class="row" style="margin-top:.5rem;flex-wrap:wrap">
        <button class="button-primary button-small" type="submit">
          ${row.duplicate_reason?.startsWith("A bank alert")
            ? "Merge with the alert — keep its envelope"
            : "Merge — keep one transaction"}
        </button>
        <button class="button-small" type="submit" formaction="/review/approve">
          Keep both
        </button>
        <button class="button-small" type="submit" formaction="/review/reject">
          Discard the imported one
        </button>
      </div>
      <input type="hidden" name="category_id" value="${row.category_id ?? ""}">
      ${when(categories.length === 0, () => raw(""))}
    </form>
  `;
}

/** B93 · The category this payee's money usually goes to, resolved to a name. */
function usualOf(
  data: ReviewData,
  row: ReviewData["uncategorised"][number],
): { id: string; name: string } | null {
  if (!row.usual_category_id) return null;
  const category = data.categories.find(
    (c) => c.id === row.usual_category_id && !c.isPaymentCategory && !c.commitsToBudgetId && !c.hidden,
  );
  return category ? { id: category.id, name: category.name } : null;
}

function renderUncategorised(data: ReviewData): SafeHtml {
  return html`
    <section class="card">
      <h2>Uncategorised <span class="chip">${data.uncategorisedTotal ?? data.uncategorised.length}</span></h2>
      <p class="faint" style="margin-top:-.25rem">
        These are in the ledger and already affect your balances, but no envelope
        has recorded them.
        ${when((data.uncategorisedTotal ?? 0) > data.uncategorised.length, () => html`
          Showing the ${data.uncategorised.length} most recent — file these and the next lot appears.
        `)}
      </p>
      ${data.uncategorised.map(
        (t) => html`
          <div style="padding:.6rem 0;border-top:1px solid var(--border)">
            <div class="row-between">
              <div>
                <a href="/transaction/${t.id}">${t.payee ?? "Unknown payee"}</a>
                <div class="faint">${formatDate(t.date)} · ${t.account}</div>
              </div>
              <strong class="amount ${t.amount < 0 ? "amount-negative" : ""}">
                ${formatPaise(t.amount)}
              </strong>
            </div>
            <!--
              B85 · The same control a staged import gets. Filing one of these
              used to mean opening the transaction and working a full edit form.

              B93 · And where the payee has been seen before, the usual category
              is offered as a single button. Most of this queue is the same
              handful of merchants over and over, so the common case should not
              cost a trip through a nineteen-option list — and rendering that
              list once per row was 69% of the page.
            -->
            ${when(usualOf(data, t), () => html`
              <form method="post" action="/transaction/${t.id}/categorise"
                    class="row" style="gap:.4rem;margin-top:.4rem">
                <input type="hidden" name="return_to" value="/review">
                <input type="hidden" name="category_id" value="${usualOf(data, t)!.id}">
                <button class="button-small button-primary" type="submit">
                  File as ${usualOf(data, t)!.name}
                </button>
                <span class="faint">where ${t.payee ?? "this payee"} usually goes</span>
              </form>
            `)}
            <details style="margin-top:.4rem">
              <summary class="linkish">${usualOf(data, t) ? "Somewhere else" : "Choose a category"}</summary>
              <form method="post" action="/transaction/${t.id}/categorise"
                    class="row" style="gap:.4rem;margin-top:.4rem;flex-wrap:wrap">
                <input type="hidden" name="return_to" value="/review">
                <label class="sr-only" for="cat-${t.id}">Category for ${t.payee ?? "this transaction"}</label>
                <select id="cat-${t.id}" name="category_id" style="max-width:16rem">
                  <option value="">Leave uncategorised</option>
                  ${data.categories
                    .filter((c) => !c.isPaymentCategory && !c.commitsToBudgetId && !c.hidden)
                    .map((c) => html`
                      <option value="${c.id}">${c.name} — ${formatPaise(c.state.balance)} left</option>
                    `)}
                </select>
                <button class="button-small" type="submit">File it</button>
              </form>
            </details>
          </div>
        `,
      )}
    </section>
  `;
}

/**
 * B84 · Money the household has fronted.
 *
 * It has genuinely left the envelope, so it is not netted off anywhere — this
 * is a list, not an adjustment. The point is only that nobody forgets to chase
 * it, which is exactly what happened while the column existed and no screen
 * read it.
 */
function renderClaims(data: ReviewData): SafeHtml {
  const total = data.claims.reduce((sum, c) => sum + c.amount, 0) as Paise;
  return html`
    <section class="card">
      <h2>You're owed <span class="chip">${formatPaise(total)}</span></h2>
      <p class="faint" style="margin-top:-.25rem">
        Already spent from its envelope. Mark it settled when the money is back —
        record the repayment itself as ordinary income.
      </p>
      ${data.claims.map(
        (c) => html`
          <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
            <div>
              <a href="/transaction/${c.id}">${c.payee ?? "Unknown payee"}</a>
              <div class="faint">
                ${formatDate(c.date)}${when(c.category, () => html` · ${c.category}`)}
              </div>
            </div>
            <span class="row" style="gap:.6rem;align-items:center">
              <strong class="amount">${formatPaise(c.amount)}</strong>
              <form method="post" action="/transaction/${c.id}/settled">
                <button class="button-small" type="submit">Settled</button>
              </form>
            </span>
          </div>
        `,
      )}
    </section>
  `;
}

function renderOverspent(data: ReviewData): SafeHtml {
  return html`
    <section class="card">
      <h2>Overspent categories <span class="chip chip-danger">${data.overspent.length}</span></h2>
      ${data.overspent.map(
        (c) => html`
          <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
            <div>
              <strong>${c.name}</strong>
              <div class="faint">
                ${c.needsCover
                  ? `Over by ${formatPaise(-c.state.balance)} — cover it from another category?`
                  : `Over by ${formatPaise(-c.state.balance)} on a card. No cash was spent, so this is card debt to fund rather than money to move.`}
              </div>
            </div>
            ${when(c.needsCover, () => html`
              <a class="button button-small"
                 href="/move?to=${c.id}&amount=${(-c.state.balance / 100).toFixed(2)}&month=${data.month}">Cover</a>
            `)}
          </div>
        `,
      )}
    </section>
  `;
}

function renderUnfundedCards(data: ReviewData): SafeHtml {
  return html`
    <section class="card">
      <h2>Unfunded card balances <span class="chip chip-warning">${data.unfundedCards.length}</span></h2>
      ${data.unfundedCards.map(
        (card) => html`
          <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
            <div>
              <strong>${card.name}</strong>
              <div class="faint">
                ${formatPaise(card.unfunded)} of this balance isn't funded yet.
              </div>
            </div>
            <a class="button button-small"
               href="/move?to=${card.categoryId}&amount=${(card.unfunded / 100).toFixed(2)}&month=${data.month}">Fund it</a>
          </div>
        `,
      )}
    </section>
  `;
}

/** R7.d: broken checkpoints appear here until resolved. */
function renderBrokenCheckpoints(data: ReviewData): SafeHtml {
  return html`
    <section class="card">
      <h2>Reconciliations that no longer hold
        <span class="chip chip-danger">${data.brokenCheckpoints.length}</span></h2>
      ${data.brokenCheckpoints.map(
        (c) => html`
          <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
            <div>
              <strong>${c.name}</strong>
              <div class="faint">
                Reconciled ${formatDate(c.asOf)} — changed since.
                ${c.reason ?? ""}
              </div>
            </div>
            <a class="button button-small" href="/accounts/${c.accountId}/reconcile">Reconcile again</a>
          </div>
        `,
      )}
    </section>
  `;
}

/**
 * A date more than ten years before the account opened is nearly always a
 * typed year. It is a question, not a refusal: the row stands, and is not
 * asked about again thirty days after it was last saved.
 */
function renderFarBackDates(far: NonNullable<ReviewData["farBackDates"]>): SafeHtml {
  return html`
    <section class="card" data-far-back-dates>
      <h2>Dates long before the account opened
        <span class="chip chip-warning">${far.total}</span></h2>
      <p class="faint">
        Each of these is dated more than ten years before its account's opening date, so it is in
        none of the budget's months. If the year was mistyped, open it and correct the date. If it
        is right, leave it: it stops being listed a month after it was last saved.
      </p>
      ${far.rows.map((t) => html`
        <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
          <div>
            <a href="/transaction/${t.id}">${t.payee ?? "No payee"}</a>
            <div class="faint">
              Dated ${formatDate(t.date)} · ${t.accountName}, opened ${formatDate(t.openingDate)}
            </div>
          </div>
          <strong class="amount ${t.amount < 0 ? "amount-negative" : ""}">${formatPaise(t.amount)}</strong>
        </div>
      `)}
      ${when(far.total > far.rows.length, () => html`
        <p class="faint">And ${far.total - far.rows.length} more; the oldest are listed first.</p>
      `)}
    </section>
  `;
}

/*
 * AIW · After everything the books themselves need, beside the other kind of
 * suggestion: like a proposed rule, nothing here has happened, and nothing will
 * until it is approved. Shown only to the member whose connection asked.
 */
function renderAiSuggestions(data: ReviewData): SafeHtml {
  const rows = data.aiSuggestions ?? [];
  return html`
    <section class="card">
      <h2>Suggested by your AI <span class="chip">${rows.length}</span></h2>
      <p class="faint" style="margin-top:-.25rem">
        An AI app you connected asked for these. Nothing has changed yet; approving makes the
        change as you, and it can be undone in Activity.
      </p>
      ${rows.map((r) => html`
        <div class="row-between" style="padding:.75rem 0;border-top:1px solid var(--border);gap:1rem;align-items:flex-start">
          <div style="min-width:0">
            <strong>${r.summary}</strong>
            <div class="faint">${r.app} · ${formatDate(r.at.slice(0, 10) as IsoDate)}</div>
            <div class="muted">“${r.why}”</div>
          </div>
          <div class="row" style="gap:.5rem;flex-shrink:0">
            <form method="post" action="/review/ai/${r.id}/approve">
              <button class="button-small button-primary" type="submit">Approve</button>
            </form>
            <form method="post" action="/review/ai/${r.id}/reject">
              <button class="button-small" type="submit">Reject</button>
            </form>
          </div>
        </div>
      `)}
    </section>
  `;
}

function renderProposedRules(data: ReviewData): SafeHtml {
  return html`
    <section class="card">
      <h2>Proposed rules <span class="chip">${data.proposedRules.length}</span></h2>
      <p class="faint" style="margin-top:-.25rem">
        Learned from how you've been categorising. Nothing is applied until you confirm.
      </p>
      ${renderProposals(data.proposedRules)}
    </section>
  `;
}

// ---------------------------------------------------------------------------
// S10 · Import
// ---------------------------------------------------------------------------

export interface MappingPrompt {
  accountId: string;
  fileName: string;
  csv: string;
  /** How `csv` was split into `rows`, by name; posted back so it is split the same way. */
  delimiter: string;
  /** The rows exactly as parsed — 04 §3.2 keeps them visible throughout. */
  rows: string[][];
  candidateHeaders: { index: number; cells: string[] }[];
  headerRow: number;
  choices: { index: number; label: string; sample: string }[];
  error?: string | null;
  /** IMP-6 · Said once when an uploaded file was not all UTF-8. */
  note?: string | null;
}

/**
 * `04` §3.2 · The mapping UI.
 *
 * "The mapping UI shows the raw rows throughout; an unrecognised file is a
 * mapping task, not an error." So this screen never says something went
 * wrong — it shows what arrived and asks which column is which.
 */
export function renderMapping(opts: MappingPrompt): SafeHtml {
  const column = (name: string, label: string, hint: string, required = false) => html`
    <div class="field">
      <label for="${name}">${label}</label>
      <select id="${name}" name="${name}" ${raw(required ? "required" : "")}>
        ${raw(required ? "" : '<option value="-1">Not in this file</option>')}
        ${opts.choices.map(
          (c) => html`
            <option value="${c.index}">
              ${c.label}${c.sample ? ` — e.g. ${c.sample}` : ""}
            </option>
          `,
        )}
      </select>
      <p class="field-hint">${hint}</p>
    </div>
  `;

  return html`
    <h1>Which column is which?</h1>
    <p class="muted">
      This file doesn't match anything seen before, so it needs setting up once.
      After that, every statement from this bank imports without asking.
    </p>
    ${when(opts.error, () => html`<p class="notice notice-error">${opts.error}</p>`)}
    ${when(opts.note, () => html`<p class="notice notice-warning">${opts.note}</p>`)}

    <section class="card">
      <h2>What arrived</h2>
      <div class="table-scroll">
        <table>
          <tbody>
            ${opts.rows.slice(0, 8).map(
              (row, index) => html`
                <tr style="${index === opts.headerRow ? "background:var(--accent-soft)" : ""}">
                  <td class="faint">${index}</td>
                  ${row.map((cell) => html`<td>${cell}</td>`)}
                </tr>
              `,
            )}
          </tbody>
        </table>
      </div>
    </section>

    <form method="post" action="/import/map" class="card">
      <input type="hidden" name="account_id" value="${opts.accountId}">
      <input type="hidden" name="file_name" value="${opts.fileName}">
      <textarea name="csv" hidden>${opts.csv}</textarea>
      <input type="hidden" name="delimiter" value="${opts.delimiter}">
      <input type="hidden" name="preview" value="1">

      <div class="field">
        <label for="header_row">Which row holds the column names?</label>
        <select id="header_row" name="header_row">
          ${opts.candidateHeaders.map(
            (c) => html`
              <option value="${c.index}" ${raw(c.index === opts.headerRow ? "selected" : "")}>
                Row ${c.index}: ${c.cells.slice(0, 5).join(" · ")}
              </option>
            `,
          )}
        </select>
        <p class="field-hint">
          Statements often carry account details above the table, so this is
          rarely the first row.
        </p>
      </div>

      ${column("date", "Date", "The date the transaction happened.", true)}
      <div class="field">
        <label for="date_format">How are the dates written?</label>
        <select id="date_format" name="date_format">
          <option value="auto">Work it out from the file</option>
          <option value="dd-mm-yyyy">Day first — 31/08/2026</option>
          <option value="mm-dd-yyyy">Month first — 08/31/2026</option>
          <option value="yyyy-mm-dd">Year first — 2026-08-31</option>
        </select>
        <p class="field-hint">
          Indian banks put the day first. A file exported from a US-style
          system puts the month first; when every day is 12 or under, the file
          alone cannot say which.
        </p>
      </div>
      ${column("narration", "Description", "Whatever the bank calls the other party.", true)}

      <fieldset>
        <legend>The amount</legend>
        <p class="field-hint" style="margin-top:0">
          Most Indian statements use separate withdrawal and deposit columns.
          Some use one signed column instead — fill in whichever your file has.
        </p>
        ${column("debit", "Money out", "The withdrawal or debit column.")}
        ${column("credit", "Money in", "The deposit or credit column.")}
        ${column("amount", "Or one amount column", "Negative for money out — or pick the Dr / Cr column below.")}
        ${column("direction", "Its Dr / Cr column",
          "Only if the amount is unsigned and another column says Dr or Cr (Debit or Credit).")}
      </fieldset>

      <fieldset>
        <legend>Optional</legend>
        ${column("reference", "Reference number", "Used to match the same transaction arriving twice.")}
        ${column("balance", "Running balance", "Not used for anything yet; recorded if present.")}
      </fieldset>

      <div class="field">
        <label for="profile_name">Remember this as</label>
        <input id="profile_name" name="profile_name" required placeholder="HDFC Savings statement">
        <p class="field-hint">Next month's file with these columns will import without asking.</p>
      </div>

      <button class="button-primary" type="submit">Read the file</button>
    </form>
  `;
}

/** IMPORT-1 · What the account step needs to ask. */
export interface BudgetAppPrompt {
  appName: string;
  fileName: string;
  csv: string;
  /** Each account the file names, with how many rows it has and a likely match. */
  sources: { name: string; rows: number; suggestedAccountId: string | null }[];
  accounts: { id: string; name: string }[];
  /** Every date in the file reads both ways, so the person is asked. */
  needsDateOrder: boolean;
  dateSamples: string[];
  startingBalances: number;
  error?: string | null;
}

/**
 * IMPORT-1 · The step between reading a YNAB or Actual Budget export and
 * importing it: which Pathayam account each of its accounts is. An account is
 * never created here — one with no counterpart yet is left out until it is
 * added, and the file imported again (re-importing adds nothing twice).
 */
export function renderBudgetAppMapping(opts: BudgetAppPrompt): SafeHtml {
  return html`
    <h1>Import from ${opts.appName}</h1>
    <p class="muted">
      This is an export from ${opts.appName}. Its transactions come across into
      Review, where they are checked for duplicates and against your rules,
      like any statement.
    </p>
    ${when(opts.error, () => html`<p class="notice notice-error">${opts.error}</p>`)}

    <section class="card">
      <h2>Budget assignments are not imported</h2>
      <p>
        Only transactions come across. What ${opts.appName} had assigned to each
        category was worked out against its own balances and months; copied
        into your envelopes it would count the same money twice and overwrite
        the plan you have made here. Once the transactions are in, assign from
        Ready to Assign as usual.
      </p>
      ${when(opts.startingBalances > 0, () => html`
        <p class="faint">
          ${opts.startingBalances === 1 ? "One starting-balance row is" : `${opts.startingBalances} starting-balance rows are`}
          left out too: each Pathayam account already has its own opening balance.
        </p>
      `)}
    </section>

    <form method="post" action="/import/budget-app" class="card">
      <input type="hidden" name="file_name" value="${opts.fileName}">
      <textarea name="csv" hidden>${opts.csv}</textarea>

      <h2>Which account is which?</h2>
      <p class="field-hint" style="margin-top:-.25rem">
        Pick the Pathayam account for each of ${opts.appName}'s, or leave one
        out. A transfer between two accounts you bring across becomes a
        transfer here, not an expense on each side. No account is created for
        you: add a missing one first, then import the file again.
      </p>
      ${opts.sources.map((source, i) => html`
        <div class="field">
          <label for="account_${i}">${source.name}
            <span class="faint">· ${source.rows} ${source.rows === 1 ? "row" : "rows"}</span></label>
          <select id="account_${i}" name="account_${i}" required>
            <option value="" ${raw(source.suggestedAccountId ? "" : "selected")} disabled>Choose…</option>
            <option value="skip">Leave this account out</option>
            ${opts.accounts.map((a) => html`
              <option value="${a.id}" ${raw(a.id === source.suggestedAccountId ? "selected" : "")}>${a.name}</option>
            `)}
          </select>
        </div>
      `)}

      ${when(opts.needsDateOrder, () => html`
        <fieldset>
          <legend>How are the dates written?</legend>
          <p class="field-hint" style="margin-top:0">
            Every date in this file has a day of 12 or under
            (${opts.dateSamples.join(", ")}), so it reads either way round and
            the file alone cannot say which. ${opts.appName} writes dates in
            the format chosen in its settings.
          </p>
          <label><input type="radio" name="date_order" value="dd-mm-yyyy" required>
            Day first — 31/08/2026</label>
          <label><input type="radio" name="date_order" value="mm-dd-yyyy" required>
            Month first — 08/31/2026</label>
        </fieldset>
      `)}

      <p class="field-hint">
        Categories are matched to envelopes by name — "Group: Category" first,
        then the category alone when only one envelope has it. Anything
        unmatched waits in Review for you to choose.
      </p>
      <button class="button-primary" type="submit">Import the transactions</button>
    </form>
  `;
}

export function renderImport(opts: {
  accounts: Account[];
  batches: ImportBatch[];
  profiles: { id: string; name: string; last_used_at: string | null }[];
  /** F28.2: the pointer disappears with the module rather than 404ing. */
  casEnabled: boolean;
  /**
   * PLAN-1 · Which of the three ways in this deployment offers. Omitted is all
   * of them. The paste box takes both a bank CSV and a YNAB or Actual export,
   * so it shows when either is on and says only what it will take.
   */
  ways?: { csv: boolean; pdf: boolean; budgetApp: boolean };
  /** `04` §3.3 · What each bank puts on its statement password. */
  banks: { id: string; name: string; passwordHint: string }[];
  error?: string | null;
  /**
   * IMP-19 · A statement PDF that would open with the card's digits: the form
   * comes back with its account still chosen and a box for them. Nothing typed
   * is put back — the digits box and the password box come back empty.
   */
  pdf?: { accountId: string; askDigits: 4 | 6; error: string } | null;
  /** UI-92 · The account picked on a PDF upload that was refused, so the form comes back on it. */
  pdfAccountId?: string | null;
  /** IMPORT-2 · The most rows one file may bring in, said before it is chosen. */
  rowLimit?: number;
  /**
   * td 06-12 · The CSV form as it was sent, when it comes back with a refusal:
   * the account stays chosen and the pasted text and file name stay typed. A
   * browser will not put a chosen file back, so that is chosen again.
   */
  csv?: { accountId: string; text: string; fileName: string } | null;
  preview?: {
    accountId: string;
    fileName: string;
    headers: string[];
    rows: number;
    errors: { rowNumber: number; cells: string[]; reason: string }[];
  } | null;
}): SafeHtml {
  const ways = opts.ways ?? { csv: true, pdf: true, budgetApp: true };
  return html`
    <h1>Import a statement</h1>
    <!-- td 06-12 · Under the heading: below the PDF card it was off the first screen of a phone. -->
    ${when(opts.error, () => html`<p class="notice notice-error" role="alert" id="import-error">${opts.error}</p>`)}
    ${when(ways.pdf, () => html`
    <section class="card">
      <h2>A statement PDF</h2>
      <p class="faint" style="margin-top:-.25rem">
        HDFC, ICICI, Axis and SBI are recognised automatically. Anything else
        still works — you name its columns once and it is remembered.
      </p>
      ${when(opts.pdf, () => html`<p class="notice notice-error" role="alert">${opts.pdf!.error}</p>`)}
      <form method="post" action="/import/pdf" enctype="multipart/form-data">
        <input type="hidden" name="preview" value="1">
        <div class="field">
          <label for="pdf-account">Which account?</label>
          <select id="pdf-account" name="account_id" required>
            ${opts.accounts.map((a) => html`<option value="${a.id}" ${raw(a.id === (opts.pdf?.accountId ?? opts.pdfAccountId) ? "selected" : "")}>${a.nickname || a.name}</option>`)}
          </select>
        </div>
        <div class="field">
          <label for="pdf-file">The statement</label>
          <input id="pdf-file" name="statement" type="file" accept="application/pdf,.pdf" required>
        </div>
        ${when(opts.pdf, () => html`
          <div class="field">
            <label for="pdf-card-digits">The card number's ${opts.pdf!.askDigits === 6 ? "last six" : "last four"} digits</label>
            <input id="pdf-card-digits" name="card_digits" inputmode="numeric" autocomplete="off"
                   spellcheck="false" maxlength="11" minlength="${opts.pdf!.askDigits}"
                   required autofocus>
            <p class="field-hint">
              As printed on the card. Once the statement opens with them they are
              saved on the card's account, so the next one — uploaded or from
              Gmail — opens by itself. Up to eight digits are kept.
            </p>
          </div>
        `)}
        <div class="field">
          <label for="pdf-password">Its password</label>
          <input id="pdf-password" name="password" type="password"
                 autocomplete="off" spellcheck="false">
          <p class="field-hint">Leave empty if it opens without one. It is never saved.</p>
          <details style="margin-top:.4rem">
            <summary class="faint">What is my statement password?</summary>
            <ul class="faint">
              ${opts.banks.map((b) => html`<li><strong>${b.name}</strong> — ${b.passwordHint}</li>`)}
            </ul>
            <p class="faint">
              These are what each bank's own email says. If none of them work,
              check the email the statement arrived in.
            </p>
          </details>
        </div>
        <button class="button-primary" type="submit">Read it</button>
      </form>
    </section>
    `)}

    ${when(opts.casEnabled && ways.csv, () => html`
      <p class="muted">
        This page reads bank and card statements as CSV. A
        <a href="/portfolio/cas">CDSL CAS</a> — the monthly one covering your
        mutual funds — is a PDF and goes in over there.
      </p>
    `)}

    ${when(ways.csv || ways.budgetApp, () => html`
    <form method="post" action="/import" class="card" enctype="multipart/form-data">
      <input type="hidden" name="preview" value="1">
      <div class="field">
        <label for="account_id">Which account is this statement for?</label>
        <select id="account_id" name="account_id" required>
          ${opts.accounts.map((a) => html`<option value="${a.id}" ${raw(a.id === opts.csv?.accountId ? "selected" : "")}>${a.nickname || a.name}</option>`)}
        </select>
      </div>

      <div class="field">
        <label for="csv">${ways.csv ? "Paste the CSV" : "Paste the YNAB or Actual Budget export"}</label>
        <textarea id="csv" name="csv" rows="8"
                  placeholder="Date,Narration,Withdrawal Amt.,Deposit Amt.&#10;01-08-2026,SALARY,,145000.00">${opts.csv?.text ?? ""}</textarea>
        ${when(ways.csv, () => html`
        <p class="field-hint">
          The columns are worked out from the header row, wherever it happens to be.
          Separate debit and credit columns, a single signed column, Indian grouping and
          Cr/Dr suffixes are all understood.
        </p>
        `)}
        <label for="csv_file" style="margin-top:.6rem">Or choose the file</label>
        <input id="csv_file" name="csv_file" type="file"
               accept=".csv,.txt,.tsv,text/csv,text/plain,text/tab-separated-values">
        <p class="field-hint">
          A chosen file is used instead of anything pasted. UTF-8 and Excel's
          UTF-16 “Unicode text” both read.
        </p>
        ${when(ways.budgetApp, () => html`
        <p class="field-hint">
          Moving from YNAB or Actual Budget? Paste its transaction export here.
          It is recognised by its columns, and the next step asks which of your
          accounts each of its accounts is. Transactions only — budget
          assignments are not imported.
        </p>
        `)}
      </div>

      <div class="field">
        <label for="file_name">File name <span class="faint">(optional)</span></label>
        <input id="file_name" name="file_name" placeholder="hdfc-august.csv" value="${opts.csv?.fileName ?? ""}">
      </div>

      <button class="button-primary" type="submit">Read it</button>
      <p class="field-hint">
        Nothing is written yet: the next screen counts what this file would add, and nothing is
        imported until you say so.
        ${when(opts.rowLimit, () => html`
          One file can bring in up to ${opts.rowLimit!.toLocaleString("en-IN")} rows; split a
          longer one by date range.
        `)}
      </p>
    </form>
    `)}

    ${when(opts.profiles.length > 0, () => html`
      <section class="card">
        <h2>Saved column mappings</h2>
        <p class="faint" style="margin-top:-.25rem">
          Recognised automatically by their column names, so a file from one of
          these banks imports without setting anything up.
        </p>
        ${opts.profiles.map(
          (p) => html`
            <form method="post" action="/import/profiles/${p.id}/delete"
                  class="row-between" style="padding:.4rem 0;border-top:1px solid var(--border)">
              <span>
                ${p.name}
                ${when(p.last_used_at, () => html`
                  <span class="faint">· last used ${formatDate(p.last_used_at!.slice(0, 10))}</span>
                `)}
              </span>
              <button class="button-small button-quiet" type="submit">Forget</button>
            </form>
          `,
        )}
      </section>
    `)}

    ${when(opts.batches.length > 0, () => html`
      <section class="card">
        <h2>Import log</h2>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">File</th>
                <th scope="col" class="num">Read</th>
                <th scope="col" class="num">Staged</th>
                <th scope="col" class="num">Duplicates</th>
                <th scope="col" class="num">Errors</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              ${opts.batches.map(
                (b) => html`
                  <tr>
                    <td>${formatDate(b.created_at.slice(0, 10))}</td>
                    <td>${b.file_name ?? b.adapter}</td>
                    <td class="num">${b.rows_read}</td>
                    <td class="num">${b.created_count}</td>
                    <td class="num">${b.duplicate_count}</td>
                    <td class="num">${b.error_count}</td>
                    <td>
                      ${b.undone_at
                        ? html`<span class="chip">undone</span>`
                        : html`
                            <form method="post" action="/import/undo">
                              <input type="hidden" name="batch_id" value="${b.id}">
                              <button class="button-small" type="submit">Undo</button>
                            </form>
                          `}
                    </td>
                  </tr>
                `,
              )}
            </tbody>
          </table>
        </div>
        <p class="field-hint">
          Undoing removes only what that import created, and leaves anything you've
          edited since — those are listed rather than discarded.
        </p>
      </section>
    `)}
  `;
}
