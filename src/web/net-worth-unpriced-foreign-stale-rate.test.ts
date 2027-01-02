/**
 * WEALTH-93 · Net worth with a foreign holding that has no price yet and an
 * old exchange rate.
 *
 * The holding is counted at what it cost in rupees, so no rate is used. The
 * old rate still marked the statement stale, and the stale note had no date
 * to print: GET /net-worth answered 500.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { units, price } from "../portfolio/holdings.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase, recordFxRate, recordPrice } from "../domain/assets.ts";
import { netWorthStatement } from "../domain/networth.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const actor = { memberId: "m", source: "ui" as const };
  const broker = createAssetAccount(db, actor, { name: "US broker", subtype: "investment" }).id;
  const stock = findOrCreateInstrument(db, actor, {
    name: "Fictional US Corp", kind: "equity", symbol: "FUSC", currency: "USD", provider: "manual",
  }).id;
  recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2024-01-01", source: "manual" });
  recordPurchase(db, actor, {
    accountId: broker, instrumentId: stock, tradeDate: "2024-01-10", price: price(100), units: units(10),
  });
  return { db, stock };
}

describe("WEALTH-93 · net worth with an unpriced foreign holding and an old rate", () => {
  test("the page opens, and the holding counts at its rupee cost without a stale note", async () => {
    const { db } = setup();
    const s = netWorthStatement(db);
    assert.equal(s.netWorth, 85_000_00, "10 shares at $100 and ₹85");
    assert.equal(s.hasStaleInputs, false, "no rate was used, so an old one does not taint the figure");
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await app.get("/net-worth");
      assert.equal(page.status, 200);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  // T31-17 · The older of the price's date and the rate's: it named 03-06-2024.
  test("with a price the old rate is used, and the figure says it is stale, naming the rate's older date", async () => {
    const { db, stock } = setup();
    recordPrice(db, { instrumentId: stock, price: price(120), asOf: "2024-06-03", source: "manual" });
    const s = netWorthStatement(db);
    assert.equal(s.netWorth, 1_02_000_00);
    assert.equal(s.hasStaleInputs, true);
    assert.equal(s.worstInputDate, "2024-01-01");
    // A statement for a past date reads the same two inputs.
    assert.equal(netWorthStatement(db, "2024-06-10").worstInputDate, "2024-01-01");
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await app.get("/net-worth");
      assert.equal(page.status, 200);
      assert.match(await page.text(), /the oldest is from\s+01-01-2024/);
    } finally {
      await app.close();
    }
  });

  test("T31-17 · with a fresh rate and an old price, the price's date is still the one named", () => {
    const { db, stock } = setup();
    recordPrice(db, { instrumentId: stock, price: price(120), asOf: "2024-06-03", source: "manual" });
    recordFxRate(db, { base: "USD", quote: "INR", rate: 86, asOf: "2024-06-09", source: "manual" });
    const s = netWorthStatement(db, "2024-06-10");
    assert.equal(s.worstInputDate, "2024-06-03");
  });
});
