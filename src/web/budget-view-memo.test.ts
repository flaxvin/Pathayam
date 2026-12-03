/**
 * td-12-01 P-A · The nav badge reuses the page's budget view.
 *
 * Every authenticated page counts what needs review for the sidebar badge, and
 * that count takes the month's budget view. A page that had just built the
 * same view for itself built it again for the badge: on a 55,000-transaction
 * household that was most of a 150 ms floor under every page.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, type DB } from "../db/db.ts";
import { simulateHousehold } from "../sim/scenario.ts";
import { listMembers } from "../auth/sessions.ts";
import { startTestApp, type TestApp } from "./harness.test-data.ts";
import { buildBudgetView } from "./viewmodel.ts";
import { withRequestMemo } from "../core/request-memo.ts";
import { listCategories, setAssigned } from "../domain/budget.ts";
import { monthOf, todayIST } from "../core/dates.ts";
import type { Paise } from "../core/money.ts";

/** How many times the engine's input was loaded while `fn` ran. */
async function folds(db: DB, fn: () => Promise<unknown> | unknown): Promise<number> {
  const original = db.prepare;
  let n = 0;
  db.prepare = function (this: DB, sql: string) {
    if (/s\.month AS month, s\.category_id AS category_id/.test(sql)) n++;
    return original.call(this, sql);
  } as typeof db.prepare;
  try {
    await fn();
  } finally {
    db.prepare = original;
  }
  return n;
}

describe("the budget view is built once per request", () => {
  let db: DB;
  let app: TestApp;
  let member: string;
  before(async () => {
    db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    simulateHousehold(db);
    member = listMembers(db)[0]!.id;
    app = await startTestApp(db, { memberId: member });
  });
  after(() => app.close());

  test("Add builds the current month's view once, for itself and the badge", async () => {
    const n = await folds(db, async () => {
      const res = await app.get("/add");
      assert.equal(res.status, 200);
      await res.text();
    });
    assert.equal(n, 1, `the engine input was loaded ${n} times for one page`);
    assert.deepEqual(app.failures, []);
  });

  test("a write between two asks gives the second ask the new figures", () => {
    const actor = { memberId: member, source: "system" } as const;
    const month = monthOf(todayIST());
    withRequestMemo(() => {
      const first = buildBudgetView(db, undefined, undefined, member);
      const envelope = listCategories(db, { viewerMemberId: member }).find((c) => !c.payment_account_id)!;
      const was = first.categories.get(envelope.id)!.state.assigned;
      assert.equal(buildBudgetView(db, month, undefined, member), first, "same request, same arguments: the same view");
      setAssigned(db, actor as never, month, envelope.id, (was + 12_345) as Paise);
      const second = buildBudgetView(db, undefined, undefined, member);
      assert.notEqual(second, first);
      assert.equal(second.categories.get(envelope.id)!.state.assigned, was + 12_345);
    });
  });

  test("outside a request nothing is kept", () => {
    assert.notEqual(buildBudgetView(db, undefined, undefined, member), buildBudgetView(db, undefined, undefined, member));
  });
});
