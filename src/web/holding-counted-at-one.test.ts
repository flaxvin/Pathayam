/**
 * UI-71 · A foreign holding with no exchange rate stored says it is counted
 * one for one, on Portfolio and on its own page.
 *
 * Ten US shares bought at $150 with the rate typed on the form (83) cost
 * ₹1,24,500. Until a rate is fetched none is stored, so the value was $1,500
 * counted as ₹1,500: "Unrealised gain -₹1,23,000, -98.8%" and, on the holding's
 * page, "100% of your gain came from the rupee weakening, not the investment.
 * ₹0 came from the price and -₹1,23,000 from the exchange rate". Net worth and
 * Allocation named the missing rate (the owner, 06-12: keep counting it, and
 * say so wherever it happens); these two pages did not.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordPrice, recordFxRate, listHoldings,
} from "../domain/assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { todayIST } from "../core/dates.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const us = findOrCreateInstrument(db, actor, { name: "Fictional US Corp", kind: "equity", currency: "USD", provider: "manual" });
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: us.id, tradeDate: "2024-02-01", price: price(150), units: units(10), fxRate: 83,
  });
  recordPrice(db, { instrumentId: us.id, price: price(150), asOf: "2024-02-01", source: "purchase" });
  return { db, holdingId: listHoldings(db, demat)[0]!.id };
}

describe("UI-71 · counted one for one, and said so", () => {
  test("with no USD rate stored, both pages name it and no rupee-weakening split is claimed", async () => {
    const { db, holdingId } = setup();
    // W23-6 keeps the rate typed on the purchase; this is the state with none.
    db.exec(`DELETE FROM fx_rates`);
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const list = await (await app.get("/portfolio")).text();
      assert.match(list, /no USD rate stored · counted 1:1/);

      const page = await (await app.get(`/portfolio/${holdingId}`)).text();
      assert.match(page, /No USD rate is stored yet/);
      assert.match(page, /count 1 USD as ₹1/);
      assert.doesNotMatch(page, /came from the rupee/);
      assert.doesNotMatch(page, /from the exchange rate/);
    } finally { await app.close(); }
  });

  test("with a rate stored, nothing is flagged and the split is back", async () => {
    const { db, holdingId } = setup();
    recordFxRate(db, { base: "USD", quote: "INR", rate: 90, asOf: todayIST(), source: "test" });
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const list = await (await app.get("/portfolio")).text();
      assert.doesNotMatch(list, /counted 1:1/);
      const page = await (await app.get(`/portfolio/${holdingId}`)).text();
      assert.doesNotMatch(page, /No USD rate is stored/);
      // 10 x $150: ₹1,24,500 at 83, ₹1,35,000 at 90, all of it the rate.
      assert.match(page, /₹1,35,000/);
      assert.match(page, /100% of your gain came from the rupee weakening/);
    } finally { await app.close(); }
  });
});
