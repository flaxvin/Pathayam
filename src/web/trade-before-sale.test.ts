/**
 * W23-3 · A purchase or sale dated behind a sale already recorded is asked
 * about before it is saved.
 *
 * Buy 10 on 10-03-2025, sell 10 on 01-10-2025 (short-term gain ₹1,000), then
 * enter a forgotten purchase of 10 dated 10-05-2020: the sale stays short-term
 * against the 2025 lot where FIFO by date gives a long-term ₹3,000. Nothing
 * said so.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, listHoldings,
} from "../domain/assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

async function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const inst = findOrCreateInstrument(db, actor, {
    name: "Fictional Co", kind: "equity", symbol: "Q", provider: "manual",
  }).id;
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: inst, tradeDate: "2025-03-10", price: price(100), units: units(20),
  });
  const holdingId = listHoldings(db, demat)[0]!.id;
  recordSale(db, actor, { holdingId, units: units(10), price: price(200), date: "2025-10-01" });
  const app = await startTestApp(db, { memberId: "m" });
  return { db, app, demat, inst, holdingId };
}

const lotCount = (db: ReturnType<typeof freshDb>) =>
  queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM lots`)!.n;
const saleCount = (db: ReturnType<typeof freshDb>) =>
  queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM holding_events WHERE kind = 'sale'`)!.n;

describe("W23-3 · a trade dated before a recorded sale", () => {
  test("a purchase dated before the sale is not saved until confirmed", async () => {
    const { db, app, demat, inst } = await setup();
    try {
      const form = {
        step: "create", instrument_id: inst, account_id: demat, units: "10", unit_price: "80",
        trade_date: "10-05-2020",
      };
      const asked = await app.post("/portfolio/add", form);
      const page = await asked.text();
      assert.match(page, /A sale of 10\.000 units on 01-10-2025 is already recorded for this holding/);
      assert.match(page, /will not change which units that sale took/);
      assert.match(page, /name="confirm_trade_order" value="1"/);
      assert.match(page, /name="trade_date" value="10-05-2020"/, "what was typed is carried");
      assert.equal(lotCount(db), 1, "nothing saved yet");

      const done = await app.post("/portfolio/add", { ...form, confirm_trade_order: "1" });
      assert.ok(done.status < 400, `confirmed: ${done.status}`);
      assert.equal(lotCount(db), 2);
    } finally { await app.close(); }
  });

  test("a JSON caller is refused with the sentence", async () => {
    const { db, app, demat, inst } = await setup();
    try {
      const r = await app.post("/portfolio/add", {
        step: "create", instrument_id: inst, account_id: demat, units: "10", unit_price: "80",
        trade_date: "01-10-2025",
      }, { headers: { accept: "application/json" } });
      assert.equal(r.status, 422);
      assert.match(await r.text(), /the same day/);
      assert.equal(lotCount(db), 1);
    } finally { await app.close(); }
  });

  test("a purchase dated after the sale is saved as before", async () => {
    const { db, app, demat, inst } = await setup();
    try {
      const r = await app.post("/portfolio/add", {
        step: "create", instrument_id: inst, account_id: demat, units: "10", unit_price: "80",
        trade_date: "02-10-2025",
      });
      assert.ok(r.status < 400);
      assert.equal(lotCount(db), 2);
    } finally { await app.close(); }
  });

  test("a sale dated before the recorded sale is asked about; one after it is not", async () => {
    const { db, app, holdingId } = await setup();
    try {
      const form = { units: "5", price: "150", date: "01-06-2025" };
      const asked = await app.post(`/portfolio/${holdingId}/sell`, form);
      assert.match(await asked.text(), /this sale is dated 01-06-2025, before it/);
      assert.equal(saleCount(db), 1);
      const done = await app.post(`/portfolio/${holdingId}/sell`, { ...form, confirm_trade_order: "1" });
      assert.ok(done.status < 400);
      assert.equal(saleCount(db), 2);
      const later = await app.post(`/portfolio/${holdingId}/sell`, { units: "1", price: "150", date: "01-11-2025" });
      assert.ok(later.status < 400);
      assert.equal(saleCount(db), 3);
    } finally { await app.close(); }
  });
});
