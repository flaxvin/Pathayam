/**
 * ENGINE-80 (weekly 30-12-2026) · A loan's money does not post to an account
 * kept in another currency.
 *
 * A loan's figures are in its own account's currency, the budget's. A
 * transaction on a foreign account takes its amount in that account's
 * currency, and nothing in the loan code converted: a ₹1,00,000 draw into a
 * dollar account landed as $1,00,000 (₹85,00,000 in the budget at 85), and a
 * ₹8,884 instalment paid from it left as $8,884 (₹7,55,140) while the loan
 * fell by ₹7,884. The same for a card EMI on a dollar card. Refused now, with
 * the way round named; a rupee account is untouched.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees, type Paise } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount, createCard } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { recordFxRate } from "./assets.ts";
import { createLoan, recordInstalment, recordPrepayment, closeLoan, outstandingPrincipal } from "./loans.ts";
import { convertToEmi } from "./card-emi.ts";
import { accountBalances } from "../engine/repository.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

function household() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m-ravi", "ravi@example.com", "Ravi", nowIST());
  recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-11-01", source: "t" });
  const usd = createAccount(db, actor, {
    name: "ZZ dollar account", kind: "budget", subtype: "savings", currency: "USD",
    openingBalance: 20_000_00, openingDate: "2026-11-01",
  });
  const inr = createAccount(db, actor, {
    name: "ZZ rupee account", kind: "budget", subtype: "savings",
    openingBalance: rupees(5_00_000), openingDate: "2026-11-01",
  });
  const rows = () => queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM transactions`)!.n;
  const balance = (id: string) => accountBalances(db).get(id)?.working ?? 0;
  return { db, usd: usd.id, inr: inr.id, rows, balance };
}

function loan(db: ReturnType<typeof household>["db"], extra: Record<string, unknown> = {}) {
  return createLoan(db, actor, {
    lender: "ZZ Bank", loanType: "personal", sanctioned: rupees(1_00_000), sanctionDate: "2026-11-01",
    interestModel: "reducing", annualRatePct: 12, tenureMonths: 12, ...extra,
  });
}

const wrongCurrency = (e: unknown) =>
  e instanceof Refusal && /keeps USD/.test(e.message) && /in INR/.test(e.message);

describe("ENGINE-80 · a loan's money and an account in another currency", () => {
  test("a draw into a dollar account is refused, and nothing is written", () => {
    const h = household();
    const before = h.rows();
    assert.throws(() => loan(h.db, {
      disbursementDestination: "budget-account", disbursementAccountId: h.usd,
    }), wrongCurrency);
    assert.equal(h.rows(), before);
    assert.equal(h.balance(h.usd), 17_00_000_00);
  });

  test("an instalment, a prepayment or a settlement charge from a dollar account is refused", () => {
    const h = household();
    const l = loan(h.db, { repaymentAccountId: h.usd, disbursementDestination: "third-party" });
    const before = h.rows();
    const owed = outstandingPrincipal(h.db, l.id);
    assert.throws(() => recordInstalment(h.db, actor, {
      loanId: l.id, date: "2026-12-01", amount: rupees(8_884),
      principal: rupees(7_884), interest: rupees(1_000), fromAccountId: h.usd,
    }), wrongCurrency);
    // The loan's own repayment account is the default for a prepayment.
    assert.throws(() => recordPrepayment(h.db, actor, {
      loanId: l.id, date: "2026-12-01", amount: rupees(10_000), mode: "tenure",
    }), wrongCurrency);
    assert.throws(() => closeLoan(h.db, actor, {
      loanId: l.id, date: "2026-12-01", settlement: rupees(1_00_000), settlementAccountId: h.inr,
      foreclosureCharge: rupees(500), chargeAccountId: h.usd,
    } as Parameters<typeof closeLoan>[2]), wrongCurrency);
    assert.equal(h.rows(), before);
    assert.equal(h.balance(h.usd), 17_00_000_00);
    assert.equal(outstandingPrincipal(h.db, l.id), owed);
  });

  test("a rupee account still pays, and both sides move by the same rupees", () => {
    const h = household();
    const l = loan(h.db, { repaymentAccountId: h.inr, disbursementDestination: "budget-account", disbursementAccountId: h.inr });
    recordInstalment(h.db, actor, {
      loanId: l.id, date: "2026-12-01", amount: rupees(8_884),
      principal: rupees(7_884), interest: rupees(1_000), fromAccountId: h.inr,
    });
    assert.equal(h.balance(h.inr), rupees(5_00_000 + 1_00_000 - 8_884));
    assert.equal(outstandingPrincipal(h.db, l.id), rupees(92_116));
  });

  test("a card EMI on a dollar card is refused, and the charge stays on the card", () => {
    const h = household();
    const card = createAccount(h.db, actor, {
      name: "ZZ dollar card", kind: "credit", subtype: "credit-card", currency: "USD",
      openingBalance: 0, openingDate: "2026-11-01",
    });
    createCard(h.db, actor, { accountId: card.id, label: "Main", holderMemberId: "m-ravi" });
    const g = createGroup(h.db, actor, "Spending");
    const shopping = createCategory(h.db, actor, { groupId: g.id, name: "ZZ Shopping" });
    const charge = createTransaction(h.db, actor, {
      accountId: card.id, amount: -1_000_00 as Paise, date: "2026-11-10", categoryId: shopping.id,
    });
    assert.equal(charge.amount, -rupees(85_000));
    const before = h.rows();
    assert.throws(() => convertToEmi(h.db, actor, {
      transactionId: charge.id, annualRatePct: 15, tenureMonths: 6,
    }), wrongCurrency);
    assert.equal(h.rows(), before);
    assert.equal(h.balance(card.id), -rupees(85_000));
  });
});
