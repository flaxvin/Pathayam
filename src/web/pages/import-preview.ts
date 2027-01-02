/**
 * REVIEW-3 · S10a · Check before importing.
 *
 * What an uploaded statement will do, counted by running the import and
 * rolling it back, with the file's first rows and one button that does it.
 * Nothing of the file is in Review or the ledger while this page shows.
 */

import { html, raw, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise } from "../../core/money.ts";
import { formatDate, type IsoDate } from "../../core/dates.ts";
import type { PreviewSummary } from "../../import/preview.ts";
import type { RowOutcome } from "../../import/pipeline.ts";

const OUTCOME: Record<RowOutcome, string> = {
  new: "Waits in Review",
  auto: "Filed by your rule",
  already: "Already imported, skipped",
  ignored: "Ignored by your rule",
  matched: "Marks your transaction cleared",
  merge: "Offered in Review as the same money",
  duplicate: "Waits in Review as a possible duplicate",
};

export function renderImportPreview(opts: {
  id: string;
  accountName: string;
  fileName: string | null;
  summary: PreviewSummary;
  /** td 06-12 · Some of the file was not UTF-8: said before importing, not only after. */
  encodingNote?: string | null;
  /** 01-01-2027 · The PDF looks cut short, so rows may be missing from these counts. */
  cutShortNote?: string | null;
}): SafeHtml {
  const s = opts.summary;
  const n = (v: number) => v.toLocaleString("en-IN");
  const writes = s.toReview + s.autoFiled + s.toMerge + s.possibleDuplicates;
  const line = (count: number, label: string, hint: string, kind = "") => count === 0 ? raw("") : html`
    <li class="preview-count ${kind}">
      <strong class="num">${n(count)}</strong>
      <span><span>${label}</span><span class="faint">${hint}</span></span>
    </li>
  `;
  return html`
    <h1>Check before importing</h1>
    <p class="muted">
      ${opts.fileName ?? "This file"} for <strong>${opts.accountName}</strong>: ${n(s.rowsRead)}
      ${s.rowsRead === 1 ? "row" : "rows"} read. Nothing from it is in Review or your ledger yet.
    </p>
    ${when(opts.encodingNote, () => html`<p class="notice notice-warning" data-encoding-note>${opts.encodingNote}</p>`)}
    ${when(opts.cutShortNote, () => html`<p class="notice notice-warning" data-cut-short-note>${opts.cutShortNote}</p>`)}

    <section class="card" aria-labelledby="preview-counts">
      <h2 id="preview-counts">What importing will do</h2>
      <ul class="preview-counts" data-preview-counts>
        ${line(s.toReview, "new, to review", "Each waits in Review for an envelope.")}
        ${line(s.autoFiled, "filed by your rules", "An auto-approve rule puts these straight into the ledger.")}
        ${line(s.toMerge, "to merge with what you have",
          s.matchedByReference > 0
            ? `${n(s.matchedByReference)} carry the bank's reference of a transaction you have and mark it cleared; ` +
              `${s.toMerge - s.matchedByReference > 0 ? `${n(s.toMerge - s.matchedByReference)} wait in Review with a merge to accept or refuse.` : "nothing is merged without you otherwise."}`
            : "Each waits in Review with a one-tap merge. Nothing is merged without you.")}
        ${line(s.possibleDuplicates, "possible duplicates", "Wait in Review beside the row they look like.", "preview-warn")}
        ${line(s.alreadyImported, "already imported", "Skipped: these rows came in before, or you dismissed them.")}
        ${line(s.ignored, "ignored by a rule", "Skipped, as your rule says.")}
        ${line(s.unreadable, "could not be read", "Listed below and in the import log; nothing is made of them.", "preview-warn")}
      </ul>
      ${when(writes === 0, () => html`
        <p class="notice notice-info">Everything in this file is already in, so importing it adds nothing.</p>
      `)}
    </section>

    ${when(s.first.length > 0, () => html`
      <section class="card">
        <h2>The first ${s.first.length === 1 ? "row" : `${s.first.length} rows`}</h2>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Description</th>
                <th scope="col" class="num">Amount</th>
                <th scope="col">On import</th>
              </tr>
            </thead>
            <tbody>
              ${s.first.map((r) => html`
                <tr>
                  <td>${formatDate(r.date as IsoDate)}</td>
                  <td style="word-break:break-word">${r.narration}</td>
                  <td class="num amount ${r.amount < 0 ? "amount-negative" : "amount-positive"}">${formatPaise(r.amount)}</td>
                  <td class="faint">${OUTCOME[r.outcome]}</td>
                </tr>
              `)}
            </tbody>
          </table>
        </div>
      </section>
    `)}

    ${when(s.firstErrors.length > 0, () => html`
      <section class="card">
        <h2>Rows that could not be read</h2>
        <ul class="faint">
          ${s.firstErrors.map((e) => html`<li>Row ${e.rowNumber}: ${e.reason}</li>`)}
        </ul>
      </section>
    `)}

    <div class="card row" style="flex-wrap:wrap;gap:.75rem">
      <form method="post" action="/import/preview/${opts.id}/confirm">
        <button class="button-primary button-large" type="submit" ${raw(writes === 0 ? "" : "autofocus")}>
          Import ${writes === 1 ? "this row" : "these rows"}
        </button>
      </form>
      <form method="post" action="/import/preview/${opts.id}/discard">
        <button class="button-large" type="submit">Discard the file</button>
      </form>
      <p class="field-hint" style="flex-basis:100%;margin:0">
        Importing can be undone from the import log. A file left here is let go after a day.
      </p>
    </div>
  `;
}

/** REVIEW-3 · Review's first card: uploads read but not yet imported. */
export function renderWaitingImports(
  rows: { id: string; fileName: string | null; accountName: string; rowCount: number; createdAt: string }[],
): SafeHtml {
  return html`
    <section class="card" data-waiting-imports>
      <h2>Waiting for your go-ahead <span class="chip">${rows.length}</span></h2>
      <p class="faint" style="margin-top:-.25rem">
        Read, counted and not imported: nothing from these is below or in your ledger.
      </p>
      ${rows.map((r) => html`
        <div class="row-between" style="padding:.5rem 0;border-top:1px solid var(--border);gap:.5rem;flex-wrap:wrap">
          <div style="min-width:0">
            <strong>${r.fileName ?? "A statement"}</strong>
            <div class="faint">${r.accountName} · ${r.rowCount.toLocaleString("en-IN")} rows · ${formatDate(r.createdAt.slice(0, 10) as IsoDate)}</div>
          </div>
          <a class="button button-small" href="/import/preview/${r.id}">Check and import</a>
        </div>
      `)}
    </section>
  `;
}
