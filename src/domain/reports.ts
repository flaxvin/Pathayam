/**
 * F10 · Reports and the query screen · F16 · Search.
 *
 * F10.3 is the design decision that shapes this: **one** filterable, sortable,
 * groupable transaction table, saveable as a named view — rather than a
 * proliferation of report presets. The presets in F10.1 are then just saved
 * filters over the same query, which is why they cost almost nothing here.
 *
 * F10.2: every figure drills down to the transactions behind it, so no number
 * is a dead end.
 */

import { formatTaxYear } from "./tax-year.ts";
import { notIncomeRowSql, notIncomeTransactionIds } from "./borrowed.ts";
import type { DB } from "../db/db.ts";
import { queryAll } from "../db/db.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { hiddenTransactionSql, hiddenCategorySql, hiddenAccountSql } from "./member-scope.ts";
import {
  todayIST, addDays, addMonths, daysInMonth, monthOf, fiscalYearOf, fiscalYearRange, formatFiscalYear,
  heldMoreThanMonths, lastDayOfMonth, type IsoDate, type MonthKey,
} from "../core/dates.ts";
import { csvCell } from "../core/csv.ts";
import { exponentOf } from "../core/currency.ts";
import {
  SPENT_AMOUNT_SQL, PORTFOLIO_PURCHASE_IDS_SQL, convertedPrincipalByTransaction,
} from "../engine/repository.ts";

export interface TransactionFilter {
  from?: IsoDate;
  to?: IsoDate;
  accountIds?: string[];
  categoryIds?: string[];
  payeeIds?: string[];
  tagNames?: string[];
  ownerIds?: string[];
  minAmount?: Paise;
  maxAmount?: Paise;
  /** F16.1: matches payees, memos and raw imported strings. */
  text?: string;
  direction?: "in" | "out";
  uncategorisedOnly?: boolean;
  includeTransfers?: boolean;
  /**
   * 15 · Which budget's money this is about.
   *
   * Deliberately an option rather than a default. `16`'s decision is that reports
   * offer every scope rather than picking one: a household wants to ask about its
   * own money, about somebody's own money, and about all of it, and which of those
   * is interesting changes with the question.
   *
   * A row belongs to a budget through **either** end — the account the money moved
   * on, or the envelope it was filed to — because those differ exactly when one of
   * you paid for something shared, and both answers are ones somebody might want.
   */
  budgetId?: string;
  /**
   * H2.2 · Who is asking.
   *
   * A private account is its holder's alone, and every index respected that —
   * the accounts list, net worth, the loans page — while this, the query every
   * other screen is built on, respected nothing. Query, its CSV export and the
   * reports all showed one member's private spending to the rest of the
   * household, line by line, payee and amount and envelope.
   *
   * Omitted means everything, which is what a whole-database export and the
   * month close want. Screens pass the authenticated member.
   */
  viewerMemberId?: string | null;
  /** Rows to return at most. Omitted means every match: totals are built on this. */
  limit?: number;
}

/**
 * H2.2 · The one predicate, so every report asks it the same way.
 *
 * A private account is its holder's alone. Passing `undefined` means "count
 * everything", which is what a whole-database export, a snapshot and the month
 * close want; a screen passes the authenticated member and gets their view.
 */
function visibilityClause(
  viewerMemberId: string | null | undefined, alias = "a",
): { sql: string; params: string[] } {
  if (viewerMemberId === undefined) return { sql: "", params: [] };
  return {
    sql: ` AND (${alias}.visibility <> 'private' OR ${alias}.holder_member_id IS ?)`,
    params: [viewerMemberId as string],
  };
}

/**
 * The same, for a report over transactions (aliased `t`): memberScope's rule,
 * the account **and** the envelope. The account half alone counted spending on
 * a household-visible account in Ravi's own budget, filed to his own envelope —
 * a row every other screen hides from Priya — so her tag chart named his tag
 * and her heatmap put its amount on its day.
 */
function hiddenClause(viewerMemberId: string | null | undefined): { sql: string; params: (string | null)[] } {
  if (viewerMemberId === undefined) return { sql: "", params: [] };
  const hidden = hiddenTransactionSql("t", viewerMemberId);
  return { sql: ` AND NOT ${hidden.sql}`, params: hidden.params };
}

export interface QueryRow {
  id: string;
  date: IsoDate;
  account: string;
  accountId: string;
  payee: string | null;
  category: string | null;
  categoryId: string | null;
  memo: string | null;
  amount: Paise;
  owner: string | null;
  cleared: number;
  isTransfer: number;
  raw_narration: string | null;
  /**
   * UI-12 · Set on a row that stands for a month's spending from a source the
   * viewer may not see (hiddenSourceRows): what to call it. It has no id and
   * links nowhere.
   */
  hiddenSource?: string;
  /**
   * REPORTS-4 · Set by ReportCurrency on a row whose account keeps another
   * currency than the household's base: the row's own figure. `amount` is
   * then the base-currency figure the totals add up.
   */
  own?: { amount: number; currency: string };
  /** REPORTS-4 · No rate is stored for `own.currency`: listed, not totalled. */
  noRate?: boolean;
}

/**
 * The one query everything else is built on.
 *
 * Splits are expanded into their own rows so a split transaction appears once
 * per category — otherwise a spending-by-category report would attribute the
 * whole amount to whichever category happened to be first.
 */
export function queryTransactions(db: DB, filter: TransactionFilter = {}): QueryRow[] {
  const where: string[] = ["t.deleted_at IS NULL"];
  const params: (string | number | null)[] = [];

  if (!filter.includeTransfers) {
    where.push("t.transfer_pair_id IS NULL");
    /*
     * WEALTH-34 · A loan's own ledger is the other side of a movement already
     * counted where the money moved. An EMI is −₹8,885 on the bank, filed to
     * the loan's envelope, and +₹8,885 on the loan account — a managed pair,
     * not a transfer pair, so the loan's leg passed the test above and every
     * instalment showed as ₹8,885 "In" (on /query, its CSV, and a month's
     * income at close). Disbursements and card-EMI conversions did the same.
     * Asked for by name, the loan account's rows are still there.
     */
    const named = filter.accountIds ?? [];
    where.push(
      `t.account_id NOT IN (SELECT account_id FROM loans` +
        (named.length ? ` WHERE account_id NOT IN (${named.map(() => "?").join(",")}))` : `)`),
    );
    params.push(...named);
  }
  if (filter.viewerMemberId !== undefined) {
    // 15 · memberScope's rule: the account the money moved on, and the envelope
    // it was filed to. The account alone let a household-visible account in
    // somebody's own budget print their private envelope on every row.
    const hidden = hiddenTransactionSql("t", filter.viewerMemberId);
    where.push(`NOT ${hidden.sql}`);
    params.push(...hidden.params);
  }
  if (filter.from) { where.push("t.date >= ?"); params.push(filter.from); }
  if (filter.to) { where.push("t.date <= ?"); params.push(filter.to); }
  if (filter.direction === "out") where.push("line.amount < 0");
  if (filter.direction === "in") where.push("line.amount > 0");
  if (filter.uncategorisedOnly) where.push("line.category_id IS NULL");
  if (filter.budgetId) {
    where.push(
      `(a.budget_id = ? OR line.category_id IN (SELECT id FROM categories WHERE budget_id = ?))`,
    );
    params.push(filter.budgetId, filter.budgetId);
  }

  if (filter.accountIds?.length) {
    where.push(`t.account_id IN (${filter.accountIds.map(() => "?").join(",")})`);
    params.push(...filter.accountIds);
  }
  if (filter.categoryIds?.length) {
    where.push(`line.category_id IN (${filter.categoryIds.map(() => "?").join(",")})`);
    params.push(...filter.categoryIds);
  }
  if (filter.payeeIds?.length) {
    where.push(`t.payee_id IN (${filter.payeeIds.map(() => "?").join(",")})`);
    params.push(...filter.payeeIds);
  }
  if (filter.ownerIds?.length) {
    where.push(`t.owner_member_id IN (${filter.ownerIds.map(() => "?").join(",")})`);
    params.push(...filter.ownerIds);
  }
  if (filter.minAmount !== undefined) { where.push("ABS(line.amount) >= ?"); params.push(filter.minAmount); }
  if (filter.maxAmount !== undefined) { where.push("ABS(line.amount) <= ?"); params.push(filter.maxAmount); }

  if (filter.text) {
    // F16.1: payees, memos, categories, tags and the raw imported string.
    where.push(
      `(p.name LIKE ? OR t.memo LIKE ? OR t.raw_narration LIKE ? OR c.name LIKE ?
        OR EXISTS (SELECT 1 FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id
                    WHERE tt.transaction_id = t.id AND g.name LIKE ?))`,
    );
    const like = `%${filter.text}%`;
    params.push(like, like, like, like, like);
  }

  if (filter.tagNames?.length) {
    where.push(
      `EXISTS (SELECT 1 FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id
                WHERE tt.transaction_id = t.id
                  AND g.name IN (${filter.tagNames.map(() => "?").join(",")}))`,
    );
    params.push(...filter.tagNames);
  }

  /*
   * DEBUG-ENGINE-4 · No cap unless one is asked for. The default was 500, a
   * page of HTML, and the month close and the reports' spending by envelope
   * totalled what came back — so a busy month, or a year, summed only its
   * newest 500 lines. SQLite reads a negative LIMIT as none.
   */
  params.push(filter.limit ?? -1);

  return queryAll<QueryRow>(
    db,
    `WITH lines AS (
       SELECT t.id AS tx_id, t.category_id AS category_id, t.amount AS amount
         FROM transactions t WHERE t.is_split = 0
       UNION ALL
       SELECT s.transaction_id, s.category_id, s.amount FROM transaction_splits s
     )
     SELECT t.id, t.date, a.name AS account, t.account_id AS accountId,
            p.name AS payee, c.name AS category, line.category_id AS categoryId,
            t.memo, line.amount AS amount, m.name AS owner, t.cleared,
            CASE WHEN t.transfer_pair_id IS NULL THEN 0 ELSE 1 END AS isTransfer,
            t.raw_narration
       FROM transactions t
       JOIN lines line ON line.tx_id = t.id
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN payees p ON p.id = t.payee_id
       LEFT JOIN categories c ON c.id = line.category_id
       LEFT JOIN members m ON m.id = t.owner_member_id
      WHERE ${where.join(" AND ")}
      ORDER BY t.date DESC, t.created_at DESC
      LIMIT ?`,
    ...params,
  );
}

export interface GroupedTotal {
  key: string;
  label: string;
  total: Paise;
  count: number;
}

export type GroupBy = "category" | "payee" | "account" | "owner" | "month" | "tag";

/**
 * UI-12 · Spending a viewer may not see, filed to an envelope they can.
 *
 * A member may pay for the household from their own private account and file
 * it to a household envelope: that is spending on the household's behalf, and
 * their commitment to the household covers it. The budget counted it ("Personal
 * spent ₹6,010") while Explain, Reports and Query left the row out with
 * everything else about that account, so they showed ₹2,400 and nothing said
 * where the other ₹3,610 went.
 *
 * Here it is, one total per hidden source, envelope and month: no payee, no
 * date, no account, no memo. A source is the member whose private account it
 * was (`account`), or, for a split row on an account the viewer can see, the
 * other member's own envelope beside this one (`envelope`). The source key is
 * an opaque index, never a member id. Month and envelope are already what the
 * budget grid shows.
 */
export interface HiddenSourceLine {
  /** 1, 2, … in a stable order; only tells sources apart. */
  source: number;
  reason: "account" | "envelope";
  categoryId: string;
  category: string;
  month: MonthKey;
  amount: Paise;
}

export function hiddenSourceSpending(
  db: DB, viewerMemberId: string | null,
  opts: { from?: IsoDate; to?: IsoDate; categoryIds?: string[]; budgetId?: string; direction?: "in" | "out" } = {},
): HiddenSourceLine[] {
  const hiddenTx = hiddenTransactionSql("t", viewerMemberId);
  const hiddenCat = hiddenCategorySql("line.category_id", viewerMemberId);
  const hiddenAcct = hiddenAccountSql("a", viewerMemberId);
  const where: string[] = [
    "t.deleted_at IS NULL", "t.transfer_pair_id IS NULL",
    "t.account_id NOT IN (SELECT account_id FROM loans)",
    "line.category_id IS NOT NULL",
    `${hiddenTx.sql}`, `NOT ${hiddenCat.sql}`,
  ];
  const params: (string | number | null)[] = [...hiddenTx.params, ...hiddenCat.params];
  if (opts.from) { where.push("t.date >= ?"); params.push(opts.from); }
  if (opts.to) { where.push("t.date <= ?"); params.push(opts.to); }
  if (opts.direction === "out") where.push("line.amount < 0");
  if (opts.direction === "in") where.push("line.amount > 0");
  if (opts.categoryIds?.length) {
    where.push(`line.category_id IN (${opts.categoryIds.map(() => "?").join(",")})`);
    params.push(...opts.categoryIds);
  }
  if (opts.budgetId) { where.push("c.budget_id = ?"); params.push(opts.budgetId); }

  const rows = queryAll<{
    holder: string | null; via_account: number; category_id: string; category: string; month: string; amount: number;
  }>(
    db,
    `WITH lines AS (
       SELECT t.id AS tx_id, t.category_id AS category_id, t.amount AS amount
         FROM transactions t WHERE t.is_split = 0
       UNION ALL
       SELECT s.transaction_id, s.category_id, s.amount FROM transaction_splits s
     )
     SELECT CASE WHEN ${hiddenAcct.sql} THEN a.holder_member_id ELSE NULL END AS holder,
            CASE WHEN ${hiddenAcct.sql} THEN 1 ELSE 0 END AS via_account,
            line.category_id AS category_id, c.name AS category,
            substr(t.date, 1, 7) AS month, SUM(line.amount) AS amount
       FROM transactions t
       JOIN lines line ON line.tx_id = t.id
       JOIN accounts a ON a.id = t.account_id
       JOIN categories c ON c.id = line.category_id
      WHERE ${where.join(" AND ")}
      GROUP BY holder, via_account, line.category_id, month
      HAVING SUM(line.amount) <> 0
      ORDER BY month DESC, c.name, holder`,
    ...hiddenAcct.params, ...hiddenAcct.params, ...params,
  );
  // Opaque, stable numbering: by member id, so the same person is the same
  // number on every screen, without the id itself leaving the server.
  const keys = [...new Set(rows.map((r) => `${r.via_account}:${r.holder ?? ""}`))].sort();
  return rows.map((r) => ({
    source: keys.indexOf(`${r.via_account}:${r.holder ?? ""}`) + 1,
    reason: r.via_account ? "account" : "envelope",
    categoryId: r.category_id,
    category: r.category,
    month: r.month as MonthKey,
    amount: r.amount as Paise,
  }));
}

/** UI-12 · How a hidden source is named: never by person, account or payee. */
export function hiddenSourceLabel(line: Pick<HiddenSourceLine, "reason">): string {
  return line.reason === "account"
    ? "Spent from another member's private account (their commitment to the household covers it)"
    : "Part of a payment split with another member's own envelope";
}

/** UI-12 · The Explain line for one hidden source's total in an envelope. */
export function hiddenSourceSentence(reason: HiddenSourceLine["reason"], amount: number): string {
  const figure = formatPaise(Math.abs(amount));
  const verb = amount < 0 ? "spent" : "came back";
  return reason === "account"
    ? `${figure} ${verb} from another member's private account (their commitment to the household covers it)`
    : `${figure} ${verb} as part of a payment split with another member's own envelope`;
}

/**
 * UI-12 · The same lines as Query rows, so totals, groupings and the CSV
 * reconcile with the budget. Only for a filter that a total of hidden rows can
 * honestly answer: an account, payee, text, tag, owner or amount filter asks
 * about details these rows do not carry, so they are left out then.
 */
export function hiddenSourceRows(db: DB, filter: TransactionFilter): QueryRow[] {
  if (filter.viewerMemberId === undefined) return [];
  if (filter.accountIds?.length || filter.payeeIds?.length || filter.ownerIds?.length ||
      filter.text || filter.tagNames?.length || filter.minAmount !== undefined ||
      filter.maxAmount !== undefined || filter.uncategorisedOnly || filter.includeTransfers) {
    return [];
  }
  return hiddenSourceSpending(db, filter.viewerMemberId, {
    from: filter.from, to: filter.to, categoryIds: filter.categoryIds,
    budgetId: filter.budgetId, direction: filter.direction,
  }).map((l) => {
    const monthEnd = lastDayOfMonth(l.month);
    return {
      id: "",
      date: filter.to && filter.to < monthEnd ? filter.to : monthEnd,
      account: "Another member's private account",
      accountId: `hidden-source-${l.source}`,
      payee: null,
      category: l.category,
      categoryId: l.categoryId,
      memo: hiddenSourceLabel(l),
      amount: l.amount,
      owner: null,
      cleared: 1,
      isTransfer: 0,
      raw_narration: null,
      hiddenSource: hiddenSourceLabel(l),
    };
  });
}

/** The dimensions a query can be grouped by, for reading one from a URL. */
export const GROUP_BYS: readonly GroupBy[] = ["category", "payee", "account", "owner", "month", "tag"];

/**
 * REPORTS-5 · Each transaction's tag names, for grouping rows by tag. Asked
 * only about rows a query already returned, so it shows nothing new.
 */
export function tagsByTransaction(db: DB, rows: readonly QueryRow[]): Map<string, string[]> {
  const wanted = new Set(rows.map((r) => r.id).filter((id) => id !== ""));
  const out = new Map<string, string[]>();
  if (wanted.size === 0) return out;
  for (const r of queryAll<{ id: string; tag: string }>(
    db,
    `SELECT tt.transaction_id AS id, g.name AS tag
       FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id
      ORDER BY g.name`,
  )) {
    if (!wanted.has(r.id)) continue;
    const list = out.get(r.id);
    if (list) list.push(r.tag); else out.set(r.id, [r.tag]);
  }
  return out;
}

/**
 * F10.3 · Group the same query by any dimension.
 *
 * REPORTS-5 · `tag` had no branch and fell through to month, so
 * /query?group_by=tag listed months under the heading "By tag". A row counts
 * under each of its transaction's tags (so the groups can add up to more than
 * the total when a transaction has two), and under "No tag" when it has none.
 */
export function groupTotals(
  rows: QueryRow[], by: GroupBy, tags?: ReadonlyMap<string, readonly string[]>,
): GroupedTotal[] {
  const groups = new Map<string, GroupedTotal>();
  const add = (key: string, label: string, row: QueryRow) => {
    const existing = groups.get(key) ?? { key, label, total: 0, count: 0 };
    existing.total += row.amount;
    existing.count++;
    groups.set(key, existing);
  };

  for (const row of rows) {
    if (by === "tag") {
      const names = tags?.get(row.id) ?? [];
      if (names.length === 0) add("none", "No tag", row);
      for (const name of names) add(`tag:${name}`, name, row);
      continue;
    }
    const [key, label] =
      by === "category" ? [row.categoryId ?? "none", row.category ?? "Uncategorised"]
      : by === "payee" ? [row.payee ?? "none", row.payee ?? "No payee"]
      : by === "account" ? [row.accountId, row.account]
      : by === "owner" ? [row.owner ?? "none", row.owner ?? "Unattributed"]
      : [monthOf(row.date), monthOf(row.date)];
    add(key, label, row);
  }

  // Largest spend first — what a household actually wants to see.
  return [...groups.values()].sort((a, b) => a.total - b.total);
}

// ---------------------------------------------------------------------------
// F10.4 · Period presets, including the Indian fiscal year
// ---------------------------------------------------------------------------

export interface Period {
  key: string;
  label: string;
  from: IsoDate;
  to: IsoDate;
}

/**
 * The day after `date` less `months` calendar months (a missing day clamps to the month's last).
 *
 * ENG-2 · A month's last day goes back to a month's last day, so the window is
 * whole months. From 30 April it went back to 30 January, and "Last 3 months"
 * began on the 31st: a salary paid at each month's end was in it four times.
 */
function monthsBackExclusive(date: IsoDate, months: number): IsoDate {
  const month = addMonths(monthOf(date), -months);
  const last = daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5)));
  const own = Number(date.slice(8, 10));
  const day = own === daysInMonth(Number(date.slice(0, 4)), Number(date.slice(5, 7))) ? last : Math.min(own, last);
  return addDays(`${month}-${String(day).padStart(2, "0")}`, 1);
}

export function periodPresets(today = todayIST()): Period[] {
  const month = monthOf(today);
  const lastMonth = addMonths(month, -1);
  const year = Number(today.slice(0, 4));
  const fy = fiscalYearOf(today);
  const fyRange = fiscalYearRange(fy);
  const previousFy = fiscalYearRange(fy - 1);

  return [
    { key: "this-month", label: "This month", from: `${month}-01`, to: today },
    // WEALTH-24 · Every query reads `to` as inclusive, so this ended on the 1st
    // of this month — whose salary was then in last month's totals and CSV,
    // and in this month's too.
    { key: "last-month", label: "Last month", from: `${lastMonth}-01`, to: addDays(`${month}-01`, -1) },
    // REPORTS-1 · From the day after the same date that many months ago, so a
    // monthly salary lands in "Last 12 months" twelve times, not thirteen on
    // payday (today − 365 to today, both ends counted, is 366 days).
    { key: "last-3", label: "Last 3 months", from: monthsBackExclusive(today, 3), to: today },
    { key: "last-12", label: "Last 12 months", from: monthsBackExclusive(today, 12), to: today },
    // L4: the Indian financial year, alongside the calendar year.
    { key: "fy", label: `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`, from: fyRange.from, to: fyRange.to },
    {
      key: "fy-prev",
      label: `FY ${fy - 1}-${String(fy % 100).padStart(2, "0")}`,
      from: previousFy.from, to: previousFy.to,
    },
    { key: "calendar", label: `${year}`, from: `${year}-01-01`, to: `${year}-12-31` },
  ];
}

export function periodFor(key: string, today = todayIST()): Period {
  return periodPresets(today).find((p) => p.key === key) ?? periodPresets(today)[0]!;
}

// ---------------------------------------------------------------------------
// F10.1 · The preset reports
// ---------------------------------------------------------------------------

export interface TrendPoint {
  month: MonthKey;
  income: Paise;
  spending: Paise;
  net: Paise;
}

/**
 * ENGINE-2 · The part of transaction `t` filed to no envelope: the whole row
 * when it is unsplit and has no category, otherwise its split lines with none.
 * A split line is found through idx_splits_tx, and only for a split row.
 */
const UNFILED_AMOUNT_SQL = `(CASE WHEN t.is_split = 0
    THEN CASE WHEN t.category_id IS NULL THEN t.amount ELSE 0 END
    ELSE MAX(0, COALESCE((SELECT SUM(s.amount) FROM transaction_splits s
                           WHERE s.transaction_id = t.id AND s.category_id IS NULL), 0)) END)`;

/**
 * F10.1 · Income against expense over time, and the net cash position.
 *
 * ENG-22/23 · Income leaves out money a loan paid in, and a sale's proceeds
 * (src/domain/borrowed.ts).
 * It still reaches Ready to Assign; it is just not earnings.
 *
 * ENGINE-2 · Income is money that reached Ready to Assign. An inflow filed to
 * an envelope is a refund (or a reimbursement): `envelopeSpendByMonth` nets it
 * against that envelope's spending, so counting it here as well made a ₹5,000
 * refund into the bank read as ₹5,000 earned. `spending` stays cash leaving
 * budget accounts, the cashflow measure.
 */
export function incomeVsExpense(
  db: DB, from: IsoDate, to: IsoDate, budgetId?: string,
  viewerMemberId?: string | null,
): TrendPoint[] {
  // 15 · Cash in and out of one budget's accounts, when asked for one.
  const seen = hiddenClause(viewerMemberId);
  const rows = queryAll<{ month: string; income: number; spending: number }>(
    db,
    `SELECT substr(t.date,1,7) AS month,
            -- ENG-22/23 · Borrowed or returned money is not earned.
            -- ENGINE-2 · Only the part filed to no envelope is income: money
            -- filed to one is a refund, netted against that envelope's spending.
            COALESCE(SUM(CASE WHEN t.amount > 0 AND NOT ${notIncomeRowSql("t")}
                              THEN ${UNFILED_AMOUNT_SQL} ELSE 0 END),0) AS income,
            COALESCE(SUM(CASE WHEN t.amount < 0 THEN -t.amount ELSE 0 END),0) AS spending
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
      WHERE t.deleted_at IS NULL AND a.kind = 'budget'
        AND t.transfer_pair_id IS NULL
        AND t.date >= ? AND t.date <= ?
        ${budgetId ? "AND a.budget_id = ?" : ""}${seen.sql}
      GROUP BY month ORDER BY month`,
    from, to, ...(budgetId ? [budgetId] : []), ...seen.params,
  );

  return rows.map((r) => ({
    month: r.month,
    income: r.income,
    spending: r.spending,
    net: r.income - r.spending,
  }));
}

/**
 * DECA-2 · Reports' "Income and spending": income as `incomeVsExpense` counts
 * it (money arriving in budget accounts, loans and sale proceeds left out),
 * against spending as `envelopeSpendByMonth` counts it — the Overview's
 * "Spent this month" since B78. The cash measure's "Out" never saw a card
 * swipe (the charge is on a credit account, the payment a transfer), so a
 * first month showed ₹5.28K out and ₹1.33L "net saved" while ₹43,478.82 had
 * been spent. Net is what came in less what was spent, so a card payment is
 * not counted at all: the purchase already was, on the day it was made.
 */
export function incomeAndSpending(
  db: DB, from: IsoDate, to: IsoDate, budgetId?: string, viewerMemberId?: string | null,
): TrendPoint[] {
  const income = new Map(incomeVsExpense(db, from, to, budgetId, viewerMemberId)
    .map((p) => [p.month, p.income]));
  const spent = new Map(envelopeSpendByMonth(db, from, to, budgetId, viewerMemberId)
    .map((p) => [p.month, p.spent]));
  return [...new Set([...income.keys(), ...spent.keys()])].sort().map((month) => {
    const i = (income.get(month) ?? 0) as Paise;
    const s = (spent.get(month) ?? 0) as Paise;
    return { month, income: i, spending: s, net: (i - s) as Paise };
  });
}

/**
 * B78 · What the household actually spent in a month.
 *
 * `incomeVsExpense` above measures cash moving through budget accounts, which
 * is the right question for a cashflow chart and the wrong one for "what did we
 * spend". It filters `a.kind = 'budget'`, so every rupee charged to a credit
 * card is invisible to it — and in this household most discretionary spending
 * goes on a card. Measured on the demo data the gap was ₹1,060 against ₹22,010.
 *
 * Spending, in an envelope budget, is money leaving an envelope. R6 is explicit
 * that a card charge consumes its category the moment it happens, whatever
 * settles the card later. So this counts categorised outflow across every
 * account kind, and excludes payment categories — paying the card off is not a
 * second act of spending, it is settling the first.
 *
 * This is the same definition `averageDailySpend` already uses for R12's
 * buffer; it simply had no monthly form, so the Overview reached for the
 * cashflow number instead.
 *
 * ENGINE-2 · Refunds net, per envelope per month, floored at 0 (ENG-6, the
 * rule envelopeSpendBetween applies for FIRE and the buffer). Counting only
 * money leaving, ₹50,000 bought on a card and refunded to it read as ₹50,000
 * spent on Reports and the Overview. The floor keeps a refund of something
 * bought in an earlier month from eating other envelopes' spending; that
 * month's figure stays as it was.
 *
 * ENGINE-4 · A purchase recorded through the portfolio (a transaction named on
 * a lot) is saving, not spending, as envelopeSpendBetween has it for FIRE and
 * the buffer. ₹1,00,000 in, ₹30,000 of groceries and a ₹50,000 SIP filed to an
 * "Investments" envelope read as Out ₹80,000 and net saved ₹20,000, and the
 * Overview's runway was measured on ₹80,000 a month.
 */
export function envelopeSpendByMonth(
  db: DB, from: IsoDate, to: IsoDate, budgetId?: string, viewerMemberId?: string | null,
): { month: string; spent: Paise }[] {
  const q = envelopeSpendQuery(from, to, budgetId, viewerMemberId);
  return queryAll<{ month: string; spent: number }>(
    db,
    `${q.cte}
     SELECT month, SUM(net) AS spent
       FROM by_envelope WHERE net > 0
      GROUP BY month ORDER BY month`,
    ...q.params,
  ).map((r) => ({ month: r.month, spent: r.spent as Paise }));
}

/** One envelope's spending in one month, on the basis `envelopeSpendByMonth` totals. */
export interface EnvelopeSpendCell {
  month: MonthKey;
  categoryId: string;
  category: string;
  /** The budget that planned for it, whose currency the figure is in. */
  budgetId: string | null;
  spent: Paise;
}

/**
 * REPORTS-3 · The cells `envelopeSpendByMonth` adds up, envelope by envelope.
 *
 * Reports drew "Spending by category" from gross money out, under a paragraph
 * that says a refund takes back its envelope's spending and a SIP is saving.
 * A ₹50,000 phone refunded the next day and a ₹10,000 SIP gave a pie of
 * ₹66,950 beside Out ₹6,700. The chart is built from these instead, so its
 * envelopes add up to Out, to the paisa, for any period and scope.
 */
export function envelopeSpendCells(
  db: DB, from: IsoDate, to: IsoDate, budgetId?: string, viewerMemberId?: string | null,
): EnvelopeSpendCell[] {
  const q = envelopeSpendQuery(from, to, budgetId, viewerMemberId);
  return queryAll<{ month: string; category_id: string; category: string; budget_id: string | null; net: number }>(
    db,
    `${q.cte}
     SELECT month, category_id, category, budget_id, net
       FROM by_envelope WHERE net > 0
      ORDER BY month, category, category_id`,
    ...q.params,
  ).map((r) => ({
    month: r.month as MonthKey, categoryId: r.category_id, category: r.category,
    budgetId: r.budget_id, spent: r.net as Paise,
  }));
}

/** REPORTS-3 · The same cells, one total per envelope over the window, largest first. */
export function envelopeSpendByCategory(
  cells: readonly EnvelopeSpendCell[],
): { categoryId: string; category: string; spent: Paise }[] {
  const byEnvelope = new Map<string, { categoryId: string; category: string; spent: number }>();
  for (const c of cells) {
    const e = byEnvelope.get(c.categoryId) ?? { categoryId: c.categoryId, category: c.category, spent: 0 };
    e.spent += c.spent;
    byEnvelope.set(c.categoryId, e);
  }
  return [...byEnvelope.values()]
    .filter((e) => e.spent > 0)
    .sort((x, y) => y.spent - x.spent || x.category.localeCompare(y.category))
    .map((e) => ({ ...e, spent: e.spent as Paise }));
}

/**
 * REPORTS-3 · Money out that is filed to no envelope: the "Uncategorised"
 * slice. Out does not count it (nothing planned for it), so the chart names
 * it apart from the envelopes. A purchase recorded through the portfolio is
 * saving here too, filed or not.
 */
export function unfiledSpendRows(
  db: DB, filter: Pick<TransactionFilter, "from" | "to" | "budgetId" | "viewerMemberId">,
): QueryRow[] {
  const rows = queryTransactions(db, { ...filter, direction: "out", uncategorisedOnly: true });
  if (rows.length === 0) return rows;
  const invested = new Set(queryAll<{ id: string }>(
    db,
    `SELECT t.id FROM transactions t WHERE t.id IN (${PORTFOLIO_PURCHASE_IDS_SQL})`
      + (filter.from ? ` AND t.date >= ?` : ``) + (filter.to ? ` AND t.date <= ?` : ``),
    ...(filter.from ? [filter.from] : []), ...(filter.to ? [filter.to] : []),
  ).map((r) => r.id));
  return rows.filter((r) => !invested.has(r.id));
}

function envelopeSpendQuery(
  from: IsoDate, to: IsoDate, budgetId?: string, viewerMemberId?: string | null,
): { cte: string; params: (string | null)[] } {
  /*
   * UI-12 · Envelope spend is judged by the envelope alone. A member's private
   * account paying into a household envelope is spending the household's
   * budget counts, and the Overview's "Spent this month" left it out because
   * the row's account was hidden. A month's total per envelope is what the
   * budget grid already shows; nothing finer leaves here.
   */
  const visible = (column: string) => {
    if (viewerMemberId === undefined) return { sql: "", params: [] as (string | null)[] };
    const hidden = hiddenCategorySql(column, viewerMemberId);
    return { sql: ` AND NOT ${hidden.sql}`, params: hidden.params };
  };
  const filed = visible("t.category_id");
  const splitLine = visible("s.category_id");
  // 15 · Spending belongs to the envelope's budget, which is the budget that
  // planned for it — the same rule the engine uses (15 §3A.4).
  return {
    cte: `WITH categorised AS (
       SELECT t.id AS transaction_id, t.date AS date, t.category_id AS category_id,
              ${SPENT_AMOUNT_SQL} AS amount
         FROM transactions t JOIN accounts a ON a.id = t.account_id
        WHERE t.deleted_at IS NULL AND t.is_split = 0 AND t.category_id IS NOT NULL
          AND t.date >= ? AND t.date <= ?${filed.sql}
       UNION ALL
       SELECT t.id, t.date, s.category_id, s.amount
         FROM transaction_splits s
         JOIN transactions t ON t.id = s.transaction_id
         JOIN accounts a ON a.id = t.account_id
        WHERE t.deleted_at IS NULL AND s.category_id IS NOT NULL
          AND t.date >= ? AND t.date <= ?${splitLine.sql}
     ),
     by_envelope AS (
       SELECT substr(c.date,1,7) AS month, c.category_id AS category_id,
              cat.name AS category, cat.budget_id AS budget_id, SUM(-c.amount) AS net
         FROM categorised c
         JOIN categories cat ON cat.id = c.category_id
        WHERE cat.payment_account_id IS NULL
          AND c.transaction_id NOT IN (${PORTFOLIO_PURCHASE_IDS_SQL})
          ${budgetId ? "AND cat.budget_id = ?" : ""}
        GROUP BY month, c.category_id
     )`,
    params: [from, to, ...filed.params, from, to, ...splitLine.params, ...(budgetId ? [budgetId] : [])],
  };
}

/**
 * ENGINE-3 · The same basis as Reports and the Overview, over lines a caller
 * already holds (the month close reads its budget's rows through either end,
 * as `queryTransactions` does). Keep it in step with `incomeVsExpense`'s In
 * and `envelopeSpendByMonth`:
 *
 * - **Came in** is money filed to no envelope arriving in a budget account,
 *   less a loan paid in and a sale's proceeds (ENG-22/23).
 * - **Spent** nets each envelope over the lines given, floored at 0, so a
 *   refund (to a card or the bank) takes back its own envelope's spending and
 *   is never income. The close counted a ₹50,000 card refund as ₹50,000 came
 *   in, beside the ₹50,000 spent: net right, income and savings rate wrong.
 * - Payment envelopes settle a card and are not spending (R6); a card EMI
 *   instalment's converted principal repays a purchase already spent (ENG-17).
 * - A purchase recorded through the portfolio (a transaction named on a lot)
 *   is saving, not spending (ENGINE-4).
 * - Money filed to nothing that left is spending, as it always was at the
 *   close; an unfiled inflow outside the budget accounts (a card refund nobody
 *   filed) nets against it rather than counting as income.
 *
 * The lines are expected to be one month's: the floor is per envelope over
 * what is passed.
 */
export function spendingAndIncome(
  db: DB, lines: readonly QueryRow[], from: IsoDate, to: IsoDate,
): { income: Paise; spending: Paise; byCategory: Map<string, { name: string; amount: Paise }> } {
  const borrowed = notIncomeTransactionIds(db, from, to);
  const repaid = convertedPrincipalByTransaction(db, from, to);
  const payment = new Set(queryAll<{ id: string }>(
    db, `SELECT id FROM categories WHERE payment_account_id IS NOT NULL`,
  ).map((r) => r.id));
  const invested = new Set(queryAll<{ id: string }>(
    db,
    `SELECT t.id FROM transactions t
      WHERE t.date >= ? AND t.date <= ? AND t.id IN (${PORTFOLIO_PURCHASE_IDS_SQL})`,
    from, to,
  ).map((r) => r.id));
  const budgetAccounts = new Set(queryAll<{ id: string }>(
    db, `SELECT id FROM accounts WHERE kind = 'budget'`,
  ).map((r) => r.id));

  let income = 0;
  let unfiled = 0;
  const byEnvelope = new Map<string, { name: string; amount: number }>();
  for (const line of lines) {
    // A transfer is the same money in a different place.
    if (line.isTransfer) continue;
    if (line.categoryId && payment.has(line.categoryId)) continue;
    if (invested.has(line.id)) continue;
    const spent = line.amount < 0
      ? Math.max(0, -line.amount - (repaid.get(line.id) ?? 0))
      : -line.amount;
    if (line.categoryId) {
      const entry = byEnvelope.get(line.categoryId) ??
        { name: line.category ?? "Uncategorised", amount: 0 };
      entry.amount += spent;
      byEnvelope.set(line.categoryId, entry);
    } else if (line.amount > 0 && budgetAccounts.has(line.accountId)) {
      if (!borrowed.has(line.id)) income += line.amount;
    } else {
      unfiled += spent;
    }
  }

  const byCategory = new Map<string, { name: string; amount: Paise }>();
  for (const [id, e] of byEnvelope) {
    if (e.amount > 0) byCategory.set(id, { name: e.name, amount: e.amount as Paise });
  }
  const spending = [...byCategory.values()].reduce((sum, e) => sum + e.amount, Math.max(0, unfiled));
  return { income: income as Paise, spending: spending as Paise, byCategory };
}

/** F10.1 · One category's trend, for the category detail sheet. */
/**
 * F12 · Spend per tag over a window — tags work as ad-hoc budgets, so this is
 * how much each one has actually taken, with its budget where one was set.
 *
 * REPORTS-6 · A tagged transfer is money moved, not spent: cash drawn for a
 * trip and tagged "Goa" counted once as the withdrawal and again as each
 * thing the cash bought. Transfers are left out, as every other spending
 * figure leaves them out. A split counts whole (the tag is on the
 * transaction), and a tagged refund is not taken off.
 */
export function spendByTag(
  db: DB, from: IsoDate, to: IsoDate, viewerMemberId?: string | null,
  /** REPORTS-4 · A row's amount in the currency the chart is in; null leaves it out. */
  convert?: AccountAmount,
): { tag: string; spent: Paise; budget: Paise | null }[] {
  const seen = hiddenClause(viewerMemberId);
  const rows = queryAll<{ id: string; tag: string; account_id: string; spent: number; budget: number | null }>(
    db,
    `SELECT g.id AS id, g.name AS tag, t.account_id AS account_id,
            COALESCE(SUM(CASE WHEN t.amount < 0 THEN -t.amount ELSE 0 END),0) AS spent,
            g.budget_amount AS budget
       FROM tags g
       JOIN transaction_tags tt ON tt.tag_id = g.id
       JOIN transactions t ON t.id = tt.transaction_id
       JOIN accounts a ON a.id = t.account_id
      WHERE t.deleted_at IS NULL AND t.transfer_pair_id IS NULL
        AND t.date >= ? AND t.date <= ?${seen.sql}
      GROUP BY g.id, t.account_id
      ORDER BY g.id, t.account_id`,
    from, to, ...seen.params,
  );
  const byTag = new Map<string, { tag: string; spent: number; budget: number | null }>();
  for (const r of rows) {
    const spent = convert ? convert(r.spent, r.account_id) : r.spent;
    if (spent === null) continue;
    const e = byTag.get(r.id) ?? { tag: r.tag, spent: 0, budget: r.budget };
    e.spent += spent;
    byTag.set(r.id, e);
  }
  // A stable sort over tags in id order: the order SQLite gave equal totals.
  return [...byTag.values()]
    .filter((e) => e.spent > 0)
    .sort((x, y) => y.spent - x.spent)
    .map((e) => ({ tag: e.tag, spent: e.spent as Paise, budget: e.budget as Paise | null }));
}

/** REPORTS-4 · An amount on an account, in the currency a report is drawn in. */
export type AccountAmount = (amount: number, accountId: string) => number | null;

/** S15 · Total spend per day over a window, for the heatmap calendar. */
export function spendingCalendar(
  db: DB, from: IsoDate, to: IsoDate, viewerMemberId?: string | null,
  /** REPORTS-4 · As for `spendByTag`. */
  convert?: AccountAmount,
): { date: IsoDate; value: Paise }[] {
  const seen = hiddenClause(viewerMemberId);
  /*
   * Spending, not movement. A transfer is not spending: paying the card bill
   * counted its charges a second time on the day it was paid, and moving
   * savings into a deposit lit up the hottest square on the calendar. A
   * tracking account (a loan's ledger, a deposit) is outside the budget and
   * spends nothing of it.
   */
  const spend = ` AND t.transfer_pair_id IS NULL AND a.kind <> 'tracking'`;
  const rows = queryAll<{ date: string; account_id: string; value: number }>(
    db,
    `WITH lines AS (
       SELECT t.date AS date, t.account_id AS account_id, t.amount AS amount
         FROM transactions t JOIN accounts a ON a.id = t.account_id
        WHERE t.is_split = 0 AND t.deleted_at IS NULL${spend}${seen.sql}
       UNION ALL
       SELECT t.date, t.account_id, s.amount FROM transaction_splits s
         JOIN transactions t ON t.id = s.transaction_id
         JOIN accounts a ON a.id = t.account_id
        WHERE t.deleted_at IS NULL${spend}${seen.sql}
     )
     SELECT substr(date,1,10) AS date, account_id, COALESCE(SUM(-amount),0) AS value
       FROM lines WHERE amount < 0 AND date >= ? AND date <= ?
      GROUP BY substr(date,1,10), account_id ORDER BY date`,
    ...seen.params, ...seen.params, from, to,
  );
  const byDay = new Map<string, number>();
  for (const r of rows) {
    const value = convert ? convert(r.value, r.account_id) : r.value;
    if (value === null) continue;
    byDay.set(r.date, (byDay.get(r.date) ?? 0) + value);
  }
  // Map order is insertion order, and the rows came in date order.
  return [...byDay].map(([date, value]) => ({ date: date as IsoDate, value: value as Paise }));
}

export function categoryTrend(
  db: DB, categoryId: string, months = 12, today = todayIST(),
): { month: MonthKey; assigned: Paise; spent: Paise }[] {
  const from = `${addMonths(monthOf(today), -(months - 1))}-01`;

  const assigned = new Map(
    queryAll<{ month: string; amount: number }>(
      db, `SELECT month, amount FROM assignments WHERE category_id = ? AND month >= ?`,
      categoryId, from.slice(0, 7),
    ).map((r) => [r.month, r.amount]),
  );

  const spent = new Map(
    queryAll<{ month: string; total: number }>(
      db,
      `WITH lines AS (
         SELECT t.date AS date, t.category_id AS category_id, t.amount AS amount
           FROM transactions t WHERE t.is_split = 0 AND t.deleted_at IS NULL
         UNION ALL
         SELECT t.date, s.category_id, s.amount
           FROM transaction_splits s JOIN transactions t ON t.id = s.transaction_id
          WHERE t.deleted_at IS NULL
       )
       SELECT substr(date,1,7) AS month, COALESCE(SUM(-amount),0) AS total
         FROM lines WHERE category_id = ? AND date >= ? GROUP BY month`,
      categoryId, from,
    ).map((r) => [r.month, r.total]),
  );

  const out: { month: MonthKey; assigned: Paise; spent: Paise }[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const month = addMonths(monthOf(today), -i);
    out.push({ month, assigned: assigned.get(month) ?? 0, spent: spent.get(month) ?? 0 });
  }
  return out;
}

/**
 * L14 / Q13 · Interest and principal per financial year, across all loans.
 *
 * A report only: it states what was paid and leaves it there. It is not read
 * by the tax estimate, and deliberately so — interest under section 24(b) is
 * claimed on an accrual basis against a specific property, and this figure is
 * cash paid across every loan. Q31 reversed L14 and N15, but not into here.
 */
export function loanInterestByFinancialYear(
  db: DB, viewerMemberId?: string | null,
): { fy: number; label: string; interest: Paise; principal: Paise; lender: string; loan: string }[] {
  /*
   * WEALTH-35 · Only rows that moved money are payments.
   *
   * A settlement below the outstanding writes a zero-amount row carrying the
   * principal the lender waived, and a re-anchor writes a zero-amount row
   * carrying the correction to the lender's balance. Both reduce the
   * outstanding; neither was paid. Summing them here reported a ₹50,000 loan
   * settled for ₹40,000 as ₹50,000 of principal paid — in a section that says
   * it states what was paid.
   */
  // WEALTH-23 · A private loan's lender and interest are its holder's alone.
  const seen = visibilityClause(viewerMemberId);
  const rows = queryAll<{
    date: string; interest: number; principal: number; lender: string; loan_id: string; loan: string;
  }>(
    db,
    `SELECT p.date, p.interest, p.principal, l.lender, l.id AS loan_id,
            COALESCE(NULLIF(a.nickname, ''), a.name) AS loan
       FROM loan_payments p JOIN loans l ON l.id = p.loan_id
       JOIN accounts a ON a.id = l.account_id
      WHERE p.amount > 0 AND p.kind <> 'charge'${seen.sql}
      ORDER BY p.date`,
    ...seen.params,
  );

  /*
   * DEBUG-ENGINE-8 · Per loan, not per lender's name. A home loan and a car loan
   * from the same bank were one line, so the home loan's §24(b) figure carried
   * the car loan's interest as well.
   */
  const groups = new Map<string, {
    fy: number; interest: Paise; principal: Paise; lender: string; loan: string;
  }>();
  for (const row of rows) {
    const fy = fiscalYearOf(row.date);
    const key = `${fy}:${row.loan_id}`;
    const existing = groups.get(key) ??
      { fy, interest: 0, principal: 0, lender: row.lender, loan: row.loan };
    existing.interest += row.interest;
    existing.principal += row.principal;
    groups.set(key, existing);
  }

  return [...groups.values()]
    .map((g) => ({
      ...g,
      label: `FY ${g.fy}-${String((g.fy + 1) % 100).padStart(2, "0")}`,
    }))
    .sort((a, b) => b.fy - a.fy || a.lender.localeCompare(b.lender) || a.loan.localeCompare(b.loan));
}

/**
 * B84 · What the household has paid for and expects back.
 *
 * `reimbursable` has been a column on every transaction, settable through the
 * domain, since the beginning — with no screen that set it and no screen that
 * showed it. Money fronted for an office claim or a sibling is real, and until
 * it comes back it is the one kind of spending that is not really spending.
 *
 * Still counted against its envelope while it is outstanding, because that is
 * the truth about the money right now: it has left. This only makes the amount
 * visible so nobody forgets to chase it.
 */
export interface OutstandingClaim {
  id: string;
  date: IsoDate;
  amount: Paise;
  payee: string | null;
  memo: string | null;
  category: string | null;
}

export function outstandingReimbursements(
  db: DB, viewerMemberId: string | null,
): OutstandingClaim[] {
  // 15 · Fronting money from a private account is as private as spending it.
  const hidden = hiddenTransactionSql("t", viewerMemberId);
  return queryAll<{
    id: string; date: IsoDate; amount: number;
    payee: string | null; memo: string | null; category: string | null;
  }>(
    db,
    `SELECT t.id, t.date, t.amount, p.name AS payee, t.memo, c.name AS category
       FROM transactions t
       LEFT JOIN payees p ON p.id = t.payee_id
       LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.deleted_at IS NULL AND t.reimbursable = 1 AND NOT ${hidden.sql}
      ORDER BY t.date DESC`,
    ...hidden.params,
  ).map((r) => ({ ...r, amount: Math.abs(r.amount) as Paise }));
}

/**
 * B88 · Realised gains, by financial year and holding period.
 *
 * The app already reports loan interest per FY per lender — the number a home
 * loan's 24(b) claim is built from — so it is squarely in the business of
 * handing the household the facts a return is assembled from. It stopped one
 * report short of the one that actually costs an evening every July.
 *
 * What this does *not* do is compute tax. Which threshold separates short from
 * long depends on the asset and on the year's rules, and both change; deciding
 * that here would be exactly the advice the app declines to give (N9). So this
 * splits at twelve months, names the split as a holding period rather than a
 * tax class, and reports the days. Applying the right rule stays with whoever
 * files the return.
 *
 * Sales recorded before parcels were stored (B88) have no breakdown. They are
 * reported under `unknownPeriod` rather than guessed at, because a gain filed
 * in the wrong column is worse than one the household is told to check.
 *
 * "Twelve months" is calendar months, by the same helper the tax estimate
 * uses: it was `> 365` days, which disagreed with the estimate across a leap
 * day (2024-02-28 to 2025-02-28 is 366 days but exactly twelve months).
 */
const LONG_TERM_MONTHS = 12;

export interface GainsParcel {
  soldOn: IsoDate;
  instrument: string;
  acquiredOn: IsoDate;
  holdingPeriodDays: number;
  cost: Paise;
  proceeds: Paise;
  gain: Paise;
  longTerm: boolean;
}

export interface GainsYear {
  fy: number;
  label: string;
  shortTerm: Paise;
  longTerm: Paise;
  unknownPeriod: Paise;
  proceeds: Paise;
  parcels: GainsParcel[];
}

/**
 * WEALTH-23 · Scoped like every other report: `/reports` passes the viewer, so
 * a private demat's sales — the fund, its cost, its proceeds — are its
 * holder's alone. Called with no viewer it counts everything.
 */
export function capitalGainsByYear(db: DB, viewerMemberId?: string | null): GainsYear[] {
  const seen = visibilityClause(viewerMemberId);
  const sales = queryAll<{
    date: IsoDate; realised_gain: number | null; amount: number | null;
    detail_json: string | null; instrument: string;
  }>(
    db,
    `SELECT e.date, e.realised_gain, e.amount, e.detail_json, i.name AS instrument
       FROM holding_events e
       JOIN holdings h ON h.id = e.holding_id
       JOIN accounts a ON a.id = h.account_id
       JOIN instruments i ON i.id = h.instrument_id
      WHERE e.kind = 'sale'${seen.sql}
      ORDER BY e.date`,
    ...seen.params,
  );

  const years = new Map<number, GainsYear>();
  const yearFor = (fy: number): GainsYear => {
    let year = years.get(fy);
    if (!year) {
      year = {
        // TAXYEAR-1 · A gains statement is per tax year: "Tax year 2026-27" from then on.
        fy, label: formatTaxYear(fy),
        shortTerm: 0, longTerm: 0, unknownPeriod: 0, proceeds: 0, parcels: [],
      };
      years.set(fy, year);
    }
    return year;
  };

  for (const sale of sales) {
    const year = yearFor(fiscalYearOf(sale.date));
    year.proceeds = (year.proceeds + (sale.amount ?? 0)) as Paise;

    let parcels: { tradeDate: IsoDate; cost: number; proceeds: number; holdingPeriodDays: number }[] = [];
    try {
      parcels = sale.detail_json ? (JSON.parse(sale.detail_json).parcels ?? []) : [];
    } catch {
      parcels = [];
    }

    if (parcels.length === 0) {
      year.unknownPeriod = (year.unknownPeriod + (sale.realised_gain ?? 0)) as Paise;
      continue;
    }

    for (const parcel of parcels) {
      const gain = (parcel.proceeds - parcel.cost) as Paise;
      const longTerm = heldMoreThanMonths(parcel.tradeDate ?? addDays(sale.date, -parcel.holdingPeriodDays), sale.date, LONG_TERM_MONTHS);
      if (longTerm) year.longTerm = (year.longTerm + gain) as Paise;
      else year.shortTerm = (year.shortTerm + gain) as Paise;

      year.parcels.push({
        soldOn: sale.date,
        instrument: sale.instrument,
        acquiredOn: parcel.tradeDate,
        holdingPeriodDays: parcel.holdingPeriodDays,
        cost: parcel.cost as Paise,
        proceeds: parcel.proceeds as Paise,
        gain,
        longTerm,
      });
    }
  }

  return [...years.values()].sort((a, b) => b.fy - a.fy);
}

/** F10.5 · Every report exports to CSV. */
export function rowsToCsv(rows: QueryRow[], opts: { base?: string } = {}): string {
  const headers = ["date", "account", "payee", "category", "memo", "amount", "owner", "cleared", "raw_narration"];
  /*
   * REPORTS-4 · Once a row is in another currency, `amount` is every row in
   * the base currency (so the column still adds up), `currency` names it, and
   * `own_amount` / `own_currency` carry the row's own figure. A row with no
   * stored rate has an empty `amount` rather than a figure counted at 1.
   */
  if (rows.some((r) => r.own)) {
    const base = opts.base ?? "INR";
    return [
      [...headers, "currency", "own_amount", "own_currency"].join(","),
      ...rows.map((r) =>
        [
          r.date, r.account, r.payee, r.category, r.memo,
          r.noRate ? null : r.amount / 10 ** exponentOf(base), r.owner, r.cleared, r.raw_narration,
          base,
          r.own ? r.own.amount / 10 ** exponentOf(r.own.currency) : r.amount / 10 ** exponentOf(base),
          r.own ? r.own.currency : base,
        ].map(csvCell).join(","),
      ),
    ].join("\n");
  }
  return [
    headers.join(","),
    ...rows.map((r) =>
      [r.date, r.account, r.payee, r.category, r.memo, r.amount / 100, r.owner, r.cleared, r.raw_narration]
        .map(csvCell).join(","),
    ),
  ].join("\n");
}
