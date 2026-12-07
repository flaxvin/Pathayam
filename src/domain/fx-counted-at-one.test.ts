/**
 * ENGINE-P3 (td 06-12) · A foreign account with no stored rate is counted one
 * for one (the owner, 06-12: keep counting it, but say so wherever it happens).
 * FIRE converted a watched USD account at 1 without a word: $2,000 read as
 * ₹2,000. Net worth already said so for a balance; a hand valuation in another
 * currency with no rate was counted at 1 with only a "stale" mark.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { rupees } from "../core/money.ts";
import { createAccount } from "./accounts.ts";
import { createAssetAccount, recordFxRate } from "./assets.ts";
import { netWorthStatement } from "./networth.ts";
import { fireProjection } from "./fire.ts";
import { renderFire } from "../web/pages/fire.ts";
import { createGroup, createCategory } from "./budget.ts";
import { createTransaction } from "./transactions.ts";

const actor: Actor = { memberId: "m", source: "ui" };
const ASOF = "2026-11-30";

function setup() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "f@e.com", "Priya", nowIST());
  const usd = createAccount(db, actor, {
    name: "Chase savings", kind: "tracking", subtype: "savings", currency: "USD",
    openingBalance: rupees(2_000), openingDate: "2026-08-01",
  }).id;
  const house = createAssetAccount(db, actor, {
    name: "Dubai brokerage", subtype: "investment", currency: "AED", openingValue: rupees(1_00_000), asOf: "2026-08-01",
  }).id;
  return { db, usd, house };
}

describe("ENGINE-P3 · counted at 1, and said so", () => {
  test("FIRE still counts a USD account with no rate at 1, and names it", () => {
    const { db, usd, house } = setup();
    const p = fireProjection(db, { asOf: ASOF });
    const line = p.drawableLines.find((l) => l.accountId === usd)!;
    assert.equal(line.value, rupees(2_000), "kept at 1:1, as decided");
    assert.equal(line.countedAtOne, "USD");
    assert.equal(p.drawableLines.find((l) => l.accountId === house)?.countedAtOne, "AED");
    assert.deepEqual(p.countedAtOne, ["AED", "USD"]);
  });

  test("with a rate stored, nothing is flagged", () => {
    const { db, usd } = setup();
    recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2026-08-01", source: "test" });
    const p = fireProjection(db, { asOf: ASOF });
    assert.equal(p.drawableLines.find((l) => l.accountId === usd)?.value, rupees(1_70_000));
    assert.equal(p.drawableLines.find((l) => l.accountId === usd)?.countedAtOne, undefined);
    assert.ok(!p.countedAtOne.includes("USD"));
  });

  test("the FIRE page says it in words", () => {
    const { db } = setup();
    const bank = createAccount(db, actor, {
      name: "Bank", kind: "budget", subtype: "savings", openingDate: "2025-09-01", openingBalance: rupees(5_00_000),
    }).id;
    const food = createCategory(db, actor, { groupId: createGroup(db, actor, "Living").id, name: "Food" }).id;
    createTransaction(db, actor, { accountId: bank, amount: -rupees(30_000), date: "2026-06-05", categoryId: food });
    const out = String(renderFire({ projection: fireProjection(db, { asOf: ASOF }) })).replace(/\s+/g, " ");
    assert.match(out, /no USD rate stored · counted 1:1/);
    assert.match(out, /No rate is stored for AED or USD, so those balances are counted one for one/);
  });

  test("net worth names a hand valuation counted at 1, as it does a balance", () => {
    const { db } = setup();
    const s = netWorthStatement(db, ASOF);
    const aed = s.fxRates?.find((n) => n.currency === "AED");
    assert.ok(aed, "AED is named");
    assert.equal(aed!.missing, true);
    assert.ok(!aed!.atBook);
    assert.ok(s.fxRates?.find((n) => n.currency === "USD")?.missing);
  });
});
