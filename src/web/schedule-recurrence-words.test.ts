/**
 * UI-50 · The schedules list says how often in words.
 *
 * A salary set up as "Monthly, on a weekday", the last Thursday, was listed as
 * "monthly-nth-weekday · next 31-12-2026": the stored key, not a sentence.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { createAccount } from "../domain/accounts.ts";
import { startTestApp, seedMember, freshDb } from "./harness.test-data.ts";

test("a last-Thursday salary is listed as the last Thursday, not by its key", async () => {
  const db = freshDb();
  seedMember(db, "m-ravi", "Ravi");
  const actor: Actor = { memberId: "m-ravi", source: "ui" };
  const bank = createAccount(db, actor, {
    name: "ZZ Savings", kind: "budget", subtype: "savings", openingDate: "2026-01-01",
  }).id;
  const app = await startTestApp(db, { memberId: "m-ravi" });
  try {
    const r = await app.post("/schedules/new", {
      name: "ZZ Salary", amount: "110000", direction: "in", next_due: "2026-12-31",
      recurrence: "monthly-nth-weekday", recurrence_ordinal: "-1", recurrence_weekday: "4",
      account_id: bank,
    });
    assert.equal(r.status, 303);
    const page = await (await app.get("/schedules")).text();
    // The line under the name, outside the edit form's <option value="...">.
    const line = /<div class="faint">([\s\S]*?)<\/div>/.exec(page.slice(page.indexOf("<strong>ZZ Salary</strong>")))?.[1] ?? "";
    assert.doesNotMatch(line, /monthly-nth-weekday/);
    assert.match(line.replace(/\s+/g, " "), /The last Thursday of each month · next 31-12-2026/);
  } finally { await app.close(); }
});
