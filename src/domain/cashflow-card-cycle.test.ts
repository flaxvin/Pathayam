/**
 * MONEY-62 · The cashflow projection pays a card's debt by its billing cycle.
 *
 * Weekly engine pass 16-12-2026: all of a card's balance was put on the next
 * due day. Statement on the 15th, due on the 5th: on 16 Dec what was spent
 * that day (next statement, due 5 Feb) was projected for 5 Jan with the rest,
 * and a statement recorded "due 03-01" was still paid on the 5th. Every figure
 * is invented.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { createAccount, recordCardStatement } from "./accounts.ts";
import { createTransaction } from "./transactions.ts";
import { cashflowItems } from "./schedules.ts";
import { rupees, type Paise } from "../core/money.ts";
import type { IsoDate } from "../core/dates.ts";

const actor = { memberId: "m-ravi", source: "ui" as const };
const today = "2026-12-16" as IsoDate;

function card() {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings",
    openingDate: "2026-11-01", openingBalance: rupees(1_00_000) as Paise,
  });
  const id = createAccount(db, actor, {
    name: "Fictional Card", kind: "credit", subtype: "credit-card",
    openingDate: "2026-11-01", statementDay: 15, dueDay: 5,
  }).id;
  createTransaction(db, actor, { accountId: id, amount: -rupees(10_000) as Paise, date: "2026-12-10" });
  createTransaction(db, actor, { accountId: id, amount: -rupees(4_000) as Paise, date: "2026-12-16" });
  return { db, id };
}

const cardItems = (db: ReturnType<typeof card>["db"]) =>
  cashflowItems(db, { today, days: 60 }).items
    .filter((i) => i.source.kind === "card")
    .map((i) => ({ date: i.date, amount: i.amount }));

describe("MONEY-62 · a card's debt in the cashflow projection", () => {
  test("what the 15-12 statement took in is due 05-01; today's spend on 05-02", () => {
    const { db } = card();
    assert.deepEqual(cardItems(db), [
      { date: "2027-01-05", amount: -rupees(10_000) },
      { date: "2027-02-05", amount: -rupees(4_000) },
    ]);
    db.close();
  });

  test("a recorded statement's unpaid part leaves on its own due date", () => {
    const { db, id } = card();
    recordCardStatement(db, actor, {
      accountId: id, statementDate: "2026-12-15", dueDate: "2027-01-03", amount: rupees(10_000) as Paise,
    });
    createTransaction(db, actor, { accountId: id, amount: rupees(2_000) as Paise, date: "2026-12-16" });
    assert.deepEqual(cardItems(db), [
      { date: "2027-01-03", amount: -rupees(8_000) },
      { date: "2027-02-05", amount: -rupees(4_000) },
    ]);
    db.close();
  });

  test("an unpaid statement past its due date is owed today", () => {
    const { db, id } = card();
    recordCardStatement(db, actor, {
      accountId: id, statementDate: "2026-11-15", dueDate: "2026-12-05", amount: rupees(10_000) as Paise,
    });
    const items = cardItems(db);
    assert.deepEqual(items[0], { date: today, amount: -rupees(10_000) });
    assert.equal(items.reduce((s, i) => s + i.amount, 0), -rupees(14_000), "nothing counted twice");
    db.close();
  });
});
