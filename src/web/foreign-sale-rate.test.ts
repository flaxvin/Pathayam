/**
 * W23-7 · A foreign share's sale is converted at SBI's TT buying rate for the
 * last day of the month before the sale, when one is entered, and says which
 * rate it used.
 *
 * Income-tax Rules 1962 r.115(1), Explanation (2)(f); Rules 2026 r.206 Table
 * Sl. 6 (read 01-01-2027). A vest already used that rate while a sale took the
 * reference rate of its own date, so cost and proceeds came from two sources.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryOne } from "../db/db.ts";
import { rupees } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import {
  createAssetAccount, findOrCreateInstrument, recordPurchase, recordSale, recordFxRate, listHoldings, saleFxRate,
} from "../domain/assets.ts";
import { recordTtRate } from "../domain/equity-comp.ts";
import { price, units } from "../portfolio/holdings.ts";
import { todayIST, addDays, type IsoDate } from "../core/dates.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Broker", subtype: "investment" }).id;
  const inst = findOrCreateInstrument(db, actor, {
    name: "Fictional Inc", kind: "equity", symbol: "FIC", currency: "USD", provider: "manual",
  }).id;
  recordFxRate(db, { base: "USD", quote: "INR", rate: 80, asOf: "2025-01-10", source: "ecb" });
  recordPurchase(db, actor, {
    accountId: demat, instrumentId: inst, tradeDate: "2025-01-10", price: price(100), units: units(10),
  });
  // The reference rate on the sale date, and SBI's for the month end before it.
  recordFxRate(db, { base: "USD", quote: "INR", rate: 86, asOf: "2025-09-15", source: "ecb" });
  const holdingId = listHoldings(db, demat)[0]!.id;
  return { db, inst, holdingId };
}

describe("W23-7 · the rate a foreign sale is converted at", () => {
  test("SBI's TT buying rate of the last day of the month before the sale comes first", () => {
    const { db, inst, holdingId } = setup();
    recordTtRate(db, { currency: "USD", asOf: "2025-08-31", rate: 85 });
    assert.deepEqual(saleFxRate(db, inst, "2025-09-15"), { rate: 85, source: "sbi-tt", asOf: "2025-08-31" });
    const sale = recordSale(db, actor, { holdingId, units: units(4), price: price(150), date: "2025-09-15" });
    assert.equal(sale.proceeds, rupees(51_000), "4 x $150 x 85, not x 86");
    const kept = JSON.parse(queryOne<{ d: string }>(db, `SELECT detail_json AS d FROM holding_events WHERE kind = 'sale'`)!.d);
    assert.deepEqual(kept.fx, { rate: 85, source: "sbi-tt", asOf: "2025-08-31" });
  });

  test("a month end that was a holiday takes SBI's rate from up to a week before; an older one is not used", () => {
    const { db, inst } = setup();
    recordTtRate(db, { currency: "USD", asOf: "2025-08-29", rate: 84.5 });
    assert.equal(saleFxRate(db, inst, "2025-09-15")!.asOf, "2025-08-29");
    assert.equal(saleFxRate(db, inst, "2025-10-15")!.source, "reference");
  });

  test("with no SBI rate the reference rate of the sale date is used, as before, and said", () => {
    const { db, inst, holdingId } = setup();
    assert.deepEqual(saleFxRate(db, inst, "2025-09-15"), { rate: 86, source: "reference", asOf: "2025-09-15" });
    const sale = recordSale(db, actor, { holdingId, units: units(4), price: price(150), date: "2025-09-15" });
    assert.equal(sale.proceeds, rupees(51_600));
  });

  test("a typed rate wins over both", () => {
    const { db, holdingId } = setup();
    recordTtRate(db, { currency: "USD", asOf: "2025-08-31", rate: 85 });
    const sale = recordSale(db, actor, { holdingId, units: units(4), price: price(150), date: "2025-09-15", fxRate: 87 });
    assert.equal(sale.proceeds, rupees(52_200));
    assert.equal(sale.rateUsed!.source, "given");
  });

  test("the sale form and the saved message say which rate was used", async () => {
    const { db, holdingId } = setup();
    const today = todayIST();
    const monthEnd = addDays(`${today.slice(0, 8)}01` as IsoDate, -1);
    recordTtRate(db, { currency: "USD", asOf: monthEnd, rate: 85 });
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await (await app.get(`/portfolio/${holdingId}/sell?units=4&price=150`)).text();
      assert.match(page, /converted at ₹85\.0000 per USD, SBI&#39;s TT buying rate of|converted at ₹85\.0000 per USD, SBI's TT buying rate of/);
      assert.match(page, /href="\/portfolio\/rates\/sbi"/);
      const done = await app.post(`/portfolio/${holdingId}/sell`, { units: "4", price: "150", date: "15-09-2025" });
      assert.equal(done.status, 303);
      const notice = decodeURIComponent(done.headers.get("location") ?? "");
      assert.match(notice, /reference rate of 15-09-2025, not SBI/, notice);
    } finally { await app.close(); }
  });
});
