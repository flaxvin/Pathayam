/**
 * LOAN-1 · The add-a-loan form asks for what is owed today when the loan
 * started before today (weekly 02-12 UI-3 / P-3, the form half).
 *
 * The schedule can say what is probably left (see
 * domain/loan-started-before-added.test.ts), but the lender's figure is the
 * one that is right. A loan whose first instalment is already past is refused
 * without it, with a sentence that says why; given, it is what is owed today.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { queryOne } from "../db/db.ts";
import { rupees } from "../core/money.ts";
import { todayIST, formatDate } from "../core/dates.ts";
import { shiftMonths } from "../loans/amortisation.ts";
import { createAccount } from "../domain/accounts.ts";
import { projectLoan } from "../domain/loans.ts";
import { renderNewLoanForm } from "./pages/loans.ts";

const RAVI = "m-ravi";
const today = todayIST();
const flat = (s: unknown) => String(s).replace(/\s+/g, " ");

async function post(form: Record<string, string>) {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  createAccount(db, { memberId: RAVI, source: "ui" }, {
    name: "Fictional Savings", kind: "budget", subtype: "savings", openingDate: shiftMonths(today, -24),
    openingBalance: rupees(1_00_000),
  });
  const app = await startTestApp(db, { memberId: RAVI });
  try {
    const res = await app.post("/loans/new", {
      lender: "Fictional Lender", loan_type: "car", sanctioned: "800000",
      interest_model: "reducing", annual_rate: "9.25", tenure_months: "60", ...form,
    });
    const body = await res.text();
    assert.deepEqual(app.failures, []);
    const loan = queryOne<{ id: string }>(db, `SELECT id FROM loans WHERE lender = 'Fictional Lender'`);
    return { status: res.status, body: flat(body), loan: loan ? projectLoan(db, loan.id) : null };
  } finally {
    await app.close();
  }
}

describe("LOAN-1 · a loan that started before today needs what is owed today", () => {
  test("a past first instalment with no current outstanding is refused, and says why", async () => {
    const first = shiftMonths(today, -17);
    const r = await post({ sanction_date: shiftMonths(today, -18), first_instalment_date: first });
    assert.equal(r.status, 422);
    assert.match(r.body, new RegExp(`first instalment was due on ${formatDate(first)}`));
    assert.match(r.body, /enter what you owe today/);
    assert.equal(r.loan, null, "nothing saved");
  });

  test("so is a sanction more than a month back with no first instalment date", async () => {
    const r = await post({ sanction_date: shiftMonths(today, -6) });
    assert.equal(r.status, 422);
    assert.match(r.body, /enter what you owe today/);
  });

  test("given, it is what is owed, and the instalments left follow the calendar", async () => {
    const r = await post({
      sanction_date: shiftMonths(today, -18), first_instalment_date: shiftMonths(today, -17),
      current_outstanding: "6,09,000",
    });
    assert.equal(r.status, 303);
    assert.equal(r.loan!.outstanding, rupees(6_09_000));
    assert.equal(r.loan!.schedule.months, 43);
  });

  test("a loan whose first instalment is still to come needs nothing more", async () => {
    const r = await post({ sanction_date: today, first_instalment_date: shiftMonths(today, 1), disbursement_destination: "third-party" });
    assert.equal(r.status, 303);
    assert.equal(r.loan!.outstanding, rupees(8_00_000));
  });

  test("the form says so beside the field", () => {
    const form = flat(renderNewLoanForm({ members: [], accounts: [] }));
    assert.match(form, /Needed if the first instalment is already past/);
    assert.doesNotMatch(form, /as if the loan began now/);
  });
});
