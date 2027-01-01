/**
 * ENGINE-93 (top-down 31-12-2026) · Money lent to, or repaid by, family does
 * not move through an account kept in another currency on one figure.
 *
 * The arrangement's amount is in rupees and the form gives only that. It was
 * handed to a transfer between two currencies as both figures: ₹50,000 lent
 * from a dollar account took $50,000 off the account's dollar balance (the
 * budget was charged ₹50,000, so the row read at ₹1 a dollar), and ₹10,000
 * repaid into it added $10,000. Refused now, naming the account; the Transfer
 * form, which asks for both figures, is the way round.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryAll } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees, type Paise } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import { recordFxRate } from "./assets.ts";
import { createFamilyLoan, recordAdvance, recordRepayment, viewFamilyLoan } from "./family-loans.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

function household() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m-ravi", "ravi@example.com", "Ravi", nowIST());
  recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-01-01", source: "t" });
  const usd = createAccount(db, actor, {
    name: "ZZ dollar account", kind: "budget", subtype: "savings", currency: "USD",
    openingBalance: 10_000_00, openingDate: "2026-01-01",
  });
  const inr = createAccount(db, actor, {
    name: "ZZ rupee account", kind: "budget", subtype: "savings",
    openingBalance: rupees(5_00_000), openingDate: "2026-01-01",
  });
  const loan = createFamilyLoan(db, actor, { counterparty: "ZZ Cousin" });
  const native = (id: string) => queryAll<{ native_amount: number | null; amount: number }>(
    db, `SELECT native_amount, amount FROM transactions WHERE account_id = ? AND deleted_at IS NULL`, id,
  ).map((r) => r.native_amount ?? r.amount);
  return { db, usd: usd.id, inr: inr.id, loan, native };
}

const wrongCurrency = (what: RegExp) => (e: unknown) =>
  e instanceof Refusal && /ZZ dollar account keeps USD/.test(e.message) && what.test(e.message) && /is in INR/.test(e.message);

describe("ENGINE-93 · family lending and an account in another currency", () => {
  test("lending from a dollar account is refused, and nothing is written", () => {
    const h = household();
    assert.throws(() => recordAdvance(h.db, actor, {
      loanId: h.loan.id, amount: rupees(50_000) as Paise, date: "2026-02-01", fromAccountId: h.usd,
    }), wrongCurrency(/what is lent/));
    assert.deepEqual(h.native(h.usd), [], "no $50,000 leaves the dollar account");
    assert.equal(viewFamilyLoan(h.db, h.loan.id)!.balance, 0);
  });

  test("a repayment into a dollar account is refused; a rupee account works as before", () => {
    const h = household();
    recordAdvance(h.db, actor, { loanId: h.loan.id, amount: rupees(50_000) as Paise, date: "2026-02-01", fromAccountId: h.inr });
    assert.throws(() => recordRepayment(h.db, actor, {
      loanId: h.loan.id, amount: rupees(10_000) as Paise, date: "2026-03-01", accountId: h.usd,
    }), wrongCurrency(/what came back/));
    assert.deepEqual(h.native(h.usd), []);
    recordRepayment(h.db, actor, { loanId: h.loan.id, amount: rupees(10_000) as Paise, date: "2026-03-01", accountId: h.inr });
    assert.deepEqual(h.native(h.inr), [-rupees(50_000), rupees(10_000)]);
    assert.equal(viewFamilyLoan(h.db, h.loan.id)!.balance, rupees(40_000));
  });
});
