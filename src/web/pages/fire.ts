/**
 * S · Financial independence.
 *
 * The screen's job is not to show a number — that part is one division — but to
 * keep the number's meaning attached to it. A FIRE target is annual spending
 * multiplied by roughly thirty, so every assumption behind it arrives magnified
 * thirty times, and a page that prints the total without its inputs is inviting
 * somebody to plan a life around arithmetic they cannot inspect.
 *
 * So the corpus is itemised, what was left out is itemised *too* and says why,
 * the withdrawal rate is a control rather than a constant, and the familiar 4%
 * answer sits next to the cautious one instead of being suppressed. Where the
 * projection cannot honestly answer — no income recorded, less than a year of
 * history, no age given for the provident-fund bridge — it says so rather than
 * printing a confident zero.
 */

import { html, when, type SafeHtml } from "../../http/html.ts";
import { formatPaise, type Paise } from "../../core/money.ts";
import { formatMonth, formatDate } from "../../core/dates.ts";
import { progressRing } from "../charts.ts";
import { FIRE_MIN_HISTORY_DAYS, type FireProjection, type CorpusLine } from "../../domain/fire.ts";

const EXCLUDED_REASON: Record<string, string> = {
  physical: "a home or vehicle — you cannot sell a tenth of it each year",
  receivable: "money owed to you, not money you hold",
  asset: "untyped, so it could be either — give it a kind to have it counted",
};

function years(value: number): string {
  if (value < 1 / 12) return "now";
  if (value < 1) return `${Math.round(value * 12)} months`;
  const whole = Math.floor(value);
  const months = Math.round((value - whole) * 12);
  if (months === 0) return `${whole} ${whole === 1 ? "year" : "years"}`;
  if (months === 12) return `${whole + 1} years`;
  return `${whole}y ${months}m`;
}

function lineTable(lines: CorpusLine[], withReason = false): SafeHtml {
  return html`
    <div class="table-scroll">
      <table>
        <tbody>
          ${lines.map((l) => html`
            <tr>
              <td><a href="/accounts/${l.accountId}">${l.label}</a>${l.countedAtOne
                ? html` <span class="chip chip-warning">no ${l.countedAtOne} rate stored · counted 1:1</span>`
                : ""}</td>
              ${when(withReason, () => html`
                <td class="faint">${EXCLUDED_REASON[l.subtype] ?? l.subtype}</td>
              `)}
              <td class="amount">${formatPaise(l.value)}</td>
            </tr>
          `)}
        </tbody>
      </table>
    </div>
  `;
}

/** "USD", "AED or USD", "AED, GBP or USD". */
function orList(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** Basis points as the form shows a percentage: 350 is "3.5", 600 is "6". */
function pct(bp: number): string {
  return (bp / 100).toFixed(2).replace(/\.?0+$/, "") || "0";
}

export function renderFire(opts: {
  projection: FireProjection;
  /** FIRE-40 · Whether the loan pages exist, so a one-off line can link to its loan. */
  loansOn?: boolean;
}): SafeHtml {
  const p = opts.projection;
  const rate = (p.assumptions.withdrawalRateBp / 100).toFixed(2).replace(/\.?0+$/, "");
  const realReturn = (p.assumptions.realReturnBp / 100).toFixed(2).replace(/\.?0+$/, "");
  const inflation = pct(p.assumptions.inflationBp);

  return html`
    <div class="row-between" style="margin-bottom:1rem">
      <h1>Financial independence</h1>
    </div>

    ${when(!p.estimateReady, () => html`
      <div class="card empty-state" data-testid="fire-not-ready">
        <div class="empty-icon" aria-hidden="true">△</div>
        <h2>Not enough history yet</h2>
        <p>
          Your estimate appears once there are ${FIRE_MIN_HISTORY_DAYS} days of
          spending history${p.estimateReadyOn
            ? html` — on <strong>${formatDate(p.estimateReadyOn)}</strong>`
            : html``}.
          A few days of spending scaled up to a year gives a target that means
          nothing, so none is shown before then.
        </p>
      </div>
    `)}

    ${when(p.estimateReady && p.annualExpenses === 0, () => html`
      <div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">△</div>
        <h2>Nothing spent yet</h2>
        <p>
          This projection is built from what the household actually spent, so it
          needs some spending to read. Categorise a few months of transactions
          and it will fill in.
        </p>
      </div>
    `)}

    ${when(p.estimateReady && p.annualExpenses > 0, () => html`
      <section class="card">
        <div class="row-between" style="align-items:center;gap:1.5rem;flex-wrap:wrap">
          <div>
            <p class="faint" style="margin:0">You would need</p>
            <p style="font-size:2rem;margin:.2rem 0">${formatPaise(p.fireNumber)}</p>
            <p class="faint" style="margin:0">
              to draw ${formatPaise(p.annualExpenses)} a year at ${rate}%, indefinitely.
            </p>
            ${when(p.basedOn !== null, () => html`
              <p class="faint" style="margin:.2rem 0 0" data-testid="fire-based-on">
                Estimate based on ${p.basedOn}.
              </p>
            `)}
          </div>
          ${progressRing({
            percent: p.progressPct,
            title: `${Math.round(p.progressPct)}% of the way there`,
            center: `${Math.round(p.progressPct)}%`,
          })}
        </div>

        <div class="grid-2" style="margin-top:1rem">
          <div>
            <p class="faint" style="margin:0">You hold</p>
            <p style="margin:.2rem 0">${formatPaise(p.corpus)}</p>
          </div>
          <div>
            <p class="faint" style="margin:0">Still to find</p>
            <p style="margin:.2rem 0">${formatPaise(p.shortfall)}</p>
          </div>
        </div>

        <p style="margin-top:1rem">
          ${p.yearsToFire === 0
            ? html`
                <strong>You are there already.</strong> What you hold covers
                ${formatPaise(p.annualExpenses)} a year at ${rate}% without
                being added to. Whether you would want to stop is a different
                question from whether the arithmetic allows it.
              `
            : p.yearsToFire === null
            ? html`
                <strong>Not from what is invested today.</strong> Growth alone
                does not carry this corpus to the target — either there is too
                little invested for ${realReturn}% to compound into enough, or
                there is nothing invested at all. Adding to it is what moves
                this, and that addition is not assumed here.
              `
            : html`
                About <strong>${years(p.yearsToFire)}</strong> away
                ${p.fireMonth ? html`— around ${formatMonth(p.fireMonth)}` : html``},
                on ${realReturn}% after inflation and
                <strong>nothing further added</strong>.
              `}
        </p>
      </section>

      <section class="card">
        <h2>Where the number comes from</h2>
        <div class="table-scroll">
          <table>
            <tbody>
              <tr>
                <td>Spending, ${spendingWindowLabel(p.observedDays)}, annualised</td>
                <td class="amount">${formatPaise(p.annualExpenses)}</td>
              </tr>
              ${p.oneOffPrepayments.map((o) => html`
                <!-- FIRE-40 · A one-off, so not annualised and not in the spending above. -->
                <tr data-testid="fire-one-off-prepayment">
                  <td>
                    One-off: prepaid ${opts.loansOn
                      ? html`<a href="/loans/${o.loanId}">${o.label}</a>`
                      : o.label} on
                    ${formatDate(o.date)} <span class="faint">· not counted as spending</span>
                  </td>
                  <td class="amount">${formatPaise(o.amount)}</td>
                </tr>
              `)}
              <tr>
                <td>Income, same window</td>
                <td class="amount">${formatPaise(p.annualIncome)}</td>
              </tr>
              <tr>
                <td>Saved <span class="faint">· not projected forward</span></td>
                <td class="amount">
                  ${formatPaise(p.annualSavings)}
                  ${p.savingsRatePct === null
                    ? html`<span class="faint"> · no income recorded</span>`
                    : html`<span class="faint"> · ${Math.round(p.savingsRatePct)}% of income</span>`}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="faint">
          Spending is money leaving your envelopes, so a card swipe counts on the
          day you make it and paying the card off afterwards does not count again.
          Transfers and income never touch an envelope. Income leaves out money
          a loan paid in and what a sale brought in: borrowed money and your own
          money coming back are not earnings. A loan prepayment is a one-off, so
          it is left out of spending and shown on its own line.
        </p>
        <p class="faint">
          Income and saving are shown because they explain the gap, but the
          projection does not spend them: it assumes you add nothing further and
          the corpus grows only on its own return. Keep saving and you will
          arrive earlier than the date above — which is the direction an estimate
          about the rest of your life ought to be wrong in.
        </p>
        ${when(p.windowIsShort, () => html`
          <p class="warn">
            There is less than a full year of history here, so this is a short
            window scaled up to a year. A single unusual month moves it a long way.
          </p>
        `)}
      </section>

      <section class="card">
        <h2>What is counted</h2>
        ${when(p.countedAtOne.length > 0, () => html`
          <!-- ENGINE-P3 (td 06-12) · Kept at 1:1 by decision, and said so. -->
          <p class="notice notice-warning" data-testid="fire-counted-at-one">
            No rate is stored for ${orList(p.countedAtOne)}, so those balances are
            counted one for one: 1 ${p.countedAtOne[0]} as ₹1. The marked lines, and
            the progress and date above, are off by that rate until one is stored.
          </p>
        `)}
        ${p.drawableLines.length > 0
          ? lineTable(p.drawableLines)
          : html`<p class="faint">Nothing drawable is tracked yet.</p>`}
        <p class="row-between"><strong>Available now</strong>
          <strong>${formatPaise(p.drawableNow)}</strong></p>

        ${when(p.lockedLines.length > 0, () => html`
          <h3>Locked until ${p.assumptions.unlockAge}</h3>
          ${lineTable(p.lockedLines)}
          <p class="faint">
            A provident fund is real money and part of the plan, but it cannot be
            drawn before ${p.assumptions.unlockAge}. It is
            ${p.assumptions.includeLocked
              ? html`counted towards the target`
              : html`left out of the target`}.
          </p>
        `)}

        ${when(p.nps.length > 0, () => html`
          <!-- CAS-NPS · Said on screen: NPS used to be counted here whole. -->
          <h3>NPS</h3>
          ${p.nps.map((n) => html`
            <p class="faint">
              <strong>${n.label}</strong>:
              ${n.tierII > 0 ? html`Tier II, ${formatPaise(n.tierII)}, can be withdrawn at any time and is counted as available now. ` : ""}
              ${n.projectedTierI !== null
                ? html`Tier I is ${formatPaise(n.tierI)} today; grown at
                    ${(p.assumptions.realReturnBp / 100).toFixed(1)}% a year after inflation, it
                    would be about ${formatPaise(n.projectedTierI)} at ${p.assumptions.unlockAge}
                    (projected, in today's rupees), about ${formatPaise(n.projectedTierINominal!)}
                    in the rupees of that year at ${inflation}% inflation. The exit rule's ₹8 lakh
                    and ₹12 lakh are fixed sums, so they are measured against that second figure.
                    At that size: ${n.rule}`
                : html`Tier I is ${formatPaise(n.tierI)} today. ${n.rule}
                    Give your age under Assumptions and the rule is applied to what it would grow to by
                    ${p.assumptions.unlockAge}, which is what counts at exit.`}
              So ${formatPaise(n.lumpSum)} of today's Tier I is counted at ${p.assumptions.unlockAge}${n.annuity > 0
                ? html` and ${formatPaise(n.annuity)} is not: it becomes a pension, not money you can draw on`
                : ""}.
              ${n.sectorAssumed
                ? html`This assumes a non-government NPS; a government employee's exits 60/40. Importing a CAS lets you say which.`
                : n.sector === "government"
                  ? html`As a government employee's NPS, it exits 60/40.`
                  : ""}
            </p>
          `)}
          <p class="faint">
            These are PFRDA's exit rules from December 2025, applied to the
            Tier I balance projected to ${p.assumptions.unlockAge} where your age is
            known; what applies is the balance when you actually exit. The pension the
            annuity pays is real income, but this page does not add it. Earlier
            versions of this page counted the whole NPS at ${p.assumptions.unlockAge}.
          </p>
        `)}

        ${when(p.excludedLines.length > 0, () => html`
          <h3>Not counted</h3>
          ${lineTable(p.excludedLines, true)}
          <p class="faint">
            ${formatPaise(p.excluded)} appears on your net worth and not here.
            Net worth asks what you are worth; this page asks what could pay for
            groceries in a year you do not work.
          </p>
        `)}
      </section>

      ${when(p.bridgeYears !== null && p.bridgeYears > 0, () => html`
        <section class="card">
          <h2>The bridge</h2>
          <p>
            Stopping then would leave about <strong>${years(p.bridgeYears!)}</strong>
            before the provident fund unlocks at ${p.assumptions.unlockAge}. That
            stretch has to come from what is available now — roughly
            ${formatPaise(Math.round(p.annualExpenses * p.bridgeYears!) as Paise)}
            at today's spending.
          </p>
          <p class="${p.bridgeCovered ? "faint" : "warn"}">
            ${p.bridgeCovered
              ? html`Your available corpus covers it.`
              : html`
                  Your available corpus does not cover it yet. A plan that counts
                  the locked fund towards the target can still fail here: the
                  money is real but arrives too late.
                `}
          </p>
        </section>
      `)}

      <section class="card">
        <h2>Assumptions</h2>
        <form method="get" action="/fire">
          <div class="grid-2">
            <div class="field">
              <label for="swr">Withdrawal rate (%)</label>
              <input id="swr" name="swr" type="text" inputmode="decimal" value="${rate}">
            </div>
            <div class="field">
              <label for="ret">Return after inflation (%)</label>
              <input id="ret" name="ret" type="text" inputmode="decimal" value="${realReturn}">
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="age">Your age (optional)</label>
              <input id="age" name="age" type="text" inputmode="numeric"
                     value="${p.assumptions.currentAge ?? ""}">
            </div>
            <div class="field">
              <label for="locked">Count locked retirement balances</label>
              <select id="locked" name="locked">
                <option value="1" ${p.assumptions.includeLocked ? "selected" : ""}>Yes</option>
                <option value="0" ${p.assumptions.includeLocked ? "" : "selected"}>No</option>
              </select>
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <!-- ENGINE-P1 (td 06-12) · Used only to pick the NPS exit rule. -->
              <label for="infl">Inflation (%), for the NPS exit rule</label>
              <input id="infl" name="infl" type="text" inputmode="decimal" value="${inflation}">
            </div>
          </div>
          <button class="button button-primary" type="submit">Recalculate</button>
        </form>

        <p class="faint" style="margin-top:1rem">
          The projection assumes no further earnings: only what is already
          invested, compounding. The 4% rule comes from US data over a 30-year
          retirement. Indian
          inflation has run higher, and stopping early asks the money to last
          longer than thirty years — both push the sustainable rate down, which
          is why this starts at 3.5%. At 4% the target would be
          ${formatPaise(p.fireNumberAtFourPercent)} instead.
        </p>
        <p class="faint">
          Every figure here is arithmetic on your own numbers and on the
          assumptions above. It is not financial advice, it assumes your spending
          stays roughly as it is, and it cannot know what markets will do.
        </p>
      </section>
    `)}
  `;
}

/**
 * UI-16 · The history the spending figure was annualised from. A household one
 * day old read "last 1 months": the figure was one day times 365. Under two
 * months it is counted in days.
 */
export function spendingWindowLabel(days: number): string {
  const d = Math.max(1, Math.round(days));
  if (d < 60) return `last ${d} ${d === 1 ? "day" : "days"}`;
  const m = Math.round(d / 30);
  return `last ${m} ${m === 1 ? "month" : "months"}`;
}
