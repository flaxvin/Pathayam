/**
 * W23-6 · The exchange rate typed on a foreign purchase or sale is kept as
 * that day's rate when none is stored near it.
 *
 * 10 shares at $100 bought at a typed ₹83 cost ₹83,000, and with no USD rate
 * stored the holding read ₹1,000 (counted 1:1) until a rate was fetched.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryAll } from "../db/db.ts";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, recordPrice, recordFxRate,
  recordFetchedFxRate, listHoldings, viewHolding,
} from "./assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Broker", subtype: "investment" }).id;
  const inst = findOrCreateInstrument(db, actor, {
    name: "Fictional Inc", kind: "equity", symbol: "FIC", currency: "USD", provider: "manual",
  }).id;
  return { db, demat, inst };
}
const rates = (db: ReturnType<typeof freshDb>) =>
  queryAll<{ as_of: string; rate: number; source: string }>(
    db, `SELECT as_of, rate, source FROM fx_rates WHERE base = 'USD' AND quote = 'INR' ORDER BY as_of`,
  ).map((r) => [r.as_of, r.rate, r.source]);
const buy = (db: ReturnType<typeof freshDb>, demat: string, inst: string, fxRate: number | null, tradeDate = "2025-06-02") =>
  recordPurchase(db, actor, { accountId: demat, instrumentId: inst, tradeDate, price: price(100), units: units(10), fxRate });

describe("W23-6 · the rate typed on a foreign trade", () => {
  test("is stored for the trade date when no rate is stored, so the holding is not counted 1:1", () => {
    const { db, demat, inst } = setup();
    buy(db, demat, inst, 83);
    assert.deepEqual(rates(db), [["2025-06-02", 83, "trade"]]);
    recordPrice(db, { instrumentId: inst, price: price(100), asOf: "2025-06-02", source: "purchase" });
    const view = viewHolding(db, listHoldings(db, demat)[0]!.id, "2025-06-03")!;
    assert.equal(view.marketValue, rupees(83_000), "not ₹1,000");
  });

  test("is not stored when a rate is stored within a few days either side, and never replaces one", () => {
    const { db, demat, inst } = setup();
    recordFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2025-06-04", source: "ecb" });
    buy(db, demat, inst, 83);
    assert.deepEqual(rates(db), [["2025-06-04", 85, "ecb"]]);
    recordFxRate(db, { base: "USD", quote: "INR", rate: 84, asOf: "2025-07-01", source: "ecb" });
    buy(db, demat, inst, 83.5, "2025-07-01");
    assert.equal(rates(db).length, 2);
  });

  test("a far-off rate is stored beside an old one; a slipped digit is not", () => {
    const { db, demat, inst } = setup();
    recordFxRate(db, { base: "USD", quote: "INR", rate: 80, asOf: "2024-01-01", source: "ecb" });
    buy(db, demat, inst, 8.3);
    assert.equal(rates(db).length, 1, "8.3 against a stored 80 is a typo");
    buy(db, demat, inst, 83, "2025-06-03");
    assert.deepEqual(rates(db)[1], ["2025-06-03", 83, "trade"]);
  });

  test("a sale's typed rate is kept the same way; a blank rate stores nothing", () => {
    const { db, demat, inst } = setup();
    buy(db, demat, inst, 83);
    const holdingId = listHoldings(db, demat)[0]!.id;
    recordSale(db, actor, { holdingId, units: units(4), price: price(150), date: "2025-09-01", fxRate: 86 });
    assert.deepEqual(rates(db).map((r) => r[0]), ["2025-06-02", "2025-09-01"]);
    recordSale(db, actor, { holdingId, units: units(1), price: price(150), date: "2025-12-01" });
    assert.equal(rates(db).length, 2);
  });

  test("a typed rate does not stop the next fetched rate being stored", () => {
    const { db, demat, inst } = setup();
    buy(db, demat, inst, 60);
    assert.equal(recordFetchedFxRate(db, { base: "USD", quote: "INR", rate: 85, asOf: "2025-06-03", source: "ecb" }), null);
    assert.equal(rates(db).length, 2);
  });
});
