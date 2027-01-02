/**
 * W30-3 · A purchase dated before a split or bonus already recorded is held in
 * today's units.
 *
 * Buy 10 at ₹1,000, record a 2-for-1 split, then enter a forgotten purchase of
 * 10 at ₹1,000 dated before the split: the lots read 20 + 10 = 30 units where
 * 40 are held (₹15,000 at ₹500 where ₹20,000 is held). With a 1:1 bonus the
 * bonus lot stayed 10 units: 30 on the books, 40 real.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryAll, queryOne } from "../db/db.ts";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSplit, listHoldings,
  holdingValueOn, recordPrice,
} from "./assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const inst = findOrCreateInstrument(db, actor, {
    name: "Fictional Co", kind: "equity", symbol: "Q", provider: "manual",
  }).id;
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: inst, tradeDate: "2025-01-10", price: price(1000), units: units(10),
  });
  const holdingId = listHoldings(db, demat)[0]!.id;
  return { db, demat, inst, holdingId };
}

const lots = (db: ReturnType<typeof freshDb>, holdingId: string) =>
  queryAll<{ trade_date: string; units: number; price: number; cost: number }>(
    db, `SELECT trade_date, units, price, cost FROM lots WHERE holding_id = ? AND closed_at IS NULL ORDER BY trade_date, created_at, cost DESC`,
    holdingId,
  );
const held = (db: ReturnType<typeof freshDb>, holdingId: string) =>
  lots(db, holdingId).reduce((n, l) => n + l.units, 0);

describe("W30-3 · purchase dated before a recorded split or bonus", () => {
  test("a lot dated before a recorded split is stored in today's units, at its own cost", () => {
    const { db, demat, inst, holdingId } = setup();
    recordSplit(db, actor, { holdingId, date: "2025-06-01", ratio: 2 });
    const lot = recordPurchase(db, actor, {
      accountId: demat, instrumentId: inst, tradeDate: "2025-03-10", price: price(1000), units: units(10),
    });
    assert.equal(held(db, holdingId), units(40), "20 + 20, not 20 + 10");
    assert.equal(lot.units, units(20));
    assert.equal(lot.price, price(500));
    assert.equal(lot.cost, rupees(10_000), "nothing more was paid");
    assert.equal(lot.typedUnits, units(10));
    assert.equal(lot.historyPrice, price(500));
    assert.match(lot.heldNote ?? "", /10\.000 units bought before the 2-for-1 split of 01-06-2025 are held as 20\.000\./);
    const summary = queryOne<{ summary: string }>(
      db, `SELECT summary FROM events WHERE entity = 'holding' AND action = 'purchase' ORDER BY seq DESC LIMIT 1`,
    )!.summary;
    assert.match(summary, /Bought 10\.000 units .* are held as 20\.000$/);
    // At ₹500 a unit the holding is ₹20,000, not ₹15,000.
    recordPrice(db, { instrumentId: inst, price: price(500), asOf: "2025-07-01", source: "manual" });
    assert.equal(holdingValueOn(db, holdingId, "2025-07-01")!.value, rupees(20_000));
  });

  test("a lot dated on or after the split is stored as typed", () => {
    const { db, demat, inst, holdingId } = setup();
    recordSplit(db, actor, { holdingId, date: "2025-06-01", ratio: 2 });
    const lot = recordPurchase(db, actor, {
      accountId: demat, instrumentId: inst, tradeDate: "2025-06-01", price: price(500), units: units(10),
    });
    assert.equal(lot.units, units(10));
    assert.equal(lot.heldNote, null);
    assert.equal(held(db, holdingId), units(30));
  });

  test("a lot dated before a recorded bonus gets its bonus units, at no cost, dated the bonus", () => {
    const { db, demat, inst, holdingId } = setup();
    recordSplit(db, actor, { holdingId, date: "2025-06-01", ratio: 2, kind: "bonus" });
    const lot = recordPurchase(db, actor, {
      accountId: demat, instrumentId: inst, tradeDate: "2025-03-10", price: price(1000), units: units(10),
    });
    assert.equal(held(db, holdingId), units(40), "10 + 10 bought, 10 + 10 bonus");
    assert.equal(lot.units, units(10));
    assert.equal(lot.bonusLots.length, 1);
    const bonus = lots(db, holdingId).filter((l) => l.trade_date === "2025-06-01");
    assert.deepEqual(bonus.map((l) => [l.units, l.cost]), [[units(10), 0], [units(10), 0]]);
    assert.equal(lot.historyPrice, price(500), "the history before a 1:1 bonus is halved");
  });

  test("a split and then a bonus, both after the lot: the bonus is sized from the split units", () => {
    const { db, demat, inst, holdingId } = setup();
    recordSplit(db, actor, { holdingId, date: "2025-06-01", ratio: 2 });
    recordSplit(db, actor, { holdingId, date: "2025-09-01", ratio: 1.5, kind: "bonus" });
    assert.equal(held(db, holdingId), units(30));
    recordPurchase(db, actor, {
      accountId: demat, instrumentId: inst, tradeDate: "2025-03-10", price: price(1000), units: units(10),
    });
    assert.equal(held(db, holdingId), units(60), "the same again");
  });

  test("undoing that purchase takes its bonus units with it, and is not refused for the bonus", async () => {
    const { db, demat, inst, holdingId } = setup();
    recordSplit(db, actor, { holdingId, date: "2025-06-01", ratio: 2, kind: "bonus" });
    recordPurchase(db, actor, {
      accountId: demat, instrumentId: inst, tradeDate: "2025-03-10", price: price(1000), units: units(10),
    });
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const id = queryOne<{ id: string }>(
        db, `SELECT id FROM events WHERE entity = 'holding' AND action = 'purchase' ORDER BY seq DESC LIMIT 1`,
      )!.id;
      const r = await app.post(`/activity/${id}/undo`, {});
      assert.notEqual(r.status, 422, await r.text());
      assert.equal(held(db, holdingId), units(20), "back to 10 bought and their 10 bonus");
      // The first purchase, which the bonus was sized from, is still refused.
      const first = queryOne<{ id: string }>(
        db, `SELECT id FROM events WHERE entity = 'holding' AND action = 'purchase' ORDER BY seq LIMIT 1`,
      )!.id;
      const again = await app.post(`/activity/${first}/undo`, { force: "1" });
      assert.equal(again.status, 422);
      assert.match(await again.text(), /bonus issue on 01-06-2025/);
    } finally { await app.close(); }
  });
});
