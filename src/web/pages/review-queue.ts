/**
 * REVIEW-1 · S4a · The review queue: imported rows one at a time.
 *
 * Review lists every imported row as a form of its own, which is right for a
 * handful and slow for a month's statement. This screen is the same queue
 * with the keyboard in mind and a phone in hand: each row is one card with
 * large buttons, the current one is marked, and keys act on it (a accept,
 * e envelope, t transfer, s split, x skip, d dismiss, u undo, j/k move).
 * Without the script every card is still a plain form and every button
 * works. Batch filters narrow the queue, and the filtered set can be
 * approved together after one confirmation.
 *
 * IMPORT-3 holds: 200 rows a page, and a batch action takes at most one
 * page's worth of rows per confirmation.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate, type IsoDate } from "../../core/dates.ts";
import type { StagedFilter, StagedRow } from "../../import/pipeline.ts";

export interface QueueEnvelope { id: string; label: string }

export interface QueueData {
  rows: (StagedRow & { accountName: string; source: string })[];
  total: number;
  page: number;
  pages: number;
  offset: number;
  filter: StagedFilter;
  /** The filter as a query string, without `page` or `at`. */
  filterQuery: string;
  envelopes: QueueEnvelope[];
  accounts: { id: string; name: string }[];
  /** The row to start on: the one after the row just acted on. */
  startAt: string | null;
  /** The last queue action of this member still in place, for Undo. */
  last: { key: string; summary: string; count: number } | null;
  pageSize: number;
}

export const SOURCE_LABELS: Record<string, string> = {
  csv: "Statement (CSV)",
  pdf: "Statement (PDF)",
  email: "Bank alert (email)",
  sms: "Bank alert (SMS)",
  api: "Another app",
};

const rupeesValue = (p: Paise | null | undefined) => p == null ? "" : (p / 100).toString();

export function renderReviewQueue(data: QueueData): SafeHtml {
  const n = (v: number) => v.toLocaleString("en-IN");
  const f = data.filter;
  const filtered = data.filterQuery !== "";
  const envelopeName = new Map(data.envelopes.map((e) => [e.id, e.label]));
  return html`
    <div class="row-between" style="flex-wrap:wrap;gap:.5rem">
      <h1>Review queue <span class="chip chip-warning">${n(data.total)}</span></h1>
      <a class="button button-small" href="/review">All of Review</a>
    </div>

    <datalist id="queue-envelopes">
      ${data.envelopes.map((e) => html`<option value="${e.label}"></option>`)}
    </datalist>

    ${when(data.last, () => html`
      <form method="post" action="/review/queue/undo" class="card row-between queue-undo" style="gap:.5rem;flex-wrap:wrap">
        <input type="hidden" name="key" value="${data.last!.key}">
        <input type="hidden" name="return_to" value="/review/queue${data.filterQuery ? `?${data.filterQuery}` : ""}">
        <span><span class="faint">Last:</span> ${data.last!.summary}</span>
        <button type="submit" data-queue-undo>Undo <kbd>u</kbd></button>
      </form>
    `)}

    <details class="card" ${raw(filtered ? "open" : "")}>
      <summary class="linkish">Filter the queue${filtered ? html` <span class="chip">on</span>` : ""}</summary>
      <form method="get" action="/review/queue" class="queue-filters">
        <div class="field">
          <label for="qf-account">Account</label>
          <select id="qf-account" name="account">
            <option value="">Any account</option>
            ${data.accounts.map((a) => html`<option value="${a.id}" ${raw(a.id === f.accountId ? "selected" : "")}>${a.name}</option>`)}
          </select>
        </div>
        <div class="field">
          <label for="qf-source">Came from</label>
          <select id="qf-source" name="source">
            <option value="">Anywhere</option>
            ${Object.entries(SOURCE_LABELS).map(([v, l]) => html`<option value="${v}" ${raw(v === f.source ? "selected" : "")}>${l}</option>`)}
          </select>
        </div>
        <div class="field">
          <label for="qf-payee">Payee or description contains</label>
          <input id="qf-payee" name="payee" value="${f.payee ?? ""}" autocomplete="off">
        </div>
        <div class="field">
          <label for="qf-direction">Money</label>
          <select id="qf-direction" name="direction">
            <option value="">In and out</option>
            <option value="out" ${raw(f.direction === "out" ? "selected" : "")}>Money out</option>
            <option value="in" ${raw(f.direction === "in" ? "selected" : "")}>Money in</option>
          </select>
        </div>
        <div class="field queue-pair">
          <span>
            <label for="qf-min">From ₹</label>
            <input id="qf-min" name="min" inputmode="decimal" value="${rupeesValue(f.minAmount)}">
          </span>
          <span>
            <label for="qf-max">To ₹</label>
            <input id="qf-max" name="max" inputmode="decimal" value="${rupeesValue(f.maxAmount)}">
          </span>
        </div>
        <div class="field queue-pair">
          <span>
            <label for="qf-from">Dated from</label>
            <input id="qf-from" name="from" type="date" value="${f.from ?? ""}">
          </span>
          <span>
            <label for="qf-to">to</label>
            <input id="qf-to" name="to" type="date" value="${f.to ?? ""}">
          </span>
        </div>
        <div class="row" style="gap:.5rem">
          <button class="button-primary" type="submit">Show these</button>
          ${when(filtered, () => html`<a class="button" href="/review/queue">Clear</a>`)}
        </div>
      </form>
    </details>

    ${when(data.total > 0, () => html`
      <form method="post" action="/review/bulk" class="card queue-bulk">
        ${filterFields(data.filterQuery)}
        <h2>All ${n(data.total)} ${filtered ? "that match" : "waiting"}</h2>
        <div class="field">
          <label for="bulk-envelope">Approve with this envelope</label>
          <select id="bulk-envelope" name="category_id">
            <option value="">Each row's own envelope, where it has one</option>
            ${data.envelopes.map((e) => html`<option value="${e.id}">${e.label}</option>`)}
          </select>
          <p class="field-hint">
            You see the rows and the total before anything changes. An envelope goes on money out;
            money in, suspected duplicates, transfers and splits are left for you to decide one by one.
            ${data.total > data.pageSize ? `Up to ${n(data.pageSize)} rows at a time.` : ""}
          </p>
        </div>
        <button type="submit">Approve these…</button>
      </form>
    `)}

    <p class="faint queue-keys" data-queue-keys hidden>
      Keys: <kbd>j</kbd>/<kbd>k</kbd> next and previous · <kbd>a</kbd> accept · <kbd>e</kbd> envelope ·
      <kbd>t</kbd> transfer · <kbd>s</kbd> split · <kbd>x</kbd> skip · <kbd>d</kbd> dismiss · <kbd>u</kbd> undo
    </p>

    ${when(data.total === 0, () => html`
      <div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">✓</div>
        <h2>${filtered ? "Nothing waiting matches" : "Nothing waiting"}</h2>
        <p>${filtered ? "Clear the filter to see the rest of the queue." : "Every imported row has been decided."}</p>
      </div>
    `)}

    ${when(data.pages > 1, () => pager(data))}

    <ol class="queue" data-review-queue>
      ${data.rows.map((row, i) => renderItem(row, data, envelopeName, data.rows[i + 1]?.id ?? null))}
    </ol>

    ${when(data.pages > 1, () => pager(data))}
  `;
}

function filterFields(query: string): SafeHtml {
  const params = new URLSearchParams(query);
  return html`${[...params.entries()].map(([k, v]) => html`<input type="hidden" name="f_${k}" value="${v}">`)}`;
}

function pager(data: QueueData): SafeHtml {
  const base = `/review/queue?${data.filterQuery ? `${data.filterQuery}&` : ""}page=`;
  const n = (v: number) => v.toLocaleString("en-IN");
  return html`
    <nav class="row-between" aria-label="Pages of the queue" style="flex-wrap:wrap;gap:.5rem;margin:.75rem 0">
      <span>Showing ${n(data.offset + 1)}–${n(data.offset + data.rows.length)} of ${n(data.total)}</span>
      <span class="row" style="gap:.5rem">
        ${data.page > 1 ? html`<a class="button button-small" rel="prev" href="${base}${data.page - 1}">← Previous</a>` : raw("")}
        ${data.page < data.pages ? html`<a class="button button-small" rel="next" href="${base}${data.page + 1}">Next →</a>` : raw("")}
      </span>
    </nav>
  `;
}

function renderItem(
  row: QueueData["rows"][number], data: QueueData, envelopeName: Map<string, string>, nextId: string | null,
): SafeHtml {
  const others = data.accounts.filter((a) => a.id !== row.account_id);
  const pair = row.duplicate_tier !== null;
  const splitProposed = row.splits_json !== null;
  const current = row.category_id ? envelopeName.get(row.category_id) ?? "" : "";
  const out = row.amount < 0;
  return html`
    <li class="queue-item" id="q-${row.id}" tabindex="-1" data-queue-item
        ${raw(data.startAt === row.id ? "data-queue-start" : "")}>
      <form method="post" action="/review/queue/act">
        <input type="hidden" name="staged_id" value="${row.id}">
        <input type="hidden" name="next" value="${nextId ?? ""}">
        ${filterFields(data.filterQuery)}
        ${data.page > 1 ? html`<input type="hidden" name="page" value="${data.page}">` : raw("")}

        <div class="row-between" style="align-items:flex-start;gap:.75rem">
          <div style="min-width:0">
            <strong>${row.proposed_payee ?? "Unknown payee"}</strong>
            <div class="faint">${formatDate(row.date as IsoDate)} · ${row.accountName} · ${SOURCE_LABELS[row.source] ?? row.source}</div>
            <div class="faint" style="word-break:break-all">${row.raw_narration}</div>
          </div>
          <strong class="amount queue-amount ${out ? "amount-negative" : "amount-positive"}">${formatPaise(row.amount)}</strong>
        </div>

        ${when(row.duplicate_reason, () => html`
          <p class="notice notice-warning" style="margin:.5rem 0 0">${row.duplicate_reason}</p>
        `)}
        ${when(splitProposed, () => html`<p class="faint" style="margin:.4rem 0 0">Came with a split, kept on approval.</p>`)}

        ${pair && row.duplicate_of_id
          ? html`
            <div class="queue-actions">
              <button class="button-primary" type="submit" name="action" value="merge" data-queue-accept>
                Merge <kbd>a</kbd>
              </button>
              <button type="submit" name="action" value="keep" data-queue-keep>Keep both</button>
              <button type="submit" name="action" value="dismiss" data-queue-dismiss>Dismiss <kbd>d</kbd></button>
              ${skipLink(nextId)}
            </div>
            <input type="hidden" name="envelope" value="${current}">
          `
          : html`
            <div class="field queue-envelope">
              <label for="env-${row.id}">${out ? "Envelope" : "Envelope (leave empty for Ready to Assign)"}</label>
              <input id="env-${row.id}" name="envelope" list="queue-envelopes" value="${current}"
                     autocomplete="off" spellcheck="false" data-queue-envelope
                     placeholder="${out ? "Type to find an envelope" : "Ready to Assign"}">
            </div>
            ${when(others.length > 0, () => html`
              <details class="queue-transfer" data-queue-transfer>
                <summary class="linkish">It's a transfer <kbd>t</kbd></summary>
                <label for="tr-${row.id}" class="sr-only">${out ? "Moved to" : "Moved from"}</label>
                <select id="tr-${row.id}" name="transfer_account">
                  <option value="">${out ? "Moved to…" : "Moved from…"}</option>
                  ${others.map((a) => html`
                    <option value="${a.id}" ${raw(a.id === row.transfer_account_id ? "selected" : "")}>${a.name}</option>
                  `)}
                </select>
                <button type="submit" name="action" value="transfer">Record the transfer</button>
              </details>
            `)}
            <div class="queue-actions">
              <button class="button-primary" type="submit" name="action" value="accept" data-queue-accept>
                Accept <kbd>a</kbd>
              </button>
              ${when(out && !splitProposed, () => html`
                <button type="submit" name="action" value="split" data-queue-split>Split <kbd>s</kbd></button>
              `)}
              <button type="submit" name="action" value="dismiss" data-queue-dismiss>Dismiss <kbd>d</kbd></button>
              ${skipLink(nextId)}
            </div>
          `}
      </form>
    </li>
  `;
}

function skipLink(nextId: string | null): SafeHtml {
  return nextId
    ? html`<a class="button button-quiet" href="#q-${nextId}" data-queue-skip>Skip <kbd>x</kbd></a>`
    : raw("");
}

/** REVIEW-1 · The one confirmation a batch approval asks for. */
export function renderBulkConfirm(opts: {
  rows: { id: string; date: string; payee: string | null; amount: Paise; envelope: string | null }[];
  envelopeLabel: string | null;
  categoryId: string | null;
  leftOut: { moneyIn: number; pairs: number; transfersOrSplits: number; noEnvelope: number; overCap: number };
  filterQuery: string;
  reconciled: number;
  pageSize: number;
}): SafeHtml {
  const n = (v: number) => v.toLocaleString("en-IN");
  const total = opts.rows.reduce((sum, r) => sum + r.amount, 0) as Paise;
  const back = `/review/queue${opts.filterQuery ? `?${opts.filterQuery}` : ""}`;
  const left = opts.leftOut;
  const notes: string[] = [];
  if (left.moneyIn) notes.push(`${n(left.moneyIn)} of money in (an envelope on money in reads as a refund)`);
  if (left.pairs) notes.push(`${n(left.pairs)} suspected ${left.pairs === 1 ? "duplicate" : "duplicates"}`);
  if (left.transfersOrSplits) notes.push(`${n(left.transfersOrSplits)} proposed as transfers or splits`);
  if (left.noEnvelope) notes.push(`${n(left.noEnvelope)} of money out with no envelope yet`);
  if (left.overCap) notes.push(`${n(left.overCap)} more past the first ${n(opts.pageSize)}, for another round`);
  return html`
    <h1>Approve ${n(opts.rows.length)} ${opts.rows.length === 1 ? "row" : "rows"}?</h1>
    ${opts.rows.length === 0
      ? html`
        <p class="notice notice-info">None of these can be approved together. ${notes.length ? `Left for you one by one: ${notes.join("; ")}.` : ""}</p>
        <p><a class="button" href="${back}">Back to the queue</a></p>
      `
      : html`
        <section class="card">
          <p>
            ${opts.envelopeLabel
              ? html`Each goes into <strong>${opts.envelopeLabel}</strong>.`
              : html`Each goes in as it stands: into the envelope a rule gave it, or Ready to Assign for money in.`}
            Together they come to <strong class="amount">${formatPaise(total)}</strong>.
          </p>
          ${when(notes.length > 0, () => html`<p class="faint">Left waiting: ${notes.join("; ")}.</p>`)}
          ${when(opts.reconciled > 0, () => html`
            <p class="notice notice-warning">
              ${n(opts.reconciled)} ${opts.reconciled === 1 ? "is" : "are"} dated on or before a reconciliation,
              so approving marks that reconciliation as changed, for you to reconcile again.
            </p>
          `)}
          <div class="table-scroll">
            <table>
              <thead><tr><th scope="col">Date</th><th scope="col">Payee</th><th scope="col">Envelope</th><th scope="col" class="num">Amount</th></tr></thead>
              <tbody>
                ${opts.rows.slice(0, 50).map((r) => html`
                  <tr>
                    <td>${formatDate(r.date as IsoDate)}</td>
                    <td>${r.payee ?? "Unknown payee"}</td>
                    <td>${r.envelope ?? "Ready to Assign"}</td>
                    <td class="num amount ${r.amount < 0 ? "amount-negative" : "amount-positive"}">${formatPaise(r.amount)}</td>
                  </tr>
                `)}
              </tbody>
            </table>
          </div>
          ${when(opts.rows.length > 50, () => html`<p class="faint">And ${n(opts.rows.length - 50)} more like these.</p>`)}
        </section>
        <div class="card row" style="flex-wrap:wrap;gap:.75rem">
          <form method="post" action="/review/bulk">
            <input type="hidden" name="confirm" value="1">
            <input type="hidden" name="ids" value="${opts.rows.map((r) => r.id).join(",")}">
            <input type="hidden" name="category_id" value="${opts.categoryId ?? ""}">
            ${filterFields(opts.filterQuery)}
            <button class="button-primary" type="submit" autofocus>Approve ${n(opts.rows.length)}</button>
          </form>
          <a class="button" href="${back}">Back to the queue</a>
          <p class="field-hint" style="flex-basis:100%;margin:0">One Undo on the queue takes the whole batch back.</p>
        </div>
      `}
  `;
}
