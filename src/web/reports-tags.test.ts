/**
 * REPORTS-5 · /query?group_by=tag groups by tag. `groupTotals` had no tag
 * branch, so the value fell through to month under the heading "By tag"; a
 * value the screen does not know now groups by category, the default.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import { groupTotals, queryTransactions, tagsByTransaction } from "../domain/reports.ts";
import { startTestApp } from "./harness.test-data.ts";
import { seeded } from "./reports-tags.test-data.ts";

test("REPORTS-5 · rows group under each tag, and under No tag", () => {
  const { db, from, to } = seeded();
  const rows = queryTransactions(db, { from, to, direction: "out", viewerMemberId: "m" });
  const groups = groupTotals(rows, "tag", tagsByTransaction(db, rows));
  assert.deepEqual(groups.map((g) => [g.label, g.total, g.count]), [
    ["Goa", -rupees(5_500), 2], ["Gifts", -rupees(1_500), 1], ["No tag", -rupees(700), 1],
  ]);
  db.close();
});

test("REPORTS-5 · /query?group_by=tag says By tag over tags; an unknown value is By category", async () => {
  const { db } = seeded();
  const app = await startTestApp(db, { memberId: "m" });
  try {
    const page = await (await app.get("/query?period=this-month&group_by=tag")).text();
    const section = page.slice(page.indexOf("<h2>By tag</h2>"), page.indexOf("<h2>Transactions</h2>"));
    assert.ok(section.length > 0, "no By tag section");
    assert.match(section, /<span>Goa<\/span>/);
    assert.match(section, /<span>No tag<\/span>/);
    assert.doesNotMatch(section, /<span>\d{4}-\d{2}<\/span>/, "group_by=tag is still months");
    assert.match(page, /<option value="tag" selected>/);

    const odd = await (await app.get("/query?period=this-month&group_by=nonsense")).text();
    assert.match(odd, /<h2>By category<\/h2>/);
    assert.doesNotMatch(odd, /By nonsense/);
  } finally {
    await app.close();
  }
});
