/**
 * RSU-1 · The employer shares, SBI rates, foreign dividend, Schedule FA and
 * tax-page screens, end to end, and their privacy.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { execute, queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { createAssetAccount, listHoldings } from "../domain/assets.ts";

const RAVI = "m-ravi";
const PRIYA = "m-priya";
const ravi: Actor = { memberId: RAVI, source: "ui" };

function household() {
  const db = freshDb();
  seedMember(db, RAVI, "Ravi");
  seedMember(db, PRIYA, "Priya");
  const broker = createAssetAccount(db, ravi, { name: "US broker", subtype: "investment" }).id;
  execute(db, `UPDATE accounts SET holder_member_id = ?, visibility = 'private' WHERE id = ?`, RAVI, broker);
  return { db, broker };
}

describe("RSU-1 screens", () => {
  test("a grant, a vest with sell-to-cover, a dividend, the tax page and Schedule FA", async () => {
    const { db, broker } = household();
    const app = await startTestApp(db, { memberId: RAVI });
    try {
      let res = await app.get("/portfolio/equity");
      assert.equal(res.status, 200);
      const page = await res.text();
      assert.match(page, /Shares from your employer/);
      // No price feed configured: says so.
      assert.match(page, /ALPHA_VANTAGE_KEY/);

      res = await app.post("/portfolio/equity", {
        kind: "rsu", employer: "Acme Inc.", account_id: broker, instrument_id: "",
        share_name: "Acme Inc.", symbol: "ACME", currency: "USD", units: "48",
        grant_date: "2025-01-15", cliff_months: "12", every_months: "3", total_months: "48",
      });
      assert.equal(res.status, 303);
      const grant = queryOne<{ id: string }>(db, `SELECT id FROM equity_grants`)!;

      res = await app.post("/portfolio/rates/sbi", { currency: "USD", paste: "31-12-2025, 85.50\n31-05-2026 86\nnope", rate: "" });
      assert.equal(res.status, 303);
      assert.equal(queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM tt_buying_rates`)!.n, 2);

      // The check step shows the figures and writes nothing.
      res = await app.get(`/portfolio/equity/${grant.id}/vest?date=2026-01-15&units=12&fmv=200&cover_units=4&cover_price=`);
      const preview = await res.text();
      assert.match(preview, /SBI TT buying rate of 31-12-2025/);
      assert.match(preview, /2,05,200/);
      assert.equal(queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM equity_vests`)!.n, 0);

      res = await app.post(`/portfolio/equity/${grant.id}/vest`, {
        date: "2026-01-15", units: "12", fmv: "200", rate: "", cover_units: "4", cover_price: "",
      });
      assert.equal(res.status, 303);
      const holding = listHoldings(db)[0]!;

      res = await app.post(`/portfolio/${holding.id}/foreign-dividend`, {
        date: "2026-06-10", gross: "10.00", withheld: "2.50", rate: "", to_account_id: "",
      });
      assert.equal(res.status, 303);

      res = await app.get("/tax?fy=2026");
      const tax = await res.text();
      assert.match(tax, /Shares from your employer, and foreign dividends/);
      assert.match(tax, /Form 67/);

      res = await app.get("/tax?fy=2025");
      assert.match(await res.text(), /2,05,200/);

      res = await app.post("/tax/foreign-income", { fy: "2025", add_perquisite: "1" });
      assert.equal(res.status, 303);
      assert.equal(queryOne<{ add_perquisite: number }>(db, `SELECT add_perquisite FROM foreign_income_choices`)!.add_perquisite, 1);

      res = await app.get("/portfolio/schedule-fa?year=2026");
      assert.equal(res.status, 200);
      const fa = await res.text();
      assert.match(fa, /Schedule FA helper, calendar year 2026/);
      assert.match(fa, /Acme Inc\./);
      assert.match(fa, /What is missing/);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("another member cannot see or touch a grant in a private account", async () => {
    const { db, broker } = household();
    const asRavi = await startTestApp(db, { memberId: RAVI });
    try {
      await asRavi.post("/portfolio/equity", {
        kind: "rsu", employer: "Acme Inc.", account_id: broker, share_name: "Acme Inc.", currency: "USD",
        units: "10", grant_date: "2025-01-15", cliff_months: "0", every_months: "12", total_months: "12",
      });
    } finally {
      await asRavi.close();
    }
    const grant = queryOne<{ id: string }>(db, `SELECT id FROM equity_grants`)!;
    const asPriya = await startTestApp(db, { memberId: PRIYA });
    try {
      assert.doesNotMatch(await (await asPriya.get("/portfolio/equity")).text(), /Acme/);
      assert.equal((await asPriya.get(`/portfolio/equity/${grant.id}/vest`)).status, 404);
      assert.equal((await asPriya.post(`/portfolio/equity/${grant.id}/delete`)).status, 404);
      assert.doesNotMatch(await (await asPriya.get("/activity")).text(), /Acme/);
      assert.ok(queryOne(db, `SELECT id FROM equity_grants WHERE id = ?`, grant.id));
    } finally {
      await asPriya.close();
    }
  });

  test("with the assets module off the screens are gone", async () => {
    const { db } = household();
    const app = await startTestApp(db, { memberId: RAVI, config: { features: { assets: false } } });
    try {
      assert.equal((await app.get("/portfolio/equity")).status, 404);
      assert.equal((await app.get("/portfolio/schedule-fa")).status, 404);
    } finally {
      await app.close();
    }
  });
});
