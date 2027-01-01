/**
 * ENGINE-70 (weekly 23-12-2026) · The money behind a loan repayment keeps the
 * repayment's amount.
 *
 * Deleting an instalment's bank line is refused (MONEY-CORE-8): the bank would
 * get its money back while the loan still showed it repaid. Editing the
 * line's amount did the same by another door. A ₹20,000 instalment's bank
 * line edited to ₹2,000 gave the bank ₹18,000 back; the loan still read
 * ₹20,000 paid and ₹15,000 less owed. Edited on the loan account's side, the
 * account's balance and the outstanding parted.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST, todayIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { getTransaction, updateTransaction } from "./transactions.ts";
import { accountBalances } from "../engine/repository.ts";
import { createLoan, recordInstalment, recordPrepayment, outstandingPrincipal, listPayments } from "./loans.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

function loanWithInstalment() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m-ravi", "ravi@example.com", "Ravi", nowIST());
  const bank = createAccount(db, actor, {
    name: "ZZ current", kind: "budget", subtype: "savings",
    openingBalance: rupees(5_00_000), openingDate: todayIST(),
  });
  const g = createGroup(db, actor, "Spending");
  const other = createCategory(db, actor, { groupId: g.id, name: "ZZ Other" });
  const loan = createLoan(db, actor, {
    lender: "ZZ Bank", loanType: "personal", sanctioned: rupees(10_00_000), sanctionDate: todayIST(),
    interestModel: "reducing", annualRatePct: 12, tenureMonths: 60,
    repaymentAccountId: bank.id, disbursementDestination: "third-party",
  });
  const payment = recordInstalment(db, actor, {
    loanId: loan.id, date: todayIST(), amount: rupees(20_000),
    principal: rupees(15_000), interest: rupees(5_000), fromAccountId: bank.id,
  });
  const balance = (accountId: string) =>
    accountBalances(db).get(accountId)?.working ?? 0;
  return { db, bank: bank.id, loan, payment, other: other.id, balance };
}

describe("ENGINE-70 · the amount of a loan repayment's money is not edited from the register", () => {
  test("the bank line of an instalment: refused, and the bank, the loan and its account stay", () => {
    const { db, bank, loan, payment, balance } = loanWithInstalment();
    assert.throws(
      () => updateTransaction(db, actor, payment.transaction_id!, { amount: -rupees(2_000) }),
      (e: unknown) => e instanceof Refusal && /loan instalment/.test(e.message) && /Remove the loan instalment on the loan's page/.test(e.message),
    );
    assert.equal(balance(bank), rupees(4_80_000));
    assert.equal(getTransaction(db, payment.transaction_id!)!.amount, -rupees(20_000));
    assert.equal(outstandingPrincipal(db, loan.id), rupees(9_85_000));
  });

  test("the loan account's leg: refused, so the account still reads what is owed", () => {
    const { db, loan, payment, balance } = loanWithInstalment();
    assert.throws(
      () => updateTransaction(db, actor, payment.loan_transaction_id!, { amount: rupees(1_000) }),
      Refusal,
    );
    assert.equal(-balance(loan.account_id), outstandingPrincipal(db, loan.id));
  });

  test("a prepayment's money is held the same way, named as a prepayment", () => {
    const { db, bank, loan } = loanWithInstalment();
    recordPrepayment(db, actor, {
      loanId: loan.id, date: todayIST(), amount: rupees(50_000), mode: "tenure", fromAccountId: bank,
    });
    const prepayment = listPayments(db, loan.id).find((p) => p.kind === "prepayment")!;
    assert.throws(
      () => updateTransaction(db, actor, prepayment.transaction_id!, { amount: -rupees(5_000) }),
      (e: unknown) => e instanceof Refusal && /loan prepayment/.test(e.message),
    );
  });

  test("the same amount sent again, a memo, a date or an envelope still edit", () => {
    const { db, payment, other } = loanWithInstalment();
    const id = payment.transaction_id!;
    updateTransaction(db, actor, id, { amount: -rupees(20_000), memo: "March EMI" });
    updateTransaction(db, actor, id, { categoryId: other });
    const row = getTransaction(db, id)!;
    assert.equal(row.memo, "March EMI");
    assert.equal(row.category_id, other);
    assert.equal(row.amount, -rupees(20_000));
    assert.equal(
      queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM loan_payments WHERE transaction_id = ?`, id)!.n, 1,
    );
  });
});

describe("ENGINE-81 · the moratorium interest a first instalment capitalised", () => {
  test("its loan-account leg keeps its amount, so the account still reads what is owed", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
      "m-ravi", "ravi@example.com", "Ravi", nowIST());
    const bank = createAccount(db, actor, {
      name: "ZZ current", kind: "budget", subtype: "savings",
      openingBalance: rupees(10_00_000), openingDate: "2025-01-01",
    });
    const loan = createLoan(db, actor, {
      lender: "ZZ Bank", loanType: "education", sanctioned: rupees(10_00_000), sanctionDate: "2025-01-01",
      interestModel: "moratorium-capitalised", moratoriumMonths: 12, annualRatePct: 10, tenureMonths: 60,
      firstInstalmentDate: "2026-02-01", repaymentAccountId: bank.id, disbursementDestination: "third-party",
    });
    recordInstalment(db, actor, { loanId: loan.id, date: "2026-02-01", amount: rupees(30_000), fromAccountId: bank.id });
    const capitalised = listPayments(db, loan.id).find((p) => p.kind === "charge" && p.loan_transaction_id)!;
    const owed = () => -(accountBalances(db).get(loan.account_id)?.working ?? 0);
    assert.equal(owed(), outstandingPrincipal(db, loan.id));
    assert.throws(
      () => updateTransaction(db, actor, capitalised.loan_transaction_id!, { amount: -rupees(1) }),
      (e: unknown) => e instanceof Refusal && /moratorium interest/.test(e.message) && /Remove the loan instalment on the loan's page/.test(e.message),
    );
    assert.equal(owed(), outstandingPrincipal(db, loan.id));
    // A memo still edits.
    updateTransaction(db, actor, capitalised.loan_transaction_id!, { memo: "ZZ note" });
  });
});
