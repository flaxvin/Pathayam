/**
 * UI-53 · An FD added alone stays the adder's when someone else joins.
 *
 * Added with its terms on Add an account by the household's only member, the
 * FD was stored with no holder. The tax page's "Deposit interest projected
 * from terms" (TAX-40) counts a holderless deposit only while there is one
 * member, so inviting anyone, even view only, took ₹5,00,000 at 7% out of the
 * member's estimate with nothing said.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { queryOne } from "../db/db.ts";
import { addDays, todayIST } from "../core/dates.ts";
import { projectedDepositTds } from "../domain/deposit-tds.ts";
import { setMemberRole } from "../auth/sessions.ts";

test("an FD with terms added by the only member is hers after a viewer joins", async () => {
  const db = freshDb();
  seedMember(db, "m-asha", "Asha");
  const app = await startTestApp(db, { memberId: "m-asha" });
  const today = todayIST();
  try {
    const r = await app.post("/accounts/new", {
      name: "ZZ Bank FD", subtype: "tracking:fixed-deposit", opening_balance: "500000",
      opening_date: addDays(today, -60),
      deposit_kind: "fd", deposit_principal: "500000", deposit_rate: "7",
      deposit_start_date: addDays(today, -60), deposit_maturity_date: addDays(today, 700),
      deposit_compounding: "quarterly", deposit_payout: "cumulative",
    });
    assert.equal(r.status, 303);
  } finally { await app.close(); }

  const fy = Number(today.slice(5, 7)) >= 4 ? Number(today.slice(0, 4)) : Number(today.slice(0, 4)) - 1;
  const before = projectedDepositTds(db, "m-asha", fy, null).payers.reduce((t, p) => t + p.interest, 0);
  assert.ok(before > 0, "projected while she is alone");

  seedMember(db, "m-bala", "Bala");
  setMemberRole(db, { memberId: "m-asha", source: "ui" }, "m-bala", "viewer");

  const holder = queryOne<{ h: string | null }>(db, `SELECT holder_member_id AS h FROM accounts WHERE name = 'ZZ Bank FD'`)!.h;
  assert.equal(holder, "m-asha");
  const after = projectedDepositTds(db, "m-asha", fy, null).payers.reduce((t, p) => t + p.interest, 0);
  assert.equal(after, before, "still in her tax estimate");
});
