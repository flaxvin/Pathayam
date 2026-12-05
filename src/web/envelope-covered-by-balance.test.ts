/**
 * UI-11 · An envelope holding more than its target asks for read "Not funded"
 * when nothing was assigned to it this month: Rent holding ₹73,000 against a
 * ₹36,300 target. It now says the balance covers it. Every figure is invented.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees, type Paise } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import { createGroup, createCategory, setAssigned, setTarget } from "../domain/budget.ts";
import { createTransaction } from "../domain/transactions.ts";
import { buildBudgetView } from "./viewmodel.ts";

const actor: Actor = { memberId: "m", source: "ui" };

test("Rent holding ₹73,000 against ₹36,300 is covered, not 'Not funded'", () => {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`, "m", "m@example.com", "Ravi", nowIST());
  const bank = createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings", openingDate: "2026-10-01", openingBalance: 0,
  }).id;
  createTransaction(db, actor, { accountId: bank, amount: rupees(2_00_000), date: "2026-10-01" });
  const g = createGroup(db, actor, "Bills");
  const rent = createCategory(db, actor, { groupId: g.id, name: "Rent" }).id;
  const water = createCategory(db, actor, { groupId: g.id, name: "Water" }).id;
  setTarget(db, actor, rent, { type: "monthly", amount: rupees(36_300) as Paise });
  setTarget(db, actor, water, { type: "monthly", amount: rupees(1_000) as Paise });
  setAssigned(db, actor, "2026-11", rent, rupees(73_000));

  const view = buildBudgetView(db, "2026-12", "budget-household");
  assert.equal(view.categories.get(rent)!.stateLabel, "Covered by its balance");
  assert.equal(view.categories.get(water)!.stateLabel, "Not funded");
});
