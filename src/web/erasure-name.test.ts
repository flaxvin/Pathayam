/**
 * SEC-2 (td 03-12) · An erased member's name is gone from what the others see.
 *
 * A personal budget is created under its member's name (POST /budgets/personal),
 * and erasure renamed the member row to "Former member" but left the budget
 * named "Ravi". Every other member kept reading the erased person's name on
 * the household screen, in the envelope that commits to the household and in
 * the AI's answers ("Ravi's personal budget") — the one place erasure promised
 * it would not be. Only a budget still called by the member's own name is
 * renamed: a name somebody chose for it ("Travel fund") is the household's.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execute, queryOne } from "../db/db.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { startTestApp, type TestConfigOverrides } from "./harness.test-data.ts";
import { DEFAULT_GRIEVANCE } from "../privacy/settings.ts";
import { acceptNotice } from "../privacy/consent.ts";
import { runDueErasures, FORMER_MEMBER_NAME } from "../privacy/erasure.ts";

const HOSTED: TestConfigOverrides = {
  plan: "household",
  hosted: { grievance: { ...DEFAULT_GRIEVANCE, email: "grievance@example.in" }, securityLogDays: 365 },
};

test("SEC-2 · after Ravi is erased, Priya no longer reads his name through his budget", async () => {
  const db = freshHousehold();
  // A name no page prints of its own accord (the forms' placeholders say "Ravi Kumar").
  execute(db, `UPDATE members SET name = 'Zubeida' WHERE id = ?`, RAVI);
  acceptNotice(db, RAVI);
  acceptNotice(db, PRIYA);
  const ravi = await startTestApp(db, { memberId: RAVI, config: HOSTED });
  const priya = await startTestApp(db, { memberId: PRIYA, config: HOSTED });
  try {
    assert.equal((await ravi.post("/budgets/personal", {})).status, 303);
    assert.match(await (await priya.get("/household")).text(), /Zubeida/, "named before the erasure");

    assert.equal((await ravi.post("/settings/privacy/erasure", { scope: "member", confirm: "1" })).status, 303);
    const outcome = runDueErasures(db, undefined, new Date(Date.now() + 49 * 3_600_000));
    assert.equal(outcome.completed, 1);

    for (const path of ["/household", "/", "/settings", "/export/analysis.json", "/activity", "/export.json", "/accounts", "/review", "/categories"]) {
      const body = await (await priya.get(path)).text();
      assert.doesNotMatch(body, /Zubeida/, `${path} still names the erased member`);
    }
    assert.equal(
      queryOne<{ name: string }>(db, `SELECT name FROM budgets WHERE member_id = ?`, RAVI)!.name,
      FORMER_MEMBER_NAME,
    );
    assert.deepEqual([...ravi.failures, ...priya.failures], []);
  } finally {
    await ravi.close();
    await priya.close();
  }
});
