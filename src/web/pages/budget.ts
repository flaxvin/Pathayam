/**
 * S1 · The budget screen. Everything else in the app is subordinate to this.
 *
 * The one hard layout requirement is F3.6: Ready to Assign must be visible at
 * all times, on every viewport, without scrolling — hence the sticky bar.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, formatCompact, speakPaise, type Paise } from "../../core/money.ts";
import {
  formatMonth, addMonths, formatDate, daysBetween, ordinal,
  type MonthKey, type IsoDate,
} from "../../core/dates.ts";
import type { BudgetView, CategoryView, GroupView } from "../viewmodel.ts";
import { PUT_IT_DOWN_TO_ME, PUT_IT_DOWN_TO_ME_HINT } from "../../domain/standing.ts";
import { cameWithTheCard } from "../../domain/card-shortfall.ts";

export function renderBudget(
  view: BudgetView, digest?: SafeHtml, opts: { reports?: boolean; setupComplete?: boolean } = {},
): SafeHtml {
  /*
   * UI-45 · Adding a credit card creates its "Credit Card Payments" group, and
   * that alone used to hide the empty state and its "Start from a template"
   * button, though no template had run. While every group is a system one and
   * setup has not been done, the offer stays.
   */
  const onlySystemGroups = view.groups.length > 0 && view.groups.every((g) => g.kind !== "normal");
  const offerTemplate = onlySystemGroups && opts.setupComplete !== true;
  const page = html`
    ${renderMonthBar(view.month, view.currentMonth, view.firstMonth)}
    ${renderReadyToAssign(view)}
    <!-- F14.3 as errata E12 leaves it: the digest on next open, in the one
         place everyone lands. -->
    ${digest ?? html``}
    ${when(view.futureCaveat, () => html`
      <p class="notice notice-info">
        This month is <strong>${view.futureCaveat}</strong> — no income has been assumed that
        hasn't arrived yet.
      </p>
    `)}
    ${renderCardWarnings(view)}
    ${when(offerTemplate, () => renderTemplateOffer())}
    ${when(view.groups.length > 0, () => renderFilter())}
    ${view.groups.length === 0 ? renderEmptyState() : renderGroups(view)}
    ${renderFooterActions(view)}
  `;
  /*
   * PLAN-1 · A category's name drills into its transactions on Query. Without
   * the reports module, Search answers the same filter — it is the same screen,
   * and it is core — so the drill-down survives the module going.
   */
  return opts.reports === false
    ? raw(String(page).replaceAll('href="/query?', 'href="/search?'))
    : page;
}

/**
 * B87 · Find a category without scrolling past thirty others.
 *
 * Thirty-four categories is seven screens on a phone, and the answer to "how
 * much is left for groceries" was to scroll until you saw it. Groups collapse,
 * which helps once you know where you are going, and does not help at all when
 * you are looking for one envelope in the middle of the month.
 *
 * Filtering happens on the client so it responds to each keystroke — a round
 * trip per letter would be worse than scrolling. Nothing is stored (R35); it is
 * a lens on what is already on screen, and it resets whenever the page does.
 */
function renderFilter(): SafeHtml {
  return html`
    <div class="budget-filter">
      <label class="sr-only" for="budget-filter">Find a category</label>
      <input id="budget-filter" type="search" autocomplete="off"
             placeholder="Find a category…" data-budget-filter>
      <label class="budget-filter-toggle">
        <input type="checkbox" data-budget-underfunded>
        Only what needs money
      </label>
      <p class="faint" data-budget-filter-count hidden></p>
    </div>
  `;
}

function renderMonthBar(month: MonthKey, currentMonth: MonthKey, firstMonth: MonthKey): SafeHtml {
  // F3.7: navigable back to the first month with data, and forward 24 months.
  // WEBUX-3 · "Back to the first month" was only a comment: ‹ walked on to
  // 1899-12 and beyond, and every month it reached took an assignment.
  const previous = addMonths(month, -1);
  const next = addMonths(month, 1);
  return html`
    <div class="row-between" style="margin-bottom:.75rem">
      <!--
        The month is this screen's title, so it is the screen's heading. Every
        other page has an h1 and the budget — the page the app opens on — had
        none at all: a screen reader announced a list of links and figures under
        no heading, and the document outline began at h2.
      -->
      <nav class="month-switch" aria-label="Month">
        ${month > firstMonth
          ? html`<a href="?month=${previous}" rel="prev" aria-label="Go to ${formatMonth(previous)}">‹</a>`
          : html`<span style="min-width:var(--tap)" aria-hidden="true"></span>`}
        <h1 class="month-name">${formatMonth(month)}</h1>
        <a href="?month=${next}" rel="next" aria-label="Go to ${formatMonth(next)}">›</a>
      </nav>
      ${when(month !== currentMonth, () => html`
        <a class="button button-small button-quiet" href="?month=${currentMonth}">Back to this month</a>
      `)}
    </div>
  `;
}

function renderReadyToAssign(view: BudgetView): SafeHtml {
  const rta = view.monthState.readyToAssign;
  const state = view.monthState.rtaState;

  // R2's three display states. Each carries a word as well as a colour (A2).
  const wording =
    state === "negative"
      ? "You've assigned more than you have — move some back."
      : state === "zero"
        ? "Every rupee has a job."
        : "Still to assign.";

  /*
   * MOBILE-1 · On a phone the whole card was sticky, and at 311px it covered
   * the top half of every scroll: room for three envelopes between it and the
   * bottom bar. F3.6 asks for the figure to stay in view, not the paragraph
   * under it. So below 760px the pinned bar carries the figure and its
   * wording only, and the rest follows it as an ordinary block that scrolls
   * away. Desktop renders the wide copy and is unchanged.
   */
  return html`
    <section class="rta-bar rta-${state}" aria-labelledby="rta-label">
      <div class="row-between">
        <div>
          <div class="rta-label" id="rta-label">Ready to Assign</div>
          <div class="rta-figure">
            <span aria-hidden="true">${formatPaise(rta)}</span>
            <span class="sr-only">${speakPaise(rta)}</span>
          </div>
          <div class="rta-secondary muted">
            ${wording}
            <!-- F25.10: every computed figure carries an explain affordance. -->
            <a class="explain-link" data-explain href="/explain/ready-to-assign?month=${view.month}${raw(inBudget(view.budgetId))}">
              How is this worked out?
            </a>
          </div>
        </div>
        <div class="rta-aside rta-wide">${renderRtaChips(view)}
          <div class="faint">${view.buffer.reading}</div>
        </div>
      </div>
      <div class="rta-wide">${renderRtaUnderfunded(view)}</div>
    </section>
    <div class="rta-details rta-narrow">
      ${renderRtaChips(view)}
      ${when(view.underfunded.categoryCount > 0, () => html`
        <p class="rta-secondary">
          <a href="#first-underfunded">
            ${formatPaise(view.underfunded.amount)} underfunded across
            ${view.underfunded.categoryCount}
            ${view.underfunded.categoryCount === 1 ? "category" : "categories"}
          </a>
        </p>
        ${when(view.nextIncome, () => html`<p class="faint rta-secondary">
          Your next income, ${view.nextIncome!.label}, is ${whenItArrives(view.nextIncome!.date, view.today)}.
        </p>`)}
      `)}
      <p class="faint rta-secondary">${view.buffer.reading}</p>
      ${when(view.underfunded.categoryCount > 0, () => html`
        <div class="rta-actions">
          <a class="button" href="/auto-assign?month=${view.month}${raw(inBudget(view.budgetId))}">Auto-assign</a>
          <button class="button" type="submit" form="fill-last-month">Fill from last month</button>
        </div>
      `)}
    </div>
    ${when(view.underfunded.categoryCount > 0, () => html`
      <form id="fill-last-month" method="post" action="/copy-last-month" hidden>
        <input type="hidden" name="month" value="${view.month}">
        ${when(view.budgetId, () => html`<input type="hidden" name="budget" value="${view.budgetId}">`)}
      </form>
    `)}
    ${when(view.fullyFunded, () => html`
      <p class="notice notice-success rta-narrow">
        Fully funded — every target met and nothing left to assign.
      </p>
    `)}
  `;
}

/** The held and committed chips, in whichever copy of the card is showing. */
function renderRtaChips(view: BudgetView): SafeHtml {
  return html`
    ${when(view.monthState.heldForNextMonth > 0, () => html`
      <div class="chip chip-info rta-chip">
        ${formatPaise(view.monthState.heldForNextMonth)} held for next month
      </div>
    `)}
    <!-- 15 §3.2 · Part of this budget's means is a commitment rather than
         cash in an account, and the figure says so rather than folding the
         two together silently. -->
    ${when(view.monthState.dueFromOtherBudgets > 0, () => html`
      <div class="chip chip-info rta-chip">
        <a href="/household">
          ${formatPaise(view.monthState.dueFromOtherBudgets)} committed by members
        </a>
      </div>
    `)}
  `;
}

/** The desktop card's underfunded line, as it always read. */
function renderRtaUnderfunded(view: BudgetView): SafeHtml {
  return html`
    ${when(view.underfunded.categoryCount > 0, () => html`
      <p class="rta-secondary">
        <a href="#first-underfunded">
          ${formatPaise(view.underfunded.amount)} underfunded across
          ${view.underfunded.categoryCount}
          ${view.underfunded.categoryCount === 1 ? "category" : "categories"}
        </a>
        <!-- N5: an alarm and a schedule differ by a date. This is the date. -->
        ${when(view.nextIncome, () => html`<span class="faint">
          · your next income, ${view.nextIncome!.label},
          is ${whenItArrives(view.nextIncome!.date, view.today)}
        </span>`)}
        ·
        <a href="/auto-assign?month=${view.month}${raw(inBudget(view.budgetId))}">Auto-assign</a>
        ·
        <!-- F3.9: budget like last month, then adjust. -->
        <button class="linkish" type="submit" form="fill-last-month">Fill from last month</button>
      </p>
    `)}
    ${when(view.fullyFunded, () => html`
      <p class="notice notice-success" style="margin:.6rem 0 0">
        Fully funded — every target met and nothing left to assign.
      </p>
    `)}
  `;
}

/** R6 / F8.3: the shortfall stated in words, not as a bare number (03 §7). */
/**
 * BUDGET-2 · Which budget a link from this page is about.
 *
 * The explain popover and the Move money page each built their own view of
 * "every budget at once", so on the household's page they printed a Ready to
 * Assign that included another member's private account — a figure that
 * disagreed with the one it claimed to explain, and disclosed the difference.
 * The routes now resolve the budget like every other budget screen; the link
 * names it so a second tab left on another budget cannot change the answer.
 */
function inBudget(budgetId: string | null): string {
  return budgetId ? `&budget=${encodeURIComponent(budgetId)}` : "";
}

function renderCardWarnings(view: BudgetView): SafeHtml {
  const unfunded = view.cards.filter((c) => c.unfunded > 0);
  if (unfunded.length === 0) return raw("");

  return html`
    ${unfunded.map((card) => {
      const category = [...view.categories.values()].find((c) => c.paymentAccountId === card.accountId);
      return html`
        <p class="notice notice-warning">
          <strong>${formatPaise(card.unfunded)}</strong> of your ${category?.name ?? "card"}
          balance isn't funded yet.
          <!-- N7: a shortfall with no spending behind it says so, or it reads as
               a broken warning and then as wallpaper. -->
          ${when(cameWithTheCard(card), () => html`${cameWithTheCard(card)!}`)}
          <a href="/move?to=${category?.id ?? ""}&amount=${(card.unfunded / 100).toFixed(2)}&month=${view.month}${raw(inBudget(view.budgetId))}">
            Fund it
          </a>
        </p>
      `;
    })}
  `;
}

/**
 * N5 · "on the 26th", "tomorrow", "on 03-10-2026".
 *
 * Within the month being looked at, the day alone is how a household says it,
 * and the month is already the heading of the screen. Beyond it, the whole date,
 * because "the 3rd" three weeks out is a different kind of answer.
 */
function whenItArrives(date: IsoDate, today: IsoDate): string {
  const days = daysBetween(today, date);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (date.slice(0, 7) === today.slice(0, 7)) return `on the ${ordinal(Number(date.slice(8, 10)))}`;
  return `on ${formatDate(date)}`;
}

/**
 * The groups, with one anchor between them: the first underfunded row on the
 * page claims it and every row after it does not, which is what "first" means.
 */
function renderGroups(view: BudgetView): SafeHtml {
  let taken = false;
  const claim = (): boolean => (taken ? false : (taken = true));
  return html`${view.groups.map((g) => renderGroup(g, view.month, claim))}`;
}

function renderGroup(group: GroupView, month: MonthKey, claimAnchor?: () => boolean): SafeHtml {
  return html`
    <details class="category-group" open>
      <summary>
        <span>${group.name}</span>
        <span class="group-totals">
          <span>Assigned ${formatCompact(group.assigned)}</span>
          <span>Balance ${formatCompact(group.balance)}</span>
        </span>
      </summary>
      ${group.categories.map((c) => renderCategoryRow(c, month, claimAnchor))}
      ${when(group.categories.length === 0, () => html`
        <p class="faint" style="padding:.75rem 1rem">Nothing in this group yet.</p>
      `)}
    </details>
  `;
}

/**
 * B125 · "First underfunded" has to be the first one.
 *
 * Every underfunded row carried `id="first-underfunded"` — twenty-seven of them
 * on the demo's budget screen. Duplicate ids are invalid, and the link that
 * jumps to them ("₹2,09,253 underfunded across 33 categories") lands on
 * whichever the browser decides is first, which is not necessarily the first on
 * the page. One flag, set by the first row that claims it.
 */
function renderCategoryRow(
  category: CategoryView, month: MonthKey, claimAnchor?: () => boolean,
): SafeHtml {
  const { state, progress } = category;
  const anchor =
    progress && progress.underfunded > 0 && claimAnchor?.() ? ' id="first-underfunded"' : "";
  // B87 · What "needs money" means, decided here rather than inferred from a
  // class name in the client: short of its target, or already overspent.
  const needsMoney = (progress?.underfunded ?? 0) > 0 || state.balance < 0;

  return html`
    <div class="category-row ${category.stateClass}"${raw(anchor)}
         data-category-name="${category.name}"${raw(needsMoney ? " data-needs-money" : "")}>
      <div class="category-name">
        <!-- B55: the name drills into this category's transactions (F10.2), a
             real page. "Explain this number" stays on the balance, as a popover.
             (It used to link straight to the bare explain fragment, which
             navigated to an unstyled page.) -->
        <a href="/query?category=${category.id}&period=this-month">${category.name}</a>
      </div>

      <div class="category-meta">
        <span class="chip">${category.stateLabel}</span>
        ${when(progress, () => renderTargetBar(progress!, state.assigned))}
        <!-- MOBILE-1 · On a phone "Spent" moves into this line so the balance can
             share the name's line: one row of figures instead of two. -->
        <span class="faint spent-inline">Spent ${formatPaise(-state.activity)}</span>
        <!-- UI-11 · Below zero, a payment envelope has paid the card more than
             it held, and "settles the balance" beside "Cover ₹X" read as money
             still owed on a card that owed nothing. -->
        ${when(category.isPaymentCategory, () => html`
          <span class="faint">${state.balance < 0
            ? `Paid ${formatPaise(-state.balance as Paise)} more than was set aside for this card — cover it from another envelope`
            : "Settles this card's balance"}</span>
        `)}
        ${when(Boolean(category.commitsToBudgetId), () => html`
          <span class="faint">
            ${state.balance < 0
              ? `${formatPaise(-state.balance as Paise)} more of the household's spending was paid from your money than you put aside`
              : state.balance > 0
                ? "Committed to the household, not yet gone out"
                : "Square with the household"}
          </span>
        `)}
        ${when(category.needsCover, () => html`
          <!--
            R5: no more than two taps from a red category. 15 §4A.2: on a
            commitment envelope the same action means something else entirely —
            not covering an overspend but deciding your share was larger — so it
            says that instead.
          -->
          <a class="button button-small ${category.commitsToBudgetId ? "" : "button-danger"}"
             href="/move?to=${category.id}&amount=${(-state.balance / 100).toFixed(2)}&month=${month}${raw(inBudget(category.budgetId))}"
             ${raw(category.commitsToBudgetId ? `title="${PUT_IT_DOWN_TO_ME_HINT}"` : "")}>
            ${category.commitsToBudgetId
              ? `${PUT_IT_DOWN_TO_ME} · ${formatPaise(-state.balance as Paise)}`
              : `Cover ${formatPaise(-state.balance as Paise)}`}
          </a>
        `)}
      </div>

      <div class="assign-cell">
        <form method="post" action="/assign" data-reload-on-success="true">
          <input type="hidden" name="month" value="${month}">
          <input type="hidden" name="category_id" value="${category.id}">
          <label class="sr-only" for="assign-${category.id}">
            Assigned to ${category.name}
          </label>
          <input id="assign-${category.id}" name="amount" data-assign-input
                 type="text" inputmode="decimal" autocomplete="off"
                 value="${state.assigned === 0 ? "" : (state.assigned / 100).toFixed(2)}"
                 placeholder="0.00">
          <noscript><button class="button-small" type="submit">Assign</button></noscript>
        </form>
      </div>

      <div class="category-balance">
        <a class="explain-link" data-explain
           href="/explain/category/${category.id}?month=${month}"
           title="${formatPaise(state.balance)}">
          <span aria-hidden="true">${formatPaise(state.balance)}</span>
          <span class="sr-only">Balance ${speakPaise(state.balance)}. Explain this number.</span>
        </a>
        <div class="faint spent-wide">Spent ${formatPaise(-state.activity)}</div>
      </div>
    </div>
  `;
}

function renderTargetBar(
  progress: { needed: Paise; underfunded: Paise; state: string },
  assignedThisMonth: Paise,
): SafeHtml {
  /*
   * D8a · Up to the target, what is covered is needed − underfunded. Past it,
   * that sum stops at the target, so ₹1,000 assigned against ₹700 read
   * "Over-funded ₹700 of ₹700" — the label and the figure disagreeing. Past the
   * target the figure is what was actually assigned; the bar still stops full.
   */
  const assigned = progress.state === "over-funded"
    ? assignedThisMonth
    : progress.needed - progress.underfunded;
  const percent = progress.needed > 0 ? Math.min(100, Math.round((assigned / progress.needed) * 100)) : 100;
  const className =
    progress.state === "unfunded" ? "unfunded" : progress.state === "partial" ? "partial" : "";

  return html`
    <span class="target-bar ${className}" role="img"
          aria-label="${percent}% of this month's target assigned">
      <span style="width:${percent}%"></span>
    </span>
    <span class="faint">
      ${formatPaise(assigned)} of ${formatPaise(progress.needed)}
    </span>
  `;
}

function renderFooterActions(view: BudgetView): SafeHtml {
  return html`
    <div class="card">
      <div class="row" style="flex-wrap:wrap">
        <a class="button" href="/auto-assign?month=${view.month}${raw(inBudget(view.budgetId))}">Auto-assign this month</a>
        <a class="button" href="/move?month=${view.month}${raw(inBudget(view.budgetId))}">Move money</a>
        <a class="button" href="/hold?month=${view.month}${raw(inBudget(view.budgetId))}">Hold for next month</a>
        <a class="button button-quiet" href="/categories">Manage categories</a>
      </div>
    </div>
  `;
}

/**
 * 03 §5: the empty budget is not a blank grid. One call to action, with the
 * starting-template offer.
 */
function renderTemplateOffer(): SafeHtml {
  return html`
    <div class="card empty-state" data-template-offer>
      <h2>No categories of your own yet</h2>
      <p>Start from a template for the usual household envelopes, or add categories one by one.</p>
      <p><a class="button button-primary" href="/setup">Start from a template</a></p>
    </div>
  `;
}

function renderEmptyState(): SafeHtml {
  return html`
    <div class="card empty-state">
      <div class="empty-icon" aria-hidden="true">◧</div>
      <h2>Nothing to budget yet</h2>
      <p>Add your first account and its current balance, and Ready to Assign becomes a real number.</p>
      <p>
        <a class="button button-primary" href="/accounts/new">Add your first account</a>
        <a class="button" href="/setup">Start from a template</a>
      </p>
    </div>
  `;
}
