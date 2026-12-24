/**
 * WEALTH-73 (23-12-2026) · Rolling a goal into a new one refuses a date it
 * cannot read, as adding and editing a goal do. It was saved as "no date".
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createGoal, listGoals } from "../domain/goals.ts";
import { startTestApp, seedMember, freshDb } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

test("an unreadable date on the goal it rolls into is refused, and nothing is completed", async () => {
  const db = freshDb();
  seedMember(db);
  const goal = createGoal(db, actor, { name: "Trip", targetAmount: rupees(50_000) });
  const app = await startTestApp(db);
  try {
    const r = await app.post(`/goals/${goal.id}/complete`, {
      resolution: "roll", name: "Next trip", target_amount: "80000", target_date: "31-31-2027",
    });
    assert.equal(r.status, 400);
    assert.match(await r.text(), /isn(?:'|&#39;|’)t a date I can read/);
    const open = listGoals(db);
    assert.deepEqual(open.map((g) => g.name), ["Trip"], "the goal is still open and no dateless goal was made");

    const ok = await app.post(`/goals/${goal.id}/complete`, {
      resolution: "roll", name: "Next trip", target_amount: "80000", target_date: "31-12-2027",
    });
    assert.equal(ok.status, 303);
    assert.deepEqual(listGoals(db).map((g) => [g.name, g.target_date]), [["Next trip", "2027-12-31"]]);
  } finally { await app.close(); }
});
