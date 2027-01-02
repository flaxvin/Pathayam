/**
 * Loads the engine's inputs from SQLite.
 *
 * The engine is pure and knows nothing about storage; this is the only place
 * the two meet. Aggregation happens in SQL so a month's figures cost one pass
 * over indexed rows rather than pulling the ledger into memory — F21's target
 * is under 200ms at the server for a month with 500 transactions.
 */

import type { DB } from "../db/db.ts";
import { queryAll, queryOne, queryValue, execute, transact } from "../db/db.ts";
import type { Paise } from "../core/money.ts";
import type { MonthKey, IsoDate } from "../core/dates.ts";
import {
  addMonths, monthOf, todayIST, nowIST, addDays, daysBetween,
  firstDayOfMonth, lastDayOfMonth, monthsBetween,
} from "../core/dates.ts";
import { computeBudget } from "./engine.ts";
import { hiddenTransactionSql } from "../domain/member-scope.ts";
import { commitmentSources, claimByMonth, claimLinks, claimFor } from "../domain/commitments.ts";
import {
  emptyMonth,
  ENGINE_WINDOW_MONTHS,
  type EngineInput,
  type MonthlyFacts,
  type CategoryMeta,
  type CategoryGroupMeta,
  type OverspendModel,
  type Target,
  type CategoryState,
} from "./types.ts";

/**
 * Every categorised amount, whether it came from a plain transaction or from
 * one leg of a split. Used by several aggregates below, so it is defined once.
 */
/**
 * Categorised money, split rows included, bounded by the window the caller
 * passes — `from` then `to`, once for each leg of the union.
 *
 * B73: without any bound, every read materialised the whole ledger and threw
 * away what fell outside the months asked for. Both ends matter: bounding only
 * the top still built the entire history before the outer query narrowed it,
 * which left the six-month live window scaling with all of time.
 */
/*
 * Two guards against the ledger disagreeing with itself.
 *
 * `is_split` decides which branch a transaction is read from, in both
 * directions. The first branch always checked it; the second did not, so split
 * rows left behind on a transaction that had since been flattened to one
 * envelope were counted as well — ₹900 of spending charged ₹1,800 across
 * envelopes. And a transfer leg whose partner has been deleted is no longer
 * half of anything: the partner join below ignores deleted rows, so a lone leg
 * falls through to being an ordinary flow that Ready to Assign absorbs, rather
 * than money that vanished between two accounts. Neither state should arise —
 * the undo paths that produced both are fixed — but the engine is the last
 * line, and it should not need every writer to be perfect for the identity to
 * hold.
 */
const CATEGORISED_CTE = `
  WITH categorised AS (
    SELECT t.date AS date, t.account_id AS account_id, t.category_id AS category_id, t.amount AS amount
      FROM transactions t
     WHERE t.deleted_at IS NULL AND t.is_split = 0 AND t.category_id IS NOT NULL
       AND t.date >= ? AND t.date <= ?
    UNION ALL
    SELECT t.date, t.account_id, s.category_id, s.amount
      FROM transaction_splits s
      JOIN transactions t ON t.id = s.transaction_id
     WHERE t.deleted_at IS NULL AND t.is_split = 1 AND s.category_id IS NOT NULL
       AND t.date >= ? AND t.date <= ?
  )
`;

/**
 * B74 · How far back a month is still expected to change.
 *
 * Six months is a judgement, not a law: an Indian household chasing a
 * reimbursement or a late statement is still editing three months back, and is
 * not still editing last year. Any edit to a sealed month drops that month's
 * rollup through a trigger, so the number only decides how often that happens —
 * never whether the figures are right.
 */
export const ROLLUP_SEAL_AFTER_MONTHS = 6;

/*
 * 15 · Scoping to one budget.
 *
 * Every fact below already joins `accounts`, so restricting a load to one
 * budget is one clause rather than a rewrite — and `computeBudget` never learns
 * that budgets exist at all. It is handed a smaller set of facts and does the
 * same arithmetic on it, which is why the identity holds per budget without the
 * engine changing.
 *
 * An empty filter means every budget, which is what the export, the backup and
 * a single-budget household all want.
 */
function budgetClause(budgetId: string | undefined, alias = "a"): string {
  return budgetId ? ` AND ${alias}.budget_id = ?` : "";
}
function budgetParams(budgetId: string | undefined): string[] {
  return budgetId ? [budgetId] : [];
}

/** The per-month, per-category, per-account spend, for a bounded window. */
function categorisedSql(budgetId?: string): string {
  /*
   * 15 §3A.4 · Both budgets, and the filter matches either of them.
   *
   * Activity belongs to the **category's** budget — that is the envelope being
   * spent — while the cash that left belongs to the **account's**. They are the
   * same budget in the ordinary case and different ones whenever a member pays
   * for something shared, which is the whole of §3. Filtering on the account
   * alone, as this did, put the household's spending in the payer's budget and
   * left the household's envelope untouched: both identities then failed by the
   * amount, in opposite directions, and cancelled in the combined view where
   * nobody was looking.
   */
  return `${CATEGORISED_CTE}
     SELECT substr(c.date,1,7) AS month, c.category_id AS category_id,
            c.account_id AS account_id, a.kind AS kind,
            a.budget_id AS account_budget, cat.budget_id AS category_budget,
            SUM(c.amount) AS amount
       FROM categorised c
       JOIN accounts a ON a.id = c.account_id
       JOIN categories cat ON cat.id = c.category_id
      WHERE 1 = 1${budgetId ? " AND (a.budget_id = ? OR cat.budget_id = ?)" : ""}
      GROUP BY month, c.category_id, c.account_id`;
}
/** Both halves of `categorisedSql`'s filter take the same budget. */
function categorisedParams(budgetId: string | undefined): string[] {
  return budgetId ? [budgetId, budgetId] : [];
}

/**
 * R6: negated, a card's flow is its payment category's activity. The card's
 * opening balance is deliberately excluded — the envelope starts at ₹0 — which
 * is why this reads transactions rather than balances.
 */
function accountFlowSql(budgetId?: string): string {
  return `SELECT substr(t.date,1,7) AS month, t.account_id AS account_id,
            a.kind AS kind, SUM(t.amount) AS amount
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
      WHERE t.deleted_at IS NULL AND a.kind IN ('budget','credit')
        AND t.date >= ? AND t.date <= ?${budgetClause(budgetId)}
      GROUP BY month, t.account_id`;
}

/*
 * Transfer legs are excluded from RTA only when the transfer is *internal to
 * the budget* — budget↔budget nets to zero, and budget↔credit must reduce the
 * card's payment envelope rather than the pool (R6). See
 * docs/dev/01-engine-derivation.md §3.
 *
 * A transfer to or from a **tracking** account is a third case, and it is not
 * internal: one side is outside the budget entirely. Lending ₹50,000 to family,
 * buying an asset, or repaying loan principal all remove money that R1 counts
 * as "money you have", so the budget-side leg must behave like any other flow —
 * reducing RTA when it carries no category, and consumed by the envelope when
 * it does. Excluding it here instead let money leave the budget with nothing
 * recording it, and broke the identity by exactly the amount transferred.
 */
function transferFlowSql(budgetId?: string): string {
  return `SELECT substr(t.date,1,7) AS month, t.account_id AS account_id, SUM(t.amount) AS amount
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       JOIN transactions other
         ON other.transfer_pair_id = t.transfer_pair_id AND other.id <> t.id
        AND other.deleted_at IS NULL
       JOIN accounts otherAccount ON otherAccount.id = other.account_id
      WHERE t.deleted_at IS NULL AND a.kind = 'budget'
        AND t.transfer_pair_id IS NOT NULL
        AND (
          -- Internal in the plain sense: both legs in the same budget, which is
          -- every transfer a household with one budget has ever made.
          (otherAccount.kind = 'budget' AND otherAccount.budget_id IS a.budget_id)
          -- Or a card payment. The payment envelope absorbs it (R6) — and when
          -- the card belongs to another budget, the claim between them does,
          -- because paying somebody else's card buys a claim rather than
          -- spending money. See crossCardPaymentSql.
          OR otherAccount.kind = 'credit'
        )
        AND t.date >= ? AND t.date <= ?${budgetClause(budgetId)}
      GROUP BY month, t.account_id`;
}

/**
 * 15 §3.5 · A transfer whose two legs are in different budgets.
 *
 * `transferFlowSql` excludes a transfer leg from Ready to Assign on the grounds
 * that the money never left the budget. Once budgets can differ that reasoning
 * has to be checked rather than assumed, and the two cases part company:
 *
 * - **To another budget's account.** The money genuinely left, and arrived
 *   somewhere its new budget counts. An ordinary outflow on one side, an
 *   ordinary inflow on the other, and no claim — which is what `15` §3.5 says a
 *   transfer has always meant.
 * - **To another budget's card.** Nothing arrived anywhere the other budget
 *   owns: its debt fell and its payment envelope was released. The payer is out
 *   the money and is owed it, so their means are unchanged and the claim between
 *   the two budgets carries it.
 *
 * Until this was separated, ₹8,400 paid toward a household card from a personal
 * account left both sets of books short by that amount, in opposite directions
 * that cancelled in the combined view.
 */
function crossCardPaymentSql(): string {
  /*
   * D9 · The payer can be a card too. ₹500 moved from Ravi's card to the
   * household card (a balance transfer) raised Ravi's payment envelope by ₹500
   * and lowered the household's by ₹500 — each budget's envelope moving by the
   * other's debt — and no claim met either, so both identities were out by ₹500,
   * in opposite directions, even with the envelope between them in place.
   *
   * Card to card, both legs are on cards, so only the outgoing one is read as the
   * payer; reading both would raise the claim twice.
   */
  /*
   * PERF-1 · Read from the transfer index. This runs over the whole history on
   * every scoped budget load (eight of them for one Overview), and left to
   * itself SQLite walked the date index instead and looked up every
   * transaction the household ever recorded to find the few that are transfers:
   * about 55 ms a call at 55,000 transactions, against well under 1 ms this way.
   */
  return `SELECT substr(t.date,1,7) AS month,
            a.budget_id AS account_budget, card.budget_id AS card_budget,
            SUM(t.amount) AS amount
       FROM transactions t INDEXED BY idx_tx_transfer
       JOIN accounts a ON a.id = t.account_id
       JOIN transactions other
         ON other.transfer_pair_id = t.transfer_pair_id AND other.id <> t.id
        AND other.deleted_at IS NULL
       JOIN accounts card ON card.id = other.account_id AND card.kind = 'credit'
      WHERE t.deleted_at IS NULL AND t.transfer_pair_id IS NOT NULL
        AND (a.kind = 'budget' OR (a.kind = 'credit' AND t.amount < 0))
        AND a.budget_id IS NOT card.budget_id
        AND t.date >= ? AND t.date <= ?
      GROUP BY month, a.budget_id, card.budget_id`;
}

/**
 * B97 · Card charges with no category on them, per card.
 *
 * The payment envelope holds money a category gave up to meet the card's debt.
 * A charge nobody has filed gave nothing up, so it must not raise the envelope.
 */
function creditUnfiledSql(budgetId?: string): string {
  /*
   * A card's transfer leg is only a card *payment* when its other half is money
   * the budget can see — a budget account, or another card. Two cases are not:
   *
   * - **The other half is on a tracking account.** ₹300 charged to the card to
   *   top up a wallet, or to pay an EMI on a loan tracked outside the budget,
   *   left through the card and arrived nowhere the budget counts. Treated as a
   *   payment it moved the payment envelope by ₹300 with no category giving it
   *   up and nothing on the budget side to meet it, so the identity was out by
   *   the full amount in every month after (−₹300 card→tracking, +₹300 back).
   *   It is exactly an unfiled charge (or refund) on the card, and B97 already
   *   says what that is: the debt moves and nothing was set aside for it.
   * - **The other half is gone.** A lone leg is not half of anything. The
   *   budget-side guard (transferFlowSql's partner join) already let a lone
   *   budget leg fall through to Ready to Assign; the card side kept excluding
   *   the row on `transfer_pair_id` alone, so undoing one leg of a ₹123.45 card
   *   payment left the payment envelope moved by it with nothing behind it.
   *
   * A split is unfiled in part when one of its lines names no envelope. The
   * charge was read only as a whole row with no category, and CATEGORISED_CTE
   * drops a blank split line, so the blank part of a split card charge (or of a
   * refund split between an envelope and nothing) was counted by neither: a
   * ₹100 refund with ₹60 back to Food and ₹40 left blank moved the card's debt
   * by ₹100 and its envelopes by ₹60, and the identity was out by ₹40 in every
   * month after. The blank lines are the unfiled part, so they are read here.
   */
  return `SELECT substr(t.date,1,7) AS month, t.account_id AS account_id,
            SUM(CASE WHEN t.is_split = 0 THEN t.amount ELSE (
                  SELECT COALESCE(SUM(s.amount), 0) FROM transaction_splits s
                   WHERE s.transaction_id = t.id AND s.category_id IS NULL)
                END) AS amount
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
      WHERE t.deleted_at IS NULL AND a.kind = 'credit'
        AND (t.is_split = 1 OR t.category_id IS NULL)
        AND (t.transfer_pair_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM transactions other
                JOIN accounts otherAccount ON otherAccount.id = other.account_id
               WHERE other.transfer_pair_id = t.transfer_pair_id AND other.id <> t.id
                 AND other.deleted_at IS NULL
                 AND otherAccount.kind IN ('budget','credit')))
        AND t.date >= ? AND t.date <= ?${budgetClause(budgetId)}
      GROUP BY month, t.account_id`;
}

/** Raw movement per account and cleared flag — what a balance is made of. */
function balanceSql(budgetId?: string): string {
  return `SELECT substr(t.date,1,7) AS month, t.account_id AS account_id,
            CAST(t.cleared AS TEXT) AS kind, SUM(t.amount) AS amount
       FROM transactions t
      WHERE t.deleted_at IS NULL AND t.date >= ? AND t.date <= ?
      GROUP BY month, t.account_id, t.cleared`;
}

/**
 * B74 · Compute and store any sealed month that is missing, and report the last
 * month that is now covered by the rollup.
 *
 * Returns null when nothing is old enough to seal, in which case the caller
 * derives the whole range live exactly as it always did.
 */
function sealMonths(db: DB, months: MonthKey[], through: MonthKey): MonthKey | null {
  const cutoff = addMonths(monthOf(todayIST()), -ROLLUP_SEAL_AFTER_MONTHS);
  const sealable = months.filter((m) => m <= cutoff && m <= through);
  const last = sealable.at(-1);
  if (!last) return null;

  const built = new Set(
    queryAll<{ month: string }>(
      db, `SELECT month FROM month_rollup_state WHERE month <= ?`, last,
    ).map((r) => r.month),
  );
  const missing = sealable.filter((m) => !built.has(m));

  /*
   * Every sealable month is built before this returns, so the caller can read
   * `month <= last` and know it has the lot. A hole would be silent and wrong:
   * an edit to 2019-03 drops that month, and reading up to 2026-03 would then
   * miss a year of movement rather than fail.
   */
  if (missing.length === 0) return last;

  // One pass over the whole missing span rather than a query per month: the
  // months are contiguous in practice, and a first run has every month missing.
  const from = firstDayOfMonth(missing[0]!);
  const to = lastDayOfMonth(missing.at(-1)!);
  const wanted = new Set(missing);

  transact(db, () => {
    const insert = (
      month: string, fact: string,
      categoryId: string, accountId: string, kind: string, amount: number,
    ) => {
      if (!wanted.has(month as MonthKey)) return;
      execute(
        db,
        `INSERT INTO month_rollups (month, fact, category_id, account_id, kind, amount)
         VALUES (?,?,?,?,?,?)
         ON CONFLICT(month, fact, category_id, account_id, kind)
           DO UPDATE SET amount = amount + excluded.amount`,
        month, fact, categoryId, accountId, kind, amount,
      );
    };

    /*
     * 15 · The cache is built unscoped, on purpose. It summarises the ledger for
     * every budget at once and carries the account or category on each row, so a
     * scoped read filters it on the way out rather than needing one cache per
     * budget — which would multiply the invalidation triggers by the number of
     * members.
     */
    for (const r of queryAll<{
      month: string; category_id: string; account_id: string; kind: string; amount: number;
    }>(db, categorisedSql(), from, to, from, to)) {
      insert(r.month, "categorised", r.category_id, r.account_id, r.kind, r.amount);
    }
    for (const r of queryAll<{ month: string; account_id: string; kind: string; amount: number }>(
      db, accountFlowSql(), from, to,
    )) {
      insert(r.month, "account-flow", "", r.account_id, r.kind, r.amount);
    }
    for (const r of queryAll<{ month: string; account_id: string; amount: number }>(
      db, transferFlowSql(), from, to,
    )) {
      // 15 · Carrying the account is what lets a sealed month be read back for
      // one budget. Grouped by month alone, as it was, a transfer leg could not
      // be traced to whose money moved.
      insert(r.month, "transfer-flow", "", r.account_id, "", r.amount);
    }
    for (const r of queryAll<{ month: string; account_id: string; kind: string; amount: number }>(
      db, balanceSql(), from, to,
    )) {
      insert(r.month, "balance", "", r.account_id, r.kind, r.amount);
    }
    for (const r of queryAll<{ month: string; account_id: string; amount: number }>(
      db, creditUnfiledSql(), from, to,
    )) {
      insert(r.month, "credit-unfiled", "", r.account_id, "", r.amount);
    }

    const at = nowIST();
    for (const m of missing) {
      execute(
        db, `INSERT OR REPLACE INTO month_rollup_state (month, built_at) VALUES (?,?)`, m, at,
      );
    }
  });

  return last;
}

export interface LoadOptions {
  /** The latest month to compute. Defaults to the current month in IST. */
  through?: MonthKey;
  /**
   * 15 · Which budget to compute. Omitted means every budget at once, which is
   * what a household with only the one shared budget has always had and what
   * the export and backup want.
   */
  budgetId?: string;
  /**
   * B89 · Derive every month from the ledger, ignoring the rollup entirely.
   *
   * The rollup is a summary of the ledger, so the only question worth asking
   * about it is whether it still agrees with what it summarises — and that
   * cannot be asked from inside. Emptying the tables does not work: the next
   * read rebuilds them and compares the rollup against itself, which is exactly
   * how a dispatch bug that broke the accounting identity slipped through a
   * test written to catch it.
   *
   * This is the honest second opinion.
   */
  useRollup?: boolean;
}

export function loadEngineInput(db: DB, opts: LoadOptions = {}): EngineInput {
  const through = opts.through ?? monthOf(todayIST());
  const months = monthRange(db, through);
  const facts: Record<MonthKey, MonthlyFacts> = {};
  for (const m of months) facts[m] = emptyMonth();

  const ensure = (month: MonthKey): MonthlyFacts | null => facts[month] ?? null;

  /*
   * B73 · Everything below is bounded by the month being viewed.
   *
   * It used to be unbounded, so opening any month scanned the whole ledger and
   * then discarded the rows that fell outside the range. Looking at a month in
   * 2019 cost the same as looking at today.
   */
  const horizon = lastDayOfMonth(through);
  const scope = opts.budgetId;

  /*
   * BUDGET-1 · Except assignments, which are read in every month.
   *
   * R2 subtracts assignments made in *future* months from today's Ready to
   * Assign — money given a job next month is not free this month — and
   * `monthRange` walks on to the last assigned month for exactly that reason.
   * Bounding this read by `through` left those months empty, so the total the
   * engine subtracts never included them: ₹1,000 assigned to next month still
   * showed as ₹1,000 ready today, and could be assigned a second time. The
   * table is months × envelopes, never the ledger, so reading all of it costs
   * nothing B73 was worried about.
   */
  for (const r of queryAll<{ month: string; category_id: string; amount: number }>(
    db,
    `SELECT s.month AS month, s.category_id AS category_id, s.amount AS amount
       FROM assignments s
       JOIN categories c ON c.id = s.category_id
      ${scope ? "WHERE c.budget_id = ?" : ""}`,
    ...budgetParams(scope),
  )) {
    const f = ensure(r.month);
    if (f) f.assigned[r.category_id] = (f.assigned[r.category_id] ?? 0) + r.amount;
  }

  /*
   * B73 · One pass over categorised spending, not four.
   *
   * Activity, the credit-charged portion of it (R6's distinction between a
   * credit overspend and a cash one), that same portion split by card so the
   * debt can be attributed, and the budget-side total each ran their own copy
   * of the CTE — four full scans of transactions UNION splits, each grouping on
   * substr(date) where no index can help. Measured at twenty years of history
   * they were most of the cost of rendering the budget, and the month-by-month
   * fold everyone would suspect was 2% of it.
   *
   * B74 · And the scan now covers only the months that can still change.
   * Everything older is read from `month_rollups`, which costs months rather
   * than rows. `sealMonths` builds any sealed month that is missing before this
   * runs, so the two together always cover the whole range exactly once.
   */
  const sealedThrough = opts.useRollup === false ? null : sealMonths(db, months, through);
  const liveFrom = sealedThrough ? firstDayOfMonth(addMonths(sealedThrough, 1)) : null;

  /*
   * 15 §3A.4 · One transaction, up to two budgets.
   *
   * Its envelope falls in the budget the *category* is in; the cash leaves the
   * budget the *account* is in. When those differ, the claim between the two
   * budgets absorbs exactly the difference, which is what keeps both sets of
   * books closed without any money moving between accounts.
   *
   * Asked for every budget at once there is nothing to absorb — both sides are
   * already in view — so the claim is left alone, the same reasoning as loadClaim.
   */
  const links = scope ? claimLinks(db) : null;

  const applyCategorised = (r: {
    month: string; category_id: string; account_id: string; kind: string; amount: number;
    account_budget?: string | null; category_budget?: string | null;
  }) => {
    const f = ensure(r.month);
    if (!f) return;

    const accountBudget = r.account_budget ?? null;
    const categoryBudget = r.category_budget ?? null;
    const cross = Boolean(scope && accountBudget && categoryBudget && accountBudget !== categoryBudget);

    // The envelope, and the overspend attribution that belongs with it.
    if (!scope || categoryBudget === null || categoryBudget === scope) {
      f.activity[r.category_id] = (f.activity[r.category_id] ?? 0) + r.amount;
      if (r.kind === "credit") {
        f.creditActivity[r.category_id] = (f.creditActivity[r.category_id] ?? 0) + r.amount;
        const byAccount = (f.creditActivityByAccount[r.category_id] ??= {});
        byAccount[r.account_id] = (byAccount[r.account_id] ?? 0) + r.amount;
      }
    }

    /*
     * The cash, which stays with the account whatever it was filed to.
     *
     * B122 · A **tracking** account counts here too, and for a reason worth
     * writing down. Money crossed the budget's edge when it went to the tracking
     * account — lending ₹10,000 to a cousin reduced Ready to Assign the day the
     * transfer happened, with no envelope named. Filing a category against the
     * tracking account later is not a second departure; it is saying, after the
     * fact, *which envelope that money had been*. So the envelope takes the
     * amount and Ready to Assign gives it back, which is exactly what
     * subtracting it from income does, and the household's means are unchanged —
     * which they should be, because nothing left today.
     *
     * Without this the envelope fell and nothing rose to meet it, and the
     * identity broke by the amount attributed: writing off a family loan, or
     * simply filing a category against a tracking account by hand, left the
     * books wrong from that month forward. Thirty-six months of simulated
     * household found it; a thousand unit tests did not, because every one of
     * them posts to a budget account.
     */
    if (
      (r.kind === "budget" || r.kind === "tracking")
      && (!scope || accountBudget === null || accountBudget === scope)
    ) {
      f.budgetCategorisedFlow += r.amount;
    }

    // And the claim, in whichever of the two budgets holds the envelope.
    if (cross && links) {
      const link = claimFor(links, accountBudget!, categoryBudget!);
      if (link && link.budgetId === scope) {
        f.activity[link.categoryId] = (f.activity[link.categoryId] ?? 0) + r.amount * link.sign;
      }
    }
  };

  const applyUnfiled = (r: { month: string; account_id: string; amount: number }) => {
    const f = ensure(r.month);
    if (!f) return;
    f.creditUncategorisedFlow[r.account_id] =
      (f.creditUncategorisedFlow[r.account_id] ?? 0) + r.amount;
  };

  const applyAccountFlow = (r: { month: string; account_id: string; kind: string; amount: number }) => {
    const f = ensure(r.month);
    if (!f) return;
    if (r.kind === "credit") {
      f.creditAccountFlow[r.account_id] = (f.creditAccountFlow[r.account_id] ?? 0) + r.amount;
    } else {
      f.budgetAccountFlow += r.amount;
    }
  };

  // --- the sealed months, straight out of the rollup ------------------------
  if (sealedThrough) {
    for (const r of queryAll<{
      month: string; fact: string; category_id: string; account_id: string;
      kind: string; amount: number;
      account_budget: string | null; category_budget: string | null;
    }>(
      db,
      /*
       * Every fact row carries the account it moved on, or the category it
       * landed in, so one join scopes the whole cache. A `categorised` row
       * carries both, and the two disagree exactly when somebody paid for the
       * household from their own account — so the filter matches either side and
       * the dispatch below decides which half of the row this budget wants.
       */
      `SELECT r.month AS month, r.fact AS fact, r.category_id AS category_id,
              r.account_id AS account_id, r.kind AS kind, r.amount AS amount,
              a.budget_id AS account_budget, c.budget_id AS category_budget
         FROM month_rollups r
         LEFT JOIN accounts a   ON a.id = r.account_id
         LEFT JOIN categories c ON c.id = r.category_id
        WHERE r.month <= ?
          ${scope ? "AND (a.budget_id = ? OR c.budget_id = ?)" : ""}`,
      sealedThrough, ...categorisedParams(scope),
    )) {
      /*
       * B89 · Match the fact by name, never by "everything else".
       *
       * This was written as an if/else chain ending in a bare else, and then a
       * fourth fact — the per-account balances accountBalances reads — was
       * added to the rollup without touching it. Every balance row was
       * therefore added to budgetTransferFlow, which broke the accounting
       * identity the moment any month was old enough to seal.
       *
       * An unknown fact is now ignored rather than quietly absorbed into
       * whichever term happened to be last.
       */
      if (r.fact === "categorised") applyCategorised(r);
      else if (r.fact === "account-flow") applyAccountFlow(r);
      else if (r.fact === "transfer-flow") {
        const f = ensure(r.month);
        if (f) f.budgetTransferFlow += r.amount;
      } else if (r.fact === "credit-unfiled") applyUnfiled(r);
    }
  }

  // --- and the months that can still change, derived live -------------------
  const since = liveFrom ?? "0000-01-01";

  for (const r of queryAll<{
    month: string; category_id: string; account_id: string; kind: string; amount: number;
    account_budget: string | null; category_budget: string | null;
  }>(db, categorisedSql(scope), since, horizon, since, horizon, ...categorisedParams(scope))) {
    applyCategorised(r);
  }

  for (const r of queryAll<{ month: string; account_id: string; kind: string; amount: number }>(
    db, accountFlowSql(scope), since, horizon, ...budgetParams(scope),
  )) applyAccountFlow(r);

  for (const r of queryAll<{ month: string; account_id: string; amount: number }>(
    db, creditUnfiledSql(scope), since, horizon, ...budgetParams(scope),
  )) applyUnfiled(r);

  // F2.5: an opening balance arrives in RTA as income, in the month it is dated.
  // Not part of the rollup: it lives on the account, not on any transaction, so
  // no trigger could keep it in step. It is one row per account.
  for (const r of queryAll<{ month: string; amount: number }>(
    db,
    `SELECT substr(opening_date,1,7) AS month, SUM(opening_balance) AS amount
       FROM accounts
      WHERE kind = 'budget' AND opening_date <= ?${scope ? " AND budget_id = ?" : ""}
      GROUP BY month`,
    horizon, ...budgetParams(scope),
  )) {
    const f = ensure(r.month);
    if (f) f.budgetAccountFlow += r.amount;
  }

  for (const r of queryAll<{ month: string; amount: number }>(
    db, transferFlowSql(scope), since, horizon, ...budgetParams(scope),
  )) {
    const f = ensure(r.month);
    if (f) f.budgetTransferFlow += r.amount;
  }

  /*
   * D4 · One row per budget per month. The combined view sums them — it used to
   * take whichever row came last — and a row the old setHeld left without a
   * budget is the household's, as the column's backfill decided.
   */
  for (const r of queryAll<{ month: string; amount: number }>(
    db,
    `SELECT month, SUM(amount) AS amount FROM held_for_next_month
      WHERE month <= ?${scope ? " AND COALESCE(budget_id, (SELECT id FROM budgets WHERE kind = 'household')) = ?" : ""}
      GROUP BY month`,
    through, ...budgetParams(scope),
  )) {
    const f = ensure(r.month);
    if (f) f.held = r.amount;
  }

  /*
   * 15 §4A.4 · Amounts one budget let go.
   *
   * Two effects from one row, and both are needed or neither budget closes: on
   * the **giving** side it is spending, out of the envelope the household chose;
   * on the **receiving** side the commitment falls and the same amount arrives as
   * income, because being released from something owed leaves you better off by
   * it.
   *
   * Nothing at all when every budget is asked for at once. Pooled, there was
   * never a balance between anybody — Priya charging her shopping to the
   * household card is just household spending — so there is nothing to let go.
   */
  if (scope) {
    for (const r of queryAll<{
      month: string; envelope_id: string; envelope_budget: string | null;
      other_budget: string | null; giving_budget_id: string; giving_category_id: string;
      amount: number;
    }>(
      db,
      `SELECT e.month AS month, e.envelope_id AS envelope_id,
              c.budget_id AS envelope_budget, c.commits_to_budget_id AS other_budget,
              e.giving_budget_id AS giving_budget_id, e.giving_category_id AS giving_category_id,
              e.amount AS amount
         FROM even_calls e
         JOIN categories c ON c.id = e.envelope_id
        WHERE e.month <= ?`,
      through,
    )) {
      /*
       * Exactly two budgets are party to this: the one the envelope lives in and
       * the one it points at. Either may be the giver, and which it is comes from
       * the sign of the balance at the time — so it is read from the row rather
       * than assumed.
       */
      if (scope !== r.envelope_budget && scope !== r.other_budget) continue;
      const f = ensure(r.month);
      if (!f) continue;

      const giving = r.giving_budget_id === scope;

      // The giver spends it, out of the envelope the household chose.
      if (giving) {
        f.activity[r.giving_category_id] = (f.activity[r.giving_category_id] ?? 0) - r.amount;
      }

      // The envelope moves toward zero, in whichever budget holds it. Toward zero
      // from above when the giver is the other budget, from below when it is this
      // one — which is the same statement about the balance shrinking, read from
      // the two ends.
      if (scope === r.envelope_budget) {
        f.activity[r.envelope_id] =
          (f.activity[r.envelope_id] ?? 0) + (giving ? r.amount : -r.amount);
      }

      /*
       * And the receiver is better off by it, which is income. Being released
       * from something owed leaves you with money you had already accounted for
       * as going out, and the matching expense above is why nothing appears from
       * nowhere (15 §4A.4).
       */
      if (!giving) f.calledEvenIncome += r.amount;
    }
  }

  /*
   * The claim raised by paying another budget's card. Derived over the whole
   * range rather than cached: it is one narrow join, and putting it in the
   * rollup would mean storing which envelope absorbed it, which is a fact about
   * today's arrangement rather than about what happened in that month.
   */
  if (links) {
    for (const r of queryAll<{
      month: string; account_budget: string | null; card_budget: string | null; amount: number;
    }>(db, crossCardPaymentSql(), "0000-01-01", horizon)) {
      if (!r.account_budget || !r.card_budget) continue;
      const link = claimFor(links, r.account_budget, r.card_budget);
      if (!link || link.budgetId !== scope) continue;
      const f = ensure(r.month);
      if (f) {
        f.activity[link.categoryId] = (f.activity[link.categoryId] ?? 0) + r.amount * link.sign;
      }
    }
  }

  return {
    months,
    facts,
    categories: loadCategories(db),
    overspendModel: loadOverspendModel(db),
    creditOpeningBalances: loadCreditOpeningBalances(db),
    ...loadClaim(db, scope, months, through, opts.useRollup),
  };
}

/**
 * 15 §3.2 · What other budgets have committed to this one, per month.
 *
 * Each committing budget is computed in full and its commitment envelope's
 * balance read off. That is deliberate: the balance is whatever R3 and R4 say it
 * is, rollover and overspend included, and re-deriving it from assignments here
 * would be a second implementation of those rules that could disagree with the
 * first — with the identity quietly failing by the difference.
 *
 * **Only when a single budget is being computed.** Asked for every budget at
 * once, the committing budget's own accounts are already on the left and its
 * commitment envelope already in the category total on the right; adding the
 * claim as well would count the same rupees twice.
 */
function loadClaim(
  db: DB, scope: string | undefined, months: MonthKey[], through: MonthKey,
  useRollup?: boolean,
): { dueFromOtherBudgets?: Record<MonthKey, Paise>; committedToMe?: Record<MonthKey, Paise> } {
  if (!scope) return {};

  const sources = commitmentSources(db, scope);
  if (sources.length === 0) return {};

  // Terminates: a personal budget has nothing committing to it, so the inner
  // load finds no sources and does not recurse.
  const states = sources.map((source) => ({
    categoryId: source.categoryId,
    state: computeBudget(loadEngineInput(db, { through, budgetId: source.budgetId, useRollup })),
  }));

  const read = (pick: (c: CategoryState) => Paise) =>
    claimByMonth(
      states.map(({ categoryId, state }) => ({
        categoryId,
        balances: new Map(
          months.map((m) => {
            const c = state.get(m)?.categories.get(categoryId);
            return [m, (c ? pick(c) : 0) as Paise];
          }),
        ),
      })),
      months,
    );

  return {
    // The level, for the identity, and the flow, for income. Both off the same
    // envelope, so they cannot describe different arrangements.
    dueFromOtherBudgets: read((c) => c.balance),
    committedToMe: read((c) => c.assigned),
  };
}

/**
 * The most months one walk covers — the engine's own window. A corrupt or
 * absurd date must not spin the engine, and a household budget will never
 * legitimately span more than a few decades — a hundred years is room enough.
 */
export const MONTH_SPAN = ENGINE_WINDOW_MONTHS;

/** The earliest month carrying any data, and the last month with an assignment. */
function dataBounds(db: DB): { earliest: MonthKey | null; latestAssignment: MonthKey | null } {
  /*
   * B75 · `MIN(substr(date,1,7))` cannot use an index — SQLite has to read every
   * row to work out the minimum of an expression — so finding the first month
   * scanned the whole ledger, on every call, from both the budget and the
   * balances. Taking the MIN first and shortening it afterwards is the same
   * answer: an ISO date is fixed-width, so ordering by the whole string orders
   * by its prefix.
   */
  const earliest =
    queryValue<string>(
      db,
      `SELECT MIN(m) FROM (
         SELECT substr(MIN(date),1,7) AS m FROM transactions WHERE deleted_at IS NULL
         UNION ALL SELECT MIN(month) FROM assignments
         UNION ALL SELECT substr(MIN(opening_date),1,7) FROM accounts
       )`,
    ) ?? null;
  const latestAssignment = queryValue<string>(db, `SELECT MAX(month) FROM assignments`) ?? null;
  return { earliest, latestAssignment };
}

/** The earliest month carrying any data that is not before `floor`. */
function earliestFrom(db: DB, floor: MonthKey): MonthKey | null {
  return queryValue<string>(
    db,
    `SELECT MIN(m) FROM (
       SELECT substr(MIN(date),1,7) AS m FROM transactions WHERE deleted_at IS NULL AND date >= ?
       UNION ALL SELECT MIN(month) FROM assignments WHERE month >= ?
       UNION ALL SELECT substr(MIN(opening_date),1,7) FROM accounts WHERE opening_date >= ?
     )`,
    `${floor}-01`, floor, `${floor}-01`,
  ) ?? null;
}

/**
 * The contiguous span the engine must walk: from the earliest month carrying
 * any data through the later of `through` and the last month with an
 * assignment, since a future assignment reduces today's RTA (R2).
 */
export function monthRange(db: DB, through: MonthKey): MonthKey[] {
  const { earliest: first, latestAssignment } = dataBounds(db);
  const earliest = first ?? through;
  const latest = latestAssignment ?? through;
  const last = latest > through ? latest : through;

  /*
   * A corrupt or absurd date must not spin here; a household budget will never
   * legitimately span more than a few decades.
   *
   * WEBUX-3 · The cap used to be counted from the *start*. One assignment in
   * January 1900 — the budget page's ‹ link walks back that far — made 1900-01
   * the earliest month, the walk stopped at 1999-12, and every real month fell
   * off the end: today's budget read Ready to Assign -₹1,000 and every envelope
   * "Not funded, spent ₹0" for everyone until the row was undone. The cap now
   * keeps the months nearest the one being asked about, so a stray ancient row
   * can only drop itself out of the walk, never the present.
   */
  const floor = addMonths(through, -(ENGINE_WINDOW_MONTHS - 1));
  const months: MonthKey[] = [];
  let cursor = earliest < through ? earliest : through;
  if (cursor < floor) cursor = floor;
  for (let guard = 0; cursor <= last && guard < ENGINE_WINDOW_MONTHS; guard++) {
    months.push(cursor);
    cursor = addMonths(cursor, 1);
  }
  return months;
}

/**
 * BUDGET-13 · Whether the engine's walk reaches `month` — and, for a write,
 * whether an assignment there still leaves every month within one walk.
 *
 * The walk stops after MONTH_SPAN months from the first month with data, so
 * with an account opened in 2000-01, "June 2150" was never computed: the
 * budget page showed December 2099's figures under the heading "June 2150",
 * and ₹600 assigned there said "Assigned ₹600 to Rent." while nothing read the
 * row — nor, beyond the walk, would today's Ready to Assign ever subtract it.
 * A month outside the walk is refused by name instead.
 */
export function monthInReach(db: DB, month: MonthKey, opts: { writing?: boolean } = {}): boolean {
  const { earliest, latestAssignment } = dataBounds(db);
  /*
   * WEB-80 · A row older than the present's own window has already dropped
   * itself out of every walk (WEBUX-3, monthRange), so it does not decide what
   * is in reach. Counted from it, one transaction typed as 1926 instead of
   * 2026 put the present month itself out of reach: the budget page and
   * Review answered 422 "December 2026 is too far from the rest of this
   * budget" for the whole household, and nothing could be assigned this month.
   */
  const floor = addMonths(monthOf(todayIST()), -(MONTH_SPAN - 1));
  /*
   * WEB-90 · … and what counts instead is the first row inside that window,
   * not the window's own first month. Counted from the floor, the present was
   * the last month in reach: after that one 1926 row, next month's budget
   * answered 422 "January 2027 is too far from the rest of this budget" and
   * nothing could be assigned ahead, though the engine walks next month from
   * the same rows as this one.
   */
  const counted = earliest && earliest < floor && month >= floor ? earliestFrom(db, floor) : earliest;
  const first = counted && counted < month ? counted : month;
  if (monthsBetween(first, month) >= MONTH_SPAN) return false;
  /*
   * A write before the first month with data moves where the walk starts, so
   * the last assignment has to stay within reach of it. Only then: a row left
   * out of reach before this check existed must not refuse every later write.
   */
  if (opts.writing && earliest && month < earliest && latestAssignment) {
    return monthsBetween(month, latestAssignment) < MONTH_SPAN;
  }
  return true;
}

export function loadCategories(db: DB): CategoryMeta[] {
  return queryAll<{
    id: string;
    name: string;
    group_id: string;
    hidden_at: string | null;
    payment_account_id: string | null;
    commits_to_budget_id: string | null;
    sort: number;
    group_sort: number;
  }>(
    db,
    `SELECT c.id, c.name, c.group_id, c.hidden_at, c.payment_account_id,
            c.commits_to_budget_id, c.sort, g.sort AS group_sort
       FROM categories c
       JOIN category_groups g ON g.id = c.group_id
      WHERE c.deleted_at IS NULL
      ORDER BY g.sort, c.sort, c.name`,
  ).map((r) => ({
    id: r.id,
    name: r.name,
    groupId: r.group_id,
    hidden: r.hidden_at !== null,
    paymentAccountId: r.payment_account_id,
    commitsToBudgetId: r.commits_to_budget_id,
  }));
}

export function loadCategoryGroups(db: DB): CategoryGroupMeta[] {
  return queryAll<{
    id: string;
    name: string;
    kind: string;
    sort: number;
    hidden_at: string | null;
    budget_id: string | null;
  }>(
    db,
    `SELECT id, name, kind, sort, hidden_at, budget_id FROM category_groups ORDER BY sort, name`,
  ).map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind as CategoryGroupMeta["kind"],
    sort: r.sort,
    hidden: r.hidden_at !== null,
    budgetId: r.budget_id,
  }));
}

export function loadOverspendModel(db: DB): OverspendModel {
  return (
    (queryValue<string>(db, `SELECT overspend_model FROM household WHERE id = 1`) as
      | OverspendModel
      | null) ?? "reduce-rta"
  );
}

function loadCreditOpeningBalances(db: DB): Record<string, Paise> {
  const out: Record<string, Paise> = {};
  for (const r of queryAll<{ id: string; opening_balance: number }>(
    db,
    `SELECT id, opening_balance FROM accounts WHERE kind = 'credit'`,
  )) {
    out[r.id] = r.opening_balance;
  }
  return out;
}

export function loadTargets(db: DB): Target[] {
  return queryAll<{
    category_id: string;
    type: string;
    amount: number | null;
    target_date: string | null;
    period: string | null;
    schedule_id: string | null;
  }>(db, `SELECT * FROM targets`).map((r) => ({
    categoryId: r.category_id,
    type: r.type as Target["type"],
    amount: r.amount,
    targetDate: r.target_date,
    period: r.period as Target["period"],
  }));
}

// ---------------------------------------------------------------------------
// Account balances (F2.8)
// ---------------------------------------------------------------------------

export interface AccountBalances {
  accountId: string;
  cleared: Paise;
  uncleared: Paise;
  /** cleared + uncleared — what the account is actually worth right now. */
  working: Paise;
}

export function accountBalances(db: DB): Map<string, AccountBalances> {
  const out = new Map<string, AccountBalances>();

  for (const a of queryAll<{ id: string; opening_balance: number }>(
    db,
    `SELECT id, opening_balance FROM accounts`,
  )) {
    // The opening balance is an asserted starting point, so it counts cleared.
    out.set(a.id, {
      accountId: a.id,
      cleared: a.opening_balance,
      uncleared: 0,
      working: a.opening_balance,
    });
  }

  const add = (accountId: string, cleared: boolean, amount: number) => {
    const entry = out.get(accountId);
    if (!entry) return;
    if (cleared) entry.cleared += amount;
    else entry.uncleared += amount;
    entry.working += amount;
  };

  /*
   * B74 · A balance is the sum of every transaction ever, which is the other
   * place a long history was paid for on every page. It reads from the same
   * rollup, over the same sealed months, and derives only the recent window
   * live — there is no upper bound here, because a balance is as of now and a
   * transaction may be dated ahead.
   */
  const now = monthOf(todayIST());
  const sealedThrough = sealMonths(db, monthRange(db, now), now);

  if (sealedThrough) {
    for (const r of queryAll<{ account_id: string; kind: string; amount: number }>(
      db,
      `SELECT account_id, kind, SUM(amount) AS amount
         FROM month_rollups WHERE fact = 'balance' AND month <= ?
        GROUP BY account_id, kind`,
      sealedThrough,
    )) {
      add(r.account_id, r.kind === "1", r.amount);
    }
  }

  for (const r of queryAll<{ account_id: string; cleared: number; amount: number }>(
    db,
    `SELECT account_id, cleared, SUM(amount) AS amount
       FROM transactions
      WHERE deleted_at IS NULL AND date >= ?
      GROUP BY account_id, cleared`,
    sealedThrough ? firstDayOfMonth(addMonths(sealedThrough, 1)) : "0000-01-01",
  )) {
    add(r.account_id, Boolean(r.cleared), r.amount);
  }

  return out;
}

/**
 * WEALTH-15 · Every account's balance at the end of a past day.
 *
 * accountBalances is "as of now" — every transaction ever, a future-dated one
 * included — which is right for a screen and wrong for a dated record: closing
 * June in September stamped September's money on 30 June. This counts only
 * what was dated on or before `asOf`, straight from the ledger (the rollups
 * seal whole months, and a balance at a day inside one cannot come from them).
 * The opening balance is counted from the account's opening date.
 */
export function accountBalancesThrough(db: DB, asOf: IsoDate): Map<string, AccountBalances> {
  const out = new Map<string, AccountBalances>();
  for (const r of queryAll<{ id: string; opening: number; cleared: number; uncleared: number }>(
    db,
    `SELECT a.id,
            CASE WHEN a.opening_date <= ? THEN a.opening_balance ELSE 0 END AS opening,
            COALESCE(SUM(CASE WHEN t.cleared THEN t.amount END), 0) AS cleared,
            COALESCE(SUM(CASE WHEN t.cleared THEN 0 ELSE t.amount END), 0) AS uncleared
       FROM accounts a
       LEFT JOIN transactions t
         ON t.account_id = a.id AND t.deleted_at IS NULL AND t.date <= ?
      GROUP BY a.id`,
    asOf, asOf,
  )) {
    out.set(r.id, {
      accountId: r.id,
      cleared: r.opening + r.cleared,
      uncleared: r.uncleared,
      working: r.opening + r.cleared + r.uncleared,
    });
  }
  return out;
}

/**
 * The transactions in a window that paid for a portfolio lot (recordPurchase).
 * A SIP filed to an "Investments" envelope leaves the envelope like any other
 * payment, but it is money saved, not money spent: FIRE, the buffer, Reports,
 * the Overview and the month close all leave these out of spending.
 */
export const PORTFOLIO_PURCHASE_IDS_SQL =
  `SELECT l.transaction_id FROM lots l WHERE l.transaction_id IS NOT NULL`;

/** FIRE-40 · The paying side of every loan prepayment (loan_payments.kind = 'prepayment'). */
export const LOAN_PREPAYMENT_IDS_SQL =
  `SELECT lp.transaction_id FROM loan_payments lp
    WHERE lp.kind = 'prepayment' AND lp.transaction_id IS NOT NULL`;

export function portfolioPurchaseTransactionIds(db: DB, from: IsoDate, to: IsoDate): Set<string> {
  return new Set(queryAll<{ id: string }>(
    db,
    `SELECT t.id AS id FROM transactions t
      WHERE t.date >= ? AND t.date <= ? AND t.id IN (${PORTFOLIO_PURCHASE_IDS_SQL})`,
    from, to,
  ).map((r) => r.id));
}

/**
 * R12's denominator: average daily spend over the trailing 90 days.
 *
 * Counts money leaving categories, so transfers, card payments and income are
 * all excluded — it measures how fast the household actually consumes
 * envelopes, which is what makes the buffer figure mean what it says.
 */
export function averageDailySpend(
  db: DB, asOf: IsoDate = todayIST(), windowDays = 90,
  viewerMemberId?: string | null,
  budgetIds?: readonly string[],
): Paise {
  // DEBUG-ENGINE-5 · Both ends are inclusive, so the window starts windowDays − 1
  // back: from asOf − 90 it held 91 days of spending, divided by 90.
  const days = Math.max(1, windowDays);
  const from = addDays(asOf, -(days - 1));
  /*
   * UI-8 · A household on its first day, with one ₹3,450 card spend, had it
   * divided by 90: ₹38 a day, so ₹5 lakh unassigned was "about 443.8 months of
   * typical spending" and the buffer "more than 13 years". Until the ledger
   * (its accounts' opening dates and its rows) covers MIN_SPEND_HISTORY_DAYS,
   * there is no typical spending yet to measure against. A row dated before
   * its own account's opening date (an old purchase recorded late) is not
   * ledger history either: one such row gave a week-old household its
   * thirty days, and the buffer read in years again.
   */
  const earliest = queryOne<{ d: IsoDate | null }>(
    db,
    `SELECT MIN(d) AS d FROM (
       SELECT MIN(t.date) AS d FROM transactions t JOIN accounts a ON a.id = t.account_id
        WHERE t.deleted_at IS NULL AND t.date >= a.opening_date
       UNION ALL SELECT MIN(opening_date) FROM accounts
     )`,
  )?.d ?? null;
  if (earliest === null || earliest > asOf) return 0 as Paise;
  if (daysBetween(earliest, asOf) + 1 < Math.min(days, MIN_SPEND_HISTORY_DAYS)) return 0 as Paise;
  const total = envelopeSpendBetween(db, from, asOf, viewerMemberId, budgetIds);
  return Math.round(total / days);
}

/** UI-8 · Fewer days of ledger than this, and a day's typical spending is not known. */
export const MIN_SPEND_HISTORY_DAYS = 30;

/**
 * What the household actually consumed between two dates.
 *
 * B77 is the reason this is one function rather than a query written out
 * wherever it is wanted. "Spent" was once computed as cash leaving budget
 * accounts, which read ₹1,060 in a month the household spent ₹22,010 because
 * almost all of it went on a card — and that same wrong measure was the
 * denominator of months-of-runway, so the app reported safety that was not
 * there. Counting money leaving *categories* is what makes the figure mean what
 * it says: a card swipe empties an envelope on the day it happens, a card
 * payment moves cash without consuming anything, and transfers and income never
 * touch a category at all.
 *
 * Payment categories are excluded for that second reason — paying the card is
 * settling a debt already counted as spending, and counting it again would
 * double every rupee that went through a card.
 *
 * `viewerMemberId` omitted means count everything, which is what the buffer and
 * the digest want. A screen passes the authenticated member, so a private
 * account's spending never lands in somebody else's total.
 *
 * Money that bought an investment is not consumption either. A SIP paid from
 * the budget leaves an "Investments" envelope like any bill, and was counted:
 * ₹30,000 a month of groceries and a ₹50,000 SIP read as ₹9,60,000 a year of
 * living costs rather than ₹3,60,000, and FIRE divided that by its 3.5%
 * withdrawal rate — a target of ₹2.74 crore where ₹1.03 crore would do,
 * receding faster the more the household saved. A purchase recorded through the portfolio names its
 * transaction on the lot, and that transaction is left out.
 *
 * BUDGET-20 · `budgetIds` narrows it to those budgets' envelopes. The budget
 * page's buffer divided one budget's envelopes by every budget's spending —
 * Ravi's household page read "2 days" where the household's own rate gave 100,
 * because Priya's private ₹2,70,000 was in the denominator, and knowing the
 * assigned total he could back out her spending rate from it.
 *
 * ENG-6 · Refunds net, per envelope over the window, floored at 0. Counting only
 * money leaving, a ₹50,000 laptop bought and refunded inside the window added
 * ₹50,000 to FIRE's annual expenses (≈ ₹14L on its number at 3.5%) and cut the
 * buffer. The floor keeps a refund of something bought before the window from
 * eating other envelopes' spending.
 */
/**
 * ENG-17 · What an unsplit transaction `t` consumed, as a signed amount: its
 * amount, less the principal of a card EMI instalment whose plan was converted
 * from a recorded purchase. That purchase was spending the day it was charged;
 * the principal repays it, as a card payment repays a card, so only the
 * interest is new. A ₹60,000 purchase converted over 12 months was counted as
 * about ₹1,26,000 of spending in its year. A plan not converted here (one taken
 * before the app) has no purchase on record, so its instalments count whole.
 */
/*
 * PERF-2 · loan_payments had no index on transaction_id, so the sum was a scan
 * of every instalment ever recorded, and run for every row it was asked about it
 * made the trailing 90 days of spending cost 140 ms at 55,000 transactions (1.2 s
 * over five years). The IN list is built once per statement, so only a row that
 * really is a converted instalment pays for the sum.
 *
 * Migration 0078 added the index, and the sum now searches it. The list stays:
 * measured on the same household with the index in place, the plain correlated
 * form took 31 ms for 90 days and 255 ms for five years, against 7 ms and 174 ms
 * with the list, because most rows are not instalments and the list answers
 * that without a lookup.
 */
export const SPENT_AMOUNT_SQL = `(t.amount + CASE WHEN t.id IN (
    SELECT lp.transaction_id FROM loan_payments lp JOIN loans l ON l.id = lp.loan_id
     WHERE l.converted_from_transaction_id IS NOT NULL) THEN COALESCE((
    SELECT SUM(lp.principal) FROM loan_payments lp JOIN loans l ON l.id = lp.loan_id
     WHERE lp.transaction_id = t.id AND l.converted_from_transaction_id IS NOT NULL), 0) ELSE 0 END)`;

/**
 * REV-21 · The same principal, by transaction, for callers that add up rows
 * themselves (the month close): what SPENT_AMOUNT_SQL takes off each one.
 */
export function convertedPrincipalByTransaction(
  db: DB, from: IsoDate, to: IsoDate,
): Map<string, Paise> {
  return new Map(queryAll<{ id: string; principal: number }>(
    db,
    `SELECT lp.transaction_id AS id, SUM(lp.principal) AS principal
       FROM loan_payments lp
       JOIN loans l ON l.id = lp.loan_id
       JOIN transactions t ON t.id = lp.transaction_id
      WHERE l.converted_from_transaction_id IS NOT NULL
        AND t.date >= ? AND t.date <= ?
      GROUP BY lp.transaction_id`,
    from, to,
  ).map((r) => [r.id, r.principal as Paise]));
}

export function envelopeSpendBetween(
  db: DB, from: IsoDate, to: IsoDate, viewerMemberId?: string | null,
  budgetIds?: readonly string[],
  /**
   * FIRE-40 · Leave out loan prepayments (recorded through Prepay). FIRE asks
   * what a year of living costs; a one-off lump sum annualised over the window
   * is not that, and FIRE lists it on its own line instead.
   */
  options: { leaveOutLoanPrepayments?: boolean } = {},
): Paise {
  const prepayments = options.leaveOutLoanPrepayments
    ? `
          AND c.transaction_id NOT IN (${LOAN_PREPAYMENT_IDS_SQL})`
    : "";
  /*
   * memberScope's rule, the account and the envelope. The account half alone
   * counted spending on a household-visible account in Ravi's own budget, filed
   * to his own envelope — a row every screen hides from Priya — into her FIRE
   * page's living costs.
   */
  const hidden = viewerMemberId === undefined ? null : hiddenTransactionSql("t", viewerMemberId);
  const seen = hidden
    ? { sql: ` AND NOT ${hidden.sql}`, params: hidden.params }
    : { sql: "", params: [] as (string | null)[] };
  // A category with no budget of its own is the household's, as listCategories reads it.
  const scoped = budgetIds === undefined
    ? { sql: "", params: [] as string[] }
    : {
      sql: ` AND COALESCE(cat.budget_id, (SELECT id FROM budgets WHERE kind = 'household'))
                 IN (${budgetIds.map(() => "?").join(",") || "NULL"})`,
      params: [...budgetIds],
    };

  // The shared CTE with the transaction id carried through, so a purchase can
  // be recognised; kept local rather than widening the CTE every query uses.
  return queryValue<number>(
    db,
    `WITH categorised AS (
       SELECT t.id AS transaction_id, t.account_id AS account_id, t.category_id AS category_id,
              ${SPENT_AMOUNT_SQL} AS amount
         FROM transactions t
        WHERE t.deleted_at IS NULL AND t.is_split = 0 AND t.category_id IS NOT NULL
          AND t.date >= ? AND t.date <= ?${seen.sql}
       UNION ALL
       SELECT t.id, t.account_id, s.category_id, s.amount
         FROM transaction_splits s
         JOIN transactions t ON t.id = s.transaction_id
        WHERE t.deleted_at IS NULL AND s.category_id IS NOT NULL
          AND t.date >= ? AND t.date <= ?${seen.sql}
     )
     SELECT COALESCE(SUM(net), 0) FROM (
       SELECT SUM(-c.amount) AS net
         FROM categorised c
         LEFT JOIN categories cat ON cat.id = c.category_id
        WHERE cat.payment_account_id IS NULL
          -- PERF-2 · A list built once, not a lookup per row (lots is indexed on
          -- transaction_id since 0078, but the list is still the faster of the two).
          AND c.transaction_id NOT IN (${PORTFOLIO_PURCHASE_IDS_SQL})${prepayments}${scoped.sql}
        GROUP BY c.category_id
     ) WHERE net > 0`,
    // Each leg of the union is bounded to the window, so a long history
    // costs no more than a short one.
    from, to, ...seen.params,
    from, to, ...seen.params,
    ...scoped.params,
  ) ?? 0;
}

/**
 * The outstanding on each Credit account, for R6's funding figures.
 *
 * WEBUX-2 · Weighed against a month's payment envelope, the debt has to be from
 * the same moment. Paired with today's debt, September 2023's budget warned
 * "₹17,840 of your Amazon Pay ICICI balance isn't funded yet" — a card opened in
 * October 2023, owing today's figure — and January 2024's gave ₹8,912.40, today's
 * debt less January's envelope, a figure that was never true. So a past month
 * reads the debt as it stood at its last day; the current month and later ones
 * read it as it is now, the money you have today (R10).
 */
export function creditOutstanding(db: DB, month?: MonthKey): Map<string, Paise> {
  if (month !== undefined && month < monthOf(todayIST())) {
    const asOf = lastDayOfMonth(month);
    const out = new Map<string, Paise>();
    for (const a of queryAll<{ id: string; balance: number }>(
      db,
      `SELECT a.id,
              CASE WHEN a.opening_date <= ? THEN a.opening_balance ELSE 0 END
              + COALESCE((SELECT SUM(t.amount) FROM transactions t
                           WHERE t.account_id = a.id AND t.deleted_at IS NULL
                             AND t.date <= ?), 0) AS balance
         FROM accounts a WHERE a.kind = 'credit'`,
      asOf, asOf,
    )) {
      out.set(a.id, a.balance as Paise);
    }
    return out;
  }
  const balances = accountBalances(db);
  const out = new Map<string, Paise>();
  for (const a of queryAll<{ id: string }>(db, `SELECT id FROM accounts WHERE kind = 'credit'`)) {
    out.set(a.id, balances.get(a.id)?.working ?? 0);
  }
  return out;
}

export function householdSettings(db: DB) {
  return queryOne<{
    name: string;
    base_currency: string;
    overspend_model: OverspendModel;
    auto_assign_on_rollover: number;
    fiscal_year_start_month: number;
    card_due_warning_days: number;
    setup_completed_at: string | null;
  }>(db, `SELECT * FROM household WHERE id = 1`);
}
