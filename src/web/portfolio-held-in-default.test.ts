/**
 * td-2026-12-01 UI-3 · "Add a holding" listed every asset by name in "Held
 * in", so the browser's default was whichever came first. With "Gold coins"
 * (a commodity valued by hand at ₹4,80,000) and "Zerodha demat", a fund saved
 * without touching the dropdown went into the gold, which from then on was
 * worth its holdings only: ₹4,80,000 left net worth without a word. An
 * investment account is now the first, so it is the default.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";
import { createAssetAccount } from "../domain/assets.ts";
import { rupees } from "../core/money.ts";
import { todayIST } from "../core/dates.ts";

describe("td-UI-3 · Add a holding defaults to an investment account", () => {
  test("an investment account is the first option, ahead of assets valued by hand", async () => {
    const db = freshDb();
    seedMember(db, "m-meera", "Meera");
    const actor = { memberId: "m-meera", source: "ui" as const };
    createAssetAccount(db, actor, { name: "EPF", subtype: "retirement", openingValue: rupees(1_200_000), asOf: todayIST() });
    createAssetAccount(db, actor, { name: "Gold coins", subtype: "commodity", openingValue: rupees(480_000), asOf: todayIST() });
    const demat = createAssetAccount(db, actor, { name: "Zerodha demat", subtype: "investment" });
    const app = await startTestApp(db, { memberId: "m-meera" });
    try {
      const page = await (await app.get("/portfolio/add")).text();
      const select = page.slice(page.indexOf('name="account_id"'));
      const first = select.match(/<option value="([^"]+)"/)?.[1];
      assert.equal(first, demat.id);
      // The others are still offered.
      assert.match(select.slice(0, select.indexOf("</select>")), /Gold coins/);
      assert.match(select.slice(0, select.indexOf("</select>")), /EPF/);
    } finally {
      await app.close();
    }
  });
});
