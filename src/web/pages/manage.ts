/**
 * S5 · More hub · F5 payees · F6 rules editor · F3 categories · J1 first run.
 *
 * The rules editor doubles as a batch editor (F6.6) and can be tested against
 * history before saving (F6.7) — both because a rule the household cannot
 * predict is a rule they will not trust, and N9 forbids presenting a heuristic
 * as a fact.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate, type IsoDate } from "../../core/dates.ts";
import type { Rule, RuleStage, RuleSubject } from "../../import/rules.ts";
import { pathAvailable, type Features } from "../../features.ts";

// ---------------------------------------------------------------------------
// S5 · The More hub
// ---------------------------------------------------------------------------

export function renderMore(features: Features): SafeHtml {
  /*
   * PLAN-1 · An entry whose page this deployment does not serve is left out,
   * and a group left with nothing is not drawn: a heading over an empty card
   * is a module that has been switched off announcing itself.
   */
  const group = (title: string, all: [string, string, string][]) => {
    const items = all.filter(([href]) => pathAvailable(href, features));
    return items.length === 0 ? raw("") : html`
    <section class="card">
      <h2>${title}</h2>
      ${items.map(
        ([href, label, blurb]) => html`
          <a href="${href}" style="display:block;padding:.6rem 0;border-top:1px solid var(--border);text-decoration:none;color:inherit">
            <strong style="color:var(--accent)">${label}</strong>
            <div class="faint">${blurb}</div>
          </a>
        `,
      )}
    </section>
  `;
  };

  /*
   * B116 · This is the sidebar, for a phone.
   *
   * Below 900px the sidebar is not rendered at all, so *More* is the only way to
   * anything the five-item bottom bar has no room for — and it had drifted out
   * of step: Household, Overview, Portfolio, Allocation, Net worth and
   * Valuations were on the sidebar and on no mobile surface, six screens a phone
   * could not reach.
   *
   * It now carries the sidebar's own groups, in the sidebar's own order, under
   * the sidebar's own words — Analyse, then Manage — so somebody who has used
   * the app on a laptop finds the same things in the same place on a phone, and
   * a new entry on one side is an obvious omission on the other.
   */
  return html`
    <h1>More</h1>

    ${group("Analyse", [
      ["/household", "The household's money", "Who has put in what, and squaring up"],
      ["/overview", "Overview", "Runway, what is due soon, the month at a glance"],
      ["/cards", "Cards", "Which one is due next, and is it funded"],
      ["/reports", "Reports", "Income against spending, and where it goes"],
      ["/query", "Query", "One table, filtered and grouped however you like"],
      ["/schedules", "Schedules & cashflow", "Will you make it to the 30th?"],
      ["/goals", "Goals", "Long-horizon savings, kept off the monthly grid"],
      ["/insurance", "Insurance", "Every policy, and which renewal is due next"],
      ["/ledgers", "Ledgers", "Chit funds, pay for domestic help, and the gift register"],
      ["/tax", "Tax", "This year's estimate, under both regimes"],
    ])}

    ${group("Debt", [
      ["/loans", "Loans", "What each one really costs, and what prepaying buys"],
      ["/loans/what-if", "Prepayment calculator", "Model it before committing a rupee"],
      ["/family", "Lending in the family", "Lent and borrowed, without interest maths"],
    ])}

    ${group("Invested", [
      ["/portfolio", "Portfolio", "Holdings as units, with XIRR and what they cost"],
      ["/portfolio/allocation", "Allocation", "By class, geography and currency"],
      ["/portfolio/jewellery", "Gold jewellery", "Each piece by weight and karat, at the day's gold rate"],
      ["/portfolio/valuations", "Valuations", "Every hand-valued pot, updated in one sitting"],
      ["/net-worth", "Net worth", "Everything owned against everything owed"],
      ["/handbook", "Family handbook", "Who holds what, the nominees, and where the papers are"],
      ["/fire", "Independence", "How far invested savings are from covering spending"],
    ])}

    ${group("Manage", [
      ["/payees", "Payees", "Merge duplicates; every raw string is kept"],
      ["/rules", "Rules", "Automate categorisation, testable before you save"],
      ["/categories", "Categories", "Rename, reorder, hide"],
      ["/import", "Import", "Statements in, review queue out"],
      ["/activity", "Activity", "Every change, and the undo for it"],
      ["/health", "Health", "The page you open at 2am"],
      ["/settings", "Settings", "Household, appearance, devices"],
      ["/tokens/ai", "Connect an AI", "Ask Claude, ChatGPT or Gemini about your budget, read-only"],
      ["/tokens", "API tokens", "For your own scripts, scoped and revocable"],
    ])}

    ${group("Once a month", [
      ["/months", "Close the month", "What it did, and whether the next one is funded"],
    ])}
  `;
}

// ---------------------------------------------------------------------------
// F5 · Payees
// ---------------------------------------------------------------------------

export interface PayeeRow {
  id: string;
  name: string;
  count: number;
  total: Paise;
  lastSeen: IsoDate | null;
  aliases: string[];
  usualCategory: string | null;
}

export function renderPayees(rows: PayeeRow[]): SafeHtml {
  return html`
    <h1>Payees</h1>
    <p class="muted">
      Every raw string the bank has ever used for a payee is kept, so a cleaned
      name never loses what it came from.
    </p>

    ${rows.length === 0
      ? html`<div class="card empty-state"><p>No payees yet.</p></div>`
      : html`
          <section class="card">
            ${rows.map(
              (p) => html`
                <div style="padding:.6rem 0;border-top:1px solid var(--border)">
                  <div class="row-between">
                    <div>
                      <strong>${p.name}</strong>
                      ${when(p.usualCategory, () => html`<span class="chip">${p.usualCategory}</span>`)}
                      <div class="faint">
                        ${p.count} transactions · ${formatPaise(Math.abs(p.total))} total
                        ${when(p.lastSeen, () => html` · last ${formatDate(p.lastSeen!)}`)}
                      </div>
                      ${when(p.aliases.length > 0, () => html`
                        <div class="faint" style="word-break:break-all">
                          Also seen as: ${p.aliases.slice(0, 3).join(" · ")}
                        </div>
                      `)}
                    </div>
                  </div>
                </div>
              `,
            )}
          </section>

          <section class="card">
            <h2>Merge two payees</h2>
            <p class="faint" style="margin-top:-.25rem">
              All history and every raw string move across. Nothing is lost, and it
              can be undone.
            </p>
            <form method="post" action="/payees/merge">
              <div class="grid-2">
                <div class="field">
                  <label for="loser">Merge this one…</label>
                  <select id="loser" name="loser_id" required>
                    ${rows.map((p) => html`<option value="${p.id}">${p.name}</option>`)}
                  </select>
                </div>
                <div class="field">
                  <label for="winner">…into this one</label>
                  <select id="winner" name="winner_id" required>
                    ${rows.map((p) => html`<option value="${p.id}">${p.name}</option>`)}
                  </select>
                </div>
              </div>
              <button type="submit">Merge</button>
            </form>
          </section>
        `}
  `;
}

// ---------------------------------------------------------------------------
// F6 · Rules
// ---------------------------------------------------------------------------

export interface RuleRow extends Rule {
  timesApplied: number;
  /** N9 · What the app inferred it from, for a proposal. Null for hand-written rules. */
  because?: string | null;
  /** N9 · How many times the app saw the pattern. Null for hand-written rules. */
  strength?: number | null;
}

// ---------------------------------------------------------------------------
// N9 · A proposal list, strongest first
// ---------------------------------------------------------------------------

/**
 * Three years of filing produces forty-three proposals, and shown flat they are
 * not a list but a wall: every one individually reasonable, collectively
 * unusable, and the eye stops at four. One seen thirty-six times and one seen
 * three were the same size on the screen and in no particular order.
 *
 * So: the strongest handful, in the order the evidence puts them, and the rest
 * behind a number. The count is on the rule row, where a query can reach it.
 */
const PROPOSALS_SHOWN = 6;

export interface ProposedRule {
  id: string;
  name: string;
  because?: string | null;
  strength?: number | null;
}

export function renderProposals(proposals: ProposedRule[]): SafeHtml {
  const ranked = [...proposals].sort(
    (a, b) => (b.strength ?? 0) - (a.strength ?? 0) || a.name.localeCompare(b.name),
  );
  const rest = ranked.slice(PROPOSALS_SHOWN);
  return html`
    ${ranked.slice(0, PROPOSALS_SHOWN).map(proposalRow)}
    ${when(rest.length > 0, () => html`
      <details style="border-top:1px solid var(--border)">
        <summary style="padding:.75rem 0;cursor:pointer">
          ${rest.length} more, seen fewer times
        </summary>
        ${rest.map(proposalRow)}
      </details>
    `)}
  `;
}

function proposalRow(r: ProposedRule): SafeHtml {
  return html`
    <form method="post" action="/rules/confirm"
          class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
      <input type="hidden" name="rule_id" value="${r.id}">
      <span>
        ${r.name}
        <!-- N9: state what it was inferred from, never just the conclusion. -->
        ${when(r.because, () => html`<div class="faint">${r.because}</div>`)}
      </span>
      <span class="row">
        <button class="button-small button-primary" type="submit">Use it</button>
        <button class="button-small" type="submit" formaction="/rules/dismiss">No thanks</button>
      </span>
    </form>
  `;
}

/**
 * A condition's value as the household would type it: an amount in rupees,
 * since it is stored in paise, and anything else as it stands.
 */
export function conditionValueText(c: Rule["conditions"][number]): string {
  if ((c.field === "amount" || c.field === "absoluteAmount") && typeof c.value === "number") {
    return formatPaise(c.value as Paise, { symbol: false });
  }
  return String(c.value);
}

export function renderRules(opts: {
  rules: RuleRow[];
  proposed: RuleRow[];
  categories: { id: string; name: string }[];
  test?: {
    matched: number;
    samples: { before: RuleSubject; after: RuleSubject }[];
    categoryNames: Map<string, string>;
  } | null;
  draft?: { name: string; field: string; op: string; value: string; categoryId: string; stage: RuleStage } | null;
}): SafeHtml {
  return html`
    <h1>Rules</h1>
    <p class="muted">
      Rules propose; you confirm. Nothing here is applied to your ledger without
      passing through Review first, and a rule can be tried against your own
      history before you save it.
    </p>

    ${when(opts.proposed.length > 0, () => html`
      <section class="card">
        <h2>Proposed from what you've been doing <span class="chip">${opts.proposed.length}</span></h2>
        ${renderProposals(opts.proposed)}
      </section>
    `)}

    <section class="card">
      <h2>Add a rule</h2>
      <form method="post" action="/rules/new">
        <div class="field">
          <label for="rule-name">Name it</label>
          <input id="rule-name" name="name" required
                 value="${opts.draft?.name ?? ""}" placeholder="Swiggy → Eating out">
        </div>

        <fieldset>
          <legend>When</legend>
          <div class="grid-2">
            <div class="field">
              <label for="cond-field">This</label>
              <select id="cond-field" name="field">
                ${[
                  ["merchant", "the merchant"],
                  ["narration", "the bank's whole description"],
                  ["vpa", "the UPI address"],
                  ["channel", "the channel (UPI, NEFT, ATM…)"],
                  ["importedPayee", "the imported payee"],
                  ["absoluteAmount", "the amount"],
                  ["cardLast4", "the card's last four digits"],
                ].map(
                  ([value, label]) => html`
                    <option value="${value}" ${raw(opts.draft?.field === value ? "selected" : "")}>
                      ${label}
                    </option>
                  `,
                )}
              </select>
            </div>
            <div class="field">
              <label for="cond-op">…does this</label>
              <select id="cond-op" name="op">
                ${[
                  ["contains", "contains"], ["is", "is exactly"],
                  ["startsWith", "starts with"], ["matches", "matches a pattern"],
                  ["greaterThan", "is more than"], ["lessThan", "is less than"],
                ].map(
                  ([value, label]) => html`
                    <option value="${value}" ${raw(opts.draft?.op === value ? "selected" : "")}>${label}</option>
                  `,
                )}
              </select>
            </div>
          </div>
          <div class="field">
            <label for="cond-value">…this</label>
            <input id="cond-value" name="value" required value="${opts.draft?.value ?? ""}" placeholder="Swiggy">
            <p class="field-hint">
              Matching on the merchant rather than the whole description keeps the rule
              working when the order number changes — which it does every time.
            </p>
          </div>
        </fieldset>

        <fieldset>
          <legend>Then</legend>
          <div class="field">
            <label for="action-category">Put it in</label>
            <select id="action-category" name="category_id" required>
              ${opts.categories.map(
                (c) => html`
                  <option value="${c.id}" ${raw(opts.draft?.categoryId === c.id ? "selected" : "")}>
                    ${c.name}
                  </option>
                `,
              )}
            </select>
          </div>
        </fieldset>

        <!-- F6.7: try it against history before saving, with before/after. -->
        <button type="submit" formaction="/rules/test">Try it on my history</button>
        <button class="button-primary" type="submit">Save the rule</button>
      </form>

      ${when(opts.test, () => renderRuleTest(opts.test!))}
    </section>

    <section class="card">
      <h2>Your rules</h2>
      ${opts.rules.length === 0
        ? html`<p class="faint">None yet.</p>`
        : html`
            <p class="faint" style="margin-top:-.25rem">
              Rules run in three stages — clean up, then categorise, then tag — and
              within a stage the broad ones run before the narrow ones. You never
              have to order them yourself.
            </p>
            ${opts.rules.map(
              (r) => html`
                <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border)">
                  <div>
                    <strong>${r.name}</strong>
                    <span class="chip">${r.stage}</span>
                    <div class="faint">
                      ${r.conditions.map((c) => `${c.field} ${c.op} ${conditionValueText(c)}`).join(", ")}
                      · applied ${r.timesApplied} times
                    </div>
                  </div>
                  <span class="row">
                    <!-- F6.6: the rule editor doubles as a batch editor. -->
                    <form method="post" action="/rules/${r.id}/apply">
                      <button class="button-small" type="submit">Apply to existing</button>
                    </form>
                    <form method="post" action="/rules/${r.id}/delete">
                      <button class="button-small button-danger" type="submit">Remove</button>
                    </form>
                  </span>
                </div>
              `,
            )}
          `}
    </section>
  `;
}

/** F6.7 · A match count and a before/after preview, before anything is saved. */
function renderRuleTest(test: {
  matched: number;
  samples: { before: RuleSubject; after: RuleSubject }[];
  categoryNames: Map<string, string>;
}): SafeHtml {
  return html`
    <div class="notice ${test.matched > 0 ? "notice-success" : "notice-warning"}" style="margin-top:1rem">
      ${test.matched === 0
        ? html`That rule matches nothing in your history. It will still apply to
               anything new that fits — but check the wording first.`
        : html`Matches <strong>${test.matched}</strong> ${test.matched === 1 ? "transaction" : "transactions"}
               in your history.`}
    </div>

    ${when(test.samples.length > 0, () => html`
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">What the bank sent</th>
              <th scope="col">Now</th>
              <th scope="col">Would become</th>
            </tr>
          </thead>
          <tbody>
            ${test.samples.map(
              (s) => html`
                <tr>
                  <td class="faint" style="word-break:break-all">${s.before.narration}</td>
                  <td>${s.before.categoryId ? test.categoryNames.get(s.before.categoryId) ?? "—" : "—"}</td>
                  <td>
                    <strong>
                      ${s.after.categoryId ? test.categoryNames.get(s.after.categoryId) ?? "—" : "—"}
                    </strong>
                  </td>
                </tr>
              `,
            )}
          </tbody>
        </table>
      </div>
    `)}
  `;
}

// ---------------------------------------------------------------------------
// F3 · Categories
// ---------------------------------------------------------------------------

export function renderCategories(
  groups: {
    id: string;
    name: string;
    kind: string;
    categories: {
      id: string; name: string; hidden: boolean; balance: Paise; isPayment: boolean;
      target: { amount: Paise; date: string | null; type: string } | null;
    }[];
  }[],
  /** 15 · Whose grid this is, so the heading says which money is being shaped. */
  budget?: { id: string; name: string; kind: string },
): SafeHtml {
  /*
   * Where a category may be merged. Every other ordinary category in this same
   * grid — which is already scoped to one budget and one viewer, so the list
   * cannot name an envelope the reader is not allowed to know about. Payment
   * categories are left out because the domain refuses them anyway, and an
   * option that always fails is worse than no option.
   */
  /*
   * td-12-01 nit · Each row used to carry its own select of every other
   * envelope, so the page held N² options: 2 MB of HTML at 158 envelopes.
   * The row now links to a page with the one list (renderCategoryMerge), shown
   * when there is anything to merge into.
   */
  const mergeable = groups.flatMap((g) => g.categories).filter((o) => !o.isPayment).length;
  const hasMergeTarget = (self: { isPayment: boolean }) => mergeable - (self.isPayment ? 0 : 1) > 0;

  // F3.6 · Up/down nudges. Reordering is positional, so it is offered on every
  // row and group — including app-managed ones, which carry no other controls.
  const reorder = (action: string, isFirst: boolean, isLast: boolean) => html`
    <span class="row" style="gap:.2rem">
      <form method="post" action="${action}">
        <input type="hidden" name="direction" value="up">
        <button class="button-small button-quiet" type="submit" aria-label="Move up"
                title="Move up" ${raw(isFirst ? "disabled" : "")}>↑</button>
      </form>
      <form method="post" action="${action}">
        <input type="hidden" name="direction" value="down">
        <button class="button-small button-quiet" type="submit" aria-label="Move down"
                title="Move down" ${raw(isLast ? "disabled" : "")}>↓</button>
      </form>
    </span>
  `;

  const isPersonal = budget?.kind === "personal";

  return html`
    <h1>Categories</h1>
    <p class="muted">
      Rename, set a target (what a category should hold), reorder, hide, or delete.
      A target drives the underfunded figure and one-tap auto-assign.
      ${when(Boolean(budget), () => html`
        These are the envelopes in
        ${isPersonal ? html`<strong>${budget!.name}'s budget</strong>` : html`<strong>the household budget</strong>`}.
      `)}
    </p>

    ${when(groups.length === 0, () => html`
      <section class="card">
        <h2>Nothing here yet</h2>
        <p class="muted">
          This budget has no envelopes. Start a group below — <em>Mine</em> or
          <em>Spending</em> does the job — and add envelopes to it.
        </p>
      </section>
    `)}

    ${groups.map(
      (g, gi) => html`
        <section class="card">
          <div class="row-between">
            ${g.kind === "normal"
              ? html`
                  <form method="post" action="/groups/${g.id}/rename" class="row"
                        style="flex:1;gap:.4rem">
                    <label class="sr-only" for="grp-${g.id}">Group name</label>
                    <input id="grp-${g.id}" name="name" value="${g.name}"
                           style="max-width:18rem;font-weight:600">
                    <button class="button-small" type="submit">Rename</button>
                  </form>
                `
              : html`<h2>${g.name}</h2>`}
            <span class="row" style="gap:.5rem">
              ${when(g.kind !== "normal", () => html`<span class="chip">managed by the app</span>`)}
              ${reorder(`/groups/${g.id}/reorder`, gi === 0, gi === groups.length - 1)}
              <!--
                Deletable once it is empty. Not while it holds envelopes: deleting
                those with it would lose balances and history at one click, and
                orphaning them would leave money nothing renders.
              -->
              ${when(g.kind === "normal", () => html`
                <form method="post" action="/groups/${g.id}/delete"
                      data-confirm="Delete this empty group?">
                  <button class="button-small button-danger" type="submit"
                          ${raw(g.categories.length > 0
                            ? 'disabled title="Move or delete its envelopes first"'
                            : "")}>Delete</button>
                </form>
              `)}
            </span>
          </div>
          ${g.categories.map(
            (c, ci) => {
              // B58: a payment category, and any category in an app-managed
              // group (a goal's savings envelope), carries no manual controls.
              const managed = c.isPayment || g.kind !== "normal";
              return html`
              <div style="padding:.6rem 0;border-top:1px solid var(--border)">
                <div class="row-between">
                  ${managed
                    // B58 · An app-managed envelope cannot be renamed, so it is
                    // a name rather than a form: a read-only box inside a form
                    // with no button is a control that looks like one and is
                    // not, which is the only thing worse than no control.
                    ? html`<span style="flex:1">${c.name}</span>`
                    : html`
                      <form method="post" action="/categories/${c.id}/rename" class="row" style="flex:1;gap:.4rem">
                        <!-- One box per category, so the label says which one. -->
                        <label class="sr-only" for="cat-${c.id}">Rename ${c.name}</label>
                        <input id="cat-${c.id}" name="name" value="${c.name}" style="max-width:18rem">
                        <button class="button-small" type="submit">Rename</button>
                      </form>
                    `}
                  ${reorder(`/categories/${c.id}/reorder`, ci === 0, ci === g.categories.length - 1)}
                  <span class="amount">${formatPaise(c.balance)}</span>
                </div>
                ${when(!managed, () => html`
                  <div class="row" style="gap:.6rem;flex-wrap:wrap;margin-top:.4rem;align-items:flex-end">
                    <form method="post" action="/categories/${c.id}/target" class="row" style="gap:.4rem;align-items:flex-end">
                      <div class="field" style="margin:0">
                        <label style="font-size:.75rem" for="tgt-${c.id}">Target</label>
                        <input id="tgt-${c.id}" name="amount" class="amount-input" style="max-width:8rem"
                               type="text" inputmode="decimal" placeholder="none"
                               value="${c.target ? (c.target.amount / 100).toFixed(2) : ""}">
                      </div>
                      <!-- BUDGET-17 · Which kind, so a refill target saved unchanged
                           stays a refill instead of becoming one a month. -->
                      <div class="field" style="margin:0">
                        <label style="font-size:.75rem" for="tgtk-${c.id}">Kind</label>
                        <select id="tgtk-${c.id}" name="kind" style="max-width:9rem">
                          <option value="monthly" ${raw(c.target?.type === "refill" ? "" : "selected")}>Each month</option>
                          <option value="refill" ${raw(c.target?.type === "refill" ? "selected" : "")}>Refill up to</option>
                        </select>
                      </div>
                      <div class="field" style="margin:0">
                        <label style="font-size:.75rem" for="tgtd-${c.id}">By date (optional)</label>
                        <input type="date" id="tgtd-${c.id}" name="target_date" style="max-width:8rem" value="${c.target?.date ?? ''}">
                      </div>
                      <button class="button-small" type="submit">Set target</button>
                    </form>
                    <form method="post" action="/categories/${c.id}/hide">
                      <input type="hidden" name="hidden" value="${c.hidden ? "0" : "1"}">
                      <button class="button-small button-quiet" type="submit">${c.hidden ? "Unhide" : "Hide"}</button>
                    </form>
                    ${when(hasMergeTarget(c), () => html`
                      <a class="button button-small button-quiet" href="/categories/${c.id}/merge"
                         aria-label="Merge ${c.name} into another category">Merge…</a>
                    `)}
                    <form method="post" action="/categories/${c.id}/delete"
                          data-confirm="Delete this category? It must be empty and have no spending filed to it — merge it into another otherwise.">
                      <button class="button-small button-danger" type="submit"
                              ${raw(c.balance !== 0 ? "disabled title=\"Move its balance out first\"" : "")}>Delete</button>
                    </form>
                  </div>
                `)}
              </div>
            `;
            },
          )}
        </section>
      `,
    )}

    <section class="card">
      <h2>Add a group</h2>
      <p class="muted">
        A group is a heading the envelopes sit under. It belongs to this budget
        and does not appear in the other one.
      </p>
      <form method="post" action="/groups/new" class="row" style="gap:.5rem;align-items:flex-end">
        <div class="field" style="margin:0">
          <label for="grp-name">Name</label>
          <input id="grp-name" name="name" required placeholder="Spending">
        </div>
        <button type="submit">Add group</button>
      </form>
    </section>

    <section class="card">
      <h2>Add a category</h2>
      <form method="post" action="/categories/new">
        <div class="grid-2">
          <div class="field">
            <label for="cat-name">Name</label>
            <input id="cat-name" name="name" required>
          </div>
          <div class="field">
            <label for="cat-group">In</label>
            <select id="cat-group" name="group_id" required>
              ${groups
                .filter((g) => g.kind === "normal")
                .map((g) => html`<option value="${g.id}">${g.name}</option>`)}
            </select>
          </div>
        </div>
        <button type="submit">Add category</button>
      </form>
    </section>
  `;
}

/**
 * Merging one envelope into another, from its row on Categories. Where it may
 * go: every other ordinary envelope in the same grid, which is already scoped to
 * one budget and one viewer, so the list cannot name an envelope the reader is
 * not allowed to know about. Payment envelopes are left out because the domain
 * refuses them anyway, and an option that always fails is worse than none.
 */
export function renderCategoryMerge(opts: {
  category: { id: string; name: string; balance: Paise };
  targets: { id: string; name: string; group: string }[];
}): SafeHtml {
  const { category, targets } = opts;
  return html`
    <p><a href="/categories">← Categories</a></p>
    <h1>Merge ${category.name}</h1>
    <section class="card">
      <p class="muted">
        Its balance (${formatPaise(category.balance)}), its history and its target
        move to the category you choose, and ${category.name} goes away.
      </p>
      ${targets.length === 0
        ? html`<p>There is no other category in this budget to merge it into.</p>`
        : html`
          <form method="post" action="/categories/${category.id}/merge" class="row" style="gap:.5rem;align-items:flex-end"
                data-confirm="Merge this category into the one chosen? Its balance, history and target move across, and this one goes away.">
            <div class="field" style="margin:0">
              <label for="merge-into">Merge into</label>
              <select id="merge-into" name="winner_id" required>
                <option value="">Choose a category…</option>
                ${targets.map((o) => html`<option value="${o.id}">${o.name} (${o.group})</option>`)}
              </select>
            </div>
            <button class="button-quiet" type="submit">Merge</button>
          </form>
        `}
    </section>
  `;
}

// ---------------------------------------------------------------------------
// J1 · First run
// ---------------------------------------------------------------------------

/**
 * `02` §8: "The empty state is where budgeting apps lose people."
 *
 * Five questions, a generated budget, one account, and the moment that matters
 * — Ready to Assign becoming a real number. Skippable at every step (J1).
 */
export function renderFirstRun(opts: { memberName: string }): SafeHtml {
  return html`
    <div style="max-width:34rem;margin:2rem auto">
      <h1>Let's get you a working budget</h1>
      <p class="muted">
        Under ten minutes. Everything here is a starting point you'll edit —
        nothing is locked in.
      </p>

      <form method="post" action="/setup" class="card">
        <div class="field">
          <label for="income">Roughly what lands each month, after tax?</label>
          <input id="income" name="monthly_income" class="amount-input" type="text"
                 inputmode="decimal" required placeholder="1,65,000">
          <p class="field-hint">
            Used only to suggest starting amounts. It is never treated as income
            you have — this app only budgets money you actually hold.
          </p>
        </div>

        <fieldset>
          <legend>So we can leave out what doesn't apply</legend>
          <div class="field">
            <label><input type="checkbox" name="has_emis" value="1" checked> I have EMIs or loan repayments</label>
          </div>
          <div class="field">
            <label><input type="checkbox" name="has_school_fees" value="1"> I pay school or college fees</label>
          </div>
          <div class="field">
            <label><input type="checkbox" name="has_domestic_help" value="1" checked> I pay domestic help</label>
          </div>
        </fieldset>

        <button class="button-primary" type="submit">Build my starting budget</button>
      </form>

      <div class="card">
        <h2>Rather start empty?</h2>
        <p class="muted">
          You'll get one group and nothing else, and can build it up yourself.
        </p>
        <form method="post" action="/setup/blank">
          <button type="submit">Start blank instead</button>
        </form>
      </div>

      <p class="faint">
        Signed in as ${opts.memberName}. You can add the rest of the household
        from Settings once you're set up.
      </p>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// `08` F30 · Personal API tokens
// ---------------------------------------------------------------------------

export interface TokenRow {
  id: string;
  name: string;
  scope: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
}

/** OAUTH · An AI app's connection, as Settings lists it. */
export interface ConnectionRow {
  id: string;
  clientName: string;
  redirectHost: string;
  redact: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export function renderTokens(opts: {
  tokens: TokenRow[];
  /** OAUTH · Apps connected through the consent page, kept apart from tokens minted here. */
  connections?: ConnectionRow[];
  /** AI-7 · Whether Connect an AI exists on this server. */
  aiEnabled?: boolean;
  /** F30.4 · Present exactly once, immediately after minting. */
  minted?: { name: string; secret: string } | null;
}): SafeHtml {
  return html`
    <h1>API tokens</h1>
    <p class="muted">
      For your own scripts. A token acts as you, but it cannot sign in, impersonate anyone, create
      more tokens, or change who is allowed into the household.
    </p>
    ${when(opts.aiEnabled !== false, () => html`<p>Connecting Claude, ChatGPT or Gemini? <a href="/tokens/ai">Connect an AI</a> sets it up read-only and shows what it has read.</p>`)}

    ${when(opts.minted, () => html`
      <section class="card">
        <h2>Here is "${opts.minted!.name}"</h2>
        <p class="notice notice-warning">
          <strong>Copy it now.</strong> Only a hash of it is stored, so this is
          the last time it can be shown — not a policy, a fact about the
          database.
        </p>
        <pre class="raw-block" style="user-select:all">${opts.minted!.secret}</pre>
      </section>
    `)}

    ${when((opts.connections ?? []).length > 0, () => html`
      <section class="card">
        <h2>Connected AI apps</h2>
        <p class="muted">
          Apps you approved to read your budget, read-only. Each holds a token that lasts an
          hour and renews itself; disconnecting ends both.
        </p>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">App</th>
                <th scope="col">Sends to</th>
                <th scope="col">Connected</th>
                <th scope="col">Last used</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              ${opts.connections!.map(
                (c) => html`
                  <tr>
                    <td>${c.clientName}${when(c.redact, () => html`<div class="faint">Account numbers masked</div>`)}</td>
                    <td>${c.redirectHost}</td>
                    <td class="faint">${formatDate(c.createdAt.slice(0, 10))}</td>
                    <td class="faint">${c.lastUsedAt ? formatDate(c.lastUsedAt.slice(0, 10)) : "Never"}</td>
                    <td>
                      <form method="post" action="/tokens/connections/${c.id}/revoke">
                        <button class="button-small button-danger" type="submit">Revoke</button>
                      </form>
                    </td>
                  </tr>
                `,
              )}
            </tbody>
          </table>
        </div>
      </section>
    `)}

    ${opts.tokens.length === 0
      ? html`<div class="card empty-state"><p>No tokens yet.</p></div>`
      : html`
          <section class="card">
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Scope</th>
                    <th scope="col">Created</th>
                    <th scope="col">Last used</th>
                    <th scope="col"></th>
                  </tr>
                </thead>
                <tbody>
                  ${opts.tokens.map(
                    (t) => html`
                      <tr>
                        <td>${t.name}</td>
                        <td>${t.scope === "read" ? "Read only" : "Read and write"}</td>
                        <td class="faint">${formatDate(t.created_at.slice(0, 10))}</td>
                        <td class="faint">${t.last_used_at ? formatDate(t.last_used_at.slice(0, 10)) : "Never"}</td>
                        <td>
                          <form method="post" action="/tokens/${t.id}/revoke">
                            <button class="button-small button-danger" type="submit">Revoke</button>
                          </form>
                        </td>
                      </tr>
                    `,
                  )}
                </tbody>
              </table>
            </div>
          </section>
        `}

    <section class="card">
      <h2>Mint a token</h2>
      <!-- ISS-03 · Not retried: a retry after a lost answer minted a second token,
           and the first one's secret was never shown. Posted plainly instead. -->
      <form method="post" action="/tokens" data-no-retry="true">
        <div class="field">
          <label for="token-name">What is it for?</label>
          <input id="token-name" name="name" required placeholder="Laptop export script">
        </div>
        <div class="field">
          <label for="token-scope">What may it do?</label>
          <select id="token-scope" name="scope">
            <option value="read">Read only</option>
            <option value="read-write">Read and write</option>
          </select>
        </div>
        <div class="field">
          <label for="token-expiry">Expire it after</label>
          <select id="token-expiry" name="expires_in_days">
            <option value="90">90 days</option>
            <option value="365">A year</option>
            <option value="">Never</option>
          </select>
        </div>
        <button class="button-primary" type="submit">Mint it</button>
      </form>
    </section>
  `;
}
