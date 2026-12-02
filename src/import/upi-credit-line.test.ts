/**
 * CARDS-REG-6 · A UPI payment funded by a credit line (a RuPay credit card on
 * UPI, or a bank's pre-approved credit line linked to UPI) is recorded on a
 * credit account, like any card spend.
 *
 * Nothing in import ties a UPI narration to a bank account: the narration is
 * read for its payee and reference whatever account it is imported into. This
 * pins that, so a credit line set up as a `credit` account keeps working.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { listStaged } from "./pipeline.ts";
import { freshDb, seedMember, startTestApp } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m-ravi", source: "ui" };

test("a UPI-narrated row on a credit-line account is card spending on that account", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const line = createAccount(db, actor, {
    name: "ZZ UPI credit line", kind: "credit", subtype: "credit-card", openingDate: "2026-01-01",
  }).id;
  const food = createCategory(db, actor, { groupId: createGroup(db, actor, "Food").id, name: "Eating out" }).id;
  const app = await startTestApp(db, { memberId: "m-ravi" });
  try {
    await app.post("/import", {
      account_id: line, file_name: "line.csv",
      csv: "Date,Narration,Amount\n10-09-2026,UPI/P2M/431202847592/SWIGGY,-450.00",
    });
    const [row] = listStaged(db);
    assert.equal(row?.account_id, line);
    assert.match(row?.proposed_payee ?? "", /swiggy/i);
    const res = await app.post("/review/approve", { staged_id: row!.id, category_id: food });
    assert.equal(res.status, 303);
    const posted = queryOne<{ account_id: string; amount: number; category_id: string }>(db,
      `SELECT account_id, amount, category_id FROM transactions WHERE deleted_at IS NULL AND amount < 0`);
    assert.deepEqual({ ...posted }, { account_id: line, amount: -45_000, category_id: food });
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});
