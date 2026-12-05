/**
 * DPDP · The pages a hosted instance shows about its members' personal data.
 *
 *   · The privacy notice (`/privacy/notice`), shown on a member's first visit
 *     and again whenever NOTICE_VERSION changes. Rule 3 of the DPDP Rules, 2025
 *     asks for it to stand on its own, itemise the data and the purposes, and
 *     say how to withdraw consent, exercise rights and complain to the Board.
 *     It describes this instance as configured: a module the plan does not
 *     include is not listed as something it collects.
 *   · Your privacy (`/settings/privacy`): every consent in one place, each with
 *     its own way to withdraw, and the erasure requests.
 *   · The Gmail consent step, before the member is sent to Google.
 *   · The note an erased household answers with.
 *
 * Everything said here must stay true of the code. In particular: ordinary
 * reads by a member are not logged, so nothing here says "all access is
 * logged"; and backups are not edited by an erasure, so nothing here says
 * erasure reaches them before they age out.
 */

import { html, when, type SafeHtml } from "../../http/html.ts";
import { formatDateTime } from "../../core/dates.ts";
import { formatPaise } from "../../core/money.ts";
import type { Features } from "../../features.ts";
import type { HostedPrivacy } from "../../privacy/settings.ts";
import { ERASURE_NOTICE_HOURS } from "../../privacy/settings.ts";
import { FRESH_SIGN_IN_MINUTES } from "../../privacy/erasure.ts";
import { NOTICE_VERSION, type ConsentRow } from "../../privacy/consent.ts";
import type { ErasureRequest } from "../../privacy/erasure.ts";
import type { Departure } from "../../domain/departure.ts";
import { LABELS, EXPLAINS } from "./departure.ts";

export interface NoticeContext {
  hosted: HostedPrivacy;
  features: Features;
  /** Days a backup can be restored from; null or Infinity as in Limits. */
  backupRetentionDays: number | null;
}

/** "6 March 2027"-free: dates on screen are DD-MM-YYYY (L3). */
function versionLabel(): string {
  const [y, m, d] = NOTICE_VERSION.split("-");
  return `${d}-${m}-${y}`;
}

function backupWords(days: number | null): string {
  if (days === null) return "until fourteen newer backups have replaced them";
  if (!Number.isFinite(days)) return "for as long as your plan keeps them, which on this plan has no age limit";
  return `for up to ${days} days`;
}

function contact(hosted: HostedPrivacy): SafeHtml {
  return html`${hosted.grievance.name}, <!--email_off--><a href="mailto:${hosted.grievance.email}">${hosted.grievance.email}</a><!--/email_off-->`;
}

/** The notice's body, shared by the first-visit page and the copy kept under Settings. */
function noticeBody(ctx: NoticeContext): SafeHtml {
  const f = ctx.features;
  const gmail = f.gmail || f.gmailByo;
  return html`
    <p>
      This instance of Pathayam is run for your household by Flaxvin Technologies.
      Under the Digital Personal Data Protection Act, 2023, we are the Data
      Fiduciary for the personal data in it. This page says what we hold, why,
      for how long, and what you can do about it. It is short on purpose, and
      it is the whole of it: you do not need to read anything else first.
    </p>

    <h2>What we hold, and why</h2>
    <div class="table-scroll">
    <table>
      <thead><tr><th>What</th><th>Why</th></tr></thead>
      <tbody>
        <tr>
          <td>Your name, email address and, if your sign-in gives one, a profile picture. A password only as a one-way hash.</td>
          <td>To sign you in and to show who made each change.</td>
        </tr>
        <tr>
          <td>Everything you or your household enter or import: accounts, balances, transactions, payees, envelopes${f.loans ? ", loans" : ""}${f.assets ? ", holdings" : ""}${f.insurance ? ", insurance policies" : ""}${f.attachments ? ", receipts you attach" : ""}.</td>
          <td>Budgeting. It is the product: we keep it to show it back to you.</td>
        </tr>
        <tr>
          <td>If you add them: your name as a bank prints it, date of birth, PAN and similar details used to open a password-protected statement.</td>
          <td>So a statement opens without you typing its password each month.</td>
        </tr>
        ${when(f.tax, () => html`
          <tr>
            <td>If you enter them: your income, deductions and tax payments for a year.</td>
            <td>To estimate your tax under each regime.</td>
          </tr>`)}
        ${when(gmail, () => html`
          <tr>
            <td>Only if you connect Gmail: the transaction details read from your banks' emails, and a token that lets us read them again. Message bodies are read and dropped.</td>
            <td>Fetching bank alerts and statements, so you do not download and upload them by hand. You are asked separately before it starts.</td>
          </tr>`)}
        ${when(f.ai, () => html`
          <tr>
            <td>Only if you connect an AI app: which app, when, and a log of each question it asked (not the answers), kept 90 days.</td>
            <td>Answering what you ask that app. What it reads goes to that app's provider, under their terms. You are asked separately for each app.</td>
          </tr>`)}
        ${when(f.forwarding, () => html`
          <tr>
            <td>Only if you set up the forwarding address: a line for each forwarded email (sender, subject, what happened), and a locked statement until it opens. Each goes after 90 days at most.</td>
            <td>Reading the bank emails you forward into Review.</td>
          </tr>`)}
        <tr>
          <td>A security log: each sign-in and the address it came from, failed password sign-ins and lockouts (the address only, not the email typed), consents given and withdrawn, exports and CSV downloads, erasure requests and AI connections. No amounts and nothing you typed.</td>
          <td>Spotting and investigating misuse of your account. Kept ${ctx.hosted.securityLogDays} days, as the DPDP Rules require at least a year, then deleted.</td>
        </tr>
        <tr>
          <td>An ordinary request log: the page asked for, the result and how long it took. Never a form, a search or an amount.</td>
          <td>Keeping the service running.</td>
        </tr>
      </tbody>
    </table></div>
    <p class="faint">
      We do not log which pages you read, we do not sell your data, use it for
      advertising or train any model on it.
    </p>

    <h2>Who else handles it</h2>
    <ul>
      <li><strong>Fly.io</strong> runs the server and stores the database on a disk it encrypts at rest, in Singapore unless we agreed another region with you.</li>
      <li><strong>Cloudflare</strong> sits in front of our domains.</li>
      <li><strong>Razorpay</strong> takes payment. We never see your full card details.</li>
      ${when(gmail, () => html`<li><strong>Google</strong>, only if you sign in with Google or connect Gmail.</li>`)}
      ${when(f.ai, () => html`<li><strong>The AI app you connect</strong>, if you connect one. You choose it, and it works under its own provider's terms, not ours.</li>`)}
    </ul>

    <h2>How long we keep it</h2>
    <p>
      For as long as your plan runs, or until you ask us to erase it. Backups
      are copies of the whole database for recovering from a disaster. We do not
      edit them, so something you erase stays in the backups taken before
      ${backupWords(ctx.backupRetentionDays)}, and then they are gone. Our
      hosting provider also keeps its own snapshots of the disk for a few days.
      When a plan ends, everything is deleted five days later, backups included.
    </p>

    <h2>Your rights</h2>
    <ul>
      <li><strong>See it.</strong> Download everything you can see, any time, from <a href="/export.json">the export</a>.</li>
      <li><strong>Correct it.</strong> Every figure is yours to edit.</li>
      <li><strong>Withdraw consent.</strong> In <a href="/settings/privacy">Settings → Your privacy</a>, one button for each thing you agreed to. Withdrawing is as easy as agreeing was.</li>
      <li><strong>Erase it.</strong> From the same page, for you alone or for the whole household. It waits ${ERASURE_NOTICE_HOURS} hours so it can be cancelled, then runs.</li>
      <li><strong>Nominate someone</strong> to act for you if you die or cannot act yourself. Write to us.</li>
      <li><strong>Complain.</strong> Write to us first and we will answer within 30 days. If we have not put it right, you can complain to the Data Protection Board of India.</li>
    </ul>

    <h2>Who to ask</h2>
    <p>Questions, requests and grievances: ${contact(ctx.hosted)}.</p>
    <p class="faint">Notice version ${versionLabel()}. If it changes, you will see it again before you carry on.</p>
  `;
}

/** The first-visit page, with the button; or, once accepted, the same notice to read again. */
export function renderNoticePage(
  ctx: NoticeContext & { accepted: ConsentRow | null; next: string },
): SafeHtml {
  return html`
    <div class="prose-page">
      <h1>Your data, in plain words</h1>
      ${noticeBody(ctx)}
      ${ctx.accepted
        ? html`<p class="faint">You accepted this version on ${formatDateTime(ctx.accepted.given_at)}.
                 <a href="/settings/privacy">Your privacy settings</a></p>`
        : html`
            <form class="card" method="post" action="/privacy/notice/accept">
              <input type="hidden" name="next" value="${ctx.next}">
              <p>
                Choosing <strong>I agree</strong> lets us process your data for
                budgeting as described above. Gmail and AI apps are not switched
                on by this: each asks you separately.
              </p>
              <button class="button-primary" type="submit">I agree</button>
            </form>
            <form method="post" action="/signout">
              <button class="button-quiet" type="submit">Not now, sign me out</button>
            </form>
          `}
    </div>
  `;
}

export interface PrivacySettingsView extends NoticeContext {
  memberName: string;
  notice: ConsentRow | null;
  /** Live consents for Gmail and AI, newest first. */
  consents: ConsentRow[];
  gmailConnected: { email: string } | null;
  aiConnections: { id: string; clientName: string; createdAt: string }[];
  aiTokens: { id: string; name: string; createdAt: string }[];
  forwarding: boolean;
  mine: ErasureRequest | null;
  household: ErasureRequest | null;
  departure: Departure | null;
  onlyMember: boolean;
  /**
   * SEC-P4 · What asking for a household erasure needs from this member: their
   * password, or (with none) a sign-in in the last few minutes, which this
   * session is ("fresh") or is not ("stale").
   */
  householdProof: "password" | "fresh" | "stale";
  /** SEC-P4 · Whether this instance can email members (mail/outbound.ts). */
  mailOn: boolean;
  /**
   * FAMILY-2 · A view-only member erases their own data; the household's
   * erasure, asking for it or cancelling it, is for full members.
   */
  viewOnly?: boolean;
  requestedByName: (memberId: string) => string;
}

function whenDue(r: ErasureRequest): SafeHtml {
  return html`${formatDateTime(r.due_at)}`;
}

export function renderPrivacySettings(v: PrivacySettingsView): SafeHtml {
  const gmail = v.features.gmail || v.features.gmailByo;
  return html`
    <p class="faint"><a href="/settings">← Settings</a></p>
    <h1>Your privacy</h1>
    <p class="muted">
      Everything you have agreed to on this instance, with a way to take each one
      back, and how to have your data erased.
    </p>

    ${when(v.household, () => html`
      <section class="card" id="household-erasure" style="border-color:var(--danger)">
        <h2>This household is due to be erased</h2>
        <p>
          ${v.requestedByName(v.household!.requested_by)} asked on
          ${formatDateTime(v.household!.requested_at)}. Unless somebody cancels,
          every member and every figure in it will be deleted on
          ${whenDue(v.household!)}, and nobody will be able to sign in again.
        </p>
        ${v.viewOnly
          ? html`<p class="faint">A full member of the household can cancel it.</p>`
          : html`<form method="post" action="/settings/privacy/erasure/${v.household!.id}/cancel">
                   <button type="submit">Cancel the erasure</button>
                 </form>`}
      </section>`)}

    <section class="card">
      <h2>The privacy notice</h2>
      ${v.notice
        ? html`<p>You accepted it on ${formatDateTime(v.notice.given_at)}.
                 <a href="/privacy/notice">Read it again</a>.</p>
               <p class="faint">
                 Budgeting is what this instance is for, so the way to stop it is
                 to ask for your data to be erased, below.
               </p>`
        : html`<p><a href="/privacy/notice">Read the notice</a>.</p>`}
    </section>

    ${when(gmail, () => html`
      <section class="card" id="gmail-consent">
        <h2>Gmail</h2>
        ${v.gmailConnected
          ? html`
              <p>
                Connected to ${v.gmailConnected.email}, so bank alerts and
                statements can be fetched from it.
                ${(() => {
                  const c = v.consents.find((r) => r.purpose === "gmail");
                  return c ? html`You agreed on ${formatDateTime(c.given_at)}.` : html``;
                })()}
              </p>
              <form method="post" action="/gmail/disconnect">
                <input type="hidden" name="back" value="/settings/privacy">
                <button class="button-danger" type="submit">Disconnect Gmail</button>
              </form>
              <p class="faint">The stored access is deleted at once. Transactions already read stay in your ledger.</p>`
          : html`<p>Not connected. Nothing is read from your mailbox.</p>`}
      </section>`)}

    ${when(v.features.ai || v.features.apiTokens, () => html`
      <section class="card" id="ai-consent">
        <h2>AI apps</h2>
        ${v.aiConnections.length === 0 && v.aiTokens.length === 0
          ? html`<p>None connected. Nothing is sent to an AI provider.</p>`
          : html`
              <p>Each of these can read what you can see and send it to its provider.</p>
              <ul class="plain">
                ${v.aiConnections.map((c) => html`
                  <li class="row" style="justify-content:space-between;gap:.6rem;padding:.4rem 0">
                    <span>${c.clientName} <span class="faint">· since ${formatDateTime(c.createdAt)}</span></span>
                    <form method="post" action="/tokens/connections/${c.id}/revoke">
                      <input type="hidden" name="back" value="/settings/privacy">
                      <button class="button-small button-danger" type="submit">Disconnect</button>
                    </form>
                  </li>`)}
                ${v.aiTokens.map((t) => html`
                  <li class="row" style="justify-content:space-between;gap:.6rem;padding:.4rem 0">
                    <span>${t.name} <span class="faint">· key made ${formatDateTime(t.createdAt)}</span></span>
                    <form method="post" action="/tokens/${t.id}/revoke">
                      <input type="hidden" name="back" value="/settings/privacy">
                      <button class="button-small button-danger" type="submit">Disconnect</button>
                    </form>
                  </li>`)}
              </ul>
              <p class="faint">Disconnecting stops any further reading. It cannot recall what the provider already received.</p>`}
      </section>`)}

    ${when(v.forwarding, () => html`
      <section class="card">
        <h2>Forwarding address</h2>
        <p>You have one. Remove it from <a href="/settings#forwarding">Settings</a>, and mail sent to it is no longer read.</p>
      </section>`)}

    <section class="card" id="erase-me">
      <h2>Erase my data</h2>
      ${v.mine
        ? html`
            <p>
              You asked on ${formatDateTime(v.mine.requested_at)}. It runs on
              ${whenDue(v.mine)} unless you cancel it.
            </p>
            ${when(v.mine.held_reason, () => html`<p class="notice-warning">${v.mine!.held_reason}</p>`)}
            <form method="post" action="/settings/privacy/erasure/${v.mine.id}/cancel">
              <button type="submit">Cancel my request</button>
            </form>`
        : v.onlyMember
          ? html`<p>You are the only member, so erasing you means erasing the household, below.</p>`
          : html`
              <p>
                You will be signed out everywhere and will not be able to sign in
                again. Your sign-in details, connections, statement details, tax
                figures, logs of your AI apps, and lines you imported that are
                still waiting in Review or were dismissed are deleted, and your
                name is replaced by “Former member”.
              </p>
              <p>
                What you entered about the household's money stays with the
                household, because it is their record too: the transactions keep
                their amounts and say a former member entered them.
              </p>
              <form method="post" action="/settings/privacy/erasure">
                <input type="hidden" name="scope" value="member">
                ${departureChoice(v.departure)}
                <label class="row" style="gap:.5rem;margin:.6rem 0">
                  <input type="checkbox" name="confirm" value="1" required>
                  <span>I understand this cannot be undone once it runs.</span>
                </label>
                <button class="button-danger" type="submit">Erase my data in ${ERASURE_NOTICE_HOURS} hours</button>
              </form>`}
    </section>

    ${when(!v.household && !v.viewOnly, () => html`
      <section class="card" id="erase-household">
        <h2>Erase the whole household</h2>
        <p>
          Every member, account and figure is deleted, and this instance stops
          letting anyone in. Download <a href="/export.json">an export</a> first
          if you want to keep anything. Every member ${v.mailOn ? "is emailed, " : ""}sees the
          request on every page and can cancel it for ${ERASURE_NOTICE_HOURS} hours.
        </p>
        ${v.householdProof === "stale"
          ? html`<p class="notice-info">
                   To ask for this, <strong>sign out and sign in again</strong>, then
                   come back here within ${FRESH_SIGN_IN_MINUTES} minutes. It makes sure the
                   person asking is you, not somebody at a computer you left signed in.
                 </p>`
          : html`
              <form method="post" action="/settings/privacy/erasure">
                <input type="hidden" name="scope" value="household">
                ${when(v.householdProof === "password", () => html`
                  <label style="display:block;margin:.6rem 0">
                    <span>Your password</span>
                    <input type="password" name="password" autocomplete="current-password" required>
                  </label>`)}
                <label class="row" style="gap:.5rem;margin:.6rem 0">
                  <input type="checkbox" name="confirm" value="1" required>
                  <span>I understand everyone's data will be deleted and cannot be brought back.</span>
                </label>
                <button class="button-danger" type="submit">Erase the household in ${ERASURE_NOTICE_HOURS} hours</button>
              </form>`}
      </section>`)}

    <section class="card">
      <h2>Backups</h2>
      <p>
        Backups are whole copies of the database for recovering from a disaster,
        and an erasure does not edit them. What is erased stays in backups taken
        before it ${backupWords(v.backupRetentionDays)}, and our hosting
        provider's own disk snapshots for a few days. If a backup is ever
        restored, every erasure made since is run again straight away.
      </p>
    </section>

    <p>Questions or a complaint: ${contact(v.hosted)}.</p>
  `;
}

function departureChoice(d: Departure | null): SafeHtml {
  if (!d || d.standing === "even") return html``;
  const amount = formatPaise(d.outstanding);
  return html`
    <fieldset style="border:0;padding:0;margin:.6rem 0">
      <legend><strong>${amount} is outstanding between you and the household.</strong> How should it end? The app will not pick for you.</legend>
      ${d.options.map((option) => html`
        <label class="row" style="gap:.6rem;align-items:flex-start;padding:.4rem 0">
          <input type="radio" name="resolution" value="${option}" required>
          <span><strong>${LABELS[option] ?? option}</strong>
            <div class="faint">${EXPLAINS[option]?.("you", amount) ?? ""}</div></span>
        </label>`)}
    </fieldset>
  `;
}

/** Shown before the member is sent to Google, on a hosted instance. */
export function renderGmailConsent(hosted: HostedPrivacy): SafeHtml {
  return html`
    <div class="prose-page">
      <p class="faint"><a href="/settings#gmail">← Settings</a></p>
      <h1>Connect Gmail?</h1>
      <p>Before Google asks you, here is what connecting does.</p>
      <ul>
        <li>We search your mailbox only for emails from the bank senders you have set up, and read each one into a transaction for you to review.</li>
        <li>The email itself is read and dropped. We keep the transaction details and a token that lets us search again.</li>
        <li>Nothing from your mailbox is shared with anyone, used for advertising or used to train a model.</li>
        <li>You can disconnect any time from Settings → Your privacy, and the token is deleted at once.</li>
      </ul>
      <form class="card" method="post" action="/gmail/connect">
        <label class="row" style="gap:.5rem;margin-bottom:.8rem">
          <input type="checkbox" name="agree" value="1" required>
          <span>I agree to my bank emails being read for this purpose.</span>
        </label>
        <button type="submit">Continue to Google</button>
        <a class="button button-quiet" href="/settings#gmail">Not now</a>
      </form>
      <p class="faint">Questions: ${contact(hosted)}.</p>
    </div>
  `;
}

/** One line added to the AI consent screens on a hosted instance. */
export function aiConsentLine(clientName: string | null): SafeHtml {
  return html`
    <p class="notice-info">
      Connecting means what ${clientName ?? "the app"} asks for, from what you can
      see, is sent to its provider to answer you, under that provider's terms.
      Allowing it records your consent, and you can withdraw it from Settings →
      Your privacy at any time.
    </p>
  `;
}

/** What an erased household answers every request with. */
export function renderErased(hosted: HostedPrivacy | null): SafeHtml {
  return html`
    <div class="prose-page">
      <h1>This household has been erased</h1>
      <p>
        At a member's request, everything that was here has been deleted. There
        is nothing left to sign in to.
      </p>
      ${hosted ? html`<p>Questions: ${contact(hosted)}.</p>` : html``}
    </div>
  `;
}
