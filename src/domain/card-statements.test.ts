import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, type DB } from "../db/db.ts";
import { undoEvent, queryEvents, type Actor } from "../core/events.ts";
import { Refusal } from "../core/refusal.ts";
import { nowIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import {
  createAccount, recordCardStatement, lastCardStatement, creditedSinceStatement,
} from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import { convertToEmi } from "./card-emi.ts";
import type { Paise } from "../core/money.ts";

const RAVI = "m-ravi";
const actor: Actor = { memberId: RAVI, source: "ui" };

function setup(): { db: DB; card: string; bank: string } {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    RAVI, "ravi@example.com", "Ravi", nowIST());
  const card = createAccount(db, actor, {
    name: "Axis Atlas", kind: "credit", subtype: "credit-card", openingDate: "2026-01-01",
  }).id;
  const bank = createAccount(db, actor, {
    name: "HDFC", kind: "budget", subtype: "savings",
    openingDate: "2026-01-01", openingBalance: rupees(5_00_000),
  }).id;
  return { db, card, bank };
}

describe("F2.3 · credit-card statements", () => {
  test("a statement records and reads back as the latest", () => {
    const { db, card } = setup();
    recordCardStatement(db, actor, {
      accountId: card, statementDate: "2026-08-05", dueDate: "2026-08-25",
      amount: rupees(42_000), minimumDue: rupees(2_100),
    });
    const last = lastCardStatement(db, card);
    assert.ok(last);
    assert.equal(last!.amount, rupees(42_000));
    assert.equal(last!.due_date, "2026-08-25");
    assert.equal(last!.minimum_due, rupees(2_100));
  });

  test("the most recent statement date wins", () => {
    const { db, card } = setup();
    recordCardStatement(db, actor, { accountId: card, statementDate: "2026-07-05", dueDate: "2026-07-25", amount: rupees(10_000) });
    recordCardStatement(db, actor, { accountId: card, statementDate: "2026-08-05", dueDate: "2026-08-25", amount: rupees(20_000) });
    assert.equal(lastCardStatement(db, card)!.amount, rupees(20_000));
  });

  test("only a credit card has a statement", () => {
    const { db, bank } = setup();
    assert.throws(
      () => recordCardStatement(db, actor, { accountId: bank, statementDate: "2026-08-05", dueDate: "2026-08-25", amount: rupees(1000) }),
      /credit card/,
    );
  });

  test("a card with no statement reads back null", () => {
    const { db, card } = setup();
    assert.equal(lastCardStatement(db, card), null);
  });
});

/**
 * B127 · A statement that has been paid is not overdue.
 *
 * The Cards screen called a statement late on its due date and every day after,
 * for ever, whether or not it had been paid — so a household that paid in full
 * on the day still read "9 days overdue" a week later. A warning that is wrong
 * when you have done the right thing is worse than no warning: it teaches
 * somebody to stop reading it, which is exactly when the real one slips past.
 *
 * There is no `paid_at` on a statement and there should not be. The ledger
 * already knows.
 */
describe("B127 · what has come off the card since the statement", () => {
  function withStatement(): { db: DB; card: string; bank: string } {
    const fixture = setup();
    createTransaction(fixture.db, actor, {
      accountId: fixture.card, amount: -rupees(9_110) as Paise, date: "2026-08-10",
      payeeName: "Croma", cleared: true,
    });
    recordCardStatement(fixture.db, actor, {
      accountId: fixture.card, statementDate: "2026-08-18", dueDate: "2026-09-05",
      amount: rupees(9_110),
    });
    return fixture;
  }

  test("nothing yet", () => {
    const { db, card } = withStatement();
    assert.equal(creditedSinceStatement(db, card, "2026-08-18"), 0);
  });

  test("a payment on the due date settles it", () => {
    const { db, card } = withStatement();
    createTransaction(db, actor, {
      accountId: card, amount: rupees(9_110) as Paise, date: "2026-09-05",
      memo: "Card payment", cleared: true,
    });
    assert.equal(creditedSinceStatement(db, card, "2026-08-18"), rupees(9_110));
  });

  test("a refund counts too, because the card does not care which it was", () => {
    const { db, card } = withStatement();
    createTransaction(db, actor, {
      accountId: card, amount: rupees(2_000) as Paise, date: "2026-08-25",
      payeeName: "Croma refund", cleared: true,
    });
    assert.equal(creditedSinceStatement(db, card, "2026-08-18"), rupees(2_000));
  });

  test("spending after the statement is not counted against it", () => {
    const { db, card } = withStatement();
    createTransaction(db, actor, {
      accountId: card, amount: -rupees(5_000) as Paise, date: "2026-09-02",
      payeeName: "Swiggy", cleared: true,
    });
    assert.equal(
      creditedSinceStatement(db, card, "2026-08-18"), 0,
      "next month's spending is next month's problem",
    );
  });

  test("nor does a payment made before it was issued", () => {
    const { db, card } = withStatement();
    createTransaction(db, actor, {
      accountId: card, amount: rupees(9_110) as Paise, date: "2026-08-01",
      memo: "Earlier payment", cleared: true,
    });
    assert.equal(creditedSinceStatement(db, card, "2026-08-18"), 0);
  });

  /*
   * MONEY-60 · The statement date closes its cycle (statementPeriodOf, end
   * inclusive), so the bank has netted a payment made that day off the balance
   * it prints. Counting it again read a statement with ₹5,000 left as Paid.
   */
  test("a payment dated on the statement date is on that statement, not a payment of it", () => {
    const { db, card } = withStatement();
    createTransaction(db, actor, {
      accountId: card, amount: rupees(5_000) as Paise, date: "2026-08-18",
      memo: "Card payment", cleared: true,
    });
    assert.equal(creditedSinceStatement(db, card, "2026-08-18"), 0);
    createTransaction(db, actor, {
      accountId: card, amount: rupees(4_110) as Paise, date: "2026-08-19",
      memo: "Card payment", cleared: true,
    });
    assert.equal(creditedSinceStatement(db, card, "2026-08-18"), rupees(4_110));
  });
});

describe("MONEY-CORE-16 · a statement that cannot be right, and undoing one", () => {
  test("a due date before the statement date is refused", () => {
    const { db, card } = setup();
    assert.throws(
      () => recordCardStatement(db, actor, {
        accountId: card, statementDate: "2026-09-15", dueDate: "2026-09-01", amount: rupees(5_000),
      }),
      (err: unknown) => err instanceof Refusal && /due date comes after/.test(err.message),
    );
    assert.equal(lastCardStatement(db, card), null);
  });

  test("a minimum due above the balance is refused", () => {
    const { db, card } = setup();
    assert.throws(
      () => recordCardStatement(db, actor, {
        accountId: card, statementDate: "2026-09-15", dueDate: "2026-10-05",
        amount: rupees(5_000), minimumDue: rupees(9_000),
      }),
      Refusal,
    );
    // Equal to the balance is fine — a small statement is often due in full.
    recordCardStatement(db, actor, {
      accountId: card, statementDate: "2026-09-15", dueDate: "2026-09-15",
      amount: rupees(5_000), minimumDue: rupees(5_000),
    });
  });

  test("undoing a statement removes it, and the earlier one is the latest again", () => {
    const { db, card } = setup();
    recordCardStatement(db, actor, { accountId: card, statementDate: "2026-08-05", dueDate: "2026-08-25", amount: rupees(10_000) });
    const typo = recordCardStatement(db, actor, {
      accountId: card, statementDate: "2026-09-05", dueDate: "2026-09-25", amount: rupees(99_000),
    });
    const event = queryEvents(db, { entity: "card-statement", entityId: typo.id })[0]!;
    const result = undoEvent(db, event.id, actor);
    assert.equal(result.ok, true, result.ok ? "" : result.reason);
    assert.equal(lastCardStatement(db, card)!.amount, rupees(10_000));
  });
});

/**
 * CARDS-40 (11-12-2026) · A card-EMI conversion credit for a purchase made after
 * the statement does not pay that statement.
 *
 * ₹12,000 due, ₹5,000 paid, then a ₹60,000 purchase dated after the statement
 * converted to EMI: the conversion credit counted as paying the old bill, so the
 * card read "Paid" and the RBI warning about the unpaid ₹7,000 went away.
 */
describe("CARDS-40 · an EMI conversion is not a payment of an earlier statement", () => {
  function billed(): { db: DB; card: string } {
    const { db, card } = setup();
    createTransaction(db, actor, {
      accountId: card, amount: -rupees(12_000) as Paise, date: "2026-11-20",
      payeeName: "Grocer", cleared: true,
    });
    recordCardStatement(db, actor, {
      accountId: card, statementDate: "2026-11-25", dueDate: "2026-12-05", amount: rupees(12_000),
    });
    createTransaction(db, actor, {
      accountId: card, amount: rupees(5_000) as Paise, date: "2026-11-30",
      memo: "Card payment", cleared: true,
    });
    return { db, card };
  }

  test("a purchase dated after the statement, converted, leaves the bill unpaid", () => {
    const { db, card } = billed();
    const phone = createTransaction(db, actor, {
      accountId: card, amount: -rupees(60_000) as Paise, date: "2026-12-07",
      payeeName: "Phone shop", cleared: true,
    });
    convertToEmi(db, actor, { transactionId: phone.id, tenureMonths: 6, annualRatePct: 15 });
    assert.equal(creditedSinceStatement(db, card, "2026-11-25"), rupees(5_000),
      "only the ₹5,000 payment counts; ₹7,000 is still owed");
  });

  test("a purchase that was on the statement, converted, still counts", () => {
    const { db, card } = billed();
    const billedPurchase = createTransaction(db, actor, {
      accountId: card, amount: -rupees(6_000) as Paise, date: "2026-11-22",
      payeeName: "Appliance shop", cleared: true,
    });
    convertToEmi(db, actor, {
      transactionId: billedPurchase.id, tenureMonths: 6, annualRatePct: 15, date: "2026-11-28",
    });
    assert.equal(creditedSinceStatement(db, card, "2026-11-25"), rupees(11_000));
  });
});
