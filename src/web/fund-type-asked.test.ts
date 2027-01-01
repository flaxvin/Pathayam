/**
 * W23-5 · Add a holding asks a fund's type, and Tax's "could not be placed"
 * line links to where it is set.
 *
 * A mutual fund typed by hand had no asset class, and nothing asked: its first
 * sale's gain landed in "could not be placed" with a hint that pointed at the
 * portfolio page, which has no control for it.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { queryOne } from "../db/db.ts";
import type { Actor } from "../core/events.ts";
import { createAssetAccount, listHoldings, recordSale } from "../domain/assets.ts";
import { price, units } from "../portfolio/holdings.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

async function setup() {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const demat = createAssetAccount(db, actor, { name: "Folio", subtype: "investment" }).id;
  const app = await startTestApp(db, { memberId: "m" });
  return { db, app, demat };
}
const classOf = (db: ReturnType<typeof freshDb>, name: string) =>
  queryOne<{ asset_class: string | null }>(db, `SELECT asset_class FROM instruments WHERE name = ?`, name)!.asset_class;
const form = (demat: string, extra: Record<string, string>) => ({
  step: "create", name: "Fictional Debt Fund", kind: "mutual-fund", currency: "INR",
  account_id: demat, unit_price: "10", amount: "1000", trade_date: "2024-01-10", ...extra,
});

describe("W23-5 · fund type on Add a holding", () => {
  test("the form asks it", async () => {
    const { app } = await setup();
    try {
      const page = await (await app.get("/portfolio/add")).text();
      assert.match(page, /<select id="fund_type" name="fund_type">/);
    } finally { await app.close(); }
  });

  test("a hand-added mutual fund takes the type chosen", async () => {
    const { db, app, demat } = await setup();
    try {
      assert.equal((await app.post("/portfolio/add", form(demat, { fund_type: "debt" }))).status, 303);
      assert.equal(classOf(db, "Fictional Debt Fund"), "debt");
    } finally { await app.close(); }
  });

  test("left at not sure, a fund has no class, as before; a nonsense type is ignored", async () => {
    const { db, app, demat } = await setup();
    try {
      await app.post("/portfolio/add", form(demat, { fund_type: "" }));
      assert.equal(classOf(db, "Fictional Debt Fund"), null);
      await app.post("/portfolio/add", form(demat, { name: "Another Fund", fund_type: "cash" }));
      assert.equal(classOf(db, "Another Fund"), null);
    } finally { await app.close(); }
  });

  test("a gold ETF is gold, not equity by its kind; a class already set is not changed by a later purchase", async () => {
    const { db, app, demat } = await setup();
    try {
      const etf = { name: "Fictional Gold ETF", kind: "etf", amount: "", units: "10" };
      await app.post("/portfolio/add", form(demat, { ...etf, fund_type: "gold" }));
      assert.equal(classOf(db, "Fictional Gold ETF"), "gold");
      await app.post("/portfolio/add", form(demat, { ...etf, fund_type: "equity", trade_date: "2024-02-10" }));
      assert.equal(classOf(db, "Fictional Gold ETF"), "gold");
      // A fund classified by the household keeps its class too.
      await app.post("/portfolio/add", form(demat, { fund_type: "debt" }));
      await app.post("/portfolio/add", form(demat, { fund_type: "equity", trade_date: "2024-02-10" }));
      assert.equal(classOf(db, "Fictional Debt Fund"), "debt");
    } finally { await app.close(); }
  });

  test("Tax's could-not-be-placed line links to Allocation, which lists a fund already sold", async () => {
    const { db, app, demat } = await setup();
    try {
      await app.post("/portfolio/add", form(demat, {}));
      const holdingId = listHoldings(db, demat)[0]!.id;
      recordSale(db, actor, { holdingId, units: units(100), price: price(12), date: "2025-06-10" });
      const tax = await (await app.get("/tax?fy=2025&gross=1200000")).text();
      assert.match(tax, /could not be placed/);
      assert.match(tax, /<a href="\/portfolio\/allocation#unclassified">Allocation<\/a>/);
      const allocation = await (await app.get("/portfolio/allocation")).text();
      assert.match(allocation, /id="unclassified"/);
      assert.match(allocation, /Fictional Debt Fund/);
      const instrumentId = queryOne<{ id: string }>(db, `SELECT id FROM instruments`)!.id;
      assert.match(allocation, new RegExp(`/portfolio/instrument/${instrumentId}/classify`));
    } finally { await app.close(); }
  });
});
