/**
 * CARDS-REG-4 · An autopay debit that posts a day or two after its due date
 * still meets the schedule it belongs to.
 *
 * NPCI moved UPI AutoPay execution to off-peak windows from August 2025, so a
 * mandate due on the 5th can post overnight on the 6th. There is no separate
 * "match an import to a schedule" step in Pathayam: a schedule marked paid
 * posts its transaction (source "manual"), and the bank's own row for it is
 * recognised by import dedupe's manual-vs-imported tier, which allows five
 * days either way. That already covers +1 and +2 days; this pins it so the
 * window is never narrowed below what off-peak execution needs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createSchedule, markPaid } from "./schedules.ts";
import { listStaged } from "../import/pipeline.ts";
import { findDuplicate } from "../import/dedupe.ts";
import { freshDb, seedMember, startTestApp } from "../web/harness.test-data.ts";
import { rupees } from "../core/money.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

test("dedupe's manual tier reaches at least two days past the due date", () => {
  for (const late of ["2026-09-06", "2026-09-07"]) {
    const match = findDuplicate(
      { accountId: "a", date: late, amount: -149_900, payee: "ACH D- NETFLIX MANDATE", reference: null, source: "csv", sourceId: "x" },
      [{ id: "t", accountId: "a", date: "2026-09-05", amount: -149_900, payee: "Netflix", reference: null, source: "manual", sourceId: null }],
    );
    assert.equal(match?.tier, "manual-vs-imported", late);
  }
});

test("a schedule paid on its due date meets the bank's debit posted the next day", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const bank = createAccount(db, actor, {
    name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01", openingBalance: rupees(50_000),
  }).id;
  const bills = createCategory(db, actor, { groupId: createGroup(db, actor, "Bills").id, name: "Streaming" }).id;
  const schedule = createSchedule(db, actor, {
    name: "Netflix", accountId: bank, categoryId: bills, amount: -rupees(1_499),
    recurrence: "monthly", nextDue: "2026-09-05",
  });
  markPaid(db, actor, schedule.id, "2026-09-05");

  const app = await startTestApp(db, { memberId: "m-ravi" });
  try {
    await app.post("/import", {
      account_id: bank, file_name: "bank.csv",
      csv: "Date,Narration,Amount\n06-09-2026,UPI AUTOPAY NETFLIX MANDATE 431202847592,-1499.00",
    });
    const [row] = listStaged(db);
    assert.equal(row?.duplicate_tier, "manual-vs-imported");
    assert.ok(row?.duplicate_of_id, "offered to merge into the occurrence already recorded");
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});
