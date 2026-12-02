/**
 * A savings or current account kept as a tracking account ("one you only keep
 * an eye on", the accounts form offers both) is worth its balance, like any
 * other plain tracking account. It was left out of every list that values
 * plain tracking accounts, so ₹2,40,000 in a watched savings account added
 * nothing to net worth or the allocation, and the account could be closed
 * with the money still in it.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { closeAccount, createAccount } from "./accounts.ts";
import { assetAllocation, netWorthStatement } from "./networth.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "f@e.com", "Ravi", nowIST());
  return db;
}

describe("tracking savings and current accounts", () => {
  test("count in net worth by their balance", () => {
    const db = setup();
    createAccount(db, actor, { name: "Amma's SB", kind: "tracking", subtype: "savings", openingBalance: rupees(240_000), openingDate: "2026-08-01" });
    createAccount(db, actor, { name: "Shop current", kind: "tracking", subtype: "current", openingBalance: -rupees(5_000), openingDate: "2026-08-01" });
    const nw = netWorthStatement(db, "2026-08-28");
    assert.equal(nw.totalAssets, rupees(240_000));
    assert.equal(nw.totalLiabilities, rupees(5_000));
    const labels = nw.assetGroups.flatMap((g) => g.lines).map((l) => l.label);
    assert.ok(labels.includes("Amma's SB"));
    db.close();
  });

  test("count in the asset allocation as cash", () => {
    const db = setup();
    createAccount(db, actor, { name: "Amma's SB", kind: "tracking", subtype: "savings", openingBalance: rupees(240_000), openingDate: "2026-08-01" });
    const alloc = assetAllocation(db, "2026-08-28");
    const cash = alloc.byClass.find((s) => s.key === "cash");
    assert.equal(cash?.value, rupees(240_000));
    db.close();
  });

  test("close only at nil, like every account that is worth its balance", () => {
    const db = setup();
    const a = createAccount(db, actor, { name: "Amma's SB", kind: "tracking", subtype: "savings", openingBalance: rupees(240_000), openingDate: "2026-08-01" });
    assert.throws(() => closeAccount(db, actor, a.id));
    db.close();
  });
});
