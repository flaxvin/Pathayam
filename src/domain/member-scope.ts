/**
 * 15 · Everything one member may not see, as sets of ids.
 *
 * Privacy in this app was taught one surface at a time: the account list, then
 * the envelope pickers, then the transaction routes, then the activity log. The
 * surfaces that were never taught kept the default, which was "everybody sees
 * everything" — so a sweep as the wrong member found the export carrying Ravi's
 * whole private budget off the machine, `/schedules/:id/delete` removing his
 * subscription, `/goals/:id/edit` renaming his goal and `/portfolio/:id/split`
 * doubling the units in his private demat. Every one of them was a surface that
 * had to know the rule and did not.
 *
 * This answers the question once, for every kind of private thing, from the one
 * rule underneath all of them: an account is private to its holder, and a budget
 * to its member. Everything else is private because of what it hangs off — a
 * transaction because of its account or its envelope, a schedule because of the
 * account it posts into, a goal because of its budget, a holding because of its
 * demat. A new kind of thing added later is private the same way, and belongs
 * here, so the export, the activity log and the id-addressed routes all learn it
 * at once.
 *
 * Sets rather than per-id queries: the activity log and the export ask about
 * hundreds of rows, and a household has a few thousand ids at most.
 */

import type { DB } from "../db/db.ts";
import { queryAll, queryOne } from "../db/db.ts";

export interface MemberScope {
  viewerMemberId: string | null;
  budgets: Set<string>;
  accounts: Set<string>;
  groups: Set<string>;
  categories: Set<string>;
  /** Transaction ids, and the pair ids of transfers with a hidden leg. */
  transactions: Set<string>;
  cards: Set<string>;
  schedules: Set<string>;
  goals: Set<string>;
  holdings: Set<string>;
  lots: Set<string>;
  /** An instrument held somewhere, and only ever somewhere the viewer cannot see. */
  instruments: Set<string>;
  loans: Set<string>;
  familyLoans: Set<string>;
  /** INSURANCE-1 · Policies held privately by somebody else, deleted ones included. */
  policies: Set<string>;
  /**
   * LEDGERS-1 · Chits, domestic help and gifts held privately by somebody
   * else (each carries its own holder and flag, as a policy does), and
   * jewellery in an account the viewer cannot see.
   */
  ledgers: Set<string>;
  /** True when `id` names anything above. */
  hides(id: string | null | undefined): boolean;
  /** True when any string anywhere inside `value` names anything above. */
  mentionsHidden(value: unknown): boolean;
}

/** Every personal budget but the viewer's own. Binds the viewer once. */
const HIDDEN_BUDGETS = `(SELECT id FROM budgets WHERE kind <> 'household' AND member_id IS NOT ?)`;
/** Every account held privately by somebody else. Binds the viewer once. */
const HIDDEN_ACCOUNTS =
  `(SELECT id FROM accounts WHERE NOT (visibility = 'household' OR holder_member_id IS ?))`;
/** Envelopes of those budgets, and card payment envelopes of those accounts. Binds it three times. */
const HIDDEN_CATEGORIES =
  `(SELECT c.id FROM categories c
     WHERE c.budget_id IN ${HIDDEN_BUDGETS}
        OR c.group_id IN (SELECT id FROM category_groups WHERE budget_id IN ${HIDDEN_BUDGETS})
        OR c.payment_account_id IN ${HIDDEN_ACCOUNTS})`;

/**
 * The transaction half of `memberScope`, as SQL a list can filter on.
 *
 * The sets suit a guard asking about one id; a register or a query of five
 * hundred rows wants the rule inside its WHERE, so its LIMIT counts what the
 * reader can see. The account list and Query applied the account half of the
 * rule and not the envelope half: a household-visible account in Ravi's own
 * budget listed its spending to Priya with his private envelope's name on
 * every row, and each row linked to a transaction page that answered 404.
 *
 * True when `t` (a `transactions` alias) is one the viewer may not see.
 *
 * A split or unfiled row has no category of its own, and `NULL IN (…)` is
 * NULL rather than false whenever anybody has an envelope the viewer may not
 * see — so `NOT` this was NULL too, and every split and every unfiled row
 * dropped out of Query, the month close and an envelope's explanation for
 * every member of a household with a personal budget. The null is ruled out
 * first, so the answer is always true or false.
 */
export function hiddenTransactionSql(
  t: string, viewerMemberId: string | null,
): { sql: string; params: (string | null)[] } {
  return {
    // `category_id IS NOT NULL` first: NULL IN (…) is NULL, not false, so an
    // unfiled row made the whole test NULL and `NOT hidden` dropped it — from
    // Query, and from a rule's history, as soon as anyone had a budget of their own.
    sql: `(${t}.account_id IN ${HIDDEN_ACCOUNTS}
           OR (${t}.category_id IS NOT NULL AND ${t}.category_id IN ${HIDDEN_CATEGORIES})
           OR EXISTS (SELECT 1 FROM transaction_splits hs
                       WHERE hs.transaction_id = ${t}.id AND hs.category_id IN ${HIDDEN_CATEGORIES}))`,
    params: Array<string | null>(7).fill(viewerMemberId),
  };
}

/**
 * UI-12 · True when the envelope id in `column` is one the viewer may not see.
 * The column must not be NULL; a caller asks about a filed line.
 */
export function hiddenCategorySql(
  column: string, viewerMemberId: string | null,
): { sql: string; params: (string | null)[] } {
  return { sql: `(${column} IN ${HIDDEN_CATEGORIES})`, params: Array<string | null>(3).fill(viewerMemberId) };
}

/** True when account `a` (an `accounts` alias) is one the viewer may not see. */
export function hiddenAccountSql(
  a: string, viewerMemberId: string | null,
): { sql: string; params: (string | null)[] } {
  return { sql: `(${a}.id IN ${HIDDEN_ACCOUNTS})`, params: [viewerMemberId] };
}

const ids = (db: DB, sql: string, ...params: (string | null)[]): Set<string> =>
  new Set(queryAll<{ id: string }>(db, sql, ...params).map((r) => r.id));

/**
 * What `viewerMemberId` may not see. Null is nobody in particular, which sees
 * the household's own things and nothing that belongs to a member.
 */
export function memberScope(db: DB, viewerMemberId: string | null): MemberScope {
  const v = viewerMemberId;
  // The two roots. Everything below hangs off one or the other.
  const budgets = ids(db, `SELECT id FROM ${HIDDEN_BUDGETS}`, v);
  const accounts = ids(db, `SELECT id FROM ${HIDDEN_ACCOUNTS}`, v);

  const groups = ids(db, `SELECT id FROM category_groups WHERE budget_id IN ${HIDDEN_BUDGETS}`, v);
  const categories = ids(db, `SELECT id FROM ${HIDDEN_CATEGORIES}`, v, v, v);
  const hiddenCategory = [...categories];
  const inCategories = hiddenCategory.length
    ? `IN (${hiddenCategory.map(() => "?").join(",")})` : "IN (NULL)";

  const transactions = ids(db,
    `SELECT t.id FROM transactions t
      WHERE t.account_id IN ${HIDDEN_ACCOUNTS}
         OR t.category_id ${inCategories}
         OR EXISTS (SELECT 1 FROM transaction_splits s
                     WHERE s.transaction_id = t.id AND s.category_id ${inCategories})`,
    v, ...hiddenCategory, ...hiddenCategory);
  // A transfer is addressed by its pair id, and names both ends.
  for (const r of queryAll<{ id: string }>(db,
    `SELECT DISTINCT transfer_pair_id AS id FROM transactions
      WHERE transfer_pair_id IS NOT NULL AND account_id IN ${HIDDEN_ACCOUNTS}`, v)) {
    transactions.add(r.id);
  }

  const cards = ids(db, `SELECT id FROM cards WHERE account_id IN ${HIDDEN_ACCOUNTS}`, v);
  const schedules = ids(db,
    `SELECT s.id FROM schedules s
      WHERE s.account_id IN ${HIDDEN_ACCOUNTS}
         OR s.category_id ${inCategories}
         OR EXISTS (SELECT 1 FROM schedule_splits x
                     WHERE x.schedule_id = s.id AND x.category_id ${inCategories})`,
    v, ...hiddenCategory, ...hiddenCategory);
  const goals = ids(db,
    `SELECT g.id FROM goals g
      WHERE g.budget_id IN ${HIDDEN_BUDGETS}
         OR EXISTS (SELECT 1 FROM goal_categories gc
                     WHERE gc.goal_id = g.id AND gc.category_id ${inCategories})`,
    v, ...hiddenCategory);
  const holdings = ids(db, `SELECT id FROM holdings WHERE account_id IN ${HIDDEN_ACCOUNTS}`, v);
  const lots = ids(db,
    `SELECT l.id FROM lots l JOIN holdings h ON h.id = l.holding_id
      WHERE h.account_id IN ${HIDDEN_ACCOUNTS}`, v);
  // RSU-1 · An employer's share named only on a private grant is as private
  // as a holding of it: its name says where somebody works.
  const instruments = ids(db,
    `SELECT i.id FROM instruments i
      WHERE (EXISTS (SELECT 1 FROM holdings h WHERE h.instrument_id = i.id)
             OR EXISTS (SELECT 1 FROM equity_grants g WHERE g.instrument_id = i.id))
        AND NOT EXISTS (SELECT 1 FROM holdings h WHERE h.instrument_id = i.id
                         AND h.account_id NOT IN ${HIDDEN_ACCOUNTS})
        AND NOT EXISTS (SELECT 1 FROM equity_grants g WHERE g.instrument_id = i.id
                         AND g.account_id NOT IN ${HIDDEN_ACCOUNTS})`, v, v);
  const loans = ids(db, `SELECT id FROM loans WHERE account_id IN ${HIDDEN_ACCOUNTS}`, v);
  const familyLoans = ids(db,
    `SELECT id FROM family_loans WHERE account_id IN ${HIDDEN_ACCOUNTS}`, v);
  /*
   * A policy carries its own holder and flag, as an account does, rather than
   * hanging off one. One paid from an envelope the viewer cannot see is hidden
   * too, though the domain does not let a shared policy name a private envelope.
   */
  const policies = ids(db,
    `SELECT id FROM insurance_policies
      WHERE NOT (visibility = 'household' OR holder_member_id IS ?)
         OR (category_id IS NOT NULL AND category_id ${inCategories})`,
    v, ...hiddenCategory);

  const ledgers = ids(db,
    `SELECT id FROM chits WHERE NOT (visibility = 'household' OR holder_member_id IS ?)
     UNION ALL
     SELECT id FROM helpers WHERE NOT (visibility = 'household' OR holder_member_id IS ?)
     UNION ALL
     SELECT id FROM gifts WHERE NOT (visibility = 'household' OR holder_member_id IS ?)
     UNION ALL
     SELECT id FROM jewellery WHERE account_id IN ${HIDDEN_ACCOUNTS}`,
    v, v, v, v);

  const all = [budgets, accounts, groups, categories, transactions, cards, schedules,
    goals, holdings, lots, instruments, loans, familyLoans, policies, ledgers];
  const hides = (id: string | null | undefined): boolean =>
    typeof id === "string" && all.some((set) => set.has(id));
  const mentionsHidden = (value: unknown): boolean => {
    if (typeof value === "string") return hides(value);
    if (ArrayBuffer.isView(value)) return false; // an attachment's bytes
    if (Array.isArray(value)) return value.some(mentionsHidden);
    if (value && typeof value === "object") return Object.values(value).some(mentionsHidden);
    return false;
  };

  return {
    viewerMemberId, budgets, accounts, groups, categories, transactions, cards,
    schedules, goals, holdings, lots, instruments, loans, familyLoans, policies, ledgers, hides,
    mentionsHidden,
  };
}

/**
 * PRIV-64 (weekly 16-12) · Full members, not view-only ones. "The only member"
 * decides whose a thing with no holder named is (a deposit, a policy, a demat,
 * a loan). A view-only member counted, so inviting a parent to look at net
 * worth made everything recorded alone the household's, jointly, and took its
 * interest, premiums and gains out of the one full member's tax estimate.
 */
export function fullMemberCount(db: DB): number {
  return queryOne<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM members WHERE removed_at IS NULL AND role = 'member'`,
  )?.n ?? 0;
}
