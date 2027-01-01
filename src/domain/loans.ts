/**
 * F18 · Loans — the database side of `06`.
 *
 * The amortisation maths lives in `loans/amortisation.ts` and knows nothing
 * about storage. This module records loans, disbursements, rate periods and
 * actual instalments, and asks that module for projections.
 *
 * The invariant that matters most: **F18.g — a loan balance never contributes
 * to Ready to Assign, in any state.** That falls out of the account kind: a
 * loan is a Tracking account, and `to_budget` only ever counts Budget accounts
 * (see docs/dev/01-engine-derivation.md §3). There is no code path that could
 * make a ₹40 lakh liability look like spendable money.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { setTarget, clearTarget, moveMoney, setAssigned, getAssigned } from "./budget.ts";
import { loadEngineInput } from "../engine/repository.ts";
import { computeBudget } from "../engine/engine.ts";
import { nowIST, todayIST, formatDate, formatMonth, monthOf, type IsoDate, type MonthKey } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { createAccount, getAccount, updateAccount } from "./accounts.ts";
import { createTransaction, createTransfer, eraseTransaction, UndoRefused } from "./transactions.ts";
import { familyLoanNetWorth } from "./family-loans.ts";
import { latestValuation } from "./assets.ts";
import {
  buildSchedule, emiFor, flatRateLoan, flatSchedule, flatMonthlyInterest, moratorium, preEmi, drift,
  lifetimeMetrics, shiftMonths, MAX_ANNUAL_RATE_PCT, MAX_TENURE_MONTHS,
  type Schedule, type InterestModel, type LifetimeMetrics,
} from "../loans/amortisation.ts";
import { householdBudgetId, ensurePersonalBudget } from "./budgets.ts";
import { ensureCommitmentEnvelope } from "./commitments.ts";
import { dependantsOf } from "./dependants.ts";

export type LoanType =
  | "home" | "home-under-construction" | "car" | "personal" | "gold"
  | "education" | "loan-against-property" | "credit-card-emi" | "bnpl" | "other";

export const LOAN_TYPE_LABELS: Record<LoanType, string> = {
  home: "Home loan",
  "home-under-construction": "Home loan (under construction)",
  car: "Car loan",
  personal: "Personal loan",
  gold: "Gold loan",
  education: "Education loan",
  "loan-against-property": "Loan against property",
  "credit-card-emi": "Credit-card EMI",
  bnpl: "Buy now, pay later",
  other: "Other loan",
};

/**
 * UI-14 · A loan's account name when no nickname is given: the lender and the
 * kind of loan, without saying a word twice. A lender typed "Axis Car" made
 * "Axis Car Car loan"; one typed "SBI Home Loan" made "SBI Home Loan Home loan".
 */
export function loanAccountName(lender: string, loanType: LoanType): string {
  const label = LOAN_TYPE_LABELS[loanType];
  const said = lender.trim().toLowerCase();
  if (said.endsWith(label.toLowerCase()) || /\bloan$/.test(said)) return lender.trim();
  const words = label.split(" ");
  // "Axis Car" + "Car loan": the lender already ends with the label's first word.
  if (words.length > 1 && said.endsWith(` ${words[0]!.toLowerCase()}`)) {
    return `${lender.trim()} ${words.slice(1).join(" ")}`;
  }
  return `${lender.trim()} ${label}`;
}

/**
 * EMI-GST-1 · The GST an Indian card issuer charges on a card EMI: on the
 * processing fee, and on the interest in every instalment.
 *
 * Interest on a loan is exempt from GST, but Notification 9/2017-IT(Rate)
 * Sr.28 carves "interest involved in credit card services" out of that
 * exemption, and the Calcutta HC upheld it (Ramesh Kumar Patodia v Citi Bank,
 * 24-06-2022). So every card-EMI statement carries a second line beside the
 * instalment — 18% of that month's interest — which the plan's cost left out.
 */
export const GST_PCT = 18;

/**
 * GST on one instalment's interest, to the paisa. The issuer rounds each
 * statement line, so twelve rounded lines are the cost, not 18% of the total:
 * ₹897.46 on §7.4's ₹4,985.98 of interest, where one rounding gives ₹897.48.
 */
export function gstOnInterest(interest: number): Paise {
  return Math.round((interest * GST_PCT) / 100) as Paise;
}

/** The GST still to come on a card EMI's projected instalments, line by line. */
export function scheduleGst(schedule: Pick<Schedule, "instalments">): Paise {
  return schedule.instalments.reduce((sum, i) => sum + gstOnInterest(i.interest), 0) as Paise;
}

export interface Loan {
  id: string;
  account_id: string;
  lender: string;
  nickname: string | null;
  loan_type: LoanType;
  sanctioned: Paise;
  sanction_date: IsoDate;
  interest_model: InterestModel;
  benchmark: string | null;
  /** The live tenure: shortens on a prepayment, extends on a rate reset taken by instalment. */
  tenure_months: number;
  /** The tenure it was first scheduled over. R22's baseline; never moves. */
  original_tenure_months: number | null;
  /**
   * EXTRA-1 · The instalment the borrower chose to keep — by a prepayment that
   * reduces the tenure, or a rate change that moves it. Null lets the
   * instalment follow the tenure, as it does until such a choice is made.
   */
  emi_pinned: Paise | null;
  /**
   * The day a later rate change, taken by keeping the tenure, moves the
   * instalment again. The pin holds until then, so nothing moves early.
   */
  emi_pinned_until: IsoDate | null;
  moratorium_months: number;
  first_instalment_date: IsoDate | null;
  instalment_day: number | null;
  repayment_account_id: string | null;
  /** R14: set when the loan predates the app, so metrics can say "from…". */
  history_from: IsoDate | null;
  disbursed_at_creation: Paise;
  /**
   * TAX-1 · The house the loan is for, as section 24(b) sees it. Null says
   * nothing, and nothing is carried into the tax estimate.
   */
  property_use: PropertyUse | null;
  closed_at: string | null;
  created_at: string;
}

export interface Disbursement {
  id: string;
  loan_id: string;
  date: IsoDate;
  amount: Paise;
  /** R15: a Budget account (income) or a third party (liability only). */
  destination: "budget-account" | "third-party";
  destination_account_id: string | null;
  note: string | null;
  /** ENG-22 · The money it paid into a budget account or card, when it did. */
  transaction_id: string | null;
  /**
   * td-UI-9 · The kind and name of the account it was credited to, so the
   * screen can tell money to assign from a card balance paid down.
   */
  destination_kind?: string | null;
  destination_name?: string | null;
}

export interface RatePeriod {
  id: string;
  loan_id: string;
  effective_from: IsoDate;
  annual_rate_pct: number;
  note: string | null;
}

export interface LoanPayment {
  id: string;
  loan_id: string;
  date: IsoDate;
  amount: Paise;
  principal: Paise;
  interest: Paise;
  /** R18.3: an estimated split stays visually distinct from a confirmed one. */
  estimated: number;
  kind: "instalment" | "prepayment" | "extra" | "charge" | "foreclosure";
  transaction_id: string | null;
  /** WEALTH-16 · The loan account's side: the principal, credited to the debt. */
  loan_transaction_id: string | null;
  note: string | null;
}

/*
 * LOANS-1 · Two rows record a change in what is owed that nobody paid, both a
 * zero-amount charge: a re-anchor to the lender's balance, which writes no
 * loan-account leg, and a capitalised moratorium's interest, which does. The
 * leg is what tells them apart — no column was added for it, so no migration.
 * A re-anchor that one day posts a leg must change these two together.
 */
const IS_CAPITALISATION_SQL = `(kind = 'charge' AND amount = 0 AND loan_transaction_id IS NOT NULL)`;
const IS_REANCHOR_SQL = `(kind = 'charge' AND amount = 0 AND loan_transaction_id IS NULL)`;

/** LOANS-1 · The row that added a capitalised moratorium's interest to the loan. */
export function isMoratoriumCapitalisation(
  p: Pick<LoanPayment, "kind" | "amount" | "loan_transaction_id">,
): boolean {
  return p.kind === "charge" && p.amount === 0 && p.loan_transaction_id !== null;
}

// ---------------------------------------------------------------------------
// R14 · Creating a loan
// ---------------------------------------------------------------------------

export interface CreateLoanInput {
  /** H2 · Whose loan this is. Null means the household's. */
  holderMemberId?: string | null;
  /** H2.2 · A private loan is visible only to its holder. */
  visibility?: "household" | "private";
  lender: string;
  nickname?: string | null;
  loanType: LoanType;
  sanctioned: Paise;
  sanctionDate: IsoDate;
  interestModel: InterestModel;
  /** R16 M3/M4 · Length of the moratorium; 0 for none. */
  moratoriumMonths?: number;
  annualRatePct: number;
  benchmark?: string | null;
  tenureMonths: number;
  firstInstalmentDate?: IsoDate | null;
  instalmentDay?: number | null;
  repaymentAccountId?: string | null;
  /** R14: created mid-life — what is owed now, rather than at origination. */
  currentOutstanding?: Paise | null;
  historyFrom?: IsoDate | null;
  /** Defaults to the sanction — most mid-life loans are fully drawn. */
  disbursedAtCreation?: Paise | null;
  /**
   * R15 · Where the money actually went, when the loan is drawn at creation.
   *
   * The two cases are genuinely different and a household knows which it had. A
   * car or education loan is paid straight to the dealer or the institution: the
   * liability rises and the budget never sees a rupee, which is exactly what
   * `third-party` means. A personal loan lands in your bank account and is income
   * to assign like any other, which is `budget-account`.
   *
   * Omitted, nothing is recorded — which was the only behaviour until now, and
   * left a personal loan's ₹5,00,000 missing from the account it arrived in.
   */
  disbursementDestination?: "budget-account" | "third-party";
  disbursementAccountId?: string | null;
  /**
   * ENG-14 · The budget the payment envelope goes in, when the loan has no
   * repayment account to say so. A card EMI plan's envelope sits beside the
   * card's — its instalments are charged to the card, and the money set aside
   * for the card moves to it.
   */
  envelopeBudgetId?: string | null;
}

/** WEALTH-38 · The bounds live beside the arithmetic they protect. */
export { MAX_ANNUAL_RATE_PCT, MAX_TENURE_MONTHS };

const INTEREST_MODELS: readonly InterestModel[] = [
  "reducing", "flat", "moratorium-serviced", "moratorium-capitalised",
];

/** A rate as a sentence-refusal, for every path that sets one (WEALTH-38, WEBUX-13). */
export function checkAnnualRate(pct: number): void {
  if (!Number.isFinite(pct)) throw new Refusal("That is not a rate — enter it as a percentage, like 8.5.");
  if (pct < 0) throw new Refusal("A loan's rate cannot be negative.");
  if (pct > MAX_ANNUAL_RATE_PCT) {
    throw new Refusal(
      `A rate of ${pct}% a year is more than any loan charges — the most this takes is ` +
      `${MAX_ANNUAL_RATE_PCT}%. Check it against the sanction letter.`,
    );
  }
}

export function createLoan(db: DB, actor: Actor, input: CreateLoanInput): Loan {
  if (!(input.sanctioned > 0)) throw new Refusal("A loan needs a sanctioned amount above zero.");
  /*
   * WEALTH-38 · Everything the form sends is checked here, where every caller
   * passes, rather than left to the database. "abc" for the tenure or the rate,
   * or a loan type or interest model outside the lists, reached a CHECK
   * constraint or a label lookup and answered 500; a negative rate, a tenure of
   * 1.5 months and an outstanding five times the sanction were saved, and the
   * loan then reported negative interest remaining.
   */
  if (!Number.isInteger(input.tenureMonths) || input.tenureMonths < 1) {
    throw new Refusal("A loan needs a tenure of at least one month, in whole months.");
  }
  if (input.tenureMonths > MAX_TENURE_MONTHS) {
    throw new Refusal(`A tenure of ${input.tenureMonths} months is longer than fifty years. Check it.`);
  }
  checkAnnualRate(input.annualRatePct);
  if (!Object.hasOwn(LOAN_TYPE_LABELS, input.loanType)) throw new Refusal("Pick a loan type from the list.");
  if (!INTEREST_MODELS.includes(input.interestModel)) throw new Refusal("Pick how interest is charged from the list.");
  const moratorium = input.moratoriumMonths ?? 0;
  if (!Number.isInteger(moratorium) || moratorium < 0 || moratorium > MAX_TENURE_MONTHS) {
    throw new Refusal("A moratorium is a whole number of months.");
  }
  /*
   * What is owed now can exceed what was sanctioned only when unpaid interest
   * has been added to the principal — a capitalised moratorium. Otherwise it
   * is a typo that would put a debt the lender never lent into net worth.
   */
  if (
    input.currentOutstanding != null && input.currentOutstanding > input.sanctioned &&
    input.interestModel !== "moratorium-capitalised"
  ) {
    throw new Refusal(
      `${formatPaise(input.currentOutstanding)} outstanding is more than the ` +
      `${formatPaise(input.sanctioned)} sanctioned. Check both against the lender's statement.`,
    );
  }

  return transact(db, () => {
    // F18.g: a Tracking account, so it can never fund the budget.
    const account = createAccount(db, actor, {
      name: input.nickname || loanAccountName(input.lender, input.loanType),
      kind: "tracking",
      subtype: "loan",
      holderMemberId: input.holderMemberId,
      visibility: input.visibility,
      institution: input.lender,
      /*
       * Two different situations, and only one of them sets an opening balance.
       *
       * `currentOutstanding` is what was already owed before this app saw the
       * loan — a mid-life entry, where the opening balance carries it (R14).
       * `disbursementDestination` means the money is being drawn *now*, and the
       * disbursement recorded below carries it instead. Setting both would book
       * the same principal twice: outstanding is opening + disbursements.
       */
      openingBalance: input.disbursementDestination ? 0 : -(input.currentOutstanding ?? 0),
      openingDate: input.sanctionDate,
    });

    const id = newId();
    execute(
      db,
      `INSERT INTO loans
         (id,account_id,lender,nickname,loan_type,sanctioned,sanction_date,interest_model,
          benchmark,tenure_months,original_tenure_months,moratorium_months,first_instalment_date,
          instalment_day,repayment_account_id,
          history_from,disbursed_at_creation,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, account.id, input.lender, input.nickname ?? null, input.loanType,
      input.sanctioned, input.sanctionDate, input.interestModel,
      input.benchmark ?? null, input.tenureMonths, input.tenureMonths, input.moratoriumMonths ?? 0,
      input.firstInstalmentDate ?? null, input.instalmentDay ?? null,
      input.repaymentAccountId ?? null,
      input.historyFrom ?? null,
      /*
       * A loan entered with a current balance was drawn before this app existed.
       * Treating it as undrawn would report the whole sanction as still
       * available, which it is not.
       *
       * Unless the household said where the money went — then a real disbursement
       * is recorded below, and totalDisbursed sums both columns, so setting this
       * one as well would draw the amount twice and trip the sanction check.
       */
      input.currentOutstanding && !input.disbursementDestination
        ? (input.disbursedAtCreation ?? input.sanctioned)
        : 0,
      nowIST(), actor.memberId,
    );

    // R16: rates are versioned from the start, so a reset never rewrites history.
    execute(
      db,
      `INSERT INTO loan_rates (id,loan_id,effective_from,annual_rate_pct,created_at)
       VALUES (?,?,?,?,?)`,
      newId(), id, input.sanctionDate, input.annualRatePct, nowIST(),
    );

    // R14: the payment category, symmetric with the credit-card one (R6).
    createLoanPaymentCategory(db, actor, id, input.nickname || input.lender, input.envelopeBudgetId ?? null);

    /*
     * R15 · Record where the drawn money went, if the household said. Doing it
     * through recordDisbursement rather than inline is deliberate: that is where
     * the sanction check, the cash leg and B51's refusal to book a liability
     * without naming the account all live.
     */
    const drawn = input.disbursedAtCreation ?? input.currentOutstanding ?? input.sanctioned;
    if (drawn > 0 && input.disbursementDestination) {
      recordDisbursement(db, actor, {
        loanId: id,
        date: input.sanctionDate,
        amount: drawn as Paise,
        destination: input.disbursementDestination,
        destinationAccountId: input.disbursementAccountId ?? null,
        note: "Drawn when the loan was added",
      });
    }

    // R8 · The envelope asks for the instalment from the start.
    syncLoanPaymentTarget(db, actor, id);

    const loan = getLoan(db, id)!;
    appendEvent(db, actor, {
      entity: "loan", entityId: id, action: "create", after: loan,
      summary:
        `Added a ${LOAN_TYPE_LABELS[input.loanType].toLowerCase()} from ${input.lender} — ` +
        `${formatPaise(input.sanctioned)} at ${input.annualRatePct}% over ${input.tenureMonths} months`,
    });
    return loan;
  });
}

export const LOAN_PAYMENTS_GROUP = "Loan Payments";

/**
 * UI-14 · The personal budget a private loan's envelope belongs in, created if
 * the holder has none yet — with its envelope for the household, as
 * /budgets/personal opens it, so that an instalment paid from a shared account
 * has the claim it needs. Null for a loan that is not private.
 */
function privateLoanBudget(
  db: DB, actor: Actor, account: { visibility: string; holder_member_id: string | null },
): string | null {
  if (account.visibility !== "private" || !account.holder_member_id) return null;
  const member = queryOne<{ name: string }>(
    db, `SELECT name FROM members WHERE id = ?`, account.holder_member_id,
  );
  const budget = ensurePersonalBudget(db, account.holder_member_id, member?.name ?? "My budget");
  ensureCommitmentEnvelope(db, actor, budget.id);
  return budget.id;
}

/** The budget's Loan Payments group, made the first time a loan needs it. */
function loanPaymentsGroup(db: DB, budget: string): string {
  const group = queryOne<{ id: string }>(
    db, `SELECT id FROM category_groups WHERE kind = 'loan-payments' AND budget_id = ? LIMIT 1`,
    budget,
  );
  if (group) return group.id;
  const groupId = newId();
  execute(
    db,
    `INSERT INTO category_groups (id,name,kind,sort,created_at,budget_id)
       VALUES (?,?,'loan-payments',?,?,?)`,
    groupId, LOAN_PAYMENTS_GROUP, 0, nowIST(), budget,
  );
  return groupId;
}

function createLoanPaymentCategory(
  db: DB, actor: Actor, loanId: string, name: string, fallbackBudgetId: string | null,
): string {
  /*
   * 15 · The envelope follows the account that repays the loan — that is whose
   * money is going out every month. A loan with no repayment account set is the
   * household's until somebody says otherwise (ENG-14: a card EMI plan says the
   * card's budget, and that wins: its instalments are charged to the card).
   *
   * UI-14 · …unless the loan is private. Its envelope in the household budget
   * put the loan's name, its EMI target and every instalment on everybody's
   * budget, pickers, reports, activity and the paying account's register, while
   * the form promised "nobody else sees it at all". It goes in the holder's own
   * budget; paid from a shared account, that is an ordinary cross-budget filing
   * — the holder owes the household the instalment (15 §3A.4).
   */
  const row = queryOne<{ budget_id: string | null; visibility: string; holder_member_id: string | null }>(
    db,
    `SELECT r.budget_id AS budget_id, a.visibility AS visibility, a.holder_member_id AS holder_member_id
       FROM loans l
       JOIN accounts a ON a.id = l.account_id
       LEFT JOIN accounts r ON r.id = l.repayment_account_id
      WHERE l.id = ?`,
    loanId,
  );
  const budget = fallbackBudgetId
    ?? (row ? privateLoanBudget(db, actor, row) : null)
    ?? row?.budget_id
    ?? householdBudgetId(db);

  const group = { id: loanPaymentsGroup(db, budget) };

  const id = newId();
  execute(
    db,
    `INSERT INTO categories (id,group_id,name,sort,created_at,budget_id) VALUES (?,?,?,0,?,?)`,
    id, group.id, name, nowIST(), budget,
  );
  execute(db, `UPDATE loans SET payment_category_id = ? WHERE id = ?`, id, loanId);

  appendEvent(db, actor, {
    entity: "category", entityId: id, action: "create",
    summary: `Created the payment category for ${name}`,
  });
  return id;
}

/**
 * UI-14 · Whether an envelope can change budget without rewriting history:
 * nothing ever assigned to it and nothing ever filed to it, deleted rows
 * included (a restore would bring them back into the wrong budget).
 *
 * An envelope with money or history cannot simply be relabelled. What was
 * assigned to it came out of one budget's Ready to Assign, and every instalment
 * already paid from a shared account would turn, after the fact, into a debt
 * between two budgets — past months of both would change under the household.
 */
function envelopeIsUntouched(db: DB, categoryId: string): boolean {
  return !queryOne<{ n: number }>(
    db,
    `SELECT (SELECT COUNT(*) FROM assignments WHERE category_id = ? AND amount <> 0)
          + (SELECT COUNT(*) FROM transactions WHERE category_id = ?)
          + (SELECT COUNT(*) FROM transaction_splits WHERE category_id = ?) AS n`,
    categoryId, categoryId, categoryId,
  )?.n;
}

/** UI-14 · Moves an untouched loan envelope into `budget`'s Loan Payments group. */
function moveLoanEnvelope(db: DB, categoryId: string, budget: string): void {
  execute(
    db, `UPDATE categories SET budget_id = ?, group_id = ? WHERE id = ?`,
    budget, loanPaymentsGroup(db, budget), categoryId,
  );
  // The rollup cache is keyed by envelope; an envelope changing budget makes
  // it wrong for both (as moveCategoryToGroup and B74 say).
  execute(db, `DELETE FROM month_rollups`);
  execute(db, `DELETE FROM month_rollup_state`);
}

/**
 * H2.2 / UI-14 · Whose a loan is and who can see it — and where its envelope
 * lives as a result.
 *
 * Made private, the envelope moves to the holder's own budget; made shared, back
 * to the budget of the account that repays it (or the household's). Only while
 * the envelope is untouched: otherwise the change is refused, naming why, and
 * nothing moves. A card EMI plan's envelope stays beside its card (ENG-14).
 */
export function setLoanVisibility(
  db: DB, actor: Actor, loanId: string,
  input: { holderMemberId: string | null; visibility: "household" | "private" },
): void {
  transact(db, () => {
    const loan = getLoan(db, loanId);
    if (!loan) throw new Missing("That loan does not exist.");
    const payment = paymentCategoryForLoan(db, loanId);
    const current = payment ? budgetOfCategory(db, payment.id) : null;

    let target: string | null = current;
    const cardPlan = loan.loan_type === "credit-card-emi" || Boolean(
      queryOne<{ card_id: string | null }>(db, `SELECT card_id FROM loans WHERE id = ?`, loanId)?.card_id,
    );
    if (payment && !cardPlan) {
      if (input.visibility === "private" && input.holderMemberId) {
        const member = queryOne<{ name: string }>(
          db, `SELECT name FROM members WHERE id = ?`, input.holderMemberId,
        );
        target = queryOne<{ id: string }>(
          db, `SELECT id FROM budgets WHERE member_id = ?`, input.holderMemberId,
        )?.id ?? `new:${member?.name ?? ""}`;
      } else if (input.visibility === "household") {
        const repaying = loan.repayment_account_id ? getAccount(db, loan.repayment_account_id) : null;
        target = repaying?.budget_id ?? householdBudgetId(db);
      }
    }

    if (payment && target !== current) {
      if (!envelopeIsUntouched(db, payment.id)) {
        throw new Refusal(
          `${payment.name}'s envelope already holds money or payments, so it cannot move ` +
          (input.visibility === "private"
            ? "into your own budget — and left in the household's budget everyone would " +
              "still see it. Keep the loan shared, or add it again as a private loan."
            : "back into the household's budget. Keep the loan private."),
        );
      }
    }

    updateAccount(db, actor, loan.account_id, {
      holder_member_id: input.holderMemberId, visibility: input.visibility,
    });

    if (payment && target !== current) {
      const budget = target!.startsWith("new:")
        ? privateLoanBudget(db, actor, { visibility: "private", holder_member_id: input.holderMemberId })!
        : target!;
      if (input.visibility === "private") ensureCommitmentEnvelope(db, actor, budget);
      moveLoanEnvelope(db, payment.id, budget);
      appendEvent(db, actor, {
        entity: "category", entityId: payment.id, action: "update",
        summary: input.visibility === "private"
          ? `Moved ${payment.name} into its holder's own budget`
          : `Moved ${payment.name} back into the household budget`,
      });
    }
  });
}

/**
 * UI-14 · One-time move, run at startup, for loans made private before their
 * envelope followed them: each private loan whose envelope sits outside its
 * holder's budget and is untouched moves there. One with money or history is
 * left where it is and returned, because moving it would rewrite both budgets'
 * past months (see envelopeIsUntouched). Idempotent.
 */
export function movePrivateLoanEnvelopes(db: DB): { moved: number; left: string[] } {
  const actor: Actor = { memberId: null, source: "system" };
  const rows = queryAll<{ loan_id: string; category_id: string; budget_id: string | null; holder: string }>(
    db,
    `SELECT l.id AS loan_id, c.id AS category_id, c.budget_id AS budget_id, a.holder_member_id AS holder
       FROM loans l
       JOIN accounts a ON a.id = l.account_id
       JOIN categories c ON c.id = l.payment_category_id
      WHERE a.visibility = 'private' AND a.holder_member_id IS NOT NULL
        AND l.loan_type <> 'credit-card-emi' AND l.card_id IS NULL
        AND c.deleted_at IS NULL
        AND (c.budget_id IS NULL OR c.budget_id NOT IN
             (SELECT id FROM budgets WHERE member_id = a.holder_member_id))`,
  );
  let moved = 0;
  const left: string[] = [];
  for (const row of rows) {
    if (!envelopeIsUntouched(db, row.category_id)) { left.push(row.loan_id); continue; }
    transact(db, () => {
      const budget = privateLoanBudget(db, actor, { visibility: "private", holder_member_id: row.holder })!;
      moveLoanEnvelope(db, row.category_id, budget);
    });
    moved++;
  }
  return { moved, left };
}

/**
 * DEBUG-LOANS-5 · A closed loan is out of every list and total, so a draw,
 * payment, rate or second settlement recorded on it moved money no screen
 * accounted for: ₹40,000 drawn on a settled loan reached the bank and no
 * liability; settling twice paid the whole settlement again, as interest.
 */
function refuseIfClosed(loan: Pick<Loan, "closed_at" | "lender" | "nickname">): void {
  if (loan.closed_at) {
    throw new Refusal(
      `${loan.nickname || loan.lender} is closed. Reopen it from the activity log to record more against it.`,
    );
  }
}

/**
 * ENGINE-80 · A loan's figures are in its own account's currency (its budget's),
 * and a transaction on a foreign account takes its amount in that account's
 * currency. So the loan's money posted to a dollar account was read as dollars:
 * a ₹1,00,000 draw landed as $1,00,000 (₹85,00,000 in the budget at 85), and a
 * ₹8,884 instalment left as $8,884 (₹7,55,140) while the loan fell by ₹7,884.
 * Nothing converts between the two here, so the money has to move through an
 * account in the loan's currency.
 */
function refuseOtherCurrency(
  db: DB, loan: Pick<Loan, "account_id" | "lender" | "nickname">, accountId: string | null | undefined,
): void {
  if (!accountId) return;
  const cash = getAccount(db, accountId);
  const own = getAccount(db, loan.account_id);
  if (!cash || !own || cash.currency === own.currency) return;
  throw new Refusal(
    `${cash.nickname || cash.name} keeps ${cash.currency}, and ${loan.nickname || loan.lender} is in ` +
    `${own.currency}, so the amount would be read in the wrong currency. Use an account in ` +
    `${own.currency}, or move the money into one first as a transfer.`,
  );
}

export function getLoan(db: DB, id: string): Loan | null {
  return queryOne<Loan>(db, `SELECT * FROM loans WHERE id = ?`, id);
}

export function listLoans(
  db: DB, opts: { includeClosed?: boolean; viewerMemberId?: string | null } = {},
): Loan[] {
  /*
   * H2.2 · A private loan is visible only to its holder.
   *
   * This filter did not exist: the flag was offered on the form, stored, shown as
   * a chip, and enforced nowhere — so a loan marked private appeared in everyone's
   * list. A privacy control that records an intention and does not keep it is
   * worse than not offering one, because somebody relies on it.
   *
   * The holder and the flag live on the tracking account the loan hangs off, the
   * same as an asset's, so the rule is the same rule.
   */
  const where: string[] = [];
  const params: (string | null)[] = [];
  if (!opts.includeClosed) where.push("l.closed_at IS NULL");
  if (opts.viewerMemberId !== undefined) {
    where.push("(a.visibility <> 'private' OR a.holder_member_id IS ?)");
    params.push(opts.viewerMemberId);
  }
  return queryAll<Loan>(
    db,
    `SELECT l.* FROM loans l
       JOIN accounts a ON a.id = l.account_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY l.created_at`,
    ...params,
  );
}

/** H2.2 · Whether this viewer may see this loan at all. */
export function canSeeLoan(db: DB, loanId: string, viewerMemberId: string | null): boolean {
  const row = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM loans l
       JOIN accounts a ON a.id = l.account_id
      WHERE l.id = ? AND (a.visibility <> 'private' OR a.holder_member_id IS ?)`,
    loanId, viewerMemberId,
  );
  return (row?.n ?? 0) > 0;
}

export function paymentCategoryForLoan(db: DB, loanId: string): { id: string; name: string } | null {
  return queryOne<{ id: string; name: string }>(
    db,
    `SELECT c.id, c.name FROM loans l JOIN categories c ON c.id = l.payment_category_id
      WHERE l.id = ?`,
    loanId,
  );
}

/** The budget an envelope's money belongs to — its own budget_id, else the household's. */
function budgetOfCategory(db: DB, categoryId: string): string {
  return queryOne<{ budget_id: string | null }>(
    db, `SELECT budget_id FROM categories WHERE id = ?`, categoryId,
  )?.budget_id ?? householdBudgetId(db);
}

/**
 * MONEY-CORE-18 · The budget a loan's instalments are paid from — the one its
 * payment envelope sits in, and so the only budget a prepayment may be funded
 * from. Null for a loan with no payment envelope.
 */
export function loanPaymentBudgetId(db: DB, loanId: string): string | null {
  const payment = paymentCategoryForLoan(db, loanId);
  return payment ? budgetOfCategory(db, payment.id) : null;
}

// ---------------------------------------------------------------------------
// R15 · Disbursement
// ---------------------------------------------------------------------------

/**
 * R15.3 is the rule that matters here: a tranche paid to a builder raises the
 * liability and **must not** create a transaction in any Budget account. That
 * is what stops a ₹40 lakh builder payment appearing as ₹40 lakh of spendable
 * money — the failure `06` §1 says every app gets wrong on day one.
 */
/**
 * R8 + R14 · Keep the loan's payment envelope asking for the instalment.
 *
 * A loan's envelope is where the EMI is budgeted, and the app knows the EMI
 * exactly — so making somebody type it into a target, and retype it after every
 * rate reset, is asking them to maintain a figure the app computes. Without a
 * target the envelope is also invisible to the underfunded total and to
 * auto-assign, which are the two things that would otherwise put the money there.
 *
 * Called after anything that can move the instalment: creating the loan, drawing
 * on it, and a rate change.
 */
export function syncLoanPaymentTarget(db: DB, actor: Actor, loanId: string): void {
  const payment = paymentCategoryForLoan(db, loanId);
  if (!payment) return;

  const projection = projectLoan(db, loanId);
  // During a moratorium the obligation is the pre-EMI, which is what the
  // household actually has to find each month (R16).
  // EMI-GST-1 · A card EMI's envelope also pays the GST on the next
  // instalment's interest, which is charged from it beside the instalment.
  const due = (projection?.preEmi ?? projection?.emi ?? 0) + (projection?.interestGst?.next ?? 0);
  if (due <= 0) return;

  setTarget(db, actor, payment.id, { type: "monthly", amount: due as Paise });
}

export function recordDisbursement(
  db: DB, actor: Actor,
  input: {
    loanId: string;
    date: IsoDate;
    amount: Paise;
    destination: "budget-account" | "third-party";
    destinationAccountId?: string | null;
    note?: string | null;
  },
): Disbursement {
  if (input.amount <= 0) throw new Refusal("A disbursement needs an amount above zero.");

  // B51: a disbursement credited to a budget account MUST name the account, or
  // the cash leg below is silently skipped while the liability is still booked —
  // a half-write that raises the debt and delivers no money (the failure class
  // B32 names). Reject the combination rather than record something that is
  // permanently inconsistent with itself.
  if (input.destination === "budget-account" && !input.destinationAccountId) {
    throw new Refusal(
      "Say which account the money landed in, or record it as paid to a third party.",
    );
  }

  return transact(db, () => {
    const loan = getLoan(db, input.loanId);
    if (!loan) throw new Missing("That loan does not exist.");
    refuseIfClosed(loan);

    if (input.destination === "budget-account") refuseOtherCurrency(db, loan, input.destinationAccountId);

    const disbursed = totalDisbursed(db, input.loanId);
    if (disbursed + input.amount > loan.sanctioned) {
      throw new Refusal(
        `That would draw ${formatPaise(disbursed + input.amount)} against a sanction of ` +
          `${formatPaise(loan.sanctioned)}.`,
      );
    }

    const id = newId();
    execute(
      db,
      `INSERT INTO loan_disbursements
         (id,loan_id,date,amount,destination,destination_account_id,note,created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      id, input.loanId, input.date, input.amount, input.destination,
      input.destinationAccountId ?? null, input.note ?? null, nowIST(),
    );

    // The liability rises either way.
    const legs: string[] = [];
    legs.push(createTransaction(db, actor, {
      accountId: loan.account_id,
      amount: -input.amount,
      date: input.date,
      memo: `Disbursement — ${input.destination === "third-party" ? "paid to a third party" : "credited to an account"}`,
      cleared: true,
    }).id);

    if (input.destination === "budget-account" && input.destinationAccountId) {
      // R15.2: arrives as income requiring assignment, never as an
      // uncategorised transaction. Leaving category_id null is what makes it
      // reach Ready to Assign (derivation §3) and appear in Review.
      const cash = createTransaction(db, actor, {
        accountId: input.destinationAccountId,
        amount: input.amount,
        date: input.date,
        memo: `Loan disbursement from ${loan.lender}`,
        cleared: true,
      }).id;
      legs.push(cash);
      // ENG-22 · Ready to Assign takes it, but income figures do not: it is
      // borrowed. The link is how they tell (src/domain/borrowed.ts).
      execute(db, `UPDATE loan_disbursements SET transaction_id = ? WHERE id = ?`, cash, id);
    }

    // R15.4 · Drawing more changes the instalment, so the envelope follows.
    syncLoanPaymentTarget(db, actor, input.loanId);

    const record = queryOne<Disbursement>(db, `SELECT * FROM loan_disbursements WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      // WEALTH-21 · The legs ride along, so undoing the draw can take them back.
      entity: "loan", entityId: input.loanId, action: "disburse", after: { ...record, transactionIds: legs },
      summary:
        `Drew ${formatPaise(input.amount)} on ${formatDate(input.date)}` +
        (input.destination === "third-party"
          ? " — paid directly to a third party, so nothing reached your budget"
          : " — credited to an account, so it needs assigning"),
    });
    return record;
  });
}

export function listDisbursements(db: DB, loanId: string): Disbursement[] {
  return queryAll<Disbursement>(
    db,
    `SELECT d.*, a.kind AS destination_kind, a.name AS destination_name
       FROM loan_disbursements d LEFT JOIN accounts a ON a.id = d.destination_account_id
      WHERE d.loan_id = ? ORDER BY d.date`,
    loanId,
  );
}

/** Draws recorded *since* the loan was added to the app. */
export function recordedDisbursements(db: DB, loanId: string, asOf?: IsoDate): Paise {
  return (
    queryOne<{ total: number }>(
      db,
      `SELECT COALESCE(SUM(amount),0) AS total FROM loan_disbursements
        WHERE loan_id = ? AND date <= ?`,
      loanId, asOf ?? "9999-12-31",
    )?.total ?? 0
  );
}

/**
 * Everything drawn against the sanction, for the drawn/undrawn display.
 *
 * `disbursed_at_creation` belongs **here only**. It is history — a mid-life
 * loan's original draw, which the opening balance already accounts for. Adding
 * it to the outstanding balance as well would count the same money twice.
 */
export function totalDisbursed(db: DB, loanId: string): Paise {
  return recordedDisbursements(db, loanId) + (getLoan(db, loanId)?.disbursed_at_creation ?? 0);
}

// ---------------------------------------------------------------------------
// R18.8 · Loan reconciliation against a lender statement
// ---------------------------------------------------------------------------

export interface LoanStatement {
  id: string;
  loan_id: string;
  as_of: IsoDate;
  lender_outstanding: Paise;
  app_outstanding: Paise;
  interest_paid_ytd: Paise | null;
  instalments_remaining: number | null;
  resolved: number;
}

export function recordLoanStatement(
  db: DB, actor: Actor,
  input: {
    loanId: string;
    asOf: IsoDate;
    lenderOutstanding: Paise;
    interestPaidYtd?: Paise | null;
    instalmentsRemaining?: number | null;
  },
): LoanStatement {
  return transact(db, () => {
    // DEBUG-LOANS-2 · The lender's figure is as of its date; so is ours.
    const appOutstanding = outstandingPrincipal(db, input.loanId, input.asOf);
    const id = newId();
    execute(
      db,
      `INSERT INTO loan_statements
         (id,loan_id,as_of,lender_outstanding,interest_paid_ytd,instalments_remaining,
          app_outstanding,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      id, input.loanId, input.asOf, input.lenderOutstanding,
      input.interestPaidYtd ?? null, input.instalmentsRemaining ?? null,
      appOutstanding, nowIST(), actor.memberId,
    );

    const result = drift(appOutstanding, input.lenderOutstanding);
    appendEvent(db, actor, {
      entity: "loan", entityId: input.loanId, action: "statement",
      before: { appOutstanding }, after: { id, lenderOutstanding: input.lenderOutstanding },
      summary: result.material
        ? `Lender statement of ${formatDate(input.asOf)} says ${formatPaise(input.lenderOutstanding)}, ` +
          `the app says ${formatPaise(appOutstanding)} — a difference of ${formatPaise(result.amount)}`
        : `Lender statement of ${formatDate(input.asOf)} matches the app's ${formatPaise(appOutstanding)}`,
    });

    return queryOne<LoanStatement>(db, `SELECT * FROM loan_statements WHERE id = ?`, id)!;
  });
}

export function latestStatement(db: DB, loanId: string): LoanStatement | null {
  return queryOne<LoanStatement>(
    db,
    `SELECT * FROM loan_statements WHERE loan_id = ? ORDER BY as_of DESC, created_at DESC LIMIT 1`,
    loanId,
  );
}

// ---------------------------------------------------------------------------
// R16, R20 · Rates
// ---------------------------------------------------------------------------

export function listRatePeriods(db: DB, loanId: string): RatePeriod[] {
  return queryAll<RatePeriod>(
    db, `SELECT * FROM loan_rates WHERE loan_id = ? ORDER BY effective_from`, loanId,
  );
}

export function currentRate(db: DB, loanId: string, asOf = todayIST()): number {
  return (
    queryOne<{ annual_rate_pct: number }>(
      db,
      `SELECT annual_rate_pct FROM loan_rates WHERE loan_id = ? AND effective_from <= ?
        ORDER BY effective_from DESC LIMIT 1`,
      loanId, asOf,
    )?.annual_rate_pct ?? 0
  );
}

/**
 * Hold the instalment still and let the tenure take the strain.
 *
 * Shorten the tenure and a prepayment buys months instead of a smaller bill;
 * extend it and a rate rise is absorbed without the monthly figure moving.
 * Both are choices the borrower is entitled to make, and neither was reachable
 * while the tenure could not move.
 *
 * EXTRA-1 · Moving the tenure alone did not keep the instalment. A tenure is a
 * whole number of months, and the projection priced the instalment from the
 * outstanding over the months left: ₹80,000 at 12% needs 9.6 months at
 * ₹8,884.88, the tenure became 10, and ten months asked for ₹8,446.57 — while
 * the notice said the instalment was unchanged. So the instalment is stored as
 * well, and the projection runs the loan down at it; the tenure is the count
 * of instalments that takes, the last of them smaller.
 */
function keepInstalment(db: DB, actor: Actor, loanId: string, emi: Paise): void {
  const loan = getLoan(db, loanId);
  if (!loan) return;

  const outstanding = outstandingPrincipal(db, loanId);
  if (outstanding <= 0 || emi <= 0) return;

  // A rate change still to come that keeps the tenure moves the instalment on
  // its day; one whose day has passed has done so, and holds nothing back.
  const until = loan.emi_pinned_until && loan.emi_pinned_until > todayIST() ? loan.emi_pinned_until : null;
  execute(db, `UPDATE loans SET emi_pinned = ?, emi_pinned_until = ? WHERE id = ?`, emi, until, loanId);

  // LOAN-1 · With the instalments due before the loan was added.
  const paid = (queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM loan_payments WHERE loan_id = ? AND kind = 'instalment' AND principal > 0`,
    loanId,
  )?.n ?? 0) + (instalmentsBeforeAdded(db, loan)?.instalments ?? 0);

  // buildSchedule runs until the balance is actually cleared, so with the
  // instalment pinned it answers how many months that takes — which is the
  // number being asked for.
  //
  // A flat-rate loan is not run down as a reducing balance: every instalment
  // carries the same interest on the original principal, so what is left of
  // the instalment is the principal, and the months are the outstanding over
  // that, rounded up so no instalment exceeds the one kept. Priced as reducing
  // balance it needed fewer months, and the flat schedule then spread the
  // outstanding over them at a higher instalment than the one kept.
  const rate = currentRate(db, loanId);
  const flatPrincipalPart = loan.interest_model === "flat"
    ? emi - flatMonthlyInterest(principalBaseOf(db, loan) || outstanding, rate)
    : null;
  const months = flatPrincipalPart !== null
    ? flatPrincipalPart > 0
      ? Math.ceil(outstanding / flatPrincipalPart)
      : Math.max(1, loan.tenure_months - paid)
    : buildSchedule({
        principal: outstanding,
        annualRatePct: rate,
        months: Math.max(1, loan.tenure_months - paid),
        emi,
      }).months;

  const tenure = paid + months;
  if (tenure !== loan.tenure_months) {
    execute(db, `UPDATE loans SET tenure_months = ? WHERE id = ?`, tenure, loanId);
  }

  // The instalment is meant to be unchanged, but the last one rarely is, and
  // the envelope should ask for what the schedule now says.
  syncLoanPaymentTarget(db, actor, loanId);
}

/** EXTRA-1 · The other choice: the instalment follows the tenure again. */
function releaseInstalment(db: DB, loanId: string): void {
  execute(db, `UPDATE loans SET emi_pinned = NULL, emi_pinned_until = NULL WHERE id = ?`, loanId);
}

/**
 * R19.1 · A prepayment, and the choice that comes with it.
 *
 * The choice is the whole point of the screen — RBI requires the lender to
 * offer both, and they are worth very different amounts — and it was being
 * collected, written into the note, and then ignored: the tenure never moved,
 * so every prepayment silently reduced the instalment, including the one the
 * app itself recommends. A recommendation the app then declines to carry out is
 * worse than no recommendation.
 */
export function recordPrepayment(
  db: DB, actor: Actor,
  input: {
    loanId: string;
    date: IsoDate;
    amount: Paise;
    /** "tenure" keeps the instalment and closes early; "emi" keeps the closure date. */
    mode: "tenure" | "emi";
    fromAccountId?: string | null;
    /** R19.4 · The envelope the lump sum comes out of. */
    fundingCategoryId?: string | null;
    /**
     * LOANS-40 · The lump sum comes out of Ready to Assign: it is assigned to the
     * loan's envelope for the month first. Ignored when an envelope is named.
     */
    fromReadyToAssign?: boolean;
    charge?: Paise;
  },
): void {
  transact(db, () => {
    const projection = projectLoan(db, input.loanId);
    if (!projection) throw new Refusal("That loan does not exist.");
    if (input.amount <= 0) throw new Refusal("A prepayment needs an amount above zero.");
    if (input.amount > projection.outstanding) {
      throw new Refusal(
        `That is more than the ${formatPaise(projection.outstanding)} still outstanding. ` +
          `To clear the loan, settle and close it instead.`,
      );
    }

    const emiBefore = projection.emi;
    const payment = paymentCategoryForLoan(db, input.loanId);

    /*
     * R19.4 · The screen asks where the money is coming from so that no envelope
     * is quietly drained — and then used the answer for nothing at all. A lakh
     * leaving through the loan's own envelope, which holds one instalment,
     * overdraws it and reports an overspend against a decision the household
     * made deliberately. Move it first, from the envelope they named.
     */
    if (input.fundingCategoryId && payment && input.fundingCategoryId !== payment.id) {
      /*
       * MONEY-CORE-18 · …and from the same budget. An envelope's money is its
       * budget's (the root BUDGET-5 names for Move). Funding Ravi's personal
       * loan from the household's Food moved ₹10,000 out of that envelope, but
       * the cash left Ravi's account: the household's Ready to Assign rose by
       * what Food lost while Ravi's own budget paid, and every scope still
       * balanced, so nothing flagged it. Refused, naming where to pick from.
       */
      const payingBudget = budgetOfCategory(db, payment.id);
      if (budgetOfCategory(db, input.fundingCategoryId) !== payingBudget) {
        const name = queryOne<{ name: string }>(
          db, `SELECT name FROM budgets WHERE id = ?`, payingBudget,
        )?.name ?? "the loan's budget";
        throw new Refusal(
          `That envelope is in another budget. This loan is paid from ${name}, ` +
          `so the prepayment has to come out of an envelope there.`,
        );
      }
      moveMoney(db, actor, {
        month: monthOf(input.date),
        fromCategoryId: input.fundingCategoryId,
        toCategoryId: payment.id,
        amount: (input.amount + (input.charge ?? 0)) as Paise,
      });
    } else if (input.fromReadyToAssign && !input.fundingCategoryId && payment) {
      /*
       * LOANS-40 · "Ready to Assign" was offered as the source and moved nothing:
       * the lump sum left through the loan's envelope, which holds one
       * instalment, so the budget read "Car loan is over by ₹1,00,000" and
       * Reports and FIRE counted a lakh of spending. It is assigned to the loan's
       * envelope first, from the paying budget's Ready to Assign, and refused
       * with the figure when that is short.
       */
      const month = monthOf(input.date);
      const needed = (input.amount + (input.charge ?? 0)) as Paise;
      const budgetId = budgetOfCategory(db, payment.id);
      /*
       * MONEY-64 · Every month from the prepayment's to now, not only its own.
       * Assigning in October takes the money out of October's Ready to Assign
       * and every month after it; a backdated prepayment passed on October's
       * figure while November and December had already assigned that money,
       * and pushed this month's Ready to Assign below zero. The tightest month
       * is named.
       */
      const current = monthOf(todayIST());
      const through = month > current ? month : current;
      const months = computeBudget(loadEngineInput(db, { through, budgetId }));
      let tightest: { month: MonthKey; rta: number } | null = null;
      for (const [m, state] of months) {
        if (m < month || m > through) continue;
        if (!tightest || state.readyToAssign < tightest.rta) tightest = { month: m, rta: state.readyToAssign };
      }
      const rta = tightest?.rta ?? 0;
      if (rta < needed) {
        throw new Refusal(
          (tightest && tightest.month !== month
            ? `Ready to Assign in ${formatMonth(tightest.month)} has `
            : `Ready to Assign has `) +
          `${formatPaise(Math.max(0, rta) as Paise)}, less than the ` +
          `${formatPaise(needed)} this prepayment needs. Assign it first, or pick an ` +
          `envelope that holds the money.`,
        );
      }
      setAssigned(db, actor, month, payment.id, (getAssigned(db, month, payment.id) + needed) as Paise);
    }

    recordInstalment(db, actor, {
      loanId: input.loanId,
      date: input.date,
      amount: input.amount,
      principal: input.amount,
      interest: 0,
      kind: "prepayment",
      fromAccountId: input.fromAccountId ?? projection.loan.repayment_account_id,
      note: `Prepayment, applied by reducing the ${input.mode === "emi" ? "instalment" : "tenure"}`,
    });

    if (input.charge && input.charge > 0) {
      /*
       * R19.5: recorded as a separate cost, and included in the net saving.
       *
       * `interest: 0`, not `interest: charge`. A prepayment penalty is a fee
       * the lender charges for closing early — it is not interest on borrowed
       * capital, and filing it as interest put it in two places at once: in
       * `fees`, which sums the charge rows' amounts, and again in
       * `paidInterest`, which sums every row's interest. Worse, it reached
       * `loanInterestByFinancialYear`, the figure a household would carry to a
       * §24(b) home-loan interest deduction. A ₹2,000 penalty on a loan that
       * had paid no interest at all was reported as ₹2,000 of interest for the
       * year.
       *
       * The foreclosure charge has always written 0 here. These two are the
       * same kind of cost and now say so.
       */
      recordInstalment(db, actor, {
        loanId: input.loanId, date: input.date, amount: input.charge,
        principal: 0, interest: 0, kind: "charge",
        fromAccountId: input.fromAccountId ?? projection.loan.repayment_account_id,
        note: "Prepayment charge",
      });
    }

    if (input.mode === "tenure") keepInstalment(db, actor, input.loanId, emiBefore);
    else {
      releaseInstalment(db, input.loanId);
      syncLoanPaymentTarget(db, actor, input.loanId);
    }
  });
}

/** R20.1 · A rate change is a new dated period, never an edit to the old one. */
export function recordRateChange(
  db: DB, actor: Actor,
  input: {
    loanId: string; effectiveFrom: IsoDate; annualRatePct: number; note?: string | null;
    /**
     * R20.2 · Which of the two options the lender must offer was taken.
     * "tenure" keeps the closure date and lets the instalment move — the
     * default, and what every rate change did before the choice existed.
     */
    keep?: "tenure" | "emi";
  },
): RatePeriod {
  return transact(db, () => {
    /*
     * WEALTH-18 · Keeping the instalment through a rise that has not happened yet.
     *
     * The tenure is the only lever, and the projection prices the loan at
     * today's rate. Stretched now, at today's rate, it answered "no change" — so
     * the notice said the instalment was kept and it jumped on the day. Stretched
     * now at the new rate, it would be right from that day and wrong until then:
     * the old rate over the longer tenure asks for a smaller instalment, and the
     * envelope target falls with it. Neither is what the lender does, so the
     * choice is taken when the rate applies; keeping the tenure needs no such
     * wait, because nothing moves before the date.
     */
    /*
     * WEBUX-13 · The same bounds a loan is added with. 1e20% was accepted here and
     * the loan page then read "Monthly ₹NaN.NaN"; a change dated 1900 sat before
     * the loan existed, ahead of the rate it was sanctioned at.
     */
    checkAnnualRate(input.annualRatePct);
    const subject = getLoan(db, input.loanId);
    if (!subject) throw new Missing("That loan does not exist.");
    refuseIfClosed(subject);
    if (input.effectiveFrom < subject.sanction_date) {
      throw new Refusal(
        `The loan was sanctioned on ${formatDate(subject.sanction_date)}, so a rate change ` +
        `cannot take effect before that.`,
      );
    }
    if (input.keep === "emi" && input.effectiveFrom > todayIST()) {
      throw new Refusal(
        `The instalment can only be held once the new rate applies, on ` +
        `${formatDate(input.effectiveFrom)} — the tenure it needs depends on the balance that day. ` +
        `Record the change then, or keep the tenure and let the instalment move.`,
      );
    }
    const previous = currentRate(db, input.loanId, input.effectiveFrom);

    // Read the instalment before the new rate exists: keeping it is the whole
    // point of the option, and a moment later it is not the same number.
    const emiBefore = projectLoan(db, input.loanId)?.emi ?? 0;
    const tenureBefore = getLoan(db, input.loanId)?.tenure_months ?? null;
    const pinBefore = { emi_pinned: subject.emi_pinned, emi_pinned_until: subject.emi_pinned_until };

    const id = newId();
    execute(
      db,
      `INSERT INTO loan_rates (id,loan_id,effective_from,annual_rate_pct,note,created_at)
       VALUES (?,?,?,?,?,?)`,
      id, input.loanId, input.effectiveFrom, input.annualRatePct, input.note ?? null, nowIST(),
    );

    /*
     * R20.2 · A borrower facing a reset gets to choose: keep the instalment and
     * let the tenure move, or keep the closure date and let the instalment move.
     * The app showed both, priced both, and could only ever do the second — the
     * tenure never moved, so the option a household picks when the instalment is
     * all they can afford did nothing.
     */
    if (input.keep === "emi" && emiBefore > 0) keepInstalment(db, actor, input.loanId, emiBefore);
    else if (input.keep !== "emi" && subject.emi_pinned !== null) {
      /*
       * EXTRA-1 · Keeping the tenure lets the instalment move — from the day
       * the rate applies. Dated today or earlier, a kept instalment is let go
       * now; dated ahead, it holds until then, as the lender's would.
       */
      if (input.effectiveFrom <= todayIST()) releaseInstalment(db, input.loanId);
      else {
        const until = subject.emi_pinned_until && subject.emi_pinned_until < input.effectiveFrom
          ? subject.emi_pinned_until : input.effectiveFrom;
        execute(db, `UPDATE loans SET emi_pinned_until = ? WHERE id = ?`, until, input.loanId);
      }
    }

    // R8 · A rate reset moves the instalment, so the envelope's target moves too.
    syncLoanPaymentTarget(db, actor, input.loanId);

    appendEvent(db, actor, {
      entity: "loan", entityId: input.loanId, action: "rate-change",
      // WEALTH-21 · The period's id and the tenure either side, so an undo can
      // remove exactly this period and put a tenure it moved back.
      before: { rate: previous, tenure_months: tenureBefore, ...pinBefore },
      after: { id, rate: input.annualRatePct, tenure_months: getLoan(db, input.loanId)?.tenure_months ?? null },
      summary:
        `Rate moved from ${previous}% to ${input.annualRatePct}% ` +
        `with effect from ${formatDate(input.effectiveFrom)}` +
        (input.keep === "emi"
          ? ", keeping the instalment and moving the tenure"
          : ", keeping the tenure and moving the instalment"),
    });

    return queryOne<RatePeriod>(db, `SELECT * FROM loan_rates WHERE id = ?`, id)!;
  });
}

// ---------------------------------------------------------------------------
// R18 · Recording an actual instalment
// ---------------------------------------------------------------------------

/**
 * td 03-12 UI-11 · What a payment's bank line says it was. A settlement was
 * memoed "instalment" like any EMI, so the demo's ₹1,29,999.98 foreclosure
 * read on the Overview as an instalment 786% above its three-month average.
 */
const PAYMENT_MEMO: Record<LoanPayment["kind"], string> = {
  instalment: "instalment",
  prepayment: "prepayment",
  extra: "extra payment",
  charge: "charge",
  foreclosure: "settlement",
};

/**
 * R18 · An instalment is a transfer from a Budget account to the loan account,
 * funded from the loan payment category.
 *
 * The split is the lender's where given (R18.1, authoritative) and the
 * projection's otherwise (R18.2, marked estimated). Only the principal portion
 * reduces the outstanding balance; the interest portion is an expense.
 */
export function recordInstalment(
  db: DB, actor: Actor,
  input: {
    loanId: string;
    date: IsoDate;
    amount: Paise;
    /** R18.1: the lender's own split, where entered or parsed. */
    principal?: Paise | null;
    interest?: Paise | null;
    fromAccountId?: string | null;
    kind?: LoanPayment["kind"];
    note?: string | null;
  },
): LoanPayment {
  if (input.amount <= 0) throw new Refusal("An instalment needs an amount above zero.");

  return transact(db, () => {
    const loan = getLoan(db, input.loanId);
    if (!loan) throw new Missing("That loan does not exist.");
    refuseIfClosed(loan);
    refuseOtherCurrency(db, loan, input.fromAccountId);

    let principal = input.principal ?? null;
    let interest = input.interest ?? null;
    let estimated = 0;

    /*
     * LOANS-1 · The first instalment of a capitalised moratorium repays a
     * balance that includes the moratorium's interest, so that interest is
     * owed from here — split against, and recorded on the loan, below.
     */
    const capitalising = (input.kind ?? "instalment") === "instalment"
      ? moratoriumInterestToCapitalise(db, loan, input.date)
      : 0;

    /*
     * WEALTH-32 · One side of the lender's split is still the lender's.
     *
     * With only the principal entered (the interest box left blank), both
     * figures were replaced by the projection: ₹7,900 of principal from the
     * statement was stored as ₹7,885, marked estimated, and the interest that
     * feeds the tax reports was the projection's too. The form promises the
     * lender's figures win where you have them; the other side is simply what
     * is left of the payment.
     */
    if ((principal === null) !== (interest === null) && input.kind !== "charge") {
      const given = (principal ?? interest)!;
      if (!(given >= 0) || given > input.amount) {
        throw new Refusal(
          `The ${principal !== null ? "principal" : "interest"} of ${formatPaise(given)} ` +
          `does not fit in a payment of ${formatPaise(input.amount)}.`,
        );
      }
      if (principal === null) principal = (input.amount - given) as Paise;
      else interest = (input.amount - given) as Paise;
    }

    if (principal === null || interest === null) {
      // R18.2: fall back to the projected split, and mark it.
      const outstanding = outstandingPrincipal(db, input.loanId) + capitalising;
      const rate = currentRate(db, input.loanId, input.date);
      // A flat-rate loan charges the same interest every month, on what was
      // first borrowed; splitting by the reducing balance repaid its principal
      // faster than the lender does and drifted the outstanding off.
      const projectedInterest = loan.interest_model === "flat"
        ? flatMonthlyInterest(principalBaseOf(db, loan), rate)
        : Math.round((outstanding * rate) / 1200);
      interest = Math.min(projectedInterest, input.amount);
      principal = input.amount - interest;
      estimated = 1;
    }

    /*
     * A charge is neither principal nor interest.
     *
     * The rule below is right for anything that repays a loan: what you paid
     * has to be accounted for as principal plus interest, or money has gone
     * somewhere nobody can name. A fee repays nothing — a prepayment penalty
     * or a foreclosure charge is a cost of closing early, and splitting it
     * into those two buckets is what made it turn up as deductible interest.
     * Foreclosure had already worked around this by inserting its row
     * directly, which is why the two paths disagreed for so long.
     */
    if (input.kind !== "charge" && principal + interest !== input.amount) {
      throw new Refusal(
        `The split adds up to ${formatPaise(principal + interest)}, but the payment is ` +
          `${formatPaise(input.amount)}.`,
      );
    }
    if (input.kind === "charge" && (principal !== 0 || interest !== 0)) {
      throw new Refusal("A charge is a cost, not a repayment — it has no principal or interest.");
    }

    /*
     * Both halves only ever reduce what is owed or cost money. A principal of
     * −₹5,000 beside ₹15,000 of interest still added up to a ₹10,000 payment,
     * and the "payment" raised the debt. And a principal past the outstanding
     * floored the debt at nil while the loan account went into credit by the
     * excess — the same case recordPrepayment refuses, reached by the pay form.
     */
    if (input.kind !== "charge") {
      if (principal < 0 || interest < 0) {
        throw new Refusal("Neither the principal nor the interest of a payment can be negative.");
      }
      const owed = outstandingPrincipal(db, input.loanId) + capitalising;
      if (principal > owed) {
        throw new Refusal(
          `That repays ${formatPaise(principal)} of principal, more than the ${formatPaise(owed)} ` +
          `still outstanding. To clear the loan, settle and close it instead.`,
        );
      }
    }

    // Interest alone begins no repayment (repaysAnInstalment), so it adds nothing.
    const capitalisationId = capitalising > 0 && input.kind !== "charge" && principal > 0
      ? capitaliseMoratoriumInterest(db, actor, loan, input.date, capitalising as Paise)
      : null;

    let transactionId: string | null = null;
    let loanTransactionId: string | null = null;
    if (input.fromAccountId) {
      const from = getAccount(db, input.fromAccountId);
      // WEALTH-19 · Money that pays a loan leaves a bank account or a card. A
      // tracking account holds no money to pay with, and filing an envelope's
      // spending against one takes it out of the budget with nothing behind it.
      if (!from) throw new Missing("That account does not exist.");
      if (from.kind === "tracking") throw new Refusal("Pay a loan from a bank account or a card.");

      if (from?.kind === "credit") {
        /*
         * `06` §7.4 · A card EMI's instalment is charged to the card, not paid
         * from a bank account: *"the EMI instalment appears on the card
         * statement, so its payment is recorded against the card, while the EMI
         * loan's outstanding reduces. Both views must agree."*
         *
         * So it is an ordinary card charge filed to the loan's own payment
         * envelope — which is the R6 idiom exactly. The loan's envelope falls by
         * the instalment, the card's payment envelope rises by it, and the
         * household funds the plan once, monthly, in the envelope that exists for
         * it. A transfer would have left the loan's envelope untouched and the
         * card asking for money nothing had set aside.
         */
        const payment = paymentCategoryForLoan(db, input.loanId);
        const charge = createTransaction(db, actor, {
          accountId: input.fromAccountId,
          amount: -input.amount as Paise,
          date: input.date,
          categoryId: payment?.id ?? null,
          payeeName: loan.lender,
          memo: `${loan.nickname || loan.lender} ${PAYMENT_MEMO[input.kind ?? "instalment"]}`,
          cleared: true,
        });
        transactionId = charge.id;
      } else {
        /*
         * B124 · The payment envelope is reduced by the full amount, and the
         * loan account rises by it — symmetric with a card payment (R6), which
         * is what `06` R14 says a loan's envelope is.
         *
         * It was a plain transfer, and a transfer to a tracking account carries
         * no envelope: the money left the budget through Ready to Assign and the
         * envelope kept everything ever assigned to it. So a household that
         * budgeted for its EMI paid for it twice over — once into an envelope
         * that only grew, and again out of the pool when the instalment
         * actually went. Four loans in the demo sat at "not funded" for three
         * years while every instalment was paid on time, which is exactly what
         * that looks like from the outside.
         *
         * Filed to the loan's own envelope instead, it behaves the way the card
         * does: the envelope is what pays, and Ready to Assign is untouched.
         */
        const payment = paymentCategoryForLoan(db, input.loanId);
        const out = createTransaction(db, actor, {
          accountId: input.fromAccountId,
          amount: -input.amount as Paise,
          date: input.date,
          categoryId: payment?.id ?? null,
          payeeName: loan.lender,
          memo: `${loan.nickname || loan.lender} ${PAYMENT_MEMO[input.kind ?? "instalment"]}`,
          cleared: true,
        });
        transactionId = out.id;
      }

      /*
       * WEALTH-16 · And the debt itself falls — by the principal, not by the
       * whole instalment.
       *
       * Both branches credited the loan account with everything paid, interest
       * included. The interest is not repayment: it is the cost of the month's
       * borrowing, and it has already left the budget as spending filed to the
       * payment envelope above. Counting it again on the loan account made the
       * account read ₹9,91,002.74 owed after one EMI on a ₹10 lakh loan whose
       * schedule, correctly, said ₹9,98,502.74 — and the drift check then told
       * the household that a payment the app itself had booked was "entered
       * straight onto the account". The gap grew by every month's interest.
       *
       * So the loan leg carries exactly what outstandingPrincipal subtracts, and
       * the account balance equals the outstanding after every instalment,
       * prepayment and settlement. A charge, or an interest-only payment during
       * a moratorium, repays nothing and so has no loan leg at all.
       *
       * The leg's id is kept on the payment so that undoing it removes both
       * sides, and so that the leg cannot be undone on its own.
       */
      if (principal > 0) {
        loanTransactionId = createTransaction(db, actor, {
          accountId: loan.account_id,
          amount: principal as Paise,
          date: input.date,
          memo: `${loan.nickname || loan.lender} ${PAYMENT_MEMO[input.kind ?? "instalment"]}`,
          cleared: true,
        }).id;
      }
    }

    const id = newId();
    execute(
      db,
      `INSERT INTO loan_payments
         (id,loan_id,date,amount,principal,interest,estimated,kind,transaction_id,loan_transaction_id,
          note,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, input.loanId, input.date, input.amount, principal, interest, estimated,
      input.kind ?? "instalment", transactionId, loanTransactionId, input.note ?? null,
      nowIST(), actor.memberId,
    );

    /*
     * EMI-GST-1 · A card EMI's interest carries 18% GST, charged as its own
     * line on the same statement (GST_PCT). It is a cost, not a repayment, so it
     * is recorded as the loan's charge — no principal, no interest, counted in
     * the total cost of borrowing as fees are — and taken from the same account
     * and envelope as the instalment. The schedule is untouched: the bank
     * amortises the plan without it.
     */
    const gst = loan.loan_type === "credit-card-emi" && input.kind !== "charge" && interest > 0
      ? gstOnInterest(interest)
      : 0;
    let gstPaymentId: string | null = null;
    if (gst > 0) {
      const memo = `GST ${GST_PCT}% on EMI interest`;
      const gstTransactionId = input.fromAccountId
        ? createTransaction(db, actor, {
            accountId: input.fromAccountId,
            amount: -gst as Paise,
            date: input.date,
            categoryId: paymentCategoryForLoan(db, input.loanId)?.id ?? null,
            payeeName: loan.lender,
            memo: `${loan.nickname || loan.lender} — ${memo}`,
            cleared: true,
          }).id
        : null;
      gstPaymentId = newId();
      execute(
        db,
        `INSERT INTO loan_payments
           (id,loan_id,date,amount,principal,interest,estimated,kind,transaction_id,loan_transaction_id,
            note,created_at,created_by)
         VALUES (?,?,?,?,0,0,?,'charge',?,NULL,?,?,?)`,
        gstPaymentId, input.loanId, input.date, gst, estimated, gstTransactionId,
        `${memo} of ${formatPaise(interest as Paise)}`, nowIST(), actor.memberId,
      );
    }

    const payment = queryOne<LoanPayment>(db, `SELECT * FROM loan_payments WHERE id = ?`, id)!;
    appendEvent(db, actor, {
      entity: "loan", entityId: input.loanId, action: "instalment",
      // LOANS-1 · The capitalisation goes with the instalment that began repayment.
      // EMI-GST-1 · …and the GST line with the instalment whose interest it is on.
      after: {
        ...payment,
        ...(capitalisationId ? { capitalisationId, capitalised: capitalising } : {}),
        ...(gstPaymentId ? { gstPaymentId, gst } : {}),
      },
      // WEALTH-21 · A prepayment taken as a shorter tenure moves it straight
      // after this; the tenure it had is what an undo puts back.
      // EXTRA-1 · …and the instalment it had kept, if any, likewise.
      before: {
        tenure_months: loan.tenure_months,
        emi_pinned: loan.emi_pinned ?? null, emi_pinned_until: loan.emi_pinned_until ?? null,
      },
      summary:
        `Paid ${formatPaise(input.amount)} on ${formatDate(input.date)} — ` +
        `${formatPaise(principal)} principal, ${formatPaise(interest)} interest` +
        (estimated ? " (split estimated, not yet confirmed by the lender)" : "") +
        (capitalisationId
          ? ` — and ${formatPaise(capitalising as Paise)} of moratorium interest added to the loan`
          : "") +
        (gst > 0 ? `, plus ${formatPaise(gst)} GST on the interest` : ""),
    });
    /*
     * DEC-W23-10 · A card EMI's envelope pays the instalment and the GST on
     * its interest, and that GST falls every month. The target was set at
     * conversion and never again, so it kept asking for the first month's
     * figure: ₹5,550.50 when ₹5,540.00 was due next (₹60,000, 12 months, 15%),
     * about ₹134 a month too much by the end. Ordinary loans keep today's
     * rule, where a part payment does not move the target.
     */
    if (loan.loan_type === "credit-card-emi" && (input.kind ?? "instalment") === "instalment") {
      syncLoanPaymentTarget(db, actor, input.loanId);
    }
    return payment;
  });
}

/**
 * LOANS-1 · The moratorium interest a capitalised loan's first instalment adds
 * to what is owed, or 0 when there is none to add.
 *
 * The projection showed the grown balance — ₹11,04,713.07 on ₹10 lakh at 10%
 * after twelve months — and priced the EMI on it, but nothing ever added the
 * interest to the outstanding. The first EMI ended the moratorium view, the
 * live outstanding took over, and about ₹1.05 lakh of debt left net worth.
 *
 * The figure is the projection's own, the one the loan page showed until this
 * instalment. It is added once: not when repayment has already begun (an
 * existing loan past its first EMI is not touched), not twice, and not when
 * the projection was re-anchored to the lender's balance on or before the
 * instalment — a lender's figure taken during the moratorium already carries
 * the interest accrued to that day.
 */
function moratoriumInterestToCapitalise(db: DB, loan: Loan, date: IsoDate): number {
  if (loan.interest_model !== "moratorium-capitalised" || loan.moratorium_months <= 0) return 0;
  const already = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM loan_payments
      WHERE loan_id = ?
        AND ((kind = 'instalment' AND principal > 0)
          OR ${IS_CAPITALISATION_SQL}
          OR (${IS_REANCHOR_SQL} AND date <= ?))`,
    loan.id, date,
  )?.n ?? 0;
  if (already > 0) return 0;
  return projectLoan(db, loan.id)?.moratorium?.capitalisedInterest ?? 0;
}

/**
 * LOANS-1 · Add the moratorium's interest to the loan, dated the first EMI.
 *
 * The row a re-anchor writes — nothing paid, a negative principal that raises
 * the outstanding, no interest paid. Unlike a re-anchor it carries a
 * loan-account leg, as a waiver does, so the account's balance, net worth and
 * the outstanding agree; that leg is also what marks it (IS_CAPITALISATION_SQL).
 * It is written before the instalment, so the loan's ledger reads in the order
 * the lender's does.
 */
function capitaliseMoratoriumInterest(
  db: DB, actor: Actor, loan: Loan, date: IsoDate, amount: Paise,
): string {
  const leg = createTransaction(db, actor, {
    accountId: loan.account_id,
    amount: -amount as Paise,
    date,
    memo: `${loan.nickname || loan.lender} — moratorium interest capitalised`,
    cleared: true,
  });
  const id = newId();
  execute(
    db,
    `INSERT INTO loan_payments
       (id,loan_id,date,amount,principal,interest,estimated,kind,transaction_id,loan_transaction_id,
        note,created_at,created_by)
     VALUES (?,?,?,0,?,0,0,'charge',NULL,?,?,?,?)`,
    id, loan.id, date, -amount, leg.id,
    `Moratorium interest of ${formatPaise(amount)} added to the principal (${loan.moratorium_months} months, capitalised)`,
    nowIST(), actor.memberId,
  );
  return id;
}

export function listPayments(db: DB, loanId: string): LoanPayment[] {
  return queryAll<LoanPayment>(
    db, `SELECT * FROM loan_payments WHERE loan_id = ? ORDER BY date, created_at`, loanId,
  );
}

/**
 * DEC-T31-3 · The Activity entry that recorded each payment of a loan, by the
 * payment's id: what the loan page's "Remove" takes back.
 *
 * A recorded instalment's money cannot be edited or deleted from the register
 * (ENGINE-70, MONEY-CORE-8); both say to undo the instalment, and Activity
 * stops offering that after thirty days. An instalment typed wrong and noticed
 * at the year's interest certificate then had no way forward at all. The
 * loan page removes one at any age, through the same undo (so the same
 * refusals: a closed loan, a re-anchor since a capitalising instalment).
 * A fee or GST line goes with the payment it belongs to and has no entry here.
 */
export function paymentRemovals(db: DB, loanId: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const row of queryAll<{ id: string; after_json: string | null }>(
    db,
    `SELECT id, after_json FROM events
      WHERE entity = 'loan' AND entity_id = ? AND action = 'instalment'
        AND undone_by_event_id IS NULL AND undo_of_event_id IS NULL`,
    loanId,
  )) {
    try {
      const paymentId = (JSON.parse(row.after_json ?? "{}") as { id?: unknown }).id;
      if (typeof paymentId === "string") found.set(paymentId, row.id);
    } catch { /* an entry that cannot be read offers nothing */ }
  }
  return found;
}

/** Disbursed less every principal portion recorded against the loan. */
export function outstandingPrincipal(
  db: DB, loanId: string,
  /**
   * WEALTH-15 · At the end of a past day, for a dated net worth snapshot:
   * only the draws and payments dated by then. Omitted means everything.
   */
  asOf?: IsoDate,
): Paise {
  const loan = getLoan(db, loanId);
  if (!loan) return 0;

  const opening = Math.max(0, -(getAccount(db, loan.account_id)?.opening_balance ?? 0));
  // Only draws made since the loan was added; the opening balance already
  // carries whatever was drawn before that.
  const disbursed = recordedDisbursements(db, loanId, asOf);
  const repaid =
    queryOne<{ total: number }>(
      db,
      `SELECT COALESCE(SUM(principal),0) AS total FROM loan_payments
        WHERE loan_id = ? AND date <= ?`,
      loanId, asOf ?? "9999-12-31",
    )?.total ?? 0;
  // LOAN-1 · Instalments due before the loan was added, taken as paid.
  const before = instalmentsBeforeAdded(db, loan, asOf)?.principal ?? 0;

  return Math.max(0, opening + disbursed - repaid - before);
}

/**
 * LOAN-1 · A loan added after its instalments began (weekly 02-12 UI-3).
 *
 * A ₹8,00,000 car loan whose first instalment fell 17 months before it was
 * added, with nothing said about what was owed, showed the whole ₹8,00,000
 * outstanding and "About 60 instalments left", while its own schedule beside
 * it listed 17 instalments already past. The schedule now runs from the first
 * instalment, and the instalments due before the loan was added (strictly
 * before that day; one due on it is the household's to record) are counted
 * as gone:
 *
 * - with no current outstanding, they are taken as paid on schedule, so what
 *   is owed, the instalments left and net worth come from the one schedule
 *   (`assumed`, with the principal and interest they carried);
 * - with one, that figure is what is owed and nothing is assumed about how it
 *   got there, but the instalments left still follow the calendar.
 *
 * Read when needed rather than written as payment rows, so a loan added before
 * this is corrected too, and nothing needs undoing if the loan's dates are.
 * Null — the loan as before — when the first instalment is not yet past at
 * the add date; for a moratorium or a card EMI, which have schedules of their
 * own; when nothing had been drawn by then; and when any payment is recorded
 * before the add date, since then the household is entering that history
 * itself. A re-anchor to the lender's balance is not such history: it is
 * measured against this figure. With no first instalment date, the first is
 * taken as a month after the sanction.
 */
export interface BeforeAdded {
  instalments: number;
  assumed: boolean;
  principal: Paise;
  interest: Paise;
}

export function instalmentsBeforeAdded(db: DB, loan: Loan, asOf?: IsoDate): BeforeAdded | null {
  if (loan.loan_type === "credit-card-emi") return null;
  if (loan.interest_model !== "reducing" && loan.interest_model !== "flat") return null;
  const addedOn = loan.created_at.slice(0, 10) as IsoDate;
  const first = firstInstalmentOf(loan);
  if (first >= addedOn) return null;

  const recordedBefore = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM loan_payments WHERE loan_id = ? AND date < ? AND NOT ${IS_REANCHOR_SQL}`,
    loan.id, addedOn,
  )?.n ?? 0;
  if (recordedBefore > 0) return null;

  const tenure = loan.original_tenure_months ?? loan.tenure_months;
  let instalments = 0;
  while (instalments < tenure) {
    const due = shiftMonths(first, instalments);
    if (due >= addedOn || (asOf !== undefined && due > asOf)) break;
    instalments++;
  }
  if (instalments === 0) return null;

  const openingOwed = Math.max(0, -(getAccount(db, loan.account_id)?.opening_balance ?? 0));
  if (openingOwed > 0) return { instalments, assumed: false, principal: 0, interest: 0 };

  const drawn = recordedDisbursements(db, loan.id, addedOn) + loan.disbursed_at_creation;
  if (drawn <= 0) return null;
  const rate = firstRate(db, loan.id);
  const schedule = loan.interest_model === "flat"
    ? flatSchedule({ principal: drawn, originalPrincipal: drawn, annualFlatPct: rate, months: tenure })
    : buildSchedule({ principal: drawn, annualRatePct: rate, months: tenure });
  const last = schedule.instalments[instalments - 1]!;
  return { instalments, assumed: true, principal: drawn - last.closing, interest: last.cumulativeInterest };
}

/** The first instalment's due date, or a month after the sanction when none was given. */
export function firstInstalmentOf(loan: Pick<Loan, "first_instalment_date" | "sanction_date">): IsoDate {
  return loan.first_instalment_date ?? shiftMonths(loan.sanction_date, 1);
}

// ---------------------------------------------------------------------------
// Projections and metrics
// ---------------------------------------------------------------------------

export interface LoanProjection {
  loan: Loan;
  outstanding: Paise;
  disbursed: Paise;
  undrawn: Paise;
  ratePct: number;
  emi: Paise;
  /** R15: interest-only, while the loan is not yet fully drawn or in moratorium. */
  preEmi: Paise | null;
  /** R16 M3/M4 · Present only while a moratorium loan is still in its moratorium. */
  moratorium: {
    months: number;
    capitalised: boolean;
    /** M4 · interest rolled into principal — the cost of not paying now. */
    capitalisedInterest: Paise;
    /** M3 · total interest serviced across the moratorium. */
    totalServiced: Paise;
    /** What the EMI phase amortises against. */
    balanceAtRepaymentStart: Paise;
  } | null;
  schedule: Schedule;
  /** R17.3: the schedule as at origination, so savings are measurable. */
  baseline: Schedule;
  metrics: LifetimeMetrics;
  /**
   * R18.4 · Drift, and null when there is nothing to measure against.
   *
   * Drift is the projection diverging from the *lender's* balance (R18.8).
   * Comparing the projection to our own ledger instead would report every
   * extra payment as drift — that is the household paying more on purpose,
   * not the projection going wrong.
   */
  driftAmount: Paise | null;
  driftMaterial: boolean;
  driftAsOf: IsoDate | null;
  /** M2 only — the rate a flat quote really is. */
  equivalentReducingRatePct: number | null;
  /**
   * EMI-GST-1 · Card EMIs only: the GST on the interest of the next projected
   * instalment, and on all of the remaining ones, each rounded to the paisa as
   * the issuer posts it. Null for any other loan, whose interest carries none.
   */
  interestGst: { next: Paise; remaining: Paise } | null;
  /** LOAN-1 · Instalments due before the loan was added, counted as gone. */
  beforeAdded: BeforeAdded | null;
}

export function projectLoan(db: DB, loanId: string): LoanProjection | null {
  const loan = getLoan(db, loanId);
  if (!loan) return null;

  const disbursed = totalDisbursed(db, loanId);
  const principalBase = principalBaseOf(db, loan);
  const flat = loan.interest_model === "flat";
  const outstanding = outstandingPrincipal(db, loanId);
  const rate = currentRate(db, loanId);

  const payments = listPayments(db, loanId);
  const paidInterest = payments.reduce((sum, p) => sum + p.interest, 0);
  // LOANS-1 · Interest added to the principal is owed, not repaid.
  const paidPrincipal = payments
    .filter((p) => !isMoratoriumCapitalisation(p))
    .reduce((sum, p) => sum + p.principal, 0);
  const charges = payments.filter((p) => p.kind === "charge").reduce((sum, p) => sum + p.amount, 0);

  // LOAN-1 · Instalments due before the loan was added are gone too.
  const beforeAdded = instalmentsBeforeAdded(db, loan);
  const instalmentsPaid = payments.filter(repaysAnInstalment).length + (beforeAdded?.instalments ?? 0);
  const remainingMonths = Math.max(1, loan.tenure_months - instalmentsPaid);

  /*
   * LOAN-1 · With what was owed given at the add date, the baseline is that
   * figure over the instalments then left, not over the whole tenure: against
   * the whole tenure the 17 months already gone read as interest "saved".
   */
  const givenPart = beforeAdded && !beforeAdded.assumed ? beforeAdded.instalments : 0;
  const baselineDated = loan.first_instalment_date
    ? { firstInstalmentDate: loan.first_instalment_date, instalmentsBefore: givenPart }
    : {};
  const baselineMonths = Math.max(1, (loan.original_tenure_months ?? loan.tenure_months) - givenPart);
  const baseline =
    principalBase > 0 && flat
      ? flatSchedule({
          principal: principalBase, originalPrincipal: principalBase,
          annualFlatPct: firstRate(db, loanId),
          months: baselineMonths,
          ...baselineDated,
        })
    : principalBase > 0
      ? buildSchedule({
          principal: principalBase,
          annualRatePct: firstRate(db, loanId),
          // The loan as first scheduled — not as it stands after a prepayment
          // shortened it, or a rate reset taken by instalment stretched it.
          months: baselineMonths,
          ...baselineDated,
        })
      : emptySchedule();

  // R16 M3/M4 · A loan still in its moratorium amortises against the balance the
  // moratorium leaves behind — the original principal if interest is serviced,
  // or the grown principal if it is capitalised. Once repayment has begun (a
  // recorded instalment), the moratorium is history and the live outstanding
  // governs.
  const inMoratorium =
    (loan.interest_model === "moratorium-serviced" ||
      loan.interest_model === "moratorium-capitalised") &&
    loan.moratorium_months > 0 &&
    instalmentsPaid === 0;

  const moratoriumOutcome = inMoratorium && outstanding > 0
    ? moratorium({
        principal: outstanding,
        annualRatePct: rate,
        moratoriumMonths: loan.moratorium_months,
        repaymentMonths: loan.tenure_months,
        capitalise: loan.interest_model === "moratorium-capitalised",
      })
    : null;

  const scheduleprincipal = moratoriumOutcome?.balanceAtRepaymentStart ?? outstanding;
  const scheduleMonths = moratoriumOutcome ? loan.tenure_months : remainingMonths;

  /*
   * EXTRA-1 · An instalment the borrower chose to keep is the instalment, not
   * whatever the outstanding over the whole months left works out to. It runs
   * a reducing-balance loan down from here; the schedule's last month is
   * whatever remains. It stops holding on the day a rate change taken by
   * keeping the tenure applies, and it is never allowed to fall below the
   * month's interest (a rate rise recorded outside those choices), where it
   * would never clear the loan — then the tenure prices it as before.
   */
  const pinned =
    loan.emi_pinned !== null && loan.emi_pinned > 0 &&
    (loan.emi_pinned_until === null || todayIST() < loan.emi_pinned_until) &&
    !flat && !moratoriumOutcome && outstanding > 0 &&
    loan.emi_pinned > outstanding * (rate / 1200)
      ? loan.emi_pinned
      : null;

  /*
   * R16 M2 · A flat-rate loan runs to its own schedule — the same interest on
   * the original principal every month — not a reducing-balance one at the
   * flat rate, which understated both the EMI (₹8,884.88 against ₹9,333.33 on
   * ₹1,00,000 at 12% flat for a year) and the interest (₹6,618.55 against
   * ₹12,000). The EMI below and the envelope target that follows it come
   * from this same schedule.
   */
  /*
   * LOANS-2 · The schedule is what is left, so its first row is the next
   * instalment: the first instalment date moved on by those already paid.
   * Dated from the first instalment itself, a loan three EMIs in showed its
   * next one months in the past, closed three months early, and the cashflow
   * calendar dropped its last three instalments.
   */
  const dated = loan.first_instalment_date
    ? { firstInstalmentDate: loan.first_instalment_date, instalmentsBefore: instalmentsPaid }
    : {};
  const schedule =
    outstanding > 0 && flat && !moratoriumOutcome
      ? flatSchedule({
          principal: outstanding, originalPrincipal: principalBase || outstanding,
          annualFlatPct: rate, months: scheduleMonths,
          ...dated,
        })
    : outstanding > 0
      ? buildSchedule({
          principal: scheduleprincipal,
          annualRatePct: rate,
          months: scheduleMonths,
          ...(pinned !== null ? { emi: pinned } : {}),
          ...dated,
        })
      : emptySchedule();

  // R15.1: while undrawn, the obligation is interest on what has been drawn.
  const fullyDrawn = disbursed >= loan.sanctioned || disbursed === 0;

  const statement = latestStatement(db, loanId);
  /*
   * DEBUG-LOANS-2 · Measured on the statement's own date. Today's outstanding
   * against a balance from months ago reported every instalment paid since as
   * drift — a statement that matched to the paisa read "the app is lower by
   * ₹5,167" after the next EMI, and more each month after.
   */
  const driftResult = statement
    ? drift(outstandingPrincipal(db, loanId, statement.as_of), statement.lender_outstanding)
    : null;

  const interestGst = loan.loan_type === "credit-card-emi"
    ? { next: gstOnInterest(schedule.instalments[0]?.interest ?? 0), remaining: scheduleGst(schedule) }
    : null;

  return {
    loan,
    outstanding,
    disbursed,
    undrawn: Math.max(0, loan.sanctioned - disbursed),
    ratePct: rate,
    emi: moratoriumOutcome
      ? moratoriumOutcome.emiAfter
      : outstanding > 0
        ? (flat ? schedule.finalEmi : pinned ?? emiFor(outstanding, rate, remainingMonths))
        : 0,
    // During a moratorium the monthly obligation is the servicing (M3) or the
    // drawn-amount pre-EMI (an under-construction loan). Capitalised (M4) pays
    // nothing now, which is exactly what makes it expensive later.
    preEmi: moratoriumOutcome
      ? (moratoriumOutcome.monthlyInterest > 0 ? moratoriumOutcome.monthlyInterest : null)
      : fullyDrawn ? null : preEmi(disbursed, rate),
    moratorium: moratoriumOutcome
      ? {
          months: loan.moratorium_months,
          capitalised: loan.interest_model === "moratorium-capitalised",
          capitalisedInterest: moratoriumOutcome.capitalisedInterest,
          totalServiced: moratoriumOutcome.totalServiced,
          balanceAtRepaymentStart: moratoriumOutcome.balanceAtRepaymentStart,
        }
      : null,
    schedule,
    baseline,
    metrics: lifetimeMetrics({
      disbursed: principalBase,
      actualInterestPaid: paidInterest,
      // LOAN-1 · Taken as paid on schedule: principal off the debt, and the
      // interest they carried counted with the projected, never as paid.
      actualPrincipalRepaid: paidPrincipal + (beforeAdded?.principal ?? 0),
      projectedRemainingInterest: schedule.totalInterest + (beforeAdded?.interest ?? 0),
      baselineInterest: baseline.totalInterest,
      // B51: both sides must come from the same derivation. Hardcoding
      // `loan.tenure_months` here while `projectedMonths` derived from the
      // schedule meant a loan with nothing drawn — empty schedule, zero
      // projected months — reported `tenure_months` instalments "saved" (240 on
      // a fresh 20-year loan). `baseline.months` is 0 for an undrawn loan, so
      // the two agree and the phantom saving disappears.
      baselineMonths: baseline.months + givenPart,
      projectedMonths: instalmentsPaid + schedule.months,
      // EMI-GST-1 · GST already charged is among the charges; what is still to
      // come on the schedule is a cost of borrowing as much as the interest is.
      fees: charges + (interestGst?.remaining ?? 0),
      fromDate: loan.history_from,
    }),
    driftAmount: driftResult?.amount ?? null,
    driftMaterial: driftResult?.material ?? false,
    driftAsOf: statement?.as_of ?? null,
    equivalentReducingRatePct:
      loan.interest_model === "flat" && principalBase > 0
        ? flatRateLoan(principalBase, rate, loan.original_tenure_months ?? loan.tenure_months)
            .equivalentReducingRatePct
        : null,
    interestGst,
    beforeAdded,
  };
}

/**
 * One of the tenure's instalments: a payment of kind "instalment" that repays
 * some principal. Interest alone — serviced through a moratorium, or pre-EMI on
 * a loan still being drawn — uses up no month of the tenure and does not begin
 * repayment; counted as one, the first serviced month ended the moratorium and
 * each after it took a month off a repayment the lender had not started.
 */
function repaysAnInstalment(p: Pick<LoanPayment, "kind" | "principal">): boolean {
  return p.kind === "instalment" && p.principal > 0;
}

/**
 * What the loan's lifetime figures are measured from: the amount owed when it
 * was added for a mid-life loan (R22.3 — origination is unknown), otherwise
 * what has been drawn. A flat-rate loan's interest is charged on this.
 */
function principalBaseOf(db: DB, loan: Loan): Paise {
  const openingOwed = Math.max(0, -(getAccount(db, loan.account_id)?.opening_balance ?? 0));
  return openingOwed > 0 ? openingOwed : totalDisbursed(db, loan.id);
}

function firstRate(db: DB, loanId: string): number {
  return listRatePeriods(db, loanId)[0]?.annual_rate_pct ?? 0;
}

function emptySchedule(): Schedule {
  return {
    instalments: [], totalInterest: 0, months: 0, finalEmi: 0, totalRepaid: 0, closesOn: null,
  };
}

/** R18.6 · Re-anchor the projection from the lender's balance. */
export function reanchorToLenderBalance(
  db: DB, actor: Actor,
  input: { loanId: string; lenderOutstanding: Paise; asOf: IsoDate },
): void {
  transact(db, () => {
    // DEBUG-LOANS-3 · The correction is the gap on the lender's date. Today's
    // balance put back every principal repaid since that date.
    const projected = outstandingPrincipal(db, input.loanId, input.asOf);
    const difference = projected - input.lenderOutstanding;
    if (difference === 0) return;

    // R18.7: recorded history and lifetime interest paid are untouched. The
    // adjustment is a principal-only correction to the forward projection.
    const paymentId = newId();
    execute(
      db,
      `INSERT INTO loan_payments
         (id,loan_id,date,amount,principal,interest,estimated,kind,note,created_at,created_by)
       VALUES (?,?,?,?,?,0,0,'charge',?,?,?)`,
      paymentId, input.loanId, input.asOf, 0, difference,
      `Re-anchored to the lender's balance of ${formatPaise(input.lenderOutstanding)}`,
      nowIST(), actor.memberId,
    );

    appendEvent(db, actor, {
      entity: "loan", entityId: input.loanId, action: "reanchor",
      before: { outstanding: projected }, after: { paymentId, outstanding: input.lenderOutstanding },
      summary:
        `Re-anchored the projection to the lender's ${formatPaise(input.lenderOutstanding)} ` +
        `as of ${formatDate(input.asOf)} — a difference of ${formatPaise(difference)}. ` +
        `Recorded history and lifetime interest are unchanged.`,
    });
  });
}

/** R21 · Closure, with the summary R21.2 requires. */
// ---------------------------------------------------------------------------
// TAX-1 · What the house is used for
// ---------------------------------------------------------------------------

export type PropertyUse = "self-occupied" | "let-out";

/**
 * Says what the house a loan paid for is used for, which is what decides
 * whether its interest goes into the tax estimate: a self-occupied house's
 * does, capped; a let-out house's is shown and not deducted, since the rent
 * it would be set against is not modelled. Null clears it.
 */
export function setLoanPropertyUse(
  db: DB, actor: Actor, loanId: string, use: PropertyUse | null,
): void {
  if (use !== null && use !== "self-occupied" && use !== "let-out") {
    throw new Refusal("Choose lived in, let out, or neither.");
  }
  transact(db, () => {
    const loan = getLoan(db, loanId);
    if (!loan) throw new Missing("That loan does not exist.");
    if (loan.property_use === use) return;
    execute(db, `UPDATE loans SET property_use = ? WHERE id = ?`, use, loanId);
    appendEvent(db, actor, {
      entity: "loan", entityId: loanId, action: "property-use",
      before: { property_use: loan.property_use }, after: { property_use: use },
      summary: use === null
        ? `Said ${loan.nickname || loan.lender} is for no house the tax estimate counts`
        : `Said ${loan.nickname || loan.lender} is for a house that is ${use === "self-occupied" ? "lived in" : "let out"}`,
    });
  });
}

export function closeLoan(
  db: DB, actor: Actor,
  input: {
    loanId: string;
    date: IsoDate;
    settlement?: Paise;
    /**
     * `06` §7.4 / R19.5 · Foreclosing usually costs something — a percentage of
     * the outstanding on a personal loan, a flat fee on a card EMI. It is a real
     * cost of the borrowing and must be recordable, or the prepayment decision is
     * made against a saving that is larger than the one actually available.
     */
    foreclosureCharge?: Paise;
    /** Where the charge is budgeted, and which account it is paid from. */
    chargeCategoryId?: string | null;
    chargeAccountId?: string | null;
    /**
     * Which account the settlement is paid from. Falls back to the charge's
     * account (the settle form has one "Paid from"), then to the loan's
     * repayment account.
     */
    settlementAccountId?: string | null;
  },
): LifetimeMetrics {
  return transact(db, () => {
    const projection = projectLoan(db, input.loanId);
    if (!projection) throw new Missing("That loan does not exist.");
    refuseIfClosed(projection.loan);

    let chargePaymentId: string | null = null;
    if (input.foreclosureCharge && input.foreclosureCharge > 0) {
      if (!input.chargeAccountId) {
        throw new Refusal(
          "Say which account the foreclosure charge came out of — a cost with no " +
          "account behind it is a figure nobody paid.",
        );
      }
      refuseOtherCurrency(db, projection.loan, input.chargeAccountId);
      const chargeTx = createTransaction(db, actor, {
        accountId: input.chargeAccountId,
        amount: -input.foreclosureCharge as Paise,
        date: input.date,
        categoryId: input.chargeCategoryId ?? null,
        payeeName: projection.loan.lender,
        memo: `Foreclosure charge — ${projection.loan.nickname || projection.loan.lender}`,
        cleared: true,
      });
      /*
       * ENG-12 · And a charge row on the loan, as a prepayment charge has, so
       * the loan's lifetime fees and cost of borrowing include it. It was only
       * the bank transaction, and the loan's own figures never saw it. Filed
       * where the person chose (not the loan's envelope), so it is written here
       * rather than through recordInstalment; undoing the close removes it.
       */
      chargePaymentId = newId();
      execute(
        db,
        `INSERT INTO loan_payments
           (id,loan_id,date,amount,principal,interest,estimated,kind,transaction_id,loan_transaction_id,
            note,created_at,created_by)
         VALUES (?,?,?,?,0,0,0,'charge',?,NULL,?,?,?)`,
        chargePaymentId, input.loanId, input.date, input.foreclosureCharge, chargeTx.id,
        "Foreclosure charge", nowIST(), actor.memberId,
      );
    }

    /*
     * WEALTH-20 · A loan closes at nil, or by being settled. With neither, the
     * route closed a ₹5,00,000 loan on request: no payment, no waiver, and the
     * debt simply left net worth. The page only offers "Close it" at zero; the
     * server now holds the same line.
     */
    if (!(input.settlement && input.settlement > 0) && projection.outstanding > 0) {
      throw new Refusal(
        `${formatPaise(projection.outstanding)} is still outstanding on this loan. ` +
        `Settle it — say what was paid, and anything the lender waived is recorded as waived — ` +
        `rather than closing it with the debt still on it.`,
      );
    }

    if (input.settlement && input.settlement > 0) {
      /*
       * The settlement is real money and moves like any other loan payment:
       * out of a budget account, filed to the loan's payment envelope, and
       * onto the loan account. It used to be recorded with no account at all,
       * so a ₹40,000 settlement left the bank balance exactly where it was.
       *
       * And a settlement below the outstanding is a waiver, not negative
       * interest. Settling ₹50,000 outstanding for ₹40,000 booked principal
       * ₹50,000 and interest −₹10,000, which the interest certificate report
       * then netted against the year's real interest. Now it is ₹40,000 of
       * principal paid, and the ₹10,000 shortfall a separate row of principal
       * the lender forgave: no money, no interest, and the outstanding at nil.
       * Paid + forgiven = outstanding, always; interest is only ever what was
       * paid above it.
       */
      const fromAccountId =
        input.settlementAccountId ?? input.chargeAccountId ?? projection.loan.repayment_account_id;
      if (!fromAccountId) {
        throw new Refusal(
          "Say which account the settlement was paid from — a settlement with no " +
          "account behind it is money nobody paid.",
        );
      }
      const outstanding = projection.outstanding;
      const principalPaid = Math.min(input.settlement, outstanding) as Paise;
      const interest = Math.max(0, input.settlement - outstanding) as Paise;
      recordInstalment(db, actor, {
        loanId: input.loanId,
        date: input.date,
        amount: input.settlement,
        principal: principalPaid,
        interest,
        fromAccountId,
        kind: "foreclosure",
        note: "Foreclosure settlement",
      });

      const forgiven = outstanding - principalPaid;
      if (forgiven > 0) {
        // Not through recordInstalment: nothing was paid, so there is no
        // amount and no transaction from a budget account. The loan account
        // is credited so its balance, like the outstanding, ends at nil.
        const loan = projection.loan;
        const waived = createTransaction(db, actor, {
          accountId: loan.account_id,
          amount: forgiven as Paise,
          date: input.date,
          memo: `${loan.nickname || loan.lender} — principal waived at settlement`,
          cleared: true,
        });
        execute(
          db,
          `INSERT INTO loan_payments
             (id,loan_id,date,amount,principal,interest,estimated,kind,transaction_id,loan_transaction_id,
              note,created_at,created_by)
           VALUES (?,?,?,0,?,0,0,'foreclosure',NULL,?,?,?,?)`,
          newId(), input.loanId, input.date, forgiven, waived.id,
          `Principal waived at settlement: ${formatPaise(forgiven as Paise)}`,
          nowIST(), actor.memberId,
        );
      }
    }

    execute(db, `UPDATE loans SET closed_at = ? WHERE id = ?`, nowIST(), input.loanId);
    execute(db, `UPDATE accounts SET closed_at = ? WHERE id = ?`, nowIST(), projection.loan.account_id);

    /*
     * BUDGET-27 · A closed loan has no instalment, so its envelope has no
     * target. syncLoanPaymentTarget put the EMI there and nothing took it off:
     * a loan settled in full read "₹4,442.44 underfunded" every month after,
     * and Auto-assign funded an EMI to a lender who was owed nothing. The
     * target is kept on the event so reopening the loan puts it back.
     */
    const payment = paymentCategoryForLoan(db, input.loanId);
    const target = payment
      ? queryOne(db, `SELECT * FROM targets WHERE category_id = ?`, payment.id)
      : null;
    if (payment) clearTarget(db, actor, payment.id);

    appendEvent(db, actor, {
      entity: "loan", entityId: input.loanId, action: "close",
      before: target ? { target } : undefined,
      after: { ...projection.metrics, ...(chargePaymentId ? { chargePaymentId } : {}) },
      summary:
        `Closed the ${projection.loan.lender} loan — ` +
        `${formatPaise(projection.metrics.interestPaid)} of interest paid over its life` +
        (projection.metrics.emisSaved > 0
          ? `, ${projection.metrics.emisSaved} instalments saved`
          : ""),
    });

    return projection.metrics;
  });
}

/**
 * Remove a loan outright: its rates, its payment envelope and its tracking
 * account. Refused, with the reason, while anything else points at any of them.
 */
function removeLoan(db: DB, id: string, loan: Pick<Loan, "account_id">): void {
  const category = queryOne<{ payment_category_id: string | null }>(
    db, `SELECT payment_category_id FROM loans WHERE id = ?`, id,
  )?.payment_category_id ?? null;

  /*
   * D10 · Removing a loan removes its account and its payment envelope, and
   * anything since that points at any of the three has to stop it: the EMI
   * plan's instalments, a disbursement, money assigned to the envelope. The
   * old handler also deleted the envelope before the loan that names it and
   * left the envelope's target behind, so it hit a foreign key every time —
   * a 500, where the household needed a sentence.
   */
  const dependants = [
    ...dependantsOf(db, "loans", id, {
      own: ["loan_rates.loan_id"],
      words: {
        loan_disbursements: "a disbursement", loan_payments: "payments",
        loan_statements: "statements",
      },
    }),
    ...dependantsOf(db, "accounts", loan.account_id, {
      own: ["loans.account_id", "categories.payment_account_id", "cards.account_id"],
      words: { transactions: "transactions", schedules: "schedules" },
    }),
    ...(category
      ? dependantsOf(db, "categories", category, {
          own: ["loans.payment_category_id", "targets.category_id", "assignments.category_id"],
          words: { transactions: "spending filed to its envelope", schedules: "schedules" },
        })
      : []),
  ];
  const assigned = category
    ? queryOne<{ n: number }>(
        db, `SELECT COUNT(*) AS n FROM assignments WHERE category_id = ? AND amount <> 0`, category,
      )?.n ?? 0
    : 0;
  if (assigned > 0) dependants.push("money assigned to its envelope");
  if (dependants.length > 0) {
    throw new Refusal(
      `This loan already has ${[...new Set(dependants)].join(", ")}, so removing it would ` +
      `leave those pointing at nothing. Close the loan instead — its history stays.`,
    );
  }

  execute(db, `DELETE FROM loan_rates WHERE loan_id = ?`, id);
  execute(db, `DELETE FROM loans WHERE id = ?`, id);
  if (category) {
    execute(db, `DELETE FROM assignments WHERE category_id = ?`, category);
    execute(db, `DELETE FROM targets WHERE category_id = ?`, category);
    execute(db, `DELETE FROM categories WHERE id = ?`, category);
  }
  execute(db, `DELETE FROM accounts WHERE id = ?`, loan.account_id);
}

/**
 * EXTRA-1 · Put back the instalment a loan was keeping before a prepayment or a
 * rate change moved it. An event from before the pin existed carries neither
 * key, and leaves the loan as it stands.
 */
function restorePin(db: DB, loanId: string, before: Record<string, unknown>): void {
  if (!("emi_pinned" in before)) return;
  const pinned = typeof before.emi_pinned === "number" ? before.emi_pinned : null;
  const until = typeof before.emi_pinned_until === "string" ? before.emi_pinned_until : null;
  execute(db, `UPDATE loans SET emi_pinned = ?, emi_pinned_until = ? WHERE id = ?`, pinned, until, loanId);
}

registerUndoHandler("loan", (db, event, actor) => {
  if (event.action === "create") {
    removeLoan(db, event.entityId!, event.after as Loan);
    return `Removed the loan that was added`;
  }
  /*
   * WEALTH-21 · Everything else a loan records, reversed for real or refused.
   *
   * This handler knew "create" and "close" and answered every other action with
   * "Reversed a change to the loan" while touching nothing — so undoing a ₹5,000
   * instalment was logged as undone (and could never be undone again) while the
   * payment, the bank debit and the ₹96,000 outstanding all stayed. A log that
   * says a thing was reversed when it was not is worse than one that refuses.
   * Each action now removes exactly what it wrote, found by the ids its event
   * carries; an event from before it carried them is refused with a sentence.
   */
  const id = event.entityId!;
  const after = (event.after ?? {}) as Record<string, unknown>;
  const before = (event.before ?? {}) as Record<string, unknown>;
  const loan = getLoan(db, id);
  if (!loan) throw new UndoRefused("That loan no longer exists.");
  const tooOld = (what: string) =>
    new UndoRefused(
      `That ${what} was recorded before undo could reverse it, so it cannot be taken back ` +
      `from here. Record the correction on the loan instead.`,
    );

  /*
   * WEALTH-31 (09-12-2026) · A draw or a re-anchor changes what is owed, and a
   * closed loan is in no total: undoing a ₹2,00,000 draw after the loan was
   * settled took the money out of the bank and net worth fell by it, the
   * overpaid settlement on no line. As for an instalment, the close goes first.
   */
  if ((event.action === "disburse" || event.action === "reanchor") && loan.closed_at) {
    throw new UndoRefused(
      `The loan has been closed since. Undo the close first, then this ${event.action === "disburse" ? "draw" : "re-anchor"}.`,
    );
  }

  if (event.action === "close") {
    /*
     * Reopen both halves. closeLoan closes the loan *and* its tracking account;
     * reopening only the loan left the account closed, so the reopened loan
     * dropped out of every account list. The principal waived at settlement
     * was part of closing and goes with it; the settlement payment and any
     * charge have their own entries in the log and are undone there.
     */
    for (const waiver of queryAll<{ id: string; loan_transaction_id: string | null }>(
      db,
      `SELECT id, loan_transaction_id FROM loan_payments
        WHERE loan_id = ? AND kind = 'foreclosure' AND amount = 0`,
      id,
    )) {
      execute(db, `DELETE FROM loan_payments WHERE id = ?`, waiver.id);
      eraseTransaction(db, waiver.loan_transaction_id);
    }
    // ENG-12 · The foreclosure charge's row on the loan was part of closing too;
    // its bank transaction has its own entry and can be undone after this.
    if (typeof after.chargePaymentId === "string") {
      execute(db, `DELETE FROM loan_payments WHERE id = ? AND kind = 'charge'`, after.chargePaymentId);
    }
    execute(db, `UPDATE loans SET closed_at = NULL WHERE id = ?`, id);
    execute(db, `UPDATE accounts SET closed_at = NULL WHERE id = ?`, loan.account_id);
    // BUDGET-27 · The instalment the envelope was asked for, back as it was.
    const target = (event.before as { target?: Record<string, unknown> } | undefined)?.target;
    if (target) {
      execute(
        db,
        `INSERT OR REPLACE INTO targets (${Object.keys(target).join(",")})
         VALUES (${Object.keys(target).map(() => "?").join(",")})`,
        ...(Object.values(target) as (string | number | null)[]),
      );
    }
    syncLoanPaymentTarget(db, actor, id);
    return `Reopened the loan and its account. A settlement payment stays recorded until you undo it too`;
  }

  if (event.action === "instalment") {
    const recorded = after as Partial<LoanPayment>;
    const payment = recorded.id
      ? queryOne<LoanPayment>(db, `SELECT * FROM loan_payments WHERE id = ?`, recorded.id)
      : null;
    if (!payment) throw new UndoRefused("That payment has already been removed.");
    if (loan.closed_at) {
      throw new UndoRefused("The loan has been closed since. Undo the close first, then this payment.");
    }
    // Paid from an account, but from before the loan leg was kept (0053 could
    // not pair it): removing the bank side alone would leave the credit behind.
    if (payment.transaction_id && payment.principal > 0 && !payment.loan_transaction_id) {
      throw tooOld("payment");
    }
    /*
     * LOANS-1 · The first EMI of a capitalised moratorium added the interest to
     * the loan; taking the EMI back takes that with it, so recording it again
     * adds it once. Two things built on the grown balance since stop that: a
     * later instalment (it would then be the first, and nothing would add the
     * interest back) and a re-anchor (its correction was measured against the
     * balance with the interest in). Those are undone first.
     */
    const capitalisation = typeof after.capitalisationId === "string"
      ? queryOne<{ rowid: number; loan_transaction_id: string | null }>(
          db, `SELECT rowid, loan_transaction_id FROM loan_payments WHERE id = ?`, after.capitalisationId,
        )
      : null;
    if (capitalisation) {
      const since = queryOne<{ repaid: number; reanchored: number }>(
        db,
        `SELECT COALESCE(SUM(kind = 'instalment' AND principal > 0 AND id <> ?), 0) AS repaid,
                COALESCE(SUM(${IS_REANCHOR_SQL}), 0) AS reanchored
           FROM loan_payments WHERE loan_id = ? AND rowid > ?`,
        payment.id, id, capitalisation.rowid,
      )!;
      if (since.reanchored > 0) {
        throw new UndoRefused(
          "The loan was re-anchored to the lender's balance after this instalment, and that balance " +
          "included the moratorium interest it added. Undo the re-anchor first, then this instalment.",
        );
      }
      if (since.repaid > 0) {
        throw new UndoRefused(
          "This instalment began repayment and added the moratorium interest to the loan, and later " +
          "instalments were recorded on that balance. Undo those first, then this one.",
        );
      }
      execute(db, `DELETE FROM loan_payments WHERE id = ?`, after.capitalisationId as string);
      eraseTransaction(db, capitalisation.loan_transaction_id);
    }
    // EMI-GST-1 · The GST charged on its interest goes with it.
    if (typeof after.gstPaymentId === "string") {
      const gst = queryOne<{ transaction_id: string | null }>(
        db, `SELECT transaction_id FROM loan_payments WHERE id = ?`, after.gstPaymentId,
      );
      if (gst) {
        execute(db, `DELETE FROM loan_payments WHERE id = ?`, after.gstPaymentId);
        eraseTransaction(db, gst.transaction_id);
      }
    }
    execute(db, `DELETE FROM loan_payments WHERE id = ?`, payment.id);
    eraseTransaction(db, payment.transaction_id);
    eraseTransaction(db, payment.loan_transaction_id);
    // A prepayment taken as a shorter tenure moved it; put it back.
    if (payment.kind === "prepayment" && typeof before.tenure_months === "number") {
      execute(db, `UPDATE loans SET tenure_months = ? WHERE id = ?`, before.tenure_months, id);
    }
    // EXTRA-1 · …and the instalment it kept, or let go, likewise.
    if (payment.kind === "prepayment") restorePin(db, id, before);
    syncLoanPaymentTarget(db, actor, id);
    const what = {
      instalment: "instalment", prepayment: "prepayment", extra: "payment", charge: "charge",
      foreclosure: "settlement payment",
    }[payment.kind];
    return `Removed the ${formatPaise(payment.amount)} ${what} of ${formatDate(payment.date)}` +
      (typeof after.gstPaymentId === "string" ? ` and the GST on its interest` : "") +
      `, and the money it moved`;
  }

  if (event.action === "rate-change") {
    if (typeof after.id !== "string") throw tooOld("rate change");
    execute(db, `DELETE FROM loan_rates WHERE id = ?`, after.id);
    if (typeof before.tenure_months === "number" && after.tenure_months !== before.tenure_months) {
      execute(db, `UPDATE loans SET tenure_months = ? WHERE id = ?`, before.tenure_months, id);
    }
    restorePin(db, id, before);
    syncLoanPaymentTarget(db, actor, id);
    return `Removed the rate change to ${String(after.rate)}%`;
  }

  if (event.action === "property-use") {
    const was = (before.property_use ?? null) as PropertyUse | null;
    execute(db, `UPDATE loans SET property_use = ? WHERE id = ?`, was, id);
    return `Put back what the house is used for`;
  }

  if (event.action === "reanchor") {
    if (typeof after.paymentId !== "string") throw tooOld("re-anchor");
    execute(db, `DELETE FROM loan_payments WHERE id = ?`, after.paymentId);
    syncLoanPaymentTarget(db, actor, id);
    return `Removed the re-anchor to the lender's balance`;
  }

  if (event.action === "statement") {
    if (typeof after.id !== "string") throw tooOld("lender statement");
    execute(db, `DELETE FROM loan_statements WHERE id = ?`, after.id);
    return `Removed the lender statement`;
  }

  if (event.action === "disburse") {
    if (typeof after.id !== "string" || !Array.isArray(after.transactionIds)) throw tooOld("disbursement");
    execute(db, `DELETE FROM loan_disbursements WHERE id = ?`, after.id);
    for (const leg of after.transactionIds as string[]) eraseTransaction(db, leg);
    syncLoanPaymentTarget(db, actor, id);
    return `Removed the ${formatPaise(after.amount as Paise)} disbursement`;
  }

  if (event.action === "convert-to-emi") {
    /*
     * MONEY-CORE-24 · Undoing a conversion takes the whole of it back: the plan,
     * the credit it put on the card, the fee, and the money it moved from the
     * card's envelope to the plan's. That is the only way a conversion made by
     * mistake — the same charge twice — can be put right from the log.
     */
    if (!("feeTransactionId" in after)) throw tooOld("conversion");
    // DECA-3 · The fee's own charge row is part of the conversion, not an instalment since.
    const feeChargeId = (after.feeChargeId ?? null) as string | null;
    if (queryOne<{ n: number }>(
      db, `SELECT COUNT(*) AS n FROM loan_payments WHERE loan_id = ? AND id IS NOT ?`, id, feeChargeId,
    )!.n > 0) {
      throw new UndoRefused(
        "Instalments have been recorded against this plan since. Undo those first, or close the plan.",
      );
    }
    for (const draw of listDisbursements(db, id)) {
      const legs = queryOne<{ after_json: string | null }>(
        db,
        `SELECT after_json FROM events
          WHERE entity = 'loan' AND entity_id = ? AND action = 'disburse' AND after_json LIKE ?`,
        id, `%${draw.id}%`,
      );
      const ids = (legs?.after_json ? JSON.parse(legs.after_json).transactionIds : null) as string[] | null;
      if (!Array.isArray(ids)) throw tooOld("conversion");
      execute(db, `DELETE FROM loan_disbursements WHERE id = ?`, draw.id);
      for (const leg of ids) eraseTransaction(db, leg);
    }
    if (feeChargeId) execute(db, `DELETE FROM loan_payments WHERE id = ?`, feeChargeId);
    eraseTransaction(db, after.feeTransactionId as string | null);
    const moved = after.moved as { month: MonthKey; fromCategoryId: string; toCategoryId: string; amount: Paise } | null;
    if (moved) {
      /*
       * DEC-W23-12 · Only what the plan's envelope still holds of it. When the
       * envelope move had been undone on its own, moving the whole amount back
       * again took the plan's envelope below nil and the conversion was then
       * refused as "already has money assigned to its envelope", with nothing
       * assigned and no way to undo it short of redoing the move by hand.
       */
      const held = Math.max(0, getAssigned(db, moved.month, moved.toCategoryId));
      const back = Math.min(moved.amount, held) as Paise;
      if (back > 0) {
        moveMoney(db, actor, {
          month: moved.month, fromCategoryId: moved.toCategoryId, toCategoryId: moved.fromCategoryId,
          amount: back,
        });
      }
    }
    removeLoan(db, id, loan);
    return `Took back the conversion to EMI: the plan, the card credit and the fee`;
  }

  throw new UndoRefused("That change to the loan cannot be undone from here.");
});

/** Where the household's monthly obligations sit, for the debt overview (F18.16). */
export interface DebtRow {
  name: string;
  /**
   * `other` is a debt with no schedule behind it — money owed to somebody you
   * know, or an amount stated by hand and revalued. It has no rate and no
   * monthly obligation, which is exactly why it is not a loan; leaving it out
   * of a table headed "Everything you owe" made that heading false.
   */
  kind: "loan" | "card" | "other";
  balance: Paise;
  ratePct: number | null;
  monthlyObligation: Paise;
  monthsRemaining: number | null;
  /** H2 · Whose debt it is; null means the household's, jointly. */
  holderName: string | null;
}

export function debtOverview(db: DB, viewerMemberId?: string | null): DebtRow[] {
  const rows: DebtRow[] = [];

  /*
   * H2 / H2.2 · Whose each debt is, and whose to leave out.
   *
   * "Everything you owe" is a total, so a private loan belonging to somebody else
   * must not be in it — a total including it publishes the amount by subtraction,
   * the same reasoning that governs accounts.
   */
  const holders = new Map(
    queryAll<{ id: string; holder_member_id: string | null; name: string | null }>(
      db,
      `SELECT a.id, a.holder_member_id, m.name
         FROM accounts a LEFT JOIN members m ON m.id = a.holder_member_id`,
    ).map((r) => [r.id, r.name]),
  );

  for (const loan of listLoans(db, { viewerMemberId })) {
    const projection = projectLoan(db, loan.id);
    if (!projection) continue;
    rows.push({
      name: loan.nickname || `${loan.lender} ${LOAN_TYPE_LABELS[loan.loan_type].toLowerCase()}`,
      kind: "loan",
      balance: projection.outstanding,
      ratePct: projection.ratePct,
      // EMI-GST-1 · A card EMI's month also costs the GST on its interest.
      monthlyObligation: ((projection.preEmi ?? projection.emi) + (projection.interestGst?.next ?? 0)) as Paise,
      monthsRemaining: projection.schedule.months || null,
      holderName: holders.get(loan.account_id) ?? null,
    });
  }

  for (const card of queryAll<{ id: string; name: string }>(
    db,
    `SELECT id, name FROM accounts
      WHERE kind = 'credit' AND closed_at IS NULL
        ${viewerMemberId !== undefined ? "AND (visibility <> 'private' OR holder_member_id IS ?)" : ""}`,
    ...(viewerMemberId !== undefined ? [viewerMemberId] : []),
  )) {
    const balance =
      queryOne<{ total: number }>(
        db,
        `SELECT COALESCE(SUM(amount),0) + (SELECT opening_balance FROM accounts WHERE id = ?) AS total
           FROM transactions WHERE account_id = ? AND deleted_at IS NULL`,
        card.id, card.id,
      )?.total ?? 0;
    if (balance >= 0) continue;
    rows.push({
      name: card.name, kind: "card", balance: -balance,
      ratePct: null, monthlyObligation: 0, monthsRemaining: null,
      holderName: holders.get(card.id) ?? null,
    });
  }

  /*
   * Debts with no schedule. Two kinds reach here:
   *
   *   · money borrowed from somebody you know, whose balance family lending
   *     derives from the actual transfers;
   *   · a tracking account whose stated value is negative — "other liability",
   *     an amount owed that has no rate, no EMI and no lender.
   *
   * Neither has a rate or a monthly obligation, so those columns stay empty
   * rather than being filled with a zero that would read as "nothing to pay".
   */
  /*
   * DEBUG-LOANS-1 · …and a private family arrangement likewise. Loans, cards
   * and the tracking accounts below were filtered; these were not, so Ravi's
   * private ₹75,000 owed to a cousin sat in Priya's table with its amount.
   */
  const hiddenFamily = new Set(
    viewerMemberId === undefined
      ? []
      : queryAll<{ id: string }>(
          db,
          `SELECT id FROM accounts
            WHERE subtype = 'family-loan' AND visibility = 'private' AND holder_member_id IS NOT ?`,
          viewerMemberId,
        ).map((r) => r.id),
  );
  for (const owed of familyLoanNetWorth(db).borrowed) {
    if (hiddenFamily.has(owed.accountId)) continue;
    rows.push({
      name: owed.label, kind: "other", balance: owed.value,
      ratePct: null, monthlyObligation: 0, monthsRemaining: null,
      holderName: holders.get(owed.accountId) ?? null,
    });
  }

  for (const account of queryAll<{ id: string; name: string; subtype: string }>(
    db,
    `SELECT id, name, subtype FROM accounts
      WHERE kind = 'tracking' AND closed_at IS NULL
        AND subtype IN ('liability', 'asset')
        ${viewerMemberId !== undefined ? "AND (visibility <> 'private' OR holder_member_id IS ?)" : ""}`,
    ...(viewerMemberId !== undefined ? [viewerMemberId] : []),
  )) {
    /*
     * The balance, not a stated figure. These are tracking accounts: what is
     * owed is the opening balance plus whatever has been paid against it, so
     * repaying some of it moves the number by itself.
     */
    const balance = queryOne<{ total: number }>(
      db,
      `SELECT COALESCE(SUM(amount),0) + (SELECT opening_balance FROM accounts WHERE id = ?) AS total
         FROM transactions WHERE account_id = ? AND deleted_at IS NULL`,
      account.id, account.id,
    )?.total ?? 0;
    const owed = -balance;
    if (owed <= 0) continue;
    rows.push({
      name: account.name, kind: "other", balance: owed as Paise,
      ratePct: null, monthlyObligation: 0, monthsRemaining: null,
      holderName: holders.get(account.id) ?? null,
    });
  }

  return rows.sort((a, b) => b.balance - a.balance);
}

export { monthOf };
