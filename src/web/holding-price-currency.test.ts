/**
 * UI-70 · A foreign holding's prices are written in its own currency.
 *
 * Ten shares of a US company bought at $150 (rate 83): the list on Portfolio
 * said "$150.00", but the holding's own page said "Priced at ₹150.00", its
 * lots and price history "₹150.00", and the sale preview "4.000 units from
 * ... at ₹150.00" with "₹150.00" under Bought at. The cost beside each was
 * right (₹1,24,500), so the page read as a ₹150 share that cost ₹12,450 a unit.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase, recordPrice, listHoldings } from "../domain/assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

describe("UI-70 · the sign on a unit price follows the instrument's currency", () => {
  test("a USD share reads $150.00 on its page and in the sale preview; a rupee one keeps ₹", async () => {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
    const us = findOrCreateInstrument(db, actor, { name: "Fictional US Corp", kind: "equity", currency: "USD", provider: "manual" });
    recordPurchase(db, actor, {
      accountId: demat, instrumentId: us.id, tradeDate: "2024-02-01", price: price(150), units: units(10), fxRate: 83,
    });
    recordPrice(db, { instrumentId: us.id, price: price(150), asOf: "2024-02-01", source: "purchase" });
    const inr = findOrCreateInstrument(db, actor, { name: "Fictional Infra Ltd", kind: "equity", provider: "manual" });
    recordPurchase(db, actor, {
      accountId: demat, instrumentId: inr.id, tradeDate: "2024-02-01", price: price(150), units: units(10),
    });
    recordPrice(db, { instrumentId: inr.id, price: price(150), asOf: "2024-02-01", source: "purchase" });
    const holdings = listHoldings(db, demat);
    const usHolding = holdings.find((h) => h.instrument_id === us.id)!;
    const inrHolding = holdings.find((h) => h.instrument_id === inr.id)!;

    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await (await app.get(`/portfolio/${usHolding.id}`)).text();
      assert.match(page, /Priced at \$150\.00/);
      assert.doesNotMatch(page, /₹150\.00/, "no dollar price carries the rupee sign");
      assert.match(page, /₹1,24,500/, "the cost stays in rupees");

      const sell = await (await app.get(`/portfolio/${usHolding.id}/sell?units=4&price=200&fx_rate=85`)).text();
      assert.match(sell, /4\.000 units from 2024-02-01 at \$150\.00/);
      assert.doesNotMatch(sell, /₹150\.00/);
      assert.match(sell, /₹68,000/, "proceeds in rupees: 4 x $200 x 85");

      const rupee = await (await app.get(`/portfolio/${inrHolding.id}`)).text();
      assert.match(rupee, /Priced at ₹150\.00/);
      const rupeeSell = await (await app.get(`/portfolio/${inrHolding.id}/sell?units=4&price=200`)).text();
      assert.match(rupeeSell, /at ₹150\.00/);
    } finally { await app.close(); }
  });
});
