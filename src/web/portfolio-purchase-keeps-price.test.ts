/**
 * td-2026-12-06b WEALTH-1 · Recording a purchase must not replace a published
 * price for its date.
 *
 * "Add a holding" seeds the price history with the price paid, so a holding
 * is never valueless before a refresh has run (R26.7). It wrote that price
 * over whatever was already stored for the trade date. With 100 shares priced
 * at the exchange's close of ₹2,450 for a day, recording 5 more bought that
 * day at ₹2,400 replaced the close: all 105 shares were then worth
 * 105 × 2,400 = ₹2,52,000 where the close makes them 105 × 2,450 =
 * ₹2,57,250, until the next refresh, and that date's history stayed wrong.
 * The price paid is now kept only for a date that has no price yet.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordPrice, latestPrice,
  listHoldings, viewHolding,
} from "../domain/assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

async function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const inst = findOrCreateInstrument(db, actor, {
    name: "Fictional Co", kind: "equity", symbol: "FICT", provider: "manual",
  }).id;
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: inst, tradeDate: "2025-06-02", price: price(2000), units: units(100),
  });
  const app = await startTestApp(db, { memberId: "m" });
  return { db, app, demat, inst, holdingId: listHoldings(db, demat)[0]!.id };
}

describe("WEALTH-1 · a purchase does not overwrite a published price", () => {
  test("the close stored for the trade date survives a purchase at another price", async () => {
    const { db, app, demat, inst, holdingId } = await setup();
    try {
      recordPrice(db, { instrumentId: inst, price: price(2450), asOf: "2026-11-27", source: "bhavcopy" });
      const r = await app.post("/portfolio/add", {
        instrument_id: inst, account_id: demat, trade_date: "2026-11-27", unit_price: "2400", units: "5",
      });
      assert.ok(r.status < 400, `the purchase was refused: ${r.status}`);
      const quote = latestPrice(db, inst, "2026-11-27")!;
      assert.equal(quote.price, price(2450));
      assert.equal(quote.source, "bhavcopy");
      // 105 shares at the close, not at the price paid for five of them.
      assert.equal(viewHolding(db, holdingId, "2026-11-27")!.marketValue, rupees(2_57_250));
    } finally {
      await app.close();
    }
  });

  test("a date with no price yet is still seeded with the price paid", async () => {
    const { db, app, demat, inst } = await setup();
    try {
      const r = await app.post("/portfolio/add", {
        instrument_id: inst, account_id: demat, trade_date: "2026-11-27", unit_price: "2400", units: "5",
      });
      assert.ok(r.status < 400, `the purchase was refused: ${r.status}`);
      const quote = latestPrice(db, inst, "2026-11-27")!;
      assert.equal(quote.asOf, "2026-11-27");
      assert.equal(quote.price, price(2400));
      assert.equal(quote.source, "purchase");
    } finally {
      await app.close();
    }
  });
});
