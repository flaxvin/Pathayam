/**
 * FORECAST-1 · The `forecast` AI tool: the Forecast screen's figures, read-only,
 * as the connected member sees them, and masked like every other tool.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { rupees, type Paise } from "../core/money.ts";
import { todayIST, addDays } from "../core/dates.ts";
import { Refusal } from "../core/refusal.ts";
import { freshHousehold, RAVI, PRIYA } from "../engine/identity.test-data.ts";
import { createAccount } from "../domain/accounts.ts";
import { ensurePersonalBudget } from "../domain/budgets.ts";
import { createGroup, createCategory } from "../domain/budget.ts";
import { createSchedule } from "../domain/schedules.ts";
import { createScenario, addScenarioChange, listScenarios } from "../domain/forecast.ts";
import { aiForecast } from "./analysis.ts";
import { addMonthsToDate } from "../deposits/accrual.ts";
import { redactValue } from "./redact.ts";
import { buildTools } from "./tools.ts";

const ravi: Actor = { memberId: RAVI, source: "ui" };
const priya: Actor = { memberId: PRIYA, source: "ui" };

function household() {
  const db = freshHousehold();
  const today = todayIST();
  const joint = createAccount(db, ravi, {
    name: "Joint A/c 123456789012", kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(20_000),
  }).id;
  createAccount(db, ravi, {
    name: "Ravi's hidden savings", kind: "budget", subtype: "savings", openingDate: today, openingBalance: rupees(9_000),
    holderMemberId: RAVI, visibility: "private", budgetId: ensurePersonalBudget(db, RAVI, "Ravi").id,
  });
  const g = createGroup(db, ravi, "Home");
  const cat = createCategory(db, ravi, { groupId: g.id, name: "Rent" }).id;
  createSchedule(db, ravi, {
    name: "Rent", accountId: joint, categoryId: cat, amount: -rupees(15_000) as Paise,
    recurrence: "monthly", nextDue: addDays(today, 3),
  });
  return { db, today, joint };
}

describe("FORECAST-1 · the forecast tool", () => {
  test("gives each account's lowest point and the day it goes below zero", () => {
    const { db, today, joint } = household();
    const out = aiForecast(db, PRIYA, { months: 3 }) as Extract<ReturnType<typeof aiForecast>, { budgets: unknown }>;
    const acc = out.budgets[0]!.accounts.find((a) => "account_id" in a && a.account_id === joint)!;
    assert.equal(acc.today, 20_000);
    // 20,000 less 15,000 on the 3rd day, and again a month later.
    assert.equal(acc.below_zero_from, addMonthsToDate(addDays(today, 3), 1));
    assert.ok(acc.lowest! < 0);
    assert.ok(!JSON.stringify(out).includes("hidden savings"), "Ravi's private account stays his");
  });

  test("compares a saved what-if, and never another member's private one", () => {
    const { db, today, joint } = household();
    const mine = createScenario(db, priya, { name: "Bonus" });
    addScenarioChange(db, priya, mine.id, {
      kind: "one-off", label: "Bonus", amount: rupees(50_000), direction: "in", date: addDays(today, 1), accountId: joint,
    });
    const out = aiForecast(db, PRIYA, { months: 3, scenario_id: mine.id }) as { budgets: { with_scenario?: { change_at_end: { end_change: number }[] } }[] };
    assert.equal(out.budgets[0]!.with_scenario!.change_at_end.at(-1)!.end_change, 50_000);

    const his = createScenario(db, ravi, { name: "Ravi's plan" });
    assert.throws(() => aiForecast(db, PRIYA, { scenario_id: his.id }), Refusal);
    assert.ok(!JSON.stringify(aiForecast(db, PRIYA, {})).includes("Ravi's plan"));
    assert.equal(listScenarios(db, RAVI).length, 1, "reading saves nothing");
  });

  test("is masked like the other tools, offered with schedules, and read-only", () => {
    const { db } = household();
    const masked = JSON.stringify(redactValue(aiForecast(db, PRIYA, {})));
    assert.ok(!masked.includes("123456789012"));
    assert.ok(masked.includes("9012"));
    const tool = buildTools(db, PRIYA, {}).find((t) => t.name === "forecast")!;
    assert.ok(tool, "offered");
    assert.ok(!buildTools(db, PRIYA, { features: { schedules: false } as never }).some((t) => t.name === "forecast"));
  });
});
