/**
 * FORECAST-1 · The forecast screen and its what-ifs, through the routes.
 *
 * Priya is signed in. Ravi has a private account in his own budget and a
 * private what-if; neither reaches her page. A what-if she makes is laid over
 * her forecast, compared with it, and never posts a transaction.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp, type TestApp } from "./harness.test-data.ts";
import type { Actor } from "../core/events.ts";
import type { DB } from "../db/db.ts";
import { queryValue } from "../db/db.ts";
import { rupees, type Paise } from "../core/money.ts";
import { addDays, todayIST } from "../core/dates.ts";
import { createAccount } from "../domain/accounts.ts";
import { ensurePersonalBudget } from "../domain/budgets.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { createSchedule } from "../domain/schedules.ts";
import { createScenario, listScenarios } from "../domain/forecast.ts";
import { pathAvailable, ALL_FEATURES_ON } from "../features.ts";

const RAVI = "m-ravi";
const PRIYA = "m-priya";
const ravi: Actor = { memberId: RAVI, source: "ui" };
const SECRET = "Basilisk Private Savings";

describe("FORECAST-1 · the forecast page", () => {
  let app: TestApp;
  let db: DB;
  let rent: string;

  before(async () => {
    db = freshDb();
    seedMember(db, RAVI, "Ravi");
    seedMember(db, PRIYA, "Priya");
    const today = todayIST();
    createAccount(db, ravi, {
      name: "Joint savings", kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(20_000),
    });
    createAccount(db, ravi, {
      name: SECRET, kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(9_000),
      holderMemberId: RAVI, visibility: "private", budgetId: ensurePersonalBudget(db, RAVI, "Ravi").id,
    });
    const g = createGroup(db, ravi, "Home");
    const cat = createCategory(db, ravi, { groupId: g.id, name: "Rent" }).id;
    rent = createSchedule(db, ravi, {
      name: "Rent", categoryId: cat, amount: -rupees(15_000) as Paise, recurrence: "monthly", nextDue: addDays(today, 3),
    }).id;
    createScenario(db, ravi, { name: "Ravi's secret plan" });
    app = await startTestApp(db, { memberId: PRIYA });
  });
  after(async () => {
    assert.deepEqual(app.failures, [], "nothing 500ed");
    await app.close();
  });

  test("shows the lowest point and warns below zero, without anybody's private account or what-if", async () => {
    const body = await (await app.get("/forecast?months=6")).text();
    assert.ok(body.includes("Cash-flow forecast"));
    assert.ok(body.includes("Joint savings"));
    assert.ok(body.includes("goes below zero on"), "two rents take 20,000 below zero");
    assert.ok(!body.includes(SECRET));
    assert.ok(!body.includes("secret plan"));
    assert.ok(body.includes('href="/forecast"'), "in the navigation");
  });

  test("a what-if is made, changed and compared, and posts nothing", async () => {
    const before = queryValue<number>(db, `SELECT COUNT(*) FROM transactions`);
    const made = await app.post("/forecast/scenarios", { name: "Bonus in March" });
    assert.equal(made.status, 303);
    const mine = listScenarios(db, PRIYA).find((s) => s.name === "Bonus in March")!;
    assert.ok(made.headers.get("location")!.includes(`scenario=${mine.id}`));

    const add = await app.post(`/forecast/scenarios/${mine.id}/changes`, {
      kind: "one-off", label: "Bonus", amount: "50,000", direction: "in", date: addDays(todayIST(), 1),
    });
    assert.equal(add.status, 303);
    await app.post(`/forecast/scenarios/${mine.id}/changes`, { kind: "remove", item: `schedule:${rent}` });

    const body = await (await app.get(`/forecast?scenario=${mine.id}`)).text();
    assert.ok(body.includes("Lowest, what if"));
    assert.ok(body.includes("Bonus"));
    assert.ok(body.includes("stays above zero"));
    assert.equal(queryValue<number>(db, `SELECT COUNT(*) FROM transactions`), before, "nothing posted");

    const first = listScenarios(db, PRIYA).find((s) => s.id === mine.id)!.changes[0]!;
    assert.equal((await app.post(`/forecast/scenarios/${mine.id}/remove-change`, { change: first.id })).status, 303);
    assert.equal(listScenarios(db, PRIYA).find((s) => s.id === mine.id)!.changes.length, 1);

    const bad = await app.post(`/forecast/scenarios/${mine.id}/changes`, { kind: "one-off", amount: "10", date: "someday" });
    assert.ok(bad.status === 400 || bad.status === 422, String(bad.status));
  });

  test("Ravi's private what-if answers 404 to Priya", async () => {
    const his = listScenarios(db, RAVI).find((s) => s.name === "Ravi's secret plan")!;
    for (const path of [`/forecast/scenarios/${his.id}/delete`, `/forecast/scenarios/${his.id}/changes`]) {
      assert.equal((await app.post(path, { kind: "one-off", amount: "1", date: todayIST() })).status, 404, path);
    }
    assert.ok(!(await (await app.get(`/forecast?scenario=${his.id}`)).text()).includes("secret plan"));
    assert.equal(listScenarios(db, RAVI).find((s) => s.id === his.id)?.changes.length, 0);
  });

  test("the forecast goes with the schedules module", () => {
    assert.equal(pathAvailable("/forecast", { ...ALL_FEATURES_ON, schedules: false }), false);
    assert.equal(pathAvailable("/forecast", ALL_FEATURES_ON), true);
  });
});
