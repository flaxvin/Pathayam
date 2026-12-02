/**
 * td-2026-12-01 UI-1 · Sending "Build my starting budget" a second time — Back
 * from "Add an account" and press it again, or "Start blank" first and then
 * the template — made every group and envelope again: two Fixed groups, two
 * Rent, two Diwali, each with its own target, and "underfunded across 40
 * categories" on the budget. A second run fills in only what is missing.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "../web/harness.test-data.ts";
import { applyStartingTemplate, startBlank } from "./starting-budget.ts";
import { queryAll } from "../db/db.ts";
import { rupees } from "../core/money.ts";

function names(db: ReturnType<typeof freshDb>): string[] {
  return queryAll<{ name: string }>(
    db, `SELECT name FROM categories WHERE deleted_at IS NULL ORDER BY name`,
  ).map((c) => c.name);
}

function groups(db: ReturnType<typeof freshDb>): string[] {
  return queryAll<{ name: string }>(
    db, `SELECT name FROM category_groups WHERE kind = 'normal' ORDER BY name`,
  ).map((g) => g.name);
}

describe("td-UI-1 · the starting template applied twice", () => {
  test("the same answers twice make each envelope once", () => {
    const db = freshDb();
    seedMember(db, "m-meera", "Meera");
    const actor = { memberId: "m-meera", source: "ui" as const };
    const first = applyStartingTemplate(db, actor, { monthlyIncome: rupees(140_000) });
    const before = names(db);
    const second = applyStartingTemplate(db, actor, { monthlyIncome: rupees(140_000) });

    assert.ok(first.categories > 20);
    assert.equal(second.categories, 0);
    assert.equal(second.groups, 0);
    assert.deepEqual(names(db), before);
    assert.equal(new Set(names(db)).size, names(db).length, "no envelope name twice");
    assert.equal(new Set(groups(db)).size, groups(db).length, "no group twice");
    const targets = queryAll<{ n: number }>(db, `SELECT COUNT(*) AS n FROM targets`)[0]!.n;
    assert.equal(targets, queryAll<{ n: number }>(
      db, `SELECT COUNT(DISTINCT category_id) AS n FROM targets`,
    )[0]!.n);
  });

  test("a second run with a box now ticked adds just that envelope, into the existing group", () => {
    const db = freshDb();
    seedMember(db, "m-meera", "Meera");
    const actor = { memberId: "m-meera", source: "ui" as const };
    applyStartingTemplate(db, actor, { monthlyIncome: rupees(140_000), hasSchoolFees: false });
    assert.ok(!names(db).includes("School fees"));
    const second = applyStartingTemplate(db, actor, { monthlyIncome: rupees(140_000), hasSchoolFees: true });
    assert.equal(second.categories, 1);
    assert.equal(second.groups, 0);
    assert.equal(names(db).filter((n) => n === "School fees").length, 1);
    assert.equal(names(db).filter((n) => n === "Rent").length, 1);
    assert.equal(new Set(groups(db)).size, groups(db).length, "no group twice");
  });

  test("after Start blank the template still builds everything", () => {
    const db = freshDb();
    seedMember(db, "m-meera", "Meera");
    const actor = { memberId: "m-meera", source: "ui" as const };
    startBlank(db, actor);
    const r = applyStartingTemplate(db, actor, { monthlyIncome: rupees(140_000) });
    assert.ok(r.categories > 20);
    assert.ok(names(db).includes("Rent"));
  });

  test("POST /setup twice says nothing was added the second time", async () => {
    const db = freshDb();
    seedMember(db, "m-meera", "Meera");
    const app = await startTestApp(db, { memberId: "m-meera" });
    try {
      const json = { headers: { Accept: "application/json" } };
      const one = await (await app.post("/setup", { monthly_income: "140000" }, json)).json() as { message: string };
      assert.match(one.message, /categories ready/);
      const count = names(db).length;
      const two = await (await app.post("/setup", { monthly_income: "140000" }, json)).json() as { message: string };
      assert.match(two.message, /already in place/);
      assert.equal(names(db).length, count);
    } finally {
      await app.close();
    }
  });
});

describe("td-UI-2 · a negative monthly income", () => {
  test("is refused, and nothing is built", async () => {
    const db = freshDb();
    seedMember(db, "m-meera", "Meera");
    const app = await startTestApp(db, { memberId: "m-meera" });
    try {
      const res = await app.post("/setup", { monthly_income: "-5000" }, { headers: { Accept: "application/json" } });
      assert.equal(res.status, 422);
      assert.match(await res.text(), /below zero/);
      assert.equal(names(db).length, 0);
    } finally {
      await app.close();
    }
  });
});
