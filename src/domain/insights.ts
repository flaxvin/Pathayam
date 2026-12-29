/**
 * F10.5 · Spending insights — factual observations, not advice.
 *
 * The app's stance is that it states what happened and leaves the judgement to
 * the household. (Q31 later added a tax estimate on its own screen, from
 * figures a person enters there; these insights still compute nothing.) So these
 * are observations with the numbers attached — "dining is 45% above its
 * three-month average, ₹8,200 against ₹5,650" — never "you should cut back".
 *
 * Each insight compares the current (partial) month to the mean of the same
 * days of the three months before it, per category (UI-7). To be surfaced a change has to clear
 * both a proportional bar (so a category does not shout over a rounding wobble)
 * and an absolute one (so a ₹40 category does not rank next to rent).
 */

import type { DB } from "../db/db.ts";
import { budgetsFor } from "./budgets.ts";
import { queryAll } from "../db/db.ts";
import type { Paise } from "../core/money.ts";
import { formatIn } from "../core/currency.ts";
import { BaseConverter } from "./fx.ts";
import { todayIST, monthOf, addMonths, daysInMonth, type IsoDate, type MonthKey } from "../core/dates.ts";

export type InsightKind = "up" | "down" | "new" | "quiet";

export interface Insight {
  kind: InsightKind;
  categoryId: string;
  categoryName: string;
  /** This (partial) month's spend. */
  current: Paise;
  /** Mean of the three prior months, to the same day of the month while this one runs (UI-7). */
  baseline: Paise;
  /** Signed fraction vs baseline (0.45 = 45% above). */
  delta: number;
  text: string;
}

/** Only flag a move past both of these, so the list stays signal. */
const MIN_FRACTION = 0.3;
const MIN_ABSOLUTE: Paise = 100_000 as Paise; // ₹1,000

interface Row { month: string; day: number; category_id: string; name: string; spent: number }

function monthlySpendByCategory(
  db: DB, fromMonth: MonthKey, viewerMemberId?: string | null, budgetId?: string,
): Row[] {
  /*
   * 15 · Insights are sentences about envelopes — "Qwertyuiop Envelope is new
   * this month", "Groceries is 34% below its three-month average" — and they
   * appeared on Overview and Reports for every budget at once. The name of an
   * envelope in somebody else's budget, and what they spent from it, read out
   * in a sentence on the first screen of the app.
   */
  const visible = viewerMemberId === undefined
    ? null
    : budgetsFor(db, viewerMemberId ?? null).map((b) => b.id);
  // The same split-aware line set the trend uses, grouped by category and month.
  // ENG-6 · Refunds net within the month (the caller drops a total that nets to
  // 0 or less), so a purchase returned in the same month raises no insight.
  // UI-7 · By day, so the current month can be set against the same days.
  // Uncategorised lines never join a category, so income stays out.
  return queryAll<Row>(
    db,
    `WITH lines AS (
       SELECT t.date AS date, t.category_id AS category_id, t.amount AS amount
         FROM transactions t WHERE t.is_split = 0 AND t.deleted_at IS NULL
       UNION ALL
       SELECT t.date, s.category_id, s.amount
         FROM transaction_splits s JOIN transactions t ON t.id = s.transaction_id
        WHERE t.deleted_at IS NULL
     )
     SELECT substr(l.date,1,7) AS month, CAST(substr(l.date,9,2) AS INTEGER) AS day,
            l.category_id AS category_id,
            c.name AS name, COALESCE(SUM(-l.amount),0) AS spent
       FROM lines l JOIN categories c ON c.id = l.category_id
      WHERE l.date >= ? AND c.deleted_at IS NULL
        AND c.payment_account_id IS NULL
        ${visible ? `AND (c.budget_id IS NULL OR c.budget_id IN (${visible.map(() => "?").join(",")}))` : ""}
        ${budgetId ? "AND c.budget_id = ?" : ""}
      GROUP BY l.date, l.category_id`,
    `${fromMonth}-01`, ...(visible ?? []), ...(budgetId ? [budgetId] : []),
  );
}

/**
 * Observations about the current month against the trailing three.
 *
 * Ranked by how much money the change moved (an absolute rupee delta), because
 * a 200% jump on a tiny category is less worth a household's attention than a
 * 35% jump on rent. `limit` caps the list; 0 means all.
 */
export function spendingInsights(
  db: DB, today: IsoDate = todayIST(), limit = 6, viewerMemberId?: string | null, budgetId?: string,
): Insight[] {
  const thisMonth = monthOf(today);
  const priorMonths = [1, 2, 3].map((n) => addMonths(thisMonth, -n));
  const fromMonth = priorMonths[2]!;

  /*
   * UI-81 · The budget being looked at, as "Spent this month" beside it on the
   * Overview (and Out on Reports) already are. Looking at Ravi's own budget,
   * the tile read ₹17,747.97 while "Worth noticing" under it said the
   * household's Groceries were at ₹42,820.01 "so far this month".
   */
  const rows = monthlySpendByCategory(db, fromMonth, viewerMemberId, budgetId);

  /*
   * UI-7 · On the 3rd the month has three days in it. Set against whole
   * months, everything read "100% below its three-month average — ₹0 this
   * month". The current month is now set against the same days of each of the
   * three before it (the 1st to the 3rd), and against whole months only once
   * it is complete. A short month is cut at its own last day.
   */
  const day = Number(today.slice(8, 10));
  const daysOf = (m: MonthKey) => daysInMonth(Number(m.slice(0, 4)), Number(m.slice(5)));
  const partial = day < daysOf(thisMonth);
  const cutoff = (m: MonthKey) => (partial ? Math.min(day, daysOf(m)) : daysOf(m));

  // category -> month -> spent (to the cutoff, and over the whole month)
  const byCat = new Map<string, { name: string; months: Map<string, number>; whole: Map<string, number> }>();
  for (const r of rows) {
    let e = byCat.get(r.category_id);
    if (!e) { e = { name: r.name, months: new Map(), whole: new Map() }; byCat.set(r.category_id, e); }
    e.whole.set(r.month, (e.whole.get(r.month) ?? 0) + r.spent);
    if (r.day <= cutoff(r.month)) e.months.set(r.month, (e.months.get(r.month) ?? 0) + r.spent);
  }
  const positive = (v: number | undefined) => Math.max(0, v ?? 0);
  const span = day === 1 ? "the 1st" : `the first ${day} days`;

  /*
   * FX2 · Each envelope is in its own budget's currency, so its insight is
   * written in that currency, whatever screen shows it; the bars below are
   * measured in the base currency so a yen envelope is not "large" by count.
   * With every budget in rupees both are exactly what they were.
   */
  const currencyOf = categoryCurrencies(db);
  const toBase = new BaseConverter(db);
  const insights: Insight[] = [];
  for (const [categoryId, { name, months, whole }] of byCat) {
    const currency = currencyOf.get(categoryId) ?? "INR";
    const money = (v: number) => formatIn(v, currency);
    const inBase = (v: number) => currency === "INR" ? v : toBase.convert(v, currency);
    const current = positive(months.get(thisMonth)) as Paise;
    const priors = priorMonths.map((m) => positive(months.get(m)));
    // "New" means nothing at all in the three months before, not merely
    // nothing in their first few days.
    const seen = priorMonths.filter((m) => positive(whole.get(m)) > 0).length;
    // B77 · Rounded, not cast. An average of three integers is rarely an
    // integer, and `as Paise` only silences the type — it does not make the
    // value one. The Overview rendered the result as "₹13,666.66.66666666674428".
    const baseline = Math.round(priors.reduce((s, v) => s + v, 0) / 3) as Paise;

    // Brand-new spending: nothing in the prior three months, something now.
    if (current > 0 && seen === 0) {
      if (inBase(current) >= MIN_ABSOLUTE) {
        insights.push({
          kind: "new", categoryId, categoryName: name, current, baseline: 0 as Paise,
          delta: 1,
          text: `${name} is new this month — ${money(current)}, with nothing in the previous three.`,
        });
      }
      continue;
    }
    if (baseline <= 0) continue;

    const delta = (current - baseline) / baseline;
    const absDelta = Math.abs(inBase(current - baseline));
    if (absDelta < MIN_ABSOLUTE || Math.abs(delta) < MIN_FRACTION) continue;

    const against = partial
      ? `its average for ${span} of the three months before — ${money(current)} so far this month against ${money(baseline)}.`
      : `its three-month average — ${money(current)} this month against ${money(baseline)}.`;
    if (delta > 0) {
      insights.push({
        kind: "up", categoryId, categoryName: name, current, baseline, delta,
        text: `${name} is ${Math.round(delta * 100)}% above ${against}`,
      });
    } else {
      insights.push({
        kind: "down", categoryId, categoryName: name, current, baseline, delta,
        text: `${name} is ${Math.round(-delta * 100)}% below ${against}`,
      });
    }
  }

  const weight = (i: Insight) => {
    const currency = currencyOf.get(i.categoryId) ?? "INR";
    const gap = Math.abs(i.current - i.baseline);
    return currency === "INR" ? gap : Math.abs(toBase.convert(gap, currency));
  };
  insights.sort((a, b) => weight(b) - weight(a));
  return limit > 0 ? insights.slice(0, limit) : insights;
}

/** FX2 · Each envelope's budget currency, where it is not rupees. */
function categoryCurrencies(db: DB): Map<string, string> {
  try {
    return new Map(queryAll<{ id: string; currency: string }>(
      db,
      `SELECT c.id, b.currency FROM categories c JOIN budgets b ON b.id = c.budget_id
        WHERE b.currency <> 'INR'`,
    ).map((r) => [r.id, r.currency]));
  } catch (e) {
    // A database from before migration 0079 is rupees throughout.
    if (/no such column/.test(String(e))) return new Map();
    throw e;
  }
}
