/**
 * WEALTH-40 · A holding bought before 1 February 2018 asks for the highest
 * price quoted on 31-01-2018 (s55(2)(ac)), or the trading day before when it
 * did not trade that day, and keeps it apart from the price history.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees } from "../core/money.ts";
import { createAccount } from "../domain/accounts.ts";
import {
  createAssetAccount, findOrCreateInstrument, getInstrument, listHoldings, recordPurchase,
} from "../domain/assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

async function setup(tradeDate: string) {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const actor = { memberId: "m", source: "ui" as const };
  const bank = createAccount(db, actor, {
    name: "Bank", kind: "budget", subtype: "savings", openingDate: "2015-01-01", openingBalance: rupees(500_000),
  }).id;
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const stock = findOrCreateInstrument(db, actor, { name: "Old Co", kind: "equity", provider: "manual" }).id;
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: stock, tradeDate, price: price(100), units: units(10), fromAccountId: bank,
  });
  const holding = listHoldings(db, demat)[0]!;
  const app = await startTestApp(db, { memberId: "m" });
  return { db, app, holding, stock };
}

describe("WEALTH-40 · Highest price on 31-01-2018", () => {
  test("is asked on a holding bought before 1 February 2018, and saved with the day it was quoted", async () => {
    const { db, app, holding, stock } = await setup("2016-01-04");
    try {
      const page = await (await app.get(`/portfolio/${holding.id}`)).text();
      assert.match(page, /Highest price on 31-01-2018/);
      assert.match(page, /not its close/);
      const r = await app.post(`/portfolio/instrument/${stock}/grandfathered`, {
        holding_id: holding.id, gf_price: "251.40", gf_price_date: "2018-01-30",
      });
      assert.equal(r.status, 303);
      const i = getInstrument(db, stock)!;
      assert.equal(i.gf_price, price(251.4));
      assert.equal(i.gf_price_date, "2018-01-30");
      const after = await (await app.get(`/portfolio/${holding.id}`)).text();
      assert.match(after, /quoted 30-01-2018/);

      const refused = await app.post(`/portfolio/instrument/${stock}/grandfathered`, {
        holding_id: holding.id, gf_price: "260", gf_price_date: "2018-02-01",
      });
      assert.notEqual(refused.status, 303);
      assert.equal(getInstrument(db, stock)!.gf_price, price(251.4));

      await app.post(`/portfolio/instrument/${stock}/grandfathered`, { holding_id: holding.id, gf_price: "" });
      assert.equal(getInstrument(db, stock)!.gf_price, null);
    } finally {
      await app.close();
    }
  });

  test("is not asked on a holding bought later", async () => {
    const { app, holding } = await setup("2020-01-06");
    try {
      const page = await (await app.get(`/portfolio/${holding.id}`)).text();
      assert.doesNotMatch(page, /Highest price on 31-01-2018/);
    } finally {
      await app.close();
    }
  });
});
