/**
 * td-12-01 nit · Categories held a select of every other envelope on every row:
 * N² options, 2 MB of HTML at 158 envelopes. Each row now links to one merge
 * page with the one list, and the merge itself is unchanged.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { createGroup, createCategory, listCategories } from "../domain/budget.ts";

test("Categories grows by the row, not by the square, and merging still works", async () => {
  const db = freshDb();
  const member = seedMember(db, "m-ravi", "Ravi");
  const actor = { memberId: member, source: "ui" as const };
  const group = createGroup(db, actor, "Spending");
  const ids: string[] = [];
  for (let i = 0; i < 60; i++) ids.push(createCategory(db, actor, { groupId: group.id, name: `Envelope ${i}` }).id);
  const app = await startTestApp(db, { memberId: member });
  try {
    const page = await (await app.get("/categories")).text();
    const options = (page.match(/<option\b/g) ?? []).length;
    // Before: 60 rows × 59 targets. Now a handful of fixed selects per row.
    assert.ok(options < 60 * 5, `${options} options for 60 envelopes`);
    assert.match(page, new RegExp(`href="/categories/${ids[0]}/merge"`));

    const merge = await app.get(`/categories/${ids[0]}/merge`);
    assert.equal(merge.status, 200);
    const form = await merge.text();
    assert.equal((form.match(/<option value="[^"]+">/g) ?? []).length, 59, "every other envelope, once");
    assert.doesNotMatch(form, new RegExp(`<option value="${ids[0]}"`), "not itself");

    const done = await app.post(`/categories/${ids[0]}/merge`, { winner_id: ids[1]! });
    assert.equal(done.status, 303);
    assert.ok(!listCategories(db, { viewerMemberId: member }).some((c) => c.id === ids[0]));
    assert.equal((await app.get(`/categories/${ids[0]}/merge`)).status, 404, "a merged envelope has no merge page");
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
    db.close();
  }
});
