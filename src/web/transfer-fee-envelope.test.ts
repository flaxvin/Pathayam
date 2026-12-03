/**
 * UI-4 · The transfer form's "From envelope" for a bank charge started on the
 * first envelope in the list, Rent in the starting template. An ATM ₹2,000
 * with a ₹23.60 fee typed and the envelope left alone put ₹23.60 in Rent and
 * overspent it. The envelope now starts on "Choose…"; a charge with no
 * envelope is refused and nothing is saved, and a transfer with no charge
 * needs none.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { queryOne } from "../db/db.ts";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory } from "../domain/budget.ts";

const RAVI = "m-ravi";
const ravi: Actor = { memberId: RAVI, source: "ui" };

test("a bank charge's envelope starts on Choose…, not on Rent", async () => {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  const sbi = createAccount(db, ravi, { name: "SBI", kind: "budget", subtype: "savings", openingBalance: rupees(50_000) }).id;
  const cash = createAccount(db, ravi, { name: "Cash", kind: "budget", subtype: "cash" }).id;
  const fixed = createGroup(db, ravi, "Fixed").id;
  createCategory(db, ravi, { groupId: fixed, name: "Rent" });
  const charges = createCategory(db, ravi, { groupId: fixed, name: "Bank charges" }).id;
  const count = () => queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM transactions`)!.n;

  const app = await startTestApp(db, { memberId: RAVI });
  try {
    const page = await (await app.get("/transfer")).text();
    const select = /<select id="fee_category_id"[\s\S]*?<\/select>/.exec(page)?.[0] ?? "";
    const first = /<option value="([^"]*)"([^>]*)>([^<]*)</.exec(select);
    assert.equal(first?.[1], "", "the first option is no envelope");
    assert.match(first?.[2] ?? "", /selected/);
    assert.match(first?.[3] ?? "", /Choose/);

    const before = count();
    const refused = await app.post("/transfer", {
      from_account_id: sbi, to_account_id: cash, amount: "2000", fee_amount: "23.60", fee_category_id: "",
    });
    assert.equal(refused.status, 422);
    assert.match(await refused.text(), /needs an envelope/);
    assert.equal(count(), before);

    const plain = await app.post("/transfer", {
      from_account_id: sbi, to_account_id: cash, amount: "2000", fee_amount: "", fee_category_id: "",
    });
    assert.equal(plain.status, 303);
    const withFee = await app.post("/transfer", {
      from_account_id: sbi, to_account_id: cash, amount: "2000", fee_amount: "23.60", fee_category_id: charges,
    });
    assert.equal(withFee.status, 303);
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});
