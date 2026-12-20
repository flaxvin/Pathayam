/**
 * F2 · Accounts, and R6's payment categories.
 *
 * Every mutation here appends an event (N20) and is wrapped in a transaction,
 * so a half-created Credit account without its payment category is not a state
 * the database can reach.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import {
  nowIST, todayIST, formatDate, resolveDayOfMonth, monthOf, addMonths, ordinal, isIsoDate,
  type IsoDate, type CycleChange,
} from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { householdBudgetId } from "./budgets.ts";
import { budgetCurrency, rateOn } from "./fx.ts";
import { convertMinor, formatIn, isCurrency } from "../core/currency.ts";
import { hiddenAccountSql } from "./member-scope.ts";
import { prepareClaim, prepareTransferClaim } from "./commitments.ts";
import { undoHandbookDetails } from "./handbook-fields.ts";

export type AccountKind = "budget" | "credit" | "tracking";

/** F2.2–F2.4. The subtype is what the UI shows; the kind is what the engine uses. */
/**
 * Which kinds a subtype may be, derived from ACCOUNT_SUBTYPES rather than
 * written out again so the two cannot disagree.
 *
 * Usually one — a credit card is a credit account and nothing else. Savings and
 * current are the exception, and the exception is the point: whether you budget
 * from an account is a decision, not a fact about what sort it is.
 *
 * The form used to ask for the kind and the type as two unconnected questions,
 * offering every type of every kind in one flat list. "Budget" plus "credit
 * card" was one click away, and produced a 500 with no message — which reads as
 * the save hanging. Now the option carries the pair, so an impossible
 * combination cannot be chosen.
 */
export function kindsForSubtype(subtype: string): AccountKind[] {
  return (Object.entries(ACCOUNT_SUBTYPES) as [AccountKind, string[]][])
    .filter(([, subtypes]) => subtypes.includes(subtype))
    .map(([kind]) => kind);
}

export const ACCOUNT_SUBTYPES: Record<AccountKind, string[]> = {
  budget: ["savings", "current", "cash", "wallet"],
  credit: ["credit-card", "charge-card"],
  // `10` §3.5 · F2.10 adds family-loan: money lent to or borrowed from a
  // person. Tracking, so FW1 keeps it out of the budget, but distinct from
  // "asset"/"liability" because its balance is derived rather than typed.
  /*
   * Savings and current appear here as well as under `budget`, because whether
   * you budget from an account is a decision about the account, not a fact
   * about what sort it is. A salary account you assign every rupee of and a
   * parent's account you only keep an eye on are both savings accounts.
   */
  tracking: [
    "savings", "current",
    "loan", "emi", "fixed-deposit", "recurring-deposit", "asset", "liability",
    "family-loan",
  ],
};

/**
 * Subtypes whose value this app derives rather than counts from transactions.
 *
 * A demat account is worth the market value of its holdings; a loan or an EMI
 * is worth what its amortisation schedule says; a family loan is worth the
 * transfers behind it; and the hand-valued kinds are worth their latest dated
 * valuation. In every one of those, a plain transaction recorded against the
 * account is stored and then reflected in none of them — the app accepts the
 * entry, says nothing, and shows a figure without it.
 *
 * Deliberately *not* every tracking account. Most are worth exactly their
 * balance, and posting to them is how you say what happened: a fixed deposit
 * crediting interest, a savings account somebody watches without budgeting
 * from it. Those are ordinary, and treating them as derived would take away the
 * only way to record what they do.
 */
export const DERIVED_VALUE_SUBTYPES = new Set([
  "investment", "loan", "emi", "family-loan",
  "retirement", "physical", "commodity",
]);

/**
 * Subtypes where stating a value by hand is the way you say what it is worth.
 *
 * Deliberately excludes fixed and recurring deposits. Those are worth their
 * balance, and interest credited to them is a transaction — which is the whole
 * reason they are tracking accounts. Offering "revalue" on one invites the
 * single mistake that breaks them: a stated figure overrides the balance (B56),
 * so from that moment the interest stops counting and the deposit quietly
 * freezes at whatever was typed.
 *
 * "Other asset" and "other liability" are excluded for the same reason: they
 * are tracking accounts, and a tracking account's balance is what it is worth.
 * An amount owed to a cousin is an opening balance or a transaction, not a
 * figure retyped each month — which also means paying some of it back moves it,
 * instead of leaving a stated number that silently goes stale.
 *
 * What is left is what genuinely has no balance to count: property, gold, a
 * pension pot. Those are valued by hand because there is nothing else to do.
 */
export const REVALUABLE_SUBTYPES = new Set([
  "retirement", "physical", "commodity",
]);

/**
 * B56 · Subtypes that carry a companion record and so must be created through
 * their own screen, never the generic "Add an account" form.
 *
 * A family-loan needs a `family_loans` row (created by `/family/new`) and a loan
 * needs a `loans` row with its amortisation (created by `/loans/new`). Making a
 * bare account of either subtype through the accounts form produced an orphan —
 * a tracking balance that never appeared on the Lending or Loans page, because
 * those pages read the companion table, not the account subtype.
 */
export const MANAGED_SUBTYPES: Record<string, { where: string; label: string }> = {
  "family-loan": { where: "/family", label: "the Lending page" },
  loan: { where: "/loans", label: "the Loans page" },
  emi: { where: "/loans", label: "the Loans page" },
};

/**
 * B56 · Tracking subtypes that are a plain balance and belong to no companion
 * table — a fixed deposit, a manually-tracked "other asset" or "other
 * liability". Net worth counts these by their balance (positive an asset,
 * negative a liability); without this list they were created but appeared in no
 * total, the same orphaning the managed subtypes suffered on their own pages.
 * (Market-valued assets go through Portfolio instead, under ASSET_SUBTYPES.)
 */
export const SIMPLE_TRACKING_SUBTYPES = [
  "asset", "liability", "fixed-deposit", "recurring-deposit",
  // A savings or current account kept only to watch is a plain balance too.
  // Left off this list, it was in no total: not net worth, not the
  // allocation, and it could be closed with money still in it.
  "savings", "current",
] as const;

/** A tracking account whose worth is its ledger balance: a plain one, or a family loan. */
function ledgerValuedTracking(subtype: string): boolean {
  return (SIMPLE_TRACKING_SUBTYPES as readonly string[]).includes(subtype) || subtype === "family-loan";
}

export const SUBTYPE_LABELS: Record<string, string> = {
  savings: "Savings account",
  current: "Current account",
  cash: "Cash in hand",
  wallet: "Prepaid / UPI wallet",
  "credit-card": "Credit card",
  "charge-card": "Charge card",
  loan: "Loan",
  emi: "EMI",
  "fixed-deposit": "Fixed deposit",
  "recurring-deposit": "Recurring deposit",
  "family-loan": "Lent to or borrowed from family",
  asset: "Other asset",
  liability: "Other liability",
};

export interface Account {
  id: string;
  name: string;
  nickname: string | null;
  kind: AccountKind;
  subtype: string;
  institution: string | null;
  last4: string | null;
  currency: string;
  opening_balance: Paise;
  opening_date: IsoDate;
  statement_day: number | null;
  due_day: number | null;
  credit_limit: Paise | null;
  sort: number;
  closed_at: string | null;
  /** H2 · Whose account this is. Null means the household's, jointly. */
  holder_member_id: string | null;
  /** H2.2 · `private` is visible only to its holder. */
  visibility: "household" | "private";
  /** 15 · Which budget's money this is. Null for a Tracking account (FW1). */
  budget_id: string | null;
  /**
   * FX · Set only on a foreign account (its currency is not its budget's):
   * the opening balance as the bank shows it, and the rate that made
   * `opening_balance` (the budget's figure) from it.
   */
  opening_balance_native?: Paise | null;
  opening_fx_rate?: number | null;
  /** FAMILY-1 · Who is nominated, where the papers are, whom to call (src/domain/handbook.ts). */
  nominee?: string | null;
  papers_kept?: string | null;
  contact?: string | null;
}

export interface CreateAccountInput {
  name: string;
  kind: AccountKind;
  subtype: string;
  nickname?: string | null;
  institution?: string | null;
  last4?: string | null;
  /**
   * F2.5: for a Budget account this arrives in RTA as income. F2.6: for a
   * Credit account, pass the current outstanding as a negative figure.
   */
  openingBalance?: Paise;
  openingDate?: IsoDate;
  statementDay?: number | null;
  dueDay?: number | null;
  creditLimit?: Paise | null;
  /** H2 · Whose account this is. Omitted means the household's, jointly. */
  holderMemberId?: string | null;
  /**
   * H2.2a · Private needs the account to sit outside the household budget: a
   * Tracking account (which funds nothing) or one in a personal budget.
   */
  visibility?: "household" | "private";
  /**
   * 15 · Whose money this account holds. Defaults to the household budget, so
   * an account created without thinking about it behaves as it always has.
   * Ignored for Tracking accounts, which belong to no budget (FW1).
   */
  budgetId?: string;
  /**
   * FX · The account's own currency. Defaults to its budget's. With a different
   * one the opening balance is in this currency and is converted at
   * `openingFxRate`, else at the stored rate for the opening date.
   */
  currency?: string;
  openingFxRate?: number | null;
}

/**
 * H2.2 · Private means private *to somebody*.
 *
 * With no holder there is no somebody, and the filters agree: `holder_member_id IS
 * ?` matches no member, so a private account with no holder is invisible to
 * every single person — including whoever set it, which makes it unfixable
 * through the app, because undoing it would require seeing it.
 *
 * It reached that state through a form where the two controls sit side by side
 * and neither mentions the other. Refusing the combination is the only honest
 * answer: the alternative is a thing the household owns and nobody can find.
 */
function refusePrivateWithNoHolder(visibility: string | null | undefined, holder: string | null | undefined): void {
  if (visibility === "private" && !holder) {
    throw new Refusal(
      "Private to whom? Nothing is marked as belonging to one person, and a " +
      "private thing with no owner would be hidden from everybody — including " +
      "you. Say whose it is, or leave it shared with the household.",
    );
  }
}

/**
 * A statement or due day is a day of the month: a whole number from 1 to 31.
 * Days past a short month's end fall on its last day wherever they are read.
 * Anything else — 45, −3, 2.5 — was stored as typed.
 */
function refuseImpossibleDay(label: string, day: number | null | undefined): void {
  if (day === null || day === undefined) return;
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    throw new Refusal(`The ${label} is a day of the month, from 1 to 31.`);
  }
}

export function createAccount(db: DB, actor: Actor, input: CreateAccountInput): Account {
  if (!ACCOUNT_SUBTYPES[input.kind]?.includes(input.subtype)) {
    throw new Refusal(
      `A ${SUBTYPE_LABELS[input.subtype] ?? input.subtype} cannot be a ${input.kind} account. ` +
      (kindsForSubtype(input.subtype).length > 0
        ? `It can be: ${kindsForSubtype(input.subtype).join(" or ")}.`
        : "This app has no such account type."),
    );
  }
  /*
   * H2.2 · Only a Tracking account may be private, and the reason is arithmetic.
   * Ready to Assign is a sum over every Budget account, so hiding one while
   * showing the total publishes it anyway — subtract the visible balances from
   * Ready to Assign plus what is assigned and the hidden figure falls out.
   * Tracking accounts fund nothing (FW1), so they can be hidden honestly.
   */
  refusePrivateWithNoHolder(input.visibility, input.holderMemberId);
  refuseImpossibleDay("statement day", input.statementDay);
  refuseImpossibleDay("due day", input.dueDay);
  if (input.visibility === "private" && input.kind !== "tracking") {
    // H2.2a · Allowed once the account sits in somebody's own budget, because
    // the household's Ready to Assign no longer sums it.
    const budget = input.budgetId ?? householdBudgetId(db);
    if (budget === householdBudgetId(db)) {
      throw new Refusal(
        "An account in the household budget cannot be private — its balance is " +
        "part of the household's Ready to Assign, so hiding it would not hide " +
        "the amount. Move it to your own budget first.",
      );
    }
  }
  if (input.kind === "credit" && (input.openingBalance ?? 0) > 0) {
    throw new Refusal(
      "A credit account's opening balance is what you owe, so it must be zero or negative.",
    );
  }

  return transact(db, () => {
    const id = newId();
    const openingDate = input.openingDate ?? todayIST();
    const budgetId = input.kind === "tracking" ? null : (input.budgetId ?? householdBudgetId(db));
    const ledger = budgetId ? budgetCurrency(db, budgetId) : (input.currency ?? "INR");
    const currency = input.currency ?? ledger;
    if (!isCurrency(currency)) throw new Refusal("Pick a currency from the list.");
    /*
     * FX · A foreign account's opening balance arrives in Ready to Assign like
     * any other (F2.5), so it is converted once, here, at the rate for its
     * date, and both figures are kept.
     */
    let opening = input.openingBalance ?? 0;
    let openingNative: number | null = null;
    let openingRate: number | null = null;
    if (currency !== ledger) {
      openingNative = opening;
      openingRate = input.openingFxRate ?? rateOn(db, currency, ledger, openingDate)?.rate ?? null;
      if (opening !== 0 && openingRate === null) {
        throw new Refusal(
          `There is no ${currency} to ${ledger} rate stored for ${formatDate(openingDate)}. Type the rate ` +
          "the opening balance was worth, and it will be kept with it.",
        );
      }
      opening = openingRate === null ? 0 : convertMinor(opening, currency, ledger, openingRate);
    }
    const sort =
      (queryOne<{ n: number }>(db, `SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM accounts`)?.n) ?? 1;

    execute(
      db,
      `INSERT INTO accounts
         (id,name,nickname,kind,subtype,institution,last4,currency,opening_balance,
          opening_date,statement_day,due_day,credit_limit,sort,created_at,created_by,
          holder_member_id,visibility,budget_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      input.name,
      input.nickname ?? null,
      input.kind,
      input.subtype,
      input.institution ?? null,
      input.last4 ?? null,
      currency,
      opening,
      openingDate,
      input.statementDay ?? null,
      input.dueDay ?? null,
      input.creditLimit ?? null,
      sort,
      nowIST(),
      actor.memberId,
      input.holderMemberId ?? null,
      input.visibility ?? "household",
      budgetId,
    );
    if (openingNative !== null || openingRate !== null) {
      execute(
        db, `UPDATE accounts SET opening_balance_native = ?, opening_fx_rate = ? WHERE id = ?`,
        openingNative, openingRate, id,
      );
    }

    if (input.kind === "credit") {
      // R6: the payment category is created with the account and cannot be
      // deleted while it exists. It starts at ₹0 even when there is opening
      // debt — the gap is a debt figure, never a budgeting error.
      createPaymentCategory(db, actor, id, input.name);
      // R6.c: every card transaction records which card. A Credit account
      // always has at least its primary card so that is never null.
      createCard(db, actor, {
        accountId: id,
        label: input.name,
        last4: input.last4 ?? null,
        isPrimary: true,
        holderMemberId: actor.memberId,
      });
    }

    const account = getAccount(db, id)!;
    appendEvent(db, actor, {
      entity: "account",
      entityId: id,
      action: "create",
      after: account,
      summary: `Added ${input.name} with an opening balance of ${formatIn(input.openingBalance ?? 0, currency)}`,
    });
    return account;
  });
}

export function getAccount(db: DB, id: string): Account | null {
  return queryOne<Account>(db, `SELECT * FROM accounts WHERE id = ?`, id);
}

export interface AccountListOptions {
  includeClosed?: boolean;
  /**
   * H2.2 · Who is looking. Supplied, private accounts held by anybody else are
   * left out. Omitted, everything is returned — which is what the engine, the
   * backup and the export want, and what no screen should.
   *
   * Under "view as" this must be the *authenticated* member rather than the one
   * being viewed as, so impersonating somebody does not become a way to read
   * what they marked private.
   */
  viewerMemberId?: string | null;
}

export function listAccounts(db: DB, opts: AccountListOptions = {}): Account[] {
  const where: string[] = [];
  const params: (string | null)[] = [];
  if (!opts.includeClosed) where.push("closed_at IS NULL");
  if (opts.viewerMemberId !== undefined) {
    where.push("(visibility = 'household' OR holder_member_id IS ?)");
    params.push(opts.viewerMemberId ?? null);
  }
  return queryAll<Account>(
    db,
    `SELECT * FROM accounts ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY CASE kind WHEN 'budget' THEN 0 WHEN 'credit' THEN 1 ELSE 2 END, sort, name`,
    ...params,
  );
}

/**
 * H2.3 · Whose figures to count.
 *
 *   household — everything this viewer may see: shared, plus their own private
 *   mine      — only what this member holds
 *   joint     — only what nobody holds, which is the household's proper
 *
 * "household" is deliberately not "everything". Another member's private
 * account is excluded from it, because a total that included it would publish
 * it by subtraction to somebody who can see every other line.
 */
export type HolderScope = "household" | "mine" | "joint";

/** H2.2/H2.3 · The account ids a viewer must not be shown under a scope. */
export function hiddenAccountIds(
  db: DB, viewerMemberId: string | null, scope: HolderScope = "household",
): Set<string> {
  const clauses = ["(visibility = 'private' AND holder_member_id IS NOT ?)"];
  const params: (string | null)[] = [viewerMemberId];
  if (scope === "mine") {
    clauses.push("holder_member_id IS NOT ?");
    params.push(viewerMemberId);
  } else if (scope === "joint") {
    clauses.push("holder_member_id IS NOT NULL");
  }
  const rows = queryAll<{ id: string }>(
    db, `SELECT id FROM accounts WHERE ${clauses.join(" OR ")}`, ...params,
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * D6 · A sealed month decided, when it was built, which of this account's
 * transfers were internal to a budget — and that depends on which budget the
 * account was in. The rollup's invalidation trigger fires on kind and opening
 * balance, not on budget_id, so moving Bank2 (₹400 in from the household Bank
 * in 2025-02) into Ravi's budget left the sealed months saying "internal":
 * live, Ravi's Ready to Assign was ₹50,400; through the rollup ₹50,000, residual
 * +₹400 in every month from 2025-02.
 *
 * Every month the account moved money in is dropped and rebuilt — both legs of
 * a transfer share a date, so that covers the partner's side too. The trigger
 * should watch budget_id as well (the report carries that migration); this does
 * not depend on it.
 */
function dropRollupsFor(db: DB, accountId: string): void {
  const months = `SELECT DISTINCT substr(date, 1, 7) FROM transactions WHERE account_id = ?`;
  execute(db, `DELETE FROM month_rollups WHERE month IN (${months})`, accountId);
  execute(db, `DELETE FROM month_rollup_state WHERE month IN (${months})`, accountId);
}

export function updateAccount(
  db: DB,
  actor: Actor,
  id: string,
  patch: Partial<Pick<Account, "name" | "nickname" | "institution" | "last4" | "statement_day" | "due_day" | "credit_limit" | "sort" | "holder_member_id" | "visibility" | "budget_id">>,
): Account {
  return transact(db, () => {
    const before = getAccount(db, id);
    if (!before) throw new Refusal("That account does not exist.");

    /*
     * Both halves of the move have to be checked, not just the one being set.
     * Marking an account private and moving a private account into the
     * household budget are the same mistake arriving from opposite directions,
     * and the CHECK behind this catches it either way — but with a message
     * about a constraint rather than about money.
     */
    const nextVisibility = patch.visibility ?? before.visibility;
    const nextHolder =
      patch.holder_member_id !== undefined ? patch.holder_member_id : before.holder_member_id;
    refusePrivateWithNoHolder(nextVisibility, nextHolder);
    refuseImpossibleDay("statement day", patch.statement_day);
    refuseImpossibleDay("due day", patch.due_day);
    /*
     * An account that funds a budget always belongs to one. A NULL here took
     * the account out of every budget's sums at once, so its balance left the
     * household's Ready to Assign with nothing on any register to explain it.
     */
    if (patch.budget_id === null && before.kind !== "tracking") {
      throw new Refusal(
        "Say which budget this account funds — every account you budget from belongs to one.",
      );
    }
    const nextBudget = patch.budget_id ?? before.budget_id ?? householdBudgetId(db);
    /*
     * FX · An account's figures are kept in its budget's currency, so it moves
     * only to a budget that keeps the same one. Converting its history at
     * today's rate would rewrite every month it ever funded.
     */
    if (
      before.kind !== "tracking" && patch.budget_id && patch.budget_id !== before.budget_id &&
      budgetCurrency(db, patch.budget_id) !== budgetCurrency(db, before.budget_id)
    ) {
      throw new Refusal(
        `That budget is in ${budgetCurrency(db, patch.budget_id)} and this account's figures are ` +
        `kept in ${budgetCurrency(db, before.budget_id)}. An account moves only between budgets ` +
        "in the same currency. Open a new account there and transfer the money across.",
      );
    }
    if (nextVisibility === "private" && before.kind !== "tracking") {
      const budget = nextBudget;
      if (budget === householdBudgetId(db)) {
        throw new Refusal(
          "An account in the household budget cannot be private — its balance is " +
          "part of the household's Ready to Assign, so hiding it would not hide " +
          "the amount. Move it to your own budget first.",
        );
      }
    }

    /*
     * A key present but undefined means "not mentioned", not "set to null".
     *
     * Object.keys kept those keys, and `patch[f] ?? null` then wrote NULL into
     * whatever they named — which a form that offers a field conditionally hits
     * every time the field is absent. Clearing a nullable column still works:
     * that is passing null, which is mentioning it.
     */
    const fields = (Object.keys(patch) as (keyof typeof patch)[])
      .filter((f) => patch[f] !== undefined);
    if (fields.length > 0) {
      execute(
        db,
        `UPDATE accounts SET ${fields.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`,
        ...fields.map((f) => (patch[f] ?? null) as never),
        id,
      );
    }

    const after = getAccount(db, id)!;

    /*
     * 15 §3A.4 · A move re-files history without touching a transaction.
     *
     * Every one of this account's past filings to another budget's envelope
     * becomes a cross-budget one the moment the move commits, and each needs an
     * envelope to carry its claim. Without them the money is unattributable and
     * the identity fails by it — which is exactly what happened the first time an
     * account with five years of history was moved.
     */
    if (patch.budget_id !== undefined && after.budget_id !== before.budget_id) {
      for (const row of queryAll<{ budget_id: string }>(
        db,
        `SELECT DISTINCT c.budget_id AS budget_id
           FROM transactions t
           LEFT JOIN transaction_splits s ON s.transaction_id = t.id
           JOIN categories c ON c.id = COALESCE(s.category_id, t.category_id)
          WHERE t.account_id = ? AND t.deleted_at IS NULL
            AND c.budget_id IS NOT NULL AND c.budget_id <> ?`,
        id, after.budget_id ?? "",
      )) {
        prepareClaim(db, actor, id, after.budget_id, row.budget_id);
      }

      // D5 · The same for a transfer that now touches another budget's card:
      // its claim needs the envelope too, or the move is refused.
      for (const partner of queryAll<{ account_id: string }>(
        db,
        `SELECT DISTINCT other.account_id FROM transactions t
           JOIN transactions other
             ON other.transfer_pair_id = t.transfer_pair_id AND other.id <> t.id
          WHERE t.account_id = ? AND t.deleted_at IS NULL AND other.deleted_at IS NULL`,
        id,
      )) {
        const other = getAccount(db, partner.account_id);
        if (other) prepareTransferClaim(db, actor, after, other);
      }

      dropRollupsFor(db, id);
    }

    appendEvent(db, actor, {
      entity: "account",
      entityId: id,
      action: "update",
      before,
      after,
      summary: `Edited ${after.name}`,
    });
    return after;
  });
}

/** F2.7: closeable without deletion. History and balances are retained. */
/**
 * An account closes only at nil (see closeAccount). DEBUG-ENGINE-13 · Undo
 * closes one too — undoing a reopen, or an edit made while it was closed — and
 * is held to the same rule.
 */
function refuseUnlessNil(db: DB, account: Account): void {
  if (account.kind !== "tracking" || ledgerValuedTracking(account.subtype)) {
    const balance = account.opening_balance + (queryOne<{ total: number }>(
      db,
      `SELECT COALESCE(SUM(amount), 0) AS total FROM transactions
        WHERE account_id = ? AND deleted_at IS NULL`,
      account.id,
    )?.total ?? 0);
    /*
     * FX · A foreign account can reach nil in its own currency and still carry
     * a budget figure: the money left at a different rate from the one it came
     * in at. That remainder is an exchange-rate gain or loss, and Revalue puts
     * it where it belongs before the account can close.
     */
    const native = account.opening_balance_native !== null && account.opening_balance_native !== undefined
      || queryOne(db, `SELECT 1 FROM transactions WHERE account_id = ? AND native_amount IS NOT NULL LIMIT 1`, account.id)
      ? (account.opening_balance_native ?? account.opening_balance) + (queryOne<{ total: number }>(
        db,
        `SELECT COALESCE(SUM(COALESCE(native_amount, amount)), 0) AS total FROM transactions
          WHERE account_id = ? AND deleted_at IS NULL`,
        account.id,
      )?.total ?? 0)
      : null;
    if (native !== null && native !== 0) {
      throw new Refusal(
        `${account.name} still holds ${formatIn(native, account.currency)}. Move it to another ` +
        "account first — then close this one.",
      );
    }
    if (native === 0 && balance !== 0) {
      throw new Refusal(
        `${account.name} is at nil in ${account.currency}, but its budget figure is still ` +
        `${formatIn(balance, budgetCurrency(db, account.budget_id))}: the exchange-rate difference on ` +
        "the money that passed through it. Revalue it at today's rate first, then close it.",
      );
    }
    if (balance !== 0) {
      throw new Refusal(
        balance > 0
          ? `${account.name} still holds ${formatPaise(balance as Paise)}. Move it to another ` +
            `account first, so it is not lost from net worth — then close this one.`
          : `${account.name} still owes ${formatPaise(-balance as Paise)}. Pay it off first, ` +
            `so the debt is not lost from net worth — then close this one.`,
      );
    }
  }
}

export function closeAccount(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = getAccount(db, id);
    if (!before) throw new Refusal("That account does not exist.");
    /*
     * Net worth counts open accounts only, while the budget counts them all,
     * so closing one with money in it took that money off the statement and
     * left it in Ready to Assign: ₹50,000 in the bank and ₹20,000 on the card
     * was a net worth of ₹30,000, and ₹0 once both were closed. A balance
     * kept in the ledger — cash, a card, a family loan, a plain tracking
     * account — has to reach nil first, as a family loan's own close already
     * insists (WEALTH-30). Accounts valued otherwise (holdings, loans,
     * hand-valued assets) have their own ways out.
     */
    refuseUnlessNil(db, before);
    execute(db, `UPDATE accounts SET closed_at = ? WHERE id = ?`, nowIST(), id);
    appendEvent(db, actor, {
      entity: "account",
      entityId: id,
      action: "close",
      before,
      after: getAccount(db, id),
      summary: `Closed ${before.name}`,
    });
  });
}

export function reopenAccount(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = getAccount(db, id);
    if (!before) throw new Refusal("That account does not exist.");
    execute(db, `UPDATE accounts SET closed_at = NULL WHERE id = ?`, id);
    appendEvent(db, actor, {
      entity: "account",
      entityId: id,
      action: "reopen",
      before,
      after: getAccount(db, id),
      summary: `Reopened ${before.name}`,
    });
  });
}

// ---------------------------------------------------------------------------
// Cards — R6.a to R6.g
// ---------------------------------------------------------------------------

export interface Card {
  id: string;
  account_id: string;
  label: string;
  last4: string | null;
  is_primary: number;
  holder_member_id: string | null;
  spend_cap_note: string | null;
  closed_at: string | null;
}

export interface CreateCardInput {
  accountId: string;
  label: string;
  last4?: string | null;
  isPrimary?: boolean;
  holderMemberId?: string | null;
  spendCapNote?: string | null;
}

/**
 * Add a card to a Credit account. An **add-on** is just a non-primary card
 * here: R6.a says an add-on is a sub-card, never a Credit account of its own,
 * so it shares the limit, the statement, the due date and the one payment
 * category (R6.b) without any of that needing special handling.
 */
export function createCard(db: DB, actor: Actor, input: CreateCardInput): Card {
  return transact(db, () => {
    const account = getAccount(db, input.accountId);
    if (!account) throw new Refusal("That account does not exist.");
    if (account.kind !== "credit") {
      throw new Refusal("Cards belong to credit accounts only.");
    }

    const id = newId();
    execute(
      db,
      `INSERT INTO cards (id,account_id,label,last4,is_primary,holder_member_id,spend_cap_note,created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      id,
      input.accountId,
      input.label,
      input.last4 ?? null,
      input.isPrimary ? 1 : 0,
      input.holderMemberId ?? null,
      input.spendCapNote ?? null,
      nowIST(),
    );

    const card = queryOne<Card>(db, `SELECT * FROM cards WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "card",
      entityId: id,
      action: "create",
      after: card,
      summary: input.isPrimary
        ? `Added the primary card on ${account.name}`
        : `Added an add-on card "${input.label}" on ${account.name}`,
    });
    return card;
  });
}

export function listCards(db: DB, accountId: string, opts: { includeClosed?: boolean } = {}): Card[] {
  return queryAll<Card>(
    db,
    `SELECT * FROM cards WHERE account_id = ? ${opts.includeClosed ? "" : "AND closed_at IS NULL"}
      ORDER BY is_primary DESC, label`,
    accountId,
  );
}

/** R6.e: an alert naming an add-on's last four resolves to that card. */
/** F2.9 · Resolve an account by the last-four an alert or statement names. */
export function findAccountByLast4(db: DB, last4: string): Account | null {
  return queryOne<Account>(
    db,
    `SELECT * FROM accounts WHERE last4 = ? AND closed_at IS NULL ORDER BY created_at LIMIT 1`,
    last4,
  );
}

export function findCardByLast4(db: DB, last4: string): Card | null {
  return queryOne<Card>(
    db,
    `SELECT * FROM cards WHERE last4 = ? AND closed_at IS NULL LIMIT 1`,
    last4,
  );
}

/**
 * The open accounts ending in `last4` that `memberId` may see, and the open
 * cards on them. An alert fetched from one member's mailbox names an account
 * by its last four; the household-wide lookups above took the oldest match,
 * so Ravi's Axis alert for XX0000 landed in Priya's private account that also
 * ends 0000 — his spend in her private ledger, and never in his. A caller
 * that has more than one of these to choose from should not guess.
 */
export function accountsByLast4For(db: DB, last4: string, memberId: string): Account[] {
  const hidden = hiddenAccountSql("a", memberId);
  return queryAll<Account>(
    db,
    `SELECT a.* FROM accounts a
      WHERE a.last4 = ? AND a.closed_at IS NULL AND NOT ${hidden.sql}
      ORDER BY a.created_at`,
    last4, ...hidden.params,
  );
}

/**
 * IMPORT-SND-16 · Accounts whose last four end in these digits (fewer than
 * four, as an alert that masks all but three gives them).
 */
export function accountsByDigitsFor(db: DB, digits: string, memberId: string): Account[] {
  if (!/^\d{1,4}$/.test(digits)) return [];
  const hidden = hiddenAccountSql("a", memberId);
  return queryAll<Account>(
    db,
    `SELECT a.* FROM accounts a
      WHERE a.last4 IS NOT NULL AND substr(a.last4, -?) = ? AND a.closed_at IS NULL AND NOT ${hidden.sql}
      ORDER BY a.created_at`,
    digits.length, digits, ...hidden.params,
  );
}

/**
 * IMPORT-SND-18 · Open accounts whose name, nickname or institution contains
 * these words (a wallet alert names no digits), among what the member may see.
 */
export function accountsNamedFor(db: DB, words: string, memberId: string): Account[] {
  const hidden = hiddenAccountSql("a", memberId);
  const needle = `%${words.toLowerCase().replace(/[%_]/g, "")}%`;
  return queryAll<Account>(
    db,
    `SELECT a.* FROM accounts a
      WHERE a.closed_at IS NULL AND NOT ${hidden.sql}
        AND (lower(a.name) LIKE ? OR lower(coalesce(a.nickname, '')) LIKE ? OR lower(coalesce(a.institution, '')) LIKE ?)
      ORDER BY a.created_at`,
    ...hidden.params, needle, needle, needle,
  );
}

export function cardsByLast4For(db: DB, last4: string, memberId: string): (Card & { account_holder: string | null })[] {
  const hidden = hiddenAccountSql("a", memberId);
  return queryAll<Card & { account_holder: string | null }>(
    db,
    `SELECT c.*, a.holder_member_id AS account_holder
       FROM cards c JOIN accounts a ON a.id = c.account_id
      WHERE c.last4 = ? AND c.closed_at IS NULL AND a.closed_at IS NULL AND NOT ${hidden.sql}
      ORDER BY c.created_at`,
    last4, ...hidden.params,
  );
}

/** R6.f: closing an add-on leaves the account and its payment category alone. */
export function closeCard(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = queryOne<Card>(db, `SELECT * FROM cards WHERE id = ?`, id);
    if (!before) throw new Missing("That card does not exist.");
    if (before.is_primary) {
      throw new Refusal("Close the account rather than its primary card.");
    }
    execute(db, `UPDATE cards SET closed_at = ? WHERE id = ?`, nowIST(), id);
    appendEvent(db, actor, {
      entity: "card",
      entityId: id,
      action: "close",
      before,
      after: queryOne<Card>(db, `SELECT * FROM cards WHERE id = ?`, id),
      summary: `Closed the add-on card "${before.label}"`,
    });
  });
}

// ---------------------------------------------------------------------------
// Payment categories (R6)
// ---------------------------------------------------------------------------

export const CREDIT_PAYMENTS_GROUP = "Credit Card Payments";

function createPaymentCategory(db: DB, actor: Actor, accountId: string, accountName: string): string {
  /*
   * 15 §3A.5 · The payment envelope goes wherever the card is.
   *
   * One limit, one statement, one payment, and the primary holder is who the
   * bank chases — so the debt and the envelope funding it belong to the same
   * budget as the account, whoever did the spending. A group per budget for the
   * same reason: two budgets with cards need two headings, not one shared one
   * whose envelopes belong to different people.
   */
  const budget = queryOne<{ budget_id: string | null }>(
    db, `SELECT budget_id FROM accounts WHERE id = ?`, accountId,
  )?.budget_id ?? householdBudgetId(db);

  let group = queryOne<{ id: string }>(
    db,
    `SELECT id FROM category_groups WHERE kind = 'credit-payments' AND budget_id = ? LIMIT 1`,
    budget,
  );
  if (!group) {
    const groupId = newId();
    execute(
      db,
      `INSERT INTO category_groups (id,name,kind,sort,created_at,budget_id)
         VALUES (?,?,'credit-payments',?,?,?)`,
      groupId,
      CREDIT_PAYMENTS_GROUP,
      -1, // Sits above ordinary groups on the budget screen.
      nowIST(),
      budget,
    );
    group = { id: groupId };
  }

  const id = newId();
  execute(
    db,
    `INSERT INTO categories (id,group_id,name,sort,payment_account_id,created_at,budget_id)
       VALUES (?,?,?,?,?,?,?)`,
    id,
    group.id,
    accountName,
    0,
    accountId,
    nowIST(),
    budget,
  );

  appendEvent(db, actor, {
    entity: "category",
    entityId: id,
    action: "create",
    summary: `Created the payment category for ${accountName}`,
  });
  return id;
}

export function paymentCategoryFor(db: DB, accountId: string): { id: string; name: string } | null {
  return queryOne<{ id: string; name: string }>(
    db,
    `SELECT id, name FROM categories WHERE payment_account_id = ?`,
    accountId,
  );
}

/**
 * What still points at an account, in words a household would use.
 *
 * Cards and the payment envelope are the account's own and go with it; every
 * other table here records something that happened *to* the account, and an
 * undo that deleted the account under it failed on a foreign key — a 500 on an
 * undo the activity page kept offering. Read from the schema's own foreign keys
 * so a table added later cannot be forgotten.
 */
function accountDependants(db: DB, id: string): string[] {
  const own = new Set(["cards.account_id", "categories.payment_account_id"]);
  const words: Record<string, string> = {
    transactions: "transactions", schedules: "schedules", reconciliations: "reconciliations",
    staged_transactions: "imported rows waiting for review", import_batches: "imports",
    import_profiles: "saved import settings", holdings: "holdings", loans: "a loan",
    loan_disbursements: "a loan disbursement", asset_valuations: "valuations",
    family_loans: "a family loan", card_statements: "card statements", payees: "payees",
    deposit_terms: "deposit terms", card_cycle_changes: "billing-cycle changes",
    nps_accounts: "its NPS details", nps_scheme_balances: "NPS scheme balances",
    equity_grants: "share grants", equity_vests: "share vests",
  };
  const found: string[] = [];
  const tables = queryAll<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type = 'table'`);
  for (const { name } of tables) {
    const fks = queryAll<{ table: string; from: string }>(db, `PRAGMA foreign_key_list(${name})`);
    for (const fk of fks) {
      if (fk.table !== "accounts" || own.has(`${name}.${fk.from}`)) continue;
      const n = queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${name} WHERE ${fk.from} = ?`, id)?.n ?? 0;
      if (n > 0) found.push(words[name] ?? name.replace(/_/g, " "));
    }
  }
  // Money assigned to the card's payment envelope would go with the envelope.
  const assigned = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM assignments a JOIN categories c ON c.id = a.category_id
      WHERE c.payment_account_id = ? AND a.amount <> 0`,
    id,
  )?.n ?? 0;
  if (assigned > 0) found.push("money assigned to its payment envelope");
  return [...new Set(found)];
}

/*
 * The columns an account edit can change — exactly updateAccount's set, plus
 * closed_at for close and reopen. Undo restored eight of them and reported
 * "Restored", while the holder, visibility, budget and sort order — the
 * route's own comment calls moving an account between budgets "one undoable
 * step" — stayed as the edit had left them.
 */
/**
 * FX2 · Why an account's currency can no longer change, or null while it can.
 *
 * Every figure kept for an account in its own currency (a transaction's bank
 * figure, a schedule's amount, a statement, a valuation, a reconciliation's
 * balance) would be read in the new currency afterwards, so the currency is
 * chosen while there are none. Deleted transactions count too: undoing the
 * delete brings their bank figures back. Saved import settings and payees
 * that default to the account hold no money and do not lock it.
 */
export function accountCurrencyLock(db: DB, account: Account): string | null {
  if (account.opening_balance !== 0 || (account.opening_balance_native ?? 0) !== 0) {
    return "it has an opening balance";
  }
  const harmless = new Set(["payees", "imports", "saved import settings"]);
  const held = accountDependants(db, account.id).filter((d) => !harmless.has(d));
  if (held.length > 0) return `it already has ${held.join(", ")}`;
  return null;
}

/**
 * FX2 · Change an empty account's currency, as a budget's can be changed
 * while it is empty. Refused once anything is recorded in it.
 */
export function setAccountCurrency(db: DB, actor: Actor, accountId: string, currency: string): Account {
  if (!isCurrency(currency)) throw new Refusal("Pick a currency from the list.");
  return transact(db, () => {
    const account = getAccount(db, accountId);
    if (!account) throw new Missing("That account does not exist.");
    if (account.currency === currency) return account;
    const lock = accountCurrencyLock(db, account);
    if (lock) {
      throw new Refusal(
        `${account.nickname || account.name}'s currency can't change now: ${lock}. An account's ` +
        "currency is chosen while it is empty, because what it holds is kept in that currency.",
      );
    }
    execute(
      db,
      `UPDATE accounts SET currency = ? WHERE id = ?`,
      currency, accountId,
    );
    // Nothing in it, so no bank figure or rate is left behind.
    if ((account.opening_balance_native ?? null) !== null || (account.opening_fx_rate ?? null) !== null) {
      execute(db, `UPDATE accounts SET opening_balance_native = NULL, opening_fx_rate = NULL WHERE id = ?`, accountId);
    }
    appendEvent(db, actor, {
      entity: "account", entityId: accountId, action: "currency",
      before: { currency: account.currency }, after: { currency },
      summary: `Set ${account.nickname || account.name}'s currency to ${currency}`,
    });
    return getAccount(db, accountId)!;
  });
}

const RESTORABLE_ACCOUNT_COLUMNS = [
  "name", "nickname", "institution", "last4", "statement_day", "due_day",
  "credit_limit", "sort", "holder_member_id", "visibility", "budget_id", "closed_at",
] as const;

registerUndoHandler("account", (db, event) => {
  if (event.action === "handbook") return undoHandbookDetails(db, event);
  const before = event.before as Partial<Account> | undefined;
  const id = event.entityId!;
  if (event.action === "billing-cycle") return undoBillingCycle(db, id, event.after as BillingCycleAfter);
  // FX2 · Undoing a currency change is a currency change, under the same rule.
  if (event.action === "currency" && before?.currency) {
    const current = getAccount(db, id);
    if (!current) throw new Missing("That account no longer exists.");
    const lock = accountCurrencyLock(db, current);
    if (lock && current.currency !== before.currency) {
      throw new Refusal(`The currency can't go back to ${before.currency} now: ${lock}.`);
    }
    execute(db, `UPDATE accounts SET currency = ? WHERE id = ?`, before.currency, id);
    return `Set the currency back to ${before.currency}`;
  }
  if (!before) {
    const dependants = accountDependants(db, id);
    if (dependants.length > 0) {
      throw new Refusal(
        `This account already has ${dependants.join(", ")}, so removing it would ` +
        `leave those pointing at nothing. Close the account instead — its history stays.`,
      );
    }
    execute(db, `DELETE FROM assignments WHERE category_id IN
                   (SELECT id FROM categories WHERE payment_account_id = ?)`, id);
    execute(db, `DELETE FROM targets WHERE category_id IN
                   (SELECT id FROM categories WHERE payment_account_id = ?)`, id);
    execute(db, `DELETE FROM cards WHERE account_id = ?`, id);
    execute(db, `DELETE FROM card_number_digits WHERE account_id = ?`, id);
    // REVIEW-3 · An upload still waiting for its go-ahead into this account.
    execute(db, `DELETE FROM import_previews WHERE account_id = ?`, id);
    execute(db, `DELETE FROM categories WHERE payment_account_id = ?`, id);
    execute(db, `DELETE FROM accounts WHERE id = ?`, id);
    return `Removed the account that was added`;
  }
  /*
   * DEBUG-ENGINE-13 · An edit's undo puts back what the edit changed, and only
   * that. Writing every column back reopened an account closed since, or
   * closed one reopened since, around whatever it held by then.
   */
  const edited = event.action === "update" ? event.after as Partial<Account> | undefined : undefined;
  const present = RESTORABLE_ACCOUNT_COLUMNS.filter((c) =>
    c in before && (!edited || !(c in edited) || (edited as Record<string, unknown>)[c] !== (before as Record<string, unknown>)[c]));
  const current = getAccount(db, id);
  if (current && present.includes("closed_at") && before.closed_at && !current.closed_at) {
    refuseUnlessNil(db, current);
  }
  const movedBack = "budget_id" in before && getAccount(db, id)?.budget_id !== before.budget_id;
  if (present.length > 0) {
    execute(
      db,
      `UPDATE accounts SET ${present.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
      ...present.map((c) => (before as Record<string, unknown>)[c] as string | number | null),
      id,
    );
  }
  // D6 · Undoing a move is a move.
  if (movedBack) dropRollupsFor(db, id);
  return `Restored ${before.name ?? "the account"}`;
});

// ---------------------------------------------------------------------------
// F2.3 · Credit-card statements. A card's cycle is not the calendar month, so
// the statement is entered rather than inferred; funding advice keys off it.
// ---------------------------------------------------------------------------

export interface CardStatement {
  id: string;
  account_id: string;
  statement_date: IsoDate;
  due_date: IsoDate;
  amount: Paise;
  minimum_due: Paise | null;
  created_at: string;
  created_by: string | null;
}

export function recordCardStatement(
  db: DB, actor: Actor,
  input: {
    accountId: string;
    statementDate: IsoDate;
    dueDate: IsoDate;
    amount: Paise;
    minimumDue?: Paise | null;
  },
): CardStatement {
  return transact(db, () => {
    const account = getAccount(db, input.accountId);
    if (!account) throw new Refusal("That account does not exist.");
    if (account.kind !== "credit") {
      throw new Refusal("Only a credit card has a statement.");
    }
    if (input.amount < 0) throw new Refusal("A statement balance is what is owed — zero or more.");
    /*
     * MONEY-CORE-16 · A day/month typo — "due 01-09-2026" on a statement of
     * 15-09-2026 — was recorded as given, and /cards then called the fresh
     * statement 25 days overdue; a minimum of ₹9,000 on a ₹5,000 statement
     * likewise. No card is due before its statement is drawn, or asks for more
     * than it says is owed.
     */
    if (input.dueDate < input.statementDate) {
      throw new Refusal("The due date comes after the statement date. Check the day and month.");
    }
    if (input.minimumDue != null && (input.minimumDue < 0 || input.minimumDue > input.amount)) {
      throw new Refusal("The minimum due is between zero and the statement balance.");
    }

    const id = newId();
    execute(
      db,
      `INSERT INTO card_statements
         (id,account_id,statement_date,due_date,amount,minimum_due,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?)`,
      id, input.accountId, input.statementDate, input.dueDate, input.amount,
      input.minimumDue ?? null, nowIST(), actor.memberId,
    );
    const statement = queryOne<CardStatement>(db, `SELECT * FROM card_statements WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "card-statement", entityId: id, action: "record", after: statement,
      summary:
        `Recorded a ${account.name} statement of ${formatPaise(input.amount)}` +
        `, due ${formatDate(input.dueDate)}`,
    });
    return statement;
  });
}

/*
 * MONEY-CORE-16 · R37 · Every action undoes. Activity said "Changes to
 * card-statement cannot be undone", so a mistyped statement could only be
 * buried under another one. A statement is a note of what the bank said —
 * nothing else points at it — so undoing it removes the row.
 */
registerUndoHandler("card-statement", (db, event) => {
  const statement = queryOne<CardStatement>(
    db, `SELECT * FROM card_statements WHERE id = ?`, event.entityId!,
  );
  if (!statement) return "Nothing to undo.";
  execute(db, `DELETE FROM card_statements WHERE id = ?`, statement.id);
  return `Removed the statement of ${formatPaise(statement.amount)}, due ${statement.due_date}`;
});

/**
 * UI-9 · The next date a card falls due by its stored due day: this month's,
 * or next month's once this month's has passed; a day the month lacks is its
 * last day. Used where no statement is recorded — Cards, the card panel and
 * the cashflow projection — so all three name the same day.
 */
export function nextDueByDay(dueDay: number, today: IsoDate = todayIST()): IsoDate {
  const thisMonth = resolveDayOfMonth(monthOf(today), dueDay, "last-day")!;
  return thisMonth >= today ? thisMonth : resolveDayOfMonth(addMonths(monthOf(today), 1), dueDay, "last-day")!;
}

/** The most recent statement for a card, or null. */
export function lastCardStatement(db: DB, accountId: string): CardStatement | null {
  return queryOne<CardStatement>(
    db,
    `SELECT * FROM card_statements WHERE account_id = ?
      ORDER BY statement_date DESC, created_at DESC LIMIT 1`,
    accountId,
  );
}

/**
 * B127 · What has come off the card since a statement was issued.
 *
 * The Cards screen called a statement overdue on its due date and every day
 * after, for ever, whether or not it had been paid — so a household that paid in
 * full on the due date still read "9 days overdue" a week later. A warning that
 * is wrong when you have done the right thing is worse than no warning: it
 * teaches you to stop reading it, which is exactly when the real one slips past.
 *
 * There is no `paid_at` on a statement and there should not be: the ledger
 * already knows. Anything credited to the card after the statement date counts,
 * because from the card's point of view a payment and a refund both reduce what
 * that statement asked for.
 */
export function creditedSinceStatement(
  db: DB, accountId: string, statementDate: IsoDate,
): Paise {
  /*
   * CARDS-40 · Except a card-EMI conversion credit for a purchase made after the
   * statement. It offsets that purchase, which is on no statement yet, not the
   * bill: ₹12,000 due, ₹5,000 paid, then a ₹60,000 phone bought after the
   * statement and converted read as paying the old bill — "Paid", and the RBI
   * warning about the unpaid ₹7,000 gone, while the bank still wanted it. A
   * converted purchase that was on the statement still counts: the bank takes
   * it off what that statement asked for.
   *
   * MONEY-60 · Strictly after the statement date. The statement date is the last
   * day of its cycle (statementPeriodOf, end inclusive; cycleSplit counts
   * spending after it as the next cycle's), so a payment dated on it is already
   * netted off in the statement's balance. Counting it again understated what
   * was left to pay, and a ₹5,000 payment on the 15th could read a ₹5,000-short
   * statement as Paid and drop the RBI interest-free warning.
   */
  return (queryOne<{ total: number }>(
    db,
    `SELECT COALESCE(SUM(t.amount), 0) AS total FROM transactions t
      WHERE t.account_id = ? AND t.deleted_at IS NULL AND t.amount > 0 AND t.date > ?
        AND NOT EXISTS (
          SELECT 1 FROM loan_disbursements d
            JOIN loans l ON l.id = d.loan_id
            JOIN transactions p ON p.id = l.converted_from_transaction_id
           WHERE d.transaction_id = t.id AND l.loan_type = 'credit-card-emi' AND p.date > ?
        )`,
    accountId, statementDate, statementDate,
  )?.total ?? 0) as Paise;
}

// ---------------------------------------------------------------------------
// CARDS-REG-1 · Changing a card's billing cycle, from a date onward.
//
// RBI (Commercial Banks – Credit Cards and Debit Cards: Issuance and Conduct)
// Directions, 2025, para 29: "cardholders shall be provided option to modify
// the billing cycle of the credit card at least once". Read on rbi.org.in
// (BS_ViewMasDirections.aspx?id=13155, updated as on 01-10-2026) 02-12-2026.
//
// The account edit form's statement day is a correction: it says the day was
// always that, and every cycle on the register is re-read by it. A change is
// different: the bank moved the cycle on a date, and the cycles before it were
// real. So it is kept as a dated row (card_cycle_changes), and the register
// and the cashflow projection read the day that applied on each date.
// ---------------------------------------------------------------------------

export interface CardCycleChange {
  id: string;
  account_id: string;
  effective_from: IsoDate;
  old_day: number;
  new_day: number;
  created_at: string;
  created_by: string | null;
}

interface BillingCycleAfter {
  changeId: string;
  /** The due day before the change, when the change moved it too. */
  dueDayBefore?: number | null;
}

/** Every billing-cycle change on a card, oldest first. */
export function cardCycleChanges(db: DB, accountId: string): CardCycleChange[] {
  return queryAll<CardCycleChange>(
    db,
    `SELECT * FROM card_cycle_changes WHERE account_id = ? ORDER BY effective_from, created_at`,
    accountId,
  );
}

/** The same, in the shape `statementPeriodOf` takes. */
export function cycleChangesFor(db: DB, accountId: string): CycleChange[] {
  return cardCycleChanges(db, accountId).map((c) => ({ from: c.effective_from, oldDay: c.old_day }));
}

export function changeBillingCycle(
  db: DB, actor: Actor,
  input: {
    accountId: string;
    /** The new statement day. */
    statementDay: number;
    /** Statements dated on or after this date fall on the new day. */
    from: IsoDate;
    /** A new due day, when the bank moved that too. Omitted keeps it. */
    dueDay?: number | null;
  },
): CardCycleChange {
  return transact(db, () => {
    const account = getAccount(db, input.accountId);
    if (!account) throw new Missing("That account does not exist.");
    if (account.kind !== "credit") throw new Refusal("Only a credit card has a billing cycle to change.");
    if (account.closed_at) throw new Refusal("This card is closed. Reopen it first to change its billing cycle.");
    refuseImpossibleDay("statement day", input.statementDay);
    refuseImpossibleDay("due day", input.dueDay);
    if (!isIsoDate(input.from)) throw new Refusal("Say from which date the new cycle applies.");
    if (account.statement_day === null) {
      throw new Refusal(
        "This card has no statement day yet, so there is no cycle to change. " +
        "Set its statement day on the account's edit form instead.",
      );
    }
    if (input.statementDay === account.statement_day) {
      throw new Refusal(`The statement day is already the ${ordinal(input.statementDay)}.`);
    }
    // History stays a straight line: a change slotted in before a later one
    // would leave that later one's "old day" wrong.
    const latest = cardCycleChanges(db, account.id).at(-1);
    if (latest && input.from <= latest.effective_from) {
      throw new Refusal(
        `The last change took effect from ${formatDate(latest.effective_from)}. ` +
        "A new one has to start after that; undo the last one first to put it earlier.",
      );
    }

    const id = newId();
    execute(
      db,
      `INSERT INTO card_cycle_changes (id,account_id,effective_from,old_day,new_day,created_at,created_by)
       VALUES (?,?,?,?,?,?,?)`,
      id, account.id, input.from, account.statement_day, input.statementDay, nowIST(), actor.memberId,
    );
    const movesDue = input.dueDay !== undefined && input.dueDay !== null && input.dueDay !== account.due_day;
    execute(
      db, `UPDATE accounts SET statement_day = ?, due_day = ? WHERE id = ?`,
      input.statementDay, movesDue ? input.dueDay! : account.due_day, account.id,
    );
    const after: BillingCycleAfter = movesDue ? { changeId: id, dueDayBefore: account.due_day } : { changeId: id };
    appendEvent(db, actor, {
      entity: "account", entityId: account.id, action: "billing-cycle",
      before: { statement_day: account.statement_day, due_day: account.due_day },
      after,
      summary:
        `Changed ${account.name}'s statement day from the ${ordinal(account.statement_day)} ` +
        `to the ${ordinal(input.statementDay)}, from ${formatDate(input.from)}` +
        (movesDue ? `, and its due day to the ${ordinal(input.dueDay!)}` : ""),
    });
    return queryOne<CardCycleChange>(db, `SELECT * FROM card_cycle_changes WHERE id = ?`, id)!;
  });
}

/** Undo puts the day back, and only the latest change can go: see above. */
function undoBillingCycle(db: DB, accountId: string, after: BillingCycleAfter | undefined): string {
  const change = after?.changeId
    ? queryOne<CardCycleChange>(db, `SELECT * FROM card_cycle_changes WHERE id = ?`, after.changeId)
    : null;
  if (!change) return "Nothing to undo.";
  const latest = cardCycleChanges(db, accountId).at(-1);
  if (latest && latest.id !== change.id) {
    throw new Refusal("A later billing-cycle change was made since. Undo that one first.");
  }
  execute(db, `DELETE FROM card_cycle_changes WHERE id = ?`, change.id);
  execute(db, `UPDATE accounts SET statement_day = ? WHERE id = ?`, change.old_day, accountId);
  if (after && "dueDayBefore" in after) {
    execute(db, `UPDATE accounts SET due_day = ? WHERE id = ?`, after.dueDayBefore ?? null, accountId);
  }
  return `Put the statement day back to the ${ordinal(change.old_day)}`;
}
