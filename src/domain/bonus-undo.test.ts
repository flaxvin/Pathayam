/**
 * T31-12 · A bonus issue can be undone while its units are whole and unsold.
 *
 * Undoing a purchase (WEALTH-72) and deleting a vest (WEALTH-91) both stop at
 * a bonus sized from the units, and the bonus itself answered "cannot be
 * undone from here": a bonus typed with the wrong ratio had no way back.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryAll, queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, recordSplit, listHoldings,
  recordPrice, latestPrice,
} from "./assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "../web/harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

async function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const other = createAssetAccount(db, actor, { name: "Second demat", subtype: "investment" }).id;
  const inst = findOrCreateInstrument(db, actor, {
    name: "Fictional Co", kind: "equity", symbol: "Q", provider: "manual",
  }).id;
  for (const accountId of [demat, other]) {
    recordPurchase(db, actor, {
      accountId, instrumentId: inst, tradeDate: "2025-01-10", price: price(1000), units: units(100),
    });
  }
  recordPrice(db, { instrumentId: inst, price: price(1000), asOf: "2025-01-10", source: "manual" });
  const holdingId = listHoldings(db, demat)[0]!.id;
  const otherHolding = listHoldings(db, other)[0]!.id;
  recordSplit(db, actor, { holdingId, date: "2025-06-01", ratio: 2, kind: "bonus" });
  const app = await startTestApp(db, { memberId: "m" });
  const bonusEvent = queryOne<{ id: string }>(
    db, `SELECT id FROM events WHERE entity = 'holding' AND action = 'split'`,
  )!.id;
  return { db, app, demat, inst, holdingId, otherHolding, bonusEvent };
}

const held = (db: ReturnType<typeof freshDb>, holdingId: string) =>
  queryOne<{ u: number }>(db, `SELECT COALESCE(SUM(units),0) AS u FROM lots WHERE closed_at IS NULL AND holding_id = ?`, holdingId)!.u;

describe("T31-12 · undoing a bonus issue", () => {
  test("removes the bonus units from every holding of the instrument and puts the prices back", async () => {
    const { db, app, inst, holdingId, otherHolding, bonusEvent } = await setup();
    try {
      assert.equal(held(db, holdingId), units(200));
      assert.equal(latestPrice(db, inst, "2025-01-10")!.price, price(500));
      const r = await app.post(`/activity/${bonusEvent}/undo`, {});
      assert.notEqual(r.status, 422, await r.text());
      assert.equal(held(db, holdingId), units(100));
      assert.equal(held(db, otherHolding), units(100));
      assert.equal(latestPrice(db, inst, "2025-01-10")!.price, price(1000));
      assert.equal(
        queryAll(db, `SELECT 1 FROM holding_events WHERE kind = 'bonus'`).length, 0,
        "a dated value no longer reads a bonus",
      );
      // The purchase the bonus was sized from can now be undone too.
      const purchase = queryOne<{ id: string }>(
        db, `SELECT id FROM events WHERE entity = 'holding' AND action = 'purchase' AND entity_id = ?`, holdingId,
      )!.id;
      const p = await app.post(`/activity/${purchase}/undo`, { force: "1" });
      assert.notEqual(p.status, 422, await p.text());
      assert.equal(held(db, holdingId), 0);
      // And the bonus can be recorded again, at the right ratio.
      recordSplit(db, actor, { holdingId: otherHolding, date: "2025-06-01", ratio: 1.5, kind: "bonus" });
      assert.equal(held(db, otherHolding), units(150));
    } finally { await app.close(); }
  });

  test("is refused once a sale is recorded after it, naming the sale, and nothing changes", async () => {
    const { db, app, holdingId, bonusEvent } = await setup();
    try {
      recordSale(db, actor, { holdingId, units: units(150), price: price(600), date: "2025-08-01" });
      const r = await app.post(`/activity/${bonusEvent}/undo`, { force: "1" });
      assert.equal(r.status, 422);
      assert.match(await r.text(), /can no longer be undone: a sale on 01-08-2025/);
      assert.equal(held(db, holdingId), units(50));
    } finally { await app.close(); }
  });

  test("is refused when another holding of the instrument has sold since", async () => {
    const { db, app, holdingId, otherHolding, bonusEvent } = await setup();
    try {
      recordSale(db, actor, { holdingId: otherHolding, units: units(10), price: price(600), date: "2025-08-01" });
      const r = await app.post(`/activity/${bonusEvent}/undo`, { force: "1" });
      assert.equal(r.status, 422);
      assert.equal(held(db, holdingId), units(200));
    } finally { await app.close(); }
  });

  test("a split is still refused", async () => {
    const { db, app, holdingId } = await setup();
    try {
      recordSplit(db, actor, { holdingId, date: "2025-09-01", ratio: 2 });
      const split = queryOne<{ id: string }>(
        db, `SELECT id FROM events WHERE entity = 'holding' AND action = 'split' ORDER BY seq DESC LIMIT 1`,
      )!.id;
      const r = await app.post(`/activity/${split}/undo`, {});
      assert.equal(r.status, 422);
      assert.match(await r.text(), /A split cannot be undone/);
    } finally { await app.close(); }
  });

  test("a bonus logged before the kind was kept on the entry is recognised by its summary", async () => {
    const { db, app, holdingId, bonusEvent } = await setup();
    try {
      db.prepare(`UPDATE events SET after_json = ? WHERE id = ?`).run(JSON.stringify({ ratio: 2 }), bonusEvent);
      const r = await app.post(`/activity/${bonusEvent}/undo`, {});
      assert.notEqual(r.status, 422, await r.text());
      assert.equal(held(db, holdingId), units(100));
    } finally { await app.close(); }
  });
});
