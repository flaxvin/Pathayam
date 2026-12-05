/**
 * FAMILY-1 · The family handbook screen, and the form that fills it in.
 *
 * Read on screen it is a checklist: what has no nominee, what has nowhere
 * recorded for its papers. Printed, it is the "If I'm not around" document a
 * family keeps in the folder with the will: every account, investment,
 * deposit, loan and policy, who holds it, who is nominated, where the papers
 * are and whom to call.
 */

import { html, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatDate } from "../../core/dates.ts";
import { HANDBOOK_TEXT_MAX } from "../../domain/handbook-fields.ts";
import { HANDBOOK_NOTE_MAX, type Handbook, type HandbookEntry } from "../../domain/handbook.ts";

function valueWords(e: HandbookEntry): string | null {
  if (e.value === null) return null;
  if (e.valueLabel === "cover") return `Cover ${formatPaise(e.value)}`;
  if (e.valueLabel === "owes") return `Owes ${formatPaise(Math.abs(e.value) as Paise)}`;
  return formatPaise(e.value);
}

const fact = (label: string, value: string | null, missing = "Not recorded"): SafeHtml => html`
  <div>
    <dt>${label}</dt>
    <dd class="${value ? "" : "faint"}">${value ?? missing}</dd>
  </div>
`;

function entry(e: HandbookEntry, canEdit: boolean): SafeHtml {
  const nomineeApplies = e.section !== "owed" && e.section !== "property";
  return html`
    <div class="handbook-entry">
      <div class="row-between">
        <div>
          <strong>${e.name}</strong>
          <span class="faint">${e.kind}</span>
          ${when(e.last4, () => html`<span class="faint">··${e.last4}</span>`)}
          ${when(e.private, () => html`<span class="chip">private</span>`)}
          ${when(e.needsNominee, () => html`<span class="chip chip-warning">No nominee recorded</span>`)}
        </div>
        ${when(valueWords(e), () => html`<div class="amount">${valueWords(e)}</div>`)}
      </div>
      <dl class="handbook-facts">
        ${fact("Held by", e.holderName)}
        ${when(e.institution && e.entity === "account", () => fact("With", e.institution))}
        ${when(nomineeApplies || e.nominee, () => fact("Nominee", e.nominee, e.needsNominee ? "None recorded" : "Not recorded"))}
        ${fact("Papers kept", e.papersKept)}
        ${fact("Contact", e.contact)}
      </dl>
      ${when(e.holdings.length > 0, () => html`
        <ul class="handbook-holdings">
          ${e.holdings.map((h) => html`
            <li>
              <span>${h.name}</span>
              <span class="faint">
                ${formatPaise(h.value)}${h.nominee ? html` · nominee ${h.nominee}` : html``}${h.papersKept ? html` · papers: ${h.papersKept}` : html``}
                ${when(!h.effectiveNominee && e.needsNominee, () => html` · no nominee`)}
              </span>
            </li>
          `)}
        </ul>
      `)}
      ${when(canEdit, () => html`
        <p class="no-print" style="margin:.35rem 0 0">
          <a href="${e.href}">${e.entity === "insurance-policy" ? "Edit the policy" : "Record nominee and papers"}</a>
        </p>
      `)}
    </div>
  `;
}

export function renderHandbook(opts: {
  book: Handbook;
  canEdit: boolean;
  /** The reader's own note, for the form. */
  ownNote: string;
  readerName: string;
  /** More than one member: say the list is what this reader can see. */
  shared: boolean;
}): SafeHtml {
  const { book } = opts;
  const sections = book.sections.filter((s) => s.entries.length > 0);
  return html`
    <h1>Family handbook</h1>
    <p class="muted">
      If you could not be here tomorrow, this is what your family would need:
      everything you hold, who holds it, who is nominated, where the papers
      are and whom to call. Print it and keep it with your will, and look it
      over once a year.
    </p>
    ${when(opts.shared, () => html`
      <p class="faint">
        This is ${opts.readerName}'s copy. It lists what ${opts.readerName} can
        see; anything another member keeps private is in their handbook only.
      </p>
    `)}

    <section class="card print-keep">
      <div class="row-between">
        <div>
          <div class="faint">As of ${formatDate(book.asOf)}</div>
          <div><strong>${book.entryCount}</strong> ${book.entryCount === 1 ? "thing" : "things"} listed</div>
        </div>
        <div style="text-align:right">
          ${book.missingNominees > 0
            ? html`<div><span class="chip chip-warning">${book.missingNominees} without a nominee</span></div>`
            : html`<div class="faint">${book.entryCount > 0 ? "Every account that takes a nominee has one" : ""}</div>`}
          ${when(book.missingPapers > 0, () => html`<div class="faint">${book.missingPapers} with nowhere recorded for the papers</div>`)}
        </div>
      </div>
      ${when(book.missingNominees > 0, () => html`
        <p class="faint no-print" style="margin:.5rem 0 0">
          A missing or outdated nominee is the most common reason a family
          struggles to claim money. Updating one is usually a form at the
          branch, or a few steps in the bank's or registrar's app.
        </p>
      `)}
    </section>

    ${sections.length === 0
      ? html`<div class="card empty-state"><p>Nothing to list yet. Accounts, investments, loans and policies appear here as you add them.</p></div>`
      : sections.map((s) => html`
          <section class="card handbook-section">
            <h2>${s.title}</h2>
            ${s.entries.map((e) => entry(e, opts.canEdit))}
          </section>
        `)}

    <section class="card">
      <h2>Notes for the family</h2>
      ${book.notes.length === 0
        ? html`<p class="faint">No notes yet.</p>`
        : book.notes.map((n) => html`
            <div class="handbook-note">
              <div class="faint">From ${n.memberName}</div>
              <p style="white-space:pre-wrap;margin:.25rem 0 .75rem">${n.text}</p>
            </div>
          `)}
      ${when(opts.canEdit, () => html`
        <form method="post" action="/handbook/note" class="no-print">
          <div class="field">
            <label for="handbook-note">Your note</label>
            <textarea id="handbook-note" name="note" rows="5" maxlength="${HANDBOOK_NOTE_MAX}"
              placeholder="Whom to call first, where the will is, your CA or advocate, what to do about the house">${opts.ownNote}</textarea>
            <p class="field-hint">Everyone in the household can read this. Keep passwords and PINs out of it.</p>
          </div>
          <button type="submit" class="button">Save the note</button>
        </form>
      `)}
    </section>
  `;
}

/** One account's details, and each holding in it. */
export function renderHandbookAccountForm(opts: {
  account: { id: string; name: string; kind: string; institution: string | null; holderName: string;
    nominee: string | null; papersKept: string | null; contact: string | null; takesNominee: boolean };
  holdings: { id: string; name: string; nominee: string | null; papersKept: string | null }[];
}): SafeHtml {
  const a = opts.account;
  return html`
    <p><a href="/handbook">← Family handbook</a></p>
    <h1>${a.name} <span class="faint">${a.kind}</span></h1>
    <p class="muted">
      Held by ${a.holderName}${a.institution ? html` with ${a.institution}` : html``}.
      Who holds it is set on the account itself.
    </p>
    <form method="post" action="/handbook/account/${a.id}">
      <section class="card">
        <div class="field">
          <label for="hb-nominee">Nominee</label>
          <input id="hb-nominee" name="nominee" maxlength="${HANDBOOK_TEXT_MAX}" value="${a.nominee ?? ""}"
                 placeholder="${a.takesNominee ? "As registered, e.g. Priya (60%), Anu (40%)" : "Optional"}">
          <p class="field-hint">The name the institution has on record. Check it matches your passbook or statement.</p>
        </div>
        <div class="field">
          <label for="hb-papers">Where the papers are</label>
          <input id="hb-papers" name="papers_kept" maxlength="${HANDBOOK_TEXT_MAX}" value="${a.papersKept ?? ""}"
                 placeholder="Passbook in the steel almirah; FD receipt in locker 214">
        </div>
        <div class="field">
          <label for="hb-contact">Whom to contact</label>
          <input id="hb-contact" name="contact" maxlength="${HANDBOOK_TEXT_MAX}" value="${a.contact ?? ""}"
                 placeholder="Branch, relationship manager or helpline">
        </div>
      </section>
      ${when(opts.holdings.length > 0, () => html`
        <section class="card">
          <h2>Holdings</h2>
          <p class="faint">Fill these in only for a folio nominated differently from the account above.</p>
          ${opts.holdings.map((h) => html`
            <fieldset class="handbook-holding">
              <legend>${h.name}</legend>
              <div class="grid-2">
                <div class="field">
                  <label for="hn-${h.id}">Nominee</label>
                  <input id="hn-${h.id}" name="holding_nominee_${h.id}" maxlength="${HANDBOOK_TEXT_MAX}" value="${h.nominee ?? ""}">
                </div>
                <div class="field">
                  <label for="hp-${h.id}">Papers kept</label>
                  <input id="hp-${h.id}" name="holding_papers_${h.id}" maxlength="${HANDBOOK_TEXT_MAX}" value="${h.papersKept ?? ""}">
                </div>
              </div>
            </fieldset>
          `)}
        </section>
      `)}
      <button type="submit" class="button button-primary">Save</button>
    </form>
  `;
}
