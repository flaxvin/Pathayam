/**
 * REPORTS-6 · "By tag" on Reports leaves out a tagged transfer: money moved to
 * a cash wallet for a trip is not what the trip cost.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import { spendByTag } from "../domain/reports.ts";
import { seeded } from "./reports-tags.test-data.ts";

test("REPORTS-6 · a tagged transfer is not that tag's spending", () => {
  const { db, from, to } = seeded();
  assert.deepEqual(spendByTag(db, from, to, "m"), [
    { tag: "Goa", spent: rupees(5_500), budget: null },
    { tag: "Gifts", spent: rupees(1_500), budget: null },
  ]);
  db.close();
});
