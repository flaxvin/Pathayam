/**
 * FIRE's history starts with the household's own spending accounts, not with
 * a row in a tracking account. A car loan sanctioned in June 2025 and added in
 * December 2026 writes its disbursement into the loan's tracking account on
 * the sanction date; that row made 17 months of "history" out of a budget a
 * few weeks old. Three months of ₹30,000 groceries were then divided by a full
 * year instead of the 93 days that exist: ₹90,000 a year instead of about
 * ₹3,53,000, and a FIRE number a quarter of the right one.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute } from "../db/db.ts";
import { nowIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { createAccount } from "./accounts.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction } from "./transactions.ts";
import { fireProjection } from "./fire.ts";

const actor: Actor = { memberId: "m", source: "ui" };

describe("FIRE history and tracking accounts", () => {
  test("an old row in a tracking account does not lengthen the history", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
      "m", "ravi@example.com", "Ravi", nowIST());
    const bank = createAccount(db, actor, {
      name: "Bank", kind: "budget", subtype: "savings", openingDate: "2026-06-01", openingBalance: rupees(5_00_000),
    }).id;
    const watched = createAccount(db, actor, {
      name: "Fictional loan account", kind: "tracking", subtype: "liability", openingDate: "2026-06-01", openingBalance: 0,
    }).id;
    createTransaction(db, actor, { accountId: watched, amount: -rupees(8_00_000), date: "2025-06-10", cleared: true });
    const group = createGroup(db, actor, "Living");
    const groceries = createCategory(db, actor, { groupId: group.id, name: "Groceries" }).id;
    for (const date of ["2026-06-15", "2026-07-15", "2026-08-15"]) {
      createTransaction(db, actor, { accountId: bank, amount: -rupees(30_000), date, categoryId: groceries, cleared: true });
    }
    const p = fireProjection(db, { asOf: "2026-09-01" });
    assert.equal(p.windowIsShort, true);
    assert.equal(p.observedDays, 93);
    assert.equal(p.annualExpenses, Math.round((rupees(90_000) / 93) * 365));
    db.close();
  });

  test("nor does a row dated before its own account's opening date", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
      "m", "ravi@example.com", "Ravi", nowIST());
    const bank = createAccount(db, actor, {
      name: "Bank", kind: "budget", subtype: "savings", openingDate: "2026-06-01", openingBalance: rupees(5_00_000),
    }).id;
    // A share bought in 2024, recorded late as paid from the bank.
    createTransaction(db, actor, { accountId: bank, amount: -rupees(75_020), date: "2024-11-10", cleared: true });
    const group = createGroup(db, actor, "Living");
    const groceries = createCategory(db, actor, { groupId: group.id, name: "Groceries" }).id;
    for (const date of ["2026-06-15", "2026-07-15", "2026-08-15"]) {
      createTransaction(db, actor, { accountId: bank, amount: -rupees(30_000), date, categoryId: groceries, cleared: true });
    }
    const p = fireProjection(db, { asOf: "2026-09-01" });
    assert.equal(p.windowIsShort, true, "three months of history, not a year and ten months");
    assert.equal(p.observedDays, 93);
    assert.equal(p.annualExpenses, Math.round((rupees(90_000) / 93) * 365), "not ₹90,000 a year");
    db.close();
  });
});
