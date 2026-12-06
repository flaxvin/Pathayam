/**
 * WEBUX-4 · The demo has nothing in it dated after the day it was made.
 *
 * The public demo is re-seeded every Wednesday at 04:00 IST. The quarterly bank
 * statement was the one block of the scenario without the "has this day
 * happened yet" guard, and the current month is always a statement month — so
 * seeded on 07-10-2026 the HDFC register carried cleared rows on 12-10, 17-10
 * and 21-10, and this month's Activity counted spending still to come.
 *
 * The clock is frozen at a morning early in a statement month, the case that
 * failed.
 */

import { test, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, queryAll } from "../db/db.ts";
import { todayIST } from "../core/dates.ts";
import { simulateHousehold } from "./scenario.ts";
import { cardFunding, computeBudget } from "../engine/engine.ts";
import { creditOutstanding, loadEngineInput } from "../engine/repository.ts";
import { householdBudgetId } from "../domain/budgets.ts";
import { netWorthStatement } from "../domain/networth.ts";

describe("WEBUX-4 · a demo seeded early in the month", () => {
  test("files nothing on a day that has not happened yet", () => {
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T04:00:00+05:30") });
    try {
      const db = openDatabase({ path: ":memory:", verbose: false });
      ensureHousehold(db);
      // The full run: its last month, index 35, is a statement month and a
      // net-worth snapshot month.
      simulateHousehold(db);
      const today = todayIST();
      assert.equal(today, "2026-12-04");
      const ahead = queryAll<{ date: string; amount: number }>(
        db,
        `SELECT date, amount FROM transactions WHERE deleted_at IS NULL AND date > ? ORDER BY date`,
        today,
      );
      assert.deepEqual(ahead, [], "the demo has transactions dated after the day it was seeded");
      // td 03-12 · Nor anything else dated: a net-worth snapshot on the 28th
      // was written by a demo seeded on the 4th.
      for (const [table, column] of [
        ["net_worth_snapshots", "as_of"], ["prices", "as_of"], ["fx_rates", "as_of"],
        ["asset_valuations", "as_of"], ["lots", "trade_date"], ["loan_payments", "date"],
        ["card_statements", "statement_date"], ["nps_scheme_balances", "as_of"],
      ] as const) {
        const later = queryAll<{ d: string }>(db, `SELECT ${column} AS d FROM ${table} WHERE ${column} > ?`, today);
        assert.deepEqual(later, [], `${table} has rows dated after the day the demo was seeded`);
      }
      // REPORTS-2 · The newest snapshot is taken after everything is seeded,
      // so "Over time" ends on the figure the headline shows for that date.
      const last = queryAll<{ as_of: string; net_worth: number }>(
        db, `SELECT as_of, net_worth FROM net_worth_snapshots ORDER BY as_of DESC LIMIT 1`,
      )[0]!;
      assert.equal(last.as_of, today);
      assert.equal(
        last.net_worth,
        netWorthStatement(db, last.as_of, "INR", { viewerMemberId: null }).netWorth,
        "the newest net-worth snapshot was written before the rest of the demo's data",
      );
      // td 03-12 UI-11 · Seeded on the 4th, the month is already funded and
      // its rates are this week's, not "Not funded" everywhere and every
      // currency stale from the 7th of last month.
      const month = today.slice(0, 7);
      const state = computeBudget(loadEngineInput(db, { through: month, budgetId: householdBudgetId(db) })).get(month)!;
      assert.ok(state.readyToAssign >= 0, "the household starts the month with Ready to Assign below zero");
      const rent = queryAll<{ id: string }>(db, `SELECT id FROM categories WHERE name = 'Rent' AND budget_id = ?`, householdBudgetId(db))[0]!;
      assert.ok((state.categories.get(rent.id)?.assigned ?? 0) > 0, "the rent is not funded this month");
      const stale = queryAll<{ base: string; d: string }>(
        db, `SELECT base, MAX(as_of) AS d FROM fx_rates GROUP BY base HAVING MAX(as_of) < date(?, '-5 days')`, today,
      );
      assert.deepEqual(stale, [], "a currency's newest rate is stale on the day the demo is made");
      // td 04-12 · Nor does the Overview open on "Swiggy HDFC has ₹6,200 of
      // its balance unfunded": the balance the card was added with is funded too.
      const outstanding = creditOutstanding(db);
      const cards = queryAll<{ id: string; name: string; payment_account_id: string }>(
        db, `SELECT id, name, payment_account_id FROM categories WHERE payment_account_id IS NOT NULL AND budget_id = ?`, householdBudgetId(db),
      );
      const unfunded = cards
        .map((c) => ({
          name: c.name,
          amount: cardFunding(
            c.payment_account_id,
            outstanding.get(c.payment_account_id) ?? 0,
            state.categories.get(c.id)?.balance ?? 0,
            state.unfundedByAccount[c.payment_account_id] ?? 0,
          ).unfunded,
        }))
        .filter((c) => c.amount > 0);
      assert.deepEqual(unfunded, [], "a card opens the demo with part of its balance unfunded");
      db.close();
    } finally {
      mock.timers.reset();
    }
  });
});
