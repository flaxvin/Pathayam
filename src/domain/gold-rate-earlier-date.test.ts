/**
 * WEALTH-6 · A gold rate typed for an earlier date than the newest one writes
 * the jewellery's price for its own date. It wrote nothing, so that day's net
 * worth kept the price from before it.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { rupees, type Paise } from "../core/money.ts";
import type { Actor } from "../core/events.ts";
import { queryOne } from "../db/db.ts";
import { todayIST, addDays } from "../core/dates.ts";
import { freshDb, seedMember } from "../web/harness.test-data.ts";
import { setGoldRate, addJewellery, pricePerGram } from "./jewellery.ts";
import { latestPrice } from "./assets.ts";

const PRIYA = "m-priya";
const priya: Actor = { memberId: PRIYA, source: "ui" };
const today = todayIST();

describe("WEALTH-6 · a gold rate for an earlier date", () => {
  test("prices the jewellery on that date, and leaves today's price alone", () => {
    const db = freshDb();
    seedMember(db, PRIYA, "Priya");
    const piece = addJewellery(db, priya, {
      name: "Mango mala", karat: 22, grossMg: 42_500, netMg: 40_000, kept: "locker",
      ownerMemberId: PRIYA, visibility: "household" as const, purchaseDate: addDays(today, -400),
      cost: rupees(2_40_000) as Paise, makingCharges: rupees(20_000) as Paise,
    });
    const instrumentId = queryOne<{ instrument_id: string }>(
      db, `SELECT instrument_id FROM jewellery WHERE id = ?`, piece.id,
    )!.instrument_id;

    setGoldRate(db, priya, { rate: rupees(11_000) as Paise, asOf: addDays(today, -60) });
    setGoldRate(db, priya, { rate: rupees(13_200) as Paise, asOf: today });
    const earlier = addDays(today, -30);
    setGoldRate(db, priya, { rate: rupees(12_000) as Paise, asOf: earlier });

    const then = latestPrice(db, instrumentId, earlier)!;
    assert.equal(then.asOf, earlier);
    assert.equal(then.price, pricePerGram(rupees(12_000) as Paise, 22));
    assert.equal(latestPrice(db, instrumentId, today)!.price, pricePerGram(rupees(13_200) as Paise, 22));
    assert.equal(latestPrice(db, instrumentId, addDays(today, -31))!.price, pricePerGram(rupees(11_000) as Paise, 22));
  });
});
