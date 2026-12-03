/**
 * UI-7 · A fund added from the scheme search started with no asset class, so
 * Tax's harvest table left it out ("no asset class is set, so whether s112A
 * applies is unknown") until somebody classified it on Allocation, though a
 * Flexi Cap fund is plainly equity. AMFI's scheme category, as MFAPI reports
 * it, now sets equity or debt when the fund is chosen. A hybrid, an index
 * fund or a lookup that fails leaves it unclassified, as before.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { queryOne } from "../db/db.ts";
import { assetClassFromSchemeCategory } from "../portfolio/providers.ts";
import { freshDb, seedMember, startTestApp } from "./harness.test-data.ts";

const CATEGORIES: Record<string, string | null> = {
  "990001": "Equity Scheme - Flexi Cap Fund",
  "990002": "Debt Scheme - Liquid Fund",
  "990003": "Hybrid Scheme - Balanced Advantage",
  "990004": "Other Scheme - Index Funds",
};

const fakeMfapi: typeof fetch = async (input) => {
  const code = /\/mf\/(\d+)\/latest/.exec(String(input))?.[1] ?? "";
  if (!(code in CATEGORIES)) return new Response("Not found", { status: 404 });
  return Response.json({
    meta: { scheme_code: Number(code), scheme_name: `Fictional ${code}`, scheme_category: CATEGORIES[code] },
    data: [{ date: "01-12-2026", nav: "50.00000" }],
    status: "SUCCESS",
  });
};

test("AMFI's category reads as a class only where it settles one", () => {
  assert.equal(assetClassFromSchemeCategory("Equity Scheme - ELSS"), "equity");
  assert.equal(assetClassFromSchemeCategory("Equity Scheme - Sectoral/ Thematic"), "equity");
  assert.equal(assetClassFromSchemeCategory("Debt Scheme - Gilt Fund"), "debt");
  assert.equal(assetClassFromSchemeCategory("Hybrid Scheme - Arbitrage Fund"), null);
  assert.equal(assetClassFromSchemeCategory("Other Scheme - FoF Overseas"), null);
  assert.equal(assetClassFromSchemeCategory(null), null);
});

test("a fund chosen from the search gets the class its category settles", async () => {
  const db = freshDb();
  seedMember(db, "m", "Ravi");
  const app = await startTestApp(db, { memberId: "m", fetchImpl: fakeMfapi });
  const classOf = (code: string) => queryOne<{ asset_class: string | null }>(
    db, `SELECT asset_class FROM instruments WHERE symbol = ?`, code,
  )?.asset_class;
  try {
    for (const code of [...Object.keys(CATEGORIES), "990009"]) {
      const res = await app.post("/portfolio/add", {
        step: "details", scheme_code: code, name: `Fictional ${code} - Direct Plan - Growth`,
      });
      assert.equal(res.status, 303, code);
    }
    assert.equal(classOf("990001"), "equity");
    assert.equal(classOf("990002"), "debt");
    assert.equal(classOf("990003"), null);
    assert.equal(classOf("990004"), null);
    assert.equal(classOf("990009"), null, "a scheme MFAPI does not know stays unclassified");
    assert.deepEqual(app.failures, []);
  } finally {
    await app.close();
  }
});
