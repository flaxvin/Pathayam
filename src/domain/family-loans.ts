/**
 * `10` §3.5 · F2.10, FL1–FL9 · Private lending within the family.
 *
 * Money lent to or borrowed from a person rather than an institution. It is
 * neither of the two things the app already has, and forcing it into either is
 * wrong in a way that shows up immediately:
 *
 *   · As a **loan** (`06`), there is no rate, no EMI, no schedule and no lender
 *     statement, so R18.8's drift has nothing to measure and R15–R17 have
 *     nothing to model. Setting an interest rate of zero to make the screens
 *     render is how a module becomes a lie.
 *   · As a **Tracking account**, the balance is a number retyped each month,
 *     untethered from the events behind it — which loses the only thing the
 *     household wants to know.
 *
 * So: FL2 · **the balance is derived, never typed.** Every advance and
 * repayment is a transfer against a real Budget account (FL3), which means the
 * account balance machinery already computes the outstanding figure and R1
 * stays true — lending ₹50,000 really does reduce what is available to assign.
 *
 * FL4 is the rule that keeps the budget honest: an advance is not spending and
 * a repayment is not income. Lending money does not consume an envelope, and
 * being repaid is not earnings. Only a write-off (FL7) is an expense.
 *
 * FL9 is the rule that keeps the *app* honest. There are no reminders here, no
 * ageing alerts and no nudges. N18 forbids the app being used to apply
 * pressure, and the person on the other side of a family loan is not a debtor
 * to be managed.
 */

import type { DB } from "../db/db.ts";
import { newId, transact, queryAll, queryOne, execute } from "../db/db.ts";
import { appendEvent, registerUndoHandler, type Actor } from "../core/events.ts";
import { todayIST, nowIST, daysBetween, formatDate, type IsoDate } from "../core/dates.ts";
import { formatPaise, type Paise } from "../core/money.ts";
import { createAccount, getAccount } from "./accounts.ts";
import { createTransfer, createTransaction, deleteTransaction, eraseTransaction, getTransaction, UndoRefused } from "./transactions.ts";
import { dependantsOf } from "./dependants.ts";
import { baseCurrency, refuseFigureInOtherCurrency } from "./fx.ts";
import { accountBalances } from "../engine/repository.ts";
import { Missing, Refusal } from "../core/refusal.ts";

export interface FamilyLoan {
  id: string;
  account_id: string;
  counterparty: string;
  /**
   * B54 · Vestigial. The lent/borrowed distinction was removed — an
   * arrangement is one ledger and who owes whom is read from the *sign* of its
   * balance, not fixed at creation. The column stays only because a credit
   * card's CHECK constraint would block dropping it in SQLite; nothing reads it.
   */
  direction: string;
  /** FL5 · An agreed total, not a rate. Null when nothing extra was agreed. */
  agreed_total: Paise | null;
  note: string | null;
  started_at: IsoDate;
  closed_at: string | null;
  written_off_at: string | null;
  write_off_transaction_id: string | null;
  created_at: string;
}

export function createFamilyLoan(
  db: DB, actor: Actor,
  input: {
    counterparty: string;
    note?: string | null;
    /** H2 · Whose arrangement this is. Null means the household's. */
    holderMemberId?: string | null;
    /** H2.2 · A private arrangement is visible only to its holder. */
    visibility?: "household" | "private";
    agreedTotal?: Paise | null;
    startedAt?: IsoDate;
    /**
     * 15 §6A · An arrangement that already has a balance when it starts.
     *
     * Advances and repayments move real money out of and into a budget account,
     * which is right for lending a cousin ₹50,000. A member leaving is not that:
     * the obligation already exists as an envelope balance and no cash moves at
     * the moment it is recorded. Negative means the household owes them.
     */
    openingBalance?: Paise;
  },
): FamilyLoan {
  return transact(db, () => {
    const started = input.startedAt ?? todayIST();

    // FW1/FL8 · A Tracking account, so it can never fund the budget, and so
    // R30's firewall covers it without a special case.
    const account = createAccount(db, actor, {
      name: `Lending — ${input.counterparty}`,
      kind: "tracking",
      holderMemberId: input.holderMemberId,
      visibility: input.visibility,
      subtype: "family-loan",
      openingBalance: input.openingBalance ?? 0,
      openingDate: started,
    });

    const id = newId();
    execute(
      db,
      `INSERT INTO family_loans
         (id,account_id,counterparty,direction,agreed_total,note,started_at,created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      // "direction" is the vestigial column; a fixed inert value satisfies the
      // NOT NULL / CHECK without meaning anything (B54).
      id, account.id, input.counterparty, "lent",
      input.agreedTotal ?? null, input.note ?? null, started, nowIST(),
    );

    appendEvent(db, actor, {
      entity: "family-loan", entityId: id, action: "create",
      after: { counterparty: input.counterparty },
      summary: `Started tracking money with ${input.counterparty}`,
    });

    return getFamilyLoan(db, id)!;
  });
}

export function getFamilyLoan(db: DB, id: string): FamilyLoan | null {
  return queryOne<FamilyLoan>(db, `SELECT * FROM family_loans WHERE id = ?`, id);
}

/**
 * H2.2 · A private arrangement is its holder's alone.
 *
 * Money lent to a cousin can be yours rather than the household's, and the form
 * has said so since the holder and visibility fields were added — and then every
 * list showed every arrangement to everybody, because nothing read the flag.
 * The rule is the loans rule and the assets rule: the holder and the flag live on
 * the tracking account, so one predicate serves all three.
 */
export function listFamilyLoans(
  db: DB, opts: { includeClosed?: boolean; viewerMemberId?: string | null } = {},
): FamilyLoan[] {
  const where: string[] = [];
  const params: (string | null)[] = [];
  if (!opts.includeClosed) where.push("f.closed_at IS NULL");
  if (opts.viewerMemberId !== undefined) {
    where.push("(a.visibility <> 'private' OR a.holder_member_id IS ?)");
    params.push(opts.viewerMemberId);
  }
  return queryAll<FamilyLoan>(
    db,
    `SELECT f.* FROM family_loans f
       JOIN accounts a ON a.id = f.account_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY f.closed_at IS NOT NULL, f.started_at DESC`,
    ...params,
  );
}

/** H2.2 · Whether this viewer may see this arrangement at all. */
export function canSeeFamilyLoan(db: DB, id: string, viewerMemberId: string | null): boolean {
  const row = queryOne<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM family_loans f
       JOIN accounts a ON a.id = f.account_id
      WHERE f.id = ? AND (a.visibility <> 'private' OR a.holder_member_id IS ?)`,
    id, viewerMemberId,
  );
  return (row?.n ?? 0) > 0;
}

/**
 * FL3 · Money you paid them — it leaves a Budget account and lands in the
 * arrangement, moving the balance toward "they owe you".
 *
 * B54 · No direction: this is always money OUT. Whether the arrangement is a
 * loan you made or a debt you are repaying is read from the running balance,
 * not fixed. Recorded as a transfer, so FL4 holds without special casing — a
 * transfer consumes no category, so it never reads as spending.
 */
export function recordAdvance(
  db: DB, actor: Actor,
  input: { loanId: string; amount: Paise; date?: IsoDate; fromAccountId: string; memo?: string | null },
): void {
  transact(db, () => {
    const loan = requireOpen(db, input.loanId);
    if (input.amount <= 0) throw new Refusal("Enter an amount greater than zero.");
    const date = input.date ?? todayIST();

    /*
     * ENGINE-93 · The amount is the arrangement's, in its own account's
     * currency, and one figure was handed to a transfer between two
     * currencies: ₹50,000 lent from a dollar account took $50,000 off its
     * dollar balance (₹50,000 in the budget, so the account read at ₹1 a
     * dollar). The transfer form asks for both figures; this one has one.
     */
    refuseFigureInOtherCurrency(db, input.fromAccountId, ownCurrency(db, loan), "what is lent", "transfer-first");
    const legs = createTransfer(db, actor, {
      fromAccountId: input.fromAccountId,
      toAccountId: loan.account_id,
      amount: input.amount, date, cleared: true, managedBy: "family-loans",
      memo: input.memo ?? `Paid to ${loan.counterparty}`,
    });

    appendEvent(db, actor, {
      entity: "family-loan", entityId: loan.id, action: "advance",
      // WEALTH-29 · The two legs, so an undo can take back exactly this money.
      after: { amount: input.amount, date, transactionIds: legs.map((t) => t.id) },
      summary: `Paid ${formatPaise(input.amount)} to ${loan.counterparty}`,
    });
  });
}

function ownCurrency(db: DB, loan: { account_id: string }): string {
  return getAccount(db, loan.account_id)?.currency ?? baseCurrency(db);
}

/**
 * FL3 · Money they paid you — it lands in a Budget account and moves the
 * balance toward "you owe them". Always money IN (B54).
 */
export function recordRepayment(
  db: DB, actor: Actor,
  input: { loanId: string; amount: Paise; date?: IsoDate; accountId: string; memo?: string | null },
): void {
  transact(db, () => {
    const loan = requireOpen(db, input.loanId);
    if (input.amount <= 0) throw new Refusal("Enter an amount greater than zero.");
    const date = input.date ?? todayIST();

    // ENGINE-93 · One figure, in the arrangement's currency; see recordAdvance.
    refuseFigureInOtherCurrency(db, input.accountId, ownCurrency(db, loan), "what came back", "transfer-first");
    const legs = createTransfer(db, actor, {
      fromAccountId: loan.account_id,
      toAccountId: input.accountId,
      amount: input.amount, date, cleared: true, managedBy: "family-loans",
      memo: input.memo ?? `Received from ${loan.counterparty}`,
    });

    appendEvent(db, actor, {
      entity: "family-loan", entityId: loan.id, action: "repayment",
      after: { amount: input.amount, date, transactionIds: legs.map((t) => t.id) },
      summary: `Received ${formatPaise(input.amount)} from ${loan.counterparty}`,
    });
  });
}

export interface FamilyLoanView {
  loan: FamilyLoan;
  /** H2 · Whose arrangement it is; null means the household's, jointly. */
  holderMemberId: string | null;
  /** H2.2 · Visible only to its holder. */
  isPrivate: boolean;
  /**
   * FL2 · Derived from the transfers, never stored. Signed: positive means they
   * owe you, negative means you owe them (B54).
   */
  balance: Paise;
  /** `|balance|` — what is owed, whichever way it points. */
  outstanding: Paise;
  owedToYou: boolean;
  owedByYou: boolean;
  /** Money you paid them (out), and money they paid you (in). */
  paidOut: Paise;
  paidIn: Paise;
  /** FL5 · What is still owed against an agreed total, when one was agreed. */
  agreedOutstanding: Paise | null;
  firstMovement: IsoDate | null;
  lastMovement: { date: IsoDate; amount: Paise; incoming: boolean } | null;
  /** FL6 · How long, stated. Nothing is said about it (N18). */
  daysOutstanding: number | null;
  settled: boolean;
  writtenOff: boolean;
}

/**
 * FL6 · Everything the household wants without asking: what is outstanding,
 * since when, and what has been repaid.
 */
export function viewFamilyLoan(
  db: DB, id: string, today: IsoDate = todayIST(),
): FamilyLoanView | null {
  const loan = getFamilyLoan(db, id);
  if (!loan) return null;

  const holder = queryOne<{ holder_member_id: string | null; visibility: string }>(
    db, `SELECT holder_member_id, visibility FROM accounts WHERE id = ?`, loan.account_id,
  );

  // The write-off is excluded from the tally deliberately. It closes the
  // balance, but nobody paid it back, and counting it as a repayment would
  // overstate what the counterparty actually returned — which is precisely the
  // figure FL6 exists to state honestly.
  const rows = queryAll<{ date: IsoDate; amount: Paise }>(
    db,
    `SELECT date, amount FROM transactions
      WHERE account_id = ? AND deleted_at IS NULL AND id IS NOT ?
      ORDER BY date, created_at`,
    loan.account_id, loan.write_off_transaction_id ?? null,
  );

  // B54 · The sign of each transfer on the tracking account tells the story on
  // its own: a positive amount is money you paid them (the account received),
  // a negative amount is money they paid you (the account sent). No direction
  // field is consulted.
  let paidOut = 0;
  let paidIn = 0;
  let firstMovement: IsoDate | null = null;
  let lastMovement: { date: IsoDate; amount: Paise; incoming: boolean } | null = null;

  for (const row of rows) {
    if (row.amount === 0) continue;
    if (!firstMovement) firstMovement = row.date;
    if (row.amount > 0) paidOut += row.amount;
    else paidIn += -row.amount;
    lastMovement = { date: row.date, amount: Math.abs(row.amount) as Paise, incoming: row.amount < 0 };
  }

  const balance = (accountBalances(db).get(loan.account_id)?.working ?? 0) as Paise;
  const outstanding = Math.abs(balance) as Paise;
  // Against an agreed total: what is still to come back, only meaningful while
  // they still owe you.
  const agreedOutstanding =
    loan.agreed_total === null ? null : (Math.max(0, loan.agreed_total - paidIn) as Paise);

  return {
    loan,
    // H2 / H2.2 · Read off the tracking account the arrangement hangs on, which
    // is where createAccount put them.
    holderMemberId: holder?.holder_member_id ?? null,
    isPrivate: holder?.visibility === "private",
    balance,
    outstanding,
    owedToYou: balance > 0,
    owedByYou: balance < 0,
    paidOut: paidOut as Paise,
    paidIn: paidIn as Paise,
    agreedOutstanding,
    firstMovement,
    lastMovement,
    daysOutstanding: firstMovement && outstanding > 0 ? daysBetween(firstMovement, today) : null,
    settled: outstanding === 0 && (paidOut > 0 || paidIn > 0),
    writtenOff: loan.written_off_at !== null,
  };
}

/**
 * FL7 · Write off what will not be repaid.
 *
 * The honest end state, and the reason it must exist: an app that cannot
 * express it forces the household either to lie about the balance or to delete
 * the history. Both advances stay (P4); the balance becomes a dated expense to
 * a category they choose.
 */
export function writeOffFamilyLoan(
  db: DB, actor: Actor,
  input: { loanId: string; categoryId: string; date?: IsoDate; note?: string | null },
): Paise {
  return transact(db, () => {
    const view = viewFamilyLoan(db, input.loanId);
    if (!view) throw new Missing("That does not exist.");
    if (view.loan.written_off_at) throw new Refusal("That has already been written off.");
    // B54 · A write-off closes any non-zero balance, whichever way it points —
    // which is what stopped the old code cold when a repayment overshot what was
    // lent and the balance tipped negative.
    if (view.balance === 0) throw new Refusal("Nothing is outstanding to settle.");

    const date = input.date ?? todayIST();

    // FL4's exception — this is the one movement that touches a category. When
    // they owe you (balance > 0) the unrecovered money is an expense; when you
    // owe them (balance < 0) a forgiven debt is income. Either way the balancing
    // transaction on the tracking account brings it to zero.
    const owedToYou = view.balance > 0;
    const txn = createTransaction(db, actor, {
      accountId: view.loan.account_id,
      amount: owedToYou ? (-view.outstanding as Paise) : (view.outstanding as Paise),
      date,
      categoryId: input.categoryId,
      memo:
        input.note ??
        (owedToYou
          ? `Written off — ${view.loan.counterparty}`
          : `Forgiven by ${view.loan.counterparty}`),
      cleared: true,
    });

    execute(
      db,
      `UPDATE family_loans SET written_off_at = ?, closed_at = ?, write_off_transaction_id = ?
        WHERE id = ?`,
      nowIST(), nowIST(), txn.id, view.loan.id,
    );

    appendEvent(db, actor, {
      entity: "family-loan", entityId: view.loan.id, action: "write-off",
      after: { amount: view.outstanding, date },
      summary:
        (owedToYou
          ? `Wrote off ${formatPaise(view.outstanding)} owed by ${view.loan.counterparty}`
          : `Recorded ${formatPaise(view.outstanding)} forgiven by ${view.loan.counterparty}`) +
        (view.firstMovement ? `, since ${formatDate(view.firstMovement)}` : ""),
    });

    return view.outstanding;
  });
}

/** Close a settled arrangement, keeping every transaction. */
export function closeFamilyLoan(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const loan = getFamilyLoan(db, id);
    if (!loan) throw new Missing("That does not exist.");
    /*
     * WEALTH-30 · Only a settled arrangement closes. The page offers "Close it"
     * only at nil, but the route did not check: with the cousin owing ₹50,000,
     * closing answered "Closed, with the history kept." and the ₹50,000 left net
     * worth with no write-off to say where it went.
     */
    const view = viewFamilyLoan(db, id);
    if (view && view.balance !== 0) {
      throw new Refusal(
        view.owedToYou
          ? `${loan.counterparty} still owes ${formatPaise(view.outstanding)}. Record the repayment, ` +
            `or write it off, before closing this.`
          : `You still owe ${loan.counterparty} ${formatPaise(view.outstanding)}. Record what you ` +
            `paid back, or record it as forgiven, before closing this.`,
      );
    }
    execute(db, `UPDATE family_loans SET closed_at = ? WHERE id = ?`, nowIST(), id);
    execute(db, `UPDATE accounts SET closed_at = ? WHERE id = ?`, nowIST(), loan.account_id);
    appendEvent(db, actor, {
      entity: "family-loan", entityId: id, action: "close",
      summary: `Closed the arrangement with ${loan.counterparty}`,
    });
  });
}

export function reopenFamilyLoan(db: DB, actor: Actor, id: string): void {
  transact(db, () => {
    const loan = getFamilyLoan(db, id);
    if (!loan) throw new Missing("That does not exist.");
    execute(db, `UPDATE family_loans SET closed_at = NULL WHERE id = ?`, id);
    execute(db, `UPDATE accounts SET closed_at = NULL WHERE id = ?`, loan.account_id);
    appendEvent(db, actor, {
      entity: "family-loan", entityId: id, action: "reopen",
      summary: `Reopened the arrangement with ${loan.counterparty}`,
    });
  });
}

/**
 * FL8 · What net worth should count, split by which way the balance points
 * (B54): money they owe you is an asset, money you owe them a liability — both
 * at the derived balance, not anything typed.
 */
export function familyLoanNetWorth(db: DB): {
  lent: { label: string; accountId: string; value: Paise }[];
  borrowed: { label: string; accountId: string; value: Paise }[];
} {
  const lent: { label: string; accountId: string; value: Paise }[] = [];
  const borrowed: { label: string; accountId: string; value: Paise }[] = [];

  for (const loan of listFamilyLoans(db)) {
    const view = viewFamilyLoan(db, loan.id);
    if (!view || view.outstanding <= 0) continue;

    if (view.owedToYou) {
      lent.push({ label: `${loan.counterparty} owes you`, accountId: loan.account_id, value: view.outstanding });
    } else {
      borrowed.push({ label: `You owe ${loan.counterparty}`, accountId: loan.account_id, value: view.outstanding });
    }
  }

  return { lent, borrowed };
}

function requireOpen(db: DB, id: string): FamilyLoan {
  const loan = getFamilyLoan(db, id);
  if (!loan) throw new Missing("That does not exist.");
  if (loan.written_off_at) throw new Refusal("That has been written off.");
  /*
   * DEBUG-LOANS-4 · A closed arrangement is out of net worth and the lists, so
   * money moved through it reached no line: ₹5,000 lent to a cousin after
   * closing left the bank and the net worth total fell by it. Reopen it first.
   */
  if (loan.closed_at) {
    throw new Refusal(`The arrangement with ${loan.counterparty} is closed. Reopen it to record more.`);
  }
  if (!getAccount(db, loan.account_id)) throw new Refusal("Its account is missing.");
  return loan;
}

// R37 · Every action undoes.
registerUndoHandler("family-loan", (db, event) => {
  if (event.action === "write-off") {
    const loan = queryOne<{ write_off_transaction_id: string | null; counterparty: string }>(
      db, `SELECT write_off_transaction_id, counterparty FROM family_loans WHERE id = ?`,
      event.entityId,
    );
    // The arrangement lets go of the write-off first: deleteTransaction refuses
    // a transaction something still points at (MONEY-CORE-8).
    execute(
      db,
      `UPDATE family_loans SET written_off_at = NULL, closed_at = NULL,
         write_off_transaction_id = NULL WHERE id = ?`,
      event.entityId,
    );
    if (loan?.write_off_transaction_id && getTransaction(db, loan.write_off_transaction_id)?.deleted_at === null) {
      deleteTransaction(db, { memberId: null, source: "system" }, loan.write_off_transaction_id);
    }
    return `Reversed the write-off for ${loan?.counterparty ?? "that arrangement"}`;
  }

  /*
   * WEALTH-29 / MONEY-CORE-25 · Closing and reopening move both halves.
   * closeFamilyLoan and reopenFamilyLoan set the arrangement's closed_at *and*
   * its tracking account's; this set only the first, so undoing a close left an
   * open arrangement whose account was missing from /accounts while advances
   * kept landing in it.
   */
  if (event.action === "close" || event.action === "reopen") {
    const closing = event.action === "close";
    const stamp = closing ? null : nowIST();
    execute(db, `UPDATE family_loans SET closed_at = ? WHERE id = ?`, stamp, event.entityId);
    execute(
      db,
      `UPDATE accounts SET closed_at = ?
        WHERE id = (SELECT account_id FROM family_loans WHERE id = ?)`,
      stamp, event.entityId,
    );
    return closing ? "Reopened it and its account" : "Closed it and its account again";
  }

  /*
   * WEALTH-29 / MONEY-CORE-4 · An advance or a repayment is money that moved,
   * and undoing it takes the money back — both legs of its transfer, found by
   * the ids the event now carries. This answered "Nothing to undo." and
   * undoEvent then marked the event undone: the log said ₹50,000 to a cousin
   * was reversed while the bank stayed ₹50,000 down and the cousin still owed
   * it — and, marked undone, it could never be undone again.
   */
  if (event.action === "advance" || event.action === "repayment") {
    const ids = (event.after as { transactionIds?: unknown } | null)?.transactionIds;
    if (!Array.isArray(ids)) {
      throw new UndoRefused(
        "That was recorded before undo could reverse it, so it cannot be taken back from " +
        "here. Delete the transfer on the account instead.",
      );
    }
    const loan = getFamilyLoan(db, event.entityId!);
    if (loan?.written_off_at) {
      throw new UndoRefused(
        "The balance has been written off since, and the write-off was worked out from this. " +
        "Undo the write-off first.",
      );
    }
    /*
     * WEALTH-30 (09-12-2026) · A closed arrangement is out of net worth, so
     * taking money back through it reached no line: lent, repaid, closed, then
     * the advance undone, and net worth rose by the ₹50,000 now owed to the
     * cousin. Same rule as recording money on it (DEBUG-LOANS-4).
     */
    if (loan?.closed_at) {
      throw new UndoRefused(
        `The arrangement with ${loan.counterparty} has been closed since. Reopen it first, then undo this.`,
      );
    }
    for (const id of ids as string[]) eraseTransaction(db, id);
    return event.action === "advance"
      ? "Took back the money paid, from both accounts"
      : "Took back the money received, from both accounts";
  }

  /*
   * Undoing the start of an arrangement removes it — while nothing has been
   * recorded against it. Once money has moved, those entries are its history
   * and are undone one by one first.
   */
  if (event.action === "create") {
    const loan = getFamilyLoan(db, event.entityId!);
    if (!loan) throw new UndoRefused("That arrangement has already been removed.");
    const dependants = [
      ...dependantsOf(db, "family_loans", loan.id),
      ...dependantsOf(db, "accounts", loan.account_id, {
        own: ["family_loans.account_id"],
        words: { transactions: "money recorded against it", schedules: "schedules" },
      }),
    ];
    // A departure opens one with the balance the member left owing; removing
    // it alone would drop that debt and keep the rest of the departure.
    const opening = getAccount(db, loan.account_id)?.opening_balance ?? 0;
    if (opening !== 0) dependants.push("a balance it was opened with");
    if (dependants.length > 0) {
      throw new UndoRefused(
        `The arrangement with ${loan.counterparty} already has ${dependants.join(", ")}. ` +
        `Undo those first, or close it — its history stays.`,
      );
    }
    execute(db, `DELETE FROM family_loans WHERE id = ?`, loan.id);
    execute(db, `DELETE FROM accounts WHERE id = ?`, loan.account_id);
    return `Removed the arrangement with ${loan.counterparty}`;
  }

  throw new UndoRefused("That change cannot be undone from here.");
});
