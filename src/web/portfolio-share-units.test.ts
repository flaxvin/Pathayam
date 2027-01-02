/**
 * W30-14 · A share, an ETF unit or a REIT or InvIT unit is added by its units.
 *
 * The form asked only for an amount, and units were worked out from the price
 * as a fund's are: ₹50 of a ₹1,500 share was recorded as 0.033 units.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryAll } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { createAssetAccount } from "../domain/assets.ts";
import { units } from "../portfolio/holdings.ts";
import { rupees } from "../core/money.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

async function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment" }).id;
  const app = await startTestApp(db, { memberId: "m" });
  return { db, app, demat };
}
const lots = (db: ReturnType<typeof freshDb>) =>
  queryAll<{ units: number; cost: number }>(db, `SELECT units, cost FROM lots`);
const form = (demat: string, extra: Record<string, string>) => ({
  step: "create", name: "Fictional Co", kind: "equity", currency: "INR",
  account_id: demat, unit_price: "1500", trade_date: "2025-09-01", ...extra,
});

describe("W30-14 · shares are added by units", () => {
  test("the form asks for units", async () => {
    const { app } = await setup();
    try {
      const page = await (await app.get("/portfolio/add")).text();
      assert.match(page, /<input id="units" name="units"/);
      assert.match(page, /Units bought/);
    } finally { await app.close(); }
  });

  for (const kind of ["equity", "etf", "business-trust"]) {
    test(`${kind}: an amount with no units is refused, and nothing is recorded`, async () => {
      const { db, app, demat } = await setup();
      try {
        const r = await app.post("/portfolio/add", form(demat, { kind, amount: "50" }));
        assert.equal(r.status, 422);
        assert.match(await r.text(), /Say how many units of Fictional Co were bought/);
        assert.equal(lots(db).length, 0, "not 0.033 units");
      } finally { await app.close(); }
    });
  }

  test("units given are the units held, whatever amount is typed beside them", async () => {
    const { db, app, demat } = await setup();
    try {
      const r = await app.post("/portfolio/add", form(demat, { units: "3", amount: "50" }));
      assert.equal(r.status, 303);
      assert.deepEqual(lots(db).map((l) => [l.units, l.cost]), [[units(3), rupees(4500)]]);
    } finally { await app.close(); }
  });

  test("a mutual fund is still added by amount", async () => {
    const { db, app, demat } = await setup();
    try {
      const r = await app.post("/portfolio/add", form(demat, { kind: "mutual-fund", amount: "3000" }));
      assert.equal(r.status, 303);
      assert.deepEqual(lots(db).map((l) => [l.units, l.cost]), [[units(2), rupees(3000)]]);
    } finally { await app.close(); }
  });
});
