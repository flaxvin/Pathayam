/**
 * WEALTH-92 · A merger dated behind a sale or a bonus already recorded.
 *
 * The sale took its units from the lots as they stood when it was recorded,
 * and a bonus lot was sized from the count held then. A merger back-dated
 * behind either re-counted only the lots bought before it. Refused, naming
 * the sale or the bonus, as WEALTH-3 refuses a split.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, ensureHousehold, execute } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { nowIST } from "../core/dates.ts";
import { Refusal } from "../core/refusal.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, recordSplit, recordMerger,
  listHoldings, holdingOf,
} from "./assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import { createGrant, recordVest } from "./equity-comp.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = openDatabase({ path: ":memory:", verbose: false });
  ensureHousehold(db);
  execute(db, `INSERT INTO members (id,email,name,created_at) VALUES (?,?,?,?)`,
    "m", "f@e.com", "Ravi", nowIST());
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const inst = findOrCreateInstrument(db, actor, {
    name: "Fictional Fund", kind: "mutual-fund", symbol: "F", provider: "manual",
  }).id;
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: inst, tradeDate: "2023-01-10", price: price(100), units: units(100),
  });
  const holdingId = listHoldings(db, demat)[0]!.id;
  return { db, demat, inst, holdingId };
}

const heldUnits = (db: ReturnType<typeof setup>["db"], holdingId: string) =>
  holdingOf(db, holdingId).lots.reduce((n, l) => n + l.units, 0);

describe("WEALTH-92 · a merger behind a recorded sale or bonus", () => {
  test("a 2-for-1 merger dated before a sale is refused, naming the sale", () => {
    const { db, holdingId } = setup();
    recordSale(db, actor, { holdingId, date: "2024-06-01", units: units(50), price: price(50) });
    assert.throws(
      () => recordMerger(db, actor, { holdingId, date: "2023-06-01", ratio: 2 }),
      (e: unknown) => e instanceof Refusal &&
        /A sale of 50\.000 units on 01-06-2024 is already recorded on this holding/.test(e.message),
    );
    assert.equal(heldUnits(db, holdingId), units(50), "the 50 left were not re-counted as 100");
  });

  test("so is one dated before a bonus issue", () => {
    const { db, holdingId } = setup();
    recordSplit(db, actor, { holdingId, date: "2024-06-01", ratio: 2, kind: "bonus" });
    assert.throws(
      () => recordMerger(db, actor, { holdingId, date: "2023-06-01", ratio: 0.5 }),
      (e: unknown) => e instanceof Refusal && /A bonus issue on 01-06-2024 is already recorded/.test(e.message),
    );
    assert.equal(heldUnits(db, holdingId), units(200), "100 bought and 100 bonus, not 50 and 100");
  });

  test("a merger on the sale's own day, one at a ratio of 1, and one after every sale go through", () => {
    const { db, holdingId } = setup();
    recordSale(db, actor, { holdingId, date: "2024-06-01", units: units(50), price: price(50) });
    recordMerger(db, actor, { holdingId, date: "2023-06-01", ratio: 1 });
    assert.equal(heldUnits(db, holdingId), units(50));
    recordMerger(db, actor, { holdingId, date: "2024-06-01", ratio: 2 });
    assert.equal(heldUnits(db, holdingId), units(100));
    recordMerger(db, actor, { holdingId, date: "2024-07-01", ratio: 0.5 });
    assert.equal(heldUnits(db, holdingId), units(50));
  });

  test("a sell-to-cover of a vest after the merger took none of the units it re-counts, so it does not stand in its way", () => {
    const { db, demat, inst, holdingId } = setup();
    const grant = createGrant(db, actor, {
      accountId: demat, instrumentId: inst, kind: "rsu", employer: "Fictional Co",
      grantDate: "2023-01-15", units: units(40), cliffMonths: 12, everyMonths: 3, totalMonths: 48,
    });
    recordVest(db, actor, {
      grantId: grant.id, date: "2024-02-01", units: units(10), fmv: price(50), coverUnits: units(4), coverPrice: price(50),
    });
    assert.equal(heldUnits(db, holdingId), units(106));
    recordMerger(db, actor, { holdingId, date: "2023-06-01", ratio: 2 });
    assert.equal(heldUnits(db, holdingId), units(206), "the 100 bought before it are 200; the 6 kept from the vest are as they were");
  });
});
