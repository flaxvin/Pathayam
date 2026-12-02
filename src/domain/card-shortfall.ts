/**
 * N7 · The part of a card's shortfall that has nothing to look at.
 *
 * A card added with an opening balance of −₹6,200 says "₹6,200 of your Swiggy
 * HDFC balance has no envelope behind it", and a household that goes looking for
 * the spending behind it finds none: an opening balance is a fact about the
 * account, not a transaction, so there is nothing in the register to file and
 * nothing to click. The warning is honest and looks broken, which is the worst
 * combination a warning can have — it becomes wallpaper, and the next real one
 * is read the same way (see the card that claimed to be nine days late).
 *
 * It *is* clearable: assigning to the card's payment envelope covers it like
 * anything else. So the warning says where the money came from and what clears
 * it, rather than leaving a household to work out that the app is not broken.
 */

import { formatPaise, type Paise } from "../core/money.ts";
import { formatDate, type IsoDate } from "../core/dates.ts";
import type { DB } from "../db/db.ts";
import { queryAll } from "../db/db.ts";
import type { CardFunding } from "../engine/engine.ts";

/**
 * Decision 9 (UI-7) · What has been paid to each card since it was added, up to
 * a date: transfers into the card on or after its opening date. They clear the
 * opening balance first, so `cardFunding` takes them off the part that "came
 * with the card".
 *
 * A loan or EMI plan paying a card down (a card EMI conversion) is left out:
 * it replaces one charge with a plan, and is not the household paying off the
 * balance the card arrived with.
 */
export function cardPaymentsSinceOpening(db: DB, through: IsoDate): Map<string, Paise> {
  return new Map(
    queryAll<{ account_id: string; paid: number }>(
      db,
      // PERF-1 · From the transfer index: on the date index this looked up every
      // transaction ever recorded, on every page (the nav's review count).
      `SELECT t.account_id, SUM(t.amount) AS paid
         FROM transactions t INDEXED BY idx_tx_transfer
         JOIN accounts a ON a.id = t.account_id
         JOIN transactions o ON o.transfer_pair_id = t.transfer_pair_id AND o.id <> t.id
         JOIN accounts oa ON oa.id = o.account_id
        WHERE a.kind = 'credit' AND t.amount > 0 AND t.transfer_pair_id IS NOT NULL
          AND t.deleted_at IS NULL AND o.deleted_at IS NULL
          AND t.date >= a.opening_date AND t.date <= ?
          AND oa.subtype NOT IN ('loan', 'emi')
        GROUP BY t.account_id`,
      through,
    ).map((r) => [r.account_id, r.paid]),
  );
}

export function cameWithTheCard(funding: CardFunding): string | null {
  if (funding.startingDebt <= 0 || funding.unfunded <= 0) return null;
  // UI-1 · Overspending on the card is spending, with a register line to file;
  // only what is left of the shortfall after it can have come with the card.
  const part = Math.min(funding.startingDebt, funding.unfunded - funding.fromOverspend);
  if (part <= 0) return null;
  return part >= funding.unfunded
    ? "It came with the card when you added it, so there is no spending to file — "
      + "it clears when you put money in the envelope."
    : `${formatPaise(part)} of it came with the card when you added it, so there is `
      + "no spending to file for that part — it clears when you put money in the envelope.";
}

/**
 * CARDS-REG-2 · The interest-free period, said plainly when it is gone or about
 * to go.
 *
 * Source, read 02-12-2026: Reserve Bank of India (Commercial Banks – Credit
 * Cards and Debit Cards: Issuance and Conduct) Directions, 2025 (issued
 * 28-11-2025, updated as on 01-10-2026), para 23(3): "the 'interest-free credit
 * period' is suspended if any balance of the previous month's bill is
 * outstanding". https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13155
 *
 * The cost of missing this is not the interest on the unpaid part, which most
 * people expect, but interest on every new purchase from the day it is made,
 * which most people do not. So the note says that, and only that: a fact about
 * the card, not advice about what to do. Paying the bill is already one tap
 * away on the same card.
 *
 *   · "lost": the due date has passed and the statement is still not paid in
 *     full (what has come off the card since its date is less than it asked).
 *   · "at-risk": the due date is still ahead, the statement is not yet paid,
 *     and the payment envelope does not hold the rest of it.
 *
 * A statement paid in full, late or on time, says nothing: no balance of it
 * is outstanding any more. How a bank treats purchases made before a late
 * payment varies by bank, and the Directions do not say, so neither does this.
 */
export interface InterestFreeInput {
  statement: { amount: Paise; due: IsoDate } | null;
  /** Everything credited to the card since the statement date. */
  paidSinceStatement: Paise;
  /** What the payment envelope really holds for the card. */
  setAside: Paise;
}

export interface InterestFreeNote {
  kind: "lost" | "at-risk";
  text: string;
}

export function interestFreeNote(card: InterestFreeInput, today: IsoDate): InterestFreeNote | null {
  const statement = card.statement;
  if (!statement || statement.amount <= 0) return null;
  const left = statement.amount - card.paidSinceStatement;
  if (left <= 0) return null;
  const due = formatDate(statement.due);
  if (today > statement.due) {
    return {
      kind: "lost",
      text:
        `${formatPaise(left as Paise)} of the statement due ${due} is still unpaid. ` +
        "While any of a previous bill is outstanding there is no interest-free period " +
        "(RBI card rules), so new purchases on this card may attract interest from " +
        "the date of purchase.",
    };
  }
  if (Math.max(0, card.setAside) >= left) return null;
  return {
    kind: "at-risk",
    text:
      `The payment envelope holds less than the ${formatPaise(left as Paise)} left on the ` +
      `statement due ${due}. If any of it is still unpaid after that date, new purchases ` +
      "on this card may attract interest from the date of purchase, because RBI card " +
      "rules suspend the interest-free period while a previous bill is outstanding.",
  };
}
