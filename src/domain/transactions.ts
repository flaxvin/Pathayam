/**
 * F4 · Transactions, splits and transfers · F5 · Payees.
 *
 * The invariant that matters most here is P4/N4: the original imported record
 * is never overwritten. `raw_*` columns are written once and never touched
 * again, so a cleaned payee can always be traced back to the string the bank
 * actually sent.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, UndoRefused, type Actor, type LoggedEvent } from "../core/events.ts";
import { nowIST, todayIST, formatDate, addDays, type IsoDate } from "../core/dates.ts";
import { Missing, Refusal } from "../core/refusal.ts";
import { formatPaise, allocateByWeight, type Paise } from "../core/money.ts";
import { convertMinor, formatIn, impliedRate } from "../core/currency.ts";
import { isForeignAccount, ledgerCurrency, rateOn } from "./fx.ts";
import { getAccount, DERIVED_VALUE_SUBTYPES, MANAGED_SUBTYPES } from "./accounts.ts";
import { prepareClaim, prepareTransferClaim } from "./commitments.ts";
import { dependantsOf } from "./dependants.ts";
import { hiddenTransactionSql, hiddenAccountSql } from "./member-scope.ts";

export type TransactionSource = "manual" | "csv" | "pdf" | "email" | "sms" | "api" | "schedule";

export interface Transaction {
  id: string;
  account_id: string;
  card_id: string | null;
  date: IsoDate;
  amount: Paise;
  payee_id: string | null;
  category_id: string | null;
  is_split: number;
  memo: string | null;
  cleared: number;
  owner_member_id: string | null;
  transfer_pair_id: string | null;
  reimbursable: number;
  source: TransactionSource;
  import_batch_id: string | null;
  source_id: string | null;
  raw_payee: string | null;
  raw_amount: string | null;
  raw_date: string | null;
  raw_narration: string | null;
  auto_approved_at: string | null;
  created_at: string;
  created_by: string | null;
  updated_at: string;
  deleted_at: string | null;
  /** FX · Only on a foreign account: the bank's figure, and the frozen rate. */
  native_amount?: number | null;
  fx_rate?: number | null;
  fx_rate_source?: "market" | "manual" | "implied" | null;
}

/**
 * FX · How a foreign account's figure becomes its budget's.
 *
 * Without it the rate is the stored one for the transaction's date (R33),
 * frozen with the row. `rate` is a rate somebody typed; `ledgerAmount` is the
 * budget's figure itself, when both sides were typed (a transfer, a card
 * statement in two currencies), and the rate is then the one they imply.
 */
export interface FxInput {
  rate?: number | null;
  ledgerAmount?: Paise | null;
  /** Where `rate` came from, when it was not typed: the stored rate for the day. */
  source?: "market" | "manual" | "implied";
}

export interface FxResolved {
  ledger: Paise;
  native: number;
  rate: number;
  source: "market" | "manual" | "implied";
}

/**
 * FX · The budget's figure for `native` units of a foreign account's money, or
 * null when the account is not foreign (its figure is already the budget's).
 */
export function resolveFx(
  db: DB,
  account: { kind: string; currency: string; budget_id: string | null; name: string },
  native: number, date: IsoDate, fx: FxInput | undefined,
): FxResolved | null {
  if (!isForeignAccount(db, account)) return null;
  const ledgerCode = ledgerCurrency(db, account);
  if (fx?.ledgerAmount !== undefined && fx.ledgerAmount !== null) {
    const ledger = fx.ledgerAmount;
    if (native !== 0 && ledger !== 0 && Math.sign(native) !== Math.sign(ledger)) {
      throw new Refusal("The two amounts go opposite ways. Both are money in, or both money out.");
    }
    const rate = fx.rate ?? (native === 0 || ledger === 0 ? 0 : impliedRate(native, account.currency, ledger, ledgerCode));
    return { ledger, native, rate, source: fx.source ?? (fx.rate ? "manual" : "implied") };
  }
  const rate = fx?.rate ?? rateOn(db, account.currency, ledgerCode, date)?.rate ?? null;
  if (rate === null) {
    throw new Refusal(
      `There is no ${account.currency} to ${ledgerCode} rate stored for ${formatDate(date)}. Type the rate ` +
      `(${ledgerCode} for one ${account.currency}), or the ${ledgerCode} amount, and it will be kept with it.`,
    );
  }
  const ledger = convertMinor(native, account.currency, ledgerCode, rate);
  if (native !== 0 && ledger === 0) {
    throw new Refusal(`That is less than the smallest ${ledgerCode} amount the budget can hold.`);
  }
  return { ledger, native, rate, source: fx?.source ?? (fx?.rate ? "manual" : "market") };
}

/**
 * FX · Native split lines into the budget's figure, summing to it exactly:
 * each line converted half to even at the row's rate, and the paisa or two
 * that rounding leaves over put on the largest line.
 */
function convertLines(lines: SplitInput[], ledger: Paise, from: string, to: string, rate: number): SplitInput[] {
  const shares = rate > 0
    ? lines.map((l) => convertMinor(l.amount, from, to, rate))
    : allocateByWeight(Math.abs(ledger), lines.map((l) => Math.abs(l.amount))).map((v) => v * Math.sign(ledger));
  const rest = ledger - shares.reduce((a, b) => a + b, 0);
  if (rest !== 0) {
    let largest = 0;
    shares.forEach((v, i) => { if (Math.abs(v) > Math.abs(shares[largest]!)) largest = i; });
    shares[largest] = shares[largest]! + rest;
  }
  return lines.map((l, i) => ({ ...l, amount: shares[i]! }));
}

export interface SplitInput {
  categoryId: string | null;
  amount: Paise;
  memo?: string | null;
}

export interface CreateTransactionInput {
  accountId: string;
  /** Signed paise relative to the account. Negative means money left it. */
  amount: Paise;
  date?: IsoDate;
  payeeId?: string | null;
  payeeName?: string | null;
  categoryId?: string | null;
  splits?: SplitInput[];
  memo?: string | null;
  tags?: string[];
  /** R6.c: which card this was made on. Defaults to the account's primary. */
  cardId?: string | null;
  /** H2: who spent it. Defaults to the entering member, or the card's holder. */
  ownerMemberId?: string | null;
  cleared?: boolean;
  reimbursable?: boolean;
  source?: TransactionSource;
  sourceId?: string | null;
  importBatchId?: string | null;
  raw?: { payee?: string; amount?: string; date?: string; narration?: string };
  /**
   * FX · For a foreign account `amount` (and every split line) is in the
   * account's own currency, as the bank shows it, and is converted to the
   * budget's once, here. See FxInput.
   */
  fx?: FxInput;
}

export class FiledIntoPaymentCategory extends Refusal {}

/**
 * R6 · A payment category's activity is *derived* from spending on its card —
 * never stored. A transaction stored against one is therefore invisible to
 * the envelope while still moving the account, and the accounting identity
 * breaks by exactly that amount. The pickers hide payment categories; this is
 * the rule itself, so no other door — review, rules, the API, a schedule's
 * split lines — can slip one through.
 */
export function refusePaymentCategories(db: DB, categoryIds: (string | null | undefined)[]): void {
  for (const id of categoryIds) {
    if (!id) continue;
    /*
     * An envelope that is not there at all — removed by undoing its creation
     * while a form or a saved rule still named it — reached the INSERT and
     * failed on the foreign key: a plain Error, so a 500. Found by the engine
     * fuzzer once undo of a create was allowed to run.
     */
    if (!queryOne(db, `SELECT 1 FROM categories WHERE id = ?`, id)) {
      throw new Refusal("That envelope does not exist any more. Pick another one.");
    }
    const paying = queryOne<{ name: string }>(
      db, `SELECT name FROM categories WHERE id = ? AND payment_account_id IS NOT NULL`, id,
    );
    if (paying) {
      throw new FiledIntoPaymentCategory(
        `"${paying.name}" is a card's payment envelope — it fills itself from spending ` +
          `on that card, so nothing can be filed to it directly. Pick another envelope.`,
      );
    }

    /*
     * D1 · A deleted envelope is not read by the engine at all, so spending
     * filed to one — from a schedule or a rule saved before the delete —
     * vanished from the budget while the account still moved.
     */
    const deleted = queryOne<{ name: string }>(
      db, `SELECT name FROM categories WHERE id = ? AND deleted_at IS NOT NULL`, id,
    );
    if (deleted) {
      throw new Refusal(`"${deleted.name}" has been deleted. Pick another envelope.`);
    }

    /*
     * D8 · A commitment envelope is a payment envelope seen from the other side:
     * its balance *is* the claim between two budgets (dueFromOtherBudgets reads
     * it), and the receiving budget's means count only what was assigned to it.
     * ₹224 filed straight to Ravi's envelope for the household lowered the claim
     * by ₹224 with no expense anywhere in the household to meet it, so the
     * household's identity was out by −₹224 in every month after. Spending on the
     * household's behalf is filed to the household's own envelope — that is what
     * lowers the commitment, and it keeps both budgets whole.
     */
    const committed = queryOne<{ name: string }>(
      db, `SELECT name FROM categories WHERE id = ? AND commits_to_budget_id IS NOT NULL`, id,
    );
    if (committed) {
      throw new Refusal(
        `"${committed.name}" holds what one budget has set aside for another, so ` +
          `spending is not filed to it. File it to the envelope it was for — the ` +
          `commitment goes down by itself when that envelope is in the other budget.`,
      );
    }
  }
}

export function createTransaction(
  db: DB,
  actor: Actor,
  input: CreateTransactionInput,
): Transaction {
  return transact(db, () => {
    const account = getAccount(db, input.accountId);
    /*
       * A Refusal, not an Error. Somebody named an account that is not there —
       * a stale link, a typo, an API caller with an old id. As a plain Error it
       * was recorded as a server fault, and a fault in the last 24 hours used
       * to take the whole instance out of rotation.
       */
    if (!account) throw new Refusal("That account does not exist.");

    /*
     * DEBUG-ENGINE-2 · An account closes only at nil, because net worth counts
     * open accounts while the budget counts all of them. Money posted after the
     * close — a schedule still naming the old bank, a stale form — sat in Ready
     * to Assign and nowhere in net worth, the gap closing at nil exists to stop.
     */
    if (account.closed_at) {
      throw new Refusal(
        `${account.nickname || account.name} is closed. Reopen it first, or pick another account.`,
      );
    }

    // F4.3: splits must sum to the total, or the ledger stops adding up.
    if (input.splits && input.splits.length > 0) {
      const total = input.splits.reduce((sum, s) => sum + s.amount, 0);
      if (total !== input.amount) {
        /*
         * A Refusal, not an Error. Somebody typed figures that do not
         * reconcile, which is a thing to tell them — as an Error it was a 500
         * reading "Something went wrong on the server", and the one piece of
         * information they needed (by how much, and which way) was in a message
         * nobody ever saw.
         */
        throw new Refusal(
          `The lines add up to ${formatPaise(total)}, but the transaction is ` +
          `${formatPaise(input.amount)}. They have to match.`,
        );
      }
    }

    /*
     * F4 · A transaction is money moving. Zero is not a movement: it changes
     * no balance, no envelope and no total, so it can only ever be a slip of
     * the keyboard or a statement line that is really a notice. Accepting it
     * left rows in the register that no figure on any screen accounts for.
     */
    const fx = resolveFx(db, account, input.amount, input.date ?? todayIST(), input.fx);
    /*
     * FX · A revaluation moves the budget's figure of a foreign account and not
     * the bank's: nothing native, a ledger amount. That is the one zero allowed.
     */
    if (input.amount === 0 && !(fx && fx.ledger !== 0)) {
      throw new Refusal("A transaction has to move some money. Enter an amount above zero.");
    }
    if (fx) {
      input = {
        ...input,
        amount: fx.ledger,
        splits: input.splits?.length
          ? convertLines(input.splits, fx.ledger, account.currency, ledgerCurrency(db, account), fx.rate)
          : input.splits,
      };
    }

    refusePaymentCategories(db, [
      input.categoryId, ...(input.splits ?? []).map((s) => s.categoryId),
    ]);

    /*
     * 15 §3A.4 / R6.l · A filing that crosses budgets raises a claim, so the
     * envelope that carries it has to exist before the transaction does — and the
     * two budgets have to be allowed to owe each other at all.
     *
     * Per line, not per transaction: one supermarket receipt can be half the
     * household's groceries and half somebody's own things (15 §4).
     */
    for (const line of input.splits?.length ? input.splits : [{ categoryId: input.categoryId }]) {
      claimFilingFor(db, actor, account, line.categoryId ?? null);
    }

    const payeeId = input.payeeId ?? (input.payeeName ? resolvePayee(db, actor, input.payeeName, input.raw?.payee, { forRow: true }).id : null);
    const cardId = input.cardId ?? defaultCardFor(db, account.kind, input.accountId);
    if (input.ownerMemberId) refuseUnknownMember(db, input.ownerMemberId);
    const ownerMemberId =
      input.ownerMemberId ?? cardHolderOf(db, cardId) ?? actor.memberId ?? null;

    const id = newId();
    const isSplit = (input.splits?.length ?? 0) > 0;
    const now = nowIST();

    execute(
      db,
      `INSERT INTO transactions
         (id,account_id,card_id,date,amount,payee_id,category_id,is_split,memo,cleared,
          owner_member_id,reimbursable,source,import_batch_id,source_id,
          raw_payee,raw_amount,raw_date,raw_narration,created_at,created_by,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      input.accountId,
      cardId,
      input.date ?? todayIST(),
      input.amount,
      payeeId,
      isSplit ? null : (input.categoryId ?? null),
      isSplit ? 1 : 0,
      input.memo ?? null,
      input.cleared ? 1 : 0,
      ownerMemberId,
      input.reimbursable ? 1 : 0,
      input.source ?? "manual",
      input.importBatchId ?? null,
      input.sourceId ?? null,
      input.raw?.payee ?? null,
      input.raw?.amount ?? null,
      input.raw?.date ?? null,
      input.raw?.narration ?? null,
      now,
      actor.memberId,
      now,
    );
    if (fx) {
      // Written only on a foreign row, so a database built on an older
      // schema (and every same-currency row) is touched exactly as before.
      execute(
        db, `UPDATE transactions SET native_amount = ?, fx_rate = ?, fx_rate_source = ? WHERE id = ?`,
        fx.native, fx.rate, fx.source, id,
      );
    }

    if (isSplit) {
      input.splits!.forEach((s, i) => {
        execute(
          db,
          `INSERT INTO transaction_splits (id,transaction_id,category_id,amount,memo,sort)
           VALUES (?,?,?,?,?,?)`,
          newId(), id, s.categoryId, s.amount, s.memo ?? null, i,
        );
      });
    }

    if (input.tags?.length) setTags(db, id, input.tags);
    if (payeeId) placePayee(db, payeeId, id);

    const created = getTransaction(db, id)!;
    appendEvent(db, actor, {
      entity: "transaction",
      entityId: id,
      action: "create",
      after: created,
      summary: fx && fx.native === 0
        ? `Revalued ${account.nickname || account.name} by ${formatIn(fx.ledger, ledgerCurrency(db, account))} on ${formatDate(created.date)}`
        : `${input.amount < 0 ? "Spent" : "Received"} ${fx ? formatIn(Math.abs(fx.native), account.currency) : formatIn(Math.abs(input.amount), ledgerCurrency(db, account))} on ${formatDate(created.date)}`,
    });
    return created;
  });
}

function defaultCardFor(db: DB, kind: string, accountId: string): string | null {
  if (kind !== "credit") return null;
  return (
    queryOne<{ id: string }>(
      db,
      `SELECT id FROM cards WHERE account_id = ? AND is_primary = 1 AND closed_at IS NULL`,
      accountId,
    )?.id ?? null
  );
}

function cardHolderOf(db: DB, cardId: string | null): string | null {
  if (!cardId) return null;
  return (
    queryOne<{ holder_member_id: string | null }>(
      db, `SELECT holder_member_id FROM cards WHERE id = ?`, cardId,
    )?.holder_member_id ?? null
  );
}

export function getTransaction(db: DB, id: string): Transaction | null {
  return queryOne<Transaction>(db, `SELECT * FROM transactions WHERE id = ?`, id);
}

export function getSplits(db: DB, transactionId: string) {
  return queryAll<{ id: string; category_id: string | null; amount: Paise; memo: string | null }>(
    db,
    `SELECT id, category_id, amount, memo FROM transaction_splits WHERE transaction_id = ? ORDER BY sort`,
    transactionId,
  );
}

/**
 * What undoing an edit needs to put back.
 *
 * The event used to record the transaction row and nothing else. Split lines
 * live in their own table and an edit rewrites them, so undo restored the row
 * and left the lines as the edit had made them: a split ₹900 charge flattened
 * to one envelope and then "undone" came back as `is_split = 1` with no lines
 * at all, and the ₹900 was in no envelope anywhere. A transfer leg is the same
 * shape of problem — its amount and date are shared with its partner, so an
 * edit changes two rows and the undo has to know about both.
 */
export interface EditSnapshot extends Transaction {
  splits: { category_id: string | null; amount: Paise; memo: string | null }[];
  partner?: Transaction;
}

function editSnapshot(db: DB, id: string): EditSnapshot | null {
  const row = getTransaction(db, id);
  if (!row) return null;
  const splits = getSplits(db, id).map(({ category_id, amount, memo }) => ({ category_id, amount, memo }));
  const partner = row.transfer_pair_id
    ? queryOne<Transaction>(
      db, `SELECT * FROM transactions WHERE transfer_pair_id = ? AND id <> ?`, row.transfer_pair_id, id,
    ) ?? undefined
    : undefined;
  return { ...row, splits, ...(partner ? { partner } : {}) };
}

export interface UpdateTransactionInput {
  date?: IsoDate;
  amount?: Paise;
  payeeId?: string | null;
  categoryId?: string | null;
  splits?: SplitInput[] | null;
  memo?: string | null;
  cleared?: boolean;
  ownerMemberId?: string | null;
  cardId?: string | null;
  reimbursable?: boolean;
  tags?: string[];
  /**
   * FX · A new rate for a foreign account's row (the amount, if given, is in
   * the account's currency). Without it an edited amount keeps the row's
   * frozen rate: an edit corrects a figure, it does not re-price the past.
   */
  fxRate?: number | null;
}

/**
 * DEBUG-ENGINE-10 · A closed account closed at nil and has to stay there.
 * DEBUG-ENGINE-2 refused new money; this refuses moving the money already on
 * it — an edited amount, a delete, a restore or an undo of one — which left
 * the closed account holding a balance counted in Ready to Assign and nowhere
 * in net worth. `ids` are the rows whose amount would start or stop counting.
 */
function refuseClosedAccounts(db: DB, ids: string[], Err: new (m: string) => Error = Refusal): void {
  if (ids.length === 0) return;
  const closed = queryOne<{ name: string; nickname: string | null }>(
    db,
    `SELECT a.name, a.nickname FROM transactions t JOIN accounts a ON a.id = t.account_id
      WHERE t.id IN (${ids.map(() => "?").join(",")}) AND a.closed_at IS NOT NULL LIMIT 1`,
    ...ids,
  );
  if (closed) {
    throw new Err(
      `${closed.nickname || closed.name} is closed, so its balance has to stay at nil. ` +
      `Reopen it first, then change this.`,
    );
  }
}

/** The row and, for a transfer, its other side. */
function withPair(db: DB, id: string, pairId: string | null | undefined): string[] {
  return pairId
    ? queryAll<{ id: string }>(db, `SELECT id FROM transactions WHERE transfer_pair_id = ?`, pairId).map((r) => r.id)
    : [id];
}

/** EXTRA-3 · Said wherever a change is aimed at a deleted transaction. */
export const DELETED_TRANSACTION =
  "That transaction has been deleted, so it can't be changed. Undo the delete in Activity to bring it back first.";

export function updateTransaction(
  db: DB, actor: Actor, id: string, patch: UpdateTransactionInput,
): Transaction {
  return transact(db, () => {
    const before = editSnapshot(db, id);
    if (!before) throw new Missing("That transaction does not exist.");
    /*
     * EXTRA-3 · A deleted transaction is not edited. It counts for nothing —
     * every balance and envelope skips it — so a new amount, date or envelope
     * written to it changed nothing anyone could see, until the delete was
     * undone and the row came back as something it never was, with a history
     * that says it was edited while it was gone.
     */
    if (before.deleted_at) throw new Refusal(DELETED_TRANSACTION);

    /*
     * ENGINE-70 · The money behind a loan repayment keeps the repayment's
     * amount. Deleting it is refused (MONEY-CORE-8) because the bank would get
     * its money back while the loan still showed it repaid; an edited amount
     * did the same by another door. A ₹20,000 instalment's bank line edited to
     * ₹2,000 gave the bank ₹18,000 back, and the loan still read ₹20,000 paid
     * and ₹15,000 less owed; edited on the loan account's side, the account
     * and the outstanding parted. ENGINE-71 · And the credit a card-EMI
     * conversion put on the card is the plan's amount, for the same reason.
     */
    if (patch.amount !== undefined && patch.amount !== (before.native_amount ?? before.amount)) {
      const repayment = loanRepaymentOn(db, [id]);
      if (repayment) {
        // DEC-T31-3 · Activity's undo ends after thirty days; the loan page's does not.
        throw new Refusal(
          `That transaction is recorded as ${repayment}, so changing its amount would leave the ` +
          `loan showing a payment the money no longer matches. ` +
          `Remove ${repayment.startsWith("a loan instalment's") ? "the loan instalment" : repayment.replace(/^a /, "the ")} ` +
          `on the loan's page (Payments, however old it is), then record it again with the right amount.`,
          loanPageLink(db, [id]),
        );
      }
      const credited = conversionCreditPlan(db, [id]);
      if (credited) throw new Refusal(conversionCreditRefusal(credited, "changing"));
      const drawn = drawLegLoan(db, [id]);
      if (drawn) throw new Refusal(drawLegRefusal(drawn.name, "changing"), drawn.link);
      /*
       * ENGINE-82 · And the charge a plan took over cannot shrink below what
       * the plan took: deleting it is refused (EXTRA-4), an amount edit was
       * not. A ₹60,000 purchase converted whole and edited to ₹6,000 left the
       * card ₹54,000 in credit while the plan still owed ₹60,000. Raising it,
       * or lowering it to no less than the converted part, is still an edit
       * of the part left on the card.
       */
      const shrunk = convertedFloorRefusal(db, id, patch.amount);
      if (shrunk) throw new Refusal(shrunk);
    }

    /*
     * FX · On a foreign account the posted amount and lines are the bank's
     * figures. They become the budget's here, at the frozen rate (or a new one
     * typed), and from here on the edit is in the budget's figures like any
     * other. A transfer between two currencies is two figures somebody typed,
     * so its amount is not edited: delete it and record it again.
     */
    const editAccount = getAccount(db, before.account_id);
    const fxSets: [string, number | string | null][] = [];
    if (editAccount && isForeignAccount(db, editAccount) && (patch.amount !== undefined || patch.fxRate || patch.splits?.length)) {
      const native = patch.amount ?? before.native_amount ?? before.amount;
      const rate = patch.fxRate ?? before.fx_rate ?? null;
      const changes = native !== (before.native_amount ?? before.amount) || (patch.fxRate && patch.fxRate !== before.fx_rate);
      if (!changes) {
        // The same figure: lines re-filed at the row's own rate, to its own total.
        patch = {
          ...patch,
          amount: undefined,
          splits: patch.splits?.length
            ? convertLines(patch.splits, before.amount, editAccount.currency, ledgerCurrency(db, editAccount), before.fx_rate ?? 0)
            : patch.splits,
        };
      } else {
        if (before.transfer_pair_id) {
          throw new Refusal(
            "This is one side of a transfer between two currencies, with both amounts typed. " +
            "To change it, delete the transfer and record it again.",
          );
        }
        /*
         * td 03-12 · A Revalue row moves no bank money (its bank figure is 0)
         * and some carry no rate (0): given a bank amount, it was converted at
         * a rate of 0 and the edit failed with a server error.
         */
        if ((before.native_amount === 0 && before.amount !== 0) || !(rate === null || rate > 0)) {
          throw new Refusal(
            "This is an exchange-rate gain or loss from Revalue, with no bank amount of its own. " +
            "To change it, delete it and revalue the account again.",
          );
        }
        const fx = resolveFx(db, editAccount, native, patch.date ?? before.date, { rate });
        patch = {
          ...patch,
          amount: fx!.ledger,
          splits: patch.splits?.length
            ? convertLines(patch.splits, fx!.ledger, editAccount.currency, ledgerCurrency(db, editAccount), fx!.rate)
            : patch.splits,
        };
        fxSets.push(["native_amount", fx!.native], ["fx_rate", fx!.rate], ["fx_rate_source", patch.fxRate ? "manual" : (before.fx_rate_source ?? "market")]);
      }
    } else if (patch.amount !== undefined && before.transfer_pair_id && before.partner) {
      // A same-currency leg whose partner is foreign (or in another budget's
      // currency): the two figures are not each other's negatives.
      const partnerAccount = getAccount(db, before.partner.account_id);
      if (partnerAccount && editAccount && (
        isForeignAccount(db, partnerAccount) ||
        ledgerCurrency(db, partnerAccount) !== ledgerCurrency(db, editAccount)
      ) && patch.amount !== before.amount) {
        throw new Refusal(
          "This is one side of a transfer between two currencies, with both amounts typed. " +
          "To change it, delete the transfer and record it again.",
        );
      }
    }

    if (patch.amount !== undefined && patch.amount !== before.amount) {
      refuseClosedAccounts(db, withPair(db, id, before.transfer_pair_id));
    }

    /*
     * A transfer leg is half of one movement, not a transaction of its own.
     *
     * The edit screen offered the full form for one, and this function wrote
     * whatever it was given to that row alone. Raising the outgoing side of a
     * ₹1,000 transfer to ₹3,000 left the incoming side at ₹1,000: two thousand
     * rupees left one account and arrived nowhere, and the identity was out by
     * that much in every month from then on. Flipping one side's direction did
     * the same thing in the other sign.
     *
     * So the amount and the date belong to the pair and move together, the
     * direction cannot change (that would make it a different transfer), and a
     * leg is never filed to an envelope — the money did not leave the
     * household. Cleared, memo and tags stay per-leg: each bank statement
     * clears its own side.
     */
    const partner = before.partner;
    if (before.transfer_pair_id) {
      if ((patch.categoryId ?? null) !== null || (patch.splits && patch.splits.length > 0)) {
        throw new Refusal(
          "This is one side of a transfer, so it has no envelope — the money moved " +
          "between your own accounts rather than being spent.",
        );
      }
      if (patch.amount !== undefined && Math.sign(patch.amount) !== Math.sign(before.amount)) {
        throw new Refusal(
          "A transfer's direction is fixed by which account it left. To send it the " +
          "other way, delete it and record the transfer in that direction.",
        );
      }
      // Nothing to write to the envelope columns of a leg.
      patch = { ...patch, categoryId: undefined, splits: undefined };
    }

    /*
     * D7 · A split transaction's amount is the sum of its lines. A new amount
     * with no lines left the old ones in place: a ₹3.36 card charge split
     * ₹1.12 / ₹2.24 and edited to 3 paise kept lines totalling ₹3.36, so the
     * payment envelope counted ₹3.33 more filed spending than the card was
     * charged — the identity out by +₹3.33 from 2026-01 — and on a bank account
     * the same ₹3.33 appeared in Ready to Assign from nowhere. The edit form
     * already refuses this; the rule belongs here, where every caller meets it.
     */
    if (
      before.is_split && patch.amount !== undefined && patch.amount !== before.amount &&
      patch.splits === undefined && patch.categoryId === undefined
    ) {
      throw new Refusal(
        `This transaction is split, so its amount is what its lines add up to. ` +
        `Change the lines along with the amount.`,
      );
    }

    if (patch.splits) {
      const amount = patch.amount ?? before.amount;
      const total = patch.splits.reduce((sum, s) => sum + s.amount, 0);
      if (total !== amount) {
        throw new Refusal(
          `The lines add up to ${formatPaise(total)}, but the transaction is ` +
          `${formatPaise(amount)}. They have to match.`,
        );
      }
    }

    // The same rule as creating: an edit cannot empty a transaction either.
    if (patch.amount === 0) {
      throw new Refusal("A transaction has to move some money. Enter an amount above zero.");
    }

    refusePaymentCategories(db, [
      patch.categoryId, ...(patch.splits ?? []).map((s) => s.categoryId),
    ]);

    // R6.l · Recategorising can cross budgets just as creating can.
    if (patch.categoryId !== undefined || patch.splits) {
      const account = getAccount(db, before.account_id);
      if (account) {
        const lines = patch.splits?.length
          ? patch.splits.map((sp) => sp.categoryId ?? null)
          : [patch.categoryId ?? null];
        for (const categoryId of lines) claimFilingFor(db, actor, account, categoryId);
      }
    }

    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const set = (col: string, value: string | number | null) => {
      sets.push(`${col} = ?`);
      params.push(value);
    };

    if (patch.date !== undefined) set("date", patch.date);
    if (patch.amount !== undefined) set("amount", patch.amount);
    if (patch.payeeId !== undefined) set("payee_id", patch.payeeId);
    if (patch.memo !== undefined) set("memo", patch.memo);
    if (patch.cleared !== undefined) set("cleared", patch.cleared ? 1 : 0);
    if (patch.ownerMemberId) refuseUnknownMember(db, patch.ownerMemberId);
    if (patch.ownerMemberId !== undefined) set("owner_member_id", patch.ownerMemberId);
    if (patch.cardId !== undefined) set("card_id", patch.cardId);
    if (patch.reimbursable !== undefined) set("reimbursable", patch.reimbursable ? 1 : 0);
    for (const [col, value] of fxSets) set(col, value);

    if (patch.splits !== undefined) {
      execute(db, `DELETE FROM transaction_splits WHERE transaction_id = ?`, id);
      if (patch.splits && patch.splits.length > 0) {
        set("is_split", 1);
        set("category_id", null);
        patch.splits.forEach((s, i) => {
          execute(
            db,
            `INSERT INTO transaction_splits (id,transaction_id,category_id,amount,memo,sort) VALUES (?,?,?,?,?,?)`,
            newId(), id, s.categoryId, s.amount, s.memo ?? null, i,
          );
        });
      } else {
        set("is_split", 0);
      }
    }
    if (patch.categoryId !== undefined && !patch.splits?.length) {
      set("category_id", patch.categoryId);
      if (before.is_split) {
        set("is_split", 0);
        execute(db, `DELETE FROM transaction_splits WHERE transaction_id = ?`, id);
      }
    }

    set("updated_at", nowIST());
    execute(db, `UPDATE transactions SET ${sets.join(", ")} WHERE id = ?`, ...params, id);

    /*
     * The partner takes the same amount, opposite sign, and the same date —
     * when this leg's actually change. The edit form posts both on every save,
     * and the legs of an imported transfer are dated by their own statements
     * (the card credits a payment two days after the bank sends it), so
     * rewriting the partner on any posted value moved the bank's leg to the
     * card's date on a memo edit: out of the bank's reconciled period, with
     * the checkpoint left asserting a balance that no longer held.
     */
    const amountMoved = patch.amount !== undefined && patch.amount !== before.amount;
    const dateMoved = patch.date !== undefined && patch.date !== before.date;
    if (partner && (amountMoved || dateMoved)) {
      execute(
        db,
        `UPDATE transactions SET amount = ?, date = ?, updated_at = ? WHERE id = ?`,
        amountMoved ? -patch.amount! : partner.amount,
        dateMoved ? patch.date! : partner.date,
        nowIST(), partner.id,
      );
    }

    if (patch.tags !== undefined) setTags(db, id, patch.tags);
    if (patch.payeeId) placePayee(db, patch.payeeId, id);
    if (patch.payeeId !== undefined && before.payee_id && before.payee_id !== patch.payeeId) {
      releasePayeeIfUnused(db, before.payee_id);
    }

    const after = editSnapshot(db, id)!;
    appendEvent(db, actor, {
      entity: "transaction", entityId: id, action: "update", before, after,
      summary: describeChange(before, after),
    });
    return after;
  });
}

function describeChange(before: Transaction, after: Transaction): string {
  const parts: string[] = [];
  if (before.amount !== after.amount) {
    parts.push(`amount ${formatPaise(before.amount)} → ${formatPaise(after.amount)}`);
  }
  if (before.date !== after.date) parts.push(`date ${formatDate(before.date)} → ${formatDate(after.date)}`);
  if (before.category_id !== after.category_id) parts.push("category changed");
  if (before.cleared !== after.cleared) parts.push(after.cleared ? "marked cleared" : "marked uncleared");
  return parts.length ? `Edited: ${parts.join(", ")}` : "Edited transaction";
}

/** F4.8: soft for 30 days with restore, then hard. */
export function deleteTransaction(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = getTransaction(db, id);
    if (!before) throw new Missing("That transaction does not exist.");
    // MONEY-CORE-14 · Deleting it again logged a second "Deleted" and moved
    // deleted_at, and so the end of its 30-day restore window.
    if (before.deleted_at) throw new Refusal("That transaction has already been deleted.");

    const ids = before.transfer_pair_id
      ? queryAll<{ id: string }>(
          db, `SELECT id FROM transactions WHERE transfer_pair_id = ?`, before.transfer_pair_id,
        ).map((r) => r.id)
      : [id];
    refuseClosedAccounts(db, ids);

    /*
     * MONEY-CORE-8 · The same B65 guard the create-undo runs. Deleting the
     * bank side of a ₹20,000 instalment gave the bank its money back while
     * the loan_payments row stayed — the loan still showed ₹15,000 of
     * principal repaid by money that had come home, and the loan account's
     * leg stayed live. Delete and undo remove the same rows, so they refuse
     * the same way.
     */
    /*
     * EXTRA-4 · A charge converted to EMI is where the plan came from. Deleting
     * it took the purchase off the card and left the plan, and the credit the
     * conversion put on the card for it: the card in credit for money never
     * spent, twelve instalments for a purchase the ledger no longer has.
     */
    const plan = convertedPlan(db, ids);
    if (plan) throw new Refusal(convertedRefusal(plan, "deleting"));
    // ENGINE-71 · …and so is the credit the conversion put on the card.
    const credited = conversionCreditPlan(db, ids);
    if (credited) throw new Refusal(conversionCreditRefusal(credited, "deleting"));
    // DEC-W23-11 · …and the loan account's side of a draw.
    const drawn = drawLegLoan(db, ids);
    if (drawn) throw new Refusal(drawLegRefusal(drawn.name, "deleting"), drawn.link);

    const dependant = loadBearingDependant(db, ids);
    if (dependant) {
      // DEC-T31-3 · A loan payment is removed on the loan's page, at any age.
      const loanPage = loanPageLink(db, ids);
      throw new Refusal(
        `That transaction is recorded as ${dependant}, so deleting it would ` +
        `leave that wrong. ` +
        (loanPage
          ? `Remove the payment on the loan's page (Payments, however old it is); its money goes with it.`
          : `Undo or delete ${dependant} first.`),
        loanPage,
      );
    }

    for (const target of ids) {
      execute(db, `UPDATE transactions SET deleted_at = ? WHERE id = ?`, nowIST(), target);
    }

    appendEvent(db, actor, {
      entity: "transaction", entityId: id, action: "delete", before,
      summary: `Deleted ${formatPaise(Math.abs(before.amount))} on ${formatDate(before.date)}`,
    });
  });
}

export function restoreTransaction(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const before = getTransaction(db, id);
    if (!before) throw new Missing("That transaction does not exist.");
    if (before.deleted_at) refuseClosedAccounts(db, withPair(db, id, before.transfer_pair_id));
    execute(db, `UPDATE transactions SET deleted_at = NULL WHERE id = ?`, id);
    if (before.transfer_pair_id) {
      execute(
        db, `UPDATE transactions SET deleted_at = NULL WHERE transfer_pair_id = ?`,
        before.transfer_pair_id,
      );
    }
    appendEvent(db, actor, {
      entity: "transaction", entityId: id, action: "restore", before,
      after: getTransaction(db, id),
      summary: `Restored the deleted transaction`,
    });
  });
}

/** Hard-delete anything soft-deleted longer than the window (F4.8). */
export function purgeDeleted(db: DB, olderThanDays = 30, today = todayIST()): number {
  const cutoff = addDays(today, -olderThanDays);
  /*
   * One statement used to delete every expired row at once, and the first one
   * anything still pointed at failed it on a foreign key — so nothing was ever
   * purged again, and the rest of housekeeping after it never ran. The row
   * that did it is the most ordinary one there is: an imported line, approved
   * from Review and then deleted, whose staged row still names it.
   *
   * The review queue's pointers are let go, as eraseTransaction does, except
   * that the staged row keeps its status: the household approved it and then
   * deleted the result, which is not a reason to offer it for review again.
   * A row that something derived still leans on (a loan instalment, a lot, a
   * converted EMI plan) is left soft-deleted rather than orphaning that record.
   */
  return transact(db, () => {
    const expired = queryAll<{ id: string }>(
      db, `SELECT id FROM transactions WHERE deleted_at IS NOT NULL AND deleted_at < ?`, cutoff,
    ).map((r) => r.id);
    const leaning = [
      ...TRANSACTION_DEPENDANTS,
      { table: "loans", column: "converted_from_transaction_id", describe: "" },
    ];
    let purged = 0;
    for (const id of expired) {
      const held = leaning.some((dep) =>
        (queryOne<{ n: number }>(
          db, `SELECT COUNT(*) AS n FROM ${dep.table} WHERE ${dep.column} = ?`, id,
        )?.n ?? 0) > 0);
      if (held) continue;
      execute(db, `UPDATE staged_transactions SET transaction_id = NULL WHERE transaction_id = ?`, id);
      execute(db, `UPDATE staged_transactions SET duplicate_of_id = NULL WHERE duplicate_of_id = ?`, id);
      unlinkBorrowed(db, id);
      const payeeId = getTransaction(db, id)?.payee_id ?? null;
      purged += execute(db, `DELETE FROM transactions WHERE id = ?`, id);
      releasePayeeIfUnused(db, payeeId);
    }
    return purged;
  });
}

// ---------------------------------------------------------------------------
// Transfers — F4.4, and card payments under R6
// ---------------------------------------------------------------------------

export interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  /**
   * Set only by the code that manages a derived account (family lending), for
   * which a transfer *is* how its value is recorded. See the guard in
   * createTransfer.
   */
  managedBy?: "family-loans";
  /** A positive amount: what arrives in the destination account, in its currency. */
  amount: Paise;
  /**
   * FX · What left the source account, in *its* currency, when the two
   * accounts keep different ones. Both are typed (the bank's two figures), and
   * the rate between them is implied, never applied. Omitted means the same
   * figure as `amount`, which is every transfer between accounts in one
   * currency.
   */
  fromAmount?: Paise;
  /**
   * CUR-2 · For a transfer whose budget figure has to be worked out (neither
   * account is in the budget's currency, as dinars to yen in a rupee budget):
   * the rate somebody typed (budget currency for one unit of the account's),
   * or the budget's figure itself, as on a foreign-account entry. Without it
   * the stored rate for the date is used, and there may be none. Refused when
   * the transfer needs no such figure, so a typed rate is never dropped.
   */
  fx?: { rate?: number | null; ledgerAmount?: Paise | null } | null;
  date?: IsoDate;
  memo?: string | null;
  cleared?: boolean;
  /**
   * What the bank took for moving it: an IMPS or NEFT charge, a demat transfer
   * fee, the markup on a currency conversion.
   *
   * Charged to the source account on top of `amount`, so ₹10,000 sent with a
   * ₹5 fee leaves ₹10,005 and delivers ₹10,000 — which is what the statement
   * will say. It needs a category because it is spending: money leaving the
   * budget accounts with no envelope against it would move Ready to Assign
   * instead, and the household would find its unassigned money quietly
   * shrinking with no line item to explain it.
   */
  fee?: { amount: Paise; categoryId: string } | null;
}

/**
 * Create both legs of a transfer (F4.4).
 *
 * A transfer to a Credit account is a card payment: it reduces that card's
 * payment category and touches no spending category (R6). That falls out of
 * the engine's derivation rather than needing a special case here — see
 * `docs/dev/01-engine-derivation.md` §5.
 */
export interface CategoryLine {
  categoryId: string | null;
  /** Null on the first line, which takes whatever the others leave. */
  amount: Paise | null;
}

export interface ResolvedLines {
  categoryId: string | null;
  splits: SplitInput[] | null;
}

/**
 * Category lines into either one category or a set of splits.
 *
 * There is no "main" category and never really was — a transaction has
 * envelopes, and usually one. Asking for a category *and* a split section
 * meant a box that silently meant nothing while the section was open, and a
 * long tail of bugs about what it should say, whether it was required, and
 * what happened to what you had typed in it.
 *
 * So: lines. The **first carries no amount** and takes whatever the others
 * leave. One line is an ordinary single-envelope transaction. Add a ₹900 line
 * to a ₹2,400 total and the first quietly becomes ₹1,500.
 *
 * That is also why the lines can no longer fail to add up. The remainder is
 * computed rather than typed, so the arithmetic that used to be the person's
 * problem — and the refusal when they got it wrong — stops existing. What can
 * still go wrong is claiming *more* than the transaction holds, and that is
 * refused with the figures.
 */
export function resolveCategoryLines(total: Paise, lines: CategoryLine[]): ResolvedLines {
  const first = lines[0] ?? { categoryId: null, amount: null };
  const rest = lines.slice(1).filter((l) => l.amount !== null && l.amount !== 0);

  if (rest.length === 0) return { categoryId: first.categoryId, splits: null };

  const claimed = rest.reduce((sum, l) => sum + (l.amount ?? 0), 0);
  const remainder = (total - claimed) as Paise;

  /*
   * The remainder has to be real money on the same side of zero as the
   * transaction. Claiming more than there is would otherwise make the first
   * line negative — money appearing in an envelope because two others took too
   * much — which is exactly the kind of quiet impossibility the identity exists
   * to prevent.
   *
   * The two ways to get here are different mistakes and take different
   * sentences. One message covered both and was wrong about one of them: told
   * that ₹6,000 of lines "leaves nothing" out of ₹5,000, the reader has to work
   * out for themselves that they are ₹1,000 over. And "give the later lines
   * less than the total" is no help at all to somebody whose actual intent was
   * to file the whole amount into one envelope — the fix there is to move it up
   * to the first line, which the old wording never mentioned.
   */
  if (remainder === 0) {
    throw new Refusal(
      `Those lines come to the whole ${formatPaise(Math.abs(total) as Paise)}, leaving ` +
      "nothing for the first one. " +
      (rest.length === 1
        ? "If all of it goes to one envelope, choose it on the first line and clear the amount below."
        : "Give them less than the total, or move one up to the first line and clear its amount."),
    );
  }
  if ((total < 0) !== (remainder < 0)) {
    throw new Refusal(
      `Those lines come to ${formatPaise(Math.abs(claimed) as Paise)}, which is ` +
      `${formatPaise(Math.abs(remainder) as Paise)} more than the ` +
      `${formatPaise(Math.abs(total) as Paise)} being filed. Give them less than the ` +
      "total — the first line takes whatever is left.",
    );
  }

  return {
    categoryId: null,
    splits: [
      { categoryId: first.categoryId, amount: remainder },
      ...rest.map((l) => ({ categoryId: l.categoryId, amount: l.amount as Paise })),
    ],
  };
}

/**
 * B99, checked against the lines rather than only the single-envelope case.
 *
 * `hasSplits` was treated as satisfying the rule on its own: an entry that is
 * split obviously names its envelopes, since the lines carry them. That stopped
 * being true when the first line became one that may legitimately be blank —
 * blank means Ready to Assign, which is right for income and is uncategorised
 * spending for anything else. A ₹5,000 expense with ₹1,000 named and the first
 * line left empty was accepted, and filed ₹4,000 against no envelope at all:
 * precisely the queue of unrecorded spending B99 exists to prevent, now arriving
 * through the split path instead of the box that used to offer it.
 *
 * Income stays exempt for B99's own reason — its job is to land in Ready to
 * Assign and wait to be given one.
 */
/**
 * MONEY-CORE-15 · "Who spent it" has to be somebody in the household. A stale
 * form after a member was removed, or a crafted post, named one that is not,
 * and the insert failed on the members foreign key — a 500, logged as a server
 * fault, for what is an answer the household can act on.
 */
function refuseUnknownMember(db: DB, memberId: string): void {
  if (!queryOne(db, `SELECT 1 FROM members WHERE id = ?`, memberId)) {
    throw new Refusal("That member is not in this household. Pick who spent it again.");
  }
}

export function outgoingLacksEnvelope(total: Paise, filed: ResolvedLines): boolean {
  if (total >= 0) return false;
  return filed.splits
    ? filed.splits.some((line) => !line.categoryId)
    : !filed.categoryId;
}

export function createTransfer(db: DB, actor: Actor, input: TransferInput): [Transaction, Transaction] {
  if (input.amount <= 0) throw new Refusal("Enter an amount greater than zero to transfer.");
  if (input.fromAccountId === input.toAccountId) throw new Refusal("Pick two different accounts.");

  return transact(db, () => {
    const from = getAccount(db, input.fromAccountId);
    const to = getAccount(db, input.toAccountId);
    if (!from || !to) throw new Missing("That account does not exist.");

    /*
     * A derived account is worth what its own records say — holdings for a
     * demat, a schedule for a loan, dated valuations for gold — so a plain
     * transfer into one is stored and then counted nowhere. ₹5,000 moved from
     * the bank into an investment account left the bank and never appeared in
     * the investment's value: net worth fell by exactly ₹5,000 and nothing
     * said why. The Add form already kept these accounts out; the transfer form
     * offered them. Each has its own screen that records the money properly.
     *
     * Family loans are the exception that proves it: their value is *derived
     * from* the transfers behind them, so the lending code passes managedBy.
     */
    for (const account of [from, to]) {
      if (!DERIVED_VALUE_SUBTYPES.has(account.subtype)) continue;
      if (account.subtype === "family-loan" && input.managedBy === "family-loans") continue;
      const where = MANAGED_SUBTYPES[account.subtype]?.label ?? "the Portfolio page";
      throw new Refusal(
        `"${account.name}" is valued from its own records, so money moved into or out ` +
        `of it here would be counted nowhere. Record it on ${where} instead.`,
      );
    }

    // D5 / D9 · Another budget's card: the claim that absorbs it must exist first.
    prepareTransferClaim(db, actor, from, to);

    const pairId = newId();
    const date = input.date ?? todayIST();
    const isCardPayment = to.kind === "credit";
    /*
     * 15 · Each leg's memo names the other account, and each leg is read by
     * whoever can see its own account. ₹1,000 moved from Priya's private
     * account into the joint one put "Transfer from <her account's name>" in
     * Ravi's register, on his transaction page, in Search and in his CSV
     * export — a private account named on four screens. A leg names the other
     * side only when everyone who can read the leg can also see that side.
     */
    const nameOn = (
      leg: { visibility: string; holder_member_id: string | null },
      other: { name: string; visibility: string; holder_member_id: string | null },
    ): string =>
      other.visibility !== "private" ||
      (leg.visibility === "private" && leg.holder_member_id === other.holder_member_id)
        ? other.name
        : "a private account";
    const memo = input.memo ??
      (isCardPayment ? `Card payment — ${nameOn(from, to)}` : `Transfer to ${nameOn(from, to)}`);

    const fee = input.fee && input.fee.amount > 0 ? input.fee : null;
    if (fee) {
      if (fee.amount < 0) throw new Refusal("A fee cannot be negative.");
      refusePaymentCategories(db, [fee.categoryId]);
    }

    /*
     * FX · Each leg is kept in its own budget's figure, and each foreign leg
     * also keeps the bank's. Between two accounts of one budget the two
     * budget figures have to be each other's negatives, or the money would
     * appear or vanish on the way (01 §3), so the leg in the budget's own
     * currency decides both and the other leg's rate is implied by it.
     */
    const fromAmount = input.fromAmount ?? input.amount;
    if (fromAmount <= 0) throw new Refusal("Enter what left the first account, above zero.");
    /*
     * CUR-6 · In one currency what leaves is what arrives. A second figure
     * was accepted here whatever the currencies: ₹1,228 left one rupee
     * account, ₹1,436 arrived in the other, and the budget was out by the
     * difference from then on. The transfer form never sends it; this stops
     * any other caller (a script, an AI tool). A bank charge is `fee`.
     */
    if (from.currency === to.currency && fromAmount !== input.amount) {
      throw new Refusal(
        `${from.nickname || from.name} and ${to.nickname || to.name} are both in ${from.currency}, so what leaves one is ` +
        "what arrives in the other. Give one amount; a bank charge on the transfer is recorded as a charge.",
      );
    }
    const typedFx = input.fx && (input.fx.rate != null || input.fx.ledgerAmount != null) ? input.fx : null;
    if (typedFx?.ledgerAmount != null && typedFx.ledgerAmount <= 0) {
      throw new Refusal("Enter the budget's figure for the transfer, above zero.");
    }
    const legs = transferLedger(db, from, to, fromAmount, input.amount, date, typedFx);

    const out = createTransaction(db, actor, {
      accountId: input.fromAccountId,
      amount: -fromAmount,
      date, memo, cleared: input.cleared,
      ...(legs.from !== null ? { fx: { ledgerAmount: -legs.from } } : {}),
    });
    const back = createTransaction(db, actor, {
      accountId: input.toAccountId,
      amount: input.amount,
      date,
      memo: isCardPayment ? `Card payment from ${nameOn(to, from)}` : `Transfer from ${nameOn(to, from)}`,
      cleared: input.cleared,
      ...(legs.to !== null ? { fx: { ledgerAmount: legs.to } } : {}),
    });

    execute(db, `UPDATE transactions SET transfer_pair_id = ? WHERE id IN (?, ?)`, pairId, out.id, back.id);

    /*
     * The fee is a third transaction, not a bigger outgoing leg, and it is
     * deliberately left outside the transfer pair. Inside it, the two legs
     * would no longer cancel and every report that excludes transfers would
     * quietly swallow a real expense. Outside it, the fee behaves like any
     * other categorised spend — it shows up in the envelope, in the reports and
     * in the month's spending, which is where somebody would go looking for it.
     */
    const feeRow = !fee ? null : createTransaction(db, actor, {
      accountId: input.fromAccountId,
      amount: -fee.amount as Paise,
      // FX · A charge in a foreign account is priced at the transfer's own rate.
      ...(out.fx_rate ? { fx: { rate: out.fx_rate } } : {}),
      date,
      categoryId: fee.categoryId,
      memo: isCardPayment
        ? `Charge on payment to ${nameOn(from, to)}`
        : `Charge on transfer to ${nameOn(from, to)}`,
      cleared: input.cleared,
    });

    appendEvent(db, actor, {
      entity: "transfer", entityId: pairId, action: "create",
      after: {
        from: from.name, to: to.name, amount: input.amount, date,
        ...(fromAmount !== input.amount || from.currency !== to.currency
          ? { fromAmount, fromCurrency: from.currency, toCurrency: to.currency } : {}),
        // MONEY-CORE-5 · The fee's id, so undoing the transfer takes it too.
        ...(fee ? { fee: fee.amount, feeTransactionId: feeRow!.id } : {}),
      },
      summary:
        (from.currency === to.currency
          ? (isCardPayment
            ? `Paid ${formatIn(input.amount, to.currency)} to ${to.name} from ${from.name}`
            : `Moved ${formatIn(input.amount, to.currency)} from ${from.name} to ${to.name}`)
          : `${isCardPayment ? "Paid" : "Moved"} ${formatIn(fromAmount, from.currency)} from ${from.name}, ` +
            `${formatIn(input.amount, to.currency)} into ${to.name}`) +
        (fee ? `, plus ${formatIn(fee.amount, from.currency)} in charges` : ""),
    });

    return [getTransaction(db, out.id)!, getTransaction(db, back.id)!];
  });
}

/**
 * FX · Each leg's budget figure, or null for a leg whose account is not
 * foreign (its own figure is already its budget's). Positive magnitudes.
 */
type TransferSide = { kind: string; currency: string; budget_id: string | null; name: string };

/**
 * CUR-2 · Which side of a transfer has its budget figure worked out from a
 * rate, and so can take one that was typed: "to" or "from", or null when the
 * two amounts already settle it (one of the accounts is in the budget's own
 * currency). The currency of a typed budget figure is that side's budget's.
 *
 * Between two budgets in different currencies, each with a foreign account,
 * both sides need a rate; the typed one goes to the side with none stored.
 */
export function transferFxSide(db: DB, from: TransferSide, to: TransferSide, date: IsoDate): "from" | "to" | null {
  const fromForeign = isForeignAccount(db, from);
  const toForeign = isForeignAccount(db, to);
  const fromLedger = ledgerCurrency(db, from);
  const toLedger = ledgerCurrency(db, to);
  const internal = from.kind !== "tracking" && to.kind !== "tracking" &&
    (from.budget_id === to.budget_id || fromLedger === toLedger);
  if (internal) return fromForeign && toForeign && from.currency !== toLedger ? "to" : null;
  const toNeeds = toForeign && from.currency !== toLedger;
  const fromNeeds = fromForeign && to.currency !== fromLedger;
  if (toNeeds && fromNeeds) {
    const lacks = (account: TransferSide, ledger: string): boolean =>
      rateOn(db, account.currency, ledger, date) === null;
    return lacks(to, toLedger) || !lacks(from, fromLedger) ? "to" : "from";
  }
  return toNeeds ? "to" : fromNeeds ? "from" : null;
}

function transferLedger(
  db: DB,
  from: TransferSide,
  to: TransferSide,
  fromNative: Paise, toNative: Paise, date: IsoDate,
  typed?: FxInput | null,
): { from: Paise | null; to: Paise | null } {
  const fromForeign = isForeignAccount(db, from);
  const toForeign = isForeignAccount(db, to);
  const side = transferFxSide(db, from, to, date);
  if (typed && side === null) {
    throw new Refusal(
      "This transfer needs no rate: the two amounts already say what it came to in the budget's " +
      "currency. Leave the rate and the budget's figure blank.",
    );
  }
  if (!fromForeign && !toForeign) return { from: null, to: null };
  const fromLedger = ledgerCurrency(db, from);
  const toLedger = ledgerCurrency(db, to);

  /** One leg's figure, from its own native amount or the other side's. */
  const single = (
    account: typeof from, native: Paise, ledger: string, other: typeof from, otherNative: Paise,
  ): Paise => {
    if (other.currency === ledger) return otherNative;
    const mine = typed && side === (account === to ? "to" : "from") ? typed : undefined;
    return resolveFx(db, account, native, date, mine)!.ledger;
  };

  /*
   * BUDGET-1 · Two budgets that keep the same currency share one figure too.
   * A euro account in one rupee budget paying a dollar card in another had
   * each leg priced at its own currency's rate: the claim between the budgets
   * took the payer's ₹83,996 and the card's payment envelope moved by the
   * card's ₹84,100, so the card's budget was out by ₹104 from that month on.
   */
  const internal = from.kind !== "tracking" && to.kind !== "tracking" &&
    (from.budget_id === to.budget_id || fromLedger === toLedger);
  if (internal) {
    // One figure for both: the plain leg's, else the destination's converted.
    const shared = !toForeign ? toNative : !fromForeign ? fromNative
      : single(to, toNative, toLedger, from, fromNative);
    return { from: fromForeign ? shared : null, to: toForeign ? shared : null };
  }
  return {
    from: fromForeign ? single(from, fromNative, fromLedger, to, toNative) : null,
    to: toForeign ? single(to, toNative, toLedger, from, fromNative) : null,
  };
}

// ---------------------------------------------------------------------------
// Payees — F5
// ---------------------------------------------------------------------------

export interface Payee {
  id: string;
  name: string;
  default_account_id: string | null;
  merged_into_id: string | null;
}

/**
 * Find or create a payee by clean name, recording the raw string it came from
 * (F5.1, P4). Every raw string ever mapped is retained forever.
 */
export function resolvePayee(
  db: DB, actor: Actor, name: string, raw?: string | null,
  /**
   * Decision 6 · `forRow`: the payee is being made for a row about to name it,
   * and that row says where it began (placePayee). Without it, a payee typed
   * on its own is a household name from the start.
   */
  opts: {
    forRow?: boolean;
    /**
     * The name was typed: it is the payee, whatever the raw string is already
     * an alias of. An imported row's narration is always an alias of its
     * current payee, so letting the alias win made renaming one a no-op.
     */
    byName?: boolean;
  } = {},
): Payee {
  const clean = name.trim();
  if (!clean) throw new Refusal("A payee needs a name.");

  return transact(db, () => {
    if (raw && !opts.byName) {
      const viaAlias = queryOne<Payee>(
        db,
        `SELECT p.* FROM payee_aliases a JOIN payees p ON p.id = a.payee_id WHERE a.raw = ?`,
        raw,
      );
      if (viaAlias) return followMerge(db, viaAlias);
    }

    let payee = queryOne<Payee>(db, `SELECT * FROM payees WHERE name = ? COLLATE NOCASE`, clean);
    if (!payee) {
      const id = newId();
      // For a row: not yet placed, until that row says where it began.
      execute(
        db, `INSERT INTO payees (id,name,created_at,hidden_origin) VALUES (?,?,?,?)`,
        id, clean, nowIST(), opts.forRow ? null : 0,
      );
      payee = queryOne<Payee>(db, `SELECT * FROM payees WHERE id = ?`, id)!;
      appendEvent(db, actor, {
        entity: "payee", entityId: id, action: "create", after: payee,
        summary: `Added the payee "${clean}"`,
      });
    }

    if (raw) addAlias(db, payee.id, raw);
    return followMerge(db, payee);
  });
}

/**
 * The payee an id now stands for: itself, or the one it was merged into. A
 * row that captured a payee id before a merge (an import staged the day
 * before) posts to the winner, or the merge would quietly undo itself.
 */
export function livePayeeId(db: DB, payeeId: string): string {
  const payee = queryOne<Payee>(db, `SELECT * FROM payees WHERE id = ?`, payeeId);
  return payee ? followMerge(db, payee).id : payeeId;
}

function followMerge(db: DB, payee: Payee): Payee {
  let current = payee;
  for (let i = 0; i < 10 && current.merged_into_id; i++) {
    const next = queryOne<Payee>(db, `SELECT * FROM payees WHERE id = ?`, current.merged_into_id);
    if (!next) break;
    current = next;
  }
  return current;
}

function addAlias(db: DB, payeeId: string, raw: string): void {
  const existing = queryOne<{ id: string }>(db, `SELECT id FROM payee_aliases WHERE raw = ?`, raw);
  if (existing) return;
  execute(
    db, `INSERT INTO payee_aliases (id,payee_id,raw,created_at) VALUES (?,?,?,?)`,
    newId(), payeeId, raw, nowIST(),
  );
}

/**
 * Decision 6 (P-1) · Where a payee began. A payee is created for a row; the
 * first row it lands on says whether it is a household name (everyone can see
 * that row) or one member's merchant (somebody cannot). Settled once.
 */
function placePayee(db: DB, payeeId: string, transactionId: string): void {
  const payee = queryOne<{ hidden_origin: number | null }>(
    db, `SELECT hidden_origin FROM payees WHERE id = ?`, payeeId,
  );
  if (!payee || payee.hidden_origin !== null) return;
  execute(
    db, `UPDATE payees SET hidden_origin = ? WHERE id = ?`,
    hiddenFromSomeone(db, transactionId) ? 1 : 0, payeeId,
  );
}

function hiddenFromSomeone(db: DB, transactionId: string): boolean {
  for (const { id } of queryAll<{ id: string }>(db, `SELECT id FROM members`)) {
    const hidden = hiddenTransactionSql("t", id);
    const row = queryOne<{ one: number }>(
      db, `SELECT 1 AS one FROM transactions t WHERE t.id = ? AND ${hidden.sql}`,
      transactionId, ...hidden.params,
    );
    if (row) return true;
  }
  return false;
}

/**
 * Decision 6 (P-1) · A payee that began in private and that nothing uses any
 * more goes, aliases and all. Left behind, it was "used nowhere" — and so in
 * every member's /payees, Add form and /activity: renaming, purging or undoing
 * the one private row handed the merchant's name to the household.
 *
 * A household name (began on a row everyone could see) stays, as does one
 * merged into another (its merge's undo needs it) or still named by anything.
 */
export function releasePayeeIfUnused(db: DB, payeeId: string | null | undefined): void {
  if (!payeeId) return;
  const payee = queryOne<{ hidden_origin: number | null; merged_into_id: string | null }>(
    db, `SELECT hidden_origin, merged_into_id FROM payees WHERE id = ?`, payeeId,
  );
  if (!payee || payee.hidden_origin === 0 || payee.merged_into_id) return;
  if (dependantsOf(db, "payees", payeeId, { own: ["payee_aliases.payee_id"] }).length > 0) return;
  execute(db, `DELETE FROM payee_aliases WHERE payee_id = ?`, payeeId);
  execute(db, `DELETE FROM payees WHERE id = ?`, payeeId);
}

/**
 * A private payee released above, wanted back by the undo of the edit that
 * renamed it away: put back under its own id, from the event that created it
 * — or the payee of that name, if one has appeared since.
 */
function revivePayee(db: DB, payeeId: string): Payee | null {
  const created = queryOne<{ after_json: string | null }>(
    db, `SELECT after_json FROM events WHERE entity = 'payee' AND entity_id = ? AND action = 'create'`,
    payeeId,
  );
  let name: string | undefined;
  let createdAt: string | undefined;
  try {
    const after = created?.after_json ? JSON.parse(created.after_json) : null;
    name = typeof after?.name === "string" ? after.name : undefined;
    createdAt = typeof after?.created_at === "string" ? after.created_at : undefined;
  } catch { /* unreadable: treated as gone */ }
  if (!name) return null;
  const sameName = queryOne<Payee>(db, `SELECT * FROM payees WHERE name = ? COLLATE NOCASE`, name);
  if (sameName) return sameName;
  execute(
    db, `INSERT INTO payees (id,name,created_at,hidden_origin) VALUES (?,?,?,1)`,
    payeeId, name, createdAt ?? nowIST(),
  );
  return getPayee(db, payeeId);
}

export function listPayees(db: DB, viewerMemberId?: string | null): Payee[] {
  /*
   * 15 · A payee is a household-wide name, and mostly that is right: the same
   * DMart is everybody's DMart. But one that has only ever been seen on a
   * private account is not a shared fact at all — it is where one member spent,
   * and offering it in everybody's payee list and every Add form gave that away
   * one merchant at a time.
   *
   * Visible means: used at least once somewhere the viewer can see, or used
   * nowhere yet (a payee somebody typed and has not spent against is nobody's
   * secret). Omitted viewer means every payee, which is what an export wants.
   *
   * Decision 6 · "Used nowhere" counts only for a payee that began on a row
   * everyone could see. One that began in private is deleted once its last row
   * goes (releasePayeeIfUnused); until then — staged for review, say — it is
   * nobody's to list.
   */
  if (viewerMemberId === undefined) {
    return queryAll<Payee>(db, `SELECT * FROM payees WHERE merged_into_id IS NULL ORDER BY name`);
  }
  /*
   * WEB-2 · The whole of the transaction rule, envelope half included. Only
   * the account half was applied here, so a merchant Ravi files to his own
   * envelope from a household-visible account was in Priya's /payees, her Add
   * form's list, /activity and her export, while every screen that lists his
   * transaction hid it.
   */
  const hidden = hiddenTransactionSql("t", viewerMemberId);
  return queryAll<Payee>(
    db,
    `SELECT p.* FROM payees p
      WHERE p.merged_into_id IS NULL
        AND (
          (NOT EXISTS (SELECT 1 FROM transactions t WHERE t.payee_id = p.id) AND p.hidden_origin IS 0)
          OR EXISTS (
            SELECT 1 FROM transactions t
             WHERE t.payee_id = p.id AND NOT ${hidden.sql}
          )
        )
      ORDER BY p.name`,
    ...hidden.params,
  );
}

/**
 * The ids of the payees above, for a caller that needs to test one — plus the
 * payees merged into a visible one.
 *
 * A merged payee drops out of every list, which is right for choosing a payee
 * and wrong for deciding whether somebody may see an event about one. The
 * activity log asks this, and the loser of a merge is exactly the payee a merge
 * event names: without this, no member could see — or undo — a merge at all.
 * A merged payee is as visible as the payee it now resolves to.
 */
export function visiblePayeeIds(db: DB, viewerMemberId: string | null): Set<string> {
  const listed = new Set(listPayees(db, viewerMemberId).map((p) => p.id));
  const visible = new Set(listed);
  const mergedInto = new Map(queryAll<{ id: string; merged_into_id: string }>(
    db, `SELECT id, merged_into_id FROM payees WHERE merged_into_id IS NOT NULL`,
  ).map((m) => [m.id, m.merged_into_id]));
  /*
   * MONEY-CORE-20 · To the end of the chain, as followMerge does. One level
   * only, "D-Mart Ltd" merged into "DMart" vanished from Activity — its undo
   * a 404 — the moment "DMart" was merged into "DMart Ready", because "DMart"
   * was no longer listed.
   */
  for (const id of mergedInto.keys()) {
    let current = id;
    for (let i = 0; i < 10 && mergedInto.has(current); i++) current = mergedInto.get(current)!;
    if (listed.has(current)) visible.add(id);
  }
  return visible;
}

/** A payee and every payee it has since been merged into, in order. */
function mergeChain(db: DB, payeeId: string): string[] {
  const chain = [payeeId];
  for (let i = 0; i < 10; i++) {
    const next = queryOne<{ merged_into_id: string | null }>(
      db, `SELECT merged_into_id FROM payees WHERE id = ?`, chain[chain.length - 1]!,
    )?.merged_into_id;
    if (!next || chain.includes(next)) break;
    chain.push(next);
  }
  return chain;
}

export function getPayee(db: DB, id: string): Payee | null {
  return queryOne<Payee>(db, `SELECT * FROM payees WHERE id = ?`, id);
}

/** F5.2: merging preserves all history and mappings. */
export function mergePayees(db: DB, actor: Actor, loserId: string, winnerId: string): void {
  if (loserId === winnerId) throw new Refusal("Pick two different payees.");
  transact(db, () => {
    const loser = getPayee(db, loserId);
    const winner = getPayee(db, winnerId);
    if (!loser || !winner) throw new Missing("That payee does not exist.");
    /*
     * Either side already merged away is a stale page — a second tab, or the
     * list from before the first merge. Merging "DMart" back into "D-Mart
     * Ltd" after the opposite merge left both rows pointing at each other: a
     * cycle, both gone from every list, and the merchant impossible to see,
     * rename or merge again (MONEY-CORE-13). Undo the earlier merge instead.
     */
    for (const p of [loser, winner]) {
      if (p.merged_into_id) {
        throw new Refusal(`"${p.name}" was already merged into another payee. Reload the page and try again.`);
      }
    }

    /*
     * Record exactly what moves, so the merge can be undone. The event used to
     * hold only the two payees, and undo could do no more than clear
     * merged_into_id: the loser reappeared in the list with none of its
     * transactions and none of its aliases, which had all stayed with the
     * winner. "Un-merged" said the undo; it had un-merged a name.
     */
    const movedTransactionIds = queryAll<{ id: string }>(
      db, `SELECT id FROM transactions WHERE payee_id = ?`, loserId,
    ).map((r) => r.id);
    const movedAliasIds = queryAll<{ id: string }>(
      db, `SELECT id FROM payee_aliases WHERE payee_id = ?`, loserId,
    ).map((r) => r.id);

    execute(db, `UPDATE transactions SET payee_id = ? WHERE payee_id = ?`, winnerId, loserId);
    execute(db, `UPDATE payee_aliases SET payee_id = ? WHERE payee_id = ?`, winnerId, loserId);
    // Kept rather than deleted, so the old name still resolves.
    execute(db, `UPDATE payees SET merged_into_id = ? WHERE id = ?`, winnerId, loserId);

    appendEvent(db, actor, {
      entity: "payee", entityId: loserId, action: "merge", before: loser,
      after: { ...winner, movedTransactionIds, movedAliasIds },
      summary: `Merged "${loser.name}" into "${winner.name}"`,
    });
  });
}

export interface PayeeStats {
  count: number;
  total: Paise;
  average: Paise;
  firstSeen: IsoDate | null;
  lastSeen: IsoDate | null;
  lastAmount: Paise | null;
  usualCategoryId: string | null;
}

/**
 * F5.3, F5.4: what the entry sheet shows when a payee is chosen.
 *
 * MONEY-CORE-21 · Counted over what `viewerMemberId` may see. A payee is a
 * household-wide name, but its history is not: Ravi's /payees said "2
 * transactions · ₹45,801 total" for a Zomato he had spent ₹123 at, and his Add
 * form carried ₹45,678 on 20-09 as the payee's last amount — Priya's spend on
 * her private account, amount and date. listPayees is filtered so that a
 * private merchant is not given away; the figures beside a shared one are
 * filtered the same way (memberScope's rule, envelopes included). Omitted
 * viewer means every transaction, as for listPayees.
 */
export function payeeStats(db: DB, payeeId: string, viewerMemberId?: string | null): PayeeStats {
  const hidden = viewerMemberId === undefined
    ? { sql: "0", params: [] as (string | null)[] }
    : hiddenTransactionSql("t", viewerMemberId);
  const seen = `t.payee_id = ? AND t.deleted_at IS NULL AND NOT ${hidden.sql}`;

  const agg = queryOne<{
    count: number; total: number; first_seen: string | null; last_seen: string | null;
  }>(
    db,
    `SELECT COUNT(*) AS count, COALESCE(SUM(amount),0) AS total,
            MIN(date) AS first_seen, MAX(date) AS last_seen
       FROM transactions t WHERE ${seen}`,
    payeeId, ...hidden.params,
  );

  const last = queryOne<{ amount: number }>(
    db,
    `SELECT amount FROM transactions t WHERE ${seen}
      ORDER BY date DESC, created_at DESC LIMIT 1`,
    payeeId, ...hidden.params,
  );

  const usual = queryOne<{ category_id: string }>(
    db,
    `SELECT category_id FROM transactions t
      WHERE ${seen} AND category_id IS NOT NULL
      GROUP BY category_id ORDER BY COUNT(*) DESC LIMIT 1`,
    payeeId, ...hidden.params,
  );

  const count = agg?.count ?? 0;
  const total = agg?.total ?? 0;
  return {
    count,
    total,
    average: count > 0 ? Math.round(total / count) : 0,
    firstSeen: agg?.first_seen ?? null,
    lastSeen: agg?.last_seen ?? null,
    lastAmount: last?.amount ?? null,
    usualCategoryId: usual?.category_id ?? null,
  };
}

/**
 * MONEY-CORE-21 · The raw bank strings a payee has been matched from, as far as
 * `viewerMemberId` may see them. An alias is a narration or raw payee off
 * somebody's statement ("UPI-ZOMATO-PRIYA@OKAXIS"); one seen only on another member's
 * private account, or only in their imports, is theirs. One nobody's row
 * carries any more is nobody's secret.
 */
export function payeeAliases(
  db: DB, payeeId: string, viewerMemberId: string | null, limit = 5,
): string[] {
  const hiddenTx = hiddenTransactionSql("t", viewerMemberId);
  const hiddenAcc = hiddenAccountSql("a", viewerMemberId);
  return queryAll<{ raw: string }>(
    db,
    `SELECT pa.raw FROM payee_aliases pa
      WHERE pa.payee_id = ?
        AND (
          EXISTS (SELECT 1 FROM transactions t
                   WHERE pa.raw IN (t.raw_narration, t.raw_payee) AND NOT ${hiddenTx.sql})
          OR NOT (
            EXISTS (SELECT 1 FROM transactions t WHERE pa.raw IN (t.raw_narration, t.raw_payee))
            OR EXISTS (SELECT 1 FROM staged_transactions st JOIN accounts a ON a.id = st.account_id
                        WHERE pa.raw IN (st.raw_narration, st.raw_payee) AND ${hiddenAcc.sql})
          )
        )
      ORDER BY pa.created_at LIMIT ?`,
    payeeId, ...hiddenTx.params, ...hiddenAcc.params, limit,
  ).map((r) => r.raw);
}

// ---------------------------------------------------------------------------
// Tags — F12
// ---------------------------------------------------------------------------

export function setTags(db: DB, transactionId: string, names: string[]): void {
  execute(db, `DELETE FROM transaction_tags WHERE transaction_id = ?`, transactionId);
  for (const raw of names) {
    const name = raw.trim().replace(/^#/, "");
    if (!name) continue;
    let tag = queryOne<{ id: string }>(db, `SELECT id FROM tags WHERE name = ? COLLATE NOCASE`, name);
    if (!tag) {
      const id = newId();
      execute(db, `INSERT INTO tags (id,name,created_at) VALUES (?,?,?)`, id, name, nowIST());
      tag = { id };
    }
    execute(
      db,
      `INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?,?)`,
      transactionId, tag.id,
    );
  }
}

export function tagsFor(db: DB, transactionId: string): string[] {
  return queryAll<{ name: string }>(
    db,
    `SELECT t.name FROM transaction_tags tt JOIN tags t ON t.id = tt.tag_id
      WHERE tt.transaction_id = ? ORDER BY t.name`,
    transactionId,
  ).map((r) => r.name);
}

// ---------------------------------------------------------------------------

/**
 * B65 · Rows elsewhere that point at a transaction and must not be orphaned.
 *
 * Splits and tags belong to the transaction and cascade with it. These do not:
 * each records that the transaction is load-bearing for something derived — an
 * instalment against a loan, a lot in the portfolio, a reconciliation's
 * adjustment. Deleting the transaction under them would leave that derived
 * figure quietly wrong, so undo refuses and says which one is holding it.
 */
const TRANSACTION_DEPENDANTS: { table: string; column: string; describe: string }[] = [
  { table: "loan_payments", column: "transaction_id", describe: "a loan instalment" },
  { table: "loan_payments", column: "loan_transaction_id", describe: "a loan instalment" },
  { table: "lots", column: "transaction_id", describe: "a portfolio lot" },
  { table: "holding_events", column: "transaction_id", describe: "a portfolio transaction" },
  { table: "reconciliations", column: "adjustment_transaction_id", describe: "a reconciliation adjustment" },
  { table: "family_loans", column: "write_off_transaction_id", describe: "a family-loan write-off" },
];

/** What the first of `ids` that something derived still points at is recorded as, if any. */
function loadBearingDependant(db: DB, ids: string[]): string | null {
  for (const id of ids) {
    for (const dep of TRANSACTION_DEPENDANTS) {
      const n = queryOne<{ n: number }>(
        db, `SELECT COUNT(*) AS n FROM ${dep.table} WHERE ${dep.column} = ?`, id,
      )?.n ?? 0;
      if (n > 0) return dep.describe;
    }
  }
  return null;
}

/**
 * ENGINE-82 · Why `amount` cannot be the charge `id`'s new amount, or null: a
 * charge an EMI plan took over cannot be less than what the plan took.
 */
function convertedFloorRefusal(db: DB, id: string, amount: number): string | null {
  const converted = queryOne<{ total: number; name: string | null }>(
    db,
    `SELECT COALESCE(SUM(sanctioned), 0) AS total, MIN(COALESCE(nickname, lender)) AS name
       FROM loans WHERE converted_from_transaction_id = ?`,
    id,
  );
  if (!converted || converted.total <= 0 || -amount >= converted.total) return null;
  return `${formatPaise(converted.total as Paise)} of that charge was converted to the EMI plan ` +
    `"${converted.name}", so it cannot be less than that. Undo the conversion first, then change it.`;
}

/** EXTRA-4 · The EMI plan the first of `ids` was converted to, by its name. */
function convertedPlan(db: DB, ids: string[]): string | null {
  for (const id of ids) {
    const plan = queryOne<{ nickname: string | null; lender: string }>(
      db, `SELECT nickname, lender FROM loans WHERE converted_from_transaction_id = ? LIMIT 1`, id,
    );
    if (plan) return plan.nickname || plan.lender;
  }
  return null;
}

/**
 * ENGINE-71 · The EMI plan whose credit on the card the first of `ids` is.
 *
 * A conversion pays the purchase off on the card with a credit and puts the
 * same money on a plan. ENG-22/23 lets the money a loan brought in be deleted
 * (unlinkBorrowed), which is right for a bank credit and wrong here: with the
 * credit gone the card owes the ₹60,000 purchase again while the plan still
 * owes it too, and net worth is ₹60,000 too low. Activity offered exactly
 * that as "Undo" on "Received ₹60,000". The conversion's own undo takes the
 * credit back with the plan (it removes the draw first, so it is not stopped).
 */
function conversionCreditPlan(db: DB, ids: string[]): string | null {
  for (const id of ids) {
    const plan = queryOne<{ nickname: string | null; lender: string }>(
      db,
      `SELECT l.nickname, l.lender FROM loan_disbursements d JOIN loans l ON l.id = d.loan_id
        WHERE d.transaction_id = ? AND l.loan_type = 'credit-card-emi' LIMIT 1`,
      id,
    );
    if (plan) return plan.nickname || plan.lender;
  }
  return null;
}

/**
 * DEC-W23-11 · The loan whose draw put the first of `ids` on the loan's own
 * account, or null.
 *
 * A draw writes two rows: the money into the bank (or onto the card, for a
 * conversion) and the same amount owed on the loan's account. The bank side
 * may be deleted (ENG-22/23); the loan account's side is what that account
 * reads as owed. Deleted, undone or edited alone, the account read nil (or
 * any figure) against an outstanding of the full draw. Nothing points at the
 * row but the draw's own entry in the log, which lists its legs; only rows on
 * a loan's account are looked up there. The draw's undo, and a conversion's,
 * remove the row directly and are not stopped.
 */
function drawLegLoan(
  db: DB, ids: string[],
): { name: string; link: { href: string; label: string } } | null {
  for (const id of ids) {
    const loan = queryOne<{ id: string; nickname: string | null; lender: string }>(
      db,
      `SELECT l.id, l.nickname, l.lender FROM transactions t JOIN loans l ON l.account_id = t.account_id
        WHERE t.id = ? AND t.amount < 0`,
      id,
    );
    if (!loan) continue;
    const draw = queryOne<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM events
        WHERE entity = 'loan' AND entity_id = ? AND action = 'disburse'
          AND undone_by_event_id IS NULL AND undo_of_event_id IS NULL AND after_json LIKE ?`,
      loan.id, `%"${id}"%`,
    )!.n;
    if (draw > 0) {
      return {
        name: loan.nickname || loan.lender,
        link: { href: `/loans/${loan.id}`, label: "Open the loan" },
      };
    }
  }
  return null;
}

function drawLegRefusal(loan: string, doing: "deleting" | "removing" | "changing"): string {
  return `That is the loan account's side of a draw on "${loan}", so ${doing} it on its own would ` +
    `leave that account reading something other than what is owed. ` +
    `Undo the draw itself in Activity (or the conversion, for an EMI plan); both sides go together.`;
}

function conversionCreditRefusal(plan: string, doing: "deleting" | "removing" | "changing"): string {
  return `That is the credit the EMI plan "${plan}" put on the card for the purchase it took over, so ` +
    `${doing} it would leave the purchase owed on the card and on the plan, twice. ` +
    `Undo the conversion instead.`;
}

/**
 * ENGINE-70 · What a loan repayment the first of `ids` moved the money for is
 * called, or null. Charges (a fee, the GST on a card EMI's interest) are left
 * out: they repay nothing, so no outstanding hangs on their amount.
 */
function loanRepaymentOn(db: DB, ids: string[]): string | null {
  for (const id of ids) {
    /*
     * ENGINE-81 · Except the one charge row with a loan-account leg: the
     * moratorium interest a capitalised loan's first instalment adds to the
     * principal (LOANS-1). Its leg is what the outstanding rose by, so it is
     * held like any other loan-account leg. Edited from ₹1,04,713.07 to ₹1,
     * the loan account read ₹9,79,206.94 owed against an outstanding of
     * ₹10,83,919.01.
     */
    const row = queryOne<{ kind: string; capitalised: number }>(
      db,
      `SELECT kind, (kind = 'charge') AS capitalised FROM loan_payments
        WHERE (transaction_id = ? OR loan_transaction_id = ?)
          AND (kind <> 'charge' OR loan_transaction_id = ?) LIMIT 1`,
      id, id, id,
    );
    if (row) {
      return row.capitalised ? "a loan instalment's capitalised moratorium interest"
        : row.kind === "prepayment" ? "a loan prepayment"
        : row.kind === "foreclosure" ? "a loan settlement"
        : "a loan instalment";
    }
  }
  return null;
}

/** DEC-T31-3 · The page of the loan a payment on the first of `ids` belongs to. */
function loanPageLink(db: DB, ids: string[]): { href: string; label: string } | null {
  for (const id of ids) {
    const row = queryOne<{ loan_id: string }>(
      db, `SELECT loan_id FROM loan_payments WHERE transaction_id = ? OR loan_transaction_id = ? LIMIT 1`, id, id,
    );
    if (row) return { href: `/loans/${row.loan_id}#payments`, label: "Open the loan's payments" };
  }
  return null;
}

function convertedRefusal(plan: string, doing: "deleting" | "removing"): string {
  return `That charge was converted to the EMI plan "${plan}", so ${doing} it would leave the plan, ` +
    `and the credit it put on the card, behind. Undo the conversion first, then this.`;
}

/**
 * Thrown when an undo is refused for a reason the household can act on. It lives
 * beside undoEvent now (UNDO-40), which refuses money moves on closed accounts.
 */
export { UndoRefused } from "../core/events.ts";

/**
 * Remove a transaction that another record's undo is taking back — a loan
 * instalment's legs, a family-loan advance — the way undoing the transaction's
 * own create does: the import it was approved from goes back to the queue, its
 * lines and tags go with it, and it is gone rather than soft-deleted, because
 * it never happened.
 *
 * The caller removes its own record first. Anything *else* that still leans
 * on the transaction stops the undo with a sentence, never a foreign key.
 */
export function eraseTransaction(db: DB, id: string | null | undefined): void {
  if (!id || !getTransaction(db, id)) return;
  const leaning = [
    ...TRANSACTION_DEPENDANTS,
    { table: "loans", column: "converted_from_transaction_id", describe: "the charge an EMI plan was converted from" },
  ];
  for (const dep of leaning) {
    const n = queryOne<{ n: number }>(
      db, `SELECT COUNT(*) AS n FROM ${dep.table} WHERE ${dep.column} = ?`, id,
    )?.n ?? 0;
    if (n > 0) {
      throw new UndoRefused(
        `A transaction this created is also recorded as ${dep.describe}, so it cannot ` +
        `be taken back without leaving that wrong. Undo ${dep.describe} first.`,
      );
    }
  }
  execute(
    db,
    `UPDATE staged_transactions
        SET status = 'pending', transaction_id = NULL, resolved_at = NULL, resolved_by = NULL
      WHERE transaction_id = ?`,
    id,
  );
  execute(db, `UPDATE staged_transactions SET duplicate_of_id = NULL WHERE duplicate_of_id = ?`, id);
  execute(db, `DELETE FROM transaction_splits WHERE transaction_id = ?`, id);
  execute(db, `DELETE FROM transaction_tags WHERE transaction_id = ?`, id);
  unlinkBorrowed(db, id);
  const payeeId = getTransaction(db, id)?.payee_id ?? null;
  execute(db, `DELETE FROM transactions WHERE id = ?`, id);
  releasePayeeIfUnused(db, payeeId);
}

/**
 * ENG-22/23 · A disbursement's (or an asset sale's) link to the money it
 * brought in only tells income figures to leave that row out. It holds nothing up: the row can be deleted
 * or taken back as before, and the link goes with it.
 */
function unlinkBorrowed(db: DB, id: string): void {
  execute(db, `UPDATE loan_disbursements SET transaction_id = NULL WHERE transaction_id = ?`, id);
  execute(db, `UPDATE asset_valuations SET proceeds_transaction_id = NULL WHERE proceeds_transaction_id = ?`, id);
}

/**
 * Already gone — by the transfer's own undo, a delete, or the partner leg's
 * undo. Removing it "again" would report a change that is not made. Shared by
 * the handler and its precheck (D8d), so Activity offers no Undo the handler
 * would answer with this sentence.
 */
function createdRowGone(db: DB, event: LoggedEvent): string | null {
  if (event.before) return null;
  const row = getTransaction(db, event.entityId!);
  if (row && !row.deleted_at) return null;
  return row?.transfer_pair_id
    ? "That transfer has already been removed."
    : "That transaction has already been removed.";
}

function transferGone(db: DB, event: LoggedEvent): string | null {
  const live = queryOne<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM transactions WHERE transfer_pair_id = ? AND deleted_at IS NULL`,
    event.entityId!,
  )!.n;
  return live === 0 ? "That transfer has already been removed." : null;
}

registerUndoHandler("transaction", (db, event) => {
  const before = event.before as Transaction | undefined;
  if (!before) {
    /*
     * D13 · One leg of a transfer is half of one movement, so its create undoes
     * with its partner or not at all.
     *
     * createTransfer writes a create event for each leg, and undoing either one
     * removed that leg alone: ₹123.45 paid from the bank to the card came back
     * as a ₹123.45 card credit with no bank side — money arriving from nowhere
     * on one account, the payment envelope moved with nothing behind it, and
     * the identity out by the amount in every month after. Every other way of
     * undoing a transfer (its delete, its edit, the transfer's own event)
     * already acts on both legs; this was the one that did not.
     */
    const row = getTransaction(db, event.entityId!);
    const gone = createdRowGone(db, event);
    if (gone || !row) throw new UndoRefused(gone ?? "That transaction has already been removed.");
    const ids = row?.transfer_pair_id
      ? queryAll<{ id: string }>(
        db, `SELECT id FROM transactions WHERE transfer_pair_id = ?`, row.transfer_pair_id,
      ).map((r) => r.id)
      : [event.entityId!];
    refuseClosedAccounts(db, ids, UndoRefused);

    // EXTRA-4 · As its delete: undoing its create took it out from under the
    // plan and failed on the plan's foreign key, a 500 instead of a sentence.
    const plan = convertedPlan(db, ids);
    if (plan) throw new UndoRefused(convertedRefusal(plan, "removing"));
    const credited = conversionCreditPlan(db, ids);
    if (credited) throw new UndoRefused(conversionCreditRefusal(credited, "removing"));
    const drawn = drawLegLoan(db, ids);
    if (drawn) throw new UndoRefused(drawLegRefusal(drawn.name, "removing"));

    const dependant = loadBearingDependant(db, ids);
    if (dependant) {
      throw new UndoRefused(
        `That transaction is recorded as ${dependant}, so removing it would ` +
        `leave that wrong. Undo or delete ${dependant} first.`,
      );
    }

    /*
     * The charge a transfer carried is outside the pair (see createTransfer),
     * so it went nowhere when a leg's own create was undone: "Removed the
     * transfer that was added, both sides", and the ₹5 stayed spent from the
     * bank and the charges envelope. It goes the way the transfer's own undo
     * takes it — found before the legs, which the old-event match reads, go.
     */
    const transferEvent = row?.transfer_pair_id
      ? queryOne<{ after_json: string | null }>(
        db,
        `SELECT after_json FROM events
          WHERE entity = 'transfer' AND entity_id = ? AND action = 'create' AND undone_by_event_id IS NULL`,
        row.transfer_pair_id,
      )
      : null;
    const feeId = transferEvent
      ? transferFeeId(db, row!.transfer_pair_id!, transferEvent.after_json ? JSON.parse(transferEvent.after_json) : undefined)
      : null;

    for (const id of ids) {
      // An imported row that was approved into this transaction goes back to
      // waiting in the review queue: the ledger entry is gone, so the import is
      // unresolved again rather than approved-into-nothing.
      execute(
        db,
        `UPDATE staged_transactions
            SET status = 'pending', transaction_id = NULL, resolved_at = NULL, resolved_by = NULL
          WHERE transaction_id = ?`,
        id,
      );
      // A later import may have been flagged as a duplicate *of* this one.
      execute(db, `UPDATE staged_transactions SET duplicate_of_id = NULL WHERE duplicate_of_id = ?`, id);

      execute(db, `DELETE FROM transaction_splits WHERE transaction_id = ?`, id);
      execute(db, `DELETE FROM transaction_tags WHERE transaction_id = ?`, id);
      unlinkBorrowed(db, id);
      const payeeId = getTransaction(db, id)?.payee_id ?? null;
      execute(db, `DELETE FROM transactions WHERE id = ?`, id);
      releasePayeeIfUnused(db, payeeId);
    }
    if (feeId) {
      execute(db, `UPDATE transactions SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`, nowIST(), feeId);
    }
    return ids.length > 1
      ? `Removed the transfer that was added, both sides${feeId ? ", and its charge" : ""}`
      : `Removed the transaction that was added`;
  }
  const id = event.entityId!;
  const snapshot = before as Partial<EditSnapshot>;

  /*
   * Undoing a Review merge puts the transaction back as it was; the imported
   * row merged into it goes back to Review, as an undone approval's does.
   * It stayed 'merged' into a transaction that no longer carried it — the
   * bank's row in neither the ledger nor the queue.
   */
  if (event.action === "merge") {
    // REV-4 · The row this merge named (IMP-12); an event from before rows
    // were named takes the latest merged into the transaction, as it did.
    const named = (event.after as { merged_staged_id?: string } | undefined)?.merged_staged_id;
    const merged = named
      ? queryOne<{ id: string }>(
        db,
        `SELECT id FROM staged_transactions WHERE id = ? AND transaction_id = ? AND status = 'merged'`,
        named, id,
      )
      : queryOne<{ id: string }>(
        db,
        `SELECT id FROM staged_transactions WHERE transaction_id = ? AND status = 'merged'
          ORDER BY resolved_at DESC LIMIT 1`,
        id,
      );
    if (merged) {
      execute(
        db,
        `UPDATE staged_transactions
            SET status = 'pending', transaction_id = NULL, resolved_at = NULL, resolved_by = NULL
          WHERE id = ?`,
        merged.id,
      );
    }
    // REVIEW-2 · A statement line merged into its alert replaced the alert's
    // own words; they go back with the rest (the date is a column below).
    if ((event.after as { alert_statement?: boolean } | undefined)?.alert_statement) {
      const was = before as unknown as Record<string, string | null | undefined>;
      execute(
        db,
        `UPDATE transactions SET raw_narration = ?, raw_payee = ?, raw_amount = ?, raw_date = ? WHERE id = ?`,
        was.raw_narration ?? null, was.raw_payee ?? null, was.raw_amount ?? null, was.raw_date ?? null, id,
      );
    }
  }

  /*
   * Undo used to be one statement for every kind of event: write every column
   * of `before` back onto the row. Three different things went wrong with it.
   *
   * A delete of one transfer leg deletes both (deleteTransaction), and undoing
   * it brought back only the leg the event named — so the "restore for 30 days"
   * the delete screen promises restored half a transfer, and the other half's
   * ₹1,000 was simply gone from the household's money.
   *
   * An edit rewrites the split lines, which are not columns of this row, so
   * undoing an edit restored the row and left the lines as the edit had made
   * them. A split charge flattened and then undone came back marked split with
   * no lines at all.
   *
   * And not every event records the whole row. Marking a line cleared while
   * reconciling records `{ cleared: 0 }`, and writing every column from that
   * wrote NULL into account_id — a 500, on an undo the activity page kept
   * offering and that failed every time.
   */
  /*
   * ENGINE-95 · The row has to still be there. Undoing the entry that added a
   * transaction removes the row itself, and an edit of it made before that
   * stayed in Activity with an Undo: on an edit that had flattened a split it
   * wrote the lines back under a transaction that no longer exists (FOREIGN
   * KEY constraint failed, a server error), and on any other edit it answered
   * "undone" having restored nothing.
   */
  if (!queryOne(db, `SELECT 1 FROM transactions WHERE id = ?`, id)) {
    throw new UndoRefused("That transaction has been removed since, so there is nothing to put this back on.");
  }

  if (event.action === "delete" || event.action === "restore") {
    // Put deleted_at back as it was, on the row and — for a transfer — its pair.
    const pairId = snapshot.transfer_pair_id ?? null;
    refuseClosedAccounts(db, withPair(db, id, pairId), UndoRefused);
    execute(
      db,
      `UPDATE transactions SET deleted_at = ?, updated_at = ?
        WHERE id = ? OR (? IS NOT NULL AND transfer_pair_id = ?)`,
      snapshot.deleted_at ?? null, nowIST(), id, pairId, pairId,
    );
    return event.action === "delete"
      ? `Restored the deleted transaction${pairId ? " and the other side of its transfer" : ""}`
      : `Deleted the transaction again`;
  }

  // Refuse before writing anything: an older edit event that cannot restore
  // its lines must not half-restore the row first.
  if (!Array.isArray(snapshot.splits) && snapshot.is_split === 1 && getSplits(db, id).length === 0) {
    throw new UndoRefused(
      "That edit was recorded before split lines were kept with it, so undoing it " +
      "cannot put the lines back. Open the transaction and split it again instead.",
    );
  }

  /*
   * MONEY-CORE-2 / 19 · Put back what the edit changed, and only that.
   *
   * This wrote every column of the snapshot, including two the edit had not
   * touched and the world since had:
   *
   * - `deleted_at`. Edit the memo on one leg of a ₹1,000 transfer, delete the
   *   transfer, then undo the memo edit: the edited leg came back from the
   *   snapshot's `deleted_at = NULL` and its partner stayed deleted — ₹1,000
   *   left one account and arrived nowhere. Deleting and restoring have their
   *   own events and their own undo above; an edit never changes it.
   * - `category_id` (and the split lines). Merging Snacks into Food re-points
   *   the ₹500 spend with no event on the transaction, so undoing an earlier
   *   memo edit filed it back to the merged-away Snacks — an envelope the
   *   engine no longer reads — and the ₹500 was in no envelope anywhere.
   *
   * An event that recorded no `after` (none do now) falls back to writing
   * everything it has, as before.
   */
  const COLUMNS = [
    "account_id", "card_id", "date", "amount", "payee_id", "category_id",
    "is_split", "memo", "cleared", "owner_member_id", "reimbursable",
    // FX · A foreign row's bank figure and rate go back with its amount.
    "native_amount", "fx_rate", "fx_rate_source",
  ] as const;
  const edited = event.after as Partial<EditSnapshot> | undefined;
  const changed = (c: keyof EditSnapshot) =>
    !edited || !(c in edited) || JSON.stringify(edited[c] ?? null) !== JSON.stringify(snapshot[c] ?? null);
  const present: (typeof COLUMNS[number])[] = COLUMNS.filter((c) => c in snapshot && changed(c));
  if (present.includes("amount") && snapshot.native_amount != null) {
    for (const c of ["native_amount", "fx_rate", "fx_rate_source"] as const) {
      if (c in snapshot && !present.includes(c)) present.push(c);
    }
  }
  let linesBack = Array.isArray(snapshot.splits) && changed("splits");
  /*
   * Split lines and the amount they add up to go back together, or neither
   * does. Flatten a ₹100 split into Food, correct it to ₹200, then undo the
   * flattening: the ₹60 + ₹40 lines came back onto a ₹200 row — ₹100 of the
   * spend in no envelope, and a split whose lines do not add up. So whichever
   * of the two the edit changed, both come back, with the filing they had.
   */
  if (
    Array.isArray(snapshot.splits) &&
    (linesBack || (present.includes("amount") && (snapshot.is_split === 1 || getTransaction(db, id)?.is_split === 1)))
  ) {
    for (const c of ["amount", "is_split", "category_id"] as const) {
      if (c in snapshot && !present.includes(c)) present.push(c);
    }
    linesBack = true;
  }

  // ENGINE-82 · An older amount cannot come back under an EMI plan's part of it.
  if (present.includes("amount") && typeof snapshot.amount === "number") {
    const shrunk = convertedFloorRefusal(db, id, snapshot.amount);
    if (shrunk) throw new UndoRefused(shrunk);
  }

  /*
   * MONEY-CORE-3 / 19 · The envelope it goes back to has to still be one.
   * Removed since (its creation undone), writing it back was a FOREIGN KEY
   * failure — a 500; merged away or deleted, it filed the money to an envelope
   * that no longer counts. Refused before anything is written.
   */
  const envelopes = [
    ...(present.includes("category_id") ? [snapshot.category_id ?? null] : []),
    ...(linesBack ? snapshot.splits!.map((l) => l.category_id) : []),
  ].filter((c): c is string => c !== null);
  for (const categoryId of new Set(envelopes)) {
    const envelope = queryOne<{ name: string; deleted_at: string | null }>(
      db, `SELECT name, deleted_at FROM categories WHERE id = ?`, categoryId,
    );
    if (!envelope || envelope.deleted_at) {
      throw new UndoRefused(
        `${envelope ? `"${envelope.name}"` : "The envelope it was filed to before that edit"} ` +
        `has since been ${envelope ? "merged away or deleted" : "removed"}, so undoing the edit ` +
        `would file the money to an envelope that no longer counts. Edit the transaction instead.`,
      );
    }
  }
  // A payee removed since is the same foreign key; one merged since goes back
  // as the payee it was merged into, which is what every other row of it shows.
  let payeeBack = snapshot.payee_id ?? null;
  const payeeNow = getTransaction(db, id)?.payee_id ?? null;
  if (present.includes("payee_id") && payeeBack !== null) {
    const payee = getPayee(db, payeeBack) ?? revivePayee(db, payeeBack);
    if (!payee) {
      throw new UndoRefused(
        "The payee it had before that edit has since been removed, so the edit cannot be " +
        "undone as it stood. Edit the transaction instead.",
      );
    }
    payeeBack = followMerge(db, payee).id;
  }

  if (present.length === 0 && !linesBack) return `Nothing to restore`;
  if (present.includes("amount") && getTransaction(db, id)?.amount !== snapshot.amount) {
    refuseClosedAccounts(db, withPair(db, id, getTransaction(db, id)?.transfer_pair_id), UndoRefused);
  }
  if (present.length > 0) {
    execute(
      db,
      `UPDATE transactions SET ${present.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
      ...present.map((c) =>
        c === "payee_id" ? payeeBack : (snapshot as Record<string, unknown>)[c] as string | number | null),
      nowIST(), id,
    );
    if (present.includes("payee_id") && payeeNow !== payeeBack) releasePayeeIfUnused(db, payeeNow);
  }

  // Split lines, when the event recorded them and the edit changed them.
  if (linesBack) {
    execute(db, `DELETE FROM transaction_splits WHERE transaction_id = ?`, id);
    snapshot.splits!.forEach((line, i) => {
      execute(
        db,
        `INSERT INTO transaction_splits (id,transaction_id,category_id,amount,memo,sort) VALUES (?,?,?,?,?,?)`,
        newId(), id, line.category_id, line.amount, line.memo ?? null, i,
      );
    });
  } else if (!Array.isArray(snapshot.splits) && snapshot.is_split === 0) {
    // An older event, from before lines were recorded. Unsplit is unambiguous.
    execute(db, `DELETE FROM transaction_splits WHERE transaction_id = ?`, id);
  }

  // The other side of a transfer moves back with it — in the same columns and
  // no others. Writing both from the snapshot broke the pair once the leg
  // itself took back only what the edit changed: undoing a date edit made
  // before an amount edit put the partner's old amount back and left this
  // leg's new one, ₹39.07 in from nowhere (and the amount's undo, the dates).
  if (snapshot.partner) {
    const partnerBack = (["amount", "date"] as const).filter((c) => present.includes(c));
    if (partnerBack.length > 0) {
      execute(
        db,
        `UPDATE transactions SET ${partnerBack.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
        ...partnerBack.map((c) => snapshot.partner![c]), nowIST(), snapshot.partner.id,
      );
    }
  }

  return typeof snapshot.amount === "number"
    ? `Restored the transaction of ${formatPaise(Math.abs(snapshot.amount) as Paise)}`
    : `Restored the transaction`;
}, undefined, createdRowGone);

/**
 * MONEY-CORE-5 · The charge createTransfer wrote beside the pair, from the
 * transfer's create event. An event written before the fee's id was kept is
 * matched the way createTransfer wrote it — the paying account, the day, the
 * amount and the memo, no earlier than the outgoing leg.
 */
function transferFeeId(db: DB, pairId: string, eventAfter: unknown): string | null {
  const after = eventAfter as { fee?: number; feeTransactionId?: string; to?: string } | undefined;
  if (after?.feeTransactionId) return after.feeTransactionId;
  if (!after?.fee) return null;
  const out = queryOne<{ account_id: string; date: string; created_at: string }>(
    db, `SELECT account_id, date, created_at FROM transactions WHERE transfer_pair_id = ? AND amount < 0`,
    pairId,
  );
  return out ? queryOne<{ id: string }>(
    db,
    `SELECT id FROM transactions
      WHERE account_id = ? AND date = ? AND amount = ? AND transfer_pair_id IS NULL
        AND memo IN (?, ?) AND created_at >= ? AND deleted_at IS NULL
      ORDER BY created_at LIMIT 1`,
    out.account_id, out.date, -after.fee,
    `Charge on transfer to ${after.to}`, `Charge on payment to ${after.to}`, out.created_at,
  )?.id ?? null : null;
}

registerUndoHandler("transfer", (db, event) => {
  /*
   * MONEY-CORE-5 · "Moved ₹1,000 from Bank to Bank2, plus ₹5 in charges" undid
   * as "Reversed the transfer" and left the ₹5 behind, live in Bank and in the
   * fee's envelope: the fee is a transaction of its own, outside the pair (see
   * createTransfer), and nothing recorded which one it was. It is recorded now.
   * An event written before that is matched the way createTransfer wrote it —
   * the paying account, the day, the amount and the memo, no earlier than the
   * outgoing leg.
   */
  const feeId = transferFeeId(db, event.entityId!, event.after);

  const gone = transferGone(db, event);
  if (gone) throw new UndoRefused(gone);
  refuseClosedAccounts(db, withPair(db, "", event.entityId!), UndoRefused);

  const now = nowIST();
  execute(db, `UPDATE transactions SET deleted_at = ? WHERE transfer_pair_id = ?`, now, event.entityId!);
  if (feeId) {
    execute(db, `UPDATE transactions SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`, now, feeId);
  }
  return feeId ? `Reversed the transfer and its charge` : `Reversed the transfer`;
}, undefined, transferGone);

registerUndoHandler("payee", (db, event) => {
  const before = event.before as Payee | undefined;
  if (event.action === "merge" && before) {
    const after = event.after as { id?: string; movedTransactionIds?: string[]; movedAliasIds?: string[] } | undefined;
    // Move back only what the merge moved, and only if it still sits with the
    // winner — anything re-filed since is the household's later decision.
    // MONEY-CORE-20 · "With the winner" includes wherever the winner was merged
    // since: after DMart went into DMart Ready, the three rows moved from
    // D-Mart Ltd sat with DMart Ready, none came back, and the undo still said
    // it had moved 3. The count is what actually moved.
    // A loser removed since (its creation undone, from before that was refused
    // for a merged payee) cannot take its rows back: a FOREIGN KEY 500.
    if (!getPayee(db, before.id)) {
      throw new UndoRefused(
        `"${before.name}" has since been removed, so there is no payee to move its ` +
        `transactions back to. They stay where the merge put them.`,
      );
    }
    const holders = after?.id ? mergeChain(db, after.id) : [];
    const within = `(${holders.map(() => "?").join(",") || "NULL"})`;
    let moved = 0;
    for (const tid of after?.movedTransactionIds ?? []) {
      moved += execute(
        db, `UPDATE transactions SET payee_id = ? WHERE id = ? AND payee_id IN ${within}`,
        before.id, tid, ...holders,
      );
    }
    for (const aliasId of after?.movedAliasIds ?? []) {
      execute(
        db, `UPDATE payee_aliases SET payee_id = ? WHERE id = ? AND payee_id IN ${within}`,
        before.id, aliasId, ...holders,
      );
    }
    execute(db, `UPDATE payees SET merged_into_id = NULL WHERE id = ?`, before.id);
    return moved > 0
      ? `Un-merged "${before.name}" and moved its ${moved} transaction${moved === 1 ? "" : "s"} back`
      : `Un-merged "${before.name}"`;
  }
  /*
   * D10 · A payee is named by whatever was recorded against it since — a
   * transaction, a schedule, a row waiting in review — and deleting it under
   * those hit a foreign key (a 500). Its aliases are its own and go with it.
   */
  /*
   * A payee merged into another since is not the empty name it looks: its
   * merge is recorded against it and its rows sit with the winner. Removing it
   * left that merge naming nobody — undoing it then moved the rows back onto a
   * payee that did not exist, a FOREIGN KEY 500. The merge is undone first.
   */
  const mergedInto = getPayee(db, event.entityId!)?.merged_into_id;
  if (mergedInto) {
    throw new Refusal(
      `This payee has since been merged into "${getPayee(db, mergedInto)?.name ?? "another payee"}". ` +
      `Undo that merge first.`,
    );
  }
  const dependants = dependantsOf(db, "payees", event.entityId!, {
    own: ["payee_aliases.payee_id"],
    words: {
      transactions: "transactions", schedules: "schedules",
      staged_transactions: "imported rows waiting for review", payees: "payees merged into it",
    },
  });
  if (dependants.length > 0) {
    throw new Refusal(
      `This payee already has ${dependants.join(", ")}, so removing it would leave ` +
      `those naming nobody. Merge it into another payee instead.`,
    );
  }
  execute(db, `DELETE FROM payee_aliases WHERE payee_id = ?`, event.entityId!);
  execute(db, `DELETE FROM payees WHERE id = ?`, event.entityId!);
  return `Removed the payee that was added`;
});

/**
 * 15 §3A.4 · The claim raised by filing this account's money to that envelope.
 *
 * A no-op in the ordinary case, which is every filing a household with one
 * budget has ever made.
 */
function claimFilingFor(
  db: DB, actor: Actor, account: { id: string; budget_id: string | null }, categoryId: string | null,
): void {
  if (!categoryId || !account.budget_id) return;
  const categoryBudget = queryOne<{ budget_id: string | null }>(
    db, `SELECT budget_id FROM categories WHERE id = ?`, categoryId,
  )?.budget_id ?? null;
  prepareClaim(db, actor, account.id, account.budget_id, categoryBudget);
}
