/**
 * FLOW-2 · The sale preview says why it shows nothing.
 *
 * Asking to sell more units than are held, or typing units or a price that do
 * not read, showed the bare form again with no reason given. A browser walk of
 * the Sell screen met it at the first try: 5,000 units of a 1,000-unit holding.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase, listHoldings } from "../domain/assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

describe("FLOW-2 · the sale preview's refusals", () => {
  test("too many units, unreadable units and an unreadable price each say so", async () => {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
    const inst = findOrCreateInstrument(db, actor, { name: "Fictional Infra Ltd", kind: "equity", provider: "manual" });
    recordPurchase(db, actor, {
      accountId: demat, instrumentId: inst.id, tradeDate: "2026-01-01", price: price(100), units: units(1000),
    });
    const h = listHoldings(db, demat)[0]!;
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const tooMany = await (await app.get(`/portfolio/${h.id}/sell?units=5000&price=120`)).text();
      assert.match(tooMany, /You hold 1000\.000 units, so 5000\.000 cannot be sold\./);
      assert.match(tooMany, /value="5000"/, "what was typed stays in the box");

      const badUnits = await (await app.get(`/portfolio/${h.id}/sell?units=lots&price=120`)).text();
      assert.match(badUnits, /isn&#39;t a number of units I can read|isn't a number of units I can read/);

      const badPrice = await (await app.get(`/portfolio/${h.id}/sell?units=10&price=abc`)).text();
      assert.match(badPrice, /isn&#39;t a price I can read|isn't a price I can read/);

      const fine = await (await app.get(`/portfolio/${h.id}/sell?units=400&price=120`)).text();
      assert.match(fine, /What this sells/);
      assert.doesNotMatch(fine, /cannot be sold/);
    } finally { await app.close(); }
  });
});
