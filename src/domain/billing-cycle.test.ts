/**
 * CARDS-REG-1 · A card's billing cycle can change from a date, and the cycles
 * before it keep their old day.
 *
 * RBI's card Directions (2025, para 29) give a cardholder the option to change
 * the billing cycle at least once. Changing the statement day on the account
 * used to re-read every past cycle by the new day: a charge that billed on the
 * 18-11 statement was labelled as billing on 05-12.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute, queryOne, type DB } from "../db/db.ts";
import { undoEvent, type Actor } from "../core/events.ts";
import { nowIST, statementPeriodOf, todayIST, addDays } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import {
  createAccount, getAccount, changeBillingCycle, cycleChangesFor, cardCycleChanges, updateAccount,
} from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import { createSchedule, projectCashflow } from "./schedules.ts";
import { createGroup, createCategory } from "./budget.ts";
import { freshDb, seedMember, startTestApp } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup(statementDay: number | null = 18, dueDay: number | null = 5) {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "ravi@example.com", "Ravi", nowIST());
  const card = createAccount(db, actor, {
    name: "Fictional Card", kind: "credit", subtype: "credit-card", openingDate: "2026-01-01",
    statementDay, dueDay,
  }).id;
  return { db, card };
}

const lastEvent = (db: DB, id: string) =>
  queryOne<{ id: string }>(db,
    `SELECT id FROM events WHERE entity = 'account' AND entity_id = ? AND action = 'billing-cycle'
      ORDER BY seq DESC LIMIT 1`, id)!.id;

describe("statementPeriodOf across a change", () => {
  // 18th until a change from 01-12-2026 to the 5th.
  const changes = [{ from: "2026-12-01", oldDay: 18 }];

  test("a charge before the change keeps its old cycle", () => {
    assert.deepEqual(statementPeriodOf("2026-11-10", 5, changes), statementPeriodOf("2026-11-10", 18));
    assert.equal(statementPeriodOf("2026-11-10", 5, changes).label, "19 Oct – 18 Nov");
  });

  test("the cycle the change lands in runs from the last old statement to the first new one", () => {
    assert.deepEqual(
      statementPeriodOf("2026-11-25", 5, changes),
      { start: "2026-11-19", end: "2026-12-05", label: "19 Nov – 5 Dec" },
    );
  });

  test("after it, cycles follow the new day", () => {
    assert.deepEqual(statementPeriodOf("2026-12-06", 5, changes), statementPeriodOf("2026-12-06", 5));
    assert.equal(statementPeriodOf("2027-01-05", 5, changes).label, "6 Dec – 5 Jan");
  });

  test("a change from after the new day in its month makes one long cycle", () => {
    // 18th until a change from 10-12 to the 5th: no statement in December.
    const late = [{ from: "2026-12-10", oldDay: 18 }];
    assert.deepEqual(
      statementPeriodOf("2026-12-01", 5, late),
      { start: "2026-11-19", end: "2027-01-05", label: "19 Nov – 5 Jan" },
    );
  });

  test("a move later in the month makes one short cycle", () => {
    // 5th until a change from 10-12 to the 20th: two statements in December.
    const later = [{ from: "2026-12-10", oldDay: 5 }];
    assert.equal(statementPeriodOf("2026-12-03", 20, later).label, "6 Nov – 5 Dec");
    assert.equal(statementPeriodOf("2026-12-08", 20, later).label, "6 Dec – 20 Dec");
    assert.equal(statementPeriodOf("2026-12-21", 20, later).label, "21 Dec – 20 Jan");
  });

  test("two changes in a row each keep their own stretch", () => {
    const two = [{ from: "2026-06-01", oldDay: 18 }, { from: "2026-09-01", oldDay: 5 }];
    assert.equal(statementPeriodOf("2026-05-10", 25, two).label, "19 Apr – 18 May");
    assert.equal(statementPeriodOf("2026-07-10", 25, two).label, "6 Jul – 5 Aug");
    assert.equal(statementPeriodOf("2026-10-10", 25, two).label, "26 Sep – 25 Oct");
  });

  test("a short month clamps the day, as before", () => {
    const toEnd = [{ from: "2027-01-15", oldDay: 10 }];
    assert.equal(statementPeriodOf("2027-02-20", 31, toEnd).end, "2027-02-28");
  });
});

describe("changeBillingCycle", () => {
  test("records the change, moves the card's day, and keeps the old day for the past", () => {
    const { db, card } = setup();
    changeBillingCycle(db, actor, { accountId: card, statementDay: 5, from: "2026-12-01" });
    assert.equal(getAccount(db, card)!.statement_day, 5);
    assert.equal(getAccount(db, card)!.due_day, 5, "due day kept when not given");
    assert.deepEqual(cycleChangesFor(db, card), [{ from: "2026-12-01", oldDay: 18 }]);
    assert.equal(statementPeriodOf("2026-11-10", 5, cycleChangesFor(db, card)).label, "19 Oct – 18 Nov");
  });

  test("moves the due day too when asked, and undo puts both back", () => {
    const { db, card } = setup();
    changeBillingCycle(db, actor, { accountId: card, statementDay: 25, from: "2026-12-01", dueDay: 12 });
    assert.equal(getAccount(db, card)!.due_day, 12);
    const undone = undoEvent(db, lastEvent(db, card), actor, { force: true });
    assert.equal(undone.ok, true);
    assert.equal(getAccount(db, card)!.statement_day, 18);
    assert.equal(getAccount(db, card)!.due_day, 5);
    assert.deepEqual(cardCycleChanges(db, card), []);
  });

  test("only the latest change can be undone", () => {
    const { db, card } = setup();
    changeBillingCycle(db, actor, { accountId: card, statementDay: 5, from: "2026-06-01" });
    const first = lastEvent(db, card);
    changeBillingCycle(db, actor, { accountId: card, statementDay: 25, from: "2026-09-01" });
    assert.throws(() => undoEvent(db, first, actor, { force: true }), /later billing-cycle change/);
  });

  test("refuses what would make the history wrong", () => {
    const { db, card } = setup();
    assert.throws(() => changeBillingCycle(db, actor, { accountId: card, statementDay: 18, from: "2026-12-01" }),
      /already the 18th/);
    assert.throws(() => changeBillingCycle(db, actor, { accountId: card, statementDay: 32, from: "2026-12-01" }),
      /from 1 to 31/);
    changeBillingCycle(db, actor, { accountId: card, statementDay: 5, from: "2026-12-01" });
    assert.throws(() => changeBillingCycle(db, actor, { accountId: card, statementDay: 20, from: "2026-11-01" }),
      /has to start after that/);

    const none = setup(null).db;
    const blank = createAccount(none, actor, {
      name: "No day", kind: "credit", subtype: "credit-card", openingDate: "2026-01-01",
    }).id;
    assert.throws(() => changeBillingCycle(none, actor, { accountId: blank, statementDay: 5, from: "2026-12-01" }),
      /no statement day yet/);

    const bank = createAccount(db, actor, {
      name: "Bank", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
    }).id;
    assert.throws(() => changeBillingCycle(db, actor, { accountId: bank, statementDay: 5, from: "2026-12-01" }),
      /Only a credit card/);
  });

  test("the edit form's statement day is still a plain correction", () => {
    const { db, card } = setup();
    updateAccount(db, actor, card, { statement_day: 20 });
    assert.deepEqual(cardCycleChanges(db, card), []);
  });

  test("a card charge in the cashflow is paid by the cycle in force when it was charged", () => {
    const today = todayIST();
    const { db, card } = setup(28, 10);
    const group = createGroup(db, actor, "Bills");
    const bill = createCategory(db, actor, { groupId: group.id, name: "Phone" });
    createSchedule(db, actor, {
      name: "Phone", accountId: card, categoryId: bill.id, amount: -rupees(500),
      recurrence: "monthly", nextDue: addDays(today, 1),
    });
    const before = projectCashflow(db, { today, days: 90 }).days
      .filter((d) => d.outflows.some((o) => o.label.startsWith("Phone"))).map((d) => d.date);
    // Moving the cycle from far in the future changes nothing that bills before it.
    changeBillingCycle(db, actor, {
      accountId: card, statementDay: 15, from: addDays(today, 200),
    });
    const after = projectCashflow(db, { today, days: 90 }).days
      .filter((d) => d.outflows.some((o) => o.label.startsWith("Phone"))).map((d) => d.date);
    assert.deepEqual(after, before);
    assert.ok(before.length > 0);
  });
});

describe("the account page", () => {
  test("offers the change, records it, and lists it", async () => {
    const db = freshDb();
    seedMember(db, "m-ravi", "Ravi");
    const ravi: Actor = { memberId: "m-ravi", source: "ui" };
    const card = createAccount(db, ravi, {
      name: "Fictional Card", kind: "credit", subtype: "credit-card", openingDate: "2026-01-01",
      statementDay: 18, dueDay: 5,
    }).id;
    createTransaction(db, ravi, { accountId: card, amount: -rupees(100), date: "2026-11-10" });
    const app = await startTestApp(db, { memberId: "m-ravi" });
    try {
      const page = await (await app.get(`/accounts/${card}`)).text();
      assert.match(page, /action="\/accounts\/[^"]+\/billing-cycle"/);
      const res = await app.post(`/accounts/${card}/billing-cycle`, { statement_day: "5", from: "2026-12-01", due_day: "" });
      assert.equal(res.status, 303);
      const after = await (await app.get(`/accounts/${card}`)).text();
      assert.match(after, /From 01-12-2026: the 5th, was the 18th/);
      assert.match(after, /19 Oct – 18 Nov/, "the November charge keeps its old cycle");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});
