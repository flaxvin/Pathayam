/**
 * LOAN-1 · A loan sanctioned in the past and added with no current outstanding
 * (weekly 02-12 UI-3 / P-3).
 *
 * A ₹8,00,000 car loan at 9.25% over 60 months, first instalment 17 months
 * before it was added, said "About 60 instalments left" with ₹8,00,000
 * outstanding, while its own schedule beside it listed 17 past instalments.
 * The schedule now runs from the first instalment: the instalments due before
 * the loan was added are taken as paid on schedule, so what is owed, the
 * instalments left and net worth come from the same schedule. A figure the
 * household gives for what is owed today wins over the schedule's.
 *
 * Dates are relative to today, so the count is 17 whatever day this runs.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import {
  createLoan, projectLoan, outstandingPrincipal, recordInstalment, recordPrepayment,
  type CreateLoanInput,
} from "./loans.ts";
import { createAccount } from "./accounts.ts";
import { netWorthStatement } from "./networth.ts";
import { accountDrifts } from "./account-drift.ts";
import { rupees } from "../core/money.ts";
import { todayIST } from "../core/dates.ts";
import { shiftMonths, buildSchedule } from "../loans/amortisation.ts";
import { renderLoanDetail } from "../web/pages/loans.ts";
import type { Actor } from "../core/events.ts";

const RAVI = "m-ravi";
const ravi: Actor = { memberId: RAVI, source: "ui" };
const flat = (s: unknown) => String(s).replace(/\s+/g, " ");

const today = todayIST();
const firstDue = shiftMonths(today, -17);
const sanctioned = shiftMonths(today, -18);
const PRINCIPAL = rupees(8_00_000);
// The schedule as the lender drew it up, from the first instalment.
const lenders = buildSchedule({ principal: PRINCIPAL, annualRatePct: 9.25, months: 60, firstInstalmentDate: firstDue });

function carLoan(extra: Partial<CreateLoanInput> = {}) {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  const bank = createAccount(db, ravi, {
    name: "Bank", kind: "budget", subtype: "savings",
    openingDate: shiftMonths(today, -24), openingBalance: rupees(10_00_000),
  }).id;
  const loan = createLoan(db, ravi, {
    lender: "Fictional Bank", nickname: "Car loan", loanType: "car", sanctioned: PRINCIPAL,
    sanctionDate: sanctioned, interestModel: "reducing", annualRatePct: 9.25, tenureMonths: 60,
    firstInstalmentDate: firstDue, repaymentAccountId: bank,
    disbursementDestination: "third-party", ...extra,
  });
  return { db, bank, loan };
}

describe("LOAN-1 · the schedule runs from the first instalment", () => {
  test("the 17 instalments due before the loan was added are taken as paid on schedule", () => {
    const { db, loan } = carLoan();
    const p = projectLoan(db, loan.id)!;
    assert.equal(p.outstanding, lenders.instalments[16]!.closing, "what the schedule says is owed after 17");
    assert.equal(p.schedule.months, 43);
    assert.equal(p.schedule.instalments[0]!.dueDate, shiftMonths(firstDue, 17));
    assert.equal(p.schedule.closesOn, lenders.closesOn, "closes when the lender's schedule does");
    assert.ok(Math.abs(p.emi - lenders.instalments[0]!.payment) <= 1, `EMI ${p.emi} is the lender's`);
    assert.deepEqual(p.beforeAdded && { ...p.beforeAdded }, {
      instalments: 17, assumed: true,
      principal: PRINCIPAL - lenders.instalments[16]!.closing,
      interest: lenders.instalments[16]!.cumulativeInterest,
    });
    // Lifetime figures do not count those 17 months' interest as "saved".
    assert.ok(Math.abs(p.metrics.interestSaved) <= 100, `saved ${p.metrics.interestSaved}`);
    assert.equal(p.metrics.emisSaved, 0);
  });

  test("net worth, the loan account and the drift check agree with it", () => {
    const { db, loan } = carLoan();
    const owed = projectLoan(db, loan.id)!.outstanding;
    assert.equal(outstandingPrincipal(db, loan.id), owed);
    const loans = netWorthStatement(db).liabilityGroups.find((g) => g.name === "Loans")!;
    assert.equal(loans.lines.find((l) => l.label === "Car loan")!.value, owed);
    assert.deepEqual(accountDrifts(db).filter((d) => d.kind === "loan"), []);
    // A past day's net worth owes what was left after the instalments due by then.
    const asOf = shiftMonths(firstDue, 4);
    assert.equal(outstandingPrincipal(db, loan.id, asOf), lenders.instalments[4]!.closing);
  });

  test("an instalment recorded after adding it is the 18th, and a prepayment comes off the rest", () => {
    const { db, bank, loan } = carLoan();
    const before = projectLoan(db, loan.id)!;
    const paid = recordInstalment(db, ravi, {
      loanId: loan.id, date: today, amount: before.emi, fromAccountId: bank,
    });
    const after = projectLoan(db, loan.id)!;
    assert.equal(after.outstanding, before.outstanding - paid.principal);
    assert.equal(after.schedule.months, 42);
    assert.equal(after.schedule.instalments[0]!.dueDate, shiftMonths(firstDue, 18));

    recordPrepayment(db, ravi, { loanId: loan.id, date: today, amount: rupees(1_00_000), mode: "tenure", fromAccountId: bank });
    const prepaid = projectLoan(db, loan.id)!;
    assert.equal(prepaid.outstanding, after.outstanding - rupees(1_00_000));
    assert.ok(prepaid.schedule.months < 42);
    assert.ok(prepaid.schedule.instalments[0]!.dueDate! >= today);
  });

  test("the page says what it assumed, not that the full tenure starts now", () => {
    const { db, loan } = carLoan();
    const page = flat(renderLoanDetail({
      projection: projectLoan(db, loan.id)!, payments: [], disbursements: [], rates: [], budgetAccounts: [],
    }));
    assert.doesNotMatch(page, /tenure starts now/);
    assert.match(page, /17 instalments due before you added it are taken as paid/);
    assert.match(page, /About 43 instalments left/);
  });
});

describe("LOAN-1 · what is owed today, when given, wins", () => {
  test("the given figure is what is owed, spread over the instalments the calendar leaves", () => {
    const { db, loan } = carLoan({ currentOutstanding: rupees(6_00_000), disbursementDestination: undefined });
    const p = projectLoan(db, loan.id)!;
    assert.equal(p.outstanding, rupees(6_00_000));
    assert.equal(p.schedule.months, 43);
    assert.equal(p.schedule.instalments[0]!.dueDate, shiftMonths(firstDue, 17));
    assert.equal(p.beforeAdded?.assumed, false);
    const page = flat(renderLoanDetail({
      projection: p, payments: [], disbursements: [], rates: [], budgetAccounts: [],
    }));
    assert.doesNotMatch(page, /tenure starts now/);
    assert.match(page, /About 43 instalments left/);
  });
});

describe("LOAN-1 · loans this does not touch", () => {
  test("a loan whose history before it was added is recorded keeps that record", () => {
    const { db, bank, loan } = carLoan();
    const paid = recordInstalment(db, ravi, {
      loanId: loan.id, date: firstDue, amount: lenders.instalments[0]!.payment, fromAccountId: bank,
    });
    const p = projectLoan(db, loan.id)!;
    assert.equal(p.beforeAdded, null);
    assert.equal(p.outstanding, PRINCIPAL - paid.principal);
    assert.equal(p.schedule.months, 59);
  });

  test("a loan whose first instalment is still to come is unchanged", () => {
    const { db, loan } = carLoan({ sanctionDate: today, firstInstalmentDate: shiftMonths(today, 1) });
    const p = projectLoan(db, loan.id)!;
    assert.equal(p.beforeAdded, null);
    assert.equal(p.outstanding, PRINCIPAL);
    assert.equal(p.schedule.months, 60);
  });
});

describe("UI-9 · a loan added part-way says where its lifetime figures start", () => {
  test("given what is owed: 'since' the day it was added, repaid from sanctioned less owed", () => {
    const { db, loan } = carLoan({ currentOutstanding: rupees(6_30_000), disbursementDestination: undefined });
    const p = projectLoan(db, loan.id)!;
    const page = flat(renderLoanDetail({
      projection: p, payments: [], disbursements: [], rates: [], budgetAccounts: [],
    }));
    const added = today.split("-").reverse().join("-");
    assert.match(page, new RegExp(`<h2>Lifetime, since ${added}</h2>`));
    assert.match(page, /About 21% of the principal is repaid \(₹1,70,000 of ₹8,00,000\)/);
    assert.doesNotMatch(page, /0\.0% of the principal is repaid/);
  });

  test("UI-31 · given what is owed and a 'history known from' date: repaid is still sanctioned less owed", () => {
    const { db, loan } = carLoan({
      currentOutstanding: rupees(6_30_000), historyFrom: shiftMonths(today, -3), disbursementDestination: undefined,
    });
    const page = flat(renderLoanDetail({
      projection: projectLoan(db, loan.id)!, payments: [], disbursements: [], rates: [], budgetAccounts: [],
    }));
    assert.match(page, /About 21% of the principal is repaid \(₹1,70,000 of ₹8,00,000\)/);
    assert.doesNotMatch(page, /0\.0% of the principal is repaid/);
  });

  test("UI-32 · part-drawn: what is repaid is out of what was drawn, not the undrawn sanction", () => {
    const { db, loan } = carLoan({
      loanType: "home-under-construction", disbursedAtCreation: rupees(2_00_000),
      currentOutstanding: rupees(1_50_000), disbursementDestination: undefined,
    });
    const p = projectLoan(db, loan.id)!;
    assert.equal(p.disbursed, rupees(2_00_000));
    const page = flat(renderLoanDetail({
      projection: p, payments: [], disbursements: [], rates: [], budgetAccounts: [],
    }));
    assert.match(page, /About 25% of the principal is repaid \(₹50,000 of ₹2,00,000\), from what was drawn/);
    assert.doesNotMatch(page, /of ₹8,00,000\)/);
  });

  test("run on schedule from the first instalment: no 'since', the schedule's progress", () => {
    const { db, loan } = carLoan();
    const page = flat(renderLoanDetail({
      projection: projectLoan(db, loan.id)!, payments: [], disbursements: [], rates: [], budgetAccounts: [],
    }));
    assert.match(page, /<h2>Lifetime<\/h2>/);
    assert.match(page, /\d+\.\d% of the principal is repaid\./);
  });
});
