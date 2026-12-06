/**
 * WEALTH-3 · A split or bonus dated on or before a sale already recorded.
 *
 * The sale took its units from the lots as they stood when it was recorded. A
 * split back-dated behind it multiplied only what was left, and a dated value
 * read the sold units as already split. It is refused, naming the sale.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { Refusal } from "../core/refusal.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, recordSplit,
  listHoldings, holdingOf,
} from "./assets.ts";
import { units, price } from "../portfolio/holdings.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "f@e.com", "Ravi", nowIST());
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const inst = findOrCreateInstrument(db, actor, {
    name: "Fictional Co", kind: "equity", symbol: "F", provider: "manual",
  }).id;
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: inst, tradeDate: "2025-02-08", price: price(1000), units: units(19),
  });
  const holdingId = listHoldings(db, demat)[0]!.id;
  recordSale(db, actor, { holdingId, date: "2025-03-04", units: units(2), price: price(1100) });
  return { db, demat, inst, holdingId };
}

const heldUnits = (db: ReturnType<typeof setup>["db"], holdingId: string) =>
  holdingOf(db, holdingId).lots.reduce((n, l) => n + l.units, 0);

describe("WEALTH-3 · a split or bonus behind a recorded sale", () => {
  test("a split dated on the sale's day is refused, naming the sale", () => {
    const { db, holdingId } = setup();
    assert.throws(
      () => recordSplit(db, actor, { holdingId, date: "2025-03-04", ratio: 5 }),
      (e: unknown) => e instanceof Refusal && /A sale of 2\.000 units on 04-03-2025 is already recorded/.test(e.message),
    );
    assert.equal(heldUnits(db, holdingId), units(17), "nothing was rescaled");
  });

  test("so is one dated before the sale, and a bonus the same", () => {
    const { db, holdingId } = setup();
    assert.throws(() => recordSplit(db, actor, { holdingId, date: "2025-02-20", ratio: 5 }), /04-03-2025/);
    assert.throws(
      () => recordSplit(db, actor, { holdingId, date: "2025-02-20", ratio: 2, kind: "bonus" }),
      (e: unknown) => e instanceof Refusal && /A bonus dated 20-02-2025/.test(e.message),
    );
    assert.equal(holdingOf(db, holdingId).lots.length, 1, "no bonus lot was added");
  });

  test("a sale of the same shares in another demat counts: the split is the instrument's", () => {
    const { db, inst, holdingId } = setup();
    const other = createAssetAccount(db, actor, { name: "Second demat", subtype: "investment" }).id;
    recordPurchase(db, actor, {
      accountId: other, instrumentId: inst, tradeDate: "2025-02-10", price: price(1000), units: units(10),
    });
    const otherHolding = listHoldings(db, other)[0]!.id;
    assert.throws(() => recordSplit(db, actor, { holdingId: otherHolding, date: "2025-03-01", ratio: 2 }), /04-03-2025/);
    assert.equal(heldUnits(db, holdingId), units(17));
  });

  test("a split dated after every sale goes through, and a sale after it is fine", () => {
    const { db, holdingId } = setup();
    recordSplit(db, actor, { holdingId, date: "2025-03-05", ratio: 5 });
    assert.equal(heldUnits(db, holdingId), units(85));
    recordSale(db, actor, { holdingId, date: "2025-03-05", units: units(5), price: price(220) });
    assert.equal(heldUnits(db, holdingId), units(80));
  });
});
