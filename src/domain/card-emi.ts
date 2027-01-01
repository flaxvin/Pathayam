/**
 * `06` §7.4 · Converting a card purchase to EMI.
 *
 * The bank moves part of a card's revolving balance onto an instalment plan: the
 * card's outstanding drops by the converted amount, and a new debt appears with
 * its own schedule, its own rate, and a processing fee the household is about to
 * pay for the privilege.
 *
 * **The bug this exists to avoid** is named in §7.4: *"the card's payment category
 * expectation MUST fall by the converted amount so the household is not asked to
 * fund it twice."* Charging ₹60,000 to a card already moved ₹60,000 into the
 * card's payment envelope (R6). If the conversion left the card's outstanding
 * alone, the household would be asked to clear ₹60,000 on the card *and* pay
 * twelve instalments against the same purchase.
 *
 * So a conversion is modelled as exactly what it is: **a loan whose money went to
 * the card.** The card is credited, its outstanding falls, and its payment
 * envelope stops asking for money it no longer needs — which is the existing
 * disbursement mechanic (R15.2) pointed at a credit account instead of a bank
 * account, not a new one.
 *
 * The fee is a real cost and is charged to the card like any other purchase, so it
 * needs an envelope and shows up in the total cost of borrowing (R22). So does the
 * 18% GST the issuer charges on each instalment's interest (EMI-GST-1), which
 * recordInstalment posts as its own line beside the instalment.
 */

import type { DB } from "../db/db.ts";
import { queryOne, execute, transact, newId } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { appendEvent } from "../core/events.ts";
import { todayIST, nowIST, monthOf, type IsoDate } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { getAccount, paymentCategoryFor } from "./accounts.ts";
import { moveMoney } from "./budget.ts";
import { householdBudgetId } from "./budgets.ts";
import { loadEngineInput } from "../engine/repository.ts";
import { computeBudget } from "../engine/engine.ts";
import { createTransaction, getTransaction } from "./transactions.ts";
import { createLoan, projectLoan, paymentCategoryForLoan, GST_PCT, type Loan } from "./loans.ts";

/** The GST an Indian issuer adds to a processing fee and to each instalment's interest. */
export { GST_PCT };

export interface ConvertToEmiInput {
  /** The card charge being converted. Its account and amount are read from it. */
  transactionId?: string;
  /** Or name the card and the amount directly, for a part conversion. */
  accountId?: string;
  amount?: Paise;
  tenureMonths: number;
  annualRatePct: number;
  /** Before GST. ₹199 is typical; some issuers charge nothing. */
  processingFee?: Paise;
  /** Where the fee is budgeted. Required when there is a fee to pay. */
  feeCategoryId?: string | null;
  date?: IsoDate;
  /** R6.c · Which card the purchase was made on — the primary, or an add-on. */
  cardId?: string | null;
  /**
   * What to call it, beyond "<card> EMI".
   *
   * A household converting three purchases on the same card otherwise ends up
   * with three plans called "Swiggy HDFC EMI", indistinguishable in the loan list,
   * the debt table and the envelope grid. The payee of the original charge is
   * usually exactly the right word — "Croma", "Apple" — so it is the default.
   */
  nameSuffix?: string | null;
  note?: string | null;
}

export interface ConversionResult {
  loan: Loan;
  /** What the plan costs beyond the amount borrowed (R22). */
  interest: Paise;
  /** EMI-GST-1 · 18% GST on each instalment's interest, rounded line by line. */
  gstOnInterest: Paise;
  feeWithGst: Paise;
  totalCostOfBorrowing: Paise;
  emi: Paise;
}

export function convertToEmi(db: DB, actor: Actor, input: ConvertToEmiInput): ConversionResult {
  return transact(db, () => {
    const source = input.transactionId ? getTransaction(db, input.transactionId) : null;
    if (input.transactionId && (!source || source.deleted_at)) {
      throw new Refusal("That transaction does not exist.");
    }
    /*
     * WEALTH-40 / MONEY-CORE-24 · Only a purchase converts, and only once.
     *
     * The one check here was that the amount did not exceed the charge — so the
     * same ₹60,000 phone converted twice made two ₹60,000 plans and credited the
     * card twice, leaving it ₹60,000 in credit for a purchase paid for once. A
     * refund and the card side of a payment converted too (their magnitude
     * passed the same check), each crediting the card again. Nothing downstream
     * could notice: every step balanced.
     */
    if (source && source.amount >= 0) {
      throw new Refusal(
        "Only a charge converts to EMI. This is money that came onto the card — a refund or a payment.",
      );
    }
    if (source?.transfer_pair_id) {
      throw new Refusal("That is one side of a transfer, not a purchase, so there is nothing to convert.");
    }
    /*
     * DEC-T31-13 · Nor does a reconciliation adjustment: it is the gap between
     * the app and the statement, not a purchase the issuer could put on a
     * plan. Converted, undoing the reconciliation then removed the "charge"
     * from under the plan (that undo is not guarded as deleting the charge
     * is): the card was left ₹60,000 in credit and the plan owing ₹60,000.
     */
    if (source && queryOne<{ n: number }>(
      db, `SELECT COUNT(*) AS n FROM reconciliations WHERE adjustment_transaction_id = ?`, source.id,
    )!.n > 0) {
      throw new Refusal(
        "That is a reconciliation adjustment, not a purchase, so there is nothing to convert. " +
        "Record the purchase itself on the card, then convert that.",
      );
    }
    const alreadyConverted = source ? convertedFrom(db, source.id) : 0;

    const accountId = source?.account_id ?? input.accountId;
    if (!accountId) throw new Refusal("Say which card is being converted.");

    const card = getAccount(db, accountId);
    if (!card) throw new Refusal("That account does not exist.");
    if (card.kind !== "credit") {
      throw new Refusal(
        "Only a card balance converts to EMI. A bank account's money is already yours.",
      );
    }

    /*
     * A charge is stored negative, so the amount being converted is its
     * magnitude. Converting more than was charged is the sort of typo that would
     * hand the household free money on the card, so it is refused.
     */
    const left = source ? Math.abs(source.amount) - alreadyConverted : 0;
    if (source && left <= 0) {
      throw new Refusal("That charge is already on an EMI plan, all of it.");
    }
    const amount = (input.amount ?? (source ? left : 0)) as Paise;
    if (amount <= 0) throw new Refusal("Say how much is being converted.");
    if (source && amount > left) {
      throw new Refusal(
        alreadyConverted > 0
          ? `${formatPaise(alreadyConverted as Paise)} of that charge is already on an EMI plan, so ` +
            `only ${formatPaise(left as Paise)} is left to convert.`
          : `That charge was ${formatPaise(Math.abs(source.amount) as Paise)}, so ` +
            `${formatPaise(amount)} cannot be converted from it.`,
      );
    }
    if (input.tenureMonths <= 0) throw new Refusal("An EMI plan needs a tenure of at least a month.");

    const fee = (input.processingFee ?? 0) as Paise;
    if (fee > 0 && !input.feeCategoryId) {
      throw new Refusal(
        "The processing fee is money you are about to spend, so it needs an " +
        "envelope — the same as any other charge on the card.",
      );
    }

    /*
     * B123 · The plan is dated from the charge it replaces, not from the moment
     * somebody pressed the button.
     *
     * An issuer converts a purchase where it sits: the instalments replace that
     * charge, on that statement. Defaulting to today instead put the whole plan
     * in the current month however old the charge was — and took the envelope
     * move with it, so converting a charge from last year moved the money the
     * household had set aside for *this* month's card bill, and left this
     * month's payment envelope ₹84,000 in the red. The date the app knows to be
     * related to this conversion is the charge's own.
     */
    const date = input.date ?? source?.date ?? todayIST();
    const suffix = (input.nameSuffix ?? "").trim();
    const label = suffix
      ? `${card.nickname || card.name} EMI — ${suffix}`
      : `${card.nickname || card.name} EMI`;

    // The plan itself. Sanctioned and drawn are the same figure: the bank has
    // already advanced it, which is why the card's balance falls.
    const loan = createLoan(db, actor, {
      lender: card.institution || card.name,
      nickname: label,
      loanType: "credit-card-emi",
      sanctioned: amount,
      sanctionDate: date,
      interestModel: "reducing",
      annualRatePct: input.annualRatePct,
      tenureMonths: input.tenureMonths,
      currentOutstanding: amount,
      holderMemberId: card.holder_member_id,
      visibility: card.visibility,
      /*
       * R15.2, pointed at the card. This is the step that keeps §7.4's promise:
       * the credit lands on the card, its outstanding falls by the converted
       * amount, and its payment envelope stops asking to clear money that is now
       * an instalment plan.
       */
      disbursementDestination: "budget-account",
      disbursementAccountId: card.id,
      // ENG-14 · Its envelope sits in the card's budget, beside the card's own,
      // so the envelope move below stays inside one budget.
      envelopeBudgetId: card.budget_id ?? householdBudgetId(db),
    });

    execute(
      db,
      `UPDATE loans SET card_id = ?, converted_from_transaction_id = ? WHERE id = ?`,
      input.cardId ?? source?.card_id ?? null, source?.id ?? null, loan.id,
    );

    /*
     * The fee, with GST, charged to the card. It is a cost of borrowing and a real
     * purchase at the same time: the bank puts it on the statement, so the
     * household budgets for it like anything else it bought.
     */
    const feeWithGst = Math.round(fee * (1 + GST_PCT / 100)) as Paise;
    let feeTransactionId: string | null = null;
    if (feeWithGst > 0) {
      feeTransactionId = createTransaction(db, actor, {
        accountId: card.id,
        amount: -feeWithGst as Paise,
        date,
        categoryId: input.feeCategoryId ?? null,
        payeeName: card.institution || card.name,
        memo: `EMI processing fee (${formatPaise(fee)} + ${GST_PCT}% GST)`,
        cleared: true,
      }).id;
    }

    /*
     * DECA-3 · …and recorded as the plan's charge, as the GST on each
     * instalment's interest is (EMI-GST-1): no principal, no interest, so the
     * outstanding, net worth and spending are untouched — the money is the
     * card charge above, counted once, in the fee's envelope. Without it the
     * conversion said "costing ₹3,234.82 in interest, GST and fees" and the
     * plan's page said "Total cost of borrowing ₹2,882", the fee left out.
     */
    let feeChargeId: string | null = null;
    if (feeWithGst > 0) {
      feeChargeId = newId();
      execute(
        db,
        `INSERT INTO loan_payments
           (id,loan_id,date,amount,principal,interest,estimated,kind,transaction_id,loan_transaction_id,
            note,created_at,created_by)
         VALUES (?,?,?,?,0,0,0,'charge',?,NULL,?,?,?)`,
        feeChargeId, loan.id, date, feeWithGst, feeTransactionId,
        `Processing fee ${formatPaise(fee)} + ${GST_PCT}% GST, charged to the card`,
        nowIST(), actor.memberId,
      );
    }

    /*
     * §7.4 · And the money that was set aside to clear the card follows the debt.
     *
     * Charging ₹60,000 to a card put ₹60,000 into the card's payment envelope
     * (R6). The conversion pays the card off, so that money is no longer needed
     * there — it is needed for the instalments, which is what the plan's envelope
     * is. Leaving it behind would show the card wildly over-funded and the plan
     * unfunded, and make the household move it by hand to say something the app
     * already knows.
     *
     * A move between two envelopes, so nothing is created or destroyed.
     */
    const cardEnvelope = paymentCategoryFor(db, card.id);
    const planEnvelope = paymentCategoryForLoan(db, loan.id);
    let moved: { month: string; fromCategoryId: string; toCategoryId: string; amount: Paise } | null = null;
    if (cardEnvelope && planEnvelope) {
      // ENG-11 · Read in the card's own budget, where its payment envelope sits —
      // the one domain engine read that computed every budget at once.
      const budgetId = card.budget_id ?? householdBudgetId(db);
      const month = computeBudget(loadEngineInput(db, { through: monthOf(date), budgetId }))
        .get(monthOf(date));
      /*
       * ENG-21 · Only what was set aside. Credit overspend (a charge from an
       * envelope with nothing in it) shows in the payment envelope's balance
       * but is not money; moving it made the plan read "over-funded" by the
       * whole charge while nothing had been put by. cardFunding subtracts the
       * same figure for its reallyFunded.
       */
      const held = (month?.categories.get(cardEnvelope.id)?.balance ?? 0)
        - (month?.unfundedByAccount[card.id] ?? 0);
      const toMove = Math.min(Math.max(0, held), amount) as Paise;
      if (toMove > 0) {
        moveMoney(db, actor, {
          month: monthOf(date),
          fromCategoryId: cardEnvelope.id,
          toCategoryId: planEnvelope.id,
          amount: toMove,
        });
        moved = { month: monthOf(date), fromCategoryId: cardEnvelope.id, toCategoryId: planEnvelope.id, amount: toMove };
      }
    }

    const projection = projectLoan(db, loan.id);
    const interest = (projection?.schedule.totalInterest ?? 0) as Paise;
    const gstOnInterest = (projection?.interestGst?.remaining ?? 0) as Paise;

    appendEvent(db, actor, {
      entity: "loan", entityId: loan.id, action: "convert-to-emi",
      // What undoing it has to take back (MONEY-CORE-24): the fee, and the
      // envelope move. The plan and its draw are the loan's own.
      after: { amount, tenureMonths: input.tenureMonths, fee: feeWithGst, feeTransactionId, feeChargeId, moved },
      summary:
        `Converted ${formatPaise(amount)} on ${card.nickname || card.name} to ` +
        `${input.tenureMonths} instalments — ${formatPaise(interest)} interest, ` +
        `${formatPaise(gstOnInterest)} GST on it` +
        (feeWithGst > 0 ? ` and ${formatPaise(feeWithGst)} in fees` : ""),
    });

    return {
      loan: queryOne<Loan>(db, `SELECT * FROM loans WHERE id = ?`, loan.id)!,
      interest,
      gstOnInterest,
      feeWithGst,
      totalCostOfBorrowing: (interest + gstOnInterest + feeWithGst) as Paise,
      emi: (projection?.emi ?? 0) as Paise,
    };
  });
}

/**
 * How much of a card charge is already on an EMI plan. A plan that has been
 * closed still converted it — the bank does not un-convert a purchase — so
 * closed plans count too.
 */
export function convertedFrom(db: DB, transactionId: string): Paise {
  return (queryOne<{ total: number }>(
    db,
    `SELECT COALESCE(SUM(sanctioned), 0) AS total FROM loans WHERE converted_from_transaction_id = ?`,
    transactionId,
  )?.total ?? 0) as Paise;
}
