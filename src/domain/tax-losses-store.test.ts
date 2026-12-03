/**
 * LOSSES-1 · Losses brought forward: entered by hand per year of origin, or
 * worked out from the app's own earlier years.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import type { DB } from "../db/db.ts";
import { Refusal } from "../core/refusal.ts";
import { createAccount } from "./accounts.ts";
import { createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, listHoldings } from "./assets.ts";
import { units, price } from "../portfolio/holdings.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import {
  broughtForwardFor, deleteLossEntry, derivedBroughtForward, listLossEntries, saveLossEntry,
} from "./tax-losses-store.ts";

const ravi: Actor = { memberId: "m", source: "ui" };

function household() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  seedMember(db, "p", "Priya");
  const bank = createAccount(db, ravi, {
    name: "Savings", kind: "budget", subtype: "savings",
    openingDate: "2015-01-01", openingBalance: rupees(100_000_000),
  }).id;
  const demat = createAssetAccount(db, ravi, {
    name: "Demat", subtype: "investment", holderMemberId: "m", visibility: "household",
  }).id;
  return { db, bank, demat };
}

/** Buys 1,000 shares at ₹100 on `bought` and sells them all at `at` on `sold`. */
function trade(db: DB, bank: string, demat: string, name: string, bought: string, sold: string, at: number) {
  const id = findOrCreateInstrument(db, ravi, { name, kind: "equity", symbol: name.toUpperCase().replace(/\W/g, ""), provider: "manual" }).id;
  db.prepare(`UPDATE instruments SET asset_class = 'equity' WHERE id = ?`).run(id);
  recordPurchase(db, ravi, { accountId: demat, instrumentId: id, tradeDate: bought, price: price(100), units: units(1_000), fromAccountId: bank });
  const h = listHoldings(db, demat).find((x) => x.instrument_id === id)!;
  recordSale(db, ravi, { holdingId: h.id, date: sold, units: units(1_000), price: price(at), toAccountId: bank });
}

describe("entered by hand", () => {
  test("saved per year of origin, replaced on saving again, and taken off", () => {
    const { db } = household();
    saveLossEntry(db, "m", 2026, 2022, rupees(40_000), 0 as Paise);
    saveLossEntry(db, "m", 2026, 2022, rupees(50_000), rupees(10_000));
    assert.deepEqual(listLossEntries(db, "m", 2026), [{ originFy: 2022, stcl: rupees(50_000), ltcl: rupees(10_000) }]);
    assert.deepEqual(listLossEntries(db, "p", 2026), []);
    deleteLossEntry(db, "m", 2026, 2022);
    assert.deepEqual(listLossEntries(db, "m", 2026), []);
  });

  test("refused for a year that is not earlier, or more than eight years back", () => {
    const { db } = household();
    assert.throws(() => saveLossEntry(db, "m", 2026, 2026, rupees(1), 0 as Paise), Refusal);
    assert.throws(() => saveLossEntry(db, "m", 2026, 2017, rupees(1), 0 as Paise), Refusal);
    assert.throws(() => saveLossEntry(db, "m", 2026, 2020, -1 as Paise, 0 as Paise), Refusal);
    saveLossEntry(db, "m", 2026, 2018, rupees(1), 0 as Paise);
  });
});

describe("worked out from earlier years", () => {
  test("a short-term loss in 2024-25 is carried, less what 2025-26's gains absorbed", () => {
    const { db, bank, demat } = household();
    // 2024-25: bought and sold within months at ₹40 a share: a ₹60,000 short-term loss.
    trade(db, bank, demat, "Loss Co", "2024-08-01", "2024-12-01", 40);
    // 2025-26: a ₹20,000 short-term gain absorbs part of it.
    trade(db, bank, demat, "Gain Co", "2025-05-01", "2025-09-01", 120);
    const d = derivedBroughtForward(db, "m", 2026);
    assert.deepEqual(d.pools, [{ originFy: 2024, stcl: rupees(40_000), ltcl: 0 }]);
    assert.deepEqual(derivedBroughtForward(db, "p", 2026).pools, []);
  });

  test("a year entered by hand replaces the app's figure for that year; zero says none", () => {
    const { db, bank, demat } = household();
    trade(db, bank, demat, "Loss Co", "2024-08-01", "2024-12-01", 40);
    saveLossEntry(db, "m", 2026, 2024, 0 as Paise, 0 as Paise);
    saveLossEntry(db, "m", 2026, 2021, rupees(5_000), 0 as Paise);
    const b = broughtForwardFor(db, "m", 2026);
    assert.deepEqual(b.derived.map((p) => p.originFy), [2024]);
    assert.deepEqual(b.pools, [{ originFy: 2021, stcl: rupees(5_000), ltcl: 0 }]);
  });
});
