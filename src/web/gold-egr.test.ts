/**
 * RATES-3 · Gold held the SEBI-regulated ways: a gold ETF and an Electronic
 * Gold Receipt. A gold ETF is priced from the exchanges' closing file like any
 * ETF (bhavcopy.test.ts). An EGR trades in NSE's separate EGR segment, whose
 * prices are not in that file, so it is added as a commodity, counts as gold,
 * and is priced by hand. Every name and figure is synthetic.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import { todayIST } from "../core/dates.ts";
import { createAssetAccount, findOrCreateInstrument, getInstrument } from "../domain/assets.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const actor: Actor = { memberId: "m", source: "ui" };

describe("RATES-3 · an Electronic Gold Receipt", () => {
  test("the add form says how to add a gold ETF and an EGR", async () => {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    createAssetAccount(db, actor, { name: "Demat", subtype: "investment", openingDate: "2026-04-01" });
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const page = await (await app.get("/portfolio/add")).text();
      assert.match(page, /data-egr-hint/);
      assert.match(page, /Electronic Gold Receipt \(EGR\): choose Commodity/);
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });

  test("added as a commodity it counts as gold", async () => {
    const db = freshDb();
    seedMember(db, "m", "Ravi");
    const demat = createAssetAccount(db, actor, { name: "Demat", subtype: "investment", openingDate: "2026-04-01" });
    const app = await startTestApp(db, { memberId: "m" });
    try {
      const r = await app.post("/portfolio/add", {
        name: "Fictional EGR 995 1g", kind: "commodity", account_id: demat.id,
        unit_price: "9500", units: "10", trade_date: todayIST(),
      });
      assert.ok(r.status < 400, `added: ${r.status}`);
      const egr = findOrCreateInstrument(db, actor, { name: "Fictional EGR 995 1g", kind: "commodity" });
      assert.equal(getInstrument(db, egr.id)!.asset_class, "gold");
      assert.deepEqual(app.failures, []);
    } finally {
      await app.close();
    }
  });
});
