/**
 * DEMO-2 · A savings account watched here in another currency.
 *
 * A tracking account keeps its ledger in its own currency (FW1), so S$42,000
 * in a Singapore savings account is 42,000 dollars in `working`. Net worth
 * added that figure to the rupee total as typed, ₹42,000, and FIRE left a
 * watched savings or current account out altogether: it was in neither the
 * counted, the locked nor the excluded list. (td 03-12 decision 10: the demo's
 * DBS savings account was a "retirement balance" only so it would count.)
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "./accounts.ts";
import { recordFxRate } from "./assets.ts";
import { netWorthStatement } from "./networth.ts";
import { fireProjection } from "./fire.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "f@e.com", "Priya", nowIST());
  const sgd = createAccount(db, actor, {
    name: "Singapore savings", kind: "tracking", subtype: "savings", currency: "SGD",
    openingBalance: rupees(42_000), openingDate: "2026-08-01",
  }).id;
  recordFxRate(db, { base: "SGD", quote: "INR", rate: 70, asOf: "2026-08-01", source: "test" });
  return { db, sgd };
}

describe("a watched savings account in another currency", () => {
  test("net worth carries it at the rate, not as rupees", () => {
    const { db, sgd } = setup();
    const line = netWorthStatement(db, "2026-08-28").assetGroups.flatMap((g) => g.lines)
      .find((l) => l.accountId === sgd);
    assert.equal(line?.value, rupees(29_40_000), "S$42,000 at 70 is ₹29,40,000");
    db.close();
  });

  test("FIRE counts it as available now, at the rate", () => {
    const { db, sgd } = setup();
    const fire = fireProjection(db, { asOf: "2026-08-28" });
    const line = fire.drawableLines.find((l) => l.accountId === sgd);
    assert.equal(line?.value, rupees(29_40_000));
    assert.ok(!fire.lockedLines.some((l) => l.accountId === sgd));
    db.close();
  });

  test("a rupee one counts in FIRE too", () => {
    const db = openDatabase({ path: ":memory:", verbose: false });
    ensureHousehold(db);
    execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`, "m", "f@e.com", "P", nowIST());
    const id = createAccount(db, actor, {
      name: "Amma's SB", kind: "tracking", subtype: "savings",
      openingBalance: rupees(2_40_000), openingDate: "2026-08-01",
    }).id;
    const fire = fireProjection(db, { asOf: "2026-08-28" });
    assert.equal(fire.drawableLines.find((l) => l.accountId === id)?.value, rupees(2_40_000));
    db.close();
  });
});
