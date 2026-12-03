/**
 * UI-10 · An account saved with no name answered '"name" is required.', the
 * form's field key in quotes and lower case. It is a sentence now, on both the
 * new-account form and the edit form, and nothing is saved.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { queryOne } from "../db/db.ts";
import { createAccount, getAccount } from "../domain/accounts.ts";

const RAVI = "m-ravi";

test("an account with no name is refused in words, not by its field key", async () => {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  const app = await startTestApp(db, { memberId: RAVI });
  try {
    for (const name of ["", "   "]) {
      const res = await app.post("/accounts/new", { name, subtype: "budget:savings", opening_balance: "1000" });
      assert.equal(res.status, 422, JSON.stringify(name));
      const body = await res.text();
      assert.match(body, /Give the account a name\./);
      assert.doesNotMatch(body, /&quot;name&quot; is required|"name" is required/);
    }
    assert.equal(queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM accounts`)!.n, 0);

    const account = createAccount(db, { memberId: RAVI, source: "ui" }, {
      name: "SBI", kind: "budget", subtype: "savings",
    });
    const res = await app.post(`/accounts/${account.id}/edit`, { name: "" });
    assert.equal(res.status, 422);
    assert.match(await res.text(), /Give the account a name\./);
    assert.equal(getAccount(db, account.id)!.name, "SBI");
  } finally {
    await app.close();
  }
});
