/**
 * ENGINE-71 (weekly 23-12-2026) · The credit a card-EMI conversion puts on the
 * card cannot be taken away on its own.
 *
 * The conversion pays the ₹60,000 purchase off on the card with a credit and
 * puts the same ₹60,000 on a plan. Activity offered "Undo" on that credit
 * ("Received ₹60,000"), and the card's register let it be deleted or its
 * amount changed: the card then owed the purchase again while the plan still
 * owed it too, ₹1,20,000 for one ₹60,000 purchase and net worth ₹60,000 too
 * low. The mirror of EXTRA-4 (deleting the charge). Undoing the conversion
 * still takes the credit back with the plan.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne, type DB } from "../db/db.ts";
import { undoEvent, type Actor } from "../core/events.ts";
import { nowIST, todayIST, monthOf } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory, setAssigned } from "./budget.ts";
import { createTransaction, deleteTransaction, updateTransaction, getTransaction, UndoRefused } from "./transactions.ts";
import { convertToEmi } from "./card-emi.ts";
import { outstandingPrincipal, getLoan } from "./loans.ts";
import { accountBalances } from "../engine/repository.ts";
import { identityProblems } from "../engine/identity.test-data.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };
const MONTH = monthOf(todayIST());

function converted() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m-ravi", "ravi@example.com", "Ravi", nowIST());
  createAccount(db, actor, {
    name: "ZZ current", kind: "budget", subtype: "savings",
    openingBalance: rupees(2_00_000), openingDate: todayIST(),
  });
  const card = createAccount(db, actor, {
    name: "ZZ Card", kind: "credit", subtype: "credit-card",
    institution: "ZZ Bank", openingDate: todayIST(), statementDay: 18, dueDay: 5,
  });
  const g = createGroup(db, actor, "Spending");
  const electronics = createCategory(db, actor, { groupId: g.id, name: "ZZ Electronics" });
  setAssigned(db, actor, MONTH, electronics.id, rupees(60_000));
  const charge = createTransaction(db, actor, {
    accountId: card.id, amount: -rupees(60_000), date: todayIST(),
    categoryId: electronics.id, payeeName: "ZZ Store",
  });
  const plan = convertToEmi(db, actor, { transactionId: charge.id, tenureMonths: 6, annualRatePct: 15 }).loan;
  const credit = queryOne<{ transaction_id: string }>(
    db, `SELECT transaction_id FROM loan_disbursements WHERE loan_id = ?`, plan.id,
  )!.transaction_id;
  return { db, card: card.id, plan: plan.id, credit };
}

/** What the card and the plan owe between them. */
function owed(db: DB, card: string, plan: string): number {
  const onCard = -(accountBalances(db).get(card)?.working ?? 0);
  return onCard + outstandingPrincipal(db, plan);
}

const createEvent = (db: DB, transactionId: string) =>
  queryOne<{ id: string }>(
    db, `SELECT id FROM events WHERE entity = 'transaction' AND entity_id = ? AND action = 'create'`,
    transactionId,
  )!.id;

describe("ENGINE-71 · the card credit of an EMI conversion goes only with the conversion", () => {
  test("after converting, the purchase is owed once: on the plan", () => {
    const { db, card, plan, credit } = converted();
    assert.equal(getTransaction(db, credit)!.amount, rupees(60_000));
    assert.equal(owed(db, card, plan), rupees(60_000));
  });

  test("undoing the credit's own entry in Activity is refused, naming the plan", () => {
    const { db, card, plan, credit } = converted();
    assert.throws(
      () => undoEvent(db, createEvent(db, credit), actor),
      (e: unknown) => e instanceof UndoRefused &&
        /EMI plan "ZZ Card EMI/.test(e.message) && /Undo the conversion instead/.test(e.message),
    );
    assert.equal(owed(db, card, plan), rupees(60_000));
  });

  test("deleting it from the card's register is refused the same way", () => {
    const { db, card, plan, credit } = converted();
    assert.throws(
      () => deleteTransaction(db, actor, credit),
      (e: unknown) => e instanceof Refusal && /twice/.test(e.message),
    );
    assert.equal(getTransaction(db, credit)!.deleted_at, null);
    assert.equal(owed(db, card, plan), rupees(60_000));
  });

  test("so is changing its amount", () => {
    const { db, card, plan, credit } = converted();
    assert.throws(() => updateTransaction(db, actor, credit, { amount: rupees(6_000) }), Refusal);
    assert.equal(owed(db, card, plan), rupees(60_000));
  });

  test("undoing the conversion still takes the credit, and the plan, back", () => {
    const { db, card, plan, credit } = converted();
    const conversion = queryOne<{ id: string }>(
      db, `SELECT id FROM events WHERE entity = 'loan' AND entity_id = ? AND action = 'convert-to-emi'`, plan,
    )!.id;
    assert.equal(undoEvent(db, conversion, actor).ok, true);
    assert.equal(getTransaction(db, credit), null);
    assert.equal(getLoan(db, plan), null);
    assert.equal(-(accountBalances(db).get(card)?.working ?? 0), rupees(60_000));
    assert.deepEqual(identityProblems(db, MONTH), []);
  });
});

describe("ENGINE-82 · the charge a plan took over keeps at least the converted amount", () => {
  test("edited below it: refused, and the card and the plan still owe the purchase once", () => {
    const { db, card, plan } = converted();
    const charge = queryOne<{ converted_from_transaction_id: string }>(
      db, `SELECT converted_from_transaction_id FROM loans WHERE id = ?`, plan,
    )!.converted_from_transaction_id;
    assert.throws(
      () => updateTransaction(db, actor, charge, { amount: -rupees(6_000) }),
      (e: unknown) => e instanceof Refusal && /₹60,000(\.00)? of that charge was converted/.test(e.message),
    );
    assert.throws(() => updateTransaction(db, actor, charge, { amount: rupees(60_000) }), Refusal);
    assert.equal(getTransaction(db, charge)!.amount, -rupees(60_000));
    assert.equal(owed(db, card, plan), rupees(60_000));
  });

  test("raised, the extra is simply owed on the card", () => {
    const { db, card, plan } = converted();
    const charge = getLoan(db, plan)!.converted_from_transaction_id!;
    updateTransaction(db, actor, charge, { amount: -rupees(61_000) });
    assert.equal(owed(db, card, plan), rupees(61_000));
  });

  test("an older, smaller amount does not come back by undoing the edit that raised it", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
      "m-ravi", "ravi@example.com", "Ravi", nowIST());
    const card = createAccount(db, actor, {
      name: "ZZ Card", kind: "credit", subtype: "credit-card",
      institution: "ZZ Bank", openingDate: todayIST(), statementDay: 18, dueDay: 5,
    });
    const g = createGroup(db, actor, "Spending");
    const electronics = createCategory(db, actor, { groupId: g.id, name: "ZZ Electronics" });
    setAssigned(db, actor, MONTH, electronics.id, rupees(60_000));
    // Typed as ₹6,000, corrected to ₹60,000, then converted whole.
    const charge = createTransaction(db, actor, {
      accountId: card.id, amount: -rupees(6_000), date: todayIST(), categoryId: electronics.id,
    });
    updateTransaction(db, actor, charge.id, { amount: -rupees(60_000) });
    const correction = queryOne<{ id: string }>(
      db, `SELECT id FROM events WHERE entity = 'transaction' AND entity_id = ? AND action = 'update'`, charge.id,
    )!.id;
    const plan = convertToEmi(db, actor, { transactionId: charge.id, tenureMonths: 6, annualRatePct: 15 }).loan;
    assert.throws(
      () => undoEvent(db, correction, actor, { force: true }),
      (e: unknown) => e instanceof UndoRefused && /converted to the EMI plan/.test(e.message),
    );
    assert.equal(owed(db, card.id, plan.id), rupees(60_000));
  });
});

